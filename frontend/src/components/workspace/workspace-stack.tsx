"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import dynamic from "next/dynamic"
import { usePathname } from "next/navigation"
import { ChevronLeft, Loader2, MessageSquare, Minus, UserRound, X } from "lucide-react"
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { cn } from "@/lib/utils"
import { SmsWorkspace } from "@/components/workspace/sms-workspace"
import {
    OPEN_LEAD_EVENT,
    WorkspaceContext,
    WorkspaceFrameContext,
    type WorkspaceApi,
    type WorkspaceFrameControls,
    type WorkspaceFrameType,
} from "@/components/workspace/workspace-context"

const DOCK_KEY = "tikuncrm:workspace-dock"
/** Chip tray only — bodies are NOT kept alive while minimized (was OOM'ing Chrome). */
const MAX_DOCK = 4

const LeadDetailsView = dynamic(
    () => import("@/components/leads/lead-details-view").then((mod) => mod.LeadDetailsView),
    {
        ssr: false,
        loading: () => (
            <div className="flex h-full min-h-[240px] items-center justify-center">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
        ),
    }
)

type Frame = {
    id: string
    type: WorkspaceFrameType
    leadId: string
    title: string
    presentation: "open" | "minimized"
    dirty: boolean
}

type DiscardRequest = {
    id: string
    /** Browser Back already removed the history entry. Cancel puts it back. */
    historyAlreadyPopped: boolean
    /** Minimized chip, not the top layer. No history change. */
    direct: boolean
}

function frameId(type: WorkspaceFrameType, leadId: string) {
    return `${type}:${leadId}`
}

function defaultTitle(type: WorkspaceFrameType) {
    return type === "sms" ? "Text" : "Lead"
}

function topOpen(frames: Frame[]): Frame | null {
    for (let i = frames.length - 1; i >= 0; i -= 1) {
        if (frames[i].presentation === "open") return frames[i]
    }
    return null
}

function foreignOverlayOpen() {
    if (typeof document === "undefined") return false
    return Boolean(
        document.querySelector(
            '[role="alertdialog"][data-state="open"], [role="dialog"][data-state="open"]:not([data-workspace-frame]), [role="menu"][data-state="open"], [data-radix-popper-content-wrapper], [data-radix-select-viewport]'
        )
    )
}

function readDock(): Frame[] {
    try {
        const raw = sessionStorage.getItem(DOCK_KEY)
        if (!raw) return []
        const parsed = JSON.parse(raw) as unknown
        if (!Array.isArray(parsed)) return []
        const frames: Frame[] = []
        for (const item of parsed) {
            if (!item || typeof item !== "object") continue
            const row = item as { type?: unknown; leadId?: unknown; title?: unknown }
            if (row.type !== "lead" && row.type !== "sms") continue
            if (typeof row.leadId !== "string" || !row.leadId || row.leadId.length > 80) continue
            const title = typeof row.title === "string" && row.title.trim() ? row.title.trim() : defaultTitle(row.type)
            frames.push({
                id: frameId(row.type, row.leadId),
                type: row.type,
                leadId: row.leadId,
                title,
                presentation: "minimized",
                dirty: false,
            })
        }
        return frames.slice(0, MAX_DOCK)
    } catch {
        return []
    }
}

function useCompactScreen() {
    const [compact, setCompact] = React.useState(false)
    React.useEffect(() => {
        const query = window.matchMedia("(max-width: 639px)")
        const apply = () => setCompact(query.matches)
        apply()
        query.addEventListener("change", apply)
        return () => query.removeEventListener("change", apply)
    }, [])
    return compact
}

function writeDock(frames: Frame[]) {
    try {
        const minimized = frames
            .filter((frame) => frame.presentation === "minimized")
            .slice(0, MAX_DOCK)
            .map((frame) => ({ type: frame.type, leadId: frame.leadId, title: frame.title }))
        sessionStorage.setItem(DOCK_KEY, JSON.stringify(minimized))
    } catch {
        // Session storage can be unavailable in private mode.
    }
}

function FrameBody({
    frame,
    onPatch,
}: {
    frame: Frame
    onPatch: (id: string, patch: Partial<Pick<Frame, "title" | "dirty">>) => void
}) {
    const setTitle = React.useCallback((title: string) => {
        const trimmed = title.trim()
        if (trimmed) onPatch(frame.id, { title: trimmed })
    }, [frame.id, onPatch])
    const setDirty = React.useCallback((dirty: boolean) => {
        onPatch(frame.id, { dirty })
    }, [frame.id, onPatch])
    const controls = React.useMemo<WorkspaceFrameControls>(() => ({ setTitle, setDirty }), [setTitle, setDirty])

    return (
        <WorkspaceFrameContext.Provider value={controls}>
            <div className="flex min-h-0 flex-1 flex-col">
            {frame.type === "lead" ? (
                <React.Suspense
                    fallback={
                        <div className="flex h-full items-center justify-center">
                            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                        </div>
                    }
                >
                    <LeadDetailsView leadId={frame.leadId} embedded />
                </React.Suspense>
            ) : (
                <SmsWorkspace leadId={frame.leadId} />
            )}
            </div>
        </WorkspaceFrameContext.Provider>
    )
}

export function WorkspaceStackProvider({ children }: { children: React.ReactNode }) {
    const pathname = usePathname()
    const compact = useCompactScreen()
    const [frames, setFrames] = React.useState<Frame[]>([])
    const [mounted, setMounted] = React.useState(false)
    const [dockReady, setDockReady] = React.useState(false)
    const [discard, setDiscard] = React.useState<DiscardRequest | null>(null)
    const framesRef = React.useRef<Frame[]>([])
    const historyTokens = React.useRef(0)
    const popIntent = React.useRef<"close" | "minimize" | null>(null)
    const historyLock = React.useRef(false)
    const lastHref = React.useRef("")
    const pathnameRef = React.useRef(pathname)
    const discardRef = React.useRef<DiscardRequest | null>(null)
    const discardConfirmed = React.useRef(false)
    const topRef = React.useRef<HTMLDivElement | null>(null)

    const commit = React.useCallback((next: Frame[]) => {
        framesRef.current = next
        setFrames(next)
    }, [])

    const patchFrame = React.useCallback((id: string, patch: Partial<Pick<Frame, "title" | "dirty">>) => {
        const prev = framesRef.current
        const current = prev.find((frame) => frame.id === id)
        if (!current) return
        if (patch.title !== undefined && patch.title === current.title && (patch.dirty === undefined || patch.dirty === current.dirty)) return
        if (patch.dirty !== undefined && patch.title === undefined && patch.dirty === current.dirty) return
        const next = prev.map((frame) => (frame.id === id ? { ...frame, ...patch } : frame))
        commit(next)
    }, [commit])

    React.useEffect(() => {
        framesRef.current = frames
    }, [frames])

    React.useEffect(() => {
        discardRef.current = discard
    }, [discard])

    React.useEffect(() => {
        setMounted(true)
        lastHref.current = window.location.href
        const restored = readDock()
        if (restored.length > 0 && framesRef.current.length === 0) {
            commit(restored)
        }
        setDockReady(true)
    }, [commit])

    React.useEffect(() => {
        if (!dockReady) return
        writeDock(frames)
    }, [dockReady, frames])

    const pushHistory = React.useCallback(() => {
        window.history.pushState({ tikunWorkspace: historyTokens.current + 1 }, "")
        historyTokens.current += 1
        lastHref.current = window.location.href
    }, [])

    const applyRemove = React.useCallback((id: string) => {
        commit(framesRef.current.filter((frame) => frame.id !== id))
    }, [commit])

    const applyMinimize = React.useCallback((id: string) => {
        const prev = framesRef.current
        if (!prev.some((frame) => frame.id === id && frame.presentation === "open")) return
        commit(prev.map((frame) => (frame.id === id ? { ...frame, presentation: "minimized" } : frame)))
    }, [commit])

    const openTyped = React.useCallback((type: WorkspaceFrameType, leadId: string, title?: string) => {
        if (!leadId) return
        const id = frameId(type, leadId)
        const prev = framesRef.current
        const existing = prev.find((frame) => frame.id === id)
        const prevOpen = prev.filter((frame) => frame.presentation === "open").length
        const trimmed = title?.trim()
        let next: Frame[]
        if (!existing) {
            next = [
                ...prev,
                {
                    id,
                    type,
                    leadId,
                    title: trimmed || defaultTitle(type),
                    presentation: "open",
                    dirty: false,
                },
            ]
        } else {
            const updated: Frame = {
                ...existing,
                presentation: "open",
                title: trimmed || existing.title,
            }
            next = [...prev.filter((frame) => frame.id !== id), updated]
        }
        commit(next)
        const nextOpen = next.filter((frame) => frame.presentation === "open").length
        if (nextOpen > prevOpen) pushHistory()
    }, [commit, pushHistory])

    const openLead = React.useCallback((leadId: string, title?: string) => {
        openTyped("lead", leadId, title)
    }, [openTyped])

    const openSms = React.useCallback((leadId: string, title?: string) => {
        openTyped("sms", leadId, title)
    }, [openTyped])

    React.useEffect(() => {
        const onOpen = (event: Event) => {
            const id = (event as CustomEvent<string>).detail
            if (typeof id === "string" && id) openLead(id)
        }
        window.addEventListener(OPEN_LEAD_EVENT, onOpen)
        return () => window.removeEventListener(OPEN_LEAD_EVENT, onOpen)
    }, [openLead])

    const finishClose = React.useCallback((request: DiscardRequest) => {
        if (request.direct || request.historyAlreadyPopped || historyTokens.current <= 0) {
            applyRemove(request.id)
            return
        }
        if (historyLock.current) return
        historyLock.current = true
        popIntent.current = "close"
        window.history.back()
    }, [applyRemove])

    const requestClose = React.useCallback((id: string) => {
        const frame = framesRef.current.find((item) => item.id === id)
        if (!frame) return
        const top = topOpen(framesRef.current)
        const direct = top?.id !== id
        if (frame.dirty) {
            const pending = { id, historyAlreadyPopped: false, direct }
            discardRef.current = pending
            setDiscard(pending)
            return
        }
        finishClose({ id, historyAlreadyPopped: false, direct })
    }, [finishClose])

    const minimizeTop = React.useCallback(() => {
        const top = topOpen(framesRef.current)
        if (!top) return
        if (historyTokens.current > 0 && !historyLock.current) {
            historyLock.current = true
            popIntent.current = "minimize"
            window.history.back()
            return
        }
        applyMinimize(top.id)
    }, [applyMinimize])

    React.useEffect(() => {
        if (pathnameRef.current === pathname) return
        pathnameRef.current = pathname
        historyTokens.current = 0
        popIntent.current = null
        historyLock.current = false
        lastHref.current = window.location.href
    }, [pathname])

    React.useEffect(() => {
        const onPop = (event: PopStateEvent) => {
            const hrefNow = window.location.href
            const hrefBefore = lastHref.current
            lastHref.current = hrefNow
            if (historyTokens.current <= 0) return
            if (hrefNow !== hrefBefore) {
                historyTokens.current = 0
                popIntent.current = null
                historyLock.current = false
                return
            }
            event.stopImmediatePropagation()
            historyTokens.current = Math.max(0, historyTokens.current - 1)
            historyLock.current = false
            const intent = popIntent.current
            popIntent.current = null
            const top = topOpen(framesRef.current)
            if (!top) return
            if (intent === "minimize") {
                applyMinimize(top.id)
                return
            }
            if (intent === "close") {
                applyRemove(top.id)
                return
            }
            if (top.dirty) {
                const pending = { id: top.id, historyAlreadyPopped: true, direct: false }
                discardRef.current = pending
                setDiscard(pending)
                return
            }
            applyRemove(top.id)
        }
        window.addEventListener("popstate", onPop, true)
        return () => window.removeEventListener("popstate", onPop, true)
    }, [applyMinimize, applyRemove])

    const openFrames = frames.filter((frame) => frame.presentation === "open")
    const minimized = frames.filter((frame) => frame.presentation === "minimized")
    const top = openFrames[openFrames.length - 1] ?? null

    React.useEffect(() => {
        if (!top) return
        const node = topRef.current
        if (!node) return
        const active = document.activeElement
        if (active instanceof Node && node.contains(active)) return
        node.focus()
    }, [top?.id])

    React.useEffect(() => {
        if (!top) return
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return
            if (event.defaultPrevented || foreignOverlayOpen() || discardRef.current) return
            event.preventDefault()
            event.stopPropagation()
            requestClose(top.id)
        }
        document.addEventListener("keydown", onKey)
        return () => document.removeEventListener("keydown", onKey)
    }, [top, requestClose])

    const api = React.useMemo<WorkspaceApi>(() => ({ openLead, openSms }), [openLead, openSms])

    const confirmDiscard = () => {
        discardConfirmed.current = true
        const pending = discardRef.current
        discardRef.current = null
        setDiscard(null)
        if (!pending) return
        finishClose(pending)
    }

    const cancelDiscard = () => {
        if (discardConfirmed.current) {
            discardConfirmed.current = false
            return
        }
        const pending = discardRef.current
        discardRef.current = null
        setDiscard(null)
        if (!pending?.historyAlreadyPopped) return
        pushHistory()
    }

    const layer = mounted ? (
        <>
            {frames.length > 0 && (
                <div
                    className={cn("fixed inset-0 z-[48]", openFrames.length === 0 && "pointer-events-none invisible")}
                    aria-hidden={openFrames.length === 0}
                >
                    {openFrames.length > 0 && <div className="absolute inset-0 bg-black/45" />}
                    {/*
                      Only mount the TOP open frame body (plus dirty minimized SMS so drafts survive).
                      Previously every minimized + stacked frame kept LeadDetailsView /
                      ConversationThread alive (hidden via CSS) — that ballooned RAM until
                      Chrome Aw Snap after the Gmail-style workspace landed.
                    */}
                    {frames.map((frame) => {
                        const openIndex = openFrames.findIndex((item) => item.id === frame.id)
                        const isOpen = openIndex >= 0
                        const isTop = isOpen && frame.id === top?.id
                        const keepAliveDirtySms =
                            frame.presentation === "minimized" &&
                            frame.dirty &&
                            frame.type === "sms"
                        if (!isOpen && !keepAliveDirtySms) return null
                        const depth = Math.min(Math.max(openIndex, 0), compact ? 2 : 8)
                        const inset = (compact ? 0 : 8) + depth * (compact ? 10 : 28)
                        const typeLabel = defaultTitle(frame.type)
                        const mountBody = isTop || keepAliveDirtySms
                        return (
                            <div
                                key={frame.id}
                                ref={isTop ? topRef : undefined}
                                role={isTop ? "dialog" : undefined}
                                aria-modal={isTop ? true : undefined}
                                aria-label={isTop ? `${typeLabel}. ${frame.title}` : undefined}
                                data-workspace-frame={isTop ? "true" : undefined}
                                tabIndex={isTop ? -1 : undefined}
                                inert={!isTop ? true : undefined}
                                className={cn(
                                    "absolute flex flex-col overflow-hidden bg-background shadow-2xl outline-none",
                                    isOpen
                                        ? compact
                                            ? "rounded-none"
                                            : "rounded-xl border"
                                        : "pointer-events-none invisible",
                                    isTop ? "pointer-events-auto" : "pointer-events-none"
                                )}
                                style={
                                    isOpen
                                        ? {
                                              top: `calc(${inset}px + env(safe-area-inset-top, 0px))`,
                                              right: inset,
                                              bottom: `calc(${inset}px + env(safe-area-inset-bottom, 0px))`,
                                              left: inset,
                                          }
                                        : { width: 0, height: 0, overflow: "hidden" }
                                }
                            >
                                <div className="flex h-14 shrink-0 items-center gap-0.5 border-b bg-muted/40 px-1 sm:h-12 sm:gap-2 sm:px-3">
                                    <button
                                        type="button"
                                        onClick={() => requestClose(frame.id)}
                                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center gap-1 rounded-md text-sm text-muted-foreground hover:bg-muted hover:text-foreground sm:h-8 sm:w-auto sm:px-2"
                                        aria-label={openIndex > 0 ? "Back to previous" : "Back"}
                                    >
                                        <ChevronLeft className="h-4 w-4" />
                                        <span className="hidden sm:inline">Back</span>
                                    </button>
                                    <div className="flex min-w-0 flex-1 items-center gap-2">
                                        {frame.type === "sms" ? (
                                            <MessageSquare className="h-4 w-4 shrink-0 text-primary" />
                                        ) : (
                                            <UserRound className="h-4 w-4 shrink-0 text-primary" />
                                        )}
                                        <span className="shrink-0 rounded bg-background px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                                            {typeLabel}
                                        </span>
                                        <span className="truncate text-sm font-semibold">{frame.title}</span>
                                        {frame.dirty && (
                                            <span className="h-2 w-2 shrink-0 rounded-full bg-primary" title="Unsent message" />
                                        )}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={minimizeTop}
                                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground sm:h-8 sm:w-8"
                                        aria-label="Minimize"
                                    >
                                        <Minus className="h-4 w-4" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => requestClose(frame.id)}
                                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground sm:h-8 sm:w-8"
                                        aria-label={`Close ${typeLabel}`}
                                    >
                                        <X className="h-4 w-4" />
                                    </button>
                                </div>
                                <div
                                    className={cn(
                                        "flex min-h-0 flex-1 flex-col overflow-hidden",
                                        frame.type === "lead" && "px-2 py-2 sm:px-4 sm:py-3",
                                        isTop && compact && minimized.length > 0 && "pb-16"
                                    )}
                                >
                                    {mountBody ? (
                                        <FrameBody frame={frame} onPatch={patchFrame} />
                                    ) : (
                                        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                                            {frame.title}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )
                    })}
                </div>
            )}
            {minimized.length > 0 && (
                <div
                    className={cn(
                        "fixed left-2 z-[49] flex max-w-[calc(100vw-4.75rem)] items-end gap-2 overflow-x-auto overscroll-x-contain md:left-3 md:max-w-[calc(100vw-5.5rem)]",
                        openFrames.length > 0
                            ? "bottom-[max(0.5rem,env(safe-area-inset-bottom))] md:bottom-4"
                            : "bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-4"
                    )}
                >
                    {minimized.map((frame) => (
                        <div
                            key={frame.id}
                            className="flex h-10 shrink-0 items-center rounded-t-lg border bg-background shadow-lg"
                        >
                            <button
                                type="button"
                                onClick={() => openTyped(frame.type, frame.leadId)}
                                className="flex h-full min-w-0 items-center gap-2 px-3 text-sm hover:bg-muted/60"
                            >
                                {frame.type === "sms" ? (
                                    <MessageSquare className="h-4 w-4 shrink-0 text-primary" />
                                ) : (
                                    <UserRound className="h-4 w-4 shrink-0 text-primary" />
                                )}
                                <span className="max-w-[8rem] truncate sm:max-w-[11rem]">{frame.title}</span>
                                {frame.dirty && (
                                    <span className="h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Unsent message" />
                                )}
                            </button>
                            <button
                                type="button"
                                onClick={() => requestClose(frame.id)}
                                className="mr-1 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                aria-label={`Close ${frame.title}`}
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    ))}
                </div>
            )}
            <AlertDialog open={Boolean(discard)} onOpenChange={(open) => { if (!open) cancelDiscard() }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Discard unsent text?</AlertDialogTitle>
                        <AlertDialogDescription>
                            This text has a message that has not been sent. Closing it throws that draft away.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Keep editing</AlertDialogCancel>
                        <AlertDialogAction onClick={confirmDiscard}>Discard</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    ) : null

    return (
        <WorkspaceContext.Provider value={api}>
            {children}
            {mounted && layer ? createPortal(layer, document.body) : null}
        </WorkspaceContext.Provider>
    )
}

"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { Loader2, X } from "lucide-react"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"

const OPEN_LEAD_EVENT = "tikuncrm:open-lead"

export function leadIdFromAppLink(link: string | null | undefined): string | null {
    if (!link) return null
    const match = link.match(/^\/leads\/([0-9a-fA-F-]{36})(?:[/?#].*)?$/)
    return match?.[1] ?? null
}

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

type LeadDetailDialogContextValue = {
    openLead: (leadId: string) => void
}

const LeadDetailDialogContext = React.createContext<LeadDetailDialogContextValue | null>(null)

function isLeadOverlay(target: EventTarget | null) {
    return target instanceof Element && target.getAttribute("data-dialog-layer") === "lead"
}

export function useLeadDetailDialog(): LeadDetailDialogContextValue {
    const ctx = React.useContext(LeadDetailDialogContext)
    return React.useMemo(
        () => ({
            openLead: (leadId: string) => {
                if (!leadId) return
                if (ctx) {
                    ctx.openLead(leadId)
                    return
                }
                window.dispatchEvent(new CustomEvent(OPEN_LEAD_EVENT, { detail: leadId }))
            },
        }),
        [ctx]
    )
}

export function LeadDetailDialogProvider({ children }: { children: React.ReactNode }) {
    const [leadId, setLeadId] = React.useState<string | null>(null)
    const openLead = React.useCallback((id: string) => {
        if (id) setLeadId(id)
    }, [])
    const value = React.useMemo(() => ({ openLead }), [openLead])

    React.useEffect(() => {
        const onOpen = (event: Event) => {
            const id = (event as CustomEvent<string>).detail
            if (typeof id === "string" && id) setLeadId(id)
        }
        window.addEventListener(OPEN_LEAD_EVENT, onOpen)
        return () => window.removeEventListener(OPEN_LEAD_EVENT, onOpen)
    }, [])

    // Drop leftover Gmail-style dock state from the removed workspace stack
    React.useEffect(() => {
        try {
            sessionStorage.removeItem("tikuncrm:workspace-dock")
        } catch {
            /* ignore */
        }
    }, [])

    return (
        <LeadDetailDialogContext.Provider value={value}>
            {children}
            <Dialog open={Boolean(leadId)} onOpenChange={(open) => { if (!open) setLeadId(null) }}>
                <DialogContent
                    hideCloseButton
                    overlayLayer="lead"
                    overlayClassName="bg-black/45"
                    className="!flex h-[min(940px,calc(100dvh-1.5rem))] w-[min(1440px,calc(100vw-1.5rem))] max-w-none !flex-col gap-0 overflow-hidden border bg-background p-0 shadow-2xl sm:rounded-xl"
                    onPointerDownOutside={(event) => {
                        if (!isLeadOverlay(event.target)) event.preventDefault()
                    }}
                    onInteractOutside={(event) => {
                        if (!isLeadOverlay(event.target)) event.preventDefault()
                    }}
                >
                    <DialogHeader className="!h-12 !flex-row shrink-0 items-center justify-between space-y-0 border-b bg-muted/30 px-4 text-left">
                        <div className="min-w-0">
                            <DialogTitle className="text-sm font-semibold">Lead</DialogTitle>
                            <DialogDescription className="sr-only">
                                Lead details. Click outside the panel to close it.
                            </DialogDescription>
                        </div>
                        <div className="flex items-center gap-1">
                            <button
                                type="button"
                                onClick={() => setLeadId(null)}
                                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                aria-label="Close lead"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                    </DialogHeader>
                    <div className="min-h-0 flex-1 overflow-hidden px-3 py-3 sm:px-4">
                        {leadId ? (
                            <React.Suspense
                                fallback={
                                    <div className="flex h-full items-center justify-center">
                                        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                                    </div>
                                }
                            >
                                <LeadDetailsView key={leadId} leadId={leadId} embedded />
                            </React.Suspense>
                        ) : null}
                    </div>
                </DialogContent>
            </Dialog>
        </LeadDetailDialogContext.Provider>
    )
}

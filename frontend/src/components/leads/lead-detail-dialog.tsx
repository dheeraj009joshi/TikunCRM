"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { Loader2 } from "lucide-react"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"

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

export function useLeadDetailDialog(): LeadDetailDialogContextValue {
    const ctx = React.useContext(LeadDetailDialogContext)
    if (ctx) return ctx
    return {
        openLead: (leadId: string) => {
            window.location.assign(`/leads/${leadId}`)
        },
    }
}

export function LeadDetailDialogProvider({ children }: { children: React.ReactNode }) {
    const [leadId, setLeadId] = React.useState<string | null>(null)
    const openLead = React.useCallback((id: string) => {
        if (id) setLeadId(id)
    }, [])
    const value = React.useMemo(() => ({ openLead }), [openLead])

    React.useEffect(() => {
        const onClick = (event: MouseEvent) => {
            if (event.defaultPrevented || event.button !== 0) return
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            const target = event.target
            if (!(target instanceof Element)) return
            const anchor = target.closest("a")
            if (!anchor || anchor.getAttribute("target") === "_blank" || anchor.hasAttribute("data-open-full-page")) return
            let url: URL
            try {
                url = new URL(anchor.href, window.location.origin)
            } catch {
                return
            }
            if (url.origin !== window.location.origin) return
            const match = url.pathname.match(/^\/leads\/([^/]+)$/)
            if (!match || match[1] === "unassigned") return
            event.preventDefault()
            event.stopPropagation()
            setLeadId(decodeURIComponent(match[1]))
        }
        document.addEventListener("click", onClick, true)
        return () => document.removeEventListener("click", onClick, true)
    }, [])

    return (
        <LeadDetailDialogContext.Provider value={value}>
            {children}
            <Dialog open={Boolean(leadId)} onOpenChange={(open) => { if (!open) setLeadId(null) }}>
                <DialogContent
                    className="flex h-[min(940px,calc(100dvh-1rem))] w-[min(1320px,calc(100vw-1rem))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:rounded-xl"
                    onInteractOutside={(event) => event.preventDefault()}
                    onPointerDownOutside={(event) => event.preventDefault()}
                >
                    <DialogHeader className="sr-only">
                        <DialogTitle>Lead details</DialogTitle>
                        <DialogDescription>Lead workspace</DialogDescription>
                    </DialogHeader>
                    <div className="min-h-0 flex-1 overflow-hidden">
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

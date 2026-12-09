"use client"

import * as React from "react"
import { useLeadDetailDialog } from "@/components/leads/lead-detail-dialog"
import { format } from "date-fns"
import { PhoneCall, ExternalLink, Clock, User } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Badge } from "@/components/ui/badge"
import { ActiveCallItem, voiceService } from "@/services/voice-service"
import { useWebSocketEvent } from "@/hooks/use-websocket"
import { useAuthStore } from "@/stores/auth-store"

function formatElapsed(sinceIso: string | null, nowMs: number): string {
    if (!sinceIso) return "0:00"
    const diffSec = Math.max(0, Math.floor((nowMs - new Date(sinceIso).getTime()) / 1000))
    const h = Math.floor(diffSec / 3600)
    const m = Math.floor((diffSec % 3600) / 60)
    const s = diffSec % 60
    if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`
    return `${m}:${s.toString().padStart(2, "0")}`
}

function formatRoleLabel(role: string | null): string {
    if (!role) return ""
    if (role === "bdc") return "BDC"
    if (role === "salesperson") return "Sales"
    if (role === "dealership_admin") return "Admin"
    if (role === "dealership_owner") return "Owner"
    if (role === "super_admin") return "Super Admin"
    return role
}

export function ActiveCallsIndicator() {
    const { openLead } = useLeadDetailDialog()
    const { isAuthenticated } = useAuthStore()
    const [calls, setCalls] = React.useState<ActiveCallItem[]>([])
    const [nowMs, setNowMs] = React.useState<number>(() => Date.now())
    const [open, setOpen] = React.useState(false)

    const fetchActiveCalls = React.useCallback(async () => {
        if (!isAuthenticated) return
        try {
            const res = await voiceService.getActiveCalls()
            setCalls(res.items || [])
        } catch {
            // Silent fail — don't disrupt header
        }
    }, [isAuthenticated])

    React.useEffect(() => {
        fetchActiveCalls()
        const poll = window.setInterval(fetchActiveCalls, 15000)
        return () => window.clearInterval(poll)
    }, [fetchActiveCalls])

    // Live 1-second timer only while there is at least one active call
    React.useEffect(() => {
        if (calls.length === 0) return
        setNowMs(Date.now())
        const tick = window.setInterval(() => setNowMs(Date.now()), 1000)
        return () => window.clearInterval(tick)
    }, [calls.length])

    useWebSocketEvent("call:active_changed", () => {
        void fetchActiveCalls()
    }, [fetchActiveCalls])

    useWebSocketEvent("call:incoming", () => {
        void fetchActiveCalls()
    }, [fetchActiveCalls])

    useWebSocketEvent("call:answered", () => {
        void fetchActiveCalls()
    }, [fetchActiveCalls])

    useWebSocketEvent("call:completed", () => {
        void fetchActiveCalls()
    }, [fetchActiveCalls])

    useWebSocketEvent("call:ring_ended", () => {
        void fetchActiveCalls()
    }, [fetchActiveCalls])

    if (calls.length === 0) return null

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 transition-colors"
                    title="View live CRM calls"
                >
                    <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-75" />
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                    </span>
                    <PhoneCall className="h-3.5 w-3.5" />
                    <span className="tabular-nums">
                        {calls.length} Live {calls.length === 1 ? "Call" : "Calls"}
                    </span>
                </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-0 overflow-hidden">
                <div className="border-b bg-emerald-500/5 px-3.5 py-2.5 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                        <span className="text-xs font-semibold text-foreground">
                            Active Calls ({calls.length})
                        </span>
                    </div>
                    <span className="text-[11px] text-muted-foreground">Live</span>
                </div>
                <div className="max-h-72 overflow-y-auto divide-y">
                    {calls.map((call) => {
                        const sinceIso = call.answered_at || call.started_at
                        const startedLabel = sinceIso
                            ? format(new Date(sinceIso), "h:mm a")
                            : "just now"
                        const roleLabel = formatRoleLabel(call.agent_role)
                        const statusLabel =
                            call.status === "in-progress"
                                ? "On Call"
                                : call.status === "ringing"
                                  ? "Ringing"
                                  : "Dialing"
                        return (
                            <div key={call.id} className="p-3 space-y-1.5 hover:bg-muted/30">
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                        <User className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                                        <span className="text-xs font-semibold truncate">
                                            {call.agent_name}
                                        </span>
                                        {roleLabel && (
                                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4 shrink-0">
                                                {roleLabel}
                                            </Badge>
                                        )}
                                    </div>
                                    <Badge
                                        variant="outline"
                                        className="text-[10px] px-1.5 py-0 h-4 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 shrink-0"
                                    >
                                        {statusLabel}
                                    </Badge>
                                </div>

                                <div className="flex items-center justify-between gap-2 text-xs">
                                    {call.lead_id ? (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setOpen(false)
                                                openLead(call.lead_id!)
                                            }}
                                            className="font-medium text-primary hover:underline inline-flex items-center gap-1 truncate"
                                        >
                                            <span className="truncate">{call.customer_name}</span>
                                            <ExternalLink className="h-3 w-3 shrink-0" />
                                        </button>
                                    ) : (
                                        <span className="text-foreground truncate">
                                            {call.customer_name}
                                        </span>
                                    )}
                                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums shrink-0">
                                        <Clock className="h-3 w-3" />
                                        {formatElapsed(sinceIso, nowMs)}
                                    </span>
                                </div>

                                <p className="text-[11px] text-muted-foreground">
                                    Since {startedLabel} · {call.direction === "inbound" ? "Inbound" : "Outbound"}
                                </p>
                            </div>
                        )
                    })}
                </div>
            </PopoverContent>
        </Popover>
    )
}

/**
 * Prominent live banner shown on a Lead Detail page whenever someone in the CRM
 * is currently on an active call with this lead/customer.
 */
export function LeadActiveCallBanner({ leadId }: { leadId: string }) {
    const [calls, setCalls] = React.useState<ActiveCallItem[]>([])
    const [nowMs, setNowMs] = React.useState<number>(() => Date.now())

    const fetchLeadActiveCalls = React.useCallback(async () => {
        if (!leadId) return
        try {
            const res = await voiceService.getActiveCalls(leadId)
            setCalls(res.items || [])
        } catch {
            // Silent
        }
    }, [leadId])

    React.useEffect(() => {
        fetchLeadActiveCalls()
        const poll = window.setInterval(fetchLeadActiveCalls, 12000)
        return () => window.clearInterval(poll)
    }, [fetchLeadActiveCalls])

    React.useEffect(() => {
        if (calls.length === 0) return
        setNowMs(Date.now())
        const tick = window.setInterval(() => setNowMs(Date.now()), 1000)
        return () => window.clearInterval(tick)
    }, [calls.length])

    useWebSocketEvent("call:active_changed", () => {
        void fetchLeadActiveCalls()
    }, [fetchLeadActiveCalls])

    useWebSocketEvent("call:answered", () => {
        void fetchLeadActiveCalls()
    }, [fetchLeadActiveCalls])

    useWebSocketEvent("call:completed", () => {
        void fetchLeadActiveCalls()
    }, [fetchLeadActiveCalls])

    if (calls.length === 0) return null

    return (
        <div className="space-y-2 mb-4">
            {calls.map((call) => {
                const sinceIso = call.answered_at || call.started_at
                const startedLabel = sinceIso ? format(new Date(sinceIso), "h:mm a") : "just now"
                const roleLabel = formatRoleLabel(call.agent_role)
                const verb =
                    call.status === "in-progress"
                        ? "is on a live call with"
                        : call.status === "ringing"
                          ? "has a ringing call with"
                          : "is dialing"
                return (
                    <div
                        key={call.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-900 dark:text-emerald-200"
                    >
                        <div className="flex items-center gap-2.5 min-w-0">
                            <span className="relative flex h-2.5 w-2.5 shrink-0">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-75" />
                                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-600" />
                            </span>
                            <PhoneCall className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            <span className="truncate">
                                <strong>{call.agent_name}</strong>
                                {roleLabel ? ` (${roleLabel})` : ""} {verb}{" "}
                                <strong>{call.customer_name}</strong>
                            </span>
                        </div>
                        <div className="flex items-center gap-2 text-xs font-medium text-emerald-800 dark:text-emerald-300 tabular-nums shrink-0">
                            <span>Started {startedLabel}</span>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600/15 px-2 py-0.5 font-semibold">
                                <Clock className="h-3 w-3" />
                                {formatElapsed(sinceIso, nowMs)}
                            </span>
                        </div>
                    </div>
                )
            })}
        </div>
    )
}

"use client"

import * as React from "react"
import {
    startOfDay,
    endOfDay,
    parseISO,
    startOfMonth,
    endOfMonth,
    subMonths,
    subDays,
    format,
} from "date-fns"
import {
    Users,
    PhoneCall,
    CheckCircle2,
    AlertCircle,
    CalendarCheck,
    Store,
    FileCheck,
    TrendingUp,
    Clock,
    Loader2,
    RefreshCw,
    Download,
    ChevronDown,
    ChevronRight,
    Filter,
    X,
    Megaphone,
    UserCheck,
    ArrowUpDown,
    History,
    Video,
    ExternalLink,
} from "lucide-react"
import { jsPDF } from "jspdf"
import autoTable from "jspdf-autotable"
import { useDealershipTimezone } from "@/hooks/use-dealership-timezone"
import {
    DEFAULT_TIMEZONE,
    getDateStringInTimezone,
    getDayStartIsoInTimezone,
    getDayEndIsoInTimezone,
    shiftDateString,
} from "@/utils/timezone"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
    TableEmpty,
} from "@/components/ui/table"
import { Checkbox } from "@/components/ui/checkbox"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { AdvancedFiltersMenu, FilterField } from "@/components/ui/filter-bar"
import { cn } from "@/lib/utils"
import Link from "next/link"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import {
    ReportsService,
    type LeadCohortAnalysisResponse,
    type LeadsCohortFilters,
    type CampaignMatrixRow,
    type CohortDrillLead,
} from "@/services/reports-service"
import { ActivityService, ACTIVITY_TYPE_INFO, type Activity } from "@/services/activity-service"
import { AnalyticsBarChart, AnalyticsDonutChart } from "@/components/analytics/analytics-charts"
import type { PartnerStore } from "@/services/partner-store-service"
import type { LeadStage } from "@/services/lead-stage-service"

type CohortDateMode = "today" | "yesterday" | "last_7" | "mtd" | "last_month" | "range" | "single"

const LEAD_SOURCES = [
    { value: "google_sheets", label: "Google Sheets" },
    { value: "meta_ads", label: "Meta Ads" },
    { value: "manual", label: "Manual" },
    { value: "website", label: "Website" },
    { value: "referral", label: "Referral" },
    { value: "walk_in", label: "Walk-in" },
    { value: "whatsapp_inbound", label: "WhatsApp Inbound" },
    { value: "sms_inbound", label: "SMS Inbound" },
]

function localDateStr(d: Date): string {
    return format(d, "yyyy-MM-dd")
}

function getPresetDates(mode: CohortDateMode): { dateFrom: string; dateTo: string; singleDate: string } {
    const todayStr = getDateStringInTimezone(new Date(), DEFAULT_TIMEZONE)
    const [y, m] = todayStr.split("-").map(Number)
    if (mode === "today") {
        return { dateFrom: todayStr, dateTo: todayStr, singleDate: todayStr }
    }
    if (mode === "yesterday") {
        const yest = shiftDateString(todayStr, -1)
        return { dateFrom: yest, dateTo: yest, singleDate: yest }
    }
    if (mode === "last_7") {
        return { dateFrom: shiftDateString(todayStr, -6), dateTo: todayStr, singleDate: todayStr }
    }
    if (mode === "mtd") {
        return { dateFrom: `${y}-${String(m).padStart(2, "0")}-01`, dateTo: todayStr, singleDate: todayStr }
    }
    if (mode === "last_month") {
        const prevDate = new Date(Date.UTC(y, m - 2, 1))
        const prevY = prevDate.getUTCFullYear()
        const prevM = prevDate.getUTCMonth() + 1
        const lastDay = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate()
        const fromStr = `${prevY}-${String(prevM).padStart(2, "0")}-01`
        const toStr = `${prevY}-${String(prevM).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`
        return {
            dateFrom: fromStr,
            dateTo: toStr,
            singleDate: fromStr,
        }
    }
    return { dateFrom: `${y}-${String(m).padStart(2, "0")}-01`, dateTo: todayStr, singleDate: todayStr }
}

function formatPct(val: number): string {
    return `${val.toFixed(1)}%`
}

function formatMinutes(minutes: number | null | undefined): string {
    if (minutes === null || minutes === undefined) return "—"
    if (minutes < 60) return `${Math.round(minutes)}m`
    const hrs = Math.floor(minutes / 60)
    const mins = Math.round(minutes % 60)
    if (hrs < 24) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`
    const days = (minutes / 1440).toFixed(1)
    return `${days}d`
}

function formatDuration(seconds: number): string {
    if (!seconds || seconds <= 0) return "—"
    const m = Math.floor(seconds / 60)
    const s = Math.round(seconds % 60)
    if (m === 0) return `${s}s`
    return `${m}m ${s}s`
}

function PctBadge({ value, tone = "neutral" }: { value: number; tone?: "neutral" | "good" | "warn" | "bad" }) {
    const cls =
        tone === "good"
            ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
            : tone === "warn"
                ? "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                : tone === "bad"
                    ? "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800"
                    : "bg-muted text-muted-foreground border-border"
    return (
        <span className={cn("inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium tabular-nums", cls)}>
            {formatPct(value)}
        </span>
    )
}

function CountWithPct({
    count,
    pct,
    tone = "neutral",
}: {
    count: number
    pct: number
    tone?: "neutral" | "good" | "warn" | "bad"
}) {
    return (
        <div className="inline-flex items-center justify-end gap-1.5 tabular-nums">
            <span className="font-medium">{count.toLocaleString()}</span>
            <PctBadge value={pct} tone={tone} />
        </div>
    )
}

function toggleValue(list: string[], value: string): string[] {
    return list.includes(value) ? list.filter((item) => item !== value) : [...list, value]
}

const CHANGE_CATEGORY_META: Record<string, { label: string; className: string }> = {
    creative: {
        label: "Creative",
        className: "border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-300",
    },
    budget: {
        label: "Budget",
        className: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300",
    },
    audience: {
        label: "Audience",
        className: "border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300",
    },
    offer: {
        label: "Offer",
        className: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
    },
    schedule: {
        label: "Schedule",
        className: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-300",
    },
    status: {
        label: "Status",
        className: "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300",
    },
    display_name: {
        label: "Name",
        className: "border-slate-300 bg-slate-50 text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300",
    },
    other: {
        label: "General",
        className: "border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300",
    },
}

function getEmbeddedVideoInfo(rawUrl: string): { kind: "native" | "iframe" | "link"; src: string } {
    const url = rawUrl.trim()
    const clean = url.split("?")[0].toLowerCase()
    if (
        /\.(mp4|webm|mov|m4v|ogg|3gp)$/.test(clean) ||
        clean.includes(".blob.core.windows.net/")
    ) {
        return { kind: "native", src: url }
    }
    const gdrive = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/)
    if (gdrive) {
        return { kind: "iframe", src: `https://drive.google.com/file/d/${gdrive[1]}/preview` }
    }
    const yt =
        url.match(/youtube\.com\/watch\?v=([a-zA-Z0-9_-]+)/) ||
        url.match(/youtu\.be\/([a-zA-Z0-9_-]+)/) ||
        url.match(/youtube\.com\/shorts\/([a-zA-Z0-9_-]+)/)
    if (yt) {
        return { kind: "iframe", src: `https://www.youtube.com/embed/${yt[1]}` }
    }
    const loom = url.match(/loom\.com\/share\/([a-zA-Z0-9]+)/)
    if (loom) {
        return { kind: "iframe", src: `https://www.loom.com/embed/${loom[1]}` }
    }
    const vimeo = url.match(/vimeo\.com\/(\d+)/)
    if (vimeo) {
        return { kind: "iframe", src: `https://player.vimeo.com/video/${vimeo[1]}` }
    }
    return { kind: "link", src: url }
}

function EmbeddedChangeVideo({ url }: { url: string }) {
    const info = getEmbeddedVideoInfo(url)
    if (info.kind === "native") {
        return (
            <div
                className="mt-2 w-full max-w-sm overflow-hidden rounded-lg border bg-black shadow-sm"
                onClick={(e) => e.stopPropagation()}
            >
                <video
                    controls
                    playsInline
                    preload="metadata"
                    src={info.src}
                    className="max-h-64 w-full object-contain bg-black"
                />
            </div>
        )
    }
    if (info.kind === "iframe") {
        return (
            <div
                className="mt-2 w-full max-w-md overflow-hidden rounded-lg border bg-black shadow-sm aspect-video"
                onClick={(e) => e.stopPropagation()}
            >
                <iframe
                    src={info.src}
                    title="Campaign change video"
                    className="h-full w-full"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                    allowFullScreen
                />
            </div>
        )
    }
    return (
        <div className="mt-1.5" onClick={(e) => e.stopPropagation()}>
            <a
                href={info.src}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-emerald-700 hover:bg-muted dark:text-emerald-400"
            >
                <Video className="h-3.5 w-3.5" />
                Open external video folder / link
                <ExternalLink className="h-3 w-3" />
            </a>
        </div>
    )
}

function MultiFilterSelect({
    label,
    emptyLabel,
    className,
    options,
    selected,
    onChange,
}: {
    label: string
    emptyLabel: string
    className?: string
    options: Array<{ value: string; label: string; muted?: boolean; dotColor?: "emerald" | "muted"; badge?: string }>
    selected: string[]
    onChange: (next: string[]) => void
}) {
    const [open, setOpen] = React.useState(false)
    const [query, setQuery] = React.useState("")
    const selectedSet = React.useMemo(() => new Set(selected), [selected])
    const summary = React.useMemo(() => {
        if (selected.length === 0) return emptyLabel
        if (selected.length === 1) {
            return options.find((option) => option.value === selected[0])?.label ?? "1 selected"
        }
        return `${selected.length} selected`
    }, [emptyLabel, options, selected])
    const visibleOptions = React.useMemo(() => {
        const q = query.trim().toLowerCase()
        if (!q) return options
        return options.filter((option) => option.label.toLowerCase().includes(q))
    }, [options, query])

    return (
        <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">{label}</label>
            <Popover
                open={open}
                onOpenChange={(next) => {
                    setOpen(next)
                    if (!next) setQuery("")
                }}
            >
                <PopoverTrigger asChild>
                    <Button type="button" variant="outline" className={cn("h-9 justify-between px-3 font-normal", className)}>
                        <span className="truncate">{summary}</span>
                        <ChevronDown className="h-4 w-4 opacity-50" />
                    </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-[260px] p-2">
                    {options.length > 8 && (
                        <input
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder={`Search ${label.toLowerCase()}`}
                            className="mb-2 h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
                        />
                    )}
                    <div className="max-h-64 overflow-y-auto">
                        {visibleOptions.length === 0 ? (
                            <p className="px-2 py-3 text-xs text-muted-foreground">
                                {options.length === 0 ? "No options" : "No matches"}
                            </p>
                        ) : (
                            visibleOptions.map((option) => (
                                <button
                                    key={option.value}
                                    type="button"
                                    className={cn(
                                        "flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted",
                                        option.muted && "text-muted-foreground"
                                    )}
                                    onClick={() => onChange(toggleValue(selected, option.value))}
                                >
                                    <Checkbox checked={selectedSet.has(option.value)} className="pointer-events-none" tabIndex={-1} />
                                    {option.dotColor && (
                                        <span
                                            className={cn(
                                                "h-2 w-2 shrink-0 rounded-full",
                                                option.dotColor === "emerald"
                                                    ? "bg-emerald-500"
                                                    : "bg-muted-foreground/40"
                                            )}
                                        />
                                    )}
                                    <span className="truncate flex-1">{option.label}</span>
                                    {option.badge && (
                                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                            {option.badge}
                                        </span>
                                    )}
                                </button>
                            ))
                        )}
                    </div>
                    {selected.length > 0 && (
                        <button
                            type="button"
                            className="mt-1 w-full rounded-sm px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                            onClick={() => onChange([])}
                        >
                            Clear selection
                        </button>
                    )}
                </PopoverContent>
            </Popover>
        </div>
    )
}

function KpiTile({
    title,
    value,
    pct,
    sub,
    icon: Icon,
    accent = "default",
    onClick,
}: {
    title: string
    value: string | number
    pct?: number
    sub?: string
    icon: React.ComponentType<{ className?: string }>
    accent?: "default" | "good" | "warn" | "bad" | "primary"
    onClick?: () => void
}) {
    const borderCls =
        accent === "good"
            ? "border-emerald-200/80 dark:border-emerald-900"
            : accent === "warn"
                ? "border-amber-200/80 dark:border-amber-900"
                : accent === "bad"
                    ? "border-rose-200/80 dark:border-rose-900"
                    : accent === "primary"
                        ? "border-primary/30"
                        : ""
    return (
        <Card
            className={cn("shadow-none text-left", borderCls, onClick && "cursor-pointer transition hover:bg-muted/40")}
            onClick={onClick}
            role={onClick ? "button" : undefined}
            tabIndex={onClick ? 0 : undefined}
            onKeyDown={onClick ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault()
                    onClick()
                }
            } : undefined}
        >
            <CardContent className="p-4">
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
                    <span className="truncate">{title}</span>
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                </div>
                <div className="mt-2 flex items-baseline justify-between gap-2">
                    <span className="text-2xl font-bold tabular-nums">
                        {typeof value === "number" ? value.toLocaleString() : value}
                    </span>
                    {pct !== undefined && (
                        <PctBadge
                            value={pct}
                            tone={accent === "good" ? "good" : accent === "warn" ? "warn" : accent === "bad" ? "bad" : "neutral"}
                        />
                    )}
                </div>
                {sub && <p className="mt-1 text-[11px] text-muted-foreground">{sub}</p>}
            </CardContent>
        </Card>
    )
}

function logDetail(activity: Activity): string {
    const meta = activity.meta_data || {}
    const bits = [meta.content, meta.notes, meta.body, meta.body_preview, meta.summary, meta.subject]
    for (const bit of bits) {
        if (typeof bit === "string" && bit.trim() && bit.trim() !== (activity.description || "").trim()) {
            return bit.trim()
        }
    }
    return ""
}

function CohortDrillDialog({
    metric,
    label,
    filters,
    onClose,
}: {
    metric: string | null
    label: string
    filters: LeadsCohortFilters | undefined
    onClose: () => void
}) {
    const [leads, setLeads] = React.useState<CohortDrillLead[]>([])
    const [loading, setLoading] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)
    const [query, setQuery] = React.useState("")
    const [selectedId, setSelectedId] = React.useState<string | null>(null)
    const [logs, setLogs] = React.useState<Activity[]>([])
    const [logsLoading, setLogsLoading] = React.useState(false)
    const [logFilter, setLogFilter] = React.useState<"all" | "notes" | "calls">("all")

    React.useEffect(() => {
        if (!metric || !filters) return
        let cancelled = false
        setLoading(true)
        setError(null)
        setQuery("")
        setSelectedId(null)
        setLogs([])
        ReportsService.getLeadsCohortDrill(metric, filters)
            .then((data) => {
                if (cancelled) return
                setLeads(data.leads || [])
                setSelectedId(data.leads?.[0]?.id ?? null)
            })
            .catch(() => {
                if (!cancelled) setError("Could not load these leads.")
            })
            .finally(() => {
                if (!cancelled) setLoading(false)
            })
        return () => {
            cancelled = true
        }
    }, [metric, filters])

    React.useEffect(() => {
        if (!selectedId) return
        let cancelled = false
        setLogsLoading(true)
        setLogs([])
        const load = async () => {
            const collected: Activity[] = []
            let page = 1
            let total = 0
            do {
                const response = await ActivityService.getLeadTimeline(selectedId, { page, page_size: 100 })
                total = response.total || 0
                collected.push(...(response.items || []))
                page += 1
            } while (collected.length < total && page <= 15)
            return collected
        }
        load()
            .then((items) => {
                if (!cancelled) setLogs(items)
            })
            .catch(() => {
                if (!cancelled) setLogs([])
            })
            .finally(() => {
                if (!cancelled) setLogsLoading(false)
            })
        return () => {
            cancelled = true
        }
    }, [selectedId])

    const filteredLeads = leads.filter((lead) => {
        const haystack = `${lead.name} ${lead.phone || ""} ${lead.email || ""}`.toLowerCase()
        return haystack.includes(query.trim().toLowerCase())
    })
    const selected = leads.find((lead) => lead.id === selectedId) || null
    const visibleLogs = logs.filter((log) => {
        if (logFilter === "notes") return log.type === "note_added"
        if (logFilter === "calls") return log.type === "call_logged"
        return true
    })

    return (
        <Dialog open={Boolean(metric)} onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent className="flex max-h-[85vh] w-[min(960px,calc(100vw-2rem))] max-w-none flex-col gap-3 overflow-hidden p-4 sm:p-5">
                <DialogHeader>
                    <DialogTitle>{label}</DialogTitle>
                    <DialogDescription>
                        {loading ? "Loading leads…" : `${leads.length.toLocaleString()} leads. Open one to read notes and the full activity log.`}
                    </DialogDescription>
                </DialogHeader>
                {error ? <p className="text-sm text-destructive">{error}</p> : null}
                <div className="grid min-h-0 flex-1 gap-3 md:grid-cols-[280px_1fr]">
                    <div className="flex min-h-0 flex-col gap-2">
                        <input
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder="Search name or phone"
                            className="h-9 rounded-md border bg-background px-3 text-sm"
                        />
                        <div className="min-h-[220px] flex-1 overflow-y-auto rounded-md border">
                            {filteredLeads.length === 0 && !loading ? (
                                <p className="p-3 text-sm text-muted-foreground">No leads in this number.</p>
                            ) : filteredLeads.map((lead) => (
                                <button
                                    key={lead.id}
                                    type="button"
                                    onClick={() => setSelectedId(lead.id)}
                                    className={cn(
                                        "block w-full border-b px-3 py-2 text-left last:border-b-0 hover:bg-muted/60",
                                        lead.id === selectedId && "bg-muted"
                                    )}
                                >
                                    <span className="block truncate text-sm font-medium">{lead.name}</span>
                                    <span className="block truncate text-[11px] text-muted-foreground">
                                        {[lead.phone, lead.stage, lead.repeat_submission ? "Came in again" : null].filter(Boolean).join(" · ")}
                                    </span>
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="flex min-h-0 flex-col gap-2">
                        {selected ? (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <p className="font-medium">{selected.name}</p>
                                    <p className="text-xs text-muted-foreground">
                                        {[selected.phone, selected.email, selected.outcome, selected.stage].filter(Boolean).join(" · ") || "No contact details"}
                                    </p>
                                </div>
                                <Link href={`/leads/${selected.id}`} className="text-sm font-medium text-primary hover:underline">
                                    Open lead
                                </Link>
                            </div>
                        ) : null}
                        <div className="flex gap-1">
                            {(["all", "notes", "calls"] as const).map((key) => (
                                <button
                                    key={key}
                                    type="button"
                                    onClick={() => setLogFilter(key)}
                                    className={cn(
                                        "rounded-md px-2.5 py-1 text-xs font-medium",
                                        logFilter === key ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
                                    )}
                                >
                                    {key === "all" ? "All logs" : key === "notes" ? "Notes" : "Calls"}
                                </button>
                            ))}
                        </div>
                        <div className="min-h-[220px] flex-1 overflow-y-auto rounded-md border">
                            {logsLoading ? (
                                <p className="p-3 text-sm text-muted-foreground">Loading logs…</p>
                            ) : visibleLogs.length === 0 ? (
                                <p className="p-3 text-sm text-muted-foreground">No logs for this view.</p>
                            ) : visibleLogs.map((log) => {
                                const info = ACTIVITY_TYPE_INFO[log.type]
                                const detail = logDetail(log)
                                const who = log.user ? `${log.user.first_name || ""} ${log.user.last_name || ""}`.trim() : ""
                                return (
                                    <div key={log.id} className="border-b px-3 py-2 last:border-b-0">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-xs font-medium">{info?.label || log.type}</span>
                                            <span className="text-[11px] text-muted-foreground">
                                                {log.created_at ? new Date(log.created_at).toLocaleString() : ""}
                                            </span>
                                        </div>
                                        {log.description ? <p className="mt-1 text-sm">{log.description}</p> : null}
                                        {detail ? <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{detail}</p> : null}
                                        {who ? <p className="mt-1 text-[11px] text-muted-foreground">{who}</p> : null}
                                    </div>
                                )
                            })}
                        </div>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}

function downloadCohortCsv(data: LeadCohortAnalysisResponse, periodLabel: string) {
    const lines: string[] = []
    const esc = (v: string | number | null | undefined) => {
        const s = v === null || v === undefined ? "" : String(v)
        return s.includes(",") || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s
    }

    lines.push(`Leads Cohort & BDC Productivity Report (${periodLabel})`)
    lines.push("")
    lines.push("COHORT FUNNEL")
    lines.push("Step,Count,% of Total,% of Previous")
    for (const f of data.funnel) {
        lines.push([esc(f.label), f.count, `${f.pct_of_total}%`, f.pct_of_prev !== null && f.pct_of_prev !== undefined ? `${f.pct_of_prev}%` : ""].join(","))
    }
    lines.push("")
    lines.push(`BDC AGENT PRODUCTIVITY (${data.bdc_mode === "cohort" ? "Cohort Leads Only" : "Work Done in Period"})`)
    lines.push("Agent,Leads Worked,Calls Made,Connected Calls,Connect %,Avg Call Dur (s),Notes,Total Touches,Avg Touches/Lead,Median Speed (min),Stips Leads,Appts Set,Set %,Arrived,Show %,No Show,No Show %,Cancelled,Sold,Sold %")
    for (const b of [...data.bdc_agents, data.bdc_totals]) {
        lines.push(
            [
                esc(b.user_name),
                b.leads_worked,
                b.calls_made,
                b.connected_calls,
                `${b.connect_rate_pct}%`,
                b.avg_call_duration_seconds,
                b.notes_added,
                b.touches_total,
                b.avg_touches_per_lead,
                b.median_speed_to_lead_minutes ?? "",
                b.stips_leads,
                b.appts_scheduled,
                `${b.appt_set_rate_pct}%`,
                b.appts_arrived,
                `${b.show_rate_pct}%`,
                b.appts_no_show,
                `${b.no_show_rate_pct}%`,
                b.appts_cancelled,
                b.sold_leads,
                `${b.sold_rate_pct}%`,
            ].join(",")
        )
    }
    lines.push("")
    lines.push("CAMPAIGN PERFORMANCE MATRIX")
    lines.push("Campaign,Leads,Share %,Worked,Worked %,Interested,Interested %,Stips,Stips %,Partner Sent,Sent %,Appt Set,Appt %,Showed Up,Show %,No Show,No Show %,Sold,Conv %,Lost,Lost %")
    for (const c of data.campaigns) {
        lines.push(
            [
                esc(c.campaign_name),
                c.leads,
                `${c.share_pct}%`,
                c.worked,
                `${c.worked_pct}%`,
                c.interested,
                `${c.interested_pct}%`,
                c.stips,
                `${c.stips_pct}%`,
                c.partner_sent,
                `${c.partner_sent_pct}%`,
                c.appt_set,
                `${c.appt_set_pct}%`,
                c.showed_up,
                `${c.show_rate_pct}%`,
                c.no_show,
                `${c.no_show_pct}%`,
                c.converted,
                `${c.converted_pct}%`,
                c.lost,
                `${c.lost_pct}%`,
            ].join(",")
        )
    }
    lines.push("")
    lines.push("PARTNER STORE MATRIX")
    lines.push("Partner Store,Leads Sent,Share %,Appts Set,Appt %,Showed Up,Show %,No Show,No Show %,Cancelled,Sold,Close % of Showed,Sold % of Sent")
    for (const p of data.partner_stores) {
        lines.push(
            [
                esc(p.partner_store_name),
                p.leads_sent,
                `${p.share_pct}%`,
                p.appt_set,
                `${p.appt_set_pct}%`,
                p.showed_up,
                `${p.show_rate_pct}%`,
                p.no_show,
                `${p.no_show_pct}%`,
                p.cancelled,
                p.sold,
                `${p.close_rate_of_showed_pct}%`,
                `${p.sold_of_sent_pct}%`,
            ].join(",")
        )
    }

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `leads-analysis-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
}

function downloadCohortPdf(data: LeadCohortAnalysisResponse, periodLabel: string) {
    const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" })
    const margin = 36
    let y = 36

    doc.setFontSize(16)
    doc.setFont("helvetica", "bold")
    doc.text("TikunCRM — Leads Cohort & BDC Productivity Report", margin, y)
    y += 16
    doc.setFontSize(9)
    doc.setFont("helvetica", "normal")
    doc.setTextColor(100, 116, 139)
    doc.text(`Period: ${periodLabel}  |  Generated: ${format(new Date(), "MMM d, yyyy h:mm a")}`, margin, y)
    doc.setTextColor(0, 0, 0)
    y += 16

    // Funnel table
    autoTable(doc, {
        startY: y,
        head: [["Funnel Step", "Count", "% of Total", "% of Prev Step"]],
        body: data.funnel.map((f) => [
            f.label,
            String(f.count),
            `${f.pct_of_total.toFixed(1)}%`,
            f.pct_of_prev !== null && f.pct_of_prev !== undefined ? `${f.pct_of_prev.toFixed(1)}%` : "—",
        ]),
        theme: "grid",
        styles: { fontSize: 8 },
        headStyles: { fillColor: [30, 41, 59] },
        margin: { left: margin, right: margin },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 14

    // BDC table
    doc.setFontSize(11)
    doc.setFont("helvetica", "bold")
    doc.text(`Team & BDC Productivity (${data.bdc_mode === "cohort" ? "Cohort Leads Only" : "Work Done in Period"})`, margin, y)
    y += 8
    autoTable(doc, {
        startY: y,
        head: [["Agent", "Worked", "Calls", "Connected", "Notes", "Appts Set", "Arrived", "No Show", "Sold"]],
        body: [...data.bdc_agents, data.bdc_totals].map((b) => [
            b.user_name,
            String(b.leads_worked),
            String(b.calls_made),
            `${b.connected_calls} (${b.connect_rate_pct.toFixed(1)}%)`,
            String(b.notes_added),
            `${b.appts_scheduled} (${b.appt_set_rate_pct.toFixed(1)}%)`,
            `${b.appts_arrived} (${b.show_rate_pct.toFixed(1)}%)`,
            `${b.appts_no_show} (${b.no_show_rate_pct.toFixed(1)}%)`,
            `${b.sold_leads} (${b.sold_rate_pct.toFixed(1)}%)`,
        ]),
        theme: "grid",
        styles: { fontSize: 8 },
        headStyles: { fillColor: [30, 41, 59] },
        margin: { left: margin, right: margin },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 14

    // Campaign table
    doc.setFontSize(11)
    doc.setFont("helvetica", "bold")
    doc.text("Campaign Performance Matrix", margin, y)
    y += 8
    autoTable(doc, {
        startY: y,
        head: [["Campaign", "Leads", "Worked", "Interested", "Stips", "Sent", "Appt Set", "Showed", "Sold"]],
        body: data.campaigns.map((c) => [
            c.campaign_name,
            `${c.leads} (${c.share_pct.toFixed(1)}%)`,
            `${c.worked} (${c.worked_pct.toFixed(1)}%)`,
            `${c.interested} (${c.interested_pct.toFixed(1)}%)`,
            `${c.stips} (${c.stips_pct.toFixed(1)}%)`,
            `${c.partner_sent} (${c.partner_sent_pct.toFixed(1)}%)`,
            `${c.appt_set} (${c.appt_set_pct.toFixed(1)}%)`,
            `${c.showed_up} (${c.show_rate_pct.toFixed(1)}%)`,
            `${c.converted} (${c.converted_pct.toFixed(1)}%)`,
        ]),
        theme: "grid",
        styles: { fontSize: 8 },
        headStyles: { fillColor: [30, 41, 59] },
        margin: { left: margin, right: margin },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 14

    // Partner store table
    doc.setFontSize(11)
    doc.setFont("helvetica", "bold")
    doc.text("Partner Store Matrix", margin, y)
    y += 8
    autoTable(doc, {
        startY: y,
        head: [["Partner Store", "Sent", "Appts Set", "Showed Up", "No Show", "Cancelled", "Sold (Close % / Sent %)"]],
        body: data.partner_stores.map((p) => [
            p.partner_store_name,
            `${p.leads_sent} (${p.share_pct.toFixed(1)}%)`,
            `${p.appt_set} (${p.appt_set_pct.toFixed(1)}%)`,
            `${p.showed_up} (${p.show_rate_pct.toFixed(1)}%)`,
            `${p.no_show} (${p.no_show_pct.toFixed(1)}%)`,
            String(p.cancelled),
            `${p.sold} (${p.close_rate_of_showed_pct.toFixed(1)}% / ${p.sold_of_sent_pct.toFixed(1)}%)`,
        ]),
        theme: "grid",
        styles: { fontSize: 8 },
        headStyles: { fillColor: [30, 41, 59] },
        margin: { left: margin, right: margin },
    })

    doc.save(`leads-analysis-${new Date().toISOString().slice(0, 10)}.pdf`)
}

export interface LeadsAnalysisTabProps {
    orgDealershipId: string | null
    salespersons: Array<{ id: string; first_name: string; last_name: string }>
    bdcAgents: Array<{ id: string; first_name: string; last_name: string }>
    partnerStores: PartnerStore[]
    stages: LeadStage[]
    sharedDateFrom?: string
    sharedDateTo?: string
}

export function LeadsAnalysisTab({
    orgDealershipId,
    salespersons,
    bdcAgents,
    partnerStores,
    stages,
    sharedDateFrom,
    sharedDateTo,
}: LeadsAnalysisTabProps) {
    const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata"
    const { dealershipTimezone } = useDealershipTimezone(orgDealershipId)
    const [dateMode, setDateMode] = React.useState<CohortDateMode>(sharedDateFrom && sharedDateTo ? "range" : "mtd")
    const [dateFrom, setDateFrom] = React.useState<string>(() => sharedDateFrom || getPresetDates("mtd").dateFrom)
    const [dateTo, setDateTo] = React.useState<string>(() => sharedDateTo || getPresetDates("mtd").dateTo)
    const [singleDate, setSingleDate] = React.useState<string>(() => sharedDateTo || getPresetDates("mtd").singleDate)

    React.useEffect(() => {
        if (sharedDateFrom && sharedDateTo) {
            setDateMode("range")
            setDateFrom(sharedDateFrom)
            setDateTo(sharedDateTo)
            setSingleDate(sharedDateTo)
        }
    }, [sharedDateFrom, sharedDateTo])

    const [campaigns, setCampaigns] = React.useState<string[]>([])
    const [selectedBrand, setSelectedBrand] = React.useState<string | null>(null)
    const [expandedCampaigns, setExpandedCampaigns] = React.useState<Set<string>>(new Set())
    const [selectedChangesByCampaign, setSelectedChangesByCampaign] = React.useState<Record<string, string[]>>({})
    const [partnerStoreIds, setPartnerStoreIds] = React.useState<string[]>([])
    const [bdcAgentIds, setBdcAgentIds] = React.useState<string[]>([])
    const [assignedToIds, setAssignedToIds] = React.useState<string[]>([])
    const [sources, setSources] = React.useState<string[]>([])
    const [stageIds, setStageIds] = React.useState<string[]>([])
    const [hasStip, setHasStip] = React.useState<"yes" | "no" | null>(null)
    const [includeReturning, setIncludeReturning] = React.useState<boolean>(true)
    const [drill, setDrill] = React.useState<{ metric: string; label: string; filters: LeadsCohortFilters } | null>(null)
    const [bdcMode, setBdcMode] = React.useState<"activity" | "cohort">("activity")
    const [showInactiveBdc, setShowInactiveBdc] = React.useState<boolean>(false)

    const [campaignSort, setCampaignSort] = React.useState<keyof CampaignMatrixRow>("leads")
    const [campaignSortAsc, setCampaignSortAsc] = React.useState<boolean>(false)

    const [data, setData] = React.useState<LeadCohortAnalysisResponse | null>(null)
    const [loading, setLoading] = React.useState<boolean>(true)
    const [error, setError] = React.useState<string | null>(null)

    const handleDateModeChange = (mode: CohortDateMode) => {
        setDateMode(mode)
        if (mode !== "range" && mode !== "single") {
            const p = getPresetDates(mode)
            setDateFrom(p.dateFrom)
            setDateTo(p.dateTo)
            setSingleDate(p.singleDate)
        }
    }

    const buildQueryFilters = React.useCallback((): LeadsCohortFilters => {
        const filters: LeadsCohortFilters = {
            bdc_mode: bdcMode,
            include_returning: includeReturning,
        }
        if (dateMode === "single" && singleDate) {
            filters.date_from = getDayStartIsoInTimezone(singleDate, DEFAULT_TIMEZONE)
            filters.date_to = getDayEndIsoInTimezone(singleDate, DEFAULT_TIMEZONE)
        } else {
            if (dateFrom) filters.date_from = getDayStartIsoInTimezone(dateFrom, DEFAULT_TIMEZONE)
            if (dateTo) filters.date_to = getDayEndIsoInTimezone(dateTo, DEFAULT_TIMEZONE)
        }
        if (orgDealershipId) filters.dealership_id = orgDealershipId
        if (campaigns.length) filters.campaign = campaigns
        if (partnerStoreIds.length) filters.partner_store_id = partnerStoreIds
        if (bdcAgentIds.length) filters.bdc_agent_id = bdcAgentIds
        if (assignedToIds.length) filters.assigned_to = assignedToIds
        if (sources.length) filters.source = sources
        if (stageIds.length) filters.stage_id = stageIds
        if (hasStip) filters.has_stip = hasStip
        return filters
    }, [
        dateMode,
        singleDate,
        dateFrom,
        dateTo,
        orgDealershipId,
        campaigns,
        partnerStoreIds,
        bdcAgentIds,
        assignedToIds,
        sources,
        stageIds,
        hasStip,
        includeReturning,
        bdcMode,
    ])

    const openDrill = (metric: string, label: string) => {
        setDrill({ metric, label, filters: buildQueryFilters() })
    }

    const fetchData = React.useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            const res = await ReportsService.getLeadsCohortAnalysis(buildQueryFilters())
            setData(res)
        } catch (e: unknown) {
            const msg =
                e && typeof e === "object" && "response" in e
                    ? (e as { response?: { data?: { detail?: string } } }).response?.data?.detail
                    : "Failed to load leads analysis"
            setError(typeof msg === "string" ? msg : "Failed to load leads analysis")
        } finally {
            setLoading(false)
        }
    }, [buildQueryFilters])

    React.useEffect(() => {
        fetchData()
    }, [fetchData])

    const hasActiveSubFilters = Boolean(
        campaigns.length ||
            partnerStoreIds.length ||
            bdcAgentIds.length ||
            assignedToIds.length ||
            sources.length ||
            stageIds.length ||
            hasStip ||
            includeReturning
    )

    const clearSubFilters = () => {
        setCampaigns([])
        setPartnerStoreIds([])
        setBdcAgentIds([])
        setAssignedToIds([])
        setSources([])
        setStageIds([])
        setHasStip(null)
        setIncludeReturning(false)
    }

    const periodLabel = React.useMemo(() => {
        if (dateMode === "single" && singleDate) return singleDate
        if (dateFrom && dateTo) return dateFrom === dateTo ? dateFrom : `${dateFrom} to ${dateTo}`
        return "Selected period"
    }, [dateMode, singleDate, dateFrom, dateTo])

    const sortedCampaigns = React.useMemo(() => {
        if (!data) return []
        const list = selectedBrand
            ? data.campaigns.filter((c) => (c.brand_category || "General") === selectedBrand)
            : [...data.campaigns]
        list.sort((a, b) => {
            const va = a[campaignSort]
            const vb = b[campaignSort]
            if (typeof va === "string" && typeof vb === "string") {
                return campaignSortAsc ? va.localeCompare(vb) : vb.localeCompare(va)
            }
            const na = Number(va) || 0
            const nb = Number(vb) || 0
            return campaignSortAsc ? na - nb : nb - na
        })
        return list
    }, [data, selectedBrand, campaignSort, campaignSortAsc])

    const toggleExpandCampaign = (name: string) => {
        setExpandedCampaigns((prev) => {
            const next = new Set(prev)
            if (next.has(name)) next.delete(name)
            else next.add(name)
            return next
        })
    }

    const availableBrands = React.useMemo(() => {
        if (!data) return []
        if (data.available_brands && data.available_brands.length > 0) return data.available_brands
        return Array.from(new Set(data.campaigns.map((c) => c.brand_category || "General"))).sort()
    }, [data])

    const toggleCampaignSort = (col: keyof CampaignMatrixRow) => {
        if (campaignSort === col) {
            setCampaignSortAsc((prev) => !prev)
        } else {
            setCampaignSort(col)
            setCampaignSortAsc(false)
        }
    }

    const visibleBdcAgents = React.useMemo(() => {
        if (!data) return []
        if (showInactiveBdc) return data.bdc_agents
        const active = data.bdc_agents.filter(
            (b) => b.leads_worked > 0 || b.calls_made > 0 || b.appts_scheduled > 0 || b.notes_added > 0
        )
        return active.length > 0 ? active : data.bdc_agents
    }, [data, showInactiveBdc])

    const hiddenBdcCount = (data?.bdc_agents.length ?? 0) - visibleBdcAgents.length

    return (
        <div className="space-y-6">
            {/* Filters Card */}
            <Card>
                <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <Filter className="h-4 w-4 text-muted-foreground" />
                            <CardTitle className="text-base">Leads Analysis Filters</CardTitle>
                            <Badge variant="secondary" className="text-xs font-normal">
                                {periodLabel}
                            </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            {hasActiveSubFilters && (
                                <Button variant="ghost" size="sm" onClick={clearSubFilters}>
                                    <X className="h-3.5 w-3.5 mr-1" />
                                    Clear Filters
                                </Button>
                            )}
                            {data && (
                                <>
                                    <Button variant="outline" size="sm" onClick={() => downloadCohortCsv(data, periodLabel)}>
                                        <Download className="h-3.5 w-3.5 mr-1.5" />
                                        CSV
                                    </Button>
                                    <Button variant="outline" size="sm" onClick={() => downloadCohortPdf(data, periodLabel)}>
                                        <Download className="h-3.5 w-3.5 mr-1.5" />
                                        PDF
                                    </Button>
                                </>
                            )}
                            <Button size="sm" onClick={fetchData} disabled={loading}>
                                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />}
                                Refresh
                            </Button>
                        </div>
                    </div>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="flex flex-wrap items-center gap-3">
                        {!(sharedDateFrom && sharedDateTo) && (
                            <>
                                <div className="flex flex-col gap-1">
                                    <label className="text-xs text-muted-foreground">Period</label>
                                    <Select value={dateMode} onValueChange={(v) => handleDateModeChange(v as CohortDateMode)}>
                                        <SelectTrigger className="w-[155px] h-9">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="today">Today</SelectItem>
                                            <SelectItem value="yesterday">Yesterday</SelectItem>
                                            <SelectItem value="last_7">Last 7 days</SelectItem>
                                            <SelectItem value="mtd">This month (MTD)</SelectItem>
                                            <SelectItem value="last_month">Last month</SelectItem>
                                            <SelectItem value="range">Custom range</SelectItem>
                                            <SelectItem value="single">Single date</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>

                                {dateMode === "single" ? (
                                    <div className="flex flex-col gap-1">
                                        <label className="text-xs text-muted-foreground">Date</label>
                                        <input
                                            type="date"
                                            value={singleDate}
                                            onChange={(e) => setSingleDate(e.target.value)}
                                            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                                        />
                                    </div>
                                ) : (
                                    <>
                                        <div className="flex flex-col gap-1">
                                            <label className="text-xs text-muted-foreground">From</label>
                                            <input
                                                type="date"
                                                value={dateFrom}
                                                onChange={(e) => {
                                                    setDateFrom(e.target.value)
                                                    if (dateMode !== "range") setDateMode("range")
                                                }}
                                                className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                                            />
                                        </div>
                                        <div className="flex flex-col gap-1">
                                            <label className="text-xs text-muted-foreground">To</label>
                                            <input
                                                type="date"
                                                value={dateTo}
                                                onChange={(e) => {
                                                    setDateTo(e.target.value)
                                                    if (dateMode !== "range") setDateMode("range")
                                                }}
                                                className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                                            />
                                        </div>
                                    </>
                                )}
                            </>
                        )}

                        <AdvancedFiltersMenu
                            align="start"
                            contentClassName="w-[min(92vw,480px)]"
                            activeCount={
                                (campaigns.length > 0 ? 1 : 0) +
                                (partnerStoreIds.length > 0 ? 1 : 0) +
                                (bdcAgentIds.length > 0 ? 1 : 0) +
                                (assignedToIds.length > 0 ? 1 : 0) +
                                (sources.length > 0 ? 1 : 0) +
                                (stageIds.length > 0 ? 1 : 0) +
                                (hasStip ? 1 : 0) +
                                (!includeReturning ? 1 : 0)
                            }
                            onReset={() => {
                                setCampaigns([])
                                setPartnerStoreIds([])
                                setBdcAgentIds([])
                                setAssignedToIds([])
                                setSources([])
                                setStageIds([])
                                setHasStip(null)
                                setIncludeReturning(true)
                            }}
                        >
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <MultiFilterSelect
                                    label="Campaign"
                                    emptyLabel="All campaigns"
                                    className="w-full"
                                    options={
                                        data?.available_campaign_options && data.available_campaign_options.length > 0
                                            ? data.available_campaign_options.map((opt) => ({
                                                  value: opt.name,
                                                  label: opt.name,
                                                  muted: !opt.is_active,
                                                  dotColor: opt.is_active ? "emerald" : "muted",
                                                  badge: opt.is_active ? undefined : "Inactive",
                                              }))
                                            : (data?.available_campaigns ?? []).map((name) => ({ value: name, label: name }))
                                    }
                                    selected={campaigns}
                                    onChange={setCampaigns}
                                />

                                <MultiFilterSelect
                                    label="Partner Store"
                                    emptyLabel="All stores"
                                    className="w-full"
                                    options={partnerStores.map((ps) => ({
                                        value: ps.id,
                                        label: ps.brand ? `${ps.name} (${ps.brand})` : ps.name,
                                    }))}
                                    selected={partnerStoreIds}
                                    onChange={setPartnerStoreIds}
                                />

                                {bdcAgents.length > 0 && (
                                    <MultiFilterSelect
                                        label="BDC Agent"
                                        emptyLabel="All BDC"
                                        className="w-full"
                                        options={bdcAgents.map((agent) => ({
                                            value: agent.id,
                                            label: `${agent.first_name} ${agent.last_name}`.trim(),
                                        }))}
                                        selected={bdcAgentIds}
                                        onChange={setBdcAgentIds}
                                    />
                                )}

                                <MultiFilterSelect
                                    label="Salesperson"
                                    emptyLabel="All"
                                    className="w-full"
                                    options={salespersons.map((person) => ({
                                        value: person.id,
                                        label: `${person.first_name} ${person.last_name}`.trim(),
                                    }))}
                                    selected={assignedToIds}
                                    onChange={setAssignedToIds}
                                />

                                <MultiFilterSelect
                                    label="Source"
                                    emptyLabel="All sources"
                                    className="w-full"
                                    options={LEAD_SOURCES}
                                    selected={sources}
                                    onChange={setSources}
                                />

                                <MultiFilterSelect
                                    label="Stage"
                                    emptyLabel="All stages"
                                    className="w-full"
                                    options={stages.map((stage) => ({ value: stage.id, label: stage.display_name }))}
                                    selected={stageIds}
                                    onChange={setStageIds}
                                />

                                <FilterField label="Stips">
                                    <Select value={hasStip ?? "all"} onValueChange={(v) => setHasStip(v === "all" ? null : (v as "yes" | "no"))}>
                                        <SelectTrigger className="w-full h-9">
                                            <SelectValue placeholder="All" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All leads</SelectItem>
                                            <SelectItem value="yes">Has stip</SelectItem>
                                            <SelectItem value="no">No stip</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </FilterField>
                            </div>

                            <label className="inline-flex items-center gap-2 pt-1 text-xs text-muted-foreground cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    checked={includeReturning}
                                    onChange={(e) => setIncludeReturning(e.target.checked)}
                                    className="rounded border-input"
                                />
                                Count repeat submissions
                            </label>
                        </AdvancedFiltersMenu>
                    </div>
                </CardContent>
            </Card>

            {error && (
                <Card className="border-destructive">
                    <CardContent className="py-4 text-sm text-destructive">{error}</CardContent>
                </Card>
            )}

            {loading && !data ? (
                <div className="flex items-center justify-center py-20">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                </div>
            ) : data ? (
                <>
                    {/* Section 1: Lead Cohort KPI Strip */}
                    <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h2 className="text-lg font-semibold">Lead Cohort Overview</h2>
                                <p className="text-xs text-muted-foreground">
                                    Leads from {periodLabel}, midnight to midnight in {browserTimezone}.
                                    {includeReturning
                                        ? " Includes people who already existed and submitted again."
                                        : " Repeat submissions are not included."}
                                    {" "}Dealership clock is {dealershipTimezone}.
                                </p>
                            </div>
                            <div className="flex items-center gap-4 text-xs text-muted-foreground">
                                <span className="inline-flex items-center gap-1">
                                    <Clock className="h-3.5 w-3.5" />
                                    Median speed-to-lead:{" "}
                                    <strong className="text-foreground">
                                        {formatMinutes(data.summary.median_speed_to_lead_minutes)}
                                    </strong>
                                </span>
                                <span>
                                    Avg days to appt:{" "}
                                    <strong className="text-foreground">
                                        {data.summary.avg_days_to_appointment !== null && data.summary.avg_days_to_appointment !== undefined
                                            ? `${data.summary.avg_days_to_appointment}d`
                                            : "—"}
                                    </strong>
                                </span>
                            </div>
                        </div>

                        <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-5">
                            <KpiTile
                                title="Customers"
                                value={data.summary.total_leads}
                                pct={data.summary.total_leads > 0 ? 100 : 0}
                                sub={`${data.summary.active_leads} active · ${data.summary.lost_leads} lost (${formatPct(data.summary.lost_pct)})`}
                                icon={Users}
                                accent="primary"
                                onClick={() => openDrill("total", "Customers")}
                            />
                            <KpiTile
                                title="Worked / Contacted"
                                value={data.summary.worked_leads}
                                pct={data.summary.worked_pct}
                                sub={`${data.summary.untouched_leads} untouched (${formatPct(data.summary.untouched_pct)})`}
                                icon={PhoneCall}
                                accent={data.summary.untouched_pct > 15 ? "warn" : "good"}
                                onClick={() => openDrill("worked", "Worked / Contacted")}
                            />
                            <KpiTile
                                title="Interested / Engaged"
                                value={data.summary.interested_leads}
                                pct={data.summary.interested_pct}
                                sub={`${formatPct(data.summary.interested_of_worked_pct)} of worked leads`}
                                icon={TrendingUp}
                                onClick={() => openDrill("interested", "Interested / Engaged")}
                            />
                            <KpiTile
                                title="Stips Uploaded"
                                value={data.summary.stips_leads}
                                pct={data.summary.stips_pct}
                                sub={`${formatPct(data.summary.stips_of_interested_pct)} of interested`}
                                icon={FileCheck}
                                onClick={() => openDrill("stips", "Stips Uploaded")}
                            />
                            <KpiTile
                                title="Sent to Partner Store"
                                value={data.summary.partner_sent_leads}
                                pct={data.summary.partner_sent_pct}
                                sub="Connected to a partner dealership"
                                icon={Store}
                                onClick={() => openDrill("partner_sent", "Sent to Partner Store")}
                            />
                            <KpiTile
                                title="Appointment Set"
                                value={data.summary.appointment_set_leads}
                                pct={data.summary.appointment_set_pct}
                                sub={`${data.appointments.total_appointments} total appts booked`}
                                icon={CalendarCheck}
                                onClick={() => openDrill("appt_set", "Appointment Set")}
                            />
                            <KpiTile
                                title="Showed Up (Arrived)"
                                value={data.summary.showed_up_leads}
                                pct={data.summary.show_rate_pct}
                                sub={`Show rate of appt set · ${formatPct(data.summary.showed_up_pct)} of leads`}
                                icon={UserCheck}
                                accent="good"
                                onClick={() => openDrill("showed_up", "Showed Up (Arrived)")}
                            />
                            <KpiTile
                                title="No Show"
                                value={data.summary.no_show_leads}
                                pct={data.summary.no_show_pct}
                                sub="% of leads with appointment set"
                                icon={AlertCircle}
                                accent={data.summary.no_show_pct > 35 ? "warn" : "default"}
                                onClick={() => openDrill("no_show", "No Show")}
                            />
                            <KpiTile
                                title="Converted / Sold"
                                value={data.summary.converted_leads}
                                pct={data.summary.converted_pct}
                                sub={`Close rate of showed up: ${formatPct(data.summary.close_rate_of_showed_pct)}`}
                                icon={CheckCircle2}
                                accent="good"
                                onClick={() => openDrill("converted", "Converted / Sold")}
                            />
                            <KpiTile
                                title="Untouched Leads"
                                value={data.summary.untouched_leads}
                                pct={data.summary.untouched_pct}
                                sub="No call, note, or message yet"
                                icon={AlertCircle}
                                accent={data.summary.untouched_leads > 0 ? "bad" : "good"}
                                onClick={() => openDrill("untouched", "Untouched Leads")}
                            />
                        </div>

                        {/* Visual Cohort Funnel */}
                        <Card>
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Conversion Funnel</CardTitle>
                                <CardDescription>
                                    Distinct leads moving from arrival to sale, with share of total cohort and step-to-step conversion.
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="space-y-2.5">
                                {data.funnel.map((step) => (
                                    <button
                                        key={step.key}
                                        type="button"
                                        onClick={() => openDrill(step.key, step.label)}
                                        className="grid w-full grid-cols-12 items-center gap-3 rounded-md px-1 py-1 text-left text-sm hover:bg-muted/50"
                                    >
                                        <div className="col-span-4 sm:col-span-3 truncate font-medium">
                                            {step.label}
                                        </div>
                                        <div className="col-span-5 sm:col-span-6">
                                            <div className="h-5 w-full rounded bg-muted/60 overflow-hidden">
                                                <div
                                                    className={cn(
                                                        "h-full rounded transition-all duration-300",
                                                        step.key === "converted"
                                                            ? "bg-emerald-500"
                                                            : step.key === "showed_up"
                                                                ? "bg-teal-500"
                                                                : step.key === "appt_set"
                                                                    ? "bg-blue-500"
                                                                    : "bg-primary/80"
                                                    )}
                                                    style={{ width: `${Math.max(step.count > 0 ? 2 : 0, Math.min(100, step.pct_of_total))}%` }}
                                                />
                                            </div>
                                        </div>
                                        <div className="col-span-3 flex items-center justify-end gap-2 tabular-nums">
                                            <span className="font-semibold">{step.count.toLocaleString()}</span>
                                            <PctBadge value={step.pct_of_total} />
                                            {step.pct_of_prev !== null && step.pct_of_prev !== undefined && (
                                                <span className="hidden md:inline text-[11px] text-muted-foreground w-[54px] text-right">
                                                    step {step.pct_of_prev.toFixed(0)}%
                                                </span>
                                            )}
                                        </div>
                                    </button>
                                ))}
                            </CardContent>
                        </Card>

                        {/* Visual Cohort Charts — Campaigns, Brand Mix, Stages & Appointment Outcomes */}
                        <div className="grid gap-4 lg:grid-cols-2">
                            <Card className="border-border/70 shadow-sm">
                                <CardHeader className="pb-2">
                                    <CardTitle className="text-base">Top Campaigns Performance</CardTitle>
                                    <CardDescription>
                                        Customers, appointments set, showed up, and sold for top campaigns
                                    </CardDescription>
                                </CardHeader>
                                <CardContent>
                                    {data.campaigns.length > 0 ? (
                                        <AnalyticsBarChart
                                            data={data.campaigns.slice(0, 7).map((c) => ({
                                                Campaign: c.campaign_name.length > 18 ? `${c.campaign_name.slice(0, 17)}…` : c.campaign_name,
                                                Customers: c.leads,
                                                "Appt Set": c.appt_set,
                                                Showed: c.showed_up,
                                                Sold: c.converted,
                                            }))}
                                            index="Campaign"
                                            categories={["Customers", "Appt Set", "Showed", "Sold"]}
                                            colors={["slate", "blue", "amber", "emerald"]}
                                            height={260}
                                        />
                                    ) : (
                                        <p className="text-sm text-muted-foreground py-8 text-center">No campaign data in this period</p>
                                    )}
                                </CardContent>
                            </Card>

                            <Card className="border-border/70 shadow-sm">
                                <CardHeader className="pb-2">
                                    <CardTitle className="text-base">Customers by Brand / Category</CardTitle>
                                    <CardDescription>Share of incoming customers across campaign brands</CardDescription>
                                </CardHeader>
                                <CardContent>
                                    {data.campaigns.length > 0 ? (
                                        <AnalyticsDonutChart
                                            data={Object.entries(
                                                data.campaigns.reduce<Record<string, number>>((acc, c) => {
                                                    const b = c.brand_category || "General"
                                                    acc[b] = (acc[b] || 0) + c.leads
                                                    return acc
                                                }, {})
                                            )
                                                .sort((a, b) => b[1] - a[1])
                                                .map(([name, value]) => ({ name, value }))}
                                            colors={["blue", "emerald", "amber", "violet", "rose", "cyan", "orange"]}
                                            height={230}
                                            centerLabel="Customers"
                                        />
                                    ) : (
                                        <p className="text-sm text-muted-foreground py-8 text-center">No brand data in this period</p>
                                    )}
                                </CardContent>
                            </Card>

                            <Card className="border-border/70 shadow-sm">
                                <CardHeader className="pb-2">
                                    <CardTitle className="text-base">Pipeline Stage Distribution</CardTitle>
                                    <CardDescription>Where this cohort&apos;s customers sit right now</CardDescription>
                                </CardHeader>
                                <CardContent>
                                    <AnalyticsDonutChart
                                        data={data.stages.map((st) => ({
                                            name: st.display_name,
                                            value: st.count,
                                            color: st.color || undefined,
                                        }))}
                                        colors={["blue", "emerald", "amber", "violet", "rose", "cyan", "orange"]}
                                        height={220}
                                        centerLabel="Stages"
                                    />
                                </CardContent>
                            </Card>

                            <Card className="border-border/70 shadow-sm">
                                <CardHeader className="pb-2">
                                    <CardTitle className="text-base">Appointment Outcomes</CardTitle>
                                    <CardDescription>Show-up, no-show, cancelled, and rescheduled mix</CardDescription>
                                </CardHeader>
                                <CardContent>
                                    <AnalyticsDonutChart
                                        data={data.appointments.by_status.map((st) => ({
                                            name: st.label,
                                            value: st.count,
                                        }))}
                                        colors={["emerald", "blue", "rose", "amber", "violet", "slate"]}
                                        height={220}
                                        centerLabel="Appts"
                                    />
                                </CardContent>
                            </Card>
                        </div>
                    </div>

                    {/* Section 2: Team & BDC Productivity Matrix */}
                    <Card>
                        <CardHeader className="pb-3">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div>
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <Users className="h-4 w-4" />
                                        Team &amp; BDC Productivity
                                    </CardTitle>
                                    <CardDescription>
                                        {bdcMode === "activity"
                                            ? "Calls, notes, and appointments each team member (BDC, managers, admins, salespersons) logged during this period. Sold is the cohort leads marked converted."
                                            : "Each team member's work on leads that arrived during this period. Sold is those cohort leads marked converted."}
                                    </CardDescription>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    <div className="inline-flex rounded-md border bg-muted p-0.5 text-xs">
                                        <button
                                            type="button"
                                            onClick={() => setBdcMode("activity")}
                                            className={cn(
                                                "rounded px-2.5 py-1 font-medium transition-colors",
                                                bdcMode === "activity"
                                                    ? "bg-background text-foreground shadow-sm"
                                                    : "text-muted-foreground hover:text-foreground"
                                            )}
                                        >
                                            Work Done in Period
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setBdcMode("cohort")}
                                            className={cn(
                                                "rounded px-2.5 py-1 font-medium transition-colors",
                                                bdcMode === "cohort"
                                                    ? "bg-background text-foreground shadow-sm"
                                                    : "text-muted-foreground hover:text-foreground"
                                            )}
                                        >
                                            Cohort Leads Only
                                        </button>
                                    </div>
                                    {hiddenBdcCount > 0 && (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-7 text-xs"
                                            onClick={() => setShowInactiveBdc((v) => !v)}
                                        >
                                            {showInactiveBdc ? "Hide 0-activity" : `Show all (+${hiddenBdcCount})`}
                                        </Button>
                                    )}
                                </div>
                            </div>
                        </CardHeader>
                        <CardContent>
                            <div className="overflow-x-auto">
                                <Table>
                                    <TableHeader>
                                        <TableRow className="bg-muted/50">
                                            <TableHead>Team Member</TableHead>
                                            <TableHead className="text-right">Leads Worked</TableHead>
                                            <TableHead className="text-right">Calls Made</TableHead>
                                            <TableHead className="text-right">Connected</TableHead>
                                            <TableHead className="text-right">Avg Dur.</TableHead>
                                            <TableHead className="text-right">Notes</TableHead>
                                            <TableHead className="text-right">Touches / Lead</TableHead>
                                            <TableHead className="text-right">Med. Speed</TableHead>
                                            <TableHead className="text-right">Stips</TableHead>
                                            <TableHead className="text-right">Appts Set</TableHead>
                                            <TableHead className="text-right">Arrived (Show %)</TableHead>
                                            <TableHead className="text-right">No Show</TableHead>
                                            <TableHead className="text-right">Sold</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {visibleBdcAgents.length === 0 ? (
                                            <TableEmpty title="No team members found" description="No team members match the current filter." />
                                        ) : (
                                            <>
                                                {visibleBdcAgents.map((row) => (
                                                    <TableRow
                                                        key={row.user_id}
                                                        className={cn(
                                                            "cursor-pointer hover:bg-muted/40",
                                                            (bdcAgentIds.includes(row.user_id) || assignedToIds.includes(row.user_id)) && "bg-primary/5"
                                                        )}
                                                        onClick={() => {
                                                            if (row.role === "BDC") {
                                                                setBdcAgentIds((prev) => toggleValue(prev, row.user_id))
                                                            } else {
                                                                setAssignedToIds((prev) => toggleValue(prev, row.user_id))
                                                            }
                                                        }}
                                                    >
                                                        <TableCell className="font-medium whitespace-nowrap">
                                                            <div className="flex items-center gap-1.5">
                                                                <span>{row.user_name}</span>
                                                                {row.role && (
                                                                    <Badge variant="outline" className="text-[10px] font-normal px-1.5 py-0 h-4">
                                                                        {row.role}
                                                                    </Badge>
                                                                )}
                                                            </div>
                                                            {row.email && (
                                                                <div className="text-[11px] text-muted-foreground">{row.email}</div>
                                                            )}
                                                        </TableCell>
                                                        <TableCell className="text-right font-semibold tabular-nums">
                                                            {row.leads_worked.toLocaleString()}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums">
                                                            {row.calls_made.toLocaleString()}
                                                        </TableCell>
                                                        <TableCell className="text-right">
                                                            <CountWithPct
                                                                count={row.connected_calls}
                                                                pct={row.connect_rate_pct}
                                                                tone={row.connect_rate_pct >= 40 ? "good" : "neutral"}
                                                            />
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                                                            {formatDuration(row.avg_call_duration_seconds)}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums">
                                                            {row.notes_added.toLocaleString()}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums text-xs">
                                                            {row.touches_total.toLocaleString()}{" "}
                                                            <span className="text-muted-foreground">({row.avg_touches_per_lead.toFixed(1)})</span>
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums text-xs">
                                                            {formatMinutes(row.median_speed_to_lead_minutes)}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums">
                                                            {row.stips_leads.toLocaleString()}
                                                        </TableCell>
                                                        <TableCell className="text-right">
                                                            <CountWithPct count={row.appts_scheduled} pct={row.appt_set_rate_pct} />
                                                        </TableCell>
                                                        <TableCell className="text-right">
                                                            <CountWithPct
                                                                count={row.appts_arrived}
                                                                pct={row.show_rate_pct}
                                                                tone={row.show_rate_pct >= 50 ? "good" : row.appts_arrived > 0 ? "warn" : "neutral"}
                                                            />
                                                        </TableCell>
                                                        <TableCell className="text-right">
                                                            <CountWithPct
                                                                count={row.appts_no_show}
                                                                pct={row.no_show_rate_pct}
                                                                tone={row.no_show_rate_pct >= 40 ? "bad" : "neutral"}
                                                            />
                                                        </TableCell>
                                                        <TableCell className="text-right">
                                                            <CountWithPct
                                                                count={row.sold_leads}
                                                                pct={row.sold_rate_pct}
                                                                tone={row.sold_leads > 0 ? "good" : "neutral"}
                                                            />
                                                        </TableCell>
                                                    </TableRow>
                                                ))}
                                                <TableRow className="bg-muted/60 font-semibold border-t-2">
                                                    <TableCell>{data.bdc_totals.user_name}</TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {data.bdc_totals.leads_worked.toLocaleString()}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {data.bdc_totals.calls_made.toLocaleString()}
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={data.bdc_totals.connected_calls}
                                                            pct={data.bdc_totals.connect_rate_pct}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums text-xs">
                                                        {formatDuration(data.bdc_totals.avg_call_duration_seconds)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {data.bdc_totals.notes_added.toLocaleString()}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums text-xs">
                                                        {data.bdc_totals.touches_total.toLocaleString()} ({data.bdc_totals.avg_touches_per_lead.toFixed(1)})
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums text-xs">
                                                        {formatMinutes(data.bdc_totals.median_speed_to_lead_minutes)}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {data.bdc_totals.stips_leads.toLocaleString()}
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={data.bdc_totals.appts_scheduled}
                                                            pct={data.bdc_totals.appt_set_rate_pct}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={data.bdc_totals.appts_arrived}
                                                            pct={data.bdc_totals.show_rate_pct}
                                                            tone="good"
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={data.bdc_totals.appts_no_show}
                                                            pct={data.bdc_totals.no_show_rate_pct}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={data.bdc_totals.sold_leads}
                                                            pct={data.bdc_totals.sold_rate_pct}
                                                            tone="good"
                                                        />
                                                    </TableCell>
                                                </TableRow>
                                            </>
                                        )}
                                    </TableBody>
                                </Table>
                            </div>
                        </CardContent>
                    </Card>

                    {/* Section 3: Campaign Performance Matrix */}
                    <Card>
                        <CardHeader className="pb-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <Megaphone className="h-4 w-4" />
                                        Campaign Performance Matrix
                                    </CardTitle>
                                    <CardDescription>
                                        Active campaigns that brought customers in this period. Expand any row for message, stores sold, and customers; click a row to filter.
                                    </CardDescription>
                                </div>
                                {campaigns.length > 0 && (
                                    <Badge variant="secondary" className="gap-1">
                                        {campaigns.length === 1 ? `Campaign: ${campaigns[0]}` : `${campaigns.length} campaigns`}
                                        <button type="button" onClick={() => setCampaigns([])} aria-label="Clear campaign filter">
                                            <X className="h-3 w-3" />
                                        </button>
                                    </Badge>
                                )}
                            </div>
                            {availableBrands.length > 1 && (
                                <div className="flex flex-wrap items-center gap-1.5 pt-2">
                                    <span className="text-xs text-muted-foreground mr-1">Brand / Category:</span>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant={selectedBrand === null ? "default" : "outline"}
                                        className="h-6 px-2.5 text-xs"
                                        onClick={() => {
                                            setSelectedBrand(null)
                                            setCampaigns([])
                                        }}
                                    >
                                        All
                                    </Button>
                                    {availableBrands.map((brand) => {
                                        const active = selectedBrand === brand
                                        return (
                                            <Button
                                                key={brand}
                                                type="button"
                                                size="sm"
                                                variant={active ? "default" : "outline"}
                                                className="h-6 px-2.5 text-xs"
                                                onClick={() => {
                                                    if (active) {
                                                        setSelectedBrand(null)
                                                        setCampaigns([])
                                                    } else {
                                                        setSelectedBrand(brand)
                                                        const brandCampaigns = (data?.campaigns || [])
                                                            .filter((c) => (c.brand_category || "General") === brand)
                                                            .map((c) => c.campaign_name)
                                                        if (brandCampaigns.length > 0) {
                                                            setCampaigns(brandCampaigns)
                                                        }
                                                    }
                                                }}
                                            >
                                                {brand}
                                            </Button>
                                        )
                                    })}
                                </div>
                            )}
                        </CardHeader>
                        <CardContent>
                            <div className="overflow-x-auto">
                                <Table>
                                    <TableHeader>
                                        <TableRow className="bg-muted/50">
                                            <TableHead>
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("campaign_name")}>
                                                    Campaign <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("leads")}>
                                                    Leads (% share) <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right">Worked</TableHead>
                                            <TableHead className="text-right">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("interested_pct")}>
                                                    Interested <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("stips")}>
                                                    Stips <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right">Sent to Store</TableHead>
                                            <TableHead className="text-right">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("appt_set")}>
                                                    Appt Set <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("show_rate_pct")}>
                                                    Showed (Show %) <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right">No Show</TableHead>
                                            <TableHead className="text-right">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("converted")}>
                                                    Sold (Conv %) <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right">Lost</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {sortedCampaigns.length === 0 ? (
                                            <TableEmpty title="No leads in this period" description="Try expanding the date range or clearing filters." />
                                        ) : (
                                            sortedCampaigns.map((row) => {
                                                const isExpanded = expandedCampaigns.has(row.campaign_name)
                                                return (
                                                <React.Fragment key={row.campaign_name}>
                                                <TableRow
                                                    className={cn(
                                                        "cursor-pointer hover:bg-muted/40",
                                                        campaigns.includes(row.campaign_name) && "bg-primary/5"
                                                    )}
                                                    onClick={() => setCampaigns((prev) => toggleValue(prev, row.campaign_name))}
                                                >
                                                    <TableCell className="font-medium max-w-[260px]" title={row.campaign_name}>
                                                        <div className="flex items-center gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation()
                                                                    toggleExpandCampaign(row.campaign_name)
                                                                }}
                                                                className="p-0.5 rounded hover:bg-muted shrink-0"
                                                                aria-label={isExpanded ? "Collapse campaign details" : "Expand campaign details"}
                                                            >
                                                                {isExpanded ? (
                                                                    <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                                                                ) : (
                                                                    <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                                                                )}
                                                            </button>
                                                            <span
                                                                className={cn(
                                                                    "h-2 w-2 shrink-0 rounded-full",
                                                                    row.is_active === false
                                                                        ? "bg-muted-foreground/40"
                                                                        : "bg-emerald-500"
                                                                )}
                                                                title={row.is_active === false ? "Inactive / past campaign" : "Active campaign"}
                                                            />
                                                            <span
                                                                className={cn(
                                                                    "truncate",
                                                                    row.is_active === false && "text-muted-foreground"
                                                                )}
                                                            >
                                                                {row.campaign_name}
                                                            </span>
                                                            {row.is_active === false && (
                                                                <Badge
                                                                    variant="secondary"
                                                                    className="text-[10px] px-1.5 py-0 h-4 shrink-0 bg-muted text-muted-foreground border-0"
                                                                >
                                                                    Inactive
                                                                </Badge>
                                                            )}
                                                            {row.brand_category && (
                                                                <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 shrink-0">
                                                                    {row.brand_category}
                                                                </Badge>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct count={row.leads} pct={row.share_pct} />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct count={row.worked} pct={row.worked_pct} />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.interested}
                                                            pct={row.interested_pct}
                                                            tone={row.interested_pct >= 30 ? "good" : "neutral"}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct count={row.stips} pct={row.stips_pct} />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct count={row.partner_sent} pct={row.partner_sent_pct} />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct count={row.appt_set} pct={row.appt_set_pct} />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.showed_up}
                                                            pct={row.show_rate_pct}
                                                            tone={row.show_rate_pct >= 50 ? "good" : row.showed_up > 0 ? "warn" : "neutral"}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.no_show}
                                                            pct={row.no_show_pct}
                                                            tone={row.no_show_pct >= 40 ? "bad" : "neutral"}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.converted}
                                                            pct={row.converted_pct}
                                                            tone={row.converted > 0 ? "good" : "neutral"}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct count={row.lost} pct={row.lost_pct} />
                                                    </TableCell>
                                                </TableRow>
                                                {isExpanded && (
                                                    <TableRow className="bg-muted/20 hover:bg-muted/20">
                                                        <TableCell colSpan={11} className="p-4">
                                                            <div className="space-y-3">
                                                                {row.targeting_message && (
                                                                    <div className="text-xs">
                                                                        <span className="font-semibold text-muted-foreground uppercase tracking-wide">Campaign Message / Audience: </span>
                                                                        <span className="text-foreground">{row.targeting_message}</span>
                                                                    </div>
                                                                )}

                                                                {/* Campaign Change History & Multi-Select Leads Matrix */}
                                                                <div
                                                                    className="rounded-lg border bg-background p-3 space-y-3"
                                                                    onClick={(e) => e.stopPropagation()}
                                                                >
                                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                                        <div className="flex items-center gap-2">
                                                                            <History className="h-3.5 w-3.5 text-muted-foreground" />
                                                                            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                                                                Change History ({row.change_history?.length ?? 0})
                                                                            </span>
                                                                            <span className="text-[11px] text-muted-foreground">
                                                                                Select one or multiple changes to compare their Leads Matrix
                                                                            </span>
                                                                        </div>
                                                                        <div className="flex items-center gap-2">
                                                                            {row.change_history && row.change_history.length > 0 && (
                                                                                <>
                                                                                    <Button
                                                                                        type="button"
                                                                                        variant="ghost"
                                                                                        size="sm"
                                                                                        className="h-6 px-2 text-xs"
                                                                                        onClick={() =>
                                                                                            setSelectedChangesByCampaign((prev) => ({
                                                                                                ...prev,
                                                                                                [row.campaign_name]: (row.change_history || []).map((ch) => ch.change_log_id),
                                                                                            }))
                                                                                        }
                                                                                    >
                                                                                        Select all
                                                                                    </Button>
                                                                                    {(selectedChangesByCampaign[row.campaign_name]?.length ?? 0) > 0 && (
                                                                                        <Button
                                                                                            type="button"
                                                                                            variant="ghost"
                                                                                            size="sm"
                                                                                            className="h-6 px-2 text-xs text-muted-foreground"
                                                                                            onClick={() =>
                                                                                                setSelectedChangesByCampaign((prev) => ({
                                                                                                    ...prev,
                                                                                                    [row.campaign_name]: [],
                                                                                                }))
                                                                                            }
                                                                                        >
                                                                                            Clear
                                                                                        </Button>
                                                                                    )}
                                                                                </>
                                                                            )}
                                                                            {row.campaign_mapping_id && (
                                                                                <Link
                                                                                    href={`/settings/campaign-mappings/${row.campaign_mapping_id}`}
                                                                                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                                                                                >
                                                                                    Manage campaign
                                                                                    <ExternalLink className="h-3 w-3" />
                                                                                </Link>
                                                                            )}
                                                                        </div>
                                                                    </div>

                                                                    {!row.change_history || row.change_history.length === 0 ? (
                                                                        <p className="text-xs text-muted-foreground">
                                                                            No changes logged for this campaign yet. Open Manage campaign to log changes with dates and reasons.
                                                                        </p>
                                                                    ) : (() => {
                                                                        const selectedIds = selectedChangesByCampaign[row.campaign_name] || []
                                                                        const selectedSet = new Set(selectedIds)
                                                                        const selectedRows = row.change_history.filter((ch) => selectedSet.has(ch.change_log_id))

                                                                        const toggleChange = (id: string) => {
                                                                            setSelectedChangesByCampaign((prev) => {
                                                                                const cur = prev[row.campaign_name] || []
                                                                                const next = cur.includes(id)
                                                                                    ? cur.filter((x) => x !== id)
                                                                                    : [...cur, id]
                                                                                return { ...prev, [row.campaign_name]: next }
                                                                            })
                                                                        }

                                                                        const fmtShortDate = (iso: string) => {
                                                                            try {
                                                                                return format(parseISO(iso), "MMM d, yyyy")
                                                                            } catch {
                                                                                return iso.slice(0, 10)
                                                                            }
                                                                        }

                                                                        const pctOf = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0)

                                                                        // Exact deduplicated union of leads across all selected changes
                                                                        const leadsMap = row.change_leads_map || {}
                                                                        const uniqueLeadIds = Array.from(
                                                                            new Set(selectedRows.flatMap((r) => r.lead_ids || []))
                                                                        )
                                                                        const uniqueLeads = uniqueLeadIds
                                                                            .map((lid) => leadsMap[lid])
                                                                            .filter((x): x is NonNullable<typeof x> => Boolean(x))

                                                                        const totLeads = uniqueLeads.length > 0 ? uniqueLeads.length : selectedRows.reduce((s, r) => s + r.leads, 0)
                                                                        const totWorked = uniqueLeads.length > 0 ? uniqueLeads.filter((l) => l.worked).length : selectedRows.reduce((s, r) => s + r.worked, 0)
                                                                        const totInt = uniqueLeads.length > 0 ? uniqueLeads.filter((l) => l.interested).length : selectedRows.reduce((s, r) => s + r.interested, 0)
                                                                        const totStips = uniqueLeads.length > 0 ? uniqueLeads.filter((l) => l.stips).length : selectedRows.reduce((s, r) => s + r.stips, 0)
                                                                        const totSent = uniqueLeads.length > 0 ? uniqueLeads.filter((l) => l.partner_sent).length : selectedRows.reduce((s, r) => s + r.partner_sent, 0)
                                                                        const totAppt = uniqueLeads.length > 0 ? uniqueLeads.filter((l) => l.appt_set).length : selectedRows.reduce((s, r) => s + r.appt_set, 0)
                                                                        const totShow = uniqueLeads.length > 0 ? uniqueLeads.filter((l) => l.showed_up).length : selectedRows.reduce((s, r) => s + r.showed_up, 0)
                                                                        const totNs = uniqueLeads.length > 0 ? uniqueLeads.filter((l) => l.no_show).length : selectedRows.reduce((s, r) => s + r.no_show, 0)
                                                                        const totSold = uniqueLeads.length > 0 ? uniqueLeads.filter((l) => l.converted).length : selectedRows.reduce((s, r) => s + r.converted, 0)
                                                                        const totLost = uniqueLeads.length > 0 ? uniqueLeads.filter((l) => l.lost).length : selectedRows.reduce((s, r) => s + r.lost, 0)

                                                                        // Pipeline stage breakdown for selected changes
                                                                        const stageMap = new Map<string, { name: string; color?: string | null; count: number }>()
                                                                        for (const ld of uniqueLeads) {
                                                                            const key = ld.stage_name || "Unknown"
                                                                            const prev = stageMap.get(key)
                                                                            if (prev) prev.count += 1
                                                                            else stageMap.set(key, { name: key, color: ld.stage_color, count: 1 })
                                                                        }
                                                                        const stageBreakdown = Array.from(stageMap.values()).sort((a, b) => b.count - a.count)

                                                                        // Partner store breakdown for selected changes
                                                                        const storeMap = new Map<string, { name: string; sent: number; appt: number; showed: number; sold: number }>()
                                                                        for (const ld of uniqueLeads) {
                                                                            if (!ld.partner_store_name) continue
                                                                            const prev = storeMap.get(ld.partner_store_name) || { name: ld.partner_store_name, sent: 0, appt: 0, showed: 0, sold: 0 }
                                                                            prev.sent += 1
                                                                            if (ld.appt_set) prev.appt += 1
                                                                            if (ld.showed_up) prev.showed += 1
                                                                            if (ld.converted) prev.sold += 1
                                                                            storeMap.set(ld.partner_store_name, prev)
                                                                        }
                                                                        const storeBreakdown = Array.from(storeMap.values()).sort((a, b) => b.sent - a.sent)

                                                                        const funnelBreakdownCards = [
                                                                            { label: "Total Leads", count: totLeads, pct: totLeads > 0 ? 100 : 0, sub: "Unique in window" },
                                                                            { label: "Worked", count: totWorked, pct: pctOf(totWorked, totLeads), sub: "of leads" },
                                                                            { label: "Interested", count: totInt, pct: pctOf(totInt, totLeads), sub: "of leads" },
                                                                            { label: "Stips", count: totStips, pct: pctOf(totStips, totLeads), sub: "of leads" },
                                                                            { label: "Sent to Store", count: totSent, pct: pctOf(totSent, totLeads), sub: "of leads" },
                                                                            { label: "Appt Set", count: totAppt, pct: pctOf(totAppt, totLeads), sub: "of leads" },
                                                                            { label: "Showed Up", count: totShow, pct: pctOf(totShow, totAppt), sub: "show rate" },
                                                                            { label: "No Show", count: totNs, pct: pctOf(totNs, totAppt), sub: "of appts" },
                                                                            { label: "Sold", count: totSold, pct: pctOf(totSold, totLeads), sub: "conv rate" },
                                                                            { label: "Lost", count: totLost, pct: pctOf(totLost, totLeads), sub: "of leads" },
                                                                        ]

                                                                        return (
                                                                            <div className="space-y-3">
                                                                                <div className="grid grid-cols-1 gap-2.5 max-h-[540px] overflow-y-auto pr-1">
                                                                                    {row.change_history.map((ch) => {
                                                                                        const isChecked = selectedSet.has(ch.change_log_id)
                                                                                        const catMeta = CHANGE_CATEGORY_META[ch.category] || CHANGE_CATEGORY_META.other
                                                                                        const isRemoved = Boolean(ch.removed_at)
                                                                                        const windowLabel = ch.removed_at
                                                                                            ? `Removed · ${fmtShortDate(ch.effective_at)} → ${fmtShortDate(ch.removed_at)}`
                                                                                            : `Active · Since ${fmtShortDate(ch.effective_at)}`
                                                                                        return (
                                                                                            <div
                                                                                                key={ch.change_log_id}
                                                                                                className={cn(
                                                                                                    "rounded-lg border p-3 text-xs transition-colors",
                                                                                                    isChecked
                                                                                                        ? "border-primary/70 bg-primary/5 shadow-xs"
                                                                                                        : "bg-background hover:bg-muted/25"
                                                                                                )}
                                                                                            >
                                                                                                <div className="flex items-start gap-2.5">
                                                                                                    <Checkbox
                                                                                                        checked={isChecked}
                                                                                                        onCheckedChange={() => toggleChange(ch.change_log_id)}
                                                                                                        className="mt-0.5 shrink-0"
                                                                                                        aria-label={`Compare ${ch.summary}`}
                                                                                                    />
                                                                                                    <div className="flex-1 min-w-0 space-y-2">
                                                                                                        {/* Header row: title + category + status window + quick funnel counts */}
                                                                                                        <div
                                                                                                            className="flex flex-wrap items-start justify-between gap-2 cursor-pointer"
                                                                                                            onClick={() => toggleChange(ch.change_log_id)}
                                                                                                        >
                                                                                                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                                                                                                <Badge
                                                                                                                    variant="outline"
                                                                                                                    className={cn("text-[10px] h-5 px-2 font-semibold", catMeta.className)}
                                                                                                                >
                                                                                                                    {catMeta.label}
                                                                                                                </Badge>
                                                                                                                <span className="text-[13px] font-semibold text-foreground leading-snug">
                                                                                                                    {ch.summary}
                                                                                                                </span>
                                                                                                                <Badge
                                                                                                                    variant="outline"
                                                                                                                    className={cn(
                                                                                                                        "text-[10px] h-5 px-2 font-medium",
                                                                                                                        isRemoved
                                                                                                                            ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                                                                                                                            : "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                                                                                                                    )}
                                                                                                                >
                                                                                                                    {windowLabel}
                                                                                                                </Badge>
                                                                                                                {ch.created_by_name && (
                                                                                                                    <span className="text-[11px] text-muted-foreground">
                                                                                                                        by {ch.created_by_name}
                                                                                                                    </span>
                                                                                                                )}
                                                                                                            </div>
                                                                                                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                                                                                                <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] font-semibold tabular-nums text-foreground">
                                                                                                                    {ch.leads} lead{ch.leads === 1 ? "" : "s"}
                                                                                                                </span>
                                                                                                                <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium tabular-nums text-blue-800 dark:bg-blue-950/50 dark:text-blue-300">
                                                                                                                    {ch.worked} worked
                                                                                                                </span>
                                                                                                                <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium tabular-nums text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                                                                                                                    {ch.appt_set} appt
                                                                                                                </span>
                                                                                                                <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                                                                                                                    {ch.converted} sold
                                                                                                                </span>
                                                                                                            </div>
                                                                                                        </div>

                                                                                                        {/* Before -> After diff */}
                                                                                                        {(ch.previous_value || ch.new_value) && (
                                                                                                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                                                                                                {ch.previous_value && (
                                                                                                                    <span className="inline-flex items-center gap-1 rounded border bg-muted/60 px-2 py-0.5 text-muted-foreground">
                                                                                                                        <span className="font-semibold uppercase text-[9px] tracking-wide">Before</span>
                                                                                                                        <span>{ch.previous_value}</span>
                                                                                                                    </span>
                                                                                                                )}
                                                                                                                {ch.previous_value && ch.new_value && (
                                                                                                                    <span className="text-muted-foreground font-semibold">→</span>
                                                                                                                )}
                                                                                                                {ch.new_value && (
                                                                                                                    <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50/80 px-2 py-0.5 font-medium text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                                                                                                                        <span className="font-semibold uppercase text-[9px] tracking-wide opacity-80">After</span>
                                                                                                                        <span>{ch.new_value}</span>
                                                                                                                    </span>
                                                                                                                )}
                                                                                                            </div>
                                                                                                        )}

                                                                                                        {/* Reason */}
                                                                                                        {ch.reason && (
                                                                                                            <div className="rounded-md bg-muted/30 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
                                                                                                                <span className="font-semibold text-foreground">Why this change was made: </span>
                                                                                                                {ch.reason}
                                                                                                            </div>
                                                                                                        )}

                                                                                                        {/* Removal callout */}
                                                                                                        {ch.removed_at && (
                                                                                                            <div className="rounded-md border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                                                                                                                <span className="font-semibold">
                                                                                                                    Removed on {fmtShortDate(ch.removed_at)}
                                                                                                                </span>
                                                                                                                {ch.removal_reason ? ` — ${ch.removal_reason}` : ""}
                                                                                                            </div>
                                                                                                        )}

                                                                                                        {/* Inline embedded video player (full-screen supported, no new tab) */}
                                                                                                        {ch.video_url && (
                                                                                                            <div className="pt-0.5">
                                                                                                                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                                                                                                                    <Video className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                                                                                                                    <span>Attached creative / walkthrough video (click fullscreen to expand)</span>
                                                                                                                </div>
                                                                                                                <EmbeddedChangeVideo url={ch.video_url} />
                                                                                                            </div>
                                                                                                        )}
                                                                                                    </div>
                                                                                                </div>
                                                                                            </div>
                                                                                        )
                                                                                    })}
                                                                                </div>

                                                                                {selectedRows.length > 0 && (
                                                                                    <div className="space-y-3 rounded-lg border bg-muted/10 p-3">
                                                                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                                                                            <div className="text-xs font-semibold text-foreground">
                                                                                                Full Lead Breakdown for Selected Change{selectedRows.length === 1 ? "" : "s"} ({selectedRows.length})
                                                                                            </div>
                                                                                            <span className="text-[11px] text-muted-foreground">
                                                                                                {totLeads} unique lead{totLeads === 1 ? "" : "s"} across selected active period{selectedRows.length === 1 ? "" : "s"}
                                                                                            </span>
                                                                                        </div>

                                                                                        {/* Complete Funnel Breakdown Cards (Numbers + %) */}
                                                                                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                                                                                            {funnelBreakdownCards.map((card) => (
                                                                                                <div
                                                                                                    key={card.label}
                                                                                                    className="rounded-md border bg-background px-2.5 py-2"
                                                                                                >
                                                                                                    <div className="text-[11px] text-muted-foreground">{card.label}</div>
                                                                                                    <div className="mt-0.5 flex items-baseline justify-between gap-1">
                                                                                                        <span className="text-base font-bold tabular-nums text-foreground">
                                                                                                            {card.count}
                                                                                                        </span>
                                                                                                        <span
                                                                                                            className={cn(
                                                                                                                "rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums",
                                                                                                                card.label === "Sold" && card.count > 0
                                                                                                                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                                                                                                    : card.label === "Lost" || card.label === "No Show"
                                                                                                                    ? "bg-muted text-muted-foreground"
                                                                                                                    : "bg-primary/10 text-primary"
                                                                                                            )}
                                                                                                        >
                                                                                                            {card.pct.toFixed(1)}%
                                                                                                        </span>
                                                                                                    </div>
                                                                                                    <div className="text-[10px] text-muted-foreground">{card.sub}</div>
                                                                                                </div>
                                                                                            ))}
                                                                                        </div>

                                                                                        {/* Per-Change Comparison Matrix Table */}
                                                                                        <div className="rounded-md border bg-background overflow-x-auto">
                                                                                            <div className="bg-muted/40 px-3 py-1.5 text-[11px] font-semibold text-foreground border-b">
                                                                                                Per-Change Leads Matrix Comparison
                                                                                            </div>
                                                                                            <Table>
                                                                                                <TableHeader>
                                                                                                    <TableRow className="bg-muted/20 hover:bg-muted/20">
                                                                                                        <TableHead className="h-8 text-[11px]">Change &amp; Active Period</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">Leads</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">Worked</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">Interested</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">Stips</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">Sent</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">Appt Set</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">Showed</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">No Show</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">Sold</TableHead>
                                                                                                        <TableHead className="h-8 text-[11px] text-right">Lost</TableHead>
                                                                                                    </TableRow>
                                                                                                </TableHeader>
                                                                                                <TableBody>
                                                                                                    {selectedRows.map((ch) => (
                                                                                                        <TableRow key={ch.change_log_id}>
                                                                                                            <TableCell className="py-2 text-xs">
                                                                                                                <div className="font-medium">{ch.summary}</div>
                                                                                                                <div className="text-[11px] text-muted-foreground">
                                                                                                                    {fmtShortDate(ch.effective_at)} → {ch.removed_at ? fmtShortDate(ch.removed_at) : "Ongoing"}
                                                                                                                </div>
                                                                                                            </TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right font-semibold">{ch.leads}</TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={ch.worked} pct={ch.worked_pct} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={ch.interested} pct={ch.interested_pct} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={ch.stips} pct={ch.stips_pct} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={ch.partner_sent} pct={ch.partner_sent_pct} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={ch.appt_set} pct={ch.appt_set_pct} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={ch.showed_up} pct={ch.show_rate_pct} tone={ch.show_rate_pct >= 50 ? "good" : ch.showed_up > 0 ? "warn" : "neutral"} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={ch.no_show} pct={ch.no_show_pct} tone={ch.no_show_pct >= 40 ? "bad" : "neutral"} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={ch.converted} pct={ch.converted_pct} tone={ch.converted > 0 ? "good" : "neutral"} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={ch.lost} pct={ch.lost_pct} /></TableCell>
                                                                                                        </TableRow>
                                                                                                    ))}
                                                                                                    {selectedRows.length > 1 && (
                                                                                                        <TableRow className="bg-muted/30 font-semibold hover:bg-muted/30">
                                                                                                            <TableCell className="py-2 text-xs">Combined Unique ({selectedRows.length} changes)</TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right">{totLeads}</TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={totWorked} pct={pctOf(totWorked, totLeads)} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={totInt} pct={pctOf(totInt, totLeads)} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={totStips} pct={pctOf(totStips, totLeads)} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={totSent} pct={pctOf(totSent, totLeads)} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={totAppt} pct={pctOf(totAppt, totLeads)} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={totShow} pct={pctOf(totShow, totAppt)} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={totNs} pct={pctOf(totNs, totAppt)} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={totSold} pct={pctOf(totSold, totLeads)} tone={totSold > 0 ? "good" : "neutral"} /></TableCell>
                                                                                                            <TableCell className="py-2 text-xs text-right"><CountWithPct count={totLost} pct={pctOf(totLost, totLeads)} /></TableCell>
                                                                                                        </TableRow>
                                                                                                    )}
                                                                                                </TableBody>
                                                                                            </Table>
                                                                                        </div>

                                                                                        {/* Stage Breakdown + Partner Store Breakdown side-by-side */}
                                                                                        {(stageBreakdown.length > 0 || storeBreakdown.length > 0) && (
                                                                                            <div className="grid gap-3 md:grid-cols-2">
                                                                                                {stageBreakdown.length > 0 && (
                                                                                                    <div className="rounded-md border bg-background p-3 space-y-2">
                                                                                                        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                                                                                                            Pipeline Stage Breakdown ({totLeads})
                                                                                                        </div>
                                                                                                        <div className="space-y-1.5">
                                                                                                            {stageBreakdown.map((st) => {
                                                                                                                const spct = pctOf(st.count, totLeads)
                                                                                                                return (
                                                                                                                    <div key={st.name} className="space-y-0.5 text-xs">
                                                                                                                        <div className="flex items-center justify-between gap-2">
                                                                                                                            <span className="flex items-center gap-1.5 font-medium truncate">
                                                                                                                                <span
                                                                                                                                    className="h-2 w-2 rounded-full shrink-0"
                                                                                                                                    style={{ backgroundColor: st.color || "#64748b" }}
                                                                                                                                />
                                                                                                                                {st.name}
                                                                                                                            </span>
                                                                                                                            <span className="tabular-nums text-muted-foreground shrink-0">
                                                                                                                                <strong className="text-foreground">{st.count}</strong> ({spct.toFixed(1)}%)
                                                                                                                            </span>
                                                                                                                        </div>
                                                                                                                        <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                                                                                                                            <div
                                                                                                                                className="h-full rounded-full"
                                                                                                                                style={{
                                                                                                                                    width: `${Math.max(4, spct)}%`,
                                                                                                                                    backgroundColor: st.color || "#64748b",
                                                                                                                                }}
                                                                                                                            />
                                                                                                                        </div>
                                                                                                                    </div>
                                                                                                                )
                                                                                                            })}
                                                                                                        </div>
                                                                                                    </div>
                                                                                                )}

                                                                                                {storeBreakdown.length > 0 && (
                                                                                                    <div className="rounded-md border bg-background p-3 space-y-2">
                                                                                                        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                                                                                                            Partner Store Breakdown
                                                                                                        </div>
                                                                                                        <div className="space-y-1.5">
                                                                                                            {storeBreakdown.map((st) => (
                                                                                                                <div key={st.name} className="flex items-center justify-between gap-2 rounded border px-2 py-1.5 text-xs">
                                                                                                                    <span className="font-medium truncate">{st.name}</span>
                                                                                                                    <span className="tabular-nums text-[11px] text-muted-foreground shrink-0">
                                                                                                                        Sent <strong className="text-foreground">{st.sent}</strong> · Appt <strong className="text-foreground">{st.appt}</strong> · Show <strong className="text-foreground">{st.showed}</strong> · Sold <strong className="text-emerald-700 dark:text-emerald-400">{st.sold}</strong> ({pctOf(st.sold, st.sent).toFixed(1)}%)
                                                                                                                    </span>
                                                                                                                </div>
                                                                                                            ))}
                                                                                                        </div>
                                                                                                    </div>
                                                                                                )}
                                                                                            </div>
                                                                                        )}

                                                                                        {/* Leads in Selected Change Window(s) */}
                                                                                        {uniqueLeads.length > 0 && (
                                                                                            <div className="space-y-1.5">
                                                                                                <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                                                                                                    Leads in Selected Change Period ({uniqueLeads.length})
                                                                                                </div>
                                                                                                <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3 max-h-44 overflow-y-auto pr-1">
                                                                                                    {uniqueLeads.map((ld) => (
                                                                                                        <Link
                                                                                                            key={ld.lead_id}
                                                                                                            href={`/leads/${ld.lead_id}`}
                                                                                                            className="flex items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs hover:border-primary/50 transition-colors"
                                                                                                        >
                                                                                                            <div className="min-w-0">
                                                                                                                <div className="font-medium truncate">{ld.customer_name}</div>
                                                                                                                <div className="text-[11px] text-muted-foreground truncate">
                                                                                                                    {ld.stage_name}{ld.partner_store_name ? ` · ${ld.partner_store_name}` : ""}
                                                                                                                </div>
                                                                                                            </div>
                                                                                                            <div className="flex items-center gap-1 shrink-0">
                                                                                                                {ld.converted && (
                                                                                                                    <Badge className="text-[10px] h-4 px-1.5 bg-emerald-600 text-white">Sold</Badge>
                                                                                                                )}
                                                                                                                {!ld.converted && ld.showed_up && (
                                                                                                                    <Badge variant="secondary" className="text-[10px] h-4 px-1.5">Showed</Badge>
                                                                                                                )}
                                                                                                                {!ld.converted && !ld.showed_up && ld.appt_set && (
                                                                                                                    <Badge variant="outline" className="text-[10px] h-4 px-1.5">Appt</Badge>
                                                                                                                )}
                                                                                                            </div>
                                                                                                        </Link>
                                                                                                    ))}
                                                                                                </div>
                                                                                            </div>
                                                                                        )}
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        )
                                                                    })()}
                                                                </div>
                                                                {row.stores_sold && row.stores_sold.length > 0 && (
                                                                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                                                        <span className="font-semibold text-muted-foreground uppercase tracking-wide mr-1">Stores Sold:</span>
                                                                        {row.stores_sold.map((st) => (
                                                                            <Badge key={st.partner_store_name} variant="secondary" className="text-xs bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                                                                                {st.partner_store_name}: {st.count}
                                                                            </Badge>
                                                                        ))}
                                                                    </div>
                                                                )}
                                                                {row.customers && row.customers.length > 0 && (
                                                                    <div className="space-y-1.5">
                                                                        <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                                                                            Customers ({row.customers.length})
                                                                        </div>
                                                                        <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3 max-h-56 overflow-y-auto pr-1">
                                                                            {row.customers.map((c) => (
                                                                                <Link
                                                                                    key={c.lead_id}
                                                                                    href={`/leads/${c.lead_id}`}
                                                                                    onClick={(e) => e.stopPropagation()}
                                                                                    className="flex items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs hover:border-primary/50 transition-colors"
                                                                                >
                                                                                    <div className="min-w-0">
                                                                                        <div className="font-medium truncate">{c.customer_name}</div>
                                                                                        <div className="text-[11px] text-muted-foreground truncate">
                                                                                            {c.stage_name}{c.partner_store_name ? ` · ${c.partner_store_name}` : ""}
                                                                                        </div>
                                                                                    </div>
                                                                                    <div className="flex items-center gap-1 shrink-0">
                                                                                        {c.converted && (
                                                                                            <Badge className="text-[10px] h-4 px-1.5 bg-emerald-600 text-white">Sold</Badge>
                                                                                        )}
                                                                                        {!c.converted && c.showed_up && (
                                                                                            <Badge variant="secondary" className="text-[10px] h-4 px-1.5">Showed</Badge>
                                                                                        )}
                                                                                        {!c.converted && !c.showed_up && c.appt_set && (
                                                                                            <Badge variant="outline" className="text-[10px] h-4 px-1.5">Appt</Badge>
                                                                                        )}
                                                                                    </div>
                                                                                </Link>
                                                                            ))}
                                                                        </div>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </TableCell>
                                                    </TableRow>
                                                )}
                                                </React.Fragment>
                                                )
                                            })
                                        )}
                                    </TableBody>
                                </Table>
                            </div>
                        </CardContent>
                    </Card>

                    {/* Section 4: Pipeline Stage Breakdown & Appointments / Show-Up Matrix */}
                    <div className="grid gap-4 lg:grid-cols-2">
                        {/* Stage Breakdown */}
                        <Card>
                            <CardHeader className="pb-3">
                                <CardTitle className="text-base">Pipeline Stage Breakdown</CardTitle>
                                <CardDescription>
                                    Current stage distribution of the {data.summary.total_leads.toLocaleString()} leads in this cohort.
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                <div className="grid grid-cols-3 gap-2 text-center">
                                    <div className="rounded-md border bg-muted/30 p-2">
                                        <div className="text-[11px] text-muted-foreground">Active</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {data.summary.active_leads}{" "}
                                            <span className="text-xs font-normal text-muted-foreground">
                                                ({formatPct(data.summary.active_pct)})
                                            </span>
                                        </div>
                                    </div>
                                    <div className="rounded-md border border-emerald-200/70 bg-emerald-50/40 dark:bg-emerald-950/20 p-2">
                                        <div className="text-[11px] text-emerald-700 dark:text-emerald-300">Converted</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {data.summary.converted_leads}{" "}
                                            <span className="text-xs font-normal text-muted-foreground">
                                                ({formatPct(data.summary.converted_pct)})
                                            </span>
                                        </div>
                                    </div>
                                    <div className="rounded-md border border-rose-200/70 bg-rose-50/40 dark:bg-rose-950/20 p-2">
                                        <div className="text-[11px] text-rose-700 dark:text-rose-300">Lost</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {data.summary.lost_leads}{" "}
                                            <span className="text-xs font-normal text-muted-foreground">
                                                ({formatPct(data.summary.lost_pct)})
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                <div className="space-y-2 pt-1">
                                    {data.stages.length === 0 ? (
                                        <p className="text-sm text-muted-foreground py-6 text-center">No leads in this period.</p>
                                    ) : (
                                        data.stages.map((st) => (
                                            <div key={st.stage_id} className="space-y-1">
                                                <div className="flex items-center justify-between text-xs">
                                                    <span className="inline-flex items-center gap-2 font-medium">
                                                        <span
                                                            className="h-2.5 w-2.5 rounded-full shrink-0"
                                                            style={{ backgroundColor: st.color || "#64748b" }}
                                                        />
                                                        {st.display_name}
                                                    </span>
                                                    <CountWithPct count={st.count} pct={st.pct_of_total} />
                                                </div>
                                                <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                                                    <div
                                                        className="h-full rounded-full"
                                                        style={{
                                                            width: `${Math.min(100, st.pct_of_total)}%`,
                                                            backgroundColor: st.color || "#64748b",
                                                        }}
                                                    />
                                                </div>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </CardContent>
                        </Card>

                        {/* Appointments & Show-Up Matrix */}
                        <Card>
                            <CardHeader className="pb-3">
                                <CardTitle className="text-base">Appointments &amp; Show-Up Matrix</CardTitle>
                                <CardDescription>
                                    All {data.appointments.total_appointments.toLocaleString()} appointments belonging to leads in this cohort. Sold is the same converted leads as the cohort card.
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
                                    <div className="rounded-md border border-emerald-200/70 bg-emerald-50/40 dark:bg-emerald-950/20 p-2">
                                        <div className="text-[11px] text-emerald-700 dark:text-emerald-300">Show Rate</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {formatPct(data.appointments.show_rate_pct)}
                                        </div>
                                        <div className="text-[10px] text-muted-foreground">
                                            {data.appointments.showed_up} / {data.appointments.active_outcome_denominator}
                                        </div>
                                    </div>
                                    <div className="rounded-md border border-amber-200/70 bg-amber-50/40 dark:bg-amber-950/20 p-2">
                                        <div className="text-[11px] text-amber-700 dark:text-amber-300">No-Show Rate</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {formatPct(data.appointments.no_show_rate_pct)}
                                        </div>
                                        <div className="text-[10px] text-muted-foreground">
                                            {data.appointments.no_show} / {data.appointments.active_outcome_denominator}
                                        </div>
                                    </div>
                                    <div className="rounded-md border bg-muted/30 p-2">
                                        <div className="text-[11px] text-muted-foreground">Cancel Rate</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {formatPct(data.appointments.cancel_rate_pct)}
                                        </div>
                                        <div className="text-[10px] text-muted-foreground">
                                            {data.appointments.cancelled} / {data.appointments.total_appointments}
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => openDrill("converted", "Converted / Sold")}
                                        className="rounded-md border border-emerald-200/70 bg-emerald-50/40 p-2 text-center hover:bg-emerald-50 dark:bg-emerald-950/20"
                                    >
                                        <div className="text-[11px] text-emerald-700 dark:text-emerald-300">Sold</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {data.summary.converted_leads.toLocaleString()}
                                        </div>
                                        <div className="text-[10px] text-muted-foreground">
                                            leads in this cohort
                                        </div>
                                    </button>
                                </div>

                                <Table>
                                    <TableHeader>
                                        <TableRow className="bg-muted/50">
                                            <TableHead>Appointment Status</TableHead>
                                            <TableHead className="text-right">Count</TableHead>
                                            <TableHead className="text-right">% of Appts</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {data.appointments.by_status.length === 0 ? (
                                            <TableEmpty title="No appointments" description="No appointments for leads in this period." />
                                        ) : (
                                            data.appointments.by_status.map((row) => (
                                                <TableRow key={row.status}>
                                                    <TableCell className="font-medium">{row.label}</TableCell>
                                                    <TableCell className="text-right tabular-nums">{row.count.toLocaleString()}</TableCell>
                                                    <TableCell className="text-right">
                                                        <PctBadge
                                                            value={row.pct_of_appointments}
                                                            tone={
                                                                row.status === "completed" || row.status === "sold" || row.status === "arrived"
                                                                    ? "good"
                                                                    : row.status === "no_show"
                                                                        ? "warn"
                                                                        : "neutral"
                                                            }
                                                        />
                                                    </TableCell>
                                                </TableRow>
                                            ))
                                        )}
                                    </TableBody>
                                </Table>
                            </CardContent>
                        </Card>
                    </div>

                    {/* Section 5: Partner Store Matrix */}
                    <Card>
                        <CardHeader className="pb-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <Store className="h-4 w-4" />
                                        Partner Store Matrix
                                    </CardTitle>
                                    <CardDescription>
                                        Leads sent to each partner store, appointment show-up rate, and close rate. Click a store to add or remove it.
                                    </CardDescription>
                                </div>
                                {partnerStoreIds.length > 0 && (
                                    <Badge variant="secondary" className="gap-1">
                                        {partnerStoreIds.length === 1 ? "1 store" : `${partnerStoreIds.length} stores`}
                                        <button type="button" onClick={() => setPartnerStoreIds([])} aria-label="Clear store filter">
                                            <X className="h-3 w-3" />
                                        </button>
                                    </Badge>
                                )}
                            </div>
                        </CardHeader>
                        <CardContent>
                            <div className="overflow-x-auto">
                                <Table>
                                    <TableHeader>
                                        <TableRow className="bg-muted/50">
                                            <TableHead>Partner Store</TableHead>
                                            <TableHead className="text-right">Leads (% share)</TableHead>
                                            <TableHead className="text-right">Appt Set</TableHead>
                                            <TableHead className="text-right">Showed Up (Show %)</TableHead>
                                            <TableHead className="text-right">No Show</TableHead>
                                            <TableHead className="text-right">Cancelled</TableHead>
                                            <TableHead className="text-right">Sold (Close % of Showed)</TableHead>
                                            <TableHead className="text-right">Sold % of Sent</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {data.partner_stores.length === 0 ? (
                                            <TableEmpty title="No partner store data" description="No leads in this period." />
                                        ) : (
                                            data.partner_stores.map((row) => (
                                                <TableRow
                                                    key={row.partner_store_id ?? "none"}
                                                    className={cn(
                                                        row.partner_store_id && "cursor-pointer hover:bg-muted/40",
                                                        row.partner_store_id && partnerStoreIds.includes(row.partner_store_id) && "bg-primary/5",
                                                        !row.partner_store_id && "text-muted-foreground"
                                                    )}
                                                    onClick={() => {
                                                        if (!row.partner_store_id) return
                                                        const storeId = row.partner_store_id
                                                        setPartnerStoreIds((prev) => toggleValue(prev, storeId))
                                                    }}
                                                >
                                                    <TableCell className="font-medium">{row.partner_store_name}</TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct count={row.leads_sent} pct={row.share_pct} />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct count={row.appt_set} pct={row.appt_set_pct} />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.showed_up}
                                                            pct={row.show_rate_pct}
                                                            tone={row.show_rate_pct >= 50 ? "good" : row.showed_up > 0 ? "warn" : "neutral"}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.no_show}
                                                            pct={row.no_show_pct}
                                                            tone={row.no_show_pct >= 40 ? "bad" : "neutral"}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {row.cancelled.toLocaleString()}
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.sold}
                                                            pct={row.close_rate_of_showed_pct}
                                                            tone={row.sold > 0 ? "good" : "neutral"}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <PctBadge value={row.sold_of_sent_pct} tone={row.sold > 0 ? "good" : "neutral"} />
                                                    </TableCell>
                                                </TableRow>
                                            ))
                                        )}
                                    </TableBody>
                                </Table>
                            </div>
                        </CardContent>
                    </Card>
                    <CohortDrillDialog
                        metric={drill?.metric ?? null}
                        label={drill?.label ?? ""}
                        filters={drill?.filters}
                        onClose={() => setDrill(null)}
                    />
                </>
            ) : null}
        </div>
    )
}

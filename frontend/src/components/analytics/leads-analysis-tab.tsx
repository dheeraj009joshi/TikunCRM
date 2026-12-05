"use client"

import * as React from "react"
import dynamic from "next/dynamic"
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
    MapPin,
} from "lucide-react"
import { useDealershipTimezone } from "@/hooks/use-dealership-timezone"
import { CustomerService, type CustomerMapResponse } from "@/services/customer-service"
import { exportAnalyticsPageToCarcamonosPdf } from "@/lib/analytics-pdf-export"

const CustomersZipMap = dynamic(
    () =>
        import("@/components/customers/customers-zip-map").then(
            (mod) => mod.CustomersZipMap
        ),
    {
        ssr: false,
        loading: () => (
            <div className="flex h-[520px] items-center justify-center rounded-lg border bg-muted/20">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading heatmap &amp; sold cars map...
                </div>
            </div>
        ),
    }
)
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
    type CampaignCustomerRow,
    type CohortDrillLead,
} from "@/services/reports-service"
import { useLeadDetailDialog } from "@/components/leads/lead-detail-dialog"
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
    onClick,
}: {
    count: number
    pct: number
    tone?: "neutral" | "good" | "warn" | "bad"
    onClick?: () => void
}) {
    const body = (
        <span className="inline-flex items-center justify-end gap-1.5 tabular-nums">
            <span className={cn("font-medium", onClick && count > 0 && "underline decoration-dotted underline-offset-2")}>
                {count.toLocaleString()}
            </span>
            <PctBadge value={pct} tone={tone} />
        </span>
    )
    if (!onClick || count <= 0) return body
    return (
        <button
            type="button"
            onClick={(event) => {
                event.stopPropagation()
                onClick()
            }}
            className="inline-flex rounded-sm hover:text-primary"
            title="Show these leads"
        >
            {body}
        </button>
    )
}

function customersToDrillLeads(customers: CampaignCustomerRow[], metric: string): CohortDrillLead[] {
    const matched = customers.filter((customer) => {
        switch (metric) {
            case "worked":
                return Boolean(customer.worked)
            case "interested":
                return Boolean(customer.interested)
            case "stips":
                return Boolean(customer.stips)
            case "partner_sent":
                return Boolean(customer.partner_sent)
            case "appt_set":
                return customer.appt_set
            case "showed_up":
                return customer.showed_up
            case "no_show":
                return Boolean(customer.no_show)
            case "converted":
                return customer.converted
            case "lost":
                return Boolean(customer.lost)
            default:
                return true
        }
    })
    return matched.map((customer) => ({
        id: customer.lead_id,
        name: customer.customer_name,
        stage: [customer.stage_name, customer.partner_store_name].filter(Boolean).join(" · "),
        repeat_submission: false,
    }))
}

type MetricTone = "neutral" | "good" | "warn" | "bad"

function metricTone(
    metric: "worked" | "interested" | "partner_sent" | "appt_set" | "showed" | "sold",
    pct: number,
    denominator = 1
): MetricTone {
    if (denominator <= 0) return "neutral"
    switch (metric) {
        case "worked":
            return pct >= 70 ? "good" : pct >= 30 ? "warn" : "bad"
        case "interested":
            return pct >= 40 ? "good" : pct >= 30 ? "warn" : "bad"
        case "partner_sent":
            return pct >= 30 ? "good" : pct >= 20 ? "warn" : "bad"
        case "appt_set":
            return pct >= 20 ? "good" : pct >= 15 ? "warn" : "bad"
        case "showed":
            return pct > 50 ? "good" : pct >= 40 ? "warn" : "bad"
        case "sold":
            return pct >= 10 ? "good" : pct >= 7 ? "warn" : "bad"
    }
}

function toggleValue(list: string[], value: string): string[] {
    return list.includes(value) ? list.filter((item) => item !== value) : [...list, value]
}

function fmtMoney(amount: number | null | undefined, currency = "USD"): string {
    if (amount == null || !Number.isFinite(amount)) return "—"
    try {
        return new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: currency || "USD",
            maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
        }).format(amount)
    } catch {
        return `$${amount.toFixed(2)}`
    }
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
                className="w-40 overflow-hidden rounded-md border bg-black shadow-xs"
                onClick={(e) => e.stopPropagation()}
            >
                <video
                    controls
                    playsInline
                    preload="metadata"
                    src={info.src}
                    className="h-24 w-full object-contain bg-black"
                />
            </div>
        )
    }
    if (info.kind === "iframe") {
        return (
            <div
                className="w-40 aspect-video overflow-hidden rounded-md border bg-black shadow-xs"
                onClick={(e) => e.stopPropagation()}
            >
                <iframe
                    src={info.src}
                    title="Campaign video"
                    className="h-full w-full"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                    allowFullScreen
                />
            </div>
        )
    }
    return (
        <a
            href={info.src}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 rounded border bg-muted/40 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-muted dark:text-emerald-400 whitespace-nowrap"
        >
            <Video className="h-3 w-3 shrink-0" />
            Link
            <ExternalLink className="h-2.5 w-2.5 shrink-0" />
        </a>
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

function CohortLeadCards({
    title,
    customers,
    onOpenLead,
}: {
    title: string
    customers: CampaignCustomerRow[]
    onOpenLead: (leadId: string) => void
}) {
    if (customers.length === 0) return null
    return (
        <div className="space-y-1.5">
            <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                {title} ({customers.length})
            </div>
            <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3 max-h-56 overflow-y-auto pr-1">
                {customers.map((c) => (
                    <button
                        key={c.lead_id}
                        type="button"
                        onClick={() => onOpenLead(c.lead_id)}
                        className="flex items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5 text-left text-xs hover:border-primary/50 transition-colors"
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
                    </button>
                ))}
            </div>
        </div>
    )
}

function CohortDrillDialog({
    metric,
    label,
    filters,
    staticLeads,
    onClose,
}: {
    metric: string | null
    label: string
    filters: LeadsCohortFilters | undefined
    staticLeads?: CohortDrillLead[]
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
    const { openLead } = useLeadDetailDialog()

    React.useEffect(() => {
        if (!metric) return
        if (staticLeads) {
            setLoading(false)
            setError(null)
            setQuery("")
            setLogs([])
            setLeads(staticLeads)
            setSelectedId(staticLeads[0]?.id ?? null)
            return
        }
        if (!filters) return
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
    }, [metric, filters, staticLeads])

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
                        {loading ? "Loading leads…" : `${leads.length.toLocaleString()} leads. Click a lead to open it.`}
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
                                    onClick={() => {
                                        setSelectedId(lead.id)
                                        openLead(lead.id)
                                    }}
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
                                <button
                                    type="button"
                                    onClick={() => openLead(selected.id)}
                                    className="text-sm font-medium text-primary hover:underline"
                                >
                                    Open lead
                                </button>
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
    a.download = `carvamonos-leads-analysis-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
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
    const [campaignStatusFilter, setCampaignStatusFilter] = React.useState<"all" | "active" | "inactive">("all")
    const [expandedCampaigns, setExpandedCampaigns] = React.useState<Set<string>>(new Set())
    const [expandedPublications, setExpandedPublications] = React.useState<Set<string>>(new Set())
    const [showInternalByCampaign, setShowInternalByCampaign] = React.useState<Record<string, boolean>>({})
    const [partnerStoreIds, setPartnerStoreIds] = React.useState<string[]>([])
    const [bdcAgentIds, setBdcAgentIds] = React.useState<string[]>([])
    const [assignedToIds, setAssignedToIds] = React.useState<string[]>([])
    const [sources, setSources] = React.useState<string[]>([])
    const [stageIds, setStageIds] = React.useState<string[]>([])
    const [hasStip, setHasStip] = React.useState<"yes" | "no" | null>(null)
    const [includeReturning, setIncludeReturning] = React.useState<boolean>(true)
    const [drill, setDrill] = React.useState<{
        metric: string
        label: string
        filters?: LeadsCohortFilters
        staticLeads?: CohortDrillLead[]
    } | null>(null)
    const [bdcMode, setBdcMode] = React.useState<"activity" | "cohort">("activity")
    const [showInactiveBdc, setShowInactiveBdc] = React.useState<boolean>(false)
    const { openLead } = useLeadDetailDialog()

    const [campaignSort, setCampaignSort] = React.useState<keyof CampaignMatrixRow>("leads")
    const [campaignSortAsc, setCampaignSortAsc] = React.useState<boolean>(false)

    const [data, setData] = React.useState<LeadCohortAnalysisResponse | null>(null)
    const [loading, setLoading] = React.useState<boolean>(true)
    const [error, setError] = React.useState<string | null>(null)
    const [mapData, setMapData] = React.useState<CustomerMapResponse | null>(null)
    const [mapLoading, setMapLoading] = React.useState<boolean>(false)
    const [mapError, setMapError] = React.useState<string | null>(null)
    const [exportingPdf, setExportingPdf] = React.useState<boolean>(false)
    const cohortReportRef = React.useRef<HTMLDivElement | null>(null)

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

    const openDrill = (metric: string, label: string, scope?: Partial<LeadsCohortFilters>) => {
        setDrill({ metric, label, filters: { ...buildQueryFilters(), ...scope } })
    }

    const openLeadList = (label: string, leads: CohortDrillLead[]) => {
        setDrill({ metric: "list", label, staticLeads: leads })
    }

    const fetchData = React.useCallback(async () => {
        setLoading(true)
        setError(null)
        setMapLoading(true)
        setMapError(null)
        const cohortFilters = buildQueryFilters()
        const mapParams = {
            date_from: cohortFilters.date_from,
            date_to: cohortFilters.date_to,
            partner_store_ids: partnerStoreIds.length > 0 ? partnerStoreIds.join(",") : undefined,
            assigned_to: assignedToIds.length === 1 ? assignedToIds[0] : undefined,
            source: sources.length === 1 ? sources[0] : undefined,
            stage_id: stageIds.length === 1 ? stageIds[0] : undefined,
        }
        try {
            const [cohortRes, mapRes] = await Promise.allSettled([
                ReportsService.getLeadsCohortAnalysis(cohortFilters),
                CustomerService.getMap(mapParams),
            ])
            if (cohortRes.status === "fulfilled") {
                setData(cohortRes.value)
            } else {
                const e = cohortRes.reason
                const msg =
                    e && typeof e === "object" && "response" in e
                        ? (e as { response?: { data?: { detail?: string } } }).response?.data?.detail
                        : "Failed to load leads analysis"
                setError(typeof msg === "string" ? msg : "Failed to load leads analysis")
            }
            if (mapRes.status === "fulfilled") {
                setMapData(mapRes.value)
            } else {
                setMapError("Failed to load map data for the selected filters")
            }
        } finally {
            setLoading(false)
            setMapLoading(false)
        }
    }, [buildQueryFilters, partnerStoreIds, assignedToIds, sources, stageIds])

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

    const campaignStatusCounts = React.useMemo(() => {
        const all = data?.campaigns || []
        const active = all.filter((c) => c.is_active !== false).length
        const inactive = all.length - active
        return { all: all.length, active, inactive }
    }, [data])

    const sortedCampaigns = React.useMemo(() => {
        if (!data) return []
        let list = [...data.campaigns]
        if (campaignStatusFilter === "active") {
            list = list.filter((c) => c.is_active !== false)
        } else if (campaignStatusFilter === "inactive") {
            list = list.filter((c) => c.is_active === false)
        }
        if (selectedBrand) {
            list = list.filter((c) => (c.brand_category || "General") === selectedBrand)
        }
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
    }, [data, selectedBrand, campaignStatusFilter, campaignSort, campaignSortAsc])

    const toggleExpandCampaign = (name: string, newestPubId?: string | null) => {
        setExpandedCampaigns((prev) => {
            const next = new Set(prev)
            if (next.has(name)) {
                next.delete(name)
            } else {
                next.add(name)
                if (newestPubId) {
                    setExpandedPublications((pPrev) => {
                        const pNext = new Set(pPrev)
                        pNext.add(newestPubId)
                        return pNext
                    })
                }
            }
            return next
        })
    }

    const toggleExpandPublication = (pubId: string) => {
        setExpandedPublications((prev) => {
            const next = new Set(prev)
            if (next.has(pubId)) next.delete(pubId)
            else next.add(pubId)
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
        const filtered = data.bdc_agents.filter(
            (b) => b.user_name.trim().toLowerCase() !== "dheeraj joshi"
        )
        if (showInactiveBdc) return filtered
        const active = filtered.filter(
            (b) => b.leads_worked > 0 || b.calls_made > 0 || b.appts_scheduled > 0 || b.notes_added > 0
        )
        return active.length > 0 ? active : filtered
    }, [data, showInactiveBdc])

    const hiddenBdcCount = (data?.bdc_agents.length ?? 0) - visibleBdcAgents.length

    const selectedStoreNames = React.useMemo(
        () =>
            partnerStoreIds
                .map((id) => partnerStores.find((s) => s.id === id))
                .filter((s): s is PartnerStore => Boolean(s))
                .map((s) => (s.brand ? `${s.name} (${s.brand})` : s.name)),
        [partnerStoreIds, partnerStores]
    )

    const handleExportCohortPdf = React.useCallback(async () => {
        if (!cohortReportRef.current || exportingPdf) return
        setExportingPdf(true)
        try {
            const filterTags: string[] = [
                selectedStoreNames.length > 0
                    ? `Store: ${selectedStoreNames.join(", ")}`
                    : "Store: All Stores",
            ]
            if (campaigns.length > 0) filterTags.push(`Campaigns: ${campaigns.length} selected`)
            if (sources.length > 0) filterTags.push(`Source: ${sources.join(", ")}`)
            if (assignedToIds.length > 0) filterTags.push(`Assigned: ${assignedToIds.length} selected`)
            if (bdcAgentIds.length > 0) filterTags.push(`BDC: ${bdcAgentIds.length} selected`)

            await exportAnalyticsPageToCarcamonosPdf({
                container: cohortReportRef.current,
                reportTitle: "Leads Cohort, BDC & Market Map Report",
                dateRangeLabel: periodLabel,
                filterTags,
                fileSlug: selectedStoreNames.length === 1 ? selectedStoreNames[0] : "leads-analysis",
            })
        } finally {
            setExportingPdf(false)
        }
    }, [
        exportingPdf,
        selectedStoreNames,
        campaigns,
        sources,
        assignedToIds,
        bdcAgentIds,
        periodLabel,
    ])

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
                                    <Button variant="outline" size="sm" onClick={handleExportCohortPdf} disabled={exportingPdf}>
                                        {exportingPdf ? (
                                            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                        ) : (
                                            <Download className="h-3.5 w-3.5 mr-1.5" />
                                        )}
                                        {exportingPdf ? "Exporting..." : "Carvamonos PDF"}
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
                    <div ref={cohortReportRef} className="space-y-6">
                    {/* Section 1: Lead Cohort KPI Strip */}
                    <div className="space-y-3">
                        <div data-pdf-section className="space-y-3">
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
                        </div>

                        {/* Visual Cohort Funnel */}
                        <Card data-pdf-section>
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
                        <div data-pdf-section className="grid gap-4 lg:grid-cols-2">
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
                                                campaign_name: c.campaign_name,
                                                Customers: c.leads,
                                                "Appt Set": c.appt_set,
                                                Showed: c.showed_up,
                                                Sold: c.converted,
                                            }))}
                                            index="Campaign"
                                            categories={["Customers", "Appt Set", "Showed", "Sold"]}
                                            colors={["slate", "blue", "amber", "emerald"]}
                                            height={260}
                                            onBarClick={(row, category) => {
                                                const name = String(row.campaign_name || row.Campaign || "")
                                                if (!name) return
                                                const metric = category === "Appt Set"
                                                    ? "appt_set"
                                                    : category === "Showed"
                                                        ? "showed_up"
                                                        : category === "Sold"
                                                            ? "converted"
                                                            : "total"
                                                openDrill(metric, `${name} · ${category}`, { campaign: [name] })
                                            }}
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
                                            onSliceClick={(item) => {
                                                const names = data.campaigns
                                                    .filter((c) => (c.brand_category || "General") === item.name)
                                                    .map((c) => c.campaign_name)
                                                if (names.length === 0) return
                                                openDrill("total", `${item.name} · Customers`, { campaign: names })
                                            }}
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
                                            id: st.stage_id,
                                        }))}
                                        colors={["blue", "emerald", "amber", "violet", "rose", "cyan", "orange"]}
                                        height={220}
                                        centerLabel="Stages"
                                        onSliceClick={(item) => {
                                            if (!item.id) return
                                            openDrill("total", item.name, { stage_id: [item.id] })
                                        }}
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
                                            id: st.status,
                                        }))}
                                        colors={["emerald", "blue", "rose", "amber", "violet", "slate"]}
                                        height={220}
                                        centerLabel="Appts"
                                        onSliceClick={(item) => {
                                            const showed = new Set(["arrived", "in_showroom", "in_progress", "completed", "sold"])
                                            const metric = item.id === "no_show"
                                                ? "no_show"
                                                : item.id && showed.has(item.id)
                                                    ? "showed_up"
                                                    : "appt_set"
                                            openDrill(metric, item.name)
                                        }}
                                    />
                                </CardContent>
                            </Card>
                        </div>
                    </div>

                    {/* Linked Customer Heatmap */}
                    <Card data-pdf-section>
                        <CardHeader className="pb-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <MapPin className="h-4 w-4 text-primary" />
                                        Customer Heatmap
                                        {selectedStoreNames.length > 0 && (
                                            <Badge variant="secondary" className="text-xs font-medium">
                                                {selectedStoreNames.join(", ")}
                                            </Badge>
                                        )}
                                    </CardTitle>
                                    <CardDescription>
                                        Linked to active filters — plots customer demand heatmap across ZIP codes.
                                    </CardDescription>
                                </div>
                            </div>
                        </CardHeader>
                        <CardContent>
                            <div className="flex flex-col h-[520px]">
                                <CustomersZipMap
                                    data={mapData}
                                    isLoading={mapLoading}
                                    error={mapError}
                                    defaultLayerMode="heatmap"
                                    hideControls
                                    selectedStoreIds={partnerStoreIds.length > 0 ? partnerStoreIds : null}
                                    onSelectedStoreIdsChange={(ids) => {
                                        setPartnerStoreIds(ids ?? [])
                                    }}
                                />
                            </div>
                        </CardContent>
                    </Card>

                    {/* Section 2: Team & BDC Productivity Matrix */}
                    <Card data-pdf-section>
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
                                                            <CountWithPct
                                                                count={row.appts_scheduled}
                                                                pct={row.appt_set_rate_pct}
                                                                tone={metricTone("appt_set", row.appt_set_rate_pct, row.leads_worked)}
                                                            />
                                                        </TableCell>
                                                        <TableCell className="text-right">
                                                            <CountWithPct
                                                                count={row.appts_arrived}
                                                                pct={row.show_rate_pct}
                                                                tone={metricTone("showed", row.show_rate_pct, row.appts_scheduled)}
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
                                                                tone={metricTone("sold", row.sold_rate_pct, row.leads_worked)}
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
                                                            tone={metricTone("appt_set", data.bdc_totals.appt_set_rate_pct, data.bdc_totals.leads_worked)}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={data.bdc_totals.appts_arrived}
                                                            pct={data.bdc_totals.show_rate_pct}
                                                            tone={metricTone("showed", data.bdc_totals.show_rate_pct, data.bdc_totals.appts_scheduled)}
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
                                                            tone={metricTone("sold", data.bdc_totals.sold_rate_pct, data.bdc_totals.leads_worked)}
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
                    <Card data-pdf-section>
                        <CardHeader className="pb-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <CardTitle className="text-lg font-semibold tracking-tight flex items-center gap-2">
                                        <Megaphone className="h-4 w-4 text-muted-foreground" />
                                        Campaign performance by publication
                                    </CardTitle>
                                    <CardDescription className="mt-0.5">
                                        Every push to Meta is a publication with its own metrics. Expand one to see each change that went out in it.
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
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs text-muted-foreground mr-1">Status:</span>
                                    {(
                                        [
                                            { key: "all", label: `All (${campaignStatusCounts.all})` },
                                            { key: "active", label: `Active (${campaignStatusCounts.active})` },
                                            { key: "inactive", label: `Inactive (${campaignStatusCounts.inactive})` },
                                        ] as const
                                    ).map((opt) => (
                                        <Button
                                            key={opt.key}
                                            type="button"
                                            size="sm"
                                            variant={campaignStatusFilter === opt.key ? "default" : "outline"}
                                            className="h-6 px-2.5 text-xs"
                                            onClick={() => setCampaignStatusFilter(opt.key)}
                                        >
                                            {opt.label}
                                        </Button>
                                    ))}
                                </div>
                                {availableBrands.length > 1 && (
                                    <div className="flex flex-wrap items-center gap-1.5">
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
                            </div>
                            <div className="flex flex-wrap items-center gap-2 pt-2.5">
                                <span className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                                    <span className="h-2.5 w-2.5 rounded-[2px] bg-foreground" />
                                    Campaign (core, untouched)
                                </span>
                                <span className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                                    <span className="h-2.5 w-2.5 rounded-[2px] bg-blue-600" />
                                    Publication (one push, own metrics)
                                </span>
                                <span className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                                    <span className="h-2.5 w-2.5 rounded-[2px] bg-indigo-300 dark:bg-indigo-500" />
                                    Change (each edit in that push)
                                </span>
                            </div>
                        </CardHeader>
                        <CardContent>
                            <div className="rounded-lg border overflow-x-auto bg-background">
                                <Table>
                                    <TableHeader>
                                        <TableRow className="bg-muted/35 hover:bg-muted/35 border-b">
                                            <TableHead className="sticky left-0 z-20 bg-muted/95 backdrop-blur-xs border-r min-w-[280px] max-w-[320px] text-xs font-medium text-muted-foreground py-3">
                                                <button type="button" className="inline-flex items-center gap-1 hover:text-foreground transition-colors" onClick={() => toggleCampaignSort("campaign_name")}>
                                                    Campaign / Publication / Change <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("leads")}>
                                                    Leads (% share) <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("daily_budget")}>
                                                    Daily Budget <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("total_spend")}>
                                                    Spend <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("cpl")}>
                                                    CPL <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">Worked</TableHead>
                                            <TableHead className="text-right whitespace-nowrap">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("interested_pct")}>
                                                    Interested <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("stips")}>
                                                    Stips <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">Sent to Store</TableHead>
                                            <TableHead className="text-right whitespace-nowrap">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("appt_set")}>
                                                    Appt Set <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("show_rate_pct")}>
                                                    Showed (Show %) <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">No Show</TableHead>
                                            <TableHead className="text-right whitespace-nowrap">
                                                <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleCampaignSort("converted")}>
                                                    Sold (Conv %) <ArrowUpDown className="h-3 w-3" />
                                                </button>
                                            </TableHead>
                                            <TableHead className="text-right whitespace-nowrap">Lost</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {sortedCampaigns.length === 0 ? (
                                            <TableEmpty title="No leads in this period" description="Try expanding the date range or clearing filters." />
                                        ) : (
                                            sortedCampaigns.map((row) => {
                                                const isExpanded = expandedCampaigns.has(row.campaign_name)
                                                const pubs = row.publications ?? []
                                                const newestPubId = pubs.length > 0 ? pubs[0].publication_id : null
                                                const fmtShortDate = (iso: string) => {
                                                    try {
                                                        return format(parseISO(iso), "MMM d, yyyy")
                                                    } catch {
                                                        return iso.slice(0, 10)
                                                    }
                                                }
                                                return (
                                                <React.Fragment key={row.campaign_name}>
                                                <TableRow
                                                    className={cn(
                                                        "cursor-pointer hover:bg-muted/40",
                                                        campaigns.includes(row.campaign_name) && "bg-primary/5"
                                                    )}
                                                    onClick={() => setCampaigns((prev) => toggleValue(prev, row.campaign_name))}
                                                >
                                                    <TableCell
                                                        className={cn(
                                                            "sticky left-0 z-10 border-r font-medium min-w-[280px] max-w-[320px] py-3.5",
                                                            campaigns.includes(row.campaign_name) ? "bg-muted" : "bg-background"
                                                        )}
                                                        title={row.campaign_name}
                                                    >
                                                        <div className="flex items-start gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation()
                                                                    toggleExpandCampaign(row.campaign_name, newestPubId)
                                                                }}
                                                                className="p-0.5 mt-0.5 rounded hover:bg-muted shrink-0"
                                                                aria-label={isExpanded ? "Collapse campaign details" : "Expand campaign details"}
                                                            >
                                                                {isExpanded ? (
                                                                    <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                                                                ) : (
                                                                    <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                                                                )}
                                                            </button>
                                                            <div className="min-w-0 flex-1">
                                                                <div className="flex items-center gap-1.5">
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
                                                                            "truncate font-semibold",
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
                                                                {(row.started_at || pubs.length > 0) && (
                                                                    <div className="text-[11px] font-normal text-muted-foreground mt-0.5">
                                                                        {row.started_at ? `Running since ${fmtShortDate(row.started_at)}` : ""}
                                                                        {row.started_at && pubs.length > 0 ? " · " : ""}
                                                                        {pubs.length > 0 ? `${pubs.length} ${pubs.length === 1 ? "publication" : "publications"}` : ""}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.leads}
                                                            pct={row.share_pct}
                                                            onClick={() => openDrill("total", `${row.campaign_name} · Leads`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums whitespace-nowrap text-xs">
                                                        {row.daily_budget != null ? (
                                                            <span className="font-medium text-foreground">
                                                                {fmtMoney(row.daily_budget, row.currency)}
                                                                <span className="text-[10px] text-muted-foreground">/d</span>
                                                            </span>
                                                        ) : (
                                                            <span className="text-muted-foreground">—</span>
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums whitespace-nowrap text-xs">
                                                        {(row.total_spend ?? 0) > 0 ? (
                                                            <div className="font-medium text-foreground">
                                                                {fmtMoney(row.total_spend, row.currency)}
                                                                {row.spend_estimated && (
                                                                    <span className="ml-1 text-[10px] font-normal text-muted-foreground">est.</span>
                                                                )}
                                                            </div>
                                                        ) : (
                                                            <span className="text-muted-foreground">—</span>
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-right tabular-nums whitespace-nowrap text-xs">
                                                        {row.cpl != null ? (
                                                            <span className="font-semibold text-foreground">
                                                                {fmtMoney(row.cpl, row.currency)}
                                                            </span>
                                                        ) : (
                                                            <span className="text-muted-foreground">—</span>
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.worked}
                                                            pct={row.worked_pct}
                                                            tone={metricTone("worked", row.worked_pct, row.leads)}
                                                            onClick={() => openDrill("worked", `${row.campaign_name} · Worked`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.interested}
                                                            pct={row.interested_pct}
                                                            tone={metricTone("interested", row.interested_pct, row.leads)}
                                                            onClick={() => openDrill("interested", `${row.campaign_name} · Interested`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.stips}
                                                            pct={row.stips_pct}
                                                            onClick={() => openDrill("stips", `${row.campaign_name} · Stips`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.partner_sent}
                                                            pct={row.partner_sent_pct}
                                                            tone={metricTone("partner_sent", row.partner_sent_pct, row.leads)}
                                                            onClick={() => openDrill("partner_sent", `${row.campaign_name} · Sent to store`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.appt_set}
                                                            pct={row.appt_set_pct}
                                                            tone={metricTone("appt_set", row.appt_set_pct, row.leads)}
                                                            onClick={() => openDrill("appt_set", `${row.campaign_name} · Appointments`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.showed_up}
                                                            pct={row.show_rate_pct}
                                                            tone={metricTone("showed", row.show_rate_pct, row.appt_set)}
                                                            onClick={() => openDrill("showed_up", `${row.campaign_name} · Showed`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.no_show}
                                                            pct={row.no_show_pct}
                                                            tone={row.no_show_pct >= 40 ? "bad" : "neutral"}
                                                            onClick={() => openDrill("no_show", `${row.campaign_name} · No show`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.converted}
                                                            pct={row.converted_pct}
                                                            tone={metricTone("sold", row.converted_pct, row.leads)}
                                                            onClick={() => openDrill("converted", `${row.campaign_name} · Sold`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.lost}
                                                            pct={row.lost_pct}
                                                            onClick={() => openDrill("lost", `${row.campaign_name} · Lost`, { campaign: [row.campaign_name] })}
                                                        />
                                                    </TableCell>
                                                </TableRow>
                                                {isExpanded && (
                                                    <>
                                                        {/* Campaign Message + Manage Link bar (visually nested under Campaign) */}
                                                        <TableRow className="bg-slate-50/80 dark:bg-slate-900/40 hover:bg-slate-50/80 border-t border-b border-slate-200/80 dark:border-slate-800">
                                                            <TableCell colSpan={14} className="py-2.5 pl-6 pr-4 border-l-[4px] border-l-slate-300 dark:border-l-slate-700">
                                                                <div
                                                                    className="sticky left-6 w-[min(100%,calc(100vw-6rem))] lg:w-[min(100%,calc(100vw-23rem))] flex flex-wrap items-center justify-between gap-3 text-xs pr-2"
                                                                    onClick={(e) => e.stopPropagation()}
                                                                >
                                                                    <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                                                                        {row.targeting_message ? (
                                                                            <div className="text-muted-foreground leading-relaxed">
                                                                                <span className="font-semibold uppercase tracking-wider text-[10px] mr-2 text-muted-foreground/80">MESSAGE</span>
                                                                                <span className="text-foreground">{row.targeting_message}</span>
                                                                            </div>
                                                                        ) : (
                                                                            <span className="text-[11px] text-muted-foreground">
                                                                                Publications sit inside this campaign. Each one lists its own leads. Expand one to see its changes.
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div className="flex items-center gap-3 shrink-0">
                                                                        {(() => {
                                                                            const internalCount = (row.change_history ?? []).filter(
                                                                                (ch) => ch.scope === "internal"
                                                                            ).length
                                                                            if (internalCount === 0) return null
                                                                            const isShowingInternal = Boolean(showInternalByCampaign[row.campaign_name])
                                                                            return (
                                                                                <button
                                                                                    type="button"
                                                                                    onClick={() =>
                                                                                        setShowInternalByCampaign((prev) => ({
                                                                                            ...prev,
                                                                                            [row.campaign_name]: !isShowingInternal,
                                                                                        }))
                                                                                    }
                                                                                    className="text-[11px] font-medium text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
                                                                                >
                                                                                    {isShowingInternal ? "Hide" : "Show"} CRM Logs ({internalCount})
                                                                                </button>
                                                                            )
                                                                        })()}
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
                                                            </TableCell>
                                                        </TableRow>

                                                        {/* Level 2: Publication rows (clearly nested under Campaign with uniform tinted surface & clean numbers only) */}
                                                        {pubs.length === 0 ? (
                                                            <TableRow className="bg-slate-50/70 dark:bg-slate-900/40 hover:bg-slate-50/70 border-b-2 border-b-slate-200 dark:border-b-slate-700">
                                                                <TableCell colSpan={14} className="py-3 pl-8 pr-4 border-l-[4px] border-l-blue-500/60 text-xs text-muted-foreground">
                                                                    No publications logged for this campaign yet.{" "}
                                                                    {row.campaign_mapping_id && (
                                                                        <Link
                                                                            href={`/settings/campaign-mappings/${row.campaign_mapping_id}`}
                                                                            className="font-medium text-primary hover:underline"
                                                                            onClick={(e) => e.stopPropagation()}
                                                                        >
                                                                            Open Manage campaign to add a publication
                                                                        </Link>
                                                                    )}
                                                                </TableCell>
                                                            </TableRow>
                                                        ) : (
                                                            <>
                                                            <TableRow className="bg-blue-50/70 hover:bg-blue-50/70 dark:bg-blue-950/30 dark:hover:bg-blue-950/30 border-b border-blue-100 dark:border-blue-900/50">
                                                                <TableCell colSpan={14} className="py-1.5 pl-10 border-l-[4px] border-l-blue-600">
                                                                    <div className="sticky left-10 text-[11px] font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-300">
                                                                        Publications in this campaign
                                                                    </div>
                                                                </TableCell>
                                                            </TableRow>
                                                            {pubs.map((pub, pubIdx) => {
                                                                const isPubExpanded = expandedPublications.has(pub.publication_id)
                                                                const pubLabel = pub.title || `Publication ${pub.publication_number}`
                                                                const pubLeads = pub.customers ?? []
                                                                const isLastPub = pubIdx === pubs.length - 1
                                                                const hasFooterBelow =
                                                                    Boolean(showInternalByCampaign[row.campaign_name]) ||
                                                                    (row.stores_sold && row.stores_sold.length > 0) ||
                                                                    (row.customers && row.customers.length > 0)
                                                                const endOfCampaignBorder = "border-b border-blue-100/80 dark:border-blue-900/40"
                                                                return (
                                                                    <React.Fragment key={pub.publication_id}>
                                                                        <TableRow
                                                                            className={cn(
                                                                                "bg-slate-50/95 dark:bg-slate-900/70 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 cursor-pointer transition-colors",
                                                                                endOfCampaignBorder
                                                                            )}
                                                                            onClick={(e) => {
                                                                                e.stopPropagation()
                                                                                toggleExpandPublication(pub.publication_id)
                                                                            }}
                                                                        >
                                                                            <TableCell className="sticky left-0 z-10 bg-blue-50/80 dark:bg-blue-950/40 border-r border-l-[4px] border-l-blue-600 py-3 pl-10 pr-3 min-w-[280px] max-w-[320px]">
                                                                                <div className="flex items-start gap-2">
                                                                                    <button
                                                                                        type="button"
                                                                                        className="p-0.5 mt-0.5 rounded hover:bg-blue-100/70 dark:hover:bg-blue-900/40 shrink-0"
                                                                                        aria-label={isPubExpanded ? "Collapse publication" : "Expand publication"}
                                                                                    >
                                                                                        {isPubExpanded ? (
                                                                                            <ChevronDown className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                                                                                        ) : (
                                                                                            <ChevronRight className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                                                                                        )}
                                                                                    </button>
                                                                                    <div className="min-w-0 flex-1 space-y-0.5">
                                                                                        <div className="flex flex-wrap items-center gap-1.5">
                                                                                            <span className="font-semibold text-xs text-foreground">
                                                                                                {pubLabel}
                                                                                            </span>
                                                                                            <Badge
                                                                                                variant="secondary"
                                                                                                className="h-4 px-1.5 text-[10px] font-medium bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-300 border-0"
                                                                                            >
                                                                                                {pub.changes.length} {pub.changes.length === 1 ? "change" : "changes"}
                                                                                            </Badge>
                                                                                        </div>
                                                                                        <div className="text-[11px] text-muted-foreground">
                                                                                            Published {fmtShortDate(pub.published_at)} → {pub.effective_end_at ? fmtShortDate(pub.effective_end_at) : "Ongoing"}
                                                                                            {" · "}
                                                                                            {pubLeads.length} {pubLeads.length === 1 ? "lead" : "leads"}
                                                                                        </div>
                                                                                    </div>
                                                                                </div>
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.leads}
                                                                                    pct={pub.share_pct}
                                                                                    onClick={() => openLeadList(`${pubLabel} · Leads`, customersToDrillLeads(pubLeads, "total"))}
                                                                                />
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3 tabular-nums whitespace-nowrap text-xs">
                                                                                {pub.daily_budget != null ? (
                                                                                    <span className="font-medium text-foreground">
                                                                                        {fmtMoney(pub.daily_budget, row.currency)}
                                                                                        <span className="text-[10px] text-muted-foreground">/d</span>
                                                                                    </span>
                                                                                ) : (
                                                                                    <span className="text-muted-foreground">—</span>
                                                                                )}
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3 tabular-nums whitespace-nowrap text-xs">
                                                                                {pub.spend > 0 ? (
                                                                                    <span className="font-medium text-foreground">
                                                                                        {fmtMoney(pub.spend, row.currency)}
                                                                                        {pub.spend_estimated && (
                                                                                            <span className="ml-1 text-[10px] font-normal text-muted-foreground">est.</span>
                                                                                        )}
                                                                                    </span>
                                                                                ) : (
                                                                                    <span className="text-muted-foreground">—</span>
                                                                                )}
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3 tabular-nums whitespace-nowrap text-xs">
                                                                                {pub.cpl != null ? (
                                                                                    <span className="font-semibold text-foreground">
                                                                                        {fmtMoney(pub.cpl, row.currency)}
                                                                                    </span>
                                                                                ) : (
                                                                                    <span className="text-muted-foreground">—</span>
                                                                                )}
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.worked}
                                                                                    pct={pub.worked_pct}
                                                                                    tone={metricTone("worked", pub.worked_pct, pub.leads)}
                                                                                    onClick={() => openLeadList(`${pubLabel} · Worked`, customersToDrillLeads(pubLeads, "worked"))}
                                                                                />
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.interested}
                                                                                    pct={pub.interested_pct}
                                                                                    tone={metricTone("interested", pub.interested_pct, pub.leads)}
                                                                                    onClick={() => openLeadList(`${pubLabel} · Interested`, customersToDrillLeads(pubLeads, "interested"))}
                                                                                />
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.stips}
                                                                                    pct={pub.stips_pct}
                                                                                    onClick={() => openLeadList(`${pubLabel} · Stips`, customersToDrillLeads(pubLeads, "stips"))}
                                                                                />
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.partner_sent}
                                                                                    pct={pub.partner_sent_pct}
                                                                                    tone={metricTone("partner_sent", pub.partner_sent_pct, pub.leads)}
                                                                                    onClick={() => openLeadList(`${pubLabel} · Sent to store`, customersToDrillLeads(pubLeads, "partner_sent"))}
                                                                                />
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.appt_set}
                                                                                    pct={pub.appt_set_pct}
                                                                                    tone={metricTone("appt_set", pub.appt_set_pct, pub.leads)}
                                                                                    onClick={() => openLeadList(`${pubLabel} · Appointments`, customersToDrillLeads(pubLeads, "appt_set"))}
                                                                                />
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.showed_up}
                                                                                    pct={pub.show_rate_pct}
                                                                                    tone={metricTone("showed", pub.show_rate_pct, pub.appt_set)}
                                                                                    onClick={() => openLeadList(`${pubLabel} · Showed`, customersToDrillLeads(pubLeads, "showed_up"))}
                                                                                />
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.no_show}
                                                                                    pct={pub.no_show_pct}
                                                                                    tone={pub.no_show_pct >= 40 ? "bad" : "neutral"}
                                                                                    onClick={() => openLeadList(`${pubLabel} · No show`, customersToDrillLeads(pubLeads, "no_show"))}
                                                                                />
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.converted}
                                                                                    pct={pub.converted_pct}
                                                                                    tone={metricTone("sold", pub.converted_pct, pub.leads)}
                                                                                    onClick={() => openLeadList(`${pubLabel} · Sold`, customersToDrillLeads(pubLeads, "converted"))}
                                                                                />
                                                                            </TableCell>
                                                                            <TableCell className="text-right py-3">
                                                                                <CountWithPct
                                                                                    count={pub.lost}
                                                                                    pct={pub.lost_pct}
                                                                                    onClick={() => openLeadList(`${pubLabel} · Lost`, customersToDrillLeads(pubLeads, "lost"))}
                                                                                />
                                                                            </TableCell>
                                                                        </TableRow>

                                                                        {/* Level 3: Individual changes deeply nested inside this Publication */}
                                                                        {isPubExpanded && pub.changes.map((ch) => {
                                                                            const catMeta = CHANGE_CATEGORY_META[ch.category] || CHANGE_CATEGORY_META.other
                                                                            return (
                                                                                <TableRow
                                                                                    key={ch.change_log_id}
                                                                                    className="bg-background hover:bg-muted/15 border-b border-slate-100 dark:border-slate-800/80"
                                                                                    onClick={(e) => e.stopPropagation()}
                                                                                >
                                                                                    <TableCell className="sticky left-0 z-10 bg-background border-r border-l-[6px] border-l-indigo-200 dark:border-l-indigo-800 py-3 pl-16 pr-3 min-w-[280px] max-w-[320px]">
                                                                                        <div className="space-y-1">
                                                                                            <Badge
                                                                                                variant="outline"
                                                                                                className={cn("text-[10px] h-4 px-1.5 font-semibold", catMeta.className)}
                                                                                            >
                                                                                                {catMeta.label}
                                                                                            </Badge>
                                                                                            <div className="font-semibold text-xs text-foreground leading-snug">
                                                                                                {ch.summary}
                                                                                            </div>
                                                                                            {(ch.previous_value || ch.new_value) && (
                                                                                                <div className="text-[11px] text-muted-foreground leading-snug">
                                                                                                    {ch.previous_value && <span>{ch.previous_value}</span>}
                                                                                                    {ch.previous_value && ch.new_value && <span> → </span>}
                                                                                                    {ch.new_value && <span className="font-medium text-foreground">{ch.new_value}</span>}
                                                                                                </div>
                                                                                            )}
                                                                                        </div>
                                                                                    </TableCell>
                                                                                    <TableCell colSpan={13} className="py-3 px-5 align-middle">
                                                                                        <div className="flex flex-wrap items-center justify-between gap-4">
                                                                                            <div className="flex flex-wrap items-center gap-4 min-w-0 flex-1">
                                                                                                {ch.video_url && (
                                                                                                    <div className="shrink-0">
                                                                                                        <EmbeddedChangeVideo url={ch.video_url} />
                                                                                                    </div>
                                                                                                )}
                                                                                                {ch.reason ? (
                                                                                                    <p className="text-xs text-muted-foreground leading-relaxed max-w-xl">
                                                                                                        {ch.reason}
                                                                                                    </p>
                                                                                                ) : !ch.video_url ? (
                                                                                                    <span className="text-xs text-muted-foreground/60">—</span>
                                                                                                ) : null}
                                                                                            </div>
                                                                                            <span className="text-[11px] text-muted-foreground shrink-0">
                                                                                                Results roll up to {pubLabel}
                                                                                            </span>
                                                                                        </div>
                                                                                    </TableCell>
                                                                                </TableRow>
                                                                            )
                                                                        })}
                                                                        <TableRow
                                                                                className={cn(
                                                                                    "bg-blue-50/40 hover:bg-blue-50/40 dark:bg-blue-950/20 dark:hover:bg-blue-950/20",
                                                                                    isLastPub && !hasFooterBelow
                                                                                        ? "border-b-2 border-b-slate-200 dark:border-b-slate-700"
                                                                                        : "border-b border-blue-100 dark:border-blue-900/40"
                                                                                )}
                                                                                onClick={(e) => e.stopPropagation()}
                                                                            >
                                                                                <TableCell colSpan={14} className="p-0 border-l-[6px] border-l-blue-400">
                                                                                    <div
                                                                                        className="sticky left-0 w-[min(100%,calc(100vw-6rem))] lg:w-[min(100%,calc(100vw-23rem))] p-3 pl-16"
                                                                                        onClick={(e) => e.stopPropagation()}
                                                                                    >
                                                                                        {pubLeads.length > 0 ? (
                                                                                            <CohortLeadCards
                                                                                                title={`Leads in ${pubLabel}`}
                                                                                                customers={pubLeads}
                                                                                                onOpenLead={openLead}
                                                                                            />
                                                                                        ) : (
                                                                                            <p className="text-xs text-muted-foreground">
                                                                                                No leads in this publication window.
                                                                                            </p>
                                                                                        )}
                                                                                    </div>
                                                                                </TableCell>
                                                                            </TableRow>
                                                                    </React.Fragment>
                                                                )
                                                            })}
                                                            </>
                                                        )}

                                                        {/* Optional Internal CRM Logs + Stores Sold & Customers footer */}
                                                        {(Boolean(showInternalByCampaign[row.campaign_name]) ||
                                                            (row.stores_sold && row.stores_sold.length > 0) ||
                                                            (row.customers && row.customers.length > 0)) && (
                                                            <TableRow className="bg-slate-50/60 dark:bg-slate-900/30 hover:bg-slate-50/60 border-b-2 border-b-slate-200 dark:border-b-slate-700">
                                                                <TableCell colSpan={14} className="p-0 border-l-[4px] border-l-slate-300 dark:border-l-slate-700">
                                                                    <div
                                                                        className="sticky left-0 w-[min(100%,calc(100vw-6rem))] lg:w-[min(100%,calc(100vw-23rem))] p-4 pl-6 space-y-3"
                                                                        onClick={(e) => e.stopPropagation()}
                                                                    >
                                                                        {Boolean(showInternalByCampaign[row.campaign_name]) && (() => {
                                                                            const internalChanges = (row.change_history ?? []).filter(
                                                                                (ch) => ch.scope === "internal"
                                                                            )
                                                                            if (internalChanges.length === 0) return null
                                                                            return (
                                                                                <div className="rounded-lg border bg-background p-3 space-y-2">
                                                                                    <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                                                                                        CRM / Internal Updates ({internalChanges.length})
                                                                                    </div>
                                                                                    <div className="divide-y text-xs">
                                                                                        {internalChanges.map((ch) => (
                                                                                            <div key={ch.change_log_id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                                                                                                <div>
                                                                                                    <span className="font-medium text-foreground">{ch.summary}</span>
                                                                                                    {(ch.previous_value || ch.new_value) && (
                                                                                                        <span className="ml-2 text-muted-foreground">
                                                                                                            {ch.previous_value ? `${ch.previous_value} → ` : ""}
                                                                                                            {ch.new_value}
                                                                                                        </span>
                                                                                                    )}
                                                                                                </div>
                                                                                                <span className="text-[11px] text-muted-foreground">
                                                                                                    {fmtShortDate(ch.effective_at)}
                                                                                                </span>
                                                                                            </div>
                                                                                        ))}
                                                                                    </div>
                                                                                </div>
                                                                            )
                                                                        })()}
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
                                                                    <CohortLeadCards
                                                                        title="Customers"
                                                                        customers={row.customers}
                                                                        onOpenLead={openLead}
                                                                    />
                                                                )}
                                                                            </div>
                                                                        </TableCell>
                                                                    </TableRow>
                                                                )}
                                                    </>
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
                    <div data-pdf-section className="grid gap-4 lg:grid-cols-2">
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
                                    <button type="button" onClick={() => openDrill("active", "Active")} className="rounded-md border bg-muted/30 p-2 hover:bg-muted/60">
                                        <div className="text-[11px] text-muted-foreground">Active</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {data.summary.active_leads}{" "}
                                            <span className="text-xs font-normal text-muted-foreground">
                                                ({formatPct(data.summary.active_pct)})
                                            </span>
                                        </div>
                                    </button>
                                    <button type="button" onClick={() => openDrill("converted", "Converted / Sold")} className="rounded-md border border-emerald-200/70 bg-emerald-50/40 p-2 hover:bg-emerald-50 dark:bg-emerald-950/20">
                                        <div className="text-[11px] text-emerald-700 dark:text-emerald-300">Converted</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {data.summary.converted_leads}{" "}
                                            <span className="text-xs font-normal text-muted-foreground">
                                                ({formatPct(data.summary.converted_pct)})
                                            </span>
                                        </div>
                                    </button>
                                    <button type="button" onClick={() => openDrill("lost", "Lost")} className="rounded-md border border-rose-200/70 bg-rose-50/40 p-2 hover:bg-rose-50 dark:bg-rose-950/20">
                                        <div className="text-[11px] text-rose-700 dark:text-rose-300">Lost</div>
                                        <div className="text-base font-semibold tabular-nums">
                                            {data.summary.lost_leads}{" "}
                                            <span className="text-xs font-normal text-muted-foreground">
                                                ({formatPct(data.summary.lost_pct)})
                                            </span>
                                        </div>
                                    </button>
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
                                                    <CountWithPct
                                                        count={st.count}
                                                        pct={st.pct_of_total}
                                                        onClick={() => openDrill("total", st.display_name, { stage_id: [st.stage_id] })}
                                                    />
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
                    <Card data-pdf-section>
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
                                                        <CountWithPct
                                                            count={row.leads_sent}
                                                            pct={row.share_pct}
                                                            onClick={row.partner_store_id ? () => openDrill("total", `${row.partner_store_name} · Leads`, { partner_store_id: [row.partner_store_id!] }) : undefined}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.appt_set}
                                                            pct={row.appt_set_pct}
                                                            tone={metricTone("appt_set", row.appt_set_pct, row.leads_sent)}
                                                            onClick={row.partner_store_id ? () => openDrill("appt_set", `${row.partner_store_name} · Appointments`, { partner_store_id: [row.partner_store_id!] }) : undefined}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.showed_up}
                                                            pct={row.show_rate_pct}
                                                            tone={metricTone("showed", row.show_rate_pct, row.appt_set)}
                                                            onClick={row.partner_store_id ? () => openDrill("showed_up", `${row.partner_store_name} · Showed`, { partner_store_id: [row.partner_store_id!] }) : undefined}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <CountWithPct
                                                            count={row.no_show}
                                                            pct={row.no_show_pct}
                                                            tone={row.no_show_pct >= 40 ? "bad" : "neutral"}
                                                            onClick={row.partner_store_id ? () => openDrill("no_show", `${row.partner_store_name} · No show`, { partner_store_id: [row.partner_store_id!] }) : undefined}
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
                                                            onClick={row.partner_store_id ? () => openDrill("converted", `${row.partner_store_name} · Sold`, { partner_store_id: [row.partner_store_id!] }) : undefined}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <PctBadge
                                                            value={row.sold_of_sent_pct}
                                                            tone={metricTone("sold", row.sold_of_sent_pct, row.leads_sent)}
                                                        />
                                                    </TableCell>
                                                </TableRow>
                                            ))
                                        )}
                                    </TableBody>
                                </Table>
                            </div>
                        </CardContent>
                    </Card>
                    </div>
                    <CohortDrillDialog
                        metric={drill?.metric ?? null}
                        label={drill?.label ?? ""}
                        filters={drill?.filters}
                        staticLeads={drill?.staticLeads}
                        onClose={() => setDrill(null)}
                    />
                </>
            ) : null}
        </div>
    )
}

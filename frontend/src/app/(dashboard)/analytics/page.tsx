"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import {
    startOfDay,
    endOfDay,
    parseISO,
    startOfMonth,
    endOfMonth,
    subMonths,
    format,
} from "date-fns"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { LeadsAnalysisTab } from "@/components/analytics/leads-analysis-tab"
import { StoreComparisonTab } from "@/components/analytics/store-comparison-tab"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
    TableEmpty,
} from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { AdvancedFiltersMenu, FilterField } from "@/components/ui/filter-bar"
import {
    BarChart3,
    Users,
    FileText,
    Activity,
    Calendar,
    ClipboardList,
    Inbox,
    CheckCircle,
    Loader2,
    RefreshCw,
    Download,
    LogIn,
    Store,
    X,
    Flame,
    TrendingUp,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { useRole } from "@/hooks/use-role"
import {
    ReportsService,
    type DealershipAnalysisResponse,
    type DealershipSummary,
    type SalespersonAnalysisRow,
    type CheckInRow,
    type PartnerStoreSoldRow,
    type PartnerStoreCheckInRow,
    type AnalyticsFilters,
    type LeadsOverTimeResponse,
    type LeadsByStageResponse,
    type LeadsBySourceResponse,
    type ActivitiesOverTimeResponse,
} from "@/services/reports-service"
import {
    AnalyticsBarChart,
    AnalyticsAreaChart,
    AnalyticsDonutChart,
} from "@/components/analytics/analytics-charts"
import { PartnerStoreService, type PartnerStore } from "@/services/partner-store-service"
import { TeamService } from "@/services/team-service"
import { LeadStageService, type LeadStage } from "@/services/lead-stage-service"
import { useAuthStore } from "@/stores/auth-store"
import { useOrgDealershipId } from "@/hooks/use-org-dealership"
import {
    DEFAULT_TIMEZONE,
    getDateStringInTimezone,
    getDayStartIsoInTimezone,
    getDayEndIsoInTimezone,
    shiftDateString,
} from "@/utils/timezone"
import { jsPDF } from "jspdf"
import autoTable from "jspdf-autotable"

const LEAD_SOURCES = [
    { value: "manual", label: "Manual" },
    { value: "website", label: "Website" },
    { value: "google_sheets", label: "Google Sheets" },
    { value: "meta_ads", label: "Meta Ads" },
    { value: "referral", label: "Referral" },
    { value: "walk_in", label: "Walk-in" },
]

function SummaryCard({
    title,
    value,
    icon: Icon,
    description,
    tone = "default",
}: {
    title: string
    value: number | string
    icon: React.ComponentType<{ className?: string }>
    description?: string
    tone?: "default" | "blue" | "amber" | "emerald"
}) {
    const iconTone =
        tone === "blue"
            ? "bg-blue-500/10 text-blue-600 dark:text-blue-400"
            : tone === "amber"
                ? "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                : tone === "emerald"
                    ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                    : "bg-muted text-muted-foreground"
    return (
        <Card className="border-border/70 shadow-sm hover:shadow transition-shadow">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-4 px-4">
                <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{title}</CardTitle>
                <span className={`inline-flex h-7 w-7 items-center justify-center rounded-lg ${iconTone}`}>
                    <Icon className="h-3.5 w-3.5" />
                </span>
            </CardHeader>
            <CardContent className="px-4 pb-4">
                <div className="text-2xl font-bold tracking-tight tabular-nums">
                    {typeof value === "number" ? value.toLocaleString() : value}
                </div>
                {description && <p className="text-xs text-muted-foreground mt-0.5 truncate" title={description}>{description}</p>}
            </CardContent>
        </Card>
    )
}

type DateMode = "range" | "single" | "mtd" | "last_month" | "last_30" | "last_60" | "last_90" | "months"

interface MonthOption {
    key: string // YYYY-MM
    label: string // e.g. "Nov"
    fullLabel: string // e.g. "Nov 2026"
    from: string
    to: string
}

function getRecentMonths(count = 6): MonthOption[] {
    const todayStr = getDateStringInTimezone(new Date(), DEFAULT_TIMEZONE)
    const [y, m] = todayStr.split("-").map(Number)
    const out: MonthOption[] = []
    for (let i = 0; i < count; i++) {
        const d = new Date(Date.UTC(y, m - 1 - i, 1))
        const yy = d.getUTCFullYear()
        const mm = d.getUTCMonth() + 1
        const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate()
        const key = `${yy}-${String(mm).padStart(2, "0")}`
        const from = `${key}-01`
        const to = i === 0 ? todayStr : `${key}-${String(lastDay).padStart(2, "0")}`
        const shortMonth = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })
        out.push({
            key,
            label: i === 0 ? `${shortMonth} (MTD)` : shortMonth,
            fullLabel: `${shortMonth} ${yy}`,
            from,
            to,
        })
    }
    return out
}

function lastDayOfSameMonth(dateStr: string): string {
    const parts = dateStr.split("-").map(Number)
    if (parts.length !== 3 || parts.some(Number.isNaN)) return dateStr
    const [y, m] = parts
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return `${y}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`
}

function formatRate(numerator: number, denominator: number): string {
    if (denominator <= 0) return "—"
    return `${((numerator / denominator) * 100).toFixed(1)}%`
}

function localDateString(d: Date): string {
    return getDateStringInTimezone(d, DEFAULT_TIMEZONE)
}

function applyDatePreset(mode: DateMode): { dateFrom: string; dateTo: string; singleDate: string } {
    const todayStr = getDateStringInTimezone(new Date(), DEFAULT_TIMEZONE)
    const [y, m] = todayStr.split("-").map(Number)
    if (mode === "mtd") {
        const firstOfMonth = `${y}-${String(m).padStart(2, "0")}-01`
        return {
            dateFrom: firstOfMonth,
            dateTo: todayStr,
            singleDate: todayStr,
        }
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
            singleDate: toStr,
        }
    }
    if (mode === "last_30") {
        return { dateFrom: shiftDateString(todayStr, -29), dateTo: todayStr, singleDate: todayStr }
    }
    if (mode === "last_60") {
        return { dateFrom: shiftDateString(todayStr, -59), dateTo: todayStr, singleDate: todayStr }
    }
    if (mode === "last_90") {
        return { dateFrom: shiftDateString(todayStr, -89), dateTo: todayStr, singleDate: todayStr }
    }
    return {
        dateFrom: shiftDateString(todayStr, -30),
        dateTo: todayStr,
        singleDate: todayStr,
    }
}

function buildFilters(
    dateFrom: string,
    dateTo: string,
    singleDate: string,
    dateMode: DateMode,
    dealershipId: string | null,
    assignedTo: string | null,
    bdcAgentId: string | null,
    source: string | null,
    stageId: string | null,
    partnerStoreId: string | null
): AnalyticsFilters {
    const params: AnalyticsFilters = {}
    
    // Always compute day bounds in the dealership timezone so every user sees identical numbers
    const toDealershipStartOfDay = (dateStr: string): string =>
        getDayStartIsoInTimezone(dateStr, DEFAULT_TIMEZONE)
    const toDealershipEndOfDay = (dateStr: string): string =>
        getDayEndIsoInTimezone(dateStr, DEFAULT_TIMEZONE)
    
    if (dateMode === "single" && singleDate) {
        params.date_from = toDealershipStartOfDay(singleDate)
        params.date_to = toDealershipEndOfDay(singleDate)
    } else {
        // range | mtd | last_month all use From/To
        if (dateFrom) params.date_from = toDealershipStartOfDay(dateFrom)
        if (dateTo) params.date_to = toDealershipEndOfDay(dateTo)
    }
    if (dealershipId) params.dealership_id = dealershipId
    if (assignedTo) params.assigned_to = assignedTo
    if (bdcAgentId) params.bdc_agent_id = bdcAgentId
    if (source) params.source = source
    if (stageId) params.stage_id = stageId
    if (partnerStoreId) params.partner_store_id = partnerStoreId
    return params
}

function downloadAnalysisCsv(analysis: DealershipAnalysisResponse) {
    const rows: string[][] = [
        [
            "Summary",
            "Total Leads",
            "Active",
            "Converted",
            "Notes",
            "Follow-ups scheduled (period)",
            "Follow-ups completed (period)",
            "Appts set (period)",
            "Appts still confirmed (period)",
            "Notes Fri",
            "Outbound calls Fri",
            "Appts Sat",
            "Check-ins (period)",
        ],
        [
            "Dealership",
            String(analysis.summary.total_leads),
            String(analysis.summary.active_leads),
            String(analysis.summary.converted_leads),
            String(analysis.summary.total_notes),
            String(analysis.summary.total_follow_ups_scheduled_in_period),
            String(analysis.summary.total_follow_ups_completed_in_period),
            String(analysis.summary.total_appointments),
            String(analysis.summary.total_appointments_confirmed_in_period),
            String(analysis.summary.notes_friday),
            String(analysis.summary.outbound_calls_friday),
            String(analysis.summary.appointments_contacted_saturday),
            String(analysis.summary.total_check_ins_in_period),
        ],
        [],
        [
            "Salesperson",
            "Leads",
            "Last note",
            "Notes",
            "FU scheduled",
            "FU completed",
            "Appts set",
            "Appts conf.",
            "Notes Fri",
            "Calls Fri",
            "Appts Sat",
            "Check-ins",
        ],
        ...analysis.salespeople.map((r) => [
            r.user_name,
            String(r.leads_assigned),
            (r.last_note_content ?? "").replace(/"/g, '""'),
            String(r.notes_added),
            String(r.follow_ups_scheduled_in_period),
            String(r.follow_ups_completed_in_period),
            String(r.appointments_scheduled_in_period),
            String(r.appointments_confirmed_in_period),
            String(r.notes_friday),
            String(r.outbound_calls_friday),
            String(r.appointments_contacted_saturday),
            String(r.check_ins_in_period),
        ]),
        [],
        ["Partner store", "Sold"],
        ...(analysis.sold_by_partner_store ?? []).map((r) => [
            r.partner_store_name,
            String(r.sold_count),
        ]),
        [],
        ["Lead", "Assigned to", "Checked in at", "Checked in by", "Partner store", "Outcome"],
        ...(analysis.check_ins ?? []).map((r) => [
            r.lead_name,
            r.assigned_to_name ?? "",
            r.checked_in_at ? new Date(r.checked_in_at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : "",
            r.checked_in_by_name ?? "",
            r.partner_store_name ?? "",
            r.outcome ?? "",
        ]),
    ]
    const csv = rows.map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n")
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `analytics-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
}

function downloadAnalysisPdf(
    analysis: DealershipAnalysisResponse,
    options: { dateRangeLabel: string; salespersonName: string }
) {
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" })
    const pageW = doc.internal.pageSize.getWidth()
    const margin = 14
    let y = margin

    doc.setFontSize(18)
    doc.setFont("helvetica", "bold")
    doc.text("Carvamonos Analytics Report", margin, y)
    y += 10

    doc.setFontSize(10)
    doc.setFont("helvetica", "normal")
    doc.text(`Date range: ${options.dateRangeLabel}`, margin, y)
    y += 6
    doc.text(`Assigned to: ${options.salespersonName}`, margin, y)
    y += 12

    autoTable(doc, {
        startY: y,
        head: [["Metric", "Value"]],
        body: [
            ["Total leads", String(analysis.summary.total_leads)],
            ["Active leads", String(analysis.summary.active_leads)],
            ["Converted leads (sold in period)", String(analysis.summary.converted_leads)],
            [
                "Conversion %",
                analysis.summary.total_leads > 0
                    ? `${((analysis.summary.converted_leads / analysis.summary.total_leads) * 100).toFixed(1)}%`
                    : "—",
            ],
            ["Notes (in period)", String(analysis.summary.total_notes)],
            ["Follow-ups scheduled (in period)", String(analysis.summary.total_follow_ups_scheduled_in_period)],
            ["Follow-ups completed (in period)", String(analysis.summary.total_follow_ups_completed_in_period)],
            ["Appointments set (in period)", String(analysis.summary.total_appointments)],
            ["Appointments still confirmed (in period)", String(analysis.summary.total_appointments_confirmed_in_period)],
            ["Notes (Friday)", String(analysis.summary.notes_friday)],
            ["Outbound calls (Friday)", String(analysis.summary.outbound_calls_friday)],
            ["Appointments (Saturday)", String(analysis.summary.appointments_contacted_saturday)],
            ["Check-ins (in period)", String(analysis.summary.total_check_ins_in_period)],
        ],
        margin: { left: margin },
        theme: "grid",
        headStyles: { fillColor: [59, 130, 246] },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 12

    autoTable(doc, {
        startY: y,
        head: [["Name", "Leads", "Notes", "FU sched.", "FU done", "Appts set", "Appts conf.", "Notes Fri", "Calls Fri", "Appts Sat", "Check-ins"]],
        body: analysis.salespeople.map((r) => [
            r.user_name,
            String(r.leads_assigned),
            String(r.notes_added),
            String(r.follow_ups_scheduled_in_period),
            String(r.follow_ups_completed_in_period),
            String(r.appointments_scheduled_in_period),
            String(r.appointments_confirmed_in_period),
            String(r.notes_friday),
            String(r.outbound_calls_friday),
            String(r.appointments_contacted_saturday),
            String(r.check_ins_in_period),
        ]),
        margin: { left: margin },
        theme: "grid",
        headStyles: { fillColor: [59, 130, 246] },
        styles: { fontSize: 8 },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10

    if (analysis.sold_by_partner_store && analysis.sold_by_partner_store.length > 0) {
        doc.setFontSize(11)
        doc.setFont("helvetica", "bold")
        doc.text("Sold by partner store", margin, y)
        y += 8
        autoTable(doc, {
            startY: y,
            head: [["Partner store", "Sold"]],
            body: analysis.sold_by_partner_store.map((r) => [r.partner_store_name, String(r.sold_count)]),
            margin: { left: margin },
            theme: "grid",
            headStyles: { fillColor: [59, 130, 246] },
            styles: { fontSize: 8 },
        })
        y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10
    }

    if (analysis.check_ins && analysis.check_ins.length > 0) {
        doc.setFontSize(11)
        doc.setFont("helvetica", "bold")
        doc.text("Check-ins (in period)", margin, y)
        y += 8
        autoTable(doc, {
            startY: y,
            head: [["Lead", "Assigned to", "Checked in at", "Checked in by", "Partner store", "Outcome"]],
            body: analysis.check_ins.map((r) => [
                r.lead_name,
                r.assigned_to_name ?? "—",
                r.checked_in_at ? new Date(r.checked_in_at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : "—",
                r.checked_in_by_name ?? "—",
                r.partner_store_name ?? "—",
                r.outcome ?? "—",
            ]),
            margin: { left: margin },
            theme: "grid",
            headStyles: { fillColor: [59, 130, 246] },
            styles: { fontSize: 8 },
        })
        y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 12
    }

    const finalY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
    doc.setFontSize(8)
    doc.setTextColor(128, 128, 128)
    doc.text(`Generated at ${new Date().toISOString()}`, margin, finalY + 10)
    doc.text("Leeds CRM — Analytics", pageW - margin, finalY + 10, { align: "right" })

    doc.save(`analytics-report-${new Date().toISOString().slice(0, 10)}.pdf`)
}

function AnalyticsPageContent() {
    const router = useRouter()
    const searchParams = useSearchParams()
    const { isDealershipAdmin, isDealershipOwner, isSuperAdmin, isBdc } = useRole()
    const { user } = useAuthStore()
    const orgDealershipId = useOrgDealershipId()
    const canView = isDealershipAdmin || isDealershipOwner || isSuperAdmin || isBdc

    const rawTab = searchParams.get("tab")
    const urlTab: "overview" | "leads" | "stores" =
        rawTab === "leads" ? "leads" : rawTab === "stores" ? "stores" : "overview"
    const [activeTab, setActiveTab] = React.useState<"overview" | "leads" | "stores">(urlTab)

    React.useEffect(() => {
        setActiveTab(urlTab)
    }, [urlTab])

    const handleTabChange = (next: "overview" | "leads" | "stores") => {
        setActiveTab(next)
        const target =
            next === "leads"
                ? "/analytics?tab=leads"
                : next === "stores"
                    ? "/analytics?tab=stores"
                    : "/analytics"
        router.replace(target, { scroll: false })
    }
    const [analysis, setAnalysis] = React.useState<DealershipAnalysisResponse | null>(null)
    const [leadsOverTime, setLeadsOverTime] = React.useState<LeadsOverTimeResponse | null>(null)
    const [leadsByStage, setLeadsByStage] = React.useState<LeadsByStageResponse | null>(null)
    const [leadsBySource, setLeadsBySource] = React.useState<LeadsBySourceResponse | null>(null)
    const [activitiesOverTime, setActivitiesOverTime] = React.useState<ActivitiesOverTimeResponse | null>(null)
    const [loading, setLoading] = React.useState(true)
    const [error, setError] = React.useState<string | null>(null)

    const recentMonths = React.useMemo(() => getRecentMonths(6), [])
    const [dateMode, setDateMode] = React.useState<DateMode>("mtd")
    const [selectedMonths, setSelectedMonths] = React.useState<string[]>(() => [getRecentMonths(1)[0].key])
    const [singleDate, setSingleDate] = React.useState<string>(() => applyDatePreset("mtd").singleDate)
    const [dateFrom, setDateFrom] = React.useState<string>(() => applyDatePreset("mtd").dateFrom)
    const [dateTo, setDateTo] = React.useState<string>(() => applyDatePreset("mtd").dateTo)

    const handleDateModeChange = (mode: DateMode) => {
        setDateMode(mode)
        if (mode === "mtd" || mode === "last_month" || mode === "last_30" || mode === "last_60" || mode === "last_90") {
            const preset = applyDatePreset(mode)
            setDateFrom(preset.dateFrom)
            setDateTo(preset.dateTo)
            setSingleDate(preset.singleDate)
            if (mode === "mtd") setSelectedMonths([recentMonths[0].key])
            else if (mode === "last_month" && recentMonths[1]) setSelectedMonths([recentMonths[1].key])
            else setSelectedMonths([])
        } else if (mode === "single" || mode === "range") {
            setSelectedMonths([])
        }
    }

    const handleToggleMonth = (monthKey: string) => {
        setSelectedMonths((prev) => {
            const exists = prev.includes(monthKey)
            let next = exists ? prev.filter((k) => k !== monthKey) : [...prev, monthKey]
            if (next.length === 0) next = [monthKey]
            next.sort() // chronological YYYY-MM
            const firstOpt = recentMonths.find((m) => m.key === next[0])
            const lastOpt = recentMonths.find((m) => m.key === next[next.length - 1])
            if (firstOpt && lastOpt) {
                setDateMode("months")
                setDateFrom(firstOpt.from)
                setDateTo(lastOpt.to)
            }
            return next
        })
    }

    const effectiveDateFrom = dateMode === "single" ? singleDate : dateFrom
    const effectiveDateTo = dateMode === "single" ? singleDate : dateTo
    const dealershipId = orgDealershipId || user?.dealership_id || null
    const [assignedTo, setAssignedTo] = React.useState<string | null>(null)
    const [bdcAgentId, setBdcAgentId] = React.useState<string | null>(null)
    const [source, setSource] = React.useState<string | null>(null)
    const [stageId, setStageId] = React.useState<string | null>(null)
    const [partnerStoreId, setPartnerStoreId] = React.useState<string | null>(null)
    const [partnerStores, setPartnerStores] = React.useState<PartnerStore[]>([])

    const [salespersons, setSalespersons] = React.useState<Array<{ id: string; first_name: string; last_name: string }>>([])
    const [bdcAgents, setBdcAgents] = React.useState<Array<{ id: string; first_name: string; last_name: string }>>([])
    const [stages, setStages] = React.useState<LeadStage[]>([])

    React.useEffect(() => {
        if (!canView) return
        const did = dealershipId || orgDealershipId || (user?.dealership_id ?? undefined)
        TeamService.getSalespersons(did).then(setSalespersons).catch(() => setSalespersons([]))
    }, [canView, dealershipId, orgDealershipId, user?.dealership_id])
    
    React.useEffect(() => {
        if (!canView) return
        TeamService.listBdcAgents().then(setBdcAgents).catch(() => setBdcAgents([]))
    }, [canView])
    
    React.useEffect(() => {
        LeadStageService.list().then(setStages).catch(() => setStages([]))
    }, [])

    React.useEffect(() => {
        if (!canView) return
        PartnerStoreService.list({ active_only: false })
            .then((res) => setPartnerStores(res.items))
            .catch(() => setPartnerStores([]))
    }, [canView])

    const fetchAll = React.useCallback(async () => {
        if (!canView) return
        const effectiveDealershipId = dealershipId || orgDealershipId || null
        setLoading(true)
        setError(null)
        const filters = buildFilters(dateFrom, dateTo, singleDate, dateMode, effectiveDealershipId, assignedTo, bdcAgentId, source, stageId, partnerStoreId)
        try {
            const [analysisRes, overTimeRes, byStageRes, bySourceRes, activitiesRes] = await Promise.all([
                ReportsService.getDealershipAnalysis(filters),
                ReportsService.getLeadsOverTime(filters, "day"),
                ReportsService.getLeadsByStage(filters),
                ReportsService.getLeadsBySource(filters),
                ReportsService.getActivitiesOverTime(filters),
            ])
            setAnalysis(analysisRes)
            setLeadsOverTime(overTimeRes)
            setLeadsByStage(byStageRes)
            setLeadsBySource(bySourceRes)
            setActivitiesOverTime(activitiesRes)
        } catch (e: unknown) {
            const message =
                e && typeof e === "object" && "response" in e
                    ? (e as { response?: { data?: { detail?: string } } }).response?.data?.detail
                    : "Failed to load analytics"
            setError(typeof message === "string" ? message : "Failed to load analytics")
        } finally {
            setLoading(false)
        }
    }, [canView, isBdc, orgDealershipId, dateFrom, dateTo, singleDate, dateMode, dealershipId, assignedTo, bdcAgentId, source, stageId, partnerStoreId])

    React.useEffect(() => {
        fetchAll()
    }, [fetchAll])

    if (!canView) {
        return (
            <div className="space-y-6">
                <h1 className="text-3xl font-bold tracking-tight">Analytics</h1>
                <Card>
                    <CardContent className="flex flex-col items-center justify-center py-12">
                        <BarChart3 className="h-16 w-16 text-muted-foreground/30 mb-4" />
                        <p className="text-muted-foreground text-center max-w-md">
                            You don&apos;t have permission to view analytics. This page is for managers and BDC agents.
                        </p>
                    </CardContent>
                </Card>
            </div>
        )
    }

    const selectedStoreObj = React.useMemo(
        () => (partnerStoreId ? partnerStores.find((s) => s.id === partnerStoreId) ?? null : null),
        [partnerStoreId, partnerStores]
    )

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-3">
                        <h1 className="text-3xl font-bold tracking-tight">Analytics</h1>
                        {selectedStoreObj && (
                            <Badge variant="secondary" className="gap-1.5 px-3 py-1 text-sm font-medium">
                                <Store className="h-3.5 w-3.5 text-primary" />
                                <span>
                                    {selectedStoreObj.brand
                                        ? `${selectedStoreObj.name} (${selectedStoreObj.brand})`
                                        : selectedStoreObj.name}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setPartnerStoreId(null)}
                                    className="ml-1 rounded-full p-0.5 hover:bg-muted-foreground/20"
                                    aria-label="Clear store filter"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </Badge>
                        )}
                    </div>
                    <p className="text-muted-foreground">
                        Store performance overview, customer cohort analysis, and team productivity.
                    </p>
                </div>
            </div>

            {/* Unified Compact Date Control Bar — shared across all tabs */}
            <Card className="border-border/70 shadow-sm">
                <CardContent className="py-3 px-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                        {recentMonths.map((mo) => {
                            const active = selectedMonths.includes(mo.key)
                            return (
                                <Button
                                    key={mo.key}
                                    type="button"
                                    size="sm"
                                    variant={active ? "default" : "outline"}
                                    className="h-7 px-2.5 text-xs rounded-full"
                                    onClick={() => handleToggleMonth(mo.key)}
                                >
                                    {mo.label}
                                </Button>
                            )
                        })}
                        <div className="h-4 w-px bg-border mx-1 hidden sm:block" />
                        {(
                            [
                                ["last_30", "30d"],
                                ["last_60", "60d"],
                                ["last_90", "90d"],
                            ] as const
                        ).map(([modeKey, lbl]) => (
                            <Button
                                key={modeKey}
                                type="button"
                                size="sm"
                                variant={dateMode === modeKey ? "secondary" : "ghost"}
                                className="h-7 px-2 text-xs rounded-full"
                                onClick={() => handleDateModeChange(modeKey)}
                            >
                                {lbl}
                            </Button>
                        ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <input
                            type="date"
                            value={dateFrom}
                            aria-label="From date"
                            onChange={(e) => {
                                const nextFrom = e.target.value
                                setDateFrom(nextFrom)
                                if (nextFrom) {
                                    // Auto-set To to the last day of that month for quick month-by-month review
                                    setDateTo(lastDayOfSameMonth(nextFrom))
                                }
                                setDateMode("range")
                                setSelectedMonths([])
                            }}
                            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
                        />
                        <span className="text-xs text-muted-foreground">to</span>
                        <input
                            type="date"
                            value={dateTo}
                            aria-label="To date"
                            onChange={(e) => {
                                setDateTo(e.target.value)
                                setDateMode("range")
                                setSelectedMonths([])
                            }}
                            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
                        />
                    </div>
                </CardContent>
            </Card>

            <Tabs value={activeTab} onValueChange={(v) => handleTabChange(v as "overview" | "leads" | "stores")} className="space-y-6">
                <TabsList>
                    <TabsTrigger value="overview">Overview</TabsTrigger>
                    <TabsTrigger value="leads">Leads Analysis</TabsTrigger>
                    <TabsTrigger value="stores">Store Comparison</TabsTrigger>
                </TabsList>

                <TabsContent value="stores" className="mt-0">
                    <StoreComparisonTab
                        orgDealershipId={dealershipId || orgDealershipId}
                        sharedDateFrom={effectiveDateFrom}
                        sharedDateTo={effectiveDateTo}
                    />
                </TabsContent>

                <TabsContent value="leads" className="mt-0">
                    <LeadsAnalysisTab
                        orgDealershipId={dealershipId || orgDealershipId}
                        salespersons={salespersons}
                        bdcAgents={bdcAgents}
                        partnerStores={partnerStores}
                        stages={stages}
                        sharedDateFrom={effectiveDateFrom}
                        sharedDateTo={effectiveDateTo}
                    />
                </TabsContent>

                <TabsContent value="overview" className="mt-0 space-y-6">
            {/* Overview Filters & Exports */}
            <Card>
                <CardContent className="pt-4 pb-4 flex flex-wrap items-end gap-3">
                    <div className="flex flex-col gap-1">
                        <label className="text-xs text-muted-foreground">Partner Store</label>
                        <Select value={partnerStoreId ?? "all"} onValueChange={(v) => setPartnerStoreId(v === "all" ? null : v)}>
                            <SelectTrigger className="w-[210px] h-9">
                                <SelectValue placeholder="All stores" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All stores</SelectItem>
                                {partnerStores.map((store) => (
                                    <SelectItem key={store.id} value={store.id}>
                                        {store.brand ? `${store.name} (${store.brand})` : store.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    <AdvancedFiltersMenu
                        align="start"
                        contentClassName="w-[min(92vw,460px)]"
                        activeCount={
                            (assignedTo ? 1 : 0) +
                            (bdcAgentId ? 1 : 0) +
                            (source ? 1 : 0) +
                            (stageId ? 1 : 0)
                        }
                        onReset={() => {
                            setAssignedTo(null)
                            setBdcAgentId(null)
                            setSource(null)
                            setStageId(null)
                        }}
                    >
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <FilterField label="Assigned to">
                                <Select value={assignedTo ?? "all"} onValueChange={(v) => setAssignedTo(v === "all" ? null : v)}>
                                    <SelectTrigger className="w-full h-9">
                                        <SelectValue placeholder="All" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="all">All</SelectItem>
                                        {salespersons.map((s) => (
                                            <SelectItem key={s.id} value={s.id}>
                                                {s.first_name} {s.last_name}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </FilterField>
                            {bdcAgents.length > 0 && (
                                <FilterField label="BDC Agent">
                                    <Select value={bdcAgentId ?? "all"} onValueChange={(v) => setBdcAgentId(v === "all" ? null : v)}>
                                        <SelectTrigger className="w-full h-9">
                                            <SelectValue placeholder="All" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All</SelectItem>
                                            {bdcAgents.map((a) => (
                                                <SelectItem key={a.id} value={a.id}>
                                                    {a.first_name} {a.last_name}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </FilterField>
                            )}
                            <FilterField label="Source">
                                <Select value={source ?? "all"} onValueChange={(v) => setSource(v === "all" ? null : v)}>
                                    <SelectTrigger className="w-full h-9">
                                        <SelectValue placeholder="All" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="all">All</SelectItem>
                                        {LEAD_SOURCES.map((s) => (
                                            <SelectItem key={s.value} value={s.value}>
                                                {s.label}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </FilterField>
                            <FilterField label="Partner store">
                                <Select value={partnerStoreId ?? "all"} onValueChange={(v) => setPartnerStoreId(v === "all" ? null : v)}>
                                    <SelectTrigger className="w-full h-9">
                                        <SelectValue placeholder="All" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="all">All stores</SelectItem>
                                        {partnerStores.map((store) => (
                                            <SelectItem key={store.id} value={store.id}>
                                                {store.brand ? `${store.name} (${store.brand})` : store.name}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </FilterField>
                            <FilterField label="Stage">
                                <Select value={stageId ?? "all"} onValueChange={(v) => setStageId(v === "all" ? null : v)}>
                                    <SelectTrigger className="w-full h-9">
                                        <SelectValue placeholder="All" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="all">All</SelectItem>
                                        {stages.map((s) => (
                                            <SelectItem key={s.id} value={s.id}>
                                                {s.display_name}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </FilterField>
                        </div>
                    </AdvancedFiltersMenu>
                    <Button onClick={fetchAll} disabled={loading}>
                        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                        <span className="ml-2">{loading ? "Loading..." : "Apply"}</span>
                    </Button>
                    {analysis && (
                        <>
                            <Button variant="outline" onClick={() => downloadAnalysisCsv(analysis)}>
                                <Download className="h-4 w-4 mr-2" />
                                Export CSV
                            </Button>
                            <Button
                                variant="outline"
                                onClick={() => {
                                    const sp = assignedTo ? salespersons.find((s) => s.id === assignedTo) : null
                                    downloadAnalysisPdf(analysis, {
                                        dateRangeLabel:
                                            dateMode === "single"
                                                ? singleDate
                                                : dateMode === "mtd"
                                                    ? `This month (MTD): ${dateFrom} to ${dateTo}`
                                                    : dateMode === "last_month"
                                                        ? `Last month: ${dateFrom} to ${dateTo}`
                                                        : `${dateFrom} to ${dateTo}`,
                                        salespersonName: sp ? `${sp.first_name} ${sp.last_name}` : "Everyone",
                                    })
                                }}
                            >
                                <Download className="h-4 w-4 mr-2" />
                                Export PDF
                            </Button>
                        </>
                    )}
                </CardContent>
            </Card>

            {error && (
                <Card className="border-destructive">
                    <CardContent className="py-4 text-destructive">{error}</CardContent>
                </Card>
            )}

            {loading && !analysis && (
                <Card>
                    <CardContent className="flex flex-col items-center justify-center py-12">
                        <Loader2 className="h-10 w-10 animate-spin text-muted-foreground mb-4" />
                        <p className="text-sm text-muted-foreground">Loading analytics...</p>
                    </CardContent>
                </Card>
            )}

            {!loading && analysis && (
                <>
                    <div className="space-y-6">
                        {/* Store Performance Overview — Appointments, Check-ins & Conversions (no lead clutter) */}
                        <div>
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                                <h2 className="text-lg font-semibold">Performance Overview</h2>
                                {(analysis.summary.appointments_from_past_leads_in_period ?? 0) > 0 && (
                                    <Badge variant="outline" className="text-xs font-medium text-emerald-700 border-emerald-500/40 bg-emerald-500/10">
                                        Pipeline value: {analysis.summary.appointments_from_past_leads_in_period} of {analysis.summary.total_appointments} appts ({formatRate(analysis.summary.appointments_from_past_leads_in_period ?? 0, analysis.summary.total_appointments)}) came from prior months&apos; leads
                                    </Badge>
                                )}
                            </div>
                            <div className="grid gap-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
                                <SummaryCard
                                    title="Appointments Set"
                                    value={analysis.summary.total_appointments}
                                    icon={Calendar}
                                    tone="blue"
                                    description={
                                        (analysis.summary.appointments_from_past_leads_in_period ?? 0) > 0
                                            ? `${analysis.summary.appointments_from_past_leads_in_period} from prior months' leads`
                                            : "Created in period (excl. cancelled)"
                                    }
                                />
                                <SummaryCard
                                    title="Check-ins"
                                    value={analysis.summary.total_check_ins_in_period}
                                    icon={LogIn}
                                    tone="amber"
                                    description={
                                        (analysis.summary.check_ins_from_past_leads_in_period ?? 0) > 0
                                            ? `${analysis.summary.check_ins_from_past_leads_in_period} from prior months' leads`
                                            : "Showroom visits in period"
                                    }
                                />
                                <SummaryCard
                                    title="Show-up Rate"
                                    value={formatRate(
                                        analysis.summary.total_check_ins_in_period,
                                        analysis.summary.total_appointments
                                    )}
                                    icon={LogIn}
                                    tone="amber"
                                    description="Check-ins ÷ Appointments Set"
                                />
                                <SummaryCard
                                    title="Converted (Sold)"
                                    value={analysis.summary.converted_leads}
                                    icon={CheckCircle}
                                    tone="emerald"
                                    description="Sold in selected period"
                                />
                                <SummaryCard
                                    title="Closing Rate"
                                    value={formatRate(
                                        analysis.summary.converted_leads,
                                        analysis.summary.total_check_ins_in_period
                                    )}
                                    icon={CheckCircle}
                                    tone="emerald"
                                    description="Converted ÷ Check-ins"
                                />
                            </div>
                        </div>

                        {/* Secondary Activity Strip */}
                        <div className="flex flex-wrap items-center gap-4 rounded-lg border border-border/60 bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground">
                            <span className="inline-flex items-center gap-1.5">
                                <FileText className="h-3.5 w-3.5" />
                                Notes added: <strong className="text-foreground tabular-nums">{analysis.summary.total_notes.toLocaleString()}</strong>
                            </span>
                            <span className="text-border">|</span>
                            <span className="inline-flex items-center gap-1.5">
                                <ClipboardList className="h-3.5 w-3.5" />
                                Follow-ups: <strong className="text-foreground tabular-nums">{analysis.summary.total_follow_ups.toLocaleString()}</strong>
                            </span>
                        </div>

                        {/* Monthly Performance Over Time Chart + Day-of-Week Heat Grid */}
                        <div className="grid gap-4 lg:grid-cols-5">
                            <Card className="lg:col-span-3">
                                <CardHeader className="pb-2">
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <TrendingUp className="h-4 w-4 text-primary" />
                                        Performance Over Time (Monthly)
                                    </CardTitle>
                                    <p className="text-xs text-muted-foreground">
                                        Compare leads, appointments set, check-ins, and conversions across the last 6 months
                                    </p>
                                </CardHeader>
                                <CardContent>
                                    {analysis.monthly_trend && analysis.monthly_trend.length > 0 ? (
                                        <AnalyticsBarChart
                                            data={analysis.monthly_trend.map((m) => ({
                                                Month: m.label,
                                                Leads: m.leads,
                                                "Appts Set": m.appointments_set,
                                                "Check-ins": m.check_ins,
                                                Converted: m.converted,
                                            }))}
                                            index="Month"
                                            categories={["Leads", "Appts Set", "Check-ins", "Converted"]}
                                            colors={["slate", "blue", "amber", "emerald"]}
                                            height={260}
                                            valueFormatter={(v) => v.toLocaleString()}
                                        />
                                    ) : (
                                        <p className="text-sm text-muted-foreground py-8 text-center">No monthly trend data</p>
                                    )}
                                </CardContent>
                            </Card>

                            <Card className="lg:col-span-2">
                                <CardHeader className="pb-2">
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <Flame className="h-4 w-4 text-amber-500" />
                                        Hot Days (Day-of-Week Grid)
                                    </CardTitle>
                                    <p className="text-xs text-muted-foreground">
                                        When appointments are set vs. when customers check in
                                    </p>
                                </CardHeader>
                                <CardContent className="space-y-4">
                                    {analysis.day_of_week_heatmap && analysis.day_of_week_heatmap.length > 0 ? (
                                        (() => {
                                            const maxAppt = Math.max(1, ...analysis.day_of_week_heatmap.map((d) => d.appointments_set))
                                            const maxCi = Math.max(1, ...analysis.day_of_week_heatmap.map((d) => d.check_ins))
                                            const heatBg = (val: number, max: number, tone: "blue" | "emerald") => {
                                                if (val <= 0) return "bg-muted/40 text-muted-foreground"
                                                const ratio = val / max
                                                if (tone === "blue") {
                                                    if (ratio >= 0.75) return "bg-blue-600 text-white font-semibold"
                                                    if (ratio >= 0.45) return "bg-blue-500/70 text-white font-medium"
                                                    return "bg-blue-500/20 text-blue-900 dark:text-blue-200"
                                                }
                                                if (ratio >= 0.75) return "bg-emerald-600 text-white font-semibold"
                                                if (ratio >= 0.45) return "bg-emerald-500/70 text-white font-medium"
                                                return "bg-emerald-500/20 text-emerald-900 dark:text-emerald-200"
                                            }
                                            return (
                                                <div className="space-y-4 pt-2">
                                                    <div>
                                                        <p className="text-xs font-medium text-muted-foreground mb-2">Appointments Set</p>
                                                        <div className="grid grid-cols-7 gap-1.5">
                                                            {analysis.day_of_week_heatmap.map((d) => (
                                                                <div
                                                                    key={`appt-${d.day_index}`}
                                                                    className={`rounded-md p-2 text-center transition-colors ${heatBg(d.appointments_set, maxAppt, "blue")}`}
                                                                    title={`${d.day_label}: ${d.appointments_set} appointments set`}
                                                                >
                                                                    <div className="text-[10px] opacity-80">{d.day_label}</div>
                                                                    <div className="text-sm mt-0.5 tabular-nums">{d.appointments_set}</div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </div>
                                                    <div>
                                                        <p className="text-xs font-medium text-muted-foreground mb-2">Showroom Check-ins</p>
                                                        <div className="grid grid-cols-7 gap-1.5">
                                                            {analysis.day_of_week_heatmap.map((d) => (
                                                                <div
                                                                    key={`ci-${d.day_index}`}
                                                                    className={`rounded-md p-2 text-center transition-colors ${heatBg(d.check_ins, maxCi, "emerald")}`}
                                                                    title={`${d.day_label}: ${d.check_ins} check-ins`}
                                                                >
                                                                    <div className="text-[10px] opacity-80">{d.day_label}</div>
                                                                    <div className="text-sm mt-0.5 tabular-nums">{d.check_ins}</div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </div>
                                                </div>
                                            )
                                        })()
                                    ) : (
                                        <p className="text-sm text-muted-foreground py-8 text-center">No day-of-week data</p>
                                    )}
                                </CardContent>
                            </Card>
                        </div>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                        <Card className="border-border/70 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Leads Over Time</CardTitle>
                                <p className="text-xs text-muted-foreground">Created vs. converted by day</p>
                            </CardHeader>
                            <CardContent>
                                {leadsOverTime && leadsOverTime.series.length > 0 ? (
                                    <AnalyticsAreaChart
                                        data={leadsOverTime.series.map((d) => ({
                                            date: d.date,
                                            Created: d.leads_created,
                                            Converted: d.leads_converted,
                                        }))}
                                        index="date"
                                        categories={["Created", "Converted"]}
                                        colors={["blue", "emerald"]}
                                        height={250}
                                        valueFormatter={(v) => v.toLocaleString()}
                                    />
                                ) : (
                                    <p className="text-sm text-muted-foreground py-8 text-center">No data for selected filters</p>
                                )}
                            </CardContent>
                        </Card>
                        <Card className="border-border/70 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Leads by Stage</CardTitle>
                                <p className="text-xs text-muted-foreground">Current pipeline distribution</p>
                            </CardHeader>
                            <CardContent>
                                {leadsByStage && leadsByStage.items.length > 0 ? (
                                    <AnalyticsDonutChart
                                        data={leadsByStage.items.map((item) => ({
                                            name: item.stage_name,
                                            value: item.count,
                                        }))}
                                        colors={["blue", "emerald", "amber", "violet", "rose", "cyan", "orange"]}
                                        height={230}
                                        centerLabel="Leads"
                                    />
                                ) : (
                                    <p className="text-sm text-muted-foreground py-8 text-center">No data for selected filters</p>
                                )}
                            </CardContent>
                        </Card>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                        <Card className="border-border/70 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Leads by Source</CardTitle>
                                <p className="text-xs text-muted-foreground">Inbound channel mix</p>
                            </CardHeader>
                            <CardContent>
                                {leadsBySource && leadsBySource.items.length > 0 ? (
                                    <AnalyticsDonutChart
                                        data={leadsBySource.items.map((item) => ({
                                            name: item.source.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
                                            value: item.count,
                                        }))}
                                        colors={["emerald", "blue", "amber", "violet", "rose", "teal"]}
                                        height={230}
                                        centerLabel="Sources"
                                    />
                                ) : (
                                    <p className="text-sm text-muted-foreground py-8 text-center">No data for selected filters</p>
                                )}
                            </CardContent>
                        </Card>
                        <Card className="border-border/70 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Notes Over Time</CardTitle>
                                <p className="text-xs text-muted-foreground">Daily team notes activity</p>
                            </CardHeader>
                            <CardContent>
                                {activitiesOverTime && activitiesOverTime.series.length > 0 ? (
                                    <AnalyticsBarChart
                                        data={activitiesOverTime.series.map((d) => ({
                                            date: d.date,
                                            Notes: d.notes,
                                        }))}
                                        index="date"
                                        categories={["Notes"]}
                                        colors={["emerald"]}
                                        height={250}
                                        valueFormatter={(v) => v.toLocaleString()}
                                    />
                                ) : (
                                    <p className="text-sm text-muted-foreground py-8 text-center">No data for selected filters</p>
                                )}
                            </CardContent>
                        </Card>
                    </div>

                    <Card>
                        <CardHeader className="flex flex-row items-center justify-between">
                            <CardTitle className="text-base">Salesperson comparison</CardTitle>
                            <Button variant="outline" size="sm" onClick={() => downloadAnalysisCsv(analysis)}>
                                <Download className="h-4 w-4 mr-2" />
                                Export CSV
                            </Button>
                        </CardHeader>
                        <CardContent>
                            {analysis.salespeople.length > 0 ? (
                                <AnalyticsBarChart
                                    data={analysis.salespeople.map((r) => ({
                                        name: r.user_name.length > 14 ? r.user_name.slice(0, 14) + "…" : r.user_name,
                                        Leads: r.leads_assigned,
                                        Notes: r.notes_added,
                                        "Check-ins": r.check_ins_in_period,
                                    }))}
                                    index="name"
                                    categories={["Leads", "Notes", "Check-ins"]}
                                    colors={["blue", "emerald", "amber"]}
                                    height={280}
                                    valueFormatter={(v) => v.toLocaleString()}
                                />
                            ) : null}
                        </CardContent>
                    </Card>

                    <div>
                        <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
                            <Users className="h-5 w-5" />
                            Salesperson table
                        </h2>
                        <Card className="overflow-hidden">
                            <Table>
                                <TableHeader>
                                    <TableRow className="bg-muted/50">
                                        <TableHead>Name</TableHead>
                                        <TableHead className="text-right">Leads</TableHead>
                                        <TableHead className="max-w-[180px]">Last note</TableHead>
                                        <TableHead className="text-right">Notes</TableHead>
                                        <TableHead className="text-right">FU sched.</TableHead>
                                        <TableHead className="text-right">FU done</TableHead>
                                        <TableHead className="text-right">Appts set</TableHead>
                                        <TableHead className="text-right">Appts conf.</TableHead>
                                        <TableHead className="text-right">Notes Fri</TableHead>
                                        <TableHead className="text-right">Calls Fri</TableHead>
                                        <TableHead className="text-right">Appts Sat</TableHead>
                                        <TableHead className="text-right">Check-ins</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {analysis.salespeople.length === 0 ? (
                                        <TableEmpty
                                            icon={<Users className="h-10 w-10" />}
                                            title="No salespeople"
                                            description="No active team members."
                                        />
                                    ) : (
                                        analysis.salespeople.map((row: SalespersonAnalysisRow) => (
                                            <TableRow key={row.user_id}>
                                                <TableCell className="font-medium">
                                                    {row.user_id === "unassigned" ? (
                                                        row.user_name
                                                    ) : (
                                                        <Link href={`/analytics/salesperson/${row.user_id}`} className="hover:underline">
                                                            {row.user_name}
                                                        </Link>
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-right">{row.leads_assigned}</TableCell>
                                                <TableCell className="max-w-[180px]">
                                                    <span className="text-xs text-muted-foreground block truncate" title={row.last_note_content ?? undefined}>
                                                        {row.last_note_content
                                                            ? row.last_note_content.length > 50
                                                                ? `${row.last_note_content.slice(0, 50)}…`
                                                                : row.last_note_content
                                                            : "—"}
                                                    </span>
                                                </TableCell>
                                                <TableCell className="text-right">{row.notes_added}</TableCell>
                                                <TableCell className="text-right">{row.follow_ups_scheduled_in_period}</TableCell>
                                                <TableCell className="text-right">{row.follow_ups_completed_in_period}</TableCell>
                                                <TableCell className="text-right">{row.appointments_scheduled_in_period}</TableCell>
                                                <TableCell className="text-right">{row.appointments_confirmed_in_period}</TableCell>
                                                <TableCell className="text-right">{row.notes_friday}</TableCell>
                                                <TableCell className="text-right">{row.outbound_calls_friday}</TableCell>
                                                <TableCell className="text-right">{row.appointments_contacted_saturday}</TableCell>
                                                <TableCell className="text-right">{row.check_ins_in_period}</TableCell>
                                            </TableRow>
                                        ))
                                    )}
                                </TableBody>
                            </Table>
                        </Card>
                    </div>

                    <div className="grid gap-6 lg:grid-cols-2">
                        <div>
                            <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
                                <Store className="h-5 w-5" />
                                Sold by partner store
                            </h2>
                            <p className="text-xs text-muted-foreground -mt-2 mb-3">
                                Adds up to Converted ({analysis.summary.converted_leads}). Missing stores appear as &ldquo;No partner store&rdquo;.
                            </p>
                            <Card className="overflow-hidden">
                                <Table>
                                    <TableHeader>
                                        <TableRow className="bg-muted/50">
                                            <TableHead>Partner store</TableHead>
                                            <TableHead className="text-right">Sold</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {!analysis.sold_by_partner_store || analysis.sold_by_partner_store.length === 0 ? (
                                            <TableEmpty
                                                icon={<Store className="h-10 w-10" />}
                                                title="No sold cars"
                                                description="No leads were marked sold in the selected date range."
                                            />
                                        ) : (
                                            <>
                                                {analysis.sold_by_partner_store.map((row: PartnerStoreSoldRow) => (
                                                    <TableRow key={row.partner_store_id ?? "none"}>
                                                        <TableCell className="font-medium">{row.partner_store_name}</TableCell>
                                                        <TableCell className="text-right tabular-nums">{row.sold_count}</TableCell>
                                                    </TableRow>
                                                ))}
                                                <TableRow className="bg-muted/30 font-semibold">
                                                    <TableCell>Total</TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {analysis.sold_by_partner_store.reduce((s, r) => s + r.sold_count, 0)}
                                                    </TableCell>
                                                </TableRow>
                                            </>
                                        )}
                                    </TableBody>
                                </Table>
                            </Card>
                        </div>

                        <div>
                            <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
                                <LogIn className="h-5 w-5" />
                                Check-ins by partner store
                            </h2>
                            <p className="text-xs text-muted-foreground -mt-2 mb-3">
                                Adds up to Check-ins ({analysis.summary.total_check_ins_in_period}). Uses appointment or lead store; unassigned visits appear as &ldquo;No partner store&rdquo;.
                            </p>
                            <Card className="overflow-hidden">
                                <Table>
                                    <TableHeader>
                                        <TableRow className="bg-muted/50">
                                            <TableHead>Partner store</TableHead>
                                            <TableHead className="text-right">Check-ins</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {!analysis.check_ins_by_partner_store || analysis.check_ins_by_partner_store.length === 0 ? (
                                            <TableEmpty
                                                icon={<LogIn className="h-10 w-10" />}
                                                title="No check-ins"
                                                description="No showroom check-ins in the selected date range."
                                            />
                                        ) : (
                                            <>
                                                {analysis.check_ins_by_partner_store.map((row: PartnerStoreCheckInRow) => (
                                                    <TableRow key={row.partner_store_id ?? "none"}>
                                                        <TableCell className="font-medium">{row.partner_store_name}</TableCell>
                                                        <TableCell className="text-right tabular-nums">{row.check_in_count}</TableCell>
                                                    </TableRow>
                                                ))}
                                                <TableRow className="bg-muted/30 font-semibold">
                                                    <TableCell>Total</TableCell>
                                                    <TableCell className="text-right tabular-nums">
                                                        {analysis.check_ins_by_partner_store.reduce((s, r) => s + r.check_in_count, 0)}
                                                    </TableCell>
                                                </TableRow>
                                            </>
                                        )}
                                    </TableBody>
                                </Table>
                            </Card>
                        </div>
                    </div>

                    {/* Check-ins table (showroom visits in period) */}
                    <div>
                        <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
                            <LogIn className="h-5 w-5" />
                            Check-ins (in period)
                        </h2>
                        <Card className="overflow-hidden">
                            <Table>
                                <TableHeader>
                                    <TableRow className="bg-muted/50">
                                        <TableHead>Lead</TableHead>
                                        <TableHead>Assigned to</TableHead>
                                        <TableHead>Checked in at</TableHead>
                                        <TableHead>Checked in by</TableHead>
                                        <TableHead>Partner store</TableHead>
                                        <TableHead>Outcome</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {!analysis.check_ins || analysis.check_ins.length === 0 ? (
                                        <TableEmpty
                                            icon={<LogIn className="h-10 w-10" />}
                                            title="No check-ins"
                                            description="No showroom check-ins in the selected date range."
                                        />
                                    ) : (
                                        analysis.check_ins.map((row: CheckInRow) => (
                                            <TableRow key={row.visit_id}>
                                                <TableCell className="font-medium">
                                                    <Link href={`/leads/${row.lead_id}`} className="hover:underline">
                                                        {row.lead_name}
                                                    </Link>
                                                </TableCell>
                                                <TableCell>{row.assigned_to_name ?? "—"}</TableCell>
                                                <TableCell>
                                                    {row.checked_in_at
                                                        ? new Date(row.checked_in_at).toLocaleString(undefined, {
                                                              dateStyle: "short",
                                                              timeStyle: "short",
                                                          })
                                                        : "—"}
                                                </TableCell>
                                                <TableCell>{row.checked_in_by_name ?? "—"}</TableCell>
                                                <TableCell>{row.partner_store_name ?? "—"}</TableCell>
                                                <TableCell>{row.outcome ?? "—"}</TableCell>
                                            </TableRow>
                                        ))
                                    )}
                                </TableBody>
                            </Table>
                        </Card>
                    </div>
                </>
            )}
                </TabsContent>
            </Tabs>
        </div>
    )
}

export default function AnalyticsPage() {
    return (
        <React.Suspense
            fallback={
                <div className="flex items-center justify-center py-20">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                </div>
            }
        >
            <AnalyticsPageContent />
        </React.Suspense>
    )
}

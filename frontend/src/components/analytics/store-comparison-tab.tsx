"use client"

import * as React from "react"
import Link from "next/link"
import {
    Store,
    Loader2,
    RefreshCw,
    Download,
    ArrowUpDown,
    ArrowUp,
    ArrowDown,
    CheckCircle2,
    Calendar,
    LogIn,
    Users,
    Percent,
    TrendingUp,
} from "lucide-react"
import {
    AnalyticsBarChart,
    AnalyticsDonutChart,
    AnalyticsComposedChart,
} from "@/components/analytics/analytics-charts"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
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
    TableFooter,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import {
    ReportsService,
    type StoreComparisonRow,
    type StoreComparisonResponse,
} from "@/services/reports-service"
import {
    DEFAULT_TIMEZONE,
    getDateStringInTimezone,
    getDayStartIsoInTimezone,
    getDayEndIsoInTimezone,
    shiftDateString,
} from "@/utils/timezone"

type DateMode = "mtd" | "last_month" | "range" | "single"

type SortKey =
    | "name"
    | "total_leads"
    | "leads_sent"
    | "active_leads"
    | "appointments_set"
    | "appt_set_rate"
    | "check_ins"
    | "check_in_rate"
    | "converted_leads"
    | "conversion_rate"
    | "show_to_close_rate"
    | "notes_count"
    | "follow_ups_count"

function computePreset(mode: DateMode): { dateFrom: string; dateTo: string; singleDate: string } {
    const todayStr = getDateStringInTimezone(new Date(), DEFAULT_TIMEZONE)
    const [y, m] = todayStr.split("-").map(Number)
    if (mode === "mtd") {
        const firstOfMonth = `${y}-${String(m).padStart(2, "0")}-01`
        return { dateFrom: firstOfMonth, dateTo: todayStr, singleDate: todayStr }
    }
    if (mode === "last_month") {
        const prevDate = new Date(Date.UTC(y, m - 2, 1))
        const prevY = prevDate.getUTCFullYear()
        const prevM = prevDate.getUTCMonth() + 1
        const lastDay = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate()
        const fromStr = `${prevY}-${String(prevM).padStart(2, "0")}-01`
        const toStr = `${prevY}-${String(prevM).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`
        return { dateFrom: fromStr, dateTo: toStr, singleDate: toStr }
    }
    return {
        dateFrom: shiftDateString(todayStr, -30),
        dateTo: todayStr,
        singleDate: todayStr,
    }
}

function fmtPct(value: number | null | undefined): string {
    if (value == null || Number.isNaN(value)) return "—"
    return `${value.toFixed(1)}%`
}

function pctFrom(num: number, den: number): number | null {
    if (den <= 0) return null
    return Math.round((num / den) * 1000) / 10
}

function exportStoreComparisonCsv(rows: StoreComparisonRow[], dateLabel: string) {
    const headers = [
        "Store",
        "Brand",
        "Status",
        "Leads",
        "Leads Sent",
        "Active",
        "Appts Set",
        "Appt Set Rate %",
        "Check-ins",
        "Check-in Rate %",
        "Sold",
        "Conversion %",
        "Show-to-Close %",
        "Notes",
        "Follow-ups",
    ]
    const csvRows = [
        headers,
        ...rows.map((r) => [
            r.name,
            r.brand || "",
            r.is_active ? "Active" : "Deactivated",
            String(r.total_leads),
            String(r.leads_sent),
            String(r.active_leads),
            String(r.appointments_set),
            r.appt_set_rate != null ? String(r.appt_set_rate) : "",
            String(r.check_ins),
            r.check_in_rate != null ? String(r.check_in_rate) : "",
            String(r.converted_leads),
            r.conversion_rate != null ? String(r.conversion_rate) : "",
            r.show_to_close_rate != null ? String(r.show_to_close_rate) : "",
            String(r.notes_count),
            String(r.follow_ups_count),
        ]),
    ]
    const csv = csvRows
        .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
        .join("\n")
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `store-comparison-${dateLabel}.csv`
    a.click()
    URL.revokeObjectURL(url)
}

export function StoreComparisonTab({
    orgDealershipId,
    sharedDateFrom,
    sharedDateTo,
}: {
    orgDealershipId: string | null
    sharedDateFrom?: string
    sharedDateTo?: string
}) {
    const [dateMode, setDateMode] = React.useState<DateMode>(sharedDateFrom && sharedDateTo ? "range" : "mtd")
    const [dateFrom, setDateFrom] = React.useState<string>(() => sharedDateFrom || computePreset("mtd").dateFrom)
    const [dateTo, setDateTo] = React.useState<string>(() => sharedDateTo || computePreset("mtd").dateTo)
    const [singleDate, setSingleDate] = React.useState<string>(() => sharedDateTo || computePreset("mtd").singleDate)

    React.useEffect(() => {
        if (sharedDateFrom && sharedDateTo) {
            setDateMode("range")
            setDateFrom(sharedDateFrom)
            setDateTo(sharedDateTo)
            setSingleDate(sharedDateTo)
        }
    }, [sharedDateFrom, sharedDateTo])
    const [includeInactive, setIncludeInactive] = React.useState(false)

    const [data, setData] = React.useState<StoreComparisonResponse | null>(null)
    const [loading, setLoading] = React.useState(true)
    const [error, setError] = React.useState<string | null>(null)

    // Optional store subset selection for focused side-by-side comparison (empty = all)
    const [selectedStoreIds, setSelectedStoreIds] = React.useState<Set<string>>(new Set())

    const [sortKey, setSortKey] = React.useState<SortKey>("converted_leads")
    const [sortDir, setSortDir] = React.useState<"asc" | "desc">("desc")

    const handleDateModeChange = (mode: DateMode) => {
        setDateMode(mode)
        if (mode === "mtd" || mode === "last_month") {
            const p = computePreset(mode)
            setDateFrom(p.dateFrom)
            setDateTo(p.dateTo)
            setSingleDate(p.singleDate)
        }
    }

    const fetchComparison = React.useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            const params: Record<string, unknown> = {
                include_inactive: includeInactive,
            }
            if (orgDealershipId) params.dealership_id = orgDealershipId
            if (dateMode === "single" && singleDate) {
                params.date_from = getDayStartIsoInTimezone(singleDate, DEFAULT_TIMEZONE)
                params.date_to = getDayEndIsoInTimezone(singleDate, DEFAULT_TIMEZONE)
            } else {
                if (dateFrom) params.date_from = getDayStartIsoInTimezone(dateFrom, DEFAULT_TIMEZONE)
                if (dateTo) params.date_to = getDayEndIsoInTimezone(dateTo, DEFAULT_TIMEZONE)
            }
            const res = await ReportsService.getStoreComparison(params as never)
            setData(res)
        } catch (err) {
            console.error("Failed to load store comparison:", err)
            setError("Failed to load store comparison metrics.")
        } finally {
            setLoading(false)
        }
    }, [dateMode, dateFrom, dateTo, singleDate, includeInactive, orgDealershipId])

    React.useEffect(() => {
        void fetchComparison()
    }, [fetchComparison])

    const allStores = data?.stores ?? []

    const toggleStore = (id: string) => {
        setSelectedStoreIds((prev) => {
            const next = new Set(prev)
            if (next.has(id)) {
                next.delete(id)
            } else {
                next.add(id)
            }
            return next
        })
    }

    const comparedStores = React.useMemo(() => {
        const subset =
            selectedStoreIds.size === 0
                ? allStores
                : allStores.filter((s) => selectedStoreIds.has(s.partner_store_id))

        return [...subset].sort((a, b) => {
            const av = a[sortKey]
            const bv = b[sortKey]
            if (sortKey === "name") {
                return sortDir === "asc"
                    ? a.name.localeCompare(b.name)
                    : b.name.localeCompare(a.name)
            }
            const an = typeof av === "number" ? av : -1
            const bn = typeof bv === "number" ? bv : -1
            return sortDir === "asc" ? an - bn : bn - an
        })
    }, [allStores, selectedStoreIds, sortKey, sortDir])

    const totals = React.useMemo(() => {
        const sum = comparedStores.reduce(
            (acc, r) => ({
                total_leads: acc.total_leads + r.total_leads,
                active_leads: acc.active_leads + r.active_leads,
                leads_sent: acc.leads_sent + r.leads_sent,
                appointments_set: acc.appointments_set + r.appointments_set,
                appointments_confirmed: acc.appointments_confirmed + r.appointments_confirmed,
                check_ins: acc.check_ins + r.check_ins,
                converted_leads: acc.converted_leads + r.converted_leads,
                notes_count: acc.notes_count + r.notes_count,
                follow_ups_count: acc.follow_ups_count + r.follow_ups_count,
            }),
            {
                total_leads: 0,
                active_leads: 0,
                leads_sent: 0,
                appointments_set: 0,
                appointments_confirmed: 0,
                check_ins: 0,
                converted_leads: 0,
                notes_count: 0,
                follow_ups_count: 0,
            }
        )
        const denom = sum.total_leads > 0 ? sum.total_leads : sum.leads_sent
        return {
            ...sum,
            conversion_rate: pctFrom(sum.converted_leads, denom),
            appt_set_rate: pctFrom(sum.appointments_set, denom),
            check_in_rate: pctFrom(sum.check_ins, denom),
            show_to_close_rate: pctFrom(sum.converted_leads, sum.check_ins),
        }
    }, [comparedStores])

    // Highlight best performer per key metric when comparing 2+ stores
    const leaders = React.useMemo(() => {
        if (comparedStores.length < 2) {
            return { sold: -1, conv: -1, close: -1 }
        }
        const maxSold = Math.max(...comparedStores.map((s) => s.converted_leads))
        const maxConv = Math.max(...comparedStores.map((s) => s.conversion_rate ?? -1))
        const maxClose = Math.max(...comparedStores.map((s) => s.show_to_close_rate ?? -1))
        return {
            sold: maxSold > 0 ? maxSold : -1,
            conv: maxConv > 0 ? maxConv : -1,
            close: maxClose > 0 ? maxClose : -1,
        }
    }, [comparedStores])

    const volumeChartData = React.useMemo(
        () =>
            comparedStores.map((s) => ({
                Store: s.name,
                Leads: s.total_leads,
                "Appts Set": s.appointments_set,
                "Check-ins": s.check_ins,
                Sold: s.converted_leads,
            })),
        [comparedStores]
    )

    const rateChartData = React.useMemo(
        () =>
            comparedStores.map((s) => ({
                Store: s.name,
                "Conversion %": s.conversion_rate ?? 0,
                "Show-to-Close %": s.show_to_close_rate ?? 0,
            })),
        [comparedStores]
    )

    const toggleSort = (key: SortKey) => {
        if (sortKey === key) {
            setSortDir((d) => (d === "desc" ? "asc" : "desc"))
        } else {
            setSortKey(key)
            setSortDir(key === "name" ? "asc" : "desc")
        }
    }

    const SortIcon = ({ col }: { col: SortKey }) => {
        if (sortKey !== col) return <ArrowUpDown className="ml-1 inline h-3 w-3 opacity-40" />
        return sortDir === "desc" ? (
            <ArrowDown className="ml-1 inline h-3 w-3 text-primary" />
        ) : (
            <ArrowUp className="ml-1 inline h-3 w-3 text-primary" />
        )
    }

    const dateLabel = dateMode === "single" ? singleDate : `${dateFrom}_to_${dateTo}`

    return (
        <div className="space-y-6">
            {/* Filters */}
            <Card>
                <CardHeader className="pb-2">
                    <CardTitle className="text-base">Compare Stores</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="flex flex-wrap items-end gap-3">
                        {!(sharedDateFrom && sharedDateTo) && (
                            <>
                                <div className="flex flex-col gap-1">
                                    <label className="text-xs text-muted-foreground">Date</label>
                                    <Select
                                        value={dateMode}
                                        onValueChange={(v) => handleDateModeChange(v as DateMode)}
                                    >
                                        <SelectTrigger className="w-[160px]">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="mtd">This month (MTD)</SelectItem>
                                            <SelectItem value="last_month">Last month</SelectItem>
                                            <SelectItem value="range">Date range</SelectItem>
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
                                            className="rounded-md border border-input bg-background px-3 py-2 text-sm"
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
                                                    if (dateMode === "mtd" || dateMode === "last_month") {
                                                        setDateMode("range")
                                                    }
                                                }}
                                                className="rounded-md border border-input bg-background px-3 py-2 text-sm"
                                            />
                                        </div>
                                        <div className="flex flex-col gap-1">
                                            <label className="text-xs text-muted-foreground">To</label>
                                            <input
                                                type="date"
                                                value={dateTo}
                                                onChange={(e) => {
                                                    setDateTo(e.target.value)
                                                    if (dateMode === "mtd" || dateMode === "last_month") {
                                                        setDateMode("range")
                                                    }
                                                }}
                                                className="rounded-md border border-input bg-background px-3 py-2 text-sm"
                                            />
                                        </div>
                                    </>
                                )}
                            </>
                        )}

                        <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm select-none">
                            <input
                                type="checkbox"
                                checked={includeInactive}
                                onChange={(e) => setIncludeInactive(e.target.checked)}
                                className="h-4 w-4 rounded border-input"
                            />
                            <span className="text-xs font-medium">Include deactivated</span>
                        </label>

                        <Button onClick={fetchComparison} disabled={loading}>
                            {loading ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                                <RefreshCw className="h-4 w-4" />
                            )}
                            <span className="ml-2">{loading ? "Loading..." : "Apply"}</span>
                        </Button>

                        {comparedStores.length > 0 && (
                            <Button
                                variant="outline"
                                onClick={() => exportStoreComparisonCsv(comparedStores, dateLabel)}
                            >
                                <Download className="h-4 w-4 mr-2" />
                                Export CSV
                            </Button>
                        )}
                    </div>

                    {/* Quick store picker pills for side-by-side comparison */}
                    {allStores.length > 1 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t">
                            <span className="text-xs text-muted-foreground mr-1">Stores:</span>
                            <button
                                type="button"
                                onClick={() => setSelectedStoreIds(new Set())}
                                className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                                    selectedStoreIds.size === 0
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "bg-background hover:bg-muted text-foreground"
                                }`}
                            >
                                All ({allStores.length})
                            </button>
                            {allStores.map((store) => {
                                const active = selectedStoreIds.has(store.partner_store_id)
                                return (
                                    <button
                                        key={store.partner_store_id}
                                        type="button"
                                        onClick={() => toggleStore(store.partner_store_id)}
                                        className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors inline-flex items-center gap-1.5 ${
                                            active
                                                ? "border-primary bg-primary text-primary-foreground"
                                                : "bg-background hover:bg-muted text-foreground"
                                        }`}
                                    >
                                        <span>{store.name}</span>
                                        {!store.is_active && (
                                            <span className="text-[10px] opacity-75">(Deactivated)</span>
                                        )}
                                    </button>
                                )
                            })}
                        </div>
                    )}
                </CardContent>
            </Card>

            {error && (
                <Card className="border-destructive/40 bg-destructive/5">
                    <CardContent className="py-4 text-sm text-destructive">{error}</CardContent>
                </Card>
            )}

            {loading && !data ? (
                <div className="flex items-center justify-center py-16 text-muted-foreground">
                    <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                    Loading store comparison...
                </div>
            ) : comparedStores.length === 0 ? (
                <Card>
                    <CardContent className="flex flex-col items-center justify-center py-14 text-center">
                        <Store className="h-10 w-10 text-muted-foreground/50 mb-3" />
                        <p className="font-medium">No partner stores to compare</p>
                        <p className="text-sm text-muted-foreground mt-1">
                            Add partner stores or enable &ldquo;Include deactivated&rdquo; to view historical store metrics.
                        </p>
                    </CardContent>
                </Card>
            ) : (
                <>
                    {/* Summary KPI strip */}
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                                <CardTitle className="text-xs font-medium text-muted-foreground">
                                    Total Leads
                                </CardTitle>
                                <Users className="h-4 w-4 text-muted-foreground" />
                            </CardHeader>
                            <CardContent>
                                <div className="text-2xl font-bold tabular-nums">
                                    {totals.total_leads.toLocaleString()}
                                </div>
                                <p className="text-xs text-muted-foreground">
                                    {totals.leads_sent.toLocaleString()} sent · {totals.active_leads.toLocaleString()} active
                                </p>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                                <CardTitle className="text-xs font-medium text-muted-foreground">
                                    Appts Set
                                </CardTitle>
                                <Calendar className="h-4 w-4 text-muted-foreground" />
                            </CardHeader>
                            <CardContent>
                                <div className="text-2xl font-bold tabular-nums">
                                    {totals.appointments_set.toLocaleString()}
                                </div>
                                <p className="text-xs text-muted-foreground">
                                    {fmtPct(totals.appt_set_rate)} set rate
                                </p>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                                <CardTitle className="text-xs font-medium text-muted-foreground">
                                    Check-ins
                                </CardTitle>
                                <LogIn className="h-4 w-4 text-muted-foreground" />
                            </CardHeader>
                            <CardContent>
                                <div className="text-2xl font-bold tabular-nums">
                                    {totals.check_ins.toLocaleString()}
                                </div>
                                <p className="text-xs text-muted-foreground">
                                    {fmtPct(totals.check_in_rate)} check-in rate
                                </p>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                                <CardTitle className="text-xs font-medium text-muted-foreground">
                                    Sold
                                </CardTitle>
                                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                            </CardHeader>
                            <CardContent>
                                <div className="text-2xl font-bold tabular-nums text-emerald-600">
                                    {totals.converted_leads.toLocaleString()}
                                </div>
                                <p className="text-xs text-muted-foreground">
                                    Across {comparedStores.length} store{comparedStores.length === 1 ? "" : "s"}
                                </p>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                                <CardTitle className="text-xs font-medium text-muted-foreground">
                                    Conversion %
                                </CardTitle>
                                <Percent className="h-4 w-4 text-muted-foreground" />
                            </CardHeader>
                            <CardContent>
                                <div className="text-2xl font-bold tabular-nums">
                                    {fmtPct(totals.conversion_rate)}
                                </div>
                                <p className="text-xs text-muted-foreground">Sold ÷ leads</p>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                                <CardTitle className="text-xs font-medium text-muted-foreground">
                                    Show → Close
                                </CardTitle>
                                <TrendingUp className="h-4 w-4 text-muted-foreground" />
                            </CardHeader>
                            <CardContent>
                                <div className="text-2xl font-bold tabular-nums">
                                    {fmtPct(totals.show_to_close_rate)}
                                </div>
                                <p className="text-xs text-muted-foreground">Sold ÷ check-ins</p>
                            </CardContent>
                        </Card>
                    </div>

                    {/* Side-by-side comparison charts */}
                    <div className="grid gap-4 lg:grid-cols-2">
                        <Card className="border-border/70 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Funnel Volume by Store</CardTitle>
                                <p className="text-xs text-muted-foreground">
                                    Leads, appointments set, showroom check-ins, and sold units side by side.
                                </p>
                            </CardHeader>
                            <CardContent>
                                <AnalyticsBarChart
                                    data={volumeChartData}
                                    index="Store"
                                    categories={["Leads", "Appts Set", "Check-ins", "Sold"]}
                                    colors={["slate", "blue", "amber", "emerald"]}
                                    height={280}
                                />
                            </CardContent>
                        </Card>

                        <Card className="border-border/70 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Funnel Efficiency Rates by Store</CardTitle>
                                <p className="text-xs text-muted-foreground">
                                    Compare Appt Set %, Check-in %, and Show-to-Close % across stores.
                                </p>
                            </CardHeader>
                            <CardContent>
                                <AnalyticsBarChart
                                    data={comparedStores.map((s) => ({
                                        Store: s.name,
                                        "Appt Set %": s.appt_set_rate ?? 0,
                                        "Check-in %": s.check_in_rate ?? 0,
                                        "Show-to-Close %": s.show_to_close_rate ?? 0,
                                    }))}
                                    index="Store"
                                    categories={["Appt Set %", "Check-in %", "Show-to-Close %"]}
                                    colors={["blue", "amber", "emerald"]}
                                    valueFormatter={(v) => `${v}%`}
                                    height={280}
                                />
                            </CardContent>
                        </Card>
                    </div>

                    {/* Executive Store Share & Close-Rate Overlay Charts */}
                    <div className="grid gap-4 lg:grid-cols-3">
                        <Card className="border-border/70 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Sales Share by Store</CardTitle>
                                <p className="text-xs text-muted-foreground">Percentage of total cars sold</p>
                            </CardHeader>
                            <CardContent>
                                <AnalyticsDonutChart
                                    data={comparedStores.map((s) => ({
                                        name: s.name,
                                        value: s.converted_leads,
                                    }))}
                                    colors={["emerald", "blue", "amber", "violet", "rose", "cyan"]}
                                    height={210}
                                    centerLabel="Sold"
                                />
                            </CardContent>
                        </Card>

                        <Card className="border-border/70 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Showroom Check-ins Share</CardTitle>
                                <p className="text-xs text-muted-foreground">Traffic distribution across partner stores</p>
                            </CardHeader>
                            <CardContent>
                                <AnalyticsDonutChart
                                    data={comparedStores.map((s) => ({
                                        name: s.name,
                                        value: s.check_ins,
                                    }))}
                                    colors={["blue", "amber", "emerald", "violet", "cyan", "rose"]}
                                    height={210}
                                    centerLabel="Check-ins"
                                />
                            </CardContent>
                        </Card>

                        <Card className="border-border/70 shadow-sm">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Check-ins vs. Close Rate</CardTitle>
                                <p className="text-xs text-muted-foreground">Volume bars with Show-to-Close % trend line</p>
                            </CardHeader>
                            <CardContent>
                                <AnalyticsComposedChart
                                    data={comparedStores.map((s) => ({
                                        Store: s.name,
                                        "Check-ins": s.check_ins,
                                        Sold: s.converted_leads,
                                        "Close %": s.show_to_close_rate ?? 0,
                                    }))}
                                    index="Store"
                                    barCategories={["Check-ins", "Sold"]}
                                    lineCategory="Close %"
                                    barColors={["blue", "emerald"]}
                                    lineColor="amber"
                                    height={230}
                                />
                            </CardContent>
                        </Card>
                    </div>

                    {/* Detailed sortable comparison table */}
                    <Card>
                        <CardHeader className="pb-2">
                            <CardTitle className="text-base">Store Metrics Breakdown</CardTitle>
                            <p className="text-xs text-muted-foreground">
                                Click any column header to sort. Top performers in Sold, Conversion %, and Show-to-Close % are highlighted.
                            </p>
                        </CardHeader>
                        <CardContent className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>
                                            <button type="button" onClick={() => toggleSort("name")} className="font-medium hover:text-foreground">
                                                Store <SortIcon col="name" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("total_leads")} className="font-medium hover:text-foreground">
                                                Leads <SortIcon col="total_leads" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("leads_sent")} className="font-medium hover:text-foreground">
                                                Sent <SortIcon col="leads_sent" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("active_leads")} className="font-medium hover:text-foreground">
                                                Active <SortIcon col="active_leads" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("appointments_set")} className="font-medium hover:text-foreground">
                                                Appts <SortIcon col="appointments_set" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("appt_set_rate")} className="font-medium hover:text-foreground">
                                                Appt % <SortIcon col="appt_set_rate" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("check_ins")} className="font-medium hover:text-foreground">
                                                Check-ins <SortIcon col="check_ins" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("check_in_rate")} className="font-medium hover:text-foreground">
                                                Check-in % <SortIcon col="check_in_rate" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("converted_leads")} className="font-medium hover:text-foreground">
                                                Sold <SortIcon col="converted_leads" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("conversion_rate")} className="font-medium hover:text-foreground">
                                                Conv % <SortIcon col="conversion_rate" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("show_to_close_rate")} className="font-medium hover:text-foreground">
                                                Show→Close <SortIcon col="show_to_close_rate" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("notes_count")} className="font-medium hover:text-foreground">
                                                Notes <SortIcon col="notes_count" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button type="button" onClick={() => toggleSort("follow_ups_count")} className="font-medium hover:text-foreground">
                                                Follow-ups <SortIcon col="follow_ups_count" />
                                            </button>
                                        </TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {comparedStores.map((row) => {
                                        const isTopSold = leaders.sold > 0 && row.converted_leads === leaders.sold
                                        const isTopConv = leaders.conv > 0 && row.conversion_rate === leaders.conv
                                        const isTopClose = leaders.close > 0 && row.show_to_close_rate === leaders.close
                                        return (
                                            <TableRow
                                                key={row.partner_store_id}
                                                className={row.is_active ? undefined : "opacity-65"}
                                            >
                                                <TableCell className="font-medium">
                                                    <div className="flex items-center gap-2">
                                                        <Link
                                                            href={`/partner-stores/${row.partner_store_id}`}
                                                            className="hover:underline"
                                                        >
                                                            {row.name}
                                                        </Link>
                                                        {row.brand && (
                                                            <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                                                                {row.brand}
                                                            </Badge>
                                                        )}
                                                        {!row.is_active && (
                                                            <Badge
                                                                variant="outline"
                                                                className="text-[10px] px-1.5 py-0 border-destructive/40 text-destructive bg-destructive/5"
                                                            >
                                                                Deactivated
                                                            </Badge>
                                                        )}
                                                    </div>
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums">{row.total_leads.toLocaleString()}</TableCell>
                                                <TableCell className="text-right tabular-nums">{row.leads_sent.toLocaleString()}</TableCell>
                                                <TableCell className="text-right tabular-nums">{row.active_leads.toLocaleString()}</TableCell>
                                                <TableCell className="text-right tabular-nums">{row.appointments_set.toLocaleString()}</TableCell>
                                                <TableCell className="text-right tabular-nums text-muted-foreground">
                                                    {fmtPct(row.appt_set_rate)}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums">{row.check_ins.toLocaleString()}</TableCell>
                                                <TableCell className="text-right tabular-nums text-muted-foreground">
                                                    {fmtPct(row.check_in_rate)}
                                                </TableCell>
                                                <TableCell className={`text-right tabular-nums font-semibold ${isTopSold ? "text-emerald-600" : ""}`}>
                                                    {row.converted_leads.toLocaleString()}
                                                </TableCell>
                                                <TableCell className={`text-right tabular-nums ${isTopConv ? "font-semibold text-emerald-600" : ""}`}>
                                                    {fmtPct(row.conversion_rate)}
                                                </TableCell>
                                                <TableCell className={`text-right tabular-nums ${isTopClose ? "font-semibold text-emerald-600" : ""}`}>
                                                    {fmtPct(row.show_to_close_rate)}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums">{row.notes_count.toLocaleString()}</TableCell>
                                                <TableCell className="text-right tabular-nums">{row.follow_ups_count.toLocaleString()}</TableCell>
                                            </TableRow>
                                        )
                                    })}
                                </TableBody>
                                <TableFooter>
                                    <TableRow className="font-semibold">
                                        <TableCell>Total / Overall ({comparedStores.length})</TableCell>
                                        <TableCell className="text-right tabular-nums">{totals.total_leads.toLocaleString()}</TableCell>
                                        <TableCell className="text-right tabular-nums">{totals.leads_sent.toLocaleString()}</TableCell>
                                        <TableCell className="text-right tabular-nums">{totals.active_leads.toLocaleString()}</TableCell>
                                        <TableCell className="text-right tabular-nums">{totals.appointments_set.toLocaleString()}</TableCell>
                                        <TableCell className="text-right tabular-nums">{fmtPct(totals.appt_set_rate)}</TableCell>
                                        <TableCell className="text-right tabular-nums">{totals.check_ins.toLocaleString()}</TableCell>
                                        <TableCell className="text-right tabular-nums">{fmtPct(totals.check_in_rate)}</TableCell>
                                        <TableCell className="text-right tabular-nums text-emerald-600">{totals.converted_leads.toLocaleString()}</TableCell>
                                        <TableCell className="text-right tabular-nums">{fmtPct(totals.conversion_rate)}</TableCell>
                                        <TableCell className="text-right tabular-nums">{fmtPct(totals.show_to_close_rate)}</TableCell>
                                        <TableCell className="text-right tabular-nums">{totals.notes_count.toLocaleString()}</TableCell>
                                        <TableCell className="text-right tabular-nums">{totals.follow_ups_count.toLocaleString()}</TableCell>
                                    </TableRow>
                                </TableFooter>
                            </Table>
                        </CardContent>
                    </Card>
                </>
            )}
        </div>
    )
}

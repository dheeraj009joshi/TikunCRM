"use client"

import * as React from "react"
import Link from "next/link"
import {
    AlertCircle,
    ArrowUpDown,
    Calendar,
    ChevronDown,
    ChevronRight,
    Clock,
    DollarSign,
    ExternalLink,
    Eye,
    Film,
    Filter,
    History,
    Image as ImageIcon,
    Layers,
    Loader2,
    Megaphone,
    Menu,
    MoreHorizontal,
    MousePointerClick,
    Play,
    RefreshCw,
    RotateCcw,
    Search,
    Settings,
    ShieldCheck,
    SlidersHorizontal,
    Target,
    TrendingUp,
    Users,
    Video,
    X,
} from "lucide-react"
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import {
    MetaCampaignsService,
    type AdSetSummaryResponse,
    type CampaignsAnalysisResponse,
    type CreativeItemResponse,
    type EnrichedCampaignRow,
} from "@/services/meta-campaigns-service"
import { useRole } from "@/hooks/use-role"

interface CampaignsAnalysisTabProps {
    orgDealershipId: string | null
    sharedDateFrom: string
    sharedDateTo: string
}

type ViewTab = "campaigns" | "creatives" | "adsets" | "publications"
type ColumnPreset = "overview" | "meta" | "crm" | "all"
type StatusFilter = "all" | "active" | "inactive"

function fmtMoney(val: number | null | undefined, symbol = "$", fxRate = 1.0, digits = 2): string {
    if (val === null || val === undefined || Number.isNaN(val)) return "—"
    const converted = val * (fxRate || 1.0)
    return `${symbol}${converted.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

function fmtInt(val?: number | null): string {
    if (val === null || val === undefined) return "0"
    return val.toLocaleString()
}

function fmtPct(val?: number | null): string {
    if (val === null || val === undefined) return "—"
    return `${val.toFixed(1)}%`
}

function fmtShortDate(iso?: string | null): string {
    if (!iso) return "—"
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
}

function fmtRelativeTime(iso?: string | null): string {
    if (!iso) return "Never synced"
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return "Recently"
    const diffMin = Math.round((Date.now() - d.getTime()) / 60000)
    if (diffMin < 1) return "Just now"
    if (diffMin < 60) return `${diffMin}m ago`
    const diffHr = Math.round(diffMin / 60)
    if (diffHr < 24) return `${diffHr}h ago`
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

function categoryBadgeClass(cat?: string | null): string {
    switch ((cat || "").toLowerCase()) {
        case "budget":
            return "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300"
        case "creative":
            return "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300"
        case "targeting":
            return "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300"
        case "status":
            return "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300"
        default:
            return "bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-900 dark:text-slate-300"
    }
}

function cleanChangeVal(val?: string | null): string | null {
    if (!val) return null
    const s = val.trim()
    if (!s) return null
    if (s.includes("fbcdn.net") || s.startsWith("['http") || s.startsWith("http://") || s.startsWith("https://")) {
        return "Updated creative media"
    }
    if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[{") && s.endsWith("}]"))) {
        return "Updated in Meta Ads Manager"
    }
    return s.length > 160 ? `${s.slice(0, 157)}…` : s
}

export function CampaignsAnalysisTab({
    orgDealershipId,
    sharedDateFrom,
    sharedDateTo,
}: CampaignsAnalysisTabProps) {
    const { isSuperAdmin } = useRole()
    const [data, setData] = React.useState<CampaignsAnalysisResponse | null>(null)
    const currencySymbol = data?.currency_symbol || "$"
    const fxRate = data?.fx_rate_from_usd || 1.0
    const displayCurrency = data?.display_currency || "USD"
    const fmtUsd = React.useCallback(
        (val?: number | null, digits = 2) => fmtMoney(val, currencySymbol, fxRate, digits),
        [currencySymbol, fxRate]
    )
    const [loading, setLoading] = React.useState(true)
    const [error, setError] = React.useState<string | null>(null)
    const [syncing, setSyncing] = React.useState(false)
    const [syncMessage, setSyncMessage] = React.useState<string | null>(null)

    // Filters (Meta Ads Manager style)
    const [viewTab, setViewTab] = React.useState<ViewTab>("campaigns")
    const [columnPreset, setColumnPreset] = React.useState<ColumnPreset>("overview")
    const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("active")
    const [selectedAccount, setSelectedAccount] = React.useState<string>("all")
    const [selectedBrand, setSelectedBrand] = React.useState<string>("all")
    const [searchQuery, setSearchQuery] = React.useState("")
    const [includeReturning, setIncludeReturning] = React.useState(true)

    // Creative sub-filters
    const [videosOnly, setVideosOnly] = React.useState(false)
    const [activeCreativesOnly, setActiveCreativesOnly] = React.useState(false)

    // Sorting & expansion
    const [sortField, setSortField] = React.useState<keyof EnrichedCampaignRow>("leads")
    const [sortAsc, setSortAsc] = React.useState(false)
    const [expandedCampaigns, setExpandedCampaigns] = React.useState<Set<string>>(new Set())

    const fetchAnalysis = React.useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            const res = await MetaCampaignsService.getAnalysis({
                date_from: sharedDateFrom || undefined,
                date_to: sharedDateTo || undefined,
                include_returning: includeReturning,
                dealership_id: orgDealershipId,
            })
            setData(res)
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "Failed to load Campaigns Analysis"
            setError(msg)
        } finally {
            setLoading(false)
        }
    }, [sharedDateFrom, sharedDateTo, includeReturning, orgDealershipId])

    React.useEffect(() => {
        fetchAnalysis()
    }, [fetchAnalysis])

    const handleSyncMeta = async (daysBack: number) => {
        setSyncing(true)
        setSyncMessage(null)
        try {
            const res = await MetaCampaignsService.syncFromMeta(daysBack)
            if (!res.ok) {
                setSyncMessage(res.message || "Meta sync is not configured yet.")
            } else {
                setSyncMessage(
                    `Synced ${res.accounts_synced ?? 0} ad accounts · ${res.campaigns_matched ?? 0} campaigns matched · ${res.spend_rows_upserted ?? 0} daily metric rows · ${res.creatives_upserted ?? 0} ads/videos · ${res.changes_logged ?? 0} new changes`
                )
                await fetchAnalysis()
            }
        } catch (err: unknown) {
            setSyncMessage(err instanceof Error ? err.message : "Meta sync failed")
        } finally {
            setSyncing(false)
        }
    }

    const toggleExpand = (name: string) => {
        setExpandedCampaigns((prev) => {
            const next = new Set(prev)
            if (next.has(name)) next.delete(name)
            else next.add(name)
            return next
        })
    }

    const handleSort = (field: keyof EnrichedCampaignRow) => {
        if (sortField === field) {
            setSortAsc((prev) => !prev)
        } else {
            setSortField(field)
            setSortAsc(false)
        }
    }

    // Filtered campaigns
    const filteredCampaigns = React.useMemo(() => {
        if (!data) return []
        const q = searchQuery.trim().toLowerCase()
        const list = data.campaigns.filter((c) => {
            if (statusFilter === "active" && !c.is_active) return false
            if (statusFilter === "inactive" && c.is_active) return false
            if (selectedAccount !== "all" && c.meta_ad_account_id !== selectedAccount) return false
            if (selectedBrand !== "all" && (c.brand_category || "General") !== selectedBrand) return false
            if (q) {
                const hay = `${c.campaign_name} ${c.brand_category || ""} ${c.meta_ad_account_name || ""} ${c.targeting_message || ""}`.toLowerCase()
                if (!hay.includes(q)) return false
            }
            return true
        })
        list.sort((a, b) => {
            const va = a[sortField]
            const vb = b[sortField]
            if (typeof va === "string" && typeof vb === "string") {
                return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va)
            }
            const na = Number(va ?? 0) || 0
            const nb = Number(vb ?? 0) || 0
            return sortAsc ? na - nb : nb - na
        })
        return list
    }, [data, statusFilter, selectedAccount, selectedBrand, searchQuery, sortField, sortAsc])

    // Status counts (respecting account + brand + search)
    const statusCounts = React.useMemo(() => {
        if (!data) return { all: 0, active: 0, inactive: 0 }
        const q = searchQuery.trim().toLowerCase()
        let active = 0
        let inactive = 0
        for (const c of data.campaigns) {
            if (selectedAccount !== "all" && c.meta_ad_account_id !== selectedAccount) continue
            if (selectedBrand !== "all" && (c.brand_category || "General") !== selectedBrand) continue
            if (q && !`${c.campaign_name} ${c.brand_category || ""}`.toLowerCase().includes(q)) continue
            if (c.is_active) active += 1
            else inactive += 1
        }
        return { all: active + inactive, active, inactive }
    }, [data, selectedAccount, selectedBrand, searchQuery])

    // Dynamic KPIs computed over filteredCampaigns
    const kpis = React.useMemo(() => {
        let spend = 0
        let estAny = false
        let impr = 0
        let reach = 0
        let clicks = 0
        let metaLeads = 0
        let crmLeads = 0
        let worked = 0
        let interested = 0
        let stips = 0
        let appt = 0
        let show = 0
        let sold = 0
        for (const c of filteredCampaigns) {
            spend += c.total_spend || 0
            if (c.spend_estimated && c.total_spend > 0) estAny = true
            impr += c.impressions || 0
            reach += c.reach || 0
            clicks += c.clicks || 0
            metaLeads += c.meta_leads || 0
            crmLeads += c.leads || 0
            worked += c.worked || 0
            interested += c.interested || 0
            stips += c.stips || 0
            appt += c.appt_set || 0
            show += c.showed_up || 0
            sold += c.converted || 0
        }
        return {
            spend,
            estAny,
            impr,
            reach,
            clicks,
            ctr: impr > 0 ? (clicks / impr) * 100 : null,
            cpc: spend > 0 && clicks > 0 ? spend / clicks : null,
            cpm: spend > 0 && impr > 0 ? (spend / impr) * 1000 : null,
            metaLeads,
            metaCpl: spend > 0 && metaLeads > 0 ? spend / metaLeads : null,
            crmLeads,
            blendedCpl: spend > 0 && crmLeads > 0 ? spend / crmLeads : null,
            worked,
            interested,
            stips,
            appt,
            show,
            showRate: appt > 0 ? (show / appt) * 100 : 0,
            costPerShow: spend > 0 && show > 0 ? spend / show : null,
            sold,
            costPerSale: spend > 0 && sold > 0 ? spend / sold : null,
        }
    }, [filteredCampaigns])

    // Single source of truth: campaign IDs currently visible after all filters
    const filteredCampaignIdSet = React.useMemo(() => {
        const s = new Set<string>()
        for (const c of filteredCampaigns) {
            if (c.campaign_mapping_id) s.add(c.campaign_mapping_id)
        }
        return s
    }, [filteredCampaigns])

    // Filtered creatives — 100% synchronized with campaign filters + status
    const filteredCreatives = React.useMemo(() => {
        if (!data) return []
        const q = searchQuery.trim().toLowerCase()
        return data.creatives.filter((cr) => {
            if (cr.campaign_mapping_id && !filteredCampaignIdSet.has(cr.campaign_mapping_id)) return false
            if (selectedAccount !== "all" && cr.meta_ad_account_id !== selectedAccount) return false
            if (selectedBrand !== "all" && (cr.brand_category || "General") !== selectedBrand) return false
            if (videosOnly && !cr.is_video) return false
            const isAct = (cr.effective_status || cr.status || "").toUpperCase() === "ACTIVE"
            if (activeCreativesOnly && !isAct) return false
            if (statusFilter === "active" && !isAct) return false
            if (statusFilter === "inactive" && isAct) return false
            if (q) {
                const hay = `${cr.ad_name} ${cr.campaign_name || ""} ${cr.headline || ""} ${cr.primary_text || ""} ${cr.meta_adset_name || ""}`.toLowerCase()
                if (!hay.includes(q)) return false
            }
            return true
        })
    }, [data, filteredCampaignIdSet, selectedAccount, selectedBrand, videosOnly, activeCreativesOnly, statusFilter, searchQuery])

    // Filtered ad sets — 100% synchronized with campaign filters + status
    const filteredAdSets = React.useMemo(() => {
        if (!data) return []
        const q = searchQuery.trim().toLowerCase()
        return data.ad_sets.filter((a) => {
            if (selectedAccount !== "all" && a.meta_ad_account_id !== selectedAccount) return false
            if (selectedBrand !== "all" && (a.brand_category || "General") !== selectedBrand) return false
            if (statusFilter === "active" && a.active_ads_count <= 0) return false
            if (statusFilter === "inactive" && a.active_ads_count > 0) return false
            if (q) {
                const hay = `${a.adset_name} ${a.campaign_name || ""} ${a.targeting_summary || ""}`.toLowerCase()
                if (!hay.includes(q)) return false
            }
            return true
        })
    }, [data, selectedAccount, selectedBrand, statusFilter, searchQuery])

    const activeFilterCount = React.useMemo(() => {
        let count = 0
        if (statusFilter !== "active") count += 1
        if (selectedAccount !== "all") count += 1
        if (selectedBrand !== "all") count += 1
        if (!includeReturning) count += 1
        return count
    }, [statusFilter, selectedAccount, selectedBrand, includeReturning])

    const resetFilters = () => {
        setStatusFilter("active")
        setSelectedAccount("all")
        setSelectedBrand("all")
        setSearchQuery("")
        setIncludeReturning(true)
    }

    // Cross-campaign Publications & Changes timeline
    const publicationsTimeline = React.useMemo(() => {
        const items: Array<{
            campaign: EnrichedCampaignRow
            pub: EnrichedCampaignRow["publications"][number]
        }> = []
        for (const c of filteredCampaigns) {
            for (const pub of c.publications || []) {
                items.push({ campaign: c, pub })
            }
        }
        items.sort((a, b) => {
            const ta = new Date(a.pub.published_at || 0).getTime()
            const tb = new Date(b.pub.published_at || 0).getTime()
            return tb - ta
        })
        return items
    }, [filteredCampaigns])

    // Creatives lookup by campaign_mapping_id for expanded campaign drawer
    const creativesByCampaignId = React.useMemo(() => {
        const map = new Map<string, CreativeItemResponse[]>()
        if (!data) return map
        for (const cr of data.creatives) {
            if (!cr.campaign_mapping_id) continue
            const arr = map.get(cr.campaign_mapping_id) || []
            arr.push(cr)
            map.set(cr.campaign_mapping_id, arr)
        }
        return map
    }, [data])

    if (loading && !data) {
        return (
            <div className="flex items-center justify-center py-20 text-muted-foreground gap-2">
                <Loader2 className="h-5 w-5 animate-spin" />
                <span>Loading Campaigns Analysis...</span>
            </div>
        )
    }

    if (error && !data) {
        return (
            <Card className="border-destructive/40">
                <CardContent className="py-8 flex items-center gap-3 text-destructive">
                    <AlertCircle className="h-5 w-5 shrink-0" />
                    <div className="text-sm">{error}</div>
                    <Button variant="outline" size="sm" onClick={fetchAnalysis} className="ml-auto">
                        Retry
                    </Button>
                </CardContent>
            </Card>
        )
    }

    const showMetaCols = columnPreset === "meta" || columnPreset === "all"
    const showDetailedMetaCols = columnPreset === "meta" || columnPreset === "all"
    const showCrmCols = columnPreset === "overview" || columnPreset === "crm" || columnPreset === "all"

    return (
        <div className="space-y-4">
            {/* Compact 1-Line Analyst Toolbar (All filters tucked inside the Hamburger Filter menu) */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border bg-card px-4 py-2.5 shadow-sm">
                <div className="flex items-center gap-2.5 flex-wrap">
                    <div className="h-8 w-8 rounded-lg bg-blue-600/10 text-blue-600 flex items-center justify-center shrink-0">
                        <Megaphone className="h-4 w-4" />
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-sm font-semibold">Campaigns Analysis</h2>
                        <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span className={`h-1.5 w-1.5 rounded-full ${data?.meta_configured ? "bg-emerald-500" : "bg-amber-500"}`} />
                            {data?.meta_configured
                                ? `Meta Live · ${fmtRelativeTime(data?.last_synced_at)}`
                                : "Meta not connected"}
                        </span>
                        <Badge variant="secondary" className="text-[10px] h-5 px-1.5">
                            {displayCurrency} ({currencySymbol})
                        </Badge>
                    </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                    {/* Compact Search */}
                    <div className="relative w-44 sm:w-56">
                        <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search campaigns, ads..."
                            className="h-8 pl-8 pr-7 text-xs"
                        />
                        {searchQuery && (
                            <button
                                onClick={() => setSearchQuery("")}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                title="Clear search"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>

                    {/* Hamburger Filter Popover */}
                    <Popover>
                        <PopoverTrigger asChild>
                            <Button
                                size="sm"
                                variant={activeFilterCount > 0 ? "default" : "outline"}
                                className="h-8 gap-1.5 text-xs px-2.5"
                                title="Open Filters"
                            >
                                <Menu className="h-3.5 w-3.5" />
                                <span>Filters</span>
                                {activeFilterCount > 0 && (
                                    <span className="ml-0.5 rounded-full bg-background/25 px-1.5 py-0.2 text-[10px] font-semibold">
                                        {activeFilterCount}
                                    </span>
                                )}
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="w-80 p-4 space-y-4">
                            <div className="flex items-center justify-between border-b pb-2">
                                <div className="flex items-center gap-1.5 text-xs font-semibold">
                                    <SlidersHorizontal className="h-3.5 w-3.5 text-blue-600" />
                                    Filter Campaigns &amp; Ads
                                </div>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={resetFilters}
                                    className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
                                >
                                    <RotateCcw className="h-3 w-3" />
                                    Reset
                                </Button>
                            </div>

                            {/* Status */}
                            <div className="space-y-1.5">
                                <label className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">
                                    Campaign Status
                                </label>
                                <div className="grid grid-cols-3 gap-1 rounded-lg border p-1 bg-muted/30">
                                    {(
                                        [
                                            { key: "active", label: `Active (${statusCounts.active})` },
                                            { key: "inactive", label: `Paused (${statusCounts.inactive})` },
                                            { key: "all", label: `All (${statusCounts.all})` },
                                        ] as const
                                    ).map((opt) => (
                                        <Button
                                            key={opt.key}
                                            size="sm"
                                            variant={statusFilter === opt.key ? "default" : "ghost"}
                                            onClick={() => setStatusFilter(opt.key)}
                                            className="h-7 px-2 text-[11px]"
                                        >
                                            {opt.label}
                                        </Button>
                                    ))}
                                </div>
                            </div>

                            {/* Brand */}
                            {data && data.available_brands.length > 0 && (
                                <div className="space-y-1.5">
                                    <label className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">
                                        Brand Category
                                    </label>
                                    <div className="flex flex-wrap gap-1.5">
                                        <Button
                                            size="sm"
                                            variant={selectedBrand === "all" ? "default" : "outline"}
                                            onClick={() => setSelectedBrand("all")}
                                            className="h-7 px-2.5 text-xs"
                                        >
                                            All Brands
                                        </Button>
                                        {data.available_brands.map((brand) => (
                                            <Button
                                                key={brand}
                                                size="sm"
                                                variant={selectedBrand === brand ? "default" : "outline"}
                                                onClick={() => setSelectedBrand(brand)}
                                                className="h-7 px-2.5 text-xs"
                                            >
                                                {brand}
                                            </Button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Ad Account */}
                            {data && data.ad_accounts.length > 0 && (
                                <div className="space-y-1.5">
                                    <label className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">
                                        Meta Ad Account
                                    </label>
                                    <div className="flex flex-col gap-1">
                                        <Button
                                            size="sm"
                                            variant={selectedAccount === "all" ? "default" : "outline"}
                                            onClick={() => setSelectedAccount("all")}
                                            className="h-7 justify-between text-xs px-2.5"
                                        >
                                            <span>All Accounts ({data.ad_accounts.length})</span>
                                        </Button>
                                        {data.ad_accounts.map((acc) => (
                                            <Button
                                                key={acc.ad_account_id}
                                                size="sm"
                                                variant={selectedAccount === acc.ad_account_id ? "default" : "outline"}
                                                onClick={() => setSelectedAccount(acc.ad_account_id)}
                                                className="h-7 justify-between text-xs px-2.5"
                                            >
                                                <span className="truncate">{acc.name}</span>
                                                <span className="opacity-75 text-[11px] tabular-nums">{fmtUsd(acc.spend_usd, 0)}</span>
                                            </Button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Returning Leads Toggle */}
                            <div className="border-t pt-3">
                                <label className="flex items-center justify-between text-xs cursor-pointer select-none">
                                    <div>
                                        <div className="font-medium">Include returning leads</div>
                                        <div className="text-[11px] text-muted-foreground">Count repeat inbound leads in period</div>
                                    </div>
                                    <input
                                        type="checkbox"
                                        checked={includeReturning}
                                        onChange={(e) => setIncludeReturning(e.target.checked)}
                                        className="h-4 w-4 rounded border-input"
                                    />
                                </label>
                            </div>
                        </PopoverContent>
                    </Popover>

                    {/* Compact Actions Dropdown (Sync / Backfill / Settings) */}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={syncing}
                                className="h-8 gap-1.5 text-xs px-2.5"
                                title="Meta Sync & Settings"
                            >
                                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                                <span className="hidden sm:inline">{syncing ? "Syncing..." : "Sync"}</span>
                                <MoreHorizontal className="h-3.5 w-3.5 opacity-60" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-52">
                            <DropdownMenuItem
                                disabled={syncing || !data?.meta_configured}
                                onClick={() => handleSyncMeta(7)}
                            >
                                <RefreshCw className="h-3.5 w-3.5 mr-2" />
                                Sync Meta (Last 7 days)
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                disabled={syncing || !data?.meta_configured}
                                onClick={() => handleSyncMeta(60)}
                            >
                                <History className="h-3.5 w-3.5 mr-2" />
                                Backfill 60 days
                            </DropdownMenuItem>
                            {isSuperAdmin && (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem asChild>
                                        <Link href="/settings/campaign-settings" className="flex items-center">
                                            <Settings className="h-3.5 w-3.5 mr-2" />
                                            Campaign Settings
                                        </Link>
                                    </DropdownMenuItem>
                                </>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </div>

            {/* Active Filter Chips (only visible when user narrows beyond default) */}
            {(statusFilter !== "active" || selectedBrand !== "all" || selectedAccount !== "all" || !includeReturning || searchQuery.trim()) && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-[11px] text-muted-foreground mr-1">Active filters:</span>
                    {statusFilter !== "active" && (
                        <Badge variant="secondary" className="gap-1 text-[11px] font-normal">
                            Status: {statusFilter === "all" ? "All" : "Paused"}
                            <button onClick={() => setStatusFilter("active")}><X className="h-3 w-3" /></button>
                        </Badge>
                    )}
                    {selectedBrand !== "all" && (
                        <Badge variant="secondary" className="gap-1 text-[11px] font-normal">
                            Brand: {selectedBrand}
                            <button onClick={() => setSelectedBrand("all")}><X className="h-3 w-3" /></button>
                        </Badge>
                    )}
                    {selectedAccount !== "all" && (
                        <Badge variant="secondary" className="gap-1 text-[11px] font-normal">
                            Account: {data?.ad_accounts.find((a) => a.ad_account_id === selectedAccount)?.name || selectedAccount}
                            <button onClick={() => setSelectedAccount("all")}><X className="h-3 w-3" /></button>
                        </Badge>
                    )}
                    {!includeReturning && (
                        <Badge variant="secondary" className="gap-1 text-[11px] font-normal">
                            New leads only
                            <button onClick={() => setIncludeReturning(true)}><X className="h-3 w-3" /></button>
                        </Badge>
                    )}
                    {searchQuery.trim() && (
                        <Badge variant="secondary" className="gap-1 text-[11px] font-normal">
                            Search: &ldquo;{searchQuery.trim()}&rdquo;
                            <button onClick={() => setSearchQuery("")}><X className="h-3 w-3" /></button>
                        </Badge>
                    )}
                    <button
                        onClick={resetFilters}
                        className="text-[11px] text-blue-600 hover:underline ml-1"
                    >
                        Reset all
                    </button>
                </div>
            )}

            {!data?.meta_configured && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 dark:bg-amber-950/20 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>
                        Set <code className="font-mono">META_ACCESS_TOKEN</code> and <code className="font-mono">META_AD_ACCOUNT_IDS</code> in your backend environment to enable live Meta metrics &amp; creative sync.
                    </span>
                </div>
            )}

            {syncMessage && (
                <div className="rounded-lg border border-blue-200 bg-blue-50/70 dark:bg-blue-950/20 px-3 py-2 text-xs text-blue-800 dark:text-blue-200 flex items-center justify-between gap-2">
                    <span>{syncMessage}</span>
                    <button onClick={() => setSyncMessage(null)}><X className="h-3.5 w-3.5" /></button>
                </div>
            )}

            {/* 6 Analyst KPI Cards (Clear Meta vs CRM Separation) */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                <Card>
                    <CardContent className="pt-3.5 pb-3">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Total Spend</span>
                            <DollarSign className="h-3.5 w-3.5 text-emerald-600" />
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums">
                            {fmtUsd(kpis.spend)}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                            {kpis.estAny ? "Includes est. budget" : `Exact Meta (${displayCurrency})`}
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="pt-3.5 pb-3">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Meta Leads</span>
                            <TrendingUp className="h-3.5 w-3.5 text-blue-600" />
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums text-blue-700 dark:text-blue-400">
                            {fmtInt(kpis.metaLeads)}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                            Meta CPL {fmtUsd(kpis.metaCpl)}
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="pt-3.5 pb-3">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>CRM Leads</span>
                            <Users className="h-3.5 w-3.5 text-indigo-600" />
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums">
                            {fmtInt(kpis.crmLeads)}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                            CRM CPL {fmtUsd(kpis.blendedCpl)} · {kpis.crmLeads > 0 ? `${((kpis.interested / kpis.crmLeads) * 100).toFixed(0)}%` : "0%"} int.
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="pt-3.5 pb-3">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Delivery</span>
                            <Eye className="h-3.5 w-3.5 text-violet-600" />
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums">
                            {kpis.ctr !== null ? `${kpis.ctr.toFixed(2)}%` : "—"}
                            <span className="text-xs font-normal text-muted-foreground ml-1">CTR</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                            {fmtInt(kpis.impr)} impr · CPC {fmtUsd(kpis.cpc)}
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="pt-3.5 pb-3">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Appts / Shows</span>
                            <Calendar className="h-3.5 w-3.5 text-amber-600" />
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums">
                            {fmtInt(kpis.appt)} / {fmtInt(kpis.show)}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                            {kpis.showRate.toFixed(0)}% show · {fmtUsd(kpis.costPerShow)}/show
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="pt-3.5 pb-3">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Sold Cars</span>
                            <Target className="h-3.5 w-3.5 text-emerald-600" />
                        </div>
                        <div className="mt-1 text-xl font-bold tabular-nums text-emerald-600">
                            {fmtInt(kpis.sold)}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                            Cost/Sale: {fmtUsd(kpis.costPerSale)}
                        </div>
                    </CardContent>
                </Card>
            </div>

            {/* Meta-Style 4-Level View Switcher */}
            <Card>
                <CardHeader className="pb-3 border-b">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-1 rounded-lg bg-muted/50 p-1">
                            {(
                                [
                                    { key: "campaigns", label: `Campaigns (${filteredCampaigns.length})`, icon: Megaphone },
                                    { key: "creatives", label: `Ads & Videos (${filteredCreatives.length})`, icon: Film },
                                    { key: "adsets", label: `Ad Sets & Targeting (${filteredAdSets.length})`, icon: Layers },
                                    { key: "publications", label: `Publications & Changes (${publicationsTimeline.length})`, icon: History },
                                ] as const
                            ).map((t) => {
                                const Icon = t.icon
                                return (
                                    <Button
                                        key={t.key}
                                        size="sm"
                                        variant={viewTab === t.key ? "default" : "ghost"}
                                        onClick={() => setViewTab(t.key)}
                                        className="h-8 text-xs gap-1.5"
                                    >
                                        <Icon className="h-3.5 w-3.5" />
                                        {t.label}
                                    </Button>
                                )
                            })}
                        </div>

                        {viewTab === "campaigns" && (
                            <div className="flex items-center gap-1 text-xs">
                                <Filter className="h-3.5 w-3.5 text-muted-foreground mr-1" />
                                <span className="text-muted-foreground mr-1">Columns:</span>
                                {(
                                    [
                                        { key: "overview", label: "Overview" },
                                        { key: "meta", label: "Meta Delivery" },
                                        { key: "crm", label: "CRM Funnel" },
                                        { key: "all", label: "All" },
                                    ] as const
                                ).map((p) => (
                                    <Button
                                        key={p.key}
                                        size="sm"
                                        variant={columnPreset === p.key ? "secondary" : "ghost"}
                                        onClick={() => setColumnPreset(p.key)}
                                        className="h-7 px-2 text-xs"
                                    >
                                        {p.label}
                                    </Button>
                                ))}
                            </div>
                        )}

                        {viewTab === "creatives" && (
                            <div className="flex items-center gap-2">
                                <Button
                                    size="sm"
                                    variant={videosOnly ? "default" : "outline"}
                                    onClick={() => setVideosOnly((v) => !v)}
                                    className="h-7 text-xs gap-1"
                                >
                                    <Video className="h-3.5 w-3.5" />
                                    Videos Only
                                </Button>
                                <Button
                                    size="sm"
                                    variant={activeCreativesOnly ? "default" : "outline"}
                                    onClick={() => setActiveCreativesOnly((v) => !v)}
                                    className="h-7 text-xs"
                                >
                                    Active Ads Only
                                </Button>
                            </div>
                        )}
                    </div>
                </CardHeader>

                <CardContent className="p-0">
                    {/* TAB 1: CAMPAIGNS MATRIX */}
                    {viewTab === "campaigns" && (
                        <div>
                            <div className="px-4 py-2 bg-muted/20 border-b text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1">
                                <span>
                                    <strong className="text-foreground">Meta Leads</strong> = total form fills in Meta Ads Manager (<strong className="text-foreground">Meta CPL</strong> = Spend ÷ Meta Leads)
                                </span>
                                <span>·</span>
                                <span>
                                    <strong className="text-foreground">CRM Leads</strong> = unique leads matched in TikunCRM (<strong className="text-foreground">CRM CPL</strong> = Spend ÷ CRM Leads; excludes duplicate phone/email repeats)
                                </span>
                            </div>
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow className="bg-muted/30 text-xs">
                                        <TableHead className="min-w-[260px]">
                                            <button onClick={() => handleSort("campaign_name")} className="inline-flex items-center gap-1 font-medium">
                                                Campaign <ArrowUpDown className="h-3 w-3" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button onClick={() => handleSort("daily_budget")} className="inline-flex items-center gap-1 font-medium">
                                                Budget/d <ArrowUpDown className="h-3 w-3" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right">
                                            <button onClick={() => handleSort("total_spend")} className="inline-flex items-center gap-1 font-medium">
                                                Spend <ArrowUpDown className="h-3 w-3" />
                                            </button>
                                        </TableHead>
                                        {showMetaCols && (
                                            <>
                                                <TableHead className="text-right">
                                                    <button onClick={() => handleSort("impressions")} className="inline-flex items-center gap-1 font-medium">
                                                        Impr <ArrowUpDown className="h-3 w-3" />
                                                    </button>
                                                </TableHead>
                                                <TableHead className="text-right">
                                                    <button onClick={() => handleSort("ctr")} className="inline-flex items-center gap-1 font-medium">
                                                        CTR <ArrowUpDown className="h-3 w-3" />
                                                    </button>
                                                </TableHead>
                                            </>
                                        )}
                                        {showDetailedMetaCols && (
                                            <>
                                                <TableHead className="text-right">Reach</TableHead>
                                                <TableHead className="text-right">Clicks</TableHead>
                                                <TableHead className="text-right">CPC</TableHead>
                                                <TableHead className="text-right">CPM</TableHead>
                                            </>
                                        )}
                                        <TableHead className="text-right" title="Total form submissions reported by Meta Ads Manager">
                                            Meta Leads
                                        </TableHead>
                                        <TableHead className="text-right" title="Spend ÷ Meta Leads (matches Meta Ads Manager CPL)">
                                            Meta CPL
                                        </TableHead>
                                        <TableHead className="text-right" title="Unique leads matched to this campaign in TikunCRM">
                                            <button onClick={() => handleSort("leads")} className="inline-flex items-center gap-1 font-medium">
                                                CRM Leads <ArrowUpDown className="h-3 w-3" />
                                            </button>
                                        </TableHead>
                                        <TableHead className="text-right" title="Spend ÷ CRM Leads (actual cost per unique CRM lead)">
                                            <button onClick={() => handleSort("cpl")} className="inline-flex items-center gap-1 font-medium">
                                                CRM CPL <ArrowUpDown className="h-3 w-3" />
                                            </button>
                                        </TableHead>
                                        {showCrmCols && (
                                            <>
                                                <TableHead className="text-right">Interested</TableHead>
                                                <TableHead className="text-right">Stips</TableHead>
                                                <TableHead className="text-right">Appt / Show</TableHead>
                                                <TableHead className="text-right">
                                                    <button onClick={() => handleSort("converted")} className="inline-flex items-center gap-1 font-medium">
                                                        Sold <ArrowUpDown className="h-3 w-3" />
                                                    </button>
                                                </TableHead>
                                                <TableHead className="text-right">Cost/Sale</TableHead>
                                            </>
                                        )}
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {filteredCampaigns.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={16} className="text-center py-10 text-sm text-muted-foreground">
                                                No campaigns match your current filters.
                                            </TableCell>
                                        </TableRow>
                                    ) : (
                                        filteredCampaigns.map((row) => {
                                            const isExpanded = expandedCampaigns.has(row.campaign_name)
                                            const campCreatives = row.campaign_mapping_id
                                                ? creativesByCampaignId.get(row.campaign_mapping_id) || []
                                                : []
                                            return (
                                                <React.Fragment key={row.campaign_name}>
                                                    <TableRow
                                                        className="cursor-pointer hover:bg-muted/40 transition-colors"
                                                        onClick={() => toggleExpand(row.campaign_name)}
                                                    >
                                                        <TableCell>
                                                            <div className="flex items-start gap-2">
                                                                <span className="mt-1 text-muted-foreground">
                                                                    {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                                                                </span>
                                                                <div className="min-w-0">
                                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                                        <span
                                                                            className={`h-2 w-2 rounded-full shrink-0 ${row.is_active ? "bg-emerald-500" : "bg-slate-300"}`}
                                                                        />
                                                                        <span className="font-medium text-sm truncate max-w-[220px]" title={row.campaign_name}>
                                                                            {row.campaign_name}
                                                                        </span>
                                                                        {row.brand_category && (
                                                                            <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">
                                                                                {row.brand_category}
                                                                            </Badge>
                                                                        )}
                                                                        {row.meta_ad_account_name && !/^\d+$/.test(row.meta_ad_account_name) && (
                                                                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4 font-normal">
                                                                                {row.meta_ad_account_name}
                                                                            </Badge>
                                                                        )}
                                                                    </div>
                                                                    <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-2 flex-wrap">
                                                                        {row.started_at && <span>Since {fmtShortDate(row.started_at)}</span>}
                                                                        <span>· {row.publications.length} pub{row.publications.length === 1 ? "" : "s"}</span>
                                                                        {row.creatives_count > 0 && (
                                                                            <span>
                                                                                · {row.creatives_count} ad{row.creatives_count === 1 ? "" : "s"}
                                                                                {row.video_creatives_count > 0 ? ` (${row.video_creatives_count} vid)` : ""}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums text-xs">
                                                            {row.daily_budget ? `${fmtUsd(row.daily_budget, 0)}/d` : "—"}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums text-xs font-medium">
                                                            {row.total_spend > 0 ? (
                                                                <span>
                                                                    {fmtUsd(row.total_spend)}
                                                                    {row.spend_estimated && (
                                                                        <span className="text-[10px] text-muted-foreground ml-1">est.</span>
                                                                    )}
                                                                </span>
                                                            ) : "—"}
                                                        </TableCell>
                                                        {showMetaCols && (
                                                            <>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    {row.impressions > 0 ? fmtInt(row.impressions) : "—"}
                                                                </TableCell>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    {row.ctr !== null && row.ctr !== undefined ? `${row.ctr.toFixed(2)}%` : "—"}
                                                                </TableCell>
                                                            </>
                                                        )}
                                                        {showDetailedMetaCols && (
                                                            <>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    {row.reach > 0 ? fmtInt(row.reach) : "—"}
                                                                </TableCell>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    {row.clicks > 0 ? fmtInt(row.clicks) : "—"}
                                                                </TableCell>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    {fmtUsd(row.cpc)}
                                                                </TableCell>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    {fmtUsd(row.cpm)}
                                                                </TableCell>
                                                            </>
                                                        )}
                                                        <TableCell className="text-right tabular-nums text-sm font-medium text-blue-700 dark:text-blue-400">
                                                            {row.meta_leads > 0 ? fmtInt(row.meta_leads) : "—"}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                                                            {fmtUsd(row.meta_cpl)}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums font-semibold text-sm">
                                                            {fmtInt(row.leads)}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums text-xs font-medium">
                                                            {fmtUsd(row.cpl)}
                                                        </TableCell>
                                                        {showCrmCols && (
                                                            <>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    <span className="font-medium">{row.interested}</span>
                                                                    <span className="text-[10px] text-muted-foreground ml-1">
                                                                        ({fmtPct(row.interested_pct)})
                                                                    </span>
                                                                </TableCell>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    {row.stips}
                                                                </TableCell>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    <div>{row.appt_set} / {row.showed_up}</div>
                                                                    {row.appt_set > 0 && (
                                                                        <div className="text-[10px] text-muted-foreground">
                                                                            {fmtPct(row.show_rate_pct)} show
                                                                        </div>
                                                                    )}
                                                                </TableCell>
                                                                <TableCell className="text-right tabular-nums text-sm font-semibold text-emerald-600">
                                                                    {row.converted}
                                                                </TableCell>
                                                                <TableCell className="text-right tabular-nums text-xs">
                                                                    {fmtUsd(row.cost_per_sale)}
                                                                </TableCell>
                                                            </>
                                                        )}
                                                    </TableRow>

                                                    {/* EXPANDED CAMPAIGN DRAWER */}
                                                    {isExpanded && (
                                                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                                                            <TableCell colSpan={16} className="!p-0 align-top">
                                                                <div className="sticky left-0 box-border w-[calc(100vw-4.5rem)] max-w-[1180px] p-4 space-y-4">
                                                                    {/* Drawer Header */}
                                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                                        <div className="flex items-center gap-2 flex-wrap text-xs text-muted-foreground">
                                                                            {row.meta_campaign_id && (
                                                                                <Badge variant="outline" className="font-mono text-[10px]">
                                                                                    Meta ID: {row.meta_campaign_id}
                                                                                </Badge>
                                                                            )}
                                                                            {row.meta_status && (
                                                                                <Badge variant="secondary" className="text-[10px]">
                                                                                    Meta: {row.meta_status}
                                                                                </Badge>
                                                                            )}
                                                                            {row.frequency && <span>Freq: {row.frequency}</span>}
                                                                            {row.cpc !== null && row.cpc !== undefined && <span>CPC: {fmtUsd(row.cpc)}</span>}
                                                                            {row.cpm !== null && row.cpm !== undefined && <span>CPM: {fmtUsd(row.cpm)}</span>}
                                                                        </div>
                                                                        {row.campaign_mapping_id && (
                                                                            <Button asChild size="sm" variant="outline" className="h-7 text-xs gap-1">
                                                                                <Link href={`/settings/campaign-mappings/${row.campaign_mapping_id}`}>
                                                                                    Manage Campaign
                                                                                    <ExternalLink className="h-3 w-3" />
                                                                                </Link>
                                                                            </Button>
                                                                        )}
                                                                    </div>

                                                                    {/* End-to-End Funnel Conversion Strip (Meta → CRM → Sale) */}
                                                                    <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
                                                                        {[
                                                                            { label: "Meta Leads", val: fmtInt(row.meta_leads), sub: row.meta_cpl ? `${fmtUsd(row.meta_cpl)} CPL` : "—", accent: "text-blue-700 dark:text-blue-400" },
                                                                            { label: "CRM Leads", val: fmtInt(row.leads), sub: row.cpl ? `${fmtUsd(row.cpl)} CPL` : "—", accent: "text-foreground" },
                                                                            { label: "Worked", val: fmtInt(row.worked), sub: fmtPct(row.worked_pct), accent: "text-foreground" },
                                                                            { label: "Interested", val: fmtInt(row.interested), sub: fmtPct(row.interested_pct), accent: "text-indigo-600 dark:text-indigo-400" },
                                                                            { label: "Stips", val: fmtInt(row.stips), sub: fmtPct(row.stips_pct), accent: "text-foreground" },
                                                                            { label: "Appts Set", val: fmtInt(row.appt_set), sub: fmtPct(row.appt_set_pct), accent: "text-amber-600 dark:text-amber-400" },
                                                                            { label: "Shows", val: fmtInt(row.showed_up), sub: `${fmtPct(row.show_rate_pct)} show`, accent: "text-amber-700 dark:text-amber-300" },
                                                                            { label: "Sold", val: fmtInt(row.converted), sub: row.cost_per_sale ? `${fmtUsd(row.cost_per_sale)}/sale` : fmtPct(row.converted_pct), accent: "text-emerald-600 dark:text-emerald-400" },
                                                                        ].map((step) => (
                                                                            <div key={step.label} className="rounded-lg border bg-background px-2.5 py-2">
                                                                                <div className="text-[10px] text-muted-foreground truncate">{step.label}</div>
                                                                                <div className={`text-sm font-bold tabular-nums mt-0.5 ${step.accent}`}>{step.val}</div>
                                                                                <div className="text-[10px] text-muted-foreground tabular-nums truncate">{step.sub}</div>
                                                                            </div>
                                                                        ))}
                                                                    </div>

                                                                    {/* Mini Daily Spend Trend Strip */}
                                                                    {row.daily_series.length > 0 && (
                                                                        <div className="rounded-lg border bg-background p-3">
                                                                            <div className="text-xs font-medium mb-2 flex items-center justify-between">
                                                                                <span>Daily Meta Spend &amp; Leads ({row.daily_series.length} days)</span>
                                                                                <span className="text-[11px] text-muted-foreground">
                                                                                    Hover a bar for daily breakdown
                                                                                </span>
                                                                            </div>
                                                                            <div className="flex items-end gap-1 h-16">
                                                                                {(() => {
                                                                                    const maxSp = Math.max(...row.daily_series.map((d) => d.spend_usd), 1)
                                                                                    return row.daily_series.map((d) => {
                                                                                        const hPct = Math.max(8, Math.round((d.spend_usd / maxSp) * 100))
                                                                                        return (
                                                                                            <div
                                                                                                key={d.date}
                                                                                                title={`${d.date}: ${fmtUsd(d.spend_usd)} · ${d.impressions} impr · ${d.clicks} clicks · ${d.meta_leads} Meta leads`}
                                                                                                className="flex-1 bg-blue-500/80 hover:bg-blue-600 rounded-t transition-colors min-w-[6px]"
                                                                                                style={{ height: `${hPct}%` }}
                                                                                            />
                                                                                        )
                                                                                    })
                                                                                })()}
                                                                            </div>
                                                                            <div className="flex justify-between text-[10px] text-muted-foreground mt-1">
                                                                                <span>{row.daily_series[0]?.date}</span>
                                                                                <span>{row.daily_series[row.daily_series.length - 1]?.date}</span>
                                                                            </div>
                                                                        </div>
                                                                    )}

                                                                    {/* Linked Ads & Videos Preview */}
                                                                    {campCreatives.length > 0 && (
                                                                        <div className="space-y-2">
                                                                            <div className="text-xs font-semibold flex items-center gap-1.5">
                                                                                <Film className="h-3.5 w-3.5 text-purple-600" />
                                                                                Ads &amp; Video Creatives ({campCreatives.length})
                                                                            </div>
                                                                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                                                                                {campCreatives.slice(0, 6).map((cr) => (
                                                                                    <div key={cr.id} className="rounded-lg border bg-background p-2.5 flex gap-2.5">
                                                                                        <div className="relative h-14 w-14 rounded-md bg-muted shrink-0 overflow-hidden flex items-center justify-center">
                                                                                            {cr.thumbnail_url || cr.image_url ? (
                                                                                                // eslint-disable-next-line @next/next/no-img-element
                                                                                                <img
                                                                                                    src={cr.thumbnail_url || cr.image_url || ""}
                                                                                                    alt={cr.ad_name}
                                                                                                    className="h-full w-full object-cover"
                                                                                                />
                                                                                            ) : cr.is_video ? (
                                                                                                <Video className="h-5 w-5 text-muted-foreground" />
                                                                                            ) : (
                                                                                                <ImageIcon className="h-5 w-5 text-muted-foreground" />
                                                                                            )}
                                                                                            {cr.is_video && (
                                                                                                <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 text-white text-[9px] px-1">
                                                                                                    VID
                                                                                                </span>
                                                                                            )}
                                                                                        </div>
                                                                                        <div className="min-w-0 flex-1">
                                                                                            <div className="flex items-center justify-between gap-1">
                                                                                                <span className="text-xs font-medium truncate" title={cr.ad_name}>
                                                                                                    {cr.ad_name}
                                                                                                </span>
                                                                                                {cr.video_url && (
                                                                                                    <a
                                                                                                        href={cr.video_url}
                                                                                                        target="_blank"
                                                                                                        rel="noreferrer"
                                                                                                        onClick={(e) => e.stopPropagation()}
                                                                                                        className="text-blue-600 hover:underline text-[10px] inline-flex items-center gap-0.5 shrink-0"
                                                                                                    >
                                                                                                        <Play className="h-2.5 w-2.5" /> Watch
                                                                                                    </a>
                                                                                                )}
                                                                                            </div>
                                                                                            <div className="text-[11px] text-muted-foreground mt-0.5">
                                                                                                {fmtUsd(cr.spend_usd)} · CTR {cr.ctr !== null && cr.ctr !== undefined ? `${cr.ctr.toFixed(2)}%` : "—"} · {cr.meta_leads} leads
                                                                                            </div>
                                                                                            {cr.headline && (
                                                                                                <div className="text-[10px] text-muted-foreground truncate mt-0.5">
                                                                                                    {cr.headline}
                                                                                                </div>
                                                                                            )}
                                                                                        </div>
                                                                                    </div>
                                                                                ))}
                                                                            </div>
                                                                        </div>
                                                                    )}

                                                                    {/* Publications & Changes Cards */}
                                                                    <div className="space-y-2">
                                                                        <div className="text-xs font-semibold flex items-center gap-1.5">
                                                                            <History className="h-3.5 w-3.5 text-blue-600" />
                                                                            Publications &amp; Changes ({row.publications.length})
                                                                        </div>
                                                                        {row.publications.length === 0 ? (
                                                                            <div className="text-xs text-muted-foreground rounded-md border border-dashed p-3 bg-background">
                                                                                No publications logged yet for this campaign. Run <strong>Sync Meta</strong> to auto-import recent Meta Ads Manager edits.
                                                                            </div>
                                                                        ) : (
                                                                            <div className="space-y-2.5">
                                                                                {row.publications.map((pub) => (
                                                                                    <div key={pub.publication_id} className="rounded-xl border border-l-4 border-l-blue-600 bg-background p-3.5 space-y-2.5 shadow-xs">
                                                                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                                                                            <div className="flex items-center gap-2 flex-wrap">
                                                                                                <Badge className="text-[10px] bg-blue-600 text-white px-2">
                                                                                                    Pub #{pub.publication_number}
                                                                                                </Badge>
                                                                                                <span className="text-xs font-semibold text-foreground">
                                                                                                    {pub.title || `Publication #${pub.publication_number}`}
                                                                                                </span>
                                                                                                <span className="text-[11px] text-muted-foreground">
                                                                                                    {fmtShortDate(pub.published_at)} → {pub.effective_end_at ? fmtShortDate(pub.effective_end_at) : "Now"}
                                                                                                </span>
                                                                                            </div>
                                                                                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                                                                                                <span className="rounded-md bg-muted/50 px-2 py-0.5">Spend <strong>{fmtUsd(pub.spend)}</strong></span>
                                                                                                <span className="rounded-md bg-muted/50 px-2 py-0.5">Leads <strong>{pub.leads}</strong></span>
                                                                                                <span className="rounded-md bg-muted/50 px-2 py-0.5">CPL <strong>{fmtUsd(pub.cpl)}</strong></span>
                                                                                                <span className="rounded-md bg-muted/50 px-2 py-0.5">Int <strong>{pub.interested}</strong></span>
                                                                                                <span className="rounded-md bg-muted/50 px-2 py-0.5">Show <strong>{pub.showed_up}/{pub.appt_set}</strong></span>
                                                                                                <span className="rounded-md bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 px-2 py-0.5">Sold <strong>{pub.converted}</strong></span>
                                                                                            </div>
                                                                                        </div>
                                                                                        {pub.changes && pub.changes.length > 0 && (
                                                                                            <div className="space-y-1.5">
                                                                                                {pub.changes.map((ch) => {
                                                                                                    const prevTxt = cleanChangeVal(ch.previous_value)
                                                                                                    const newTxt = cleanChangeVal(ch.new_value)
                                                                                                    return (
                                                                                                        <div key={ch.change_log_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/30 px-2.5 py-1.5 text-xs">
                                                                                                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                                                                                                                <Badge variant="outline" className={`text-[10px] capitalize shrink-0 ${categoryBadgeClass(ch.category)}`}>
                                                                                                                    {ch.category}
                                                                                                                </Badge>
                                                                                                                <span className="font-medium text-foreground">{ch.summary}</span>
                                                                                                                {(prevTxt || newTxt) && (
                                                                                                                    <span className="inline-flex items-center gap-1 rounded bg-background border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                                                                                                        <span>{prevTxt || "—"}</span>
                                                                                                                        <span className="opacity-60">→</span>
                                                                                                                        <strong className="text-foreground font-medium">{newTxt || "—"}</strong>
                                                                                                                    </span>
                                                                                                                )}
                                                                                                            </div>
                                                                                                            {ch.video_url && (
                                                                                                                <a
                                                                                                                    href={ch.video_url}
                                                                                                                    target="_blank"
                                                                                                                    rel="noreferrer"
                                                                                                                    onClick={(e) => e.stopPropagation()}
                                                                                                                    className="inline-flex items-center gap-1 rounded-md border border-purple-200 bg-purple-50 dark:bg-purple-950/40 dark:border-purple-800 px-2 py-0.5 text-[11px] font-medium text-purple-700 dark:text-purple-300 hover:bg-purple-100 shrink-0"
                                                                                                                >
                                                                                                                    <Play className="h-3 w-3 fill-current" /> Watch Video
                                                                                                                </a>
                                                                                                            )}
                                                                                                        </div>
                                                                                                    )
                                                                                                })}
                                                                                            </div>
                                                                                        )}
                                                                                    </div>
                                                                                ))}
                                                                            </div>
                                                                        )}
                                                                    </div>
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
                        </div>
                    )}

                    {/* TAB 2: ADS & VIDEOS (CREATIVES) */}
                    {viewTab === "creatives" && (
                        <div className="p-4">
                            {filteredCreatives.length === 0 ? (
                                <div className="text-center py-12 text-sm text-muted-foreground space-y-2">
                                    <Film className="h-8 w-8 mx-auto opacity-40" />
                                    <p>No ads or video creatives synced yet for the current filters.</p>
                                    {data?.meta_configured && (
                                        <Button size="sm" variant="outline" onClick={() => handleSyncMeta(7)} disabled={syncing}>
                                            Sync Ads &amp; Videos from Meta
                                        </Button>
                                    )}
                                </div>
                            ) : (
                                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                                    {filteredCreatives.map((cr) => {
                                        const isAct = (cr.effective_status || cr.status || "").toUpperCase() === "ACTIVE"
                                        const posterSrc = cr.image_url || cr.thumbnail_url || ""
                                        const hookRate = cr.impressions > 0 ? ((cr.video_plays_3s / cr.impressions) * 100) : null
                                        return (
                                            <Card key={cr.id} className="overflow-hidden flex flex-col border shadow-xs hover:shadow-md transition-shadow">
                                                {/* Framed Media Stage — never stretches or crops vertical 9:16 video faces */}
                                                <div className="relative h-52 bg-slate-950 flex items-center justify-center overflow-hidden group">
                                                    {posterSrc ? (
                                                        <>
                                                            {/* Ambient blurred backdrop */}
                                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                                            <img
                                                                src={posterSrc}
                                                                alt=""
                                                                aria-hidden="true"
                                                                className="absolute inset-0 h-full w-full object-cover opacity-30 blur-xl scale-110"
                                                            />
                                                            {/* Crisp uncropped foreground */}
                                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                                            <img
                                                                src={posterSrc}
                                                                alt={cr.ad_name}
                                                                className="relative z-10 h-full w-full object-contain"
                                                            />
                                                        </>
                                                    ) : cr.is_video ? (
                                                        <Video className="h-10 w-10 text-slate-600" />
                                                    ) : (
                                                        <ImageIcon className="h-10 w-10 text-slate-600" />
                                                    )}

                                                    {/* Top overlays */}
                                                    <div className="absolute top-2.5 left-2.5 z-20 flex items-center gap-1.5">
                                                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold backdrop-blur-md ${isAct ? "bg-emerald-600/90 text-white" : "bg-slate-800/85 text-slate-200"}`}>
                                                            <span className={`h-1.5 w-1.5 rounded-full ${isAct ? "bg-emerald-200" : "bg-slate-400"}`} />
                                                            {isAct ? "Active" : (cr.effective_status || cr.status || "Paused")}
                                                        </span>
                                                        {cr.is_video && (
                                                            <span className="inline-flex items-center gap-1 rounded-full bg-black/65 backdrop-blur-md px-2 py-0.5 text-[10px] font-medium text-white">
                                                                <Video className="h-2.5 w-2.5" /> Video
                                                            </span>
                                                        )}
                                                    </div>

                                                    {/* Play Video CTA */}
                                                    {cr.video_url && (
                                                        <a
                                                            href={cr.video_url}
                                                            target="_blank"
                                                            rel="noreferrer"
                                                            className="absolute inset-0 z-20 flex items-center justify-center bg-black/0 group-hover:bg-black/25 transition-colors"
                                                            title="Watch video on Facebook"
                                                        >
                                                            <span className="h-11 w-11 rounded-full bg-black/70 group-hover:bg-blue-600 text-white flex items-center justify-center shadow-lg transition-all group-hover:scale-105">
                                                                <Play className="h-5 w-5 fill-current ml-0.5" />
                                                            </span>
                                                        </a>
                                                    )}
                                                </div>

                                                <CardContent className="p-4 space-y-3 flex-1 flex flex-col">
                                                    {/* Header: Campaign first, subtle ad name second */}
                                                    <div className="flex items-start justify-between gap-2">
                                                        <div className="min-w-0">
                                                            <div className="font-semibold text-sm truncate text-foreground" title={cr.campaign_name || cr.ad_name}>
                                                                {cr.campaign_name || cr.ad_name}
                                                            </div>
                                                            <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                                                                {cr.ad_name}
                                                            </div>
                                                        </div>
                                                        {cr.brand_category && (
                                                            <Badge variant="outline" className="text-[10px] shrink-0">
                                                                {cr.brand_category}
                                                            </Badge>
                                                        )}
                                                    </div>

                                                    {/* Ad Copy Preview */}
                                                    {(cr.headline || cr.primary_text) && (
                                                        <div className="text-xs text-muted-foreground space-y-0.5 rounded-lg border bg-muted/25 px-3 py-2">
                                                            {cr.headline && <div className="font-medium text-foreground line-clamp-1">{cr.headline}</div>}
                                                            {cr.primary_text && <div className="line-clamp-2 text-[11px] leading-relaxed">{cr.primary_text}</div>}
                                                        </div>
                                                    )}

                                                    {/* Clean Targeting */}
                                                    {cr.targeting_summary && (
                                                        <div className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                                                            <Target className="h-3.5 w-3.5 shrink-0 mt-0.5 text-blue-600" />
                                                            <span className="line-clamp-2">{cr.targeting_summary}</span>
                                                        </div>
                                                    )}

                                                    {/* 2x2 Analyst Performance Grid (30d) */}
                                                    <div className="grid grid-cols-2 gap-2 pt-2.5 border-t mt-auto">
                                                        <div className="rounded-lg bg-muted/30 px-2.5 py-1.5">
                                                            <div className="text-[10px] text-muted-foreground">Spend (30d)</div>
                                                            <div className="text-sm font-semibold tabular-nums">{fmtUsd(cr.spend_usd)}</div>
                                                        </div>
                                                        <div className="rounded-lg bg-muted/30 px-2.5 py-1.5">
                                                            <div className="text-[10px] text-muted-foreground">Meta Leads · CPL</div>
                                                            <div className="text-sm font-semibold tabular-nums text-blue-700 dark:text-blue-400">
                                                                {cr.meta_leads}
                                                                <span className="text-[11px] font-normal text-muted-foreground ml-1">
                                                                    {cr.meta_cpl ? `(${fmtUsd(cr.meta_cpl)})` : ""}
                                                                </span>
                                                            </div>
                                                        </div>
                                                        <div className="rounded-lg bg-muted/30 px-2.5 py-1.5">
                                                            <div className="text-[10px] text-muted-foreground">CTR · Impressions</div>
                                                            <div className="text-xs font-semibold tabular-nums">
                                                                {cr.ctr !== null && cr.ctr !== undefined ? `${cr.ctr.toFixed(2)}%` : "—"}
                                                                <span className="text-[11px] font-normal text-muted-foreground ml-1">
                                                                    · {fmtInt(cr.impressions)}
                                                                </span>
                                                            </div>
                                                        </div>
                                                        <div className="rounded-lg bg-purple-50/70 dark:bg-purple-950/30 px-2.5 py-1.5">
                                                            <div className="text-[10px] text-purple-700 dark:text-purple-300">3s Video Hook</div>
                                                            <div className="text-xs font-semibold tabular-nums text-purple-800 dark:text-purple-200">
                                                                {hookRate !== null ? `${hookRate.toFixed(1)}%` : "—"}
                                                                <span className="text-[11px] font-normal opacity-80 ml-1">
                                                                    ({fmtInt(cr.video_plays_3s)})
                                                                </span>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </CardContent>
                                            </Card>
                                        )
                                    })}
                                </div>
                            )}
                        </div>
                    )}

                    {/* TAB 3: AD SETS & TARGETING */}
                    {viewTab === "adsets" && (
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow className="bg-muted/30 text-xs">
                                        <TableHead>Ad Set / Campaign</TableHead>
                                        <TableHead className="min-w-[260px]">Targeting (Locations · Age · Lang)</TableHead>
                                        <TableHead className="text-right">Budget/d</TableHead>
                                        <TableHead className="text-right">Ads (Act/Vid)</TableHead>
                                        <TableHead className="text-right">Spend (30d)</TableHead>
                                        <TableHead className="text-right">Impr</TableHead>
                                        <TableHead className="text-right">Clicks</TableHead>
                                        <TableHead className="text-right">CTR</TableHead>
                                        <TableHead className="text-right">Meta Leads</TableHead>
                                        <TableHead className="text-right">Meta CPL</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {filteredAdSets.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={10} className="text-center py-10 text-sm text-muted-foreground">
                                                No ad sets synced yet. Click <strong>Sync Meta</strong> above to load targeting &amp; ad set metrics.
                                            </TableCell>
                                        </TableRow>
                                    ) : (
                                        filteredAdSets.map((aset: AdSetSummaryResponse) => (
                                            <TableRow key={aset.meta_adset_id}>
                                                <TableCell>
                                                    <div className="font-medium text-sm">{aset.adset_name}</div>
                                                    <div className="text-[11px] text-muted-foreground flex items-center gap-1.5 mt-0.5">
                                                        <span>{aset.campaign_name}</span>
                                                        <Badge variant="outline" className="text-[10px] h-4 px-1">
                                                            {aset.brand_category}
                                                        </Badge>
                                                    </div>
                                                </TableCell>
                                                <TableCell className="text-xs text-muted-foreground">
                                                    {aset.targeting_summary || "Broad / Advantage+"}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs">
                                                    {aset.daily_budget_usd ? `${fmtUsd(aset.daily_budget_usd, 0)}/d` : "CBO"}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs">
                                                    {aset.ads_count} ({aset.active_ads_count} act · {aset.video_ads_count} vid)
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs font-medium">
                                                    {fmtUsd(aset.spend_usd)}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs">{fmtInt(aset.impressions)}</TableCell>
                                                <TableCell className="text-right tabular-nums text-xs">{fmtInt(aset.clicks)}</TableCell>
                                                <TableCell className="text-right tabular-nums text-xs">
                                                    {aset.ctr !== null && aset.ctr !== undefined ? `${aset.ctr.toFixed(2)}%` : "—"}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs font-semibold">
                                                    {fmtInt(aset.meta_leads)}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs">
                                                    {fmtUsd(aset.meta_cpl)}
                                                </TableCell>
                                            </TableRow>
                                        ))
                                    )}
                                </TableBody>
                            </Table>
                        </div>
                    )}

                    {/* TAB 4: PUBLICATIONS & CHANGES TIMELINE */}
                    {viewTab === "publications" && (
                        <div className="p-4 space-y-3">
                            {publicationsTimeline.length === 0 ? (
                                <div className="text-center py-12 text-sm text-muted-foreground">
                                    No publications or Meta change events found for the filtered campaigns.
                                </div>
                            ) : (
                                publicationsTimeline.map(({ campaign, pub }) => (
                                    <Card key={`${campaign.campaign_name}-${pub.publication_id}`} className="border-l-4 border-l-blue-600 shadow-xs">
                                        <CardHeader className="py-3 pb-2">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <Badge className="bg-blue-600 text-white text-[10px] px-2">
                                                        Pub #{pub.publication_number}
                                                    </Badge>
                                                    <CardTitle className="text-sm">
                                                        {campaign.campaign_name}
                                                    </CardTitle>
                                                    {campaign.brand_category && (
                                                        <Badge variant="outline" className="text-[10px]">
                                                            {campaign.brand_category}
                                                        </Badge>
                                                    )}
                                                    <CardDescription className="text-xs">
                                                        {pub.title || `Publication #${pub.publication_number}`} · {fmtShortDate(pub.published_at)} → {pub.effective_end_at ? fmtShortDate(pub.effective_end_at) : "Now"}
                                                    </CardDescription>
                                                </div>
                                                <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                                                    <span className="rounded-md bg-muted/50 px-2 py-0.5">Spend <strong>{fmtUsd(pub.spend)}</strong></span>
                                                    <span className="rounded-md bg-muted/50 px-2 py-0.5">Leads <strong>{pub.leads}</strong></span>
                                                    <span className="rounded-md bg-muted/50 px-2 py-0.5">CPL <strong>{fmtUsd(pub.cpl)}</strong></span>
                                                    <span className="rounded-md bg-muted/50 px-2 py-0.5">Int <strong>{pub.interested}</strong></span>
                                                    <span className="rounded-md bg-muted/50 px-2 py-0.5">Show <strong>{pub.showed_up}/{pub.appt_set}</strong></span>
                                                    <span className="rounded-md bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 px-2 py-0.5">Sold <strong>{pub.converted}</strong></span>
                                                </div>
                                            </div>
                                        </CardHeader>
                                        {pub.changes && pub.changes.length > 0 && (
                                            <CardContent className="pt-1 pb-3 space-y-1.5">
                                                {pub.changes.map((ch) => {
                                                    const prevTxt = cleanChangeVal(ch.previous_value)
                                                    const newTxt = cleanChangeVal(ch.new_value)
                                                    return (
                                                        <div key={ch.change_log_id} className="flex flex-wrap items-center justify-between gap-2 text-xs bg-muted/30 rounded-lg px-2.5 py-1.5">
                                                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                                                                <Badge variant="outline" className={`text-[10px] capitalize shrink-0 ${categoryBadgeClass(ch.category)}`}>
                                                                    {ch.category}
                                                                </Badge>
                                                                <span className="font-medium text-foreground">{ch.summary}</span>
                                                                {(prevTxt || newTxt) && (
                                                                    <span className="inline-flex items-center gap-1 rounded bg-background border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                                                        <span>{prevTxt || "—"}</span>
                                                                        <span className="opacity-60">→</span>
                                                                        <strong className="text-foreground font-medium">{newTxt || "—"}</strong>
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {ch.video_url && (
                                                                <a
                                                                    href={ch.video_url}
                                                                    target="_blank"
                                                                    rel="noreferrer"
                                                                    className="inline-flex items-center gap-1 rounded-md border border-purple-200 bg-purple-50 dark:bg-purple-950/40 dark:border-purple-800 px-2 py-0.5 text-[11px] font-medium text-purple-700 dark:text-purple-300 hover:bg-purple-100 shrink-0"
                                                                >
                                                                    <Play className="h-3 w-3 fill-current" /> Watch Video
                                                                </a>
                                                            )}
                                                        </div>
                                                    )
                                                })}
                                            </CardContent>
                                        )}
                                    </Card>
                                ))
                            )}
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    )
}

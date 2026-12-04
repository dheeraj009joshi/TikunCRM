"use client"

import * as React from "react"
import Link from "next/link"
import dynamic from "next/dynamic"
import {
    Search,
    Users,
    Phone,
    Mail,
    Loader2,
    DollarSign,
    ArrowUpRight,
    List,
    Map as MapIcon,
    MapPin,
    Menu,
    X,
    RotateCcw,
    Calendar,
    Flame,
    TrendingUp,
} from "lucide-react"
import { Card } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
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
    TableLoading,
} from "@/components/ui/table"
import { UserAvatar } from "@/components/ui/avatar"
import {
    CustomerService,
    Customer,
    CustomerMapResponse,
    CustomerLeadFilterParams,
    getCustomerFullName,
} from "@/services/customer-service"
import { LeadStageService, LeadStage } from "@/services/lead-stage-service"
import { LeadService, CampaignFilterOption } from "@/services/lead-service"
import { PartnerStoreService, PartnerStore } from "@/services/partner-store-service"
import { TeamService } from "@/services/team-service"
import { useBrowserTimezone } from "@/hooks/use-browser-timezone"
import { formatDateInTimezone } from "@/utils/timezone"

const CustomersZipMap = dynamic(
    () =>
        import("@/components/customers/customers-zip-map").then(
            (mod) => mod.CustomersZipMap
        ),
    {
        ssr: false,
        loading: () => (
            <Card className="flex flex-1 min-h-[360px] items-center justify-center">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading map...
                </div>
            </Card>
        ),
    }
)

type ViewTab = "list" | "map"
type DatePreset = "all" | "today" | "7d" | "30d" | "month" | "custom"

const LEAD_SOURCE_OPTIONS: { value: string; label: string }[] = [
    { value: "google_sheets", label: "Google Sheets" },
    { value: "meta_ads", label: "Meta Ads" },
    { value: "website", label: "Website" },
    { value: "walk_in", label: "Walk-in" },
    { value: "phone", label: "Phone" },
    { value: "email", label: "Email" },
    { value: "referral", label: "Referral" },
    { value: "manual", label: "Manual" },
]

function computeDateBounds(
    preset: DatePreset,
    customFrom: string,
    customTo: string
): { date_from?: string; date_to?: string } {
    const now = new Date()
    if (preset === "today") {
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
        return { date_from: start.toISOString() }
    }
    if (preset === "7d") {
        const start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
        return { date_from: start.toISOString() }
    }
    if (preset === "30d") {
        const start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
        return { date_from: start.toISOString() }
    }
    if (preset === "month") {
        const start = new Date(now.getFullYear(), now.getMonth(), 1)
        return { date_from: start.toISOString() }
    }
    if (preset === "custom") {
        return {
            date_from: customFrom ? new Date(`${customFrom}T00:00:00`).toISOString() : undefined,
            date_to: customTo ? new Date(`${customTo}T23:59:59`).toISOString() : undefined,
        }
    }
    return {}
}

export default function CustomersPage() {
    const [viewTab, setViewTab] = React.useState<ViewTab>("list")
    const [customers, setCustomers] = React.useState<Customer[]>([])
    const [total, setTotal] = React.useState(0)
    const [page, setPage] = React.useState(1)
    const [pageSize] = React.useState(20)
    const [search, setSearch] = React.useState("")
    const [debouncedSearch, setDebouncedSearch] = React.useState("")
    const [zipFilter, setZipFilter] = React.useState<string | null>(null)
    const [isLoading, setIsLoading] = React.useState(true)

    // Lead-based filters (shared across List and Heatmap)
    const [filtersOpen, setFiltersOpen] = React.useState(false)
    const [stageFilter, setStageFilter] = React.useState<string>("all")
    const [soldOnly, setSoldOnly] = React.useState(false)
    const [hasCheckin, setHasCheckin] = React.useState(false)
    const [sourceFilter, setSourceFilter] = React.useState<string>("all")
    const [campaignFilter, setCampaignFilter] = React.useState<string>("all")
    const [selectedStoreIds, setSelectedStoreIds] = React.useState<string[] | null>(null)
    const [assignedFilter, setAssignedFilter] = React.useState<string>("all")
    const [lostReasonFilter, setLostReasonFilter] = React.useState<string>("all")
    const [datePreset, setDatePreset] = React.useState<DatePreset>("all")
    const [customDateFrom, setCustomDateFrom] = React.useState("")
    const [customDateTo, setCustomDateTo] = React.useState("")

    // Filter dropdown options
    const [stages, setStages] = React.useState<LeadStage[]>([])
    const [campaigns, setCampaigns] = React.useState<CampaignFilterOption[]>([])
    const [stores, setStores] = React.useState<PartnerStore[]>([])
    const [teamMembers, setTeamMembers] = React.useState<{ id: string; first_name: string; last_name: string }[]>([])

    const [mapData, setMapData] = React.useState<CustomerMapResponse | null>(null)
    const [isMapLoading, setIsMapLoading] = React.useState(false)
    const [mapError, setMapError] = React.useState<string | null>(null)
    const [focusZipRequest, setFocusZipRequest] = React.useState<{ zip: string; seq: number } | null>(null)

    const topCluster = React.useMemo(() => {
        const clusters = mapData?.clusters ?? []
        if (clusters.length === 0) return null
        return clusters.reduce(
            (best, c) => (c.customer_count > best.customer_count ? c : best),
            clusters[0]
        )
    }, [mapData])

    const totalMappedLtv = React.useMemo(
        () =>
            (mapData?.clusters ?? []).reduce(
                (sum, c) => sum + Number(c.total_lifetime_value || 0),
                0
            ),
        [mapData]
    )

    const { timezone } = useBrowserTimezone()

    // Load filter options once
    React.useEffect(() => {
        LeadStageService.list().then(setStages).catch(() => {})
        LeadService.getCampaignFilterOptions().then(setCampaigns).catch(() => {})
        PartnerStoreService.list({ active_only: false })
            .then((res) => {
                const items = [...(res.items || [])].sort((a, b) => {
                    if (a.is_active !== b.is_active) return a.is_active ? -1 : 1
                    return a.name.localeCompare(b.name)
                })
                setStores(items)
            })
            .catch(() => {})
        TeamService.getSalespersons()
            .then((list) => setTeamMembers(list || []))
            .catch(() => {})
    }, [])

    React.useEffect(() => {
        const timer = window.setTimeout(() => {
            setDebouncedSearch(search)
        }, 250)
        return () => window.clearTimeout(timer)
    }, [search])

    const leadFilterParams = React.useMemo<CustomerLeadFilterParams>(() => {
        const dateBounds = computeDateBounds(datePreset, customDateFrom, customDateTo)
        return {
            search: debouncedSearch || undefined,
            stage_id: stageFilter !== "all" ? stageFilter : undefined,
            sold_only: soldOnly || undefined,
            has_checkin: hasCheckin || undefined,
            source: sourceFilter !== "all" ? sourceFilter : undefined,
            campaign_mapping_id: campaignFilter !== "all" ? campaignFilter : undefined,
            partner_store_ids:
                selectedStoreIds && selectedStoreIds.length > 0
                    ? selectedStoreIds.join(",")
                    : undefined,
            assigned_to: assignedFilter !== "all" ? assignedFilter : undefined,
            lost_reason: lostReasonFilter !== "all" ? lostReasonFilter : undefined,
            date_from: dateBounds.date_from,
            date_to: dateBounds.date_to,
        }
    }, [
        debouncedSearch,
        stageFilter,
        soldOnly,
        hasCheckin,
        sourceFilter,
        campaignFilter,
        selectedStoreIds,
        assignedFilter,
        lostReasonFilter,
        datePreset,
        customDateFrom,
        customDateTo,
    ])

    const activeFilterCount = React.useMemo(() => {
        let n = 0
        if (stageFilter !== "all") n++
        if (soldOnly) n++
        if (hasCheckin) n++
        if (sourceFilter !== "all") n++
        if (campaignFilter !== "all") n++
        if (selectedStoreIds && selectedStoreIds.length > 0) n++
        if (assignedFilter !== "all") n++
        if (lostReasonFilter !== "all") n++
        if (datePreset !== "all") n++
        return n
    }, [
        stageFilter,
        soldOnly,
        hasCheckin,
        sourceFilter,
        campaignFilter,
        selectedStoreIds,
        assignedFilter,
        lostReasonFilter,
        datePreset,
    ])

    const clearAllFilters = () => {
        setStageFilter("all")
        setSoldOnly(false)
        setHasCheckin(false)
        setSourceFilter("all")
        setCampaignFilter("all")
        setSelectedStoreIds(null)
        setAssignedFilter("all")
        setLostReasonFilter("all")
        setDatePreset("all")
        setCustomDateFrom("")
        setCustomDateTo("")
        setPage(1)
    }

    const fetchCustomers = React.useCallback(async () => {
        setIsLoading(true)
        try {
            const data = await CustomerService.list({
                ...leadFilterParams,
                page,
                page_size: pageSize,
                postal_code: zipFilter || undefined,
            })
            setCustomers(data.items)
            setTotal(data.total)
        } catch (error) {
            console.error("Failed to fetch customers:", error)
        } finally {
            setIsLoading(false)
        }
    }, [page, pageSize, leadFilterParams, zipFilter])

    React.useEffect(() => {
        fetchCustomers()
    }, [fetchCustomers])

    const fetchMapData = React.useCallback(async () => {
        setIsMapLoading(true)
        setMapError(null)
        try {
            const data = await CustomerService.getMap(leadFilterParams)
            setMapData(data)
        } catch (error) {
            console.error("Failed to fetch customer map data:", error)
            setMapError("Could not load customer map data. Please try again.")
        } finally {
            setIsMapLoading(false)
        }
    }, [leadFilterParams])

    React.useEffect(() => {
        if (viewTab === "map") {
            fetchMapData()
        }
    }, [viewTab, fetchMapData])

    const handleFilterByZip = (zipCode: string) => {
        setZipFilter(zipCode)
        setPage(1)
        setViewTab("list")
    }

    const totalPages = Math.ceil(total / pageSize)
    const mapFilterBadgeCount = activeFilterCount + (search.trim() ? 1 : 0)

    const renderFiltersPopover = (compact: boolean) => (
        <Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
            <PopoverTrigger asChild>
                {compact ? (
                    <Button
                        variant={mapFilterBadgeCount > 0 ? "default" : "outline"}
                        size="sm"
                        className={`h-8 shadow-xs ${
                            mapFilterBadgeCount > 0 ? "px-2 gap-1.5" : "w-8 px-0"
                        }`}
                        title="Search & filter customers"
                        aria-label="Filters"
                    >
                        <Menu className="h-4 w-4 shrink-0" />
                        {mapFilterBadgeCount > 0 && (
                            <Badge
                                variant="secondary"
                                className="h-4 min-w-4 px-1 text-[10px] font-bold tabular-nums"
                            >
                                {mapFilterBadgeCount}
                            </Badge>
                        )}
                    </Button>
                ) : (
                    <Button
                        variant={activeFilterCount > 0 ? "default" : "outline"}
                        size="sm"
                        className="h-9 gap-2 px-3"
                        title="Filter customers by lead status, stage, date, store, campaign, and more"
                    >
                        <Menu className="h-4 w-4" />
                        <span>Filters</span>
                        {activeFilterCount > 0 && (
                            <Badge
                                variant="secondary"
                                className="h-5 min-w-5 px-1.5 text-[11px] font-bold tabular-nums"
                            >
                                {activeFilterCount}
                            </Badge>
                        )}
                    </Button>
                )}
            </PopoverTrigger>
            <PopoverContent
                align="start"
                className="w-[330px] sm:w-[360px] p-0 overflow-hidden z-[600]"
            >
                <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-2">
                    <div>
                        <p className="text-xs font-semibold">Lead Filters</p>
                        <p className="text-[10px] text-muted-foreground">
                            Applies to Heatmap &amp; List
                        </p>
                    </div>
                    {(activeFilterCount > 0 || (compact && search.trim())) && (
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                                clearAllFilters()
                                if (compact) setSearch("")
                            }}
                            className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                            <RotateCcw className="mr-1 h-3 w-3" />
                            Reset
                        </Button>
                    )}
                </div>

                <div className="max-h-[min(520px,70vh)] overflow-y-auto p-3 space-y-2.5">
                    {compact && (
                        <div className="relative">
                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                            <Input
                                placeholder="Search name, phone, email, city, or ZIP..."
                                className="h-8 pl-8 pr-7 text-xs"
                                value={search}
                                onChange={(e) => {
                                    setSearch(e.target.value)
                                    setPage(1)
                                }}
                            />
                            {search && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSearch("")
                                        setPage(1)
                                    }}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                >
                                    <X className="h-3.5 w-3.5" />
                                </button>
                            )}
                        </div>
                    )}

                    {/* Quick Status Toggles */}
                    <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Quick Status</Label>
                        <div className="flex flex-wrap gap-1.5">
                            <button
                                type="button"
                                onClick={() => {
                                    setSoldOnly((v) => !v)
                                    setPage(1)
                                }}
                                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                                    soldOnly
                                        ? "border-emerald-600 bg-emerald-600 text-white"
                                        : "bg-background hover:bg-muted text-foreground"
                                }`}
                            >
                                🚗 Sold / Converted
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setHasCheckin((v) => !v)
                                    setPage(1)
                                }}
                                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                                    hasCheckin
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "bg-background hover:bg-muted text-foreground"
                                }`}
                            >
                                Showroom Checked In
                            </button>
                        </div>
                    </div>

                    {/* Lead Created Date */}
                    <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground flex items-center gap-1">
                            <Calendar className="h-3 w-3" />
                            Lead Created
                        </Label>
                        <div className="flex flex-wrap gap-1">
                            {(
                                [
                                    { id: "all", label: "All" },
                                    { id: "today", label: "Today" },
                                    { id: "7d", label: "7d" },
                                    { id: "30d", label: "30d" },
                                    { id: "month", label: "Month" },
                                    { id: "custom", label: "Custom" },
                                ] as { id: DatePreset; label: string }[]
                            ).map((opt) => (
                                <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => {
                                        setDatePreset(opt.id)
                                        setPage(1)
                                    }}
                                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                        datePreset === opt.id
                                            ? "border-primary bg-primary text-primary-foreground"
                                            : "bg-background hover:bg-muted text-muted-foreground"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                        {datePreset === "custom" && (
                            <div className="grid grid-cols-2 gap-2 pt-1">
                                <Input
                                    type="date"
                                    value={customDateFrom}
                                    onChange={(e) => {
                                        setCustomDateFrom(e.target.value)
                                        setPage(1)
                                    }}
                                    className="h-7 text-xs"
                                />
                                <Input
                                    type="date"
                                    value={customDateTo}
                                    onChange={(e) => {
                                        setCustomDateTo(e.target.value)
                                        setPage(1)
                                    }}
                                    className="h-7 text-xs"
                                />
                            </div>
                        )}
                    </div>

                    {/* Lead Stage & Partner Store */}
                    <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">Lead Stage</Label>
                            <Select
                                value={stageFilter}
                                onValueChange={(v) => {
                                    setStageFilter(v)
                                    setPage(1)
                                }}
                            >
                                <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="All stages" />
                                </SelectTrigger>
                                <SelectContent className="z-[700]">
                                    <SelectItem value="all">All stages</SelectItem>
                                    {stages.map((st) => (
                                        <SelectItem key={st.id} value={st.id}>
                                            {st.display_name || st.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">Partner Store</Label>
                            <Select
                                value={
                                    !selectedStoreIds || selectedStoreIds.length === 0
                                        ? "all"
                                        : selectedStoreIds.length === 1
                                          ? selectedStoreIds[0]
                                          : "__multiple__"
                                }
                                onValueChange={(v) => {
                                    if (v === "all") {
                                        setSelectedStoreIds(null)
                                    } else if (v !== "__multiple__") {
                                        setSelectedStoreIds([v])
                                    }
                                    setPage(1)
                                }}
                            >
                                <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="All stores" />
                                </SelectTrigger>
                                <SelectContent className="z-[700]">
                                    <SelectItem value="all">All stores</SelectItem>
                                    {selectedStoreIds && selectedStoreIds.length > 1 && (
                                        <SelectItem value="__multiple__">
                                            {selectedStoreIds.length} stores selected
                                        </SelectItem>
                                    )}
                                    {stores.map((s) => (
                                        <SelectItem
                                            key={s.id}
                                            value={s.id}
                                            className={!s.is_active ? "opacity-60 text-muted-foreground" : undefined}
                                        >
                                            {s.name}
                                            {!s.is_active ? " (Inactive)" : ""}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    </div>

                    {/* Campaign */}
                    <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Campaign</Label>
                        <Select
                            value={campaignFilter}
                            onValueChange={(v) => {
                                setCampaignFilter(v)
                                setPage(1)
                            }}
                        >
                            <SelectTrigger className="h-8 text-xs">
                                <SelectValue placeholder="All campaigns" />
                            </SelectTrigger>
                            <SelectContent className="z-[700]">
                                <SelectItem value="all">All campaigns</SelectItem>
                                {campaigns.map((c) => (
                                    <SelectItem key={c.id} value={c.id}>
                                        {c.display_name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    {/* Source & Assigned To */}
                    <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">Lead Source</Label>
                            <Select
                                value={sourceFilter}
                                onValueChange={(v) => {
                                    setSourceFilter(v)
                                    setPage(1)
                                }}
                            >
                                <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="All sources" />
                                </SelectTrigger>
                                <SelectContent className="z-[700]">
                                    <SelectItem value="all">All sources</SelectItem>
                                    {LEAD_SOURCE_OPTIONS.map((opt) => (
                                        <SelectItem key={opt.value} value={opt.value}>
                                            {opt.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">Assigned To</Label>
                            <Select
                                value={assignedFilter}
                                onValueChange={(v) => {
                                    setAssignedFilter(v)
                                    setPage(1)
                                }}
                            >
                                <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="Anyone" />
                                </SelectTrigger>
                                <SelectContent className="z-[700]">
                                    <SelectItem value="all">Anyone</SelectItem>
                                    {teamMembers.map((m) => (
                                        <SelectItem key={m.id} value={m.id}>
                                            {`${m.first_name || ""} ${m.last_name || ""}`.trim()}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    </div>

                    {/* Lost Reason Filter */}
                    <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Lost Reason</Label>
                        <Select
                            value={lostReasonFilter}
                            onValueChange={(v) => {
                                setLostReasonFilter(v)
                                setPage(1)
                            }}
                        >
                            <SelectTrigger className="h-8 text-xs">
                                <SelectValue placeholder="Any reason" />
                            </SelectTrigger>
                            <SelectContent className="z-[700]">
                                <SelectItem value="all">Any reason</SelectItem>
                                <SelectItem value="bought|another store|elsewhere|compro|compró">Bought elsewhere</SelectItem>
                                <SelectItem value="not interested|no interest|no interesado">Not interested</SelectItem>
                                <SelectItem value="no response|no answer|unreachable|bad number">No response / Unreachable</SelectItem>
                                <SelectItem value="credit|denied|not approved|license|no qualify">Credit / Approval / License</SelectItem>
                                <SelectItem value="down payment|price|too expensive|budget">Down payment / Price</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                </div>
            </PopoverContent>
        </Popover>
    )

    const activeFilterChips = (
        <>
            {viewTab === "map" && search.trim() && (
                <Badge variant="secondary" className="gap-1 py-0.5 px-2 text-[11px]">
                    Search: {search.trim()}
                    <button
                        type="button"
                        onClick={() => {
                            setSearch("")
                            setPage(1)
                        }}
                        className="ml-0.5 hover:text-foreground"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
            {soldOnly && (
                <Badge variant="secondary" className="gap-1 py-0.5 px-2 text-[11px]">
                    🚗 Sold / Converted
                    <button
                        type="button"
                        onClick={() => {
                            setSoldOnly(false)
                            setPage(1)
                        }}
                        className="ml-0.5 hover:text-foreground"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
            {hasCheckin && (
                <Badge variant="secondary" className="gap-1 py-0.5 px-2 text-[11px]">
                    Checked In
                    <button
                        type="button"
                        onClick={() => {
                            setHasCheckin(false)
                            setPage(1)
                        }}
                        className="ml-0.5 hover:text-foreground"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
            {stageFilter !== "all" && (
                <Badge variant="secondary" className="gap-1 py-0.5 px-2 text-[11px]">
                    Stage: {stages.find((s) => s.id === stageFilter)?.display_name || "Selected"}
                    <button
                        type="button"
                        onClick={() => {
                            setStageFilter("all")
                            setPage(1)
                        }}
                        className="ml-0.5 hover:text-foreground"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
            {datePreset !== "all" && (
                <Badge variant="secondary" className="gap-1 py-0.5 px-2 text-[11px]">
                    Created:{" "}
                    {datePreset === "today"
                        ? "Today"
                        : datePreset === "7d"
                          ? "Last 7d"
                          : datePreset === "30d"
                            ? "Last 30d"
                            : datePreset === "month"
                              ? "This Month"
                              : "Custom"}
                    <button
                        type="button"
                        onClick={() => {
                            setDatePreset("all")
                            setCustomDateFrom("")
                            setCustomDateTo("")
                            setPage(1)
                        }}
                        className="ml-0.5 hover:text-foreground"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
            {selectedStoreIds && selectedStoreIds.length > 0 && (
                <Badge variant="secondary" className="gap-1 py-0.5 px-2 text-[11px]">
                    {selectedStoreIds.length === 1
                        ? `Store: ${stores.find((s) => s.id === selectedStoreIds[0])?.name || "Selected"}`
                        : selectedStoreIds.length === 2
                          ? `Stores: ${selectedStoreIds
                                .map((id) => stores.find((s) => s.id === id)?.name || "Store")
                                .join(", ")}`
                          : `Stores: ${selectedStoreIds.length} selected`}
                    <button
                        type="button"
                        onClick={() => {
                            setSelectedStoreIds(null)
                            setPage(1)
                        }}
                        className="ml-0.5 hover:text-foreground"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
            {campaignFilter !== "all" && (
                <Badge variant="secondary" className="gap-1 py-0.5 px-2 text-[11px]">
                    Campaign:{" "}
                    {campaigns.find((c) => c.id === campaignFilter)?.display_name || "Selected"}
                    <button
                        type="button"
                        onClick={() => {
                            setCampaignFilter("all")
                            setPage(1)
                        }}
                        className="ml-0.5 hover:text-foreground"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
            {sourceFilter !== "all" && (
                <Badge variant="secondary" className="gap-1 py-0.5 px-2 text-[11px]">
                    Source:{" "}
                    {LEAD_SOURCE_OPTIONS.find((s) => s.value === sourceFilter)?.label ||
                        sourceFilter}
                    <button
                        type="button"
                        onClick={() => {
                            setSourceFilter("all")
                            setPage(1)
                        }}
                        className="ml-0.5 hover:text-foreground"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
            {assignedFilter !== "all" && (
                <Badge variant="secondary" className="gap-1 py-0.5 px-2 text-[11px]">
                    Assigned:{" "}
                    {(() => {
                        const m = teamMembers.find((t) => t.id === assignedFilter)
                        return m ? `${m.first_name} ${m.last_name}`.trim() : "Selected"
                    })()}
                    <button
                        type="button"
                        onClick={() => {
                            setAssignedFilter("all")
                            setPage(1)
                        }}
                        className="ml-0.5 hover:text-foreground"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
            {zipFilter && viewTab === "list" && (
                <Badge variant="secondary" className="gap-1.5 py-0.5 px-2 text-[11px]">
                    <MapPin className="h-3 w-3" />
                    ZIP: {zipFilter}
                    <button
                        type="button"
                        onClick={() => {
                            setZipFilter(null)
                            setPage(1)
                        }}
                        className="ml-0.5 rounded-full hover:bg-muted p-0.5"
                        aria-label="Clear ZIP filter"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </Badge>
            )}
        </>
    )

    return (
        <div
            className={
                viewTab === "map"
                    ? "flex flex-col gap-2 min-w-0 max-w-full overflow-hidden h-[calc(100dvh-10.25rem)] sm:h-[calc(100dvh-10.75rem)] md:h-[calc(100dvh-7.25rem)]"
                    : "space-y-3 min-w-0 max-w-full overflow-x-hidden"
            }
        >
            <div className="flex flex-wrap items-center justify-between gap-2 min-w-0 shrink-0">
                <div className="shrink-0">
                    <h1 className="text-xl font-bold tracking-tight leading-tight">Customers</h1>
                    {viewTab === "list" && (
                        <p className="text-xs text-muted-foreground">
                            Permanent customer directory. One person, many leads.
                        </p>
                    )}
                </div>

                {viewTab === "map" && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs min-w-0">
                        <span className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 shadow-2xs">
                            <span className="text-[11px] leading-none">🚗</span>
                            <span className="text-muted-foreground">Mapped</span>
                            <span className="font-bold tabular-nums">
                                {(mapData?.mapped_customers ?? 0).toLocaleString()}
                            </span>
                        </span>

                        <span
                            className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 shadow-2xs"
                            title={
                                (mapData?.unmapped_customers ?? 0) > 0
                                    ? `${mapData?.unmapped_customers} customers without a valid 5-digit US ZIP`
                                    : undefined
                            }
                        >
                            <MapPin className="h-3 w-3 text-blue-600 shrink-0" />
                            <span className="text-muted-foreground">ZIPs</span>
                            <span className="font-bold tabular-nums">
                                {(mapData?.total_zip_codes ?? 0).toLocaleString()}
                            </span>
                        </span>

                        <button
                            type="button"
                            disabled={!topCluster}
                            onClick={() =>
                                topCluster &&
                                setFocusZipRequest((prev) => ({
                                    zip: topCluster.zip_code,
                                    seq: (prev?.seq ?? 0) + 1,
                                }))
                            }
                            title={
                                topCluster
                                    ? `Focus ${topCluster.zip_code}${topCluster.place ? ` (${topCluster.place})` : ""}`
                                    : undefined
                            }
                            className={`inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 shadow-2xs ${
                                topCluster
                                    ? "cursor-pointer hover:bg-muted/60 transition-colors"
                                    : "cursor-default opacity-70"
                            }`}
                        >
                            <Flame className="h-3 w-3 text-orange-600 shrink-0" />
                            <span className="text-muted-foreground">Top</span>
                            <span className="font-bold tabular-nums">
                                {topCluster
                                    ? `${topCluster.zip_code} (${topCluster.customer_count})`
                                    : "—"}
                            </span>
                        </button>

                        <span className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 shadow-2xs">
                            <TrendingUp className="h-3 w-3 text-primary shrink-0" />
                            <span className="text-muted-foreground">LTV</span>
                            <span className="font-bold tabular-nums text-emerald-600">
                                ${totalMappedLtv.toLocaleString()}
                            </span>
                        </span>
                    </div>
                )}

                <Tabs
                    value={viewTab}
                    onValueChange={(value) => setViewTab(value as ViewTab)}
                    className="shrink-0"
                >
                    <TabsList className="h-8">
                        <TabsTrigger value="list" className="h-7 px-2.5 text-xs">
                            <List className="h-3.5 w-3.5 mr-1.5" />
                            List
                        </TabsTrigger>
                        <TabsTrigger value="map" className="h-7 px-2.5 text-xs">
                            <MapIcon className="h-3.5 w-3.5 mr-1.5" />
                            Heatmap
                        </TabsTrigger>
                    </TabsList>
                </Tabs>
            </div>

            {viewTab === "list" && (
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <div className="relative flex-1 min-w-[200px] max-w-sm">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                            placeholder="Search by name, phone, email, city, or ZIP..."
                            className="h-9 pl-9"
                            value={search}
                            onChange={(e) => {
                                setSearch(e.target.value)
                                setPage(1)
                            }}
                        />
                    </div>

                    {renderFiltersPopover(false)}
                    {activeFilterChips}

                    <span className="text-sm text-muted-foreground">
                        {`${total} customer${total !== 1 ? "s" : ""}`}
                    </span>
                </div>
            )}

            {viewTab === "map" ? (
                <CustomersZipMap
                    data={mapData}
                    isLoading={isMapLoading}
                    error={mapError}
                    onFilterByZip={handleFilterByZip}
                    focusZipRequest={focusZipRequest}
                    selectedStoreIds={selectedStoreIds}
                    onSelectedStoreIdsChange={(ids) => {
                        setSelectedStoreIds(ids)
                        setPage(1)
                    }}
                    filtersSlot={
                        <>
                            {renderFiltersPopover(true)}
                            {activeFilterChips}
                        </>
                    }
                />
            ) : (
                <>
                    {/* Table */}
                    <Card>
                        <Table>
                            <TableHeader>
                                <TableRow className="bg-muted/50">
                                    <TableHead>Customer</TableHead>
                                    <TableHead>Phone</TableHead>
                                    <TableHead>Email</TableHead>
                                    <TableHead>Company</TableHead>
                                    <TableHead>Lifetime Value</TableHead>
                                    <TableHead>Since</TableHead>
                                    <TableHead className="text-right">Actions</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {isLoading ? (
                                    <TableLoading columns={7} rows={10} />
                                ) : customers.length === 0 ? (
                                    <TableEmpty
                                        icon={<Users className="h-8 w-8" />}
                                        title="No customers found"
                                        description={
                                            search || zipFilter
                                                ? "Try a different search or clear filters"
                                                : "Customers are created when leads are added"
                                        }
                                    />
                                ) : (
                                    customers.map((customer) => {
                                        const locationParts = [
                                            [customer.city, customer.state]
                                                .filter(Boolean)
                                                .join(", "),
                                            customer.postal_code,
                                        ].filter(Boolean)
                                        return (
                                            <TableRow
                                                key={customer.id}
                                                className="cursor-pointer hover:bg-muted/30"
                                                onClick={() =>
                                                    (window.location.href = `/customers/${customer.id}`)
                                                }
                                            >
                                                <TableCell>
                                                    <div className="flex items-center gap-2">
                                                        <UserAvatar
                                                            firstName={customer.first_name}
                                                            lastName={customer.last_name ?? undefined}
                                                            size="sm"
                                                        />
                                                        <div>
                                                            <p className="font-medium text-sm">
                                                                {getCustomerFullName(customer)}
                                                            </p>
                                                            {locationParts.length > 0 && (
                                                                <p className="text-xs text-muted-foreground">
                                                                    {locationParts.join(" · ")}
                                                                </p>
                                                            )}
                                                        </div>
                                                    </div>
                                                </TableCell>
                                                <TableCell>
                                                    {customer.phone ? (
                                                        <span className="flex items-center gap-1 text-sm">
                                                            <Phone className="h-3 w-3 text-muted-foreground" />
                                                            {customer.phone}
                                                        </span>
                                                    ) : (
                                                        <span className="text-muted-foreground">-</span>
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    {customer.email ? (
                                                        <span className="flex items-center gap-1 text-sm">
                                                            <Mail className="h-3 w-3 text-muted-foreground" />
                                                            {customer.email}
                                                        </span>
                                                    ) : (
                                                        <span className="text-muted-foreground">-</span>
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-sm">
                                                    {customer.company || "-"}
                                                </TableCell>
                                                <TableCell>
                                                    <span className="flex items-center gap-1 text-sm font-medium text-emerald-600">
                                                        <DollarSign className="h-3 w-3" />
                                                        {Number(
                                                            customer.lifetime_value || 0
                                                        ).toLocaleString()}
                                                    </span>
                                                </TableCell>
                                                <TableCell className="text-sm text-muted-foreground">
                                                    {formatDateInTimezone(
                                                        customer.created_at,
                                                        timezone,
                                                        { dateStyle: "medium" }
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-right">
                                                    <Link href={`/customers/${customer.id}`}>
                                                        <Button variant="ghost" size="sm">
                                                            View{" "}
                                                            <ArrowUpRight className="ml-1 h-3 w-3" />
                                                        </Button>
                                                    </Link>
                                                </TableCell>
                                            </TableRow>
                                        )
                                    })
                                )}
                            </TableBody>
                        </Table>
                    </Card>

                    {/* Pagination */}
                    {totalPages > 1 && (
                        <div className="flex justify-center gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={page <= 1}
                                onClick={() => setPage(page - 1)}
                            >
                                Previous
                            </Button>
                            <span className="text-sm text-muted-foreground flex items-center px-3">
                                Page {page} of {totalPages}
                            </span>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={page >= totalPages}
                                onClick={() => setPage(page + 1)}
                            >
                                Next
                            </Button>
                        </div>
                    )}
                </>
            )}
        </div>
    )
}

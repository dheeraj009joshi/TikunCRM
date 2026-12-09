"use client"

import * as React from "react"
import Link from "next/link"
import {
    Pencil,
    Loader2,
    AlertCircle,
    Save,
    Tag,
    MessageSquare,
    Zap,
    Search,
    Globe,
    BarChart3,
    TrendingUp,
    Users,
    CalendarCheck,
    DollarSign,
    Clock,
    ChevronRight,
    Eye,
    Sparkles,
    CheckCircle2,
    AlertTriangle,
} from "lucide-react"
import { formatDistanceToNow, subDays, startOfMonth, format } from "date-fns"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import { CampaignDisplayWithTargeting } from "@/components/campaigns/campaign-targeting-info"
import { metaDeliveryStatus } from "@/lib/meta-campaign-status"
import { useRole } from "@/hooks/use-role"
import { useToast } from "@/hooks/use-toast"
import {
    CampaignLanguage,
    DealershipCampaignMappingResponse,
    getDealershipCampaignMappings,
    updateCampaignMappingDisplayName,
    updateCampaignStatus,
    updateCampaignWhatsAppTemplate,
} from "@/services/sync-source-service"
import { whatsappService, WhatsAppTemplateItem } from "@/services/whatsapp-service"

const NO_WHATSAPP_TEMPLATE = "__none__"

type DateRangeKey = "all" | "7d" | "30d" | "this_month" | "90d"
type StatusFilterKey = "all" | "active" | "inactive"

function getDateParams(range: DateRangeKey): { date_from?: string; date_to?: string } {
    const now = new Date()
    if (range === "all") return {}
    if (range === "7d") {
        return { date_from: format(subDays(now, 7), "yyyy-MM-dd"), date_to: format(now, "yyyy-MM-dd") }
    }
    if (range === "30d") {
        return { date_from: format(subDays(now, 30), "yyyy-MM-dd"), date_to: format(now, "yyyy-MM-dd") }
    }
    if (range === "this_month") {
        return { date_from: format(startOfMonth(now), "yyyy-MM-dd"), date_to: format(now, "yyyy-MM-dd") }
    }
    return { date_from: format(subDays(now, 90), "yyyy-MM-dd"), date_to: format(now, "yyyy-MM-dd") }
}

function fmtMoney(val?: number | null, currency: string = "USD"): string {
    if (val === null || val === undefined || Number.isNaN(val)) return "—"
    try {
        return new Intl.NumberFormat("en-US", {
            style: "currency",
            currency,
            maximumFractionDigits: val >= 100 ? 0 : 2,
        }).format(val)
    } catch {
        return `$${val.toFixed(2)}`
    }
}

export default function CampaignMappingsPage() {
    const [mappings, setMappings] = React.useState<DealershipCampaignMappingResponse[]>([])
    const [templates, setTemplates] = React.useState<WhatsAppTemplateItem[]>([])
    const [isLoading, setIsLoading] = React.useState(true)
    const [isRefreshing, setIsRefreshing] = React.useState(false)
    const [isSaving, setIsSaving] = React.useState(false)
    const [togglingId, setTogglingId] = React.useState<string | null>(null)

    // Filters
    const [searchQuery, setSearchQuery] = React.useState("")
    const [statusFilter, setStatusFilter] = React.useState<StatusFilterKey>("all")
    const [languageFilter, setLanguageFilter] = React.useState<"all" | "es" | "en">("all")
    const [dateRange, setDateRange] = React.useState<DateRangeKey>("all")

    // Quick Edit dialog (Super Admin only)
    const [editDialogOpen, setEditDialogOpen] = React.useState(false)
    const [editingMapping, setEditingMapping] = React.useState<DealershipCampaignMappingResponse | null>(null)
    const [editDisplayName, setEditDisplayName] = React.useState("")
    const [editTargetingMessage, setEditTargetingMessage] = React.useState("")
    const [editLanguage, setEditLanguage] = React.useState<CampaignLanguage>("es")

    // WhatsApp template dialog (Super Admin only)
    const [whatsappDialogOpen, setWhatsappDialogOpen] = React.useState(false)
    const [selectedMapping, setSelectedMapping] = React.useState<DealershipCampaignMappingResponse | null>(null)
    const [selectedTemplateId, setSelectedTemplateId] = React.useState<string>("")
    const [autoSendEnabled, setAutoSendEnabled] = React.useState(false)
    const [isSavingWhatsApp, setIsSavingWhatsApp] = React.useState(false)
    const [templatesLoadError, setTemplatesLoadError] = React.useState<string | null>(null)

    const { isSuperAdmin, isDealershipAdmin, isDealershipOwner, isBdc } = useRole()
    const canView = isSuperAdmin || isDealershipAdmin || isDealershipOwner || isBdc
    const canEdit = isSuperAdmin || isBdc
    const { toast } = useToast()

    const loadMappings = React.useCallback(async (showSpinner = false) => {
        if (showSpinner) setIsRefreshing(true)
        try {
            const params = {
                include_inactive: true,
                ...getDateParams(dateRange),
            }
            const data = await getDealershipCampaignMappings(params)
            setMappings(data)
        } catch (error) {
            console.error("Failed to load campaigns:", error)
            toast({
                title: "Error",
                description: "Failed to load campaigns",
                variant: "destructive",
            })
        } finally {
            setIsLoading(false)
            setIsRefreshing(false)
        }
    }, [dateRange, toast])

    const loadTemplates = React.useCallback(async () => {
        if (!canEdit) return
        setTemplatesLoadError(null)
        try {
            const data = await whatsappService.listTemplates()
            setTemplates(data)
        } catch (error: unknown) {
            const msg =
                error && typeof error === "object" && "response" in error
                    ? String((error as { response?: { data?: { detail?: string } } }).response?.data?.detail)
                    : ""
            setTemplatesLoadError(msg || "Could not load templates from the server.")
            setTemplates([])
        }
    }, [canEdit])

    React.useEffect(() => {
        if (canView) {
            loadMappings(true)
            loadTemplates()
        } else {
            setIsLoading(false)
        }
    }, [loadMappings, loadTemplates, canView])

    const handleToggleStatus = async (mapping: DealershipCampaignMappingResponse, nextActive: boolean) => {
        if (!canEdit) return
        setTogglingId(mapping.id)
        try {
            const updated = await updateCampaignStatus(mapping.id, nextActive)
            setMappings((prev) => prev.map((m) => (m.id === mapping.id ? updated : m)))
            toast({
                title: nextActive ? "Campaign activated" : "Campaign paused (Inactive)",
                description: nextActive
                    ? `"${mapping.display_name}" is now active.`
                    : `"${mapping.display_name}" is now inactive. Late leads still stay attributed.`,
            })
        } catch (error: any) {
            toast({
                title: "Error",
                description: error.response?.data?.detail || "Could not update campaign status",
                variant: "destructive",
            })
        } finally {
            setTogglingId(null)
        }
    }

    const openEditDialog = (mapping: DealershipCampaignMappingResponse) => {
        if (!canEdit) return
        setEditingMapping(mapping)
        setEditDisplayName(mapping.display_name)
        setEditTargetingMessage(mapping.targeting_message ?? "")
        setEditLanguage(mapping.language === "en" ? "en" : "es")
        setEditDialogOpen(true)
    }

    const saveEdit = async () => {
        if (!canEdit || !editingMapping || !editDisplayName.trim()) return
        setIsSaving(true)
        try {
            await updateCampaignMappingDisplayName(
                editingMapping.id,
                editDisplayName.trim(),
                editTargetingMessage.trim() || null,
                editLanguage
            )
            toast({
                title: "Campaign updated",
                description: "Saved for new leads and recorded in change history.",
            })
            setEditDialogOpen(false)
            setEditingMapping(null)
            await loadMappings()
        } catch (error: any) {
            toast({
                title: "Error",
                description: error.response?.data?.detail || "Failed to update campaign",
                variant: "destructive",
            })
        } finally {
            setIsSaving(false)
        }
    }

    const openWhatsAppDialog = (mapping: DealershipCampaignMappingResponse) => {
        if (!canEdit) return
        setSelectedMapping(mapping)
        setSelectedTemplateId(mapping.whatsapp_template_id ?? NO_WHATSAPP_TEMPLATE)
        setAutoSendEnabled(Boolean(mapping.whatsapp_auto_send))
        setWhatsappDialogOpen(true)
    }

    const saveWhatsAppSettings = async () => {
        if (!canEdit || !selectedMapping) return
        setIsSavingWhatsApp(true)
        try {
            const templateId =
                selectedTemplateId && selectedTemplateId !== NO_WHATSAPP_TEMPLATE
                    ? selectedTemplateId
                    : null
            await updateCampaignWhatsAppTemplate(selectedMapping.id, {
                whatsapp_template_id: templateId,
                whatsapp_auto_send: autoSendEnabled,
            })
            toast({
                title: "WhatsApp settings saved",
                description: "Updated campaign follow-up template.",
            })
            setWhatsappDialogOpen(false)
            setSelectedMapping(null)
            await loadMappings()
        } catch (error: any) {
            toast({
                title: "Error",
                description: error.response?.data?.detail || "Failed to update WhatsApp settings",
                variant: "destructive",
            })
        } finally {
            setIsSavingWhatsApp(false)
        }
    }

    if (!canView) {
        return (
            <div className="flex h-[40vh] items-center justify-center">
                <div className="text-center">
                    <AlertCircle className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                    <h2 className="text-lg font-semibold">Access Denied</h2>
                    <p className="text-muted-foreground">
                        Only Store Managers, BDC agents, or Super Admins can view campaigns.
                    </p>
                </div>
            </div>
        )
    }

    if (isLoading) {
        return (
            <div className="flex h-[40vh] items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
        )
    }

    const activeCount = mappings.filter((m) => m.is_active).length
    const inactiveCount = mappings.length - activeCount
    const normalizedSearch = searchQuery.trim().toLowerCase()

    const filteredMappings = mappings.filter((mapping) => {
        if (statusFilter === "active" && !mapping.is_active) return false
        if (statusFilter === "inactive" && mapping.is_active) return false
        const lang = mapping.language === "en" ? "en" : "es"
        if (languageFilter !== "all" && lang !== languageFilter) return false
        if (!normalizedSearch) return true
        return (
            mapping.display_name.toLowerCase().includes(normalizedSearch) ||
            mapping.match_pattern.toLowerCase().includes(normalizedSearch) ||
            (mapping.targeting_message || "").toLowerCase().includes(normalizedSearch) ||
            (mapping.sync_source_name || "").toLowerCase().includes(normalizedSearch) ||
            (mapping.objective || "").toLowerCase().includes(normalizedSearch)
        )
    })

    // Aggregate KPI strip over filtered campaigns
    const totals = filteredMappings.reduce(
        (acc, m) => {
            const mt = m.metrics
            acc.leads += mt?.total_leads ?? m.leads_matched ?? 0
            acc.interested += mt?.interested ?? 0
            acc.apptSet += mt?.appt_set ?? 0
            acc.showed += mt?.showed_up ?? 0
            acc.converted += mt?.converted ?? 0
            acc.spend += mt?.total_spend ?? 0
            return acc
        },
        { leads: 0, interested: 0, apptSet: 0, showed: 0, converted: 0, spend: 0 }
    )
    const interestedPct = totals.leads > 0 ? ((totals.interested / totals.leads) * 100).toFixed(1) : "0.0"
    const showRatePct = totals.apptSet > 0 ? ((totals.showed / totals.apptSet) * 100).toFixed(1) : "0.0"
    const closePct = totals.leads > 0 ? ((totals.converted / totals.leads) * 100).toFixed(1) : "0.0"
    const blendedCpl = totals.spend > 0 && totals.leads > 0 ? totals.spend / totals.leads : null

    return (
        <div className="space-y-6 max-w-7xl">
            {/* Header */}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <div className="flex items-center gap-2.5 flex-wrap">
                        <h1 className="text-2xl font-bold tracking-tight">Campaigns</h1>
                        {!canEdit && (
                            <Badge variant="secondary" className="gap-1 text-xs font-normal">
                                <Eye className="h-3 w-3" />
                                View only
                            </Badge>
                        )}
                        {isRefreshing && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                    </div>
                    <p className="text-sm text-muted-foreground mt-1">
                        {canEdit
                            ? "Campaigns are auto-mapped from Google Sheets (defaults: Spanish · Carvamonos). Rename, toggle active/inactive, and open any campaign for funnel analytics and optional advanced settings."
                            : "Live campaign funnel performance, lead attribution, and targeting notes across your synced sheets."}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <Select value={dateRange} onValueChange={(v) => setDateRange(v as DateRangeKey)}>
                        <SelectTrigger className="w-[155px] h-9">
                            <SelectValue placeholder="Date range" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All time</SelectItem>
                            <SelectItem value="7d">Last 7 days</SelectItem>
                            <SelectItem value="30d">Last 30 days</SelectItem>
                            <SelectItem value="this_month">This month</SelectItem>
                            <SelectItem value="90d">Last 90 days</SelectItem>
                        </SelectContent>
                    </Select>
                    {isSuperAdmin && (
                        <Button variant="outline" size="sm" asChild>
                            <Link href="/settings/sync-sources">Sync Sources</Link>
                        </Button>
                    )}
                </div>
            </div>

            {/* KPI Summary Strip */}
            <div className="grid gap-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
                <Card>
                    <CardContent className="p-4">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Total Leads</span>
                            <Users className="h-3.5 w-3.5" />
                        </div>
                        <div className="text-2xl font-bold mt-1">{totals.leads.toLocaleString()}</div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                            {filteredMappings.length} campaign{filteredMappings.length === 1 ? "" : "s"}
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="p-4">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Interested</span>
                            <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                        </div>
                        <div className="text-2xl font-bold mt-1">{totals.interested.toLocaleString()}</div>
                        <div className="text-[11px] text-emerald-600 mt-0.5">{interestedPct}% of leads</div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="p-4">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Appts Set</span>
                            <CalendarCheck className="h-3.5 w-3.5 text-blue-600" />
                        </div>
                        <div className="text-2xl font-bold mt-1">{totals.apptSet.toLocaleString()}</div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                            {totals.leads > 0 ? ((totals.apptSet / totals.leads) * 100).toFixed(1) : "0.0"}% appt rate
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="p-4">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Showed Up</span>
                            <CheckCircle2 className="h-3.5 w-3.5 text-violet-600" />
                        </div>
                        <div className="text-2xl font-bold mt-1">{totals.showed.toLocaleString()}</div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">{showRatePct}% show rate</div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="p-4">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Sold</span>
                            <BarChart3 className="h-3.5 w-3.5 text-emerald-600" />
                        </div>
                        <div className="text-2xl font-bold mt-1">{totals.converted.toLocaleString()}</div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">{closePct}% close rate</div>
                    </CardContent>
                </Card>

                <Card>
                    <CardContent className="p-4">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Spend / CPL</span>
                            <DollarSign className="h-3.5 w-3.5 text-amber-600" />
                        </div>
                        <div className="text-2xl font-bold mt-1">
                            {totals.spend > 0 ? fmtMoney(totals.spend) : "—"}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                            CPL: {blendedCpl !== null ? fmtMoney(blendedCpl) : "—"}
                        </div>
                    </CardContent>
                </Card>
            </div>

            {/* Filter Toolbar */}
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="relative flex-1 max-w-md">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search by campaign name, sheet pattern, or targeting..."
                        className="pl-9"
                    />
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                    <div className="flex items-center rounded-md border p-0.5 bg-muted/30">
                        <Button
                            type="button"
                            size="sm"
                            variant={statusFilter === "all" ? "secondary" : "ghost"}
                            className="h-7 px-2.5 text-xs"
                            onClick={() => setStatusFilter("all")}
                        >
                            All ({mappings.length})
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant={statusFilter === "active" ? "secondary" : "ghost"}
                            className="h-7 px-2.5 text-xs"
                            onClick={() => setStatusFilter("active")}
                        >
                            Active ({activeCount})
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant={statusFilter === "inactive" ? "secondary" : "ghost"}
                            className="h-7 px-2.5 text-xs"
                            onClick={() => setStatusFilter("inactive")}
                        >
                            Inactive ({inactiveCount})
                        </Button>
                    </div>

                    <div className="flex items-center rounded-md border p-0.5 bg-muted/30">
                        <Button
                            type="button"
                            size="sm"
                            variant={languageFilter === "all" ? "secondary" : "ghost"}
                            className="h-7 px-2.5 text-xs"
                            onClick={() => setLanguageFilter("all")}
                        >
                            All Lang
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant={languageFilter === "es" ? "secondary" : "ghost"}
                            className="h-7 px-2.5 text-xs"
                            onClick={() => setLanguageFilter("es")}
                        >
                            ES
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant={languageFilter === "en" ? "secondary" : "ghost"}
                            className="h-7 px-2.5 text-xs"
                            onClick={() => setLanguageFilter("en")}
                        >
                            EN
                        </Button>
                    </div>
                </div>
            </div>

            {/* Campaigns Table */}
            <Card>
                <CardContent className="p-0">
                    {filteredMappings.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-16 text-center px-4">
                            <Tag className="h-10 w-10 text-muted-foreground/50 mb-3" />
                            <h3 className="font-medium text-base">No campaigns match these filters</h3>
                            <p className="text-sm text-muted-foreground mt-1 max-w-md">
                                Campaigns are created automatically whenever new campaign names appear in your connected Google Sheets.
                            </p>
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="min-w-[260px]">Campaign</TableHead>
                                        <TableHead className="w-[110px]">Status</TableHead>
                                        <TableHead className="w-[130px]">Last Lead</TableHead>
                                        <TableHead className="text-right">Leads</TableHead>
                                        <TableHead className="text-right">Interested</TableHead>
                                        <TableHead className="text-right">Appts / Show</TableHead>
                                        <TableHead className="text-right">Sold</TableHead>
                                        <TableHead className="text-right">Spend / CPL</TableHead>
                                        <TableHead className="text-right w-[170px]">Actions</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {filteredMappings.map((m) => {
                                        const mt = m.metrics
                                        const leads = mt?.total_leads ?? m.leads_matched ?? 0
                                        const interested = mt?.interested ?? 0
                                        const interestedRate = mt?.interested_pct ?? 0
                                        const apptSet = mt?.appt_set ?? 0
                                        const showed = mt?.showed_up ?? 0
                                        const converted = mt?.converted ?? 0
                                        const spend = mt?.total_spend ?? 0
                                        const cpl = mt?.cpl ?? null
                                        const lastLeadDate = mt?.last_lead_at ? new Date(mt.last_lead_at) : null
                                        const hoursSinceLastLead = lastLeadDate
                                            ? (Date.now() - lastLeadDate.getTime()) / (1000 * 60 * 60)
                                            : null
                                        const isQuietActive =
                                            m.is_active && hoursSinceLastLead !== null && hoursSinceLastLead >= 48

                                        return (
                                            <TableRow key={m.id} className={!m.is_active ? "opacity-70" : undefined}>
                                                <TableCell>
                                                    <div className="space-y-1">
                                                        <div className="flex items-center gap-1.5 flex-wrap">
                                                            <Link
                                                                href={`/settings/campaign-mappings/${m.id}`}
                                                                className="font-medium hover:underline text-sm"
                                                            >
                                                                <CampaignDisplayWithTargeting
                                                                    displayName={m.display_name}
                                                                    targetingMessage={m.targeting_message}
                                                                    nameClassName="font-medium"
                                                                />
                                                            </Link>
                                                            <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                                                                {m.language === "en" ? "EN" : "ES"}
                                                            </Badge>
                                                            {m.is_auto_mapped && (
                                                                <Badge
                                                                    variant="secondary"
                                                                    className="text-[10px] px-1.5 py-0 gap-0.5 bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20"
                                                                >
                                                                    <Sparkles className="h-2.5 w-2.5" />
                                                                    Auto
                                                                </Badge>
                                                            )}
                                                            {m.whatsapp_auto_send && m.whatsapp_template && (
                                                                <Badge
                                                                    variant="secondary"
                                                                    className="text-[10px] px-1.5 py-0 gap-0.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                                                >
                                                                    <Zap className="h-2.5 w-2.5" />
                                                                    WA
                                                                </Badge>
                                                            )}
                                                        </div>
                                                        <div className="text-[11px] text-muted-foreground flex items-center gap-2 flex-wrap">
                                                            <span className="font-mono truncate max-w-[240px]" title={m.match_pattern}>
                                                                {m.match_pattern}
                                                            </span>
                                                            <span>·</span>
                                                            <span>{m.dealership_name || "Carvamonos"}</span>
                                                            {m.sync_source_name && (
                                                                <>
                                                                    <span>·</span>
                                                                    <span>{m.sync_source_name}</span>
                                                                </>
                                                            )}
                                                        </div>
                                                    </div>
                                                </TableCell>

                                                <TableCell>
                                                    {(() => {
                                                        const delivery = metaDeliveryStatus(m)
                                                        if (delivery.fromMeta || !canEdit) {
                                                            return (
                                                                <div className="flex flex-col gap-0.5">
                                                                    <Badge
                                                                        variant={delivery.active ? "default" : "secondary"}
                                                                        className="w-fit text-xs"
                                                                    >
                                                                        {delivery.label}
                                                                    </Badge>
                                                                    {delivery.fromMeta && (
                                                                        <span className="text-[10px] text-muted-foreground">From Meta</span>
                                                                    )}
                                                                </div>
                                                            )
                                                        }
                                                        return (
                                                            <div className="flex items-center gap-2">
                                                                <Switch
                                                                    checked={m.is_active}
                                                                    disabled={togglingId === m.id}
                                                                    onCheckedChange={(checked) => handleToggleStatus(m, checked)}
                                                                    aria-label={`Toggle ${m.display_name} active`}
                                                                />
                                                                <span className="text-xs text-muted-foreground">
                                                                    {m.is_active ? "Active" : "Inactive"}
                                                                </span>
                                                            </div>
                                                        )
                                                    })()}
                                                </TableCell>

                                                <TableCell>
                                                    {lastLeadDate ? (
                                                        <div className="flex items-center gap-1 text-xs">
                                                            {isQuietActive ? (
                                                                <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                                                            ) : (
                                                                <Clock className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                                            )}
                                                            <span className={isQuietActive ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}>
                                                                {formatDistanceToNow(lastLeadDate, { addSuffix: true })}
                                                            </span>
                                                        </div>
                                                    ) : (
                                                        <span className="text-xs text-muted-foreground">No leads yet</span>
                                                    )}
                                                </TableCell>

                                                <TableCell className="text-right font-semibold tabular-nums">
                                                    {leads.toLocaleString()}
                                                </TableCell>

                                                <TableCell className="text-right tabular-nums">
                                                    <div className="font-medium">{interested}</div>
                                                    <div className="text-[11px] text-muted-foreground">{interestedRate}%</div>
                                                </TableCell>

                                                <TableCell className="text-right tabular-nums">
                                                    <div className="font-medium">
                                                        {apptSet} / {showed}
                                                    </div>
                                                    <div className="text-[11px] text-muted-foreground">
                                                        {apptSet > 0 ? `${mt?.show_rate_pct ?? 0}% show` : "—"}
                                                    </div>
                                                </TableCell>

                                                <TableCell className="text-right tabular-nums">
                                                    <div className="font-medium text-emerald-600 dark:text-emerald-400">
                                                        {converted}
                                                    </div>
                                                    <div className="text-[11px] text-muted-foreground">
                                                        {leads > 0 ? `${mt?.converted_pct ?? 0}%` : "—"}
                                                    </div>
                                                </TableCell>

                                                <TableCell className="text-right tabular-nums">
                                                    <div className="font-medium">
                                                        {spend > 0 ? (
                                                            <>
                                                                {fmtMoney(spend, m.currency)}
                                                                {mt?.spend_estimated && (
                                                                    <span className="ml-1 text-[10px] font-normal text-muted-foreground">est.</span>
                                                                )}
                                                            </>
                                                        ) : "—"}
                                                    </div>
                                                    <div className="text-[11px] text-muted-foreground">
                                                        {cpl !== null ? `${fmtMoney(cpl, m.currency)}/lead` : "—"}
                                                    </div>
                                                    {(mt?.daily_budget ?? m.budget_amount) != null && (
                                                        <div className="text-[10px] text-muted-foreground/80">
                                                            {fmtMoney((mt?.daily_budget ?? m.budget_amount) as number, m.currency)}/day
                                                        </div>
                                                    )}
                                                </TableCell>

                                                <TableCell className="text-right">
                                                    <div className="flex items-center justify-end gap-1">
                                                        {canEdit && (
                                                            <>
                                                                <Button
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    className="h-8 w-8"
                                                                    title="Quick edit name, language & targeting"
                                                                    onClick={() => openEditDialog(m)}
                                                                >
                                                                    <Pencil className="h-3.5 w-3.5" />
                                                                </Button>
                                                                <Button
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    className="h-8 w-8"
                                                                    title="WhatsApp follow-up template"
                                                                    onClick={() => openWhatsAppDialog(m)}
                                                                >
                                                                    <MessageSquare className="h-3.5 w-3.5" />
                                                                </Button>
                                                            </>
                                                        )}
                                                        <Button variant="outline" size="sm" className="h-8 gap-1" asChild>
                                                            <Link href={`/settings/campaign-mappings/${m.id}`}>
                                                                {canEdit ? "Manage" : "Analytics"}
                                                                <ChevronRight className="h-3.5 w-3.5" />
                                                            </Link>
                                                        </Button>
                                                    </div>
                                                </TableCell>
                                            </TableRow>
                                        )
                                    })}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* Quick Edit Dialog (Super Admin only) */}
            <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Edit Campaign Info</DialogTitle>
                        <DialogDescription>
                            Rename the display label, change lead language, or add targeting notes. The raw sheet key stays locked so future rows keep matching.
                        </DialogDescription>
                    </DialogHeader>
                    {editingMapping && (
                        <div className="space-y-4 py-2">
                            <div className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                                Sheet match key: <code className="font-mono text-foreground">{editingMapping.match_pattern}</code>
                            </div>

                            <div className="space-y-1.5">
                                <Label htmlFor="edit-display-name">Display Name</Label>
                                <Input
                                    id="edit-display-name"
                                    value={editDisplayName}
                                    onChange={(e) => setEditDisplayName(e.target.value)}
                                    placeholder="e.g. Spanish SUV — Atlanta"
                                />
                            </div>

                            <div className="space-y-1.5">
                                <Label>Lead Language</Label>
                                <Select value={editLanguage} onValueChange={(v) => setEditLanguage(v as CampaignLanguage)}>
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="es">
                                            <span className="flex items-center gap-2">
                                                <Globe className="h-3.5 w-3.5" /> Spanish (ES — Default)
                                            </span>
                                        </SelectItem>
                                        <SelectItem value="en">
                                            <span className="flex items-center gap-2">
                                                <Globe className="h-3.5 w-3.5" /> English (EN)
                                            </span>
                                        </SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>

                            <div className="space-y-1.5">
                                <Label htmlFor="edit-targeting">Targeting / Audience Notes</Label>
                                <Textarea
                                    id="edit-targeting"
                                    rows={3}
                                    value={editTargetingMessage}
                                    onChange={(e) => setEditTargetingMessage(e.target.value)}
                                    placeholder="Shown on hover on lead detail pages to help BDC agents understand the ad offer..."
                                />
                            </div>
                        </div>
                    )}
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setEditDialogOpen(false)}>
                            Cancel
                        </Button>
                        <Button onClick={saveEdit} disabled={isSaving || !editDisplayName.trim()}>
                            {isSaving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
                            Save Changes
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* WhatsApp Template Dialog (Super Admin only) */}
            <Dialog open={whatsappDialogOpen} onOpenChange={setWhatsappDialogOpen}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>WhatsApp Follow-up Template</DialogTitle>
                        <DialogDescription>
                            Choose an approved template for leads arriving in &ldquo;{selectedMapping?.display_name}&rdquo;.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                        {templatesLoadError && (
                            <p className="text-xs text-destructive">{templatesLoadError}</p>
                        )}
                        <div className="space-y-1.5">
                            <Label>Template</Label>
                            <Select value={selectedTemplateId || NO_WHATSAPP_TEMPLATE} onValueChange={setSelectedTemplateId}>
                                <SelectTrigger>
                                    <SelectValue placeholder="No template" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value={NO_WHATSAPP_TEMPLATE}>No template</SelectItem>
                                    {templates.map((t) => (
                                        <SelectItem key={t.id} value={t.id}>
                                            {t.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="flex items-center justify-between rounded-lg border p-3">
                            <div className="space-y-0.5">
                                <Label>Auto-send on new lead</Label>
                                <p className="text-xs text-muted-foreground">
                                    Automatically send this template when a new lead syncs in.
                                </p>
                            </div>
                            <Switch
                                checked={autoSendEnabled}
                                onCheckedChange={setAutoSendEnabled}
                                disabled={!selectedTemplateId || selectedTemplateId === NO_WHATSAPP_TEMPLATE}
                            />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setWhatsappDialogOpen(false)}>
                            Cancel
                        </Button>
                        <Button onClick={saveWhatsAppSettings} disabled={isSavingWhatsApp}>
                            {isSavingWhatsApp ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
                            Save
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
}

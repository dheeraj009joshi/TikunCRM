"use client"

import * as React from "react"
import Link from "next/link"
import { useParams } from "next/navigation"
import {
    ArrowLeft,
    Loader2,
    AlertCircle,
    Save,
    Eye,
    Users,
    TrendingUp,
    CalendarCheck,
    CheckCircle2,
    BarChart3,
    DollarSign,
    Plus,
    Trash2,
    Pin,
    PinOff,
    History,
    StickyNote,
    Settings2,
    Search,
    Star,
    ExternalLink,
    Calendar,
    Globe,
    Target,
    FileText,
} from "lucide-react"
import { format, subDays, startOfMonth, formatDistanceToNow } from "date-fns"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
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
} from "@/components/ui/table"
import { useRole } from "@/hooks/use-role"
import { useToast } from "@/hooks/use-toast"
import {
    BudgetType,
    CampaignChangeLogItem,
    CampaignDetailAnalytics,
    CampaignLanguage,
    CampaignNoteItem,
    CampaignSpendEntry,
    ChangeCategory,
    DealershipCampaignMappingResponse,
    createCampaignChangeLog,
    createCampaignNote,
    createCampaignSpend,
    deleteCampaignNote,
    deleteCampaignSpend,
    getCampaignAnalytics,
    getCampaignMapping,
    listCampaignChangeLogs,
    listCampaignNotes,
    listCampaignSpend,
    updateCampaignAdvancedSettings,
    updateCampaignChangeLog,
    updateCampaignNote,
    updateCampaignStatus,
} from "@/services/sync-source-service"

type DateRangeKey = "all" | "7d" | "30d" | "this_month" | "90d"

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

function toDateInputValue(iso?: string | null): string {
    if (!iso) return ""
    return iso.slice(0, 10)
}

export default function CampaignDetailPage() {
    const params = useParams<{ id: string }>()
    const campaignId = params?.id

    const { isSuperAdmin, isDealershipAdmin, isDealershipOwner, isBdc } = useRole()
    const canView = isSuperAdmin || isDealershipAdmin || isDealershipOwner || isBdc
    const canEdit = isSuperAdmin
    const { toast } = useToast()

    const [campaign, setCampaign] = React.useState<DealershipCampaignMappingResponse | null>(null)
    const [analytics, setAnalytics] = React.useState<CampaignDetailAnalytics | null>(null)
    const [spendEntries, setSpendEntries] = React.useState<CampaignSpendEntry[]>([])
    const [changeLogs, setChangeLogs] = React.useState<CampaignChangeLogItem[]>([])
    const [notes, setNotes] = React.useState<CampaignNoteItem[]>([])

    const [isLoading, setIsLoading] = React.useState(true)
    const [activeTab, setActiveTab] = React.useState("overview")
    const [dateRange, setDateRange] = React.useState<DateRangeKey>("all")
    const [leadStageFilter, setLeadStageFilter] = React.useState("all")
    const [leadSearch, setLeadSearch] = React.useState("")
    const [togglingStatus, setTogglingStatus] = React.useState(false)

    // Spend form (Super Admin)
    const [spendDate, setSpendDate] = React.useState(format(new Date(), "yyyy-MM-dd"))
    const [spendAmount, setSpendAmount] = React.useState("")
    const [spendImpressions, setSpendImpressions] = React.useState("")
    const [spendClicks, setSpendClicks] = React.useState("")
    const [spendNotes, setSpendNotes] = React.useState("")
    const [savingSpend, setSavingSpend] = React.useState(false)

    // Manual Change Log form (Super Admin)
    const [changeCategory, setChangeCategory] = React.useState<ChangeCategory>("budget")
    const [changeSummary, setChangeSummary] = React.useState("")
    const [changePrev, setChangePrev] = React.useState("")
    const [changeNext, setChangeNext] = React.useState("")
    const [changeReason, setChangeReason] = React.useState("")
    const [changeReviewDate, setChangeReviewDate] = React.useState("")
    const [savingChange, setSavingChange] = React.useState(false)

    // Outcome edit state per log id
    const [editingOutcomeId, setEditingOutcomeId] = React.useState<string | null>(null)
    const [outcomeDraft, setOutcomeDraft] = React.useState("")

    // Note form (Super Admin)
    const [noteContent, setNoteContent] = React.useState("")
    const [notePinned, setNotePinned] = React.useState(false)
    const [savingNote, setSavingNote] = React.useState(false)

    // Advanced Settings form (Super Admin)
    const [advForm, setAdvForm] = React.useState({
        display_name: "",
        language: "es" as CampaignLanguage,
        started_at: "",
        ended_at: "",
        objective: "",
        owner_name: "",
        currency: "USD",
        budget_type: "daily" as BudgetType,
        budget_amount: "",
        planned_total_budget: "",
        target_locations: "",
        targeting_message: "",
        offer_details: "",
        landing_page_url: "",
        ad_headline: "",
        ad_primary_text: "",
        form_details: "",
        change_reason: "",
    })
    const [savingAdv, setSavingAdv] = React.useState(false)

    const hydrateAdvForm = React.useCallback((c: DealershipCampaignMappingResponse) => {
        setAdvForm({
            display_name: c.display_name || "",
            language: c.language === "en" ? "en" : "es",
            started_at: toDateInputValue(c.started_at),
            ended_at: toDateInputValue(c.ended_at),
            objective: c.objective || "",
            owner_name: c.owner_name || "",
            currency: c.currency || "USD",
            budget_type: (c.budget_type as BudgetType) || "daily",
            budget_amount: c.budget_amount != null ? String(c.budget_amount) : "",
            planned_total_budget: c.planned_total_budget != null ? String(c.planned_total_budget) : "",
            target_locations: c.target_locations || "",
            targeting_message: c.targeting_message || "",
            offer_details: c.offer_details || "",
            landing_page_url: c.landing_page_url || "",
            ad_headline: c.ad_headline || "",
            ad_primary_text: c.ad_primary_text || "",
            form_details: c.form_details || "",
            change_reason: "",
        })
    }, [])

    const loadAll = React.useCallback(async () => {
        if (!campaignId || !canView) {
            setIsLoading(false)
            return
        }
        try {
            const dp = getDateParams(dateRange)
            const [cData, aData, sData, chData, nData] = await Promise.all([
                getCampaignMapping(campaignId, dp),
                getCampaignAnalytics(campaignId, {
                    ...dp,
                    stage_filter: leadStageFilter !== "all" ? leadStageFilter : undefined,
                    search: leadSearch.trim() || undefined,
                    limit: 100,
                }),
                listCampaignSpend(campaignId),
                listCampaignChangeLogs(campaignId),
                listCampaignNotes(campaignId),
            ])
            setCampaign(cData)
            hydrateAdvForm(cData)
            setAnalytics(aData)
            setSpendEntries(sData)
            setChangeLogs(chData)
            setNotes(nData)
        } catch (error) {
            console.error("Failed to load campaign detail:", error)
            toast({
                title: "Error",
                description: "Failed to load campaign analytics",
                variant: "destructive",
            })
        } finally {
            setIsLoading(false)
        }
    }, [campaignId, canView, dateRange, leadStageFilter, leadSearch, hydrateAdvForm, toast])

    React.useEffect(() => {
        loadAll()
    }, [loadAll])

    const handleToggleActive = async (nextActive: boolean) => {
        if (!canEdit || !campaign) return
        setTogglingStatus(true)
        try {
            const updated = await updateCampaignStatus(campaign.id, nextActive)
            setCampaign(updated)
            const logs = await listCampaignChangeLogs(campaign.id)
            setChangeLogs(logs)
            toast({
                title: nextActive ? "Campaign Active" : "Campaign Inactive",
            })
        } catch (err: any) {
            toast({
                title: "Error",
                description: err.response?.data?.detail || "Could not update status",
                variant: "destructive",
            })
        } finally {
            setTogglingStatus(false)
        }
    }

    const handleSaveAdvanced = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!canEdit || !campaign) return
        setSavingAdv(true)
        try {
            const updated = await updateCampaignAdvancedSettings(campaign.id, {
                display_name: advForm.display_name.trim() || campaign.display_name,
                language: advForm.language,
                started_at: advForm.started_at ? `${advForm.started_at}T00:00:00Z` : null,
                ended_at: advForm.ended_at ? `${advForm.ended_at}T23:59:59Z` : null,
                objective: advForm.objective.trim() || null,
                owner_name: advForm.owner_name.trim() || null,
                currency: advForm.currency.trim() || "USD",
                budget_type: advForm.budget_amount ? advForm.budget_type : null,
                budget_amount: advForm.budget_amount ? Number(advForm.budget_amount) : null,
                planned_total_budget: advForm.planned_total_budget ? Number(advForm.planned_total_budget) : null,
                target_locations: advForm.target_locations.trim() || null,
                targeting_message: advForm.targeting_message.trim() || null,
                offer_details: advForm.offer_details.trim() || null,
                landing_page_url: advForm.landing_page_url.trim() || null,
                ad_headline: advForm.ad_headline.trim() || null,
                ad_primary_text: advForm.ad_primary_text.trim() || null,
                form_details: advForm.form_details.trim() || null,
                change_reason: advForm.change_reason.trim() || null,
            })
            setCampaign(updated)
            hydrateAdvForm(updated)
            const logs = await listCampaignChangeLogs(campaign.id)
            setChangeLogs(logs)
            toast({
                title: "Campaign settings saved",
                description: "All changes were logged to Change History.",
            })
        } catch (err: any) {
            toast({
                title: "Error",
                description: err.response?.data?.detail || "Could not save settings",
                variant: "destructive",
            })
        } finally {
            setSavingAdv(false)
        }
    }

    const handleAddSpend = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!canEdit || !campaign || !spendAmount) return
        setSavingSpend(true)
        try {
            await createCampaignSpend(campaign.id, {
                spend_date: spendDate,
                amount: Number(spendAmount),
                currency: campaign.currency || "USD",
                impressions: spendImpressions ? Number(spendImpressions) : null,
                clicks: spendClicks ? Number(spendClicks) : null,
                notes: spendNotes.trim() || null,
            })
            setSpendAmount("")
            setSpendImpressions("")
            setSpendClicks("")
            setSpendNotes("")
            toast({ title: "Spend entry logged" })
            await loadAll()
        } catch (err: any) {
            toast({
                title: "Error",
                description: err.response?.data?.detail || "Could not log spend",
                variant: "destructive",
            })
        } finally {
            setSavingSpend(false)
        }
    }

    const handleDeleteSpend = async (entryId: string) => {
        if (!canEdit || !campaign) return
        try {
            await deleteCampaignSpend(campaign.id, entryId)
            toast({ title: "Spend entry removed" })
            await loadAll()
        } catch (err: any) {
            toast({
                title: "Error",
                description: err.response?.data?.detail || "Could not remove spend entry",
                variant: "destructive",
            })
        }
    }

    const handleAddChangeLog = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!canEdit || !campaign || !changeSummary.trim()) return
        setSavingChange(true)
        try {
            await createCampaignChangeLog(campaign.id, {
                category: changeCategory,
                summary: changeSummary.trim(),
                previous_value: changePrev.trim() || null,
                new_value: changeNext.trim() || null,
                reason: changeReason.trim() || null,
                review_date: changeReviewDate || null,
            })
            setChangeSummary("")
            setChangePrev("")
            setChangeNext("")
            setChangeReason("")
            setChangeReviewDate("")
            const logs = await listCampaignChangeLogs(campaign.id)
            setChangeLogs(logs)
            toast({ title: "Change logged" })
        } catch (err: any) {
            toast({
                title: "Error",
                description: err.response?.data?.detail || "Could not log change",
                variant: "destructive",
            })
        } finally {
            setSavingChange(false)
        }
    }

    const handleSaveOutcome = async (logId: string) => {
        if (!canEdit || !campaign) return
        try {
            const updated = await updateCampaignChangeLog(campaign.id, logId, {
                actual_outcome: outcomeDraft.trim() || null,
            })
            setChangeLogs((prev) => prev.map((l) => (l.id === logId ? updated : l)))
            setEditingOutcomeId(null)
            setOutcomeDraft("")
            toast({ title: "Outcome saved" })
        } catch (err: any) {
            toast({
                title: "Error",
                description: err.response?.data?.detail || "Could not save outcome",
                variant: "destructive",
            })
        }
    }

    const handleAddNote = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!canEdit || !campaign || !noteContent.trim()) return
        setSavingNote(true)
        try {
            const created = await createCampaignNote(campaign.id, noteContent.trim(), notePinned)
            setNotes((prev) => [created, ...prev])
            setNoteContent("")
            setNotePinned(false)
            toast({ title: "Note added" })
        } catch (err: any) {
            toast({
                title: "Error",
                description: err.response?.data?.detail || "Could not add note",
                variant: "destructive",
            })
        } finally {
            setSavingNote(false)
        }
    }

    const handleTogglePin = async (note: CampaignNoteItem) => {
        if (!canEdit || !campaign) return
        try {
            await updateCampaignNote(campaign.id, note.id, { is_pinned: !note.is_pinned })
            const fresh = await listCampaignNotes(campaign.id)
            setNotes(fresh)
        } catch (err: any) {
            toast({
                title: "Error",
                description: err.response?.data?.detail || "Could not update note",
                variant: "destructive",
            })
        }
    }

    const handleDeleteNote = async (noteId: string) => {
        if (!canEdit || !campaign) return
        try {
            await deleteCampaignNote(campaign.id, noteId)
            setNotes((prev) => prev.filter((n) => n.id !== noteId))
        } catch (err: any) {
            toast({
                title: "Error",
                description: err.response?.data?.detail || "Could not delete note",
                variant: "destructive",
            })
        }
    }

    if (!canView) {
        return (
            <div className="flex h-[40vh] items-center justify-center">
                <div className="text-center">
                    <AlertCircle className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                    <h2 className="text-lg font-semibold">Access Denied</h2>
                </div>
            </div>
        )
    }

    if (isLoading || !campaign) {
        return (
            <div className="flex h-[40vh] items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
        )
    }

    const summary = analytics?.summary || campaign.metrics
    const currency = campaign.currency || "USD"
    const plannedTotal = campaign.planned_total_budget
    const totalSpend = summary?.total_spend ?? 0
    const remainingBudget =
        plannedTotal != null ? Math.max(0, plannedTotal - totalSpend) : null
    const maxDailyLeads = Math.max(
        1,
        ...(analytics?.daily_trend || []).map((d) => d.leads)
    )

    const jumpToLeads = (stage: string) => {
        setLeadStageFilter(stage)
        setActiveTab("leads")
    }

    return (
        <div className="space-y-6 max-w-7xl">
            {/* Top Navigation & Header */}
            <div className="space-y-3">
                <Button variant="ghost" size="sm" className="-ml-2 h-8 text-muted-foreground" asChild>
                    <Link href="/settings/campaign-mappings">
                        <ArrowLeft className="h-4 w-4 mr-1" />
                        Back to Campaigns
                    </Link>
                </Button>

                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="space-y-1.5">
                        <div className="flex items-center gap-2.5 flex-wrap">
                            <h1 className="text-2xl font-bold tracking-tight">{campaign.display_name}</h1>
                            <Badge variant="outline">{campaign.language === "en" ? "English (EN)" : "Spanish (ES)"}</Badge>
                            {!canEdit && (
                                <Badge variant="secondary" className="gap-1 font-normal">
                                    <Eye className="h-3 w-3" /> View only
                                </Badge>
                            )}
                        </div>
                        <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                            <span>
                                Sheet key: <code className="font-mono text-foreground">{campaign.match_pattern}</code>
                            </span>
                            <span>·</span>
                            <span>{campaign.dealership_name || "Carvamonos"}</span>
                            <span>·</span>
                            <span className="flex items-center gap-1">
                                <Calendar className="h-3.5 w-3.5" />
                                Started {campaign.started_at ? format(new Date(campaign.started_at), "MMM d, yyyy") : "—"}
                                {campaign.ended_at ? ` → ${format(new Date(campaign.ended_at), "MMM d, yyyy")}` : " · Ongoing"}
                            </span>
                            {campaign.objective && (
                                <>
                                    <span>·</span>
                                    <span>{campaign.objective}</span>
                                </>
                            )}
                        </div>
                    </div>

                    <div className="flex items-center gap-3 flex-wrap">
                        <Select value={dateRange} onValueChange={(v) => setDateRange(v as DateRangeKey)}>
                            <SelectTrigger className="w-[145px] h-9">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All time</SelectItem>
                                <SelectItem value="7d">Last 7 days</SelectItem>
                                <SelectItem value="30d">Last 30 days</SelectItem>
                                <SelectItem value="this_month">This month</SelectItem>
                                <SelectItem value="90d">Last 90 days</SelectItem>
                            </SelectContent>
                        </Select>

                        {canEdit ? (
                            <div className="flex items-center gap-2 rounded-md border px-3 py-1.5 bg-background">
                                <Switch
                                    checked={campaign.is_active}
                                    disabled={togglingStatus}
                                    onCheckedChange={handleToggleActive}
                                />
                                <span className="text-sm font-medium">
                                    {campaign.is_active ? "Active" : "Inactive"}
                                </span>
                            </div>
                        ) : (
                            <Badge variant={campaign.is_active ? "default" : "secondary"}>
                                {campaign.is_active ? "Active" : "Inactive"}
                            </Badge>
                        )}
                    </div>
                </div>
            </div>

            {/* Interactive Funnel Strip */}
            <div className="grid gap-2.5 grid-cols-2 sm:grid-cols-4 lg:grid-cols-8">
                {[
                    {
                        label: "Total Leads",
                        value: summary?.total_leads ?? 0,
                        sub: "100%",
                        clickStage: "all",
                    },
                    {
                        label: "Worked",
                        value: summary?.worked ?? 0,
                        sub: `${summary?.worked_pct ?? 0}%`,
                    },
                    {
                        label: "Interested",
                        value: summary?.interested ?? 0,
                        sub: `${summary?.interested_pct ?? 0}%`,
                        clickStage: "interested",
                        accent: "text-emerald-600 dark:text-emerald-400",
                    },
                    {
                        label: "Stips",
                        value: summary?.stips ?? 0,
                        sub: `${summary?.stips_pct ?? 0}%`,
                    },
                    {
                        label: "Partner Sent",
                        value: summary?.partner_sent ?? 0,
                        sub: summary?.total_leads
                            ? `${((summary.partner_sent / summary.total_leads) * 100).toFixed(1)}%`
                            : "0%",
                    },
                    {
                        label: "Appt Set",
                        value: summary?.appt_set ?? 0,
                        sub: `${summary?.appt_set_pct ?? 0}%`,
                    },
                    {
                        label: "Showed Up",
                        value: summary?.showed_up ?? 0,
                        sub: `${summary?.show_rate_pct ?? 0}% show`,
                    },
                    {
                        label: "Sold",
                        value: summary?.converted ?? 0,
                        sub: `${summary?.converted_pct ?? 0}% close`,
                        clickStage: "converted",
                        accent: "text-emerald-600 dark:text-emerald-400",
                    },
                ].map((card) => (
                    <Card
                        key={card.label}
                        className={card.clickStage ? "cursor-pointer hover:border-primary/50 transition-colors" : undefined}
                        onClick={card.clickStage ? () => jumpToLeads(card.clickStage!) : undefined}
                    >
                        <CardContent className="p-3">
                            <div className="text-[11px] text-muted-foreground truncate">{card.label}</div>
                            <div className={`text-xl font-bold mt-0.5 tabular-nums ${card.accent || ""}`}>
                                {card.value.toLocaleString()}
                            </div>
                            <div className="text-[11px] text-muted-foreground">{card.sub}</div>
                        </CardContent>
                    </Card>
                ))}
            </div>

            {/* 4 Focused Tabs */}
            <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
                <TabsList className="grid w-full grid-cols-4 max-w-2xl">
                    <TabsTrigger value="overview" className="gap-1.5">
                        <BarChart3 className="h-3.5 w-3.5" />
                        Overview & Spend
                    </TabsTrigger>
                    <TabsTrigger value="leads" className="gap-1.5">
                        <Users className="h-3.5 w-3.5" />
                        Leads ({analytics?.leads_total ?? 0})
                    </TabsTrigger>
                    <TabsTrigger value="history" className="gap-1.5">
                        <History className="h-3.5 w-3.5" />
                        Changes & Notes
                    </TabsTrigger>
                    <TabsTrigger value="settings" className="gap-1.5">
                        <Settings2 className="h-3.5 w-3.5" />
                        Advanced Info
                    </TabsTrigger>
                </TabsList>

                {/* TAB 1: OVERVIEW & SPEND */}
                <TabsContent value="overview" className="space-y-4">
                    {/* Budget & Cost Row */}
                    <div className="grid gap-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
                        <Card>
                            <CardContent className="p-4">
                                <div className="text-xs text-muted-foreground">Configured Budget</div>
                                <div className="text-lg font-semibold mt-1">
                                    {campaign.budget_amount != null
                                        ? `${fmtMoney(campaign.budget_amount, currency)}${campaign.budget_type === "daily" ? "/day" : ""}`
                                        : "—"}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                    {campaign.budget_type ? `${campaign.budget_type} budget` : "Not set"}
                                </div>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardContent className="p-4">
                                <div className="text-xs text-muted-foreground">Actual Spend</div>
                                <div className="text-lg font-semibold mt-1">
                                    {totalSpend > 0 ? fmtMoney(totalSpend, currency) : "—"}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                    {spendEntries.length} logged entr{spendEntries.length === 1 ? "y" : "ies"}
                                </div>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardContent className="p-4">
                                <div className="text-xs text-muted-foreground">Remaining Planned</div>
                                <div className="text-lg font-semibold mt-1">
                                    {remainingBudget != null ? fmtMoney(remainingBudget, currency) : "—"}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                    Planned: {plannedTotal != null ? fmtMoney(plannedTotal, currency) : "—"}
                                </div>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardContent className="p-4">
                                <div className="text-xs text-muted-foreground">Cost / Lead (CPL)</div>
                                <div className="text-lg font-semibold mt-1">
                                    {fmtMoney(summary?.cpl, currency)}
                                </div>
                                <div className="text-[11px] text-muted-foreground">Spend / total leads</div>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardContent className="p-4">
                                <div className="text-xs text-muted-foreground">Cost / Appt</div>
                                <div className="text-lg font-semibold mt-1">
                                    {fmtMoney(summary?.cost_per_appt, currency)}
                                </div>
                                <div className="text-[11px] text-muted-foreground">Spend / appts set</div>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardContent className="p-4">
                                <div className="text-xs text-muted-foreground">Cost / Sale</div>
                                <div className="text-lg font-semibold mt-1">
                                    {fmtMoney(summary?.cost_per_sale, currency)}
                                </div>
                                <div className="text-[11px] text-muted-foreground">Spend / sold leads</div>
                            </CardContent>
                        </Card>
                    </div>

                    <div className="grid gap-4 lg:grid-cols-2">
                        {/* Pipeline Stage Breakdown */}
                        <Card>
                            <CardHeader className="pb-3">
                                <CardTitle className="text-base">Pipeline Stage Breakdown</CardTitle>
                                <CardDescription>Where leads from this campaign sit right now</CardDescription>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                {(analytics?.stage_breakdown || []).length === 0 ? (
                                    <p className="text-sm text-muted-foreground py-4 text-center">No leads in selected period.</p>
                                ) : (
                                    analytics!.stage_breakdown.map((st) => (
                                        <div key={st.stage_id} className="space-y-1">
                                            <div className="flex items-center justify-between text-xs">
                                                <button
                                                    type="button"
                                                    onClick={() => jumpToLeads(st.stage_name)}
                                                    className="font-medium hover:underline flex items-center gap-2"
                                                >
                                                    <span
                                                        className="inline-block h-2.5 w-2.5 rounded-full"
                                                        style={{ backgroundColor: st.color || "#64748b" }}
                                                    />
                                                    {st.display_name}
                                                </button>
                                                <span className="text-muted-foreground tabular-nums">
                                                    {st.count} ({st.pct}%)
                                                </span>
                                            </div>
                                            <div className="h-2 rounded-full bg-muted overflow-hidden">
                                                <div
                                                    className="h-full rounded-full transition-all"
                                                    style={{
                                                        width: `${Math.min(100, st.pct)}%`,
                                                        backgroundColor: st.color || "#3b82f6",
                                                    }}
                                                />
                                            </div>
                                        </div>
                                    ))
                                )}
                            </CardContent>
                        </Card>

                        {/* Daily Leads & Spend Trend */}
                        <Card>
                            <CardHeader className="pb-3">
                                <CardTitle className="text-base">Daily Trend (Recent 14 Days)</CardTitle>
                                <CardDescription>Daily leads received, interested, and spend</CardDescription>
                            </CardHeader>
                            <CardContent>
                                {(analytics?.daily_trend || []).length === 0 ? (
                                    <p className="text-sm text-muted-foreground py-4 text-center">No daily activity yet.</p>
                                ) : (
                                    <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1">
                                        {analytics!.daily_trend.slice(-14).reverse().map((day) => (
                                            <div key={day.date} className="grid grid-cols-[88px_1fr_95px] items-center gap-3 text-xs">
                                                <span className="font-mono text-muted-foreground">{day.date}</span>
                                                <div className="h-2.5 rounded-full bg-muted overflow-hidden">
                                                    <div
                                                        className="h-full rounded-full bg-primary"
                                                        style={{ width: `${Math.max(4, (day.leads / maxDailyLeads) * 100)}%` }}
                                                    />
                                                </div>
                                                <div className="text-right tabular-nums">
                                                    <span className="font-medium">{day.leads}</span>
                                                    <span className="text-muted-foreground"> leads</span>
                                                    {day.spend > 0 && (
                                                        <span className="text-amber-600 ml-1">· {fmtMoney(day.spend, currency)}</span>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </div>

                    {/* Spend Entries Log */}
                    <Card>
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base flex items-center gap-2">
                                <DollarSign className="h-4 w-4" />
                                Ad Spend Log
                            </CardTitle>
                            <CardDescription>
                                Optional dated spend entries so CPL and Cost per Sale calculate automatically.
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            {canEdit && (
                                <form onSubmit={handleAddSpend} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end rounded-lg border p-3 bg-muted/20">
                                    <div className="space-y-1">
                                        <Label className="text-xs">Date</Label>
                                        <Input type="date" value={spendDate} onChange={(e) => setSpendDate(e.target.value)} required />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Amount ({currency})</Label>
                                        <Input
                                            type="number"
                                            step="0.01"
                                            min="0"
                                            placeholder="150.00"
                                            value={spendAmount}
                                            onChange={(e) => setSpendAmount(e.target.value)}
                                            required
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Impressions (opt)</Label>
                                        <Input
                                            type="number"
                                            min="0"
                                            placeholder="—"
                                            value={spendImpressions}
                                            onChange={(e) => setSpendImpressions(e.target.value)}
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Clicks (opt)</Label>
                                        <Input
                                            type="number"
                                            min="0"
                                            placeholder="—"
                                            value={spendClicks}
                                            onChange={(e) => setSpendClicks(e.target.value)}
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Notes (opt)</Label>
                                        <Input
                                            placeholder="Weekly Meta spend"
                                            value={spendNotes}
                                            onChange={(e) => setSpendNotes(e.target.value)}
                                        />
                                    </div>
                                    <Button type="submit" disabled={savingSpend || !spendAmount}>
                                        {savingSpend ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4 mr-1" />}
                                        Log Spend
                                    </Button>
                                </form>
                            )}

                            {spendEntries.length === 0 ? (
                                <p className="text-sm text-muted-foreground text-center py-4">
                                    No spend logged yet. CPL and Cost per Sale appear once spend is recorded.
                                </p>
                            ) : (
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Date</TableHead>
                                            <TableHead className="text-right">Amount</TableHead>
                                            <TableHead className="text-right">Impressions</TableHead>
                                            <TableHead className="text-right">Clicks</TableHead>
                                            <TableHead>Notes</TableHead>
                                            <TableHead>Logged By</TableHead>
                                            {canEdit && <TableHead className="w-[50px]" />}
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {spendEntries.map((entry) => (
                                            <TableRow key={entry.id}>
                                                <TableCell className="font-mono text-xs">{entry.spend_date}</TableCell>
                                                <TableCell className="text-right font-medium tabular-nums">
                                                    {fmtMoney(entry.amount, entry.currency)}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                                                    {entry.impressions != null ? entry.impressions.toLocaleString() : "—"}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                                                    {entry.clicks != null ? entry.clicks.toLocaleString() : "—"}
                                                </TableCell>
                                                <TableCell className="text-xs text-muted-foreground">{entry.notes || "—"}</TableCell>
                                                <TableCell className="text-xs text-muted-foreground">{entry.created_by_name || "—"}</TableCell>
                                                {canEdit && (
                                                    <TableCell>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="h-7 w-7 text-destructive"
                                                            onClick={() => handleDeleteSpend(entry.id)}
                                                        >
                                                            <Trash2 className="h-3.5 w-3.5" />
                                                        </Button>
                                                    </TableCell>
                                                )}
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            )}
                        </CardContent>
                    </Card>
                </TabsContent>

                {/* TAB 2: LEADS */}
                <TabsContent value="leads" className="space-y-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="relative flex-1 max-w-sm">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                            <Input
                                value={leadSearch}
                                onChange={(e) => setLeadSearch(e.target.value)}
                                placeholder="Search name, phone, email, ZIP..."
                                className="pl-9"
                            />
                        </div>
                        <Select value={leadStageFilter} onValueChange={setLeadStageFilter}>
                            <SelectTrigger className="w-[180px]">
                                <SelectValue placeholder="Filter stage" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All stages</SelectItem>
                                <SelectItem value="interested">Interested / Engaged</SelectItem>
                                <SelectItem value="converted">Converted / Sold</SelectItem>
                                {(analytics?.stage_breakdown || []).map((st) => (
                                    <SelectItem key={st.stage_id} value={st.stage_name}>
                                        {st.display_name} ({st.count})
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    <Card>
                        <CardContent className="p-0">
                            {(analytics?.leads || []).length === 0 ? (
                                <p className="text-sm text-muted-foreground text-center py-12">
                                    No leads match this filter.
                                </p>
                            ) : (
                                <div className="overflow-x-auto">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>Customer</TableHead>
                                                <TableHead>Phone</TableHead>
                                                <TableHead>ZIP</TableHead>
                                                <TableHead>Stage</TableHead>
                                                <TableHead>Agent</TableHead>
                                                <TableHead>Appointment</TableHead>
                                                <TableHead>Received</TableHead>
                                                <TableHead className="w-[60px]" />
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {analytics!.leads.map((lead) => (
                                                <TableRow key={lead.id}>
                                                    <TableCell>
                                                        <div className="flex items-center gap-1.5">
                                                            <Link
                                                                href={`/leads/${lead.id}`}
                                                                className="font-medium hover:underline text-sm"
                                                            >
                                                                {lead.customer_name}
                                                            </Link>
                                                            {lead.is_multi_campaign && (
                                                                <span title="Appeared in multiple campaigns">
                                                                    <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />
                                                                </span>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                    <TableCell className="text-xs font-mono">{lead.phone || "—"}</TableCell>
                                                    <TableCell className="text-xs">{lead.postal_code || "—"}</TableCell>
                                                    <TableCell>
                                                        <Badge
                                                            variant="outline"
                                                            className="text-xs"
                                                            style={
                                                                lead.stage_color
                                                                    ? { borderColor: lead.stage_color, color: lead.stage_color }
                                                                    : undefined
                                                            }
                                                        >
                                                            {lead.stage_display_name}
                                                        </Badge>
                                                    </TableCell>
                                                    <TableCell className="text-xs text-muted-foreground">
                                                        {lead.assigned_to_name || "Unassigned"}
                                                    </TableCell>
                                                    <TableCell className="text-xs capitalize text-muted-foreground">
                                                        {lead.appointment_status ? lead.appointment_status.replace("_", " ") : "—"}
                                                    </TableCell>
                                                    <TableCell className="text-xs text-muted-foreground">
                                                        {lead.created_at
                                                            ? formatDistanceToNow(new Date(lead.created_at), { addSuffix: true })
                                                            : "—"}
                                                    </TableCell>
                                                    <TableCell>
                                                        <Button variant="ghost" size="icon" className="h-7 w-7" asChild>
                                                            <Link href={`/leads/${lead.id}`}>
                                                                <ExternalLink className="h-3.5 w-3.5" />
                                                            </Link>
                                                        </Button>
                                                    </TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </TabsContent>

                {/* TAB 3: CHANGE HISTORY & NOTES */}
                <TabsContent value="history" className="grid gap-4 lg:grid-cols-2">
                    {/* Change History */}
                    <Card>
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base flex items-center gap-2">
                                <History className="h-4 w-4" />
                                Change History
                            </CardTitle>
                            <CardDescription>
                                CRM edits are logged automatically. Super Admin can also log changes made in Ads Manager.
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            {canEdit && (
                                <form onSubmit={handleAddChangeLog} className="space-y-2.5 rounded-lg border p-3 bg-muted/20">
                                    <div className="grid gap-2 sm:grid-cols-2">
                                        <Select value={changeCategory} onValueChange={(v) => setChangeCategory(v as ChangeCategory)}>
                                            <SelectTrigger className="h-8 text-xs">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="budget">Budget</SelectItem>
                                                <SelectItem value="audience">Audience / Location</SelectItem>
                                                <SelectItem value="ad_copy">Ad Copy / Creative</SelectItem>
                                                <SelectItem value="status">Status</SelectItem>
                                                <SelectItem value="schedule">Schedule</SelectItem>
                                                <SelectItem value="other">Other</SelectItem>
                                            </SelectContent>
                                        </Select>
                                        <Input
                                            type="date"
                                            className="h-8 text-xs"
                                            value={changeReviewDate}
                                            onChange={(e) => setChangeReviewDate(e.target.value)}
                                            title="Optional review date"
                                        />
                                    </div>
                                    <Input
                                        className="h-8 text-xs"
                                        placeholder="What changed? e.g. Daily budget increased $50 → $75"
                                        value={changeSummary}
                                        onChange={(e) => setChangeSummary(e.target.value)}
                                        required
                                    />
                                    <div className="grid gap-2 sm:grid-cols-2">
                                        <Input
                                            className="h-8 text-xs"
                                            placeholder="Previous value (opt)"
                                            value={changePrev}
                                            onChange={(e) => setChangePrev(e.target.value)}
                                        />
                                        <Input
                                            className="h-8 text-xs"
                                            placeholder="New value (opt)"
                                            value={changeNext}
                                            onChange={(e) => setChangeNext(e.target.value)}
                                        />
                                    </div>
                                    <Textarea
                                        rows={2}
                                        className="text-xs"
                                        placeholder="Reason / hypothesis (opt)"
                                        value={changeReason}
                                        onChange={(e) => setChangeReason(e.target.value)}
                                    />
                                    <Button type="submit" size="sm" disabled={savingChange || !changeSummary.trim()}>
                                        {savingChange ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Plus className="h-3.5 w-3.5 mr-1" />}
                                        Log Change
                                    </Button>
                                </form>
                            )}

                            {changeLogs.length === 0 ? (
                                <p className="text-sm text-muted-foreground text-center py-6">
                                    No changes recorded yet.
                                </p>
                            ) : (
                                <div className="space-y-3">
                                    {changeLogs.map((log) => (
                                        <div key={log.id} className="rounded-lg border p-3 space-y-1.5">
                                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                                <div className="flex items-center gap-1.5">
                                                    <Badge variant="outline" className="text-[10px] capitalize">
                                                        {log.category.replace("_", " ")}
                                                    </Badge>
                                                    {log.is_manual && (
                                                        <Badge variant="secondary" className="text-[10px]">
                                                            Manual
                                                        </Badge>
                                                    )}
                                                </div>
                                                <span className="text-[11px] text-muted-foreground">
                                                    {format(new Date(log.effective_at), "MMM d, yyyy · h:mm a")}
                                                </span>
                                            </div>
                                            <div className="text-sm font-medium">{log.summary}</div>
                                            {(log.previous_value || log.new_value) && (
                                                <div className="text-xs text-muted-foreground">
                                                    {log.previous_value && <span className="line-through mr-1.5">{log.previous_value}</span>}
                                                    {log.new_value && <span className="text-foreground font-medium">→ {log.new_value}</span>}
                                                </div>
                                            )}
                                            {log.reason && (
                                                <div className="text-xs text-muted-foreground">
                                                    <span className="font-medium text-foreground">Reason:</span> {log.reason}
                                                </div>
                                            )}
                                            {log.actual_outcome && (
                                                <div className="text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 rounded px-2 py-1">
                                                    <span className="font-medium">Outcome:</span> {log.actual_outcome}
                                                </div>
                                            )}
                                            <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1">
                                                <span>{log.created_by_name || "System"}</span>
                                                {canEdit && editingOutcomeId !== log.id && (
                                                    <button
                                                        type="button"
                                                        className="text-primary hover:underline"
                                                        onClick={() => {
                                                            setEditingOutcomeId(log.id)
                                                            setOutcomeDraft(log.actual_outcome || "")
                                                        }}
                                                    >
                                                        {log.actual_outcome ? "Edit outcome" : "Add outcome"}
                                                    </button>
                                                )}
                                            </div>
                                            {canEdit && editingOutcomeId === log.id && (
                                                <div className="flex gap-2 pt-1">
                                                    <Input
                                                        className="h-8 text-xs"
                                                        value={outcomeDraft}
                                                        onChange={(e) => setOutcomeDraft(e.target.value)}
                                                        placeholder="What happened after this change?"
                                                    />
                                                    <Button size="sm" className="h-8" onClick={() => handleSaveOutcome(log.id)}>
                                                        Save
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        className="h-8"
                                                        onClick={() => setEditingOutcomeId(null)}
                                                    >
                                                        Cancel
                                                    </Button>
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </CardContent>
                    </Card>

                    {/* Campaign Notes */}
                    <Card>
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base flex items-center gap-2">
                                <StickyNote className="h-4 w-4" />
                                Campaign Notes
                            </CardTitle>
                            <CardDescription>
                                Observations, BDC feedback, and next actions (separate from structured change logs).
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            {canEdit && (
                                <form onSubmit={handleAddNote} className="space-y-2.5 rounded-lg border p-3 bg-muted/20">
                                    <Textarea
                                        rows={3}
                                        className="text-sm"
                                        placeholder="Add a note about lead quality, dealership feedback, or next actions..."
                                        value={noteContent}
                                        onChange={(e) => setNoteContent(e.target.value)}
                                        required
                                    />
                                    <div className="flex items-center justify-between">
                                        <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                                            <Switch checked={notePinned} onCheckedChange={setNotePinned} />
                                            Pin to top
                                        </label>
                                        <Button type="submit" size="sm" disabled={savingNote || !noteContent.trim()}>
                                            {savingNote ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Plus className="h-3.5 w-3.5 mr-1" />}
                                            Add Note
                                        </Button>
                                    </div>
                                </form>
                            )}

                            {notes.length === 0 ? (
                                <p className="text-sm text-muted-foreground text-center py-6">No notes yet.</p>
                            ) : (
                                <div className="space-y-2.5">
                                    {notes.map((n) => (
                                        <div
                                            key={n.id}
                                            className={`rounded-lg border p-3 space-y-1.5 ${
                                                n.is_pinned ? "border-amber-500/40 bg-amber-500/5" : ""
                                            }`}
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <p className="text-sm whitespace-pre-wrap">{n.content}</p>
                                                {canEdit && (
                                                    <div className="flex items-center gap-0.5 shrink-0">
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="h-7 w-7"
                                                            title={n.is_pinned ? "Unpin" : "Pin"}
                                                            onClick={() => handleTogglePin(n)}
                                                        >
                                                            {n.is_pinned ? (
                                                                <PinOff className="h-3.5 w-3.5 text-amber-600" />
                                                            ) : (
                                                                <Pin className="h-3.5 w-3.5" />
                                                            )}
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="h-7 w-7 text-destructive"
                                                            onClick={() => handleDeleteNote(n.id)}
                                                        >
                                                            <Trash2 className="h-3.5 w-3.5" />
                                                        </Button>
                                                    </div>
                                                )}
                                            </div>
                                            <div className="text-[11px] text-muted-foreground flex items-center gap-2">
                                                <span>{n.created_by_name || "Admin"}</span>
                                                <span>·</span>
                                                <span>{formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}</span>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </TabsContent>

                {/* TAB 4: OPTIONAL ADVANCED CAMPAIGN SETTINGS */}
                <TabsContent value="settings">
                    <form onSubmit={handleSaveAdvanced} className="space-y-4">
                        <div className="grid gap-4 lg:grid-cols-2">
                            {/* Identity & Schedule */}
                            <Card>
                                <CardHeader className="pb-3">
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <Calendar className="h-4 w-4" />
                                        Identity & Schedule (Optional)
                                    </CardTitle>
                                    <CardDescription>
                                        Track when this campaign started, its objective, and who owns it.
                                    </CardDescription>
                                </CardHeader>
                                <CardContent className="space-y-3">
                                    <div className="space-y-1">
                                        <Label className="text-xs">Display Name</Label>
                                        <Input
                                            disabled={!canEdit}
                                            value={advForm.display_name}
                                            onChange={(e) => setAdvForm((p) => ({ ...p, display_name: e.target.value }))}
                                        />
                                    </div>
                                    <div className="grid gap-3 sm:grid-cols-2">
                                        <div className="space-y-1">
                                            <Label className="text-xs">Lead Language</Label>
                                            <Select
                                                disabled={!canEdit}
                                                value={advForm.language}
                                                onValueChange={(v) => setAdvForm((p) => ({ ...p, language: v as CampaignLanguage }))}
                                            >
                                                <SelectTrigger>
                                                    <SelectValue />
                                                </SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="es">Spanish (ES)</SelectItem>
                                                    <SelectItem value="en">English (EN)</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-1">
                                            <Label className="text-xs">Campaign Owner</Label>
                                            <Input
                                                disabled={!canEdit}
                                                placeholder="Media buyer / owner"
                                                value={advForm.owner_name}
                                                onChange={(e) => setAdvForm((p) => ({ ...p, owner_name: e.target.value }))}
                                            />
                                        </div>
                                    </div>
                                    <div className="grid gap-3 sm:grid-cols-2">
                                        <div className="space-y-1">
                                            <Label className="text-xs">Start Date</Label>
                                            <Input
                                                type="date"
                                                disabled={!canEdit}
                                                value={advForm.started_at}
                                                onChange={(e) => setAdvForm((p) => ({ ...p, started_at: e.target.value }))}
                                            />
                                        </div>
                                        <div className="space-y-1">
                                            <Label className="text-xs">End Date (blank = ongoing)</Label>
                                            <Input
                                                type="date"
                                                disabled={!canEdit}
                                                value={advForm.ended_at}
                                                onChange={(e) => setAdvForm((p) => ({ ...p, ended_at: e.target.value }))}
                                            />
                                        </div>
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Objective</Label>
                                        <Input
                                            disabled={!canEdit}
                                            placeholder="e.g. Spanish SUV Lead Gen, Subprime Financing"
                                            value={advForm.objective}
                                            onChange={(e) => setAdvForm((p) => ({ ...p, objective: e.target.value }))}
                                        />
                                    </div>
                                </CardContent>
                            </Card>

                            {/* Budget & Spend Config */}
                            <Card>
                                <CardHeader className="pb-3">
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <DollarSign className="h-4 w-4" />
                                        Budget Configuration (Optional)
                                    </CardTitle>
                                    <CardDescription>
                                        Keep planned budget separate from actual spend entries logged on the Overview tab.
                                    </CardDescription>
                                </CardHeader>
                                <CardContent className="space-y-3">
                                    <div className="grid gap-3 sm:grid-cols-2">
                                        <div className="space-y-1">
                                            <Label className="text-xs">Budget Type</Label>
                                            <Select
                                                disabled={!canEdit}
                                                value={advForm.budget_type}
                                                onValueChange={(v) => setAdvForm((p) => ({ ...p, budget_type: v as BudgetType }))}
                                            >
                                                <SelectTrigger>
                                                    <SelectValue />
                                                </SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="daily">Daily</SelectItem>
                                                    <SelectItem value="lifetime">Lifetime</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-1">
                                            <Label className="text-xs">Currency</Label>
                                            <Input
                                                disabled={!canEdit}
                                                value={advForm.currency}
                                                onChange={(e) => setAdvForm((p) => ({ ...p, currency: e.target.value.toUpperCase() }))}
                                            />
                                        </div>
                                    </div>
                                    <div className="grid gap-3 sm:grid-cols-2">
                                        <div className="space-y-1">
                                            <Label className="text-xs">Budget Amount</Label>
                                            <Input
                                                type="number"
                                                step="0.01"
                                                min="0"
                                                disabled={!canEdit}
                                                placeholder="e.g. 75.00"
                                                value={advForm.budget_amount}
                                                onChange={(e) => setAdvForm((p) => ({ ...p, budget_amount: e.target.value }))}
                                            />
                                        </div>
                                        <div className="space-y-1">
                                            <Label className="text-xs">Planned Total Budget</Label>
                                            <Input
                                                type="number"
                                                step="0.01"
                                                min="0"
                                                disabled={!canEdit}
                                                placeholder="e.g. 2000.00"
                                                value={advForm.planned_total_budget}
                                                onChange={(e) => setAdvForm((p) => ({ ...p, planned_total_budget: e.target.value }))}
                                            />
                                        </div>
                                    </div>
                                </CardContent>
                            </Card>

                            {/* Audience & Offer */}
                            <Card>
                                <CardHeader className="pb-3">
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <Target className="h-4 w-4" />
                                        Audience & Offer (Optional)
                                    </CardTitle>
                                    <CardDescription>
                                        Helps BDC agents understand who saw the ad and what was promised.
                                    </CardDescription>
                                </CardHeader>
                                <CardContent className="space-y-3">
                                    <div className="space-y-1">
                                        <Label className="text-xs">Target Locations / ZIPs / Radius</Label>
                                        <Input
                                            disabled={!canEdit}
                                            placeholder="e.g. Atlanta + 25mi, 30340, 30093"
                                            value={advForm.target_locations}
                                            onChange={(e) => setAdvForm((p) => ({ ...p, target_locations: e.target.value }))}
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Targeting Notes (shown on lead hover)</Label>
                                        <Textarea
                                            rows={2}
                                            disabled={!canEdit}
                                            value={advForm.targeting_message}
                                            onChange={(e) => setAdvForm((p) => ({ ...p, targeting_message: e.target.value }))}
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Vehicle / Offer Promoted</Label>
                                        <Textarea
                                            rows={2}
                                            disabled={!canEdit}
                                            placeholder="e.g. Low down payment SUVs, ITIN accepted"
                                            value={advForm.offer_details}
                                            onChange={(e) => setAdvForm((p) => ({ ...p, offer_details: e.target.value }))}
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Landing Page / Destination URL</Label>
                                        <Input
                                            disabled={!canEdit}
                                            placeholder="https://carvamonos.com/..."
                                            value={advForm.landing_page_url}
                                            onChange={(e) => setAdvForm((p) => ({ ...p, landing_page_url: e.target.value }))}
                                        />
                                    </div>
                                </CardContent>
                            </Card>

                            {/* Ad Copy & Form Details */}
                            <Card>
                                <CardHeader className="pb-3">
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <FileText className="h-4 w-4" />
                                        Ad Copy & Instant Form (Optional)
                                    </CardTitle>
                                    <CardDescription>
                                        Reference copy shown to customers on Facebook/Instagram and the form questions.
                                    </CardDescription>
                                </CardHeader>
                                <CardContent className="space-y-3">
                                    <div className="space-y-1">
                                        <Label className="text-xs">Ad Headline</Label>
                                        <Input
                                            disabled={!canEdit}
                                            placeholder="Headline shown under the creative"
                                            value={advForm.ad_headline}
                                            onChange={(e) => setAdvForm((p) => ({ ...p, ad_headline: e.target.value }))}
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Ad Primary Text</Label>
                                        <Textarea
                                            rows={3}
                                            disabled={!canEdit}
                                            placeholder="Main ad copy shown on Facebook/Instagram..."
                                            value={advForm.ad_primary_text}
                                            onChange={(e) => setAdvForm((p) => ({ ...p, ad_primary_text: e.target.value }))}
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-xs">Instant Form Intro / Questions / Consent</Label>
                                        <Textarea
                                            rows={3}
                                            disabled={!canEdit}
                                            placeholder="Summary of form intro, custom questions, and SMS consent wording..."
                                            value={advForm.form_details}
                                            onChange={(e) => setAdvForm((p) => ({ ...p, form_details: e.target.value }))}
                                        />
                                    </div>
                                </CardContent>
                            </Card>
                        </div>

                        {canEdit && (
                            <Card>
                                <CardContent className="p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                    <Input
                                        className="max-w-md"
                                        placeholder="Optional reason for this update (logged to Change History)..."
                                        value={advForm.change_reason}
                                        onChange={(e) => setAdvForm((p) => ({ ...p, change_reason: e.target.value }))}
                                    />
                                    <Button type="submit" disabled={savingAdv}>
                                        {savingAdv ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
                                        Save Advanced Settings
                                    </Button>
                                </CardContent>
                            </Card>
                        )}
                    </form>
                </TabsContent>
            </Tabs>
        </div>
    )
}

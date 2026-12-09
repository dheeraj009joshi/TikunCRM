"use client"

import * as React from "react"
import Link from "next/link"
import { useLeadDetailDialog } from "@/components/leads/lead-detail-dialog"
import { useParams } from "next/navigation"
import {
    AlertCircle,
    ArrowRight,
    Calendar,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Clock,
    DollarSign,
    ExternalLink,
    Info,
    Layers,
    Loader2,
    MessageSquare,
    Pin,
    PinOff,
    Plus,
    Search,
    SlidersHorizontal,
    Star,
    Trash2,
    Upload,
    User as UserIcon,
    Video,
    X,
} from "lucide-react"
import { format, formatDistanceToNow, parseISO, startOfMonth, subDays } from "date-fns"
import {
    Bar,
    BarChart,
    CartesianGrid,
    Cell,
    LabelList,
    ReferenceLine,
    ResponsiveContainer,
    Tooltip as RechartsTooltip,
    XAxis,
    YAxis,
} from "recharts"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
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
import apiClient from "@/lib/api-client"
import { metaDeliveryStatus } from "@/lib/meta-campaign-status"
import { cn } from "@/lib/utils"
import {
    CampaignChangeComparison,
    CampaignChangeLogItem,
    CampaignDetailAnalytics,
    CampaignLanguage,
    CampaignNoteItem,
    CampaignPublicationItem,
    CampaignSpendEntry,
    ChangeCategory,
    DealershipCampaignMappingResponse,
    addChangeToPublication,
    createCampaignChangeLog,
    createCampaignNote,
    createCampaignPublication,
    createCampaignSpend,
    deleteCampaignChangeLog,
    deleteCampaignNote,
    deleteCampaignPublication,
    deleteCampaignSpend,
    getCampaignAnalytics,
    getCampaignMapping,
    listCampaignChangeLogs,
    listCampaignNotes,
    listCampaignPublications,
    listCampaignSpend,
    updateCampaignAdvancedSettings,
    updateCampaignChangeLog,
    updateCampaignNote,
    uploadCampaignChangeVideo,
} from "@/services/sync-source-service"

type DateRangeKey = "7d" | "30d" | "this_month" | "90d" | "all"
type TabKey = "overview" | "leads" | "analysis" | "changes" | "notes" | "settings"

interface DealershipOption {
    id: string
    name: string
}

function getDateParams(range: DateRangeKey): { date_from?: string; date_to?: string } {
    const now = new Date()
    if (range === "all") return {}
    if (range === "7d") {
        return { date_from: format(subDays(now, 6), "yyyy-MM-dd"), date_to: format(now, "yyyy-MM-dd") }
    }
    if (range === "30d") {
        return { date_from: format(subDays(now, 29), "yyyy-MM-dd"), date_to: format(now, "yyyy-MM-dd") }
    }
    if (range === "this_month") {
        return { date_from: format(startOfMonth(now), "yyyy-MM-dd"), date_to: format(now, "yyyy-MM-dd") }
    }
    return { date_from: format(subDays(now, 89), "yyyy-MM-dd"), date_to: format(now, "yyyy-MM-dd") }
}

function getDateRangeLabel(range: DateRangeKey): string {
    const now = new Date()
    if (range === "all") return "All time"
    if (range === "7d") {
        const s = subDays(now, 6)
        return s.getMonth() === now.getMonth()
            ? `${format(s, "MMM d")} – ${format(now, "d")}`
            : `${format(s, "MMM d")} – ${format(now, "MMM d")}`
    }
    if (range === "30d") return "Last 30 days"
    if (range === "this_month") return `This month (${format(now, "MMM")})`
    return "Last 90 days"
}

function fmtMoney(val?: number | null, currency: string = "USD"): string {
    if (val === null || val === undefined || Number.isNaN(val)) return "—"
    try {
        const isWhole = Math.abs(val - Math.round(val)) < 0.005
        return new Intl.NumberFormat("en-US", {
            style: "currency",
            currency,
            minimumFractionDigits: isWhole ? 0 : 2,
            maximumFractionDigits: isWhole ? 0 : 2,
        }).format(val)
    } catch {
        return `$${val.toFixed(2)}`
    }
}

function fmtShortDate(iso?: string | null): string {
    if (!iso) return ""
    try {
        return format(parseISO(iso), "MMM d")
    } catch {
        return iso.slice(0, 10)
    }
}

function toDateInputValue(iso?: string | null): string {
    if (!iso) return ""
    return iso.slice(0, 10)
}

function ChangeCategoryIcon({ category }: { category: string }) {
    switch (category) {
        case "budget":
            return <Calendar className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
        case "audience":
        case "ad_copy":
        case "language":
            return <MessageSquare className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
        case "status":
            return <SlidersHorizontal className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
        default:
            return <Calendar className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
    }
}

export default function CampaignDetailPage() {
    const params = useParams<{ id: string }>()
    const campaignId = params?.id
    const { openLead } = useLeadDetailDialog()

    const { isSuperAdmin, isDealershipAdmin, isDealershipOwner, isBdc } = useRole()
    const canView = isSuperAdmin || isDealershipAdmin || isDealershipOwner || isBdc
    const canEdit = isSuperAdmin || isBdc
    const { toast } = useToast()

    const [campaign, setCampaign] = React.useState<DealershipCampaignMappingResponse | null>(null)
    const [analytics, setAnalytics] = React.useState<CampaignDetailAnalytics | null>(null)
    const [spendEntries, setSpendEntries] = React.useState<CampaignSpendEntry[]>([])
    const [publications, setPublications] = React.useState<CampaignPublicationItem[]>([])
    const [expandedPubIds, setExpandedPubIds] = React.useState<Record<string, boolean>>({})
    const [changeLogs, setChangeLogs] = React.useState<CampaignChangeLogItem[]>([])
    const [notes, setNotes] = React.useState<CampaignNoteItem[]>([])

    // Add Publication modal (with multiple changes inside)
    interface DraftPubChange {
        key: string
        category: ChangeCategory
        summary: string
        previous_value: string
        new_value: string
        reason: string
        video_url: string
        videoFile: File | null
    }
    const makeEmptyPubChange = (): DraftPubChange => ({
        key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        category: "offer",
        summary: "",
        previous_value: "",
        new_value: "",
        reason: "",
        video_url: "",
        videoFile: null,
    })
    const [pubModalOpen, setPubModalOpen] = React.useState(false)
    const [pubTitle, setPubTitle] = React.useState("")
    const [pubDate, setPubDate] = React.useState(format(new Date(), "yyyy-MM-dd"))
    const [pubNotes, setPubNotes] = React.useState("")
    const [pubChanges, setPubChanges] = React.useState<DraftPubChange[]>([makeEmptyPubChange()])
    const [pubSaving, setPubSaving] = React.useState(false)
    const [addToPubTarget, setAddToPubTarget] = React.useState<CampaignPublicationItem | null>(null)
    const [dealerships, setDealerships] = React.useState<DealershipOption[]>([])

    const [isLoading, setIsLoading] = React.useState(true)
    const [activeTab, setActiveTab] = React.useState<TabKey>("overview")
    const [dateRange, setDateRange] = React.useState<DateRangeKey>("30d")
    const [leadStageFilter, setLeadStageFilter] = React.useState("all")
    const [leadSearch, setLeadSearch] = React.useState("")

    // Journal UI state
    const [expandedLogIds, setExpandedLogIds] = React.useState<Record<string, boolean>>({})
    const [previewWordingLogId, setPreviewWordingLogId] = React.useState<string | null>(null)
    const [selectedComparisonId, setSelectedComparisonId] = React.useState<string>("")

    // + Log change modal state
    const [logModalOpen, setLogModalOpen] = React.useState(false)
    const [changeCategory, setChangeCategory] = React.useState<ChangeCategory>("budget")
    const [changeScope, setChangeScope] = React.useState<"external" | "internal">("external")
    const [changeSummary, setChangeSummary] = React.useState("")
    const [changePrev, setChangePrev] = React.useState("")
    const [changeNew, setChangeNew] = React.useState("")
    const [changeReason, setChangeReason] = React.useState("")
    const [changeEffectiveDate, setChangeEffectiveDate] = React.useState(format(new Date(), "yyyy-MM-dd"))
    const [changeRemovedDate, setChangeRemovedDate] = React.useState("")
    const [changeRemovalReason, setChangeRemovalReason] = React.useState("")
    const [changeReviewDate, setChangeReviewDate] = React.useState("")
    const [changeVideoUrl, setChangeVideoUrl] = React.useState("")
    const [savingChange, setSavingChange] = React.useState(false)

    // Inline "Mark removed" editor for active changes
    const [removingLogId, setRemovingLogId] = React.useState<string | null>(null)
    const [removeDateDraft, setRemoveDateDraft] = React.useState(format(new Date(), "yyyy-MM-dd"))
    const [removeReasonDraft, setRemoveReasonDraft] = React.useState("")
    const [savingRemoval, setSavingRemoval] = React.useState(false)

    // Outcome inline editor on Changes tab
    const [editingOutcomeId, setEditingOutcomeId] = React.useState<string | null>(null)
    const [outcomeDraft, setOutcomeDraft] = React.useState("")

    // Spend form
    const [spendDate, setSpendDate] = React.useState(format(new Date(), "yyyy-MM-dd"))
    const [spendAmount, setSpendAmount] = React.useState("")
    const [spendImpressions, setSpendImpressions] = React.useState("")
    const [spendClicks, setSpendClicks] = React.useState("")
    const [spendNotes, setSpendNotes] = React.useState("")
    const [savingSpend, setSavingSpend] = React.useState(false)

    // Notes form
    const [newNoteContent, setNewNoteContent] = React.useState("")
    const [newNotePinned, setNewNotePinned] = React.useState(false)
    const [savingNote, setSavingNote] = React.useState(false)

    // Update campaign details form (Settings tab)
    const [formDisplayName, setFormDisplayName] = React.useState("")
    const [formDealershipId, setFormDealershipId] = React.useState("")
    const [formOwnerName, setFormOwnerName] = React.useState("")
    const [formStatus, setFormStatus] = React.useState<"active" | "inactive">("active")
    const [formLanguage, setFormLanguage] = React.useState<CampaignLanguage>("es")
    const [formStartDate, setFormStartDate] = React.useState("")
    const [formEndDate, setFormEndDate] = React.useState("")
    const [formDailyBudget, setFormDailyBudget] = React.useState("")
    const [formCurrency, setFormCurrency] = React.useState("USD")
    const [formInternalNote, setFormInternalNote] = React.useState("")
    const [formDisplayMessage, setFormDisplayMessage] = React.useState("")
    const [formChangeReason, setFormChangeReason] = React.useState("")
    const [formChangeScope, setFormChangeScope] = React.useState<"external" | "internal">("external")
    const [formEffectiveDate, setFormEffectiveDate] = React.useState(format(new Date(), "yyyy-MM-dd"))
    const [formReviewDate, setFormReviewDate] = React.useState("")
    const [formVideoUrl, setFormVideoUrl] = React.useState("")
    const [settingsPendingVideoFile, setSettingsPendingVideoFile] = React.useState<File | null>(null)
    const [modalPendingVideoFile, setModalPendingVideoFile] = React.useState<File | null>(null)
    const [bgUploads, setBgUploads] = React.useState<
        Array<{ id: string; filename: string; progress: number; status: "uploading" | "done" | "error"; error?: string }>
    >([])
    const [savingSettings, setSavingSettings] = React.useState(false)

    const hydrateSettingsForm = React.useCallback(
        (c: DealershipCampaignMappingResponse, notesList: CampaignNoteItem[]) => {
            setFormDisplayName(c.display_name || "")
            setFormDealershipId(c.dealership_id || "")
            setFormOwnerName(c.owner_name || "")
            setFormStatus(c.is_active ? "active" : "inactive")
            setFormLanguage((c.language as CampaignLanguage) || "es")
            setFormStartDate(toDateInputValue(c.started_at || c.metrics?.first_lead_at))
            setFormEndDate(toDateInputValue(c.ended_at))
            setFormDailyBudget(c.budget_amount != null ? String(c.budget_amount) : "")
            setFormCurrency(c.currency || "USD")
            setFormDisplayMessage(c.targeting_message || "")
            const pinned = notesList.find((n) => n.is_pinned)
            setFormInternalNote(pinned?.content || "")
            setFormChangeReason("")
            setFormEffectiveDate(format(new Date(), "yyyy-MM-dd"))
            setFormReviewDate("")
            setFormVideoUrl("")
        },
        []
    )

    const loadAll = React.useCallback(async () => {
        if (!campaignId || !canView) return
        setIsLoading(true)
        try {
            const dateParams = getDateParams(dateRange)
            const [cRes, aRes, sRes, lRes, nRes, pRes] = await Promise.allSettled([
                getCampaignMapping(campaignId, dateParams),
                getCampaignAnalytics(campaignId, {
                    ...dateParams,
                    stage_filter: leadStageFilter !== "all" ? leadStageFilter : undefined,
                    search: leadSearch.trim() || undefined,
                    limit: 100,
                }),
                listCampaignSpend(campaignId),
                listCampaignChangeLogs(campaignId),
                listCampaignNotes(campaignId),
                listCampaignPublications(campaignId),
            ])
            if (cRes.status === "rejected") {
                throw cRes.reason
            }
            const cData = cRes.value
            const nData = nRes.status === "fulfilled" ? nRes.value : []
            setCampaign(cData)
            if (aRes.status === "fulfilled") {
                setAnalytics(aRes.value)
                if (aRes.value.change_comparisons && aRes.value.change_comparisons.length > 0) {
                    setSelectedComparisonId((prev) => prev || aRes.value.change_comparisons![0].change_log_id)
                }
            }
            if (sRes.status === "fulfilled") setSpendEntries(sRes.value)
            if (lRes.status === "fulfilled") {
                setChangeLogs(lRes.value)
                if (lRes.value.length > 0) {
                    setExpandedLogIds((prev) =>
                        Object.keys(prev).length > 0 ? prev : { [lRes.value[0].id]: true }
                    )
                }
            }
            if (pRes.status === "fulfilled") {
                setPublications(pRes.value)
                if (pRes.value.length > 0) {
                    setExpandedPubIds((prev) =>
                        Object.keys(prev).length > 0 ? prev : { [pRes.value[0].id]: true }
                    )
                }
            }
            if (nRes.status === "fulfilled") setNotes(nData)
            hydrateSettingsForm(cData, nData)
        } catch (error) {
            console.error("Failed to load campaign:", error)
            toast({
                title: "Could not load campaign",
                description: "Please try again in a moment.",
                variant: "destructive",
            })
        } finally {
            setIsLoading(false)
        }
    }, [campaignId, canView, dateRange, leadStageFilter, leadSearch, hydrateSettingsForm, toast])

    React.useEffect(() => {
        void loadAll()
    }, [loadAll])

    React.useEffect(() => {
        if (!canEdit) return
        ;(async () => {
            try {
                const res = await apiClient.get("/dealerships")
                const items = Array.isArray(res.data) ? res.data : res.data?.items || []
                setDealerships(items.map((d: { id: string; name: string }) => ({ id: d.id, name: d.name })))
            } catch {
                // Non-fatal; fallback uses campaign's own dealership
            }
        })()
    }, [canEdit])

    const startBackgroundVideoUpload = React.useCallback(
        async (file: File, changeLogId: string) => {
            if (!campaignId) return
            const jobId = `${changeLogId}-${Date.now()}`
            setBgUploads((prev) => [
                ...prev,
                { id: jobId, filename: file.name, progress: 1, status: "uploading" },
            ])
            try {
                const res = await uploadCampaignChangeVideo(campaignId, file, {
                    changeLogId,
                    onProgress: (pct) => {
                        setBgUploads((prev) =>
                            prev.map((u) => (u.id === jobId ? { ...u, progress: pct } : u))
                        )
                    },
                })
                setBgUploads((prev) =>
                    prev.map((u) => (u.id === jobId ? { ...u, progress: 100, status: "done" } : u))
                )
                toast({
                    title: "Video saved to Azure",
                    description: `${res.filename} is now attached to the campaign journal.`,
                })
                const [refreshedLogs, refreshedPubs] = await Promise.all([
                    listCampaignChangeLogs(campaignId),
                    listCampaignPublications(campaignId),
                ])
                setChangeLogs(refreshedLogs)
                setPublications(refreshedPubs)
                setTimeout(() => {
                    setBgUploads((prev) => prev.filter((u) => u.id !== jobId))
                }, 3500)
            } catch (err: unknown) {
                const detail =
                    (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ||
                    (err as { message?: string })?.message ||
                    "Could not upload video to Azure."
                setBgUploads((prev) =>
                    prev.map((u) =>
                        u.id === jobId ? { ...u, status: "error", error: detail } : u
                    )
                )
                toast({
                    title: "Background video upload failed",
                    description: detail,
                    variant: "destructive",
                })
            }
        },
        [campaignId, toast]
    )

    const handleCreatePublication = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!campaignId) return
        const validChanges = pubChanges.filter((c) => c.summary.trim().length > 0)
        if (validChanges.length === 0) {
            toast({ title: "Add at least one change with a summary", variant: "destructive" })
            return
        }
        setPubSaving(true)
        try {
            const created = await createCampaignPublication(campaignId, {
                title: pubTitle.trim() || null,
                notes: pubNotes.trim() || null,
                published_at: pubDate ? `${pubDate}T12:00:00Z` : null,
                changes: validChanges.map((c) => ({
                    category: c.category,
                    summary: c.summary.trim(),
                    previous_value: c.previous_value.trim() || null,
                    new_value: c.new_value.trim() || null,
                    reason: c.reason.trim() || null,
                    video_url: c.videoFile ? null : normalizeVideoUrl(c.video_url),
                })),
            })
            // Queue background video uploads for any change rows that had files attached
            const pendingUploads: Array<{ file: File; changeId: string }> = []
            validChanges.forEach((draft, idx) => {
                const createdCh = created.changes?.[idx]
                if (draft.videoFile && createdCh?.id) {
                    pendingUploads.push({ file: draft.videoFile, changeId: createdCh.id })
                }
            })
            toast({
                title: `Publication ${created.publication_number} added`,
                description:
                    pendingUploads.length > 0
                        ? `Uploading ${pendingUploads.length} video${pendingUploads.length > 1 ? "s" : ""} in the background…`
                        : `${validChanges.length} ${validChanges.length === 1 ? "change" : "changes"} logged.`,
            })
            setPubModalOpen(false)
            setPubTitle("")
            setPubDate(format(new Date(), "yyyy-MM-dd"))
            setPubNotes("")
            setPubChanges([makeEmptyPubChange()])
            setExpandedPubIds((prev) => ({ ...prev, [created.id]: true }))
            for (const job of pendingUploads) {
                void startBackgroundVideoUpload(job.file, job.changeId)
            }
            await loadAll()
        } catch (err) {
            console.error(err)
            toast({ title: "Could not add publication", variant: "destructive" })
        } finally {
            setPubSaving(false)
        }
    }

    const handleDeletePublication = async (pub: CampaignPublicationItem) => {
        if (!campaignId) return
        if (!window.confirm(`Delete ${pub.title || `Publication ${pub.publication_number}`} and its ${pub.changes.length} change(s)?`)) {
            return
        }
        try {
            await deleteCampaignPublication(campaignId, pub.id)
            toast({ title: "Publication removed" })
            await loadAll()
        } catch {
            toast({ title: "Could not delete publication", variant: "destructive" })
        }
    }

    const handleDeleteChangeLogItem = async (logId: string) => {
        if (!campaignId) return
        if (!window.confirm("Remove this change from the log?")) return
        try {
            await deleteCampaignChangeLog(campaignId, logId)
            toast({ title: "Change removed" })
            await loadAll()
        } catch {
            toast({ title: "Could not delete change", variant: "destructive" })
        }
    }

    const handleLogChange = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!campaignId || !changeSummary.trim()) return
        setSavingChange(true)
        try {
            const pendingFile = modalPendingVideoFile
            const created = addToPubTarget
                ? await addChangeToPublication(campaignId, addToPubTarget.id, {
                      category: changeCategory,
                      summary: changeSummary.trim(),
                      previous_value: changePrev.trim() || null,
                      new_value: changeNew.trim() || null,
                      reason: changeReason.trim() || null,
                      review_date: changeReviewDate || null,
                      video_url: pendingFile ? null : normalizeVideoUrl(changeVideoUrl),
                  })
                : await createCampaignChangeLog(campaignId, {
                      category: changeCategory,
                      scope: changeScope,
                      summary: changeSummary.trim(),
                      previous_value: changePrev.trim() || null,
                      new_value: changeNew.trim() || null,
                      reason: changeReason.trim() || null,
                      effective_at: changeEffectiveDate ? `${changeEffectiveDate}T12:00:00Z` : null,
                      removed_at: changeRemovedDate ? `${changeRemovedDate}T12:00:00Z` : null,
                      removal_reason: changeRemovalReason.trim() || null,
                      review_date: changeReviewDate || null,
                      video_url: pendingFile ? null : normalizeVideoUrl(changeVideoUrl),
                  })
            toast({
                title: addToPubTarget
                    ? `Change added to ${addToPubTarget.title || `Publication ${addToPubTarget.publication_number}`}`
                    : "Change logged to campaign journal",
                description: pendingFile
                    ? `Uploading ${pendingFile.name} to Azure in the background…`
                    : changeVideoUrl.trim()
                    ? "If it's a direct video link, it will be mirrored to Azure in the background."
                    : undefined,
            })
            setLogModalOpen(false)
            setAddToPubTarget(null)
            setChangeSummary("")
            setChangePrev("")
            setChangeNew("")
            setChangeReason("")
            setChangeRemovedDate("")
            setChangeRemovalReason("")
            setChangeReviewDate("")
            setChangeVideoUrl("")
            setModalPendingVideoFile(null)
            if (pendingFile && created?.id) {
                void startBackgroundVideoUpload(pendingFile, created.id)
            }
            await loadAll()
        } catch {
            toast({ title: "Could not log change", variant: "destructive" })
        } finally {
            setSavingChange(false)
        }
    }

    const handleSaveRemoval = async (logId: string) => {
        if (!campaignId || !removeDateDraft) return
        setSavingRemoval(true)
        try {
            await updateCampaignChangeLog(campaignId, logId, {
                removed_at: `${removeDateDraft}T12:00:00Z`,
                removal_reason: removeReasonDraft.trim() || null,
            })
            toast({ title: "Change marked as removed" })
            setRemovingLogId(null)
            setRemoveReasonDraft("")
            await loadAll()
        } catch {
            toast({ title: "Could not update change", variant: "destructive" })
        } finally {
            setSavingRemoval(false)
        }
    }

    const handleSaveSettings = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!campaignId || !formDisplayName.trim()) {
            toast({ title: "Campaign name is required", variant: "destructive" })
            return
        }
        setSavingSettings(true)
        try {
            const parsedBudget = formDailyBudget.trim() !== "" ? Number(formDailyBudget) : null
            if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget < 0)) {
                toast({ title: "Enter a valid daily budget", variant: "destructive" })
                setSavingSettings(false)
                return
            }
            const pendingFile = settingsPendingVideoFile
            const metaOwnsStatus = campaign ? metaDeliveryStatus(campaign).fromMeta : false
            const updated = await updateCampaignAdvancedSettings(campaignId, {
                display_name: formDisplayName.trim(),
                dealership_id: formDealershipId || null,
                owner_name: formOwnerName.trim() || null,
                ...(metaOwnsStatus ? {} : { is_active: formStatus === "active" }),
                language: formLanguage,
                started_at: formStartDate ? `${formStartDate}T00:00:00Z` : null,
                ended_at: formEndDate ? `${formEndDate}T23:59:59Z` : null,
                budget_type: "daily",
                budget_amount: parsedBudget,
                currency: formCurrency || "USD",
                targeting_message: formDisplayMessage.trim() || null,
                internal_note: formInternalNote.trim() || null,
                change_reason: formChangeReason.trim() || null,
                change_scope: formChangeScope,
                effective_at: formEffectiveDate ? `${formEffectiveDate}T12:00:00Z` : null,
                review_date: formReviewDate || null,
                video_url: pendingFile ? null : normalizeVideoUrl(formVideoUrl),
                pending_video_upload: !!pendingFile,
            })
            toast({
                title: "Campaign updated",
                description: pendingFile
                    ? `Changes saved. Uploading ${pendingFile.name} to Azure in the background…`
                    : formVideoUrl.trim()
                    ? "Changes saved. Direct video links are mirrored to Azure in the background."
                    : "Changes have been saved and recorded in the campaign journal.",
            })
            setFormVideoUrl("")
            setSettingsPendingVideoFile(null)
            if (pendingFile && updated?.latest_change_log_id) {
                void startBackgroundVideoUpload(pendingFile, updated.latest_change_log_id)
            }
            await loadAll()
            setActiveTab("overview")
        } catch (err: unknown) {
            const detail =
                (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
            const message =
                typeof detail === "string"
                    ? detail
                    : Array.isArray(detail) && detail[0]?.msg
                    ? String(detail[0].msg)
                    : undefined
            toast({
                title: "Could not save campaign details",
                description: message,
                variant: "destructive",
            })
        } finally {
            setSavingSettings(false)
        }
    }

    const handleAddSpend = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!campaignId || !spendAmount.trim()) return
        const amt = Number(spendAmount)
        if (!Number.isFinite(amt) || amt < 0) {
            toast({ title: "Enter a valid spend amount", variant: "destructive" })
            return
        }
        setSavingSpend(true)
        try {
            await createCampaignSpend(campaignId, {
                spend_date: spendDate,
                amount: amt,
                currency: campaign?.currency || "USD",
                impressions: spendImpressions.trim() ? Number(spendImpressions) : null,
                clicks: spendClicks.trim() ? Number(spendClicks) : null,
                notes: spendNotes.trim() || null,
            })
            setSpendAmount("")
            setSpendImpressions("")
            setSpendClicks("")
            setSpendNotes("")
            toast({ title: "Spend entry added" })
            await loadAll()
        } catch {
            toast({ title: "Could not add spend entry", variant: "destructive" })
        } finally {
            setSavingSpend(false)
        }
    }

    const handleDeleteSpend = async (entryId: string) => {
        if (!campaignId) return
        try {
            await deleteCampaignSpend(campaignId, entryId)
            toast({ title: "Spend entry removed" })
            await loadAll()
        } catch {
            toast({ title: "Could not remove spend entry", variant: "destructive" })
        }
    }

    const handleSaveOutcome = async (logId: string) => {
        if (!campaignId) return
        try {
            await updateCampaignChangeLog(campaignId, logId, {
                actual_outcome: outcomeDraft.trim() || null,
            })
            setEditingOutcomeId(null)
            toast({ title: "Outcome saved" })
            await loadAll()
        } catch {
            toast({ title: "Could not save outcome", variant: "destructive" })
        }
    }

    const handleAddNote = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!campaignId || !newNoteContent.trim()) return
        setSavingNote(true)
        try {
            await createCampaignNote(campaignId, newNoteContent.trim(), newNotePinned)
            setNewNoteContent("")
            setNewNotePinned(false)
            toast({ title: "Note added" })
            await loadAll()
        } catch {
            toast({ title: "Could not add note", variant: "destructive" })
        } finally {
            setSavingNote(false)
        }
    }

    const handleTogglePin = async (note: CampaignNoteItem) => {
        if (!campaignId) return
        try {
            await updateCampaignNote(campaignId, note.id, { is_pinned: !note.is_pinned })
            await loadAll()
        } catch {
            toast({ title: "Could not update note", variant: "destructive" })
        }
    }

    const handleDeleteNote = async (noteId: string) => {
        if (!campaignId) return
        try {
            await deleteCampaignNote(campaignId, noteId)
            toast({ title: "Note deleted" })
            await loadAll()
        } catch {
            toast({ title: "Could not delete note", variant: "destructive" })
        }
    }

    if (!canView) {
        return (
            <div className="p-6">
                <Card>
                    <CardContent className="flex flex-col items-center gap-2 py-12 text-center text-muted-foreground">
                        <AlertCircle className="h-8 w-8" />
                        <p className="font-medium text-foreground">Access restricted</p>
                        <p className="text-sm">Campaign details are available to Super Admins, Managers, and BDC agents.</p>
                    </CardContent>
                </Card>
            </div>
        )
    }

    if (isLoading && !campaign) {
        return (
            <div className="flex h-64 items-center justify-center">
                <Loader2 className="h-8 w-8 animate-spin text-emerald-700" />
            </div>
        )
    }

    if (!campaign) {
        return (
            <div className="p-6">
                <Card>
                    <CardContent className="py-12 text-center">
                        <p className="font-medium">Campaign not found</p>
                        <Button asChild variant="outline" className="mt-4">
                            <Link href="/settings/campaign-mappings">Back to Campaigns</Link>
                        </Button>
                    </CardContent>
                </Card>
            </div>
        )
    }

    const currency = campaign.currency || "USD"
    const summary = analytics?.summary || campaign.metrics
    const comparisonsByLogId = new Map<string, CampaignChangeComparison>(
        (analytics?.change_comparisons || []).map((c) => [c.change_log_id, c])
    )
    const leadIntake = analytics?.lead_intake
    const pinnedNotes = notes.filter((n) => n.is_pinned)
    const recentLeads = (analytics?.leads || []).slice(0, 5)
    const dailyTrend = analytics?.daily_trend || []

    // Map change logs by YYYY-MM-DD for chart annotations
    const changesByDate = new Map<string, CampaignChangeLogItem>()
    for (const log of changeLogs) {
        const d = toDateInputValue(log.effective_at)
        if (d && !changesByDate.has(d)) {
            changesByDate.set(d, log)
        }
    }
    const chartData = dailyTrend.map((pt) => {
        const matchedChange = changesByDate.get(pt.date)
        return {
            ...pt,
            label: fmtShortDate(pt.date),
            changeSummary: matchedChange?.summary || null,
        }
    })
    const annotatedChartPoint = chartData.find((d) => d.changeSummary)
    const selectedComparison =
        (analytics?.change_comparisons || []).find((c) => c.change_log_id === selectedComparisonId) ||
        (analytics?.change_comparisons || [])[0] ||
        null

    const funnelRows = [
        { label: "Leads", value: summary?.total_leads ?? 0 },
        { label: "Contacted", value: summary?.worked ?? 0 },
        { label: "Appointments", value: summary?.appt_set ?? 0 },
        { label: "Showed", value: summary?.showed_up ?? 0 },
        { label: "Sold", value: summary?.converted ?? 0 },
    ]
    const funnelMax = Math.max(funnelRows[0].value, 1)

    const startedLabel = fmtShortDate(campaign.started_at || summary?.first_lead_at)
    const subtitleParts = [
        campaign.dealership_name || "Carvamonos",
        campaign.owner_name ? `Owner ${campaign.owner_name}` : null,
        startedLabel ? `Started ${startedLabel}` : null,
    ].filter(Boolean)

    const dealershipOptions: DealershipOption[] =
        dealerships.length > 0
            ? dealerships
            : campaign.dealership_id && campaign.dealership_name
              ? [{ id: campaign.dealership_id, name: campaign.dealership_name }]
              : []

    const TABS: { key: TabKey; label: string }[] = [
        { key: "overview", label: "Overview" },
        { key: "leads", label: "Leads" },
        { key: "analysis", label: "Analysis" },
        { key: "changes", label: "Changes" },
        { key: "notes", label: "Notes" },
        { key: "settings", label: "Settings" },
    ]

    return (
        <div className="mx-auto max-w-6xl space-y-5 p-4 pb-12 sm:p-6">
            {/* Breadcrumb */}
            <div className="flex items-center gap-1.5 text-sm">
                <Link
                    href="/settings/campaign-mappings"
                    className="font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                >
                    Campaigns
                </Link>
                <span className="text-muted-foreground">/</span>
                <span className="text-muted-foreground">{campaign.dealership_name || "All Dealerships"}</span>
                {activeTab === "settings" && (
                    <>
                        <span className="text-muted-foreground">/</span>
                        <span className="text-muted-foreground">Update campaign details</span>
                    </>
                )}
            </div>

            {/* Header */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
                            {activeTab === "settings" ? "Update campaign details" : campaign.display_name}
                        </h1>
                        {activeTab !== "settings" && (() => {
                            const delivery = metaDeliveryStatus(campaign)
                            return (
                            <Badge
                                variant="outline"
                                className={cn(
                                    "rounded-full border-0 px-2.5 py-0.5 text-xs font-medium",
                                    delivery.active
                                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                        : "bg-muted text-muted-foreground"
                                )}
                                title={delivery.fromMeta ? "Status from Meta Ads" : undefined}
                            >
                                {delivery.label}
                            </Badge>
                            )
                        })()}
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">
                        {activeTab === "settings"
                            ? `${campaign.display_name} · ${campaign.dealership_name || "Carvamonos"}`
                            : subtitleParts.join(" · ")}
                    </p>
                </div>

                {canEdit && activeTab !== "settings" && (
                    <div className="flex items-center gap-2">
                        <Button
                            className="bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-600 dark:hover:bg-blue-500"
                            onClick={() => {
                                setPubChanges([makeEmptyPubChange()])
                                setPubDate(format(new Date(), "yyyy-MM-dd"))
                                setPubTitle("")
                                setPubNotes("")
                                setPubModalOpen(true)
                            }}
                        >
                            <Plus className="mr-1.5 h-4 w-4" />
                            Add publication
                        </Button>
                    </div>
                )}
            </div>

            {/* Underline Navigation Tabs */}
            <div className="border-b">
                <nav className="-mb-px flex flex-wrap gap-6" aria-label="Campaign sections">
                    {TABS.map((t) => {
                        const active = activeTab === t.key
                        return (
                            <button
                                key={t.key}
                                type="button"
                                onClick={() => setActiveTab(t.key)}
                                className={cn(
                                    "border-b-2 pb-2.5 text-sm font-medium transition-colors",
                                    active
                                        ? "border-emerald-700 text-emerald-800 dark:border-emerald-400 dark:text-emerald-300"
                                        : "border-transparent text-muted-foreground hover:text-foreground"
                                )}
                            >
                                {t.label}
                            </button>
                        )
                    })}
                </nav>
            </div>

            {/* Date range + KPI strip (shown on Overview, Leads, Analysis, Changes) */}
            {activeTab !== "settings" && (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <Select value={dateRange} onValueChange={(v) => setDateRange(v as DateRangeKey)}>
                            <SelectTrigger className="w-[180px] bg-background">
                                <Calendar className="mr-2 h-4 w-4 text-muted-foreground" />
                                <SelectValue>{getDateRangeLabel(dateRange)}</SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="7d">Last 7 days</SelectItem>
                                <SelectItem value="30d">Last 30 days</SelectItem>
                                <SelectItem value="this_month">This month</SelectItem>
                                <SelectItem value="90d">Last 90 days</SelectItem>
                                <SelectItem value="all">All time</SelectItem>
                            </SelectContent>
                        </Select>

                        {isLoading && (
                            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                Refreshing…
                            </span>
                        )}
                    </div>

                    {/* 5-Metric KPI Strip */}
                    <Card>
                        <CardContent className="grid grid-cols-2 divide-y sm:grid-cols-5 sm:divide-x sm:divide-y-0 p-0">
                            <KpiMetric label="Leads" value={String(summary?.total_leads ?? 0)} />
                            <KpiMetric
                                label={summary?.spend_estimated ? "Est. spend" : "Actual spend"}
                                value={fmtMoney(summary?.total_spend ?? 0, currency)}
                                sublabel={
                                    summary?.spend_estimated && summary?.active_days
                                        ? `${summary.active_days}d from daily budget`
                                        : undefined
                                }
                            />
                            <KpiMetric
                                label="Cost per lead"
                                value={summary?.cpl != null ? fmtMoney(summary.cpl, currency) : "—"}
                                sublabel={
                                    summary?.spend_estimated && summary?.cpl != null
                                        ? "Est. from budget"
                                        : undefined
                                }
                            />
                            <KpiMetric
                                label={campaign.budget_type === "lifetime" ? "Lifetime budget" : "Daily budget"}
                                value={campaign.budget_amount != null ? fmtMoney(campaign.budget_amount, currency) : "—"}
                                sublabel={
                                    campaign.budget_type === "lifetime" && summary?.daily_budget != null
                                        ? `≈ ${fmtMoney(summary.daily_budget, currency)}/day`
                                        : undefined
                                }
                            />
                            <KpiMetric label="Appointments" value={String(summary?.appt_set ?? 0)} />
                        </CardContent>
                    </Card>
                </>
            )}

            {/* ================= OVERVIEW TAB ================= */}
            {activeTab === "overview" && (
                <div className="grid gap-5 lg:grid-cols-12">
                    {/* Left: Publications & Changes Journal */}
                    <Card className="lg:col-span-7">
                        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                            <div>
                                <CardTitle className="text-lg">Publications &amp; changes</CardTitle>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                    Every push to Meta is a publication with its own metrics. Expand one to see each change.
                                </p>
                            </div>
                            {canEdit && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                        setPubChanges([makeEmptyPubChange()])
                                        setPubDate(format(new Date(), "yyyy-MM-dd"))
                                        setPubTitle("")
                                        setPubNotes("")
                                        setPubModalOpen(true)
                                    }}
                                >
                                    <Plus className="mr-1 h-3.5 w-3.5" />
                                    Add publication
                                </Button>
                            )}
                        </CardHeader>
                        <CardContent className="space-y-3">
                            {publications.length === 0 ? (
                                <div className="rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">
                                    No publications logged yet.
                                    {canEdit && (
                                        <div className="mt-3">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => {
                                                    setPubChanges([makeEmptyPubChange()])
                                                    setPubDate(format(new Date(), "yyyy-MM-dd"))
                                                    setPubTitle("")
                                                    setPubNotes("")
                                                    setPubModalOpen(true)
                                                }}
                                            >
                                                <Plus className="mr-1 h-3.5 w-3.5" />
                                                Add first publication
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    {publications.map((pub) => {
                                        const isPubExpanded = Boolean(expandedPubIds[pub.id])
                                        const pubLabel = pub.title || `Publication ${pub.publication_number}`
                                        const m = pub.metrics
                                        return (
                                            <div
                                                key={pub.id}
                                                className="rounded-lg border border-l-[3px] border-l-blue-600 bg-card overflow-hidden shadow-2xs"
                                            >
                                                <div
                                                    className="p-4 bg-card cursor-pointer hover:bg-muted/20 transition-colors"
                                                    onClick={() =>
                                                        setExpandedPubIds((prev) => ({
                                                            ...prev,
                                                            [pub.id]: !isPubExpanded,
                                                        }))
                                                    }
                                                >
                                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                                        <div className="flex items-start gap-2 min-w-0">
                                                            <span className="mt-0.5 text-blue-600 dark:text-blue-400">
                                                                {isPubExpanded ? (
                                                                    <ChevronDown className="h-4 w-4" />
                                                                ) : (
                                                                    <ChevronRight className="h-4 w-4" />
                                                                )}
                                                            </span>
                                                            <div className="min-w-0">
                                                                <div className="flex flex-wrap items-center gap-1.5">
                                                                    <span className="font-semibold text-sm text-foreground">
                                                                        {pubLabel}
                                                                    </span>
                                                                    <Badge
                                                                        variant="secondary"
                                                                        className="h-5 px-1.5 text-[11px] font-medium bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-300 border-0"
                                                                    >
                                                                        {pub.changes.length} {pub.changes.length === 1 ? "change" : "changes"}
                                                                    </Badge>
                                                                </div>
                                                                <p className="text-xs text-muted-foreground mt-0.5">
                                                                    Published {fmtShortDate(pub.published_at)} → {pub.effective_end_at ? fmtShortDate(pub.effective_end_at) : "Ongoing"}
                                                                </p>
                                                            </div>
                                                        </div>
                                                        {canEdit && (
                                                            <div
                                                                className="flex items-center gap-1 shrink-0"
                                                                onClick={(e) => e.stopPropagation()}
                                                            >
                                                                <Button
                                                                    size="sm"
                                                                    variant="outline"
                                                                    className="h-7 px-2 text-xs"
                                                                    onClick={() => {
                                                                        setAddToPubTarget(pub)
                                                                        setChangeCategory("offer")
                                                                        setChangeScope("external")
                                                                        setLogModalOpen(true)
                                                                    }}
                                                                >
                                                                    <Plus className="mr-1 h-3 w-3" />
                                                                    Add change
                                                                </Button>
                                                                <Button
                                                                    size="icon"
                                                                    variant="ghost"
                                                                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                                                                    title="Delete publication"
                                                                    onClick={() => handleDeletePublication(pub)}
                                                                >
                                                                    <Trash2 className="h-3.5 w-3.5" />
                                                                </Button>
                                                            </div>
                                                        )}
                                                    </div>

                                                    {m && (
                                                        <div className="mt-3.5 grid grid-cols-3 sm:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x rounded-md border bg-muted/20 text-xs">
                                                            <div className="px-2.5 py-2">
                                                                <div className="text-[10px] font-medium text-muted-foreground">Leads</div>
                                                                <div className="mt-0.5 font-semibold tabular-nums">
                                                                    {m.leads} <span className="text-[10px] font-normal text-muted-foreground">{m.share_pct}%</span>
                                                                </div>
                                                            </div>
                                                            <div className="px-2.5 py-2">
                                                                <div className="text-[10px] font-medium text-muted-foreground">Daily Budget</div>
                                                                <div className="mt-0.5 font-semibold tabular-nums">
                                                                    {m.daily_budget != null ? `${fmtMoney(m.daily_budget, currency)}/d` : "—"}
                                                                </div>
                                                            </div>
                                                            <div className="px-2.5 py-2">
                                                                <div className="text-[10px] font-medium text-muted-foreground">Spend</div>
                                                                <div className="mt-0.5 font-semibold tabular-nums">
                                                                    {m.spend > 0 ? `${fmtMoney(m.spend, currency)}${m.spend_estimated ? " est." : ""}` : "—"}
                                                                </div>
                                                            </div>
                                                            <div className="px-2.5 py-2">
                                                                <div className="text-[10px] font-medium text-muted-foreground">CPL</div>
                                                                <div className="mt-0.5 font-semibold tabular-nums">
                                                                    {m.cpl != null ? fmtMoney(m.cpl, currency) : "—"}
                                                                </div>
                                                            </div>
                                                            <div className="px-2.5 py-2">
                                                                <div className="text-[10px] font-medium text-muted-foreground">Interested</div>
                                                                <div className="mt-0.5 font-semibold tabular-nums flex flex-wrap items-center gap-1">
                                                                    <span>{m.interested}</span>
                                                                    <span className="text-[10px] font-normal text-muted-foreground">{m.interested_pct}%</span>
                                                                </div>
                                                            </div>
                                                            <div className="px-2.5 py-2">
                                                                <div className="text-[10px] font-medium text-muted-foreground">Appt / Sold</div>
                                                                <div className="mt-0.5 font-semibold tabular-nums">
                                                                    {m.appt_set} / {m.converted}
                                                                </div>
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>

                                                {isPubExpanded && (
                                                    <div className="divide-y border-t bg-background">
                                                        {pub.changes.length === 0 ? (
                                                            <div className="px-4 py-3 text-xs text-muted-foreground">
                                                                No changes attached to this publication yet.
                                                            </div>
                                                        ) : (
                                                            pub.changes.map((ch) => (
                                                                <div
                                                                    key={ch.id}
                                                                    className="border-l-[3px] border-l-indigo-200 dark:border-l-indigo-700 px-5 py-3.5 space-y-2 bg-background"
                                                                >
                                                                    <div className="flex items-start justify-between gap-3">
                                                                        <div className="space-y-1 min-w-0">
                                                                            <Badge
                                                                                variant="outline"
                                                                                className={cn(
                                                                                    "text-[10px] h-4 px-1.5 font-semibold capitalize",
                                                                                    ch.category === "offer" && "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
                                                                                    ch.category === "audience" && "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300",
                                                                                    ch.category === "budget" && "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300",
                                                                                    ch.category === "creative" && "border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-300",
                                                                                    ch.category === "ad_copy" && "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                                                                                )}
                                                                            >
                                                                                {ch.category.replace(/_/g, " ")}
                                                                            </Badge>
                                                                            <div className="font-semibold text-sm text-foreground leading-snug">
                                                                                {ch.summary}
                                                                            </div>
                                                                            {(ch.previous_value || ch.new_value) && (
                                                                                <div className="text-xs text-muted-foreground">
                                                                                    {ch.previous_value && <span>{ch.previous_value}</span>}
                                                                                    {ch.previous_value && ch.new_value && <span> → </span>}
                                                                                    {ch.new_value && <span className="font-medium text-foreground">{ch.new_value}</span>}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                        <div className="flex items-center gap-2 shrink-0">
                                                                            <span className="text-[11px] text-muted-foreground">
                                                                                Results roll up to {pubLabel}
                                                                            </span>
                                                                            {canEdit && (
                                                                                <Button
                                                                                    size="icon"
                                                                                    variant="ghost"
                                                                                    className="h-6 w-6 text-muted-foreground hover:text-destructive"
                                                                                    title="Remove change"
                                                                                    onClick={() => handleDeleteChangeLogItem(ch.id)}
                                                                                >
                                                                                    <Trash2 className="h-3 w-3" />
                                                                                </Button>
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                    {ch.reason && (
                                                                        <p className="text-xs text-muted-foreground leading-relaxed">
                                                                            {ch.reason}
                                                                        </p>
                                                                    )}
                                                                    {ch.video_url && (
                                                                        <ChangeVideoPlayer url={ch.video_url} />
                                                                    )}
                                                                </div>
                                                            ))
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        )
                                    })}
                                </div>
                            )}

                            {(() => {
                                const ungrouped = changeLogs.filter((l) => !l.publication_id)
                                if (ungrouped.length === 0) return null
                                return (
                                    <div className="pt-2 border-t space-y-2">
                                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                            CRM / Internal logs ({ungrouped.length})
                                        </p>
                                        <div className="divide-y rounded-md border text-xs">
                                            {ungrouped.slice(0, 6).map((log) => (
                                                <div key={log.id} className="px-3 py-2 flex items-center justify-between gap-2">
                                                    <div className="min-w-0">
                                                        <span className="font-medium text-foreground">{log.summary}</span>
                                                        {(log.previous_value || log.new_value) && (
                                                            <span className="ml-2 text-muted-foreground">
                                                                {log.previous_value ? `${log.previous_value} → ` : ""}
                                                                {log.new_value}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <span className="text-[11px] text-muted-foreground shrink-0">
                                                        {fmtShortDate(log.effective_at)}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )
                            })()}
                        </CardContent>
                    </Card>

                    {/* Right Sidebar: Lead intake, Pinned note, Recent leads */}
                    <div className="space-y-4 lg:col-span-5">
                        {/* Lead intake */}
                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                                <CardTitle className="text-base">Lead intake</CardTitle>
                                <Badge
                                    variant="outline"
                                    className={cn(
                                        "rounded-full border-0 px-2.5 py-0.5 text-xs font-medium",
                                        leadIntake?.is_receiving
                                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                            : leadIntake?.status_label === "Error"
                                              ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                                              : "bg-muted text-muted-foreground"
                                    )}
                                >
                                    <span
                                        className={cn(
                                            "mr-1.5 inline-block h-1.5 w-1.5 rounded-full",
                                            leadIntake?.is_receiving
                                                ? "bg-emerald-600"
                                                : leadIntake?.status_label === "Error"
                                                  ? "bg-rose-600"
                                                  : "bg-muted-foreground"
                                        )}
                                    />
                                    {leadIntake?.status_label || metaDeliveryStatus(campaign).label}
                                </Badge>
                            </CardHeader>
                            <CardContent className="space-y-2.5 text-sm">
                                <div className="flex items-center gap-2 text-muted-foreground">
                                    <Clock className="h-4 w-4 shrink-0" />
                                    <span>
                                        Last lead:{" "}
                                        <span className="font-medium text-foreground">
                                            {leadIntake?.last_lead_at
                                                ? formatDistanceToNow(parseISO(leadIntake.last_lead_at), {
                                                      addSuffix: true,
                                                  })
                                                : "No leads yet"}
                                        </span>
                                    </span>
                                </div>
                                <div className="flex items-center gap-2 text-muted-foreground">
                                    <Layers className="h-4 w-4 shrink-0" />
                                    <span className="truncate">
                                        Source:{" "}
                                        <span className="font-medium text-foreground">
                                            {leadIntake?.sync_source_name || campaign.sync_source_name}
                                        </span>
                                    </span>
                                </div>
                                {metaDeliveryStatus(campaign).fromMeta && (
                                    <p className="text-xs text-muted-foreground">
                                        Delivery status comes from Meta
                                        {campaign.meta_status ? `: ${metaDeliveryStatus(campaign).label}` : ""}.
                                        {leadIntake?.sheet_sync_active === false
                                            ? " The Google Sheet connector is off and does not pause the campaign."
                                            : ""}
                                    </p>
                                )}
                                {isSuperAdmin && (
                                    <Link
                                        href="/settings/sync-sources"
                                        className="inline-flex items-center gap-1.5 pt-1 text-sm font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                                    >
                                        View connection
                                        <ExternalLink className="h-3.5 w-3.5" />
                                    </Link>
                                )}
                            </CardContent>
                        </Card>

                        {/* Pinned note */}
                        <Card className="border-amber-200/80 bg-amber-50/60 dark:border-amber-900/50 dark:bg-amber-950/20">
                            <CardHeader className="pb-2">
                                <CardTitle className="flex items-center gap-1.5 text-sm font-semibold">
                                    <Pin className="h-4 w-4 text-amber-600" />
                                    Pinned note
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="text-sm text-foreground/90">
                                {pinnedNotes.length > 0 ? (
                                    <div className="space-y-2">
                                        {pinnedNotes.map((n) => (
                                            <p key={n.id} className="whitespace-pre-wrap leading-relaxed">
                                                {n.content}
                                            </p>
                                        ))}
                                    </div>
                                ) : (
                                    <p className="text-muted-foreground">
                                        No pinned note yet.{" "}
                                        {canEdit && (
                                            <button
                                                type="button"
                                                onClick={() => setActiveTab("notes")}
                                                className="font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                                            >
                                                Add a note
                                            </button>
                                        )}
                                    </p>
                                )}
                            </CardContent>
                        </Card>

                        {/* Recent leads */}
                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                                <CardTitle className="text-base">Recent leads</CardTitle>
                                <button
                                    type="button"
                                    onClick={() => setActiveTab("leads")}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                                >
                                    View all
                                    <ArrowRight className="h-3.5 w-3.5" />
                                </button>
                            </CardHeader>
                            <CardContent className="space-y-2.5">
                                {recentLeads.length === 0 ? (
                                    <p className="py-4 text-center text-sm text-muted-foreground">
                                        No leads in this period.
                                    </p>
                                ) : (
                                    recentLeads.map((lead) => (
                                        <Link
                                            key={lead.id}
                                            href={`/leads/${lead.id}`}
                                            className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1.5 transition-colors hover:bg-muted/60"
                                            onClick={(event) => {
                                                event.preventDefault()
                                                openLead(lead.id)
                                            }}
                                        >
                                            <div className="flex min-w-0 items-center gap-2.5">
                                                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                                    <UserIcon className="h-3.5 w-3.5" />
                                                </div>
                                                <span className="truncate text-sm font-medium">
                                                    {lead.customer_name}
                                                </span>
                                            </div>
                                            <span className="shrink-0 text-xs text-muted-foreground">
                                                {lead.created_at
                                                    ? formatDistanceToNow(parseISO(lead.created_at), {
                                                          addSuffix: true,
                                                      })
                                                    : "—"}
                                            </span>
                                        </Link>
                                    ))
                                )}
                            </CardContent>
                        </Card>
                    </div>
                </div>
            )}

            {/* ================= ANALYSIS TAB ================= */}
            {activeTab === "analysis" && (
                <div className="space-y-5">
                    <div className="grid gap-5 lg:grid-cols-12">
                        {/* Daily leads chart with change annotation */}
                        <Card className="lg:col-span-7">
                            <CardHeader className="flex flex-row items-start justify-between gap-2 pb-2">
                                <CardTitle className="text-base">Daily leads</CardTitle>
                                {annotatedChartPoint && (
                                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs dark:border-emerald-900 dark:bg-emerald-950/60">
                                        <div className="font-semibold text-emerald-900 dark:text-emerald-200">
                                            {annotatedChartPoint.label}
                                        </div>
                                        <div className="text-emerald-800 dark:text-emerald-300">
                                            {annotatedChartPoint.changeSummary}
                                        </div>
                                    </div>
                                )}
                            </CardHeader>
                            <CardContent>
                                {chartData.length === 0 ? (
                                    <p className="py-12 text-center text-sm text-muted-foreground">
                                        No daily lead data in this period.
                                    </p>
                                ) : (
                                    <div className="h-[260px] w-full">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <BarChart
                                                data={chartData}
                                                margin={{ top: 24, right: 12, left: -16, bottom: 0 }}
                                            >
                                                <CartesianGrid
                                                    strokeDasharray="3 3"
                                                    vertical={false}
                                                    stroke="hsl(var(--border))"
                                                />
                                                <XAxis
                                                    dataKey="label"
                                                    tick={{ fontSize: 12 }}
                                                    axisLine={false}
                                                    tickLine={false}
                                                />
                                                <YAxis
                                                    allowDecimals={false}
                                                    tick={{ fontSize: 12 }}
                                                    axisLine={false}
                                                    tickLine={false}
                                                />
                                                <RechartsTooltip
                                                    content={({ active, payload }) => {
                                                        if (!active || !payload || !payload.length) return null
                                                        const p = payload[0].payload
                                                        return (
                                                            <div className="rounded-lg border bg-popover p-2.5 text-xs shadow-md">
                                                                <p className="font-semibold">{p.label}</p>
                                                                <p className="mt-1">Leads: {p.leads}</p>
                                                                {p.spend > 0 && (
                                                                    <p>Spend: {fmtMoney(p.spend, currency)}</p>
                                                                )}
                                                                {p.changeSummary && (
                                                                    <p className="mt-1 font-medium text-emerald-700 dark:text-emerald-400">
                                                                        Change: {p.changeSummary}
                                                                    </p>
                                                                )}
                                                            </div>
                                                        )
                                                    }}
                                                />
                                                {annotatedChartPoint && (
                                                    <ReferenceLine
                                                        x={annotatedChartPoint.label}
                                                        stroke="#047857"
                                                        strokeDasharray="3 3"
                                                    />
                                                )}
                                                <Bar dataKey="leads" radius={[6, 6, 0, 0]} maxBarSize={42}>
                                                    {chartData.map((entry) => (
                                                        <Cell
                                                            key={entry.date}
                                                            fill={entry.changeSummary ? "#047857" : "#059669"}
                                                        />
                                                    ))}
                                                    <LabelList
                                                        dataKey="leads"
                                                        position="top"
                                                        style={{ fontSize: 12, fontWeight: 600 }}
                                                    />
                                                </Bar>
                                            </BarChart>
                                        </ResponsiveContainer>
                                    </div>
                                )}
                            </CardContent>
                        </Card>

                        {/* Conversion breakdown */}
                        <Card className="lg:col-span-5">
                            <CardHeader className="pb-3">
                                <CardTitle className="text-base">Conversion breakdown</CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-4">
                                {funnelRows.map((row) => {
                                    const widthPct = Math.max(
                                        row.value > 0 ? 4 : 0,
                                        Math.round((row.value / funnelMax) * 100)
                                    )
                                    return (
                                        <div key={row.label} className="grid grid-cols-12 items-center gap-3">
                                            <span className="col-span-4 text-sm text-muted-foreground">
                                                {row.label}
                                            </span>
                                            <div className="col-span-6 h-3 overflow-hidden rounded-full bg-muted">
                                                <div
                                                    className="h-full rounded-full bg-emerald-700 transition-all dark:bg-emerald-500"
                                                    style={{ width: `${widthPct}%` }}
                                                />
                                            </div>
                                            <span className="col-span-2 text-right text-sm font-semibold tabular-nums">
                                                {row.value}
                                            </span>
                                        </div>
                                    )
                                })}
                            </CardContent>
                        </Card>
                    </div>

                    {/* Change comparison table */}
                    <Card>
                        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between pb-3">
                            <CardTitle className="text-base">Change comparison</CardTitle>
                            {(analytics?.change_comparisons || []).length > 1 && (
                                <Select value={selectedComparisonId} onValueChange={setSelectedComparisonId}>
                                    <SelectTrigger className="w-[260px]">
                                        <SelectValue placeholder="Select logged change" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {(analytics?.change_comparisons || []).map((c) => (
                                            <SelectItem key={c.change_log_id} value={c.change_log_id}>
                                                {fmtShortDate(c.effective_date)} · {c.summary}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            )}
                        </CardHeader>
                        <CardContent>
                            {!selectedComparison ? (
                                <p className="py-6 text-center text-sm text-muted-foreground">
                                    Log a budget or campaign change to compare before-and-after spend, leads, and CPL.
                                </p>
                            ) : (
                                <div className="space-y-2">
                                    <p className="text-xs text-muted-foreground">
                                        Comparing 3 days before vs 3 days after{" "}
                                        <span className="font-medium text-foreground">
                                            {selectedComparison.summary} ({fmtShortDate(selectedComparison.effective_date)})
                                        </span>
                                    </p>
                                    <div className="overflow-hidden rounded-lg border">
                                        <Table>
                                            <TableHeader>
                                                <TableRow className="bg-muted/40 hover:bg-muted/40">
                                                    <TableHead>Period</TableHead>
                                                    <TableHead>Spend</TableHead>
                                                    <TableHead>Leads</TableHead>
                                                    <TableHead>CPL</TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                <TableRow>
                                                    <TableCell className="font-medium">
                                                        {selectedComparison.before.period_label}
                                                    </TableCell>
                                                    <TableCell className="tabular-nums">
                                                        {fmtMoney(selectedComparison.before.spend, currency)}
                                                    </TableCell>
                                                    <TableCell className="tabular-nums">
                                                        {selectedComparison.before.leads}
                                                    </TableCell>
                                                    <TableCell className="tabular-nums">
                                                        {selectedComparison.before.cpl != null
                                                            ? fmtMoney(selectedComparison.before.cpl, currency)
                                                            : "—"}
                                                    </TableCell>
                                                </TableRow>
                                                <TableRow>
                                                    <TableCell className="font-medium">
                                                        {selectedComparison.after.period_label}
                                                    </TableCell>
                                                    <TableCell className="tabular-nums">
                                                        {fmtMoney(selectedComparison.after.spend, currency)}
                                                    </TableCell>
                                                    <TableCell className="tabular-nums">
                                                        {selectedComparison.after.leads}
                                                    </TableCell>
                                                    <TableCell className="tabular-nums">
                                                        {selectedComparison.after.cpl != null
                                                            ? fmtMoney(selectedComparison.after.cpl, currency)
                                                            : "—"}
                                                    </TableCell>
                                                </TableRow>
                                            </TableBody>
                                        </Table>
                                    </div>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </div>
            )}

            {/* ================= LEADS TAB ================= */}
            {activeTab === "leads" && (
                <Card>
                    <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between pb-3">
                        <CardTitle className="text-base">
                            Campaign leads ({analytics?.leads_total ?? 0})
                        </CardTitle>
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="relative">
                                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                                <Input
                                    value={leadSearch}
                                    onChange={(e) => setLeadSearch(e.target.value)}
                                    placeholder="Search name, phone, ZIP…"
                                    className="w-[220px] pl-8"
                                />
                            </div>
                            <Select value={leadStageFilter} onValueChange={setLeadStageFilter}>
                                <SelectTrigger className="w-[150px]">
                                    <SelectValue placeholder="All stages" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All stages</SelectItem>
                                    <SelectItem value="new">New</SelectItem>
                                    <SelectItem value="contacted">Contacted</SelectItem>
                                    <SelectItem value="interested">Interested</SelectItem>
                                    <SelectItem value="converted">Sold</SelectItem>
                                    <SelectItem value="lost">Lost</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                    </CardHeader>
                    <CardContent className="overflow-x-auto">
                        {!analytics?.leads?.length ? (
                            <p className="py-10 text-center text-sm text-muted-foreground">
                                No leads match the current filters.
                            </p>
                        ) : (
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>Customer</TableHead>
                                        <TableHead>Phone</TableHead>
                                        <TableHead>Stage</TableHead>
                                        <TableHead>Assigned</TableHead>
                                        <TableHead>Appointment</TableHead>
                                        <TableHead className="text-right">Created</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {analytics.leads.map((lead) => (
                                        <TableRow key={lead.id}>
                                            <TableCell>
                                                <Link
                                                    href={`/leads/${lead.id}`}
                                                    className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
                                                    onClick={(event) => {
                                                        event.preventDefault()
                                                        openLead(lead.id)
                                                    }}
                                                >
                                                    {lead.customer_name}
                                                    {lead.is_multi_campaign && (
                                                        <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                                                    )}
                                                </Link>
                                            </TableCell>
                                            <TableCell className="text-sm text-muted-foreground">
                                                {lead.phone || "—"}
                                            </TableCell>
                                            <TableCell>
                                                <Badge variant="outline">{lead.stage_display_name}</Badge>
                                            </TableCell>
                                            <TableCell className="text-sm text-muted-foreground">
                                                {lead.assigned_to_name || "Unassigned"}
                                            </TableCell>
                                            <TableCell className="text-sm capitalize text-muted-foreground">
                                                {lead.appointment_status
                                                    ? lead.appointment_status.replace(/_/g, " ")
                                                    : "—"}
                                            </TableCell>
                                            <TableCell className="text-right text-xs text-muted-foreground">
                                                {lead.created_at ? fmtShortDate(lead.created_at) : "—"}
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        )}
                    </CardContent>
                </Card>
            )}

            {/* ================= CHANGES TAB (Journal + Spend) ================= */}
            {activeTab === "changes" && (
                <div className="grid gap-5 lg:grid-cols-12">
                    <Card className="lg:col-span-7">
                        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                            <CardTitle className="text-base">Change history ({changeLogs.length})</CardTitle>
                            {canEdit && (
                                <div className="flex items-center gap-2">
                                    <Button
                                        size="sm"
                                        className="bg-blue-600 text-white hover:bg-blue-700"
                                        onClick={() => {
                                            setPubChanges([makeEmptyPubChange()])
                                            setPubDate(format(new Date(), "yyyy-MM-dd"))
                                            setPubTitle("")
                                            setPubNotes("")
                                            setPubModalOpen(true)
                                        }}
                                    >
                                        <Plus className="mr-1 h-3.5 w-3.5" />
                                        Add publication
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => {
                                            setAddToPubTarget(null)
                                            setLogModalOpen(true)
                                        }}
                                    >
                                        <Plus className="mr-1 h-3.5 w-3.5" />
                                        Log single change
                                    </Button>
                                </div>
                            )}
                        </CardHeader>
                        <CardContent className="space-y-3">
                            {changeLogs.length === 0 ? (
                                <p className="py-8 text-center text-sm text-muted-foreground">
                                    No changes recorded yet.
                                </p>
                            ) : (
                                changeLogs.map((log) => (
                                    <div key={log.id} className="rounded-lg border p-3.5 space-y-2">
                                        <div className="flex items-start justify-between gap-2">
                                            <div>
                                                <p className="text-xs text-muted-foreground">
                                                    {fmtShortDate(log.effective_at)}
                                                    {log.created_by_name ? ` · ${log.created_by_name}` : ""}
                                                </p>
                                                <p className="font-medium">{log.summary}</p>
                                            </div>
                                            <Badge variant="outline" className="capitalize">
                                                {log.category.replace(/_/g, " ")}
                                            </Badge>
                                        </div>
                                        {(log.previous_value || log.new_value) && (
                                            <div className="flex flex-wrap items-center gap-2 text-xs">
                                                {log.previous_value && (
                                                    <span className="rounded bg-muted px-2 py-0.5 text-muted-foreground">
                                                        {log.previous_value}
                                                    </span>
                                                )}
                                                {log.previous_value && log.new_value && (
                                                    <ArrowRight className="h-3 w-3 text-muted-foreground" />
                                                )}
                                                {log.new_value && (
                                                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                                                        {log.new_value}
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                        {log.reason && (
                                            <p className="text-sm text-muted-foreground">Reason: {log.reason}</p>
                                        )}
                                        {log.video_url && (
                                            <ChangeVideoPlayer url={log.video_url} />
                                        )}
                                        {log.review_date && (
                                            <p className="text-xs text-muted-foreground">
                                                Review date: {log.review_date}
                                            </p>
                                        )}
                                        {editingOutcomeId === log.id ? (
                                            <div className="flex gap-2 pt-1">
                                                <Input
                                                    value={outcomeDraft}
                                                    onChange={(e) => setOutcomeDraft(e.target.value)}
                                                    placeholder="Record actual outcome…"
                                                    className="h-8 text-xs"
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
                                        ) : (
                                            <div className="flex items-center justify-between pt-1">
                                                <span className="text-xs text-muted-foreground">
                                                    {log.actual_outcome ? `Outcome: ${log.actual_outcome}` : ""}
                                                </span>
                                                {canEdit && (
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        className="h-7 text-xs"
                                                        onClick={() => {
                                                            setEditingOutcomeId(log.id)
                                                            setOutcomeDraft(log.actual_outcome || "")
                                                        }}
                                                    >
                                                        {log.actual_outcome ? "Edit outcome" : "Add outcome"}
                                                    </Button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                ))
                            )}
                        </CardContent>
                    </Card>

                    {/* Spend Log */}
                    <Card className="lg:col-span-5">
                        <CardHeader className="pb-3">
                            <CardTitle className="flex items-center gap-1.5 text-base">
                                <DollarSign className="h-4 w-4 text-emerald-700" />
                                Ad spend log
                            </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            {canEdit && (
                                <form onSubmit={handleAddSpend} className="space-y-3 rounded-lg border p-3">
                                    <div className="grid grid-cols-2 gap-2">
                                        <div className="space-y-1">
                                            <Label className="text-xs">Date</Label>
                                            <Input
                                                type="date"
                                                value={spendDate}
                                                onChange={(e) => setSpendDate(e.target.value)}
                                                required
                                            />
                                        </div>
                                        <div className="space-y-1">
                                            <Label className="text-xs">Amount ({currency})</Label>
                                            <Input
                                                type="number"
                                                min={0}
                                                step="0.01"
                                                placeholder="90.00"
                                                value={spendAmount}
                                                onChange={(e) => setSpendAmount(e.target.value)}
                                                required
                                            />
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        <Input
                                            type="number"
                                            min={0}
                                            placeholder="Impressions (opt)"
                                            value={spendImpressions}
                                            onChange={(e) => setSpendImpressions(e.target.value)}
                                        />
                                        <Input
                                            type="number"
                                            min={0}
                                            placeholder="Clicks (opt)"
                                            value={spendClicks}
                                            onChange={(e) => setSpendClicks(e.target.value)}
                                        />
                                    </div>
                                    <Input
                                        placeholder="Notes (optional)"
                                        value={spendNotes}
                                        onChange={(e) => setSpendNotes(e.target.value)}
                                    />
                                    <Button
                                        type="submit"
                                        size="sm"
                                        disabled={savingSpend}
                                        className="w-full bg-emerald-800 text-white hover:bg-emerald-900"
                                    >
                                        {savingSpend && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                                        Log spend
                                    </Button>
                                </form>
                            )}

                            {spendEntries.length === 0 ? (
                                <p className="py-4 text-center text-sm text-muted-foreground">
                                    No spend entries logged yet.
                                </p>
                            ) : (
                                <div className="space-y-2">
                                    {spendEntries.map((entry) => (
                                        <div
                                            key={entry.id}
                                            className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"
                                        >
                                            <div>
                                                <p className="font-medium tabular-nums">
                                                    {fmtMoney(entry.amount, entry.currency)} · {entry.spend_date}
                                                </p>
                                                {entry.notes && (
                                                    <p className="text-xs text-muted-foreground">{entry.notes}</p>
                                                )}
                                            </div>
                                            {canEdit && (
                                                <Button
                                                    size="icon"
                                                    variant="ghost"
                                                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                                                    onClick={() => handleDeleteSpend(entry.id)}
                                                >
                                                    <Trash2 className="h-3.5 w-3.5" />
                                                </Button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </div>
            )}

            {/* ================= NOTES TAB ================= */}
            {activeTab === "notes" && (
                <div className="space-y-4">
                    {canEdit && (
                        <Card>
                            <CardContent className="pt-5">
                                <form onSubmit={handleAddNote} className="space-y-3">
                                    <Textarea
                                        rows={3}
                                        placeholder="Add an internal team note (e.g. store feedback, lead quality checks)…"
                                        value={newNoteContent}
                                        onChange={(e) => setNewNoteContent(e.target.value)}
                                        required
                                    />
                                    <div className="flex items-center justify-between">
                                        <label className="flex items-center gap-2 text-sm text-muted-foreground">
                                            <input
                                                type="checkbox"
                                                checked={newNotePinned}
                                                onChange={(e) => setNewNotePinned(e.target.checked)}
                                                className="rounded border"
                                            />
                                            Pin to Overview sidebar
                                        </label>
                                        <Button
                                            type="submit"
                                            size="sm"
                                            disabled={savingNote}
                                            className="bg-emerald-800 text-white hover:bg-emerald-900"
                                        >
                                            {savingNote && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                                            Add note
                                        </Button>
                                    </div>
                                </form>
                            </CardContent>
                        </Card>
                    )}

                    {notes.length === 0 ? (
                        <Card>
                            <CardContent className="py-10 text-center text-sm text-muted-foreground">
                                No notes yet.
                            </CardContent>
                        </Card>
                    ) : (
                        <div className="space-y-3">
                            {notes.map((note) => (
                                <Card
                                    key={note.id}
                                    className={cn(
                                        note.is_pinned &&
                                            "border-amber-200/80 bg-amber-50/50 dark:border-amber-900/50 dark:bg-amber-950/20"
                                    )}
                                >
                                    <CardContent className="flex items-start justify-between gap-3 p-4">
                                        <div className="space-y-1">
                                            <p className="whitespace-pre-wrap text-sm">{note.content}</p>
                                            <p className="text-xs text-muted-foreground">
                                                {note.created_by_name || "Team"} ·{" "}
                                                {formatDistanceToNow(parseISO(note.created_at), {
                                                    addSuffix: true,
                                                })}
                                            </p>
                                        </div>
                                        {canEdit && (
                                            <div className="flex shrink-0 items-center gap-1">
                                                <Button
                                                    size="icon"
                                                    variant="ghost"
                                                    className="h-8 w-8"
                                                    onClick={() => handleTogglePin(note)}
                                                    title={note.is_pinned ? "Unpin" : "Pin to Overview"}
                                                >
                                                    {note.is_pinned ? (
                                                        <PinOff className="h-4 w-4 text-amber-600" />
                                                    ) : (
                                                        <Pin className="h-4 w-4 text-muted-foreground" />
                                                    )}
                                                </Button>
                                                <Button
                                                    size="icon"
                                                    variant="ghost"
                                                    className="h-8 w-8 text-muted-foreground hover:text-destructive"
                                                    onClick={() => handleDeleteNote(note.id)}
                                                >
                                                    <Trash2 className="h-4 w-4" />
                                                </Button>
                                            </div>
                                        )}
                                    </CardContent>
                                </Card>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* ================= SETTINGS (UPDATE CAMPAIGN DETAILS) TAB ================= */}
            {activeTab === "settings" && (
                <form onSubmit={handleSaveSettings} className="space-y-5">
                    <div className="grid gap-5 lg:grid-cols-2">
                        {/* Left column */}
                        <Card>
                            <CardContent className="space-y-4 pt-5">
                                <div className="space-y-1.5">
                                    <Label htmlFor="camp-name">
                                        Campaign name <span className="text-destructive">*</span>
                                    </Label>
                                    <Input
                                        id="camp-name"
                                        disabled={!canEdit}
                                        value={formDisplayName}
                                        onChange={(e) => setFormDisplayName(e.target.value)}
                                        required
                                    />
                                </div>

                                <div className="space-y-1.5">
                                    <Label htmlFor="camp-dealership">
                                        Dealership <span className="text-destructive">*</span>
                                    </Label>
                                    <Select
                                        disabled={!canEdit || dealershipOptions.length === 0}
                                        value={formDealershipId}
                                        onValueChange={setFormDealershipId}
                                    >
                                        <SelectTrigger id="camp-dealership">
                                            <SelectValue placeholder={campaign.dealership_name || "Select dealership"} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {dealershipOptions.map((d) => (
                                                <SelectItem key={d.id} value={d.id}>
                                                    {d.name}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>

                                <div className="space-y-1.5">
                                    <Label htmlFor="camp-owner">Owner</Label>
                                    <Input
                                        id="camp-owner"
                                        disabled={!canEdit}
                                        placeholder="e.g. Kabir"
                                        value={formOwnerName}
                                        onChange={(e) => setFormOwnerName(e.target.value)}
                                    />
                                </div>

                                <div className="grid grid-cols-2 gap-3">
                                    <div className="space-y-1.5">
                                        <Label htmlFor="camp-status">Status</Label>
                                        {metaDeliveryStatus(campaign).fromMeta ? (
                                            <div className="space-y-1">
                                                <div
                                                    id="camp-status"
                                                    className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm"
                                                >
                                                    {metaDeliveryStatus(campaign).label}
                                                </div>
                                                <p className="text-[11px] text-muted-foreground">
                                                    Set by Meta Ads. It updates when campaigns sync.
                                                </p>
                                            </div>
                                        ) : (
                                        <Select
                                            disabled={!canEdit}
                                            value={formStatus}
                                            onValueChange={(v) => setFormStatus(v as "active" | "inactive")}
                                        >
                                            <SelectTrigger id="camp-status">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="active">Active</SelectItem>
                                                <SelectItem value="inactive">Inactive</SelectItem>
                                            </SelectContent>
                                        </Select>
                                        )}
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label htmlFor="camp-lang">Lead language</Label>
                                        <Select
                                            disabled={!canEdit}
                                            value={formLanguage}
                                            onValueChange={(v) => setFormLanguage(v as CampaignLanguage)}
                                        >
                                            <SelectTrigger id="camp-lang">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="es">Spanish (ES)</SelectItem>
                                                <SelectItem value="en">English (EN)</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-3">
                                    <div className="space-y-1.5">
                                        <Label htmlFor="camp-start">Start date</Label>
                                        <Input
                                            id="camp-start"
                                            type="date"
                                            disabled={!canEdit}
                                            value={formStartDate}
                                            onChange={(e) => setFormStartDate(e.target.value)}
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label htmlFor="camp-end">End date (blank = Ongoing)</Label>
                                        <Input
                                            id="camp-end"
                                            type="date"
                                            disabled={!canEdit}
                                            value={formEndDate}
                                            onChange={(e) => setFormEndDate(e.target.value)}
                                        />
                                    </div>
                                </div>

                                <div className="space-y-1.5">
                                    <Label htmlFor="camp-budget">Daily budget</Label>
                                    <div className="flex gap-2">
                                        <Input
                                            id="camp-budget"
                                            type="number"
                                            min={0}
                                            step="0.01"
                                            disabled={!canEdit}
                                            placeholder="90"
                                            value={formDailyBudget}
                                            onChange={(e) => setFormDailyBudget(e.target.value)}
                                            className="flex-1"
                                        />
                                        <Select
                                            disabled={!canEdit}
                                            value={formCurrency}
                                            onValueChange={setFormCurrency}
                                        >
                                            <SelectTrigger className="w-[95px]">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="USD">USD</SelectItem>
                                                <SelectItem value="CAD">CAD</SelectItem>
                                                <SelectItem value="MXN">MXN</SelectItem>
                                                <SelectItem value="EUR">EUR</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </div>
                                </div>
                            </CardContent>
                        </Card>

                        {/* Right column */}
                        <Card>
                            <CardContent className="space-y-4 pt-5">
                                <div className="space-y-1.5">
                                    <Label htmlFor="camp-internal-note">Internal notes</Label>
                                    <Textarea
                                        id="camp-internal-note"
                                        rows={3}
                                        disabled={!canEdit}
                                        placeholder="Pinned note shown on Overview sidebar…"
                                        value={formInternalNote}
                                        onChange={(e) => setFormInternalNote(e.target.value)}
                                    />
                                </div>

                                <div className="space-y-1.5">
                                    <Label htmlFor="camp-display-msg">Customer display message</Label>
                                    <Textarea
                                        id="camp-display-msg"
                                        rows={3}
                                        disabled={!canEdit}
                                        placeholder="Welcome / targeting message for leads in this campaign…"
                                        value={formDisplayMessage}
                                        onChange={(e) => setFormDisplayMessage(e.target.value)}
                                    />
                                </div>

                                <div className="space-y-1.5">
                                    <Label>Change type</Label>
                                    <div className="inline-flex rounded-md border bg-muted/30 p-0.5 text-xs">
                                        {(
                                            [
                                                { value: "external", label: "Meta / Ad Change (Affects Leads)" },
                                                { value: "internal", label: "CRM / Internal Update" },
                                            ] as const
                                        ).map((opt) => (
                                            <button
                                                key={opt.value}
                                                type="button"
                                                disabled={!canEdit}
                                                onClick={() => setFormChangeScope(opt.value)}
                                                className={`rounded-sm px-2.5 py-1 font-medium transition-colors ${
                                                    formChangeScope === opt.value
                                                        ? "bg-background text-foreground shadow-xs"
                                                        : "text-muted-foreground hover:text-foreground"
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                <div className="space-y-1.5">
                                    <Label htmlFor="camp-reason">Reason for change</Label>
                                    <Textarea
                                        id="camp-reason"
                                        rows={3}
                                        disabled={!canEdit}
                                        placeholder="Why are you updating this campaign? (Recorded in the journal)"
                                        value={formChangeReason}
                                        onChange={(e) => setFormChangeReason(e.target.value)}
                                    />
                                </div>

                                <div className="grid grid-cols-2 gap-3">
                                    <div className="space-y-1.5">
                                        <Label htmlFor="camp-eff-date">Effective date</Label>
                                        <Input
                                            id="camp-eff-date"
                                            type="date"
                                            disabled={!canEdit}
                                            value={formEffectiveDate}
                                            onChange={(e) => setFormEffectiveDate(e.target.value)}
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label htmlFor="camp-review-date">Review on (optional)</Label>
                                        <Input
                                            id="camp-review-date"
                                            type="date"
                                            disabled={!canEdit}
                                            value={formReviewDate}
                                            onChange={(e) => setFormReviewDate(e.target.value)}
                                        />
                                    </div>
                                </div>

                                <VideoAttachmentField
                                    id="settings-change-video"
                                    value={formVideoUrl}
                                    onChange={(val) => {
                                        setFormVideoUrl(val)
                                        if (val.trim()) setSettingsPendingVideoFile(null)
                                    }}
                                    selectedFile={settingsPendingVideoFile}
                                    disabled={!canEdit}
                                    onSelectFile={(file) => {
                                        setSettingsPendingVideoFile(file)
                                        if (file) setFormVideoUrl("")
                                    }}
                                />
                            </CardContent>
                        </Card>
                    </div>

                    {/* Footer bar */}
                    <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
                        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Info className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                            {canEdit
                                ? "Changes appear in the campaign journal."
                                : "View-only access. Super Admin and BDC can update campaign details."}
                        </p>
                        {canEdit && (
                            <div className="flex items-center gap-2">
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => {
                                        hydrateSettingsForm(campaign, notes)
                                        setActiveTab("overview")
                                    }}
                                >
                                    Cancel
                                </Button>
                                <Button
                                    type="submit"
                                    disabled={savingSettings}
                                    className="bg-emerald-800 text-white hover:bg-emerald-900 dark:bg-emerald-700 dark:hover:bg-emerald-600"
                                >
                                    {savingSettings && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                                    Save changes
                                </Button>
                            </div>
                        )}
                    </div>
                </form>
            )}

            {/* + Add Publication Modal (with multiple changes inside) */}
            <Dialog open={pubModalOpen} onOpenChange={setPubModalOpen}>
                <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>Add Publication (Push to Meta)</DialogTitle>
                        <p className="text-xs text-muted-foreground">
                            Group all edits that went out in one Meta push under a single publication. Results roll up to the publication.
                        </p>
                    </DialogHeader>
                    <form onSubmit={handleCreatePublication} className="space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="space-y-1.5">
                                <Label>Published date *</Label>
                                <Input
                                    type="date"
                                    value={pubDate}
                                    onChange={(e) => setPubDate(e.target.value)}
                                    required
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label>Publication title (optional)</Label>
                                <Input
                                    value={pubTitle}
                                    onChange={(e) => setPubTitle(e.target.value)}
                                    placeholder={`Publication ${(publications[0]?.publication_number ?? 0) + 1} (auto)`}
                                />
                            </div>
                        </div>

                        <div className="space-y-2.5">
                            <div className="flex items-center justify-between">
                                <Label className="text-sm font-semibold">
                                    Changes in this publication ({pubChanges.length})
                                </Label>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs"
                                    onClick={() => setPubChanges((prev) => [...prev, makeEmptyPubChange()])}
                                >
                                    <Plus className="mr-1 h-3 w-3" />
                                    Add another change
                                </Button>
                            </div>

                            <div className="space-y-3">
                                {pubChanges.map((draft, idx) => (
                                    <div
                                        key={draft.key}
                                        className="rounded-lg border border-l-[3px] border-l-indigo-400 bg-muted/20 p-3.5 space-y-3"
                                    >
                                        <div className="flex items-center justify-between">
                                            <span className="text-xs font-semibold text-foreground">
                                                Change #{idx + 1}
                                            </span>
                                            {pubChanges.length > 1 && (
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="ghost"
                                                    className="h-6 px-2 text-xs text-muted-foreground hover:text-destructive"
                                                    onClick={() =>
                                                        setPubChanges((prev) => prev.filter((item) => item.key !== draft.key))
                                                    }
                                                >
                                                    <Trash2 className="mr-1 h-3 w-3" />
                                                    Remove
                                                </Button>
                                            )}
                                        </div>

                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                                            <div className="space-y-1">
                                                <Label className="text-xs">Category</Label>
                                                <Select
                                                    value={draft.category}
                                                    onValueChange={(v) =>
                                                        setPubChanges((prev) =>
                                                            prev.map((it) =>
                                                                it.key === draft.key ? { ...it, category: v as ChangeCategory } : it
                                                            )
                                                        )
                                                    }
                                                >
                                                    <SelectTrigger className="h-8 text-xs">
                                                        <SelectValue />
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        <SelectItem value="offer">Offer</SelectItem>
                                                        <SelectItem value="audience">Audience</SelectItem>
                                                        <SelectItem value="creative">Creative</SelectItem>
                                                        <SelectItem value="budget">Budget</SelectItem>
                                                        <SelectItem value="ad_copy">Ad copy</SelectItem>
                                                        <SelectItem value="schedule">Schedule</SelectItem>
                                                        <SelectItem value="whatsapp">WhatsApp</SelectItem>
                                                        <SelectItem value="other">Other</SelectItem>
                                                    </SelectContent>
                                                </Select>
                                            </div>
                                            <div className="sm:col-span-2 space-y-1">
                                                <Label className="text-xs">Change summary *</Label>
                                                <Input
                                                    className="h-8 text-xs"
                                                    value={draft.summary}
                                                    onChange={(e) =>
                                                        setPubChanges((prev) =>
                                                            prev.map((it) =>
                                                                it.key === draft.key ? { ...it, summary: e.target.value } : it
                                                            )
                                                        )
                                                    }
                                                    placeholder="e.g. Tested $1,000 down-payment callout"
                                                    required
                                                />
                                            </div>
                                        </div>

                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                            <div className="space-y-1">
                                                <Label className="text-xs">From (previous)</Label>
                                                <Input
                                                    className="h-8 text-xs"
                                                    value={draft.previous_value}
                                                    onChange={(e) =>
                                                        setPubChanges((prev) =>
                                                            prev.map((it) =>
                                                                it.key === draft.key ? { ...it, previous_value: e.target.value } : it
                                                            )
                                                        )
                                                    }
                                                    placeholder="e.g. Bajo pago inicial disponible"
                                                />
                                            </div>
                                            <div className="space-y-1">
                                                <Label className="text-xs">To (new)</Label>
                                                <Input
                                                    className="h-8 text-xs"
                                                    value={draft.new_value}
                                                    onChange={(e) =>
                                                        setPubChanges((prev) =>
                                                            prev.map((it) =>
                                                                it.key === draft.key ? { ...it, new_value: e.target.value } : it
                                                            )
                                                        )
                                                    }
                                                    placeholder="e.g. Desde $1,000 de enganche + Sin crédito OK"
                                                />
                                            </div>
                                        </div>

                                        <div className="space-y-1">
                                            <Label className="text-xs">Why / Description</Label>
                                            <Textarea
                                                rows={2}
                                                className="text-xs"
                                                value={draft.reason}
                                                onChange={(e) =>
                                                    setPubChanges((prev) =>
                                                        prev.map((it) =>
                                                            it.key === draft.key ? { ...it, reason: e.target.value } : it
                                                        )
                                                    )
                                                }
                                                placeholder="e.g. A concrete down-payment number in the Meta ad copy to improve buyer qualification."
                                            />
                                        </div>

                                        <div className="space-y-1">
                                            <Label className="text-xs">Video (optional — upload or paste link)</Label>
                                            <div className="flex flex-wrap items-center gap-2">
                                                <Input
                                                    className="h-8 text-xs flex-1 min-w-[180px]"
                                                    value={draft.video_url}
                                                    disabled={Boolean(draft.videoFile)}
                                                    onChange={(e) =>
                                                        setPubChanges((prev) =>
                                                            prev.map((it) =>
                                                                it.key === draft.key ? { ...it, video_url: e.target.value } : it
                                                            )
                                                        )
                                                    }
                                                    placeholder="https://… (or upload MP4/MOV/WebM)"
                                                />
                                                <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2.5 text-xs font-medium hover:bg-muted">
                                                    <Upload className="h-3.5 w-3.5" />
                                                    <span>{draft.videoFile ? draft.videoFile.name.slice(0, 18) : "Upload video"}</span>
                                                    <input
                                                        type="file"
                                                        accept="video/*"
                                                        className="hidden"
                                                        onChange={(e) => {
                                                            const file = e.target.files?.[0] || null
                                                            setPubChanges((prev) =>
                                                                prev.map((it) =>
                                                                    it.key === draft.key
                                                                        ? { ...it, videoFile: file, video_url: file ? "" : it.video_url }
                                                                        : it
                                                                )
                                                            )
                                                        }}
                                                    />
                                                </label>
                                                {draft.videoFile && (
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="ghost"
                                                        className="h-8 px-2 text-xs"
                                                        onClick={() =>
                                                            setPubChanges((prev) =>
                                                                prev.map((it) =>
                                                                    it.key === draft.key ? { ...it, videoFile: null } : it
                                                                )
                                                            )
                                                        }
                                                    >
                                                        Clear
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => setPubModalOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                type="submit"
                                disabled={pubSaving}
                                className="bg-blue-600 text-white hover:bg-blue-700"
                            >
                                {pubSaving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                                Save publication ({pubChanges.filter((c) => c.summary.trim()).length || pubChanges.length} changes)
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>

            {/* + Log Change Modal (also used for "+ Add change" inside an existing Publication) */}
            <Dialog
                open={logModalOpen}
                onOpenChange={(open) => {
                    setLogModalOpen(open)
                    if (!open) setAddToPubTarget(null)
                }}
            >
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle>
                            {addToPubTarget
                                ? `Add change to ${addToPubTarget.title || `Publication ${addToPubTarget.publication_number}`}`
                                : "Log campaign change"}
                        </DialogTitle>
                    </DialogHeader>
                    <form onSubmit={handleLogChange} className="space-y-4">
                        {!addToPubTarget && (
                        <div className="space-y-1.5">
                            <Label>Change type *</Label>
                            <div className="grid grid-cols-2 gap-2">
                                {(
                                    [
                                        { value: "external", label: "Meta / Ad Change", desc: "Seen by audience & affects leads (video, offer, budget, targeting)" },
                                        { value: "internal", label: "CRM / Internal Update", desc: "Internal CRM only (naming, status, schedule, ops)" },
                                    ] as const
                                ).map((opt) => (
                                    <button
                                        key={opt.value}
                                        type="button"
                                        onClick={() => setChangeScope(opt.value)}
                                        className={`rounded-md border px-3 py-2 text-left transition-colors ${
                                            changeScope === opt.value
                                                ? "border-emerald-700 bg-emerald-50/70 text-foreground dark:border-emerald-500 dark:bg-emerald-950/40"
                                                : "bg-background text-muted-foreground hover:bg-muted/40"
                                        }`}
                                    >
                                        <div className="text-xs font-semibold text-foreground">{opt.label}</div>
                                        <div className="text-[11px] text-muted-foreground">{opt.desc}</div>
                                    </button>
                                ))}
                            </div>
                        </div>
                        )}
                        <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1.5">
                                <Label>Category</Label>
                                <Select
                                    value={changeCategory}
                                    onValueChange={(v) => setChangeCategory(v as ChangeCategory)}
                                >
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="offer">Offer</SelectItem>
                                        <SelectItem value="audience">Audience</SelectItem>
                                        <SelectItem value="creative">Creative</SelectItem>
                                        <SelectItem value="budget">Budget</SelectItem>
                                        <SelectItem value="audience">Audience / Message</SelectItem>
                                        <SelectItem value="ad_copy">Ad copy</SelectItem>
                                        <SelectItem value="status">Status</SelectItem>
                                        <SelectItem value="schedule">Schedule</SelectItem>
                                        <SelectItem value="other">Other</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="space-y-1.5">
                                <Label>Change made date *</Label>
                                <Input
                                    type="date"
                                    value={changeEffectiveDate}
                                    onChange={(e) => setChangeEffectiveDate(e.target.value)}
                                    required
                                />
                            </div>
                        </div>
                        <div className="space-y-1.5">
                            <Label>Summary *</Label>
                            <Input
                                placeholder="e.g. Increased daily budget"
                                value={changeSummary}
                                onChange={(e) => setChangeSummary(e.target.value)}
                                required
                            />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1.5">
                                <Label>Previous value</Label>
                                <Input
                                    placeholder="e.g. $75"
                                    value={changePrev}
                                    onChange={(e) => setChangePrev(e.target.value)}
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label>New value</Label>
                                <Input
                                    placeholder="e.g. $90"
                                    value={changeNew}
                                    onChange={(e) => setChangeNew(e.target.value)}
                                />
                            </div>
                        </div>
                        <div className="space-y-1.5">
                            <Label>Reason</Label>
                            <Textarea
                                rows={2}
                                placeholder="Why was this change made?"
                                value={changeReason}
                                onChange={(e) => setChangeReason(e.target.value)}
                            />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1.5">
                                <Label>Change removed date (optional)</Label>
                                <Input
                                    type="date"
                                    value={changeRemovedDate}
                                    onChange={(e) => setChangeRemovedDate(e.target.value)}
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label>Review on (optional)</Label>
                                <Input
                                    type="date"
                                    value={changeReviewDate}
                                    onChange={(e) => setChangeReviewDate(e.target.value)}
                                />
                            </div>
                        </div>
                        {changeRemovedDate && (
                            <div className="space-y-1.5">
                                <Label>Reason for removing</Label>
                                <Textarea
                                    rows={2}
                                    placeholder="Why was this change removed?"
                                    value={changeRemovalReason}
                                    onChange={(e) => setChangeRemovalReason(e.target.value)}
                                />
                            </div>
                        )}
                        <VideoAttachmentField
                            id="modal-change-video"
                            value={changeVideoUrl}
                            onChange={(val) => {
                                setChangeVideoUrl(val)
                                if (val.trim()) setModalPendingVideoFile(null)
                            }}
                            selectedFile={modalPendingVideoFile}
                            onSelectFile={(file) => {
                                setModalPendingVideoFile(file)
                                if (file) setChangeVideoUrl("")
                            }}
                        />
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => setLogModalOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                type="submit"
                                disabled={savingChange}
                                className="bg-emerald-800 text-white hover:bg-emerald-900"
                            >
                                {savingChange && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                                Save to journal
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>

            {/* Background Azure video upload tracker */}
            {bgUploads.length > 0 && (
                <div className="fixed bottom-4 right-4 z-50 w-80 space-y-2">
                    {bgUploads.map((job) => (
                        <div
                            key={job.id}
                            className="rounded-lg border bg-background/95 p-3 shadow-lg backdrop-blur"
                        >
                            <div className="flex items-center justify-between gap-2 text-xs font-medium">
                                <span className="flex items-center gap-1.5 truncate">
                                    {job.status === "uploading" && (
                                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-700" />
                                    )}
                                    {job.status === "done" && (
                                        <Video className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                                    )}
                                    <span className="truncate">{job.filename}</span>
                                </span>
                                <span className="shrink-0 tabular-nums text-muted-foreground">
                                    {job.status === "uploading"
                                        ? `${job.progress}%`
                                        : job.status === "done"
                                        ? "Saved"
                                        : "Failed"}
                                </span>
                            </div>
                            {job.status === "uploading" && (
                                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                    <div
                                        className="h-full bg-emerald-700 transition-all duration-200"
                                        style={{ width: `${job.progress}%` }}
                                    />
                                </div>
                            )}
                            {job.status === "error" && (
                                <div className="mt-1.5 flex items-center justify-between gap-2">
                                    <span className="truncate text-[11px] text-destructive">
                                        {job.error || "Upload failed"}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            setBgUploads((prev) => prev.filter((u) => u.id !== job.id))
                                        }
                                        className="text-[11px] text-muted-foreground hover:text-foreground"
                                    >
                                        Dismiss
                                    </button>
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}

function KpiMetric({ label, value, sublabel }: { label: string; value: string; sublabel?: string }) {
    return (
        <div className="px-5 py-4">
            <div className="text-2xl font-bold tracking-tight tabular-nums">{value}</div>
            <div className="mt-0.5 text-xs text-muted-foreground">{label}</div>
            {sublabel && (
                <div className="mt-0.5 text-[11px] text-muted-foreground/80">{sublabel}</div>
            )}
        </div>
    )
}

function normalizeVideoUrl(raw: string): string | null {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (/^https?:\/\//i.test(trimmed)) return trimmed
    return `https://${trimmed}`
}

function isDirectVideoUrl(url: string): boolean {
    const clean = url.split("?")[0].toLowerCase()
    return (
        /\.(mp4|webm|mov|m4v|ogg|3gp)$/.test(clean) ||
        clean.includes(".blob.core.windows.net/")
    )
}

function ChangeVideoPlayer({ url }: { url: string }) {
    if (isDirectVideoUrl(url)) {
        return (
            <div className="space-y-1.5 pt-1">
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <Video className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                    Attached video
                </div>
                <video
                    controls
                    playsInline
                    preload="metadata"
                    src={url}
                    className="max-h-72 w-full max-w-md rounded-lg border bg-black"
                />
            </div>
        )
    }
    return (
        <div className="pt-1">
            <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-muted dark:text-emerald-400"
            >
                <Video className="h-3.5 w-3.5" />
                Watch attached video
                <ExternalLink className="h-3 w-3" />
            </a>
        </div>
    )
}

function VideoAttachmentField({
    id,
    value,
    onChange,
    selectedFile,
    disabled,
    onSelectFile,
}: {
    id: string
    value: string
    onChange: (val: string) => void
    selectedFile?: File | null
    disabled?: boolean
    onSelectFile: (file: File | null) => void
}) {
    const fileInputRef = React.useRef<HTMLInputElement | null>(null)

    return (
        <div className="space-y-2">
            <Label htmlFor={id} className="flex items-center gap-1.5">
                <Video className="h-3.5 w-3.5 text-muted-foreground" />
                Video (optional)
            </Label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Input
                    id={id}
                    type="text"
                    disabled={disabled}
                    placeholder="Paste video URL (Drive, Dropbox, MP4, Loom) or pick a video file…"
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    className="flex-1"
                />
                <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime,video/x-m4v,video/*,.mp4,.mov,.webm,.m4v"
                    className="hidden"
                    onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (file) {
                            onSelectFile(file)
                        }
                        e.target.value = ""
                    }}
                />
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => fileInputRef.current?.click()}
                    className="shrink-0"
                >
                    <Upload className="mr-1.5 h-3.5 w-3.5" />
                    {selectedFile ? "Change file" : "Upload video"}
                </Button>
                {(value || selectedFile) && !disabled && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                        onClick={() => {
                            onChange("")
                            onSelectFile(null)
                        }}
                        title="Remove video"
                    >
                        <X className="h-4 w-4" />
                    </Button>
                )}
            </div>
            {selectedFile && (
                <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                    <Video className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate font-medium">{selectedFile.name}</span>
                    <span className="shrink-0 text-muted-foreground">
                        ({(selectedFile.size / (1024 * 1024)).toFixed(1)} MB)
                    </span>
                    <span className="ml-auto shrink-0 text-[11px] opacity-80">
                        Uploads to Azure in background on save
                    </span>
                </div>
            )}
            {!selectedFile && value && <ChangeVideoPlayer url={value} />}
        </div>
    )
}

"use client"

import * as React from "react"
import Link from "next/link"
import {
    Pencil,
    Loader2,
    AlertCircle,
    Save,
    Tag,
    Building2,
    MessageSquare,
    Zap,
    Search,
    Globe,
    History,
    ChevronDown,
    ChevronUp,
    Users,
} from "lucide-react"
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
import { useRole } from "@/hooks/use-role"
import { useToast } from "@/hooks/use-toast"
import {
    CampaignLanguage,
    DealershipCampaignMappingResponse,
    applyCampaignVersionToPastLeads,
    getDealershipCampaignMappings,
    updateCampaignMappingDisplayName,
    updateCampaignWhatsAppTemplate,
} from "@/services/sync-source-service"
import { whatsappService, WhatsAppTemplateItem } from "@/services/whatsapp-service"

/** Radix Select rejects empty string as SelectItem value — use this sentinel for "no template". */
const NO_WHATSAPP_TEMPLATE = "__none__"

export default function CampaignMappingsPage() {
    const [mappings, setMappings] = React.useState<DealershipCampaignMappingResponse[]>([])
    const [templates, setTemplates] = React.useState<WhatsAppTemplateItem[]>([])
    const [isLoading, setIsLoading] = React.useState(true)
    const [isSaving, setIsSaving] = React.useState(false)

    // Edit display + targeting + language dialog
    const [editDialogOpen, setEditDialogOpen] = React.useState(false)
    const [editingMapping, setEditingMapping] = React.useState<DealershipCampaignMappingResponse | null>(null)
    const [editDisplayName, setEditDisplayName] = React.useState("")
    const [editTargetingMessage, setEditTargetingMessage] = React.useState("")
    const [editLanguage, setEditLanguage] = React.useState<CampaignLanguage>("es")

    // WhatsApp template dialog state
    const [whatsappDialogOpen, setWhatsappDialogOpen] = React.useState(false)
    const [selectedMapping, setSelectedMapping] = React.useState<DealershipCampaignMappingResponse | null>(null)
    const [selectedTemplateId, setSelectedTemplateId] = React.useState<string>("")
    const [autoSendEnabled, setAutoSendEnabled] = React.useState(false)
    const [isSavingWhatsApp, setIsSavingWhatsApp] = React.useState(false)
    const [templatesLoadError, setTemplatesLoadError] = React.useState<string | null>(null)
    const [selectedVersionByMapping, setSelectedVersionByMapping] = React.useState<Record<string, string>>({})
    const [applyingMappingId, setApplyingMappingId] = React.useState<string | null>(null)
    const [searchQuery, setSearchQuery] = React.useState("")
    const [languageFilter, setLanguageFilter] = React.useState<"all" | "es" | "en">("all")
    const [expandedHistoryIds, setExpandedHistoryIds] = React.useState<Record<string, boolean>>({})

    const toggleHistory = (mappingId: string) => {
        setExpandedHistoryIds((prev) => ({ ...prev, [mappingId]: !prev[mappingId] }))
    }

    const { isSuperAdmin, isDealershipAdmin, isDealershipOwner, isBdc } = useRole()
    const canEdit = isSuperAdmin || isDealershipAdmin || isDealershipOwner || isBdc
    const { toast } = useToast()

    const loadMappings = React.useCallback(async () => {
        try {
            const data = await getDealershipCampaignMappings()
            setMappings(data)
        } catch (error) {
            console.error("Failed to load campaign mappings:", error)
            toast({
                title: "Error",
                description: "Failed to load campaign mappings",
                variant: "destructive",
            })
        } finally {
            setIsLoading(false)
        }
    }, [toast])

    const loadTemplates = React.useCallback(async () => {
        setTemplatesLoadError(null)
        try {
            const data = await whatsappService.listTemplates()
            setTemplates(data)
        } catch (error: unknown) {
            console.error("Failed to load WhatsApp templates:", error)
            const msg =
                error && typeof error === "object" && "response" in error
                    ? String((error as { response?: { data?: { detail?: string } } }).response?.data?.detail)
                    : ""
            setTemplatesLoadError(msg || "Could not load templates from the server.")
            setTemplates([])
        }
    }, [])

    React.useEffect(() => {
        if (canEdit) {
            loadMappings()
            loadTemplates()
        } else {
            setIsLoading(false)
        }
    }, [loadMappings, loadTemplates, canEdit])

    const openEditDialog = (mapping: DealershipCampaignMappingResponse) => {
        setEditingMapping(mapping)
        setEditDisplayName(mapping.display_name)
        setEditTargetingMessage(mapping.targeting_message ?? "")
        setEditLanguage(mapping.language === "en" ? "en" : "es")
        const previous = (mapping.versions ?? []).find((version) => !version.is_current)
        setSelectedVersionByMapping((prev) => ({
            ...prev,
            [mapping.id]: previous?.id ?? "",
        }))
        setEditDialogOpen(true)
    }

    const closeEditDialog = () => {
        setEditDialogOpen(false)
        setEditingMapping(null)
        setEditDisplayName("")
        setEditTargetingMessage("")
        setEditLanguage("es")
    }

    const saveEdit = async () => {
        if (!editingMapping || !editDisplayName.trim()) return

        setIsSaving(true)
        try {
            await updateCampaignMappingDisplayName(
                editingMapping.id,
                editDisplayName.trim(),
                editTargetingMessage.trim() || null,
                editLanguage
            )
            toast({
                title: "Saved for new leads",
                description: "Past leads keep their previous name and message.",
            })
            closeEditDialog()
            await loadMappings()
        } catch (error: any) {
            console.error("Failed to update campaign mapping:", error)
            toast({
                title: "Error",
                description: error.response?.data?.detail || "Failed to update campaign mapping",
                variant: "destructive",
            })
        } finally {
            setIsSaving(false)
        }
    }

    const applyVersion = async (mapping: DealershipCampaignMappingResponse, versionIdOverride?: string) => {
        const versionId = versionIdOverride
            || selectedVersionByMapping[mapping.id]
            || mapping.versions?.find((item) => !item.is_current)?.id
        const version = mapping.versions?.find((item) => item.id === versionId)
        if (!versionId || !version) return
        setSelectedVersionByMapping((prev) => ({ ...prev, [mapping.id]: versionId }))
        const confirmed = window.confirm(
            `Apply "${version.display_name}" to all ${mapping.leads_matched} past leads? Leads that arrive after today still use the current name.`
        )
        if (!confirmed) return

        setApplyingMappingId(mapping.id)
        try {
            const result = await applyCampaignVersionToPastLeads(mapping.id, versionId)
            toast({
                title: "Applied to past leads",
                description: `${result.display_name} is now on ${result.updated_leads} lead${result.updated_leads === 1 ? "" : "s"}.`,
            })
        } catch (error: any) {
            toast({
                title: "Error",
                description: error.response?.data?.detail || "Could not update past leads",
                variant: "destructive",
            })
        } finally {
            setApplyingMappingId(null)
        }
    }

    const openWhatsAppDialog = (mapping: DealershipCampaignMappingResponse) => {
        setSelectedMapping(mapping)
        setSelectedTemplateId(mapping.whatsapp_template_id ?? "")
        setAutoSendEnabled(Boolean(mapping.whatsapp_auto_send))
        setWhatsappDialogOpen(true)
    }

    const closeWhatsAppDialog = () => {
        setWhatsappDialogOpen(false)
        setSelectedMapping(null)
        setSelectedTemplateId("")
        setAutoSendEnabled(false)
    }

    const saveWhatsAppSettings = async () => {
        if (!selectedMapping) return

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
                title: "Success",
                description: "WhatsApp settings updated successfully",
            })
            closeWhatsAppDialog()
            await loadMappings()
        } catch (error: any) {
            console.error("Failed to update WhatsApp settings:", error)
            toast({
                title: "Error",
                description: error.response?.data?.detail || "Failed to update WhatsApp settings",
                variant: "destructive",
            })
        } finally {
            setIsSavingWhatsApp(false)
        }
    }

    if (!canEdit) {
        return (
            <div className="flex h-[40vh] items-center justify-center">
                <div className="text-center">
                    <AlertCircle className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                    <h2 className="text-lg font-semibold">Access Denied</h2>
                    <p className="text-muted-foreground">
                        Only Managers, BDC agents, or Super Admins can edit campaign mappings.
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

    // Filter & group active mappings by sync source
    const activeMappings = mappings.filter((mapping) => mapping.is_active)
    const normalizedSearch = searchQuery.trim().toLowerCase()
    const filteredMappings = activeMappings.filter((mapping) => {
        const lang = mapping.language === "en" ? "en" : "es"
        if (languageFilter !== "all" && lang !== languageFilter) return false
        if (!normalizedSearch) return true
        return (
            mapping.display_name.toLowerCase().includes(normalizedSearch) ||
            mapping.match_pattern.toLowerCase().includes(normalizedSearch) ||
            (mapping.targeting_message || "").toLowerCase().includes(normalizedSearch) ||
            (mapping.sync_source_name || "").toLowerCase().includes(normalizedSearch)
        )
    })

    const groupedMappings = filteredMappings.reduce((acc, mapping) => {
        const sourceId = mapping.sync_source_id
        const sourceName = mapping.sync_source_name || "Unknown Source"

        if (!acc[sourceId]) {
            acc[sourceId] = {
                name: sourceName,
                mappings: [],
            }
        }
        acc[sourceId].mappings.push(mapping)
        return acc
    }, {} as Record<string, { name: string; mappings: DealershipCampaignMappingResponse[] }>)

    const spanishCount = activeMappings.filter((m) => m.language !== "en").length
    const englishCount = activeMappings.filter((m) => m.language === "en").length

    return (
        <div className="space-y-6 max-w-6xl">
            {/* Header */}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <h1 className="text-2xl font-bold tracking-tight">Campaign Mappings</h1>
                    <p className="text-sm text-muted-foreground mt-1">
                        Manage campaign display names, ad descriptions, auto-SMS onboarding language, and WhatsApp templates.
                    </p>
                </div>
                {isSuperAdmin && (
                    <Button variant="outline" size="sm" asChild>
                        <Link href="/settings/sync-sources">Manage Sync Sources</Link>
                    </Button>
                )}
            </div>

            {/* Search & Language Filter Toolbar */}
            {activeMappings.length > 0 && (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="relative flex-1 max-w-md">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search by campaign name, pattern, or sheet..."
                            className="pl-9"
                        />
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <Button
                            type="button"
                            size="sm"
                            variant={languageFilter === "all" ? "default" : "outline"}
                            onClick={() => setLanguageFilter("all")}
                        >
                            All ({activeMappings.length})
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant={languageFilter === "es" ? "default" : "outline"}
                            onClick={() => setLanguageFilter("es")}
                        >
                            Spanish ({spanishCount})
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant={languageFilter === "en" ? "default" : "outline"}
                            onClick={() => setLanguageFilter("en")}
                        >
                            English ({englishCount})
                        </Button>
                    </div>
                </div>
            )}

            {activeMappings.length === 0 ? (
                <Card>
                    <CardContent className="py-12">
                        <div className="text-center">
                            <Tag className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                            <h3 className="text-lg font-semibold">No Campaign Mappings</h3>
                            <p className="text-muted-foreground">
                                There are no campaign mappings configured for your dealership yet.
                            </p>
                            {isSuperAdmin && (
                                <p className="text-sm text-muted-foreground mt-2">
                                    Go to Settings → Sync Sources to create campaign mappings.
                                </p>
                            )}
                        </div>
                    </CardContent>
                </Card>
            ) : filteredMappings.length === 0 ? (
                <Card>
                    <CardContent className="py-10 text-center text-sm text-muted-foreground">
                        No campaigns match your search or language filter.
                    </CardContent>
                </Card>
            ) : (
                <div className="space-y-6">
                    {Object.entries(groupedMappings).map(([sourceId, group]) => (
                        <Card key={sourceId} className="overflow-hidden">
                            <CardHeader className="pb-3 bg-muted/25 border-b">
                                <div className="flex items-center justify-between gap-2">
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <Building2 className="h-4 w-4 text-primary" />
                                        {group.name}
                                    </CardTitle>
                                    <Badge variant="secondary" className="text-xs font-normal">
                                        {group.mappings.length} campaign{group.mappings.length !== 1 ? "s" : ""}
                                    </Badge>
                                </div>
                            </CardHeader>
                            <CardContent className="p-0 divide-y divide-border">
                                {group.mappings.map((mapping) => {
                                    const isEnglish = mapping.language === "en"
                                    const versions = mapping.versions ?? []
                                    const pastVersionCount = versions.filter((v) => !v.is_current).length
                                    const historyOpen = Boolean(expandedHistoryIds[mapping.id])

                                    return (
                                        <div
                                            key={mapping.id}
                                            className="p-4 sm:p-5 hover:bg-muted/15 transition-colors"
                                        >
                                            {/* Row 1: Display Name + Key Badges + Labeled Actions */}
                                            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                                                <div className="min-w-0 flex-1 space-y-1">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <h3 className="text-base font-semibold leading-snug text-foreground">
                                                            {mapping.display_name}
                                                        </h3>
                                                        <Badge
                                                            variant="outline"
                                                            className={
                                                                isEnglish
                                                                    ? "text-[11px] font-medium bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800"
                                                                    : "text-[11px] font-medium bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                                                            }
                                                        >
                                                            <Globe className="h-3 w-3 mr-1" />
                                                            {isEnglish ? "English" : "Spanish"}
                                                        </Badge>
                                                        <Badge variant="secondary" className="text-[11px] font-normal">
                                                            <Users className="h-3 w-3 mr-1" />
                                                            {mapping.leads_matched} {mapping.leads_matched === 1 ? "lead" : "leads"}
                                                        </Badge>
                                                    </div>

                                                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap">
                                                        <span>Matches sheet campaign</span>
                                                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                                                            {mapping.match_pattern}
                                                        </code>
                                                        <span>({mapping.match_type.replace("_", " ")})</span>
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-2 shrink-0">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        className="h-8"
                                                        onClick={() => openEditDialog(mapping)}
                                                    >
                                                        <Pencil className="h-3.5 w-3.5 mr-1.5" />
                                                        Edit
                                                    </Button>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        className="h-8"
                                                        onClick={() => openWhatsAppDialog(mapping)}
                                                    >
                                                        <MessageSquare className="h-3.5 w-3.5 mr-1.5 text-green-600" />
                                                        WhatsApp
                                                    </Button>
                                                </div>
                                            </div>

                                            {/* Row 2: Ad / Targeting Description (single clean block, never duplicated) */}
                                            <div className="mt-3 rounded-md bg-muted/40 border border-border/60 px-3 py-2.5">
                                                {mapping.targeting_message?.trim() ? (
                                                    <p className="text-sm text-foreground whitespace-pre-wrap leading-relaxed">
                                                        {mapping.targeting_message.trim()}
                                                    </p>
                                                ) : (
                                                    <p className="text-xs text-muted-foreground italic">
                                                        No ad description added yet — click Edit to describe this campaign for your team.
                                                    </p>
                                                )}
                                            </div>

                                            {/* Row 3: Compact Footer — WhatsApp Status + Collapsible History */}
                                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                                                <div className="flex items-center gap-2">
                                                    <MessageSquare className="h-3.5 w-3.5 text-green-600 shrink-0" />
                                                    {mapping.whatsapp_template ? (
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <span>
                                                                WhatsApp:{" "}
                                                                <span className="font-medium text-foreground">
                                                                    {mapping.whatsapp_template.name}
                                                                </span>
                                                            </span>
                                                            {Boolean(mapping.whatsapp_auto_send) && (
                                                                <Badge
                                                                    variant="outline"
                                                                    className="text-[10px] bg-green-50 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-300 dark:border-green-800"
                                                                >
                                                                    <Zap className="h-2.5 w-2.5 mr-0.5" />
                                                                    Auto-send
                                                                </Badge>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <span>WhatsApp: Not configured</span>
                                                    )}
                                                </div>

                                                {pastVersionCount > 0 && (
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                                                        onClick={() => toggleHistory(mapping.id)}
                                                    >
                                                        <History className="h-3.5 w-3.5 mr-1.5" />
                                                        Past versions ({pastVersionCount})
                                                        {historyOpen ? (
                                                            <ChevronUp className="h-3.5 w-3.5 ml-1" />
                                                        ) : (
                                                            <ChevronDown className="h-3.5 w-3.5 ml-1" />
                                                        )}
                                                    </Button>
                                                )}
                                            </div>

                                            {/* Expandable Version History */}
                                            {historyOpen && versions.length > 0 && (
                                                <div className="mt-3 pt-3 border-t border-border/60">
                                                    <p className="text-[11px] font-medium text-muted-foreground mb-2.5">
                                                        Version history — edits apply to new leads automatically. Click &ldquo;Apply to past leads&rdquo; to retroactively relabel existing leads.
                                                    </p>
                                                    <ol className="space-y-2">
                                                        {versions.map((version) => (
                                                            <li
                                                                key={version.id}
                                                                className="flex items-start justify-between gap-3 rounded-md border border-border/50 bg-background px-3 py-2"
                                                            >
                                                                <div className="min-w-0 flex-1">
                                                                    <div className="flex items-center gap-2 flex-wrap">
                                                                        <span className="text-sm font-medium">
                                                                            {version.display_name}
                                                                        </span>
                                                                        {version.is_current && (
                                                                            <Badge className="text-[10px] px-1.5 py-0">
                                                                                Current
                                                                            </Badge>
                                                                        )}
                                                                        <span className="text-[11px] text-muted-foreground">
                                                                            {new Date(version.created_at).toLocaleDateString(undefined, {
                                                                                month: "short",
                                                                                day: "numeric",
                                                                                year: "numeric",
                                                                            })}
                                                                        </span>
                                                                    </div>
                                                                    {version.targeting_message?.trim() && (
                                                                        <p className="mt-1 text-xs text-muted-foreground line-clamp-2 whitespace-pre-wrap">
                                                                            {version.targeting_message.trim()}
                                                                        </p>
                                                                    )}
                                                                </div>
                                                                {!version.is_current && (
                                                                    <Button
                                                                        type="button"
                                                                        size="sm"
                                                                        variant="outline"
                                                                        className="h-7 px-2.5 text-xs shrink-0"
                                                                        disabled={applyingMappingId === mapping.id}
                                                                        onClick={() => applyVersion(mapping, version.id)}
                                                                    >
                                                                        {applyingMappingId === mapping.id &&
                                                                        selectedVersionByMapping[mapping.id] === version.id ? (
                                                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                                        ) : (
                                                                            "Apply to past leads"
                                                                        )}
                                                                    </Button>
                                                                )}
                                                            </li>
                                                        ))}
                                                    </ol>
                                                </div>
                                            )}
                                        </div>
                                    )
                                })}
                            </CardContent>
                        </Card>
                    ))}
                </div>
            )}

            {/* Edit display name + targeting message + language */}
            <Dialog open={editDialogOpen} onOpenChange={(open) => !open && closeEditDialog()}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Edit Campaign</DialogTitle>
                        <DialogDescription>
                            Sheet pattern:{" "}
                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
                                {editingMapping?.match_pattern}
                            </code>
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                        <div className="space-y-1.5">
                            <Label htmlFor="display-name">Display name</Label>
                            <Input
                                id="display-name"
                                value={editDisplayName}
                                onChange={(e) => setEditDisplayName(e.target.value)}
                                placeholder="e.g. Ford Down Payment (Spanish)"
                            />
                            <p className="text-xs text-muted-foreground">
                                Shown on leads and reports for new leads arriving after you save.
                            </p>
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="campaign-language">Lead language (Auto-SMS onboarding)</Label>
                            <Select
                                value={editLanguage}
                                onValueChange={(value) => setEditLanguage(value as CampaignLanguage)}
                            >
                                <SelectTrigger id="campaign-language">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="es">Spanish (ES)</SelectItem>
                                    <SelectItem value="en">English (EN)</SelectItem>
                                </SelectContent>
                            </Select>
                            <p className="text-xs text-muted-foreground">
                                New leads from this campaign inherit this language and receive their automatic welcome SMS in it.
                            </p>
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="targeting-message">Ad / targeting description</Label>
                            <Textarea
                                id="targeting-message"
                                value={editTargetingMessage}
                                onChange={(e) => setEditTargetingMessage(e.target.value)}
                                placeholder="Describe the ad copy, offer, or audience so your team has context on lead details…"
                                rows={4}
                                className="resize-y"
                            />
                        </div>
                        {(() => {
                            const pastVersions = (editingMapping?.versions ?? []).filter((version) => !version.is_current)
                            if (!editingMapping || pastVersions.length === 0) return null
                            return (
                                <div className="space-y-2 border-t pt-4">
                                    <Label>Apply an older name to past leads</Label>
                                    <Select
                                        value={selectedVersionByMapping[editingMapping.id] || pastVersions[0].id}
                                        onValueChange={(value) =>
                                            setSelectedVersionByMapping((prev) => ({
                                                ...prev,
                                                [editingMapping.id]: value,
                                            }))
                                        }
                                    >
                                        <SelectTrigger>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {pastVersions.map((version) => (
                                                <SelectItem key={version.id} value={version.id}>
                                                    {version.display_name}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        disabled={applyingMappingId === editingMapping.id}
                                        onClick={() => applyVersion(editingMapping)}
                                    >
                                        {applyingMappingId === editingMapping.id ? (
                                            <Loader2 className="h-4 w-4 animate-spin mr-2" />
                                        ) : null}
                                        Apply to past leads
                                    </Button>
                                </div>
                            )
                        })()}
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={closeEditDialog}>
                            Cancel
                        </Button>
                        <Button
                            onClick={saveEdit}
                            disabled={isSaving || !editDisplayName.trim()}
                        >
                            {isSaving ? (
                                <Loader2 className="h-4 w-4 animate-spin mr-2" />
                            ) : (
                                <Save className="h-4 w-4 mr-2" />
                            )}
                            Save
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* WhatsApp Template Dialog */}
            <Dialog open={whatsappDialogOpen} onOpenChange={setWhatsappDialogOpen}>
                <DialogContent className="sm:max-w-md w-[min(100%,calc(100vw-2rem))] max-h-[min(90vh,840px)] overflow-y-auto overflow-x-hidden gap-4 p-6 pr-12 sm:pr-14">
                    <DialogHeader className="pr-2 shrink-0">
                        <DialogTitle className="flex items-center gap-2">
                            <MessageSquare className="h-5 w-5 text-green-600" />
                            WhatsApp Template Settings
                        </DialogTitle>
                        <DialogDescription>
                            Configure WhatsApp template for campaign: <strong>{selectedMapping?.display_name}</strong>
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-4 py-2 min-w-0">
                        <div className="space-y-2 min-w-0">
                            <Label htmlFor="template">WhatsApp Template</Label>
                            <Select
                                value={selectedTemplateId ? selectedTemplateId : NO_WHATSAPP_TEMPLATE}
                                onValueChange={(v) =>
                                    setSelectedTemplateId(v === NO_WHATSAPP_TEMPLATE ? "" : v)
                                }
                            >
                                <SelectTrigger id="template" className="w-full max-w-full min-w-0">
                                    <SelectValue placeholder="Select a template..." />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value={NO_WHATSAPP_TEMPLATE}>No template</SelectItem>
                                    {templates.map((template) => (
                                        <SelectItem key={template.id} value={template.id}>
                                            {template.name}
                                            <span className="text-muted-foreground ml-2 text-xs">
                                                ({template.content_sid})
                                            </span>
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <p className="text-xs text-muted-foreground">
                                Select a pre-approved WhatsApp template to use for this campaign.
                            </p>
                            {templatesLoadError && (
                                <p className="text-xs text-destructive flex items-center gap-1">
                                    <AlertCircle className="h-3 w-3 shrink-0" />
                                    {templatesLoadError}
                                </p>
                            )}
                            {!templatesLoadError && templates.length === 0 && (
                                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
                                    <p className="font-medium">No templates in the database yet</p>
                                    <p className="mt-1 text-amber-900/90 dark:text-amber-100/90">
                                        Templates must be created in the CRM (they mirror your Twilio Content
                                        SIDs). Add one under{" "}
                                        <Link
                                            href="/settings/whatsapp-templates"
                                            className="underline font-medium text-amber-950 dark:text-amber-50"
                                            onClick={() => setWhatsappDialogOpen(false)}
                                        >
                                            Settings → WhatsApp Templates
                                        </Link>
                                        , or ask a Super Admin to add a global template.
                                    </p>
                                </div>
                            )}
                        </div>

                        <div className="rounded-lg border border-border bg-muted/20 p-4">
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                                <div className="space-y-0.5 min-w-0 flex-1">
                                    <Label htmlFor="auto-send" className="flex items-center gap-2">
                                        <Zap className="h-4 w-4 shrink-0 text-yellow-500" />
                                        Auto-send on new leads
                                    </Label>
                                    <p className="text-xs text-muted-foreground">
                                        Automatically send the template when a new lead matches this campaign.
                                    </p>
                                </div>
                                <div className="flex shrink-0 items-center sm:pl-2">
                                    <Switch
                                        id="auto-send"
                                        checked={autoSendEnabled}
                                        onCheckedChange={setAutoSendEnabled}
                                        disabled={
                                            !selectedTemplateId ||
                                            selectedTemplateId === NO_WHATSAPP_TEMPLATE
                                        }
                                    />
                                </div>
                            </div>
                        </div>

                        {autoSendEnabled &&
                            (!selectedTemplateId || selectedTemplateId === NO_WHATSAPP_TEMPLATE) && (
                            <p className="text-xs text-orange-600 flex items-center gap-1">
                                <AlertCircle className="h-3 w-3" />
                                Select a template to enable auto-send.
                            </p>
                        )}
                    </div>

                    <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-2 shrink-0 sm:space-x-0">
                        <Button
                            variant="outline"
                            className="w-full sm:w-auto shrink-0"
                            onClick={closeWhatsAppDialog}
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={saveWhatsAppSettings}
                            disabled={isSavingWhatsApp}
                            className="w-full sm:w-auto shrink-0 bg-green-600 hover:bg-green-700"
                        >
                            {isSavingWhatsApp ? (
                                <Loader2 className="h-4 w-4 animate-spin mr-2" />
                            ) : (
                                <Save className="h-4 w-4 mr-2" />
                            )}
                            Save
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
}

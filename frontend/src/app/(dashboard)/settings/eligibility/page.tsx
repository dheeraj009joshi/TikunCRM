"use client"

import * as React from "react"
import { Suspense } from "react"
import { useSearchParams } from "next/navigation"
import { Plus, Pencil, Trash2, Loader2, X, Sparkles } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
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
import { useAuthStore } from "@/stores/auth-store"
import { useOrgDealershipId } from "@/hooks/use-org-dealership"
import {
    EligibilityService,
    AUTO_FIELD_OPTIONS,
    getConfiguredDetailFields,
    type EligibilityCriterion,
    type CriterionConfig,
    type DetailFieldItem,
    type DetailFieldType,
    type DetailShowWhen,
    type EligibilityInputType,
    type EligibilityValueSource,
    type SelectOption,
} from "@/services/eligibility-service"

interface FormState {
    label: string
    description: string
    category: string
    weight: string
    input_type: EligibilityInputType
    value_source: EligibilityValueSource
    auto_field: string
    // number config
    method: "threshold" | "scaled"
    operator: "gte" | "lte" | "gt" | "lt" | "eq"
    threshold: string
    min: string
    max: string
    direction: "higher_better" | "lower_better"
    // select config
    options: SelectOption[]
    // multiple nested follow-up detail fields
    detail_fields: DetailFieldItem[]
    is_active: boolean
}

const emptyForm: FormState = {
    label: "",
    description: "",
    category: "General",
    weight: "10",
    input_type: "boolean",
    value_source: "manual",
    auto_field: "",
    method: "threshold",
    operator: "gte",
    threshold: "",
    min: "0",
    max: "10000",
    direction: "higher_better",
    options: [],
    detail_fields: [],
    is_active: true,
}

function buildConfig(form: FormState): CriterionConfig {
    let base: CriterionConfig = {}
    if (form.input_type === "number") {
        if (form.method === "scaled") {
            base = {
                method: "scaled",
                min: Number(form.min) || 0,
                max: Number(form.max) || 0,
                direction: form.direction,
            }
        } else {
            base = {
                method: "threshold",
                operator: form.operator,
                threshold: Number(form.threshold) || 0,
            }
        }
    } else if (form.input_type === "select") {
        base = { options: form.options }
    }

    const cleanedFields: DetailFieldItem[] = form.detail_fields
        .map((f, idx) => {
            const ft: DetailFieldType = f.field_type || "text"
            const opts =
                ft === "select"
                    ? (f.options || []).map((o) => o.trim()).filter(Boolean)
                    : undefined
            const baseField: DetailFieldItem = {
                id: f.id || `field_${idx + 1}`,
                label: (f.label || "").trim(),
                placeholder: (f.placeholder || "").trim() || undefined,
                field_type: ft,
                options: opts && opts.length > 0 ? opts : undefined,
                show_when: f.parent_field_id
                    ? undefined
                    : f.show_when || (form.input_type === "boolean" ? "when_met" : "when_answered"),
                show_for_options:
                    !f.parent_field_id && form.input_type === "select" && f.show_when === "when_options"
                        ? (f.show_for_options || []).filter(Boolean)
                        : undefined,
                parent_field_id: f.parent_field_id || undefined,
                parent_values:
                    f.parent_field_id && f.parent_values && f.parent_values.length > 0
                        ? f.parent_values.filter(Boolean)
                        : undefined,
            }
            return baseField
        })
        .filter((f) => f.label.length > 0)

    if (cleanedFields.length > 0) {
        base.detail_fields = cleanedFields
    }
    return base
}

function EligibilitySettingsInner() {
    const searchParams = useSearchParams()
    const { user } = useAuthStore()
    const orgDealershipId = useOrgDealershipId()
    const { isSuperAdmin, isDealershipAdmin, isDealershipOwner, isBdc } = useRole()
    const canManage = isSuperAdmin || isDealershipAdmin || isDealershipOwner || isBdc

    const [criteria, setCriteria] = React.useState<EligibilityCriterion[]>([])
    const [isLoading, setIsLoading] = React.useState(true)
    const [showDialog, setShowDialog] = React.useState(false)
    const [editing, setEditing] = React.useState<EligibilityCriterion | null>(null)
    const [form, setForm] = React.useState<FormState>(emptyForm)
    const [isSaving, setIsSaving] = React.useState(false)

    const dealershipIdFromQuery = searchParams.get("dealership_id")
    const contextDealershipId = React.useMemo(() => {
        if (isSuperAdmin && dealershipIdFromQuery) return dealershipIdFromQuery
        return orgDealershipId ?? user?.dealership_id ?? undefined
    }, [isSuperAdmin, dealershipIdFromQuery, orgDealershipId, user?.dealership_id])

    const load = React.useCallback(async () => {
        setIsLoading(true)
        try {
            setCriteria(await EligibilityService.listCriteria(contextDealershipId))
        } catch (e) {
            console.error("Failed to load criteria", e)
        } finally {
            setIsLoading(false)
        }
    }, [contextDealershipId])

    React.useEffect(() => {
        void load()
    }, [load])

    const setField = <K extends keyof FormState>(key: K, value: FormState[K]) =>
        setForm((prev) => ({ ...prev, [key]: value }))

    const openCreate = () => {
        setEditing(null)
        setForm(emptyForm)
        setShowDialog(true)
    }

    const openEdit = (c: EligibilityCriterion) => {
        const cfg = c.config || {}
        setEditing(c)
        setForm({
            label: c.label,
            description: c.description || "",
            category: c.category || "General",
            weight: String(c.weight ?? 0),
            input_type: c.input_type,
            value_source: c.value_source,
            auto_field: c.auto_field || "",
            method: cfg.method === "scaled" ? "scaled" : "threshold",
            operator: cfg.operator || "gte",
            threshold: cfg.threshold != null ? String(cfg.threshold) : "",
            min: cfg.min != null ? String(cfg.min) : "0",
            max: cfg.max != null ? String(cfg.max) : "10000",
            direction: cfg.direction === "lower_better" ? "lower_better" : "higher_better",
            options: cfg.options || [],
            detail_fields: getConfiguredDetailFields(cfg),
            is_active: c.is_active,
        })
        setShowDialog(true)
    }

    const handleSave = async () => {
        if (!form.label) return
        setIsSaving(true)
        try {
            const payload = {
                label: form.label,
                description: form.description || null,
                category: form.category || "General",
                weight: Number(form.weight) || 0,
                input_type: form.input_type,
                value_source: form.value_source,
                auto_field: form.value_source === "auto" ? form.auto_field || null : null,
                config: buildConfig(form),
                is_active: form.is_active,
            }
            if (editing) {
                await EligibilityService.updateCriterion(editing.id, payload)
            } else {
                await EligibilityService.createCriterion({
                    ...payload,
                    dealership_id: contextDealershipId || null,
                    display_order: criteria.length,
                })
            }
            setShowDialog(false)
            await load()
        } catch (e) {
            console.error("Failed to save criterion", e)
        } finally {
            setIsSaving(false)
        }
    }

    const handleDelete = async (c: EligibilityCriterion) => {
        if (!confirm(`Delete "${c.label}"? This removes it from all scores.`)) return
        try {
            await EligibilityService.deleteCriterion(c.id)
            await load()
        } catch (e) {
            console.error("Failed to delete criterion", e)
        }
    }

    const toggleActive = async (c: EligibilityCriterion) => {
        try {
            await EligibilityService.updateCriterion(c.id, { is_active: !c.is_active })
            await load()
        } catch (e) {
            console.error("Failed to toggle criterion", e)
        }
    }

    const addOption = () =>
        setField("options", [...form.options, { label: "", value: "", fraction: 1 }])
    const updateOption = (i: number, patch: Partial<SelectOption>) =>
        setField("options", form.options.map((o, idx) => (idx === i ? { ...o, ...patch } : o)))
    const removeOption = (i: number) =>
        setField("options", form.options.filter((_, idx) => idx !== i))

    const addDetailField = (parentFieldId?: string, defaultParentValues?: string[]) => {
        const defaultShowWhen: DetailShowWhen =
            form.input_type === "boolean" ? "when_met" : "when_answered"
        const newId = `f_${Date.now().toString(36)}_${form.detail_fields.length + 1}`
        const newField: DetailFieldItem = {
            id: newId,
            label: "",
            placeholder: "",
            field_type: "text",
            options: [],
            show_when: parentFieldId ? undefined : defaultShowWhen,
            show_for_options: [],
            parent_field_id: parentFieldId,
            parent_values: defaultParentValues ?? [],
        }
        if (parentFieldId) {
            // Insert right after parent and its existing children
            const parentIdx = form.detail_fields.findIndex((f) => f.id === parentFieldId)
            let insertAt = parentIdx + 1
            while (
                insertAt < form.detail_fields.length &&
                form.detail_fields[insertAt].parent_field_id === parentFieldId
            ) {
                insertAt++
            }
            const next = [...form.detail_fields]
            next.splice(insertAt, 0, newField)
            setField("detail_fields", next)
        } else {
            setField("detail_fields", [...form.detail_fields, newField])
        }
    }
    const updateDetailField = (i: number, patch: Partial<DetailFieldItem>) =>
        setField(
            "detail_fields",
            form.detail_fields.map((f, idx) => (idx === i ? { ...f, ...patch } : f))
        )
    const removeDetailField = (i: number) => {
        const targetId = form.detail_fields[i]?.id
        // Also remove any child sub-fields triggered by this field
        setField(
            "detail_fields",
            form.detail_fields.filter(
                (f, idx) => idx !== i && (!targetId || f.parent_field_id !== targetId)
            )
        )
    }
    const toggleDetailOption = (fieldIdx: number, optValue: string) => {
        const cur = form.detail_fields[fieldIdx]?.show_for_options ?? []
        const next = cur.includes(optValue)
            ? cur.filter((v) => v !== optValue)
            : [...cur, optValue]
        updateDetailField(fieldIdx, { show_for_options: next })
    }
    const toggleParentTriggerValue = (fieldIdx: number, optValue: string) => {
        const cur = form.detail_fields[fieldIdx]?.parent_values ?? []
        const next = cur.includes(optValue)
            ? cur.filter((v) => v !== optValue)
            : [...cur, optValue]
        updateDetailField(fieldIdx, { parent_values: next })
    }

    if (isLoading) {
        return (
            <div className="flex h-[40vh] items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
        )
    }

    return (
        <div className="space-y-6 max-w-3xl">
            <div className="flex items-end justify-between">
                <div>
                    <h1 className="text-2xl font-bold tracking-tight">Eligibility Criteria</h1>
                    <p className="text-muted-foreground">
                        Define the weighted factors that make up the Trust Score for leads, customers, and guests.
                        Add any criterion and it appears automatically wherever the score is shown.
                    </p>
                </div>
                {canManage && (
                    <Button onClick={openCreate}>
                        <Plus className="h-4 w-4" />
                        Add Criterion
                    </Button>
                )}
            </div>

            <Card>
                <CardContent className="p-0">
                    {criteria.length === 0 ? (
                        <div className="py-12 text-center text-sm text-muted-foreground">
                            No criteria yet. Add your first one to start scoring.
                        </div>
                    ) : (
                        <div className="divide-y">
                            {criteria.map((c) => (
                                <div key={c.id} className="flex items-center gap-3 px-4 py-3 hover:bg-muted/30">
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <p className="font-medium text-sm">{c.label}</p>
                                            <Badge variant="secondary" className="text-[10px]">{c.category}</Badge>
                                            <Badge variant="outline" className="text-[10px]">{c.input_type}</Badge>
                                            {c.value_source === "auto" && (
                                                <Badge variant="outline" className="text-[10px]">
                                                    <Sparkles className="h-3 w-3 mr-1" />auto: {c.auto_field}
                                                </Badge>
                                            )}
                                            {(() => {
                                                const dfs = getConfiguredDetailFields(c.config)
                                                if (dfs.length === 0) return null
                                                return (
                                                    <Badge variant="outline" className="text-[10px] border-blue-200 bg-blue-50/70 text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300">
                                                        +{dfs.length} follow-up{dfs.length > 1 ? "s" : ""}: {dfs.map((d) => d.label).join(" · ")}
                                                    </Badge>
                                                )
                                            })()}
                                            {!c.is_active && <Badge variant="destructive" className="text-[10px]">Inactive</Badge>}
                                        </div>
                                        {c.description && <p className="text-xs text-muted-foreground mt-0.5">{c.description}</p>}
                                    </div>
                                    <div className="flex items-center gap-3 shrink-0">
                                        <span className="text-xs font-semibold tabular-nums">wt {Number(c.weight)}</span>
                                        {canManage && (
                                            <>
                                                <Switch checked={c.is_active} onCheckedChange={() => toggleActive(c)} />
                                                <Button variant="ghost" size="icon" onClick={() => openEdit(c)}>
                                                    <Pencil className="h-3.5 w-3.5" />
                                                </Button>
                                                <Button variant="ghost" size="icon" onClick={() => handleDelete(c)}>
                                                    <Trash2 className="h-3.5 w-3.5 text-destructive" />
                                                </Button>
                                            </>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </CardContent>
            </Card>

            <Dialog open={showDialog} onOpenChange={setShowDialog}>
                <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>{editing ? "Edit Criterion" : "New Criterion"}</DialogTitle>
                        <DialogDescription>
                            Configure how this factor is captured and how much it contributes to the score.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4">
                        <div className="space-y-2">
                            <Label>Label</Label>
                            <Input value={form.label} onChange={(e) => setField("label", e.target.value)} placeholder="e.g. Valid driver's license" />
                        </div>
                        <div className="space-y-2">
                            <Label>Description (optional)</Label>
                            <Textarea value={form.description} onChange={(e) => setField("description", e.target.value)} rows={2} />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-2">
                                <Label>Category</Label>
                                <Input value={form.category} onChange={(e) => setField("category", e.target.value)} placeholder="e.g. Finance" />
                            </div>
                            <div className="space-y-2">
                                <Label>Weight (max points)</Label>
                                <Input type="number" value={form.weight} onChange={(e) => setField("weight", e.target.value)} />
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-2">
                                <Label>Input type</Label>
                                <Select value={form.input_type} onValueChange={(v) => setField("input_type", v as EligibilityInputType)}>
                                    <SelectTrigger><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="boolean">Yes / No checkbox</SelectItem>
                                        <SelectItem value="number">Number</SelectItem>
                                        <SelectItem value="select">Dropdown</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="space-y-2">
                                <Label>Value source</Label>
                                <Select value={form.value_source} onValueChange={(v) => setField("value_source", v as EligibilityValueSource)}>
                                    <SelectTrigger><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="manual">Manual (rep fills it)</SelectItem>
                                        <SelectItem value="auto">Auto (from data)</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>

                        {form.value_source === "auto" && (
                            <div className="space-y-2">
                                <Label>Auto field</Label>
                                <Select value={form.auto_field} onValueChange={(v) => setField("auto_field", v)}>
                                    <SelectTrigger><SelectValue placeholder="Select data field" /></SelectTrigger>
                                    <SelectContent>
                                        {AUTO_FIELD_OPTIONS.map((o) => (
                                            <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <p className="text-xs text-muted-foreground">Auto value can still be overridden manually on each record.</p>
                            </div>
                        )}

                        {form.input_type === "number" && (
                            <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
                                <div className="space-y-2">
                                    <Label className="text-sm">Numeric scoring</Label>
                                    <p className="text-xs text-muted-foreground">
                                        {form.method === "threshold"
                                            ? "Threshold: full points if the value meets the operator, otherwise zero."
                                            : "Scaled: points scale proportionally between min and max."}
                                    </p>
                                    <Select value={form.method} onValueChange={(v) => setField("method", v as "threshold" | "scaled")}>
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="threshold">Threshold (all-or-nothing)</SelectItem>
                                            <SelectItem value="scaled">Scaled (proportional)</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                                {form.method === "threshold" ? (
                                    <div className="grid grid-cols-2 gap-3">
                                        <div className="space-y-2">
                                            <Label>Operator</Label>
                                            <Select value={form.operator} onValueChange={(v) => setField("operator", v as FormState["operator"])}>
                                                <SelectTrigger><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="gte">≥ at least</SelectItem>
                                                    <SelectItem value="gt">&gt; greater than</SelectItem>
                                                    <SelectItem value="lte">≤ at most</SelectItem>
                                                    <SelectItem value="lt">&lt; less than</SelectItem>
                                                    <SelectItem value="eq">= equals</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Threshold</Label>
                                            <Input type="number" value={form.threshold} onChange={(e) => setField("threshold", e.target.value)} placeholder="e.g. 2000" />
                                        </div>
                                    </div>
                                ) : (
                                    <div className="grid grid-cols-3 gap-3">
                                        <div className="space-y-2">
                                            <Label>Min</Label>
                                            <Input type="number" value={form.min} onChange={(e) => setField("min", e.target.value)} />
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Max</Label>
                                            <Input type="number" value={form.max} onChange={(e) => setField("max", e.target.value)} />
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Direction</Label>
                                            <Select value={form.direction} onValueChange={(v) => setField("direction", v as FormState["direction"])}>
                                                <SelectTrigger><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="higher_better">Higher is better</SelectItem>
                                                    <SelectItem value="lower_better">Lower is better</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {form.input_type === "select" && (
                            <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
                                <div className="flex items-center justify-between">
                                    <div>
                                        <Label className="text-sm">Dropdown options</Label>
                                        <p className="text-xs text-muted-foreground">
                                            Each option earns <span className="font-medium">weight × fraction</span> points. Use 1 for full credit, 0.5 for half, etc.
                                        </p>
                                    </div>
                                    <Button type="button" variant="outline" size="sm" onClick={addOption}>
                                        <Plus className="h-3.5 w-3.5" /> Add
                                    </Button>
                                </div>

                                {form.options.length === 0 ? (
                                    <p className="rounded-md border border-dashed py-4 text-center text-xs text-muted-foreground">
                                        No options yet. Add one to get started.
                                    </p>
                                ) : (
                                    <div className="space-y-2">
                                        <div className="grid grid-cols-[1fr_5rem_4rem_2rem] items-center gap-2 px-1 text-[11px] font-medium uppercase text-muted-foreground">
                                            <span>Option</span>
                                            <span className="text-center">Fraction</span>
                                            <span className="text-center">Points</span>
                                            <span />
                                        </div>
                                        {form.options.map((opt, i) => {
                                            const pts = (Number(form.weight) || 0) * (Number(opt.fraction) || 0)
                                            return (
                                                <div key={i} className="grid grid-cols-[1fr_5rem_4rem_2rem] items-center gap-2">
                                                    <Input
                                                        className="h-9"
                                                        placeholder="e.g. Employed"
                                                        value={opt.label}
                                                        onChange={(e) => updateOption(i, { label: e.target.value, value: opt.value || e.target.value.toLowerCase().replace(/\s+/g, "_") })}
                                                    />
                                                    <Input
                                                        className="h-9 text-center"
                                                        type="number"
                                                        step="0.1"
                                                        min="0"
                                                        max="1"
                                                        placeholder="0–1"
                                                        value={opt.fraction}
                                                        onChange={(e) => updateOption(i, { fraction: Number(e.target.value) })}
                                                    />
                                                    <span className="text-center text-xs font-semibold tabular-nums text-muted-foreground">
                                                        {pts ? pts.toFixed(0) : "0"}
                                                    </span>
                                                    <Button type="button" variant="ghost" size="icon" className="h-8 w-8" onClick={() => removeOption(i)}>
                                                        <X className="h-4 w-4" />
                                                    </Button>
                                                </div>
                                            )
                                        })}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
                            <div className="flex items-center justify-between gap-3">
                                <div>
                                    <Label className="text-sm">Nested follow-up fields</Label>
                                    <p className="text-xs text-muted-foreground">
                                        Add one or more follow-up questions under this item (e.g. Year/Make/Model, Miles, Payoff, or License state).
                                    </p>
                                </div>
                                <Button type="button" variant="outline" size="sm" onClick={() => addDetailField()}>
                                    <Plus className="h-3.5 w-3.5" /> Add field
                                </Button>
                            </div>

                            {form.detail_fields.length === 0 ? (
                                <p className="rounded-md border border-dashed py-3 text-center text-xs text-muted-foreground">
                                    No follow-up fields yet. Click &ldquo;Add field&rdquo; to ask for extra details.
                                </p>
                            ) : (
                                <div className="space-y-3">
                                    {form.detail_fields.map((df, i) => {
                                        const isChild = Boolean(df.parent_field_id)
                                        const parentField = isChild
                                            ? form.detail_fields.find((p) => p.id === df.parent_field_id)
                                            : undefined
                                        const fieldType: DetailFieldType = df.field_type || "text"
                                        const showWhenValue: DetailShowWhen =
                                            df.show_when ||
                                            (form.input_type === "boolean" ? "when_met" : "when_answered")
                                        return (
                                            <div
                                                key={df.id}
                                                className={`space-y-2.5 rounded-md border bg-background p-3 ${
                                                    isChild ? "ml-4 border-l-2 border-l-blue-500 bg-blue-50/20 dark:bg-blue-950/10" : ""
                                                }`}
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                                                        {isChild
                                                            ? `Triggered sub-field (under ${parentField?.label || "parent"})`
                                                            : `Follow-up #${form.detail_fields.slice(0, i + 1).filter((x) => !x.parent_field_id).length}`}
                                                    </span>
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="icon"
                                                        className="h-6 w-6"
                                                        onClick={() => removeDetailField(i)}
                                                    >
                                                        <X className="h-3.5 w-3.5" />
                                                    </Button>
                                                </div>

                                                {/* Parent trigger selector for conditional sub-fields */}
                                                {isChild && parentField && (
                                                    <div className="space-y-1.5 rounded bg-muted/40 p-2">
                                                        <Label className="text-[11px] text-muted-foreground">
                                                            Trigger when &ldquo;{parentField.label || "parent"}&rdquo; is:
                                                        </Label>
                                                        {(parentField.options || []).filter((o) => o.trim()).length > 0 ? (
                                                            <div className="flex flex-wrap gap-1.5">
                                                                {(parentField.options || [])
                                                                    .map((o) => o.trim())
                                                                    .filter(Boolean)
                                                                    .map((opt) => {
                                                                        const selected = (df.parent_values || []).includes(opt)
                                                                        return (
                                                                            <button
                                                                                key={opt}
                                                                                type="button"
                                                                                onClick={() => toggleParentTriggerValue(i, opt)}
                                                                                className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                                                                                    selected
                                                                                        ? "border-primary bg-primary text-primary-foreground"
                                                                                        : "border-border bg-background text-muted-foreground hover:bg-muted"
                                                                                }`}
                                                                            >
                                                                                {opt}
                                                                            </button>
                                                                        )
                                                                    })}
                                                            </div>
                                                        ) : (
                                                            <p className="text-[11px] text-muted-foreground">
                                                                Shows whenever &ldquo;{parentField.label || "parent"}&rdquo; has any value.
                                                            </p>
                                                        )}
                                                    </div>
                                                )}

                                                <div className="grid grid-cols-[1fr_8.5rem] gap-2.5">
                                                    <div className="space-y-1.5">
                                                        <Label className="text-xs">Question / label</Label>
                                                        <Input
                                                            className="h-8 text-xs"
                                                            value={df.label}
                                                            onChange={(e) => updateDetailField(i, { label: e.target.value })}
                                                            placeholder={
                                                                isChild
                                                                    ? "e.g. Payoff Amount / Financing Bank"
                                                                    : "e.g. Year, Make, Model / Status"
                                                            }
                                                        />
                                                    </div>
                                                    <div className="space-y-1.5">
                                                        <Label className="text-xs">Answer type</Label>
                                                        <Select
                                                            value={fieldType}
                                                            onValueChange={(v) =>
                                                                updateDetailField(i, { field_type: v as DetailFieldType })
                                                            }
                                                        >
                                                            <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                                                            <SelectContent>
                                                                <SelectItem value="text">Text input</SelectItem>
                                                                <SelectItem value="number">Number</SelectItem>
                                                                <SelectItem value="select">Preset options</SelectItem>
                                                            </SelectContent>
                                                        </Select>
                                                    </div>
                                                </div>

                                                {fieldType === "select" && (
                                                    <div className="space-y-1.5">
                                                        <Label className="text-xs">Preset options (comma-separated)</Label>
                                                        <Input
                                                            className="h-8 text-xs"
                                                            value={(df.options || []).join(", ")}
                                                            onChange={(e) =>
                                                                updateDetailField(i, {
                                                                    options: e.target.value.split(",").map((s) => s.trimStart()),
                                                                })
                                                            }
                                                            placeholder="e.g. Paid, Owed"
                                                        />
                                                    </div>
                                                )}

                                                <div className={isChild ? "space-y-1.5" : "grid grid-cols-2 gap-2.5"}>
                                                    <div className="space-y-1.5">
                                                        <Label className="text-xs">Placeholder example</Label>
                                                        <Input
                                                            className="h-8 text-xs"
                                                            value={df.placeholder || ""}
                                                            onChange={(e) => updateDetailField(i, { placeholder: e.target.value })}
                                                            placeholder={
                                                                fieldType === "number"
                                                                    ? "e.g. 12500"
                                                                    : "e.g. 2015 Toyota Corolla"
                                                            }
                                                        />
                                                    </div>
                                                    {!isChild && (
                                                        <div className="space-y-1.5">
                                                            <Label className="text-xs">When to show</Label>
                                                            <Select
                                                                value={showWhenValue}
                                                                onValueChange={(v) =>
                                                                    updateDetailField(i, { show_when: v as DetailShowWhen })
                                                                }
                                                            >
                                                                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                                                                <SelectContent>
                                                                    {form.input_type === "boolean" && (
                                                                        <>
                                                                            <SelectItem value="when_met">When checked (Yes)</SelectItem>
                                                                            <SelectItem value="always">Always visible</SelectItem>
                                                                        </>
                                                                    )}
                                                                    {form.input_type === "select" && (
                                                                        <>
                                                                            <SelectItem value="when_answered">When any option selected</SelectItem>
                                                                            <SelectItem value="when_met">When positive / scored option</SelectItem>
                                                                            <SelectItem value="when_options">Only for specific option(s)</SelectItem>
                                                                            <SelectItem value="always">Always visible</SelectItem>
                                                                        </>
                                                                    )}
                                                                    {form.input_type === "number" && (
                                                                        <>
                                                                            <SelectItem value="when_answered">When any number entered</SelectItem>
                                                                            <SelectItem value="when_met">When threshold is met</SelectItem>
                                                                            <SelectItem value="always">Always visible</SelectItem>
                                                                        </>
                                                                    )}
                                                                </SelectContent>
                                                            </Select>
                                                        </div>
                                                    )}
                                                </div>

                                                {!isChild && form.input_type === "select" && showWhenValue === "when_options" && (
                                                    <div className="space-y-1.5 pt-1">
                                                        <Label className="text-[11px] text-muted-foreground">
                                                            Show this follow-up when rep selects:
                                                        </Label>
                                                        {form.options.length === 0 ? (
                                                            <p className="text-[11px] text-amber-600">
                                                                Add dropdown options above first so you can pick which ones trigger this field.
                                                            </p>
                                                        ) : (
                                                            <div className="flex flex-wrap gap-1.5">
                                                                {form.options
                                                                    .filter((o) => o.value || o.label)
                                                                    .map((opt) => {
                                                                        const optVal = opt.value || opt.label
                                                                        const selected = (df.show_for_options || []).includes(optVal)
                                                                        return (
                                                                            <button
                                                                                key={optVal}
                                                                                type="button"
                                                                                onClick={() => toggleDetailOption(i, optVal)}
                                                                                className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                                                                                    selected
                                                                                        ? "border-primary bg-primary text-primary-foreground"
                                                                                        : "border-border bg-muted/40 text-muted-foreground hover:bg-muted"
                                                                                }`}
                                                                            >
                                                                                {opt.label || optVal}
                                                                            </button>
                                                                        )
                                                                    })}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}

                                                {/* Allow any follow-up (especially preset options) to trigger nested sub-fields */}
                                                {!isChild && (
                                                    <div className="pt-1">
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="sm"
                                                            className="h-7 px-2 text-xs text-primary hover:text-primary"
                                                            onClick={() => {
                                                                const opts = (df.options || []).map((o) => o.trim()).filter(Boolean)
                                                                addDetailField(df.id, opts.length > 0 ? [opts[opts.length - 1]] : [])
                                                            }}
                                                        >
                                                            <Plus className="h-3 w-3 mr-1" />
                                                            Add triggered sub-field
                                                        </Button>
                                                    </div>
                                                )}
                                            </div>
                                        )
                                    })}
                                </div>
                            )}
                        </div>

                        <div className="flex items-center justify-between">
                            <Label>Active</Label>
                            <Switch checked={form.is_active} onCheckedChange={(v) => setField("is_active", v)} />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setShowDialog(false)}>Cancel</Button>
                        <Button onClick={handleSave} disabled={isSaving || !form.label}>
                            {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                            {editing ? "Save Changes" : "Create Criterion"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
}

export default function EligibilitySettingsPage() {
    return (
        <Suspense
            fallback={
                <div className="flex h-[40vh] items-center justify-center">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
            }
        >
            <EligibilitySettingsInner />
        </Suspense>
    )
}

"use client"

import * as React from "react"
import {
    Loader2,
    Gauge,
    CheckCircle2,
    CornerDownRight,
    Plus,
    Send,
    ClipboardCheck,
    Pencil,
} from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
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
    EligibilityService,
    getConfiguredDetailFields,
    isDetailFieldParentSatisfied,
    formatItemDetailsText,
    type EligibilityAssessment,
    type AssessmentItemState,
    type DetailFieldItem,
    type EligibilityEntityType,
} from "@/services/eligibility-service"

interface EligibilityPanelProps {
    entityType: EligibilityEntityType
    entityId: string
    readOnly?: boolean
    title?: string
    /** Compact / frameless mode for embedding inside the slide-over Call Sheet. */
    variant?: "card" | "sheet"
    /** Show the one-click "Log Summary to Timeline" footer (for leads/guests). */
    showLogSummary?: boolean
    /** When provided, called with the latest total score after every change. */
    onScoreChange?: (score: number) => void
    /** Called whenever the full assessment changes (so parent summary strip stays in sync). */
    onAssessmentChange?: (assessment: EligibilityAssessment) => void
    /** Called after a qualification summary note is logged to the timeline. */
    onSummaryLogged?: () => void
    className?: string
}

function scoreColor(score: number): string {
    if (score >= 70) return "text-emerald-600 dark:text-emerald-400"
    if (score >= 40) return "text-amber-600 dark:text-amber-400"
    return "text-rose-600 dark:text-rose-400"
}

function scoreBand(score: number): string {
    if (score >= 70) return "High"
    if (score >= 40) return "Medium"
    return "Low"
}

function ScoreGauge({ score, compact = false }: { score: number; compact?: boolean }) {
    const pct = Math.max(0, Math.min(100, score))
    const radius = 42
    const circumference = 2 * Math.PI * radius
    const offset = circumference - (pct / 100) * circumference
    return (
        <div className={compact ? "relative h-16 w-16 shrink-0" : "relative h-24 w-24 shrink-0"}>
            <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
                <circle cx="50" cy="50" r={radius} fill="none" strokeWidth="9" className="stroke-muted" />
                <circle
                    cx="50"
                    cy="50"
                    r={radius}
                    fill="none"
                    strokeWidth="9"
                    strokeLinecap="round"
                    className={`${scoreColor(score)} transition-all duration-500`}
                    stroke="currentColor"
                    strokeDasharray={circumference}
                    strokeDashoffset={offset}
                />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className={`${compact ? "text-lg" : "text-2xl"} font-bold leading-none ${scoreColor(score)}`}>
                    {Math.round(score)}
                </span>
                <span className="text-[9px] uppercase text-muted-foreground mt-0.5">{scoreBand(score)}</span>
            </div>
        </div>
    )
}

/** Resolve human-readable answer text for a single criterion (for summary chips & progress). */
export function formatItemAnswer(item: AssessmentItemState): { answer: string | null; detail: string } {
    const val = (item.value ?? {}) as Record<string, unknown>
    const detail = formatItemDetailsText(item.config, val)
    let answer: string | null = null

    if (item.input_type === "boolean") {
        if (item.is_met) answer = "Yes"
        else if (detail) answer = "No"
    } else if (item.input_type === "select") {
        const optVal = val.option
        if (optVal != null && String(optVal).trim() !== "") {
            const match = (item.config.options ?? []).find((o) => String(o.value) === String(optVal))
            answer = match?.label || String(optVal)
        }
    } else if (item.input_type === "number") {
        const raw =
            val.number != null
                ? Number(val.number)
                : !item.is_override && typeof item.auto_value === "number"
                  ? item.auto_value
                  : null
        if (raw != null && !Number.isNaN(raw)) {
            const isMoney =
                item.auto_field === "down_payment" || item.label.toLowerCase().includes("down")
            answer = isMoney ? `$${raw.toLocaleString()}` : raw.toLocaleString()
        }
    }
    return { answer, detail }
}

/** Check whether a specific nested follow-up field should be visible right now. */
function shouldShowDetailField(
    item: AssessmentItemState,
    field: DetailFieldItem,
    existingText: string
): boolean {
    if (existingText.trim().length > 0) return true
    const mode = field.show_when || (item.input_type === "boolean" ? "when_met" : "when_answered")
    if (mode === "always") return true

    if (item.input_type === "boolean") {
        return item.is_met
    }

    if (item.input_type === "select") {
        const opt = typeof item.value?.option === "string" ? item.value.option : ""
        if (!opt) return false
        if (mode === "when_answered") return true
        if (mode === "when_options") {
            const allowed = field.show_for_options || []
            return allowed.includes(opt)
        }
        // when_met: scored option OR positive selection
        return item.is_met || !["no", "n", "none", "false", "0"].includes(opt.trim().toLowerCase())
    }

    if (item.input_type === "number") {
        const num = item.value?.number ?? (!item.is_override ? item.auto_value : null)
        const hasNum = num != null && String(num).trim() !== ""
        if (mode === "when_answered") return hasNum
        return item.is_met
    }

    return item.is_met
}

/** Resolve all nested follow-up fields for an item (configured multi-fields OR smart defaults). */
function resolveDetailFieldsForItem(item: AssessmentItemState): DetailFieldItem[] {
    const configured = getConfiguredDetailFields(item.config)
    if (configured.length > 0) return configured

    const lower = item.label.toLowerCase()
    if (lower.includes("license")) {
        return [
            {
                id: "default",
                label: "Where is the license from?",
                placeholder: "e.g. Georgia, Mexico, Passport...",
                show_when: "when_met",
            },
        ]
    }
    if (lower.includes("trade")) {
        return [
            {
                id: "default",
                label: "What vehicle are they trading in?",
                placeholder: "e.g. 2019 Honda Civic, 68k mi, runs well",
                show_when: "when_met",
            },
        ]
    }
    return []
}

function getDetailValue(item: AssessmentItemState, fieldId: string, isSingleField: boolean): string {
    const val = (item.value ?? {}) as Record<string, unknown>
    const map =
        val.details && typeof val.details === "object"
            ? (val.details as Record<string, unknown>)
            : null
    if (map && typeof map[fieldId] === "string") {
        return map[fieldId] as string
    }
    if ((fieldId === "default" || isSingleField) && typeof val.detail === "string") {
        return val.detail
    }
    return ""
}

function NumberCriterionInput({
    item,
    readOnly,
    isSaving,
    onCommit,
}: {
    item: AssessmentItemState
    readOnly: boolean
    isSaving: boolean
    onCommit: (value: number) => void
}) {
    const initial =
        (item.value?.number as number | undefined) ??
        (typeof item.auto_value === "number" ? item.auto_value : undefined)
    const [localValue, setLocalValue] = React.useState(initial?.toString() ?? "")
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

    React.useEffect(() => {
        const next =
            (item.value?.number as number | undefined) ??
            (typeof item.auto_value === "number" ? item.auto_value : undefined)
        setLocalValue(next?.toString() ?? "")
    }, [item.criterion_id, item.value?.number, item.auto_value])

    React.useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current)
    }, [])

    const scheduleCommit = (raw: string) => {
        if (timerRef.current) clearTimeout(timerRef.current)
        if (raw.trim() === "") return
        const parsed = Number(raw)
        if (Number.isNaN(parsed)) return
        timerRef.current = setTimeout(() => onCommit(parsed), 500)
    }

    return (
        <Input
            type="number"
            disabled={readOnly || isSaving}
            value={localValue}
            className="mt-2 h-8 w-44"
            placeholder="Enter value"
            onChange={(e) => {
                setLocalValue(e.target.value)
                scheduleCommit(e.target.value)
            }}
            onBlur={(e) => {
                if (timerRef.current) clearTimeout(timerRef.current)
                const raw = e.target.value
                if (raw.trim() === "") return
                const parsed = Number(raw)
                if (!Number.isNaN(parsed)) onCommit(parsed)
            }}
        />
    )
}

function NestedDetailInput({
    criterionId,
    initialValue,
    label,
    placeholder,
    fieldType = "text",
    options,
    depth = 0,
    readOnly,
    isSaving,
    onCommit,
}: {
    criterionId: string
    initialValue: string
    label: string
    placeholder: string
    fieldType?: "text" | "number" | "select"
    options?: string[]
    depth?: number
    readOnly: boolean
    isSaving: boolean
    onCommit: (detail: string) => void
}) {
    const [localDetail, setLocalDetail] = React.useState(initialValue)
    const lastCommittedRef = React.useRef(initialValue)
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

    React.useEffect(() => {
        setLocalDetail(initialValue)
        lastCommittedRef.current = initialValue
    }, [criterionId, initialValue])

    React.useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current)
    }, [])

    const flushCommit = (val: string) => {
        if (timerRef.current) clearTimeout(timerRef.current)
        const trimmed = val.trim()
        if (trimmed === lastCommittedRef.current.trim()) return
        lastCommittedRef.current = trimmed
        onCommit(trimmed)
    }

    const scheduleCommit = (val: string) => {
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => flushCommit(val), 600)
    }

    const indentClass =
        depth > 0
            ? "mt-2 ml-4 border-l-2 border-blue-400/50 pl-3"
            : "mt-2.5 ml-1 border-l-2 border-primary/35 pl-3"

    const cleanOptions = (options ?? []).map((o) => o.trim()).filter(Boolean)

    return (
        <div className={indentClass}>
            <label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground mb-1">
                <CornerDownRight className="h-3 w-3 text-primary/70 shrink-0" />
                <span>{label}</span>
                {isSaving && <Loader2 className="h-2.5 w-2.5 animate-spin ml-1" />}
            </label>
            {fieldType === "select" && cleanOptions.length > 0 ? (
                cleanOptions.length <= 5 ? (
                    <div className="flex flex-wrap gap-1.5">
                        {cleanOptions.map((opt) => {
                            const active = localDetail.trim().toLowerCase() === opt.toLowerCase()
                            return (
                                <button
                                    key={opt}
                                    type="button"
                                    disabled={readOnly}
                                    onClick={() => {
                                        const next = active ? "" : opt
                                        setLocalDetail(next)
                                        lastCommittedRef.current = next
                                        onCommit(next)
                                    }}
                                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                                        active
                                            ? "border-primary bg-primary text-primary-foreground shadow-xs"
                                            : "border-border bg-background text-foreground hover:bg-muted"
                                    }`}
                                >
                                    {opt}
                                </button>
                            )
                        })}
                    </div>
                ) : (
                    <Select
                        disabled={readOnly}
                        value={localDetail}
                        onValueChange={(v) => {
                            setLocalDetail(v)
                            lastCommittedRef.current = v
                            onCommit(v)
                        }}
                    >
                        <SelectTrigger className="h-8 w-52 text-xs bg-background">
                            <SelectValue placeholder={placeholder || "Select option..."} />
                        </SelectTrigger>
                        <SelectContent>
                            {cleanOptions.map((opt) => (
                                <SelectItem key={opt} value={opt}>
                                    {opt}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                )
            ) : (
                <Input
                    type={fieldType === "number" ? "number" : "text"}
                    disabled={readOnly}
                    value={localDetail}
                    placeholder={placeholder}
                    className="h-8 text-xs bg-background"
                    onChange={(e) => {
                        setLocalDetail(e.target.value)
                        scheduleCommit(e.target.value)
                    }}
                    onBlur={(e) => flushCommit(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") {
                            e.currentTarget.blur()
                        }
                    }}
                />
            )}
        </div>
    )
}

export function EligibilityPanel({
    entityType,
    entityId,
    readOnly = false,
    title = "Trust Score & Qualification",
    variant = "card",
    showLogSummary = false,
    onScoreChange,
    onAssessmentChange,
    onSummaryLogged,
    className,
}: EligibilityPanelProps) {
    const [assessment, setAssessment] = React.useState<EligibilityAssessment | null>(null)
    const [isLoading, setIsLoading] = React.useState(true)
    const [savingId, setSavingId] = React.useState<string | null>(null)
    const [openDetailIds, setOpenDetailIds] = React.useState<Set<string>>(new Set())
    const [extraNote, setExtraNote] = React.useState("")
    const [isLoggingSummary, setIsLoggingSummary] = React.useState(false)
    const [loggedSuccess, setLoggedSuccess] = React.useState(false)

    const onScoreChangeRef = React.useRef(onScoreChange)
    onScoreChangeRef.current = onScoreChange
    const onAssessmentChangeRef = React.useRef(onAssessmentChange)
    onAssessmentChangeRef.current = onAssessmentChange

    const load = React.useCallback(async () => {
        setIsLoading(true)
        try {
            const data = await EligibilityService.getAssessment(entityType, entityId)
            setAssessment(data)
            onScoreChangeRef.current?.(data.total_score)
            onAssessmentChangeRef.current?.(data)
        } catch (e) {
            console.error("Failed to load eligibility assessment", e)
        } finally {
            setIsLoading(false)
        }
    }, [entityType, entityId])

    React.useEffect(() => {
        void load()
    }, [load])

    const commit = async (
        criterionId: string,
        payload: { is_met?: boolean; value?: Record<string, unknown> | null }
    ) => {
        if (readOnly) return
        setSavingId(criterionId)
        try {
            const updated = await EligibilityService.setItem(entityType, entityId, criterionId, {
                ...payload,
                is_override: true,
            })
            setAssessment(updated)
            onScoreChangeRef.current?.(updated.total_score)
            onAssessmentChangeRef.current?.(updated)
        } catch (e) {
            console.error("Failed to update criterion", e)
        } finally {
            setSavingId(null)
        }
    }

    const handleLogSummary = async () => {
        if (readOnly || isLoggingSummary) return
        setIsLoggingSummary(true)
        setLoggedSuccess(false)
        try {
            await EligibilityService.logSummary(entityType, entityId, extraNote)
            setExtraNote("")
            setLoggedSuccess(true)
            onSummaryLogged?.()
            setTimeout(() => setLoggedSuccess(false), 3000)
        } catch (e) {
            console.error("Failed to log qualification summary", e)
        } finally {
            setIsLoggingSummary(false)
        }
    }

    const grouped = React.useMemo(() => {
        const map = new Map<string, AssessmentItemState[]>()
        for (const item of assessment?.items ?? []) {
            const arr = map.get(item.category) ?? []
            arr.push(item)
            map.set(item.category, arr)
        }
        return Array.from(map.entries())
    }, [assessment])

    const summaryItems = React.useMemo(() => {
        const out: { id: string; label: string; answer: string | null; detail: string }[] = []
        for (const item of assessment?.items ?? []) {
            const { answer, detail } = formatItemAnswer(item)
            if (answer || detail) {
                out.push({ id: item.criterion_id, label: item.label, answer, detail })
            }
        }
        return out
    }, [assessment])

    const totalCount = assessment?.items.length ?? 0
    const answeredCount = summaryItems.length

    const body = isLoading ? (
        <div className="flex h-32 items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
    ) : !assessment || assessment.items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
            No eligibility criteria configured. An admin or BDC agent can add them in Settings → Eligibility Criteria.
        </p>
    ) : (
        <div className="space-y-4">
            {/* Compact score + progress header */}
            <div className="flex items-center gap-4 rounded-lg border bg-muted/20 p-3">
                <ScoreGauge score={assessment.total_score} compact={variant === "sheet"} />
                <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">
                            {answeredCount} of {totalCount} answered
                        </span>
                        <Badge variant="outline" className="text-[10px] tabular-nums">
                            {Number(assessment.raw_points).toFixed(0)} / {Number(assessment.max_points).toFixed(0)} pts
                        </Badge>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                            className="h-full rounded-full bg-primary transition-all duration-300"
                            style={{ width: `${totalCount > 0 ? Math.round((answeredCount / totalCount) * 100) : 0}%` }}
                        />
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-snug">
                        Ask these while on the phone. Changes save automatically — no need to rewrite in Notes.
                    </p>
                </div>
            </div>

            {/* At-a-glance structured summary for managers */}
            {summaryItems.length > 0 && (
                <div className="rounded-lg border bg-background p-3 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        <ClipboardCheck className="h-3.5 w-3.5 text-primary" />
                        <span>At a Glance</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {summaryItems.map((s) => (
                            <span
                                key={s.id}
                                className="inline-flex items-center gap-1 rounded-md border bg-muted/40 px-2 py-0.5 text-xs"
                            >
                                <span className="font-medium text-foreground">{s.label}:</span>
                                {s.answer && <span className="text-foreground/90">{s.answer}</span>}
                                {s.detail && (
                                    <span className="text-primary font-medium">
                                        {s.answer ? `— ${s.detail}` : s.detail}
                                    </span>
                                )}
                            </span>
                        ))}
                    </div>
                </div>
            )}

            {/* Criteria checklist */}
            <div className="space-y-4">
                {grouped.map(([category, items]) => (
                    <div key={category} className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                            {category}
                        </p>
                        <div className="space-y-2">
                            {items.map((item) => {
                                const fields = resolveDetailFieldsForItem(item)
                                const detailsMap =
                                    item.value?.details && typeof item.value.details === "object"
                                        ? (item.value.details as Record<string, unknown>)
                                        : null
                                const rootFields = fields.filter((df) => !df.parent_field_id)
                                const visibleRootFields = rootFields.filter((df) =>
                                    shouldShowDetailField(
                                        item,
                                        df,
                                        getDetailValue(item, df.id, fields.length === 1)
                                    )
                                )
                                const renderFieldTree = (
                                    df: DetailFieldItem,
                                    depth: number
                                ): React.ReactNode => {
                                    const children = fields.filter(
                                        (child) =>
                                            child.parent_field_id === df.id &&
                                            isDetailFieldParentSatisfied(child, detailsMap, fields)
                                    )
                                    return (
                                        <React.Fragment key={`${item.criterion_id}-${df.id}`}>
                                            <NestedDetailInput
                                                criterionId={`${item.criterion_id}-${df.id}`}
                                                initialValue={getDetailValue(
                                                    item,
                                                    df.id,
                                                    fields.length === 1
                                                )}
                                                label={df.label || "Details"}
                                                placeholder={df.placeholder || "Add details..."}
                                                fieldType={df.field_type || "text"}
                                                options={df.options}
                                                depth={depth}
                                                readOnly={readOnly}
                                                isSaving={savingId === item.criterion_id}
                                                onCommit={(text) =>
                                                    commit(item.criterion_id, {
                                                        value: { details: { [df.id]: text } },
                                                    })
                                                }
                                            />
                                            {children.map((ch) => renderFieldTree(ch, depth + 1))}
                                        </React.Fragment>
                                    )
                                }
                                const legacyAdHocDetail =
                                    fields.length === 0 && typeof item.value?.detail === "string"
                                        ? item.value.detail
                                        : ""
                                const showAdHocInput =
                                    fields.length === 0 &&
                                    (Boolean(legacyAdHocDetail) || openDetailIds.has(item.criterion_id))

                                return (
                                    <div
                                        key={item.criterion_id}
                                        className="rounded-lg border bg-background p-3 transition-colors hover:border-border/80"
                                    >
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="flex-1 min-w-0">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <span className="text-sm font-medium text-foreground">
                                                        {item.label}
                                                    </span>
                                                    {Number(item.weight) > 0 && (
                                                        <Badge variant="outline" className="text-[10px] font-normal">
                                                            wt {Number(item.weight)}
                                                        </Badge>
                                                    )}
                                                    {item.value_source === "auto" && item.auto_value != null && (
                                                        <span className="text-[10px] text-muted-foreground">
                                                            from data:{" "}
                                                            {item.auto_field === "down_payment" &&
                                                            typeof item.auto_value === "number"
                                                                ? `$${Number(item.auto_value).toLocaleString()}`
                                                                : String(item.auto_value)}
                                                        </span>
                                                    )}
                                                </div>
                                                {item.description && (
                                                    <p className="text-xs text-muted-foreground mt-0.5">
                                                        {item.description}
                                                    </p>
                                                )}

                                                {/* Number input */}
                                                {item.input_type === "number" && (
                                                    <NumberCriterionInput
                                                        item={item}
                                                        readOnly={readOnly}
                                                        isSaving={savingId === item.criterion_id}
                                                        onCommit={(n) =>
                                                            commit(item.criterion_id, { value: { number: n } })
                                                        }
                                                    />
                                                )}

                                                {/* Select dropdown */}
                                                {item.input_type === "select" && (
                                                    <Select
                                                        disabled={readOnly || savingId === item.criterion_id}
                                                        value={(item.value?.option as string | undefined) ?? ""}
                                                        onValueChange={(v) =>
                                                            commit(item.criterion_id, { value: { option: v } })
                                                        }
                                                    >
                                                        <SelectTrigger className="mt-2 h-8 w-52">
                                                            <SelectValue placeholder="Select answer..." />
                                                        </SelectTrigger>
                                                        <SelectContent>
                                                            {(item.config.options ?? []).map((o) => (
                                                                <SelectItem key={o.value} value={o.value}>
                                                                    {o.label}
                                                                </SelectItem>
                                                            ))}
                                                        </SelectContent>
                                                    </Select>
                                                )}
                                            </div>

                                            <div className="flex items-center gap-2 shrink-0 pt-0.5">
                                                {Number(item.weight) > 0 && (
                                                    <span className="text-xs tabular-nums text-muted-foreground">
                                                        +{Number(item.points).toFixed(0)}
                                                    </span>
                                                )}
                                                {item.input_type === "boolean" ? (
                                                    savingId === item.criterion_id ? (
                                                        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                                                    ) : (
                                                        <Checkbox
                                                            checked={item.is_met}
                                                            disabled={readOnly}
                                                            onCheckedChange={(checked) =>
                                                                commit(item.criterion_id, {
                                                                    is_met: checked === true,
                                                                })
                                                            }
                                                        />
                                                    )
                                                ) : (
                                                    item.is_met && (
                                                        <Badge variant="secondary" className="text-[10px]">
                                                            met
                                                        </Badge>
                                                    )
                                                )}
                                            </div>
                                        </div>

                                        {/* Multiple nested & conditional follow-up detail inputs OR ad-hoc "+ Add detail" */}
                                        {visibleRootFields.length > 0 && (
                                            <div className="space-y-2">
                                                {visibleRootFields.map((df) => renderFieldTree(df, 0))}
                                            </div>
                                        )}

                                        {showAdHocInput ? (
                                            <NestedDetailInput
                                                criterionId={item.criterion_id}
                                                initialValue={legacyAdHocDetail}
                                                label="Details"
                                                placeholder="Add follow-up detail..."
                                                readOnly={readOnly}
                                                isSaving={savingId === item.criterion_id}
                                                onCommit={(detail) =>
                                                    commit(item.criterion_id, { value: { detail } })
                                                }
                                            />
                                        ) : (
                                            fields.length === 0 &&
                                            !readOnly && (
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        setOpenDetailIds((prev) => {
                                                            const next = new Set(prev)
                                                            next.add(item.criterion_id)
                                                            return next
                                                        })
                                                    }
                                                    className="mt-2 inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-primary transition-colors"
                                                >
                                                    <Plus className="h-3 w-3" />
                                                    Add detail
                                                </button>
                                            )
                                        )}
                                    </div>
                                )
                            })}
                        </div>
                    </div>
                ))}
            </div>

            {/* One-click Log Summary to Activity Timeline */}
            {showLogSummary && !readOnly && (
                <div className="rounded-lg border bg-muted/20 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">
                            Post Summary to Activity Timeline
                        </span>
                        {loggedSuccess && (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Logged to timeline
                            </span>
                        )}
                    </div>
                    <Textarea
                        rows={2}
                        value={extraNote}
                        onChange={(e) => setExtraNote(e.target.value)}
                        placeholder="Optional extra call note (appended below the qualification answers)..."
                        className="text-xs bg-background resize-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">
                            Posts all answered fields &amp; details as one clean timeline note.
                        </span>
                        <Button
                            size="sm"
                            onClick={handleLogSummary}
                            disabled={isLoggingSummary}
                            className="shrink-0 h-8 text-xs"
                        >
                            {isLoggingSummary ? (
                                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                            ) : (
                                <Send className="h-3.5 w-3.5 mr-1.5" />
                            )}
                            Log to Timeline
                        </Button>
                    </div>
                </div>
            )}
        </div>
    )

    if (variant === "sheet") {
        return <div className={className}>{body}</div>
    }

    return (
        <Card className={className}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                    <Gauge className="h-4 w-4" />
                    {title}
                </CardTitle>
                {assessment && (
                    <Badge variant="outline" className="text-xs tabular-nums">
                        {Math.round(Number(assessment.total_score))}/100 · {answeredCount}/{totalCount}
                    </Badge>
                )}
            </CardHeader>
            <CardContent>{body}</CardContent>
        </Card>
    )
}

/**
 * Compact at-a-glance card for the Lead Detail page so managers can read every
 * structured qualification answer + nested detail without digging through notes.
 */
export function QualificationSummaryCard({
    entityType,
    entityId,
    refreshKey = 0,
    onOpenSheet,
    readOnly = false,
}: {
    entityType: EligibilityEntityType
    entityId: string
    refreshKey?: number
    onOpenSheet?: () => void
    readOnly?: boolean
}) {
    const [assessment, setAssessment] = React.useState<EligibilityAssessment | null>(null)
    const [isLoading, setIsLoading] = React.useState(true)

    React.useEffect(() => {
        let cancelled = false
        setIsLoading(true)
        EligibilityService.getAssessment(entityType, entityId)
            .then((data) => {
                if (!cancelled) setAssessment(data)
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setIsLoading(false)
            })
        return () => {
            cancelled = true
        }
    }, [entityType, entityId, refreshKey])

    const answered = React.useMemo(() => {
        const out: { id: string; label: string; answer: string | null; detail: string }[] = []
        for (const item of assessment?.items ?? []) {
            const { answer, detail } = formatItemAnswer(item)
            if (answer || detail) {
                out.push({ id: item.criterion_id, label: item.label, answer, detail })
            }
        }
        return out
    }, [assessment])

    if (isLoading || !assessment || assessment.items.length === 0) {
        return null
    }

    return (
        <div className="rounded-lg border bg-card/80 px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-2 min-w-0">
                    <ClipboardCheck className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="text-xs font-semibold text-foreground truncate">
                        Qualification
                    </span>
                    <Badge variant="outline" className={`text-[10px] px-1.5 py-0 tabular-nums ${scoreColor(Number(assessment.total_score))}`}>
                        {Math.round(Number(assessment.total_score))}/100
                    </Badge>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                        {answered.length}/{assessment.items.length}
                    </span>
                </div>
                {onOpenSheet && !readOnly && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-[11px] text-primary hover:text-primary"
                        onClick={onOpenSheet}
                    >
                        <Pencil className="h-3 w-3 mr-1" />
                        {answered.length > 0 ? "Edit" : "Qualify"}
                    </Button>
                )}
            </div>
            {answered.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                    No qualification details recorded yet. Click{" "}
                    <button
                        type="button"
                        onClick={onOpenSheet}
                        className="font-medium text-primary hover:underline"
                    >
                        Qualify
                    </button>{" "}
                    while on the phone.
                </p>
            ) : (
                <div className="flex flex-wrap gap-1.5">
                    {answered.map((s) => (
                        <span
                            key={s.id}
                            className="inline-flex items-center gap-1 rounded-md border bg-muted/40 px-2 py-0.5 text-[11px] leading-snug"
                        >
                            <span className="font-medium text-muted-foreground">{s.label}:</span>
                            {s.answer && <span className="font-medium text-foreground">{s.answer}</span>}
                            {s.detail && (
                                <span className="text-primary font-medium">
                                    {s.answer ? `(${s.detail})` : s.detail}
                                </span>
                            )}
                        </span>
                    ))}
                </div>
            )}
        </div>
    )
}

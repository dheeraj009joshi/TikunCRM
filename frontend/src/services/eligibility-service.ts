/**
 * Eligibility (Trust) Score Service - dynamic, dealership-configurable scoring
 * for leads, customers, and guests.
 */
import apiClient from "@/lib/api-client"

const PREFIX = "/eligibility"

export type EligibilityInputType = "boolean" | "number" | "select"
export type EligibilityValueSource = "manual" | "auto"
export type EligibilityEntityType = "lead" | "customer" | "guest"

export interface SelectOption {
    label: string
    value: string
    fraction: number
}

export type DetailShowWhen = "when_met" | "when_answered" | "when_options" | "always"
export type DetailFieldType = "text" | "number" | "select"

export interface DetailFieldConfig {
    enabled: boolean
    label?: string
    placeholder?: string
    show_when?: "when_met" | "always"
}

export interface DetailFieldItem {
    id: string
    label: string
    placeholder?: string
    /** Input type for this follow-up field (defaults to "text"). */
    field_type?: DetailFieldType
    /** Preset options when field_type === "select" (e.g. ["Paid", "Owed"]). */
    options?: string[]
    show_when?: DetailShowWhen
    /** For select criteria when show_when === "when_options", only show for these option values. */
    show_for_options?: string[]
    /** Optional parent follow-up field ID when this field is conditionally triggered by another follow-up. */
    parent_field_id?: string
    /** Option value(s) on the parent follow-up field that trigger this sub-field (e.g. ["Owed"]). */
    parent_values?: string[]
}

export interface CriterionConfig {
    method?: "threshold" | "scaled"
    operator?: "gte" | "lte" | "gt" | "lt" | "eq"
    threshold?: number
    min?: number
    max?: number
    direction?: "higher_better" | "lower_better"
    options?: SelectOption[]
    /** Legacy single follow-up field (still supported). */
    detail_field?: DetailFieldConfig
    /** Multiple nested follow-up fields per criterion. */
    detail_fields?: DetailFieldItem[]
}

/** Normalize both multi `detail_fields` and legacy single `detail_field` into one list. */
export function getConfiguredDetailFields(config?: CriterionConfig | null): DetailFieldItem[] {
    if (!config) return []
    if (Array.isArray(config.detail_fields) && config.detail_fields.length > 0) {
        return config.detail_fields.filter((f) => f && f.id)
    }
    if (config.detail_field?.enabled) {
        return [
            {
                id: "default",
                label: config.detail_field.label || "Details",
                placeholder: config.detail_field.placeholder || "",
                show_when: config.detail_field.show_when === "always" ? "always" : "when_met",
            },
        ]
    }
    return []
}

/** Check if a conditional child detail field's parent trigger condition is currently satisfied. */
export function isDetailFieldParentSatisfied(
    df: DetailFieldItem,
    detailsMap: Record<string, unknown> | null,
    allFields: DetailFieldItem[]
): boolean {
    if (!df.parent_field_id) return true
    const parent = allFields.find((f) => f.id === df.parent_field_id)
    if (parent && !isDetailFieldParentSatisfied(parent, detailsMap, allFields)) {
        return false
    }
    const rawParentVal = detailsMap?.[df.parent_field_id]
    const parentVal = typeof rawParentVal === "string" ? rawParentVal.trim() : ""
    if (!parentVal) return false
    if (df.parent_values && df.parent_values.length > 0) {
        return df.parent_values.some((v) => v.trim().toLowerCase() === parentVal.toLowerCase())
    }
    return true
}

/** Extract ordered (label, text) pairs for all filled nested follow-up details on an item. */
export function extractItemDetails(
    config?: CriterionConfig | null,
    value?: Record<string, unknown> | null
): { id: string; label: string; value: string }[] {
    if (!value || typeof value !== "object") return []
    const pairs: { id: string; label: string; value: string }[] = []
    const seen = new Set<string>()
    const configured = getConfiguredDetailFields(config)

    const detailsMap =
        value.details && typeof value.details === "object"
            ? (value.details as Record<string, unknown>)
            : null

    if (detailsMap) {
        for (const df of configured) {
            if (!isDetailFieldParentSatisfied(df, detailsMap, configured)) {
                seen.add(df.id)
                continue
            }
            const raw = detailsMap[df.id]
            if (typeof raw === "string" && raw.trim()) {
                pairs.push({ id: df.id, label: df.label || df.id, value: raw.trim() })
                seen.add(df.id)
            }
        }
        for (const [k, raw] of Object.entries(detailsMap)) {
            if (!seen.has(k) && typeof raw === "string" && raw.trim()) {
                pairs.push({ id: k, label: k === "default" ? "" : k, value: raw.trim() })
                seen.add(k)
            }
        }
    }

    const legacy = typeof value.detail === "string" ? value.detail.trim() : ""
    if (legacy && !pairs.some((p) => p.value === legacy)) {
        const legacyLabel =
            configured.length === 1
                ? configured[0].label
                : config?.detail_field?.label || ""
        pairs.push({ id: "legacy", label: legacyLabel, value: legacy })
    }

    return pairs
}

/** Format all filled nested details into one clean human-readable string. */
export function formatItemDetailsText(
    config?: CriterionConfig | null,
    value?: Record<string, unknown> | null
): string {
    const pairs = extractItemDetails(config, value)
    if (pairs.length === 0) return ""
    if (pairs.length === 1) {
        return pairs[0].value
    }
    return pairs.map((p) => (p.label ? `${p.label}: ${p.value}` : p.value)).join(" · ")
}

export interface EligibilityCriterion {
    id: string
    dealership_id?: string | null
    key: string
    label: string
    description?: string | null
    category: string
    weight: number
    input_type: EligibilityInputType
    value_source: EligibilityValueSource
    auto_field?: string | null
    config: CriterionConfig
    display_order: number
    is_active: boolean
    created_at: string
    updated_at: string
}

export interface CriterionPayload {
    label: string
    description?: string | null
    category?: string
    weight?: number
    input_type?: EligibilityInputType
    value_source?: EligibilityValueSource
    auto_field?: string | null
    config?: CriterionConfig
    display_order?: number
    is_active?: boolean
    dealership_id?: string | null
}

export interface AssessmentItemState {
    criterion_id: string
    label: string
    description?: string | null
    category: string
    input_type: EligibilityInputType
    value_source: EligibilityValueSource
    auto_field?: string | null
    config: CriterionConfig
    weight: number
    display_order: number
    is_met: boolean
    value?: Record<string, unknown> | null
    is_override: boolean
    points: number
    auto_value?: unknown
}

export interface EligibilityAssessment {
    entity_type: EligibilityEntityType
    entity_id: string
    dealership_id?: string | null
    total_score: number
    raw_points: number
    max_points: number
    items: AssessmentItemState[]
    updated_at?: string | null
}

export interface ItemUpdatePayload {
    is_met?: boolean
    value?: Record<string, unknown> | null
    is_override?: boolean
}

export const EligibilityService = {
    async listCriteria(dealershipId?: string, activeOnly = false): Promise<EligibilityCriterion[]> {
        const params: Record<string, unknown> = {}
        if (dealershipId) params.dealership_id = dealershipId
        if (activeOnly) params.active_only = true
        const res = await apiClient.get(`${PREFIX}/criteria`, { params })
        return res.data
    },

    async createCriterion(payload: CriterionPayload): Promise<EligibilityCriterion> {
        const res = await apiClient.post(`${PREFIX}/criteria`, payload)
        return res.data
    },

    async updateCriterion(id: string, payload: Partial<CriterionPayload>): Promise<EligibilityCriterion> {
        const res = await apiClient.put(`${PREFIX}/criteria/${id}`, payload)
        return res.data
    },

    async deleteCriterion(id: string): Promise<void> {
        await apiClient.delete(`${PREFIX}/criteria/${id}`)
    },

    async reorderCriteria(orderedIds: string[]): Promise<void> {
        await apiClient.put(`${PREFIX}/criteria/reorder`, { ordered_ids: orderedIds })
    },

    async getAssessment(entityType: EligibilityEntityType, entityId: string): Promise<EligibilityAssessment> {
        const res = await apiClient.get(`${PREFIX}/assessment/${entityType}/${entityId}`)
        return res.data
    },

    async setItem(
        entityType: EligibilityEntityType,
        entityId: string,
        criterionId: string,
        payload: ItemUpdatePayload
    ): Promise<EligibilityAssessment> {
        const res = await apiClient.put(
            `${PREFIX}/assessment/${entityType}/${entityId}/items/${criterionId}`,
            payload
        )
        return res.data
    },

    async logSummary(
        entityType: EligibilityEntityType,
        entityId: string,
        extraNote?: string
    ): Promise<{ message: string; content: string; activity_id: string }> {
        const res = await apiClient.post(
            `${PREFIX}/assessment/${entityType}/${entityId}/log-summary`,
            { extra_note: extraNote?.trim() || null }
        )
        return res.data
    },
}

export const AUTO_FIELD_OPTIONS = [
    { value: "down_payment", label: "Down payment" },
    { value: "credit_score", label: "Credit score" },
    { value: "has_license", label: "Has driver's license" },
    { value: "distance_miles", label: "Distance to store (miles)" },
]

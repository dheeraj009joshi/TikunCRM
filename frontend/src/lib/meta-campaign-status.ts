/** Delivery status for a campaign. Meta effective_status wins when the campaign is linked. */

export function metaDeliveryStatus(mapping: {
    meta_status?: string | null
    meta_campaign_id?: string | null
    is_active: boolean
}): { label: string; active: boolean; fromMeta: boolean } {
    const raw = (mapping.meta_status || "").trim()
    const linked = Boolean(raw || (mapping.meta_campaign_id || "").trim())
    if (!linked) {
        return {
            label: mapping.is_active ? "Active" : "Inactive",
            active: mapping.is_active,
            fromMeta: false,
        }
    }
    const upper = raw.toUpperCase()
    const active = upper === "ACTIVE"
    let label = mapping.is_active ? "Active" : "Paused"
    if (active) label = "Active"
    else if (upper === "PAUSED" || upper === "CAMPAIGN_PAUSED" || upper === "ADSET_PAUSED") label = "Paused"
    else if (raw) label = raw.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    return { label, active, fromMeta: true }
}

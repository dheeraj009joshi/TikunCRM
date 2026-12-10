import apiClient from "@/lib/api-client"
import type {
    CampaignChangeMatrixRow,
    CampaignCustomerRow,
    CampaignPublicationMatrixRow,
    CampaignStoreSoldRow,
} from "@/services/reports-service"

export interface MetaAdAccountSummary {
    ad_account_id: string
    name: string
    campaigns_count: number
    active_count: number
    spend_usd: number
}

export interface DailyMetricPoint {
    date: string
    spend_usd: number
    impressions: number
    clicks: number
    meta_leads: number
}

export interface EnrichedCampaignRow {
    campaign_mapping_id?: string | null
    campaign_name: string
    is_active: boolean
    started_at?: string | null
    brand_category?: string | null
    targeting_message?: string | null
    currency: string
    budget_type?: string | null
    daily_budget?: number | null
    total_spend: number
    spend_estimated: boolean
    cpl?: number | null
    cost_per_appt?: number | null
    cost_per_sale?: number | null
    leads: number
    share_pct: number
    worked: number
    worked_pct: number
    interested: number
    interested_pct: number
    stips: number
    stips_pct: number
    partner_sent: number
    partner_sent_pct: number
    appt_set: number
    appt_set_pct: number
    showed_up: number
    show_rate_pct: number
    no_show: number
    no_show_pct: number
    converted: number
    converted_pct: number
    lost: number
    lost_pct: number
    stores_sold: CampaignStoreSoldRow[]
    customers: CampaignCustomerRow[]
    publications: CampaignPublicationMatrixRow[]
    change_history: CampaignChangeMatrixRow[]
    // Meta Marketing API read-only delivery metrics
    meta_campaign_id?: string | null
    meta_ad_account_id?: string | null
    meta_ad_account_name?: string | null
    meta_status?: string | null
    meta_last_synced_at?: string | null
    impressions: number
    reach: number
    frequency?: number | null
    clicks: number
    ctr?: number | null
    cpc?: number | null
    cpm?: number | null
    meta_leads: number
    meta_cpl?: number | null
    creatives_count: number
    video_creatives_count: number
    daily_series: DailyMetricPoint[]
}

export interface VideoAssetDailyPoint {
    date: string
    spend_usd: number
    impressions: number
    clicks: number
    meta_leads: number
    plays_3s?: number
    plays_p25?: number
    plays_p50?: number
    plays_p75?: number
    plays_p100?: number
}

export interface VideoAssetResponse {
    video_id: string
    video_name: string
    thumbnail_url?: string | null
    video_url?: string | null
    spend_usd: number
    impressions: number
    clicks: number
    meta_leads: number
    plays_3s?: number
    plays_p25?: number
    plays_p50?: number
    plays_p75?: number
    plays_p100?: number
    daily: VideoAssetDailyPoint[]
}

export interface PlacementDailyPoint {
    date: string
    spend_usd: number
    impressions: number
    clicks: number
    meta_leads: number
}

export interface PlacementResponse {
    key: string
    label: string
    publisher_platform?: string | null
    platform_position?: string | null
    spend_usd: number
    impressions: number
    clicks: number
    meta_leads: number
    daily: PlacementDailyPoint[]
}

export interface CreativeItemResponse {
    id: string
    meta_ad_id: string
    ad_name: string
    status?: string | null
    effective_status?: string | null
    campaign_mapping_id?: string | null
    campaign_name?: string | null
    brand_category: string
    meta_ad_account_id: string
    meta_ad_account_name?: string | null
    meta_adset_id?: string | null
    meta_adset_name?: string | null
    headline?: string | null
    primary_text?: string | null
    description?: string | null
    call_to_action?: string | null
    thumbnail_url?: string | null
    image_url?: string | null
    video_id?: string | null
    video_url?: string | null
    is_video: boolean
    targeting_summary?: string | null
    targeting_detail?: {
        summary?: string | null
        age_min?: number | null
        age_max?: number | null
        genders?: string[]
        locations?: string[]
        languages?: string[]
        lookalikes?: { id?: string | null; name: string }[]
        specific_audiences?: { id?: string | null; name: string }[]
        excluded_audiences?: { id?: string | null; name: string }[]
        interests?: string[]
        advantage_audience?: boolean
    } | null
    audience_size_lower?: number | null
    audience_size_upper?: number | null
    adset_daily_budget_usd?: number | null
    spend_usd: number
    impressions: number
    reach: number
    clicks: number
    ctr?: number | null
    cpc?: number | null
    cpm?: number | null
    meta_leads: number
    meta_cpl?: number | null
    video_plays_3s: number
    thru_plays?: number
    avg_watch_seconds?: number | null
    quality_ranking?: string | null
    engagement_rate_ranking?: string | null
    conversion_rate_ranking?: string | null
    meta_updated_time?: string | null
    last_synced_at?: string | null
    videos?: VideoAssetResponse[]
    placements?: PlacementResponse[]
}

export interface AdSetSummaryResponse {
    meta_adset_id: string
    adset_name: string
    campaign_mapping_id?: string | null
    campaign_name?: string | null
    brand_category: string
    meta_ad_account_id: string
    meta_ad_account_name?: string | null
    targeting_summary?: string | null
    daily_budget_usd?: number | null
    ads_count: number
    active_ads_count: number
    video_ads_count: number
    spend_usd: number
    impressions: number
    reach: number
    clicks: number
    ctr?: number | null
    meta_leads: number
    meta_cpl?: number | null
}

export interface CampaignsAnalysisKPIs {
    total_spend_usd: number
    spend_estimated_any: boolean
    impressions: number
    reach: number
    clicks: number
    ctr?: number | null
    cpc?: number | null
    cpm?: number | null
    meta_leads: number
    crm_leads: number
    blended_cpl?: number | null
    worked: number
    interested: number
    stips: number
    appt_set: number
    showed_up: number
    show_rate_pct: number
    cost_per_show?: number | null
    sold: number
    cost_per_sale?: number | null
}

export interface CampaignsAnalysisResponse {
    meta_configured: boolean
    last_synced_at?: string | null
    display_currency: string
    currency_symbol: string
    fx_rate_from_usd: number
    metrics_sync_enabled: boolean
    leads_sync_enabled: boolean
    leads_last_synced_at?: string | null
    date_from?: string | null
    date_to?: string | null
    ad_accounts: MetaAdAccountSummary[]
    available_brands: string[]
    kpis: CampaignsAnalysisKPIs
    campaigns: EnrichedCampaignRow[]
    creatives: CreativeItemResponse[]
    ad_sets: AdSetSummaryResponse[]
}

export interface CampaignSettingsResponse {
    display_currency: string
    currency_symbol: string
    fx_rate_from_usd: number
    supported_currencies: Array<{ code: string; symbol: string; label: string }>
    metrics_sync_enabled: boolean
    leads_sync_enabled: boolean
    metrics_last_synced_at?: string | null
    metrics_last_status?: string | null
    leads_last_synced_at?: string | null
    leads_last_status?: string | null
    meta_configured: boolean
    ad_account_ids: string[]
    pages_connected: Array<{ id: string; name: string }>
    webhook_url: string
    verify_token: string
    metrics_interval_minutes: number
    leads_poll_interval_minutes: number
}

export interface MetaSyncResult {
    ok: boolean
    configured: boolean
    message?: string
    synced_at?: string
    days_back?: number
    accounts_synced?: number
    campaigns_matched?: number
    spend_rows_upserted?: number
    creatives_upserted?: number
    changes_logged?: number
    publications_created?: number
    accounts?: Array<{
        ad_account_id: string
        name: string
        currency: string
        fx_rate_to_usd: number
        campaigns_found: number
        campaigns_matched: number
        spend_rows_upserted: number
        creatives_upserted: number
        changes_logged: number
        error?: string | null
    }>
}

export const MetaCampaignsService = {
    async getAnalysis(params: {
        date_from?: string
        date_to?: string
        include_returning?: boolean
        dealership_id?: string | null
    }): Promise<CampaignsAnalysisResponse> {
        const res = await apiClient.get<CampaignsAnalysisResponse>("/meta-campaigns/analysis", {
            params: {
                ...(params.date_from ? { date_from: params.date_from } : {}),
                ...(params.date_to ? { date_to: params.date_to } : {}),
                include_returning: params.include_returning ?? true,
                ...(params.dealership_id ? { dealership_id: params.dealership_id } : {}),
            },
            // December-to-date builds the full funnel plus publication history.
            timeout: 120_000,
        })
        return res.data
    },

    async syncFromMeta(daysBack = 7): Promise<MetaSyncResult> {
        const res = await apiClient.post<MetaSyncResult>("/meta-campaigns/sync", null, {
            params: { days_back: daysBack },
        })
        return res.data
    },

    async getSettings(): Promise<CampaignSettingsResponse> {
        const res = await apiClient.get<CampaignSettingsResponse>("/meta-campaigns/settings")
        return res.data
    },

    async updateSettings(payload: {
        display_currency?: string
        metrics_sync_enabled?: boolean
        leads_sync_enabled?: boolean
    }): Promise<CampaignSettingsResponse> {
        const res = await apiClient.patch<CampaignSettingsResponse>("/meta-campaigns/settings", payload)
        return res.data
    },

    async pollLeadsNow(hoursBack = 24): Promise<{
        ok: boolean
        pages_checked: number
        created: number
        repeats: number
        duplicates: number
        errors: number
    }> {
        const res = await apiClient.post("/meta-campaigns/poll-leads", null, {
            params: { hours_back: hoursBack },
        })
        return res.data
    },

    async subscribePages(): Promise<{
        ok: boolean
        subscribed_count: number
        total_pages: number
        pages: Array<{ page_id: string; page_name: string; subscribed: boolean; detail: unknown }>
    }> {
        const res = await apiClient.post("/meta-campaigns/subscribe-pages")
        return res.data
    },
}

/**
 * Lead Sync Source Service
 * Manages dynamic lead sync sources and campaign mappings.
 */
import apiClient from "@/lib/api-client";

const ADMIN_SYNC_PREFIX = "/admin/sync-sources";
const CAMPAIGN_MAPPINGS_PREFIX = "/campaign-mappings";

// Enums
export type SyncSourceType = "google_sheets" | "csv_upload" | "api";
export type MatchType = "exact" | "contains" | "starts_with" | "ends_with" | "regex";
export type CampaignLanguage = "es" | "en";

// Brief types for nested responses
export interface DealershipBrief {
    id: string;
    name: string;
}

export interface UserBrief {
    id: string;
    email: string;
    first_name: string;
    last_name: string;
}

export interface SyncSourceBrief {
    id: string;
    name: string;
    display_name: string;
}

// Campaign Mapping types
export interface CampaignMapping {
    id: string;
    sync_source_id: string;
    match_pattern: string;
    match_type: MatchType;
    display_name: string;
    targeting_message?: string | null;
    language?: CampaignLanguage;
    dealership_id?: string | null;
    priority: number;
    is_active: boolean;
    leads_matched: number;
    created_at: string;
    updated_at: string;
    dealership?: DealershipBrief | null;
    created_by_user?: UserBrief | null;
    updated_by_user?: UserBrief | null;
    sync_source?: SyncSourceBrief | null;
}

export interface CampaignMappingCreate {
    match_pattern: string;
    match_type?: MatchType;
    display_name: string;
    targeting_message?: string | null;
    language?: CampaignLanguage;
    dealership_id?: string | null;
    priority?: number;
    is_active?: boolean;
}

export interface CampaignMappingUpdate {
    match_pattern?: string;
    match_type?: MatchType;
    display_name?: string;
    targeting_message?: string | null;
    language?: CampaignLanguage;
    dealership_id?: string | null;
    priority?: number;
    is_active?: boolean;
}

export interface CampaignMappingDisplayNameUpdate {
    display_name: string;
}

// Lead Sync Source types
export interface LeadSyncSource {
    id: string;
    name: string;
    display_name: string;
    source_type: SyncSourceType;
    sheet_id: string;
    sheet_gid: string;
    default_dealership_id?: string | null;
    default_campaign_display?: string | null;
    sync_interval_minutes: number;
    is_active: boolean;
    last_synced_at?: string | null;
    last_sync_lead_count: number;
    last_sync_error?: string | null;
    total_leads_synced: number;
    created_at: string;
    updated_at: string;
    default_dealership?: DealershipBrief | null;
    created_by_user?: UserBrief | null;
    campaign_mappings?: CampaignMapping[];
}

export interface LeadSyncSourceCreate {
    name: string;
    display_name: string;
    source_type?: SyncSourceType;
    sheet_id: string;
    sheet_gid?: string;
    default_dealership_id?: string | null;
    default_campaign_display?: string | null;
    sync_interval_minutes?: number;
    is_active?: boolean;
}

export interface LeadSyncSourceUpdate {
    name?: string;
    display_name?: string;
    sheet_id?: string;
    sheet_gid?: string;
    default_dealership_id?: string | null;
    default_campaign_display?: string | null;
    sync_interval_minutes?: number;
    is_active?: boolean;
}

// Preview types
export interface SheetPreviewRow {
    row_number: number;
    full_name?: string | null;
    phone?: string | null;
    email?: string | null;
    campaign_name?: string | null;
    matched_mapping?: string | null;
    target_dealership?: string | null;
}

export interface SheetPreview {
    total_rows: number;
    sample_rows: SheetPreviewRow[];
    unique_campaigns: string[];
    unmapped_campaigns: string[];
}

// Sync result (matches backend ManualSyncResponse)
export interface SyncResult {
    source_id: string;
    source_name: string;
    leads_synced: number;
    leads_updated: number;
    leads_skipped: number;
    errors: string[];
    sync_duration_seconds: number;
}

// ============== SUPER ADMIN: Sync Source CRUD ==============

export async function getSyncSources(): Promise<LeadSyncSource[]> {
    const response = await apiClient.get<{ items: LeadSyncSource[]; total: number }>(ADMIN_SYNC_PREFIX);
    return response.data.items || [];
}

export async function getSyncSource(id: string): Promise<LeadSyncSource> {
    const response = await apiClient.get<LeadSyncSource>(`${ADMIN_SYNC_PREFIX}/${id}`);
    return response.data;
}

export async function createSyncSource(data: LeadSyncSourceCreate): Promise<LeadSyncSource> {
    const response = await apiClient.post<LeadSyncSource>(ADMIN_SYNC_PREFIX, data);
    return response.data;
}

export async function updateSyncSource(id: string, data: LeadSyncSourceUpdate): Promise<LeadSyncSource> {
    const response = await apiClient.put<LeadSyncSource>(`${ADMIN_SYNC_PREFIX}/${id}`, data);
    return response.data;
}

export async function deleteSyncSource(id: string): Promise<void> {
    await apiClient.delete(`${ADMIN_SYNC_PREFIX}/${id}`);
}

export async function triggerSyncSource(id: string): Promise<SyncResult> {
    const response = await apiClient.post<SyncResult>(`${ADMIN_SYNC_PREFIX}/${id}/sync`);
    return response.data;
}

export async function getSyncSourcePreview(id: string, limit: number = 10): Promise<SheetPreview> {
    const response = await apiClient.get<SheetPreview>(`${ADMIN_SYNC_PREFIX}/${id}/preview`, {
        params: { limit },
    });
    return response.data;
}

// ============== SUPER ADMIN: Campaign Mapping CRUD ==============

export async function getSourceCampaignMappings(sourceId: string): Promise<CampaignMapping[]> {
    const response = await apiClient.get<{ items: CampaignMapping[]; total: number }>(
        `${ADMIN_SYNC_PREFIX}/${sourceId}/campaigns`
    );
    return response.data.items || [];
}

export async function createCampaignMapping(
    sourceId: string,
    data: CampaignMappingCreate
): Promise<CampaignMapping> {
    const response = await apiClient.post<CampaignMapping>(
        `${ADMIN_SYNC_PREFIX}/${sourceId}/campaigns`,
        data
    );
    return response.data;
}

export async function updateCampaignMapping(
    sourceId: string,
    mappingId: string,
    data: CampaignMappingUpdate
): Promise<CampaignMapping> {
    const response = await apiClient.put<CampaignMapping>(
        `${ADMIN_SYNC_PREFIX}/${sourceId}/campaigns/${mappingId}`,
        data
    );
    return response.data;
}

export async function deleteCampaignMapping(sourceId: string, mappingId: string): Promise<void> {
    await apiClient.delete(`${ADMIN_SYNC_PREFIX}/${sourceId}/campaigns/${mappingId}`);
}

// ============== WIZARD: Preview Sheet & Batch Create ==============

export interface SheetPreviewByUrl {
    sheet_id: string;
    sheet_gid: string;
    total_rows: number;
    unique_campaigns: string[];
    sample_rows: SheetPreviewRow[];
}

export interface CampaignMappingInput {
    match_pattern: string;
    match_type: MatchType;
    display_name: string;
    targeting_message?: string | null;
    language?: CampaignLanguage;
    dealership_id?: string | null;
    priority?: number;
    is_active?: boolean;
}

export interface SyncSourceWithMappingsCreate {
    source: LeadSyncSourceCreate;
    campaign_mappings: CampaignMappingInput[];
}

export async function previewSheetByUrl(
    sheetUrl: string,
    sheetGid: string = "0"
): Promise<SheetPreviewByUrl> {
    const response = await apiClient.post<SheetPreviewByUrl>(
        `${ADMIN_SYNC_PREFIX}/preview-sheet`,
        { sheet_url: sheetUrl, sheet_gid: sheetGid }
    );
    return response.data;
}

export async function createSyncSourceWithMappings(
    data: SyncSourceWithMappingsCreate
): Promise<LeadSyncSource> {
    const response = await apiClient.post<LeadSyncSource>(
        `${ADMIN_SYNC_PREFIX}/with-mappings`,
        data
    );
    return response.data;
}

// ============== DEALERSHIP ADMIN/OWNER: Campaign Mapping Display Name ==============

// WhatsApp template brief for campaign mapping responses
export interface WhatsAppTemplateBrief {
    id: string;
    content_sid: string;
    name: string;
    variable_names: string[];
}

// Response type for dealership campaign mappings endpoint
export interface CampaignMappingVersion {
    id: string;
    display_name: string;
    targeting_message?: string | null;
    created_at: string;
    is_current: boolean;
}

export type BudgetType = "daily" | "lifetime";
export type ChangeCategory =
    | "budget"
    | "offer"
    | "creative"
    | "status"
    | "display_name"
    | "language"
    | "audience"
    | "ad_copy"
    | "schedule"
    | "whatsapp"
    | "other";

export interface CampaignMetricsBrief {
    total_leads: number;
    worked: number;
    worked_pct: number;
    interested: number;
    interested_pct: number;
    stips: number;
    stips_pct: number;
    partner_sent: number;
    appt_set: number;
    appt_set_pct: number;
    showed_up: number;
    show_rate_pct: number;
    no_show: number;
    converted: number;
    converted_pct: number;
    lost: number;
    lost_pct: number;
    first_lead_at?: string | null;
    last_lead_at?: string | null;
    total_spend: number;
    spend_estimated?: boolean;
    daily_budget?: number | null;
    active_days?: number;
    impressions: number;
    clicks: number;
    cpl?: number | null;
    cost_per_appt?: number | null;
    cost_per_sale?: number | null;
}

export interface DealershipCampaignMappingResponse {
    id: string;
    sync_source_id: string;
    sync_source_name: string;
    match_pattern: string;
    match_type: MatchType;
    display_name: string;
    targeting_message?: string | null;
    language?: CampaignLanguage;
    dealership_id?: string | null;
    dealership_name?: string | null;
    is_active: boolean;
    is_auto_mapped?: boolean;
    meta_campaign_id?: string | null;
    meta_status?: string | null;
    meta_ad_account_name?: string | null;
    meta_last_synced_at?: string | null;
    leads_matched: number;
    updated_at?: string | null;
    // Optional advanced campaign settings
    started_at?: string | null;
    ended_at?: string | null;
    objective?: string | null;
    owner_name?: string | null;
    currency?: string;
    budget_type?: BudgetType | null;
    budget_amount?: number | null;
    planned_total_budget?: number | null;
    target_locations?: string | null;
    offer_details?: string | null;
    landing_page_url?: string | null;
    ad_primary_text?: string | null;
    ad_headline?: string | null;
    form_details?: string | null;
    // Live analytics
    metrics?: CampaignMetricsBrief;
    // WhatsApp campaign fields
    whatsapp_template_id?: string | null;
    whatsapp_template?: WhatsAppTemplateBrief | null;
    whatsapp_auto_send: boolean;
    versions?: CampaignMappingVersion[];
    latest_change_log_id?: string | null;
}

export interface CampaignAdvancedSettingsUpdate {
    display_name?: string;
    targeting_message?: string | null;
    language?: CampaignLanguage;
    dealership_id?: string | null;
    is_active?: boolean;
    started_at?: string | null;
    ended_at?: string | null;
    objective?: string | null;
    owner_name?: string | null;
    currency?: string;
    budget_type?: BudgetType | null;
    budget_amount?: number | null;
    planned_total_budget?: number | null;
    target_locations?: string | null;
    offer_details?: string | null;
    landing_page_url?: string | null;
    ad_primary_text?: string | null;
    ad_headline?: string | null;
    form_details?: string | null;
    internal_note?: string | null;
    change_reason?: string | null;
    change_scope?: "external" | "internal";
    effective_at?: string | null;
    review_date?: string | null;
    video_url?: string | null;
    pending_video_upload?: boolean;
}

export interface CampaignSpendEntry {
    id: string;
    campaign_mapping_id: string;
    spend_date: string;
    amount: number;
    currency: string;
    impressions?: number | null;
    clicks?: number | null;
    notes?: string | null;
    created_by_name?: string | null;
    created_at: string;
}

export interface CampaignSpendEntryCreate {
    spend_date: string;
    amount: number;
    currency?: string;
    impressions?: number | null;
    clicks?: number | null;
    notes?: string | null;
}

export interface CampaignChangeLogItem {
    id: string;
    campaign_mapping_id: string;
    publication_id?: string | null;
    category: ChangeCategory | string;
    scope?: "external" | "internal";
    summary: string;
    previous_value?: string | null;
    new_value?: string | null;
    reason?: string | null;
    effective_at: string;
    review_date?: string | null;
    actual_outcome?: string | null;
    video_url?: string | null;
    removed_at?: string | null;
    removal_reason?: string | null;
    is_manual: boolean;
    created_by_name?: string | null;
    created_at: string;
}

export interface CampaignChangeLogCreate {
    publication_id?: string | null;
    category: ChangeCategory;
    scope?: "external" | "internal";
    summary: string;
    previous_value?: string | null;
    new_value?: string | null;
    reason?: string | null;
    effective_at?: string | null;
    review_date?: string | null;
    video_url?: string | null;
    removed_at?: string | null;
    removal_reason?: string | null;
}

export interface CampaignNoteItem {
    id: string;
    campaign_mapping_id: string;
    content: string;
    is_pinned: boolean;
    created_by_name?: string | null;
    created_at: string;
    updated_at?: string | null;
}

export interface CampaignDailyTrendPoint {
    date: string;
    leads: number;
    interested: number;
    converted: number;
    spend: number;
}

export interface CampaignStageBreakdownItem {
    stage_id: string;
    stage_name: string;
    display_name: string;
    color?: string | null;
    count: number;
    pct: number;
}

export interface CampaignLeadRow {
    id: string;
    customer_id: string;
    customer_name: string;
    phone?: string | null;
    email?: string | null;
    postal_code?: string | null;
    stage_name: string;
    stage_display_name: string;
    stage_color?: string | null;
    assigned_to_name?: string | null;
    appointment_status?: string | null;
    is_converted: boolean;
    is_multi_campaign: boolean;
    language?: string | null;
    created_at?: string | null;
}

export interface ChangeComparisonPeriod {
    period_label: string;
    start_date: string;
    end_date: string;
    spend: number;
    spend_estimated: boolean;
    leads: number;
    cpl?: number | null;
}

export interface CampaignChangeComparison {
    change_log_id: string;
    summary: string;
    category: string;
    effective_date: string;
    before: ChangeComparisonPeriod;
    after: ChangeComparisonPeriod;
}

export interface CampaignLeadIntake {
    is_receiving: boolean;
    status_label: string;
    last_lead_at?: string | null;
    sync_source_id?: string | null;
    sync_source_name: string;
    last_synced_at?: string | null;
    last_sync_error?: string | null;
    meta_status?: string | null;
    sheet_sync_active?: boolean;
}

export interface CampaignDetailAnalytics {
    summary: CampaignMetricsBrief;
    daily_trend: CampaignDailyTrendPoint[];
    stage_breakdown: CampaignStageBreakdownItem[];
    leads: CampaignLeadRow[];
    leads_total: number;
    change_comparisons?: CampaignChangeComparison[];
    lead_intake?: CampaignLeadIntake | null;
}

// WhatsApp template update for campaign
export interface CampaignWhatsAppTemplateUpdate {
    whatsapp_template_id: string | null;
    whatsapp_auto_send: boolean;
}

export interface DealershipCampaignMappingList {
    dealership_id: string;
    dealership_name: string;
    items: DealershipCampaignMappingResponse[];
    total: number;
}

export async function getDealershipCampaignMappings(params?: {
    include_inactive?: boolean;
    date_from?: string;
    date_to?: string;
}): Promise<DealershipCampaignMappingResponse[]> {
    const response = await apiClient.get<DealershipCampaignMappingList>(CAMPAIGN_MAPPINGS_PREFIX, {
        params,
    });
    return response.data.items || [];
}

export async function getCampaignMapping(
    mappingId: string,
    params?: { date_from?: string; date_to?: string }
): Promise<DealershipCampaignMappingResponse> {
    const response = await apiClient.get<DealershipCampaignMappingResponse>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}`,
        { params }
    );
    return response.data;
}

export async function getCampaignAnalytics(
    mappingId: string,
    params?: {
        date_from?: string;
        date_to?: string;
        stage_filter?: string;
        search?: string;
        limit?: number;
        offset?: number;
    }
): Promise<CampaignDetailAnalytics> {
    const response = await apiClient.get<CampaignDetailAnalytics>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/analytics`,
        { params }
    );
    return response.data;
}

export async function updateCampaignStatus(
    mappingId: string,
    isActive: boolean,
    reason?: string
): Promise<DealershipCampaignMappingResponse> {
    const response = await apiClient.patch<DealershipCampaignMappingResponse>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/status`,
        { is_active: isActive, reason: reason || null }
    );
    return response.data;
}

export async function updateCampaignAdvancedSettings(
    mappingId: string,
    data: CampaignAdvancedSettingsUpdate
): Promise<DealershipCampaignMappingResponse> {
    const response = await apiClient.patch<DealershipCampaignMappingResponse>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/advanced`,
        data
    );
    return response.data;
}

export async function listCampaignSpend(mappingId: string): Promise<CampaignSpendEntry[]> {
    const response = await apiClient.get<CampaignSpendEntry[]>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/spend`
    );
    return response.data || [];
}

export async function createCampaignSpend(
    mappingId: string,
    data: CampaignSpendEntryCreate
): Promise<CampaignSpendEntry> {
    const response = await apiClient.post<CampaignSpendEntry>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/spend`,
        data
    );
    return response.data;
}

export async function deleteCampaignSpend(mappingId: string, entryId: string): Promise<void> {
    await apiClient.delete(`${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/spend/${entryId}`);
}

export async function listCampaignChangeLogs(mappingId: string): Promise<CampaignChangeLogItem[]> {
    const response = await apiClient.get<CampaignChangeLogItem[]>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/change-logs`
    );
    return response.data || [];
}

export async function createCampaignChangeLog(
    mappingId: string,
    data: CampaignChangeLogCreate
): Promise<CampaignChangeLogItem> {
    const response = await apiClient.post<CampaignChangeLogItem>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/change-logs`,
        data
    );
    return response.data;
}

export async function uploadCampaignChangeVideo(
    mappingId: string,
    file: File,
    options?: {
        changeLogId?: string | null;
        onProgress?: (percent: number) => void;
    }
): Promise<{ url: string; filename: string; content_type: string; size: number; change_log_id?: string | null }> {
    const formData = new FormData();
    formData.append("file", file);
    const qs = options?.changeLogId ? `?change_log_id=${encodeURIComponent(options.changeLogId)}` : "";
    const response = await apiClient.post<{
        url: string;
        filename: string;
        content_type: string;
        size: number;
        change_log_id?: string | null;
    }>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/change-logs/upload-video${qs}`,
        formData,
        {
            // Let the browser set multipart/form-data with the proper boundary
            headers: { "Content-Type": undefined as unknown as string },
            // Large video files need more than the default 30s timeout
            timeout: 600_000,
            onUploadProgress: (evt) => {
                if (options?.onProgress && evt.total) {
                    const pct = Math.min(99, Math.round((evt.loaded * 100) / evt.total));
                    options.onProgress(pct);
                }
            },
        }
    );
    return response.data;
}

export interface CampaignPublicationChangeItemCreate {
    category: ChangeCategory;
    summary: string;
    previous_value?: string | null;
    new_value?: string | null;
    reason?: string | null;
    video_url?: string | null;
    review_date?: string | null;
}

export interface CampaignPublicationCreate {
    title?: string | null;
    notes?: string | null;
    published_at?: string | null;
    ended_at?: string | null;
    changes: CampaignPublicationChangeItemCreate[];
}

export interface CampaignPublicationMetrics {
    leads: number;
    share_pct: number;
    daily_budget?: number | null;
    spend: number;
    spend_estimated: boolean;
    cpl?: number | null;
    worked: number;
    worked_pct: number;
    interested: number;
    interested_pct: number;
    stips: number;
    stips_pct: number;
    partner_sent: number;
    partner_sent_pct: number;
    appt_set: number;
    appt_set_pct: number;
    showed_up: number;
    show_rate_pct: number;
    no_show: number;
    no_show_pct: number;
    converted: number;
    converted_pct: number;
    lost: number;
    lost_pct: number;
    is_baseline: boolean;
    vs_publication_number?: number | null;
    leads_delta?: number | null;
    daily_budget_delta?: number | null;
    spend_delta?: number | null;
    cpl_delta?: number | null;
    worked_pct_delta?: number | null;
    interested_pct_delta?: number | null;
    stips_pct_delta?: number | null;
    partner_sent_pct_delta?: number | null;
    appt_set_pct_delta?: number | null;
    show_rate_pct_delta?: number | null;
    no_show_pct_delta?: number | null;
    converted_pct_delta?: number | null;
    lost_pct_delta?: number | null;
}

export interface CampaignPublicationItem {
    id: string;
    campaign_mapping_id: string;
    publication_number: number;
    title?: string | null;
    notes?: string | null;
    published_at: string;
    ended_at?: string | null;
    effective_end_at?: string | null;
    created_by_name?: string | null;
    created_at: string;
    changes: CampaignChangeLogItem[];
    metrics?: CampaignPublicationMetrics | null;
}

export async function listCampaignPublications(mappingId: string): Promise<CampaignPublicationItem[]> {
    const response = await apiClient.get<CampaignPublicationItem[]>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/publications`
    );
    return response.data || [];
}

export async function createCampaignPublication(
    mappingId: string,
    data: CampaignPublicationCreate
): Promise<CampaignPublicationItem> {
    const response = await apiClient.post<CampaignPublicationItem>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/publications`,
        data
    );
    return response.data;
}

export async function updateCampaignPublication(
    mappingId: string,
    publicationId: string,
    data: {
        title?: string | null;
        notes?: string | null;
        published_at?: string | null;
        ended_at?: string | null;
    }
): Promise<CampaignPublicationItem> {
    const response = await apiClient.patch<CampaignPublicationItem>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/publications/${publicationId}`,
        data
    );
    return response.data;
}

export async function deleteCampaignPublication(mappingId: string, publicationId: string): Promise<void> {
    await apiClient.delete(`${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/publications/${publicationId}`);
}

export async function addChangeToPublication(
    mappingId: string,
    publicationId: string,
    data: CampaignPublicationChangeItemCreate
): Promise<CampaignChangeLogItem> {
    const response = await apiClient.post<CampaignChangeLogItem>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/publications/${publicationId}/changes`,
        data
    );
    return response.data;
}

export async function deleteCampaignChangeLog(mappingId: string, logId: string): Promise<void> {
    await apiClient.delete(`${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/change-logs/${logId}`);
}

export async function updateCampaignChangeLog(
    mappingId: string,
    logId: string,
    data: {
        publication_id?: string | null;
        category?: ChangeCategory;
        scope?: "external" | "internal";
        summary?: string;
        previous_value?: string | null;
        new_value?: string | null;
        review_date?: string | null;
        actual_outcome?: string | null;
        reason?: string | null;
        video_url?: string | null;
        removed_at?: string | null;
        removal_reason?: string | null;
    }
): Promise<CampaignChangeLogItem> {
    const response = await apiClient.patch<CampaignChangeLogItem>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/change-logs/${logId}`,
        data
    );
    return response.data;
}

export async function listCampaignNotes(mappingId: string): Promise<CampaignNoteItem[]> {
    const response = await apiClient.get<CampaignNoteItem[]>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/notes`
    );
    return response.data || [];
}

export async function createCampaignNote(
    mappingId: string,
    content: string,
    isPinned: boolean = false
): Promise<CampaignNoteItem> {
    const response = await apiClient.post<CampaignNoteItem>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/notes`,
        { content, is_pinned: isPinned }
    );
    return response.data;
}

export async function updateCampaignNote(
    mappingId: string,
    noteId: string,
    data: { content?: string; is_pinned?: boolean }
): Promise<CampaignNoteItem> {
    const response = await apiClient.patch<CampaignNoteItem>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/notes/${noteId}`,
        data
    );
    return response.data;
}

export async function deleteCampaignNote(mappingId: string, noteId: string): Promise<void> {
    await apiClient.delete(`${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/notes/${noteId}`);
}

export async function updateCampaignMappingDisplayName(
    mappingId: string,
    displayName: string,
    targetingMessage?: string | null,
    language?: CampaignLanguage
): Promise<DealershipCampaignMappingResponse> {
    const response = await apiClient.put<DealershipCampaignMappingResponse>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/display-name`,
        {
            display_name: displayName,
            targeting_message: targetingMessage ?? null,
            ...(language ? { language } : {}),
        }
    );
    return response.data;
}

export async function applyCampaignVersionToPastLeads(
    mappingId: string,
    versionId: string
): Promise<{ updated_leads: number; display_name: string; targeting_message?: string | null }> {
    const response = await apiClient.post(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/versions/${versionId}/apply`
    );
    return response.data;
}

export async function updateCampaignWhatsAppTemplate(
    mappingId: string,
    data: CampaignWhatsAppTemplateUpdate
): Promise<DealershipCampaignMappingResponse> {
    const response = await apiClient.patch<DealershipCampaignMappingResponse>(
        `${CAMPAIGN_MAPPINGS_PREFIX}/${mappingId}/whatsapp-template`,
        data
    );
    return response.data;
}

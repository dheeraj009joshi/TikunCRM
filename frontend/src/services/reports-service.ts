import apiClient from "@/lib/api-client";

export interface PendingFollowUp {
    id: string;
    lead_id: string;
    lead_name: string;
    scheduled_at: string;
    notes?: string;
    is_overdue: boolean;
}

export interface PendingAppointment {
    id: string;
    lead_id: string;
    lead_name: string;
    title?: string;
    scheduled_at: string;
    location?: string;
    is_overdue: boolean;
}

export interface SalespersonPendingTasks {
    user_id: string;
    user_name: string;
    overdue_followups: PendingFollowUp[];
    upcoming_followups: PendingFollowUp[];
    overdue_appointments: PendingAppointment[];
    upcoming_appointments: PendingAppointment[];
    total_overdue: number;
    total_upcoming: number;
}

export interface AdminNotificationRequest {
    custom_message?: string;
    include_pending_tasks?: boolean;
}

export interface AdminNotificationResponse {
    success: boolean;
    message: string;
    notification_id?: string;
}

export interface UserCommunicationStats {
    user_id: string;
    user_name: string;
    total_calls: number;
    inbound_calls: number;
    outbound_calls: number;
    total_call_duration: number;
    missed_calls: number;
    total_sms_sent: number;
    total_sms_received: number;
    avg_response_time_minutes?: number;
}

export interface CommunicationOverviewResponse {
    period_start: string;
    period_end: string;
    dealership_id?: string;
    total_calls: number;
    total_sms: number;
    total_emails: number;
    user_stats: UserCommunicationStats[];
}

export interface TeamActivityItem {
    id: string;
    type: string;
    user_id?: string;
    user_name?: string;
    lead_id?: string;
    lead_name?: string;
    direction: string;
    summary: string;
    timestamp: string;
}

export interface TeamActivityResponse {
    items: TeamActivityItem[];
    total: number;
    page: number;
    page_size: number;
}

export interface DealershipSummary {
    total_leads: number;
    total_notes: number;
    total_calls?: number;
    total_appointments: number;
    total_follow_ups: number;
    active_leads: number;
    converted_leads: number;
    total_follow_ups_scheduled_in_period: number;
    total_follow_ups_completed_in_period: number;
    total_appointments_scheduled_in_period: number;
    total_appointments_confirmed_in_period: number;
    notes_friday: number;
    outbound_calls_friday: number;
    appointments_contacted_saturday: number;
    total_check_ins_in_period: number;
    appointments_from_past_leads_in_period?: number;
    check_ins_from_past_leads_in_period?: number;
}

export interface SalespersonAnalysisRow {
    user_id: string;
    user_name: string;
    leads_assigned: number;
    notes_added: number;
    follow_ups_total: number;
    follow_ups_pending: number;
    follow_ups_overdue: number;
    appointments_total: number;
    appointments_scheduled: number;
    appointments_confirmed: number;
    last_note_content?: string | null;
    follow_ups_scheduled_in_period: number;
    follow_ups_completed_in_period: number;
    appointments_scheduled_in_period: number;
    appointments_confirmed_in_period: number;
    notes_friday: number;
    outbound_calls_friday: number;
    appointments_contacted_saturday: number;
    check_ins_in_period: number;
    calls_in_period?: number;
    converted_in_period?: number;
}

export interface CheckInRow {
    visit_id: string;
    lead_id: string;
    lead_name: string;
    lead_phone?: string | null;
    assigned_to_id: string | null;
    assigned_to_name: string | null;
    checked_in_at: string;
    checked_in_by_name: string | null;
    outcome: string | null;
    partner_store_id?: string | null;
    partner_store_name?: string | null;
}

export interface PartnerStoreSoldRow {
    partner_store_id: string | null;
    partner_store_name: string;
    sold_count: number;
}

export interface PartnerStoreCheckInRow {
    partner_store_id: string | null;
    partner_store_name: string;
    check_in_count: number;
}

export interface StoreComparisonRow {
    partner_store_id: string;
    name: string;
    brand?: string | null;
    city?: string | null;
    state?: string | null;
    is_active: boolean;
    monthly_leads_min?: number | null;
    monthly_leads_max?: number | null;
    total_leads: number;
    active_leads: number;
    leads_sent: number;
    appointments_set: number;
    appointments_confirmed: number;
    check_ins: number;
    converted_leads: number;
    notes_count: number;
    follow_ups_count: number;
    conversion_rate: number | null;
    appt_set_rate: number | null;
    check_in_rate: number | null;
    show_to_close_rate: number | null;
}

export interface StoreComparisonTotals {
    total_leads: number;
    active_leads: number;
    leads_sent: number;
    appointments_set: number;
    appointments_confirmed: number;
    check_ins: number;
    converted_leads: number;
    notes_count: number;
    follow_ups_count: number;
    conversion_rate: number | null;
    appt_set_rate: number | null;
    check_in_rate: number | null;
    show_to_close_rate: number | null;
}

export interface StoreComparisonResponse {
    stores: StoreComparisonRow[];
    totals: StoreComparisonTotals;
}

export interface StoreComparisonFilters {
    date_from?: string;
    date_to?: string;
    dealership_id?: string;
    assigned_to?: string;
    bdc_agent_id?: string;
    source?: string;
    include_inactive?: boolean;
}

export interface DayOfWeekHeatRow {
    day_index: number;
    day_label: string;
    appointments_set: number;
    check_ins: number;
}

export interface MonthlyTrendRow {
    month: string;
    label: string;
    leads: number;
    appointments_set: number;
    check_ins: number;
    converted: number;
}

export interface DealershipAnalysisResponse {
    summary: DealershipSummary;
    salespeople: SalespersonAnalysisRow[];
    check_ins: CheckInRow[];
    sold_by_partner_store?: PartnerStoreSoldRow[];
    check_ins_by_partner_store?: PartnerStoreCheckInRow[];
    day_of_week_heatmap?: DayOfWeekHeatRow[];
    monthly_trend?: MonthlyTrendRow[];
    trend_granularity?: "daily" | "weekly" | "monthly";
}

/** Shared filters for all analytics endpoints */
export interface AnalyticsFilters {
    date_from?: string;
    date_to?: string;
    dealership_id?: string;
    assigned_to?: string;
    bdc_agent_id?: string;
    source?: string;
    stage_id?: string;
    partner_store_id?: string;
}

export interface LeadsCohortFilters {
    date_from?: string;
    date_to?: string;
    dealership_id?: string;
    assigned_to?: string[];
    bdc_agent_id?: string[];
    source?: string[];
    stage_id?: string[];
    partner_store_id?: string[];
    campaign?: string[];
    has_stip?: "yes" | "no";
    include_returning?: boolean;
    current_stage_only?: boolean;
    bdc_mode?: "activity" | "cohort";
}

export interface CohortDrillLead {
    id: string;
    name: string;
    phone?: string | null;
    email?: string | null;
    outcome?: string | null;
    stage?: string | null;
    source?: string | null;
    created_at?: string | null;
    last_inbound_at?: string | null;
    repeat_submission: boolean;
}

export interface CohortDrillResponse {
    metric: string;
    label: string;
    total: number;
    leads: CohortDrillLead[];
}

export interface CohortFunnelStep {
    key: string;
    label: string;
    count: number;
    pct_of_total: number;
    pct_of_prev?: number | null;
}

export interface CohortSummary {
    total_leads: number;
    worked_leads: number;
    worked_pct: number;
    untouched_leads: number;
    untouched_pct: number;
    interested_leads: number;
    interested_pct: number;
    interested_of_worked_pct: number;
    stips_leads: number;
    stips_pct: number;
    stips_of_interested_pct: number;
    partner_sent_leads: number;
    partner_sent_pct: number;
    appointment_set_leads: number;
    appointment_set_pct: number;
    showed_up_leads: number;
    showed_up_pct: number;
    show_rate_pct: number;
    no_show_leads: number;
    no_show_pct: number;
    converted_leads: number;
    converted_pct: number;
    close_rate_of_showed_pct: number;
    lost_leads: number;
    lost_pct: number;
    active_leads: number;
    active_pct: number;
    median_speed_to_lead_minutes?: number | null;
    avg_days_to_appointment?: number | null;
}

export interface CampaignStoreSoldRow {
    partner_store_name: string;
    count: number;
}

export interface CampaignCustomerRow {
    lead_id: string;
    customer_name: string;
    stage_name: string;
    converted: boolean;
    appt_set: boolean;
    showed_up: boolean;
    partner_store_name?: string | null;
    meta_platform?: string | null;
}

export interface CampaignChangeLeadSummary {
    lead_id: string;
    customer_name: string;
    stage_name: string;
    stage_color?: string | null;
    partner_store_name?: string | null;
    worked: boolean;
    interested: boolean;
    stips: boolean;
    partner_sent: boolean;
    appt_set: boolean;
    showed_up: boolean;
    no_show: boolean;
    converted: boolean;
    lost: boolean;
}

export interface CampaignChangeMatrixRow {
    change_log_id: string;
    category: string;
    scope?: "external" | "internal";
    summary: string;
    previous_value?: string | null;
    new_value?: string | null;
    reason?: string | null;
    effective_at: string;
    removed_at?: string | null;
    removal_reason?: string | null;
    video_url?: string | null;
    created_by_name?: string | null;
    lead_ids?: string[];
    leads: number;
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
    daily_budget?: number | null;
    spend?: number;
    spend_estimated?: boolean;
    cpl?: number | null;
}

export interface CampaignPublicationChangeItem {
    change_log_id: string;
    category: string;
    summary: string;
    previous_value?: string | null;
    new_value?: string | null;
    reason?: string | null;
    video_url?: string | null;
    effective_at: string;
    created_by_name?: string | null;
}

export interface CampaignPublicationMatrixRow {
    publication_id: string;
    publication_number: number;
    title?: string | null;
    notes?: string | null;
    published_at: string;
    effective_end_at?: string | null;
    changes: CampaignPublicationChangeItem[];
    /** Creative live during this publication window (carried forward) */
    creative_video_url?: string | null;
    creative_thumbnail_url?: string | null;
    creative_ad_name?: string | null;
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
    customers?: CampaignCustomerRow[];
}

export interface CampaignMatrixRow {
    campaign_mapping_id?: string | null;
    campaign_name: string;
    is_active?: boolean;
    meta_status?: string | null;
    started_at?: string | null;
    brand_category?: string;
    targeting_message?: string | null;
    currency?: string;
    budget_type?: string | null;
    daily_budget?: number | null;
    total_spend?: number;
    spend_estimated?: boolean;
    cpl?: number | null;
    cost_per_appt?: number | null;
    cost_per_sale?: number | null;
    meta_leads?: number;
    meta_cpl?: number | null;
    impressions?: number;
    clicks?: number;
    reach?: number;
    leads: number;
    share_pct: number;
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
    stores_sold?: CampaignStoreSoldRow[];
    customers?: CampaignCustomerRow[];
    publications?: CampaignPublicationMatrixRow[];
    daily_series?: { date: string; spend_usd: number; impressions: number; clicks: number; meta_leads: number }[];
    audiences?: {
        meta_adset_id: string;
        adset_name: string;
        summary?: string | null;
        age_min?: number | null;
        age_max?: number | null;
        genders?: string[];
        locations?: string[];
        languages?: string[];
        lookalikes?: { id?: string | null; name: string }[];
        specific_audiences?: { id?: string | null; name: string }[];
        excluded_audiences?: { id?: string | null; name: string }[];
        interests?: string[];
        advantage_audience?: boolean;
        audience_size_lower?: number | null;
        audience_size_upper?: number | null;
    }[];
    videos?: {
        video_id: string;
        video_name: string;
        thumbnail_url?: string | null;
        video_url?: string | null;
        spend_usd: number;
        impressions: number;
        clicks: number;
        meta_leads: number;
        plays_3s?: number;
        plays_p25?: number;
        plays_p50?: number;
        plays_p75?: number;
        plays_p100?: number;
        daily: {
            date: string;
            spend_usd: number;
            impressions: number;
            clicks: number;
            meta_leads: number;
            plays_3s?: number;
            plays_p25?: number;
            plays_p50?: number;
            plays_p75?: number;
            plays_p100?: number;
        }[];
    }[];
    placements?: {
        key: string;
        label: string;
        spend_usd: number;
        impressions: number;
        clicks: number;
        meta_leads: number;
        daily: { date: string; spend_usd: number; impressions: number; clicks: number; meta_leads: number }[];
    }[];
    ad_rankings?: {
        ad_name: string;
        quality_ranking?: string | null;
        engagement_rate_ranking?: string | null;
        conversion_rate_ranking?: string | null;
        thru_plays?: number;
        avg_watch_seconds?: number | null;
    }[];
    change_history?: CampaignChangeMatrixRow[];
    change_leads_map?: Record<string, CampaignChangeLeadSummary>;
}

export interface StageMatrixRow {
    stage_id: string;
    stage_name: string;
    display_name: string;
    color?: string | null;
    is_terminal: boolean;
    count: number;
    pct_of_total: number;
}

export interface AppointmentStatusMatrixRow {
    status: string;
    label: string;
    count: number;
    pct_of_appointments: number;
}

export interface AppointmentsSummary {
    total_appointments: number;
    active_outcome_denominator: number;
    showed_up: number;
    show_rate_pct: number;
    no_show: number;
    no_show_rate_pct: number;
    cancelled: number;
    cancel_rate_pct: number;
    rescheduled: number;
    sold_leads: number;
    by_status: AppointmentStatusMatrixRow[];
}

export interface PartnerStoreMatrixRow {
    partner_store_id?: string | null;
    partner_store_name: string;
    leads_sent: number;
    share_pct: number;
    appt_set: number;
    appt_set_pct: number;
    showed_up: number;
    show_rate_pct: number;
    no_show: number;
    no_show_pct: number;
    cancelled: number;
    sold: number;
    close_rate_of_showed_pct: number;
    sold_of_sent_pct: number;
}

export interface BdcAgentProductivityRow {
    user_id: string;
    user_name: string;
    email?: string | null;
    role?: string | null;
    leads_worked: number;
    calls_made: number;
    connected_calls: number;
    connect_rate_pct: number;
    avg_call_duration_seconds: number;
    notes_added: number;
    touches_total: number;
    avg_touches_per_lead: number;
    median_speed_to_lead_minutes?: number | null;
    stips_leads: number;
    appts_scheduled: number;
    appt_set_rate_pct: number;
    appts_arrived: number;
    show_rate_pct: number;
    appts_no_show: number;
    no_show_rate_pct: number;
    appts_cancelled: number;
    sold_leads: number;
    sold_rate_pct: number;
}

export interface LeadCohortAnalysisResponse {
    date_from?: string | null;
    date_to?: string | null;
    dealership_id?: string | null;
    bdc_mode: "activity" | "cohort";
    include_returning: boolean;
    available_campaigns: string[];
    available_campaign_options?: Array<{ name: string; is_active: boolean }>;
    available_brands?: string[];
    summary: CohortSummary;
    funnel: CohortFunnelStep[];
    campaigns: CampaignMatrixRow[];
    stages: StageMatrixRow[];
    appointments: AppointmentsSummary;
    partner_stores: PartnerStoreMatrixRow[];
    bdc_agents: BdcAgentProductivityRow[];
    bdc_totals: BdcAgentProductivityRow;
}

export interface LeadsOverTimeItem {
    date: string;
    leads_created: number;
    leads_converted: number;
}

export interface LeadsOverTimeResponse {
    series: LeadsOverTimeItem[];
}

export interface LeadsByStageItem {
    stage_id: string;
    stage_name: string;
    count: number;
}

export interface LeadsByStageResponse {
    items: LeadsByStageItem[];
}

export interface LeadsBySourceItem {
    source: string;
    count: number;
}

export interface LeadsBySourceResponse {
    items: LeadsBySourceItem[];
}

export interface ActivitiesOverTimeItem {
    date: string;
    activities: number;
    notes: number;
}

export interface ActivitiesOverTimeResponse {
    series: ActivitiesOverTimeItem[];
}

// Daily Activity Tracking Types
export interface DailyActivityItem {
    id: string;
    type: string;
    user_id?: string;
    user_name?: string;
    lead_id?: string;
    lead_name?: string;
    description: string;
    meta_data?: Record<string, unknown>;
    created_at: string;
    is_reply?: boolean;
    parent_id?: string;
}

export interface SalespersonDailySummary {
    user_id: string;
    user_name: string;
    user_email: string;
    notes_count: number;
    calls_count: number;
    call_duration_total: number;
    follow_ups_completed: number;
    follow_ups_scheduled: number;
    appointments_completed: number;
    appointments_scheduled: number;
    emails_sent: number;
    leads_worked: number;
    customers_contacted: number;
    activities: DailyActivityItem[];
}

export interface DailyActivityResponse {
    date_from: string;
    date_to: string;
    dealership_id?: string;
    total_activities: number;
    total_notes: number;
    total_calls: number;
    total_follow_ups_completed: number;
    total_appointments: number;
    salespersons: SalespersonDailySummary[];
}

export interface DailyActivityFilters {
    date_from?: string;
    date_to?: string;
    dealership_id?: string;
    user_id?: string;
    activity_types?: string;
}

// Sold Cars Report Types
export interface SoldCarItem {
    lead_id: string;
    lead_name: string;
    phone?: string;
    email?: string;
    sold_date: string;
    salesperson_id?: string;
    salesperson_name?: string;
    source?: string;
    campaign_display?: string;
    sent_to_partner_store_id?: string | null;
    sent_to_partner_store_name?: string | null;
    sent_to_partner_store_brand?: string | null;
    sold_to_partner_store_id?: string | null;
    sold_to_partner_store_name?: string | null;
    sold_to_partner_store_brand?: string | null;
    notes_count: number;
    follow_ups_count: number;
    appointments_count: number;
    total_activities: number;
}

export interface SoldCarsResponse {
    date_from?: string;
    date_to?: string;
    dealership_id?: string;
    total_sold: number;
    items: SoldCarItem[];
}

export interface SoldCarsFilters {
    date_from?: string;
    date_to?: string;
    dealership_id?: string;
    assigned_to?: string;
    bdc_agent_id?: string;
}

/** Team touch & close report (salespeople only; excludes current user on server) */
export interface TeamTouchSalespersonRow {
    user_id: string;
    user_name: string;
    leads_touched: number;
    sold_count: number;
    closing_percentage: number;
}

export interface TeamTouchSalesMetricsResponse {
    date_from?: string;
    date_to?: string;
    dealership_id?: string;
    salespeople_count: number;
    unique_leads_touched: number;
    avg_leads_touched_per_salesperson: number;
    sold_among_touched: number;
    closing_percentage: number;
    salespeople: TeamTouchSalespersonRow[];
}

export interface TeamTouchSalesMetricsFilters {
    date_from?: string;
    date_to?: string;
    dealership_id?: string;
}

/** BDC flexible export report filters */
export interface BdcExportFilters {
    dealership_id?: string;
    all_dealerships?: boolean;
    bdc_agent_id?: string;
    assigned_to?: string;
    stage_id?: string;
    source?: string;
    is_active?: boolean;
    search?: string;
    lead_date_from?: string;
    lead_date_to?: string;
    sold_date_from?: string;
    sold_date_to?: string;
    appointment_date_from?: string;
    appointment_date_to?: string;
    appointment_statuses?: string;
    appointment_funnel?: string;
    has_appointment?: boolean;
    sold_only?: boolean;
    converted_only?: boolean;
}

export interface BdcExportRow {
    lead_id: string;
    full_name: string;
    email: string;
    phone: string;
    stage: string;
    source: string;
    lead_created: string;
    dealership: string;
    partner_store: string;
    bdc_agent: string;
    salesperson: string;
    is_active: boolean;
    converted_at: string;
    latest_appt_status: string;
    latest_appt_date: string;
    appt_count: number;
    showroom_check_in: string;
    lead_trust_score?: number | null;
    guest_trust_score?: number | null;
    qualification_details?: string;
    guest_qr_url: string;
    guest_auto_generated: boolean;
}

export interface BdcExportPreviewResponse {
    total: number;
    items: BdcExportRow[];
    auto_generated_count: number;
    missing_guest_count: number;
}

export const ReportsService = {
    /**
     * Get pending tasks for a salesperson
     */
    async getSalespersonPendingTasks(userId: string): Promise<SalespersonPendingTasks> {
        const response = await apiClient.get(`/reports/salesperson/${userId}/pending-tasks`);
        return response.data;
    },

    /**
     * Send notification from admin to salesperson
     */
    async notifySalesperson(
        userId: string,
        data: AdminNotificationRequest
    ): Promise<AdminNotificationResponse> {
        const response = await apiClient.post(`/reports/notify-salesperson/${userId}`, data);
        return response.data;
    },

    /**
     * Get communication overview for admin monitoring
     */
    async getCommunicationOverview(days: number = 7): Promise<CommunicationOverviewResponse> {
        const response = await apiClient.get("/reports/communications/overview", {
            params: { days }
        });
        return response.data;
    },

    /**
     * Get team activity feed for admin monitoring
     */
    async getTeamActivity(params?: {
        page?: number;
        page_size?: number;
        user_id?: string;
        type?: string;
    }): Promise<TeamActivityResponse> {
        const response = await apiClient.get("/reports/communications/activity", { params });
        return response.data;
    },

    /**
     * Get full dealership analysis: summary totals and per-salesperson metrics
     */
    async getDealershipAnalysis(params?: AnalyticsFilters): Promise<DealershipAnalysisResponse> {
        const response = await apiClient.get("/reports/analysis", { params });
        return response.data;
    },

    async getLeadsOverTime(filters?: AnalyticsFilters, group_by: "day" | "week" = "day"): Promise<LeadsOverTimeResponse> {
        const response = await apiClient.get("/reports/analytics/leads-over-time", {
            params: { ...filters, group_by }
        });
        return response.data;
    },

    async getLeadsByStage(filters?: AnalyticsFilters): Promise<LeadsByStageResponse> {
        const response = await apiClient.get("/reports/analytics/leads-by-stage", { params: filters });
        return response.data;
    },

    async getLeadsBySource(filters?: AnalyticsFilters): Promise<LeadsBySourceResponse> {
        const response = await apiClient.get("/reports/analytics/leads-by-source", { params: filters });
        return response.data;
    },

    async getActivitiesOverTime(filters?: AnalyticsFilters): Promise<ActivitiesOverTimeResponse> {
        const response = await apiClient.get("/reports/analytics/activities-over-time", { params: filters });
        return response.data;
    },

    async getLeadsCohortAnalysis(filters?: LeadsCohortFilters): Promise<LeadCohortAnalysisResponse> {
        const response = await apiClient.get("/reports/analytics/leads-cohort", {
            params: filters,
            paramsSerializer: { indexes: null },
        });
        return response.data;
    },

    async getLeadsCohortDrill(metric: string, filters?: LeadsCohortFilters): Promise<CohortDrillResponse> {
        const response = await apiClient.get("/reports/analytics/leads-cohort/drill", {
            params: { ...filters, metric },
            paramsSerializer: { indexes: null },
        });
        return response.data;
    },

    /**
     * Get detailed daily activities grouped by salesperson.
     * For admin oversight of daily salesperson work.
     */
    async getDailyActivities(filters?: DailyActivityFilters): Promise<DailyActivityResponse> {
        const response = await apiClient.get("/reports/daily-activities", { params: filters });
        return response.data;
    },

    /**
     * Get sold cars (converted leads) report with activity counts.
     * Returns leads that have been marked as converted/sold.
     */
    async getSoldCars(filters?: SoldCarsFilters): Promise<SoldCarsResponse> {
        const response = await apiClient.get("/reports/sold-cars", { params: filters });
        return response.data;
    },

    /**
     * Leads "touched" = distinct leads with a note_added or call_logged activity by a salesperson
     * (excludes current user) in the period. Sold/close uses Sold Cars date rules.
     */
    async getTeamTouchSalesMetrics(
        filters?: TeamTouchSalesMetricsFilters
    ): Promise<TeamTouchSalesMetricsResponse> {
        const response = await apiClient.get("/reports/team-touch-sales-metrics", {
            params: filters,
        });
        return response.data;
    },

    async getStoreComparison(
        filters?: StoreComparisonFilters
    ): Promise<StoreComparisonResponse> {
        const response = await apiClient.get("/reports/store-comparison", {
            params: filters,
        });
        return response.data;
    },

    async previewBdcExport(filters?: BdcExportFilters, limit = 100): Promise<BdcExportPreviewResponse> {
        const response = await apiClient.get("/reports/bdc/preview", {
            params: { ...filters, limit },
        });
        return response.data;
    },

    async downloadBdcExport(
        filters?: BdcExportFilters,
        format: "zip" | "xlsx" | "pdf" = "zip"
    ): Promise<{ blob: Blob; filename: string }> {
        const response = await apiClient.get("/reports/bdc/export", {
            params: { ...filters, format },
            responseType: "blob",
        });
        const disposition = response.headers["content-disposition"] as string | undefined;
        let filename = `bdc-report.${format === "xlsx" ? "xlsx" : format === "pdf" ? "pdf" : "zip"}`;
        if (disposition) {
            const quoted = disposition.match(/filename="([^"]+)"/);
            const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i);
            if (quoted?.[1]) {
                filename = quoted[1];
            } else if (encoded?.[1]) {
                filename = decodeURIComponent(encoded[1]);
            }
        }
        return { blob: response.data, filename };
    },
};

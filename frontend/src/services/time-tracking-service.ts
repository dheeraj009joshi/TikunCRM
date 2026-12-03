/**
 * BDC time tracking — clock-in/out, timesheets, and payouts.
 * Clocking in is independent of CRM login.
 */
import apiClient from "@/lib/api-client"

export interface HoursBreakdown {
    regular_hours: number | string
    overtime_hours: number | string
    unpaid_hours?: number | string
    payable_hours?: number | string
    total_hours: number | string
    regular_pay: number | string
    overtime_pay: number | string
    estimated_pay: number | string
}

export interface HourCaps {
    max_hours_week?: number | string | null
    monday?: number | string | null
    tuesday?: number | string | null
    wednesday?: number | string | null
    thursday?: number | string | null
    friday?: number | string | null
    saturday?: number | string | null
    sunday?: number | string | null
}

export interface BonusSettings {
    bonus_enabled: boolean
    bonus_per_checkin: number | string
    bonus_per_sold: number | string
}

export interface BonusBreakdown {
    bonus_enabled: boolean
    checkin_count: number
    sold_count: number
    bonus_per_checkin: number | string
    bonus_per_sold: number | string
    checkin_bonus: number | string
    sold_bonus: number | string
    total_bonus: number | string
}

export interface CallWorkStats {
    talk_seconds: number
    talk_hours: number | string
    call_count: number
    inbound_count: number
    outbound_count: number
    avg_call_seconds: number
    utilization_pct?: number | string | null
}

export interface TimeEntryUserBrief {
    id: string
    first_name: string
    last_name: string
    email: string
}

export interface TimeEntry {
    id: string
    user_id: string
    clock_in_at: string
    clock_out_at?: string | null
    hourly_rate?: number | string | null
    overtime_multiplier: number | string
    clock_in_note?: string | null
    notes?: string | null
    source: string
    is_open: boolean
    duration_seconds: number
    edited_at?: string | null
    edit_reason?: string | null
    over_cap_approved?: boolean
    over_cap_approved_at?: string | null
    user?: TimeEntryUserBrief | null
    activity_count?: number
}

export interface TimeEntryListResponse {
    items: TimeEntry[]
    total: number
    page: number
    page_size: number
}

export interface ClockStatus {
    is_clocked_in: boolean
    current_entry: TimeEntry | null
    elapsed_seconds: number
    hourly_rate: number | string | null
    overtime_multiplier: number | string
    overtime_threshold_hours: number | string
    rate_missing: boolean
    long_shift_warning: boolean
    today: HoursBreakdown
    this_week: HoursBreakdown
    this_month: HoursBreakdown
    today_calls?: CallWorkStats
    this_week_calls?: CallWorkStats
    this_month_calls?: CallWorkStats
    on_call?: boolean
    current_call_seconds?: number
    hour_caps?: HourCaps
    over_cap_warning?: boolean
    bonus_settings?: BonusSettings
    today_bonus?: BonusBreakdown
    this_week_bonus?: BonusBreakdown
    this_month_bonus?: BonusBreakdown
}

export interface DailyPayoutRow {
    date: string
    weekday: string
    regular_hours: number | string
    overtime_hours: number | string
    total_hours: number | string
    estimated_pay: number | string
    entry_count: number
    unpaid_hours?: number | string
    payable_hours?: number | string
    daily_cap?: number | string | null
    over_cap_approved?: boolean
    call_work?: CallWorkStats
    bonus?: BonusBreakdown
    total_payout?: number | string
}

export interface PayoutSummary {
    period: string
    timezone: string
    period_start: string
    period_end: string
    hourly_rate: number | string | null
    overtime_multiplier: number | string
    overtime_threshold_hours: number | string
    totals: HoursBreakdown
    hour_caps?: HourCaps
    call_work?: CallWorkStats
    bonus_settings?: BonusSettings
    bonus?: BonusBreakdown
    total_payout?: number | string
    days: DailyPayoutRow[]
    entries: TimeEntry[]
    activities?: ShiftActivity[]
}

export interface ShiftActivity {
    id: string
    type: string
    description: string
    created_at: string
    lead_id?: string | null
    lead_name?: string | null
    time_entry_id?: string | null
    meta_data?: Record<string, unknown>
}

export interface AgentRosterItem {
    id: string
    first_name: string
    last_name: string
    email: string
    is_active: boolean
    hourly_rate: number | string | null
    hour_caps?: HourCaps
    bonus_settings?: BonusSettings
    is_clocked_in: boolean
    clock_in_at?: string | null
    elapsed_seconds: number
    on_call?: boolean
    this_week: HoursBreakdown
    this_month: HoursBreakdown
    today: HoursBreakdown
    today_calls?: CallWorkStats
    this_week_calls?: CallWorkStats
    today_bonus?: BonusBreakdown
    this_week_bonus?: BonusBreakdown
    this_month_bonus?: BonusBreakdown
}

export interface AgentRoster {
    items: AgentRosterItem[]
    clocked_in_count: number
    on_call_count?: number
    team_week: HoursBreakdown
    team_month: HoursBreakdown
    team_week_calls?: CallWorkStats
    team_week_bonus?: BonusBreakdown
    team_month_bonus?: BonusBreakdown
}

export type PayoutPeriod = "today" | "this_week" | "last_week" | "this_month" | "last_month" | "this_year"

export const TimeTrackingService = {
    async getStatus(timezone?: string): Promise<ClockStatus> {
        const response = await apiClient.get("/time-tracking/status", {
            params: timezone ? { timezone } : undefined,
        })
        return response.data
    },

    async clockIn(note?: string): Promise<TimeEntry> {
        const response = await apiClient.post("/time-tracking/clock-in", { note: note || null })
        return response.data
    },

    async clockOut(note?: string): Promise<TimeEntry> {
        const response = await apiClient.post("/time-tracking/clock-out", { note: note || null })
        return response.data
    },

    async listEntries(params: {
        date_from?: string
        date_to?: string
        page?: number
        page_size?: number
    } = {}): Promise<TimeEntryListResponse> {
        const response = await apiClient.get("/time-tracking/entries", { params })
        return response.data
    },

    async getPayouts(period: PayoutPeriod, timezone?: string): Promise<PayoutSummary> {
        const response = await apiClient.get("/time-tracking/payouts", {
            params: { period, ...(timezone ? { timezone } : {}) },
        })
        return response.data
    },

    async getEntryActivities(entryId: string): Promise<{ items: ShiftActivity[]; total: number; truncated: boolean }> {
        const response = await apiClient.get(`/time-tracking/entries/${entryId}/activities`)
        return response.data
    },

    async getRoster(timezone?: string): Promise<AgentRoster> {
        const response = await apiClient.get("/time-tracking/admin/roster", {
            params: timezone ? { timezone } : undefined,
        })
        return response.data
    },

    async setHourlyRate(userId: string, hourlyRate: number, timezone?: string): Promise<AgentRosterItem> {
        const response = await apiClient.patch(
            `/time-tracking/admin/agents/${userId}/rate`,
            { hourly_rate: hourlyRate },
            { params: timezone ? { timezone } : undefined }
        )
        return response.data
    },

    async setHourCaps(userId: string, caps: HourCaps, timezone?: string): Promise<AgentRosterItem> {
        const response = await apiClient.patch(
            `/time-tracking/admin/agents/${userId}/caps`,
            caps,
            { params: timezone ? { timezone } : undefined }
        )
        return response.data
    },

    async setBonusSettings(
        userId: string,
        settings: BonusSettings,
        timezone?: string
    ): Promise<AgentRosterItem> {
        const response = await apiClient.patch(
            `/time-tracking/admin/agents/${userId}/bonus`,
            settings,
            { params: timezone ? { timezone } : undefined }
        )
        return response.data
    },

    async setOverCapApproved(entryId: string, approved: boolean): Promise<TimeEntry> {
        const response = await apiClient.patch(`/time-tracking/admin/entries/${entryId}/over-cap`, {
            approved,
        })
        return response.data
    },

    async approveOverCapDay(
        userId: string,
        date: string,
        approved: boolean,
        timezone?: string
    ): Promise<{ updated: number; date: string; approved: boolean }> {
        const response = await apiClient.post(`/time-tracking/admin/agents/${userId}/approve-day`, {
            date,
            approved,
            timezone: timezone || null,
        })
        return response.data
    },

    async adminEntries(params: {
        user_id?: string
        date_from?: string
        date_to?: string
        page?: number
        page_size?: number
    } = {}): Promise<TimeEntryListResponse> {
        const response = await apiClient.get("/time-tracking/admin/entries", { params })
        return response.data
    },

    async adminPayouts(userId: string, period: PayoutPeriod, timezone?: string): Promise<PayoutSummary> {
        const response = await apiClient.get(`/time-tracking/admin/payouts/${userId}`, {
            params: { period, ...(timezone ? { timezone } : {}) },
        })
        return response.data
    },

    async editEntry(
        entryId: string,
        data: {
            clock_in_at?: string
            clock_out_at?: string
            notes?: string
            reason: string
        }
    ): Promise<TimeEntry> {
        const response = await apiClient.patch(`/time-tracking/admin/entries/${entryId}`, data)
        return response.data
    },

    async forceClockOut(entryId: string, note?: string): Promise<TimeEntry> {
        const response = await apiClient.post(`/time-tracking/admin/entries/${entryId}/force-clock-out`, {
            note: note || "Force clock-out by admin",
        })
        return response.data
    },
}

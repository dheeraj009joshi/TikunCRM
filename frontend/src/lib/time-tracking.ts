import { BonusBreakdown, BonusSettings, HoursBreakdown, CallWorkStats } from "@/services/time-tracking-service"

export function num(value: number | string | null | undefined): number {
    if (value == null || value === "") return 0
    const n = typeof value === "number" ? value : Number(value)
    return Number.isFinite(n) ? n : 0
}

export function formatMoney(value: number | string | null | undefined): string {
    return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
    }).format(num(value))
}

export function formatHours(value: number | string | null | undefined): string {
    const totalMinutes = Math.round(num(value) * 60)
    const hrs = Math.floor(Math.abs(totalMinutes) / 60)
    const mins = Math.abs(totalMinutes) % 60
    if (hrs === 0 && mins === 0) return "0h 00m"
    return `${hrs}h ${String(mins).padStart(2, "0")}m`
}

export function formatElapsed(totalSeconds: number): string {
    const secs = Math.max(0, Math.floor(totalSeconds))
    const h = Math.floor(secs / 3600)
    const m = Math.floor((secs % 3600) / 60)
    const s = secs % 60
    return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":")
}

export function formatPercent(value: number | string | null | undefined): string {
    if (value == null || value === "") return "—"
    return `${Math.round(num(value))}%`
}

export function formatPayHint(
    payableHours: number | string | null | undefined,
    hourlyRate: number | string | null | undefined,
    overtimeHours: number | string | null | undefined = 0,
    multiplier: number | string | null | undefined = 1.5
): string {
    if (hourlyRate == null || hourlyRate === "") {
        return "Set an hourly rate to estimate pay"
    }
    const payable = num(payableHours)
    const ot = num(overtimeHours)
    const rate = num(hourlyRate)
    const otMult = num(multiplier) || 1.5
    if (ot > 0) {
        const regular = Math.max(payable - ot, 0)
        return `${formatHours(regular)} × ${formatMoney(rate)} + ${formatHours(ot)} OT at ${otMult}×`
    }
    return `${formatHours(payable)} × ${formatMoney(rate)}/hr`
}

export function emptyBreakdown(): HoursBreakdown {
    return {
        regular_hours: 0,
        overtime_hours: 0,
        unpaid_hours: 0,
        payable_hours: 0,
        total_hours: 0,
        regular_pay: 0,
        overtime_pay: 0,
        estimated_pay: 0,
    }
}

export function emptyCallWork(): CallWorkStats {
    return {
        talk_seconds: 0,
        talk_hours: 0,
        call_count: 0,
        inbound_count: 0,
        outbound_count: 0,
        avg_call_seconds: 0,
        utilization_pct: null,
    }
}

export function emptyBonusSettings(): BonusSettings {
    return {
        bonus_enabled: false,
        bonus_per_checkin: 0,
        bonus_per_sold: 0,
    }
}

export function emptyBonus(): BonusBreakdown {
    return {
        bonus_enabled: false,
        checkin_count: 0,
        sold_count: 0,
        bonus_per_checkin: 0,
        bonus_per_sold: 0,
        checkin_bonus: 0,
        sold_bonus: 0,
        total_bonus: 0,
    }
}

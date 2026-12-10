"use client"

import * as React from "react"
import Link from "next/link"
import {
    Calendar,
    Car,
    ChevronDown,
    ChevronRight,
    DollarSign,
    ExternalLink,
    Facebook,
    Film,
    History,
    Instagram,
    Play,
    Users,
    Video,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { LeadNameButton } from "@/components/leads/lead-name-button"
import { Badge } from "@/components/ui/badge"
import type {
    CreativeItemResponse,
    DailyMetricPoint,
    PlacementResponse,
    VideoAssetDailyPoint,
    VideoAssetResponse,
} from "@/services/meta-campaigns-service"
import {
    PublicationPeriodDialog,
    type PeriodAudience,
} from "@/components/analytics/publication-period-dialog"

export interface CampaignDetailChangeItem {
    change_log_id: string
    category: string
    summary: string
    previous_value?: string | null
    new_value?: string | null
    reason?: string | null
    video_url?: string | null
    effective_at?: string | null
}

export interface CampaignDetailPublicationItem {
    publication_id: string
    publication_number: number
    title?: string | null
    published_at: string
    effective_end_at?: string | null
    spend: number
    leads: number
    meta_leads?: number
    cpl?: number | null
    interested: number
    appt_set: number
    showed_up: number
    converted: number
    changes?: CampaignDetailChangeItem[]
    creative_video_url?: string | null
    creative_thumbnail_url?: string | null
    creative_ad_name?: string | null
    customers?: {
        lead_id: string
        customer_name: string
        stage_name?: string
        meta_platform?: string | null
    }[]
}

export interface CampaignDetailPanelProps {
    campaignName: string
    campaignMappingId?: string | null
    isActive?: boolean
    startedAt?: string | null
    metaCampaignId?: string | null
    metaStatus?: string | null
    frequency?: number | null
    cpc?: number | null
    cpm?: number | null
    totalSpend: number
    metaLeads?: number
    metaCpl?: number | null
    crmLeads: number
    crmCpl?: number | null
    interested: number
    interestedPct?: number
    apptSet: number
    apptSetPct?: number
    showedUp: number
    showRatePct?: number
    sold: number
    costPerSale?: number | null
    dailySeries?: DailyMetricPoint[]
    creatives?: CreativeItemResponse[]
    videos?: VideoAssetResponse[]
    placements?: PlacementResponse[]
    rankings?: {
        ad_name: string
        quality_ranking?: string | null
        engagement_rate_ranking?: string | null
        conversion_rate_ranking?: string | null
        thru_plays?: number
        avg_watch_seconds?: number | null
    }[]
    publications: CampaignDetailPublicationItem[]
    audiences?: PeriodAudience[]
    currencySymbol?: string
    fxRate?: number
    /** Optional bottom slot (e.g., "Everyone in this campaign" customer list in Leads Analysis) */
    footerSlot?: React.ReactNode
}

type EventFilter = "all" | "publications" | "creative" | "budget" | "targeting" | "other"

function fmtMoney(val: number | null | undefined, symbol = "$", fxRate = 1.0, digits = 2): string {
    if (val === null || val === undefined || Number.isNaN(val)) return "—"
    const converted = val * (fxRate || 1.0)
    return `${symbol}${converted.toLocaleString(undefined, {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    })}`
}

function fmtShortDate(iso?: string | null): string {
    if (!iso) return "—"
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
}

function fmtChangeWhen(iso?: string | null): string {
    if (!iso) return ""
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ""
    const day = d.toLocaleDateString(undefined, { day: "numeric", month: "short" })
    const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    return `${day} · ${time}`
}

function isoDay(iso?: string | null): string | null {
    if (!iso) return null
    return iso.slice(0, 10)
}

interface WatchCounts {
    plays_3s: number
    plays_p25: number
    plays_p50: number
    plays_p75: number
    plays_p100: number
}

interface PeriodVideo extends WatchCounts {
    video_id: string
    video_name: string
    video_url?: string | null
    thumbnail_url?: string | null
    spend: number
    impressions: number
    clicks: number
    meta_leads: number
    daily: VideoAssetDailyPoint[]
}

function watchFrom(source: Partial<WatchCounts> | undefined): WatchCounts {
    return {
        plays_3s: source?.plays_3s || 0,
        plays_p25: source?.plays_p25 || 0,
        plays_p50: source?.plays_p50 || 0,
        plays_p75: source?.plays_p75 || 0,
        plays_p100: source?.plays_p100 || 0,
    }
}

function addWatch(target: WatchCounts, source: Partial<WatchCounts> | undefined) {
    target.plays_3s += source?.plays_3s || 0
    target.plays_p25 += source?.plays_p25 || 0
    target.plays_p50 += source?.plays_p50 || 0
    target.plays_p75 += source?.plays_p75 || 0
    target.plays_p100 += source?.plays_p100 || 0
}

function sumWatch(days: VideoAssetDailyPoint[]): WatchCounts {
    const total = watchFrom(undefined)
    for (const day of days) addWatch(total, day)
    return total
}

function rate(part: number, whole: number): number | null {
    if (!whole) return null
    return part / whole
}

function fmtRate(value: number | null): string {
    if (value === null || Number.isNaN(value)) return "—"
    return `${Math.round(value * 100)}%`
}

function fmtHook(plays: number, impressions: number): string {
    if (!plays || !impressions) return "—"
    return fmtRate(plays / impressions)
}

function leadWord(count: number): string {
    return `${count} ${count === 1 ? "lead" : "leads"}`
}

interface PlacementLine {
    key: string
    label: string
    platform?: string | null
    spend: number
    impressions: number
    clicks: number
    meta_leads: number
}

function placementPlatform(row: { platform?: string | null; label: string }): "facebook" | "instagram" | "other" {
    const value = `${row.platform || ""} ${row.label}`.toLowerCase()
    if (value.includes("instagram")) return "instagram"
    if (value.includes("facebook") || value.includes("messenger")) return "facebook"
    return "other"
}

function PlacementLogo({ row }: { row: { platform?: string | null; label: string } }) {
    const kind = placementPlatform(row)
    if (kind === "instagram") {
        return (
            <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] bg-gradient-to-br from-[#f9ce34] via-[#ee2a7b] to-[#6228d7] text-white">
                <Instagram className="h-2.5 w-2.5" />
            </span>
        )
    }
    if (kind === "facebook") {
        return (
            <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] bg-[#1877F2] text-white">
                <Facebook className="h-2.5 w-2.5" />
            </span>
        )
    }
    return <span className="inline-flex h-4 w-4 shrink-0 rounded-[5px] bg-slate-200" />
}

function PlacementBreakdown({
    rows,
    currencySymbol,
    fxRate,
}: {
    rows: PlacementLine[]
    currencySymbol: string
    fxRate: number
}) {
    const [open, setOpen] = React.useState(true)
    const [showAll, setShowAll] = React.useState(false)
    if (rows.length === 0) return null
    const visible = showAll ? rows : rows.slice(0, 5)
    return (
        <div className="overflow-hidden rounded-xl border bg-background">
            <div className="flex items-center justify-between gap-2 px-3 py-2">
                <button
                    type="button"
                    onClick={() => setOpen((value) => !value)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold"
                >
                    {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                    Placement breakdown
                </button>
                <div className="text-[11px] text-muted-foreground">
                    {rows.length} placement{rows.length === 1 ? "" : "s"}
                    {rows.length > 5 && (
                        <>
                            {" · "}
                            <button type="button" className="font-medium text-blue-600 hover:underline" onClick={() => setShowAll((value) => !value)}>
                                {showAll ? "Show less" : "View all"}
                            </button>
                        </>
                    )}
                </div>
            </div>
            {open && (
                <div className="border-t">
                    <table className="w-full table-fixed text-xs">
                        <thead>
                            <tr className="bg-muted/40 text-left text-[10px] font-medium text-muted-foreground">
                                <th className="w-[34%] px-3 py-1.5 font-medium">Placement</th>
                                <th className="px-3 py-1.5 text-right font-medium">Spend</th>
                                <th className="px-3 py-1.5 text-right font-medium">Impressions</th>
                                <th className="px-3 py-1.5 text-right font-medium">Clicks</th>
                                <th className="px-3 py-1.5 text-right font-medium">Leads</th>
                            </tr>
                        </thead>
                        <tbody>
                            {visible.map((row) => (
                                <tr key={row.key} className="border-t">
                                    <td className="px-3 py-2">
                                        <div className="flex items-center gap-2">
                                            <PlacementLogo row={row} />
                                            <span className="font-medium">{row.label}</span>
                                        </div>
                                    </td>
                                    <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(row.spend, currencySymbol, fxRate)}</td>
                                    <td className="px-3 py-2 text-right tabular-nums">{row.impressions.toLocaleString()}</td>
                                    <td className="px-3 py-2 text-right tabular-nums">{row.clicks.toLocaleString()}</td>
                                    <td className="px-3 py-2 text-right tabular-nums">{row.meta_leads}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    )
}

function notablePlacements(rows: PlacementLine[]): PlacementLine[] {
    const kept = rows.filter((row) => row.spend >= 0.5 || row.meta_leads > 0 || row.impressions > 0)
    const dust = rows.filter((row) => row.spend < 0.5 && row.meta_leads === 0 && row.impressions === 0)
    const dustSpend = dust.reduce((sum, row) => sum + row.spend, 0)
    if (dustSpend >= 0.5) {
        kept.push({
            key: "other",
            label: "Other placements",
            spend: dustSpend,
            impressions: dust.reduce((sum, row) => sum + row.impressions, 0),
            clicks: dust.reduce((sum, row) => sum + row.clicks, 0),
            meta_leads: 0,
        })
    }
    return kept.sort((a, b) => b.spend - a.spend)
}

function rankingLabel(value?: string | null): string {
    const labels: Record<string, string> = {
        ABOVE_AVERAGE: "Above average",
        AVERAGE: "Average",
        BELOW_AVERAGE_35: "Below average",
        BELOW_AVERAGE_20: "Below average",
        BELOW_AVERAGE_10: "Below average",
        UNKNOWN: "Not enough delivery",
    }
    if (!value) return "Not enough delivery"
    return labels[value] || value.replaceAll("_", " ").toLowerCase()
}

function collectVideos(creatives: CreativeItemResponse[], extra: VideoAssetResponse[] = []): PeriodVideo[] {
    const byId = new Map<string, PeriodVideo>()
    const sources = [
        ...creatives.flatMap((cr) => cr.videos || []),
        ...extra,
    ]
    for (const video of sources) {
        if (!video.video_id) continue
        const current = byId.get(video.video_id)
        if (!current) {
            byId.set(video.video_id, {
                video_id: video.video_id,
                video_name: video.video_name || video.video_id,
                video_url: video.video_url,
                thumbnail_url: video.thumbnail_url,
                    spend: video.spend_usd || 0,
                    impressions: video.impressions || 0,
                    clicks: video.clicks || 0,
                    meta_leads: video.meta_leads || 0,
                    ...watchFrom(video),
                    daily: [...(video.daily || [])],
                })
                continue
            }
            current.spend += video.spend_usd || 0
            current.impressions += video.impressions || 0
            current.clicks += video.clicks || 0
            current.meta_leads += video.meta_leads || 0
            addWatch(current, video)
            current.daily = current.daily.concat(video.daily || [])
        if (!current.thumbnail_url && video.thumbnail_url) current.thumbnail_url = video.thumbnail_url
        if (!current.video_url && video.video_url) current.video_url = video.video_url
    }
    return [...byId.values()].sort((a, b) => b.spend - a.spend || a.video_name.localeCompare(b.video_name))
}

function videoWindowShift(current: PeriodVideo[], older: PeriodVideo[] | null): {
    started: PeriodVideo[]
    stopped: PeriodVideo[]
    kept: PeriodVideo[]
    isLaunch: boolean
} {
    if (!older) {
        return { started: current, stopped: [], kept: [], isLaunch: true }
    }
    const olderIds = new Set(older.map((video) => video.video_id))
    const currentIds = new Set(current.map((video) => video.video_id))
    return {
        started: current.filter((video) => !olderIds.has(video.video_id)),
        stopped: older.filter((video) => !currentIds.has(video.video_id)),
        kept: current.filter((video) => olderIds.has(video.video_id)),
        isLaunch: false,
    }
}

function videosInWindow(videos: PeriodVideo[], startIso?: string | null, endIso?: string | null): PeriodVideo[] {
    const start = isoDay(startIso)
    const end = isoDay(endIso)
    if (!start) return videos
    return videos
        .map((video) => {
            const days = video.daily.filter((d) => d.date >= start && (!end || d.date < end))
            if (days.length === 0) return null
            return {
                ...video,
                spend: days.reduce((sum, d) => sum + (d.spend_usd || 0), 0),
                impressions: days.reduce((sum, d) => sum + (d.impressions || 0), 0),
                clicks: days.reduce((sum, d) => sum + (d.clicks || 0), 0),
                meta_leads: days.reduce((sum, d) => sum + (d.meta_leads || 0), 0),
                ...sumWatch(days),
                daily: days,
            }
        })
        .filter((video): video is PeriodVideo => video !== null)
        .sort((a, b) => b.spend - a.spend)
}

function fmtCompactRange(startIso?: string | null, endIso?: string | null): string {
    const s = startIso ? new Date(startIso) : null
    const e = endIso ? new Date(endIso) : null
    const fmt = (d: Date) => d.toLocaleDateString(undefined, { day: "numeric", month: "short" })
    const sTxt = s && !Number.isNaN(s.getTime()) ? fmt(s) : "—"
    const eTxt = e && !Number.isNaN(e.getTime()) ? fmt(e) : "Now"
    return sTxt === eTxt ? sTxt : `${sTxt} → ${eTxt}`
}

function changeKindLabel(ch: CampaignDetailChangeItem): { label: string; cls: string } | null {
    const cat = (ch.category || "").toLowerCase()
    const sum = (ch.summary || "").toLowerCase()
    const neu = (ch.new_value || "").toLowerCase()
    const prev = (ch.previous_value || "").toLowerCase()
    if (cat === "display_name" || cat === "name" || sum.includes("renamed")) {
        return { label: "Renamed", cls: "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300" }
    }
    if (cat === "created" || sum.includes("created in meta") || sum.includes("created & launched")) {
        return { label: "Created", cls: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300" }
    }
    if (cat === "status" && (neu.includes("inactive") || neu.includes("paused"))) {
        return { label: "Paused", cls: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300" }
    }
    if (
        cat === "status" &&
        neu.includes("active") &&
        !neu.includes("inactive") &&
        (prev.includes("inactive") || prev.includes("paused"))
    ) {
        return { label: "Relaunched", cls: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300" }
    }
    if (cat === "creative") return { label: "Creative", cls: "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300" }
    if (cat === "targeting" || cat === "audience") {
        return { label: "Targeting", cls: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300" }
    }
    if (cat === "budget") return { label: "Budget", cls: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300" }
    return null
}

function collectNameHistory(
    publications: CampaignDetailPublicationItem[],
    currentName: string
): string[] {
    const names: string[] = []
    const seen = new Set<string>()
    const push = (n?: string | null) => {
        const t = (n || "").trim()
        if (!t || seen.has(t.toLowerCase())) return
        seen.add(t.toLowerCase())
        names.push(t)
    }
    const sorted = [...publications].sort(
        (a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime()
    )
    for (const pub of sorted) {
        for (const ch of pub.changes || []) {
            const cat = (ch.category || "").toLowerCase()
            const sum = (ch.summary || "").toLowerCase()
            if (cat === "display_name" || cat === "name" || sum.includes("renamed")) {
                push(ch.previous_value)
                push(ch.new_value)
            }
            if (cat === "created" || sum.includes("created in meta") || sum.includes("created & launched")) {
                push(ch.new_value)
            }
        }
    }
    push(currentName)
    return names
}

function cleanVal(val?: string | null): string | null {
    if (!val) return null
    const s = val.trim()
    if (!s) return null
    if (s.includes("fbcdn.net") || s.startsWith("['http") || s.startsWith("http://") || s.startsWith("https://")) {
        return "Updated creative media"
    }
    if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[{") && s.endsWith("}]"))) {
        return "Updated in Meta"
    }
    return s.length > 140 ? `${s.slice(0, 137)}…` : s
}

function isGoLiveStatus(pub: CampaignDetailPublicationItem): boolean {
    const titleLower = (pub.title || "").toLowerCase()
    if (
        titleLower.includes("went live") ||
        titleLower.includes("relaunched") ||
        titleLower.includes("relaunch") ||
        titleLower.includes("created & launched") ||
        titleLower.includes("created as")
    ) {
        return true
    }
    // Title like "Status: Inactive → Active" / "Paused → Active"
    if (/(?:inactive|paused|unknown)\s*(?:→|->)\s*active/.test(titleLower)) return true
    const changes = pub.changes || []
    return changes.some((c) => {
        const cat = (c.category || "").toLowerCase()
        if (cat === "created") return true
        if (cat !== "status") return false
        const neu = (c.new_value || "").toLowerCase()
        const prev = (c.previous_value || "").toLowerCase()
        return (
            neu.includes("active") &&
            !neu.includes("inactive") &&
            (prev.includes("inactive") || prev.includes("paused") || prev.includes("unknown") || !prev)
        )
    })
}

function isPauseStatus(pub: CampaignDetailPublicationItem): boolean {
    if (isGoLiveStatus(pub)) return false
    const titleLower = (pub.title || "").toLowerCase()
    // Only treat as pause when Inactive/Paused is the *new* state (right of arrow)
    if (/(?:active)\s*(?:→|->)\s*(?:inactive|paused)/.test(titleLower)) return true
    if (titleLower.includes("paused") && !/(?:→|->)\s*active/.test(titleLower)) return true
    const changes = pub.changes || []
    return changes.some((c) => {
        if ((c.category || "").toLowerCase() !== "status") return false
        const neu = (c.new_value || "").toLowerCase()
        return neu.includes("inactive") || neu.includes("paused")
    })
}

function hasMeaningfulDeliveryChange(pub: CampaignDetailPublicationItem): boolean {
    const titleLower = (pub.title || "").toLowerCase()
    if (
        titleLower.includes("creative") ||
        titleLower.includes("budget") ||
        titleLower.includes("targeting") ||
        titleLower.includes("went live") ||
        titleLower.includes("created") ||
        titleLower.includes("relaunch") ||
        titleLower.includes("renamed")
    ) {
        return true
    }
    const cats = (pub.changes || []).map((c) => (c.category || "").toLowerCase())
    return cats.some((c) =>
        ["creative", "budget", "targeting", "audience", "offer", "display_name", "name", "created"].includes(c)
    )
}

/** True when a publication only represents a routine metadata edit (rename / pause-only) rather than a real launch/push */
function isRoutineEdit(pub: CampaignDetailPublicationItem): boolean {
    if (hasMeaningfulDeliveryChange(pub) || isGoLiveStatus(pub)) return false
    const changes = pub.changes || []
    const titleLower = (pub.title || "").toLowerCase()
    if (titleLower.includes("campaign name updated") || titleLower.includes("renamed")) return true
    if (isPauseStatus(pub)) return true
    if (changes.length > 0 && changes.every((c) => {
        const sum = (c.summary || "").toLowerCase()
        const cat = (c.category || "").toLowerCase()
        const neu = (c.new_value || "").toLowerCase()
        const isPause =
            cat === "status" && (neu.includes("inactive") || neu.includes("paused"))
        return cat === "display_name" || sum.includes("name updated") || sum.includes("renamed") || isPause
    })) {
        return true
    }
    return false
}

function primaryCategoryOf(pub: CampaignDetailPublicationItem): { label: string; key: EventFilter; cls: string } {
    const changes = pub.changes || []
    const cats = changes.map((c) => (c.category || "").toLowerCase())
    const titleLower = (pub.title || "").toLowerCase()

    // Real delivery changes win over a later pause that was attached to the same pub.
    // Otherwise "Creative + later Paused" looks like $X was spent while paused.
    if (cats.includes("display_name") || cats.includes("name") || titleLower.includes("renamed")) {
        return { label: "Renamed", key: "other", cls: "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300" }
    }
    if (cats.includes("created") || titleLower.includes("created & launched") || titleLower.includes("created as")) {
        return { label: "Created", key: "publications", cls: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300" }
    }
    if (cats.includes("creative") || titleLower.includes("creative")) {
        return { label: "Creative", key: "creative", cls: "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300" }
    }
    if (cats.includes("budget") || titleLower.includes("budget")) {
        return { label: "Budget", key: "budget", cls: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300" }
    }
    if (cats.includes("targeting") || cats.includes("audience") || titleLower.includes("targeting")) {
        return { label: "Targeting", key: "targeting", cls: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300" }
    }
    if (cats.includes("offer")) {
        return { label: "Offer", key: "creative", cls: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300" }
    }
    if (isGoLiveStatus(pub)) {
        return {
            label: titleLower.includes("relaunch") ? "Relaunch" : titleLower.includes("created") ? "Created" : "Went live",
            key: "publications",
            cls: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300",
        }
    }
    // Pause-only card (no creative/budget/etc. in this publication)
    if (isPauseStatus(pub)) {
        return { label: "Paused", key: "other", cls: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300" }
    }
    if (isRoutineEdit(pub)) {
        return { label: "Edit", key: "other", cls: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300" }
    }
    return { label: "Launch", key: "publications", cls: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300" }
}

/** Dual-axis interactive Spend (bars) + Leads (line) combo chart */
function SpendLeadsComboChart({
    series,
    currencySymbol,
    fxRate,
}: {
    series: DailyMetricPoint[]
    currencySymbol: string
    fxRate: number
}) {
    const [hoverIdx, setHoverIdx] = React.useState<number | null>(null)
    if (!series.length) return null

    const spends = series.map((d) => (d.spend_usd || 0) * (fxRate || 1.0))
    const leads = series.map((d) => d.meta_leads || 0)
    const maxSpend = Math.max(...spends, 1)
    const maxLeads = Math.max(...leads, 1)

    // Nice rounded ceiling for left axis
    const spendCeil = Math.ceil(maxSpend / 4) * 4 || 4
    const leadsCeil = Math.max(Math.ceil(maxLeads / 2) * 2, 2)

    const W = 820
    const H = 148
    const padL = 44
    const padR = 32
    const padT = 14
    const padB = 22
    const plotW = W - padL - padR
    const plotH = H - padT - padB
    const n = series.length
    const slotW = plotW / Math.max(n, 1)
    const barW = Math.min(Math.max(slotW * 0.68, 8), 86)

    const ySpend = (val: number) => padT + plotH - (val / spendCeil) * plotH
    const yLeads = (val: number) => padT + plotH - (val / leadsCeil) * plotH
    const xCenter = (i: number) => padL + slotW * i + slotW / 2

    const linePoints = series.map((d, i) => `${xCenter(i)},${yLeads(d.meta_leads || 0)}`).join(" ")
    const hovered = hoverIdx !== null ? series[hoverIdx] : null

    return (
        <div className="rounded-xl border bg-background p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-4">
                    <span className="text-xs font-semibold text-foreground">
                        Spend &amp; Leads ({series.length} {series.length === 1 ? "day" : "days"})
                    </span>
                    <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-full bg-blue-500" />
                            Spend
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full border-2 border-emerald-600 bg-white" />
                            Leads
                        </span>
                    </div>
                </div>
                <div className="text-[11px] text-muted-foreground tabular-nums">
                    {hovered ? (
                        <span className="font-medium text-foreground">
                            {hovered.date} · Spend {fmtMoney(hovered.spend_usd, currencySymbol, fxRate)} ·{" "}
                            <span className="text-emerald-600">{hovered.meta_leads} leads</span>
                            {hovered.meta_leads > 0
                                ? ` (${fmtMoney(hovered.spend_usd / hovered.meta_leads, currencySymbol, fxRate)} CPL)`
                                : ""}
                        </span>
                    ) : (
                        <span>Hover any day for exact Spend &amp; Leads</span>
                    )}
                </div>
            </div>

            <div className="w-full min-w-0">
                <svg viewBox={`0 0 ${W} ${H}`} className="h-36 w-full select-none">
                    {/* Horizontal gridlines + Y axis ticks */}
                    {[0, 0.25, 0.5, 0.75, 1].map((frac, idx) => {
                        const y = padT + plotH - frac * plotH
                        const spLbl = Math.round(spendCeil * frac)
                        const ldLbl = Math.round(leadsCeil * frac)
                        return (
                            <g key={idx}>
                                <line
                                    x1={padL}
                                    x2={W - padR}
                                    y1={y}
                                    y2={y}
                                    stroke="currentColor"
                                    className="text-border/60"
                                    strokeDasharray={frac === 0 ? undefined : "3 3"}
                                    strokeWidth={1}
                                />
                                <text
                                    x={padL - 8}
                                    y={y + 3}
                                    textAnchor="end"
                                    className="fill-muted-foreground text-[10px]"
                                >
                                    {currencySymbol}{spLbl}
                                </text>
                                <text
                                    x={W - padR + 8}
                                    y={y + 3}
                                    textAnchor="start"
                                    className="fill-emerald-600 text-[10px]"
                                >
                                    {ldLbl}
                                </text>
                            </g>
                        )
                    })}

                    {/* Spend bars */}
                    {series.map((d, i) => {
                        const val = (d.spend_usd || 0) * (fxRate || 1.0)
                        const y = ySpend(val)
                        const h = Math.max(padT + plotH - y, 2)
                        const isHov = hoverIdx === i
                        return (
                            <g
                                key={d.date}
                                onMouseEnter={() => setHoverIdx(i)}
                                onMouseLeave={() => setHoverIdx(null)}
                                className="cursor-pointer"
                            >
                                <rect
                                    x={xCenter(i) - barW / 2}
                                    y={y}
                                    width={barW}
                                    height={h}
                                    rx={4}
                                    className={isHov ? "fill-blue-600 transition-colors" : "fill-blue-500/80 transition-colors"}
                                />
                                {/* Invisible full-height hit area for easy hovering */}
                                <rect
                                    x={padL + slotW * i}
                                    y={padT}
                                    width={slotW}
                                    height={plotH}
                                    fill="transparent"
                                />
                            </g>
                        )
                    })}

                    {/* Leads trend line */}
                    {series.length > 1 && (
                        <polyline
                            fill="none"
                            stroke="#16a34a"
                            strokeWidth={2}
                            points={linePoints}
                            className="pointer-events-none"
                        />
                    )}

                    {/* Leads dots */}
                    {series.map((d, i) => {
                        const isHov = hoverIdx === i
                        return (
                            <circle
                                key={`dot-${d.date}`}
                                cx={xCenter(i)}
                                cy={yLeads(d.meta_leads || 0)}
                                r={isHov ? 5 : 3.5}
                                fill="#ffffff"
                                stroke="#16a34a"
                                strokeWidth={2}
                                className="pointer-events-none"
                            />
                        )
                    })}

                    {/* X-axis start & end dates */}
                    <text x={padL} y={H - 4} textAnchor="start" className="fill-muted-foreground text-[10px]">
                        {series[0]?.date}
                    </text>
                    {series.length > 2 && (
                        <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                            {series[Math.floor(series.length / 2)]?.date}
                        </text>
                    )}
                    <text x={W - padR} y={H - 4} textAnchor="end" className="fill-muted-foreground text-[10px]">
                        {series[series.length - 1]?.date}
                    </text>
                </svg>
            </div>
        </div>
    )
}

export function CampaignDetailPanel({
    campaignName,
    campaignMappingId,
    isActive = true,
    startedAt,
    metaCampaignId,
    metaStatus,
    frequency,
    cpc,
    cpm,
    totalSpend,
    metaLeads,
    metaCpl,
    crmLeads,
    crmCpl,
    interested,
    interestedPct,
    apptSet,
    apptSetPct,
    showedUp,
    showRatePct,
    sold,
    costPerSale,
    dailySeries = [],
    creatives = [],
    videos = [],
    placements = [],
    rankings = [],
    publications = [],
    audiences = [],
    currencySymbol = "$",
    fxRate = 1.0,
    footerSlot,
}: CampaignDetailPanelProps) {
    const [eventFilter, setEventFilter] = React.useState<EventFilter>("all")
    const [showAllCreatives, setShowAllCreatives] = React.useState(false)
    const [selectedVideoId, setSelectedVideoId] = React.useState("all")
    const [periodId, setPeriodId] = React.useState<string | null>(null)
    const periodPub = publications.find((pub) => pub.publication_id === periodId) || null
    const chartSeries = React.useMemo(() => {
        if (dailySeries.length > 0) return dailySeries
        const acc = new Map<string, DailyMetricPoint>()
        for (const video of videos) {
            for (const day of video.daily || []) {
                const current = acc.get(day.date) || {
                    date: day.date,
                    spend_usd: 0,
                    impressions: 0,
                    clicks: 0,
                    meta_leads: 0,
                }
                current.spend_usd += day.spend_usd || 0
                current.impressions += day.impressions || 0
                current.clicks += day.clicks || 0
                current.meta_leads += day.meta_leads || 0
                acc.set(day.date, current)
            }
        }
        return Array.from(acc.values()).sort((a, b) => a.date.localeCompare(b.date))
    }, [dailySeries, videos])
    const audienceCards = React.useMemo<PeriodAudience[]>(() => {
        if (audiences.length > 0) return audiences
        const byId = new Map<string, PeriodAudience>()
        for (const creative of creatives) {
            const id = creative.meta_adset_id
            if (!id || byId.has(id)) continue
            const detail = creative.targeting_detail || {}
            byId.set(id, {
                meta_adset_id: id,
                adset_name: creative.meta_adset_name || id,
                summary: detail.summary || creative.targeting_summary,
                age_min: detail.age_min,
                age_max: detail.age_max,
                genders: detail.genders,
                locations: detail.locations,
                languages: detail.languages,
                lookalikes: detail.lookalikes,
                specific_audiences: detail.specific_audiences,
                excluded_audiences: detail.excluded_audiences,
                interests: detail.interests,
                advantage_audience: detail.advantage_audience,
                audience_size_lower: creative.audience_size_lower,
                audience_size_upper: creative.audience_size_upper,
            })
        }
        return Array.from(byId.values())
    }, [audiences, creatives])
    const deliveredVideos = React.useMemo(
        () => collectVideos(creatives, videos),
        [creatives, videos]
    )
    const placementRows = React.useMemo(() => {
        const source = placements.length > 0 ? placements : creatives.flatMap((cr) => cr.placements || [])
        const byKey = new Map<string, PlacementResponse>()
        for (const place of source) {
            const current = byKey.get(place.key)
            if (!current) {
                byKey.set(place.key, { ...place, daily: [...(place.daily || [])] })
                continue
            }
            current.spend_usd += place.spend_usd || 0
            current.impressions += place.impressions || 0
            current.clicks += place.clicks || 0
            current.meta_leads += place.meta_leads || 0
            current.daily = current.daily.concat(place.daily || [])
        }
        return [...byKey.values()].sort((a, b) => b.spend_usd - a.spend_usd)
    }, [creatives, placements])
    const rankingRows = rankings.length > 0
        ? rankings
        : creatives
            .filter((cr) => cr.quality_ranking || cr.engagement_rate_ranking || cr.conversion_rate_ranking || cr.thru_plays || cr.avg_watch_seconds)
            .map((cr) => ({
                ad_name: cr.ad_name,
                quality_ranking: cr.quality_ranking,
                engagement_rate_ranking: cr.engagement_rate_ranking,
                conversion_rate_ranking: cr.conversion_rate_ranking,
                thru_plays: cr.thru_plays || 0,
                avg_watch_seconds: cr.avg_watch_seconds,
            }))
    const visibleVideos =
        selectedVideoId === "all"
            ? deliveredVideos
            : deliveredVideos.filter((video) => video.video_id === selectedVideoId)

    // Assign clean sequential launch numbers ("Pub #1, #2...") only to real launches/pushes,
    // keeping routine edits (like campaign renames) labeled cleanly as "Edit"
    const annotatedPubs = React.useMemo(() => {
        const asc = [...publications].sort(
            (a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime()
        )
        let launchNum = 0
        const withNum = asc.map((pub) => {
            const routine = isRoutineEdit(pub)
            if (!routine) launchNum += 1
            const cat = primaryCategoryOf(pub)
            return {
                pub,
                isEdit: routine,
                launchNumber: routine ? null : launchNum,
                cat,
            }
        })
        return withNum.reverse() // newest first
    }, [publications])

    const filteredPubs = React.useMemo(() => {
        if (eventFilter === "all") return annotatedPubs
        if (eventFilter === "publications") return annotatedPubs.filter((x) => !x.isEdit)
        return annotatedPubs.filter((x) => x.cat.key === eventFilter)
    }, [annotatedPubs, eventFilter])

    const nameHistory = React.useMemo(
        () => collectNameHistory(publications, campaignName),
        [publications, campaignName]
    )
    const priorNames = nameHistory.filter(
        (n) => n.trim().toLowerCase() !== (campaignName || "").trim().toLowerCase()
    )

    const showMetaCard = metaLeads !== undefined
    const visibleCreatives = showAllCreatives ? creatives : creatives.slice(0, 2)

    return (
        <div className="space-y-4">
            {/* 1. Clean Top Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 flex-wrap">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                            <h3 className="text-base font-bold text-foreground tracking-tight">{campaignName}</h3>
                            <span
                                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                    isActive
                                        ? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300"
                                        : "bg-slate-100 text-slate-600 border border-slate-200"
                                }`}
                            >
                                <span className={`h-1.5 w-1.5 rounded-full ${isActive ? "bg-emerald-500" : "bg-slate-400"}`} />
                                {metaStatus || (isActive ? "Active" : "Paused")}
                            </span>
                        </div>
                        {priorNames.length > 0 && (
                            <div className="text-[11px] text-muted-foreground mt-1">
                                Previously: {priorNames.join(" → ")}
                            </div>
                        )}
                        {startedAt && (
                            <div className="text-[11px] text-muted-foreground mt-0.5">
                                First live in Meta: {fmtShortDate(startedAt)}
                                {nameHistory[0] ? ` as “${nameHistory[0]}”` : ""}
                            </div>
                        )}
                    </div>
                    <div className="text-xs text-muted-foreground flex items-center gap-2 flex-wrap">
                        {frequency != null && <span>Freq {frequency}</span>}
                        {cpc != null && <span>· CPC {fmtMoney(cpc, currencySymbol, fxRate)}</span>}
                        {cpm != null && <span>· CPM {fmtMoney(cpm, currencySymbol, fxRate)}</span>}
                        {metaCampaignId && <span className="font-mono text-[10px] opacity-70">ID {metaCampaignId}</span>}
                    </div>
                </div>
                {campaignMappingId && (
                    <Button asChild size="sm" className="h-8 bg-blue-600 hover:bg-blue-700 text-white text-xs gap-1.5">
                        <Link href={`/settings/campaign-mappings/${campaignMappingId}`}>
                            Manage Campaign
                            <ExternalLink className="h-3.5 w-3.5" />
                        </Link>
                    </Button>
                )}
            </div>

            {/* 2. Top 5 Campaign Total KPI Cards (no repeated numbers) */}
            <div className={`grid grid-cols-2 sm:grid-cols-3 ${showMetaCard ? "lg:grid-cols-5" : "lg:grid-cols-4"} gap-3`}>
                <div className="rounded-xl border bg-background px-3.5 py-3 flex items-start gap-3">
                    <div className="h-8 w-8 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-600 flex items-center justify-center shrink-0">
                        <DollarSign className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                        <div className="text-[11px] font-medium text-muted-foreground">Spend</div>
                        <div className="text-lg font-bold tabular-nums leading-tight mt-0.5">
                            {fmtMoney(totalSpend, currencySymbol, fxRate)}
                        </div>
                    </div>
                </div>

                {showMetaCard && (
                    <div className="rounded-xl border bg-background px-3.5 py-3 flex items-start gap-3">
                        <div className="h-8 w-8 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-600 flex items-center justify-center shrink-0">
                            <Users className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                            <div className="text-[11px] font-medium text-muted-foreground">Meta Leads</div>
                            <div className="text-lg font-bold tabular-nums leading-tight mt-0.5 text-blue-600 dark:text-blue-400">
                                {metaLeads}
                            </div>
                            <div className="text-[11px] text-muted-foreground tabular-nums mt-0.5">
                                {metaCpl ? `${fmtMoney(metaCpl, currencySymbol, fxRate)} CPL` : "—"}
                            </div>
                        </div>
                    </div>
                )}

                <div className="rounded-xl border bg-background px-3.5 py-3 flex items-start gap-3">
                    <div className="h-8 w-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 flex items-center justify-center shrink-0">
                        <Users className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                        <div className="text-[11px] font-medium text-muted-foreground">CRM Leads</div>
                        <div className="text-lg font-bold tabular-nums leading-tight mt-0.5">{crmLeads}</div>
                        <div className="text-[11px] text-muted-foreground tabular-nums mt-0.5">
                            {crmCpl ? `${fmtMoney(crmCpl, currencySymbol, fxRate)} CPL` : `${interested} interested`}
                            {interestedPct !== undefined && crmLeads > 0 ? ` · ${interestedPct.toFixed(0)}% int` : ""}
                        </div>
                    </div>
                </div>

                <div className="rounded-xl border bg-background px-3.5 py-3 flex items-start gap-3">
                    <div className="h-8 w-8 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-600 flex items-center justify-center shrink-0">
                        <Calendar className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                        <div className="text-[11px] font-medium text-muted-foreground">Appointments</div>
                        <div className="text-lg font-bold tabular-nums leading-tight mt-0.5 text-amber-600 dark:text-amber-400">
                            {apptSet}
                            <span className="text-xs font-normal text-muted-foreground ml-1">
                                ({showedUp} shows)
                            </span>
                        </div>
                        <div className="text-[11px] text-muted-foreground tabular-nums mt-0.5">
                            {apptSetPct !== undefined ? `${apptSetPct.toFixed(1)}% of leads` : ""}
                            {showRatePct !== undefined && apptSet > 0 ? ` · ${showRatePct.toFixed(0)}% show` : ""}
                        </div>
                    </div>
                </div>

                <div className="rounded-xl border bg-background px-3.5 py-3 flex items-start gap-3">
                    <div className="h-8 w-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 flex items-center justify-center shrink-0">
                        <Car className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                        <div className="text-[11px] font-medium text-muted-foreground">Sold</div>
                        <div className="text-lg font-bold tabular-nums leading-tight mt-0.5 text-emerald-600 dark:text-emerald-400">
                            {sold}
                        </div>
                        <div className="text-[11px] text-muted-foreground tabular-nums mt-0.5">
                            {costPerSale ? `${fmtMoney(costPerSale, currencySymbol, fxRate)}/sale` : "—"}
                        </div>
                    </div>
                </div>
            </div>

            {/* 3. Dual-Axis Spend & Leads Combo Chart */}
            {dailySeries.length > 0 && (
                <SpendLeadsComboChart
                    series={dailySeries}
                    currencySymbol={currencySymbol}
                    fxRate={fxRate}
                />
            )}

            {(deliveredVideos.length > 0 || placementRows.length > 0 || rankingRows.length > 0) && (
                <div className="rounded-xl border bg-background px-4 py-3 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold">
                            <Video className="h-4 w-4 text-purple-600" />
                            <span>Videos in this ad ({deliveredVideos.length})</span>
                        </div>
                        <select
                            value={selectedVideoId}
                            onChange={(e) => setSelectedVideoId(e.target.value)}
                            className="h-8 max-w-[280px] rounded-md border bg-background px-2 text-xs"
                            aria-label="Filter by video"
                        >
                            <option value="all">All videos</option>
                            {deliveredVideos.map((video) => (
                                <option key={video.video_id} value={video.video_id}>
                                    {video.video_name}
                                </option>
                            ))}
                        </select>
                    </div>
                    {rankingRows.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {rankingRows.map((rank) => (
                                <div key={rank.ad_name} className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                    <span className="rounded-md border px-1.5 py-0.5">Quality {rankingLabel(rank.quality_ranking)}</span>
                                    <span className="rounded-md border px-1.5 py-0.5">Engagement {rankingLabel(rank.engagement_rate_ranking)}</span>
                                    <span className="rounded-md border px-1.5 py-0.5">Conversion {rankingLabel(rank.conversion_rate_ranking)}</span>
                                    {(rank.thru_plays || rank.avg_watch_seconds) ? (
                                        <span className="text-muted-foreground">
                                            Ad watch {rank.avg_watch_seconds ? `${rank.avg_watch_seconds}s avg` : ""}
                                            {rank.thru_plays ? `${rank.avg_watch_seconds ? " · " : ""}${rank.thru_plays.toLocaleString()} ThruPlays` : ""}
                                        </span>
                                    ) : null}
                                </div>
                            ))}
                        </div>
                    )}
                    {deliveredVideos.length > 0 && (
                    <div className="min-w-0">
                        <table className="w-full table-fixed text-xs">
                            <thead>
                                <tr className="text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                                    <th className="w-[24%] py-1.5 pr-3 font-medium">Video</th>
                                    <th className="py-1.5 pr-3 font-medium text-right">Spend</th>
                                    <th className="py-1.5 pr-3 font-medium text-right">Impr</th>
                                    <th className="py-1.5 pr-3 font-medium text-right" title="3-second views divided by impressions">Hook</th>
                                    <th className="py-1.5 pr-3 font-medium text-right" title="Watched at least half, among people who watched 3 seconds">Hold</th>
                                    <th className="py-1.5 pr-3 font-medium text-right" title="Watched to the end, among people who watched 3 seconds">Complete</th>
                                    <th className="py-1.5 pr-3 font-medium text-right">Clicks</th>
                                    <th className="py-1.5 pr-3 font-medium text-right">Leads</th>
                                    <th className="py-1.5 pr-3 font-medium text-right">CPL</th>
                                    <th className="py-1.5 font-medium" />
                                </tr>
                            </thead>
                            <tbody>
                                {visibleVideos.map((video) => {
                                    const cpl = video.meta_leads > 0 ? video.spend / video.meta_leads : null
                                    return (
                                        <tr key={video.video_id} className="border-t">
                                            <td className="py-2 pr-3">
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <div className="relative h-9 w-9 rounded bg-slate-900 shrink-0 overflow-hidden">
                                                        {video.thumbnail_url ? (
                                                            // eslint-disable-next-line @next/next/no-img-element
                                                            <img src={video.thumbnail_url} alt="" className="h-full w-full object-cover" />
                                                        ) : (
                                                            <Film className="h-4 w-4 text-slate-400 m-2.5" />
                                                        )}
                                                    </div>
                                                    <span className="truncate font-medium max-w-[220px]" title={video.video_name}>
                                                        {video.video_name}
                                                    </span>
                                                </div>
                                            </td>
                                            <td className="py-2 pr-3 text-right tabular-nums">{fmtMoney(video.spend, currencySymbol, fxRate)}</td>
                                            <td className="py-2 pr-3 text-right tabular-nums">{video.impressions.toLocaleString()}</td>
                                            <td className="py-2 pr-3 text-right tabular-nums" title={video.plays_3s ? `${video.plays_3s.toLocaleString()} 3-second views` : "Meta did not return 3-second views"}>
                                                {fmtHook(video.plays_3s, video.impressions)}
                                            </td>
                                            <td className="py-2 pr-3 text-right tabular-nums" title={`${video.plays_p50.toLocaleString()} watched halfway`}>
                                                {fmtRate(rate(video.plays_p50, video.plays_3s))}
                                            </td>
                                            <td className="py-2 pr-3 text-right tabular-nums" title={`${video.plays_p100.toLocaleString()} watched to the end`}>
                                                {fmtRate(rate(video.plays_p100, video.plays_3s))}
                                            </td>
                                            <td className="py-2 pr-3 text-right tabular-nums">{video.clicks.toLocaleString()}</td>
                                            <td className="py-2 pr-3 text-right tabular-nums">{video.meta_leads}</td>
                                            <td className="py-2 pr-3 text-right tabular-nums">{cpl !== null ? fmtMoney(cpl, currencySymbol, fxRate) : "—"}</td>
                                            <td className="py-2 text-right">
                                                {video.video_url && (
                                                    <a
                                                        href={video.video_url}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/70 px-2 py-1 text-[11px] font-medium text-blue-700"
                                                    >
                                                        <Play className="h-3 w-3 fill-current" /> Watch
                                                    </a>
                                                )}
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                    )}
                    <PlacementBreakdown
                        rows={notablePlacements(placementRows.map((place) => ({
                            key: place.key,
                            label: place.label,
                            platform: place.publisher_platform,
                            spend: place.spend_usd,
                            impressions: place.impressions,
                            clicks: place.clicks,
                            meta_leads: place.meta_leads,
                        })))}
                        currencySymbol={currencySymbol}
                        fxRate={fxRate}
                    />
                </div>
            )}

            {/* 4. Sleek Horizontal Ads & Video Creatives Strip */}
            {creatives.length > 0 && (
                <div className="rounded-xl border bg-background px-4 py-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold">
                            <Film className="h-4 w-4 text-purple-600" />
                            <span>Ads &amp; Video Creatives ({creatives.length})</span>
                        </div>
                        {creatives.length > 2 && (
                            <button
                                type="button"
                                onClick={() => setShowAllCreatives((v) => !v)}
                                className="text-[11px] text-blue-600 hover:underline inline-flex items-center gap-0.5"
                            >
                                {showAllCreatives ? "Show fewer" : `Show all ${creatives.length}`}
                                {showAllCreatives ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                            </button>
                        )}
                    </div>
                    <div className="divide-y">
                        {visibleCreatives.map((cr) => {
                            const poster = cr.image_url || cr.thumbnail_url || ""
                            return (
                                <div key={cr.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                                    <div className="flex items-center gap-3 min-w-0">
                                        <div className="relative h-12 w-12 rounded-lg bg-slate-900 shrink-0 overflow-hidden flex items-center justify-center">
                                            {poster ? (
                                                // eslint-disable-next-line @next/next/no-img-element
                                                <img src={poster} alt={cr.ad_name} className="h-full w-full object-contain" />
                                            ) : (
                                                <Video className="h-5 w-5 text-slate-400" />
                                            )}
                                            {cr.is_video && (
                                                <span className="absolute bottom-0.5 right-0.5 rounded bg-black/80 text-white text-[8px] font-semibold px-1">
                                                    VID
                                                </span>
                                            )}
                                        </div>
                                        <div className="min-w-0">
                                            <div className="text-xs font-semibold text-foreground truncate">{cr.ad_name}</div>
                                            <div className="text-[11px] text-muted-foreground tabular-nums">
                                                {fmtMoney(cr.spend_usd, currencySymbol, fxRate)} · CTR{" "}
                                                {cr.ctr !== null && cr.ctr !== undefined ? `${cr.ctr.toFixed(2)}%` : "—"} ·{" "}
                                                {cr.meta_leads} leads
                                            </div>
                                            {cr.headline && (
                                                <div className="text-[11px] text-muted-foreground truncate">{cr.headline}</div>
                                            )}
                                        </div>
                                    </div>
                                    {cr.video_url && (
                                        <a
                                            href={cr.video_url}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-100 dark:bg-blue-950/30 dark:border-blue-800 px-3 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 shrink-0 transition-colors"
                                        >
                                            <Play className="h-3.5 w-3.5 fill-current" /> Watch
                                        </a>
                                    )}
                                </div>
                            )
                        })}
                    </div>
                </div>
            )}

            {/* 5. Connected Vertical Timeline: Publications & Changes */}
            <div className="rounded-xl border bg-background overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b bg-muted/20">
                    <div className="flex items-center gap-2">
                        <History className="h-4 w-4 text-blue-600" />
                        <span className="text-sm font-semibold text-foreground">
                            Publications &amp; Changes ({filteredPubs.length})
                        </span>
                    </div>
                    <div className="flex items-center gap-1 flex-wrap">
                        {(
                            [
                                { key: "all", label: "All events" },
                                { key: "publications", label: "Publications" },
                                { key: "creative", label: "Creative" },
                                { key: "budget", label: "Budget" },
                                { key: "targeting", label: "Targeting" },
                                { key: "other", label: "Edits" },
                            ] as const
                        ).map((opt) => (
                            <button
                                key={opt.key}
                                type="button"
                                onClick={() => setEventFilter(opt.key)}
                                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                    eventFilter === opt.key
                                        ? "bg-blue-600 text-white"
                                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>

                {filteredPubs.length === 0 ? (
                    <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                        No events match this filter.
                    </div>
                ) : (
                    <div className="divide-y">
                        {filteredPubs.map(({ pub, isEdit, launchNumber, cat }, idx) => {
                            const changes = pub.changes || []
                            const videoUrl =
                                pub.creative_video_url ||
                                changes.find((c) => c.video_url)?.video_url ||
                                null
                            const thumbUrl = pub.creative_thumbnail_url || null
                            const adName = pub.creative_ad_name || null
                            const periodVideos = videosInWindow(
                                visibleVideos,
                                pub.published_at,
                                pub.effective_end_at
                            )
                            const olderPub = annotatedPubs[annotatedPubs.findIndex((item) => item.pub.publication_id === pub.publication_id) + 1]?.pub
                            const olderVideos = olderPub
                                ? videosInWindow(visibleVideos, olderPub.published_at, olderPub.effective_end_at)
                                : null
                            const shift = videoWindowShift(periodVideos, olderVideos)
                            const shiftLine = !olderPub
                                ? periodVideos.length > 0
                                    ? `Videos running at launch: ${periodVideos.map((video) => video.video_name).join(", ")}`
                                    : null
                                : [
                                      shift.started.length > 0 ? `Started: ${shift.started.map((video) => video.video_name).join(", ")}` : null,
                                      shift.stopped.length > 0 ? `Stopped: ${shift.stopped.map((video) => video.video_name).join(", ")}` : null,
                                      shift.kept.length > 0 && shift.started.length === 0 && shift.stopped.length === 0
                                          ? "Same videos kept running"
                                          : shift.kept.length > 0
                                            ? `Still running: ${shift.kept.map((video) => video.video_name).join(", ")}`
                                            : null,
                                  ].filter(Boolean).join(" · ") || null
                            const periodLabel = fmtCompactRange(pub.published_at, pub.effective_end_at)
                            const isNewest = idx === 0
                            return (
                                <div
                                    key={pub.publication_id}
                                    className="space-y-3 px-4 py-3.5 hover:bg-muted/15 transition-colors"
                                >
                                    {/* Left: Timeline Node + Date + Badges + Human-Readable Changes */}
                                    <div className="flex items-start gap-3 min-w-0">
                                        {/* Vertical timeline rail */}
                                        <div className="flex flex-col items-center pt-1 shrink-0">
                                            <span
                                                className={`h-3 w-3 rounded-full border-2 ${
                                                    isNewest
                                                        ? "bg-blue-600 border-blue-600"
                                                        : isEdit
                                                            ? "bg-background border-slate-400"
                                                            : "bg-background border-blue-500"
                                                }`}
                                            />
                                        </div>

                                        <button
                                            type="button"
                                            onClick={() => setPeriodId(pub.publication_id)}
                                            className="w-24 shrink-0 rounded-md pt-0.5 text-left hover:bg-blue-50 dark:hover:bg-blue-950/40"
                                            title="Cost per lead for this period"
                                        >
                                            <div className="text-xs font-medium text-blue-700 dark:text-blue-300">
                                                {fmtShortDate(pub.published_at)}
                                            </div>
                                            <div className="text-[10px] text-muted-foreground mt-0.5">
                                                {periodLabel}
                                            </div>
                                        </button>

                                        {/* Badges + Description */}
                                        <div className="min-w-0 flex-1 space-y-1.5">
                                            <div className="flex items-start justify-between gap-4">
                                                <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                                    <Badge variant="outline" className={`text-[10px] h-5 px-2 ${cat.cls}`}>
                                                        {cat.label}
                                                    </Badge>
                                                    {launchNumber !== null && (
                                                        <Badge variant="secondary" className="text-[10px] h-5 px-2 bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-300">
                                                            Pub #{launchNumber}
                                                        </Badge>
                                                    )}
                                                    <span className="text-xs font-semibold text-foreground">
                                                        {pub.title || (launchNumber ? `Publication #${launchNumber}` : "Campaign Edit")}
                                                    </span>
                                                </div>
                                                <div className="grid min-w-0 grid-cols-3 gap-x-4 gap-y-2 text-left tabular-nums sm:grid-cols-6">
                                                    <div>
                                                        <div className="text-[10px] text-muted-foreground">Spend</div>
                                                        <div className="text-xs font-semibold">{fmtMoney(pub.spend, currencySymbol, fxRate)}</div>
                                                    </div>
                                                    <div>
                                                        <div className="text-[10px] text-muted-foreground">Meta / CRM</div>
                                                        <div className="text-xs font-semibold">
                                                            <span className="text-blue-600">{pub.meta_leads ?? 0}</span>
                                                            <span className="text-muted-foreground font-normal"> / </span>
                                                            {pub.leads}
                                                        </div>
                                                    </div>
                                                    <div>
                                                        <div className="text-[10px] text-muted-foreground">CPL</div>
                                                        <div className="text-xs font-semibold">{fmtMoney(pub.cpl, currencySymbol, fxRate)}</div>
                                                    </div>
                                                    <div>
                                                        <div className="text-[10px] text-muted-foreground">Interested</div>
                                                        <div className="text-xs font-semibold">{pub.interested}</div>
                                                    </div>
                                                    <div>
                                                        <div className="text-[10px] text-muted-foreground">Appts</div>
                                                        <div className="text-xs font-semibold text-amber-600">{pub.appt_set}</div>
                                                    </div>
                                                    <div>
                                                        <div className="text-[10px] text-muted-foreground">Sold</div>
                                                        <div className="text-xs font-semibold text-emerald-600">{pub.converted}</div>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Every video Meta delivered during this publication window */}
                                            {periodVideos.length > 0 || shift.stopped.length > 0 ? (
                                                <div className="min-w-0 overflow-hidden rounded-xl border">
                                                    {shiftLine && (
                                                        <div className="border-b px-3 py-1.5 text-[11px] text-muted-foreground">{shiftLine}</div>
                                                    )}
                                                    <table className="w-full table-fixed text-xs">
                                                        <thead>
                                                            <tr className="bg-muted/40 text-left text-[10px] font-medium text-muted-foreground">
                                                                <th className="w-[32%] px-3 py-1.5 font-medium">Creative</th>
                                                                <th className="px-3 py-1.5 font-medium">Status</th>
                                                                <th className="px-3 py-1.5 text-right font-medium">Spend</th>
                                                                <th className="px-3 py-1.5 text-right font-medium">Impressions</th>
                                                                <th className="px-3 py-1.5 text-right font-medium">Clicks</th>
                                                                <th className="px-3 py-1.5 text-right font-medium">Leads</th>
                                                                <th className="px-3 py-1.5 font-medium" />
                                                            </tr>
                                                        </thead>
                                                        <tbody>
                                                    {periodVideos.map((video) => {
                                                        const status = !olderPub
                                                            ? "Running"
                                                            : shift.started.some((item) => item.video_id === video.video_id)
                                                              ? "New"
                                                              : "Running"
                                                        return (
                                                        <tr key={video.video_id} className="border-t">
                                                            <td className="px-3 py-2">
                                                                <div className="flex items-center gap-2.5">
                                                            <div className="relative h-10 w-16 rounded overflow-hidden bg-slate-900 shrink-0">
                                                                {video.thumbnail_url ? (
                                                                    // eslint-disable-next-line @next/next/no-img-element
                                                                    <img src={video.thumbnail_url} alt="" className="h-full w-full object-cover" />
                                                                ) : (
                                                                    <div className="h-full w-full flex items-center justify-center text-slate-400">
                                                                        <Film className="h-4 w-4" />
                                                                    </div>
                                                                )}
                                                            </div>
                                                            <div className="min-w-0">
                                                                <div className="truncate text-[11px] font-medium">{video.video_name}</div>
                                                                <div className="text-[10px] text-muted-foreground">{fmtHook(video.plays_3s, video.impressions)} hook</div>
                                                            </div>
                                                                </div>
                                                            </td>
                                                            <td className="px-3 py-2">
                                                                <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
                                                                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                                                    {status}
                                                                </span>
                                                            </td>
                                                            <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(video.spend, currencySymbol, fxRate)}</td>
                                                            <td className="px-3 py-2 text-right tabular-nums">{video.impressions.toLocaleString()}</td>
                                                            <td className="px-3 py-2 text-right tabular-nums">{video.clicks.toLocaleString()}</td>
                                                            <td className="px-3 py-2 text-right tabular-nums">{video.meta_leads}</td>
                                                            <td className="px-3 py-2 text-right">
                                                            {video.video_url && (
                                                                <a
                                                                    href={video.video_url}
                                                                    target="_blank"
                                                                    rel="noreferrer"
                                                                    className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/70 px-2 py-1 text-[11px] font-medium text-blue-700"
                                                                >
                                                                    <Play className="h-3 w-3 fill-current" /> Watch
                                                                </a>
                                                            )}
                                                            </td>
                                                        </tr>
                                                        )
                                                    })}
                                                    {shift.stopped.map((video) => (
                                                        <tr key={video.video_id} className="border-t text-muted-foreground">
                                                            <td className="px-3 py-2 text-[11px]">{video.video_name}</td>
                                                            <td className="px-3 py-2 text-[11px]">Stopped</td>
                                                            <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(video.spend, currencySymbol, fxRate)}</td>
                                                            <td className="px-3 py-2 text-right tabular-nums">{video.impressions.toLocaleString()}</td>
                                                            <td className="px-3 py-2 text-right tabular-nums">{video.clicks.toLocaleString()}</td>
                                                            <td className="px-3 py-2 text-right tabular-nums">{video.meta_leads}</td>
                                                            <td />
                                                        </tr>
                                                    ))}
                                                        </tbody>
                                                    </table>
                                                </div>
                                            ) : (videoUrl || thumbUrl || adName) && (
                                                <div className="flex w-full items-center gap-2.5 rounded-lg border bg-muted/20 px-2 py-1.5">
                                                    <div className="relative h-11 w-16 rounded overflow-hidden bg-slate-900 shrink-0">
                                                        {thumbUrl ? (
                                                            // eslint-disable-next-line @next/next/no-img-element
                                                            <img
                                                                src={thumbUrl}
                                                                alt={adName || "Creative"}
                                                                className="h-full w-full object-cover"
                                                            />
                                                        ) : (
                                                            <div className="h-full w-full flex items-center justify-center text-slate-400">
                                                                <Film className="h-4 w-4" />
                                                            </div>
                                                        )}
                                                        {videoUrl && (
                                                            <span className="absolute inset-0 flex items-center justify-center bg-black/25">
                                                                <Play className="h-3.5 w-3.5 text-white fill-white" />
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                        <div className="text-[11px] font-medium text-foreground truncate">
                                                            {adName || "Ad creative"}
                                                        </div>
                                                        <div className="text-[10px] text-muted-foreground">
                                                            Video for this period
                                                        </div>
                                                    </div>
                                                    {videoUrl && (
                                                        <a
                                                            href={videoUrl}
                                                            target="_blank"
                                                            rel="noreferrer"
                                                            className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/70 hover:bg-blue-100 dark:bg-blue-950/40 dark:border-blue-800 px-2 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-300 shrink-0"
                                                        >
                                                            <Play className="h-3 w-3 fill-current" /> Watch
                                                        </a>
                                                    )}
                                                </div>
                                            )}

                                            {placementRows.length > 0 && (() => {
                                                const start = isoDay(pub.published_at)
                                                const end = isoDay(pub.effective_end_at)
                                                const sliced: PlacementLine[] = placementRows.flatMap((place) => {
                                                    const days = (place.daily || []).filter((day) => day.date >= (start || "") && (!end || day.date < end))
                                                    if (days.length === 0) return []
                                                    return [{
                                                        key: place.key,
                                                        label: place.label === "Unknown" ? "Other" : place.label,
                                                        platform: place.publisher_platform,
                                                        spend: days.reduce((sum, day) => sum + (day.spend_usd || 0), 0),
                                                        impressions: days.reduce((sum, day) => sum + (day.impressions || 0), 0),
                                                        clicks: days.reduce((sum, day) => sum + (day.clicks || 0), 0),
                                                        meta_leads: days.reduce((sum, day) => sum + (day.meta_leads || 0), 0),
                                                    }]
                                                }).filter((row) => row.spend > 0)
                                                const rows = notablePlacements(sliced)
                                                const people = pub.customers || []
                                                if (rows.length === 0 && people.length === 0) return null
                                                return (
                                                    <div className="w-full space-y-2">
                                                        <PlacementBreakdown rows={rows} currencySymbol={currencySymbol} fxRate={fxRate} />
                                                        {people.length > 0 && (
                                                            <div className="flex flex-wrap gap-x-4 gap-y-1">
                                                                {people.map((person) => (
                                                                    <div key={person.lead_id} className="flex items-center gap-2 text-[11px]">
                                                                        <LeadNameButton leadId={person.lead_id} className="font-medium text-foreground">
                                                                            {person.customer_name}
                                                                        </LeadNameButton>
                                                                        {person.meta_platform && (
                                                                            <span className="rounded border px-1 py-0 text-[9px] text-muted-foreground">{person.meta_platform}</span>
                                                                        )}
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                )
                                            })()}

                                            {/* Per-change before → after details (each with Meta event time) */}
                                            {changes.length > 0 && (
                                                <div className="space-y-1.5">
                                                    {[...changes]
                                                        .sort((a, b) => {
                                                            const ta = a.effective_at ? new Date(a.effective_at).getTime() : 0
                                                            const tb = b.effective_at ? new Date(b.effective_at).getTime() : 0
                                                            return ta - tb
                                                        })
                                                        .map((ch) => {
                                                        const prevT = cleanVal(ch.previous_value)
                                                        const newT = cleanVal(ch.new_value)
                                                        const kind = changeKindLabel(ch)
                                                        const when = fmtChangeWhen(ch.effective_at)
                                                        const showReason =
                                                            ch.reason &&
                                                            !ch.reason.toLowerCase().startsWith("synced from meta")
                                                        return (
                                                            <div key={ch.change_log_id} className="text-xs text-muted-foreground flex flex-wrap items-center gap-1.5">
                                                                {when && (
                                                                    <span className="tabular-nums text-[10px] text-muted-foreground/90 shrink-0 w-[7.5rem]">
                                                                        {when}
                                                                    </span>
                                                                )}
                                                                {kind && (
                                                                    <Badge variant="outline" className={`text-[9px] h-4 px-1.5 ${kind.cls}`}>
                                                                        {kind.label}
                                                                    </Badge>
                                                                )}
                                                                <span>{ch.summary}</span>
                                                                {(prevT || newT) && (
                                                                    <span className="inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-[11px]">
                                                                        <span>{prevT || "—"}</span>
                                                                        <span className="opacity-60">→</span>
                                                                        <strong className="text-foreground font-medium">{newT || "—"}</strong>
                                                                    </span>
                                                                )}
                                                                {showReason && (
                                                                    <span className="italic text-[11px] text-muted-foreground/80">
                                                                        &ldquo;{ch.reason}&rdquo;
                                                                    </span>
                                                                )}
                                                            </div>
                                                        )
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                )}
            </div>

            {/* Optional footer slot (e.g. Everyone in this campaign customer list on Leads Analysis) */}
            {footerSlot}
            <PublicationPeriodDialog
                open={periodPub != null}
                onOpenChange={(next) => {
                    if (!next) setPeriodId(null)
                }}
                publication={periodPub}
                publications={publications}
                dailySeries={chartSeries}
                audiences={audienceCards}
                currencySymbol={currencySymbol}
                fxRate={fxRate}
            />
        </div>
    )
}

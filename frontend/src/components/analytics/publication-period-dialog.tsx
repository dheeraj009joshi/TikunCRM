"use client"

import * as React from "react"
import { CalendarRange, Users } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { DailyMetricPoint } from "@/services/meta-campaigns-service"

export interface PeriodChange {
    category: string
    summary: string
    previous_value?: string | null
    new_value?: string | null
}

export interface PeriodPublication {
    publication_id: string
    publication_number: number
    title?: string | null
    published_at: string
    effective_end_at?: string | null
    changes?: PeriodChange[]
}

export interface AudienceName {
    id?: string | null
    name: string
}

export interface PeriodAudience {
    meta_adset_id: string
    adset_name: string
    summary?: string | null
    age_min?: number | null
    age_max?: number | null
    genders?: string[]
    locations?: string[]
    languages?: string[]
    lookalikes?: AudienceName[]
    specific_audiences?: AudienceName[]
    excluded_audiences?: AudienceName[]
    interests?: string[]
    advantage_audience?: boolean
    audience_size_lower?: number | null
    audience_size_upper?: number | null
}

type PresetId =
    | "publication"
    | "today"
    | "yesterday"
    | "last_7"
    | "last_14"
    | "last_30"
    | "this_month"
    | "last_month"
    | "maximum"

const PRESETS: { id: PresetId; label: string }[] = [
    { id: "publication", label: "This publication" },
    { id: "today", label: "Today" },
    { id: "yesterday", label: "Yesterday" },
    { id: "last_7", label: "Last 7 days" },
    { id: "last_14", label: "Last 14 days" },
    { id: "last_30", label: "Last 30 days" },
    { id: "this_month", label: "This month" },
    { id: "last_month", label: "Last month" },
    { id: "maximum", label: "Maximum" },
]

function dayStamp(d: Date): string {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, "0")
    const day = String(d.getDate()).padStart(2, "0")
    return `${y}-${m}-${day}`
}

function parseDay(value: string): Date {
    const [y, m, d] = value.split("-").map((part) => Number(part))
    return new Date(y, (m || 1) - 1, d || 1)
}

function addDays(value: string, days: number): string {
    const d = parseDay(value)
    d.setDate(d.getDate() + days)
    return dayStamp(d)
}

function fmtDay(value: string): string {
    const d = parseDay(value)
    if (Number.isNaN(d.getTime())) return value
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
}

function fmtPeople(lo?: number | null, hi?: number | null): string | null {
    if (lo == null && hi == null) return null
    const fmt = (n: number) => n.toLocaleString()
    if (lo != null && hi != null && lo !== hi) return `${fmt(lo)} – ${fmt(hi)}`
    return fmt((lo ?? hi) as number)
}

function publicationWindow(pub: PeriodPublication, today: string): { start: string; end: string } {
    const start = pub.published_at.slice(0, 10)
    if (!pub.effective_end_at) return { start, end: today }
    const endRaw = pub.effective_end_at.slice(0, 10)
    const end = endRaw > start ? addDays(endRaw, -1) : start
    return { start, end: end < start ? start : end }
}

function presetWindow(
    preset: PresetId,
    pub: PeriodPublication,
    bounds: { min: string; max: string },
    today: string,
): { start: string; end: string } {
    if (preset === "publication") return publicationWindow(pub, today)
    if (preset === "maximum") return { start: bounds.min, end: bounds.max }
    if (preset === "today") return { start: today, end: today }
    if (preset === "yesterday") {
        const y = addDays(today, -1)
        return { start: y, end: y }
    }
    if (preset === "last_7") return { start: addDays(today, -6), end: today }
    if (preset === "last_14") return { start: addDays(today, -13), end: today }
    if (preset === "last_30") return { start: addDays(today, -29), end: today }
    if (preset === "this_month") return { start: `${today.slice(0, 7)}-01`, end: today }
    const firstThis = parseDay(`${today.slice(0, 7)}-01`)
    firstThis.setDate(0)
    const lastMonthEnd = dayStamp(firstThis)
    return { start: `${lastMonthEnd.slice(0, 7)}-01`, end: lastMonthEnd }
}

function CplLineChart({
    series,
    currencySymbol,
    fxRate,
}: {
    series: DailyMetricPoint[]
    currencySymbol: string
    fxRate: number
}) {
    const [hoverIdx, setHoverIdx] = React.useState<number | null>(null)
    const points = series.map((d) => {
        const leads = d.meta_leads || 0
        const spend = d.spend_usd || 0
        return { ...d, cpl: leads > 0 ? (spend / leads) * (fxRate || 1) : null }
    })
    const values = points.map((p) => p.cpl).filter((v): v is number => v != null)
    if (!points.length) {
        return <div className="py-10 text-center text-xs text-muted-foreground">No delivery in this date range.</div>
    }
    const maxCpl = Math.max(...values, 1)
    const ceil = Math.ceil(maxCpl / 4) * 4 || 4
    const W = 720
    const H = 180
    const padL = 46
    const padR = 12
    const padT = 12
    const padB = 24
    const plotW = W - padL - padR
    const plotH = H - padT - padB
    const xAt = (i: number) => padL + (points.length === 1 ? plotW / 2 : (plotW * i) / (points.length - 1))
    const yAt = (v: number) => padT + plotH - (v / ceil) * plotH
    const line = points
        .map((p, i) => (p.cpl == null ? null : `${xAt(i)},${yAt(p.cpl)}`))
        .filter(Boolean)
        .join(" ")
    const hovered = hoverIdx != null ? points[hoverIdx] : null

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-blue-600" />
                    Cost per lead
                </span>
                <span className="tabular-nums">
                    {hovered ? (
                        <span className="font-medium text-foreground">
                            {fmtDay(hovered.date)} ·{" "}
                            {hovered.cpl != null
                                ? `${currencySymbol}${hovered.cpl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                : "No leads"}
                            {" · "}
                            {currencySymbol}
                            {((hovered.spend_usd || 0) * (fxRate || 1)).toLocaleString(undefined, { maximumFractionDigits: 2 })} spend
                            {" · "}
                            {hovered.meta_leads || 0} leads
                        </span>
                    ) : (
                        "Hover a day"
                    )}
                </span>
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full">
                {[0, 0.5, 1].map((frac) => {
                    const y = padT + plotH - frac * plotH
                    return (
                        <g key={frac}>
                            <line x1={padL} x2={W - padR} y1={y} y2={y} className="text-border" stroke="currentColor" strokeDasharray={frac === 0 ? undefined : "3 3"} />
                            <text x={padL - 8} y={y + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">
                                {currencySymbol}
                                {Math.round(ceil * frac)}
                            </text>
                        </g>
                    )
                })}
                {line && <polyline fill="none" stroke="#2563eb" strokeWidth={2} points={line} />}
                {points.map((p, i) => (
                    <g key={p.date} onMouseEnter={() => setHoverIdx(i)} onMouseLeave={() => setHoverIdx(null)}>
                        <rect x={xAt(i) - 8} y={padT} width={16} height={plotH} fill="transparent" />
                        {p.cpl != null && (
                            <circle cx={xAt(i)} cy={yAt(p.cpl)} r={hoverIdx === i ? 4.5 : 3} fill="#fff" stroke="#2563eb" strokeWidth={2} />
                        )}
                    </g>
                ))}
                <text x={padL} y={H - 4} className="fill-muted-foreground text-[10px]">
                    {fmtDay(points[0].date)}
                </text>
                <text x={W - padR} y={H - 4} textAnchor="end" className="fill-muted-foreground text-[10px]">
                    {fmtDay(points[points.length - 1].date)}
                </text>
            </svg>
        </div>
    )
}

function NameList({ items }: { items?: AudienceName[] }) {
    if (!items || items.length === 0) {
        return <span className="text-[11px] text-muted-foreground">None</span>
    }
    return (
        <div className="flex flex-wrap gap-1">
            {items.map((item) => (
                <span key={`${item.id || ""}-${item.name}`} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px]">
                    {item.name}
                </span>
            ))}
        </div>
    )
}

export function PublicationPeriodDialog({
    open,
    onOpenChange,
    publication,
    publications,
    dailySeries,
    audiences,
    currencySymbol = "$",
    fxRate = 1,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    publication: PeriodPublication | null
    publications: PeriodPublication[]
    dailySeries: DailyMetricPoint[]
    audiences: PeriodAudience[]
    currencySymbol?: string
    fxRate?: number
}) {
    const [preset, setPreset] = React.useState<PresetId>("publication")
    const [customStart, setCustomStart] = React.useState("")
    const [customEnd, setCustomEnd] = React.useState("")
    const [useCustom, setUseCustom] = React.useState(false)
    const [rangeOpen, setRangeOpen] = React.useState(false)

    React.useEffect(() => {
        if (!publication) return
        setPreset("publication")
        setUseCustom(false)
        const today = dayStamp(new Date())
        const window = publicationWindow(publication, today)
        setCustomStart(window.start)
        setCustomEnd(window.end)
    }, [publication?.publication_id])

    if (!publication) return null

    const today = dayStamp(new Date())
    const seriesDays = dailySeries.map((d) => d.date).filter(Boolean).sort()
    const bounds = {
        min: seriesDays[0] || publication.published_at.slice(0, 10),
        max: seriesDays[seriesDays.length - 1] || today,
    }
    const window = useCustom
        ? { start: customStart || bounds.min, end: customEnd || bounds.max }
        : presetWindow(preset, publication, bounds, today)
    const start = window.start <= window.end ? window.start : window.end
    const end = window.start <= window.end ? window.end : window.start
    const ranged = dailySeries
        .filter((d) => d.date >= start && d.date <= end)
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date))
    const spend = ranged.reduce((sum, d) => sum + (d.spend_usd || 0), 0)
    const leads = ranged.reduce((sum, d) => sum + (d.meta_leads || 0), 0)
    const avgCpl = leads > 0 ? (spend / leads) * (fxRate || 1) : null
    const rangeLabel = `${fmtDay(start)} – ${fmtDay(end)}`
    const pubWindow = publicationWindow(publication, today)
    const loadedOutsidePub =
        ranged.length === 0 &&
        dailySeries.length > 0 &&
        (bounds.min > pubWindow.end || bounds.max < pubWindow.start || seriesDays.every((d) => d < start || d > end))
    const newestPubId = publications[0]?.publication_id

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[88vh] max-w-3xl overflow-y-auto">
                <DialogHeader>
                    <DialogTitle className="pr-6 text-base">Cost per lead</DialogTitle>
                    <p className="text-xs text-muted-foreground">{publication.title || "Publication"} · {rangeLabel}</p>
                </DialogHeader>

                {loadedOutsidePub && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-100">
                        This publication ran <strong>{fmtDay(pubWindow.start)} – {fmtDay(pubWindow.end)}</strong>, but
                        Campaigns Analysis only loaded spend for{" "}
                        <strong>{fmtDay(bounds.min)} – {fmtDay(bounds.max)}</strong> (the page date filter). There is no
                        overlap, so CPL is empty here.{" "}
                        <button
                            type="button"
                            className="font-semibold underline underline-offset-2"
                            onClick={() => {
                                setPreset("maximum")
                                setUseCustom(false)
                                setCustomStart(bounds.min)
                                setCustomEnd(bounds.max)
                            }}
                        >
                            Show loaded days instead
                        </button>
                        , or widen the page date range to cover this publication.
                    </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                    <Popover open={rangeOpen} onOpenChange={setRangeOpen}>
                        <PopoverTrigger asChild>
                            <button
                                type="button"
                                className="inline-flex items-center gap-2 rounded-lg border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted"
                            >
                                <CalendarRange className="h-3.5 w-3.5 text-blue-600" />
                                {useCustom ? rangeLabel : PRESETS.find((item) => item.id === preset)?.label}
                                <span className="text-muted-foreground">{rangeLabel}</span>
                            </button>
                        </PopoverTrigger>
                        <PopoverContent align="start" className="w-[320px] p-2">
                            <div className="grid grid-cols-1 gap-0.5">
                                {PRESETS.map((item) => (
                                    <button
                                        key={item.id}
                                        type="button"
                                        onClick={() => {
                                            setPreset(item.id)
                                            setUseCustom(false)
                                            const next = presetWindow(item.id, publication, bounds, today)
                                            setCustomStart(next.start)
                                            setCustomEnd(next.end)
                                            setRangeOpen(false)
                                        }}
                                        className={`rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted ${
                                            !useCustom && preset === item.id ? "bg-blue-50 font-medium text-blue-700" : ""
                                        }`}
                                    >
                                        {item.label}
                                    </button>
                                ))}
                            </div>
                            <div className="mt-2 grid grid-cols-2 gap-2 border-t pt-2">
                                <label className="space-y-1 text-[10px] text-muted-foreground">
                                    From
                                    <input
                                        type="date"
                                        value={customStart}
                                        onChange={(e) => {
                                            setCustomStart(e.target.value)
                                            setUseCustom(true)
                                        }}
                                        className="h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground"
                                    />
                                </label>
                                <label className="space-y-1 text-[10px] text-muted-foreground">
                                    To
                                    <input
                                        type="date"
                                        value={customEnd}
                                        onChange={(e) => {
                                            setCustomEnd(e.target.value)
                                            setUseCustom(true)
                                        }}
                                        className="h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground"
                                    />
                                </label>
                            </div>
                        </PopoverContent>
                    </Popover>
                    <div className="flex gap-4 text-right tabular-nums">
                        <div>
                            <div className="text-[10px] text-muted-foreground">Spend</div>
                            <div className="text-sm font-semibold">
                                {currencySymbol}
                                {(spend * (fxRate || 1)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </div>
                        </div>
                        <div>
                            <div className="text-[10px] text-muted-foreground">Leads</div>
                            <div className="text-sm font-semibold text-blue-600">{leads}</div>
                        </div>
                        <div>
                            <div className="text-[10px] text-muted-foreground">Avg CPL</div>
                            <div className="text-sm font-semibold">
                                {avgCpl != null
                                    ? `${currencySymbol}${avgCpl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                    : "—"}
                            </div>
                        </div>
                    </div>
                </div>

                <div className="rounded-xl border p-3">
                    {ranged.length === 0 ? (
                        <div className="space-y-2 py-8 text-center text-xs text-muted-foreground">
                            <div>No delivery in this date range.</div>
                            {loadedOutsidePub ? (
                                <div>
                                    Loaded analysis days are outside this publication. Use{" "}
                                    <button
                                        type="button"
                                        className="font-medium text-blue-700 underline underline-offset-2"
                                        onClick={() => {
                                            setPreset("maximum")
                                            setUseCustom(false)
                                            setCustomStart(bounds.min)
                                            setCustomEnd(bounds.max)
                                        }}
                                    >
                                        Maximum
                                    </button>{" "}
                                    or widen the Campaigns Analysis date filter.
                                </div>
                            ) : dailySeries.length === 0 ? (
                                <div>No daily Meta spend is loaded for this campaign yet.</div>
                            ) : null}
                        </div>
                    ) : (
                        <CplLineChart series={ranged} currencySymbol={currencySymbol} fxRate={fxRate} />
                    )}
                </div>

                <div className="space-y-2">
                    <div className="text-xs font-semibold">Targeting and audience by publication</div>
                    <p className="text-[11px] text-muted-foreground">
                        Live audience size / lookalikes are Meta&apos;s current snapshot — shown on the latest publication only.
                        Older rows show the targeting change that was recorded at that time.
                    </p>
                    {publications.map((pub) => {
                        const targetingChange = (pub.changes || []).find(
                            (change) =>
                                (change.category || "").toLowerCase() === "targeting" ||
                                (change.summary || "").toLowerCase().includes("targeting"),
                        )
                        const active = pub.publication_id === publication.publication_id
                        const showLiveAudience = pub.publication_id === newestPubId && audiences.length > 0
                        return (
                            <div
                                key={pub.publication_id}
                                className={`rounded-xl border p-3 space-y-3 ${active ? "border-blue-300 bg-blue-50/40" : ""}`}
                            >
                                <div className="flex items-baseline justify-between gap-3">
                                    <div className="text-xs font-semibold">
                                        {fmtDay(pub.published_at.slice(0, 10))}
                                        <span className="ml-2 font-normal text-muted-foreground">
                                            {pub.title || `Publication #${pub.publication_number}`}
                                        </span>
                                    </div>
                                    {active && <span className="text-[10px] font-medium text-blue-700">Selected</span>}
                                </div>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <div className="space-y-1.5">
                                        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Targeting</div>
                                        {targetingChange?.new_value && (
                                            <p className="text-xs">{targetingChange.new_value}</p>
                                        )}
                                        {targetingChange?.previous_value && (
                                            <p className="text-[11px] text-muted-foreground">Was {targetingChange.previous_value}</p>
                                        )}
                                        {showLiveAudience &&
                                            audiences.map((aud) => (
                                                <div key={aud.meta_adset_id} className="space-y-1 text-xs">
                                                    {audiences.length > 1 && (
                                                        <div className="font-medium">{aud.adset_name}</div>
                                                    )}
                                                    {(aud.age_min || aud.age_max) && (
                                                        <div>
                                                            Age {aud.age_min || 18}–{aud.age_max || "65+"}
                                                        </div>
                                                    )}
                                                    {aud.genders && aud.genders.length > 0 && (
                                                        <div>{aud.genders.join(", ")}</div>
                                                    )}
                                                    {aud.locations && aud.locations.length > 0 && (
                                                        <div>{aud.locations.join(" · ")}</div>
                                                    )}
                                                    {aud.languages && aud.languages.length > 0 && (
                                                        <div>{aud.languages.join(", ")}</div>
                                                    )}
                                                    {aud.interests && aud.interests.length > 0 && (
                                                        <div className="text-muted-foreground">
                                                            {aud.interests.join(", ")}
                                                        </div>
                                                    )}
                                                    {!aud.age_min && !aud.locations?.length && aud.summary && (
                                                        <div>{aud.summary}</div>
                                                    )}
                                                    {aud.advantage_audience && (
                                                        <div className="text-[11px] text-blue-700">Advantage+ audience</div>
                                                    )}
                                                </div>
                                            ))}
                                        {!targetingChange && !showLiveAudience && (
                                            <p className="text-[11px] text-muted-foreground">
                                                No targeting change recorded for this publication.
                                            </p>
                                        )}
                                    </div>
                                    <div className="space-y-2">
                                        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Audience</div>
                                        {!showLiveAudience ? (
                                            <p className="text-[11px] text-muted-foreground">
                                                {pub.publication_id === newestPubId
                                                    ? "Lookalike and saved audiences load on the next Meta sync."
                                                    : "Historical audience lists are not stored per publication — see the latest row for the live snapshot."}
                                            </p>
                                        ) : (
                                            audiences.map((aud) => {
                                                const people = fmtPeople(aud.audience_size_lower, aud.audience_size_upper)
                                                return (
                                                    <div key={`${pub.publication_id}-${aud.meta_adset_id}`} className="space-y-1.5">
                                                        {audiences.length > 1 && (
                                                            <div className="text-xs font-medium">{aud.adset_name}</div>
                                                        )}
                                                        <div className="text-[11px] text-muted-foreground">Lookalike</div>
                                                        <NameList items={aud.lookalikes} />
                                                        <div className="text-[11px] text-muted-foreground">Specific</div>
                                                        <NameList items={aud.specific_audiences} />
                                                        {aud.excluded_audiences && aud.excluded_audiences.length > 0 && (
                                                            <>
                                                                <div className="text-[11px] text-muted-foreground">Excluded</div>
                                                                <NameList items={aud.excluded_audiences} />
                                                            </>
                                                        )}
                                                        <div className="flex items-center gap-1.5 pt-0.5 text-xs">
                                                            <Users className="h-3.5 w-3.5 text-muted-foreground" />
                                                            {people ? (
                                                                <span>
                                                                    <span className="font-semibold tabular-nums">{people}</span>
                                                                    <span className="text-muted-foreground"> people available</span>
                                                                </span>
                                                            ) : (
                                                                <span className="text-muted-foreground">
                                                                    People available after the next Meta sync
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                )
                                            })
                                        )}
                                    </div>
                                </div>
                            </div>
                        )
                    })}
                </div>
            </DialogContent>
        </Dialog>
    )
}

"use client"

import * as React from "react"
import { CalendarDays, Loader2, Menu, RotateCcw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import {
    DEFAULT_TIMEZONE,
    getDateStringInTimezone,
    shiftDateString,
} from "@/utils/timezone"

export type SectionDateMode =
    | "today"
    | "yesterday"
    | "last_7"
    | "mtd"
    | "last_month"
    | "range"
    | "single"

export interface SectionDateRange {
    mode: SectionDateMode
    dateFrom: string
    dateTo: string
    singleDate: string
}

export function buildSectionPreset(
    mode: SectionDateMode,
    timezone: string = DEFAULT_TIMEZONE
): SectionDateRange {
    const todayStr = getDateStringInTimezone(new Date(), timezone)
    if (mode === "today") {
        return { mode, dateFrom: todayStr, dateTo: todayStr, singleDate: todayStr }
    }
    if (mode === "yesterday") {
        const yest = shiftDateString(todayStr, -1)
        return { mode, dateFrom: yest, dateTo: yest, singleDate: yest }
    }
    if (mode === "last_7") {
        return {
            mode,
            dateFrom: shiftDateString(todayStr, -6),
            dateTo: todayStr,
            singleDate: todayStr,
        }
    }
    if (mode === "mtd") {
        const [y, m] = todayStr.split("-").map(Number)
        const first = `${y}-${String(m).padStart(2, "0")}-01`
        return { mode, dateFrom: first, dateTo: todayStr, singleDate: todayStr }
    }
    if (mode === "last_month") {
        const [y, m] = todayStr.split("-").map(Number)
        const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 }
        const fromStr = `${prev.y}-${String(prev.m).padStart(2, "0")}-01`
        const lastDay = new Date(Date.UTC(prev.y, prev.m, 0)).getUTCDate()
        const toStr = `${prev.y}-${String(prev.m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`
        return { mode, dateFrom: fromStr, dateTo: toStr, singleDate: toStr }
    }
    return { mode: "range", dateFrom: todayStr, dateTo: todayStr, singleDate: todayStr }
}

export function formatSectionPeriod(range: SectionDateRange | null | undefined, fallback: string): string {
    if (!range) return fallback
    if (range.mode === "single") return range.singleDate
    if (range.dateFrom === range.dateTo) return range.dateFrom
    return `${range.dateFrom} to ${range.dateTo}`
}

interface SectionTimeFilterProps {
    /** Active override for this section; null = use page main filter */
    value: SectionDateRange | null
    onChange: (next: SectionDateRange | null) => void
    mainPeriodLabel?: string
    timezone?: string
    loading?: boolean
    className?: string
    align?: "start" | "center" | "end"
}

const PRESETS: { mode: SectionDateMode; label: string }[] = [
    { mode: "today", label: "Today" },
    { mode: "yesterday", label: "Yesterday" },
    { mode: "last_7", label: "Last 7 days" },
    { mode: "mtd", label: "This month" },
    { mode: "last_month", label: "Last month" },
]

/**
 * Hamburger date filter for a single analytics section.
 * Overrides the page-level main date range for that section only.
 */
export function SectionTimeFilter({
    value,
    onChange,
    mainPeriodLabel,
    timezone = DEFAULT_TIMEZONE,
    loading = false,
    className,
    align = "end",
}: SectionTimeFilterProps) {
    const [open, setOpen] = React.useState(false)
    const [draftMode, setDraftMode] = React.useState<SectionDateMode>(value?.mode || "mtd")
    const [draftFrom, setDraftFrom] = React.useState(value?.dateFrom || "")
    const [draftTo, setDraftTo] = React.useState(value?.dateTo || "")
    const [draftSingle, setDraftSingle] = React.useState(value?.singleDate || "")

    React.useEffect(() => {
        if (!open) return
        if (value) {
            setDraftMode(value.mode)
            setDraftFrom(value.dateFrom)
            setDraftTo(value.dateTo)
            setDraftSingle(value.singleDate)
        } else {
            const p = buildSectionPreset("mtd", timezone)
            setDraftMode("mtd")
            setDraftFrom(p.dateFrom)
            setDraftTo(p.dateTo)
            setDraftSingle(p.singleDate)
        }
    }, [open, value, timezone])

    const applyPreset = (mode: SectionDateMode) => {
        if (mode === "range" || mode === "single") {
            setDraftMode(mode)
            return
        }
        const p = buildSectionPreset(mode, timezone)
        setDraftMode(mode)
        setDraftFrom(p.dateFrom)
        setDraftTo(p.dateTo)
        setDraftSingle(p.singleDate)
        onChange(p)
        setOpen(false)
    }

    const applyCustom = () => {
        if (draftMode === "single") {
            if (!draftSingle) return
            onChange({
                mode: "single",
                dateFrom: draftSingle,
                dateTo: draftSingle,
                singleDate: draftSingle,
            })
        } else {
            if (!draftFrom || !draftTo) return
            onChange({
                mode: "range",
                dateFrom: draftFrom,
                dateTo: draftTo,
                singleDate: draftTo,
            })
        }
        setOpen(false)
    }

    const isOverride = Boolean(value)
    const periodText = value
        ? formatSectionPeriod(value, "")
        : mainPeriodLabel || "Using main filter"

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button
                    type="button"
                    variant={isOverride ? "secondary" : "outline"}
                    size="sm"
                    className={cn(
                        "h-8 gap-1.5 px-2.5",
                        isOverride && "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15",
                        className
                    )}
                    aria-label="Section time filter"
                    title={isOverride ? `Section filter: ${periodText}` : "Section time filter"}
                    disabled={loading}
                >
                    {loading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                        <Menu className="h-3.5 w-3.5" />
                    )}
                    <CalendarDays className="h-3.5 w-3.5 opacity-70" />
                    {isOverride ? (
                        <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-medium tabular-nums">
                            {periodText}
                        </Badge>
                    ) : null}
                </Button>
            </PopoverTrigger>
            <PopoverContent align={align} sideOffset={6} className="w-[min(92vw,320px)] p-3 space-y-3">
                <div className="flex items-center justify-between gap-2 border-b pb-2">
                    <div className="min-w-0">
                        <div className="text-sm font-semibold">Section time filter</div>
                        <div className="text-[11px] text-muted-foreground truncate">
                            {isOverride
                                ? `Override active · ${periodText}`
                                : `Using main filter${mainPeriodLabel ? `: ${mainPeriodLabel}` : ""}`}
                        </div>
                    </div>
                    {isOverride ? (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs shrink-0"
                            onClick={() => {
                                onChange(null)
                                setOpen(false)
                            }}
                        >
                            <RotateCcw className="h-3 w-3 mr-1" />
                            Reset
                        </Button>
                    ) : null}
                </div>

                <div className="flex flex-wrap gap-1.5">
                    {PRESETS.map((p) => (
                        <Button
                            key={p.mode}
                            type="button"
                            size="sm"
                            variant={draftMode === p.mode && isOverride ? "default" : "outline"}
                            className="h-7 px-2.5 text-xs"
                            onClick={() => applyPreset(p.mode)}
                        >
                            {p.label}
                        </Button>
                    ))}
                </div>

                <div className="space-y-2 rounded-md border bg-muted/20 p-2.5">
                    <div className="text-[11px] font-medium text-muted-foreground">Custom range</div>
                    <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                            <label className="text-[10px] text-muted-foreground">From</label>
                            <input
                                type="date"
                                value={draftFrom}
                                onChange={(e) => {
                                    setDraftMode("range")
                                    setDraftFrom(e.target.value)
                                }}
                                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                            />
                        </div>
                        <div className="space-y-1">
                            <label className="text-[10px] text-muted-foreground">To</label>
                            <input
                                type="date"
                                value={draftTo}
                                onChange={(e) => {
                                    setDraftMode("range")
                                    setDraftTo(e.target.value)
                                }}
                                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                            />
                        </div>
                    </div>
                    <Button type="button" size="sm" className="h-8 w-full text-xs" onClick={applyCustom}>
                        Apply to this section
                    </Button>
                </div>
            </PopoverContent>
        </Popover>
    )
}

/** Soft loading overlay for a section while its override (or refresh) is in flight. */
export function SectionLoadingOverlay({
    show,
    label = "Updating…",
}: {
    show: boolean
    label?: string
}) {
    if (!show) return null
    return (
        <div className="absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-background/60 backdrop-blur-[1px]">
            <div className="flex items-center gap-2 rounded-full border bg-background px-3 py-1.5 text-xs text-muted-foreground shadow-sm">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {label}
            </div>
        </div>
    )
}

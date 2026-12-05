"use client"

import * as React from "react"
import {
    ResponsiveContainer,
    BarChart as RechartsBarChart,
    Bar,
    AreaChart as RechartsAreaChart,
    Area,
    PieChart as RechartsPieChart,
    Pie,
    Cell,
    ComposedChart as RechartsComposedChart,
    LineChart as RechartsLineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    Legend,
} from "recharts"
import { cn } from "@/lib/utils"

export const CHART_COLORS: Record<string, string> = {
    blue: "#3b82f6",
    emerald: "#10b981",
    amber: "#f59e0b",
    violet: "#8b5cf6",
    rose: "#f43f5e",
    cyan: "#06b6d4",
    teal: "#14b8a6",
    indigo: "#6366f1",
    orange: "#f97316",
    slate: "#64748b",
}

const DEFAULT_PALETTE = [
    CHART_COLORS.blue,
    CHART_COLORS.emerald,
    CHART_COLORS.amber,
    CHART_COLORS.violet,
    CHART_COLORS.rose,
    CHART_COLORS.cyan,
    CHART_COLORS.orange,
    CHART_COLORS.indigo,
]

function resolveColor(color: string, index: number): string {
    if (color.startsWith("#") || color.startsWith("rgb") || color.startsWith("hsl")) {
        return color
    }
    return CHART_COLORS[color] ?? DEFAULT_PALETTE[index % DEFAULT_PALETTE.length]
}

interface CustomTooltipProps {
    active?: boolean
    payload?: Array<{
        name?: string
        value?: number
        color?: string
        fill?: string
        stroke?: string
    }>
    label?: string
    valueFormatter?: (v: number) => string
}

function ChartTooltip({ active, payload, label, valueFormatter }: CustomTooltipProps) {
    if (!active || !payload || payload.length === 0) return null
    const fmt = valueFormatter ?? ((v: number) => v.toLocaleString())
    return (
        <div className="rounded-lg border border-border/80 bg-popover/95 backdrop-blur-sm px-3 py-2 text-xs shadow-lg">
            {label && <div className="font-semibold text-foreground mb-1.5 pb-1 border-b border-border/60">{label}</div>}
            <div className="space-y-1">
                {payload.map((entry, idx) => {
                    const swatch = entry.color || entry.fill || entry.stroke || DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length]
                    return (
                        <div key={`${entry.name}-${idx}`} className="flex items-center justify-between gap-4">
                            <span className="flex items-center gap-1.5 text-muted-foreground">
                                <span
                                    className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
                                    style={{ backgroundColor: swatch }}
                                />
                                <span>{entry.name}</span>
                            </span>
                            <span className="font-semibold text-foreground tabular-nums">
                                {fmt(Number(entry.value ?? 0))}
                            </span>
                        </div>
                    )
                })}
            </div>
        </div>
    )
}

export interface AnalyticsBarChartProps {
    data: Array<Record<string, unknown>>
    index: string
    categories: string[]
    colors?: string[]
    height?: number
    layout?: "horizontal" | "vertical"
    stacked?: boolean
    valueFormatter?: (v: number) => string
    onBarClick?: (row: Record<string, unknown>, category: string) => void
}

export function AnalyticsBarChart({
    data,
    index,
    categories,
    colors = ["blue", "emerald", "amber", "violet"],
    height = 260,
    layout = "horizontal",
    stacked = false,
    valueFormatter,
    onBarClick,
}: AnalyticsBarChartProps) {
    const isVertical = layout === "vertical"
    return (
        <div style={{ width: "100%", height }}>
            <ResponsiveContainer width="100%" height="100%">
                <RechartsBarChart
                    data={data}
                    layout={isVertical ? "vertical" : "horizontal"}
                    margin={{ top: 8, right: 12, left: isVertical ? 8 : -12, bottom: 4 }}
                    barGap={3}
                    barCategoryGap="22%"
                >
                    <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.1} vertical={!isVertical} horizontal={true} />
                    {isVertical ? (
                        <>
                            <XAxis
                                type="number"
                                tick={{ fontSize: 11, fill: "currentColor", opacity: 0.65 }}
                                axisLine={false}
                                tickLine={false}
                                tickFormatter={valueFormatter}
                            />
                            <YAxis
                                type="category"
                                dataKey={index}
                                width={120}
                                tick={{ fontSize: 11, fill: "currentColor", opacity: 0.8 }}
                                axisLine={false}
                                tickLine={false}
                            />
                        </>
                    ) : (
                        <>
                            <XAxis
                                dataKey={index}
                                tick={{ fontSize: 11, fill: "currentColor", opacity: 0.7 }}
                                axisLine={false}
                                tickLine={false}
                                interval="preserveStartEnd"
                            />
                            <YAxis
                                tick={{ fontSize: 11, fill: "currentColor", opacity: 0.65 }}
                                axisLine={false}
                                tickLine={false}
                                tickFormatter={valueFormatter}
                            />
                        </>
                    )}
                    <Tooltip
                        cursor={{ fill: "currentColor", fillOpacity: 0.05 }}
                        content={<ChartTooltip valueFormatter={valueFormatter} />}
                    />
                    {categories.length > 1 && (
                        <Legend
                            iconType="circle"
                            iconSize={8}
                            wrapperStyle={{ fontSize: 12, paddingTop: 6 }}
                        />
                    )}
                    {categories.map((cat, i) => {
                        const fill = resolveColor(colors[i] ?? "", i)
                        return (
                            <Bar
                                key={cat}
                                dataKey={cat}
                                fill={fill}
                                stackId={stacked ? "stack" : undefined}
                                radius={isVertical ? [0, 4, 4, 0] : [4, 4, 0, 0]}
                                maxBarSize={36}
                                cursor={onBarClick ? "pointer" : undefined}
                                onClick={(bar) => {
                                    if (!onBarClick) return
                                    const row = (bar?.payload ?? bar) as Record<string, unknown>
                                    onBarClick(row, cat)
                                }}
                            />
                        )
                    })}
                </RechartsBarChart>
            </ResponsiveContainer>
        </div>
    )
}

export interface AnalyticsLineChartProps {
    data: Array<Record<string, unknown>>
    index: string
    categories: string[]
    colors?: string[]
    height?: number
    valueFormatter?: (v: number) => string
}

export function AnalyticsLineChart({
    data,
    index,
    categories,
    colors = ["blue", "amber", "emerald", "violet"],
    height = 260,
    valueFormatter,
}: AnalyticsLineChartProps) {
    return (
        <div style={{ width: "100%", height }}>
            <ResponsiveContainer width="100%" height="100%">
                <RechartsLineChart data={data} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.1} vertical={false} />
                    <XAxis
                        dataKey={index}
                        tick={{ fontSize: 11, fill: "currentColor", opacity: 0.7 }}
                        axisLine={false}
                        tickLine={false}
                        interval="preserveStartEnd"
                    />
                    <YAxis
                        tick={{ fontSize: 11, fill: "currentColor", opacity: 0.65 }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={valueFormatter}
                    />
                    <Tooltip content={<ChartTooltip valueFormatter={valueFormatter} />} />
                    {categories.length > 1 && (
                        <Legend
                            iconType="circle"
                            iconSize={8}
                            wrapperStyle={{ fontSize: 12, paddingTop: 6 }}
                        />
                    )}
                    {categories.map((cat, i) => {
                        const stroke = resolveColor(colors[i] ?? "", i)
                        return (
                            <Line
                                key={cat}
                                type="monotone"
                                dataKey={cat}
                                stroke={stroke}
                                strokeWidth={2.5}
                                dot={{ r: 3.5, strokeWidth: 2, fill: "#ffffff", stroke }}
                                activeDot={{ r: 5, strokeWidth: 0, fill: stroke }}
                            />
                        )
                    })}
                </RechartsLineChart>
            </ResponsiveContainer>
        </div>
    )
}

export interface AnalyticsAreaChartProps {
    data: Array<Record<string, unknown>>
    index: string
    categories: string[]
    colors?: string[]
    height?: number
    valueFormatter?: (v: number) => string
}

export function AnalyticsAreaChart({
    data,
    index,
    categories,
    colors = ["blue", "emerald"],
    height = 260,
    valueFormatter,
}: AnalyticsAreaChartProps) {
    const uid = React.useId().replace(/:/g, "")
    return (
        <div style={{ width: "100%", height }}>
            <ResponsiveContainer width="100%" height="100%">
                <RechartsAreaChart data={data} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                    <defs>
                        {categories.map((cat, i) => {
                            const stroke = resolveColor(colors[i] ?? "", i)
                            return (
                                <linearGradient key={cat} id={`grad-${uid}-${i}`} x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor={stroke} stopOpacity={0.28} />
                                    <stop offset="95%" stopColor={stroke} stopOpacity={0.02} />
                                </linearGradient>
                            )
                        })}
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.1} vertical={false} />
                    <XAxis
                        dataKey={index}
                        tick={{ fontSize: 11, fill: "currentColor", opacity: 0.7 }}
                        axisLine={false}
                        tickLine={false}
                        interval="preserveStartEnd"
                    />
                    <YAxis
                        tick={{ fontSize: 11, fill: "currentColor", opacity: 0.65 }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={valueFormatter}
                    />
                    <Tooltip content={<ChartTooltip valueFormatter={valueFormatter} />} />
                    {categories.length > 1 && (
                        <Legend
                            iconType="circle"
                            iconSize={8}
                            wrapperStyle={{ fontSize: 12, paddingTop: 6 }}
                        />
                    )}
                    {categories.map((cat, i) => {
                        const stroke = resolveColor(colors[i] ?? "", i)
                        return (
                            <Area
                                key={cat}
                                type="monotone"
                                dataKey={cat}
                                stroke={stroke}
                                strokeWidth={2.2}
                                fill={`url(#grad-${uid}-${i})`}
                                activeDot={{ r: 4, strokeWidth: 0, fill: stroke }}
                            />
                        )
                    })}
                </RechartsAreaChart>
            </ResponsiveContainer>
        </div>
    )
}

export interface AnalyticsDonutItem {
    name: string
    value: number
    color?: string
    id?: string
}

export interface AnalyticsDonutChartProps {
    data: AnalyticsDonutItem[]
    colors?: string[]
    height?: number
    centerLabel?: string
    valueFormatter?: (v: number) => string
    onSliceClick?: (item: AnalyticsDonutItem) => void
}

export function AnalyticsDonutChart({
    data,
    colors = ["blue", "emerald", "amber", "violet", "rose", "cyan", "orange", "indigo"],
    height = 240,
    centerLabel = "Total",
    valueFormatter,
    onSliceClick,
}: AnalyticsDonutChartProps) {
    const cleanData = React.useMemo(
        () => data.filter((d) => Number(d.value) > 0),
        [data]
    )
    const total = React.useMemo(
        () => cleanData.reduce((s, d) => s + Number(d.value || 0), 0),
        [cleanData]
    )
    const fmt = valueFormatter ?? ((v: number) => v.toLocaleString())

    if (cleanData.length === 0) {
        return <p className="text-sm text-muted-foreground py-10 text-center">No data for selected filters</p>
    }

    return (
        <div className="flex flex-col sm:flex-row items-center gap-4">
            <div className="relative shrink-0" style={{ width: height, height }}>
                <ResponsiveContainer width="100%" height="100%">
                    <RechartsPieChart>
                        <Pie
                            data={cleanData}
                            dataKey="value"
                            nameKey="name"
                            cx="50%"
                            cy="50%"
                            innerRadius="58%"
                            outerRadius="86%"
                            paddingAngle={2}
                            strokeWidth={0}
                            cursor={onSliceClick ? "pointer" : undefined}
                            onClick={(slice) => {
                                if (!onSliceClick) return
                                const item = (slice?.payload ?? slice) as AnalyticsDonutItem
                                if (item?.name) onSliceClick(item)
                            }}
                        >
                            {cleanData.map((entry, idx) => (
                                <Cell
                                    key={`${entry.name}-${idx}`}
                                    fill={entry.color || resolveColor(colors[idx % colors.length] ?? "", idx)}
                                />
                            ))}
                        </Pie>
                        <Tooltip content={<ChartTooltip valueFormatter={valueFormatter} />} />
                    </RechartsPieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                    <span className="text-xl font-bold tabular-nums leading-none">{fmt(total)}</span>
                    <span className="text-[11px] text-muted-foreground mt-1">{centerLabel}</span>
                </div>
            </div>

            <div className="flex-1 min-w-0 w-full space-y-1.5 max-h-[220px] overflow-y-auto pr-1">
                {cleanData.map((entry, idx) => {
                    const swatch = entry.color || resolveColor(colors[idx % colors.length] ?? "", idx)
                    const pct = total > 0 ? ((entry.value / total) * 100).toFixed(1) : "0.0"
                    return (
                        <button
                            key={`${entry.name}-${idx}`}
                            type="button"
                            onClick={() => onSliceClick?.(entry)}
                            className={cn(
                                "flex w-full items-center justify-between gap-2 text-xs text-left",
                                onSliceClick ? "cursor-pointer rounded-sm hover:bg-muted/70" : "cursor-default"
                            )}
                        >
                            <div className="flex items-center gap-2 min-w-0">
                                <span
                                    className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
                                    style={{ backgroundColor: swatch }}
                                />
                                <span className="truncate text-foreground" title={entry.name}>{entry.name}</span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                                <span className="font-semibold text-foreground">{fmt(entry.value)}</span>
                                <span className="text-muted-foreground text-[11px] w-11 text-right">({pct}%)</span>
                            </div>
                        </button>
                    )
                })}
            </div>
        </div>
    )
}

export interface AnalyticsComposedChartProps {
    data: Array<Record<string, unknown>>
    index: string
    barCategories: string[]
    lineCategory: string
    barColors?: string[]
    lineColor?: string
    height?: number
    barFormatter?: (v: number) => string
    lineFormatter?: (v: number) => string
}

export function AnalyticsComposedChart({
    data,
    index,
    barCategories,
    lineCategory,
    barColors = ["blue", "amber", "emerald"],
    lineColor = "violet",
    height = 270,
    barFormatter,
    lineFormatter = (v) => `${v}%`,
}: AnalyticsComposedChartProps) {
    return (
        <div style={{ width: "100%", height }}>
            <ResponsiveContainer width="100%" height="100%">
                <RechartsComposedChart data={data} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.1} vertical={false} />
                    <XAxis
                        dataKey={index}
                        tick={{ fontSize: 11, fill: "currentColor", opacity: 0.7 }}
                        axisLine={false}
                        tickLine={false}
                    />
                    <YAxis
                        yAxisId="left"
                        tick={{ fontSize: 11, fill: "currentColor", opacity: 0.65 }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={barFormatter}
                    />
                    <YAxis
                        yAxisId="right"
                        orientation="right"
                        tick={{ fontSize: 11, fill: "currentColor", opacity: 0.65 }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={lineFormatter}
                    />
                    <Tooltip
                        cursor={{ fill: "currentColor", fillOpacity: 0.05 }}
                        content={
                            <ChartTooltip
                                valueFormatter={(v) => (barFormatter ? barFormatter(v) : v.toLocaleString())}
                            />
                        }
                    />
                    <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
                    {barCategories.map((cat, i) => (
                        <Bar
                            key={cat}
                            yAxisId="left"
                            dataKey={cat}
                            fill={resolveColor(barColors[i] ?? "", i)}
                            radius={[4, 4, 0, 0]}
                            maxBarSize={28}
                        />
                    ))}
                    <Line
                        yAxisId="right"
                        type="monotone"
                        dataKey={lineCategory}
                        stroke={resolveColor(lineColor, 3)}
                        strokeWidth={2.5}
                        dot={{ r: 3.5, fill: resolveColor(lineColor, 3) }}
                        activeDot={{ r: 5 }}
                    />
                </RechartsComposedChart>
            </ResponsiveContainer>
        </div>
    )
}

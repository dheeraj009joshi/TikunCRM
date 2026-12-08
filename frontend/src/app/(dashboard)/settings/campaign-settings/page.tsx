"use client"

import * as React from "react"
import Link from "next/link"
import {
    AlertCircle,
    ArrowLeft,
    Check,
    Clock,
    Copy,
    DollarSign,
    Loader2,
    Megaphone,
    Radio,
    RefreshCw,
    ShieldCheck,
    Webhook,
} from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { useRole } from "@/hooks/use-role"
import {
    MetaCampaignsService,
    type CampaignSettingsResponse,
} from "@/services/meta-campaigns-service"

function fmtDateTime(iso?: string | null): string {
    if (!iso) return "Never pulled yet"
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    const diffMin = Math.round((Date.now() - d.getTime()) / 60000)
    const rel =
        diffMin < 1
            ? "just now"
            : diffMin < 60
                ? `${diffMin}m ago`
                : diffMin < 1440
                    ? `${Math.round(diffMin / 60)}h ago`
                    : `${Math.round(diffMin / 1440)}d ago`
    return `${d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} (${rel})`
}

export default function CampaignSettingsPage() {
    const { isSuperAdmin } = useRole()
    const [cfg, setCfg] = React.useState<CampaignSettingsResponse | null>(null)
    const [loading, setLoading] = React.useState(true)
    const [saving, setSaving] = React.useState(false)
    const [syncingMetrics, setSyncingMetrics] = React.useState(false)
    const [pollingLeads, setPollingLeads] = React.useState(false)
    const [subscribing, setSubscribing] = React.useState(false)
    const [feedback, setFeedback] = React.useState<string | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    const [copiedField, setCopiedField] = React.useState<string | null>(null)

    const loadSettings = React.useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            const res = await MetaCampaignsService.getSettings()
            setCfg(res)
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Failed to load Campaign Settings")
        } finally {
            setLoading(false)
        }
    }, [])

    React.useEffect(() => {
        if (isSuperAdmin) {
            loadSettings()
        } else {
            setLoading(false)
        }
    }, [isSuperAdmin, loadSettings])

    const handleUpdate = async (patch: {
        display_currency?: string
        metrics_sync_enabled?: boolean
        leads_sync_enabled?: boolean
    }) => {
        setSaving(true)
        setFeedback(null)
        setError(null)
        try {
            const updated = await MetaCampaignsService.updateSettings(patch)
            setCfg(updated)
            setFeedback("Campaign settings updated.")
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Failed to save setting")
        } finally {
            setSaving(false)
        }
    }

    const handleSyncMetrics = async (daysBack: number) => {
        setSyncingMetrics(true)
        setFeedback(null)
        setError(null)
        try {
            const res = await MetaCampaignsService.syncFromMeta(daysBack)
            if (!res.ok) {
                setError(res.message || "Meta metrics sync failed")
            } else {
                setFeedback(
                    `Metrics synced: ${res.accounts_synced ?? 0} ad accounts · ${res.spend_rows_upserted ?? 0} daily rows · ${res.creatives_upserted ?? 0} ads/videos`
                )
            }
            await loadSettings()
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Metrics sync failed")
        } finally {
            setSyncingMetrics(false)
        }
    }

    const handlePollLeads = async () => {
        setPollingLeads(true)
        setFeedback(null)
        setError(null)
        try {
            const res = await MetaCampaignsService.pollLeadsNow(24)
            setFeedback(
                `Leads checked across ${res.pages_checked} pages: ${res.created} new · ${res.repeats} repeat · ${res.duplicates} already in CRM`
            )
            await loadSettings()
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Lead pull failed")
        } finally {
            setPollingLeads(false)
        }
    }

    const handleSubscribePages = async () => {
        setSubscribing(true)
        setFeedback(null)
        setError(null)
        try {
            const res = await MetaCampaignsService.subscribePages()
            setFeedback(
                `Subscribed ${res.subscribed_count}/${res.total_pages} Facebook Pages to instant leadgen webhook.`
            )
            await loadSettings()
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Failed to subscribe Pages")
        } finally {
            setSubscribing(false)
        }
    }

    const copyText = (field: string, value: string) => {
        navigator.clipboard.writeText(value)
        setCopiedField(field)
        setTimeout(() => setCopiedField(null), 1800)
    }

    if (!isSuperAdmin) {
        return (
            <div className="max-w-3xl mx-auto py-10">
                <Card>
                    <CardContent className="py-8 text-center text-sm text-muted-foreground">
                        Only Super Admins can access Campaign Settings.
                    </CardContent>
                </Card>
            </div>
        )
    }

    return (
        <div className="max-w-4xl mx-auto space-y-6">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                    <Link
                        href="/settings"
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        Back to Settings
                    </Link>
                    <div className="flex items-center gap-2">
                        <h1 className="text-2xl font-bold tracking-tight">Campaign Settings</h1>
                        <Badge variant="outline" className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Meta Read-Only
                        </Badge>
                    </div>
                    <p className="text-sm text-muted-foreground">
                        Control reporting currency and monitor live Meta Leads receiving &amp; Ad Metrics sync status.
                    </p>
                </div>
                <Button asChild variant="outline" size="sm">
                    <Link href="/analytics?tab=campaigns">Open Campaigns Analysis →</Link>
                </Button>
            </div>

            {feedback && (
                <div className="rounded-md border border-emerald-200 bg-emerald-50/70 dark:bg-emerald-950/20 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200">
                    {feedback}
                </div>
            )}
            {error && (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {loading || !cfg ? (
                <div className="flex items-center justify-center py-16 text-muted-foreground gap-2">
                    <Loader2 className="h-5 w-5 animate-spin" />
                    <span>Loading Campaign Settings...</span>
                </div>
            ) : (
                <div className="space-y-5">
                    {/* 1. Reporting Currency Card */}
                    <Card>
                        <CardHeader className="pb-3">
                            <div className="flex items-center gap-2">
                                <DollarSign className="h-5 w-5 text-emerald-600" />
                                <CardTitle className="text-base">Reporting Currency</CardTitle>
                            </div>
                            <CardDescription>
                                Choose the currency displayed across Campaigns Analysis (Spend, Daily Budget, CPL, CPC, CPM, Cost/Show, Cost/Sale). Multi-currency ad accounts (USD &amp; INR) convert automatically using live FX rates.
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="flex flex-wrap items-center justify-between gap-4">
                            <div className="flex items-center gap-3">
                                <Select
                                    value={cfg.display_currency}
                                    disabled={saving}
                                    onValueChange={(val) => handleUpdate({ display_currency: val })}
                                >
                                    <SelectTrigger className="w-64">
                                        <SelectValue placeholder="Select currency" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {cfg.supported_currencies.map((c) => (
                                            <SelectItem key={c.code} value={c.code}>
                                                {c.label}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <span className="text-xs text-muted-foreground">
                                    Active symbol: <strong className="text-foreground">{cfg.currency_symbol}</strong>
                                    {cfg.display_currency !== "USD" && (
                                        <span className="ml-2">
                                            (1 USD ≈ {cfg.currency_symbol}{cfg.fx_rate_from_usd.toFixed(2)} {cfg.display_currency})
                                        </span>
                                    )}
                                </span>
                            </div>
                            {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                        </CardContent>
                    </Card>

                    {/* 2. Meta Leads Receiving Status Card */}
                    <Card>
                        <CardHeader className="pb-3">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="flex items-center gap-2.5">
                                    <Radio className={`h-5 w-5 ${cfg.leads_sync_enabled ? "text-emerald-600" : "text-muted-foreground"}`} />
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <CardTitle className="text-base">Meta Leads Receiving</CardTitle>
                                            <Badge
                                                className={
                                                    cfg.leads_sync_enabled && cfg.meta_configured
                                                        ? "bg-emerald-600 text-white text-[11px]"
                                                        : "bg-slate-500 text-white text-[11px]"
                                                }
                                            >
                                                {!cfg.meta_configured
                                                    ? "Not Configured"
                                                    : cfg.leads_sync_enabled
                                                        ? "Active"
                                                        : "Paused"}
                                            </Badge>
                                        </div>
                                        <CardDescription className="mt-0.5">
                                            Instant webhook reception (1–3s) + safety fallback poll every {cfg.leads_poll_interval_minutes} min.
                                        </CardDescription>
                                    </div>
                                </div>

                                <div className="flex items-center gap-2">
                                    <span className="text-xs text-muted-foreground">
                                        {cfg.leads_sync_enabled ? "Active" : "Paused"}
                                    </span>
                                    <Switch
                                        checked={cfg.leads_sync_enabled}
                                        disabled={saving}
                                        onCheckedChange={(checked) => handleUpdate({ leads_sync_enabled: checked })}
                                    />
                                </div>
                            </div>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                                <div className="rounded-lg border bg-muted/20 p-3 space-y-1">
                                    <div className="text-muted-foreground flex items-center gap-1.5">
                                        <Clock className="h-3.5 w-3.5" />
                                        Last Pulled / Received
                                    </div>
                                    <div className="font-semibold text-sm">{fmtDateTime(cfg.leads_last_synced_at)}</div>
                                    {cfg.leads_last_status && (
                                        <div className="text-muted-foreground">{cfg.leads_last_status}</div>
                                    )}
                                </div>

                                <div className="rounded-lg border bg-muted/20 p-3 space-y-1.5">
                                    <div className="text-muted-foreground">
                                        Connected Facebook Pages ({cfg.pages_connected.length})
                                    </div>
                                    {cfg.pages_connected.length === 0 ? (
                                        <div className="text-muted-foreground">No Pages connected yet</div>
                                    ) : (
                                        <div className="flex flex-wrap gap-1.5">
                                            {cfg.pages_connected.map((p) => (
                                                <Badge key={p.id} variant="secondary" className="text-[11px]">
                                                    {p.name}
                                                </Badge>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Webhook Copy Box */}
                            <div className="rounded-lg border p-3 space-y-2 text-xs">
                                <div className="font-medium flex items-center gap-1.5">
                                    <Webhook className="h-3.5 w-3.5 text-blue-600" />
                                    Meta App Webhook Configuration (Page → <code className="font-mono">leadgen</code>)
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                    <div className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2.5 py-1.5">
                                        <span className="font-mono text-[11px] truncate">{cfg.webhook_url}</span>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="h-6 px-1.5"
                                            onClick={() => copyText("url", cfg.webhook_url)}
                                        >
                                            {copiedField === "url" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                                        </Button>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2.5 py-1.5">
                                        <span className="font-mono text-[11px] truncate">Verify Token: {cfg.verify_token}</span>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="h-6 px-1.5"
                                            onClick={() => copyText("token", cfg.verify_token)}
                                        >
                                            {copiedField === "token" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                                        </Button>
                                    </div>
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    size="sm"
                                    variant="default"
                                    disabled={pollingLeads || !cfg.meta_configured}
                                    onClick={handlePollLeads}
                                    className="gap-1.5"
                                >
                                    <RefreshCw className={`h-3.5 w-3.5 ${pollingLeads ? "animate-spin" : ""}`} />
                                    {pollingLeads ? "Pulling Leads..." : "Pull Leads Now (24h)"}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={subscribing || !cfg.meta_configured}
                                    onClick={handleSubscribePages}
                                >
                                    {subscribing ? "Subscribing..." : "Subscribe All Pages to Webhook"}
                                </Button>
                            </div>
                        </CardContent>
                    </Card>

                    {/* 3. Meta Ad Metrics Sync Status Card */}
                    <Card>
                        <CardHeader className="pb-3">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="flex items-center gap-2.5">
                                    <Megaphone className={`h-5 w-5 ${cfg.metrics_sync_enabled ? "text-blue-600" : "text-muted-foreground"}`} />
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <CardTitle className="text-base">Meta Ad Metrics &amp; Assets Sync</CardTitle>
                                            <Badge
                                                className={
                                                    cfg.metrics_sync_enabled && cfg.meta_configured
                                                        ? "bg-emerald-600 text-white text-[11px]"
                                                        : "bg-slate-500 text-white text-[11px]"
                                                }
                                            >
                                                {!cfg.meta_configured
                                                    ? "Not Configured"
                                                    : cfg.metrics_sync_enabled
                                                        ? "Active"
                                                        : "Paused"}
                                            </Badge>
                                        </div>
                                        <CardDescription className="mt-0.5">
                                            Strictly read-only sync every {cfg.metrics_interval_minutes} min (Spend, Impr, CTR, Ads/Videos, Targeting, Changes).
                                        </CardDescription>
                                    </div>
                                </div>

                                <div className="flex items-center gap-2">
                                    <span className="text-xs text-muted-foreground">
                                        {cfg.metrics_sync_enabled ? "Active" : "Paused"}
                                    </span>
                                    <Switch
                                        checked={cfg.metrics_sync_enabled}
                                        disabled={saving}
                                        onCheckedChange={(checked) => handleUpdate({ metrics_sync_enabled: checked })}
                                    />
                                </div>
                            </div>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                                <div className="rounded-lg border bg-muted/20 p-3 space-y-1">
                                    <div className="text-muted-foreground flex items-center gap-1.5">
                                        <Clock className="h-3.5 w-3.5" />
                                        Last Metrics Pull
                                    </div>
                                    <div className="font-semibold text-sm">{fmtDateTime(cfg.metrics_last_synced_at)}</div>
                                    {cfg.metrics_last_status && (
                                        <div className="text-muted-foreground">{cfg.metrics_last_status}</div>
                                    )}
                                </div>

                                <div className="rounded-lg border bg-muted/20 p-3 space-y-1.5">
                                    <div className="text-muted-foreground">
                                        Connected Ad Accounts ({cfg.ad_account_ids.length})
                                    </div>
                                    {cfg.ad_account_ids.length === 0 ? (
                                        <div className="text-muted-foreground">No Ad Accounts configured</div>
                                    ) : (
                                        <div className="flex flex-wrap gap-1.5">
                                            {cfg.ad_account_ids.map((aid) => (
                                                <Badge key={aid} variant="outline" className="font-mono text-[11px]">
                                                    {aid}
                                                </Badge>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    size="sm"
                                    variant="default"
                                    disabled={syncingMetrics || !cfg.meta_configured}
                                    onClick={() => handleSyncMetrics(7)}
                                    className="gap-1.5"
                                >
                                    <RefreshCw className={`h-3.5 w-3.5 ${syncingMetrics ? "animate-spin" : ""}`} />
                                    {syncingMetrics ? "Syncing Metrics..." : "Sync Metrics Now (7d)"}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={syncingMetrics || !cfg.meta_configured}
                                    onClick={() => handleSyncMetrics(60)}
                                >
                                    Backfill 60d
                                </Button>
                            </div>
                        </CardContent>
                    </Card>
                </div>
            )}
        </div>
    )
}

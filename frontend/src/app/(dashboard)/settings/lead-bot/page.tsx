"use client"

import * as React from "react"
import Link from "next/link"
import { ArrowLeft, Bot, Loader2, MessageCircle, MessageSquare } from "lucide-react"
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import { useRole } from "@/hooks/use-role"
import apiClient from "@/lib/api-client"

type LeadBotStatus = {
    active: boolean
    configured: boolean
}

type OptInStatus = {
    sms: boolean
    whatsapp: boolean
}

export default function LeadBotSettingsPage() {
    const { isSuperAdmin } = useRole()
    const [status, setStatus] = React.useState<LeadBotStatus | null>(null)
    const [optIn, setOptIn] = React.useState<OptInStatus | null>(null)
    const [loading, setLoading] = React.useState(true)
    const [saving, setSaving] = React.useState(false)
    const [savingOptIn, setSavingOptIn] = React.useState<"sms" | "whatsapp" | null>(null)
    const [error, setError] = React.useState<string | null>(null)

    React.useEffect(() => {
        if (!isSuperAdmin) {
            setLoading(false)
            return
        }
        let cancelled = false
        Promise.all([
            apiClient.get<LeadBotStatus>("/admin/lead-bot"),
            apiClient.get<OptInStatus>("/admin/opt-in"),
        ])
            .then(([bot, opt]) => {
                if (cancelled) return
                setStatus(bot.data)
                setOptIn(opt.data)
            })
            .catch(() => {
                if (!cancelled) setError("Could not load the lead bot switch.")
            })
            .finally(() => {
                if (!cancelled) setLoading(false)
            })
        return () => {
            cancelled = true
        }
    }, [isSuperAdmin])

    async function toggle(active: boolean) {
        setSaving(true)
        setError(null)
        try {
            const res = await apiClient.patch<LeadBotStatus>("/admin/lead-bot", { active })
            setStatus(res.data)
        } catch {
            setError("Could not save the switch.")
        } finally {
            setSaving(false)
        }
    }

    async function toggleOptIn(channel: "sms" | "whatsapp", active: boolean) {
        setSavingOptIn(channel)
        setError(null)
        try {
            const res = await apiClient.patch<OptInStatus>("/admin/opt-in", { [channel]: active })
            setOptIn(res.data)
        } catch {
            setError("Could not save the opt-in switch.")
        } finally {
            setSavingOptIn(null)
        }
    }

    if (!isSuperAdmin) {
        return <p className="text-muted-foreground">Only a super admin can change the lead bot.</p>
    }

    return (
        <div className="space-y-6">
            <Link href="/settings" className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                <ArrowLeft className="h-4 w-4" />
                Settings
            </Link>
            <div>
                <h1 className="text-2xl font-bold">Lead bot</h1>
                <p className="text-muted-foreground">
                    When the lead bot is on, carvamonosAI answers customer texts and WhatsApp messages.
                    The first text and the WhatsApp opt-in have their own switches.
                </p>
            </div>
            <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-4">
                    <div className="space-y-1">
                        <CardTitle className="flex items-center gap-2">
                            <Bot className="h-5 w-5" />
                            Work leads
                        </CardTitle>
                        <CardDescription>
                            {status?.configured
                                ? "Turn this off to stop replies and follow-ups. It does not pause the opt-in messages."
                                : "The Azure connection is not set on this server, so the bot cannot answer yet."}
                        </CardDescription>
                    </div>
                    {loading ? (
                        <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                        <Switch
                            checked={Boolean(status?.active)}
                            disabled={saving || !status?.configured}
                            onCheckedChange={(checked) => toggle(checked)}
                            aria-label="Activate lead bot"
                        />
                    )}
                </CardHeader>
            </Card>
            <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-4">
                    <div className="space-y-1">
                        <CardTitle className="flex items-center gap-2">
                            <MessageSquare className="h-5 w-5" />
                            Text opt-in
                        </CardTitle>
                        <CardDescription>
                            Send the first text when a new lead comes in. Pausing this does not pause WhatsApp.
                        </CardDescription>
                    </div>
                    {loading ? (
                        <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                        <Switch
                            checked={optIn?.sms !== false}
                            disabled={savingOptIn !== null}
                            onCheckedChange={(checked) => toggleOptIn("sms", checked)}
                            aria-label="Activate text opt-in"
                        />
                    )}
                </CardHeader>
            </Card>
            <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-4">
                    <div className="space-y-1">
                        <CardTitle className="flex items-center gap-2">
                            <MessageCircle className="h-5 w-5" />
                            WhatsApp opt-in
                        </CardTitle>
                        <CardDescription>
                            Send the utility template in the lead&apos;s language. Pausing this does not pause text.
                        </CardDescription>
                    </div>
                    {loading ? (
                        <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                        <Switch
                            checked={optIn?.whatsapp !== false}
                            disabled={savingOptIn !== null}
                            onCheckedChange={(checked) => toggleOptIn("whatsapp", checked)}
                            aria-label="Activate WhatsApp opt-in"
                        />
                    )}
                </CardHeader>
            </Card>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>
    )
}

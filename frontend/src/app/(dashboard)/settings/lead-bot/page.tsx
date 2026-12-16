"use client"

import * as React from "react"
import Link from "next/link"
import { ArrowLeft, Bot, Loader2 } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import { useRole } from "@/hooks/use-role"
import apiClient from "@/lib/api-client"

type LeadBotStatus = {
    active: boolean
    configured: boolean
}

export default function LeadBotSettingsPage() {
    const { isSuperAdmin } = useRole()
    const [status, setStatus] = React.useState<LeadBotStatus | null>(null)
    const [loading, setLoading] = React.useState(true)
    const [saving, setSaving] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)

    React.useEffect(() => {
        if (!isSuperAdmin) {
            setLoading(false)
            return
        }
        let cancelled = false
        apiClient
            .get<LeadBotStatus>("/admin/lead-bot")
            .then((res) => {
                if (!cancelled) setStatus(res.data)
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
                    When this is on, carvamonosAI answers customer texts and WhatsApp messages.
                    New leads still get the first text and the WhatsApp opt-in when this is off.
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
                                ? "Turn this off to stop replies and follow-ups. The first text and the language-matched WhatsApp opt-in still go out."
                                : "The Azure connection is not set on this server, so the bot cannot answer yet. The first text and the WhatsApp opt-in still go out."}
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
                {error ? <CardContent className="text-sm text-destructive">{error}</CardContent> : null}
            </Card>
        </div>
    )
}

"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { ArrowLeft, Bell, Smartphone, Mail, Loader2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { PushNotificationToggle } from "@/components/pwa/push-notification-toggle"
import {
    NotificationPreferenceItem,
    NotificationService,
} from "@/services/notification-service"

export default function NotificationSettingsPage() {
    const router = useRouter()
    const [emailEnabled, setEmailEnabled] = React.useState(true)
    const [types, setTypes] = React.useState<NotificationPreferenceItem[]>([])
    const [loading, setLoading] = React.useState(true)
    const [savingKey, setSavingKey] = React.useState<string | null>(null)
    const [error, setError] = React.useState<string | null>(null)

    const load = React.useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            const prefs = await NotificationService.getPreferences()
            setEmailEnabled(prefs.email_enabled)
            setTypes(prefs.types)
        } catch {
            setError("Could not load notification settings.")
        } finally {
            setLoading(false)
        }
    }, [])

    React.useEffect(() => {
        load()
    }, [load])

    const save = async (updates: { email_enabled?: boolean; values?: Record<string, boolean> }, key: string) => {
        setSavingKey(key)
        setError(null)
        try {
            const prefs = await NotificationService.updatePreferences(updates)
            setEmailEnabled(prefs.email_enabled)
            setTypes(prefs.types)
        } catch {
            setError("Could not save that change. Try again.")
            await load()
        } finally {
            setSavingKey(null)
        }
    }

    const groups = React.useMemo(() => {
        const map = new Map<string, NotificationPreferenceItem[]>()
        for (const item of types) {
            const rows = map.get(item.group) || []
            rows.push(item)
            map.set(item.group, rows)
        }
        return Array.from(map.entries())
    }, [types])

    return (
        <div className="space-y-6 max-w-2xl">
            <div className="flex items-center gap-4">
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => router.push("/settings")}
                >
                    <ArrowLeft className="h-5 w-5" />
                </Button>
                <div>
                    <h1 className="text-2xl font-bold">Notification Settings</h1>
                    <p className="text-muted-foreground">
                        Turn each notification on or off for your account
                    </p>
                </div>
            </div>

            {error ? <p className="text-sm text-red-600">{error}</p> : null}

            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <Smartphone className="h-5 w-5" />
                        Push Notifications
                    </CardTitle>
                    <CardDescription>
                        Receive instant notifications on your device even when the browser is closed
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 rounded-lg p-4 text-sm">
                        <p className="font-medium mb-1">How it works</p>
                        <ul className="list-disc list-inside space-y-1 text-blue-600 dark:text-blue-400">
                            <li>Enable push notifications to get instant alerts</li>
                            <li>Works even when the browser tab is closed</li>
                            <li>Click notifications to open the relevant page</li>
                            <li>You can disable anytime from here or browser settings</li>
                        </ul>
                    </div>
                    <PushNotificationToggle />
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <Bell className="h-5 w-5" />
                        Notification Types
                    </CardTitle>
                    <CardDescription>
                        Choose which notifications you want to receive. Off means no in-app alert, push, email, or SMS for that type.
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-8">
                    {loading ? (
                        <div className="flex items-center text-sm text-muted-foreground">
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            Loading your notification choices
                        </div>
                    ) : (
                        groups.map(([group, items]) => (
                            <div key={group} className="space-y-4">
                                <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                                    {group}
                                </h2>
                                {items.map((item) => (
                                    <div key={item.key} className="flex items-center justify-between gap-4">
                                        <div className="space-y-0.5">
                                            <Label htmlFor={item.key}>{item.label}</Label>
                                            <p className="text-sm text-muted-foreground">{item.description}</p>
                                        </div>
                                        <Switch
                                            id={item.key}
                                            checked={item.enabled}
                                            disabled={savingKey === item.key}
                                            onCheckedChange={(checked) =>
                                                save({ values: { [item.key]: checked } }, item.key)
                                            }
                                        />
                                    </div>
                                ))}
                            </div>
                        ))
                    )}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <Mail className="h-5 w-5" />
                        Email Notifications
                    </CardTitle>
                    <CardDescription>
                        Receive notifications via email
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="flex items-center justify-between">
                        <div className="space-y-0.5">
                            <Label htmlFor="email-notifications">Enable Email Notifications</Label>
                            <p className="text-sm text-muted-foreground">
                                Get important updates via email. Type switches above still apply.
                            </p>
                        </div>
                        <Switch
                            id="email-notifications"
                            checked={emailEnabled}
                            disabled={savingKey === "email_enabled" || loading}
                            onCheckedChange={(checked) => save({ email_enabled: checked }, "email_enabled")}
                        />
                    </div>
                    <div className="text-sm text-muted-foreground bg-muted/50 rounded-lg p-3">
                        Email notifications are sent to your login email address.
                    </div>
                </CardContent>
            </Card>
        </div>
    )
}

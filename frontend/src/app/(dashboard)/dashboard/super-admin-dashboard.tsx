"use client"

import * as React from "react"
import Link from "next/link"
import { LeadNameButton } from "@/components/leads/lead-name-button"
import {
    TrendingUp,
    Users,
    Inbox,
    ArrowUpRight,
    Loader2,
    InboxIcon,
    CalendarClock,
    Timer,
    Bell,
    BellOff,
} from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle, MetricCard } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { 
    DashboardService, 
    SuperAdminStats, 
    LeadsBySource 
} from "@/services/dashboard-service"
import { AppointmentService, Appointment, getAppointmentStatusLabel } from "@/services/appointment-service"
import { NotificationService, SystemNotificationStatus } from "@/services/notification-service"
import { useBrowserTimezone } from "@/hooks/use-browser-timezone"
import { formatDateInTimezone } from "@/utils/timezone"
import { DonutChart } from "@tremor/react"
import { useStatsRefresh, useWebSocketEvent, useWebSocketResync } from "@/hooks/use-websocket"
import { TimeTrackingService } from "@/services/time-tracking-service"
import { formatMoney } from "@/lib/time-tracking"
import { useToast } from "@/hooks/use-toast"

export function SuperAdminDashboard() {
    const [stats, setStats] = React.useState<SuperAdminStats | null>(null)
    const [leadsBySource, setLeadsBySource] = React.useState<LeadsBySource[]>([])
    const [todayAppointments, setTodayAppointments] = React.useState<Appointment[]>([])
    const [isLoading, setIsLoading] = React.useState(true)
    const [bdcClockedIn, setBdcClockedIn] = React.useState<number | null>(null)
    const [bdcWeekPay, setBdcWeekPay] = React.useState<number | null>(null)
    const [notifStatus, setNotifStatus] = React.useState<SystemNotificationStatus | null>(null)
    const [togglingNotifs, setTogglingNotifs] = React.useState(false)
    const { timezone } = useBrowserTimezone()
    const { toast } = useToast()

    const fetchStats = React.useCallback(async () => {
        try {
            const [statsData, sourceData] = await Promise.all([
                DashboardService.getSuperAdminStats(),
                DashboardService.getLeadsBySource(),
            ])
            setStats(statsData)
            setLeadsBySource(sourceData)
        } catch (error) {
            console.error("Failed to fetch dashboard stats:", error)
        }
    }, [])

    const loadRoster = React.useCallback(() => {
        TimeTrackingService.getRoster()
            .then((roster) => {
                setBdcClockedIn(roster.clocked_in_count)
                setBdcWeekPay(Number(roster.team_week.estimated_pay) || 0)
            })
            .catch(() => {
                setBdcClockedIn(null)
                setBdcWeekPay(null)
            })
    }, [])

    // Listen for real-time stats refresh via WebSocket
    useStatsRefresh(React.useCallback(() => {
        fetchStats()
    }, [fetchStats]))

    React.useEffect(() => {
        const fetchData = async () => {
            try {
                const [statsData, sourceData, appointmentsData, systemNotifData] = await Promise.all([
                    DashboardService.getSuperAdminStats(),
                    DashboardService.getLeadsBySource(),
                    AppointmentService.list({ today_only: true, page_size: 10 }).catch(() => ({ items: [] })),
                    NotificationService.getSystemStatus().catch(() => null),
                ])
                setStats(statsData)
                setLeadsBySource(sourceData)
                setTodayAppointments(appointmentsData.items || [])
                setNotifStatus(systemNotifData)
            } catch (error) {
                console.error("Failed to fetch dashboard stats:", error)
            } finally {
                setIsLoading(false)
            }
        }
        fetchData()
        loadRoster()
    }, [loadRoster])

    const handleToggleSystemNotifications = async () => {
        if (!notifStatus || togglingNotifs) return
        const nextPaused = !notifStatus.notifications_paused
        setTogglingNotifs(true)
        try {
            const updated = await NotificationService.setSystemPaused(nextPaused)
            setNotifStatus(updated)
            toast({
                title: nextPaused ? "All notifications stopped" : "Notifications reactivated",
                description: nextPaused
                    ? "The system will not send any in-app, push, email, or SMS notifications to any user until reactivated."
                    : "System-wide notifications are now active again for all users.",
            })
        } catch (error) {
            console.error("Failed to toggle system notifications:", error)
            toast({
                title: "Failed to update notification status",
                description: "Please try again.",
                variant: "destructive",
            })
        } finally {
            setTogglingNotifs(false)
        }
    }

    useWebSocketEvent("time_clock:updated", loadRoster, [loadRoster])
    useWebSocketResync(React.useCallback(() => {
        fetchStats()
        loadRoster()
    }, [fetchStats, loadRoster]))

    const statCards = stats ? [
        {
            name: "Total Leads",
            value: stats.total_leads.toLocaleString(),
            change: stats.leads_change,
            trend: stats.leads_change.startsWith("+") ? "up" : "down",
            icon: Inbox,
            color: "blue" as const,
            href: "/leads"
        },
        {
            name: "Unassigned Leads",
            value: stats.unassigned_leads.toLocaleString(),
            trend: "neutral",
            icon: InboxIcon,
            color: "amber" as const,
            href: "/leads/unassigned"
        },
        {
            name: "Conversion Rate",
            value: stats.conversion_rate,
            change: stats.conversion_change,
            trend: stats.conversion_change.startsWith("+") ? "up" : "down",
            icon: TrendingUp,
            color: "emerald" as const,
            href: "/leads?filter=converted"
        },
        {
            name: "Team",
            value: stats.total_salesforce.toLocaleString(),
            trend: "neutral",
            icon: Users,
            color: "blue" as const,
            href: "/team"
        },
    ] : []

    // Format source data for chart
    const sourceChartData = leadsBySource.map(item => ({
        name: item.source.replace('_', ' ').toUpperCase(),
        value: item.count
    }))

    return (
        <div className="space-y-8">
            {/* Header */}
            <div className="flex items-end justify-between">
                <div>
                    <h1 className="text-3xl font-bold tracking-tight">System Overview</h1>
                    <p className="text-muted-foreground">Monitor performance across Carvamonos.</p>
                </div>
                <div className="flex gap-2">
                    <Link prefetch={false} href="/leads/unassigned">
                        <Button variant="outline" leftIcon={<InboxIcon className="h-4 w-4" />}>
                            Unassigned Pool
                            {stats && stats.unassigned_leads > 0 && (
                                <Badge variant="new" className="ml-2">
                                    {stats.unassigned_leads}
                                </Badge>
                            )}
                        </Button>
                    </Link>
                </div>
            </div>

            {/* System-Wide Notifications Kill Switch */}
            {notifStatus && (
                <Card
                    className={
                        notifStatus.notifications_paused
                            ? "border-amber-300 bg-amber-50/90 dark:border-amber-800 dark:bg-amber-950/40"
                            : "border-border"
                    }
                >
                    <CardContent className="flex flex-wrap items-center justify-between gap-4 p-4">
                        <div className="flex items-center gap-3">
                            <div
                                className={
                                    notifStatus.notifications_paused
                                        ? "rounded-full bg-amber-100 p-2.5 text-amber-700 dark:bg-amber-900/60 dark:text-amber-300"
                                        : "rounded-full bg-emerald-100 p-2.5 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300"
                                }
                            >
                                {notifStatus.notifications_paused ? (
                                    <BellOff className="h-5 w-5" />
                                ) : (
                                    <Bell className="h-5 w-5" />
                                )}
                            </div>
                            <div>
                                <div className="flex items-center gap-2">
                                    <p className="font-semibold">
                                        {notifStatus.notifications_paused
                                            ? "All System Notifications Stopped"
                                            : "System Notifications Active"}
                                    </p>
                                    <Badge
                                        variant={notifStatus.notifications_paused ? "destructive" : "converted"}
                                        className="text-xs"
                                    >
                                        {notifStatus.notifications_paused ? "Stopped" : "Active"}
                                    </Badge>
                                </div>
                                <p className="text-sm text-muted-foreground">
                                    {notifStatus.notifications_paused
                                        ? "No in-app, push, email, or SMS notifications are being sent to any user across the entire system."
                                        : "In-app, push, email, and SMS notifications are enabled for all users."}
                                    {notifStatus.updated_at && (
                                        <>
                                            {" · Updated "}
                                            {formatDateInTimezone(notifStatus.updated_at, timezone, {
                                                dateStyle: "medium",
                                                timeStyle: "short",
                                            })}
                                            {notifStatus.updated_by_name ? ` by ${notifStatus.updated_by_name}` : ""}
                                        </>
                                    )}
                                </p>
                            </div>
                        </div>
                        <Button
                            variant={notifStatus.notifications_paused ? "default" : "destructive"}
                            onClick={handleToggleSystemNotifications}
                            disabled={togglingNotifs}
                            leftIcon={
                                togglingNotifs ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                ) : notifStatus.notifications_paused ? (
                                    <Bell className="h-4 w-4" />
                                ) : (
                                    <BellOff className="h-4 w-4" />
                                )
                            }
                        >
                            {notifStatus.notifications_paused
                                ? "Reactivate Notifications"
                                : "Stop All Notifications"}
                        </Button>
                    </CardContent>
                </Card>
            )}

            {bdcClockedIn != null && (
                <Link prefetch={false} href="/time-tracking">
                    <Card className="border-emerald-200 transition-colors hover:bg-emerald-50/80 dark:border-emerald-900 dark:hover:bg-emerald-950/40">
                        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                            <div className="flex items-center gap-3">
                                <div className="rounded-full bg-emerald-100 p-2 dark:bg-emerald-900">
                                    <Timer className="h-5 w-5 text-emerald-600" />
                                </div>
                                <div>
                                    <p className="font-medium">
                                        {bdcClockedIn} BDC agent{bdcClockedIn === 1 ? "" : "s"} on the clock
                                    </p>
                                    <p className="text-sm text-muted-foreground">
                                        Estimated team week pay {formatMoney(bdcWeekPay ?? 0)} · Open Time &amp; Pay
                                    </p>
                                </div>
                            </div>
                            <ArrowUpRight className="h-4 w-4 text-muted-foreground" />
                        </CardContent>
                    </Card>
                </Link>
            )}

            {/* Today's Appointments Widget */}
            {todayAppointments.length > 0 && (
                <Card className="border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950">
                    <CardHeader className="flex flex-row items-center justify-between pb-2">
                        <div className="flex items-center gap-2">
                            <div className="rounded-full bg-emerald-100 p-2 dark:bg-emerald-900">
                                <CalendarClock className="h-5 w-5 text-emerald-600" />
                            </div>
                            <div>
                                <CardTitle className="text-base font-semibold text-emerald-700 dark:text-emerald-300">
                                    Today's Appointments ({todayAppointments.length})
                                </CardTitle>
                            </div>
                        </div>
                        <Link prefetch={false} href="/appointments?filter=today">
                            <Button variant="outline" size="sm" className="border-emerald-300 text-emerald-700">
                                View All
                            </Button>
                        </Link>
                    </CardHeader>
                    <CardContent>
                        <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-4">
                            {todayAppointments.slice(0, 4).map((apt) => (
                                <div 
                                    key={apt.id} 
                                    className="flex items-center gap-3 bg-white dark:bg-emerald-900/50 rounded-lg p-3"
                                >
                                    <div className="text-center min-w-[50px]">
                                        <p className="text-sm font-bold text-emerald-600">
                                            {formatDateInTimezone(apt.scheduled_at, timezone, { timeStyle: "short" })}
                                        </p>
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <p className="font-medium text-sm truncate">{apt.title}</p>
                                        {apt.lead && (
                                            <LeadNameButton
                                                leadId={apt.lead.id}
                                                className="block text-xs text-muted-foreground"
                                            >
                                                {apt.lead.customer?.full_name || `${apt.lead.customer?.first_name || ""} ${apt.lead.customer?.last_name || ""}`.trim() || "Unknown"}
                                            </LeadNameButton>
                                        )}
                                    </div>
                                    <Badge variant={
                                        apt.status === "completed" ? "converted" :
                                        apt.status === "cancelled" ? "destructive" :
                                        "outline"
                                    } className="shrink-0">
                                        {getAppointmentStatusLabel(apt.status)}
                                    </Badge>
                                </div>
                            ))}
                        </div>
                    </CardContent>
                </Card>
            )}

            {/* Stats Grid */}
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                {isLoading ? (
                    Array.from({ length: 4 }).map((_, i) => (
                        <Card key={i} className="h-32 animate-pulse">
                            <CardContent className="flex h-full items-center justify-center">
                                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground opacity-20" />
                            </CardContent>
                        </Card>
                    ))
                ) : (
                    statCards.map((stat) => (
                        <MetricCard
                            key={stat.name}
                            title={stat.name}
                            metric={stat.value}
                            icon={<stat.icon className="h-5 w-5" />}
                            trend={stat.change ? {
                                value: stat.change,
                                isPositive: stat.trend === "up"
                            } : undefined}
                            color={stat.color}
                            href={stat.href}
                        />
                    ))
                )}
            </div>

            {/* Charts Row */}
            <div className="grid gap-6">
                {/* Lead Sources Chart */}
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base font-semibold">Lead Sources</CardTitle>
                    </CardHeader>
                    <CardContent>
                        {isLoading ? (
                            <div className="flex h-48 items-center justify-center">
                                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                            </div>
                        ) : (
                            <DonutChart
                                data={sourceChartData}
                                category="value"
                                index="name"
                                colors={["emerald", "blue", "gray", "indigo", "amber", "teal"]}
                                className="h-48"
                                showLabel
                                valueFormatter={(value) => value.toLocaleString()}
                            />
                        )}
                    </CardContent>
                </Card>

            </div>
        </div>
    )
}

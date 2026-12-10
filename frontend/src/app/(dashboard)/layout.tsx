"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { Sidebar } from "@/components/layout/sidebar"
import { Header } from "@/components/layout/header"
import { BottomNav } from "@/components/layout/bottom-nav"
import { ErrorBoundary } from "@/components/ui/error-state"
import { EmailConfigReminderModal } from "@/components/email-config-reminder-modal"
import { SkateAlertDialog } from "@/components/skate-alert-dialog"
import { SkateConfirmDialog } from "@/components/skate-confirm-dialog"
import { WebSocketProvider } from "@/components/providers/websocket-provider"
import { SidebarProvider, useSidebarOptional } from "@/contexts/sidebar-context"
import { BdcDealershipProvider } from "@/contexts/bdc-dealership-context"
import { CallLeadProvider, useCallLeadOptional } from "@/contexts/call-lead-context"
import { AiCopilotProvider, useAiCopilotOptional } from "@/contexts/ai-copilot-context"
import { useAuthStore } from "@/stores/auth-store"
import { WorkspaceStackProvider } from "@/components/workspace/workspace-stack"

// Twilio Softphone + Copilot are memory-heavy. Never mount them on first paint —
// Chrome was hitting Aw Snap (OOM) when dashboard + Twilio + charts loaded together.
const Softphone = dynamic(
    () => import("@/components/softphone").then((m) => m.Softphone),
    { ssr: false }
)
const AiCopilotPanel = dynamic(
    () => import("@/components/ai/ai-copilot-panel").then((m) => m.AiCopilotPanel),
    { ssr: false }
)
const FcmRegistrar = dynamic(
    () => import("@/components/providers/fcm-registrar").then((m) => m.FcmRegistrar),
    { ssr: false }
)
const InstallPrompt = dynamic(
    () => import("@/components/pwa/install-prompt").then((m) => m.InstallPrompt),
    { ssr: false }
)
const NotificationPermissionPrompt = dynamic(
    () =>
        import("@/components/pwa/notification-permission-prompt").then(
            (m) => m.NotificationPermissionPrompt
        ),
    { ssr: false }
)

function useDeferredMount(delayMs: number) {
    const [ready, setReady] = React.useState(false)
    React.useEffect(() => {
        const arm = () => setReady(true)
        let idleId: number | undefined
        const requestIdle = (
            window as Window & {
                requestIdleCallback?: (
                    cb: IdleRequestCallback,
                    opts?: IdleRequestOptions
                ) => number
                cancelIdleCallback?: (id: number) => void
            }
        ).requestIdleCallback

        if (typeof requestIdle === "function") {
            idleId = requestIdle(arm, { timeout: delayMs })
        }
        // Always schedule a timer so softphone still comes online for inbound calls
        const timeoutId = window.setTimeout(arm, requestIdle ? delayMs + 2000 : delayMs)
        return () => {
            if (idleId !== undefined) {
                ;(
                    window as Window & { cancelIdleCallback?: (id: number) => void }
                ).cancelIdleCallback?.(idleId)
            }
            window.clearTimeout(timeoutId)
        }
    }, [delayMs])
    return ready
}

export default function DashboardLayout({
    children,
}: {
    children: React.ReactNode
}) {
    const { user } = useAuthStore()
    const [showReminder, setShowReminder] = React.useState(false)
    const [hasShownReminder, setHasShownReminder] = React.useState(false)

    React.useEffect(() => {
        // Email config reminder disabled
    }, [user, hasShownReminder])

    React.useEffect(() => {
        if (!user) {
            setHasShownReminder(false)
            sessionStorage.removeItem("email_config_reminder_dismissed")
        } else if (user.email_config_verified) {
            setHasShownReminder(false)
            setShowReminder(false)
            sessionStorage.removeItem("email_config_reminder_dismissed")
        }
    }, [user])

    const handleReminderClose = (open: boolean) => {
        setShowReminder(open)
        if (!open) {
            sessionStorage.setItem("email_config_reminder_dismissed", "true")
        }
    }

    return (
        <WebSocketProvider>
            <CallLeadProvider>
                <SidebarProvider>
                    <AiCopilotProvider>
                        <BdcDealershipProvider>
                            <DashboardContent
                                showReminder={showReminder}
                                onReminderClose={handleReminderClose}
                            >
                                {children}
                            </DashboardContent>
                        </BdcDealershipProvider>
                    </AiCopilotProvider>
                </SidebarProvider>
            </CallLeadProvider>
        </WebSocketProvider>
    )
}

function DashboardContent({
    children,
    showReminder,
    onReminderClose,
}: {
    children: React.ReactNode
    showReminder: boolean
    onReminderClose: (open: boolean) => void
}) {
    const sidebar = useSidebarOptional()
    const collapsed = sidebar?.collapsed ?? false
    const callLead = useCallLeadOptional()?.callLead ?? null
    const copilot = useAiCopilotOptional()
    // Defer Twilio until the shell is painted (~4s idle). Prevents renderer OOM.
    const softphoneReady = useDeferredMount(4000)
    const chromeReady = useDeferredMount(6000)

    return (
        <div className="flex min-h-screen bg-background text-foreground">
            <Sidebar />
            <div
                className={
                    collapsed
                        ? "flex min-w-0 flex-1 flex-col transition-[padding] duration-200 md:pl-16"
                        : "flex min-w-0 flex-1 flex-col transition-[padding] duration-200 md:pl-64"
                }
            >
                <Header />
                <main className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-4 pb-20 sm:p-6 md:pb-6">
                    <ErrorBoundary>
                        <WorkspaceStackProvider>{children}</WorkspaceStackProvider>
                    </ErrorBoundary>
                </main>
            </div>
            <BottomNav />
            <EmailConfigReminderModal open={showReminder} onOpenChange={onReminderClose} />
            <SkateAlertDialog />
            <SkateConfirmDialog />
            {softphoneReady || callLead ? (
                <Softphone
                    leadPhone={callLead?.phone}
                    leadId={callLead?.leadId}
                    leadName={callLead?.leadName}
                />
            ) : null}
            {copilot?.open ? <AiCopilotPanel /> : null}
            {chromeReady ? (
                <>
                    <FcmRegistrar />
                    <InstallPrompt />
                    <NotificationPermissionPrompt />
                </>
            ) : null}
        </div>
    )
}

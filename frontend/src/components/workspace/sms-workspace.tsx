"use client"

import { ConversationThread } from "@/components/sms/conversation-thread"

export function SmsWorkspace({ leadId }: { leadId: string }) {
    return (
        <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
            <ConversationThread leadId={leadId} leadName="" />
        </div>
    )
}

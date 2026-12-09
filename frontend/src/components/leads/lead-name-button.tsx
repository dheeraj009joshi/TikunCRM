"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { useLeadDetailDialog } from "@/components/leads/lead-detail-dialog"

export function LeadNameButton({
    leadId,
    children,
    className,
    title = "Open lead",
}: {
    leadId: string
    children: React.ReactNode
    className?: string
    title?: string
}) {
    const { openLead } = useLeadDetailDialog()
    return (
        <button
            type="button"
            title={title}
            className={cn("max-w-full truncate text-left hover:underline", className)}
            onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                openLead(leadId)
            }}
        >
            {children}
        </button>
    )
}

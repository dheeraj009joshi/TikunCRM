"use client"

import * as React from "react"
import { useWorkspaceStack } from "@/components/workspace/workspace-context"

export function leadIdFromAppLink(link: string | null | undefined): string | null {
    if (!link) return null
    const match = link.match(/^\/leads\/([0-9a-fA-F-]{36})(?:[/?#].*)?$/)
    return match?.[1] ?? null
}

type LeadDetailDialogContextValue = {
    openLead: (leadId: string) => void
}

export function useLeadDetailDialog(): LeadDetailDialogContextValue {
    const { openLead } = useWorkspaceStack()
    return React.useMemo(() => ({ openLead }), [openLead])
}

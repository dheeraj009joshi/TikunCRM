"use client"

/**
 * Compatibility shims after removing the Gmail-style stacked workspace.
 * Lead opens go through LeadDetailDialogProvider; SMS opens the /sms page.
 */

import * as React from "react"

export const OPEN_LEAD_EVENT = "tikuncrm:open-lead"

export type WorkspaceFrameType = "lead" | "sms"

export type WorkspaceApi = {
    openLead: (leadId: string, title?: string) => void
    openSms: (leadId: string, title?: string) => void
}

export type WorkspaceFrameControls = {
    setTitle: (title: string) => void
    setDirty: (dirty: boolean) => void
}

export const WorkspaceContext = React.createContext<WorkspaceApi | null>(null)
export const WorkspaceFrameContext = React.createContext<WorkspaceFrameControls | null>(null)

export function useWorkspaceStack(): WorkspaceApi {
    return React.useMemo(
        () => ({
            openLead: (leadId: string) => {
                if (!leadId) return
                window.dispatchEvent(new CustomEvent(OPEN_LEAD_EVENT, { detail: leadId }))
            },
            openSms: (leadId: string) => {
                if (!leadId) return
                window.location.assign(`/sms?lead=${encodeURIComponent(leadId)}`)
            },
        }),
        []
    )
}

export function useWorkspaceFrameOptional(): WorkspaceFrameControls | null {
    return React.useContext(WorkspaceFrameContext)
}

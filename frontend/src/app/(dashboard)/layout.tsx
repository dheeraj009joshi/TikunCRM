import type { ReactNode } from "react"
import { DashboardShell } from "./dashboard-shell"

// Search-param heavy CRM routes — keep dynamic. Do NOT put this on the root
// layout: Next 16 500s the marketing `/` page with a manifests invariant.
export const dynamic = "force-dynamic"

export default function DashboardLayout({ children }: { children: ReactNode }) {
    return <DashboardShell>{children}</DashboardShell>
}

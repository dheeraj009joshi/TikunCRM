"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { useRole } from "@/hooks/use-role"
import { Loader2 } from "lucide-react"

const SuperAdminDashboard = dynamic(
    () => import("./super-admin-dashboard").then((m) => m.SuperAdminDashboard),
    { loading: DashboardChunkLoading }
)
const DealershipAdminDashboard = dynamic(
    () => import("./dealership-admin-dashboard").then((m) => m.DealershipAdminDashboard),
    { loading: DashboardChunkLoading }
)
const SalespersonDashboard = dynamic(
    () => import("./salesperson-dashboard").then((m) => m.SalespersonDashboard),
    { loading: DashboardChunkLoading }
)
const BdcDashboard = dynamic(
    () => import("./bdc-dashboard").then((m) => m.BdcDashboard),
    { loading: DashboardChunkLoading }
)

function DashboardChunkLoading() {
    return (
        <div className="flex h-[40vh] items-center justify-center">
            <Loader2 className="h-7 w-7 animate-spin text-muted-foreground" />
        </div>
    )
}

export default function DashboardPage() {
    const { role } = useRole()

    switch (role) {
        case "super_admin":
            return <SuperAdminDashboard />
        case "dealership_admin":
        case "dealership_owner":
            return <DealershipAdminDashboard />
        case "salesperson":
            return <SalespersonDashboard />
        case "bdc":
            return <BdcDashboard />
        default:
            return (
                <div className="flex h-[50vh] items-center justify-center">
                    <div className="text-center space-y-2">
                        <Loader2 className="mx-auto h-7 w-7 animate-spin text-muted-foreground" />
                        <p className="text-sm text-muted-foreground">Loading your dashboard…</p>
                    </div>
                </div>
            )
    }
}

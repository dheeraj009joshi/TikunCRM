"use client"

import * as React from "react"
import Link from "next/link"
import dynamic from "next/dynamic"
import {
    Search,
    Users,
    Phone,
    Mail,
    Loader2,
    DollarSign,
    ArrowUpRight,
    List,
    Map as MapIcon,
    MapPin,
    X,
} from "lucide-react"
import { Card } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
    TableEmpty,
    TableLoading,
} from "@/components/ui/table"
import { UserAvatar } from "@/components/ui/avatar"
import {
    CustomerService,
    Customer,
    CustomerMapResponse,
    getCustomerFullName,
} from "@/services/customer-service"
import { useBrowserTimezone } from "@/hooks/use-browser-timezone"
import { formatDateInTimezone } from "@/utils/timezone"

const CustomersZipMap = dynamic(
    () =>
        import("@/components/customers/customers-zip-map").then(
            (mod) => mod.CustomersZipMap
        ),
    {
        ssr: false,
        loading: () => (
            <Card className="flex h-[520px] lg:h-[620px] items-center justify-center">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading map...
                </div>
            </Card>
        ),
    }
)

type ViewTab = "list" | "map"

export default function CustomersPage() {
    const [viewTab, setViewTab] = React.useState<ViewTab>("list")
    const [customers, setCustomers] = React.useState<Customer[]>([])
    const [total, setTotal] = React.useState(0)
    const [page, setPage] = React.useState(1)
    const [pageSize] = React.useState(20)
    const [search, setSearch] = React.useState("")
    const [debouncedSearch, setDebouncedSearch] = React.useState("")
    const [zipFilter, setZipFilter] = React.useState<string | null>(null)
    const [isLoading, setIsLoading] = React.useState(true)

    const [mapData, setMapData] = React.useState<CustomerMapResponse | null>(null)
    const [isMapLoading, setIsMapLoading] = React.useState(false)
    const [mapError, setMapError] = React.useState<string | null>(null)

    const { timezone } = useBrowserTimezone()

    React.useEffect(() => {
        const timer = window.setTimeout(() => {
            setDebouncedSearch(search)
        }, 250)
        return () => window.clearTimeout(timer)
    }, [search])

    const fetchCustomers = React.useCallback(async () => {
        setIsLoading(true)
        try {
            const data = await CustomerService.list({
                page,
                page_size: pageSize,
                search: debouncedSearch || undefined,
                postal_code: zipFilter || undefined,
            })
            setCustomers(data.items)
            setTotal(data.total)
        } catch (error) {
            console.error("Failed to fetch customers:", error)
        } finally {
            setIsLoading(false)
        }
    }, [page, pageSize, debouncedSearch, zipFilter])

    React.useEffect(() => {
        fetchCustomers()
    }, [fetchCustomers])

    const fetchMapData = React.useCallback(async () => {
        setIsMapLoading(true)
        setMapError(null)
        try {
            const data = await CustomerService.getMap({
                search: debouncedSearch || undefined,
            })
            setMapData(data)
        } catch (error) {
            console.error("Failed to fetch customer map data:", error)
            setMapError("Could not load customer map data. Please try again.")
        } finally {
            setIsMapLoading(false)
        }
    }, [debouncedSearch])

    React.useEffect(() => {
        if (viewTab === "map") {
            fetchMapData()
        }
    }, [viewTab, fetchMapData])

    const handleFilterByZip = (zipCode: string) => {
        setZipFilter(zipCode)
        setPage(1)
        setViewTab("list")
    }

    const totalPages = Math.ceil(total / pageSize)

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-bold tracking-tight">Customers</h1>
                    <p className="text-muted-foreground">
                        Permanent customer directory. One person, many leads.
                    </p>
                </div>

                <Tabs
                    value={viewTab}
                    onValueChange={(value) => setViewTab(value as ViewTab)}
                >
                    <TabsList>
                        <TabsTrigger value="list">
                            <List className="h-4 w-4 mr-1.5" />
                            List
                        </TabsTrigger>
                        <TabsTrigger value="map">
                            <MapIcon className="h-4 w-4 mr-1.5" />
                            Heatmap
                        </TabsTrigger>
                    </TabsList>
                </Tabs>
            </div>

            {/* Search & Active Filters */}
            <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[240px] max-w-sm">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                        placeholder="Search by name, phone, email, city, or ZIP..."
                        className="pl-9"
                        value={search}
                        onChange={(e) => {
                            setSearch(e.target.value)
                            setPage(1)
                        }}
                    />
                </div>

                {zipFilter && viewTab === "list" && (
                    <Badge variant="secondary" className="gap-1.5 py-1 px-2.5 text-xs">
                        <MapPin className="h-3 w-3" />
                        ZIP: {zipFilter}
                        <button
                            type="button"
                            onClick={() => {
                                setZipFilter(null)
                                setPage(1)
                            }}
                            className="ml-0.5 rounded-full hover:bg-muted p-0.5"
                            aria-label="Clear ZIP filter"
                        >
                            <X className="h-3 w-3" />
                        </button>
                    </Badge>
                )}

                <span className="text-sm text-muted-foreground">
                    {viewTab === "map" && mapData
                        ? `${mapData.total_customers} customer${mapData.total_customers !== 1 ? "s" : ""}`
                        : `${total} customer${total !== 1 ? "s" : ""}`}
                </span>
            </div>

            {viewTab === "map" ? (
                <CustomersZipMap
                    data={mapData}
                    isLoading={isMapLoading}
                    error={mapError}
                    onFilterByZip={handleFilterByZip}
                />
            ) : (
                <>
                    {/* Table */}
                    <Card>
                        <Table>
                            <TableHeader>
                                <TableRow className="bg-muted/50">
                                    <TableHead>Customer</TableHead>
                                    <TableHead>Phone</TableHead>
                                    <TableHead>Email</TableHead>
                                    <TableHead>Company</TableHead>
                                    <TableHead>Lifetime Value</TableHead>
                                    <TableHead>Since</TableHead>
                                    <TableHead className="text-right">Actions</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {isLoading ? (
                                    <TableLoading columns={7} rows={10} />
                                ) : customers.length === 0 ? (
                                    <TableEmpty
                                        icon={<Users className="h-8 w-8" />}
                                        title="No customers found"
                                        description={
                                            search || zipFilter
                                                ? "Try a different search or clear filters"
                                                : "Customers are created when leads are added"
                                        }
                                    />
                                ) : (
                                    customers.map((customer) => {
                                        const locationParts = [
                                            [customer.city, customer.state]
                                                .filter(Boolean)
                                                .join(", "),
                                            customer.postal_code,
                                        ].filter(Boolean)
                                        return (
                                            <TableRow
                                                key={customer.id}
                                                className="cursor-pointer hover:bg-muted/30"
                                                onClick={() =>
                                                    (window.location.href = `/customers/${customer.id}`)
                                                }
                                            >
                                                <TableCell>
                                                    <div className="flex items-center gap-2">
                                                        <UserAvatar
                                                            firstName={customer.first_name}
                                                            lastName={customer.last_name ?? undefined}
                                                            size="sm"
                                                        />
                                                        <div>
                                                            <p className="font-medium text-sm">
                                                                {getCustomerFullName(customer)}
                                                            </p>
                                                            {locationParts.length > 0 && (
                                                                <p className="text-xs text-muted-foreground">
                                                                    {locationParts.join(" · ")}
                                                                </p>
                                                            )}
                                                        </div>
                                                    </div>
                                                </TableCell>
                                                <TableCell>
                                                    {customer.phone ? (
                                                        <span className="flex items-center gap-1 text-sm">
                                                            <Phone className="h-3 w-3 text-muted-foreground" />
                                                            {customer.phone}
                                                        </span>
                                                    ) : (
                                                        <span className="text-muted-foreground">-</span>
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    {customer.email ? (
                                                        <span className="flex items-center gap-1 text-sm">
                                                            <Mail className="h-3 w-3 text-muted-foreground" />
                                                            {customer.email}
                                                        </span>
                                                    ) : (
                                                        <span className="text-muted-foreground">-</span>
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-sm">
                                                    {customer.company || "-"}
                                                </TableCell>
                                                <TableCell>
                                                    <span className="flex items-center gap-1 text-sm font-medium text-emerald-600">
                                                        <DollarSign className="h-3 w-3" />
                                                        {Number(
                                                            customer.lifetime_value || 0
                                                        ).toLocaleString()}
                                                    </span>
                                                </TableCell>
                                                <TableCell className="text-sm text-muted-foreground">
                                                    {formatDateInTimezone(
                                                        customer.created_at,
                                                        timezone,
                                                        { dateStyle: "medium" }
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-right">
                                                    <Link href={`/customers/${customer.id}`}>
                                                        <Button variant="ghost" size="sm">
                                                            View{" "}
                                                            <ArrowUpRight className="ml-1 h-3 w-3" />
                                                        </Button>
                                                    </Link>
                                                </TableCell>
                                            </TableRow>
                                        )
                                    })
                                )}
                            </TableBody>
                        </Table>
                    </Card>

                    {/* Pagination */}
                    {totalPages > 1 && (
                        <div className="flex justify-center gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={page <= 1}
                                onClick={() => setPage(page - 1)}
                            >
                                Previous
                            </Button>
                            <span className="text-sm text-muted-foreground flex items-center px-3">
                                Page {page} of {totalPages}
                            </span>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={page >= totalPages}
                                onClick={() => setPage(page + 1)}
                            >
                                Next
                            </Button>
                        </div>
                    )}
                </>
            )}
        </div>
    )
}

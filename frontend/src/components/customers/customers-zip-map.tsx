"use client"

import * as React from "react"
import Link from "next/link"
import L from "leaflet"
import "leaflet/dist/leaflet.css"
import { MarkerClusterGroup, type MarkerCluster } from "leaflet.markercluster"
import "leaflet.markercluster/dist/MarkerCluster.Default.css"
import { useTheme } from "next-themes"
import {
    MapPin,
    Users,
    DollarSign,
    Phone,
    Mail,
    ArrowUpRight,
    ChevronLeft,
    RotateCcw,
    Loader2,
    Filter,
    AlertCircle,
} from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { UserAvatar } from "@/components/ui/avatar"
import {
    CustomerMapResponse,
    CustomerZipCluster,
    getCustomerFullName,
} from "@/services/customer-service"

interface ZipMarkerOptions extends L.MarkerOptions {
    customerCount: number
    zipCode: string
}

const US_CENTER: [number, number] = [39.8283, -98.5795]
const US_ZOOM = 4

function getDensityStyle(count: number): {
    bg: string
    ring: string
    size: number
} {
    if (count >= 50) {
        return { bg: "#dc2626", ring: "rgba(220, 38, 38, 0.28)", size: 46 }
    }
    if (count >= 20) {
        return { bg: "#ea580c", ring: "rgba(234, 88, 12, 0.28)", size: 42 }
    }
    if (count >= 5) {
        return { bg: "#2563eb", ring: "rgba(37, 99, 235, 0.28)", size: 36 }
    }
    return { bg: "#059669", ring: "rgba(5, 150, 105, 0.28)", size: 30 }
}

function createZipPinIcon(count: number, isSelected: boolean): L.DivIcon {
    const { bg, ring, size } = getDensityStyle(count)
    const displaySize = isSelected ? size + 6 : size
    const border = isSelected ? "3px solid #ffffff" : "2px solid rgba(255,255,255,0.92)"
    const shadow = isSelected
        ? `0 0 0 6px ${ring}, 0 6px 16px rgba(0,0,0,0.35)`
        : `0 0 0 4px ${ring}, 0 2px 8px rgba(0,0,0,0.25)`

    return L.divIcon({
        className: "customer-zip-marker-icon",
        html: `<div style="
            width:${displaySize}px;
            height:${displaySize}px;
            border-radius:9999px;
            background:${bg};
            color:#ffffff;
            border:${border};
            box-shadow:${shadow};
            display:flex;
            align-items:center;
            justify-content:center;
            font-weight:700;
            font-size:${displaySize >= 42 ? 13 : 12}px;
            line-height:1;
            font-variant-numeric:tabular-nums;
            transition:transform 150ms ease;
        ">${count}</div>`,
        iconSize: [displaySize, displaySize],
        iconAnchor: [displaySize / 2, displaySize / 2],
    })
}

function createClusterIcon(cluster: MarkerCluster): L.DivIcon {
    const childMarkers = cluster.getAllChildMarkers()
    const totalCustomers = childMarkers.reduce((sum, marker) => {
        const opts = marker.options as ZipMarkerOptions
        return sum + (opts.customerCount || 1)
    }, 0)
    const zipCount = childMarkers.length
    const { bg, ring, size } = getDensityStyle(totalCustomers)
    const clusterSize = Math.min(54, size + 8)

    return L.divIcon({
        className: "customer-zip-cluster-icon",
        html: `<div title="${totalCustomers} customers across ${zipCount} ZIP codes" style="
            width:${clusterSize}px;
            height:${clusterSize}px;
            border-radius:9999px;
            background:${bg};
            color:#ffffff;
            border:2.5px solid rgba(255,255,255,0.95);
            box-shadow:0 0 0 6px ${ring}, 0 4px 12px rgba(0,0,0,0.3);
            display:flex;
            flex-direction:column;
            align-items:center;
            justify-content:center;
            line-height:1.05;
            font-variant-numeric:tabular-nums;
        ">
            <span style="font-weight:700;font-size:${clusterSize >= 48 ? 14 : 13}px;">${totalCustomers}</span>
            <span style="font-size:9px;opacity:0.9;font-weight:500;">${zipCount} ZIP${zipCount === 1 ? "" : "s"}</span>
        </div>`,
        iconSize: [clusterSize, clusterSize],
        iconAnchor: [clusterSize / 2, clusterSize / 2],
    })
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
}

interface CustomersZipMapProps {
    data: CustomerMapResponse | null
    isLoading: boolean
    error?: string | null
    onFilterByZip?: (zipCode: string) => void
}

export function CustomersZipMap({
    data,
    isLoading,
    error,
    onFilterByZip,
}: CustomersZipMapProps) {
    const { resolvedTheme } = useTheme()
    const mapContainerRef = React.useRef<HTMLDivElement | null>(null)
    const mapRef = React.useRef<L.Map | null>(null)
    const tileLayerRef = React.useRef<L.TileLayer | null>(null)
    const clusterGroupRef = React.useRef<MarkerClusterGroup | null>(null)
    const markersByZipRef = React.useRef<Map<string, { marker: L.Marker; cluster: CustomerZipCluster }>>(new Map())

    const [selectedZip, setSelectedZip] = React.useState<string | null>(null)

    const clusters = React.useMemo(() => data?.clusters ?? [], [data])

    const selectedCluster = React.useMemo(
        () => clusters.find((c) => c.zip_code === selectedZip) ?? null,
        [clusters, selectedZip]
    )

    // Clear selection if selected ZIP is no longer in filtered clusters
    React.useEffect(() => {
        if (selectedZip && !clusters.some((c) => c.zip_code === selectedZip)) {
            setSelectedZip(null)
        }
    }, [clusters, selectedZip])

    // Initialize Leaflet map once
    React.useEffect(() => {
        if (!mapContainerRef.current || mapRef.current) return

        const map = L.map(mapContainerRef.current, {
            center: US_CENTER,
            zoom: US_ZOOM,
            minZoom: 3,
            maxZoom: 18,
            zoomControl: true,
        })

        mapRef.current = map

        return () => {
            map.remove()
            mapRef.current = null
            tileLayerRef.current = null
            clusterGroupRef.current = null
            markersByZipRef.current.clear()
        }
    }, [])

    // Use free OpenStreetMap tiles (no API key required)
    React.useEffect(() => {
        const map = mapRef.current
        if (!map) return

        if (!tileLayerRef.current) {
            tileLayerRef.current = L.tileLayer(
                "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
                {
                    attribution:
                        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
                    maxZoom: 19,
                }
            ).addTo(map)
        }

        const tilePane = map.getPane("tilePane")
        if (tilePane) {
            tilePane.style.filter =
                resolvedTheme === "dark"
                    ? "invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%)"
                    : ""
        }
    }, [resolvedTheme])

    const fitAllClusters = React.useCallback(() => {
        const map = mapRef.current
        if (!map) return
        if (clusters.length === 0) {
            map.setView(US_CENTER, US_ZOOM)
            return
        }
        if (clusters.length === 1) {
            map.setView([clusters[0].latitude, clusters[0].longitude], 11)
            return
        }
        const bounds = L.latLngBounds(
            clusters.map((c) => [c.latitude, c.longitude] as [number, number])
        )
        map.fitBounds(bounds, { padding: [48, 48], maxZoom: 12 })
    }, [clusters])

    // Populate clustered markers whenever clusters change
    React.useEffect(() => {
        const map = mapRef.current
        if (!map) return

        if (clusterGroupRef.current) {
            map.removeLayer(clusterGroupRef.current as unknown as L.Layer)
            clusterGroupRef.current = null
        }
        markersByZipRef.current.clear()

        if (clusters.length === 0) {
            map.setView(US_CENTER, US_ZOOM)
            return
        }

        const clusterGroup = new MarkerClusterGroup({
            showCoverageOnHover: false,
            zoomToBoundsOnClick: true,
            spiderfyOnMaxZoom: true,
            maxClusterRadius: 52,
            iconCreateFunction: createClusterIcon,
        })

        for (const cluster of clusters) {
            const opts: ZipMarkerOptions = {
                icon: createZipPinIcon(cluster.customer_count, cluster.zip_code === selectedZip),
                customerCount: cluster.customer_count,
                zipCode: cluster.zip_code,
            }
            const marker = L.marker([cluster.latitude, cluster.longitude], opts)

            const placeLabel = cluster.place ? ` · ${escapeHtml(cluster.place)}` : ""
            marker.bindTooltip(
                `<div style="font-size:12px;line-height:1.3;">
                    <strong>${escapeHtml(cluster.zip_code)}</strong>${placeLabel}<br/>
                    <span>${cluster.customer_count} customer${cluster.customer_count === 1 ? "" : "s"}</span>
                </div>`,
                { direction: "top", offset: [0, -14] }
            )

            marker.on("click", () => {
                setSelectedZip(cluster.zip_code)
            })

            clusterGroup.addLayer(marker)
            markersByZipRef.current.set(cluster.zip_code, { marker, cluster })
        }

        map.addLayer(clusterGroup as unknown as L.Layer)
        clusterGroupRef.current = clusterGroup

        // Fit map to all clusters
        if (clusters.length === 1) {
            map.setView([clusters[0].latitude, clusters[0].longitude], 11)
        } else {
            const bounds = L.latLngBounds(
                clusters.map((c) => [c.latitude, c.longitude] as [number, number])
            )
            map.fitBounds(bounds, { padding: [48, 48], maxZoom: 12 })
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clusters])

    // Update marker highlight icon when selectedZip changes
    React.useEffect(() => {
        markersByZipRef.current.forEach(({ marker, cluster }, zipCode) => {
            marker.setIcon(createZipPinIcon(cluster.customer_count, zipCode === selectedZip))
        })
    }, [selectedZip])

    const handleSelectFromList = (cluster: CustomerZipCluster) => {
        setSelectedZip(cluster.zip_code)
        const map = mapRef.current
        if (map) {
            map.flyTo([cluster.latitude, cluster.longitude], Math.max(map.getZoom(), 11), {
                duration: 0.6,
            })
        }
    }

    return (
        <div className="space-y-4">
            {/* Summary Stats Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant="secondary" className="gap-1.5 py-1 px-2.5 font-medium">
                        <MapPin className="h-3.5 w-3.5 text-emerald-600" />
                        {data?.mapped_customers ?? 0} mapped
                    </Badge>
                    <Badge variant="outline" className="gap-1.5 py-1 px-2.5 font-medium">
                        {data?.total_zip_codes ?? 0} ZIP code{(data?.total_zip_codes ?? 0) === 1 ? "" : "s"}
                    </Badge>
                    {(data?.unmapped_customers ?? 0) > 0 && (
                        <Badge variant="outline" className="gap-1.5 py-1 px-2.5 text-muted-foreground">
                            <AlertCircle className="h-3.5 w-3.5" />
                            {data?.unmapped_customers} without valid ZIP
                        </Badge>
                    )}
                </div>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                        setSelectedZip(null)
                        fitAllClusters()
                    }}
                    disabled={clusters.length === 0}
                >
                    <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                    Reset view
                </Button>
            </div>

            {error && (
                <Card className="border-destructive/40 bg-destructive/5">
                    <CardContent className="py-3 text-sm text-destructive">
                        {error}
                    </CardContent>
                </Card>
            )}

            {/* Split Layout: Map + ZIP / Customer Drawer */}
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-4">
                <Card className="relative overflow-hidden p-0">
                    <div
                        ref={mapContainerRef}
                        className="h-[520px] lg:h-[620px] w-full z-0"
                    />

                    {/* Loading Overlay */}
                    {isLoading && (
                        <div className="absolute inset-0 z-[500] flex items-center justify-center bg-background/70 backdrop-blur-[1px]">
                            <div className="flex items-center gap-2 rounded-lg border bg-card px-4 py-2.5 text-sm shadow-md">
                                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                                Loading customer ZIP clusters...
                            </div>
                        </div>
                    )}

                    {/* Empty Overlay */}
                    {!isLoading && clusters.length === 0 && !error && (
                        <div className="absolute inset-0 z-[450] flex items-center justify-center bg-background/60 backdrop-blur-[1px] pointer-events-none">
                            <div className="rounded-lg border bg-card p-6 text-center shadow-md max-w-sm">
                                <MapPin className="mx-auto h-8 w-8 text-muted-foreground mb-2" />
                                <p className="font-medium text-sm">No mappable ZIP codes found</p>
                                <p className="text-xs text-muted-foreground mt-1">
                                    Customers need a valid 5-digit US ZIP code to appear on the map.
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Density Legend */}
                    <div className="absolute bottom-3 left-3 z-[400] rounded-lg border bg-card/95 backdrop-blur-sm px-3 py-2 text-xs shadow-sm">
                        <p className="font-medium text-foreground mb-1.5">Customers per cluster</p>
                        <div className="flex items-center gap-3 text-muted-foreground">
                            <span className="flex items-center gap-1">
                                <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-600" />
                                1–4
                            </span>
                            <span className="flex items-center gap-1">
                                <span className="inline-block h-2.5 w-2.5 rounded-full bg-blue-600" />
                                5–19
                            </span>
                            <span className="flex items-center gap-1">
                                <span className="inline-block h-2.5 w-2.5 rounded-full bg-orange-600" />
                                20–49
                            </span>
                            <span className="flex items-center gap-1">
                                <span className="inline-block h-2.5 w-2.5 rounded-full bg-red-600" />
                                50+
                            </span>
                        </div>
                    </div>
                </Card>

                {/* Right Side Panel */}
                <Card className="flex flex-col h-[520px] lg:h-[620px] overflow-hidden">
                    {selectedCluster ? (
                        <>
                            <div className="border-b p-4 space-y-2.5">
                                <button
                                    type="button"
                                    onClick={() => setSelectedZip(null)}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
                                >
                                    <ChevronLeft className="h-3.5 w-3.5" />
                                    All ZIP codes ({clusters.length})
                                </button>
                                <div className="flex items-start justify-between gap-2">
                                    <div>
                                        <h3 className="text-base font-semibold tracking-tight flex items-center gap-1.5">
                                            <MapPin className="h-4 w-4 text-primary shrink-0" />
                                            ZIP {selectedCluster.zip_code}
                                        </h3>
                                        {selectedCluster.place && (
                                            <p className="text-xs text-muted-foreground mt-0.5">
                                                {selectedCluster.place}
                                            </p>
                                        )}
                                    </div>
                                    <Badge variant="secondary" className="shrink-0">
                                        {selectedCluster.customer_count} customer{selectedCluster.customer_count === 1 ? "" : "s"}
                                    </Badge>
                                </div>
                                <div className="flex items-center justify-between pt-1">
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
                                        <DollarSign className="h-3.5 w-3.5" />
                                        {Number(selectedCluster.total_lifetime_value || 0).toLocaleString()} total LTV
                                    </span>
                                    {onFilterByZip && (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="h-7 text-xs px-2.5"
                                            onClick={() => onFilterByZip(selectedCluster.zip_code)}
                                        >
                                            <Filter className="mr-1 h-3 w-3" />
                                            View in table
                                        </Button>
                                    )}
                                </div>
                            </div>

                            <div className="flex-1 overflow-y-auto divide-y">
                                {selectedCluster.customers.map((customer) => (
                                    <Link
                                        key={customer.id}
                                        href={`/customers/${customer.id}`}
                                        className="flex items-start gap-3 p-3.5 hover:bg-muted/40 transition-colors"
                                    >
                                        <UserAvatar
                                            firstName={customer.first_name}
                                            lastName={customer.last_name ?? undefined}
                                            size="sm"
                                        />
                                        <div className="min-w-0 flex-1 space-y-0.5">
                                            <div className="flex items-center justify-between gap-2">
                                                <p className="font-medium text-sm truncate">
                                                    {getCustomerFullName(customer)}
                                                </p>
                                                <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                            </div>
                                            {customer.phone && (
                                                <p className="text-xs text-muted-foreground flex items-center gap-1 truncate">
                                                    <Phone className="h-3 w-3 shrink-0" />
                                                    {customer.phone}
                                                </p>
                                            )}
                                            {customer.email && (
                                                <p className="text-xs text-muted-foreground flex items-center gap-1 truncate">
                                                    <Mail className="h-3 w-3 shrink-0" />
                                                    {customer.email}
                                                </p>
                                            )}
                                            {Number(customer.lifetime_value || 0) > 0 && (
                                                <p className="text-xs font-medium text-emerald-600 flex items-center gap-0.5 pt-0.5">
                                                    <DollarSign className="h-3 w-3" />
                                                    {Number(customer.lifetime_value).toLocaleString()}
                                                </p>
                                            )}
                                        </div>
                                    </Link>
                                ))}
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="border-b p-4">
                                <h3 className="text-sm font-semibold flex items-center gap-1.5">
                                    <Users className="h-4 w-4 text-primary" />
                                    Customers by ZIP Code
                                </h3>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                    Click a ZIP code or map cluster to inspect customers
                                </p>
                            </div>
                            <div className="flex-1 overflow-y-auto divide-y">
                                {isLoading ? (
                                    <div className="flex items-center justify-center py-12 text-sm text-muted-foreground gap-2">
                                        <Loader2 className="h-4 w-4 animate-spin" />
                                        Loading...
                                    </div>
                                ) : clusters.length === 0 ? (
                                    <div className="p-6 text-center text-xs text-muted-foreground">
                                        No ZIP clusters to display.
                                    </div>
                                ) : (
                                    clusters.map((cluster) => {
                                        const { bg } = getDensityStyle(cluster.customer_count)
                                        return (
                                            <button
                                                key={cluster.zip_code}
                                                type="button"
                                                onClick={() => handleSelectFromList(cluster)}
                                                className="w-full text-left flex items-center justify-between gap-3 px-4 py-3 hover:bg-muted/40 transition-colors"
                                            >
                                                <div className="min-w-0 flex items-center gap-2.5">
                                                    <span
                                                        className="h-2.5 w-2.5 rounded-full shrink-0"
                                                        style={{ backgroundColor: bg }}
                                                    />
                                                    <div className="min-w-0">
                                                        <p className="font-medium text-sm tabular-nums">
                                                            {cluster.zip_code}
                                                        </p>
                                                        <p className="text-xs text-muted-foreground truncate">
                                                            {cluster.place || "United States"}
                                                        </p>
                                                    </div>
                                                </div>
                                                <div className="text-right shrink-0">
                                                    <Badge variant="secondary" className="tabular-nums">
                                                        {cluster.customer_count}
                                                    </Badge>
                                                    {Number(cluster.total_lifetime_value || 0) > 0 && (
                                                        <p className="text-[11px] text-emerald-600 font-medium mt-0.5 tabular-nums">
                                                            ${Number(cluster.total_lifetime_value).toLocaleString()}
                                                        </p>
                                                    )}
                                                </div>
                                            </button>
                                        )
                                    })
                                )}
                            </div>
                        </>
                    )}
                </Card>
            </div>
        </div>
    )
}

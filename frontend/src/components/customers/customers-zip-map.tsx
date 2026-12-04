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
    Loader2,
    Filter,
    AlertCircle,
    Flame,
    Car,
    Layers,
    Crosshair,
    Globe,
    Search,
    X,
    ArrowUpDown,
    Store,
    Check,
    ChevronDown,
    Eye,
    Route,
} from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { UserAvatar } from "@/components/ui/avatar"
import { LeadQuickViewModal } from "@/components/sms/lead-quick-view-modal"
import {
    CustomerMapItem,
    CustomerMapResponse,
    CustomerZipCluster,
    PartnerStoreMapPin,
    getCustomerFullName,
} from "@/services/customer-service"

interface ZipMarkerOptions extends L.MarkerOptions {
    customerCount: number
    soldCount?: number
    zipCode: string
    totalLtv: number
}

type LayerMode = "hybrid" | "heat_sold" | "heatmap" | "cars"
type BasemapStyle = "clean" | "streets" | "satellite"
type SortBy = "customers" | "ltv" | "zip"

const US_CENTER: [number, number] = [39.8283, -98.5795]
const US_ZOOM = 4

/* -------------------------------------------------------------------------- */
/*  Smooth Canvas Heatmap Layer (zero external plugin issues, SSR-safe)       */
/* -------------------------------------------------------------------------- */

interface HeatPoint {
    lat: number
    lng: number
    weight: number
}

function buildHeatmapGradientLut(): Uint8ClampedArray {
    const canvas = document.createElement("canvas")
    canvas.width = 1
    canvas.height = 256
    const ctx = canvas.getContext("2d")
    if (!ctx) return new Uint8ClampedArray(256 * 4)

    const grad = ctx.createLinearGradient(0, 0, 0, 256)
    grad.addColorStop(0.0, "rgba(16, 185, 129, 0)")
    grad.addColorStop(0.18, "rgba(16, 185, 129, 0.55)") // emerald
    grad.addColorStop(0.4, "rgba(59, 130, 246, 0.72)")  // blue
    grad.addColorStop(0.62, "rgba(245, 158, 11, 0.85)") // amber
    grad.addColorStop(0.82, "rgba(249, 115, 22, 0.92)") // orange
    grad.addColorStop(1.0, "rgba(220, 38, 38, 0.98)")   // red

    ctx.fillStyle = grad
    ctx.fillRect(0, 0, 1, 256)
    return ctx.getImageData(0, 0, 1, 256).data
}

class CustomerHeatmapLayer extends L.Layer {
    private canvas: HTMLCanvasElement | null = null
    private points: HeatPoint[] = []
    private gradientLut: Uint8ClampedArray | null = null
    private maxWeight = 1

    constructor(points: HeatPoint[]) {
        super()
        this.setPoints(points)
    }

    setPoints(points: HeatPoint[]) {
        this.points = points
        this.maxWeight = Math.max(1, ...points.map((p) => p.weight))
        this.redraw()
    }

    onAdd(map: L.Map): this {
        this._map = map
        if (!this.gradientLut) {
            this.gradientLut = buildHeatmapGradientLut()
        }
        const canvas = L.DomUtil.create("canvas", "leaflet-customer-heatmap-layer") as HTMLCanvasElement
        canvas.style.position = "absolute"
        canvas.style.pointerEvents = "none"
        canvas.style.zIndex = "250"
        this.canvas = canvas

        const pane = map.getPanes().overlayPane
        pane.appendChild(canvas)

        map.on("moveend zoomend resize viewreset", this.redraw, this)
        this.redraw()
        return this
    }

    onRemove(map: L.Map): this {
        map.off("moveend zoomend resize viewreset", this.redraw, this)
        if (this.canvas && this.canvas.parentNode) {
            this.canvas.parentNode.removeChild(this.canvas)
        }
        this.canvas = null
        return this
    }

    redraw = () => {
        const map = this._map
        const canvas = this.canvas
        if (!map || !canvas) return

        const size = map.getSize()
        if (size.x <= 0 || size.y <= 0) return

        const topLeft = map.containerPointToLayerPoint([0, 0])
        L.DomUtil.setPosition(canvas, topLeft)

        if (canvas.width !== size.x || canvas.height !== size.y) {
            canvas.width = size.x
            canvas.height = size.y
        }

        const ctx = canvas.getContext("2d", { willReadFrequently: true })
        if (!ctx) return
        ctx.clearRect(0, 0, size.x, size.y)

        if (this.points.length === 0) return

        const zoom = map.getZoom()
        const radius =
            zoom <= 5 ? 24 : zoom <= 7 ? 32 : zoom <= 9 ? 42 : zoom <= 11 ? 52 : 62

        // Pass 1: draw radial intensity stamps onto alpha channel
        for (const pt of this.points) {
            const p = map.latLngToContainerPoint([pt.lat, pt.lng])
            if (
                p.x < -radius ||
                p.y < -radius ||
                p.x > size.x + radius ||
                p.y > size.y + radius
            ) {
                continue
            }
            const normalized = Math.pow(pt.weight / this.maxWeight, 0.55)
            const intensity = Math.min(1, Math.max(0.22, normalized))
            const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius)
            grad.addColorStop(0, `rgba(0,0,0,${intensity})`)
            grad.addColorStop(0.55, `rgba(0,0,0,${intensity * 0.45})`)
            grad.addColorStop(1, "rgba(0,0,0,0)")
            ctx.fillStyle = grad
            ctx.beginPath()
            ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
            ctx.fill()
        }

        // Pass 2: colorize alpha values via gradient LUT
        const img = ctx.getImageData(0, 0, size.x, size.y)
        const data = img.data
        const lut = this.gradientLut
        if (!lut) return

        for (let i = 0; i < data.length; i += 4) {
            const alpha = data[i + 3]
            if (alpha > 4) {
                const lutIdx = alpha * 4
                data[i] = lut[lutIdx]
                data[i + 1] = lut[lutIdx + 1]
                data[i + 2] = lut[lutIdx + 2]
                data[i + 3] = Math.min(220, Math.round((lut[lutIdx + 3] * alpha) / 255 * 1.15))
            }
        }
        ctx.putImageData(img, 0, 0)
    }
}

/* -------------------------------------------------------------------------- */
/*  Density Styling & Car Emoji Markers                                       */
/* -------------------------------------------------------------------------- */

function getDensityStyle(count: number): {
    bg: string
    bgGradient: string
    ring: string
    label: string
    tier: "low" | "mid" | "high" | "hot"
} {
    if (count >= 50) {
        return {
            bg: "#dc2626",
            bgGradient: "linear-gradient(135deg, #ef4444 0%, #b91c1c 100%)",
            ring: "rgba(239, 68, 68, 0.35)",
            label: "Hotspot",
            tier: "hot",
        }
    }
    if (count >= 20) {
        return {
            bg: "#ea580c",
            bgGradient: "linear-gradient(135deg, #f97316 0%, #c2410c 100%)",
            ring: "rgba(249, 115, 22, 0.35)",
            label: "High",
            tier: "high",
        }
    }
    if (count >= 5) {
        return {
            bg: "#2563eb",
            bgGradient: "linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%)",
            ring: "rgba(59, 130, 246, 0.32)",
            label: "Active",
            tier: "mid",
        }
    }
    return {
        bg: "#059669",
        bgGradient: "linear-gradient(135deg, #10b981 0%, #047857 100%)",
        ring: "rgba(16, 185, 129, 0.32)",
        label: "Emerging",
        tier: "low",
    }
}

function createCarPinIcon(count: number, isSelected: boolean): L.DivIcon {
    const { bgGradient, ring } = getDensityStyle(count)
    const border = isSelected ? "2.5px solid #ffffff" : "2px solid rgba(255,255,255,0.92)"
    const shadow = isSelected
        ? `0 0 0 7px ${ring}, 0 8px 20px rgba(0,0,0,0.4)`
        : `0 0 0 3px ${ring}, 0 3px 10px rgba(0,0,0,0.28)`
    const scale = isSelected ? "transform:scale(1.12);" : ""

    return L.divIcon({
        className: "customer-car-pin-icon",
        html: `<div style="
            display:inline-flex;
            align-items:center;
            gap:4px;
            padding:4px 9px 4px 7px;
            border-radius:9999px;
            background:${bgGradient};
            color:#ffffff;
            border:${border};
            box-shadow:${shadow};
            font-weight:700;
            font-size:12px;
            line-height:1;
            white-space:nowrap;
            font-variant-numeric:tabular-nums;
            transition:transform 150ms ease, box-shadow 150ms ease;
            ${scale}
        ">
            <span style="font-size:14px;line-height:1;filter:drop-shadow(0 1px 1px rgba(0,0,0,0.25));">🚗</span>
            <span>${count}</span>
        </div>`,
        iconSize: [52, 28],
        iconAnchor: [26, 14],
    })
}

function createCarClusterIcon(cluster: MarkerCluster): L.DivIcon {
    const childMarkers = cluster.getAllChildMarkers()
    const totalCustomers = childMarkers.reduce((sum, marker) => {
        const opts = marker.options as ZipMarkerOptions
        return sum + (opts.customerCount || 1)
    }, 0)
    const zipCount = childMarkers.length
    const { bgGradient, ring } = getDensityStyle(totalCustomers)
    const size = totalCustomers >= 50 ? 58 : totalCustomers >= 20 ? 54 : 48

    return L.divIcon({
        className: "customer-car-cluster-icon",
        html: `<div title="🚗 ${totalCustomers} customers across ${zipCount} ZIP codes" style="
            width:${size}px;
            height:${size}px;
            border-radius:9999px;
            background:${bgGradient};
            color:#ffffff;
            border:2.5px solid rgba(255,255,255,0.95);
            box-shadow:0 0 0 6px ${ring}, 0 6px 16px rgba(0,0,0,0.34);
            display:flex;
            flex-direction:column;
            align-items:center;
            justify-content:center;
            line-height:1.05;
            font-variant-numeric:tabular-nums;
        ">
            <span style="font-size:14px;line-height:1;">🚗</span>
            <span style="font-weight:800;font-size:${size >= 54 ? 13 : 12}px;margin-top:1px;">${totalCustomers}</span>
            <span style="font-size:8.5px;opacity:0.9;font-weight:600;">${zipCount} ZIP${zipCount === 1 ? "" : "s"}</span>
        </div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
    })
}

function createSoldCarPinIcon(soldCount: number, isSelected: boolean): L.DivIcon {
    const border = isSelected ? "2.5px solid #fef08a" : "2px solid #ffffff"
    const shadow = isSelected
        ? "0 0 0 7px rgba(16, 185, 129, 0.45), 0 8px 20px rgba(0,0,0,0.4)"
        : "0 0 0 3px rgba(16, 185, 129, 0.35), 0 3px 10px rgba(0,0,0,0.3)"
    const scale = isSelected ? "transform:scale(1.12);" : ""

    return L.divIcon({
        className: "customer-sold-car-pin-icon",
        html: `<div style="
            display:inline-flex;
            align-items:center;
            gap:4px;
            padding:4px 9px 4px 7px;
            border-radius:9999px;
            background:linear-gradient(135deg, #10b981 0%, #047857 100%);
            color:#ffffff;
            border:${border};
            box-shadow:${shadow};
            font-weight:800;
            font-size:12px;
            line-height:1;
            white-space:nowrap;
            font-variant-numeric:tabular-nums;
            transition:transform 150ms ease, box-shadow 150ms ease;
            ${scale}
        ">
            <span style="font-size:14px;line-height:1;">🚗</span>
            <span>${soldCount}</span>
            <span style="font-size:9px;text-transform:uppercase;letter-spacing:0.03em;opacity:0.95;background:rgba(0,0,0,0.2);padding:1px 4px;border-radius:9999px;">Sold</span>
        </div>`,
        iconSize: [78, 28],
        iconAnchor: [39, 14],
    })
}

function createSoldCarClusterIcon(cluster: MarkerCluster): L.DivIcon {
    const childMarkers = cluster.getAllChildMarkers()
    const totalSold = childMarkers.reduce((sum, marker) => {
        const opts = marker.options as ZipMarkerOptions
        return sum + (opts.soldCount ?? opts.customerCount ?? 1)
    }, 0)
    const zipCount = childMarkers.length
    const size = totalSold >= 20 ? 58 : totalSold >= 5 ? 52 : 48

    return L.divIcon({
        className: "customer-sold-car-cluster-icon",
        html: `<div title="🚗 ${totalSold} sold cars across ${zipCount} ZIP codes" style="
            width:${size}px;
            height:${size}px;
            border-radius:9999px;
            background:linear-gradient(135deg, #10b981 0%, #047857 100%);
            color:#ffffff;
            border:2.5px solid #ffffff;
            box-shadow:0 0 0 6px rgba(16, 185, 129, 0.35), 0 6px 16px rgba(0,0,0,0.34);
            display:flex;
            flex-direction:column;
            align-items:center;
            justify-content:center;
            line-height:1.05;
            font-variant-numeric:tabular-nums;
        ">
            <span style="font-size:13px;line-height:1;">🚗</span>
            <span style="font-weight:800;font-size:${size >= 54 ? 13 : 12}px;margin-top:1px;">${totalSold}</span>
            <span style="font-size:8px;opacity:0.95;font-weight:700;text-transform:uppercase;">Sold</span>
        </div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
    })
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
}

function createStorePinIcon(storeName: string, isActive = true): L.DivIcon {
    const safeName = escapeHtml(storeName)
    const bgStyle = isActive
        ? "linear-gradient(135deg, #1e1b4b 0%, #312e81 100%)"
        : "linear-gradient(135deg, #475569 0%, #64748b 100%)"
    const borderColor = isActive ? "#facc15" : "#cbd5e1"
    const opacityStyle = isActive ? "1" : "0.68"
    return L.divIcon({
        className: "partner-store-map-pin-icon",
        html: `<div style="
            position:relative;
            display:inline-flex;
            flex-direction:column;
            align-items:center;
            transform:translate(-50%, -100%);
            opacity:${opacityStyle};
            ${isActive ? "" : "filter:grayscale(0.85);"}
        ">
            <div style="
                display:inline-flex;
                align-items:center;
                gap:5px;
                padding:5px 10px 5px 8px;
                border-radius:10px;
                background:${bgStyle};
                color:#ffffff;
                border:2px solid ${borderColor};
                box-shadow:0 4px 14px rgba(15, 23, 42, 0.45);
                font-weight:700;
                font-size:11.5px;
                line-height:1.1;
                white-space:nowrap;
            ">
                <span style="font-size:13px;line-height:1;">🏬</span>
                <span>${safeName}</span>
            </div>
            <div style="
                width:0;
                height:0;
                border-left:6px solid transparent;
                border-right:6px solid transparent;
                border-top:8px solid ${borderColor};
                margin-top:-1px;
                filter:drop-shadow(0 2px 2px rgba(0,0,0,0.35));
            "></div>
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
    })
}

function buildStoreMapsUrl(store: PartnerStoreMapPin): string {
    const custom = (store.google_place_url || "").trim()
    if (custom) return custom
    const addr = [store.name, store.address, store.city, store.state, store.postal_code]
        .filter(Boolean)
        .join(", ")
    const q = encodeURIComponent(addr).replace(/%20/g, "+").replace(/%2C/g, ",")
    return `https://www.google.com/maps/search/?api=1&query=${q}`
}

function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180
    const R = 3958.7613
    const dLat = toRad(lat2 - lat1)
    const dLng = toRad(lng2 - lng1)
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
    return R * c
}

function formatMiles(miles: number): string {
    if (miles < 0.1) return "< 0.1 mi"
    if (miles < 10) return `${miles.toFixed(1)} mi`
    return `${miles.toFixed(1)} mi`
}

function createFocusedCustomerPinIcon(name: string, zipCode: string, isConverted: boolean): L.DivIcon {
    const safeName = escapeHtml(name)
    const safeZip = escapeHtml(zipCode)
    const accent = isConverted ? "#059669" : "#2563eb"
    const bg = isConverted
        ? "linear-gradient(135deg, #065f46 0%, #059669 100%)"
        : "linear-gradient(135deg, #1d4ed8 0%, #2563eb 100%)"
    return L.divIcon({
        className: "focused-customer-pin-icon",
        html: `<div style="
            position:relative;
            display:inline-flex;
            flex-direction:column;
            align-items:center;
            transform:translate(-50%, -100%);
        ">
            <div style="
                display:inline-flex;
                align-items:center;
                gap:6px;
                padding:5px 10px 5px 8px;
                border-radius:10px;
                background:${bg};
                color:#ffffff;
                border:2px solid #ffffff;
                box-shadow:0 4px 16px rgba(15, 23, 42, 0.42);
                font-weight:700;
                font-size:12px;
                line-height:1.15;
                white-space:nowrap;
            ">
                <span style="font-size:14px;line-height:1;">🚗</span>
                <span>${safeName}</span>
                <span style="font-weight:500;font-size:10.5px;opacity:0.88;">(${safeZip})</span>
            </div>
            <div style="
                width:0;
                height:0;
                border-left:6px solid transparent;
                border-right:6px solid transparent;
                border-top:8px solid ${accent};
                margin-top:-1px;
                filter:drop-shadow(0 2px 2px rgba(0,0,0,0.3));
            "></div>
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
    })
}

function createDistanceBadgeIcon(label: string, isConverted: boolean): L.DivIcon {
    const safe = escapeHtml(label)
    const border = isConverted ? "#059669" : "#4f46e5"
    const text = isConverted ? "#065f46" : "#3730a3"
    return L.divIcon({
        className: "customer-store-distance-badge",
        html: `<div style="
            transform:translate(-50%, -50%);
            display:inline-flex;
            align-items:center;
            gap:4px;
            padding:4px 9px;
            border-radius:9999px;
            background:#ffffff;
            color:${text};
            border:2px solid ${border};
            box-shadow:0 3px 12px rgba(15, 23, 42, 0.25);
            font-weight:800;
            font-size:11.5px;
            line-height:1;
            white-space:nowrap;
        ">
            <span>📏</span>
            <span>${safe}</span>
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
    })
}

/**
 * Compute bounds around the core 85% of mapped customers (weighted by count)
 * so 1-2 distant outlier ZIPs don't zoom the map out to the entire country.
 */
function computeCoreBounds(clusters: CustomerZipCluster[]): {
    coreBounds: L.LatLngBounds | null
    allBounds: L.LatLngBounds | null
    hasOutliers: boolean
} {
    if (clusters.length === 0) {
        return { coreBounds: null, allBounds: null, hasOutliers: false }
    }

    const allBounds = L.latLngBounds(
        clusters.map((c) => [c.latitude, c.longitude] as [number, number])
    )

    if (clusters.length <= 2) {
        return { coreBounds: allBounds, allBounds, hasOutliers: false }
    }

    // Weighted median lat & lng
    const totalWeight = clusters.reduce((s, c) => s + c.customer_count, 0)
    const weightedMedian = (vals: { v: number; w: number }[]) => {
        const sorted = [...vals].sort((a, b) => a.v - b.v)
        let acc = 0
        for (const item of sorted) {
            acc += item.w
            if (acc >= totalWeight / 2) return item.v
        }
        return sorted[sorted.length - 1].v
    }

    const medLat = weightedMedian(clusters.map((c) => ({ v: c.latitude, w: c.customer_count })))
    const medLng = weightedMedian(clusters.map((c) => ({ v: c.longitude, w: c.customer_count })))

    // Sort by squared distance from weighted median and keep closest 85% of customers
    const byDist = [...clusters].sort((a, b) => {
        const da = (a.latitude - medLat) ** 2 + (a.longitude - medLng) ** 2
        const db = (b.latitude - medLat) ** 2 + (b.longitude - medLng) ** 2
        return da - db
    })

    const targetWeight = totalWeight * 0.85
    const core: CustomerZipCluster[] = []
    let acc = 0
    for (const c of byDist) {
        core.push(c)
        acc += c.customer_count
        if (acc >= targetWeight) break
    }

    const coreBounds = L.latLngBounds(
        core.map((c) => [c.latitude, c.longitude] as [number, number])
    )

    const allSpan =
        Math.abs(allBounds.getNorth() - allBounds.getSouth()) +
        Math.abs(allBounds.getEast() - allBounds.getWest())
    const coreSpan =
        Math.abs(coreBounds.getNorth() - coreBounds.getSouth()) +
        Math.abs(coreBounds.getEast() - coreBounds.getWest())

    const hasOutliers = core.length < clusters.length && allSpan > Math.max(coreSpan * 1.8, 2.5)
    return { coreBounds, allBounds, hasOutliers }
}

/* -------------------------------------------------------------------------- */
/*  Component                                                                 */
/* -------------------------------------------------------------------------- */

interface CustomersZipMapProps {
    data: CustomerMapResponse | null
    isLoading: boolean
    error?: string | null
    onFilterByZip?: (zipCode: string) => void
    focusZipRequest?: { zip: string; seq: number } | null
    selectedStoreIds?: string[] | null
    onSelectedStoreIdsChange?: (ids: string[] | null) => void
    filtersSlot?: React.ReactNode
    defaultLayerMode?: LayerMode
    hideControls?: boolean
}

export function CustomersZipMap({
    data,
    isLoading,
    error,
    onFilterByZip,
    focusZipRequest,
    selectedStoreIds,
    onSelectedStoreIdsChange,
    filtersSlot,
    defaultLayerMode = "hybrid",
    hideControls = false,
}: CustomersZipMapProps) {
    const { resolvedTheme } = useTheme()
    const mapContainerRef = React.useRef<HTMLDivElement | null>(null)
    const mapRef = React.useRef<L.Map | null>(null)
    const tileLayerRef = React.useRef<L.TileLayer | null>(null)
    const heatmapLayerRef = React.useRef<CustomerHeatmapLayer | null>(null)
    const clusterGroupRef = React.useRef<MarkerClusterGroup | null>(null)
    const hitLayerRef = React.useRef<L.LayerGroup | null>(null)
    const storeLayerRef = React.useRef<L.LayerGroup | null>(null)
    const focusLayerRef = React.useRef<L.LayerGroup | null>(null)
    const markersByZipRef = React.useRef<Map<string, { marker: L.Marker; cluster: CustomerZipCluster }>>(new Map())

    const [selectedZip, setSelectedZip] = React.useState<string | null>(null)
    const [focusedCustomer, setFocusedCustomer] = React.useState<{
        customer: CustomerMapItem
        cluster: CustomerZipCluster
    } | null>(null)
    const [customersMenuOpen, setCustomersMenuOpen] = React.useState(false)
    const [quickViewLeadId, setQuickViewLeadId] = React.useState<string | null>(null)
    const [layerMode, setLayerMode] = React.useState<LayerMode>(defaultLayerMode)
    const [unfilteredPinMode, setUnfilteredPinMode] = React.useState<"active" | "all" | "none">("active")
    const [storesMenuOpen, setStoresMenuOpen] = React.useState(false)
    const [basemapStyle, setBasemapStyle] = React.useState<BasemapStyle>("clean")
    const [zipSearch, setZipSearch] = React.useState("")
    const [sortBy, setSortBy] = React.useState<SortBy>("customers")
    const [focusedView, setFocusedView] = React.useState<"core" | "all">("core")

    const clusters = React.useMemo(() => data?.clusters ?? [], [data])
    const stores = React.useMemo(() => data?.stores ?? [], [data])

    // Sync store pins with partner store filter:
    // - When partner store filter is active (`selectedStoreIds`), only those stores are checked & pinned
    // - When unfiltered (`null`), show active stores by default (or all/none if user clicked All/None)
    const activeStoreIds = React.useMemo(() => {
        if (selectedStoreIds && selectedStoreIds.length > 0) {
            return new Set(selectedStoreIds)
        }
        if (unfilteredPinMode === "none") return new Set<string>()
        if (unfilteredPinMode === "all") return new Set(stores.map((s) => s.id))
        return new Set(stores.filter((s) => s.is_active !== false).map((s) => s.id))
    }, [selectedStoreIds, unfilteredPinMode, stores])

    const toggleStorePin = (storeId: string) => {
        const next = new Set(activeStoreIds)
        if (next.has(storeId)) next.delete(storeId)
        else next.add(storeId)

        if (next.size === 0) {
            setUnfilteredPinMode("none")
            onSelectedStoreIdsChange?.(null)
        } else if (next.size === stores.length) {
            setUnfilteredPinMode("all")
            onSelectedStoreIdsChange?.(null)
        } else {
            onSelectedStoreIdsChange?.(Array.from(next))
        }
    }

    const selectAllStores = () => {
        setUnfilteredPinMode("all")
        onSelectedStoreIdsChange?.(null)
    }
    const clearAllStores = () => {
        setUnfilteredPinMode("none")
        onSelectedStoreIdsChange?.(null)
    }

    const totalSoldCars = React.useMemo(
        () =>
            clusters.reduce(
                (sum, c) => sum + c.customers.filter((cu) => Boolean(cu.is_converted)).length,
                0
            ),
        [clusters]
    )

    const { coreBounds, allBounds, hasOutliers } = React.useMemo(
        () => computeCoreBounds(clusters),
        [clusters]
    )

    const maxClusterCount = React.useMemo(
        () => Math.max(1, ...clusters.map((c) => c.customer_count)),
        [clusters]
    )

    const filteredSidebarClusters = React.useMemo(() => {
        const q = zipSearch.trim().toLowerCase()
        const list = q
            ? clusters.filter(
                  (c) =>
                      c.zip_code.toLowerCase().includes(q) ||
                      (c.place || "").toLowerCase().includes(q)
              )
            : clusters

        return [...list].sort((a, b) => {
            if (sortBy === "ltv") {
                return Number(b.total_lifetime_value || 0) - Number(a.total_lifetime_value || 0)
            }
            if (sortBy === "zip") {
                return a.zip_code.localeCompare(b.zip_code)
            }
            return b.customer_count - a.customer_count
        })
    }, [clusters, zipSearch, sortBy])

    const selectedCluster = React.useMemo(
        () => clusters.find((c) => c.zip_code === selectedZip) ?? null,
        [clusters, selectedZip]
    )

    const focusedStore = React.useMemo(() => {
        if (!focusedCustomer) return null
        const c = focusedCustomer.customer
        if (c.dealership_store_id) {
            const byId = stores.find((s) => s.id === c.dealership_store_id)
            if (byId) return byId
        }
        if (c.dealership_store_name) {
            const target = c.dealership_store_name.trim().toLowerCase()
            const byName = stores.find((s) => s.name.trim().toLowerCase() === target)
            if (byName) return byName
        }
        return null
    }, [focusedCustomer, stores])

    const focusedDistanceMiles = React.useMemo(() => {
        if (!focusedCustomer || !focusedStore) return null
        return haversineMiles(
            focusedCustomer.cluster.latitude,
            focusedCustomer.cluster.longitude,
            focusedStore.latitude,
            focusedStore.longitude
        )
    }, [focusedCustomer, focusedStore])

    // Clear selection if selected ZIP is no longer in filtered clusters
    React.useEffect(() => {
        if (selectedZip && !clusters.some((c) => c.zip_code === selectedZip)) {
            setSelectedZip(null)
        }
        if (focusedCustomer) {
            const stillThere = clusters.some(
                (cl) =>
                    cl.zip_code === focusedCustomer.cluster.zip_code &&
                    cl.customers.some((cu) => cu.id === focusedCustomer.customer.id)
            )
            if (!stillThere) {
                setFocusedCustomer(null)
            }
        }
    }, [clusters, selectedZip, focusedCustomer])

    // Initialize Leaflet map once
    React.useEffect(() => {
        if (!mapContainerRef.current || mapRef.current) return

        const map = L.map(mapContainerRef.current, {
            center: US_CENTER,
            zoom: US_ZOOM,
            minZoom: 3,
            maxZoom: 18,
            zoomControl: false,
        })

        if (!hideControls) {
            L.control.zoom({ position: "bottomright" }).addTo(map)
        }
        mapRef.current = map

        return () => {
            map.remove()
            mapRef.current = null
            tileLayerRef.current = null
            heatmapLayerRef.current = null
            clusterGroupRef.current = null
            hitLayerRef.current = null
            storeLayerRef.current = null
            focusLayerRef.current = null
            markersByZipRef.current.clear()
        }
    }, [])

    // Keep Leaflet sized cleanly on container/window resize
    React.useEffect(() => {
        const container = mapContainerRef.current
        if (!container || typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(() => {
            mapRef.current?.invalidateSize()
        })
        observer.observe(container)
        return () => observer.disconnect()
    }, [])

    // 100% free, no-API-key basemap tiles (OpenStreetMap + Esri World Imagery)
    React.useEffect(() => {
        const map = mapRef.current
        if (!map) return

        if (tileLayerRef.current) {
            map.removeLayer(tileLayerRef.current)
            tileLayerRef.current = null
        }

        const isDark = resolvedTheme === "dark"
        let url: string
        let attribution: string

        if (basemapStyle === "satellite") {
            url = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            attribution = "Tiles &copy; Esri"
        } else {
            url = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution =
                '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }

        tileLayerRef.current = L.tileLayer(url, {
            attribution,
            maxZoom: 19,
            crossOrigin: "anonymous",
        }).addTo(map)

        const tilePane = map.getPane("tilePane")
        if (tilePane) {
            if (basemapStyle === "satellite") {
                tilePane.style.filter = isDark ? "brightness(0.88) contrast(1.06)" : ""
            } else if (basemapStyle === "clean") {
                tilePane.style.filter = isDark
                    ? "invert(100%) hue-rotate(180deg) saturate(0.55) brightness(0.92) contrast(0.95)"
                    : "saturate(0.65) contrast(1.04) brightness(1.03)"
            } else {
                tilePane.style.filter = isDark
                    ? "invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%)"
                    : ""
            }
        }
    }, [resolvedTheme, basemapStyle])

    const focusCoreArea = React.useCallback(() => {
        const map = mapRef.current
        if (!map) return
        setFocusedView("core")
        if (clusters.length === 0) {
            map.setView(US_CENTER, US_ZOOM)
            return
        }
        if (clusters.length === 1) {
            map.setView([clusters[0].latitude, clusters[0].longitude], 11)
            return
        }
        if (coreBounds) {
            map.fitBounds(coreBounds, { padding: [56, 56], maxZoom: 11 })
        }
    }, [clusters, coreBounds])

    const fitAllClusters = React.useCallback(() => {
        const map = mapRef.current
        if (!map) return
        setFocusedView("all")
        if (clusters.length === 0) {
            map.setView(US_CENTER, US_ZOOM)
            return
        }
        if (clusters.length === 1) {
            map.setView([clusters[0].latitude, clusters[0].longitude], 11)
            return
        }
        if (allBounds) {
            map.fitBounds(allBounds, { padding: [48, 48], maxZoom: 11 })
        }
    }, [clusters, allBounds])

    // Sync heatmap + car markers whenever clusters or layerMode change
    React.useEffect(() => {
        const map = mapRef.current
        if (!map) return

        // Cleanup previous layers
        if (heatmapLayerRef.current) {
            map.removeLayer(heatmapLayerRef.current)
            heatmapLayerRef.current = null
        }
        if (clusterGroupRef.current) {
            map.removeLayer(clusterGroupRef.current as unknown as L.Layer)
            clusterGroupRef.current = null
        }
        if (hitLayerRef.current) {
            map.removeLayer(hitLayerRef.current)
            hitLayerRef.current = null
        }
        markersByZipRef.current.clear()

        if (clusters.length === 0) {
            if (selectedStoreIds && selectedStoreIds.length > 0) {
                const pinned = stores.filter((s) => selectedStoreIds.includes(s.id))
                if (pinned.length === 1) {
                    map.setView([pinned[0].latitude, pinned[0].longitude], 10)
                    return
                }
                if (pinned.length > 1) {
                    const b = L.latLngBounds(pinned.map((s) => [s.latitude, s.longitude] as [number, number]))
                    map.fitBounds(b, { padding: [56, 56], maxZoom: 11 })
                    return
                }
            }
            map.setView(US_CENTER, US_ZOOM)
            return
        }

        // When a single customer is focused, hide all other customers & heatmap
        if (focusedCustomer) {
            return
        }

        // 1. Add Heatmap layer in "hybrid", "heat_sold", or "heatmap" mode
        if (layerMode === "hybrid" || layerMode === "heat_sold" || layerMode === "heatmap") {
            const heatPoints: HeatPoint[] = clusters.map((c) => ({
                lat: c.latitude,
                lng: c.longitude,
                weight: c.customer_count,
            }))
            const heat = new CustomerHeatmapLayer(heatPoints)
            heat.addTo(map)
            heatmapLayerRef.current = heat
        }

        // 2. Add Car Emoji Markers in "hybrid", "heat_sold", or "cars" mode
        if (layerMode === "heat_sold") {
            const clusterGroup = new MarkerClusterGroup({
                showCoverageOnHover: false,
                zoomToBoundsOnClick: true,
                spiderfyOnMaxZoom: true,
                maxClusterRadius: 56,
                iconCreateFunction: createSoldCarClusterIcon,
            })

            for (const cluster of clusters) {
                const soldCount = cluster.customers.filter((cu) => Boolean(cu.is_converted)).length
                if (soldCount <= 0) continue

                const opts: ZipMarkerOptions = {
                    icon: createSoldCarPinIcon(soldCount, cluster.zip_code === selectedZip),
                    customerCount: cluster.customer_count,
                    soldCount,
                    zipCode: cluster.zip_code,
                    totalLtv: Number(cluster.total_lifetime_value || 0),
                }
                const marker = L.marker([cluster.latitude, cluster.longitude], opts)

                const placeLabel = cluster.place ? ` · ${escapeHtml(cluster.place)}` : ""
                const ltvLine =
                    Number(cluster.total_lifetime_value || 0) > 0
                        ? `<div style="color:#059669;font-weight:600;margin-top:2px;">$${Number(cluster.total_lifetime_value).toLocaleString()} LTV</div>`
                        : ""

                marker.bindTooltip(
                    `<div style="font-size:12px;line-height:1.35;padding:1px 2px;">
                        <div style="font-weight:700;">🚗 ${escapeHtml(cluster.zip_code)}${placeLabel}</div>
                        <div style="color:#059669;font-weight:700;">${soldCount} sold car${soldCount === 1 ? "" : "s"}</div>
                        <div style="opacity:0.8;">${cluster.customer_count} total lead${cluster.customer_count === 1 ? "" : "s"} in ZIP</div>
                        ${ltvLine}
                    </div>`,
                    { direction: "top", offset: [0, -14] }
                )

                marker.on("click", () => {
                    setSelectedZip(cluster.zip_code)
                    setCustomersMenuOpen(true)
                })

                clusterGroup.addLayer(marker)
                markersByZipRef.current.set(cluster.zip_code, { marker, cluster })
            }

            map.addLayer(clusterGroup as unknown as L.Layer)
            clusterGroupRef.current = clusterGroup
        } else if (layerMode === "hybrid" || layerMode === "cars") {
            const clusterGroup = new MarkerClusterGroup({
                showCoverageOnHover: false,
                zoomToBoundsOnClick: true,
                spiderfyOnMaxZoom: true,
                maxClusterRadius: 56,
                iconCreateFunction: createCarClusterIcon,
            })

            for (const cluster of clusters) {
                const opts: ZipMarkerOptions = {
                    icon: createCarPinIcon(cluster.customer_count, cluster.zip_code === selectedZip),
                    customerCount: cluster.customer_count,
                    zipCode: cluster.zip_code,
                    totalLtv: Number(cluster.total_lifetime_value || 0),
                }
                const marker = L.marker([cluster.latitude, cluster.longitude], opts)

                const placeLabel = cluster.place ? ` · ${escapeHtml(cluster.place)}` : ""
                const ltvLine =
                    Number(cluster.total_lifetime_value || 0) > 0
                        ? `<div style="color:#059669;font-weight:600;margin-top:2px;">$${Number(cluster.total_lifetime_value).toLocaleString()} LTV</div>`
                        : ""

                marker.bindTooltip(
                    `<div style="font-size:12px;line-height:1.35;padding:1px 2px;">
                        <div style="font-weight:700;">🚗 ${escapeHtml(cluster.zip_code)}${placeLabel}</div>
                        <div style="opacity:0.85;">${cluster.customer_count} customer${cluster.customer_count === 1 ? "" : "s"}</div>
                        ${ltvLine}
                    </div>`,
                    { direction: "top", offset: [0, -14] }
                )

                marker.on("click", () => {
                    setSelectedZip(cluster.zip_code)
                    setCustomersMenuOpen(true)
                })

                clusterGroup.addLayer(marker)
                markersByZipRef.current.set(cluster.zip_code, { marker, cluster })
            }

            map.addLayer(clusterGroup as unknown as L.Layer)
            clusterGroupRef.current = clusterGroup
        } else {
            // In pure Heatmap mode, add subtle interactive hotspot dots so users can still hover/click ZIPs
            const hitGroup = L.layerGroup()
            for (const cluster of clusters) {
                const { bg } = getDensityStyle(cluster.customer_count)
                const isSel = cluster.zip_code === selectedZip
                const circle = L.circleMarker([cluster.latitude, cluster.longitude], {
                    radius: isSel ? 9 : 6,
                    color: "#ffffff",
                    weight: isSel ? 2.5 : 1.5,
                    fillColor: bg,
                    fillOpacity: isSel ? 0.95 : 0.65,
                })
                const placeLabel = cluster.place ? ` · ${escapeHtml(cluster.place)}` : ""
                circle.bindTooltip(
                    `<div style="font-size:12px;line-height:1.35;">
                        <strong>🚗 ${escapeHtml(cluster.zip_code)}</strong>${placeLabel}<br/>
                        <span>${cluster.customer_count} customer${cluster.customer_count === 1 ? "" : "s"}</span>
                    </div>`,
                    { direction: "top", offset: [0, -8] }
                )
                circle.on("click", () => {
                    setSelectedZip(cluster.zip_code)
                    setCustomersMenuOpen(true)
                })
                hitGroup.addLayer(circle)
            }
            hitGroup.addTo(map)
            hitLayerRef.current = hitGroup
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clusters, layerMode, focusedCustomer])

    // Auto-focus core market when clusters data changes
    React.useEffect(() => {
        if (clusters.length === 0) return
        focusCoreArea()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clusters])

    // Update car marker highlight when selectedZip changes
    React.useEffect(() => {
        markersByZipRef.current.forEach(({ marker, cluster }, zipCode) => {
            if (layerMode === "heat_sold") {
                const soldCount = cluster.customers.filter((cu) => Boolean(cu.is_converted)).length
                marker.setIcon(createSoldCarPinIcon(soldCount, zipCode === selectedZip))
            } else {
                marker.setIcon(createCarPinIcon(cluster.customer_count, zipCode === selectedZip))
            }
        })
    }, [selectedZip, layerMode])

    // Render Partner Store pin markers on top of the map
    React.useEffect(() => {
        const map = mapRef.current
        if (!map) return

        if (storeLayerRef.current) {
            map.removeLayer(storeLayerRef.current)
            storeLayerRef.current = null
        }

        // When focusing a customer who has a matched dealership, focusLayerRef renders
        // that specific store + travel line so other store pins don't clutter the view.
        if (focusedCustomer && focusedStore) return

        if (stores.length === 0 || activeStoreIds.size === 0) return

        const group = L.layerGroup()
        for (const store of stores) {
            if (!activeStoreIds.has(store.id)) continue
            const isStoreActive = store.is_active !== false
            const marker = L.marker([store.latitude, store.longitude], {
                icon: createStorePinIcon(store.name, isStoreActive),
                zIndexOffset: isStoreActive ? 900 : 850,
            })

            const fullAddress = [
                store.address,
                [store.city, [store.state, store.postal_code].filter(Boolean).join(" ")]
                    .filter(Boolean)
                    .join(", "),
            ]
                .filter(Boolean)
                .join(", ")

            const mapsUrl = buildStoreMapsUrl(store)
            const brandBadge = store.brand
                ? `<span style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:9999px;background:#eef2ff;color:#3730a3;font-size:10px;font-weight:600;">${escapeHtml(store.brand)}</span>`
                : ""
            const inactiveBadge = !isStoreActive
                ? `<span style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:9999px;background:#f1f5f9;color:#64748b;border:1px solid #cbd5e1;font-size:10px;font-weight:600;">Inactive</span>`
                : ""

            marker.bindPopup(
                `<div style="font-size:12px;line-height:1.4;min-width:180px;">
                    <div style="font-weight:700;font-size:13px;color:#0f172a;margin-bottom:3px;">
                        🏬 ${escapeHtml(store.name)}${brandBadge}${inactiveBadge}
                    </div>
                    ${fullAddress ? `<div style="color:#475569;margin-bottom:6px;">${escapeHtml(fullAddress)}</div>` : ""}
                    <a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;font-weight:600;text-decoration:underline;">
                        Open in Google Maps ↗
                    </a>
                </div>`,
                { offset: [0, -34] }
            )

            group.addLayer(marker)
        }

        group.addTo(map)
        storeLayerRef.current = group
    }, [stores, activeStoreIds, focusedCustomer, focusedStore])

    // Render single-customer focus mode (isolates customer point + line to dealership + distance)
    React.useEffect(() => {
        const map = mapRef.current
        if (!map) return

        if (focusLayerRef.current) {
            map.removeLayer(focusLayerRef.current)
            focusLayerRef.current = null
        }

        if (!focusedCustomer) return

        const { customer, cluster } = focusedCustomer
        const customerLatLng: [number, number] = [cluster.latitude, cluster.longitude]
        const customerName = getCustomerFullName(customer)
        const isConverted = Boolean(customer.is_converted)
        const lineColor = isConverted ? "#059669" : "#4f46e5"

        const group = L.layerGroup()

        // Glowing anchor dot at customer location
        L.circleMarker(customerLatLng, {
            radius: 8,
            color: "#ffffff",
            weight: 3,
            fillColor: lineColor,
            fillOpacity: 1,
        }).addTo(group)

        // Customer label pin
        L.marker(customerLatLng, {
            icon: createFocusedCustomerPinIcon(customerName, cluster.zip_code, isConverted),
            zIndexOffset: 1000,
        }).addTo(group)

        if (focusedStore) {
            const storeLatLng: [number, number] = [focusedStore.latitude, focusedStore.longitude]

            // Dashed travel line from customer to dealership
            L.polyline([customerLatLng, storeLatLng], {
                color: lineColor,
                weight: 4,
                opacity: 0.9,
                dashArray: "9 7",
            }).addTo(group)

            // Anchor dot at store location
            L.circleMarker(storeLatLng, {
                radius: 8,
                color: "#facc15",
                weight: 3,
                fillColor: "#1e1b4b",
                fillOpacity: 1,
            }).addTo(group)

            // Store label pin with popup
            const fullAddress = [
                focusedStore.address,
                [
                    focusedStore.city,
                    [focusedStore.state, focusedStore.postal_code].filter(Boolean).join(" "),
                ]
                    .filter(Boolean)
                    .join(", "),
            ]
                .filter(Boolean)
                .join(", ")
            const mapsUrl = buildStoreMapsUrl(focusedStore)
            const isFocusedStoreActive = focusedStore.is_active !== false
            const storeMarker = L.marker(storeLatLng, {
                icon: createStorePinIcon(focusedStore.name, isFocusedStoreActive),
                zIndexOffset: 1050,
            })
            const focusedInactiveBadge = !isFocusedStoreActive
                ? `<span style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:9999px;background:#f1f5f9;color:#64748b;border:1px solid #cbd5e1;font-size:10px;font-weight:600;">Inactive</span>`
                : ""
            storeMarker.bindPopup(
                `<div style="font-size:12px;line-height:1.4;min-width:180px;">
                    <div style="font-weight:700;font-size:13px;color:#0f172a;margin-bottom:3px;">
                        🏬 ${escapeHtml(focusedStore.name)}${focusedInactiveBadge}
                    </div>
                    ${fullAddress ? `<div style="color:#475569;margin-bottom:6px;">${escapeHtml(fullAddress)}</div>` : ""}
                    <a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;font-weight:600;text-decoration:underline;">
                        Open in Google Maps ↗
                    </a>
                </div>`,
                { offset: [0, -34] }
            )
            storeMarker.addTo(group)

            // Distance badge at midpoint of the line
            if (focusedDistanceMiles !== null) {
                const midLat = (customerLatLng[0] + storeLatLng[0]) / 2
                const midLng = (customerLatLng[1] + storeLatLng[1]) / 2
                L.marker([midLat, midLng], {
                    icon: createDistanceBadgeIcon(formatMiles(focusedDistanceMiles), isConverted),
                    interactive: false,
                    zIndexOffset: 1100,
                }).addTo(group)
            }

            group.addTo(map)
            focusLayerRef.current = group

            const bounds = L.latLngBounds([customerLatLng, storeLatLng])
            map.fitBounds(bounds, { padding: [95, 95], maxZoom: 12 })
        } else {
            group.addTo(map)
            focusLayerRef.current = group
            map.flyTo(customerLatLng, Math.max(map.getZoom(), 11), { duration: 0.55 })
        }
    }, [focusedCustomer, focusedStore, focusedDistanceMiles])

    const handleSelectFromList = React.useCallback((cluster: CustomerZipCluster) => {
        setSelectedZip(cluster.zip_code)
        setCustomersMenuOpen(true)
        const map = mapRef.current
        if (map) {
            map.flyTo([cluster.latitude, cluster.longitude], Math.max(map.getZoom(), 11), {
                duration: 0.65,
            })
        }
    }, [])

    React.useEffect(() => {
        if (!focusZipRequest) return
        const target = clusters.find((c) => c.zip_code === focusZipRequest.zip)
        if (target) {
            handleSelectFromList(target)
        }
    }, [focusZipRequest, clusters, handleSelectFromList])

    const cycleSort = () => {
        setSortBy((prev) => (prev === "customers" ? "ltv" : prev === "ltv" ? "zip" : "customers"))
    }

    const sortLabel =
        sortBy === "customers" ? "Most cars" : sortBy === "ltv" ? "Highest LTV" : "ZIP code"

    return (
        <div className="flex flex-col flex-1 min-h-0 gap-2 min-w-0">
            {error && (
                <Card className="border-destructive/40 bg-destructive/5 shrink-0">
                    <CardContent className="py-2.5 text-sm text-destructive flex items-center gap-2">
                        <AlertCircle className="h-4 w-4 shrink-0" />
                        {error}
                    </CardContent>
                </Card>
            )}

            {/* Compact Unified Toolbar: Hamburger Filters + Customers Dropdown + Map Controls */}
            {!hideControls && (
            <div className="flex flex-wrap items-center justify-between gap-2 min-w-0 shrink-0">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    {filtersSlot}

                    {/* Customers / ZIP Hotspots Dropdown */}
                    <Popover open={customersMenuOpen} onOpenChange={setCustomersMenuOpen}>
                        <PopoverTrigger asChild>
                            <button
                                type="button"
                                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-xs transition-colors ${
                                    selectedCluster
                                        ? "border-primary/50 bg-primary/10 text-primary hover:bg-primary/15"
                                        : "bg-card text-foreground hover:bg-muted/70"
                                }`}
                                title="Browse ZIP hotspots and customers"
                            >
                                <Users className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate max-w-[160px]">
                                    {selectedCluster
                                        ? `ZIP ${selectedCluster.zip_code} (${selectedCluster.customer_count})`
                                        : `Customers (${data?.total_customers ?? 0})`}
                                </span>
                                <ChevronDown className="h-3.5 w-3.5 opacity-70 shrink-0" />
                            </button>
                        </PopoverTrigger>
                        <PopoverContent
                            align="start"
                            className="w-[340px] sm:w-[370px] p-0 overflow-hidden z-[600]"
                        >
                            {selectedCluster ? (
                                <div className="flex flex-col max-h-[70vh]">
                                    <div className="border-b p-3.5 space-y-2 bg-muted/20">
                                        <div className="flex items-center justify-between gap-2">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setFocusedCustomer(null)
                                                    setSelectedZip(null)
                                                }}
                                                className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
                                            >
                                                <ChevronLeft className="h-3.5 w-3.5" />
                                                All ZIPs ({clusters.length})
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setCustomersMenuOpen(false)}
                                                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                                aria-label="Close"
                                            >
                                                <X className="h-3.5 w-3.5" />
                                            </button>
                                        </div>
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="min-w-0">
                                                <h3 className="text-sm font-bold tracking-tight flex items-center gap-1.5">
                                                    <span>🚗</span>
                                                    <span>ZIP {selectedCluster.zip_code}</span>
                                                </h3>
                                                {selectedCluster.place && (
                                                    <p className="text-xs text-muted-foreground mt-0.5 truncate">
                                                        {selectedCluster.place}
                                                    </p>
                                                )}
                                            </div>
                                            <Badge
                                                className="shrink-0 text-white border-0 text-[11px]"
                                                style={{
                                                    backgroundColor: getDensityStyle(
                                                        selectedCluster.customer_count
                                                    ).bg,
                                                }}
                                            >
                                                {selectedCluster.customer_count} 🚗
                                            </Badge>
                                        </div>
                                        <div className="flex items-center justify-between pt-0.5">
                                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600">
                                                <DollarSign className="h-3.5 w-3.5" />
                                                {Number(
                                                    selectedCluster.total_lifetime_value || 0
                                                ).toLocaleString()}{" "}
                                                LTV
                                            </span>
                                            {onFilterByZip && (
                                                <Button
                                                    variant="outline"
                                                    size="sm"
                                                    className="h-7 text-xs px-2"
                                                    onClick={() => {
                                                        setCustomersMenuOpen(false)
                                                        onFilterByZip(selectedCluster.zip_code)
                                                    }}
                                                >
                                                    <Filter className="mr-1 h-3 w-3" />
                                                    View in list
                                                </Button>
                                            )}
                                        </div>
                                    </div>

                                    <div className="px-3 py-1.5 bg-muted/30 border-b text-[11px] text-muted-foreground flex items-center justify-between gap-2">
                                        <span>Click a customer to isolate on map</span>
                                        <span className="shrink-0">👁 info · ↗ tab</span>
                                    </div>
                                    <div className="overflow-y-auto divide-y">
                                        {selectedCluster.customers.map((customer) => {
                                            const newTabHref = customer.latest_lead_id
                                                ? `/leads/${customer.latest_lead_id}`
                                                : `/customers/${customer.id}`
                                            const statusText =
                                                customer.status_label ||
                                                (customer.is_converted ? "Converted" : null)
                                            const isFocused =
                                                focusedCustomer?.customer.id === customer.id
                                            const toggleFocusOnMap = () => {
                                                if (isFocused) {
                                                    setFocusedCustomer(null)
                                                } else {
                                                    setFocusedCustomer({
                                                        customer,
                                                        cluster: selectedCluster,
                                                    })
                                                    setCustomersMenuOpen(false)
                                                }
                                            }
                                            return (
                                                <div
                                                    key={customer.id}
                                                    role="button"
                                                    tabIndex={0}
                                                    onClick={toggleFocusOnMap}
                                                    onKeyDown={(e) => {
                                                        if (e.key === "Enter" || e.key === " ") {
                                                            e.preventDefault()
                                                            toggleFocusOnMap()
                                                        }
                                                    }}
                                                    className={`flex items-start gap-2.5 p-3 transition-colors cursor-pointer ${
                                                        isFocused
                                                            ? "bg-primary/10 ring-1 ring-inset ring-primary/30"
                                                            : "hover:bg-muted/40"
                                                    }`}
                                                >
                                                    <UserAvatar
                                                        firstName={customer.first_name}
                                                        lastName={customer.last_name ?? undefined}
                                                        size="sm"
                                                    />
                                                    <div className="min-w-0 flex-1 space-y-1">
                                                        <div className="flex items-center justify-between gap-1.5">
                                                            <p className="font-medium text-sm truncate">
                                                                {getCustomerFullName(customer)}
                                                            </p>
                                                            <div className="flex items-center gap-0.5 shrink-0">
                                                                {customer.latest_lead_id && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation()
                                                                            setCustomersMenuOpen(false)
                                                                            setQuickViewLeadId(
                                                                                customer.latest_lead_id!
                                                                            )
                                                                        }}
                                                                        title="Quick view lead info"
                                                                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                                                    >
                                                                        <Eye className="h-3.5 w-3.5" />
                                                                    </button>
                                                                )}
                                                                <Link
                                                                    href={newTabHref}
                                                                    target="_blank"
                                                                    rel="noopener noreferrer"
                                                                    onClick={(e) => e.stopPropagation()}
                                                                    title="Open in new tab"
                                                                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                                                >
                                                                    <ArrowUpRight className="h-3.5 w-3.5" />
                                                                </Link>
                                                            </div>
                                                        </div>

                                                        {(statusText ||
                                                            customer.dealership_store_name) && (
                                                            <div className="flex flex-wrap items-center gap-1.5">
                                                                {statusText && (
                                                                    <Badge
                                                                        variant="secondary"
                                                                        className="text-[10px] px-1.5 py-0 h-4.5 font-semibold"
                                                                        style={
                                                                            customer.status_color
                                                                                ? {
                                                                                      backgroundColor: `${customer.status_color}22`,
                                                                                      color: customer.status_color,
                                                                                  }
                                                                                : customer.is_converted
                                                                                  ? {
                                                                                        backgroundColor:
                                                                                            "rgba(16, 185, 129, 0.14)",
                                                                                        color: "#059669",
                                                                                    }
                                                                                  : undefined
                                                                        }
                                                                    >
                                                                        {statusText}
                                                                    </Badge>
                                                                )}
                                                                {customer.dealership_store_name && (
                                                                    <Badge
                                                                        variant="outline"
                                                                        className={
                                                                            customer.is_converted
                                                                                ? "text-[10px] px-1.5 py-0 h-4.5 font-medium border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 truncate max-w-full"
                                                                                : "text-[10px] px-1.5 py-0 h-4.5 font-medium text-muted-foreground truncate max-w-full"
                                                                        }
                                                                    >
                                                                        🏬{" "}
                                                                        {customer.is_converted
                                                                            ? "Sold at "
                                                                            : ""}
                                                                        {
                                                                            customer.dealership_store_name
                                                                        }
                                                                    </Badge>
                                                                )}
                                                            </div>
                                                        )}

                                                        {(customer.campaign_name || customer.source) && (
                                                            <p className="text-[11px] text-muted-foreground truncate" title={customer.campaign_name || customer.source || undefined}>
                                                                📣 {customer.campaign_name || customer.source}
                                                            </p>
                                                        )}
                                                        {customer.lost_reason && (
                                                            <p className="text-[11px] text-rose-600 dark:text-rose-400 truncate" title={customer.lost_reason}>
                                                                Lost: {customer.lost_reason}
                                                            </p>
                                                        )}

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
                                                    </div>
                                                </div>
                                            )
                                        })}
                                    </div>
                                </div>
                            ) : (
                                <div className="flex flex-col max-h-[70vh]">
                                    <div className="border-b p-3 space-y-2 bg-muted/20">
                                        <div className="flex items-center justify-between gap-2">
                                            <h3 className="text-xs font-semibold flex items-center gap-1.5">
                                                <Users className="h-3.5 w-3.5 text-primary" />
                                                ZIP Hotspots ({clusters.length})
                                            </h3>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={cycleSort}
                                                className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                                                title="Change sort order"
                                            >
                                                <ArrowUpDown className="h-3 w-3 mr-1" />
                                                {sortLabel}
                                            </Button>
                                        </div>
                                        <div className="relative">
                                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                                            <Input
                                                value={zipSearch}
                                                onChange={(e) => setZipSearch(e.target.value)}
                                                placeholder="Search ZIP or city..."
                                                className="h-8 pl-8 pr-7 text-xs bg-background"
                                            />
                                            {zipSearch && (
                                                <button
                                                    type="button"
                                                    onClick={() => setZipSearch("")}
                                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                                >
                                                    <X className="h-3.5 w-3.5" />
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    <div className="overflow-y-auto divide-y">
                                        {isLoading ? (
                                            <div className="flex items-center justify-center py-10 text-xs text-muted-foreground gap-2">
                                                <Loader2 className="h-4 w-4 animate-spin" />
                                                Loading hotspots...
                                            </div>
                                        ) : filteredSidebarClusters.length === 0 ? (
                                            <div className="p-6 text-center text-xs text-muted-foreground">
                                                {zipSearch
                                                    ? `No ZIP codes match "${zipSearch}".`
                                                    : "No ZIP hotspots to display."}
                                            </div>
                                        ) : (
                                            filteredSidebarClusters.map((cluster) => {
                                                const { bg } = getDensityStyle(
                                                    cluster.customer_count
                                                )
                                                const pct = Math.max(
                                                    6,
                                                    Math.round(
                                                        (cluster.customer_count / maxClusterCount) *
                                                            100
                                                    )
                                                )
                                                return (
                                                    <button
                                                        key={cluster.zip_code}
                                                        type="button"
                                                        onClick={() =>
                                                            handleSelectFromList(cluster)
                                                        }
                                                        className="w-full text-left px-3 py-2.5 hover:bg-muted/40 transition-colors space-y-1.5"
                                                    >
                                                        <div className="flex items-center justify-between gap-2">
                                                            <div className="min-w-0 flex items-center gap-2">
                                                                <span className="text-sm leading-none shrink-0">
                                                                    🚗
                                                                </span>
                                                                <div className="min-w-0">
                                                                    <p className="font-semibold text-xs tabular-nums leading-tight">
                                                                        {cluster.zip_code}
                                                                    </p>
                                                                    <p className="text-[11px] text-muted-foreground truncate">
                                                                        {cluster.place ||
                                                                            "United States"}
                                                                    </p>
                                                                </div>
                                                            </div>
                                                            <div className="text-right shrink-0">
                                                                <Badge
                                                                    variant="secondary"
                                                                    className="tabular-nums font-semibold text-[11px]"
                                                                >
                                                                    {cluster.customer_count}
                                                                </Badge>
                                                                {Number(
                                                                    cluster.total_lifetime_value ||
                                                                        0
                                                                ) > 0 && (
                                                                    <p className="text-[10px] text-emerald-600 font-semibold mt-0.5 tabular-nums">
                                                                        $
                                                                        {Number(
                                                                            cluster.total_lifetime_value
                                                                        ).toLocaleString()}
                                                                    </p>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                                                            <div
                                                                className="h-full rounded-full transition-all"
                                                                style={{
                                                                    width: `${pct}%`,
                                                                    backgroundColor: bg,
                                                                }}
                                                            />
                                                        </div>
                                                    </button>
                                                )
                                            })
                                        )}
                                    </div>
                                </div>
                            )}
                        </PopoverContent>
                    </Popover>
                </div>

                {/* Right Map Controls */}
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <div className="inline-flex items-center rounded-lg border bg-card p-0.5 shadow-xs">
                        <button
                            type="button"
                            onClick={() => setLayerMode("heat_sold")}
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                                layerMode === "heat_sold"
                                    ? "bg-emerald-600 text-white shadow-sm"
                                    : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                            }`}
                            title="Heatmap of all leads + sold car markers"
                        >
                            <Flame className="h-3 w-3" />
                            Heat + Sold 🚗
                        </button>
                        <button
                            type="button"
                            onClick={() => setLayerMode("hybrid")}
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                                layerMode === "hybrid"
                                    ? "bg-primary text-primary-foreground shadow-sm"
                                    : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                            }`}
                        >
                            <Flame className="h-3 w-3" />
                            Heat + All
                        </button>
                        <button
                            type="button"
                            onClick={() => setLayerMode("heatmap")}
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                                layerMode === "heatmap"
                                    ? "bg-orange-600 text-white shadow-sm"
                                    : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                            }`}
                        >
                            <Flame className="h-3 w-3" />
                            Heat
                        </button>
                        <button
                            type="button"
                            onClick={() => setLayerMode("cars")}
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                                layerMode === "cars"
                                    ? "bg-primary text-primary-foreground shadow-sm"
                                    : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                            }`}
                        >
                            <Car className="h-3 w-3" />
                            Cars
                        </button>
                    </div>

                    <button
                        type="button"
                        onClick={() =>
                            setBasemapStyle((prev) =>
                                prev === "clean"
                                    ? "streets"
                                    : prev === "streets"
                                      ? "satellite"
                                      : "clean"
                            )
                        }
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-xs font-medium text-foreground shadow-xs hover:bg-muted/70 transition-colors"
                        title="Switch map style (Clean / Streets / Satellite)"
                    >
                        <Layers className="h-3.5 w-3.5 text-primary" />
                        {basemapStyle === "clean"
                            ? "Clean"
                            : basemapStyle === "streets"
                              ? "Streets"
                              : "Satellite"}
                    </button>

                    <Popover open={storesMenuOpen} onOpenChange={setStoresMenuOpen}>
                        <PopoverTrigger asChild>
                            <button
                                type="button"
                                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-xs transition-colors ${
                                    activeStoreIds.size > 0
                                        ? "border-indigo-700 bg-indigo-950 text-amber-300 hover:bg-indigo-900"
                                        : "bg-card text-muted-foreground hover:text-foreground hover:bg-muted/70"
                                }`}
                                title="Filter customers & map pins by Partner Store"
                            >
                                <Store className="h-3.5 w-3.5" />
                                <span>
                                    Stores
                                    {stores.length > 0
                                        ? ` (${activeStoreIds.size}/${stores.length})`
                                        : ""}
                                </span>
                                <ChevronDown className="h-3 w-3 opacity-75" />
                            </button>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="w-72 p-0 overflow-hidden z-[600]">
                            <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-2.5">
                                <div>
                                    <p className="text-xs font-semibold">Stores</p>
                                    <p className="text-[11px] text-muted-foreground">
                                        Filter customers & pins by partner store
                                    </p>
                                </div>
                                <div className="flex items-center gap-1">
                                    <button
                                        type="button"
                                        onClick={selectAllStores}
                                        className="text-[11px] font-medium text-primary hover:underline px-1"
                                    >
                                        All
                                    </button>
                                    <span className="text-muted-foreground/50 text-[11px]">·</span>
                                    <button
                                        type="button"
                                        onClick={clearAllStores}
                                        className="text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline px-1"
                                    >
                                        None
                                    </button>
                                </div>
                            </div>
                            <div className="max-h-64 overflow-y-auto divide-y">
                                {stores.length === 0 ? (
                                    <div className="p-4 text-center text-xs text-muted-foreground">
                                        No partner stores with geocoded addresses.
                                    </div>
                                ) : (
                                    stores.map((store) => {
                                        const isOn = activeStoreIds.has(store.id)
                                        const isStoreActive = store.is_active !== false
                                        const loc = [store.city, store.state]
                                            .filter(Boolean)
                                            .join(", ")
                                        return (
                                            <div
                                                key={store.id}
                                                className={`flex items-center justify-between gap-2 px-3 py-2.5 transition-colors ${
                                                    isStoreActive
                                                        ? "hover:bg-muted/40"
                                                        : "bg-muted/30 opacity-55 hover:opacity-75 hover:bg-muted/50 grayscale"
                                                }`}
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => toggleStorePin(store.id)}
                                                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                                                >
                                                    <span
                                                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                                                            isOn
                                                                ? isStoreActive
                                                                    ? "border-indigo-700 bg-indigo-900 text-amber-300"
                                                                    : "border-slate-500 bg-slate-500 text-white"
                                                                : "border-muted-foreground/40 bg-background"
                                                        }`}
                                                    >
                                                        {isOn && (
                                                            <Check className="h-3 w-3 stroke-[3]" />
                                                        )}
                                                    </span>
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-1.5 min-w-0">
                                                            <p
                                                                className={`text-xs font-semibold truncate ${
                                                                    !isStoreActive
                                                                        ? "text-muted-foreground"
                                                                        : ""
                                                                }`}
                                                            >
                                                                🏬 {store.name}
                                                            </p>
                                                            {!isStoreActive && (
                                                                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9.5px] font-medium text-muted-foreground border border-border/70">
                                                                    Inactive
                                                                </span>
                                                            )}
                                                        </div>
                                                        {loc && (
                                                            <p className="text-[11px] text-muted-foreground truncate">
                                                                {loc}
                                                            </p>
                                                        )}
                                                    </div>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        if (!isOn) toggleStorePin(store.id)
                                                        mapRef.current?.flyTo(
                                                            [store.latitude, store.longitude],
                                                            Math.max(mapRef.current.getZoom(), 11),
                                                            { duration: 0.6 }
                                                        )
                                                        setStoresMenuOpen(false)
                                                    }}
                                                    className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                                    title={`Zoom to ${store.name}`}
                                                >
                                                    <Crosshair className="h-3.5 w-3.5" />
                                                </button>
                                            </div>
                                        )
                                    })
                                )}
                            </div>
                        </PopoverContent>
                    </Popover>

                    <div className="inline-flex items-center rounded-lg border bg-card p-0.5 shadow-xs">
                        <button
                            type="button"
                            onClick={() => {
                                setFocusedCustomer(null)
                                setSelectedZip(null)
                                focusCoreArea()
                            }}
                            disabled={clusters.length === 0}
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 ${
                                focusedView === "core"
                                    ? "bg-primary text-primary-foreground shadow-sm"
                                    : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                            }`}
                            title="Zoom to core customer market (ignores distant outliers)"
                        >
                            <Crosshair className="h-3 w-3" />
                            Core
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setFocusedCustomer(null)
                                setSelectedZip(null)
                                fitAllClusters()
                            }}
                            disabled={clusters.length === 0}
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 ${
                                focusedView === "all"
                                    ? "bg-primary text-primary-foreground shadow-sm"
                                    : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                            }`}
                            title="Fit all customer ZIPs across the US"
                        >
                            <Globe className="h-3 w-3" />
                            All US
                        </button>
                    </div>
                </div>
            </div>
            )}

            {/* Full-Size Interactive Map */}
            <Card className="relative isolate z-0 overflow-hidden p-0 border shadow-sm w-full flex-1 min-h-0 flex flex-col">
                <div
                    ref={mapContainerRef}
                    className="flex-1 min-h-0 w-full z-0"
                />

                {/* Top-Left Focused Customer Journey Banner */}
                {focusedCustomer && (() => {
                    const c = focusedCustomer.customer
                    const cl = focusedCustomer.cluster
                    const statusText = c.status_label || (c.is_converted ? "Converted" : null)
                    const newTabHref = c.latest_lead_id
                        ? `/leads/${c.latest_lead_id}`
                        : `/customers/${c.id}`
                    return (
                        <div className="absolute top-3 left-3 z-[450] max-w-[calc(100%-24px)] sm:max-w-lg rounded-xl border bg-card/95 backdrop-blur-md px-3.5 py-2.5 shadow-lg space-y-2">
                            <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-semibold text-sm text-foreground truncate">
                                            🚗 {getCustomerFullName(c)}
                                        </span>
                                        {statusText && (
                                            <Badge
                                                variant="secondary"
                                                className="text-[10px] px-1.5 py-0 h-4.5 font-semibold"
                                                style={
                                                    c.status_color
                                                        ? {
                                                              backgroundColor: `${c.status_color}22`,
                                                              color: c.status_color,
                                                          }
                                                        : c.is_converted
                                                          ? {
                                                                backgroundColor:
                                                                    "rgba(16, 185, 129, 0.14)",
                                                                color: "#059669",
                                                            }
                                                          : undefined
                                                }
                                            >
                                                {statusText}
                                            </Badge>
                                        )}
                                    </div>
                                    <p className="text-[11px] text-muted-foreground mt-0.5">
                                        ZIP {cl.zip_code}
                                        {cl.place ? ` · ${cl.place}` : ""}
                                    </p>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                    {c.latest_lead_id && (
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            className="h-7 px-2 text-xs gap-1"
                                            onClick={() => setQuickViewLeadId(c.latest_lead_id!)}
                                        >
                                            <Eye className="h-3 w-3" />
                                            Lead Info
                                        </Button>
                                    )}
                                    <Link
                                        href={newTabHref}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title="Open in new tab"
                                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border bg-background text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                                    >
                                        <ArrowUpRight className="h-3.5 w-3.5" />
                                    </Link>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        className="h-7 px-2 text-xs gap-1"
                                        onClick={() => {
                                            setFocusedCustomer(null)
                                            focusCoreArea()
                                        }}
                                    >
                                        <X className="h-3 w-3" />
                                        Show all
                                    </Button>
                                </div>
                            </div>

                            {(focusedStore || c.dealership_store_name) && (
                                <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t text-xs">
                                    <span className="inline-flex items-center gap-1 font-medium text-foreground">
                                        <Route
                                            className={
                                                c.is_converted
                                                    ? "h-3.5 w-3.5 text-emerald-600"
                                                    : "h-3.5 w-3.5 text-indigo-600"
                                            }
                                        />
                                        {c.is_converted ? "Sold at " : "Store: "}
                                        <strong>
                                            🏬 {focusedStore?.name || c.dealership_store_name}
                                        </strong>
                                    </span>
                                    {focusedDistanceMiles !== null && (
                                        <Badge
                                            className={
                                                c.is_converted
                                                    ? "border-0 bg-emerald-600 text-white text-[11px] font-bold px-2 py-0.5 tabular-nums"
                                                    : "border-0 bg-indigo-600 text-white text-[11px] font-bold px-2 py-0.5 tabular-nums"
                                            }
                                        >
                                            📏 {formatMiles(focusedDistanceMiles)}{" "}
                                            {c.is_converted ? "travelled" : "away"}
                                        </Badge>
                                    )}
                                </div>
                            )}
                        </div>
                    )
                })()}

                {/* Loading Overlay */}
                {isLoading && (
                    <div className="absolute inset-0 z-[500] flex items-center justify-center bg-background/70 backdrop-blur-[1px]">
                        <div className="flex items-center gap-2 rounded-lg border bg-card px-4 py-2.5 text-sm shadow-md">
                            <Loader2 className="h-4 w-4 animate-spin text-primary" />
                            Building customer heatmap...
                        </div>
                    </div>
                )}

                {/* Empty Overlay */}
                {!isLoading && clusters.length === 0 && !error && (
                    <div className="absolute inset-0 z-[450] flex items-center justify-center bg-background/60 backdrop-blur-[1px] pointer-events-none">
                        <div className="rounded-lg border bg-card p-6 text-center shadow-md max-w-sm">
                            <div className="text-3xl mb-2">🚗</div>
                            <p className="font-medium text-sm">No mappable ZIP codes found</p>
                            <p className="text-xs text-muted-foreground mt-1">
                                Customers need a valid 5-digit US ZIP code to appear on the heatmap.
                            </p>
                        </div>
                    </div>
                )}

                {/* Bottom-Left Heatmap & Car Density Legend */}
                {!focusedCustomer && !hideControls && (
                <div className="absolute bottom-3 left-3 z-[400] rounded-lg border bg-card/95 backdrop-blur-md px-3 py-2 text-xs shadow-md">
                    <div className="flex items-center justify-between gap-4 mb-1.5">
                        <span className="font-semibold text-foreground flex items-center gap-1">
                            🚗 Customer Density
                        </span>
                        {!hideControls && hasOutliers && focusedView === "core" && (
                            <button
                                type="button"
                                onClick={fitAllClusters}
                                className="text-[11px] font-medium text-primary hover:underline"
                            >
                                Show outliers →
                            </button>
                        )}
                    </div>
                    <div className="h-2 w-44 rounded-full bg-gradient-to-r from-emerald-500 via-blue-500 via-amber-500 to-red-600 mb-1" />
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground tabular-nums">
                        <span>1–4</span>
                        <span>5–19</span>
                        <span>20–49</span>
                        <span>50+ hot</span>
                    </div>
                    {layerMode === "heat_sold" && (
                        <div className="mt-1.5 pt-1.5 border-t flex items-center justify-between gap-2 text-[11px]">
                            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                                <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-600" />
                                🚗 Sold Cars
                            </span>
                            <span className="font-bold tabular-nums text-foreground">
                                {totalSoldCars.toLocaleString()}
                            </span>
                        </div>
                    )}
                </div>
                )}
            </Card>

            <LeadQuickViewModal
                leadId={quickViewLeadId}
                open={Boolean(quickViewLeadId)}
                onOpenChange={(open) => {
                    if (!open) setQuickViewLeadId(null)
                }}
            />
        </div>
    )
}

import apiClient from "@/lib/api-client"

export interface InventoryCar {
    id: string
    store_id: string
    store: string
    year?: number | null
    make?: string | null
    model?: string | null
    trim?: string | null
    title: string
    body_style?: string | null
    condition?: string | null
    certified?: boolean
    mileage?: number | null
    price?: number | null
    base_price?: number | null
    fee_total?: number | null
    color?: string | null
    lot_status?: string | null
    photo?: string | null
    photos?: string[]
    photo_count: number
    listing_url?: string | null
    stock_number?: string | null
    minutes?: number | null
    miles?: number | null
    last_seen_at?: string | null
}

export interface InventoryStoreFacet {
    id: string
    name: string
    count: number
    minutes?: number | null
    miles?: number | null
}

export interface InventoryMakeFacet {
    name: string
    value: string
    count: number
}

export interface InventorySuggestion {
    label: string
    value: string
    count: number
}

export interface InventorySearch {
    total: number
    any_count: number
    store_count: number
    items: InventoryCar[]
    body_counts: Record<string, number>
    condition_counts: Record<string, number>
    makes: InventoryMakeFacet[]
    stores: InventoryStoreFacet[]
    suggestions?: InventorySuggestion[]
    drive_status: "none" | "ok" | "unavailable"
}

export interface InventoryQuery {
    postal_code?: string
    max_minutes?: number
    body?: string
    price_min?: number
    price_max?: number
    year_min?: number
    year_max?: number
    mileage_min?: number
    mileage_max?: number
    store_id?: string
    q?: string
    condition?: string
    make?: string
    sort?: string
    limit?: number
    offset?: number
}

export const InventoryService = {
    async search(params: InventoryQuery): Promise<InventorySearch> {
        const response = await apiClient.get<InventorySearch>("/inventory", { params })
        return response.data
    },

    async share(vehicleIds: string[], customerId?: string, language?: "en" | "es"): Promise<{ token: string; path: string }> {
        const response = await apiClient.post<{ token: string; path: string }>("/inventory/shares", {
            vehicle_ids: vehicleIds,
            customer_id: customerId || null,
            language: language || "en",
        })
        return response.data
    },

    async setShareLanguage(token: string, language: "en" | "es"): Promise<void> {
        await apiClient.patch(`/inventory/shares/${encodeURIComponent(token)}`, { language })
    },
}

/**
 * Server-safe helpers for the public car story (/s/[token]).
 * Used by the share preview so the link shows the car, not the app brand.
 */

import { API_BASE_URL } from "@/lib/api-client"

export const STORY_SHARE_TEXT = "Vehicles for you"

type StoryPayload = {
    cars?: { photos?: string[] }[]
    customer_name?: string | null
}

export function storyShareTitle(customerName?: string | null): string {
    const name = (customerName || "").replace(/\s+/g, " ").trim()
    return name ? `Vehicles for ${name}` : STORY_SHARE_TEXT
}

export async function fetchStoryPreview(token: string): Promise<{ photo: string | null; customerName: string | null }> {
    if (!token?.trim()) return { photo: null, customerName: null }
    try {
        const res = await fetch(`${API_BASE_URL}/public/inventory-shares/${encodeURIComponent(token)}`, {
            cache: "no-store",
        })
        if (!res.ok) return { photo: null, customerName: null }
        const payload = (await res.json()) as StoryPayload
        const photo = payload.cars?.find((car) => car.photos?.some((url) => url.startsWith("https://")))?.photos?.find((url) => url.startsWith("https://")) || null
        return { photo, customerName: payload.customer_name?.trim() || null }
    } catch {
        return { photo: null, customerName: null }
    }
}

export async function fetchStoryPhoto(token: string): Promise<string | null> {
    const preview = await fetchStoryPreview(token)
    return preview.photo
}

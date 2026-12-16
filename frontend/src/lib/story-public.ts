/**
 * Server-safe helpers for the public car story (/s/[token]).
 * Used by the share preview so the link shows the car, not the app brand.
 */

import { API_BASE_URL } from "@/lib/api-client"

export const STORY_SHARE_TEXT = "Vehicles for you"

export type StoryLanguage = "en" | "es"

export const STORY_MESSAGES: Record<StoryLanguage, { title: string; description: string }> = {
    en: {
        title: "Your Vehicle Options",
        description: "We narrowed these down for you. See which one you like best.",
    },
    es: {
        title: "Opciones de vehículos para ti",
        description: "Seleccionamos estas opciones para ti. Dinos cuál te gusta más.",
    },
}

type StoryPayload = {
    cars?: { photos?: string[] }[]
    customer_name?: string | null
    language?: string | null
}

export function storyLanguage(value?: string | null): StoryLanguage {
    return value === "es" ? "es" : "en"
}

export function storyShareCopy(language?: string | null, customerName?: string | null): { title: string; description: string } {
    const lang = storyLanguage(language)
    const message = STORY_MESSAGES[lang]
    const name = (customerName || "").replace(/\s+/g, " ").trim()
    if (!name) return message
    if (lang === "es") {
        return {
            title: message.title,
            description: `Seleccionamos estas opciones para ${name}. Dinos cuál te gusta más.`,
        }
    }
    return {
        title: message.title,
        description: `We narrowed these down for ${name}. See which one you like best.`,
    }
}

export async function fetchStoryPreview(token: string): Promise<{ photo: string | null; customerName: string | null; language: StoryLanguage }> {
    if (!token?.trim()) return { photo: null, customerName: null, language: "en" }
    try {
        const res = await fetch(`${API_BASE_URL}/public/inventory-shares/${encodeURIComponent(token)}`, {
            cache: "no-store",
        })
        if (!res.ok) return { photo: null, customerName: null, language: "en" }
        const payload = (await res.json()) as StoryPayload
        const photo = payload.cars?.find((car) => car.photos?.some((url) => url.startsWith("https://")))?.photos?.find((url) => url.startsWith("https://")) || null
        return {
            photo,
            customerName: payload.customer_name?.trim() || null,
            language: storyLanguage(payload.language),
        }
    } catch {
        return { photo: null, customerName: null, language: "en" }
    }
}

export async function fetchStoryPhoto(token: string): Promise<string | null> {
    const preview = await fetchStoryPreview(token)
    return preview.photo
}

"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

interface LeadLanguageBadgeProps {
    language?: string | null
    showFullLabel?: boolean
    size?: "xs" | "sm"
    className?: string
}

/**
 * Displays a consistent language pill (🇪🇸 ES / 🇺🇸 EN) inherited from the lead's campaign mapping.
 * Renders nothing when language is not set.
 */
export function LeadLanguageBadge({
    language,
    showFullLabel = false,
    size = "xs",
    className,
}: LeadLanguageBadgeProps) {
    const code = (language || "").trim().toLowerCase()
    if (code !== "es" && code !== "en") return null

    const isSpanish = code === "es"
    const label = showFullLabel
        ? isSpanish
            ? "🇪🇸 Spanish"
            : "🇺🇸 English"
        : isSpanish
        ? "🇪🇸 ES"
        : "🇺🇸 EN"

    return (
        <span
            title={isSpanish ? "Spanish lead" : "English lead"}
            className={cn(
                "inline-flex items-center gap-0.5 rounded-full border font-semibold tracking-wide shrink-0 whitespace-nowrap",
                size === "xs" ? "px-1.5 py-0.5 text-[10px] leading-none" : "px-2 py-0.5 text-xs leading-tight",
                isSpanish
                    ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700/80 dark:bg-amber-950/60 dark:text-amber-200"
                    : "border-blue-300 bg-blue-50 text-blue-900 dark:border-blue-700/80 dark:bg-blue-950/60 dark:text-blue-200",
                className
            )}
        >
            {label}
        </span>
    )
}

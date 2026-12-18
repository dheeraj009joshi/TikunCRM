"use client"

import { useId, useState } from "react"
import { ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"

interface CallTranscriptProps {
  transcript?: string | null
  /** WhatsApp call cards sit on a dark bubble. */
  tone?: "default" | "whatsapp"
  className?: string
}

export function CallTranscript({ transcript, tone = "default", className }: CallTranscriptProps) {
  const text = String(transcript ?? "").trim()
  const [open, setOpen] = useState(false)
  const panelId = useId()

  if (!text) return null

  const lineCount = text.split("\n").filter((line) => line.trim()).length
  const whatsapp = tone === "whatsapp"

  return (
    <div className={cn("mt-2", className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-medium transition-colors",
          whatsapp
            ? "text-[#e9edef] hover:bg-white/5"
            : "text-emerald-950 hover:bg-emerald-100/70 dark:text-emerald-50 dark:hover:bg-emerald-900/40"
        )}
      >
        <ChevronRight
          className={cn("h-3.5 w-3.5 shrink-0 transition-transform duration-150", open && "rotate-90")}
          aria-hidden
        />
        <span>Transcript</span>
        <span className={cn("font-normal", whatsapp ? "text-[#8696a0]" : "text-muted-foreground")}>
          {lineCount} {lineCount === 1 ? "line" : "lines"}
        </span>
      </button>

      {open ? (
        <div
          id={panelId}
          role="region"
          aria-label="Call transcript"
          title="Drag the bottom-right corner to resize"
          className={cn(
            "mt-1 h-40 min-h-[6.5rem] max-h-[70vh] resize-y overflow-auto whitespace-pre-wrap rounded-md border px-2.5 py-2 pb-4 text-sm leading-relaxed",
            whatsapp
              ? "border-white/10 bg-[#111b21] text-[#e9edef]"
              : "border-emerald-200/80 bg-background/80 text-foreground dark:border-emerald-800/60"
          )}
        >
          {text}
        </div>
      ) : null}
    </div>
  )
}

"use client"

import { useId, useMemo, useState } from "react"
import { ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"

interface CallTranscriptProps {
  transcript?: string | null
  /** Salesperson on this call. Shown on the green side. */
  ourName?: string | null
  /** Customer or lead. Shown on the other side. */
  theirName?: string | null
  /** WhatsApp call cards sit on a dark bubble. */
  tone?: "default" | "whatsapp"
  className?: string
}

interface TranscriptTurn {
  speaker: string
  text: string
}

function parseTurns(text: string): TranscriptTurn[] {
  const turns: TranscriptTurn[] = []
  for (const raw of text.split("\n")) {
    const line = raw.trim()
    if (!line) continue
    const match = line.match(/^([^:]{1,40}):\s+([\s\S]+)$/)
    if (match) {
      const speaker = match[1].trim()
      const body = match[2].trim()
      const previous = turns[turns.length - 1]
      if (previous && previous.speaker === speaker) {
        previous.text = `${previous.text} ${body}`
      } else {
        turns.push({ speaker, text: body })
      }
    } else if (turns.length > 0) {
      turns[turns.length - 1].text = `${turns[turns.length - 1].text} ${line}`
    } else {
      turns.push({ speaker: "", text: line })
    }
  }
  return turns
}

function isGeneric(speaker: string): boolean {
  const label = speaker.trim().toLowerCase()
  return (
    !label ||
    /^\d+$/.test(label) ||
    ["agent", "salesperson", "we", "speaker", "customer", "lead", "client"].includes(label)
  )
}

function matchesName(speaker: string, fullName?: string | null): boolean {
  const label = speaker.trim().toLowerCase()
  const full = (fullName || "").trim().toLowerCase()
  if (!label || !full || isGeneric(speaker)) return false
  if (label === full) return true
  return label === full.split(/\s+/)[0]
}

function isCustomerLabel(speaker: string): boolean {
  const label = speaker.trim().toLowerCase()
  return label === "customer" || label === "lead" || label === "client"
}

/** Right side is the salesperson. Left side is the lead. */
function ourSpeakers(turns: TranscriptTurn[], ourName?: string | null, theirName?: string | null): Set<string> {
  const speakers = [...new Set(turns.map((turn) => turn.speaker))]
  const ours = new Set<string>()
  const theirs = new Set<string>()

  for (const speaker of speakers) {
    const matchesUs = matchesName(speaker, ourName)
    const matchesThem = matchesName(speaker, theirName)
    if (matchesThem && !matchesUs) theirs.add(speaker)
    else if (matchesUs && !matchesThem) ours.add(speaker)
    else if (matchesThem && matchesUs) theirs.add(speaker)
    else if (isCustomerLabel(speaker)) theirs.add(speaker)
  }

  for (const speaker of speakers) {
    if (ours.has(speaker) || theirs.has(speaker)) continue
    if (ours.size > 0 && theirs.size === 0) theirs.add(speaker)
    else if (theirs.size > 0 && ours.size === 0) ours.add(speaker)
    else if (isCustomerLabel(speaker)) theirs.add(speaker)
    else ours.add(speaker)
  }
  return ours
}

function bubbleName(speaker: string, mine: boolean, ourName?: string | null, theirName?: string | null): string {
  const userName = (ourName || "").trim()
  const leadName = (theirName || "").trim()
  if (mine && matchesName(speaker, ourName) && userName) return userName
  if (!mine && matchesName(speaker, theirName) && leadName) return leadName
  if (isGeneric(speaker) || !speaker.trim()) {
    if (mine && userName) return userName
    if (!mine && leadName) return leadName
  }
  return speaker.trim() || (mine ? "Agent" : "Customer")
}

export function CallTranscript({ transcript, ourName, theirName, tone = "default", className }: CallTranscriptProps) {
  const text = String(transcript ?? "").trim()
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const turns = useMemo(() => parseTurns(text), [text])
  const ours = useMemo(() => ourSpeakers(turns, ourName, theirName), [turns, ourName, theirName])

  if (!text) return null

  const lineCount = turns.length || text.split("\n").filter((line) => line.trim()).length
  const whatsapp = tone === "whatsapp"
  const chat = turns.length > 0 && turns.some((turn) => turn.speaker)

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
            "mt-1 h-72 min-h-[8rem] max-h-[70vh] resize-y overflow-auto rounded-md border px-2 py-2 pb-4",
            whatsapp
              ? "border-white/10 bg-[#0b141a]"
              : "border-emerald-200/80 bg-emerald-50/40 dark:border-emerald-800/60 dark:bg-background/80"
          )}
        >
          {chat ? (
            <div className="flex flex-col gap-1.5">
              {turns.map((turn, index) => {
                const mine = ours.has(turn.speaker)
                const previous = index > 0 ? turns[index - 1] : null
                const showName = !previous || previous.speaker !== turn.speaker
                return (
                  <div key={`${turn.speaker}-${index}`} className={cn("flex", mine ? "justify-end" : "justify-start")}>
                    <div
                      className={cn(
                        "max-w-[85%] rounded-lg px-2.5 py-1.5 shadow-sm",
                        mine
                          ? "rounded-br-[4px] bg-[#005c4b] text-white"
                          : whatsapp
                            ? "rounded-bl-[4px] bg-[#202c33] text-[#e9edef]"
                            : "rounded-bl-[4px] border border-border/70 bg-white text-foreground dark:bg-zinc-900"
                      )}
                    >
                      {showName ? (
                        <p
                          className={cn(
                            "mb-0.5 text-[11px] font-semibold leading-none",
                            mine ? "text-emerald-200" : "text-emerald-700 dark:text-emerald-300"
                          )}
                        >
                          {bubbleName(turn.speaker, mine, ourName, theirName)}
                        </p>
                      ) : null}
                      <p className="text-sm leading-snug whitespace-pre-wrap break-words">{turn.text}</p>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className={cn("whitespace-pre-wrap text-sm leading-relaxed", whatsapp ? "text-[#e9edef]" : "text-foreground")}>
              {text}
            </p>
          )}
        </div>
      ) : null}
    </div>
  )
}

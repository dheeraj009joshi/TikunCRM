import type { SalesBossMiss } from "@/services/sales-boss-service"

const OBJECTION_LABELS: Record<string, string> = {
  credit_fear: "Credit worry",
  down_payment_fear: "Down payment worry",
  work_time: "Work or time",
  license_plates: "License or plates",
  co_buyer: "Needs a co-buyer",
  distance: "Distance",
  identity_spam: "Does not trust the caller",
  spouse: "Needs to talk to a spouse",
  already_bought: "May have already bought",
  callback_stall: "Wants a callback instead of a visit",
}

const EVENT_LABELS: Record<string, string> = {
  call: "Call",
  call_transcript: "Call",
  appointment_no_show: "No-show",
  appointment_set: "Appointment set",
  showroom_checkout: "Showroom visit",
  sms: "Text",
}

function clean(value?: string | null): string {
  return (value || "").replace(/\s+/g, " ").trim()
}

function sameText(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

export function missTitle(miss: SalesBossMiss): string {
  const title = clean(miss.title)
  const detail = clean(miss.detail)
  if (title && detail && !sameText(title, detail) && detail.toLowerCase().startsWith(title.toLowerCase())) {
    return title
  }
  return title || detail || "Missed step"
}

export function missDetail(miss: SalesBossMiss): string | null {
  const title = clean(miss.title)
  const detail = clean(miss.detail)
  if (!detail) return null
  if (!title || sameText(title, detail)) return null
  if (detail.toLowerCase().startsWith(title.toLowerCase())) {
    const rest = detail.slice(title.length).replace(/^[:.\-\s]+/, "").trim()
    return rest || null
  }
  return detail
}

export function uniqueMisses(misses: SalesBossMiss[]): SalesBossMiss[] {
  const seen = new Set<string>()
  const out: SalesBossMiss[] = []
  for (const miss of misses || []) {
    const key = `${missTitle(miss)}|${missDetail(miss) || ""}`.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(miss)
  }
  return out
}

export function objectionLabel(value: string): string {
  const key = clean(value).toLowerCase().replace(/\s+/g, "_")
  return OBJECTION_LABELS[key] || clean(value)
}

export function eventLabel(value?: string | null): string {
  if (!value) return "Call"
  return EVENT_LABELS[value] || value.replaceAll("_", " ")
}

export function scoreLabel(score: number): string {
  return `${Math.round(score)} / 100`
}

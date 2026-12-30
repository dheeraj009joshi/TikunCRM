const TABLE_LABELS: Record<string, string> = {
  leads: "leads",
  customers: "customers",
  activities: "activity records",
  showroom_visits: "showroom visits",
  appointments: "appointments",
  sms_logs: "texts",
  whatsapp_logs: "WhatsApp messages",
  call_logs: "calls",
  follow_ups: "follow-ups",
  lead_stages: "pipeline stages",
  lead_stip_documents: "stip documents",
  customer_stip_documents: "customer stip documents",
}

const TOOL_FALLBACK: Record<string, string> = {
  search_leads: "Searched leads",
  search_crm_content: "Searched notes and activities",
  rank_leads_to_call: "Ranked who to call",
  list_stages: "Checked pipeline stages",
  list_team: "Looked up the team",
  list_salespersons: "Looked up the team",
  assign_leads: "Prepared an assignment",
  update_lead_stages: "Prepared a stage change",
  create_follow_ups: "Prepared follow-ups",
  add_lead_notes: "Prepared a note",
  crm_stats: "Counted CRM records",
  analyze_lead_notes: "Counted leads from notes",
  search_appointments: "Checked appointments",
  search_follow_ups: "Checked follow-ups",
  campaign_performance: "Checked campaigns",
  query_database: "Read CRM data",
  get_lead_timeline: "Read a lead timeline",
  get_call_transcript: "Read a call transcript",
  get_conversation_thread: "Read texts and WhatsApp",
  inspect_lead_situations: "Read notes, texts, and calls",
}

function asText(value: unknown) {
  return typeof value === "string" ? value.trim() : ""
}

function joinBits(bits: Array<string | null | undefined>) {
  return bits.filter(Boolean).join(" ")
}

function humanizeSql(sql: string) {
  const lower = sql.toLowerCase()
  const tables = [...lower.matchAll(/\b(?:from|join)\s+([a-z_]+)/g)]
    .map((match) => match[1])
    .filter((table) => table in TABLE_LABELS)
  const uniqueTables = [...new Set(tables)]
  const tableText =
    uniqueTables.map((table) => TABLE_LABELS[table]).join(" and ") || "CRM records"

  let action = `Looked up ${tableText}`
  if ((/\bcount\s*\(/.test(lower) && /\bgroup\s+by\b/.test(lower)) || (/case\s+when/.test(lower) && /down_payment/.test(lower))) {
    action = `Grouped ${tableText}`
  } else if (/\bcount\s*\(/.test(lower)) {
    action = `Counted ${tableText}`
  } else if (/\blimit\s+\d+/.test(lower) && /(left\s*\(|sample|distinct)/.test(lower)) {
    action = `Sampled ${tableText}`
  }

  const details: string[] = []
  if (/status_changed/.test(lower)) details.push("for stage changes")
  if (/interested_at/.test(lower)) details.push("that were marked Interested")
  if (/interested_hist|were_interested|status_changed/.test(lower) && /interested/.test(lower)) {
    details.push("from Interested stage history")
  }
  if (/stage_id/.test(lower) && /interested/.test(lower)) {
    details.push("and compared them with the current Interested stage")
  }
  if (/down_payment/.test(lower) && /case\s+when/.test(lower)) {
    details.push("by down payment range")
  } else if (/down_payment/.test(lower)) {
    details.push("using down payment")
  }
  if (/showroom_visits/.test(lower) && /outcome/.test(lower)) {
    details.push("by visit outcome")
  }
  if (/checked_in_at/.test(lower)) details.push("that checked in")
  if (/\boutcome\b/.test(lower) && /\bleads\b/.test(lower) && !/showroom_visits/.test(lower)) {
    details.push("including sold or lost outcomes")
  }
  if (/created_at/.test(lower) && /(yesterday|current_date|interval)/.test(lower)) {
    details.push("for the requested dates")
  }
  if (/sms_logs|whatsapp_logs/.test(lower)) details.push("from the message logs")
  if (/call_logs/.test(lower)) details.push("from the call log")

  return joinBits([action, details.join(", ")])
}

function describeFilters(args?: Record<string, unknown>) {
  if (!args) return ""
  const filters =
    args.filters && typeof args.filters === "object"
      ? (args.filters as Record<string, unknown>)
      : args
  const bits: string[] = []
  if (asText(filters.period) || asText(args.period)) {
    bits.push(`from ${asText(filters.period) || asText(args.period)}`)
  }
  if (asText(filters.stage) || asText(args.stage)) {
    bits.push(`in ${asText(filters.stage) || asText(args.stage)}`)
  }
  if (asText(filters.source) || asText(args.source)) {
    bits.push(`from ${asText(filters.source) || asText(args.source)}`)
  }
  if (asText(filters.search) || asText(args.search) || asText(args.query)) {
    bits.push(`matching ${asText(filters.search) || asText(args.search) || asText(args.query)}`)
  }
  if (asText(args.topic)) bits.push(`about ${asText(args.topic)}`)
  if (Array.isArray(args.lead_ids) && args.lead_ids.length) {
    bits.push(`for ${args.lead_ids.length} lead${args.lead_ids.length === 1 ? "" : "s"}`)
  }
  return bits.join(" ")
}

export function humanizeToolCall(
  name: string,
  args?: Record<string, unknown>,
  summary?: string,
  running?: boolean
) {
  let line = TOOL_FALLBACK[name] || name.replace(/_/g, " ")
  if (name === "query_database") {
    const sql = asText(args?.sql) || asText(args?.query)
    line = sql ? humanizeSql(sql) : "Read CRM data"
  } else {
    const filters = describeFilters(args)
    if (filters) line = `${line} ${filters}`
  }
  if (running) return `${line}…`
  if (summary) return `${line} · ${readableSummary(summary)}`
  return line
}

function readableSummary(summary: string) {
  return summary.replace(/\b1 rows\b/g, "1 row")
}

export function internalToolText(args?: Record<string, unknown>) {
  if (!args || !Object.keys(args).length) return ""
  const sql = asText(args.sql) || asText(args.query)
  if (sql && Object.keys(args).every((key) => key === "sql" || key === "query")) {
    return sql
  }
  try {
    return JSON.stringify(args, null, 2)
  } catch {
    return ""
  }
}

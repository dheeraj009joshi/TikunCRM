import apiClient from "@/lib/api-client"

export interface SalesBossReviewBrief {
  id: string
  lead_id?: string | null
  lead_name?: string | null
  agent_id?: string | null
  agent_name?: string | null
  event_type: string
  language: string
  score: number
  status: string
  summary?: string | null
  miss_count: number
  created_at: string
}

export interface SalesBossMiss {
  id?: string
  level?: string
  title?: string
  title_es?: string
  detail?: string
}

export interface SalesBossReviewDetail extends SalesBossReviewBrief {
  event_id: string
  next_line_en?: string | null
  next_line_es?: string | null
  misses: SalesBossMiss[]
  scorecard_results: Array<{ id: string; label?: string; label_es?: string; passed: boolean; level?: string }>
  hidden_objections: string[]
  facts: Record<string, unknown>
  acknowledged_at?: string | null
}

export interface SalesBossOverview {
  open_reviews: number
  my_open_reviews: number
  pending_proposals: number
  avg_score?: number | null
  playbook_version?: number | null
  team: Array<{ agent_id?: string | null; agent_name: string; reviews: number; avg_score: number; open: number }>
  recent: SalesBossReviewBrief[]
}

export interface SalesBossPlaybook {
  id: string
  dealership_id: string
  version: number
  instructions: string
  scorecard: Array<Record<string, unknown>>
  examples: Array<Record<string, unknown>>
  is_active: boolean
  source: string
  created_at: string
}

export interface SalesBossProposal {
  id: string
  status: string
  reason: string
  proposed_instructions: string
  proposed_examples: Array<Record<string, unknown>>
  review_id?: string | null
  session_id?: string | null
  created_at: string
  current_instructions?: string | null
  current_version?: number | null
}

export interface SalesBossPlaygroundSession {
  id: string
  title: string
  review_id?: string | null
  created_at: string
  updated_at: string
  messages: Array<{ id: string; role: string; content: string; created_at: string }>
  pending_proposal_id?: string | null
}

export const SalesBossService = {
  overview: () => apiClient.get<SalesBossOverview>("/sales-boss/overview").then((r) => r.data),
  reviews: (params?: { mine?: boolean; lead_id?: string }) =>
    apiClient.get<SalesBossReviewBrief[]>("/sales-boss/reviews", { params }).then((r) => r.data),
  review: (id: string) => apiClient.get<SalesBossReviewDetail>(`/sales-boss/reviews/${id}`).then((r) => r.data),
  leadReviews: (leadId: string) =>
    apiClient.get<SalesBossReviewDetail[]>(`/sales-boss/leads/${leadId}/reviews`).then((r) => r.data),
  ack: (id: string) => apiClient.post<SalesBossReviewDetail>(`/sales-boss/reviews/${id}/ack`).then((r) => r.data),
  correct: (id: string, note: string) =>
    apiClient.post<SalesBossProposal>(`/sales-boss/reviews/${id}/correct`, { note }).then((r) => r.data),
  playbook: () => apiClient.get<SalesBossPlaybook>("/sales-boss/playbook").then((r) => r.data),
  updatePlaybook: (instructions: string) =>
    apiClient.put<SalesBossPlaybook>("/sales-boss/playbook", { instructions }).then((r) => r.data),
  proposals: () => apiClient.get<SalesBossProposal[]>("/sales-boss/proposals").then((r) => r.data),
  approve: (id: string) => apiClient.post<SalesBossProposal>(`/sales-boss/proposals/${id}/approve`).then((r) => r.data),
  reject: (id: string) => apiClient.post<SalesBossProposal>(`/sales-boss/proposals/${id}/reject`).then((r) => r.data),
  createSession: (review_id?: string) =>
    apiClient.post<SalesBossPlaygroundSession>("/sales-boss/playground/sessions", { review_id }).then((r) => r.data),
  session: (id: string) =>
    apiClient.get<SalesBossPlaygroundSession>(`/sales-boss/playground/sessions/${id}`).then((r) => r.data),
  send: (id: string, content: string) =>
    apiClient
      .post<SalesBossPlaygroundSession>(`/sales-boss/playground/sessions/${id}/messages`, { content }, { timeout: 180_000 })
      .then((r) => r.data),
  scan: () => apiClient.post<{ scored: number }>("/sales-boss/scan", {}, { timeout: 180_000 }).then((r) => r.data),
}

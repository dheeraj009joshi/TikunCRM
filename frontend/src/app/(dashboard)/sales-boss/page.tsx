"use client"

import * as React from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { Loader2, Sparkles } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { useRole } from "@/hooks/use-role"
import {
  SalesBossOverview,
  SalesBossPlaybook,
  SalesBossPlaygroundSession,
  SalesBossProposal,
  SalesBossReviewBrief,
  SalesBossReviewDetail,
  SalesBossService,
} from "@/services/sales-boss-service"

export default function SalesBossPage() {
  const searchParams = useSearchParams()
  const { isDealershipAdmin, isSuperAdmin } = useRole()
  const isManager = isDealershipAdmin || isSuperAdmin
  const [tab, setTab] = React.useState("inbox")
  const [overview, setOverview] = React.useState<SalesBossOverview | null>(null)
  const [reviews, setReviews] = React.useState<SalesBossReviewBrief[]>([])
  const [selected, setSelected] = React.useState<SalesBossReviewDetail | null>(null)
  const [playbook, setPlaybook] = React.useState<SalesBossPlaybook | null>(null)
  const [proposals, setProposals] = React.useState<SalesBossProposal[]>([])
  const [session, setSession] = React.useState<SalesBossPlaygroundSession | null>(null)
  const [draft, setDraft] = React.useState("")
  const [playbookDraft, setPlaybookDraft] = React.useState("")
  const [correction, setCorrection] = React.useState("")
  const [loading, setLoading] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const load = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [ov, rows, book] = await Promise.all([
        SalesBossService.overview(),
        SalesBossService.reviews({ mine: !isManager }),
        SalesBossService.playbook(),
      ])
      setOverview(ov)
      setReviews(rows)
      setPlaybook(book)
      setPlaybookDraft(book.instructions)
      if (isManager) {
        setProposals(await SalesBossService.proposals())
      }
      const reviewId = searchParams.get("review")
      if (reviewId) {
        setSelected(await SalesBossService.review(reviewId))
        setTab("inbox")
      }
    } catch (err) {
      setError("Sales Boss could not load. Confirm the database migration ran and you are signed in.")
    } finally {
      setLoading(false)
    }
  }, [isManager, searchParams])

  React.useEffect(() => {
    load()
  }, [load])

  const openReview = async (id: string) => {
    setSelected(await SalesBossService.review(id))
  }

  const startPlayground = async (reviewId?: string) => {
    setBusy(true)
    try {
      const created = await SalesBossService.createSession(reviewId)
      setSession(created)
      setTab("playground")
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center text-muted-foreground">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Loading Sales Boss
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight">
            <Sparkles className="h-7 w-7 text-violet-600" />
            Sales Boss
          </h1>
          <p className="text-muted-foreground">
            Coach misses after real calls, confirm visits, and train the playbook in the playground.
          </p>
        </div>
        {isManager ? (
          <div className="flex gap-2">
            <Button variant="outline" disabled={busy} onClick={() => SalesBossService.scan().then(load)}>
              Score recent calls
            </Button>
            <Button disabled={busy} onClick={() => startPlayground(selected?.id)}>
              Open playground
            </Button>
          </div>
        ) : null}
      </div>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <div className="grid gap-3 sm:grid-cols-4">
        <Metric label="Open reviews" value={overview?.open_reviews ?? 0} />
        <Metric label="My open" value={overview?.my_open_reviews ?? 0} />
        <Metric label="Average score" value={overview?.avg_score ?? "—"} />
        <Metric label="Playbook" value={overview?.playbook_version ? `v${overview.playbook_version}` : "—"} />
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="inbox">Inbox</TabsTrigger>
          {isManager ? <TabsTrigger value="playground">Playground</TabsTrigger> : null}
          {isManager ? <TabsTrigger value="playbook">Playbook</TabsTrigger> : null}
          {isManager ? <TabsTrigger value="team">Team</TabsTrigger> : null}
        </TabsList>

        <TabsContent value="inbox" className="grid gap-4 lg:grid-cols-[320px_1fr]">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Coaching inbox</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {reviews.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No scored calls yet. After a connected call transcript is ready, Sales Boss will add a review here.
                </p>
              ) : (
                reviews.map((review) => (
                  <button
                    key={review.id}
                    type="button"
                    onClick={() => openReview(review.id)}
                    className="w-full rounded-md border p-3 text-left hover:bg-accent"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{review.lead_name || "Lead"}</span>
                      <Badge variant="outline">{Math.round(review.score)}</Badge>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{review.summary}</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {review.agent_name || "Agent"} · {review.event_type.replaceAll("_", " ")} · {review.miss_count} misses
                    </p>
                  </button>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{selected ? selected.lead_name : "Review"}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {!selected ? (
                <p className="text-sm text-muted-foreground">Select a review to see the miss, hidden objection, and next line.</p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Badge>{Math.round(selected.score)}</Badge>
                    <Badge variant="outline">{selected.status}</Badge>
                    <Badge variant="outline">{selected.language.toUpperCase()}</Badge>
                    {selected.lead_id ? (
                      <Button asChild variant="link" size="sm">
                        <Link href={`/leads/${selected.lead_id}`}>Open lead</Link>
                      </Button>
                    ) : null}
                  </div>
                  <p>{selected.summary}</p>
                  {selected.hidden_objections.length > 0 ? (
                    <p className="text-sm">
                      Hidden objections: {selected.hidden_objections.join(", ")}
                    </p>
                  ) : null}
                  <div className="space-y-2">
                    {selected.misses.map((miss, index) => (
                      <div key={`${miss.id}-${index}`} className="rounded-md border p-3">
                        <p className="font-medium">{selected.language === "es" ? miss.title_es || miss.title : miss.title}</p>
                        <p className="text-sm text-muted-foreground">{miss.detail}</p>
                      </div>
                    ))}
                  </div>
                  {selected.scorecard_results.length > 0 ? (
                    <div className="grid gap-1 sm:grid-cols-2">
                      {selected.scorecard_results.map((row) => (
                        <p key={row.id} className="text-sm">
                          {row.passed ? "✓" : "✗"} {selected.language === "es" ? row.label_es || row.label : row.label}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  <div className="rounded-md bg-violet-50 p-3 text-sm dark:bg-violet-950/30">
                    <p className="font-medium">Next line</p>
                    <p>{selected.language === "es" ? selected.next_line_es : selected.next_line_en}</p>
                    {selected.language === "es" && selected.next_line_en ? (
                      <p className="mt-1 text-muted-foreground">{selected.next_line_en}</p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      onClick={() => SalesBossService.ack(selected.id).then(setSelected)}
                    >
                      Mark coached
                    </Button>
                    {isManager ? (
                      <Button variant="outline" onClick={() => startPlayground(selected.id)}>
                        Train from this call
                      </Button>
                    ) : null}
                  </div>
                  <div className="space-y-2">
                    <Textarea
                      value={correction}
                      onChange={(e) => setCorrection(e.target.value)}
                      placeholder="Correct the coach. Example: On Spanish calls, 'qué requisitos piden' is credit fear."
                    />
                    <Button
                      disabled={!correction.trim()}
                      onClick={async () => {
                        await SalesBossService.correct(selected.id, correction.trim())
                        setCorrection("")
                        await load()
                      }}
                    >
                      Send correction for approval
                    </Button>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {isManager ? (
          <TabsContent value="playground" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Manager playground</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Push Sales Boss on Spanish customers and Carvamonos process. It drafts a playbook update. The live coach changes only after you approve.
                </p>
                {!session ? (
                  <Button onClick={() => startPlayground()}>Start a training chat</Button>
                ) : (
                  <>
                    <div className="max-h-[420px] space-y-2 overflow-y-auto rounded-md border p-3">
                      {session.messages.map((message) => (
                        <div
                          key={message.id}
                          className={message.role === "user" ? "ml-8 rounded-md bg-primary/10 p-2" : "mr-8 rounded-md bg-muted p-2"}
                        >
                          <p className="text-[11px] uppercase text-muted-foreground">{message.role}</p>
                          <p className="whitespace-pre-wrap text-sm">{message.content}</p>
                        </div>
                      ))}
                    </div>
                    <Textarea
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder="Example: If they say 'qué requisitos piden', treat it as credit fear and coach the document list plus a visit time."
                    />
                    <Button
                      disabled={busy || !draft.trim()}
                      onClick={async () => {
                        setBusy(true)
                        try {
                          const updated = await SalesBossService.send(session.id, draft.trim())
                          setSession(updated)
                          setDraft("")
                          setProposals(await SalesBossService.proposals())
                        } finally {
                          setBusy(false)
                        }
                      }}
                    >
                      {busy ? "Sales Boss is learning..." : "Send"}
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>
            <ProposalList
              proposals={proposals}
              onApprove={async (id) => {
                await SalesBossService.approve(id)
                await load()
              }}
              onReject={async (id) => {
                await SalesBossService.reject(id)
                await load()
              }}
            />
          </TabsContent>
        ) : null}

        {isManager ? (
          <TabsContent value="playbook" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Live playbook v{playbook?.version}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <Textarea className="min-h-[320px] font-mono text-sm" value={playbookDraft} onChange={(e) => setPlaybookDraft(e.target.value)} />
                <Button
                  onClick={async () => {
                    const updated = await SalesBossService.updatePlaybook(playbookDraft)
                    setPlaybook(updated)
                    setPlaybookDraft(updated.instructions)
                  }}
                >
                  Save new version
                </Button>
              </CardContent>
            </Card>
          </TabsContent>
        ) : null}

        {isManager ? (
          <TabsContent value="team">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Team coaching</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {(overview?.team || []).map((row) => (
                  <div key={row.agent_id || row.agent_name} className="flex items-center justify-between rounded-md border p-3">
                    <div>
                      <p className="font-medium">{row.agent_name}</p>
                      <p className="text-xs text-muted-foreground">{row.reviews} reviews · {row.open} open</p>
                    </div>
                    <Badge variant="outline">{row.avg_score}</Badge>
                  </div>
                ))}
              </CardContent>
            </Card>
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  )
}

function Metric({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-2xl font-semibold">{value}</p>
      </CardContent>
    </Card>
  )
}

function ProposalList({
  proposals,
  onApprove,
  onReject,
}: {
  proposals: SalesBossProposal[]
  onApprove: (id: string) => Promise<void>
  onReject: (id: string) => Promise<void>
}) {
  if (proposals.length === 0) {
    return <p className="text-sm text-muted-foreground">No pending playbook updates.</p>
  }
  return (
    <div className="space-y-3">
      {proposals.map((proposal) => (
        <Card key={proposal.id}>
          <CardHeader>
            <CardTitle className="text-base">Proposed playbook update</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm">{proposal.reason}</p>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">
              {proposal.proposed_instructions}
            </pre>
            <div className="flex gap-2">
              <Button onClick={() => onApprove(proposal.id)}>Approve and make live</Button>
              <Button variant="outline" onClick={() => onReject(proposal.id)}>
                Reject
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

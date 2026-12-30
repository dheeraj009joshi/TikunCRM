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
  eventLabel,
  missDetail,
  missTitle,
  objectionLabel,
  scoreLabel,
  uniqueMisses,
} from "@/components/sales-boss/review-display"
import {
  SalesBossOverview,
  SalesBossPlaybook,
  SalesBossPlaygroundSession,
  SalesBossProposal,
  SalesBossReviewBrief,
  SalesBossReviewDetail,
  SalesBossService,
} from "@/services/sales-boss-service"

const PLAYGROUND_EXAMPLES = [
  "If the customer asks what documents they need, treat it as credit worry and lock a visit.",
  "A voicemail must include the agent name, one store, and a callback time.",
  "If they say they will call tomorrow, still lock a day, hour, and one store.",
]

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

  const misses = selected ? uniqueMisses(selected.misses) : []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight">
            <Sparkles className="h-7 w-7 text-violet-600" />
            Sales Boss
          </h1>
          <p className="text-muted-foreground">
            After a real call, Sales Boss says what happened, what was missed, and what to say next.
          </p>
        </div>
        {isManager ? (
          <div className="flex gap-2">
            <Button variant="outline" disabled={busy} onClick={() => SalesBossService.scan().then(load)}>
              Review recent calls
            </Button>
            <Button disabled={busy} onClick={() => startPlayground(selected?.id)}>
              Train Sales Boss
            </Button>
          </div>
        ) : null}
      </div>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <div className="grid gap-3 sm:grid-cols-4">
        <Metric label="Calls to review" value={overview?.open_reviews ?? 0} />
        <Metric label="Assigned to me" value={overview?.my_open_reviews ?? 0} />
        <Metric label="Average score" value={overview?.avg_score ?? "—"} />
        <Metric label="Coach rules" value={overview?.playbook_version ? `v${overview.playbook_version}` : "—"} />
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="inbox">Calls</TabsTrigger>
          {isManager ? <TabsTrigger value="playground">Train</TabsTrigger> : null}
          {isManager ? <TabsTrigger value="playbook">Rules</TabsTrigger> : null}
          {isManager ? <TabsTrigger value="team">Team</TabsTrigger> : null}
        </TabsList>

        <TabsContent value="inbox" className="grid gap-4 lg:grid-cols-[300px_1fr]">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Reviewed calls</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {reviews.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No calls reviewed yet. After a connected call transcript is ready, it will show up here.
                </p>
              ) : (
                reviews.map((review) => (
                  <button
                    key={review.id}
                    type="button"
                    onClick={() => openReview(review.id)}
                    className={`w-full rounded-md border p-3 text-left hover:bg-accent ${
                      selected?.id === review.id ? "border-violet-400 bg-violet-50/60" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{review.lead_name || "Lead"}</span>
                      <Badge variant="outline">{scoreLabel(review.score)}</Badge>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{review.summary}</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {review.agent_name || "Agent"} · {eventLabel(review.event_type)}
                    </p>
                  </button>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{selected ? selected.lead_name : "Call review"}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              {!selected ? (
                <p className="text-sm text-muted-foreground">Pick a call on the left to see what happened and what to say next.</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge>{scoreLabel(selected.score)}</Badge>
                    <Badge variant="outline">{selected.language === "es" ? "Spanish call" : "English call"}</Badge>
                    {selected.lead_id ? (
                      <Button asChild variant="link" size="sm">
                        <Link href={`/leads/${selected.lead_id}`}>Open lead</Link>
                      </Button>
                    ) : null}
                  </div>

                  <section className="space-y-1">
                    <h2 className="text-sm font-semibold">What happened</h2>
                    <p className="text-sm leading-6">{selected.summary}</p>
                  </section>

                  {selected.hidden_objections.length > 0 ? (
                    <section className="space-y-2">
                      <h2 className="text-sm font-semibold">What the customer may be worried about</h2>
                      <ul className="list-disc space-y-1 pl-5 text-sm">
                        {selected.hidden_objections.map((item) => (
                          <li key={item}>{objectionLabel(item)}</li>
                        ))}
                      </ul>
                    </section>
                  ) : null}

                  {misses.length > 0 ? (
                    <section className="space-y-2">
                      <h2 className="text-sm font-semibold">What was missed</h2>
                      <ol className="space-y-2">
                        {misses.map((miss, index) => {
                          const detail = missDetail(miss)
                          return (
                            <li key={`${miss.id || missTitle(miss)}-${index}`} className="rounded-md border p-3">
                              <p className="text-sm font-medium">{missTitle(miss)}</p>
                              {detail ? <p className="mt-1 text-sm text-muted-foreground">{detail}</p> : null}
                            </li>
                          )
                        })}
                      </ol>
                    </section>
                  ) : null}

                  {selected.scorecard_results.length > 0 ? (
                    <section className="space-y-2">
                      <h2 className="text-sm font-semibold">Call checklist</h2>
                      <div className="grid gap-1 sm:grid-cols-2">
                        {selected.scorecard_results.map((row) => (
                          <p key={row.id} className="text-sm">
                            {row.passed ? "Done" : "Missed"} · {row.label || row.id}
                          </p>
                        ))}
                      </div>
                    </section>
                  ) : null}

                  <section className="rounded-md bg-violet-50 p-4 text-sm dark:bg-violet-950/30">
                    <h2 className="font-semibold">Say this next</h2>
                    <p className="mt-2 leading-6">
                      {selected.language === "es" ? selected.next_line_es || selected.next_line_en : selected.next_line_en}
                    </p>
                    {selected.language === "es" && selected.next_line_en ? (
                      <p className="mt-2 text-muted-foreground">English: {selected.next_line_en}</p>
                    ) : null}
                  </section>

                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      onClick={() => SalesBossService.ack(selected.id).then(setSelected)}
                    >
                      Done reviewing
                    </Button>
                    {isManager ? (
                      <Button variant="outline" onClick={() => startPlayground(selected.id)}>
                        Teach from this call
                      </Button>
                    ) : null}
                  </div>

                  <section className="space-y-2">
                    <h2 className="text-sm font-semibold">If this coaching is wrong</h2>
                    <Textarea
                      value={correction}
                      onChange={(e) => setCorrection(e.target.value)}
                      placeholder="Example: On Spanish calls, asking what documents they need is credit worry. Coach the document list and a visit time."
                    />
                    <Button
                      disabled={!correction.trim()}
                      onClick={async () => {
                        await SalesBossService.correct(selected.id, correction.trim())
                        setCorrection("")
                        await load()
                      }}
                    >
                      Send for approval
                    </Button>
                  </section>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {isManager ? (
          <TabsContent value="playground" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Train Sales Boss</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm leading-6 text-muted-foreground">
                  Tell Sales Boss how you want calls coached. Write the rule, when it applies, and the line the agent should use.
                  It will draft a rule change. The live coach changes only after you approve that draft.
                </p>
                {!session ? (
                  <Button onClick={() => startPlayground()}>Start training</Button>
                ) : (
                  <>
                    <div className="max-h-[420px] space-y-2 overflow-y-auto rounded-md border p-3">
                      {session.messages.map((message) => (
                        <div
                          key={message.id}
                          className={message.role === "user" ? "ml-8 rounded-md bg-primary/10 p-2" : "mr-8 rounded-md bg-muted p-2"}
                        >
                          <p className="text-[11px] uppercase text-muted-foreground">
                            {message.role === "user" ? "You" : "Sales Boss"}
                          </p>
                          <p className="whitespace-pre-wrap text-sm">{message.content}</p>
                        </div>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {PLAYGROUND_EXAMPLES.map((example) => (
                        <Button key={example} type="button" variant="outline" size="sm" onClick={() => setDraft(example)}>
                          {example}
                        </Button>
                      ))}
                    </div>
                    <Textarea
                      className="min-h-[120px]"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder={
                        "Write the coaching rule in plain language.\n" +
                        "Include: when it happens, what the agent missed, and the Spanish line they should say.\n" +
                        "Example: If a voicemail only says Atlanta and no store, coach the agent to leave their name, Toyota Morrow or Ford Duluth, the address, and a callback time."
                      }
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
                <CardTitle className="text-base">Live coach rules v{playbook?.version}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  These are the rules Sales Boss uses on every call. Save a new version only if you want the change live now.
                </p>
                <Textarea className="min-h-[320px] text-sm" value={playbookDraft} onChange={(e) => setPlaybookDraft(e.target.value)} />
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
                <CardTitle className="text-base">Team scores</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {(overview?.team || []).map((row) => (
                  <div key={row.agent_id || row.agent_name} className="flex items-center justify-between rounded-md border p-3">
                    <div>
                      <p className="font-medium">{row.agent_name}</p>
                      <p className="text-xs text-muted-foreground">{row.reviews} calls · {row.open} still open</p>
                    </div>
                    <Badge variant="outline">{scoreLabel(row.avg_score)}</Badge>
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
    return <p className="text-sm text-muted-foreground">No rule changes waiting for approval.</p>
  }
  return (
    <div className="space-y-3">
      {proposals.map((proposal) => (
        <Card key={proposal.id}>
          <CardHeader>
            <CardTitle className="text-base">Rule change waiting for approval</CardTitle>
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

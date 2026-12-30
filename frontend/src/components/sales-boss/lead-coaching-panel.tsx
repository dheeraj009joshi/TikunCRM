"use client"

import * as React from "react"
import Link from "next/link"
import { Sparkles } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { missTitle } from "@/components/sales-boss/review-display"
import { SalesBossService, SalesBossReviewDetail } from "@/services/sales-boss-service"

export function LeadSalesBossPanel({ leadId }: { leadId: string }) {
  const [reviews, setReviews] = React.useState<SalesBossReviewDetail[]>([])

  React.useEffect(() => {
    let cancelled = false
    SalesBossService.leadReviews(leadId)
      .then((rows) => {
        if (!cancelled) setReviews(rows)
      })
      .catch(() => {
        if (!cancelled) setReviews([])
      })
    return () => {
      cancelled = true
    }
  }, [leadId])

  const latest = reviews[0]
  if (!latest) return null

  const nextLine = latest.language === "es" ? latest.next_line_es : latest.next_line_en

  return (
    <Card className="border-violet-200/80 shadow-sm">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between text-sm">
          <span className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-violet-600" />
            Sales Boss
          </span>
          <Badge variant="outline">{Math.round(latest.score)}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <p className="text-muted-foreground">{latest.summary}</p>
        {latest.misses.slice(0, 3).map((miss, index) => (
          <p key={`${miss.id || miss.title}-${index}`} className="text-foreground">
            {missTitle(miss)}
          </p>
        ))}
        {nextLine ? (
          <p className="rounded-md bg-violet-50 p-2 text-violet-950 dark:bg-violet-950/30 dark:text-violet-100">
            {nextLine}
          </p>
        ) : null}
        <Button asChild variant="outline" size="sm" className="w-full">
          <Link href={`/sales-boss?review=${latest.id}`}>Open coaching</Link>
        </Button>
      </CardContent>
    </Card>
  )
}

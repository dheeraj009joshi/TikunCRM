"use client"

import * as React from "react"
import Link from "next/link"
import { cn } from "@/lib/utils"

/** Lightweight markdown for Copilot replies (bold, lists, tables, links). */
export function AiMessageContent({
  content,
  className,
}: {
  content: string
  className?: string
}) {
  const blocks = React.useMemo(() => parseBlocks(content), [content])

  return (
    <div className={cn("space-y-3 text-[15px] leading-7 text-foreground", className)}>
      {blocks.map((block, i) => {
        if (block.type === "paragraph") {
          return (
            <p key={i} className="whitespace-pre-wrap">
              {renderInline(block.text)}
            </p>
          )
        }
        if (block.type === "ul") {
          return (
            <ul key={i} className="list-disc space-y-1 pl-5">
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item)}</li>
              ))}
            </ul>
          )
        }
        if (block.type === "ol") {
          return (
            <ol key={i} className="list-decimal space-y-1 pl-5">
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item)}</li>
              ))}
            </ol>
          )
        }
        return (
          <div key={i} className="overflow-x-auto rounded-md border">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b bg-muted/40">
                  {block.headers.map((header, j) => (
                    <th key={j} className="px-3 py-2 font-medium text-muted-foreground">
                      {renderInline(header)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r} className="border-t">
                    {row.map((cell, c) => (
                      <td key={c} className="px-3 py-2 align-top">
                        {renderInline(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
    </div>
  )
}

type Block =
  | { type: "paragraph"; text: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "table"; headers: string[]; rows: string[][] }

function isTableDivider(line: string) {
  return /^\|?[\s:-]+\|[\s|:-]*\|?$/.test(line.trim())
}

function splitTableRow(line: string) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim())
}

function parseBlocks(content: string): Block[] {
  const lines = content.split("\n")
  const blocks: Block[] = []
  let paragraph: string[] = []
  let list: { type: "ul" | "ol"; items: string[] } | null = null

  const flushParagraph = () => {
    const text = paragraph.join("\n").trim()
    if (text) blocks.push({ type: "paragraph", text })
    paragraph = []
  }

  const flushList = () => {
    if (list && list.items.length) blocks.push(list)
    list = null
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    const line = raw.trimEnd()
    const trimmed = line.trim()
    const ul = /^[-*•]\s+(.+)/.exec(trimmed)
    const ol = /^\d+[.)]\s+(.+)/.exec(trimmed)
    const next = lines[i + 1]?.trim() || ""

    if (trimmed.includes("|") && isTableDivider(next)) {
      flushParagraph()
      flushList()
      const headers = splitTableRow(trimmed)
      const rows: string[][] = []
      i += 1
      while (i + 1 < lines.length && lines[i + 1].includes("|")) {
        i += 1
        rows.push(splitTableRow(lines[i]))
      }
      blocks.push({ type: "table", headers, rows })
      continue
    }

    if (ul) {
      flushParagraph()
      if (!list || list.type !== "ul") {
        flushList()
        list = { type: "ul", items: [] }
      }
      list.items.push(ul[1])
      continue
    }
    if (ol) {
      flushParagraph()
      if (!list || list.type !== "ol") {
        flushList()
        list = { type: "ol", items: [] }
      }
      list.items.push(ol[1])
      continue
    }

    flushList()
    if (trimmed === "") {
      flushParagraph()
    } else {
      paragraph.push(line)
    }
  }

  flushList()
  flushParagraph()
  return blocks.length ? blocks : [{ type: "paragraph", text: content }]
}

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[([^\]]+)\]\(([^)]+)\))/g
  let last = 0
  let m: RegExpExecArray | null
  let k = 0

  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    const token = m[0]
    if (token.startsWith("**")) {
      parts.push(
        <strong key={k++} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>
      )
    } else if (token.startsWith("`")) {
      parts.push(
        <code key={k++} className="rounded bg-muted px-1 py-0.5 font-mono text-[13px]">
          {token.slice(1, -1)}
        </code>
      )
    } else {
      const label = m[2]
      const href = m[3]
      const external = href.startsWith("http")
      parts.push(
        external ? (
          <a
            key={k++}
            href={href}
            className="text-primary underline underline-offset-2"
            target="_blank"
            rel="noreferrer"
          >
            {label}
          </a>
        ) : (
          <Link
            key={k++}
            href={href}
            className="text-primary underline underline-offset-2"
          >
            {label}
          </Link>
        )
      )
    }
    last = m.index + token.length
  }

  if (last < text.length) parts.push(text.slice(last))
  return parts.length ? parts : [text]
}

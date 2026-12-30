"use client"

import * as React from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ChevronDown,
  Loader2,
  Menu,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { useAiCopilot } from "@/contexts/ai-copilot-context"
import {
  AiAssistantService,
  AiConversationBrief,
  AiMessage,
  AiUiBlock,
} from "@/services/ai-assistant-service"
import { AiMessageContent } from "@/components/ai/ai-message-content"
import { humanizeToolCall, internalToolText } from "@/components/ai/tool-humanize"

type LiveTool = {
  name: string
  label: string
  args?: Record<string, unknown>
  summary?: string
  status: "running" | "done"
}

type LiveAssistant = {
  thinking: string
  thinkingDone: boolean
  thinkingMs?: number
  tools: LiveTool[]
  content: string
  uiBlocks: AiUiBlock[]
  statusLine: string
}

const CHAT_STORAGE_KEY = "tikun-copilot-chat"

const SUGGESTIONS = [
  "How many leads came in yesterday, and what are their situations?",
  "Read yesterday's leads' texts, notes, and activities",
  "Who should I call first this morning?",
  "Which leads mentioned a trade-in this week?",
]

const TOOL_DISPLAY: Record<string, string> = {
  search_leads: "Search leads",
  search_crm_content: "Search notes & activities",
  rank_leads_to_call: "Rank call priority",
  list_stages: "Pipeline stages",
  list_team: "Team lookup",
  list_salespersons: "Team lookup",
  assign_leads: "Prepare assignment",
  update_lead_stages: "Prepare stage change",
  create_follow_ups: "Prepare follow-ups",
  add_lead_notes: "Prepare note",
  crm_stats: "CRM counts",
  analyze_lead_notes: "Note counts",
  search_appointments: "Appointments",
  search_follow_ups: "Follow-ups",
  campaign_performance: "Campaigns",
  query_database: "CRM data",
  get_lead_timeline: "Lead timeline",
  get_call_transcript: "Call transcript",
  get_conversation_thread: "Texts & WhatsApp",
  inspect_lead_situations: "Read lead situations",
}

function toolDisplayName(name: string) {
  return TOOL_DISPLAY[name] || name.replace(/_/g, " ")
}

function InternalToolDetails({ args }: { args?: Record<string, unknown> }) {
  const text = internalToolText(args)
  if (!text) return null
  return (
    <details className="pl-0">
      <summary className="cursor-pointer text-[11px] text-neutral-400">Internal</summary>
      <pre className="mt-1 overflow-x-auto whitespace-pre-wrap font-mono text-[10px] leading-4 text-neutral-500">
        {text}
      </pre>
    </details>
  )
}

function groupConversations(conversations: AiConversationBrief[]) {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000
  const startOfWeek = startOfToday - 7 * 24 * 60 * 60 * 1000
  const groups: Array<{ label: string; items: AiConversationBrief[] }> = [
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "Previous 7 days", items: [] },
    { label: "Older", items: [] },
  ]
  for (const conversation of conversations) {
    const ts = new Date(conversation.updated_at).getTime()
    if (ts >= startOfToday) groups[0].items.push(conversation)
    else if (ts >= startOfYesterday) groups[1].items.push(conversation)
    else if (ts >= startOfWeek) groups[2].items.push(conversation)
    else groups[3].items.push(conversation)
  }
  return groups.filter((group) => group.items.length)
}

function WorkSandbox({
  thinking,
  thinkingDone,
  thinkingMs,
  tools,
  statusLine,
  streaming,
}: {
  thinking?: string
  thinkingDone?: boolean
  thinkingMs?: number
  tools?: LiveTool[]
  statusLine?: string
  streaming?: boolean
}) {
  const hasWork = Boolean(thinking || tools?.length || streaming)
  const [open, setOpen] = React.useState(Boolean(streaming) || !thinkingDone)

  React.useEffect(() => {
    if (streaming) setOpen(true)
    else if (thinkingDone) setOpen(false)
  }, [streaming, thinkingDone])

  if (!hasWork) return null

  const seconds = thinkingMs ? Math.max(1, Math.round(thinkingMs / 1000)) : null
  const title = streaming
    ? statusLine || "Working"
    : seconds
      ? `Worked for ${seconds}s`
      : "Tools and reasoning"

  return (
    <div className="overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100 text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs"
        onClick={() => setOpen((value) => !value)}
      >
        {streaming ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        ) : (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-400" />
        )}
        <span className="font-medium">{title}</span>
        <ChevronDown className={cn("ml-auto h-3.5 w-3.5 transition", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="space-y-2 border-t border-neutral-200 px-3 py-2 text-[12px] leading-5 dark:border-neutral-800">
          {thinking ? (
            <p className="whitespace-pre-wrap text-neutral-500 dark:text-neutral-400">
              {thinking}
            </p>
          ) : streaming ? (
            <p className="text-neutral-500">Reading the request</p>
          ) : null}
          {(tools || []).map((tool, index) => (
            <div key={`${tool.name}-${index}`} className="space-y-1">
              <p>
                {humanizeToolCall(
                  tool.name,
                  tool.args,
                  tool.summary,
                  tool.status === "running"
                )}
              </p>
              <InternalToolDetails args={tool.args} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function ConfirmActionsBlock({
  block,
  conversationId,
  disabled,
  onDone,
}: {
  block: AiUiBlock
  conversationId: string | null
  disabled?: boolean
  onDone: (note: string) => void
}) {
  const [busy, setBusy] = React.useState(false)
  const [status, setStatus] = React.useState<"pending" | "done" | "cancelled">("pending")

  if (status === "cancelled") {
    return (
      <div className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
        Actions cancelled
      </div>
    )
  }
  if (status === "done") {
    return (
      <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
        Allowed and applied
      </div>
    )
  }

  const actions = block.actions || []

  return (
    <div className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
      <p className="text-sm font-medium">{block.title || "Review this change before it runs"}</p>
      <p className="text-xs text-muted-foreground">Nothing in the CRM changes until you Allow.</p>
      <ul className="space-y-1 text-sm text-muted-foreground">
        {actions.map((action, index) => (
          <li key={index}>
            {index + 1}. {action.summary || action.tool}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={busy || disabled}
          onClick={async () => {
            setBusy(true)
            try {
              const res = await AiAssistantService.confirmActions(
                conversationId,
                actions.map((action) => ({
                  tool: action.tool,
                  args: action.args,
                  summary: action.summary,
                }))
              )
              setStatus("done")
              onDone(res.message || "Actions applied.")
            } catch (error) {
              onDone((error as Error).message || "Confirm failed")
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
          Allow
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || disabled}
          onClick={() => setStatus("cancelled")}
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}

function visibleAnswer(content: string) {
  const text = (content || "").trim()
  if (!text) return ""
  if (text === "Done — see the tool results above.") return ""
  if (text.startsWith("Results are shown above")) return ""
  if (text.startsWith("I found matching leads")) return ""
  return text
}

function AssistantTurn({
  content,
  thinking,
  thinkingDone,
  thinkingMs,
  tools,
  uiBlocks,
  streaming,
  statusLine,
  conversationId,
  onConfirmDone,
}: {
  content: string
  thinking?: string
  thinkingDone?: boolean
  thinkingMs?: number
  tools?: LiveTool[]
  uiBlocks?: AiUiBlock[]
  streaming?: boolean
  statusLine?: string
  conversationId: string | null
  onConfirmDone?: (note: string) => void
}) {
  const answer = visibleAnswer(content)
  const confirmBlocks = (uiBlocks || []).filter((block) => block.type === "confirm_actions")
  const showSandbox = Boolean(thinking || tools?.length || streaming)
  const showAnswer = Boolean(answer) && (!streaming || Boolean(thinkingDone))

  return (
    <div className="space-y-3">
      {showSandbox ? (
        <WorkSandbox
          thinking={thinking}
          thinkingDone={thinkingDone}
          thinkingMs={thinkingMs}
          tools={tools}
          statusLine={statusLine}
          streaming={streaming && !thinkingDone}
        />
      ) : null}

      {showAnswer ? <AiMessageContent content={answer} /> : null}

      {streaming && thinkingDone && !answer ? (
        <p className="text-sm text-muted-foreground">Writing the answer…</p>
      ) : null}

      {!streaming && !answer && showSandbox ? (
        <p className="text-sm text-muted-foreground">
          This earlier reply never produced a written answer. Ask again and Grok will answer from the CRM.
        </p>
      ) : null}

      {confirmBlocks.map((block, index) => (
        <ConfirmActionsBlock
          key={`confirm-${index}`}
          block={block}
          conversationId={conversationId}
          disabled={streaming}
          onDone={(note) => onConfirmDone?.(note)}
        />
      ))}
    </div>
  )
}

function mergeUiBlock(blocks: AiUiBlock[], incoming: AiUiBlock): AiUiBlock[] {
  if (incoming.type !== "confirm_actions") return blocks
  return [...blocks.filter((block) => block.type !== "confirm_actions"), incoming]
}

export function AiCopilotPanel() {
  const { open, setOpen } = useAiCopilot()
  const queryClient = useQueryClient()
  const [conversationId, setConversationId] = React.useState<string | null>(null)
  const [conversationTitle, setConversationTitle] = React.useState("New chat")
  const restoredRef = React.useRef(false)
  const [input, setInput] = React.useState("")
  const [sending, setSending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [messages, setMessages] = React.useState<AiMessage[]>([])
  const [live, setLive] = React.useState<LiveAssistant | null>(null)
  const [historyOpen, setHistoryOpen] = React.useState(false)
  const bottomRef = React.useRef<HTMLDivElement>(null)
  const abortRef = React.useRef<AbortController | null>(null)
  const inputRef = React.useRef<HTMLTextAreaElement>(null)

  const statusQuery = useQuery({
    queryKey: ["ai-status"],
    queryFn: () => AiAssistantService.status(),
    enabled: open,
  })

  const convQuery = useQuery({
    queryKey: ["ai-conversations"],
    queryFn: () => AiAssistantService.listConversations(),
    enabled: open,
  })
  const conversationsRef = React.useRef<AiConversationBrief[]>([])
  conversationsRef.current = convQuery.data || []

  React.useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  React.useEffect(() => {
    if (open) {
      const timer = setTimeout(() => inputRef.current?.focus(), 80)
      return () => clearTimeout(timer)
    }
  }, [open])

  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [messages, live, open])

  const loadConversation = async (id: string) => {
    setError(null)
    setLive(null)
    setConversationId(id)
    sessionStorage.setItem(CHAT_STORAGE_KEY, id)
    setHistoryOpen(false)
    const data = await AiAssistantService.getConversation(id)
    setConversationTitle(data.title || "Chat")
    setMessages(data.messages || [])
  }

  React.useEffect(() => {
    if (!open || restoredRef.current || convQuery.isLoading) return
    restoredRef.current = true
    const saved = sessionStorage.getItem(CHAT_STORAGE_KEY)
    const nextId = saved || conversationsRef.current[0]?.id
    if (!nextId) return
    void loadConversation(nextId).catch(() => {
      sessionStorage.removeItem(CHAT_STORAGE_KEY)
    })
  }, [open, convQuery.isLoading, convQuery.data])

  const startNew = () => {
    abortRef.current?.abort()
    setConversationId(null)
    setConversationTitle("New chat")
    sessionStorage.removeItem(CHAT_STORAGE_KEY)
    setMessages([])
    setLive(null)
    setError(null)
    setInput("")
    setHistoryOpen(false)
  }

  const stop = () => {
    abortRef.current?.abort()
    setSending(false)
    setLive(null)
  }

  const send = async (text?: string) => {
    const message = (text ?? input).trim()
    if (!message || sending) return
    if (!statusQuery.data?.enabled) {
      setError("Tikun AI is not configured. Set AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY, and AZURE_OPENAI_ASSISTANT_DEPLOYMENT on the backend.")
      return
    }

    setSending(true)
    setError(null)
    setInput("")
    setMessages((prev) => [
      ...prev,
      {
        id: `local-${Date.now()}`,
        role: "user",
        content: message,
        created_at: new Date().toISOString(),
      },
    ])
    setLive({
      thinking: "",
      thinkingDone: false,
      tools: [],
      content: "",
      uiBlocks: [],
      statusLine: "Reading the request",
    })

    const ac = new AbortController()
    abortRef.current = ac

    try {
      await AiAssistantService.streamChat(
        message,
        conversationId,
        {
          onConversation: (conversation) => {
            setConversationId(conversation.id)
            setConversationTitle(conversation.title || "Chat")
            sessionStorage.setItem(CHAT_STORAGE_KEY, conversation.id)
            queryClient.invalidateQueries({ queryKey: ["ai-conversations"] })
          },
          onThinkingStart: () => {
            setLive((prev) =>
              prev
                ? { ...prev, thinking: "", thinkingDone: false, statusLine: "Reading the request" }
                : prev
            )
          },
          onThinkingDelta: (chunk) => {
            setLive((prev) =>
              prev ? { ...prev, thinking: prev.thinking + chunk } : prev
            )
          },
          onThinkingDone: (done) => {
            setLive((prev) =>
              prev
                ? {
                    ...prev,
                    thinking: done.text || prev.thinking,
                    thinkingDone: true,
                    thinkingMs: done.duration_ms,
                    statusLine: "Writing the answer",
                  }
                : prev
            )
          },
          onToolStart: (event) => {
            setLive((prev) => {
              if (!prev) return prev
              const tools = [...prev.tools]
              const existing = tools.findIndex(
                (tool) => tool.name === event.name && tool.status === "running"
              )
              const nextTool: LiveTool = {
                name: event.name,
                label: event.label,
                args: event.args,
                status: "running",
              }
              if (existing >= 0) tools[existing] = { ...tools[existing], ...nextTool }
              else tools.push(nextTool)
              return {
                ...prev,
                tools,
                statusLine: humanizeToolCall(event.name, event.args, undefined, true),
              }
            })
          },
          onToolResult: (event) => {
            setLive((prev) => {
              if (!prev) return prev
              const tools = [...prev.tools]
              for (let i = tools.length - 1; i >= 0; i -= 1) {
                if (tools[i].name === event.name && tools[i].status === "running") {
                  tools[i] = {
                    ...tools[i],
                    status: "done",
                    summary: event.summary,
                  }
                  break
                }
              }
              const finished = tools.find((tool) => tool.name === event.name && tool.status === "done")
              return {
                ...prev,
                tools,
                statusLine: humanizeToolCall(
                  event.name,
                  finished?.args,
                  event.summary
                ),
              }
            })
          },
          onMessageDelta: (chunk) => {
            setLive((prev) =>
              prev ? { ...prev, content: prev.content + chunk } : prev
            )
          },
          onUiBlock: (block) => {
            setLive((prev) =>
              prev ? { ...prev, uiBlocks: mergeUiBlock(prev.uiBlocks, block) } : prev
            )
          },
          onDone: (data) => {
            setLive((current) => {
              if (!current) return null
              const finalMsg: AiMessage = {
                id: String(data.message_id || `asst-${Date.now()}`),
                role: "assistant",
                content: current.content,
                thinking: current.thinking,
                tool_traces: current.tools.map((tool) => ({
                  name: tool.name,
                  args: tool.args,
                  result_summary: tool.summary,
                })),
                ui_blocks: current.uiBlocks,
                created_at: new Date().toISOString(),
              }
              setMessages((prev) => [...prev, finalMsg])
              return null
            })
            queryClient.invalidateQueries({ queryKey: ["ai-conversations"] })
          },
          onError: (messageText) => setError(messageText),
        },
        ac.signal
      )
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setError((err as Error).message || "Stream failed")
      }
      setLive(null)
    } finally {
      setSending(false)
      abortRef.current = null
    }
  }

  const deleteConv = async (id: string, event: React.MouseEvent) => {
    event.stopPropagation()
    await AiAssistantService.deleteConversation(id)
    if (conversationId === id) startNew()
    queryClient.invalidateQueries({ queryKey: ["ai-conversations"] })
  }

  const conversations: AiConversationBrief[] = convQuery.data || []
  const grouped = groupConversations(conversations)
  const modelName = statusQuery.data?.model || "grok-4.7"

  const history = (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-3">
        <Button variant="outline" size="sm" className="w-full justify-start gap-2" onClick={startNew}>
          <Plus className="h-4 w-4" />
          New chat
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        {grouped.map((group) => (
          <div key={group.label} className="mb-4">
            <p className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {group.label}
            </p>
            {group.items.map((conversation) => (
              <button
                key={conversation.id}
                type="button"
                onClick={() => loadConversation(conversation.id)}
                className={cn(
                  "group mb-0.5 flex w-full items-start gap-2 rounded-md px-2 py-2 text-left hover:bg-muted",
                  conversationId === conversation.id && "bg-muted"
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{conversation.title}</span>
                </span>
                <Trash2
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-0 group-hover:opacity-70"
                  onClick={(event) => deleteConv(conversation.id, event)}
                />
              </button>
            ))}
          </div>
        ))}
        {!conversations.length ? (
          <p className="px-2 text-xs text-muted-foreground">No chats yet</p>
        ) : null}
      </div>
    </div>
  )

  return (
    <div className="fixed inset-0 z-50 flex bg-background text-foreground">
      <aside className="hidden w-[260px] shrink-0 border-r bg-muted/20 md:block">
        {history}
      </aside>

      {historyOpen ? (
        <div className="absolute inset-0 z-10 flex md:hidden">
          <div className="h-full w-[280px] border-r bg-background shadow-xl">{history}</div>
          <button
            type="button"
            className="flex-1 bg-black/30"
            onClick={() => setHistoryOpen(false)}
            aria-label="Close chat history"
          />
        </div>
      ) : null}

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 md:hidden"
            onClick={() => setHistoryOpen(true)}
            title="Chat history"
          >
            <Menu className="h-4 w-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-medium">{conversationTitle}</h2>
            <p className="truncate text-[11px] text-muted-foreground">
              Tikun Copilot · {modelName}
            </p>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={startNew} title="New chat">
            <Plus className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setOpen(false)} title="Close">
            <X className="h-4 w-4" />
          </Button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6">
            {!messages.length && !live ? (
              <div className="py-16 text-center">
                <h3 className="text-lg font-medium">Ask about the CRM</h3>
                <p className="mt-2 text-sm text-muted-foreground">
                  Grok reads the records, then writes the answer. Tool work stays in the grey box until the reply is ready.
                </p>
                <div className="mx-auto mt-6 grid max-w-xl gap-2">
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => send(suggestion)}
                      className="rounded-lg border px-3 py-2 text-left text-sm hover:bg-muted/50"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {messages.map((message) =>
              message.role === "user" ? (
                <div key={message.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl bg-muted px-3.5 py-2 text-sm leading-6">
                    {message.content}
                  </div>
                </div>
              ) : (
                <AssistantTurn
                  key={message.id}
                  content={message.content}
                  thinking={message.thinking || undefined}
                  thinkingDone
                  tools={(message.tool_traces || []).map((trace) => ({
                    name: trace.name,
                    label: toolDisplayName(trace.name),
                    args: trace.args,
                    summary: trace.result_summary,
                    status: "done" as const,
                  }))}
                  uiBlocks={message.ui_blocks}
                  conversationId={conversationId}
                  onConfirmDone={(note) => {
                    setMessages((prev) => [
                      ...prev,
                      {
                        id: `confirm-${Date.now()}`,
                        role: "assistant",
                        content: note,
                        created_at: new Date().toISOString(),
                      },
                    ])
                  }}
                />
              )
            )}

            {live ? (
              <AssistantTurn
                content={live.content}
                thinking={live.thinking}
                thinkingDone={live.thinkingDone}
                thinkingMs={live.thinkingMs}
                tools={live.tools}
                uiBlocks={live.uiBlocks}
                streaming
                statusLine={live.statusLine}
                conversationId={conversationId}
              />
            ) : null}

            {error ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error}
              </div>
            ) : null}

            <div ref={bottomRef} />
          </div>
        </div>

        <div className="shrink-0 border-t bg-background px-4 py-3">
          <div className="mx-auto flex w-full max-w-3xl items-end gap-2">
            <Textarea
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Ask about leads, notes, appointments, or campaigns"
              className="min-h-[48px] max-h-40 resize-none text-sm"
              disabled={sending}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault()
                  send()
                }
              }}
            />
            {sending ? (
              <Button size="icon" variant="outline" className="h-12 w-12 shrink-0" onClick={stop} title="Stop">
                <Square className="h-4 w-4" />
              </Button>
            ) : (
              <Button
                size="icon"
                className="h-12 w-12 shrink-0"
                disabled={!input.trim()}
                onClick={() => send()}
                title="Send"
              >
                <span className="text-xs font-medium">Ask</span>
              </Button>
            )}
          </div>
          <p className="mx-auto mt-1.5 max-w-3xl text-center text-[11px] text-muted-foreground">
            Enter to send · Esc to close
          </p>
        </div>
      </section>
    </div>
  )
}

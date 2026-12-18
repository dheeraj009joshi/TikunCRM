"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from "react";
import { format, isToday, isYesterday } from "date-fns";
import { Loader2, ArrowLeft, Ban, ShieldCheck, ShieldAlert, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { MessageBubble } from "./message-bubble";
import { MessageComposer } from "./message-composer";
import { SMSCallLogCard } from "./call-log-card";
import { SMSCallLog, SMSConsentStatus, SMSMessage, smsService } from "@/services/sms-service";
import { useLeadDetailDialog } from "@/components/leads/lead-detail-dialog";
import { useWorkspaceFrameOptional } from "@/components/workspace/workspace-context";
import { useToast } from "@/hooks/use-toast";
import { useWebSocketEvent, useWebSocketResync } from "@/hooks/use-websocket";
import { wsService } from "@/lib/websocket";
import { useCallLeadOptional } from "@/contexts/call-lead-context";
import { useAuthStore } from "@/stores/auth-store";

interface ConversationThreadProps {
  leadId: string;
  leadName: string;
  leadPhone?: string | null;
  onBack?: () => void;
  onMessageSent?: () => void;
}

type ThreadItem =
  | { kind: "message"; id: string; timestamp: string; message: SMSMessage }
  | { kind: "call"; id: string; timestamp: string; call: SMSCallLog };

function errorDetail(err: unknown): string | undefined {
  const e = err as { response?: { data?: { detail?: string } } };
  return typeof e.response?.data?.detail === "string" ? e.response.data.detail : undefined;
}

function ConsentBadge({ consent }: { consent: SMSConsentStatus }) {
  if (consent.opted_out) {
    return (
      <Badge variant="destructive" className="gap-1">
        <Ban className="h-3 w-3" /> Opted out
      </Badge>
    );
  }
  if (consent.inquiry_consent === false) {
    return (
      <Badge variant="outline" className="gap-1 text-amber-700 border-amber-300">
        <ShieldAlert className="h-3 w-3" /> No text consent
      </Badge>
    );
  }
  if (consent.inquiry_consent || consent.promo_consent) {
    return (
      <Badge variant="outline" className="gap-1 text-emerald-700 border-emerald-300">
        <ShieldCheck className="h-3 w-3" />
        {consent.promo_consent ? "Texts + offers" : "Texts only"}
      </Badge>
    );
  }
  return null;
}

const THREAD_PAGE_SIZE = 30;

export function ConversationThread({ leadId, leadName, leadPhone, onBack, onMessageSent }: ConversationThreadProps) {
  const { toast } = useToast();
  const callLeadCtx = useCallLeadOptional();
  const currentUser = useAuthStore((s) => s.user);
  const currentUserId = currentUser?.id;
  const currentUserName = currentUser
    ? `${currentUser.first_name || ""} ${currentUser.last_name || ""}`.trim() || currentUser.email || null
    : null;
  const { openLead } = useLeadDetailDialog();
  const workspaceFrame = useWorkspaceFrameOptional();
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const timelineContentRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const initialScrollDoneRef = useRef(false);

  const [messages, setMessages] = useState<SMSMessage[]>([]);
  const [calls, setCalls] = useState<SMSCallLog[]>([]);
  const [consent, setConsent] = useState<SMSConsentStatus | null>(null);
  const [loadedContact, setLoadedContact] = useState<{ name: string; phone: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);
  const prependScrollRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmOptOut, setConfirmOptOut] = useState(false);
  const [optingOut, setOptingOut] = useState(false);

  // Active typers: userId -> userName
  const [typingUsers, setTypingUsers] = useState<Record<string, string>>({});
  const typingTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const loadConversation = useCallback(async (opts?: { silent?: boolean }) => {
    try {
      if (!opts?.silent) setLoading(true);
      const conversation = await smsService.getConversation(leadId, { limit: THREAD_PAGE_SIZE });
      if (opts?.silent) {
        // Merge fresh latest messages/calls with any older history already loaded
        setMessages((prev) => {
          const byId = new Map(prev.map((m) => [m.id, m]));
          for (const m of conversation.messages) byId.set(m.id, m);
          return Array.from(byId.values()).sort(
            (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
          );
        });
        setCalls((prev) => {
          const byId = new Map(prev.map((c) => [c.id, c]));
          for (const c of conversation.calls || []) byId.set(c.id, c);
          return Array.from(byId.values()).sort(
            (a, b) => new Date(a.started_at).getTime() - new Date(b.started_at).getTime()
          );
        });
      } else {
        setMessages(conversation.messages);
        setCalls(conversation.calls || []);
        setHasMore(Boolean(conversation.has_more));
      }
      setConsent(conversation.consent ?? null);
      setLoadedContact({ name: conversation.lead_name, phone: conversation.lead_phone });
      setError(null);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("sms:unread-changed"));
        window.dispatchEvent(new CustomEvent("badges:refresh", { detail: { notifications: true } }));
      }
    } catch (err) {
      if (!opts?.silent) setError("Failed to load conversation");
      console.error(err);
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [leadId]);

  const loadOlderMessages = useCallback(async () => {
    if (!hasMore || loadingOlderRef.current) return;
    // Use the earliest timestamp currently rendered across messages & calls
    const earliestMsg = messages[0]?.created_at;
    const earliestCall = calls[0]?.started_at;
    let oldestTs: string | undefined;
    if (earliestMsg && earliestCall) {
      oldestTs = new Date(earliestMsg).getTime() <= new Date(earliestCall).getTime() ? earliestMsg : earliestCall;
    } else {
      oldestTs = earliestMsg || earliestCall;
    }
    if (!oldestTs) return;

    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const el = scrollContainerRef.current;
      const snapshot = el ? { prevScrollHeight: el.scrollHeight, prevScrollTop: el.scrollTop } : null;
      const older = await smsService.getConversation(leadId, {
        limit: THREAD_PAGE_SIZE,
        before: oldestTs,
      });
      if (older.messages.length === 0 && (older.calls?.length ?? 0) === 0) {
        setHasMore(false);
        return;
      }
      if (snapshot) {
        prependScrollRef.current = snapshot;
        isNearBottomRef.current = false;
      }
      setMessages((prev) => {
        const byId = new Map(prev.map((m) => [m.id, m]));
        for (const m of older.messages) {
          if (!byId.has(m.id)) byId.set(m.id, m);
        }
        return Array.from(byId.values()).sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
        );
      });
      setCalls((prev) => {
        const byId = new Map(prev.map((c) => [c.id, c]));
        for (const c of older.calls || []) {
          if (!byId.has(c.id)) byId.set(c.id, c);
        }
        return Array.from(byId.values()).sort(
          (a, b) => new Date(a.started_at).getTime() - new Date(b.started_at).getTime()
        );
      });
      setHasMore(Boolean(older.has_more));
    } catch (err) {
      console.error("Failed to load older messages:", err);
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [hasMore, leadId, messages, calls]);

  useEffect(() => {
    void loadConversation();
  }, [loadConversation]);

  // Tell the server while this chat is open & visible so we don't fire bell/email notifications for it
  useEffect(() => {
    const sendActive = (activeLeadId: string | null) => {
      wsService.send(
        JSON.stringify({
          type: "sms:active_thread",
          payload: { lead_id: activeLeadId },
        })
      );
    };
    const syncVisibility = () => {
      const visible = typeof document === "undefined" || document.visibilityState === "visible";
      sendActive(visible ? leadId : null);
    };
    syncVisibility();
    const unsubOpen = wsService.on("connection:open", syncVisibility);
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      unsubOpen();
      document.removeEventListener("visibilitychange", syncVisibility);
      sendActive(null);
    };
  }, [leadId]);

  // Clear typing timers when unmounting or switching leads
  useEffect(() => {
    return () => {
      Object.values(typingTimersRef.current).forEach(clearTimeout);
      typingTimersRef.current = {};
    };
  }, [leadId]);

  const reloadIfThisLead = useCallback(
    (data: { lead_id?: string | null } | undefined) => {
      if (data?.lead_id && String(data.lead_id) === String(leadId)) {
        void loadConversation({ silent: true });
      }
    },
    [leadId, loadConversation]
  );

  useWebSocketEvent<{ lead_id?: string }>("sms:received", reloadIfThisLead, [reloadIfThisLead]);
  // Another agent texting this customer
  useWebSocketEvent<{ lead_id?: string }>("sms:sent", reloadIfThisLead, [reloadIfThisLead]);
  useWebSocketEvent<{ lead_id?: string }>("call:ring_ended", reloadIfThisLead, [reloadIfThisLead]);
  useWebSocketResync(
    useCallback(() => void loadConversation({ silent: true }), [loadConversation]),
    [loadConversation]
  );

  useWebSocketEvent<{ lead_id?: string; message_id?: string; status?: string }>(
    "sms:status",
    useCallback(
      (data) => {
        if (data?.lead_id !== leadId || !data.message_id || !data.status) return;
        if (data.status === "failed" || data.status === "undelivered") {
          void loadConversation({ silent: true });
          return;
        }
        setMessages((prev) =>
          prev.map((m) => (m.id === data.message_id ? { ...m, status: data.status as string } : m))
        );
      },
      [leadId, loadConversation]
    ),
    [leadId, loadConversation]
  );

  useWebSocketEvent<{ lead_id?: string; message_id?: string; reactions?: Record<string, string[]> }>(
    "sms:reaction",
    useCallback(
      (data) => {
        if (data?.lead_id !== leadId || !data.message_id || !data.reactions) return;
        setMessages((prev) =>
          prev.map((m) => (m.id === data.message_id ? { ...m, reactions: data.reactions } : m))
        );
      },
      [leadId]
    ),
    [leadId]
  );

  // Real-time typing indicator
  useWebSocketEvent<{ lead_id?: string; user_id?: string; user_name?: string; is_typing?: boolean }>(
    "sms:typing",
    useCallback(
      (data) => {
        if (!data?.lead_id || String(data.lead_id) !== String(leadId)) return;
        const uid = data.user_id ? String(data.user_id) : "";
        if (!uid || (currentUserId && uid === String(currentUserId))) return;

        if (typingTimersRef.current[uid]) {
          clearTimeout(typingTimersRef.current[uid]);
          delete typingTimersRef.current[uid];
        }

        if (data.is_typing) {
          const name = data.user_name || "Someone";
          setTypingUsers((prev) => ({ ...prev, [uid]: name }));
          typingTimersRef.current[uid] = setTimeout(() => {
            setTypingUsers((prev) => {
              const next = { ...prev };
              delete next[uid];
              return next;
            });
            delete typingTimersRef.current[uid];
          }, 4000);
        } else {
          setTypingUsers((prev) => {
            if (!(uid in prev)) return prev;
            const next = { ...prev };
            delete next[uid];
            return next;
          });
        }
      },
      [leadId, currentUserId]
    ),
    [leadId, currentUserId]
  );

  // Real-time call completed events - add incoming & outgoing calls to timeline immediately
  useWebSocketEvent<{
    call_log_id?: string;
    lead_id?: string;
    call?: {
      id: string;
      direction: string;
      from_number: string;
      to_number: string;
      status: string;
      duration_seconds: number | null;
      outcome: string | null;
      notes: string | null;
      recording_url: string | null;
      started_at: string | null;
      ended_at: string | null;
    };
  }>(
    "call:completed",
    useCallback(
      (data) => {
        if (!data?.lead_id || String(data.lead_id) !== String(leadId)) return;
        if (!data.call) {
          // Some completion paths only send ids; fetch the finished call
          void loadConversation({ silent: true });
          return;
        }
        const c = data.call;
        const newCall: SMSCallLog = {
          id: c.id,
          direction: c.direction,
          from_number: c.from_number,
          to_number: c.to_number,
          status: c.status,
          duration_seconds: c.duration_seconds ?? 0,
          recording_url: c.recording_url,
          recording_duration_seconds: null,
          notes: c.notes,
          outcome: c.outcome,
          started_at: c.started_at || new Date().toISOString(),
          answered_at: null,
          ended_at: c.ended_at,
        };
        setCalls((prev) => {
          const idx = prev.findIndex((item) => item.id === newCall.id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = { ...copy[idx], ...newCall };
            return copy;
          }
          return [...prev, newCall];
        });
      },
      [leadId, loadConversation]
    ),
    [leadId, loadConversation]
  );

  // Real-time call recording ready - attach recording player to existing call card
  useWebSocketEvent<{
    call_log_id?: string;
    lead_id?: string;
    recording_url?: string;
    recording_duration_seconds?: number;
  }>(
    "call:recording_ready",
    useCallback(
      (data) => {
        if (!data?.lead_id || String(data.lead_id) !== String(leadId) || !data.call_log_id) return;
        setCalls((prev) =>
          prev.map((c) =>
            c.id === data.call_log_id
              ? {
                  ...c,
                  recording_url: data.recording_url ?? c.recording_url,
                  recording_duration_seconds: data.recording_duration_seconds ?? c.recording_duration_seconds,
                  duration_seconds: data.recording_duration_seconds || c.duration_seconds,
                }
              : c
          )
        );
      },
      [leadId]
    ),
    [leadId]
  );

  useWebSocketEvent<{
    call_log_id?: string;
    lead_id?: string;
    transcript?: string;
  }>(
    "call:transcript_ready",
    useCallback(
      (data) => {
        if (!data?.lead_id || String(data.lead_id) !== String(leadId) || !data.call_log_id || !data.transcript) return;
        setCalls((prev) =>
          prev.map((c) => (c.id === data.call_log_id ? { ...c, transcript: data.transcript } : c))
        );
      },
      [leadId]
    ),
    [leadId]
  );

  const timelineItems = useMemo<ThreadItem[]>(() => {
    const items: ThreadItem[] = [
      ...messages.map((m): ThreadItem => ({
        kind: "message",
        id: `msg-${m.id}`,
        timestamp: m.created_at,
        message: m,
      })),
      ...calls.map((c): ThreadItem => ({
        kind: "call",
        id: `call-${c.id}`,
        timestamp: c.started_at,
        call: c,
      })),
    ];
    items.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    return items;
  }, [messages, calls]);

  const activeTypers = Object.values(typingUsers);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  // Reset initial-scroll flag whenever the selected lead changes
  useEffect(() => {
    initialScrollDoneRef.current = false;
    isNearBottomRef.current = true;
  }, [leadId]);

  // Preserve exact scroll position when older messages are prepended (WhatsApp-style)
  useLayoutEffect(() => {
    const snap = prependScrollRef.current;
    const el = scrollContainerRef.current;
    if (!snap || !el) return;
    const delta = el.scrollHeight - snap.prevScrollHeight;
    el.scrollTop = snap.prevScrollTop + delta;
    prependScrollRef.current = null;
  }, [timelineItems.length]);

  // Snap to the bottommost message/call on initial load and when new items arrive while near bottom
  useEffect(() => {
    if (loading || prependScrollRef.current) return;
    if (!initialScrollDoneRef.current) {
      initialScrollDoneRef.current = true;
      requestAnimationFrame(() => scrollToBottom(false));
      const t1 = window.setTimeout(() => {
        if (isNearBottomRef.current) scrollToBottom(false);
      }, 150);
      const t2 = window.setTimeout(() => {
        if (isNearBottomRef.current) scrollToBottom(false);
      }, 450);
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
      };
    }
    if (isNearBottomRef.current) {
      requestAnimationFrame(() => scrollToBottom(true));
    }
  }, [loading, timelineItems.length, activeTypers.length, scrollToBottom]);

  // Keep pinned to bottom when lazy-loaded images or audio cards expand height
  useEffect(() => {
    if (loading) return;
    const contentEl = timelineContentRef.current;
    if (!contentEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (isNearBottomRef.current) {
        scrollToBottom(false);
      }
    });
    ro.observe(contentEl);
    return () => ro.disconnect();
  }, [loading, leadId, scrollToBottom]);

  const frameTitle = leadName || loadedContact?.name || "";
  useEffect(() => {
    if (!workspaceFrame || !frameTitle) return;
    workspaceFrame.setTitle(frameTitle);
  }, [workspaceFrame, frameTitle]);

  const handleTypingChange = useCallback(
    (isTyping: boolean) => {
      wsService.send(
        JSON.stringify({
          type: "sms:typing",
          payload: { lead_id: leadId, is_typing: isTyping },
        })
      );
    },
    [leadId]
  );

  const handleReact = async (messageId: string, emoji: string) => {
    try {
      const res = await smsService.toggleReaction(messageId, emoji);
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, reactions: res.reactions } : m))
      );
    } catch (err) {
      toast({
        title: "Could not react",
        description: errorDetail(err) || "Please try again",
        variant: "destructive",
      });
    }
  };

  const handleSend = async (body: string, mediaUrls?: string[], mediaContentTypes?: string[]) => {
    let errorMessage: string | undefined;
    try {
      const result = await smsService.sendToLead(leadId, body, mediaUrls, mediaContentTypes);
      if (result.success && result.message_id) {
        const newMessage: SMSMessage = {
          id: result.message_id,
          lead_id: leadId,
          user_id: currentUserId || null,
          sender_name: currentUserName,
          direction: "outbound",
          from_number: "",
          to_number: leadPhone || "",
          body,
          status: "sent",
          is_read: true,
          created_at: new Date().toISOString(),
          sent_at: new Date().toISOString(),
          delivered_at: null,
          category: "conversation",
          media_urls: mediaUrls || [],
          media_content_types: mediaContentTypes || [],
          reactions: {},
        };
        setMessages((prev) => [...prev, newMessage]);
        onMessageSent?.();
        return;
      }
      errorMessage = result.error;
    } catch (err) {
      errorMessage = errorDetail(err);
    }
    toast({
      title: "Text not sent",
      description: errorMessage || "Could not send message",
      variant: "destructive",
    });
    void loadConversation({ silent: true });
    throw new Error(errorMessage || "send failed");
  };

  const handleOptOut = async () => {
    setOptingOut(true);
    try {
      setConsent(await smsService.markOptedOut(leadId));
      toast({ title: "Texts stopped", description: "This customer won't receive any more texts." });
    } catch (err) {
      toast({ title: "Could not update", description: errorDetail(err), variant: "destructive" });
    } finally {
      setOptingOut(false);
      setConfirmOptOut(false);
    }
  };

  const groupedItems = timelineItems.reduce((groups, item) => {
    const date = new Date(item.timestamp);
    let dateKey: string;
    if (isToday(date)) {
      dateKey = "Today";
    } else if (isYesterday(date)) {
      dateKey = "Yesterday";
    } else {
      dateKey = format(date, "MMMM d, yyyy");
    }
    if (!groups[dateKey]) {
      groups[dateKey] = [];
    }
    groups[dateKey].push(item);
    return groups;
  }, {} as Record<string, ThreadItem[]>);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full w-full">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full w-full text-center p-4">
        <p className="text-muted-foreground mb-4">{error}</p>
        <Button onClick={() => loadConversation()}>Retry</Button>
      </div>
    );
  }

  const blocked = consent ? !consent.can_text : false;
  const displayName = leadName || loadedContact?.name || "";
  const displayPhone = leadPhone || loadedContact?.phone || null;

  return (
    <div className="flex flex-col h-full w-full min-w-0">
      {/* Header */}
      <div className="flex items-center gap-2 border-b p-3 sm:gap-3 sm:p-4">
        {onBack && (
          <Button variant="ghost" size="icon" onClick={onBack}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => openLead(leadId)}
              className="font-semibold truncate hover:underline text-left cursor-pointer"
              title="View lead details"
            >
              {displayName}
            </button>
            {consent && <ConsentBadge consent={consent} />}
          </div>
          {displayPhone && (
            <p className="text-sm text-muted-foreground">{displayPhone}</p>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {displayPhone && callLeadCtx && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                callLeadCtx.setCallLead({
                  phone: displayPhone,
                  leadId,
                  leadName: displayName,
                });
                toast({
                  title: "Opening softphone...",
                  description: `Calling ${displayName}`,
                });
              }}
              title={`Call ${displayName}`}
            >
              <Phone className="h-4 w-4 sm:mr-1.5" />
              <span className="hidden sm:inline">Call</span>
            </Button>
          )}

          {consent && !consent.opted_out && (
            <Button
              variant="ghost"
              size="sm"
              className="px-2 text-muted-foreground sm:px-3"
              aria-label="Do not text"
              onClick={() => setConfirmOptOut(true)}
            >
              <Ban className="h-4 w-4 sm:mr-1" />
              <span className="hidden sm:inline">Do not text</span>
            </Button>
          )}
        </div>
      </div>

      {/* Messages & Calls Timeline */}
      <div
        ref={scrollContainerRef}
        onScroll={() => {
          const el = scrollContainerRef.current;
          if (!el) return;
          isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
          if (initialScrollDoneRef.current && el.scrollTop < 80 && hasMore && !loadingOlderRef.current) {
            void loadOlderMessages();
          }
        }}
        className="flex-1 overflow-y-auto p-3 sm:p-4"
      >
        <div ref={timelineContentRef} className="space-y-4">
        {hasMore && (
          <div className="flex justify-center pt-1 pb-2">
            {loadingOlder ? (
              <div className="inline-flex items-center gap-2 rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Loading older messages...</span>
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="h-7 rounded-full text-xs text-muted-foreground"
                onClick={() => void loadOlderMessages()}
              >
                Load older messages
              </Button>
            )}
          </div>
        )}
        {timelineItems.length === 0 ? (
          <div className="text-center text-muted-foreground py-8">
            No messages yet. Send a message to start the conversation.
          </div>
        ) : (
          Object.entries(groupedItems).map(([date, items]) => (
            <div key={date}>
              <div className="flex items-center gap-4 my-4">
                <div className="flex-1 h-px bg-border" />
                <span className="text-xs text-muted-foreground">{date}</span>
                <div className="flex-1 h-px bg-border" />
              </div>
              <div className="space-y-3">
                {items.map((item) =>
                  item.kind === "message" ? (
                    <MessageBubble key={item.id} message={item.message} onReact={handleReact} />
                  ) : (
                    <SMSCallLogCard
                      key={item.id}
                      call={item.call}
                      ourName={currentUser ? `${currentUser.first_name || ""} ${currentUser.last_name || ""}`.trim() : null}
                      theirName={leadName}
                    />
                  )
                )}
              </div>
            </div>
          ))
        )}

        {activeTypers.length > 0 && (
          <div className="flex items-center gap-2 pt-1">
            <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-sm bg-muted px-3.5 py-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1" aria-hidden="true">
                <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/70 animate-bounce [animation-delay:-0.3s]" />
                <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/70 animate-bounce [animation-delay:-0.15s]" />
                <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/70 animate-bounce" />
              </span>
              <span>
                {activeTypers.length === 1
                  ? `${activeTypers[0]} is typing...`
                  : `${activeTypers.slice(0, 2).join(" and ")} are typing...`}
              </span>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
        </div>
      </div>

      {blocked && (
        <div className="border-t bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {consent?.block_reason}
        </div>
      )}

      <MessageComposer
        onSend={handleSend}
        disabled={blocked}
        enableEmoji
        enableMedia
        enableStoreLocation
        enableVoice
        onTypingChange={handleTypingChange}
        onDraftChange={workspaceFrame?.setDirty}
        placeholder={blocked ? "Texting is blocked for this customer" : "Type a message..."}
      />

      <AlertDialog open={confirmOptOut} onOpenChange={setConfirmOptOut}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop texting {displayName}?</AlertDialogTitle>
            <AlertDialogDescription>
              Use this when the customer asked not to be texted (for example on a call). No one will be able to
              text them, including campaigns, until they text START to your number.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={optingOut}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleOptOut} disabled={optingOut}>
              {optingOut && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Stop texts
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

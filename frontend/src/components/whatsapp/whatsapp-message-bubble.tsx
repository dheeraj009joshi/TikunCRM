"use client";

import { format } from "date-fns";
import { Check, CheckCheck, Clock, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { WhatsAppMessage } from "@/services/whatsapp-service";
import { WhatsAppMediaPreview } from "./whatsapp-media-preview";

interface WhatsAppMessageBubbleProps {
  message: WhatsAppMessage;
}

/** WhatsApp-style bubble: green for sent, light gray for received; tail; timestamp + ticks */
function isTemplateLogBody(body: string | undefined): boolean {
  return Boolean(body?.trimStart().startsWith("[Template "));
}

export function WhatsAppMessageBubble({ message }: WhatsAppMessageBubbleProps) {
  const isOutbound = message.direction === "outbound";
  const isTemplateStub = isTemplateLogBody(message.body);
  const hasMedia = (message.media_urls?.length ?? 0) > 0;
  const hasText = message.body && message.body.trim().length > 0;
  const isFailed = message.status === "failed";
  const isSending = message.status === "sending";

  const getTick = () => {
    if (message.status === "failed" || message.status === "undelivered") {
      return <AlertCircle className="h-3.5 w-3.5 text-red-400" />;
    }
    if (message.status === "sending" || message.status === "queued") {
      return <Clock className="h-3.5 w-3.5 text-white/60" />;
    }
    if (message.status === "read") {
      return <CheckCheck className="h-3.5 w-3.5 text-blue-400" />; // Blue for read
    }
    if (message.status === "delivered") {
      return <CheckCheck className="h-3.5 w-3.5 text-white/80" />; // Gray double-check for delivered
    }
    if (message.status === "sent") {
      return <Check className="h-3.5 w-3.5 text-white/80" />; // Single check for sent
    }
    // Default: single check
    return <Check className="h-3.5 w-3.5 text-white/80" />;
  };

  return (
    <div
      className={cn(
        "flex",
        isOutbound ? "justify-end" : "justify-start"
      )}
    >
      <div
        className={cn(
          "max-w-[75%] rounded-lg shadow-sm",
          hasMedia ? "p-1.5" : "px-3 py-1.5",
          "rounded-br-md" /* tail for sent */,
          isOutbound
            ? "bg-[#005c4b] text-white rounded-bl-lg rounded-br-[4px]"
            : "bg-[#202c33] text-[#e9edef] rounded-bl-[4px] rounded-br-lg"
        )}
      >
        {isOutbound && (
          <p className={cn("text-[10px] font-medium uppercase tracking-wide text-white/60 mb-0.5", hasMedia && "px-1.5 pt-0.5")}>
            {message.sender_name || "Automatic"}
          </p>
        )}
        {/* Media content */}
        {hasMedia && (
          <WhatsAppMediaPreview
            messageId={message.id}
            mediaUrls={message.media_urls || []}
            mediaContentTypes={message.media_content_types || []}
            isOutbound={isOutbound}
          />
        )}

        {/* Text content */}
        {hasText && (
          <div className={cn(hasMedia && "px-1.5 pt-1.5")}>
            {isTemplateStub ? (
              <div className="flex items-center gap-1.5">
                <span className="text-sm">
                  {message.body.startsWith("[Template: ") 
                    ? message.body.replace("[Template: ", "").replace("]", "")
                    : "Template message"}
                </span>
              </div>
            ) : (
              <p className="text-sm whitespace-pre-wrap break-words">{message.body}</p>
            )}
          </div>
        )}

        {/* Timestamp and ticks */}
        <div
          className={cn(
            "flex items-center gap-1.5 mt-0.5 justify-end",
            hasMedia && "px-1.5 pb-0.5",
            isOutbound ? "text-white/70" : "text-[#8696a0]"
          )}
        >
          <span className="text-[11px]">
            {format(new Date(message.created_at), "h:mm a")}
            {isOutbound && message.estimated_cost_usd != null
              ? ` · $${Number(message.estimated_cost_usd).toFixed(4)}`
              : ""}
          </span>
          {isOutbound && getTick()}
        </div>
      </div>
    </div>
  );
}

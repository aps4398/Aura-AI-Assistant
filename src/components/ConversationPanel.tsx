import { useEffect, useRef, useState } from "react";
import { Check, Copy, Plus, Trash2, X } from "lucide-react";
import {
  AssistantState,
  ConversationMessage,
  LipSyncFrame,
  QUICK_ACTIONS,
  mapAssistantStateToDisplay,
} from "../types/aura";
import { WaveformVisualizer } from "./WaveformVisualizer";

interface ConversationPanelProps {
  messages: ConversationMessage[];
  liveInputDraft: string;
  liveOutputDraft: string;
  state: AssistantState;
  lipSyncRef: React.MutableRefObject<LipSyncFrame | null>;
  micLevelRef: React.MutableRefObject<number>;
  onQuickPrompt: (prompt: string) => void;
  onClearHistory: () => void;
  onNewConversation: () => void;
  onCloseMobile?: () => void;
  isBusy: boolean;
}

function formatTime(ts: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(ts);
}

export function ConversationPanel({
  messages,
  liveInputDraft,
  liveOutputDraft,
  state,
  lipSyncRef,
  micLevelRef,
  onQuickPrompt,
  onClearHistory,
  onNewConversation,
  onCloseMobile,
  isBusy,
}: ConversationPanelProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, liveInputDraft, liveOutputDraft]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId(null);
        copyTimerRef.current = null;
      }, 1600);
    } catch (err) {
      console.warn("[AURA] Clipboard copy unavailable in this browser context:", err);
    }
  };

  const displayStatus = mapAssistantStateToDisplay(state);

  return (
    <aside className="flex flex-col h-full bg-[#060c1b]/94 border-l border-cyan-400/14 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-b border-cyan-400/12 shrink-0">
        <div className="min-w-0">
          <h2
            className="text-sm font-semibold text-slate-100 tracking-wide truncate"
            style={{ fontFamily: "var(--font-display)" }}
          >
            Conversation
          </h2>
          <p className="text-[11px] text-slate-400 truncate">
            AURA AI · Saved in browser
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onNewConversation}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:text-cyan-200 hover:bg-cyan-500/10 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            title="Start a new conversation"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>
          <button
            type="button"
            onClick={onClearHistory}
            className="inline-flex items-center justify-center w-7 h-7 text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 rounded-md transition-colors cursor-pointer"
            title="Clear conversation history"
            aria-label="Clear conversation history"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              className="lg:hidden inline-flex items-center justify-center w-7 h-7 text-slate-400 hover:text-slate-100 rounded-md transition-colors cursor-pointer"
              aria-label="Close conversation panel"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Live audio activity monitor */}
      <div className="px-5 py-2.5 border-b border-cyan-400/10 bg-[#040814]/65 shrink-0">
        <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
          <span className="font-mono tracking-wider text-[10px] text-cyan-200/85">
            {displayStatus}
          </span>
          <span className="font-mono text-[10px] tabular-nums text-slate-500">
            {state === "speaking" ? "Audio Sync Active" : "Awaiting Audio"}
          </span>
        </div>
        <WaveformVisualizer
          state={state}
          lipSyncRef={lipSyncRef}
          micLevelRef={micLevelRef}
        />
      </div>

      {/* Messages */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto aura-scroll px-5 py-4 space-y-4"
      >
        {messages.map((msg) => {
          const isUser = msg.role === "user";
          const isTool = msg.role === "system";

          if (isTool) {
            return (
              <div
                key={msg.id}
                className="text-[11px] text-cyan-200/75 py-1.5 border-y border-cyan-400/10"
              >
                {msg.content}
              </div>
            );
          }

          return (
            <div
              key={msg.id}
              className={`group flex flex-col gap-1 ${isUser ? "items-end" : "items-start"}`}
            >
              <div className="flex items-center gap-2 text-[11px] text-slate-400 px-0.5">
                <span className={isUser ? "text-slate-300 font-medium" : "text-cyan-300 font-medium"}>
                  {isUser ? "You" : "AURA AI"}
                </span>
                <span aria-hidden="true" className="text-slate-600">
                  ·
                </span>
                <span className="tabular-nums">{formatTime(msg.timestamp)}</span>
                {!isUser && (
                  <button
                    type="button"
                    onClick={() => handleCopy(msg.id, msg.content)}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-slate-500 hover:text-cyan-300 transition-opacity ml-1 cursor-pointer"
                    title="Copy response"
                    aria-label="Copy response"
                  >
                    {copiedId === msg.id ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                )}
              </div>
              <div
                className={`max-w-[92%] rounded-xl px-3.5 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words ${
                  isUser
                    ? "bg-cyan-500/14 border border-cyan-400/22 text-slate-100"
                    : "bg-[#0c162d]/88 border border-slate-700/45 text-slate-100"
                }`}
              >
                {msg.content}
              </div>
            </div>
          );
        })}

        {liveInputDraft && (
          <div className="flex flex-col gap-1 items-end">
            <div className="text-[11px] text-slate-400 px-0.5">You · speaking</div>
            <div className="max-w-[92%] rounded-xl px-3.5 py-2.5 text-[13.5px] leading-relaxed bg-cyan-500/10 border border-dashed border-cyan-400/30 text-slate-200">
              {liveInputDraft}
            </div>
          </div>
        )}

        {liveOutputDraft && (
          <div className="flex flex-col gap-1 items-start">
            <div className="text-[11px] text-cyan-300 px-0.5">AURA AI · responding</div>
            <div className="max-w-[92%] rounded-xl px-3.5 py-2.5 text-[13.5px] leading-relaxed bg-[#0c162d]/75 border border-cyan-400/25 text-slate-100">
              {liveOutputDraft}
            </div>
          </div>
        )}

        {state === "thinking" && !liveOutputDraft && (
          <div className="text-xs text-indigo-300/90 px-1 py-1">Thinking...</div>
        )}
      </div>

      {/* Quick actions */}
      <div className="px-5 py-3 border-t border-cyan-400/12 bg-[#040916]/60 shrink-0">
        <div className="text-[11px] text-slate-400 mb-2">Quick prompts</div>
        <div className="grid grid-cols-2 gap-1.5">
          {QUICK_ACTIONS.map((action) => (
            <button
              key={action.label}
              type="button"
              disabled={isBusy}
              onClick={() => onQuickPrompt(action.prompt)}
              className="text-left px-2.5 py-1.5 text-[11.5px] text-slate-200 bg-[#0b152a] hover:bg-[#112142] border border-cyan-400/14 hover:border-cyan-400/35 rounded-lg transition-colors truncate disabled:opacity-45 cursor-pointer"
            >
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}

import { FormEvent, useState } from "react";
import {
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Send,
  Settings,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { AssistantState } from "../types/aura";

interface ControlBarProps {
  state: AssistantState;
  isLiveConnected: boolean;
  micMuted: boolean;
  speakerMuted: boolean;
  volume: number;
  isBusyText: boolean;
  onToggleConversation: () => void;
  onToggleMicMute: () => void;
  onToggleSpeakerMute: () => void;
  onVolumeChange: (val: number) => void;
  onInterrupt: () => void;
  onSendText: (text: string) => void;
  onOpenSettings: () => void;
}

export function ControlBar({
  state,
  isLiveConnected,
  micMuted,
  speakerMuted,
  volume,
  isBusyText,
  onToggleConversation,
  onToggleMicMute,
  onToggleSpeakerMute,
  onVolumeChange,
  onInterrupt,
  onSendText,
  onOpenSettings,
}: ControlBarProps) {
  const [text, setText] = useState("");

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    onSendText(trimmed);
    setText("");
  };

  const isConnecting = state === "connecting";
  const isSpeaking = state === "speaking";

  return (
    <div className="shrink-0 bg-[#050b18]/95 border-t border-cyan-400/16 px-4 py-3">
      <div className="flex flex-wrap md:flex-nowrap items-center gap-3 max-w-[1600px] mx-auto">
        {/* Primary Live Voice Call Control */}
        <button
          type="button"
          disabled={isConnecting}
          onClick={onToggleConversation}
          className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
            isLiveConnected
              ? "bg-rose-500/18 hover:bg-rose-500/28 text-rose-200 border border-rose-400/40"
              : "bg-cyan-500 hover:bg-cyan-400 text-[#031018] border border-cyan-300/60"
          }`}
        >
          {isLiveConnected ? (
            <>
              <PhoneOff className="w-4 h-4" />
              <span>End Voice</span>
            </>
          ) : (
            <>
              <Phone className="w-4 h-4" />
              <span>{isConnecting ? "Connecting..." : "Start Voice"}</span>
            </>
          )}
        </button>

        {/* Interrupt / Barge-in stop button visible when AURA is speaking */}
        {isSpeaking && (
          <button
            type="button"
            onClick={onInterrupt}
            className="inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium text-amber-200 bg-amber-500/16 hover:bg-amber-500/25 border border-amber-400/35 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Stop AURA speaking immediately"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>Stop</span>
          </button>
        )}

        {/* Mic mute */}
        <button
          type="button"
          onClick={onToggleMicMute}
          className={`inline-flex items-center justify-center w-10 h-10 rounded-lg border transition-colors shrink-0 cursor-pointer ${
            micMuted
              ? "bg-rose-500/15 border-rose-400/35 text-rose-300 hover:bg-rose-500/25"
              : "bg-[#0a1428] border-cyan-400/18 text-slate-200 hover:border-cyan-400/40 hover:text-cyan-200"
          }`}
          title={micMuted ? "Unmute microphone" : "Mute microphone"}
          aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
        >
          {micMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
        </button>

        {/* Speaker mute & volume slider */}
        <div className="hidden sm:flex items-center gap-2 shrink-0 pr-1">
          <button
            type="button"
            onClick={onToggleSpeakerMute}
            className={`inline-flex items-center justify-center w-10 h-10 rounded-lg border transition-colors shrink-0 cursor-pointer ${
              speakerMuted || volume === 0
                ? "bg-amber-500/15 border-amber-400/35 text-amber-200"
                : "bg-[#0a1428] border-cyan-400/18 text-slate-200 hover:border-cyan-400/40 hover:text-cyan-200"
            }`}
            title={speakerMuted ? "Unmute speaker" : "Mute speaker"}
            aria-label={speakerMuted ? "Unmute speaker" : "Mute speaker"}
          >
            {speakerMuted || volume === 0 ? (
              <VolumeX className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={speakerMuted ? 0 : volume}
            onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
            className="aura-slider w-20"
            aria-label="Output volume"
          />
        </div>

        {/* Text message input */}
        <form onSubmit={handleSubmit} className="flex-1 flex items-center gap-2 min-w-[200px]">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              isLiveConnected
                ? "Speak naturally or type a message to AURA..."
                : "Ask AURA anything (English or Hindi)..."
            }
            className="flex-1 h-10 px-3.5 text-sm text-slate-100 placeholder:text-slate-500 bg-[#091326] border border-cyan-400/18 focus:border-cyan-400/55 rounded-lg outline-none transition-colors"
            disabled={isBusyText && !isLiveConnected}
          />
          <button
            type="submit"
            disabled={!text.trim() || (isBusyText && !isLiveConnected)}
            className="inline-flex items-center justify-center gap-1.5 h-10 px-4 text-xs font-medium text-cyan-100 bg-cyan-500/18 hover:bg-cyan-500/28 border border-cyan-400/35 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 cursor-pointer"
            aria-label="Send message"
          >
            <Send className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Send</span>
          </button>
        </form>

        {/* Settings button */}
        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-[#0a1428] border border-cyan-400/18 text-slate-200 hover:border-cyan-400/40 hover:text-cyan-200 transition-colors shrink-0 cursor-pointer"
          title="Open settings"
          aria-label="Open settings"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

import { useEffect, useRef } from "react";
import { AssistantState, LipSyncFrame } from "../types/aura";

interface WaveformVisualizerProps {
  state: AssistantState;
  lipSyncRef: React.MutableRefObject<LipSyncFrame | null>;
  micLevelRef: React.MutableRefObject<number>;
}

const BAR_COUNT = 28;

export function WaveformVisualizer({
  state,
  lipSyncRef,
  micLevelRef,
}: WaveformVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    const smoothed = new Float32Array(BAR_COUNT);

    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const frame = lipSyncRef.current;
      const mic = micLevelRef.current;
      const isSpeaking = Boolean(frame?.isSpeaking);
      const isListening = state === "listening";
      const isThinking = state === "thinking";
      const now = performance.now() * 0.004;

      const gap = 3;
      const barW = Math.max(2, (w - gap * (BAR_COUNT - 1)) / BAR_COUNT);
      const midY = h / 2;

      for (let i = 0; i < BAR_COUNT; i++) {
        const normDist = Math.abs((i / (BAR_COUNT - 1)) * 2 - 1);
        const envelope = 1 - normDist * normDist * 0.65;
        let target = 0.08;

        if (isSpeaking && frame) {
          const idx = Math.min(
            frame.spectrum.length - 1,
            Math.floor(normDist * (frame.spectrum.length - 1) * 0.75)
          );
          target = Math.max(0.08, frame.spectrum[idx] * 1.35 * envelope);
        } else if (isListening && mic > 0.02) {
          const wave = 0.55 + 0.45 * Math.sin(now * 2.5 + i * 0.65);
          target = Math.max(0.08, Math.min(1, mic * 1.2 * wave * envelope));
        } else if (isThinking) {
          target = 0.14 + 0.22 * (0.5 + 0.5 * Math.sin(now * 1.8 - i * 0.45)) * envelope;
        } else {
          target = 0.06 + 0.03 * Math.sin(now * 0.7 + i * 0.5);
        }

        smoothed[i] += (target - smoothed[i]) * 0.28;
        const barH = Math.max(2, smoothed[i] * (h - 4));
        const x = i * (barW + gap);

        if (isThinking) {
          ctx.fillStyle = `rgba(129, 140, 248, ${0.42 + smoothed[i] * 0.55})`;
        } else if (isSpeaking) {
          ctx.fillStyle = `rgba(34, 211, 238, ${0.48 + smoothed[i] * 0.52})`;
        } else if (isListening && mic > 0.02) {
          ctx.fillStyle = `rgba(56, 189, 248, ${0.45 + smoothed[i] * 0.5})`;
        } else {
          ctx.fillStyle = "rgba(100, 116, 139, 0.35)";
        }

        ctx.beginPath();
        ctx.roundRect(x, midY - barH / 2, barW, barH, 2);
        ctx.fill();
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [state, lipSyncRef, micLevelRef]);

  return (
    <canvas
      ref={canvasRef}
      width={220}
      height={32}
      className="block w-full h-8"
      aria-label="Audio activity visualizer"
    />
  );
}

import {
  AssistantExpression,
  AssistantState,
  AuraSettings,
} from "../types/aura";
import {
  base64Pcm16ToFloat32,
  base64ToArrayBuffer,
  computeRms,
  float32ToPcm16Base64,
  resampleFloat32,
} from "./audioUtils";
import { LipSyncEngine } from "./lipSyncEngine";

export interface VoiceSessionCallbacks {
  onStateChange: (state: AssistantState) => void;
  onInputTranscript: (text: string, isTurnEnd?: boolean) => void;
  onOutputTranscript: (text: string, isTurnEnd?: boolean) => void;
  onTurnComplete: () => void;
  onInterrupted: () => void;
  onError: (message: string, code?: string) => void;
  onMicLevel: (level: number) => void;
  onToolAction: (action: string, payload: Record<string, unknown>) => void;
  onExpressionHint: (expression: AssistantExpression) => void;
  onConnectionChange: (connected: boolean) => void;
}

const INPUT_TARGET_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;

export class VoiceSessionManager {
  public readonly lipSync = new LipSyncEngine();

  private callbacks: VoiceSessionCallbacks;
  private ws: WebSocket | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private outputGain: GainNode | null = null;
  private outputAnalyser: AnalyserNode | null = null;

  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micProcessor: ScriptProcessorNode | null = null;
  private micSinkGain: GainNode | null = null;

  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;

  private micMuted = false;
  private speakerMuted = false;
  private volume = 0.9;
  private micSensitivity = 0.9;
  private isConnected = false;
  private isManualStop = false;
  private isSpeaking = false;

  constructor(callbacks: VoiceSessionCallbacks) {
    this.callbacks = callbacks;
  }

  public getIsPlaybackActive(): boolean {
    return this.isSpeaking || this.activeSources.size > 0;
  }

  public getIsConnected(): boolean {
    return this.isConnected;
  }

  public setMicMuted(muted: boolean): void {
    this.micMuted = muted;
  }

  public setSpeakerMuted(muted: boolean): void {
    this.speakerMuted = muted;
    this.applyGain();
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    this.applyGain();
  }

  public setMicSensitivity(sens: number): void {
    this.micSensitivity = Math.max(0.2, Math.min(1.5, sens));
  }

  private applyGain(): void {
    if (!this.outputGain || !this.outputCtx) return;
    const target = this.speakerMuted ? 0 : this.volume;
    this.outputGain.gain.setTargetAtTime(target, this.outputCtx.currentTime, 0.03);
  }

  private async ensureOutputContext(speakerDeviceId = "default"): Promise<AudioContext> {
    if (!this.outputCtx || this.outputCtx.state === "closed") {
      this.outputCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
      this.outputGain = this.outputCtx.createGain();
      this.outputAnalyser = this.outputCtx.createAnalyser();
      this.outputGain.gain.value = this.speakerMuted ? 0 : this.volume;
      this.outputGain.connect(this.outputAnalyser);
      this.outputAnalyser.connect(this.outputCtx.destination);
      this.lipSync.attachAnalyser(this.outputAnalyser, this.outputCtx.sampleRate);
    }
    if (this.outputCtx.state === "suspended") {
      await this.outputCtx.resume().catch((err) => {
        console.warn("[AURA] Output AudioContext resume blocked:", err);
      });
    }
    if (speakerDeviceId && speakerDeviceId !== "default") {
      await this.setSpeakerDevice(speakerDeviceId);
    }
    return this.outputCtx;
  }

  public async setSpeakerDevice(deviceId: string): Promise<void> {
    if (!this.outputCtx) return;
    const ctxWithSink = this.outputCtx as AudioContext & {
      setSinkId?: (id: string) => Promise<void>;
    };
    if (typeof ctxWithSink.setSinkId === "function") {
      try {
        await ctxWithSink.setSinkId(deviceId === "default" ? "" : deviceId);
      } catch (err) {
        console.warn("[AURA] Speaker output selection unavailable:", err);
      }
    }
  }

  public stopPlayback(): void {
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch (err) {
        console.debug("[AURA] Audio source already stopped:", err);
      }
    }
    this.activeSources.clear();
    if (this.outputCtx) {
      this.nextStartTime = this.outputCtx.currentTime;
    } else {
      this.nextStartTime = 0;
    }
    this.isSpeaking = false;
    this.lipSync.reset();
  }

  public interrupt(): void {
    this.stopPlayback();
    this.callbacks.onInterrupted();
    if (this.isConnected) {
      this.callbacks.onStateChange("listening");
    } else {
      this.callbacks.onStateChange("ready");
    }
  }

  private schedulePcm24kChunk(base64: string): void {
    if (!this.outputCtx || !this.outputGain) return;
    const samples = base64Pcm16ToFloat32(base64);
    if (samples.length === 0) return;

    const buffer = this.outputCtx.createBuffer(1, samples.length, OUTPUT_SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);

    const src = this.outputCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.outputGain);

    const now = this.outputCtx.currentTime;
    if (this.nextStartTime < now + 0.02) {
      this.nextStartTime = now + 0.04;
    }
    src.start(this.nextStartTime);
    this.nextStartTime += buffer.duration;

    this.activeSources.add(src);
    if (!this.isSpeaking) {
      this.isSpeaking = true;
      this.callbacks.onStateChange("speaking");
    }

    src.onended = () => {
      this.activeSources.delete(src);
      src.disconnect();
      if (this.activeSources.size === 0) {
        this.isSpeaking = false;
        this.callbacks.onStateChange(this.isConnected ? "listening" : "ready");
      }
    };
  }

  /**
   * Plays a base64 WAV audio response (from Gemini 3.8 TTS) through the exact
   * same AudioContext + AnalyserNode so VRM lip sync and hologram audio visuals
   * respond identically in text chat mode.
   */
  public async playWavBase64(
    base64: string,
    speakerDeviceId = "default"
  ): Promise<void> {
    this.stopPlayback();
    try {
      const ctx = await this.ensureOutputContext(speakerDeviceId);
      if (!this.outputGain) return;
      const arrayBuffer = base64ToArrayBuffer(base64);
      const decoded = await ctx.decodeAudioData(arrayBuffer);

      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.connect(this.outputGain);

      this.activeSources.add(src);
      this.isSpeaking = true;
      this.callbacks.onStateChange("speaking");

      src.onended = () => {
        this.activeSources.delete(src);
        src.disconnect();
        this.isSpeaking = false;
        this.callbacks.onStateChange(this.isConnected ? "listening" : "ready");
      };
      src.start(ctx.currentTime + 0.02);
    } catch (err) {
      this.isSpeaking = false;
      this.callbacks.onStateChange(this.isConnected ? "listening" : "ready");
      this.callbacks.onError(
        err instanceof Error ? `Audio playback failed: ${err.message}` : "Audio playback failed."
      );
    }
  }

  public sendLiveText(text: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected) {
      return false;
    }
    this.stopPlayback();
    this.ws.send(JSON.stringify({ type: "text", text }));
    this.callbacks.onStateChange("thinking");
    return true;
  }

  public sendContextUpdate(settings: AuraSettings): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected) {
      return;
    }
    this.ws.send(
      JSON.stringify({
        type: "contextUpdate",
        systemPrompt: settings.systemPrompt,
        language: settings.language,
        responseStyle: settings.responseStyle,
      })
    );
  }

  public async start(settings: AuraSettings): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;

    this.isManualStop = false;
    this.callbacks.onStateChange("connecting");

    // 1. Check browser media support
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.callbacks.onStateChange("error");
      this.callbacks.onError(
        "Your browser does not support microphone capture. Try using a modern desktop Chrome, Edge, or Firefox browser.",
        "UNSUPPORTED_BROWSER"
      );
      return;
    }

    // 2. Initialize playback context immediately under user gesture
    await this.ensureOutputContext(settings.speakerDeviceId);

    // 3. Request microphone permission
    try {
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      };
      if (settings.micDeviceId && settings.micDeviceId !== "default") {
        audioConstraints.deviceId = { exact: settings.micDeviceId };
      }
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
      });
    } catch (err) {
      const domErr = err as { name?: string; message?: string };
      this.callbacks.onStateChange("error");
      if (domErr?.name === "NotAllowedError" || domErr?.name === "PermissionDeniedError") {
        this.callbacks.onError(
          "Microphone permission was denied. Please allow microphone access in your browser and try again.",
          "MIC_DENIED"
        );
      } else if (domErr?.name === "NotFoundError" || domErr?.name === "DevicesNotFoundError") {
        this.callbacks.onError(
          "No microphone device was detected. Connect a microphone or use text chat instead.",
          "MIC_MISSING"
        );
      } else {
        this.callbacks.onError(
          domErr?.message || "Failed to access microphone.",
          "MIC_ERROR"
        );
      }
      return;
    }

    // 4. Open WebSocket to server Gemini Live bridge
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws/live`;

    try {
      this.ws = new WebSocket(wsUrl);
    } catch (err) {
      console.error("[AURA] WebSocket initialization error:", err);
      this.stop();
      this.callbacks.onStateChange("error");
      this.callbacks.onError("Could not initialize real-time voice WebSocket connection.", "WS_ERROR");
      return;
    }

    this.ws.onopen = () => {
      if (!this.ws) return;
      this.ws.send(
        JSON.stringify({
          type: "setup",
          config: {
            model: settings.liveModel,
            voiceName: settings.voiceName,
            language: settings.language,
            responseStyle: settings.responseStyle,
            systemPrompt: settings.systemPrompt,
            thinkingLevel: settings.thinkingLevel,
          },
        })
      );
    };

    this.ws.onmessage = (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data));
      } catch (err) {
        console.warn("[AURA] Ignored malformed WebSocket payload:", err);
        return;
      }

      const type = msg.type;
      if (type === "ready") {
        this.isConnected = true;
        this.callbacks.onConnectionChange(true);
        this.callbacks.onStateChange("listening");
        this.startMicCapture();
        return;
      }

      if (type === "audio" && typeof msg.data === "string") {
        this.schedulePcm24kChunk(msg.data);
        return;
      }

      if (type === "inputTranscript" && typeof msg.text === "string") {
        this.callbacks.onInputTranscript(msg.text);
        return;
      }

      if (type === "outputTranscript" && typeof msg.text === "string") {
        this.callbacks.onOutputTranscript(msg.text);
        return;
      }

      if (type === "interrupted") {
        this.stopPlayback();
        this.callbacks.onInterrupted();
        this.callbacks.onStateChange("listening");
        return;
      }

      if (type === "status" && msg.state === "thinking") {
        if (!this.isSpeaking) {
          this.callbacks.onStateChange("thinking");
        }
        return;
      }

      if (type === "turnComplete") {
        this.callbacks.onTurnComplete();
        if (this.activeSources.size === 0) {
          this.isSpeaking = false;
          this.callbacks.onStateChange("listening");
        }
        return;
      }

      if (type === "uiAction") {
        if (msg.action === "expression" && typeof msg.value === "string") {
          this.callbacks.onExpressionHint(msg.value as AssistantExpression);
        } else {
          this.callbacks.onToolAction(String(msg.action), msg);
        }
        return;
      }

      if (type === "toolCall") {
        this.callbacks.onToolAction("toolCall", msg);
        return;
      }

      if (type === "error") {
        const message = typeof msg.message === "string" ? msg.message : "Live voice session error.";
        const code = typeof msg.code === "string" ? msg.code : "LIVE_ERROR";
        this.callbacks.onError(message, code);
        if (code === "MISSING_API_KEY" || code === "API_KEY_INVALID" || code === "PERMISSION_DENIED") {
          this.stop("error");
        }
        return;
      }

      if (type === "closed") {
        if (!this.isManualStop) {
          const reason = typeof msg.reason === "string" ? msg.reason : "Voice session closed.";
          if (msg.code && msg.code !== 1000) {
            this.callbacks.onError(reason, "SESSION_CLOSED");
          }
          this.stop("offline");
        }
      }
    };

    this.ws.onerror = () => {
      if (!this.isManualStop) {
        this.callbacks.onError("Real-time voice connection failed. Please try reconnecting.", "WS_ERROR");
      }
    };

    this.ws.onclose = () => {
      if (!this.isManualStop) {
        if (!this.isConnected) {
          this.callbacks.onError(
            "Unable to establish real-time voice session. Please try again.",
            "WS_CLOSED_EARLY"
          );
          this.stop("error");
        } else {
          this.stop("offline");
        }
      }
    };
  }

  private startMicCapture(): void {
    if (!this.micStream) return;
    try {
      this.inputCtx = new AudioContext({ sampleRate: INPUT_TARGET_RATE });
    } catch (err) {
      console.warn("[AURA] 16kHz input AudioContext unsupported; falling back to default rate:", err);
      this.inputCtx = new AudioContext();
    }
    this.inputCtx.resume().catch((err) => {
      console.warn("[AURA] Input AudioContext resume blocked:", err);
    });

    this.micSource = this.inputCtx.createMediaStreamSource(this.micStream);
    // Use ScriptProcessorNode (4096 buffer) for universal cross-browser compatibility in iframes
    this.micProcessor = this.inputCtx.createScriptProcessor(4096, 1, 1);
    // Route processor through zero-gain sink so onaudioprocess fires without echoing mic to speakers
    this.micSinkGain = this.inputCtx.createGain();
    this.micSinkGain.gain.value = 0;

    const nativeRate = this.inputCtx.sampleRate;

    this.micProcessor.onaudioprocess = (event) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected) return;
      if (this.micMuted) {
        this.callbacks.onMicLevel(0);
        return;
      }

      const raw = event.inputBuffer.getChannelData(0);
      const gainAdjusted = new Float32Array(raw.length);
      for (let i = 0; i < raw.length; i++) {
        gainAdjusted[i] = Math.max(-1, Math.min(1, raw[i] * this.micSensitivity));
      }

      const rms = computeRms(gainAdjusted);
      this.callbacks.onMicLevel(Math.min(1, rms * 5.5));

      const pcm16k =
        nativeRate !== INPUT_TARGET_RATE
          ? resampleFloat32(gainAdjusted, nativeRate, INPUT_TARGET_RATE)
          : gainAdjusted;

      const base64 = float32ToPcm16Base64(pcm16k);
      this.ws.send(JSON.stringify({ type: "audio", data: base64 }));
    };

    this.micSource.connect(this.micProcessor);
    this.micProcessor.connect(this.micSinkGain);
    this.micSinkGain.connect(this.inputCtx.destination);
  }

  public stop(finalState: AssistantState = "offline"): void {
    this.isManualStop = true;
    this.isConnected = false;
    this.callbacks.onConnectionChange(false);
    this.callbacks.onMicLevel(0);

    this.stopPlayback();

    if (this.micProcessor) {
      this.micProcessor.onaudioprocess = null;
      this.micProcessor.disconnect();
      this.micProcessor = null;
    }
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    if (this.micSinkGain) {
      this.micSinkGain.disconnect();
      this.micSinkGain = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) track.stop();
      this.micStream = null;
    }
    if (this.inputCtx) {
      this.inputCtx.close().catch((err) => {
        console.warn("[AURA] Input AudioContext close warning:", err);
      });
      this.inputCtx = null;
    }

    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: "stop" }));
        }
        this.ws.close();
      } catch (err) {
        console.warn("[AURA] WebSocket close warning:", err);
      }
      this.ws = null;
    }

    this.callbacks.onStateChange(finalState);
  }

  public dispose(): void {
    this.stop("offline");
    if (this.outputCtx) {
      this.outputCtx.close().catch((err) => {
        console.warn("[AURA] Output AudioContext close warning:", err);
      });
      this.outputCtx = null;
    }
    this.outputGain = null;
    this.outputAnalyser = null;
    this.lipSync.attachAnalyser(null);
  }
}

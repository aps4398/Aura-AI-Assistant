import { LipSyncFrame, VisemeWeights } from "../types/aura";

const SILENCE_THRESHOLD = 0.018;
const SPECTRUM_BINS = 32;

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * Math.min(dt, 0.1)));
}

/**
 * Real-time Web Audio analyzer converting AURA's output audio stream
 * into smooth VRM vowel visemes (A, I, U, E, O) and frequency metrics.
 *
 * Uses RMS amplitude gating and approximate formant band ratios (F1/F2):
 * - Low vowel energy (250-650 Hz) -> 'aa' / 'oh'
 * - Mid-low rounded energy (300-800 Hz, suppressed high) -> 'ou'
 * - Mid-high front energy (900-2400 Hz) -> 'ee'
 * - High bright/sibilant energy (2000-4500 Hz) -> 'ih'
 *
 * Remains strictly closed (all zeros) when silent or when only user mic is active.
 */
export class LipSyncEngine {
  private analyser: AnalyserNode | null = null;
  private sampleRate = 24000;
  private freqData: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private timeData: Float32Array<ArrayBuffer> = new Float32Array(0);
  private spectrum = new Float32Array(SPECTRUM_BINS);

  private smoothedVolume = 0;
  private smoothedBass = 0;
  private smoothedMid = 0;
  private smoothedHigh = 0;
  private visemes: VisemeWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  private isSpeaking = false;
  private holdTimer = 0;

  public attachAnalyser(analyser: AnalyserNode | null, sampleRate = 24000): void {
    this.analyser = analyser;
    this.sampleRate = sampleRate;
    if (analyser) {
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      this.freqData = new Uint8Array(analyser.frequencyBinCount);
      this.timeData = new Float32Array(analyser.fftSize);
    } else {
      this.freqData = new Uint8Array(0);
      this.timeData = new Float32Array(0);
    }
  }

  public reset(): void {
    this.smoothedVolume = 0;
    this.smoothedBass = 0;
    this.smoothedMid = 0;
    this.smoothedHigh = 0;
    this.visemes = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    this.isSpeaking = false;
    this.holdTimer = 0;
    this.spectrum.fill(0);
  }

  private bandEnergy(minHz: number, maxHz: number): number {
    if (!this.analyser || this.freqData.length === 0) return 0;
    const nyquist = this.sampleRate / 2;
    const binHz = nyquist / this.freqData.length;
    const start = Math.max(0, Math.floor(minHz / binHz));
    const end = Math.min(this.freqData.length - 1, Math.ceil(maxHz / binHz));
    if (end <= start) return 0;
    let sum = 0;
    for (let i = start; i <= end; i++) {
      sum += this.freqData[i];
    }
    return sum / ((end - start + 1) * 255);
  }

  public update(dt: number, playbackActive: boolean): LipSyncFrame {
    let rms = 0;
    let tAa = 0;
    let tIh = 0;
    let tOu = 0;
    let tEe = 0;
    let tOh = 0;
    let bass = 0;
    let mid = 0;
    let high = 0;

    if (this.analyser && playbackActive && this.freqData.length > 0) {
      this.analyser.getByteFrequencyData(this.freqData);
      this.analyser.getFloatTimeDomainData(this.timeData);

      let sumSq = 0;
      for (let i = 0; i < this.timeData.length; i++) {
        sumSq += this.timeData[i] * this.timeData[i];
      }
      rms = Math.sqrt(sumSq / this.timeData.length);

      // Extract vocal band energies
      const fLow = this.bandEnergy(120, 420); // Fundamental / closed vowels
      const fMidLow = this.bandEnergy(420, 950); // F1 core ('aa', 'oh')
      const fMidHigh = this.bandEnergy(950, 2200); // F2 front ('ee', 'aa')
      const fHigh = this.bandEnergy(2200, 4600); // Brightness / sibilance ('ih')

      bass = Math.min(1, fLow * 1.9);
      mid = Math.min(1, (fMidLow + fMidHigh) * 1.15);
      high = Math.min(1, fHigh * 2.1);

      // Downsample spectrum for visualizer
      const usableBins = Math.min(this.freqData.length, 96);
      const step = usableBins / SPECTRUM_BINS;
      for (let i = 0; i < SPECTRUM_BINS; i++) {
        const idx = Math.min(this.freqData.length - 1, Math.floor(i * step));
        const val = this.freqData[idx] / 255;
        this.spectrum[i] = damp(this.spectrum[i], val, 18, dt);
      }

      if (rms > SILENCE_THRESHOLD) {
        this.holdTimer = 0.08;
        const amp = Math.min(1, (rms - SILENCE_THRESHOLD) * 6.5);
        const total = fLow + fMidLow + fMidHigh + fHigh + 0.001;

        const rLow = fLow / total;
        const rMidLow = fMidLow / total;
        const rMidHigh = fMidHigh / total;
        const rHigh = fHigh / total;

        // Formant heuristic distribution normalized softly
        tAa = amp * Math.min(1, rMidLow * 2.3 + rMidHigh * 0.45);
        tOh = amp * Math.min(1, rLow * 1.4 + rMidLow * 1.5) * Math.max(0, 1 - rHigh * 2.4);
        tOu = amp * Math.min(1, rLow * 2.2) * Math.max(0, 1 - rMidHigh * 2.0);
        tEe = amp * Math.min(1, rMidHigh * 2.1 + rHigh * 0.7);
        tIh = amp * Math.min(1, rHigh * 2.4 + rMidHigh * 0.5);

        // Gently boost the dominant vowel so mouth articulation reads clearly
        const peak = Math.max(tAa, tIh, tOu, tEe, tOh, 0.001);
        const boost = (val: number) => Math.min(1, val * (val / peak) * 1.05);
        tAa = boost(tAa);
        tIh = boost(tIh);
        tOu = boost(tOu);
        tEe = boost(tEe);
        tOh = boost(tOh);
      } else {
        this.holdTimer = Math.max(0, this.holdTimer - dt);
      }
    } else {
      this.holdTimer = Math.max(0, this.holdTimer - dt);
      for (let i = 0; i < SPECTRUM_BINS; i++) {
        this.spectrum[i] = damp(this.spectrum[i], 0, 10, dt);
      }
    }

    const active = playbackActive && (rms > SILENCE_THRESHOLD || this.holdTimer > 0);
    this.isSpeaking = active;

    // Fast attack, graceful release
    const volLambda = rms > this.smoothedVolume ? 24 : 11;
    this.smoothedVolume = damp(this.smoothedVolume, Math.min(1, rms * 5.2), volLambda, dt);
    this.smoothedBass = damp(this.smoothedBass, bass, 16, dt);
    this.smoothedMid = damp(this.smoothedMid, mid, 18, dt);
    this.smoothedHigh = damp(this.smoothedHigh, high, 20, dt);

    const attack = 24;
    const release = 14;
    this.visemes.aa = damp(this.visemes.aa, tAa, tAa > this.visemes.aa ? attack : release, dt);
    this.visemes.ih = damp(this.visemes.ih, tIh, tIh > this.visemes.ih ? attack : release, dt);
    this.visemes.ou = damp(this.visemes.ou, tOu, tOu > this.visemes.ou ? attack : release, dt);
    this.visemes.ee = damp(this.visemes.ee, tEe, tEe > this.visemes.ee ? attack : release, dt);
    this.visemes.oh = damp(this.visemes.oh, tOh, tOh > this.visemes.oh ? attack : release, dt);

    // Clamp tiny residual drift strictly to zero
    if (this.visemes.aa < 0.004) this.visemes.aa = 0;
    if (this.visemes.ih < 0.004) this.visemes.ih = 0;
    if (this.visemes.ou < 0.004) this.visemes.ou = 0;
    if (this.visemes.ee < 0.004) this.visemes.ee = 0;
    if (this.visemes.oh < 0.004) this.visemes.oh = 0;

    return {
      volume: this.smoothedVolume,
      bass: this.smoothedBass,
      mid: this.smoothedMid,
      high: this.smoothedHigh,
      isSpeaking: this.isSpeaking,
      visemes: { ...this.visemes },
      spectrum: this.spectrum,
    };
  }
}

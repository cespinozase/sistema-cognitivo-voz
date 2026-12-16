/**
 * Buffer maestro de audio PCM crudo (0..12.0 s) con análisis auxiliar en tiempo real:
 * - Almacena PCM crudo intacto fiel al ADC en `rawPcm` (sin filtrado).
 * - Detecta clipping pre-HPF (|x| >= 0.99), ráfagas sostenidas (>= 3) y consecutivas (>= 10).
 * - Aplica filtro pasa-altos Butterworth 2.º orden (55 Hz, Direct Form II Transposed)
 *   exclusivamente para RMS, picos de forma de onda (2400 bins), piso de ruido (p10)
 *   y chunks de streaming STFT.
 *
 * Plan Maestro v1.4 — Agente 2 (Audio).
 */

import { AUDIO_CONFIG } from '../config/constants.js';

const DB_FLOOR = -96.0;
const LINEAR_FLOOR = Math.pow(10, DB_FLOOR / 20);

function linearToDbfs(value) {
  if (!Number.isFinite(value) || value <= LINEAR_FLOOR) {
    return DB_FLOOR;
  }
  return 20 * Math.log10(value);
}

/**
 * Calcula coeficientes de un filtro pasa-altos Butterworth 2.º orden
 * vía transformada bilineal (Direct Form II Transposed).
 */
function computeButterworthHpf2(sampleRate, cutoffHz, q = Math.SQRT1_2) {
  const safeFc = Math.max(1.0, Math.min(cutoffHz, sampleRate * 0.45));
  const w0 = (2 * Math.PI * safeFc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const a0 = 1 + alpha;

  return {
    b0: ((1 + cosW0) * 0.5) / a0,
    b1: -(1 + cosW0) / a0,
    b2: ((1 + cosW0) * 0.5) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0
  };
}

export class VoiceAudioBuffer {
  constructor(sampleRate, durationSec = AUDIO_CONFIG.DURATION_SEC) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new RangeError(`sampleRate inválido: ${sampleRate}`);
    }
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      throw new RangeError(`durationSec inválido: ${durationSec}`);
    }

    this.sampleRate = sampleRate;
    this.durationSec = durationSec;
    this.capacitySamples = Math.max(1, Math.round(sampleRate * durationSec));

    // PCM crudo intacto (0..12.0 s)
    this.rawPcm = new Float32Array(this.capacitySamples);
    this.recordedSamples = 0;
    this.isFull = false;

    // Cubetas min/max y clipping para la forma de onda (2400 bins = 5 ms/bin en 12 s)
    this.waveformBins = AUDIO_CONFIG.WAVEFORM_BINS;
    this.peaksMin = new Float32Array(this.waveformBins);
    this.peaksMax = new Float32Array(this.waveformBins);
    this.binClip = new Uint8Array(this.waveformBins);
    this._binHasData = new Uint8Array(this.waveformBins);
    this.filledBins = 0;

    // Coeficientes y estado del HPF auxiliar 55 Hz (Direct Form II Transposed)
    const coeff = computeButterworthHpf2(
      sampleRate,
      AUDIO_CONFIG.HPF_DC_CUTOFF_HZ,
      AUDIO_CONFIG.HPF_DC_Q
    );
    this._b0 = coeff.b0;
    this._b1 = coeff.b1;
    this._b2 = coeff.b2;
    this._a1 = coeff.a1;
    this._a2 = coeff.a2;
    this._z1 = 0.0;
    this._z2 = 0.0;

    // Estado de clipping pre-HPF
    this.totalClippedSamples = 0;
    this.maxConsecutiveClips = 0;
    this.sustainedClip = false;
    this._currentClipRun = 0;

    // Historial de RMS por bloque para estimación incremental del piso de ruido (percentil 10)
    this.blockRmsHistory = [];
    this._sortedRmsHistory = [];
    this.noiseFloorDbfs = null;
  }

  get recordedDuration() {
    return this.recordedSamples / this.sampleRate;
  }

  reset() {
    this.rawPcm.fill(0);
    this.recordedSamples = 0;
    this.isFull = false;

    this.peaksMin.fill(0);
    this.peaksMax.fill(0);
    this.binClip.fill(0);
    this._binHasData.fill(0);
    this.filledBins = 0;

    this._z1 = 0.0;
    this._z2 = 0.0;

    this.totalClippedSamples = 0;
    this.maxConsecutiveClips = 0;
    this.sustainedClip = false;
    this._currentClipRun = 0;

    this.blockRmsHistory.length = 0;
    this._sortedRmsHistory.length = 0;
    this.noiseFloorDbfs = null;
  }

  _insertSortedRms(rmsDbfs) {
    const arr = this._sortedRmsHistory;
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] < rmsDbfs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    arr.splice(lo, 0, rmsDbfs);

    const n = arr.length;
    if (n === 1) {
      return arr[0];
    }
    const pos = 0.1 * (n - 1);
    const idxLo = Math.floor(pos);
    const idxHi = Math.ceil(pos);
    const frac = pos - idxLo;
    return arr[idxLo] + frac * (arr[idxHi] - arr[idxLo]);
  }

  appendBlock(rawSamples) {
    const startSample = this.recordedSamples;
    const startTimeSec = startSample / this.sampleRate;

    if (!rawSamples || rawSamples.length === 0 || this.isFull) {
      return {
        startSample,
        sampleCount: 0,
        startTimeSec,
        endTimeSec: startTimeSec,
        recordedSamples: this.recordedSamples,
        recordedDuration: startTimeSec,
        isFull: this.isFull,
        rms: 0,
        rmsDbfs: DB_FLOOR,
        peak: 0,
        peakDbfs: DB_FLOOR,
        clippedSamples: 0,
        sustainedClip: this.sustainedClip,
        isClipping: false,
        totalClippedSamples: this.totalClippedSamples,
        maxConsecutiveClips: this.maxConsecutiveClips,
        noiseFloorDbfs: this.noiseFloorDbfs,
        dirtyBinRange: null,
        filteredChunk: new Float32Array(0)
      };
    }

    const remaining = this.capacitySamples - startSample;
    const n = rawSamples.length < remaining ? rawSamples.length : remaining;
    const filteredChunk = new Float32Array(n);

    const rawPcm = this.rawPcm;
    const peaksMin = this.peaksMin;
    const peaksMax = this.peaksMax;
    const binClip = this.binClip;
    const binHasData = this._binHasData;
    const waveformBins = this.waveformBins;
    const capacitySamples = this.capacitySamples;
    const binScale = waveformBins / capacitySamples;

    const clipThreshold = AUDIO_CONFIG.CLIP_THRESHOLD;
    const clipSustainedThreshold = AUDIO_CONFIG.CLIP_SUSTAINED_CONSECUTIVE;

    const b0 = this._b0;
    const b1 = this._b1;
    const b2 = this._b2;
    const a1 = this._a1;
    const a2 = this._a2;
    let z1 = this._z1;
    let z2 = this._z2;

    let currentClipRun = this._currentClipRun;
    let maxConsecutiveClips = this.maxConsecutiveClips;
    let totalClippedSamples = this.totalClippedSamples;
    let sustainedClip = this.sustainedClip;

    let clippedSamples = 0;
    let sumSq = 0.0;
    let peak = 0.0;
    let minBin = waveformBins;
    let maxBin = -1;

    for (let i = 0; i < n; i++) {
      const sampleVal = rawSamples[i];
      const x = Number.isFinite(sampleVal) ? sampleVal : 0.0;
      const sampleIdx = startSample + i;

      // 1. Almacenamiento PCM crudo intacto
      rawPcm[sampleIdx] = x;

      // 2. Detección de clipping pre-HPF
      const absX = x < 0 ? -x : x;
      let isSampleClipped = false;
      if (absX >= clipThreshold) {
        isSampleClipped = true;
        clippedSamples++;
        totalClippedSamples++;
        currentClipRun++;
        if (currentClipRun > maxConsecutiveClips) {
          maxConsecutiveClips = currentClipRun;
        }
        if (currentClipRun >= clipSustainedThreshold) {
          sustainedClip = true;
        }
      } else {
        currentClipRun = 0;
      }

      // 3. Filtrado HPF auxiliar 55 Hz (Direct Form II Transposed)
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      filteredChunk[i] = y;

      // 4. Estadísticas de energía y pico sobre señal filtrada
      sumSq += y * y;
      const absY = y < 0 ? -y : y;
      if (absY > peak) {
        peak = absY;
      }

      // 5. Actualización de cubetas min/max y clipping para waveform
      let binIdx = Math.floor(sampleIdx * binScale);
      if (binIdx >= waveformBins) {
        binIdx = waveformBins - 1;
      }
      if (binIdx < minBin) minBin = binIdx;
      if (binIdx > maxBin) maxBin = binIdx;

      if (binHasData[binIdx] === 0) {
        peaksMin[binIdx] = y;
        peaksMax[binIdx] = y;
        binHasData[binIdx] = 1;
      } else {
        if (y < peaksMin[binIdx]) peaksMin[binIdx] = y;
        if (y > peaksMax[binIdx]) peaksMax[binIdx] = y;
      }
      if (isSampleClipped) {
        binClip[binIdx] = 1;
      }
    }

    this._z1 = z1;
    this._z2 = z2;
    this._currentClipRun = currentClipRun;
    this.maxConsecutiveClips = maxConsecutiveClips;
    this.totalClippedSamples = totalClippedSamples;
    this.sustainedClip = sustainedClip;

    this.recordedSamples = startSample + n;
    this.isFull = this.recordedSamples >= capacitySamples;
    this.filledBins = Math.min(waveformBins, Math.ceil(this.recordedSamples * binScale));

    const rms = Math.sqrt(sumSq / n);
    const rmsDbfs = linearToDbfs(rms);
    const peakDbfs = linearToDbfs(peak);

    this.blockRmsHistory.push(rmsDbfs);
    this.noiseFloorDbfs = this._insertSortedRms(rmsDbfs);

    const endTimeSec = this.recordedSamples / this.sampleRate;

    return {
      startSample,
      sampleCount: n,
      startTimeSec,
      endTimeSec,
      recordedSamples: this.recordedSamples,
      recordedDuration: endTimeSec,
      isFull: this.isFull,
      rms,
      rmsDbfs,
      peak,
      peakDbfs,
      clippedSamples,
      sustainedClip,
      isClipping: clippedSamples > 0,
      totalClippedSamples,
      maxConsecutiveClips,
      noiseFloorDbfs: this.noiseFloorDbfs,
      dirtyBinRange: maxBin >= minBin ? { startBin: minBin, endBin: maxBin } : null,
      filteredChunk
    };
  }

  /**
   * Extrae una copia independiente (slice) del PCM crudo en [startSec, endSec].
   * Nunca transfiere ni expone el buffer interno `rawPcm`.
   */
  getRawSlice(startSec, endSec) {
    const reqStart = Number.isFinite(startSec) ? Math.max(0, startSec) : 0;
    const reqEnd = Number.isFinite(endSec) ? Math.max(reqStart, endSec) : this.recordedDuration;

    const startSample = Math.max(
      0,
      Math.min(this.recordedSamples, Math.floor(reqStart * this.sampleRate))
    );
    const endSample = Math.max(
      startSample,
      Math.min(this.recordedSamples, Math.ceil(reqEnd * this.sampleRate))
    );

    const samples = this.rawPcm.slice(startSample, endSample);

    const clipThreshold = AUDIO_CONFIG.CLIP_THRESHOLD;
    let clippedSamples = 0;
    let currentRun = 0;
    let maxConsecutiveClips = 0;

    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      if ((v < 0 ? -v : v) >= clipThreshold) {
        clippedSamples++;
        currentRun++;
        if (currentRun > maxConsecutiveClips) {
          maxConsecutiveClips = currentRun;
        }
      } else {
        currentRun = 0;
      }
    }

    return {
      samples,
      startSample,
      endSample,
      startSec: startSample / this.sampleRate,
      endSec: endSample / this.sampleRate,
      clippedSamples,
      maxConsecutiveClips
    };
  }

  /** Alias de conveniencia compatible con el Plan Maestro (Sección 4.1). */
  getSlice(startSec, endSec) {
    return this.getRawSlice(startSec, endSec);
  }

  /**
   * Proyecta las cubetas de forma de onda (2400 bins) a un número arbitrario de columnas.
   */
  getWaveformColumns(colCount) {
    const cols = Math.max(1, Math.floor(colCount || 1));
    const mins = new Float32Array(cols);
    const maxs = new Float32Array(cols);
    const clips = new Uint8Array(cols);

    if (this.recordedSamples === 0 || this.filledBins === 0) {
      return { mins, maxs, clips, filledCols: 0 };
    }

    const totalBins = this.waveformBins;
    const filledBins = this.filledBins;
    const filledCols = Math.min(
      cols,
      Math.max(1, Math.ceil((this.recordedSamples / this.capacitySamples) * cols))
    );

    const peaksMin = this.peaksMin;
    const peaksMax = this.peaksMax;
    const binClip = this.binClip;
    const binHasData = this._binHasData;

    for (let c = 0; c < filledCols; c++) {
      let b0 = Math.floor((c * totalBins) / cols);
      let b1 = Math.floor(((c + 1) * totalBins) / cols);
      if (b1 <= b0) {
        b1 = b0 + 1;
      }
      if (b0 >= filledBins) {
        b0 = filledBins - 1;
      }
      if (b1 > filledBins) {
        b1 = filledBins;
      }

      let hasAny = false;
      let colMin = 0.0;
      let colMax = 0.0;
      let colClip = 0;

      for (let b = b0; b < b1; b++) {
        if (binHasData[b] === 0) continue;
        const mn = peaksMin[b];
        const mx = peaksMax[b];
        if (!hasAny) {
          colMin = mn;
          colMax = mx;
          hasAny = true;
        } else {
          if (mn < colMin) colMin = mn;
          if (mx > colMax) colMax = mx;
        }
        if (binClip[b] !== 0) {
          colClip = 1;
        }
      }

      if (hasAny) {
        mins[c] = colMin;
        maxs[c] = colMax;
        clips[c] = colClip;
      }
    }

    return { mins, maxs, clips, filledCols };
  }
}

export function createVoiceAudioBuffer(sampleRate, durationSec = AUDIO_CONFIG.DURATION_SEC) {
  return new VoiceAudioBuffer(sampleRate, durationSec);
}

/**
 * Métricas de perturbación vocal y análisis de segmento estacionario:
 * - Filtro pasa-altos Butterworth 2.º orden bidireccional fase cero (filtfilt, fc = 55 Hz)
 * - Selector jerárquico de segmento estacionario (Opción A / C1: Prioridad 1 -> 2 -> 3)
 * - Segmentación de ciclos glóticos sub-muestra (correlación cruzada guiada por F0)
 * - Jitter local (%), Shimmer local (%) y Shimmer (dB) según definiciones Praat
 * - HNR de Boersma (autocorrelación FFT des-sesgada por ventana Hann)
 * - Evaluación integral de compuertas de validez (Tabla 4.4.1 / VALIDITY_THRESHOLDS)
 * Plan Maestro v1.4 — Agente 4 (Métricas Vocales).
 */

import {
  AUDIO_CONFIG,
  PITCH_CONFIG,
  VALIDITY_THRESHOLDS,
  getFFTConfigForSampleRate
} from '../config/constants.js';
import { createFFTPlan, fft, ifft, createWindow, parabolicPeak } from './fft.js';
import { createPitchEstimator } from './pitch.js';

const TWO_PI = 2.0 * Math.PI;
const DB_FLOOR = -120.0;
const RMS_FLOOR = 1e-6;

const hnrFftPlanCache = new Map();
const hnrHannAutoCache = new Map();

function nextPow2(n) {
  let p = 2;
  while (p < n) p <<= 1;
  return p;
}

function getCachedFFTPlan(N) {
  let plan = hnrFftPlanCache.get(N);
  if (!plan) {
    plan = createFFTPlan(N);
    if (hnrFftPlanCache.size > 8) hnrFftPlanCache.clear();
    hnrFftPlanCache.set(N, plan);
  }
  return plan;
}

function getCachedHannAutocorr(L, fftN) {
  const key = `${L}:${fftN}`;
  let entry = hnrHannAutoCache.get(key);
  if (!entry) {
    const win = createWindow('hann', L);
    const plan = getCachedFFTPlan(fftN);
    const re = new Float64Array(fftN);
    const im = new Float64Array(fftN);
    for (let i = 0; i < L; i++) {
      re[i] = win[i];
    }
    fft(plan, re, im);
    for (let k = 0; k < fftN; k++) {
      re[k] = re[k] * re[k] + im[k] * im[k];
      im[k] = 0.0;
    }
    ifft(plan, re, im);
    const r0 = re[0] > 1e-18 ? re[0] : 1.0;
    const rw = new Float64Array(L);
    for (let tau = 0; tau < L; tau++) {
      rw[tau] = re[tau] / r0;
    }
    entry = { win, rw };
    if (hnrHannAutoCache.size > 12) hnrHannAutoCache.clear();
    hnrHannAutoCache.set(key, entry);
  }
  return entry;
}

function medianOfSorted(sorted) {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = n >> 1;
  return (n & 1) === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function computeMedianAndRobustCV(values) {
  const n = values.length;
  if (n === 0) {
    return { mean: 0, median: 0, std: 0, cvRob: 1.0, sdSemitones: 0 };
  }
  const sorted = Float64Array.from(values).sort();
  const median = medianOfSorted(sorted);

  let sum = 0.0;
  for (let i = 0; i < n; i++) sum += values[i];
  const mean = sum / n;

  let sumSq = 0.0;
  let sumSt = 0.0;
  let sumStSq = 0.0;
  const absDevs = new Float64Array(n);
  const invMed = median > 1e-12 ? 1.0 / median : 0.0;

  for (let i = 0; i < n; i++) {
    const v = values[i];
    const diff = v - mean;
    sumSq += diff * diff;
    absDevs[i] = Math.abs(v - median);
    if (v > 0 && invMed > 0) {
      const st = 12.0 * Math.log2(v * invMed);
      sumSt += st;
      sumStSq += st * st;
    }
  }

  const std = n > 1 ? Math.sqrt(sumSq / (n - 1)) : 0.0;
  const meanSt = sumSt / n;
  const varSt = n > 1 ? Math.max(0.0, (sumStSq - n * meanSt * meanSt) / (n - 1)) : 0.0;
  const sdSemitones = Math.sqrt(varSt);

  absDevs.sort();
  const mad = medianOfSorted(absDevs);
  const sigmaRob = 1.4826 * mad;
  const cvRob = median > 1e-12 ? sigmaRob / median : 1.0;

  return { mean, median, std, cvRob, sdSemitones };
}

function measureClipping(samples, startIdx = 0, endIdx = null) {
  const n = samples ? samples.length : 0;
  const lo = Math.max(0, startIdx | 0);
  const hi = endIdx === null ? n : Math.min(n, endIdx | 0);
  const len = Math.max(0, hi - lo);
  if (len === 0) {
    return { clippedSamples: 0, clippingRatio: 0, maxConsecutiveClips: 0 };
  }
  const thr = AUDIO_CONFIG.CLIP_THRESHOLD;
  let clipped = 0;
  let run = 0;
  let maxRun = 0;
  for (let i = lo; i < hi; i++) {
    const v = samples[i];
    if (!Number.isFinite(v) || Math.abs(v) >= thr) {
      clipped++;
      run++;
      if (run > maxRun) maxRun = run;
    } else {
      run = 0;
    }
  }
  return {
    clippedSamples: clipped,
    clippingRatio: clipped / len,
    maxConsecutiveClips: maxRun
  };
}

function computeRmsDb(samples, startIdx = 0, endIdx = null) {
  const n = samples ? samples.length : 0;
  const lo = Math.max(0, startIdx | 0);
  const hi = endIdx === null ? n : Math.min(n, endIdx | 0);
  const len = Math.max(0, hi - lo);
  if (len === 0) return DB_FLOOR;

  let sumSq = 0.0;
  for (let i = lo; i < hi; i++) {
    const v = samples[i];
    if (Number.isFinite(v)) {
      sumSq += v * v;
    }
  }
  const rms = Math.sqrt(sumSq / len);
  return rms <= RMS_FLOOR ? DB_FLOOR : 20.0 * Math.log10(rms);
}

/**
 * Filtro pasa-altos Butterworth de 2.º orden bidireccional (filtfilt, fc = 55 Hz, fase cero)
 * con padding por reflexión impar en bordes e inicialización de estado estacionario para
 * eliminar transitorios de inicio y fin.
 *
 * @param {Float32Array|Float64Array|ArrayLike<number>} samples
 * @param {number} sampleRate
 * @returns {Float32Array}
 */
export function applyZeroPhaseHighPass55(samples, sampleRate) {
  const N = samples ? samples.length : 0;
  if (N === 0) return new Float32Array(0);

  const fc = AUDIO_CONFIG.HPF_DC_CUTOFF_HZ;
  if (!Number.isFinite(sampleRate) || sampleRate <= 2.0 * fc || N < 4) {
    const out = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const v = samples[i];
      out[i] = Number.isFinite(v) ? v : 0.0;
    }
    return out;
  }

  // Coeficientes biquad Butterworth 2.º orden pasa-altos (Q = 1/sqrt(2))
  const w0 = (TWO_PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2.0 * AUDIO_CONFIG.HPF_DC_Q);
  const a0 = 1.0 + alpha;
  const invA0 = 1.0 / a0;

  const b0 = 0.5 * (1.0 + cosW0) * invA0;
  const b1 = -(1.0 + cosW0) * invA0;
  const b2 = b0;
  const a1 = -2.0 * cosW0 * invA0;
  const a2 = (1.0 - alpha) * invA0;

  // Padding por reflexión impar (~60 ms o hasta N - 1)
  const padLen = Math.min(N - 1, Math.max(24, Math.round(0.06 * sampleRate)));
  const totalLen = N + 2 * padLen;
  const buf = new Float64Array(totalLen);

  // Copiar y sanear cuerpo principal
  for (let i = 0; i < N; i++) {
    const v = samples[i];
    buf[padLen + i] = Number.isFinite(v) ? v : 0.0;
  }

  const firstVal = buf[padLen];
  const lastVal = buf[padLen + N - 1];

  // Reflexión impar borde izquierdo: 2*x[0] - x[padLen - i]
  for (let i = 0; i < padLen; i++) {
    buf[i] = 2.0 * firstVal - buf[padLen + (padLen - i)];
  }
  // Reflexión impar borde derecho: 2*x[N-1] - x[N-2-i]
  for (let i = 0; i < padLen; i++) {
    buf[padLen + N + i] = 2.0 * lastVal - buf[padLen + N - 2 - i];
  }

  // Pasada hacia adelante (Direct Form II Transposed con estado estacionario DC)
  const fwd = new Float64Array(totalLen);
  const xStart = buf[0];
  let z1 = -b0 * xStart;
  let z2 = b2 * xStart;
  for (let i = 0; i < totalLen; i++) {
    const x = buf[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    fwd[i] = y;
  }

  // Pasada hacia atrás (fase cero exacta)
  const xEnd = fwd[totalLen - 1];
  z1 = -b0 * xEnd;
  z2 = b2 * xEnd;
  const out = new Float32Array(N);
  for (let i = totalLen - 1; i >= 0; i--) {
    const x = fwd[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    const outIdx = i - padLen;
    if (outIdx >= 0 && outIdx < N) {
      out[outIdx] = Number.isFinite(y) ? y : 0.0;
    }
  }

  return out;
}

/**
 * Selector jerárquico de segmento estacionario (Opción A / C1 — Plan Maestro v1.4):
 * 1. Verifica duración grabada mínima (>= 0.80 s).
 * 2. Detecta islas sonoras, recorta transitorios (>= 150 ms o 10–20 %) y filtra pendientes
 *    (|dRMS/dt| > 15 dB/s o |dF0/dt| > 150 ct/s).
 * 3. Aplica Prioridad 1 ('cursor') -> Prioridad 2 ('auto_window') -> Prioridad 3 ('auto_full'),
 *    objetivo 1.0 s, núcleo mínimo 0.35 s, padding +/-0.25 s para filtfilt.
 *
 * @param {object} stftTracks
 * @param {object} [options]
 */
export function selectAnalysisSegment(stftTracks, options = {}) {
  const minRecSec = options.minRecordingSec ?? VALIDITY_THRESHOLDS.MIN_RECORDING_SEC;
  const minCoreSec = options.minCoreSec ?? VALIDITY_THRESHOLDS.MIN_CORE_VOICED_SEC;
  const targetSec = options.targetDurationSec ?? VALIDITY_THRESHOLDS.TARGET_SEGMENT_SEC;
  const maxSegSec = options.maxSegmentSec ?? VALIDITY_THRESHOLDS.MAX_SEGMENT_SEC;
  const padSec = options.paddingSec ?? VALIDITY_THRESHOLDS.SEGMENT_PADDING_SEC;
  const minTrimSec = options.minTrimEdgeSec ?? VALIDITY_THRESHOLDS.MIN_TRIM_EDGE_SEC;
  const maxRmsSlope = options.maxRmsSlopeDbPerSec ?? VALIDITY_THRESHOLDS.MAX_RMS_SLOPE_DB_PER_SEC;
  const maxF0Slope = options.maxF0SlopeCentsPerSec ?? VALIDITY_THRESHOLDS.MAX_F0_SLOPE_CENTS_PER_SEC;

  const sampleRate = stftTracks?.sampleRate || options.sampleRate || 48000;
  const hopSize = stftTracks?.hopSize || options.hopSize || getFFTConfigForSampleRate(sampleRate).hopSize;
  const hopSec = stftTracks?.hopSec || hopSize / sampleRate;
  const f0Track = stftTracks?.f0Track || [];
  const voicedTrack = stftTracks?.voicedTrack || [];
  const rmsDbTrack = stftTracks?.rmsDbTrack || [];
  const clarityTrack = stftTracks?.clarityTrack || [];
  const frameCount = Math.min(
    stftTracks?.frameCount ?? f0Track.length,
    f0Track.length,
    voicedTrack.length
  );

  const recordedDuration = Number.isFinite(options.recordedDuration)
    ? options.recordedDuration
    : frameCount * hopSec;
  const totalSamples = Math.max(0, Math.round(recordedDuration * sampleRate));
  const cursorTime = Math.max(0, Math.min(recordedDuration, options.cursorTime ?? 0));

  const span = options.windowSpan ?? AUDIO_CONFIG.WINDOW_SPAN_SEC;
  let winStart = options.windowStart;
  let winEnd = options.windowEnd;
  if (!Number.isFinite(winStart) || !Number.isFinite(winEnd)) {
    const durMax = Math.max(recordedDuration, span);
    winStart = cursorTime - span * 0.5;
    if (winStart < 0) winStart = 0;
    if (winStart + span > durMax) winStart = Math.max(0, durMax - span);
    winEnd = Math.min(recordedDuration, winStart + span);
  } else {
    winStart = Math.max(0, winStart);
    winEnd = Math.min(recordedDuration, winEnd);
  }

  const buildIndices = (startSec, endSec) => {
    const sSec = Math.max(0, Math.min(recordedDuration, startSec));
    const eSec = Math.max(sSec, Math.min(recordedDuration, endSec));
    const targetStartSample = Math.max(0, Math.min(totalSamples, Math.round(sSec * sampleRate)));
    const targetEndSample = Math.max(targetStartSample, Math.min(totalSamples, Math.round(eSec * sampleRate)));
    const sliceStartSample = Math.max(0, Math.round((sSec - padSec) * sampleRate));
    const sliceEndSample = Math.min(totalSamples, Math.round((eSec + padSec) * sampleRate));
    const startFrame = Math.max(0, Math.min(Math.max(0, frameCount - 1), Math.floor(sSec / hopSec)));
    const endFrame = Math.max(startFrame, Math.min(Math.max(0, frameCount - 1), Math.ceil(eSec / hopSec)));
    return {
      startSec: sSec,
      endSec: eSec,
      durationSec: eSec - sSec,
      sliceStartSample,
      sliceEndSample,
      targetStartSample,
      targetEndSample,
      targetOffsetSamples: targetStartSample - sliceStartSample,
      targetEndOffsetSamples: targetEndSample - sliceStartSample,
      startFrame,
      endFrame
    };
  };

  if (!Number.isFinite(recordedDuration) || recordedDuration < minRecSec || frameCount === 0) {
    return {
      valid: false,
      isStationaryCore: false,
      selectionMode: 'none',
      reasonCode: 'RECORDING_TOO_SHORT',
      flags: ['RECORDING_TOO_SHORT'],
      ...buildIndices(0, recordedDuration)
    };
  }

  // 1. Identificar islas sonoras continuas (tolerando a lo sumo 1 frame sordo aislado <= 16 ms)
  const isVoicedFrame = (idx) => idx >= 0 && idx < frameCount && voicedTrack[idx] === 1 && f0Track[idx] > 0;
  const islands = [];
  let i = 0;
  while (i < frameCount) {
    if (!isVoicedFrame(i)) {
      i++;
      continue;
    }
    const start = i;
    let end = i;
    i++;
    while (i < frameCount) {
      if (isVoicedFrame(i)) {
        end = i;
        i++;
      } else if (i + 1 < frameCount && isVoicedFrame(i + 1) && hopSec <= 0.020) {
        // Puente de 1 frame aislado sin romper isla
        end = i + 1;
        i += 2;
      } else {
        break;
      }
    }
    islands.push({ start, end });
  }

  const slopeStep = Math.max(1, Math.round(0.03 / hopSec));
  const getRmsSlope = (idx, lo, hi) => {
    if (!rmsDbTrack || rmsDbTrack.length === 0) return 0;
    const a = Math.max(lo, idx - slopeStep);
    const b = Math.min(hi, idx + slopeStep);
    if (b <= a) return 0;
    return Math.abs(rmsDbTrack[b] - rmsDbTrack[a]) / ((b - a) * hopSec);
  };
  const getF0Slope = (idx, lo, hi) => {
    const a = Math.max(lo, idx - slopeStep);
    const b = Math.min(hi, idx + slopeStep);
    if (b <= a) return 0;
    const fa = f0Track[a];
    const fb = f0Track[b];
    if (!(fa > 0) || !(fb > 0)) return Infinity;
    return (1200.0 * Math.abs(Math.log2(fb / fa))) / ((b - a) * hopSec);
  };

  const minCoreFrames = Math.max(1, Math.ceil(minCoreSec / hopSec));
  const targetFrames = Math.max(minCoreFrames, Math.round(Math.min(targetSec, maxSegSec) / hopSec));

  // Evaluar calidad de una subventana [a, b] (mayor puntaje = más estable y sonora)
  const scoreSubwindow = (a, b) => {
    const len = b - a + 1;
    if (len <= 0) return -Infinity;
    const f0Vals = [];
    let rmsSum = 0;
    let rmsSumSq = 0;
    let clarSum = 0;
    let voicedCnt = 0;
    for (let k = a; k <= b; k++) {
      const r = rmsDbTrack && k < rmsDbTrack.length ? rmsDbTrack[k] : -30;
      rmsSum += r;
      rmsSumSq += r * r;
      if (isVoicedFrame(k)) {
        voicedCnt++;
        f0Vals.push(f0Track[k]);
        clarSum += clarityTrack && k < clarityTrack.length ? clarityTrack[k] : 0.9;
      }
    }
    const voicedRatio = voicedCnt / len;
    if (voicedCnt < 3) return -1e6;
    const meanRms = rmsSum / len;
    const rmsSd = Math.sqrt(Math.max(0, rmsSumSq / len - meanRms * meanRms));
    const stats = computeMedianAndRobustCV(f0Vals);
    const meanClar = clarSum / voicedCnt;
    const durBonus = Math.min(1.0, (len * hopSec) / targetSec);
    // Penalizar variación de F0 (cents/CV), variación de RMS y baja sonoridad
    return (
      4.0 * voicedRatio +
      2.0 * meanClar +
      1.5 * durBonus -
      18.0 * stats.cvRob -
      0.35 * rmsSd -
      0.25 * stats.sdSemitones
    );
  };

  // Extraer la mejor subventana dentro de un núcleo [cStart, cEnd]
  const pickBestInCore = (cStart, cEnd, preferCenterFrame = null) => {
    const len = cEnd - cStart + 1;
    if (len <= targetFrames) {
      return { a: cStart, b: cEnd, score: scoreSubwindow(cStart, cEnd) };
    }
    if (preferCenterFrame !== null) {
      const half = targetFrames >> 1;
      let a = preferCenterFrame - half;
      if (a < cStart) a = cStart;
      if (a + targetFrames - 1 > cEnd) a = cEnd - targetFrames + 1;
      const b = a + targetFrames - 1;
      return { a, b, score: scoreSubwindow(a, b) };
    }
    const stride = Math.max(1, Math.round(0.05 / hopSec));
    let bestA = cStart;
    let bestScore = -Infinity;
    for (let a = cStart; a + targetFrames - 1 <= cEnd; a += stride) {
      const sc = scoreSubwindow(a, a + targetFrames - 1);
      if (sc > bestScore) {
        bestScore = sc;
        bestA = a;
      }
    }
    const lastA = cEnd - targetFrames + 1;
    if (lastA > bestA) {
      const scLast = scoreSubwindow(lastA, cEnd);
      if (scLast > bestScore) {
        bestScore = scLast;
        bestA = lastA;
      }
    }
    return { a: bestA, b: bestA + targetFrames - 1, score: bestScore };
  };

  // 2. Recortar transitorios en cada isla para formar núcleos estacionarios (>= 0.35 s)
  const cores = [];
  for (let idx = 0; idx < islands.length; idx++) {
    const isl = islands[idx];
    const islLen = isl.end - isl.start + 1;
    const islDur = islLen * hopSec;
    if (islDur < minCoreSec) continue;

    // Recorte de transitorios: >= 150 ms o 10–20 % por extremo, protegiendo núcleo mínimo 0.35 s
    const maxTrimPossible = Math.max(0, (islDur - minCoreSec) * 0.5);
    const desiredTrim = Math.max(minTrimSec, Math.min(0.20 * islDur, 0.12 * islDur));
    const effectiveTrim = Math.min(desiredTrim, maxTrimPossible);
    const trimFrames = Math.round(effectiveTrim / hopSec);

    let cStart = isl.start + trimFrames;
    let cEnd = isl.end - trimFrames;

    // Refinar bordes descartando pendientes > 15 dB/s o > 150 ct/s sin bajar de minCoreFrames
    while (cEnd - cStart + 1 > minCoreFrames) {
      const sR = getRmsSlope(cStart, isl.start, isl.end);
      const sF = getF0Slope(cStart, isl.start, isl.end);
      if (sR > maxRmsSlope || sF > maxF0Slope) {
        cStart++;
      } else {
        break;
      }
    }
    while (cEnd - cStart + 1 > minCoreFrames) {
      const sR = getRmsSlope(cEnd, isl.start, isl.end);
      const sF = getF0Slope(cEnd, isl.start, isl.end);
      if (sR > maxRmsSlope || sF > maxF0Slope) {
        cEnd--;
      } else {
        break;
      }
    }

    if (cEnd - cStart + 1 >= minCoreFrames) {
      cores.push({
        islandStart: isl.start,
        islandEnd: isl.end,
        start: cStart,
        end: cEnd,
        startSec: cStart * hopSec,
        endSec: (cEnd + 1) * hopSec
      });
    }
  }

  const cursorFrame = Math.max(0, Math.min(frameCount - 1, Math.round(cursorTime / hopSec)));
  const winStartFrame = Math.max(0, Math.floor(winStart / hopSec));
  const winEndFrame = Math.min(frameCount - 1, Math.ceil(winEnd / hopSec));

  // 3A. PRIORIDAD 1 ('cursor'): núcleo estacionario que contiene cursorTime (o cuya isla padre lo contiene)
  let p1Core = null;
  for (let k = 0; k < cores.length; k++) {
    const c = cores[k];
    if (cursorFrame >= c.start && cursorFrame <= c.end) {
      p1Core = c;
      break;
    }
  }
  if (!p1Core) {
    for (let k = 0; k < cores.length; k++) {
      const c = cores[k];
      if (cursorFrame >= c.islandStart && cursorFrame <= c.islandEnd) {
        p1Core = c;
        break;
      }
    }
  }
  if (p1Core) {
    const clampedCursor = Math.max(p1Core.start, Math.min(p1Core.end, cursorFrame));
    const best = pickBestInCore(p1Core.start, p1Core.end, clampedCursor);
    const sSec = best.a * hopSec;
    const eSec = Math.min(recordedDuration, (best.b + 1) * hopSec);
    return {
      valid: true,
      isStationaryCore: true,
      selectionMode: 'cursor',
      reasonCode: null,
      flags: [],
      ...buildIndices(sSec, eSec)
    };
  }

  // 3B. PRIORIDAD 2 ('auto_window'): núcleo más estable dentro de la ventana activa de 5.0 s
  let p2Best = null;
  for (let k = 0; k < cores.length; k++) {
    const c = cores[k];
    const interStart = Math.max(c.start, winStartFrame);
    const interEnd = Math.min(c.end, winEndFrame);
    if (interEnd - interStart + 1 >= minCoreFrames) {
      const cand = pickBestInCore(interStart, interEnd, null);
      if (!p2Best || cand.score > p2Best.score) {
        p2Best = cand;
      }
    }
  }
  if (p2Best) {
    const sSec = p2Best.a * hopSec;
    const eSec = Math.min(recordedDuration, (p2Best.b + 1) * hopSec);
    return {
      valid: true,
      isStationaryCore: true,
      selectionMode: 'auto_window',
      reasonCode: null,
      flags: [],
      ...buildIndices(sSec, eSec)
    };
  }

  // 3C. PRIORIDAD 3 ('auto_full'): mejor núcleo en toda la grabación 0–12 s
  let p3Best = null;
  for (let k = 0; k < cores.length; k++) {
    const c = cores[k];
    const cand = pickBestInCore(c.start, c.end, null);
    if (!p3Best || cand.score > p3Best.score) {
      p3Best = cand;
    }
  }
  if (p3Best) {
    const sSec = p3Best.a * hopSec;
    const eSec = Math.min(recordedDuration, (p3Best.b + 1) * hopSec);
    return {
      valid: true,
      isStationaryCore: true,
      selectionMode: 'auto_full',
      reasonCode: null,
      flags: ['AUTO_SEGMENT_OUTSIDE_WINDOW'],
      ...buildIndices(sSec, eSec)
    };
  }

  // 3D. Respaldo para habla conectada / islas cortas (permite evaluar CPPS si voicedRatio >= 0.50 y >= 0.25 s)
  const minSpeechFrames = Math.max(1, Math.ceil(VALIDITY_THRESHOLDS.MIN_CPPS_SEC / hopSec));
  const speechWinFrames = Math.min(frameCount, targetFrames);
  if (speechWinFrames >= minSpeechFrames) {
    let bestSpeech = null;
    const stride = Math.max(1, Math.round(0.05 / hopSec));
    const scanRange = (rStart, rEnd, mode, flagList) => {
      for (let a = rStart; a + speechWinFrames - 1 <= rEnd; a += stride) {
        const b = a + speechWinFrames - 1;
        let vCnt = 0;
        for (let k = a; k <= b; k++) {
          if (isVoicedFrame(k)) vCnt++;
        }
        const vRatio = vCnt / speechWinFrames;
        if (vRatio >= VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_CPPS) {
          const sc = scoreSubwindow(a, b);
          if (!bestSpeech || sc > bestSpeech.score) {
            bestSpeech = { a, b, score: sc, mode, flags: flagList };
          }
        }
      }
    };

    if (winEndFrame - winStartFrame + 1 >= speechWinFrames) {
      scanRange(winStartFrame, winEndFrame, 'auto_window', ['NON_STATIONARY_SEGMENT']);
    }
    if (!bestSpeech) {
      scanRange(0, frameCount - 1, 'auto_full', ['NON_STATIONARY_SEGMENT', 'AUTO_SEGMENT_OUTSIDE_WINDOW']);
    }
    if (bestSpeech) {
      const sSec = bestSpeech.a * hopSec;
      const eSec = Math.min(recordedDuration, (bestSpeech.b + 1) * hopSec);
      return {
        valid: true,
        isStationaryCore: false,
        selectionMode: bestSpeech.mode,
        reasonCode: 'SHORT_VOICED',
        flags: bestSpeech.flags,
        ...buildIndices(sSec, eSec)
      };
    }
  }

  // Sin núcleo sonoro suficiente: devolver tramo alrededor del cursor acotado para diagnóstico limpio
  const halfTarget = Math.min(targetSec, recordedDuration) * 0.5;
  let fbStart = cursorTime - halfTarget;
  if (fbStart < 0) fbStart = 0;
  let fbEnd = fbStart + Math.min(targetSec, recordedDuration);
  if (fbEnd > recordedDuration) {
    fbEnd = recordedDuration;
    fbStart = Math.max(0, fbEnd - Math.min(targetSec, recordedDuration));
  }

  return {
    valid: false,
    isStationaryCore: false,
    selectionMode: 'none',
    reasonCode: 'SHORT_VOICED',
    flags: ['SHORT_VOICED'],
    ...buildIndices(fbStart, fbEnd)
  };
}

function getLocalF0(f0Track, sampleIdx, hopSize, fallbackF0) {
  if (typeof f0Track === 'number') {
    return Number.isFinite(f0Track) && f0Track > 0 ? f0Track : fallbackF0;
  }
  if (!f0Track || f0Track.length === 0) return fallbackF0;
  const h = hopSize > 0 ? hopSize : 512;
  const idx = Math.max(0, Math.min(f0Track.length - 1, Math.floor(sampleIdx / h)));
  const v = f0Track[idx];
  if (Number.isFinite(v) && v >= PITCH_CONFIG.F0_MIN && v <= PITCH_CONFIG.F0_MAX) {
    return v;
  }
  // Buscar vecino más cercano en ±3 frames
  for (let d = 1; d <= 3; d++) {
    if (idx - d >= 0 && f0Track[idx - d] >= PITCH_CONFIG.F0_MIN && f0Track[idx - d] <= PITCH_CONFIG.F0_MAX) {
      return f0Track[idx - d];
    }
    if (idx + d < f0Track.length && f0Track[idx + d] >= PITCH_CONFIG.F0_MIN && f0Track[idx + d] <= PITCH_CONFIG.F0_MAX) {
      return f0Track[idx + d];
    }
  }
  return fallbackF0;
}

function computeMedianF0FromTrack(f0Track) {
  if (typeof f0Track === 'number') {
    return Number.isFinite(f0Track) && f0Track >= PITCH_CONFIG.F0_MIN && f0Track <= PITCH_CONFIG.F0_MAX
      ? f0Track
      : 0;
  }
  if (!f0Track || f0Track.length === 0) return 0;
  const vals = [];
  for (let i = 0; i < f0Track.length; i++) {
    const v = f0Track[i];
    if (Number.isFinite(v) && v >= PITCH_CONFIG.F0_MIN && v <= PITCH_CONFIG.F0_MAX) {
      vals.push(v);
    }
  }
  if (vals.length === 0) return 0;
  vals.sort((a, b) => a - b);
  return medianOfSorted(vals);
}

/**
 * Segmenta ciclos glóticos con precisión sub-muestra en Float64:
 * - Alineación de polaridad (pulsos dominantes positivos)
 * - Ancla central refinada parabólicamente
 * - Propagación bidireccional por correlación cruzada normalizada guiada por F0
 *   en [0.75, 1.25] * T_exp con umbral rho >= 0.55 y refinamiento parabólico sub-muestra.
 *
 * @param {Float32Array|Float64Array} samples
 * @param {number} sampleRate
 * @param {Float32Array|number[]|number} f0Track
 * @param {number} hopSize
 */
export function segmentGlottalCycles(samples, sampleRate, f0Track, hopSize = 512) {
  const empty = {
    marks: new Float64Array(0),
    periodsSec: new Float64Array(0),
    correlations: new Float64Array(0),
    polarity: 1
  };

  const N = samples ? samples.length : 0;
  if (N < 32 || !Number.isFinite(sampleRate) || sampleRate <= 0) return empty;

  const f0Median = computeMedianF0FromTrack(f0Track);
  if (!(f0Median > 0)) return empty;

  const tMed = sampleRate / f0Median;
  if (N < Math.ceil(2.5 * tMed)) return empty;

  // 1. Remover media residual y determinar polaridad dominante por bloques ~2*T0
  let mean = 0.0;
  for (let i = 0; i < N; i++) {
    const v = samples[i];
    if (Number.isFinite(v)) mean += v;
  }
  mean /= N;

  const blockLen = Math.max(16, Math.round(2.0 * tMed));
  let sumPosPeak = 0.0;
  let sumNegPeak = 0.0;
  for (let start = 0; start < N; start += blockLen) {
    const end = Math.min(N, start + blockLen);
    let maxV = -Infinity;
    let minV = Infinity;
    for (let i = start; i < end; i++) {
      const v = (Number.isFinite(samples[i]) ? samples[i] : 0.0) - mean;
      if (v > maxV) maxV = v;
      if (v < minV) minV = v;
    }
    if (maxV > 0) sumPosPeak += maxV;
    if (minV < 0) sumNegPeak += -minV;
  }

  const polarity = sumNegPeak > sumPosPeak * 1.02 ? -1 : 1;
  const sig = new Float64Array(N);
  let energyTotal = 0.0;
  for (let i = 0; i < N; i++) {
    const v = ((Number.isFinite(samples[i]) ? samples[i] : 0.0) - mean) * polarity;
    sig[i] = v;
    energyTotal += v * v;
  }
  if (energyTotal <= 1e-14) return empty;

  // 2. Ancla central refinada parabólicamente
  const centerIdx = N >> 1;
  const f0Center = getLocalF0(f0Track, centerIdx, hopSize, f0Median);
  const tCenter = sampleRate / f0Center;
  const searchRadius = Math.max(4, Math.round(tCenter));
  const anchorLo = Math.max(2, centerIdx - searchRadius);
  const anchorHi = Math.min(N - 3, centerIdx + searchRadius);

  let anchorIdx = anchorLo;
  let anchorMax = -Infinity;
  for (let i = anchorLo; i <= anchorHi; i++) {
    if (sig[i] > anchorMax) {
      anchorMax = sig[i];
      anchorIdx = i;
    }
  }
  const anchorPeak = parabolicPeak(sig, anchorIdx);
  const anchorPos = anchorIdx + anchorPeak.delta;

  // Helper de correlación cruzada normalizada de Pearson en paso forward (+1) o backward (-1)
  const minCorr = VALIDITY_THRESHOLDS.MIN_CYCLE_CORR;
  let corrScratch = new Float64Array(Math.ceil(1.5 * tMed) + 16);

  function findNextCycle(curMark, direction) {
    const curIdx = Math.round(curMark);
    const f0Loc = getLocalF0(f0Track, curIdx, hopSize, f0Median);
    const tExp = sampleRate / f0Loc;
    const tauMin = Math.max(2, Math.floor(0.75 * tExp));
    const tauMax = Math.ceil(1.25 * tExp);
    const halfW = Math.max(4, Math.round(0.5 * tExp));

    // Verificar límites del template en curIdx
    const tplStart = curIdx - halfW;
    const tplEnd = curIdx + halfW;
    if (tplStart < 0 || tplEnd >= N) return null;

    // Verificar margen completo alrededor de T_exp para evitar ciclos truncados en bordes
    const minRequiredTauMax = Math.ceil(1.15 * tExp);
    let effTauMax = tauMax;
    if (direction > 0) {
      effTauMax = Math.min(tauMax, N - 1 - tplEnd);
    } else {
      effTauMax = Math.min(tauMax, tplStart);
    }
    if (effTauMax < minRequiredTauMax || effTauMax < tauMin + 2) return null;

    const evalCount = effTauMax - tauMin + 1;
    if (corrScratch.length < evalCount) {
      corrScratch = new Float64Array(evalCount + 32);
    }

    // Energía del template de referencia (centrado en curIdx)
    let energyA = 0.0;
    for (let j = tplStart; j <= tplEnd; j++) {
      const v = sig[j];
      energyA += v * v;
    }
    if (energyA <= 1e-18) return null;

    let bestOffset = -1;
    let bestRho = -Infinity;

    for (let idx = 0; idx < evalCount; idx++) {
      const tau = tauMin + idx;
      const shift = direction * tau;
      let dot = 0.0;
      let energyB = 0.0;
      for (let j = tplStart; j <= tplEnd; j++) {
        const a = sig[j];
        const b = sig[j + shift];
        dot += a * b;
        energyB += b * b;
      }
      const denom = Math.sqrt(energyA * energyB);
      const rho = denom > 1e-18 ? dot / denom : 0.0;
      corrScratch[idx] = rho;
      if (rho > bestRho) {
        bestRho = rho;
        bestOffset = idx;
      }
    }

    if (bestOffset < 0 || !Number.isFinite(bestRho)) return null;

    // Refinamiento parabólico sub-muestra sobre rho(tau)
    let delta = 0.0;
    let refinedRho = bestRho;
    if (bestOffset > 0 && bestOffset < evalCount - 1) {
      const pk = parabolicPeak(corrScratch, bestOffset);
      delta = pk.delta;
      refinedRho = Math.min(1.0, pk.value);
    }

    const bestTau = tauMin + bestOffset + delta;
    const nextMark = curMark + direction * bestTau;
    if (nextMark < 1 || nextMark > N - 2) return null;

    return {
      nextMark,
      rho: Math.max(-1.0, Math.min(1.0, refinedRho)),
      tExp
    };
  }

  // 3. Propagación hacia adelante (+1) y hacia atrás (-1)
  const forwardMarks = [];
  const forwardCorrs = [];
  let cur = anchorPos;
  let consecutiveFail = 0;
  const maxSteps = Math.ceil((N / tMed) * 1.6) + 10;

  for (let step = 0; step < maxSteps; step++) {
    const res = findNextCycle(cur, 1);
    if (!res) break;
    if (res.rho >= minCorr) {
      forwardMarks.push(res.nextMark);
      forwardCorrs.push(res.rho);
      cur = res.nextMark;
      consecutiveFail = 0;
    } else {
      consecutiveFail++;
      if (consecutiveFail >= 3) break;
      // Avanzar usando tExp y registrar correlación baja para contabilidad de pares rechazados
      const nextEst = cur + res.tExp;
      if (nextEst >= N - 2) break;
      forwardMarks.push(nextEst);
      forwardCorrs.push(res.rho);
      cur = nextEst;
    }
  }

  const backwardMarks = [];
  const backwardCorrs = [];
  cur = anchorPos;
  consecutiveFail = 0;

  for (let step = 0; step < maxSteps; step++) {
    const res = findNextCycle(cur, -1);
    if (!res) break;
    if (res.rho >= minCorr) {
      backwardMarks.push(res.nextMark);
      backwardCorrs.push(res.rho);
      cur = res.nextMark;
      consecutiveFail = 0;
    } else {
      consecutiveFail++;
      if (consecutiveFail >= 3) break;
      const prevEst = cur - res.tExp;
      if (prevEst <= 1) break;
      backwardMarks.push(prevEst);
      backwardCorrs.push(res.rho);
      cur = prevEst;
    }
  }

  // 4. Ensamblar cronológicamente en Float64Array
  const nBack = backwardMarks.length;
  const nFwd = forwardMarks.length;
  const totalMarks = nBack + 1 + nFwd;
  if (totalMarks < 2) return empty;

  const marks = new Float64Array(totalMarks);
  const correlations = new Float64Array(totalMarks - 1);

  for (let i = 0; i < nBack; i++) {
    marks[i] = backwardMarks[nBack - 1 - i];
    correlations[i] = backwardCorrs[nBack - 1 - i];
  }
  marks[nBack] = anchorPos;
  for (let i = 0; i < nFwd; i++) {
    marks[nBack + 1 + i] = forwardMarks[i];
    correlations[nBack + i] = forwardCorrs[i];
  }

  const periodsSec = new Float64Array(totalMarks - 1);
  const invFs = 1.0 / sampleRate;
  for (let i = 0; i < totalMarks - 1; i++) {
    periodsSec[i] = (marks[i + 1] - marks[i]) * invFs;
  }

  return {
    marks,
    periodsSec,
    correlations,
    polarity
  };
}

/**
 * Calcula Jitter local (%), Shimmer local (%) y Shimmer (dB) según definiciones Praat
 * con compuertas estrictas de pares válidos (factor periodo <= 1.30, factor amplitud <= 1.60,
 * correlación >= 0.55, >= 20 pares válidos, ratio de pares rechazados <= 0.20).
 *
 * @param {Float32Array|Float64Array} samples
 * @param {number} sampleRate
 * @param {Float32Array|number[]|number} f0Track
 * @param {number} hopSize
 * @param {object} [precomputedSeg]
 */
export function computeJitterAndShimmer(samples, sampleRate, f0Track, hopSize = 512, precomputedSeg = null) {
  const seg = precomputedSeg || segmentGlottalCycles(samples, sampleRate, f0Track, hopSize);
  const { marks, periodsSec, correlations, polarity } = seg;
  const cycleCount = periodsSec.length;
  const totalPairs = Math.max(0, cycleCount - 1);

  if (cycleCount < 2 || !samples || samples.length < 16) {
    return {
      jitterLocalPct: null,
      shimmerLocalPct: null,
      shimmerDb: null,
      validJitterPairs: 0,
      validShimmerPairs: 0,
      totalPairs,
      rejectedPairRatio: 1.0,
      cycleCount,
      validJitter: false,
      validShimmer: false,
      reasonJitter: 'INSUFFICIENT_CYCLES',
      reasonShimmer: 'INSUFFICIENT_CYCLES'
    };
  }

  const minCorr = VALIDITY_THRESHOLDS.MIN_CYCLE_CORR;
  const maxPeriodFactor = VALIDITY_THRESHOLDS.MAX_PERIOD_FACTOR;
  const maxAmpFactor = VALIDITY_THRESHOLDS.MAX_AMPLITUDE_FACTOR;
  const minPairs = VALIDITY_THRESHOLDS.MIN_CYCLES_VALID;
  const maxRejRatio = VALIDITY_THRESHOLDS.MAX_REJECTED_PAIR_RATIO;

  // --- JITTER LOCAL (%) ---
  let validJitterPairs = 0;
  let sumAbsDiffT = 0.0;
  const pairValidJitter = new Uint8Array(totalPairs);
  const cycleUsedJitter = new Uint8Array(cycleCount);

  for (let i = 0; i < totalPairs; i++) {
    const t0 = periodsSec[i];
    const t1 = periodsSec[i + 1];
    if (
      correlations[i] >= minCorr &&
      correlations[i + 1] >= minCorr &&
      t0 > 0 &&
      t1 > 0
    ) {
      const ratio = t0 >= t1 ? t0 / t1 : t1 / t0;
      if (ratio <= maxPeriodFactor) {
        pairValidJitter[i] = 1;
        cycleUsedJitter[i] = 1;
        cycleUsedJitter[i + 1] = 1;
        sumAbsDiffT += Math.abs(t0 - t1);
        validJitterPairs++;
      }
    }
  }

  let sumValidT = 0.0;
  let cntValidT = 0;
  for (let i = 0; i < cycleCount; i++) {
    if (cycleUsedJitter[i] === 1) {
      sumValidT += periodsSec[i];
      cntValidT++;
    }
  }

  const rejectedPairRatio = totalPairs > 0 ? (totalPairs - validJitterPairs) / totalPairs : 1.0;

  let jitterLocalPct = null;
  let validJitter = false;
  let reasonJitter = null;

  if (validJitterPairs < minPairs || cntValidT === 0 || sumValidT <= 0) {
    reasonJitter = 'INSUFFICIENT_CYCLES';
  } else if (rejectedPairRatio > maxRejRatio) {
    reasonJitter = 'EXCESSIVE_APERIODICITY';
  } else {
    const meanT = sumValidT / cntValidT;
    const meanDiffT = sumAbsDiffT / validJitterPairs;
    const val = (100.0 * meanDiffT) / meanT;
    if (Number.isFinite(val)) {
      jitterLocalPct = val;
      validJitter = true;
    } else {
      reasonJitter = 'EXCESSIVE_APERIODICITY';
    }
  }

  // --- SHIMMER LOCAL (%) y SHIMMER (dB) ---
  // Cada ciclo i se evalúa en una ventana disjunta [marks[i] - 0.25*T_i, marks[i+1] - 0.25*T_i]
  // para aislar exactamente un máximo positivo interior y un mínimo negativo interior sin
  // contaminación entre picos adyacentes.
  const N = samples.length;
  const amps = new Float64Array(cycleCount);

  for (let i = 0; i < cycleCount; i++) {
    const tSamples = marks[i + 1] - marks[i];
    const startF = marks[i] - 0.25 * tSamples;
    const endF = marks[i + 1] - 0.25 * tSamples;
    const lo = Math.max(1, Math.floor(startF));
    const hi = Math.min(N - 2, Math.ceil(endF));

    if (hi <= lo) {
      amps[i] = 0.0;
      continue;
    }

    let maxIdx = lo;
    let maxVal = samples[lo] * polarity;
    let minIdx = lo;
    let minVal = maxVal;

    for (let n = lo + 1; n <= hi; n++) {
      const v = samples[n] * polarity;
      if (v > maxVal) {
        maxVal = v;
        maxIdx = n;
      }
      if (v < minVal) {
        minVal = v;
        minIdx = n;
      }
    }

    // Refinamiento parabólico de ambos extremos
    let refinedMax = maxVal;
    if (maxIdx > 0 && maxIdx < N - 1) {
      const y0 = samples[maxIdx - 1] * polarity;
      const y1 = maxVal;
      const y2 = samples[maxIdx + 1] * polarity;
      const denom = y0 - 2.0 * y1 + y2;
      if (denom < -1e-12) {
        let delta = (0.5 * (y0 - y2)) / denom;
        if (delta < -0.5) delta = -0.5;
        else if (delta > 0.5) delta = 0.5;
        refinedMax = y1 + 0.5 * (y2 - y0) * delta + 0.5 * denom * delta * delta;
      }
    }

    let refinedMin = minVal;
    if (minIdx > 0 && minIdx < N - 1) {
      const y0 = samples[minIdx - 1] * polarity;
      const y1 = minVal;
      const y2 = samples[minIdx + 1] * polarity;
      const denom = y0 - 2.0 * y1 + y2;
      if (denom > 1e-12) {
        let delta = (0.5 * (y0 - y2)) / denom;
        if (delta < -0.5) delta = -0.5;
        else if (delta > 0.5) delta = 0.5;
        refinedMin = y1 + 0.5 * (y2 - y0) * delta + 0.5 * denom * delta * delta;
      }
    }

    const pp = refinedMax - refinedMin;
    amps[i] = Number.isFinite(pp) && pp > 0 ? pp : 0.0;
  }

  let validShimmerPairs = 0;
  let sumAbsDiffA = 0.0;
  let sumAbsLogA = 0.0;
  const cycleUsedShimmer = new Uint8Array(cycleCount);

  for (let i = 0; i < totalPairs; i++) {
    if (pairValidJitter[i] !== 1) continue;
    const a0 = amps[i];
    const a1 = amps[i + 1];
    if (a0 > 1e-9 && a1 > 1e-9) {
      const ratio = a0 >= a1 ? a0 / a1 : a1 / a0;
      if (ratio <= maxAmpFactor) {
        cycleUsedShimmer[i] = 1;
        cycleUsedShimmer[i + 1] = 1;
        sumAbsDiffA += Math.abs(a0 - a1);
        sumAbsLogA += Math.abs(20.0 * Math.log10(a1 / a0));
        validShimmerPairs++;
      }
    }
  }

  let sumValidA = 0.0;
  let cntValidA = 0;
  for (let i = 0; i < cycleCount; i++) {
    if (cycleUsedShimmer[i] === 1) {
      sumValidA += amps[i];
      cntValidA++;
    }
  }

  let shimmerLocalPct = null;
  let shimmerDb = null;
  let validShimmer = false;
  let reasonShimmer = null;

  if (validShimmerPairs < minPairs || cntValidA === 0 || sumValidA <= 0) {
    reasonShimmer = 'INSUFFICIENT_CYCLES';
  } else if (rejectedPairRatio > maxRejRatio) {
    reasonShimmer = 'EXCESSIVE_APERIODICITY';
  } else {
    const meanA = sumValidA / cntValidA;
    const valPct = (100.0 * (sumAbsDiffA / validShimmerPairs)) / meanA;
    const valDb = sumAbsLogA / validShimmerPairs;
    if (Number.isFinite(valPct) && Number.isFinite(valDb)) {
      shimmerLocalPct = valPct;
      shimmerDb = valDb;
      validShimmer = true;
    } else {
      reasonShimmer = 'EXCESSIVE_APERIODICITY';
    }
  }

  return {
    jitterLocalPct,
    shimmerLocalPct,
    shimmerDb,
    validJitterPairs,
    validShimmerPairs,
    totalPairs,
    rejectedPairRatio,
    cycleCount,
    validJitter,
    validShimmer,
    reasonJitter,
    reasonShimmer
  };
}

/**
 * Calcula HNR (dB) por autocorrelación normalizada de Boersma (1993) vía FFT,
 * des-sesgada por la autocorrelación de la ventana Hann: r_x[tau] = r_a[tau] / r_w[tau].
 * Ventana 4.5 / F0_min_eff, zero-padding >= 2*L, refinamiento parabólico de pico r_max,
 * exclusión si r_max <= 0.35, clamp seguro en 0.9999 (+40.0 dB), mínimo 15 frames válidos.
 *
 * @param {Float32Array|Float64Array} samples
 * @param {number} sampleRate
 * @param {Float32Array|number[]|number} f0Track
 * @param {Uint8Array|number[]|null} voicedTrack
 * @param {number} hopSize
 */
export function computeHNRBoersma(samples, sampleRate, f0Track, voicedTrack = null, hopSize = 512) {
  const N = samples ? samples.length : 0;
  if (N < 64 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { hnrDb: null, hnrStdDb: null, validFrames: 0, valid: false, reason: 'SHORT_VOICED' };
  }

  // Determinar F0_min efectivo a partir de f0Track
  const validF0s = [];
  if (typeof f0Track === 'number') {
    if (Number.isFinite(f0Track) && f0Track >= PITCH_CONFIG.F0_MIN && f0Track <= PITCH_CONFIG.F0_MAX) {
      validF0s.push(f0Track);
    }
  } else if (f0Track && f0Track.length > 0) {
    for (let i = 0; i < f0Track.length; i++) {
      const v = f0Track[i];
      const isV = !voicedTrack || i >= voicedTrack.length || voicedTrack[i] === 1;
      if (isV && Number.isFinite(v) && v >= PITCH_CONFIG.F0_MIN && v <= PITCH_CONFIG.F0_MAX) {
        validF0s.push(v);
      }
    }
  }

  let f0Median = 0;
  let f0MinEff = PITCH_CONFIG.F0_MIN;
  if (validF0s.length > 0) {
    validF0s.sort((a, b) => a - b);
    f0Median = medianOfSorted(validF0s);
    const p5Idx = Math.floor(0.05 * (validF0s.length - 1));
    const f0Low = validF0s[p5Idx];
    f0MinEff = Math.max(PITCH_CONFIG.F0_MIN, Math.min(250.0, Math.min(f0Low * 0.80, f0Median * 0.75)));
  }

  // Longitud de ventana Boersma = 4.5 / F0_min_eff
  let L = Math.round((4.5 / f0MinEff) * sampleRate);
  if ((L & 1) === 1) L += 1;
  if (L > N) {
    const minNeeded = Math.round((3.0 / f0MinEff) * sampleRate);
    if (N < minNeeded) {
      return { hnrDb: null, hnrStdDb: null, validFrames: 0, valid: false, reason: 'SHORT_VOICED' };
    }
    L = N & ~1;
  }
  if (L < 32) {
    return { hnrDb: null, hnrStdDb: null, validFrames: 0, valid: false, reason: 'SHORT_VOICED' };
  }

  const fftN = nextPow2(2 * L);
  const plan = getCachedFFTPlan(fftN);
  const { win, rw } = getCachedHannAutocorr(L, fftN);
  const re = plan.scratchRe;
  const im = plan.scratchIm;
  const rxBuf = new Float64Array(L);

  const defaultStep = Math.max(1, Math.round(0.015 * sampleRate));
  const availSpan = N - L;
  // Asegurar al menos ~24 posiciones cuando el segmento es corto (>= 0.25 s) o voz grave
  const adaptiveStep = availSpan > 0 ? Math.max(1, Math.floor(availSpan / 24)) : 1;
  const step = Math.min(defaultStep, adaptiveStep);

  const minRmax = VALIDITY_THRESHOLDS.HNR_MIN_RMAX;
  const maxRmaxClamp = VALIDITY_THRESHOLDS.HNR_MAX_RMAX_CLAMP;
  const maxTauLimit = Math.min(L - 3, Math.floor(0.55 * L));

  const hnrValues = [];

  for (let start = 0; start + L <= N; start += step) {
    const center = start + (L >> 1);

    // Respetar voicedTrack si está disponible
    if (voicedTrack && voicedTrack.length > 0 && hopSize > 0) {
      const fIdx = Math.max(0, Math.min(voicedTrack.length - 1, Math.floor(center / hopSize)));
      if (voicedTrack[fIdx] !== 1) continue;
    }

    // Media DC local
    let mean = 0.0;
    for (let i = 0; i < L; i++) {
      const v = samples[start + i];
      if (Number.isFinite(v)) mean += v;
    }
    mean /= L;

    let energy = 0.0;
    for (let i = 0; i < L; i++) {
      const v = (Number.isFinite(samples[start + i]) ? samples[start + i] : 0.0) - mean;
      const wv = v * win[i];
      re[i] = wv;
      im[i] = 0.0;
      energy += wv * wv;
    }
    if (energy <= 1e-16) continue;

    for (let i = L; i < fftN; i++) {
      re[i] = 0.0;
      im[i] = 0.0;
    }

    fft(plan, re, im);
    for (let k = 0; k < fftN; k++) {
      re[k] = re[k] * re[k] + im[k] * im[k];
      im[k] = 0.0;
    }
    ifft(plan, re, im);

    const r0 = re[0];
    if (!(r0 > 1e-18)) continue;
    const invR0 = 1.0 / r0;

    // Determinar banda de retardo tau alrededor de F0 local
    const f0Loc = getLocalF0(f0Track, center, hopSize, f0Median);
    let tauLo;
    let tauHi;
    if (f0Loc > 0) {
      const tExp = sampleRate / f0Loc;
      tauLo = Math.max(2, Math.floor(0.75 * tExp));
      tauHi = Math.min(maxTauLimit, Math.ceil(1.25 * tExp));
    } else {
      tauLo = Math.max(2, Math.floor(sampleRate / PITCH_CONFIG.F0_MAX));
      tauHi = Math.min(maxTauLimit, Math.ceil(sampleRate / f0MinEff));
    }
    if (tauHi <= tauLo + 1) continue;

    const evalLo = Math.max(1, tauLo - 1);
    const evalHi = Math.min(L - 2, tauHi + 1);
    for (let tau = evalLo; tau <= evalHi; tau++) {
      const rwt = rw[tau];
      rxBuf[tau] = rwt > 0.05 ? (re[tau] * invR0) / rwt : -1.0;
    }

    // Buscar mejor máximo local en [tauLo, tauHi]
    let bestTau = -1;
    let bestVal = -Infinity;
    for (let tau = tauLo; tau <= tauHi; tau++) {
      const v = rxBuf[tau];
      if (v >= rxBuf[tau - 1] && v >= rxBuf[tau + 1] && v > bestVal) {
        bestVal = v;
        bestTau = tau;
      }
    }
    if (bestTau === -1) {
      for (let tau = tauLo; tau <= tauHi; tau++) {
        if (rxBuf[tau] > bestVal) {
          bestVal = rxBuf[tau];
          bestTau = tau;
        }
      }
    }
    if (bestTau <= 0) continue;

    // Refinamiento parabólico del pico r_max
    const pk = parabolicPeak(rxBuf, bestTau);
    const rMax = Number.isFinite(pk.value) ? pk.value : bestVal;

    // Exclusión si r_max <= 0.35
    if (!Number.isFinite(rMax) || rMax <= minRmax) continue;

    // Clamp seguro en 0.9999 (+40.0 dB techo)
    const rClamped = rMax >= maxRmaxClamp ? maxRmaxClamp : rMax;
    const hnrDbFrame = 10.0 * Math.log10(rClamped / (1.0 - rClamped));
    if (Number.isFinite(hnrDbFrame)) {
      hnrValues.push(hnrDbFrame);
    }
  }

  const validFrames = hnrValues.length;
  if (validFrames < VALIDITY_THRESHOLDS.MIN_HNR_FRAMES) {
    return {
      hnrDb: null,
      hnrStdDb: null,
      validFrames,
      valid: false,
      reason: 'SHORT_VOICED'
    };
  }

  let sum = 0.0;
  for (let i = 0; i < validFrames; i++) sum += hnrValues[i];
  const hnrDb = sum / validFrames;

  let sumSq = 0.0;
  for (let i = 0; i < validFrames; i++) {
    const d = hnrValues[i] - hnrDb;
    sumSq += d * d;
  }
  const hnrStdDb = validFrames > 1 ? Math.sqrt(sumSq / (validFrames - 1)) : 0.0;

  return {
    hnrDb,
    hnrStdDb,
    validFrames,
    valid: true,
    reason: null
  };
}

function estimateTracksFallback(filteredTarget, sampleRate, hopSize, noiseFloorDb) {
  const N = filteredTarget.length;
  const fftCfg = getFFTConfigForSampleRate(sampleRate);
  const winLen = Math.min(N, Math.max(Math.round(0.045 * sampleRate), fftCfg.fftSize >> 1));
  const step = hopSize > 0 ? hopSize : fftCfg.hopSize;
  const numFrames = Math.max(1, Math.floor(Math.max(0, N - winLen) / step) + 1);

  const f0Track = new Float32Array(numFrames);
  const voicedTrack = new Uint8Array(numFrames);
  const estimator = createPitchEstimator(sampleRate);

  for (let i = 0; i < numFrames; i++) {
    const start = Math.min(N - winLen, i * step);
    const frame = filteredTarget.subarray(start, start + winLen);
    const res = estimator.estimate(frame, { noiseFloorDb });
    if (res.voiced && Number.isFinite(res.f0) && res.f0 > 0) {
      f0Track[i] = res.f0;
      voicedTrack[i] = 1;
    } else {
      f0Track[i] = 0;
      voicedTrack[i] = 0;
    }
  }

  return { f0Track, voicedTrack, hopSize: step };
}

function downgradeConfidence(current, maxAllowed) {
  const rank = { none: 0, low: 1, medium: 2, high: 3 };
  return rank[current] <= rank[maxAllowed] ? current : maxAllowed;
}

/**
 * Análisis integral de perturbación (F0, Jitter, Shimmer, HNR) sobre un slice PCM crudo
 * con margen para filtfilt, aplicando todas las compuertas de VALIDITY_THRESHOLDS (Sección 4.4.1).
 *
 * @param {Float32Array|Float64Array} rawSliceWithPad
 * @param {number} sampleRate
 * @param {object} [options]
 */
export function analyzePerturbationSegment(rawSliceWithPad, sampleRate, options = {}) {
  const N = rawSliceWithPad ? rawSliceWithPad.length : 0;
  const tStart = Math.max(0, Math.min(N, (options.targetOffsetSamples ?? 0) | 0));
  const tEnd = Math.max(tStart, Math.min(N, (options.targetEndOffsetSamples ?? N) | 0));
  const targetLen = tEnd - tStart;

  const makeInvalidAll = (reasonCode, extraDiag = {}) => {
    const inv = { value: null, valid: false, confidence: 'none', reasonCode };
    return {
      f0: { ...inv, medianHz: null, meanHz: null, sdHz: null, sdSemitones: null, cvRob: null },
      jitter: { ...inv },
      shimmer: { ...inv, shimmerDb: null },
      hnr: { ...inv, stdDb: null, validFrames: 0 },
      diagnostics: {
        rmsDb: DB_FLOOR,
        noiseFloorDb: options.noiseFloorDbfs ?? options.noiseFloorDb ?? -90.0,
        snrDb: 0,
        clippingRatio: 0,
        clippedSamples: 0,
        maxConsecutiveClips: 0,
        voicedRatio: 0,
        voicedDurationSec: 0,
        segmentDurationSec: sampleRate > 0 ? targetLen / sampleRate : 0,
        recordedDurationSec: options.recordedDuration ?? (sampleRate > 0 ? N / sampleRate : 0),
        cvRobF0: null,
        cycleCount: 0,
        validJitterPairs: 0,
        validShimmerPairs: 0,
        rejectedPairRatio: 1.0,
        hnrValidFrames: 0,
        polarity: 1,
        flags: [reasonCode],
        ...extraDiag
      }
    };
  };

  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || targetLen < 32) {
    return makeInvalidAll('RECORDING_TOO_SHORT');
  }

  const segmentDurationSec = targetLen / sampleRate;
  const recordedDurationSec = Number.isFinite(options.recordedDuration)
    ? options.recordedDuration
    : N / sampleRate;

  // 1. Medir clipping sobre PCM CRUDO pre-HPF (o usar datos exactos provistos)
  const measuredClip = measureClipping(rawSliceWithPad, tStart, tEnd);
  const clippedSamples = Number.isFinite(options.clippedSamples)
    ? options.clippedSamples
    : measuredClip.clippedSamples;
  const clippingRatio = Number.isFinite(options.clippingRatio)
    ? options.clippingRatio
    : clippedSamples / Math.max(1, targetLen);
  const maxConsecutiveClips = Number.isFinite(options.maxConsecutiveClips)
    ? options.maxConsecutiveClips
    : measuredClip.maxConsecutiveClips;

  // 2. Aplicar HPF 55 Hz fase cero (filtfilt) sobre todo el slice con padding y recortar
  const filteredFull = options.alreadyHighPassed
    ? Float32Array.from(rawSliceWithPad)
    : applyZeroPhaseHighPass55(rawSliceWithPad, sampleRate);
  const targetFiltered = filteredFull.subarray(tStart, tEnd);

  // 3. Medir RMS y piso de ruido inicial (se refina tras calcular voicedRatio/HNR si la toma fue vocal continua sin pausas)
  const rmsDb = computeRmsDb(targetFiltered, 0, targetFiltered.length);
  const rawNoiseFloor = options.noiseFloorDbfs ?? options.noiseFloorDb;
  let noiseFloorDb = Number.isFinite(rawNoiseFloor) ? rawNoiseFloor : -90.0;
  let snrDb = Number.isFinite(options.snrDb) ? options.snrDb : rmsDb - noiseFloorDb;

  // 4. Obtener o calcular pistas F0 y voiced alineadas al tramo objetivo
  const defaultHop = getFFTConfigForSampleRate(sampleRate).hopSize;
  let hopSize = options.hopSize || defaultHop;
  let f0Track = options.f0Track || options.f0Slice || null;
  let voicedTrack = options.voicedTrack || options.voicedSlice || null;

  if (!f0Track || f0Track.length === 0) {
    const fb = estimateTracksFallback(targetFiltered, sampleRate, hopSize, noiseFloorDb);
    f0Track = fb.f0Track;
    voicedTrack = fb.voicedTrack;
    hopSize = fb.hopSize;
  } else if (!voicedTrack || voicedTrack.length === 0) {
    voicedTrack = new Uint8Array(f0Track.length);
    for (let i = 0; i < f0Track.length; i++) {
      voicedTrack[i] = f0Track[i] >= PITCH_CONFIG.F0_MIN && f0Track[i] <= PITCH_CONFIG.F0_MAX ? 1 : 0;
    }
  }

  const totalFrames = Math.min(f0Track.length, voicedTrack.length);
  const voicedF0Vals = [];
  for (let i = 0; i < totalFrames; i++) {
    if (voicedTrack[i] === 1 && Number.isFinite(f0Track[i]) && f0Track[i] > 0) {
      voicedF0Vals.push(f0Track[i]);
    }
  }

  const voicedCount = voicedF0Vals.length;
  const voicedRatio = totalFrames > 0 ? voicedCount / totalFrames : 0.0;
  const voicedDurationSec = Math.min(segmentDurationSec, voicedRatio * segmentDurationSec);
  const f0Stats = computeMedianAndRobustCV(voicedF0Vals);

  // 5. Calcular segmentación, Jitter/Shimmer y HNR
  const seg = segmentGlottalCycles(targetFiltered, sampleRate, f0Track, hopSize);
  const jsRes = computeJitterAndShimmer(targetFiltered, sampleRate, f0Track, hopSize, seg);
  const hnrRes = computeHNRBoersma(targetFiltered, sampleRate, f0Track, voicedTrack, hopSize);

  // 5b. Si toda la toma fue vocal continua sin pausas de silencio, el p10 de RMS refleja la propia voz y no el ruido de fondo:
  // acotar noiseFloorDb a techo máximo -50 dBFS (o estimado por HNR si es más conservador)
  if (!Number.isFinite(options.snrDb) && voicedRatio >= 0.85 && noiseFloorDb > rmsDb - 6.0 && hnrRes.valid && hnrRes.hnrDb >= 10.0) {
    noiseFloorDb = Math.min(noiseFloorDb, Math.max(-55.0, rmsDb - hnrRes.hnrDb));
    snrDb = rmsDb - noiseFloorDb;
  }

  // 6. Compuertas de validez globales y por métrica (Tabla 4.4.1 / VALIDITY_THRESHOLDS)
  const flags = [];
  const addFlag = (code) => {
    if (code && !flags.includes(code)) flags.push(code);
  };

  const recordingTooShort = recordedDurationSec < VALIDITY_THRESHOLDS.MIN_RECORDING_SEC;
  const clipInvalid =
    clippingRatio > VALIDITY_THRESHOLDS.CLIP_INVALID_RATIO ||
    maxConsecutiveClips >= VALIDITY_THRESHOLDS.CLIP_INVALID_CONSECUTIVE;
  const clipWarn = !clipInvalid && clippingRatio > VALIDITY_THRESHOLDS.CLIP_WARN_RATIO;
  const rawTooQuiet = rmsDb < VALIDITY_THRESHOLDS.MIN_RMS_PERTURB_DB;
  const lowGainHighSnr =
    rawTooQuiet &&
    rmsDb >= -48.0 &&
    snrDb >= VALIDITY_THRESHOLDS.SNR_OPTIMAL_DB &&
    voicedRatio >= 0.85 &&
    jsRes.cycleCount >= VALIDITY_THRESHOLDS.MIN_CYCLES_VALID;
  const tooQuiet = rawTooQuiet && !lowGainHighSnr;
  const snrInvalid = snrDb < VALIDITY_THRESHOLDS.SNR_INVALID_DB;
  const snrWarn = !snrInvalid && snrDb < VALIDITY_THRESHOLDS.SNR_WARN_DB;
  const browserDspOn = options.browserDspDisabled === false;

  if (recordingTooShort) addFlag('RECORDING_TOO_SHORT');
  if (clipInvalid || clipWarn) addFlag('CLIPPING');
  if (tooQuiet) addFlag('TOO_QUIET');
  if (lowGainHighSnr) addFlag('LOW_RMS_HIGH_SNR');
  if (snrInvalid || snrWarn) addFlag('LOW_SNR');
  if (browserDspOn) addFlag('BROWSER_DSP_ON');

  const commonInvalidReason = recordingTooShort
    ? 'RECORDING_TOO_SHORT'
    : clipInvalid
      ? 'CLIPPING'
      : tooQuiet
        ? 'TOO_QUIET'
        : snrInvalid
          ? 'LOW_SNR'
          : null;

  const applyWarnings = (baseConf) => {
    let conf = baseConf;
    if (snrWarn) conf = downgradeConfidence(conf, 'medium');
    if (lowGainHighSnr) conf = downgradeConfidence(conf, 'medium');
    if (browserDspOn) conf = downgradeConfidence(conf, 'medium');
    if (clipWarn) conf = downgradeConfidence(conf, 'low');
    return conf;
  };

  // --- Evaluación F0 ---
  let f0Reason = commonInvalidReason;
  if (!f0Reason) {
    if (voicedCount < 5 || voicedDurationSec < VALIDITY_THRESHOLDS.MIN_HNR_SEC || !(f0Stats.median > 0)) {
      f0Reason = 'SHORT_VOICED';
      addFlag('SHORT_VOICED');
    } else if (voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_CPPS) {
      f0Reason = 'NON_STATIONARY_SEGMENT';
      addFlag('NON_STATIONARY_SEGMENT');
    }
  }
  const f0Valid = f0Reason === null;
  const f0BaseConf = voicedDurationSec >= VALIDITY_THRESHOLDS.HIGH_CONF_VOICED_SEC ? 'high' : 'medium';
  const f0Out = {
    value: f0Valid ? f0Stats.mean : null,
    meanHz: f0Valid ? f0Stats.mean : null,
    medianHz: f0Valid ? f0Stats.median : null,
    sdHz: f0Valid ? f0Stats.std : null,
    sdSemitones: f0Valid ? f0Stats.sdSemitones : null,
    cvRob: f0Valid ? f0Stats.cvRob : null,
    valid: f0Valid,
    confidence: f0Valid ? applyWarnings(f0BaseConf) : 'none',
    reasonCode: f0Reason
  };

  // --- Evaluación Jitter ---
  const coreMinSec = VALIDITY_THRESHOLDS.MIN_CORE_VOICED_SEC;
  const hasPerturbCoreSpan =
    segmentDurationSec >= coreMinSec - 0.005 &&
    voicedDurationSec >= coreMinSec * VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_PERTURB;

  let jitterReason = commonInvalidReason;
  if (!jitterReason) {
    if (!hasPerturbCoreSpan) {
      jitterReason = 'SHORT_VOICED';
      addFlag('SHORT_VOICED');
    } else if (
      voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_PERTURB ||
      f0Stats.cvRob > VALIDITY_THRESHOLDS.MAX_CV_F0_PERTURB
    ) {
      jitterReason = 'NON_STATIONARY_SEGMENT';
      addFlag('NON_STATIONARY_SEGMENT');
    } else if (!jsRes.validJitter) {
      jitterReason = jsRes.reasonJitter || 'INSUFFICIENT_CYCLES';
      addFlag(jitterReason);
    }
  }
  const jitterValid = jitterReason === null && Number.isFinite(jsRes.jitterLocalPct);
  const jitterBaseConf =
    voicedDurationSec >= VALIDITY_THRESHOLDS.HIGH_CONF_VOICED_SEC &&
    jsRes.validJitterPairs >= VALIDITY_THRESHOLDS.HIGH_CONF_CYCLES
      ? 'high'
      : 'medium';
  const jitterOut = {
    value: jitterValid ? jsRes.jitterLocalPct : null,
    valid: jitterValid,
    confidence: jitterValid ? applyWarnings(jitterBaseConf) : 'none',
    reasonCode: jitterValid ? null : jitterReason
  };

  // --- Evaluación Shimmer ---
  let shimmerReason = commonInvalidReason;
  if (!shimmerReason) {
    if (!hasPerturbCoreSpan) {
      shimmerReason = 'SHORT_VOICED';
      addFlag('SHORT_VOICED');
    } else if (
      voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_PERTURB ||
      f0Stats.cvRob > VALIDITY_THRESHOLDS.MAX_CV_F0_PERTURB
    ) {
      shimmerReason = 'NON_STATIONARY_SEGMENT';
      addFlag('NON_STATIONARY_SEGMENT');
    } else if (!jsRes.validShimmer) {
      shimmerReason = jsRes.reasonShimmer || 'INSUFFICIENT_CYCLES';
      addFlag(shimmerReason);
    }
  }
  const shimmerValid = shimmerReason === null && Number.isFinite(jsRes.shimmerLocalPct);
  const shimmerBaseConf =
    voicedDurationSec >= VALIDITY_THRESHOLDS.HIGH_CONF_VOICED_SEC &&
    jsRes.validShimmerPairs >= VALIDITY_THRESHOLDS.HIGH_CONF_CYCLES
      ? 'high'
      : 'medium';
  const shimmerOut = {
    value: shimmerValid ? jsRes.shimmerLocalPct : null,
    shimmerDb: shimmerValid ? jsRes.shimmerDb : null,
    valid: shimmerValid,
    confidence: shimmerValid ? applyWarnings(shimmerBaseConf) : 'none',
    reasonCode: shimmerValid ? null : shimmerReason
  };

  // --- Evaluación HNR ---
  let hnrReason = commonInvalidReason;
  if (!hnrReason) {
    if (
      segmentDurationSec < VALIDITY_THRESHOLDS.MIN_HNR_SEC ||
      voicedDurationSec < VALIDITY_THRESHOLDS.MIN_HNR_SEC ||
      !hnrRes.valid
    ) {
      hnrReason = hnrRes.reason || 'SHORT_VOICED';
      addFlag(hnrReason);
    } else if (
      voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_HNR ||
      f0Stats.cvRob > VALIDITY_THRESHOLDS.MAX_CV_F0_HNR
    ) {
      hnrReason = 'NON_STATIONARY_SEGMENT';
      addFlag('NON_STATIONARY_SEGMENT');
    }
  }
  const hnrValid = hnrReason === null && Number.isFinite(hnrRes.hnrDb);
  const hnrBaseConf =
    voicedDurationSec >= VALIDITY_THRESHOLDS.HIGH_CONF_VOICED_SEC ? 'high' : 'medium';
  const hnrOut = {
    value: hnrValid ? hnrRes.hnrDb : null,
    stdDb: hnrValid ? hnrRes.hnrStdDb : null,
    validFrames: hnrRes.validFrames,
    valid: hnrValid,
    confidence: hnrValid ? applyWarnings(hnrBaseConf) : 'none',
    reasonCode: hnrValid ? null : hnrReason
  };

  return {
    f0: f0Out,
    jitter: jitterOut,
    shimmer: shimmerOut,
    hnr: hnrOut,
    diagnostics: {
      rmsDb,
      noiseFloorDb,
      snrDb,
      clippingRatio,
      clippedSamples,
      maxConsecutiveClips,
      voicedRatio,
      voicedDurationSec,
      segmentDurationSec,
      recordedDurationSec,
      cvRobF0: voicedCount > 0 ? f0Stats.cvRob : null,
      cycleCount: jsRes.cycleCount,
      validJitterPairs: jsRes.validJitterPairs,
      validShimmerPairs: jsRes.validShimmerPairs,
      rejectedPairRatio: jsRes.rejectedPairRatio,
      hnrValidFrames: hnrRes.validFrames,
      polarity: seg.polarity,
      flags
    }
  };
}

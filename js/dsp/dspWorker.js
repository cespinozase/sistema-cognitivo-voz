/**
 * Module Web Worker integrado de procesamiento DSP en tiempo real y análisis
 * acústico de segmento (Plan Maestro v1.4 — Secciones 3.2, 4.3 y 4.4).
 *
 * Responsabilidades:
 * - Streaming STFT desacoplado de chunk.length (cola FIFO, bloques 512 o 1024)
 *   con alineación temporal exacta 0 ms (pre-llenado N/2 en INIT y vaciado N/2 en FLUSH).
 * - Estimación de espectro dBFS [-80, 0] U8, F0/VUV (YIN + tracker), H1–H7 y
 *   formantes LPC + envolvente (196 pts) cada HOP_STRIDE hops.
 * - Emisión agrupada de STFT_FRAMES cada WORKER_BATCH_FRAMES (3) con Transferables.
 * - Análisis de segmento (ANALYZE_SEGMENT): HPF 55 Hz fase cero, perturbación
 *   (Jitter, Shimmer, HNR), CPPS @ 10 kHz, formantes, resumen espectral (256 bins)
 *   y ensamblado completo del VoiceSnapshot compatible con fatigueRules.js.
 * - Exporta createDspEngine() y handleMessage() para pruebas directas en Node.js
 *   sin navegador, y se auto-enlaza a self.onmessage en contexto Module Web Worker.
 *
 * Agente 3 (Procesamiento DSP) — Fase 2B.
 */

import {
  AUDIO_CONFIG,
  SPECTRAL_CONFIG,
  FORMANT_CONFIG,
  VALIDITY_THRESHOLDS,
  getFFTConfigForSampleRate,
  getKaiserStage1Spec,
  dbToU8
} from '../config/constants.js';
import { createFFTPlan, createWindow, computeSpectrumDb } from './fft.js';
import {
  createPitchEstimator,
  createPitchTracker,
  extractHarmonics
} from './pitch.js';
import {
  createDecimator,
  analyzeFormantsLPC,
  createFormantSmoother,
  classifyVowel
} from './formants.js';
import {
  applyZeroPhaseHighPass55,
  analyzePerturbationSegment
} from './perturbation.js';
import { computeCPPS } from './cpps.js';

const DB_MIN = SPECTRAL_CONFIG.DB_MIN; // -80 dBFS
const DB_FLOOR = -120.0;
const ENV_N = SPECTRAL_CONFIG.ENVELOPE_POINTS; // 196
const MAX_HARMONICS = SPECTRAL_CONFIG.MAX_HARMONICS; // 7 (resumen DSP / snapshot)
const MAX_DISPLAY_HARMONICS = SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS || 11; // 11 (visualización STFT)
const BATCH_SIZE = SPECTRAL_CONFIG.WORKER_BATCH_FRAMES; // 3
const FORMANT_STRIDE = FORMANT_CONFIG.HOP_STRIDE; // 2
const SNAPSHOT_BINS = SPECTRAL_CONFIG.SNAPSHOT_FFT_BINS; // 256
const F_MIN = SPECTRAL_CONFIG.F_MIN; // 100 Hz
const F_MAX = SPECTRAL_CONFIG.F_MAX; // 4000 Hz

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function addUnique(list, code) {
  if (code && !list.includes(code)) {
    list.push(code);
  }
}

function computeMedianAndSd(values) {
  const n = values.length;
  if (n === 0) return { median: null, mean: null, sd: null };
  const sorted = Float64Array.from(values).sort();
  const mid = n >> 1;
  const median = (n & 1) === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
  let sum = 0.0;
  for (let i = 0; i < n; i++) sum += values[i];
  const mean = sum / n;
  let sumSq = 0.0;
  for (let i = 0; i < n; i++) {
    const d = values[i] - mean;
    sumSq += d * d;
  }
  const sd = n > 1 ? Math.sqrt(sumSq / (n - 1)) : 0.0;
  return { median, mean, sd };
}

function measureRawClipping(samples, startIdx, endIdx) {
  const len = Math.max(0, endIdx - startIdx);
  if (len === 0) {
    return { clippedSamples: 0, clippingRatio: 0, maxConsecutiveClips: 0 };
  }
  const thr = AUDIO_CONFIG.CLIP_THRESHOLD;
  let clipped = 0;
  let run = 0;
  let maxRun = 0;
  for (let i = startIdx; i < endIdx; i++) {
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

function extractFormantStatsFromSlices(f1Slice, f2Slice, f3Slice, voicedSlice) {
  const f1Vals = [];
  const f2Vals = [];
  const f3Vals = [];

  const n1 = f1Slice ? f1Slice.length : 0;
  const n2 = f2Slice ? f2Slice.length : 0;
  const n3 = f3Slice ? f3Slice.length : 0;
  const nMax = Math.max(n1, n2, n3);

  for (let i = 0; i < nMax; i++) {
    const isV = !voicedSlice || i >= voicedSlice.length || voicedSlice[i] === 1;
    if (!isV) continue;
    if (i < n1 && isFiniteNum(f1Slice[i]) && f1Slice[i] > 0) f1Vals.push(f1Slice[i]);
    if (i < n2 && isFiniteNum(f2Slice[i]) && f2Slice[i] > 0) f2Vals.push(f2Slice[i]);
    if (i < n3 && isFiniteNum(f3Slice[i]) && f3Slice[i] > 0) f3Vals.push(f3Slice[i]);
  }

  return { f1Vals, f2Vals, f3Vals };
}

function estimateFormantsFromAudio(targetFiltered, fs, voicedSlice, hopSize, sharedDecimator) {
  const f1Vals = [];
  const f2Vals = [];
  const f3Vals = [];

  const N = targetFiltered ? targetFiltered.length : 0;
  if (N < 64 || fs < AUDIO_CONFIG.MIN_SUPPORTED_FS) {
    return { f1Vals, f2Vals, f3Vals };
  }

  const decimator =
    sharedDecimator && Math.round(sharedDecimator.fs) === Math.round(fs)
      ? sharedDecimator
      : createDecimator(fs);

  const frameLen = Math.min(
    N,
    Math.max(
      Math.round(FORMANT_CONFIG.FRAME_MS * 0.001 * fs) + (decimator.L || 0),
      Math.round(0.045 * fs)
    )
  );
  if (frameLen < 32) return { f1Vals, f2Vals, f3Vals };

  const baseStep = Math.max(hopSize || 512, Math.round(0.025 * fs));
  const maxEvals = 48;
  const span = Math.max(0, N - frameLen);
  const step = Math.max(baseStep, span > 0 ? Math.floor(span / maxEvals) : baseStep);

  const envScratch = new Float32Array(ENV_N);
  const preScratch = new Float32Array(frameLen + 16);
  const decScratch = new Float32Array(Math.ceil(frameLen / Math.max(1, decimator.M)) + 16);
  const winScratch = new Float32Array(decScratch.length);

  for (let start = 0; start + frameLen <= N; start += step) {
    if (voicedSlice && voicedSlice.length > 0 && hopSize > 0) {
      const center = start + (frameLen >> 1);
      const fIdx = Math.max(0, Math.min(voicedSlice.length - 1, Math.floor(center / hopSize)));
      if (voicedSlice[fIdx] !== 1) continue;
    }
    const res = analyzeFormantsLPC(targetFiltered.subarray(start, start + frameLen), fs, {
      decimator,
      outEnvelopeDb: envScratch,
      preScratch,
      decScratch,
      winScratch
    });
    if (res.valid) {
      if (isFiniteNum(res.f1) && res.f1 > 0) f1Vals.push(res.f1);
      if (isFiniteNum(res.f2) && res.f2 > 0) f2Vals.push(res.f2);
      if (isFiniteNum(res.f3) && res.f3 > 0) f3Vals.push(res.f3);
    }
  }

  return { f1Vals, f2Vals, f3Vals };
}

function computeSegmentSpectralSummary(
  targetFiltered,
  fs,
  hopSize,
  f0Slice,
  voicedSlice,
  harmDbsSlice,
  f0MedianHz,
  sharedPlan,
  sharedHann,
  harmStride = MAX_HARMONICS
) {
  const fftCfg = getFFTConfigForSampleRate(fs);
  const fftN = fftCfg.fftSize;
  const halfN = fftN >> 1;
  const numBins = halfN + 1;
  const df = fs / fftN;

  const plan = sharedPlan && sharedPlan.N === fftN ? sharedPlan : createFFTPlan(fftN);
  const hann = sharedHann && sharedHann.length === fftN ? sharedHann : createWindow('hann', fftN);
  const magDbBuf = new Float32Array(numBins);
  const avgPower = new Float64Array(numBins);

  const N = targetFiltered ? targetFiltered.length : 0;
  const stepBase = Math.max(hopSize || fftCfg.hopSize, 1);
  const maxFftFrames = 96;
  const span = Math.max(0, N - fftN);
  const step = span > 0 ? Math.max(stepBase, Math.floor(span / maxFftFrames)) : stepBase;

  // Colectores de armónicos por k = 0..6 (siempre H1..H7 para estabilidad bit-a-bit del snapshot)
  const stride =
    Number.isInteger(harmStride) && harmStride >= MAX_HARMONICS ? harmStride : MAX_HARMONICS;
  const harmBuckets = Array.from({ length: MAX_HARMONICS }, () => []);
  const hasProvidedHarmDbs =
    harmDbsSlice && harmDbsSlice.length >= stride;

  if (hasProvidedHarmDbs) {
    const nFrames = Math.floor(harmDbsSlice.length / stride);
    for (let i = 0; i < nFrames; i++) {
      const isV = !voicedSlice || i >= voicedSlice.length || voicedSlice[i] === 1;
      if (!isV) continue;
      const base = i * stride;
      for (let k = 0; k < MAX_HARMONICS; k++) {
        const db = harmDbsSlice[base + k];
        if (isFiniteNum(db) && db > DB_FLOOR + 5.0) {
          harmBuckets[k].push(db);
        }
      }
    }
  }

  const needHarmExtraction = harmBuckets[0].length === 0;
  let voicedFramesAccum = 0;
  let allFramesAccum = 0;
  const allPower = new Float64Array(numBins);

  const accumulateFrame = (offset, useForVoiced, f0Local) => {
    computeSpectrumDb(targetFiltered, offset, plan, hann, magDbBuf);
    for (let k = 0; k < numBins; k++) {
      const db = magDbBuf[k];
      const p = db <= DB_FLOOR ? 0.0 : Math.pow(10.0, db * 0.1);
      allPower[k] += p;
      if (useForVoiced) {
        avgPower[k] += p;
      }
    }
    allFramesAccum++;
    if (useForVoiced) {
      voicedFramesAccum++;
      if (needHarmExtraction && isFiniteNum(f0Local) && f0Local > 0) {
        const hRes = extractHarmonics(magDbBuf, fs, fftN, f0Local, true, MAX_HARMONICS);
        for (let k = 0; k < MAX_HARMONICS; k++) {
          const hk = hRes.harmonics[k];
          if (hk && hk.valid && isFiniteNum(hk.db) && hk.db > DB_FLOOR + 5.0) {
            harmBuckets[k].push(hk.db);
          }
        }
      }
    }
  };

  if (N > 0) {
    if (N < fftN) {
      const offset = -((fftN - N) >> 1);
      const isV = isFiniteNum(f0MedianHz) && f0MedianHz > 0;
      accumulateFrame(offset, isV, f0MedianHz);
    } else {
      for (let pos = 0; pos + fftN <= N; pos += step) {
        const center = pos + halfN;
        let isV = true;
        let f0Loc = f0MedianHz;
        if (voicedSlice && voicedSlice.length > 0 && stepBase > 0) {
          const idx = Math.max(0, Math.min(voicedSlice.length - 1, Math.floor(center / stepBase)));
          isV = voicedSlice[idx] === 1;
          if (f0Slice && idx < f0Slice.length && isFiniteNum(f0Slice[idx]) && f0Slice[idx] > 0) {
            f0Loc = f0Slice[idx];
          }
        } else if (f0Slice && f0Slice.length > 0 && stepBase > 0) {
          const idx = Math.max(0, Math.min(f0Slice.length - 1, Math.floor(center / stepBase)));
          if (isFiniteNum(f0Slice[idx]) && f0Slice[idx] > 0) {
            f0Loc = f0Slice[idx];
          }
        }
        accumulateFrame(pos, isV, f0Loc);
      }
    }
  }

  const usePower = voicedFramesAccum > 0 ? avgPower : allPower;
  const denomFrames = voicedFramesAccum > 0 ? voicedFramesAccum : allFramesAccum;

  const avgMagDb = new Float32Array(numBins);
  if (denomFrames > 0) {
    const invFrames = 1.0 / denomFrames;
    for (let k = 0; k < numBins; k++) {
      const p = usePower[k] * invFrames;
      usePower[k] = p;
      avgMagDb[k] = p <= 1e-12 ? DB_FLOOR : 10.0 * Math.log10(p);
    }
  } else {
    avgMagDb.fill(DB_FLOOR);
  }

  // Rejilla fija de 256 bins en [100, 4000] Hz (interpolación lineal en potencia lineal)
  const fftAvgDb = new Float32Array(SNAPSHOT_BINS);
  const gridStepHz = (F_MAX - F_MIN) / (SNAPSHOT_BINS - 1);
  for (let i = 0; i < SNAPSHOT_BINS; i++) {
    const freq = F_MIN + i * gridStepHz;
    const binPos = freq / df;
    const b0 = Math.max(0, Math.min(halfN, Math.floor(binPos)));
    const b1 = Math.min(halfN, b0 + 1);
    const frac = Math.max(0.0, Math.min(1.0, binPos - b0));
    const p = usePower[b0] + frac * (usePower[b1] - usePower[b0]);
    fftAvgDb[i] = p <= 1e-12 ? DB_FLOOR : 10.0 * Math.log10(p);
  }

  // Si aún no hay armónicos extraídos pero hay F0 mediana válida, extraer del espectro promedio
  if (harmBuckets[0].length === 0 && isFiniteNum(f0MedianHz) && f0MedianHz > 0 && denomFrames > 0) {
    const hAvg = extractHarmonics(avgMagDb, fs, fftN, f0MedianHz, true, MAX_HARMONICS);
    for (let k = 0; k < MAX_HARMONICS; k++) {
      const hk = hAvg.harmonics[k];
      if (hk && hk.valid && isFiniteNum(hk.db) && hk.db > DB_FLOOR + 5.0) {
        harmBuckets[k].push(hk.db);
      }
    }
  }

  const harmonicsDb = new Array(MAX_HARMONICS);
  for (let k = 0; k < MAX_HARMONICS; k++) {
    const stats = computeMedianAndSd(harmBuckets[k]);
    harmonicsDb[k] = stats.median !== null && Number.isFinite(stats.median) ? stats.median : null;
  }

  const h1MinusH2Db =
    isFiniteNum(harmonicsDb[0]) && isFiniteNum(harmonicsDb[1])
      ? harmonicsDb[0] - harmonicsDb[1]
      : null;

  // Relación de energía alta: E[2000–4000 Hz] - E[100–1000 Hz] en dB
  const bLowStart = Math.max(1, Math.ceil(100.0 / df));
  const bLowEnd = Math.min(halfN, Math.floor(1000.0 / df));
  const bHighStart = Math.max(1, Math.ceil(2000.0 / df));
  const bHighEnd = Math.min(halfN, Math.floor(4000.0 / df));

  let energyLow = 0.0;
  for (let k = bLowStart; k <= bLowEnd; k++) energyLow += usePower[k];

  let energyHigh = 0.0;
  for (let k = bHighStart; k <= bHighEnd; k++) energyHigh += usePower[k];

  const highEnergyRatioDb =
    energyLow > 1e-18 && energyHigh > 1e-18
      ? 10.0 * Math.log10(energyHigh / energyLow)
      : null;

  // Pendiente espectral (dB / octava) por regresión OLS sobre [100, 4000] Hz
  const bSlopeStart = Math.max(1, Math.ceil(F_MIN / df));
  const bSlopeEnd = Math.min(halfN, Math.floor(F_MAX / df));
  let sumX = 0.0;
  let sumY = 0.0;
  let cnt = 0;
  for (let k = bSlopeStart; k <= bSlopeEnd; k++) {
    const db = avgMagDb[k];
    if (db > DB_FLOOR + 5.0) {
      sumX += Math.log2(k * df);
      sumY += db;
      cnt++;
    }
  }

  let spectralSlopeDbOct = null;
  if (cnt >= 2) {
    const meanX = sumX / cnt;
    const meanY = sumY / cnt;
    let covXY = 0.0;
    let varX = 0.0;
    for (let k = bSlopeStart; k <= bSlopeEnd; k++) {
      const db = avgMagDb[k];
      if (db > DB_FLOOR + 5.0) {
        const dx = Math.log2(k * df) - meanX;
        covXY += dx * (db - meanY);
        varX += dx * dx;
      }
    }
    if (varX > 1e-12) {
      const slope = covXY / varX;
      if (Number.isFinite(slope)) spectralSlopeDbOct = slope;
    }
  }

  return {
    fftAvgDb,
    fftFreqMinHz: F_MIN,
    fftFreqMaxHz: F_MAX,
    harmonicsDb,
    h1MinusH2Db,
    highEnergyRatioDb,
    spectralSlopeDbOct
  };
}

function computeSnapshotQualityGrade({
  fs,
  recordedDurationSec,
  voicedDurationSec,
  voicedRatio,
  validCycles,
  rmsDb,
  snrDb,
  clippingRatio,
  maxConsecutiveClips,
  cvRobF0,
  rejectedPairRatio,
  browserDspDisabled,
  hasAnyCoreMetric,
  lowGainHighSnr = false
}) {
  const effectiveTooQuiet = !lowGainHighSnr && rmsDb < VALIDITY_THRESHOLDS.MIN_RMS_PERTURB_DB;
  const isInvalid =
    fs < AUDIO_CONFIG.MIN_SUPPORTED_FS ||
    recordedDurationSec < VALIDITY_THRESHOLDS.MIN_RECORDING_SEC ||
    voicedDurationSec < VALIDITY_THRESHOLDS.MIN_CORE_VOICED_SEC * VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_PERTURB ||
    validCycles < VALIDITY_THRESHOLDS.MIN_CYCLES_VALID ||
    effectiveTooQuiet ||
    snrDb < VALIDITY_THRESHOLDS.SNR_INVALID_DB ||
    clippingRatio > VALIDITY_THRESHOLDS.CLIP_INVALID_RATIO ||
    maxConsecutiveClips >= VALIDITY_THRESHOLDS.CLIP_INVALID_CONSECUTIVE ||
    voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_CPPS ||
    !hasAnyCoreMetric;

  if (isInvalid) return 'INVALID';

  const isWarn =
    lowGainHighSnr ||
    voicedDurationSec < VALIDITY_THRESHOLDS.HIGH_CONF_VOICED_SEC ||
    snrDb < VALIDITY_THRESHOLDS.SNR_WARN_DB ||
    clippingRatio > VALIDITY_THRESHOLDS.CLIP_WARN_RATIO ||
    !browserDspDisabled ||
    voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_PERTURB ||
    (isFiniteNum(cvRobF0) && cvRobF0 > VALIDITY_THRESHOLDS.MAX_CV_F0_PERTURB) ||
    (isFiniteNum(rejectedPairRatio) && rejectedPairRatio > VALIDITY_THRESHOLDS.MAX_REJECTED_PAIR_RATIO);

  return isWarn ? 'WARN' : 'OK';
}

/**
 * Crea una instancia pura y autocontenida del motor del DSP Worker.
 * Permite ejecutar pruebas deterministas en Node.js sin navegador y
 * conectarse directamente a `self.onmessage` en un Module Web Worker real.
 *
 * @param {(payload: object, transferList?: ArrayBuffer[]) => void} [defaultPostFn]
 */
export function createDspEngine(defaultPostFn = null) {
  let initialized = false;
  let activeSessionId = null;
  let sampleRate = 0;
  let deviceLabel = '';
  let dspBypassVerified = true;
  let nonStandardSampleRate = false;
  let unsupportedLowFs = false;

  // Configuración STFT activa
  let fftSize = 4096;
  let hopSize = 512;
  let hopSec = 512 / 48000;
  let maxFrames = 0;
  let binMin = 1;
  let binMax = 1;
  let numDisplayBins = 1;
  let freqStep = 1;

  // Componentes DSP reutilizables
  let fftPlan = null;
  let hannWindow = null;
  let pitchEstimator = null;
  let pitchTracker = null;
  let decimator = null;
  let formantSmoother = null;

  // Buffers scratch de streaming (zero-allocation por frame)
  let magDbFull = null;
  let liveSpectrumDb = null;
  let liveEnvelopeDb = null;
  let lastEnvelopeDb = null;
  let preScratch = null;
  let decScratch = null;
  let winScratch = null;

  // Cola FIFO independiente de chunk.length (I1)
  let fifoBuf = new Float32Array(0);
  let fifoRead = 0;
  let fifoWrite = 0;
  let receivedSamples = 0;
  let frameIndex = 0;
  let streamVoicedFrames = 0;
  let lastNoiseFloorDbfs = -90.0;

  // Estado de formantes con stride (HOP_STRIDE = 2)
  let voicedRunCount = 0;
  let lastF1 = 0.0;
  let lastF2 = 0.0;
  let lastF3 = 0.0;

  // Acumulador de lote STFT (I4: cada WORKER_BATCH_FRAMES = 3 frames)
  let batchStartFrameIndex = 0;
  let batchCount = 0;
  let batchSpecU8 = null;
  let batchEnvU8 = null;
  let batchF0 = null;
  let batchVoiced = null;
  let batchClarity = null;
  let batchRmsDb = null;
  let batchF1 = null;
  let batchF2 = null;
  let batchF3 = null;
  let batchHarmFreqs = null;
  let batchHarmDbs = null;

  function emit(postFn, payload, transferList = null) {
    const fn = postFn || defaultPostFn;
    if (typeof fn !== 'function') return;
    if (transferList && transferList.length > 0) {
      fn(payload, transferList);
    } else {
      fn(payload);
    }
  }

  function allocateBatchBuffers() {
    batchSpecU8 = new Uint8Array(BATCH_SIZE * numDisplayBins);
    batchEnvU8 = new Uint8Array(BATCH_SIZE * ENV_N);
    batchF0 = new Float32Array(BATCH_SIZE);
    batchVoiced = new Uint8Array(BATCH_SIZE);
    batchClarity = new Float32Array(BATCH_SIZE);
    batchRmsDb = new Float32Array(BATCH_SIZE);
    batchF1 = new Float32Array(BATCH_SIZE);
    batchF2 = new Float32Array(BATCH_SIZE);
    batchF3 = new Float32Array(BATCH_SIZE);
    batchHarmFreqs = new Float32Array(BATCH_SIZE * MAX_DISPLAY_HARMONICS);
    batchHarmDbs = new Float32Array(BATCH_SIZE * MAX_DISPLAY_HARMONICS);
    batchCount = 0;
    batchStartFrameIndex = frameIndex;
  }

  function ensureFifoCapacity(extraLen) {
    const currentLen = fifoWrite - fifoRead;
    if (fifoWrite + extraLen <= fifoBuf.length) return;
    if (currentLen + extraLen <= fifoBuf.length) {
      if (currentLen > 0) {
        fifoBuf.copyWithin(0, fifoRead, fifoWrite);
      }
      fifoRead = 0;
      fifoWrite = currentLen;
      return;
    }
    const newCap = Math.max(fifoBuf.length * 2, currentLen + extraLen + fftSize);
    const nextBuf = new Float32Array(newCap);
    if (currentLen > 0) {
      nextBuf.set(fifoBuf.subarray(fifoRead, fifoWrite), 0);
    }
    fifoBuf = nextBuf;
    fifoRead = 0;
    fifoWrite = currentLen;
  }

  function appendFifoSamples(samples) {
    const len = samples ? samples.length : 0;
    if (len <= 0) return;
    ensureFifoCapacity(len);
    for (let i = 0; i < len; i++) {
      const v = samples[i];
      fifoBuf[fifoWrite + i] = Number.isFinite(v) ? v : 0.0;
    }
    fifoWrite += len;
  }

  function appendFifoZeros(count) {
    if (count <= 0) return;
    ensureFifoCapacity(count);
    fifoBuf.fill(0.0, fifoWrite, fifoWrite + count);
    fifoWrite += count;
  }

  function resetStreamState(prefillHalfN) {
    fifoRead = 0;
    fifoWrite = 0;
    receivedSamples = 0;
    frameIndex = 0;
    streamVoicedFrames = 0;
    lastNoiseFloorDbfs = -90.0;
    voicedRunCount = 0;
    lastF1 = 0.0;
    lastF2 = 0.0;
    lastF3 = 0.0;

    if (pitchTracker) pitchTracker.reset();
    if (formantSmoother) formantSmoother.reset();
    if (liveSpectrumDb) liveSpectrumDb.fill(DB_MIN);
    if (liveEnvelopeDb) liveEnvelopeDb.fill(DB_MIN);
    if (lastEnvelopeDb) lastEnvelopeDb.fill(DB_MIN);

    if (initialized) {
      allocateBatchBuffers();
      if (prefillHalfN) {
        // I1: pre-llenado N/2 ceros para centrar el frame 0 en t = 0.0 s exactos
        appendFifoZeros(fftSize >> 1);
      }
    }
  }

  function emitBatch(postFn) {
    if (batchCount <= 0) return;
    const count = batchCount;
    const isFull = count === BATCH_SIZE;

    const specU8 = isFull ? batchSpecU8 : batchSpecU8.slice(0, count * numDisplayBins);
    const envU8 = isFull ? batchEnvU8 : batchEnvU8.slice(0, count * ENV_N);
    const f0 = isFull ? batchF0 : batchF0.slice(0, count);
    const voiced = isFull ? batchVoiced : batchVoiced.slice(0, count);
    const clarity = isFull ? batchClarity : batchClarity.slice(0, count);
    const rmsDb = isFull ? batchRmsDb : batchRmsDb.slice(0, count);
    const f1 = isFull ? batchF1 : batchF1.slice(0, count);
    const f2 = isFull ? batchF2 : batchF2.slice(0, count);
    const f3 = isFull ? batchF3 : batchF3.slice(0, count);
    const harmFreqs = isFull ? batchHarmFreqs : batchHarmFreqs.slice(0, count * MAX_DISPLAY_HARMONICS);
    const harmDbs = isFull ? batchHarmDbs : batchHarmDbs.slice(0, count * MAX_DISPLAY_HARMONICS);
    const liveSpecOut = new Float32Array(liveSpectrumDb);
    const liveEnvOut = new Float32Array(liveEnvelopeDb);

    const payload = {
      type: 'STFT_FRAMES',
      sessionId: activeSessionId,
      startFrameIndex: batchStartFrameIndex,
      frameCount: count,
      harmStride: MAX_DISPLAY_HARMONICS,
      specU8,
      envU8,
      f0,
      voiced,
      clarity,
      rmsDb,
      f1,
      f2,
      f3,
      harmFreqs,
      harmDbs,
      liveSpectrumDb: liveSpecOut,
      liveEnvelopeDb: liveEnvOut
    };

    const transferList = [
      specU8.buffer,
      envU8.buffer,
      f0.buffer,
      voiced.buffer,
      clarity.buffer,
      rmsDb.buffer,
      f1.buffer,
      f2.buffer,
      f3.buffer,
      harmFreqs.buffer,
      harmDbs.buffer,
      liveSpecOut.buffer,
      liveEnvOut.buffer
    ];

    // Preparar buffers limpios para el siguiente lote antes de transferir
    allocateBatchBuffers();
    emit(postFn, payload, transferList);
  }

  function processSingleFrame(frameView, postFn) {
    if (batchCount === 0) {
      batchStartFrameIndex = frameIndex;
    }

    // 1. Espectro Float32 dBFS sin recorte + cuantización U8 [-80, 0] dBFS
    computeSpectrumDb(frameView, 0, fftPlan, hannWindow, magDbFull);
    const specBase = batchCount * numDisplayBins;
    for (let b = 0; b < numDisplayBins; b++) {
      const db = magDbFull[binMin + b];
      liveSpectrumDb[b] = db;
      batchSpecU8[specBase + b] = dbToU8(db);
    }

    // 2. Pitch YIN + tracker temporal (histéresis de octava + mediana 3)
    // Acotar noiseFloorDb del VAD streaming a <= -48 dBFS para no bloquear fonación continua sin pausas previas
    const rawPitch = pitchEstimator.estimate(frameView, {
      noiseFloorDb: Math.min(lastNoiseFloorDbfs, -48.0)
    });
    const tracked = pitchTracker.update(rawPitch);
    const isVoiced = Boolean(tracked.voiced && isFiniteNum(tracked.f0) && tracked.f0 > 0);
    if (isVoiced) streamVoicedFrames++;
    const f0Val = isVoiced ? tracked.f0 : 0.0;
    const clarityVal = isFiniteNum(tracked.clarity) ? tracked.clarity : 0.0;
    const rmsDbVal = isFiniteNum(tracked.rmsDb) ? tracked.rmsDb : DB_FLOOR;

    batchF0[batchCount] = f0Val;
    batchVoiced[batchCount] = isVoiced ? 1 : 0;
    batchClarity[batchCount] = clarityVal;
    batchRmsDb[batchCount] = rmsDbVal;

    // 3. Armónicos H1–H11 (display STFT; H1–H7 son idénticos bit-a-bit)
    const harmRes = extractHarmonics(magDbFull, sampleRate, fftSize, f0Val, isVoiced, MAX_DISPLAY_HARMONICS);
    const harmBase = batchCount * MAX_DISPLAY_HARMONICS;
    for (let k = 0; k < MAX_DISPLAY_HARMONICS; k++) {
      batchHarmFreqs[harmBase + k] = harmRes.freqs[k];
      batchHarmDbs[harmBase + k] = harmRes.dbs[k];
    }

    // 4. Formantes LPC + envolvente (196 pts) cada FORMANT_STRIDE (2) hops si voiced
    const envBase = batchCount * ENV_N;
    if (!isVoiced) {
      if (voicedRunCount > 0) {
        formantSmoother.reset();
        voicedRunCount = 0;
      }
      lastF1 = 0.0;
      lastF2 = 0.0;
      lastF3 = 0.0;
      lastEnvelopeDb.fill(DB_MIN);
      liveEnvelopeDb.fill(DB_MIN);
      batchEnvU8.fill(0, envBase, envBase + ENV_N);
    } else {
      if (voicedRunCount % FORMANT_STRIDE === 0) {
        const lpcRes = analyzeFormantsLPC(frameView, sampleRate, {
          decimator,
          fftMagDb: magDbFull,
          fftSize,
          outEnvelopeDb: liveEnvelopeDb,
          preScratch,
          decScratch,
          winScratch
        });
        const smoothed = formantSmoother.update(lpcRes);
        if (smoothed.valid) {
          lastF1 = isFiniteNum(smoothed.f1) ? smoothed.f1 : 0.0;
          lastF2 = isFiniteNum(smoothed.f2) ? smoothed.f2 : 0.0;
          lastF3 = isFiniteNum(smoothed.f3) ? smoothed.f3 : 0.0;
          lastEnvelopeDb.set(liveEnvelopeDb);
        } else {
          lastF1 = 0.0;
          lastF2 = 0.0;
          lastF3 = 0.0;
          lastEnvelopeDb.fill(DB_MIN);
          liveEnvelopeDb.fill(DB_MIN);
        }
      } else {
        // Reutilizar última envolvente y formantes suavizados en el hop impar mientras siga voiced
        liveEnvelopeDb.set(lastEnvelopeDb);
      }
      voicedRunCount++;
      for (let i = 0; i < ENV_N; i++) {
        batchEnvU8[envBase + i] = dbToU8(liveEnvelopeDb[i]);
      }
    }

    batchF1[batchCount] = lastF1;
    batchF2[batchCount] = lastF2;
    batchF3[batchCount] = lastF3;

    frameIndex++;
    batchCount++;

    if (batchCount >= BATCH_SIZE) {
      emitBatch(postFn);
    }
  }

  function processAvailableFrames(postFn) {
    while (fifoWrite - fifoRead >= fftSize && frameIndex < maxFrames) {
      const frameView = fifoBuf.subarray(fifoRead, fifoRead + fftSize);
      processSingleFrame(frameView, postFn);
      fifoRead += hopSize;
    }

    // Compactación periódica de la FIFO
    if (fifoRead > 0 && (fifoRead === fifoWrite || fifoRead >= (fifoBuf.length >> 1))) {
      const rem = fifoWrite - fifoRead;
      if (rem > 0) {
        fifoBuf.copyWithin(0, fifoRead, fifoWrite);
      }
      fifoRead = 0;
      fifoWrite = rem;
    }
  }

  function handleInit(msg, postFn) {
    const fs = Number(msg.sampleRate);
    if (!Number.isFinite(fs) || fs <= 0) {
      emit(postFn, {
        type: 'WORKER_ERROR',
        sessionId: msg.sessionId ?? activeSessionId,
        requestId: null,
        code: 'INVALID_SAMPLE_RATE',
        message: `Frecuencia de muestreo inválida en INIT: ${msg.sampleRate}`
      });
      return;
    }

    activeSessionId = msg.sessionId ?? 1;
    sampleRate = fs;
    deviceLabel = typeof msg.deviceLabel === 'string' ? msg.deviceLabel : '';
    dspBypassVerified = msg.dspBypassVerified !== undefined ? Boolean(msg.dspBypassVerified) : true;

    const fftCfg = getFFTConfigForSampleRate(fs);
    const kaiserSpec = getKaiserStage1Spec(fs);

    fftSize = fftCfg.fftSize;
    hopSize = fftCfg.hopSize;
    hopSec = fftCfg.hopSec;
    maxFrames = fftCfg.maxFrames;
    binMin = fftCfg.binMin;
    binMax = fftCfg.binMax;
    numDisplayBins = fftCfg.numDisplayBins;
    freqStep = fftCfg.freqStep;
    nonStandardSampleRate = Boolean(kaiserSpec.nonStandardSampleRate);
    unsupportedLowFs = Boolean(kaiserSpec.unsupportedLowFs);

    fftPlan = createFFTPlan(fftSize);
    hannWindow = createWindow('hann', fftSize);
    pitchEstimator = createPitchEstimator(fs);
    pitchTracker = createPitchTracker(fs);
    decimator = createDecimator(fs);
    formantSmoother = createFormantSmoother();

    magDbFull = new Float32Array((fftSize >> 1) + 1);
    liveSpectrumDb = new Float32Array(numDisplayBins).fill(DB_MIN);
    liveEnvelopeDb = new Float32Array(ENV_N).fill(DB_MIN);
    lastEnvelopeDb = new Float32Array(ENV_N).fill(DB_MIN);

    const targetSrcLen = Math.round(FORMANT_CONFIG.FRAME_MS * 0.001 * fs);
    const preLen = Math.max(fftSize, targetSrcLen + (decimator.L || 0) + 16);
    preScratch = new Float32Array(preLen);
    decScratch = new Float32Array(Math.ceil(preLen / Math.max(1, decimator.M)) + 16);
    winScratch = new Float32Array(decScratch.length);

    const minFifoCap = Math.max(fftSize * 4, 32768);
    if (fifoBuf.length < minFifoCap) {
      fifoBuf = new Float32Array(minFifoCap);
    }

    initialized = true;
    resetStreamState(true);

    emit(postFn, {
      type: 'READY',
      sessionId: activeSessionId,
      sampleRate: fs,
      fftSize,
      hopSize,
      hopSec,
      maxFrames,
      binMin,
      binMax,
      numDisplayBins,
      freqStep,
      nonStandardSampleRate,
      unsupportedLowFs
    });
  }

  function handleStreamChunk(msg, postFn) {
    if (!initialized || msg.sessionId !== activeSessionId) return;
    if (isFiniteNum(msg.noiseFloorDbfs)) {
      lastNoiseFloorDbfs = msg.noiseFloorDbfs;
    }
    const samples = msg.samples;
    if (!samples || samples.length === 0) return;

    appendFifoSamples(samples);
    receivedSamples += samples.length;
    processAvailableFrames(postFn);
  }

  function handleFlush(msg, postFn) {
    if (!initialized || msg.sessionId !== activeSessionId) return;

    if (receivedSamples > 0) {
      // I1: vaciado final con N/2 ceros para cubrir hasta recordedDuration sin desfase
      appendFifoZeros(fftSize >> 1);
      processAvailableFrames(postFn);
    }

    emitBatch(postFn);

    emit(postFn, {
      type: 'FLUSHED',
      sessionId: activeSessionId,
      totalFrames: frameIndex
    });
  }

  function handleAnalyzeSegment(msg, postFn) {
    if (activeSessionId !== null && msg.sessionId !== undefined && msg.sessionId !== activeSessionId) {
      return;
    }

    const sessionId = msg.sessionId ?? activeSessionId ?? 0;
    const requestId = msg.requestId ?? 0;
    const fs = isFiniteNum(msg.sampleRate) && msg.sampleRate > 0 ? msg.sampleRate : sampleRate;

    if (!isFiniteNum(fs) || fs <= 0) {
      emit(postFn, {
        type: 'WORKER_ERROR',
        sessionId,
        requestId,
        code: 'INVALID_SAMPLE_RATE',
        message: `Frecuencia de muestreo inválida en ANALYZE_SEGMENT: ${msg.sampleRate}`
      });
      return;
    }

    const rawSamples = msg.samples || new Float32Array(0);
    const sliceLen = rawSamples.length;
    const sliceStartSample = Math.max(0, (msg.sliceStartSample ?? 0) | 0);
    const targetStartSample =
      msg.targetStartSample !== undefined ? Math.max(0, msg.targetStartSample | 0) : sliceStartSample;
    const targetEndSample =
      msg.targetEndSample !== undefined
        ? Math.max(targetStartSample, msg.targetEndSample | 0)
        : sliceStartSample + sliceLen;

    const targetOffsetSamples = Math.max(0, Math.min(sliceLen, targetStartSample - sliceStartSample));
    const targetEndOffsetSamples = Math.max(
      targetOffsetSamples,
      Math.min(sliceLen, targetEndSample - sliceStartSample)
    );
    const targetLen = targetEndOffsetSamples - targetOffsetSamples;

    const startSec = targetStartSample / fs;
    const endSec = targetEndSample / fs;
    const durationSec = targetLen / fs;
    const recordedDurationSec = isFiniteNum(msg.recordedDurationSec)
      ? msg.recordedDurationSec
      : isFiniteNum(msg.recordedDuration)
        ? msg.recordedDuration
        : receivedSamples > 0
          ? receivedSamples / fs
          : sliceLen / fs;

    const hop = msg.hopSize || getFFTConfigForSampleRate(fs).hopSize;
    const rawNoiseFloorDb = isFiniteNum(msg.noiseFloorDbfs)
      ? msg.noiseFloorDbfs
      : isFiniteNum(msg.noiseFloorDb)
        ? msg.noiseFloorDb
        : lastNoiseFloorDbfs;

    // Detectar grabaciones pre-recortadas de fonación continua sin ventana real de silencio:
    // en esos casos el p10 RMS de la grabación mide voz sostenida y no ruido de fondo.
    let sliceVoicedRatio = null;
    if (msg.voicedSlice && msg.voicedSlice.length > 0) {
      let voicedCnt = 0;
      for (let i = 0; i < msg.voicedSlice.length; i++) {
        if (msg.voicedSlice[i] === 1) voicedCnt++;
      }
      sliceVoicedRatio = voicedCnt / msg.voicedSlice.length;
    }
    const recordingVoicedRatio =
      frameIndex > 0 ? streamVoicedFrames / frameIndex : sliceVoicedRatio;
    const continuousWithoutSilence =
      isFiniteNum(recordingVoicedRatio) &&
      (recordingVoicedRatio >= 0.85 ||
        (recordingVoicedRatio >= 0.80 && isFiniteNum(rawNoiseFloorDb) && rawNoiseFloorDb > -42.0));
    const effectiveNoiseFloorDb = continuousWithoutSilence ? undefined : rawNoiseFloorDb;

    const segDeviceLabel =
      typeof msg.deviceLabel === 'string' ? msg.deviceLabel : deviceLabel;
    const segBrowserDspDisabled =
      msg.dspBypassVerified !== undefined ? Boolean(msg.dspBypassVerified) : dspBypassVerified;
    const selectionMode = msg.selectionMode || 'auto';

    // 1. Medir clipping sobre PCM crudo pre-HPF (respetando conteo provisto si es finito)
    const rawClip = measureRawClipping(rawSamples, targetOffsetSamples, targetEndOffsetSamples);
    const clippedSamples = isFiniteNum(msg.clippedSamplesInSegment)
      ? msg.clippedSamplesInSegment
      : rawClip.clippedSamples;
    const clippingRatio = targetLen > 0 ? clippedSamples / targetLen : 0.0;
    const maxConsecutiveClips = isFiniteNum(msg.maxConsecutiveClips)
      ? msg.maxConsecutiveClips
      : rawClip.maxConsecutiveClips;

    // 2. Preacondicionamiento único: Butterworth 2.º orden bidireccional (filtfilt 55 Hz fase cero)
    const filteredFull = applyZeroPhaseHighPass55(rawSamples, fs);
    const targetFiltered = filteredFull.subarray(targetOffsetSamples, targetEndOffsetSamples);

    // 3. Perturbación vocal (F0, Jitter, Shimmer, HNR) + CPPS @ 10 kHz
    const pertRes = analyzePerturbationSegment(filteredFull, fs, {
      alreadyHighPassed: true,
      targetOffsetSamples,
      targetEndOffsetSamples,
      hopSize: hop,
      f0Slice: msg.f0Slice || null,
      voicedSlice: msg.voicedSlice || null,
      recordedDuration: recordedDurationSec,
      noiseFloorDbfs: effectiveNoiseFloorDb,
      clippedSamples,
      clippingRatio,
      maxConsecutiveClips,
      browserDspDisabled: segBrowserDspDisabled
    });

    const cppsRes = computeCPPS(filteredFull, fs, {
      alreadyHighPassed: true,
      targetOffsetSamples,
      targetEndOffsetSamples,
      f0Slice: msg.f0Slice || null,
      voicedSlice: msg.voicedSlice || null,
      f0MedianHz: pertRes.f0.medianHz,
      voicedRatio: pertRes.diagnostics.voicedRatio,
      rmsDb: pertRes.diagnostics.rmsDb,
      noiseFloorDbfs: effectiveNoiseFloorDb,
      snrDb: pertRes.diagnostics.snrDb,
      recordedDuration: recordedDurationSec,
      clippedSamples,
      clippingRatio,
      maxConsecutiveClips,
      browserDspDisabled: segBrowserDspDisabled
    });

    // 4. Estadísticas formánticas + clasificación vocálica (slices provistos o respaldo directo LPC)
    let { f1Vals, f2Vals, f3Vals } = extractFormantStatsFromSlices(
      msg.f1Slice,
      msg.f2Slice,
      msg.f3Slice,
      msg.voicedSlice
    );
    if (f1Vals.length < 2 || f2Vals.length < 2) {
      const fbFormants = estimateFormantsFromAudio(
        targetFiltered,
        fs,
        msg.voicedSlice || null,
        hop,
        decimator
      );
      if (fbFormants.f1Vals.length > f1Vals.length) f1Vals = fbFormants.f1Vals;
      if (fbFormants.f2Vals.length > f2Vals.length) f2Vals = fbFormants.f2Vals;
      if (fbFormants.f3Vals.length > f3Vals.length) f3Vals = fbFormants.f3Vals;
    }

    const f1Stats = computeMedianAndSd(f1Vals);
    const f2Stats = computeMedianAndSd(f2Vals);
    const f3Stats = computeMedianAndSd(f3Vals);
    const vowelInfo = classifyVowel(f1Stats.median, f2Stats.median);

    const formantsSummary = {
      f1Hz: f1Stats.median,
      f2Hz: f2Stats.median,
      f3Hz: f3Stats.median,
      f1SdHz: f1Stats.sd,
      f2SdHz: f2Stats.sd,
      estimatedVowel: vowelInfo.vowel,
      schwaDistNorm: vowelInfo.schwaDistNorm
    };

    // 5. Resumen espectral promediado en potencia lineal en rejilla fija 256 bins [100, 4000] Hz
    const spectralSummary = computeSegmentSpectralSummary(
      targetFiltered,
      fs,
      hop,
      msg.f0Slice || null,
      msg.voicedSlice || null,
      msg.harmDbsSlice || null,
      pertRes.f0.medianHz,
      fftPlan,
      hannWindow,
      msg.harmStride || MAX_HARMONICS
    );

    // 6. Consolidar banderas, validez y VoiceSnapshot compatible 100 % con fatigueRules.js
    const kaiserSpec = getKaiserStage1Spec(fs);
    const mergedFlags = [];
    for (const fl of pertRes.diagnostics.flags || []) addUnique(mergedFlags, fl);
    for (const fl of cppsRes.flags || []) addUnique(mergedFlags, fl);
    if (kaiserSpec.unsupportedLowFs) addUnique(mergedFlags, 'UNSUPPORTED_LOW_SAMPLE_RATE');
    if (kaiserSpec.nonStandardSampleRate) addUnique(mergedFlags, 'NON_STANDARD_SAMPLE_RATE');
    if (!segBrowserDspDisabled) addUnique(mergedFlags, 'BROWSER_DSP_ON');
    if (selectionMode === 'auto_full') addUnique(mergedFlags, 'AUTO_SEGMENT_OUTSIDE_WINDOW');

    const hasAnyCoreMetric =
      cppsRes.valid || pertRes.hnr.valid || pertRes.jitter.valid || pertRes.shimmer.valid;

    const lowGainHighSnr = mergedFlags.includes('LOW_RMS_HIGH_SNR');
    const grade = computeSnapshotQualityGrade({
      fs,
      recordedDurationSec,
      voicedDurationSec: pertRes.diagnostics.voicedDurationSec,
      voicedRatio: pertRes.diagnostics.voicedRatio,
      validCycles: pertRes.diagnostics.validJitterPairs,
      rmsDb: pertRes.diagnostics.rmsDb,
      snrDb: pertRes.diagnostics.snrDb,
      clippingRatio: pertRes.diagnostics.clippingRatio,
      maxConsecutiveClips: pertRes.diagnostics.maxConsecutiveClips,
      cvRobF0: pertRes.diagnostics.cvRobF0,
      rejectedPairRatio: pertRes.diagnostics.rejectedPairRatio,
      browserDspDisabled: segBrowserDspDisabled,
      hasAnyCoreMetric,
      lowGainHighSnr
    });

    const isConnectedSpeech =
      pertRes.diagnostics.voicedRatio >= VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_CPPS &&
      pertRes.diagnostics.voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_PERTURB;

    const segmentInfo = {
      startSec,
      endSec,
      durationSec,
      recordedDurationSec,
      voicedDurationSec: pertRes.diagnostics.voicedDurationSec,
      voicedRatio: pertRes.diagnostics.voicedRatio,
      glottalCycles: pertRes.diagnostics.cycleCount,
      validCycles: pertRes.diagnostics.validJitterPairs,
      rejectedPairRatio: pertRes.diagnostics.rejectedPairRatio,
      isConnectedSpeech,
      selectionMode
    };

    const metrics = {
      f0: pertRes.f0,
      jitter: pertRes.jitter,
      shimmer: pertRes.shimmer,
      hnr: pertRes.hnr,
      cpps: {
        value: cppsRes.value,
        valid: cppsRes.valid,
        confidence: cppsRes.confidence,
        reasonCode: cppsRes.reasonCode,
        framesUsed: cppsRes.framesUsed,
        pitchRangeHz: cppsRes.pitchRangeHz
      }
    };

    const diagnostics = {
      ...pertRes.diagnostics,
      cppsFramesUsed: cppsRes.framesUsed,
      cppsPitchRangeHz: cppsRes.pitchRangeHz,
      browserDspDisabled: segBrowserDspDisabled,
      deviceLabel: segDeviceLabel,
      sampleRate: fs,
      grade,
      flags: mergedFlags
    };

    const cvRob = pertRes.f0.cvRob;
    const snapshot = {
      role: 'current',
      timestamp: Date.now(),
      sampleRate: fs,
      deviceLabel: segDeviceLabel,
      segment: segmentInfo,
      f0: {
        meanHz: pertRes.f0.meanHz,
        medianHz: pertRes.f0.medianHz,
        sdHz: pertRes.f0.sdHz,
        sdSemitones: pertRes.f0.sdSemitones,
        cvPct: isFiniteNum(cvRob) ? cvRob * 100.0 : null,
        cvRobust: isFiniteNum(cvRob) ? cvRob : null
      },
      perturbation: {
        jitterLocalPct: pertRes.jitter.valid ? pertRes.jitter.value : null,
        shimmerLocalPct: pertRes.shimmer.valid ? pertRes.shimmer.value : null,
        shimmerDb: pertRes.shimmer.valid ? pertRes.shimmer.shimmerDb : null,
        hnrDb: pertRes.hnr.valid ? pertRes.hnr.value : null,
        cppsDb: cppsRes.valid ? cppsRes.value : null,
        validCycles: pertRes.diagnostics.validJitterPairs,
        validCyclePairs: pertRes.diagnostics.validJitterPairs,
        rejectedPairRatio: pertRes.diagnostics.rejectedPairRatio
      },
      formants: formantsSummary,
      spectral: spectralSummary,
      quality: {
        rmsDb: pertRes.diagnostics.rmsDb,
        noiseFloorDb: pertRes.diagnostics.noiseFloorDb,
        snrDb: pertRes.diagnostics.snrDb,
        clippingRatio: pertRes.diagnostics.clippingRatio,
        clippedSamples: pertRes.diagnostics.clippedSamples,
        maxConsecutiveClips: pertRes.diagnostics.maxConsecutiveClips,
        browserDspDisabled: segBrowserDspDisabled,
        dspBypassVerified: segBrowserDspDisabled,
        deviceLabel: segDeviceLabel,
        sampleRate: fs,
        grade,
        flags: mergedFlags
      }
    };

    emit(
      postFn,
      {
        type: 'ANALYSIS_RESULT',
        sessionId,
        requestId,
        segment: segmentInfo,
        metrics,
        diagnostics,
        snapshot
      },
      [snapshot.spectral.fftAvgDb.buffer]
    );
  }

  function handleReset(msg) {
    if (
      msg &&
      msg.sessionId !== undefined &&
      activeSessionId !== null &&
      msg.sessionId !== activeSessionId
    ) {
      return;
    }
    if (initialized) {
      resetStreamState(false);
    }
    initialized = false;
    activeSessionId = null;
  }

  function handleMessage(msg, postFn = null) {
    try {
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'INIT':
          handleInit(msg, postFn);
          break;
        case 'STREAM_CHUNK':
          handleStreamChunk(msg, postFn);
          break;
        case 'FLUSH':
          handleFlush(msg, postFn);
          break;
        case 'ANALYZE_SEGMENT':
          handleAnalyzeSegment(msg, postFn);
          break;
        case 'RESET':
          handleReset(msg);
          break;
        default:
          emit(postFn, {
            type: 'WORKER_ERROR',
            sessionId: msg.sessionId ?? activeSessionId,
            requestId: msg.requestId ?? null,
            code: 'UNKNOWN_MESSAGE_TYPE',
            message: `Tipo de mensaje no soportado en dspWorker: ${String(msg.type)}`
          });
          break;
      }
    } catch (err) {
      emit(postFn, {
        type: 'WORKER_ERROR',
        sessionId: msg?.sessionId ?? activeSessionId,
        requestId: msg?.requestId ?? null,
        code: err?.code || 'WORKER_EXCEPTION',
        message: err?.message || String(err)
      });
    }
  }

  return {
    handleMessage,
    reset: () => handleReset({}),
    getState: () => ({
      initialized,
      activeSessionId,
      sampleRate,
      fftSize,
      hopSize,
      hopSec,
      maxFrames,
      frameIndex,
      receivedSamples,
      fifoPending: fifoWrite - fifoRead
    })
  };
}

const defaultEngine = createDspEngine();

/**
 * Manejador puro exportado para pruebas unitarias directas sin instanciar Worker.
 */
export function handleMessage(msg, postFn) {
  return defaultEngine.handleMessage(msg, postFn);
}

// Auto-enlace cuando se ejecuta dentro de un Module Web Worker real en navegador
if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  const workerEngine = createDspEngine((payload, transferList) => {
    if (transferList && transferList.length > 0) {
      self.postMessage(payload, transferList);
    } else {
      self.postMessage(payload);
    }
  });
  self.onmessage = (event) => {
    workerEngine.handleMessage(event?.data);
  };
}

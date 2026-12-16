/**
 * Cálculo de CPPS (Cepstral Peak Prominence Smoothed) invariante a la frecuencia de muestreo:
 * - Remuestreo en 2 etapas con fase lineal exacta hacia Fs_cpps = 10 000 Hz (Nyquist = 5 000 Hz):
 *     Etapa 1: decimación entera adaptativa FIR Kaiser (createDecimator de formants.js)
 *     Etapa 2: interpolador continuo Kaiser Windowed-Sinc (beta = 6.0, fc = 4500 Hz, R_out = 20)
 * - Power Cepstrograma constante (Hann 41.0 ms, hop 2.0 ms, FFT 1024)
 * - Suavizado 2D (5 frames = 10 ms x 11 bins = 1.0 ms) en potencia lineal + conversión dB
 * - Regresión lineal OLS en [1.0, 20.0] ms (bins 10..200) + pico parabólico en [60, 330] Hz
 *   con extensión controlada a voces agudas (F0 >= 280 Hz -> bandera HIGH_F0_CPPS_EXTENDED)
 * - Compuertas de validez según Tabla 4.4.1 / VALIDITY_THRESHOLDS.
 * Plan Maestro v1.4 — Agente 4 (Métricas Vocales).
 */

import {
  AUDIO_CONFIG,
  CPPS_CONFIG,
  PITCH_CONFIG,
  VALIDITY_THRESHOLDS,
  getCPPSStage2Spec,
  getFFTConfigForSampleRate
} from '../config/constants.js';
import {
  createFFTPlan,
  fft,
  ifft,
  createWindow,
  parabolicPeak,
  sinc,
  besselI0
} from './fft.js';
import { createDecimator } from './formants.js';
import { createPitchEstimator } from './pitch.js';
import { applyZeroPhaseHighPass55 } from './perturbation.js';

const DB_FLOOR = -120.0;
const RMS_FLOOR = 1e-6;
const INV_I0_BETA2 = 1.0 / besselI0(CPPS_CONFIG.STAGE2_BETA);

const FFT_N = CPPS_CONFIG.FFT_SIZE; // 1024
const WIN_LEN = CPPS_CONFIG.WIN_SAMPLES; // 410
const HOP_LEN = CPPS_CONFIG.HOP_SAMPLES; // 20
const KT = CPPS_CONFIG.SMOOTH_TIME_FRAMES; // 5
const KQ = CPPS_CONFIG.SMOOTH_QUEF_BINS; // 11
const HALF_KT = KT >> 1; // 2
const HALF_KQ = KQ >> 1; // 5
const OLS_MIN = CPPS_CONFIG.OLS_QUEF_MIN_BIN; // 10
const OLS_MAX = CPPS_CONFIG.OLS_QUEF_MAX_BIN; // 200
const OLS_COUNT = OLS_MAX - OLS_MIN + 1; // 191
const OLS_MEAN_X = 0.5 * (OLS_MIN + OLS_MAX); // 105.0
const Q_STORE = OLS_MAX + HALF_KQ + 4; // 209 (cubre bins 0..208 sin truncar suavizado en 10..200)

// Varianza precalculada de x = 10..200 para OLS ultra-rápido y exacto
let OLS_VAR_X = 0.0;
for (let q = OLS_MIN; q <= OLS_MAX; q++) {
  const dx = q - OLS_MEAN_X;
  OLS_VAR_X += dx * dx;
}
const INV_OLS_VAR_X = 1.0 / OLS_VAR_X;

const cppsPlan = createFFTPlan(FFT_N);
const cppsHannWin = createWindow('hann', WIN_LEN);
const stage1DecimatorCache = new Map();

function getStage1Decimator(sampleRate) {
  const key = Math.round(sampleRate * 100);
  let dec = stage1DecimatorCache.get(key);
  if (!dec) {
    dec = createDecimator(sampleRate);
    if (stage1DecimatorCache.size > 16) stage1DecimatorCache.clear();
    stage1DecimatorCache.set(key, dec);
  }
  return dec;
}

function fillStage2KernelWeights(fsDec, mu, rIn, L2, weightsOut) {
  const beta = CPPS_CONFIG.STAGE2_BETA;
  const twoFcn = (2.0 * CPPS_CONFIG.STAGE2_FC_HZ) / fsDec;
  const invRIn = 1.0 / rIn;

  let sum = 0.0;
  for (let i = 0; i < L2; i++) {
    const k = i - rIn;
    const d = k - mu;
    const u = d * invRIn;
    let val;
    if (Math.abs(u) > 1.0) {
      val = 0.0;
    } else {
      const rad = Math.max(0.0, 1.0 - u * u);
      const w = besselI0(beta * Math.sqrt(rad)) * INV_I0_BETA2;
      val = twoFcn * sinc(twoFcn * d) * w;
    }
    weightsOut[i] = val;
    sum += val;
  }

  if (Math.abs(sum) > 1e-18) {
    const invSum = 1.0 / sum;
    for (let i = 0; i < L2; i++) {
      weightsOut[i] *= invSum;
    }
  }
}

/**
 * Evalúa el kernel interpolador continuo Kaiser Windowed-Sinc de Etapa 2
 * (beta = 6.0, fc = 4500 Hz, R_out = 20 -> R_in = ceil(20 * fsDec / 10000), L2 = 2*R_in + 1)
 * para una tasa intermedia fsDec y una fase fraccional mu en [0, 1).
 * Expuesto para verificación DTFT por fase fraccional.
 *
 * @param {number} fsDec
 * @param {number} [mu=0]
 * @returns {{ rIn: number, L2: number, offsets: Int32Array, weights: Float64Array }}
 */
export function evaluateStage2KaiserKernel(fsDec, mu = 0.0) {
  if (!Number.isFinite(fsDec) || fsDec <= 0) {
    throw new RangeError(`fsDec must be positive and finite, got ${fsDec}`);
  }
  const frac = Number.isFinite(mu) ? mu : 0.0;
  const spec = getCPPSStage2Spec(fsDec);
  const { rIn, L2 } = spec;
  const offsets = new Int32Array(L2);
  const weights = new Float64Array(L2);

  for (let i = 0; i < L2; i++) {
    offsets[i] = i - rIn;
  }
  fillStage2KernelWeights(fsDec, frac, rIn, L2, weights);

  return { rIn, L2, offsets, weights };
}

/**
 * Remuestrea una señal desde cualquier sampleRate >= 11 000 Hz hacia exactamente 10 000 Hz
 * mediante cascada FIR Kaiser en 2 etapas (fase lineal exacta):
 * - Etapa 1: createDecimator(sampleRate) de formants.js si M > 1 -> Fs_dec
 * - Etapa 2: Kaiser Windowed-Sinc continuo (beta = 6.0, fc = 4500 Hz, R_out = 20)
 *   con normalización de ganancia DC sum(h) = 1 por fase mu.
 *
 * @param {Float32Array|Float64Array} samples
 * @param {number} sampleRate
 * @returns {{ samples10k: Float32Array, sampleRate: number, stage1Spec: object, stage2Spec: object }}
 */
export function resampleTo10kHzKaiser(samples, sampleRate) {
  const decimator = getStage1Decimator(sampleRate);
  const stage1Spec = decimator.spec;
  const fsDec = decimator.fsDec;
  const stage2Spec = getCPPSStage2Spec(fsDec);

  const srcLen = samples ? samples.length : 0;
  if (srcLen === 0 || stage1Spec.unsupportedLowFs) {
    return {
      samples10k: new Float32Array(0),
      sampleRate: CPPS_CONFIG.TARGET_FS,
      stage1Spec,
      stage2Spec
    };
  }

  // Etapa 1: decimación entera Kaiser (si M > 1)
  const decSamples = decimator.bypass ? samples : decimator.decimate(samples);
  const decLen = decSamples.length;
  if (decLen === 0) {
    return {
      samples10k: new Float32Array(0),
      sampleRate: CPPS_CONFIG.TARGET_FS,
      stage1Spec,
      stage2Spec
    };
  }

  const targetFs = CPPS_CONFIG.TARGET_FS;
  if (Math.abs(fsDec - targetFs) < 1e-6) {
    const out = new Float32Array(decLen);
    for (let i = 0; i < decLen; i++) {
      const v = decSamples[i];
      out[i] = Number.isFinite(v) ? v : 0.0;
    }
    return {
      samples10k: out,
      sampleRate: targetFs,
      stage1Spec,
      stage2Spec
    };
  }

  // Etapa 2: interpolación continua Kaiser Windowed-Sinc con caché por fase exacta
  const ratio = fsDec / targetFs;
  const outLen = Math.floor(decLen / ratio);
  if (outLen <= 0) {
    return {
      samples10k: new Float32Array(0),
      sampleRate: targetFs,
      stage1Spec,
      stage2Spec
    };
  }

  const { rIn, L2 } = stage2Spec;
  const samples10k = new Float32Array(outLen);
  const maxIdx = decLen - 1;

  // Caché de fases exactas (ej. 5 fases para 12/16 kHz, 400 fases para 11.025 kHz)
  const phaseCache = new Map();
  const maxCacheEntries = 512;
  const scratchWeights = new Float64Array(L2);

  for (let m = 0; m < outLen; m++) {
    const t = m * ratio;
    const n0 = Math.floor(t);
    const mu = t - n0;
    const phaseKey = Math.round(mu * 1e9);

    let weights = phaseCache.get(phaseKey);
    if (!weights) {
      if (phaseCache.size < maxCacheEntries) {
        weights = new Float64Array(L2);
        fillStage2KernelWeights(fsDec, mu, rIn, L2, weights);
        phaseCache.set(phaseKey, weights);
      } else {
        fillStage2KernelWeights(fsDec, mu, rIn, L2, scratchWeights);
        weights = scratchWeights;
      }
    }

    const base = n0 - rIn;
    let acc = 0.0;
    if (base >= 0 && base + L2 <= decLen) {
      for (let i = 0; i < L2; i++) {
        acc += weights[i] * decSamples[base + i];
      }
    } else {
      for (let i = 0; i < L2; i++) {
        let idx = base + i;
        if (idx < 0) idx = 0;
        else if (idx > maxIdx) idx = maxIdx;
        acc += weights[i] * decSamples[idx];
      }
    }
    samples10k[m] = Number.isFinite(acc) ? acc : 0.0;
  }

  return {
    samples10k,
    sampleRate: targetFs,
    stage1Spec,
    stage2Spec
  };
}

function measureClipping(samples, startIdx, endIdx) {
  const len = Math.max(0, endIdx - startIdx);
  if (len === 0) return { clippedSamples: 0, clippingRatio: 0, maxConsecutiveClips: 0 };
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

function computeRmsDb(samples) {
  const n = samples ? samples.length : 0;
  if (n === 0) return DB_FLOOR;
  let sumSq = 0.0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    if (Number.isFinite(v)) sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / n);
  return rms <= RMS_FLOOR ? DB_FLOOR : 20.0 * Math.log10(rms);
}

function estimateVoicedAndF0Fallback(targetFiltered, sampleRate, noiseFloorDb) {
  const N = targetFiltered.length;
  const cfg = getFFTConfigForSampleRate(sampleRate);
  const winLen = Math.min(N, Math.max(Math.round(0.045 * sampleRate), cfg.fftSize >> 1));
  const step = Math.max(cfg.hopSize, Math.round(0.020 * sampleRate));
  if (N < winLen || winLen < 32) {
    return { voicedRatio: 0, f0MedianHz: null };
  }

  const estimator = createPitchEstimator(sampleRate);
  let total = 0;
  const f0s = [];
  for (let start = 0; start + winLen <= N; start += step) {
    const res = estimator.estimate(targetFiltered.subarray(start, start + winLen), { noiseFloorDb });
    total++;
    if (res.voiced && Number.isFinite(res.f0) && res.f0 > 0) {
      f0s.push(res.f0);
    }
  }
  const voicedRatio = total > 0 ? f0s.length / total : 0;
  let f0MedianHz = null;
  if (f0s.length > 0) {
    f0s.sort((a, b) => a - b);
    const mid = f0s.length >> 1;
    f0MedianHz = (f0s.length & 1) === 1 ? f0s[mid] : 0.5 * (f0s[mid - 1] + f0s[mid]);
  }
  return { voicedRatio, f0MedianHz };
}

function medianF0FromTrack(f0Track, voicedTrack) {
  if (!f0Track || f0Track.length === 0) return null;
  const vals = [];
  for (let i = 0; i < f0Track.length; i++) {
    const isV = !voicedTrack || i >= voicedTrack.length || voicedTrack[i] === 1;
    const v = f0Track[i];
    if (isV && Number.isFinite(v) && v >= PITCH_CONFIG.F0_MIN && v <= PITCH_CONFIG.F0_MAX) {
      vals.push(v);
    }
  }
  if (vals.length === 0) return null;
  vals.sort((a, b) => a - b);
  const mid = vals.length >> 1;
  return (vals.length & 1) === 1 ? vals[mid] : 0.5 * (vals[mid - 1] + vals[mid]);
}

function downgradeConfidence(current, maxAllowed) {
  const rank = { none: 0, low: 1, medium: 2, high: 3 };
  return rank[current] <= rank[maxAllowed] ? current : maxAllowed;
}

/**
 * Calcula CPPS (dB) sobre un slice PCM crudo con margen para filtfilt y remuestreo Kaiser,
 * evaluando todas las compuertas de validez de la Tabla 4.4.1 / VALIDITY_THRESHOLDS.
 *
 * @param {Float32Array|Float64Array} rawSliceWithPad
 * @param {number} sampleRate
 * @param {object} [options]
 * @returns {{ value: number|null, valid: boolean, confidence: string, reasonCode: string|null, framesUsed: number, pitchRangeHz: [number, number]|null, flags: string[] }}
 */
export function computeCPPS(rawSliceWithPad, sampleRate, options = {}) {
  if (!Number.isFinite(sampleRate) || sampleRate < AUDIO_CONFIG.MIN_SUPPORTED_FS) {
    return {
      value: null,
      valid: false,
      confidence: 'none',
      reasonCode: 'UNSUPPORTED_LOW_SAMPLE_RATE',
      framesUsed: 0,
      pitchRangeHz: null,
      flags: ['UNSUPPORTED_LOW_SAMPLE_RATE']
    };
  }

  const N = rawSliceWithPad ? rawSliceWithPad.length : 0;
  const tStart = Math.max(0, Math.min(N, (options.targetOffsetSamples ?? 0) | 0));
  const tEnd = Math.max(tStart, Math.min(N, (options.targetEndOffsetSamples ?? N) | 0));
  const targetLen = tEnd - tStart;

  if (targetLen < 32) {
    return {
      value: null,
      valid: false,
      confidence: 'none',
      reasonCode: 'RECORDING_TOO_SHORT',
      framesUsed: 0,
      pitchRangeHz: null,
      flags: ['RECORDING_TOO_SHORT']
    };
  }

  const segmentDurationSec = targetLen / sampleRate;
  const recordedDurationSec = Number.isFinite(options.recordedDuration)
    ? options.recordedDuration
    : N / sampleRate;

  // 1. Medir clipping sobre PCM crudo pre-HPF (o usar datos provistos)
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

  // 2. Aplicar HPF 55 Hz fase cero si no fue aplicado previamente
  const filteredFull = options.alreadyHighPassed
    ? rawSliceWithPad
    : applyZeroPhaseHighPass55(rawSliceWithPad, sampleRate);
  const targetFiltered = filteredFull.subarray(tStart, tEnd);

  // 3. Medir RMS, SNR y obtener voicedRatio / f0MedianHz
  const rmsDb = Number.isFinite(options.rmsDb) ? options.rmsDb : computeRmsDb(targetFiltered);
  const rawNoiseFloor = options.noiseFloorDbfs ?? options.noiseFloorDb;
  const noiseFloorDb = Number.isFinite(rawNoiseFloor) ? rawNoiseFloor : -90.0;
  const snrDb = Number.isFinite(options.snrDb) ? options.snrDb : rmsDb - noiseFloorDb;

  let voicedRatio = options.voicedRatio;
  let f0MedianHz = Number.isFinite(options.f0MedianHz) ? options.f0MedianHz : null;

  const voicedTrack = options.voicedTrack || options.voicedSlice || null;
  const f0Track = options.f0Track || options.f0Slice || null;

  if (!Number.isFinite(voicedRatio)) {
    if (voicedTrack && voicedTrack.length > 0) {
      let vCnt = 0;
      for (let i = 0; i < voicedTrack.length; i++) {
        if (voicedTrack[i] === 1) vCnt++;
      }
      voicedRatio = vCnt / voicedTrack.length;
    }
  }
  if (f0MedianHz === null && f0Track && f0Track.length > 0) {
    f0MedianHz = medianF0FromTrack(f0Track, voicedTrack);
  }
  if (!Number.isFinite(voicedRatio) || f0MedianHz === null) {
    const fb = estimateVoicedAndF0Fallback(targetFiltered, sampleRate, noiseFloorDb);
    if (!Number.isFinite(voicedRatio)) voicedRatio = fb.voicedRatio;
    if (f0MedianHz === null) f0MedianHz = fb.f0MedianHz;
  }

  // 4. Remuestrear a 10 000 Hz exactos conservando un pequeño margen FIR si existe en el slice
  const firMarginSamples = Math.round(0.015 * sampleRate);
  const resStart = Math.max(0, tStart - firMarginSamples);
  const resEnd = Math.min(N, tEnd + firMarginSamples);
  const resInput = filteredFull.subarray(resStart, resEnd);
  const { samples10k: resampled10k } = resampleTo10kHzKaiser(resInput, sampleRate);

  const scale10k = CPPS_CONFIG.TARGET_FS / sampleRate;
  const offset10k = Math.max(0, Math.round((tStart - resStart) * scale10k));
  const len10k = Math.max(0, Math.round(targetLen * scale10k));
  const end10k = Math.min(resampled10k.length, offset10k + len10k);
  const samples10k = resampled10k.subarray(offset10k, end10k);

  // 5. Framing constante @ 10 kHz: Hann 410 (41.0 ms), hop 20 (2.0 ms), FFT 1024
  const numFrames =
    samples10k.length >= WIN_LEN ? Math.floor((samples10k.length - WIN_LEN) / HOP_LEN) + 1 : 0;

  // Determinar rango de búsqueda de pitch (extensión controlada para voces agudas >= 280 Hz)
  const flags = [];
  const addFlag = (code) => {
    if (code && !flags.includes(code)) flags.push(code);
  };

  const fMinSearch = CPPS_CONFIG.PITCH_MIN_HZ; // 60 Hz
  let fMaxSearch = CPPS_CONFIG.PITCH_MAX_STANDARD_HZ; // 330 Hz
  if (Number.isFinite(f0MedianHz) && f0MedianHz >= CPPS_CONFIG.EXTEND_TRIGGER_HZ) {
    fMaxSearch = Math.min(CPPS_CONFIG.PITCH_MAX_EXTENDED_HZ, 1.35 * f0MedianHz);
    addFlag('HIGH_F0_CPPS_EXTENDED');
  }
  const pitchRangeHz = [fMinSearch, fMaxSearch];

  // Compuertas de validez (Tabla 4.4.1 / VALIDITY_THRESHOLDS)
  const recordingTooShort = recordedDurationSec < VALIDITY_THRESHOLDS.MIN_RECORDING_SEC;
  const clipInvalid =
    clippingRatio > VALIDITY_THRESHOLDS.CLIP_CPPS_INVALID_RATIO ||
    maxConsecutiveClips >= VALIDITY_THRESHOLDS.CLIP_INVALID_CONSECUTIVE;
  const clipWarn = !clipInvalid && clippingRatio > VALIDITY_THRESHOLDS.CLIP_WARN_RATIO;
  const tooQuiet = rmsDb < VALIDITY_THRESHOLDS.MIN_RMS_CPPS_DB;
  const snrInvalid = snrDb < VALIDITY_THRESHOLDS.SNR_CPPS_INVALID_DB;
  const snrWarn = !snrInvalid && snrDb < VALIDITY_THRESHOLDS.SNR_CPPS_WARN_DB;
  const lowVoiced = voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_CPPS;
  const shortVoiced =
    segmentDurationSec < VALIDITY_THRESHOLDS.MIN_CPPS_SEC ||
    numFrames < VALIDITY_THRESHOLDS.MIN_CPPS_FRAMES;
  const browserDspOn = options.browserDspDisabled === false;

  if (recordingTooShort) addFlag('RECORDING_TOO_SHORT');
  if (clipInvalid || clipWarn) addFlag('CLIPPING');
  if (tooQuiet) addFlag('TOO_QUIET');
  if (snrInvalid || snrWarn) addFlag('LOW_SNR');
  if (lowVoiced) addFlag('NON_STATIONARY_SEGMENT');
  if (shortVoiced) addFlag('SHORT_VOICED');
  if (browserDspOn) addFlag('BROWSER_DSP_ON');

  const invalidReason = recordingTooShort
    ? 'RECORDING_TOO_SHORT'
    : clipInvalid
      ? 'CLIPPING'
      : tooQuiet
        ? 'TOO_QUIET'
        : snrInvalid
          ? 'LOW_SNR'
          : lowVoiced
            ? 'NON_STATIONARY_SEGMENT'
            : shortVoiced
              ? 'SHORT_VOICED'
              : null;

  if (invalidReason !== null || numFrames === 0) {
    return {
      value: null,
      valid: false,
      confidence: 'none',
      reasonCode: invalidReason || 'SHORT_VOICED',
      framesUsed: numFrames,
      pitchRangeHz,
      flags
    };
  }

  // 6. Calcular Power Cepstrograma: E[m * Q_STORE + q] = (Re(IFFT(ln(P[k] + eps))))^2
  const powerCep = new Float64Array(numFrames * Q_STORE);
  const re = cppsPlan.scratchRe;
  const im = cppsPlan.scratchIm;
  const powerSpec = new Float64Array(FFT_N);

  for (let m = 0; m < numFrames; m++) {
    const baseSample = m * HOP_LEN;
    for (let i = 0; i < WIN_LEN; i++) {
      re[i] = samples10k[baseSample + i] * cppsHannWin[i];
      im[i] = 0.0;
    }
    for (let i = WIN_LEN; i < FFT_N; i++) {
      re[i] = 0.0;
      im[i] = 0.0;
    }

    fft(cppsPlan, re, im);

    let maxP = 0.0;
    for (let k = 0; k < FFT_N; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      powerSpec[k] = p;
      if (p > maxP) maxP = p;
    }

    const eps = Math.max(1e-20, 1e-12 * maxP);
    for (let k = 0; k < FFT_N; k++) {
      re[k] = Math.log(powerSpec[k] + eps);
      im[k] = 0.0;
    }

    ifft(cppsPlan, re, im);

    const rowOffset = m * Q_STORE;
    for (let q = 0; q < Q_STORE; q++) {
      const cq = re[q];
      powerCep[rowOffset + q] = cq * cq;
    }
  }

  // 7. Suavizado 2D separable en energía lineal: tiempo (K_t = 5) x quefrencia (K_q = 11)
  const timeSmoothed = new Float64Array(numFrames * Q_STORE);
  for (let m = 0; m < numFrames; m++) {
    const mLo = Math.max(0, m - HALF_KT);
    const mHi = Math.min(numFrames - 1, m + HALF_KT);
    const invCnt = 1.0 / (mHi - mLo + 1);
    const dstRow = m * Q_STORE;

    for (let q = 0; q < Q_STORE; q++) {
      let acc = 0.0;
      for (let t = mLo; t <= mHi; t++) {
        acc += powerCep[t * Q_STORE + q];
      }
      timeSmoothed[dstRow + q] = acc * invCnt;
    }
  }

  // 8. Suavizado en quefrencia + dB + regresión OLS [10..200] + prominencia de pico parabólico
  const qMinBin = Math.max(OLS_MIN, Math.floor(CPPS_CONFIG.TARGET_FS / fMaxSearch));
  const qMaxBin = Math.min(OLS_MAX, Math.ceil(CPPS_CONFIG.TARGET_FS / fMinSearch));
  const invKq = 1.0 / KQ;
  const frameDb = new Float64Array(Q_STORE);

  let cppSum = 0.0;
  let validCppFrames = 0;

  for (let m = 0; m < numFrames; m++) {
    const srcRow = m * Q_STORE;

    // Suavizado en quefrencia sobre bins que alimentan OLS [10..200] y vecindad parabólica
    const qEvalLo = Math.max(0, OLS_MIN - 1);
    const qEvalHi = Math.min(Q_STORE - 1, OLS_MAX + 1);
    for (let q = qEvalLo; q <= qEvalHi; q++) {
      const kLo = q - HALF_KQ;
      const kHi = q + HALF_KQ;
      let acc = 0.0;
      if (kLo >= 0 && kHi < Q_STORE) {
        for (let j = kLo; j <= kHi; j++) {
          acc += timeSmoothed[srcRow + j];
        }
        frameDb[q] = 10.0 * Math.log10(acc * invKq + 1e-16);
      } else {
        const cLo = Math.max(0, kLo);
        const cHi = Math.min(Q_STORE - 1, kHi);
        for (let j = cLo; j <= cHi; j++) {
          acc += timeSmoothed[srcRow + j];
        }
        frameDb[q] = 10.0 * Math.log10(acc / (cHi - cLo + 1) + 1e-16);
      }
    }

    // Regresión lineal OLS en bins 10..200 ([1.0, 20.0] ms)
    let sumY = 0.0;
    for (let q = OLS_MIN; q <= OLS_MAX; q++) {
      sumY += frameDb[q];
    }
    const meanY = sumY / OLS_COUNT;

    let covXY = 0.0;
    for (let q = OLS_MIN; q <= OLS_MAX; q++) {
      covXY += (q - OLS_MEAN_X) * (frameDb[q] - meanY);
    }
    const slope = covXY * INV_OLS_VAR_X;
    const intercept = meanY - slope * OLS_MEAN_X;

    // Búsqueda del pico máximo en [qMinBin, qMaxBin]
    let peakBin = qMinBin;
    let peakVal = frameDb[qMinBin];
    for (let q = qMinBin + 1; q <= qMaxBin; q++) {
      const v = frameDb[q];
      if (v > peakVal) {
        peakVal = v;
        peakBin = q;
      }
    }

    // Refinamiento parabólico del pico
    let qPeak = peakBin;
    let peakDb = peakVal;
    if (peakBin > qEvalLo && peakBin < qEvalHi) {
      const pk = parabolicPeak(frameDb, peakBin);
      if (Number.isFinite(pk.delta) && Number.isFinite(pk.value)) {
        qPeak = peakBin + pk.delta;
        peakDb = pk.value;
      }
    }

    const trendDb = intercept + slope * qPeak;
    const prominence = peakDb - trendDb;
    if (Number.isFinite(prominence)) {
      cppSum += prominence;
      validCppFrames++;
    }
  }

  if (validCppFrames < VALIDITY_THRESHOLDS.MIN_CPPS_FRAMES) {
    addFlag('SHORT_VOICED');
    return {
      value: null,
      valid: false,
      confidence: 'none',
      reasonCode: 'SHORT_VOICED',
      framesUsed: validCppFrames,
      pitchRangeHz,
      flags
    };
  }

  const cppsDb = cppSum / validCppFrames;
  if (!Number.isFinite(cppsDb)) {
    return {
      value: null,
      valid: false,
      confidence: 'none',
      reasonCode: 'SHORT_VOICED',
      framesUsed: validCppFrames,
      pitchRangeHz,
      flags
    };
  }

  let confidence = segmentDurationSec >= VALIDITY_THRESHOLDS.HIGH_CONF_VOICED_SEC ? 'high' : 'medium';
  if (snrWarn) confidence = downgradeConfidence(confidence, 'medium');
  if (browserDspOn) confidence = downgradeConfidence(confidence, 'medium');
  if (clipWarn) confidence = downgradeConfidence(confidence, 'low');

  return {
    value: cppsDb,
    valid: true,
    confidence,
    reasonCode: null,
    framesUsed: validCppFrames,
    pitchRangeHz,
    flags
  };
}

/**
 * Decimación entera adaptativa con filtro pasa-bajos FIR Kaiser (Plan Maestro v1.4),
 * análisis LPC (Levinson-Durbin), extracción de raíces Durand-Kerner,
 * envolvente espectral de-enfatizada en 196 puntos [100, 4000] Hz,
 * suavizador temporal (mediana 5 + EMA) y clasificación vocálica F1–F2.
 * Plan Maestro v1.4 — Agente 3 (Procesamiento DSP).
 */

import {
  FORMANT_CONFIG,
  SPECTRAL_CONFIG,
  getKaiserStage1Spec
} from '../config/constants.js';
import { createWindow, designKaiserFIR, parabolicPeak } from './fft.js';

const TWO_PI = 2 * Math.PI;
const DB_FLOOR = -120.0;
const ENV_N = SPECTRAL_CONFIG.ENVELOPE_POINTS; // 196
const ENV_F_MIN = SPECTRAL_CONFIG.F_MIN; // 100 Hz
const ENV_F_MAX = SPECTRAL_CONFIG.F_MAX; // 4000 Hz
const ENV_DF = (ENV_F_MAX - ENV_F_MIN) / (ENV_N - 1); // 20.0 Hz exacto

const ENV_FREQS = new Float64Array(ENV_N);
for (let i = 0; i < ENV_N; i++) {
  ENV_FREQS[i] = ENV_F_MIN + i * ENV_DF;
}

const decimatorCache = new Map();
const hammingCache = new Map();

function getHammingWindow(N) {
  let w = hammingCache.get(N);
  if (!w) {
    w = createWindow('hamming', N);
    if (hammingCache.size > 16) hammingCache.clear();
    hammingCache.set(N, w);
  }
  return w;
}

function medianOf(arr, count) {
  if (count <= 0) return null;
  if (count === 1) return arr[0];
  if (count === 2) return 0.5 * (arr[0] + arr[1]);
  // Copia pequeña (<= 5 elementos) ordenada por inserción sin asignar en caliente
  const tmp = _medScratch;
  for (let i = 0; i < count; i++) tmp[i] = arr[i];
  for (let i = 1; i < count; i++) {
    const key = tmp[i];
    let j = i - 1;
    while (j >= 0 && tmp[j] > key) {
      tmp[j + 1] = tmp[j];
      j--;
    }
    tmp[j + 1] = key;
  }
  const mid = count >> 1;
  return (count & 1) === 1 ? tmp[mid] : 0.5 * (tmp[mid - 1] + tmp[mid]);
}

const _medScratch = new Float64Array(8);
const _envPreScratch = new Float64Array(ENV_N);
const _envDeemphScratch = new Float64Array(ENV_N);
const _peakDiffScratch = new Float64Array(512);

/**
 * Crea un decimador entero adaptativo con FIR Kaiser Etapa 1 (v1.4).
 * M = max(1, floor(Fs/11000)), beta = 5.65, fc = (4000 + Nyq_dec)/2,
 * L = odd(ceil(3.625 * Fs / (Nyq_dec - 4000)) + 1) -> 55/31/107/89/213/175.
 * Evaluación polifásica con compensación exacta del retardo de grupo (L - 1) / 2.
 * Bypass automático si M === 1.
 */
export function createDecimator(fs) {
  const spec = getKaiserStage1Spec(fs);
  const { M, fsDec, nyqDec, bypass, fc, L, beta, lpcOrder } = spec;

  if (bypass || M <= 1) {
    const coeffs = new Float64Array([1.0]);
    return {
      fs,
      spec,
      M: 1,
      fsDec: fs,
      nyqDec: fs * 0.5,
      bypass: true,
      fc: 0,
      L: 0,
      beta,
      lpcOrder,
      delaySamples: 0,
      coeffs,
      decimate(samples, out = null) {
        const len = samples ? samples.length : 0;
        const dst = out && out.length >= len ? out : new Float32Array(len);
        for (let i = 0; i < len; i++) {
          dst[i] = samples[i];
        }
        return out ? dst.subarray(0, len) : dst;
      }
    };
  }

  const coeffs = designKaiserFIR(L, fc, fs, beta);
  const half = (L - 1) >> 1;

  function decimate(samples, out = null) {
    const len = samples ? samples.length : 0;
    const outLen = Math.floor(len / M);
    if (outLen <= 0) {
      return out ? out.subarray(0, 0) : new Float32Array(0);
    }

    const dst = out && out.length >= outLen ? out : new Float32Array(outLen);
    const maxIdx = len - 1;

    for (let m = 0; m < outLen; m++) {
      const center = m * M;
      const base = center - half;
      let acc = 0.0;

      if (base >= 0 && base + L <= len) {
        for (let k = 0; k < L; k++) {
          acc += coeffs[k] * samples[base + k];
        }
      } else {
        for (let k = 0; k < L; k++) {
          let idx = base + k;
          if (idx < 0) idx = 0;
          else if (idx > maxIdx) idx = maxIdx;
          acc += coeffs[k] * samples[idx];
        }
      }

      dst[m] = acc;
    }

    return out ? dst.subarray(0, outLen) : dst;
  }

  return {
    fs,
    spec,
    M,
    fsDec,
    nyqDec,
    bypass: false,
    fc,
    L,
    beta,
    lpcOrder,
    delaySamples: half,
    coeffs,
    decimate
  };
}

/**
 * Calcula coeficientes LPC por autocorrelación regularizada + recursión de Levinson-Durbin.
 * Convención: A(z) = 1 + sum_{k=1}^p a[k] z^{-k}, a[0] = 1.
 * Retorna { a: Float64Array(order + 1), gain, error }.
 */
export function computeLPC(frame, order) {
  const N = frame ? frame.length : 0;
  const p = Math.max(1, order | 0);
  const a = new Float64Array(p + 1);
  a[0] = 1.0;

  if (N <= p + 1) {
    return { a, gain: 0.0, error: 0.0 };
  }

  const R = new Float64Array(p + 1);
  for (let lag = 0; lag <= p; lag++) {
    let sum = 0.0;
    const limit = N - lag;
    for (let n = 0; n < limit; n++) {
      sum += frame[n] * frame[n + lag];
    }
    R[lag] = sum;
  }

  if (R[0] <= 1e-18 || !Number.isFinite(R[0])) {
    return { a, gain: 0.0, error: 0.0 };
  }

  // Regularización ridge mínima para estabilidad numérica ante tonos puros
  R[0] *= 1.0 + 1e-6;

  const aPrev = new Float64Array(p + 1);
  let E = R[0];

  for (let m = 1; m <= p; m++) {
    let lambda = R[m];
    for (let j = 1; j < m; j++) {
      lambda += a[j] * R[m - j];
    }

    let km = -lambda / E;
    if (!Number.isFinite(km)) break;
    if (km >= 0.9999) km = 0.9999;
    else if (km <= -0.9999) km = -0.9999;

    for (let j = 1; j < m; j++) {
      aPrev[j] = a[j];
    }
    for (let j = 1; j < m; j++) {
      a[j] = aPrev[j] + km * aPrev[m - j];
    }
    a[m] = km;

    E *= 1.0 - km * km;
    if (E <= 1e-18) {
      E = 1e-18;
      break;
    }
  }

  return {
    a,
    gain: Math.sqrt(E),
    error: E
  };
}

/**
 * Encuentra todas las raíces complejas del polinomio LPC
 * P(z) = a[0] z^p + a[1] z^{p-1} + ... + a[p] mediante Durand-Kerner (Gauss-Seidel).
 * Hasta 40 iteraciones por defecto, tolerancia 1e-6, 100 % determinista.
 */
export function findLPCRoots(a, maxIter = 40, tol = 1e-6) {
  if (!a || a.length < 2) return [];

  // Recortar coeficientes finales nulos para evitar raíces degeneradas en z = 0
  let p = a.length - 1;
  while (p > 0 && Math.abs(a[p]) < 1e-15) {
    p--;
  }
  if (p === 0) return [];

  const a0 = a[0];
  if (!Number.isFinite(a0) || Math.abs(a0) < 1e-15) return [];

  const c = new Float64Array(p + 1);
  const invA0 = 1.0 / a0;
  c[0] = 1.0;
  for (let i = 1; i <= p; i++) {
    c[i] = a[i] * invA0;
  }

  // Semillas deterministas asimétricas dentro del círculo unitario
  const zr = new Float64Array(p);
  const zi = new Float64Array(p);
  const r0 = 0.85;
  const phaseOffset = 0.1234567;
  for (let k = 0; k < p; k++) {
    const theta = (TWO_PI * k) / p + phaseOffset;
    zr[k] = r0 * Math.cos(theta);
    zi[k] = r0 * Math.sin(theta);
  }

  let converged = false;
  for (let iter = 0; iter < maxIter; iter++) {
    let maxStep = 0.0;

    for (let k = 0; k < p; k++) {
      const zrk = zr[k];
      const zik = zi[k];

      // Evaluación de P(z_k) por Horner
      let pr = 1.0;
      let pi = 0.0;
      for (let j = 1; j <= p; j++) {
        const npr = pr * zrk - pi * zik + c[j];
        pi = pr * zik + pi * zrk;
        pr = npr;
      }

      // Denominador prod_{j != k} (z_k - z_j)
      let dr = 1.0;
      let di = 0.0;
      for (let j = 0; j < p; j++) {
        if (j === k) continue;
        const dxr = zrk - zr[j];
        const dxi = zik - zi[j];
        const ndr = dr * dxr - di * dxi;
        di = dr * dxi + di * dxr;
        dr = ndr;
      }

      const denom = dr * dr + di * di;
      if (denom < 1e-30 || !Number.isFinite(denom)) {
        zr[k] += 1e-4 * Math.cos(k + 1);
        zi[k] += 1e-4 * Math.sin(k + 1);
        continue;
      }

      const stepR = (pr * dr + pi * di) / denom;
      const stepI = (pi * dr - pr * di) / denom;

      if (!Number.isFinite(stepR) || !Number.isFinite(stepI)) {
        continue;
      }

      zr[k] = zrk - stepR;
      zi[k] = zik - stepI;

      const stepMag = Math.hypot(stepR, stepI);
      if (stepMag > maxStep) maxStep = stepMag;
    }

    if (maxStep < tol) {
      converged = true;
      break;
    }
  }

  const roots = [];
  for (let k = 0; k < p; k++) {
    const re = zr[k];
    const im = zi[k];
    if (!Number.isFinite(re) || !Number.isFinite(im)) continue;
    const r = Math.hypot(re, im);
    const angle = Math.atan2(im, re);
    roots.push({ re, im, r, angle, converged });
  }

  return roots;
}

function getEnvelopeProminence(envDb, freqHz) {
  const idx = Math.round((freqHz - ENV_F_MIN) / ENV_DF);
  if (idx < 0 || idx >= ENV_N) return 0;
  const center = envDb[idx];
  const lo = Math.max(0, idx - 8);
  const hi = Math.min(ENV_N - 1, idx + 8);
  const base = 0.5 * (envDb[lo] + envDb[hi]);
  return center - base;
}

function assignFormants(candidates, envPreDb) {
  const [f1Min, f1Max] = FORMANT_CONFIG.F1_RANGE;
  const [f2Min, f2Max] = FORMANT_CONFIG.F2_RANGE;
  const [f3Min, f3Max] = FORMANT_CONFIG.F3_RANGE;
  const gap12 = FORMANT_CONFIG.MIN_F2_F1_GAP;
  const gap23 = FORMANT_CONFIG.MIN_F3_F2_GAP;

  const c1 = [];
  const c2 = [];
  const c3 = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.freq >= f1Min && c.freq <= f1Max) c1.push(c);
    if (c.freq >= f2Min && c.freq <= f2Max) c2.push(c);
    if (c.freq >= f3Min && c.freq <= f3Max) c3.push(c);
  }

  // Buscar la mejor terna ordenada (F1, F2, F3)
  let bestTriple = null;
  let bestScore = -Infinity;

  for (let i = 0; i < c1.length; i++) {
    const p1 = c1[i];
    const s1 = getEnvelopeProminence(envPreDb, p1.freq) - 0.015 * p1.bw;
    for (let j = 0; j < c2.length; j++) {
      const p2 = c2[j];
      if (p2.freq - p1.freq < gap12) continue;
      const s2 = getEnvelopeProminence(envPreDb, p2.freq) - 0.015 * p2.bw;
      for (let k = 0; k < c3.length; k++) {
        const p3 = c3[k];
        if (p3.freq - p2.freq < gap23) continue;
        const s3 = getEnvelopeProminence(envPreDb, p3.freq) - 0.015 * p3.bw;
        const score = s1 + s2 + s3;
        if (score > bestScore) {
          bestScore = score;
          bestTriple = [p1, p2, p3];
        }
      }
    }
  }

  if (bestTriple) {
    return {
      f1: bestTriple[0].freq,
      bw1: bestTriple[0].bw,
      f2: bestTriple[1].freq,
      bw2: bestTriple[1].bw,
      f3: bestTriple[2].freq,
      bw3: bestTriple[2].bw
    };
  }

  // Si no hay terna completa, buscar el mejor par (F1, F2)
  let bestPair = null;
  bestScore = -Infinity;
  for (let i = 0; i < c1.length; i++) {
    const p1 = c1[i];
    const s1 = getEnvelopeProminence(envPreDb, p1.freq) - 0.015 * p1.bw;
    for (let j = 0; j < c2.length; j++) {
      const p2 = c2[j];
      if (p2.freq - p1.freq < gap12) continue;
      const s2 = getEnvelopeProminence(envPreDb, p2.freq) - 0.015 * p2.bw;
      const score = s1 + s2;
      if (score > bestScore) {
        bestScore = score;
        bestPair = [p1, p2];
      }
    }
  }

  if (bestPair) {
    return {
      f1: bestPair[0].freq,
      bw1: bestPair[0].bw,
      f2: bestPair[1].freq,
      bw2: bestPair[1].bw,
      f3: null,
      bw3: null
    };
  }

  return { f1: null, bw1: null, f2: null, bw2: null, f3: null, bw3: null };
}

function extractEnvelopePeakCandidates(envPreDb) {
  const peaks = [];
  for (let i = 1; i < ENV_N - 1; i++) {
    const v = envPreDb[i];
    if (v > envPreDb[i - 1] && v >= envPreDb[i + 1]) {
      const { delta } = parabolicPeak(envPreDb, i);
      const freq = ENV_F_MIN + (i + delta) * ENV_DF;

      // Estimar ancho de banda -3 dB alrededor del pico
      const target = v - 3.0;
      let left = i;
      while (left > 0 && envPreDb[left] > target) left--;
      let right = i;
      while (right < ENV_N - 1 && envPreDb[right] > target) right++;
      const bw = Math.max(40.0, (right - left) * ENV_DF);

      if (bw < FORMANT_CONFIG.MAX_BANDWIDTH_HZ) {
        peaks.push({ freq, bw });
      }
    }
  }
  return peaks;
}

function alignEnvelopeToFftDb(envDeemphDb, fftMagDb, fs, fftSize, outEnvelopeDb) {
  const df = fs / fftSize;
  const maxBin = fftMagDb.length - 1;
  const bLo = Math.max(1, Math.floor(150 / df));
  const bHi = Math.min(maxBin - 1, Math.ceil(3600 / df));

  let maxFft = DB_FLOOR;
  for (let b = bLo; b <= bHi; b++) {
    if (fftMagDb[b] > maxFft) maxFft = fftMagDb[b];
  }

  let offsetDb = 0.0;
  if (maxFft > DB_FLOOR + 5.0) {
    const threshold = Math.max(DB_FLOOR + 10.0, maxFft - 45.0);
    let count = 0;
    const maxDiffs = _peakDiffScratch.length;

    for (let b = bLo + 1; b < bHi && count < maxDiffs; b++) {
      const v = fftMagDb[b];
      if (v >= threshold && v >= fftMagDb[b - 1] && v >= fftMagDb[b + 1]) {
        const freq = b * df;
        const pos = (freq - ENV_F_MIN) / ENV_DF;
        if (pos >= 0 && pos <= ENV_N - 1) {
          const i0 = Math.floor(pos);
          const frac = pos - i0;
          const i1 = Math.min(ENV_N - 1, i0 + 1);
          const envVal = envDeemphDb[i0] + frac * (envDeemphDb[i1] - envDeemphDb[i0]);
          _peakDiffScratch[count++] = v - envVal;
        }
      }
    }

    if (count > 0) {
      // Mediana de diferencias en picos armónicos para que la envolvente siga los picos del FFT
      const diffs = _peakDiffScratch.subarray(0, count).slice().sort();
      const mid = count >> 1;
      offsetDb = (count & 1) === 1 ? diffs[mid] : 0.5 * (diffs[mid - 1] + diffs[mid]);
    } else {
      // Respaldo: alinear medias en banda [150, 3600] Hz
      let sumDiff = 0.0;
      let n = 0;
      for (let i = 0; i < ENV_N; i++) {
        const f = ENV_FREQS[i];
        if (f < 150 || f > 3600) continue;
        const bin = Math.round(f / df);
        if (bin >= 1 && bin < maxBin) {
          sumDiff += fftMagDb[bin] - envDeemphDb[i];
          n++;
        }
      }
      offsetDb = n > 0 ? sumDiff / n : 0.0;
    }
  }

  for (let i = 0; i < ENV_N; i++) {
    const val = envDeemphDb[i] + offsetDb;
    outEnvelopeDb[i] = val < DB_FLOOR ? DB_FLOOR : val;
  }
}

/**
 * Pipeline completo de análisis formántico LPC:
 * Pre-énfasis 0.97 -> decimación Kaiser -> ventana Hamming -> Levinson-Durbin
 * -> envolvente en 196 pts [100, 4000] Hz con de-énfasis analítico y alineación dBFS
 * -> raíces Durand-Kerner (con fallback por picos de envolvente sin de-énfasis).
 */
export function analyzeFormantsLPC(frame, fs, options = {}) {
  const envelopeDb =
    options.outEnvelopeDb && options.outEnvelopeDb.length >= ENV_N
      ? options.outEnvelopeDb
      : new Float32Array(ENV_N);

  const emptyResult = () => {
    envelopeDb.fill(DB_FLOOR);
    return {
      f1: null,
      f2: null,
      f3: null,
      bw1: null,
      bw2: null,
      bw3: null,
      envelopeDb,
      valid: false
    };
  };

  if (!frame || frame.length < 32 || !Number.isFinite(fs) || fs <= 0) {
    return emptyResult();
  }

  let decimator = options.decimator || null;
  if (!decimator) {
    const key = Math.round(fs);
    decimator = decimatorCache.get(key);
    if (!decimator) {
      decimator = createDecimator(fs);
      if (decimatorCache.size > 12) decimatorCache.clear();
      decimatorCache.set(key, decimator);
    }
  }

  const { spec, fsDec, M, L } = decimator;
  if (spec.unsupportedLowFs) {
    return emptyResult();
  }

  const alpha = options.preEmphasisAlpha ?? FORMANT_CONFIG.PRE_EMPHASIS_ALPHA;
  const order = options.order ?? spec.lpcOrder;

  // Seleccionar sub-trama centrada (~38 ms + margen FIR) si el frame entrante es más largo
  const targetSrcLen = Math.round(FORMANT_CONFIG.FRAME_MS * 0.001 * fs);
  const wantedLen = Math.min(frame.length, targetSrcLen + (L > 0 ? L : 0));
  const startIdx = frame.length > wantedLen ? (frame.length - wantedLen) >> 1 : 0;
  const workLen = frame.length > wantedLen ? wantedLen : frame.length;

  // 1. Pre-énfasis alpha = 0.97 + verificación rápida de energía
  const preBuf =
    options.preScratch && options.preScratch.length >= workLen
      ? options.preScratch
      : new Float32Array(workLen);

  let energy = 0.0;
  const firstSample = frame[startIdx];
  preBuf[0] = startIdx > 0 ? firstSample - alpha * frame[startIdx - 1] : firstSample;
  energy += preBuf[0] * preBuf[0];

  for (let i = 1; i < workLen; i++) {
    const s = frame[startIdx + i] - alpha * frame[startIdx + i - 1];
    preBuf[i] = s;
    energy += s * s;
  }

  if (energy <= 1e-14 || !Number.isFinite(energy)) {
    return emptyResult();
  }

  // 2. Decimación Kaiser Etapa 1
  const preSlice = preBuf.subarray(0, workLen);
  const decFull = decimator.decimate(preSlice, options.decScratch || null);

  // Recortar ventana centrada de ~38 ms tras decimación si hay margen extra
  const targetDecLen = Math.round(FORMANT_CONFIG.FRAME_MS * 0.001 * fsDec);
  let decOffset = 0;
  let decLen = decFull.length;
  if (decLen > targetDecLen && targetDecLen > order + 4) {
    decOffset = (decLen - targetDecLen) >> 1;
    decLen = targetDecLen;
  }

  if (decLen <= order + 2) {
    return emptyResult();
  }

  // 3. Ventana Hamming
  const hamming = getHammingWindow(decLen);
  const winBuf =
    options.winScratch && options.winScratch.length >= decLen
      ? options.winScratch
      : new Float32Array(decLen);

  let sumWin = 0.0;
  for (let i = 0; i < decLen; i++) {
    const w = hamming[i];
    winBuf[i] = decFull[decOffset + i] * w;
    sumWin += w;
  }

  // 4. Autocorrelación regularizada + Levinson-Durbin
  const { a, gain } = computeLPC(winBuf.subarray(0, decLen), order);
  if (gain <= 1e-12 || !Number.isFinite(gain)) {
    return emptyResult();
  }

  // 5. Envolvente espectral |H(e^{jw})| en 196 puntos [100, 4000] Hz
  //    con de-énfasis analítico |1 - alpha * exp(-j 2pi f / fs)|
  const gainSq = gain * gain;
  const baseScaleDb = -20.0 * Math.log10(Math.max(1.0, sumWin * 0.5));
  const p = a.length - 1;
  const twoPiOverFsDec = TWO_PI / fsDec;
  const twoPiOverFs = TWO_PI / fs;
  const onePlusAlphaSq = 1.0 + alpha * alpha;
  const twoAlpha = 2.0 * alpha;

  for (let i = 0; i < ENV_N; i++) {
    const freq = ENV_FREQS[i];
    const omega = freq * twoPiOverFsDec;
    const cw = Math.cos(omega);
    const sw = Math.sin(omega);

    let ar = 1.0;
    let ai = 0.0;
    let ck = cw;
    let sk = sw;

    for (let k = 1; k <= p; k++) {
      const ak = a[k];
      ar += ak * ck;
      ai -= ak * sk;
      const nck = ck * cw - sk * sw;
      sk = sk * cw + ck * sw;
      ck = nck;
    }

    const magASq = ar * ar + ai * ai;
    const envPre = 10.0 * Math.log10(Math.max(1e-24, gainSq / Math.max(1e-18, magASq))) + baseScaleDb;
    _envPreScratch[i] = envPre;

    // De-énfasis analítico exacto respecto a la tasa donde se aplicó el pre-énfasis
    const preMagSq = Math.max(1e-12, onePlusAlphaSq - twoAlpha * Math.cos(freq * twoPiOverFs));
    _envDeemphScratch[i] = envPre - 10.0 * Math.log10(preMagSq);
  }

  // Alineación de nivel en dBFS respecto al espectro FFT si está disponible
  const fftMagDb = options.fftMagDb || null;
  if (fftMagDb && fftMagDb.length > 2) {
    const fftSize = options.fftSize || (fftMagDb.length - 1) * 2;
    alignEnvelopeToFftDb(_envDeemphScratch, fftMagDb, fs, fftSize, envelopeDb);
  } else {
    for (let i = 0; i < ENV_N; i++) {
      const v = _envDeemphScratch[i];
      envelopeDb[i] = v < DB_FLOOR ? DB_FLOOR : v;
    }
  }

  // 6. Raíces Durand-Kerner y extracción de F1, F2, F3 (BW < 500 Hz)
  const roots = findLPCRoots(a, 40, 1e-6);
  const allConverged = roots.length > 0 && roots.every((rt) => rt.converged);

  const rootCandidates = [];
  const fsDecOver2Pi = fsDec / TWO_PI;
  const negFsDecOverPi = -fsDec / Math.PI;
  const maxBw = FORMANT_CONFIG.MAX_BANDWIDTH_HZ;

  for (let i = 0; i < roots.length; i++) {
    const rt = roots[i];
    if (rt.im <= 1e-7 || rt.r <= 0.25 || rt.r >= 0.99995) continue;
    const freq = rt.angle * fsDecOver2Pi;
    const bw = negFsDecOverPi * Math.log(rt.r);
    if (freq >= 150 && freq <= 4000 && bw > 0 && bw < maxBw) {
      rootCandidates.push({ freq, bw });
    }
  }
  rootCandidates.sort((u, v) => u.freq - v.freq);

  let result = assignFormants(rootCandidates, _envPreScratch);

  // 7. Fallback por picos de envolvente sin de-énfasis si alguna raíz no converge o faltan formantes
  if (!allConverged || result.f1 === null || result.f2 === null || result.f3 === null) {
    const peakCandidates = extractEnvelopePeakCandidates(_envPreScratch);
    if (result.f1 === null || result.f2 === null) {
      const merged = rootCandidates.concat(peakCandidates).sort((u, v) => u.freq - v.freq);
      const fallback = assignFormants(peakCandidates.length >= 2 ? peakCandidates : merged, _envPreScratch);
      if (fallback.f1 !== null && fallback.f2 !== null) {
        result = fallback;
      }
    } else if (result.f3 === null) {
      const [f3Min, f3Max] = FORMANT_CONFIG.F3_RANGE;
      const minF3 = Math.max(f3Min, result.f2 + FORMANT_CONFIG.MIN_F3_F2_GAP);
      let bestP3 = null;
      let bestP3Score = -Infinity;
      for (let i = 0; i < peakCandidates.length; i++) {
        const pc = peakCandidates[i];
        if (pc.freq >= minF3 && pc.freq <= f3Max) {
          const sc = getEnvelopeProminence(_envPreScratch, pc.freq) - 0.015 * pc.bw;
          if (sc > bestP3Score) {
            bestP3Score = sc;
            bestP3 = pc;
          }
        }
      }
      if (bestP3) {
        result.f3 = bestP3.freq;
        result.bw3 = bestP3.bw;
      }
    }
  }

  const valid = result.f1 !== null && result.f2 !== null;

  return {
    f1: result.f1,
    f2: result.f2,
    f3: result.f3,
    bw1: result.bw1,
    bw2: result.bw2,
    bw3: result.bw3,
    envelopeDb,
    valid
  };
}

/**
 * Suavizador temporal de formantes: filtro de mediana de 5 muestras + EMA (lambda = 0.28).
 * Se reinicia automáticamente ante pausas o frames inválidos.
 */
export function createFormantSmoother(options = {}) {
  const winLen = Math.min(8, Math.max(1, options.medianWindow ?? FORMANT_CONFIG.MEDIAN_WINDOW));
  const lambda = options.emaLambda ?? FORMANT_CONFIG.EMA_LAMBDA;

  const b1 = new Float64Array(winLen);
  const b2 = new Float64Array(winLen);
  const b3 = new Float64Array(winLen);
  let c1 = 0, i1 = 0;
  let c2 = 0, i2 = 0;
  let c3 = 0, i3 = 0;
  let ema1 = null;
  let ema2 = null;
  let ema3 = null;

  function reset() {
    c1 = 0; i1 = 0;
    c2 = 0; i2 = 0;
    c3 = 0; i3 = 0;
    ema1 = null;
    ema2 = null;
    ema3 = null;
  }

  function update(sample) {
    if (!sample || !sample.valid || !Number.isFinite(sample.f1) || !Number.isFinite(sample.f2)) {
      reset();
      return { f1: null, f2: null, f3: null, valid: false };
    }

    b1[i1] = sample.f1;
    i1 = (i1 + 1) % winLen;
    if (c1 < winLen) c1++;
    const med1 = medianOf(b1, c1);
    ema1 = ema1 === null ? med1 : ema1 + lambda * (med1 - ema1);

    b2[i2] = sample.f2;
    i2 = (i2 + 1) % winLen;
    if (c2 < winLen) c2++;
    const med2 = medianOf(b2, c2);
    ema2 = ema2 === null ? med2 : ema2 + lambda * (med2 - ema2);

    if (Number.isFinite(sample.f3)) {
      b3[i3] = sample.f3;
      i3 = (i3 + 1) % winLen;
      if (c3 < winLen) c3++;
      const med3 = medianOf(b3, c3);
      ema3 = ema3 === null ? med3 : ema3 + lambda * (med3 - ema3);
    }

    return {
      f1: ema1,
      f2: ema2,
      f3: ema3,
      valid: true
    };
  }

  return { update, reset };
}

/**
 * Clasifica la vocal más cercana en el plano F1–F2 normalizado y calcula
 * la distancia normalizada al schwa (/ə/: F1=500, F2=1500, escalas 100/300 Hz).
 */
export function classifyVowel(f1, f2) {
  if (!Number.isFinite(f1) || !Number.isFinite(f2)) {
    return { vowel: null, schwaDistNorm: null };
  }

  const { scaleF1, scaleF2, f1: sF1, f2: sF2 } = FORMANT_CONFIG.SCHWA_REF;
  const schwaDistNorm = Math.hypot((f1 - sF1) / scaleF1, (f2 - sF2) / scaleF2);

  let bestVowel = FORMANT_CONFIG.VOWEL_REFS[0].sym;
  let bestDist = Infinity;

  for (let i = 0; i < FORMANT_CONFIG.VOWEL_REFS.length; i++) {
    const ref = FORMANT_CONFIG.VOWEL_REFS[i];
    const dist = Math.hypot((f1 - ref.f1) / scaleF1, (f2 - ref.f2) / scaleF2);
    if (dist < bestDist) {
      bestDist = dist;
      bestVowel = ref.sym;
    }
  }

  return { vowel: bestVowel, schwaDistNorm };
}

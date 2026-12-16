/**
 * Estimación de F0 (YIN acelerado vía FFT/IFFT), decisión V/UV estricta,
 * rastreador de pitch con histéresis de octava + mediana de 3 frames y
 * extracción calibrada de armónicos H1–H7.
 * Plan Maestro v1.4 — Agente 3 (Procesamiento DSP).
 */

import { PITCH_CONFIG, SPECTRAL_CONFIG } from '../config/constants.js';
import { createFFTPlan, fft, ifft, parabolicPeak, sinc } from './fft.js';

const DB_FLOOR = -120.0;
const RMS_FLOOR = 1e-6;
const MIN_VOICED_CLARITY = 0.80;

function nextPow2(n) {
  let p = 2;
  while (p < n) p <<= 1;
  return p;
}

function median3(a, b, c) {
  if (a > b) {
    if (b > c) return b;
    return a > c ? c : a;
  }
  if (a > c) return a;
  return b > c ? c : b;
}

/**
 * Crea un estimador YIN acelerado reutilizable (zero-allocation en estado estacionario).
 * Calcula d(tau) = E_0 + E_tau - 2*r(tau) usando 1 FFT + 1 IFFT (empaquetado real)
 * y sumas prefijas O(N) para energías acumuladas.
 */
export function createPitchEstimator(fs, fftPlanYIN = null) {
  let plan = fftPlanYIN || null;
  let re = null;
  let im = null;
  let pRe = null;
  let pIm = null;
  let centered = null;
  let prefix = null;
  let cmndf = null;
  let allocFrameLen = 0;
  let allocFftN = 0;
  let allocTauLen = 0;

  function ensureBuffers(frameLen, fftN, tauLen) {
    if (!plan || plan.N < fftN) {
      plan = createFFTPlan(fftN);
    }
    const actualFftN = plan.N;
    if (actualFftN !== allocFftN) {
      re = new Float64Array(actualFftN);
      im = new Float64Array(actualFftN);
      pRe = new Float64Array(actualFftN);
      pIm = new Float64Array(actualFftN);
      allocFftN = actualFftN;
    }
    if (frameLen > allocFrameLen) {
      centered = new Float64Array(frameLen);
      prefix = new Float64Array(frameLen + 1);
      allocFrameLen = frameLen;
    }
    if (tauLen > allocTauLen) {
      cmndf = new Float64Array(tauLen);
      allocTauLen = tauLen;
    }
  }

  function estimate(frame, options = {}) {
    const N = frame ? frame.length : 0;
    if (N < 16 || !Number.isFinite(fs) || fs <= 0) {
      return { f0: null, voiced: false, clarity: 0, rmsDb: DB_FLOOR, zcr: 0 };
    }

    const f0Min = options.f0Min ?? PITCH_CONFIG.F0_MIN;
    const f0Max = options.f0Max ?? PITCH_CONFIG.F0_MAX;
    const threshold = options.threshold ?? PITCH_CONFIG.YIN_THRESHOLD;
    const fallbackThreshold = options.fallbackThreshold ?? PITCH_CONFIG.YIN_FALLBACK_THRESHOLD;
    const noiseFloorDb = options.noiseFloorDb ?? -90.0;
    const minRmsDb = Math.max(
      options.minRmsDb ?? PITCH_CONFIG.MIN_RMS_VOICED_DB,
      noiseFloorDb + (options.snrMarginDb ?? PITCH_CONFIG.SNR_VOICED_MARGIN_DB)
    );
    const maxZcr = options.maxZcr ?? PITCH_CONFIG.MAX_ZCR_VOICED;
    const minClarity = options.minClarity ?? MIN_VOICED_CLARITY;

    // 1. Remover media DC del frame + calcular RMS y ZCR en 2 pasadas O(N)
    let mean = 0.0;
    for (let i = 0; i < N; i++) {
      mean += frame[i];
    }
    mean /= N;

    let tauMin = Math.max(2, Math.floor(fs / f0Max));
    let tauMax = Math.ceil(fs / f0Min);
    const maxPossibleTau = (N >> 1) - 2;
    if (tauMax > maxPossibleTau) {
      tauMax = maxPossibleTau;
    }
    if (tauMax <= tauMin + 1) {
      return { f0: null, voiced: false, clarity: 0, rmsDb: DB_FLOOR, zcr: 0 };
    }

    const maxW = Math.min(N >> 1, N - tauMax - 2);
    const idealW = Math.max(tauMax + 64, Math.round(0.022 * fs));
    const W = Math.min(maxW, idealW);
    const corrLen = W + tauMax + 2; // Incluye tauMax + 1 para interpolación parabólica
    const neededFftN = nextPow2(corrLen);
    ensureBuffers(N, neededFftN, tauMax + 3);

    let sumSq = 0.0;
    let crossings = 0;
    let prev = frame[0] - mean;
    centered[0] = prev;
    sumSq += prev * prev;

    for (let i = 1; i < N; i++) {
      const v = frame[i] - mean;
      centered[i] = v;
      sumSq += v * v;
      if ((prev >= 0 && v < 0) || (prev < 0 && v >= 0)) {
        crossings++;
      }
      prev = v;
    }

    const rms = Math.sqrt(sumSq / N);
    const rmsDb = rms <= RMS_FLOOR ? DB_FLOOR : 20.0 * Math.log10(rms);
    const zcr = crossings / (N - 1);

    // Compuerta rápida de silencio / energía insuficiente
    if (rms <= RMS_FLOOR || rmsDb <= minRmsDb) {
      return { f0: null, voiced: false, clarity: 0, rmsDb, zcr };
    }

    // Centrar la ventana de integración YIN dentro del frame para alineación temporal 0 ms
    const winStart = N > corrLen ? (N - corrLen) >> 1 : 0;
    const bLen = Math.min(N - winStart, corrLen);
    prefix[0] = 0.0;
    for (let i = 0; i < bLen; i++) {
      const v = centered[winStart + i];
      prefix[i + 1] = prefix[i] + v * v;
    }

    // 2. Correlación cruzada lineal r(tau) = sum_{j=0}^{W-1} x[j] * x[j + tau]
    // Empaquetando a[n] en re y b[n] en im para resolver con 1 FFT + 1 IFFT.
    const fftN = plan.N;
    const halfFft = fftN >> 1;

    for (let i = 0; i < W; i++) {
      const v = centered[winStart + i];
      re[i] = v;
      im[i] = v;
    }
    for (let i = W; i < bLen; i++) {
      re[i] = 0.0;
      im[i] = centered[winStart + i];
    }
    for (let i = bLen; i < fftN; i++) {
      re[i] = 0.0;
      im[i] = 0.0;
    }

    fft(plan, re, im);

    // Desempaquetar A[k] y B[k], formar P[k] = conj(A[k]) * B[k]
    pRe[0] = re[0] * im[0];
    pIm[0] = 0.0;
    pRe[halfFft] = re[halfFft] * im[halfFft];
    pIm[halfFft] = 0.0;

    for (let k = 1; k < halfFft; k++) {
      const kConj = fftN - k;
      const rk = re[k];
      const ik = im[k];
      const rkc = re[kConj];
      const ikc = im[kConj];

      const ar = 0.5 * (rk + rkc);
      const ai = 0.5 * (ik - ikc);
      const br = 0.5 * (ik + ikc);
      const bi = 0.5 * (rkc - rk);

      const pr = ar * br + ai * bi;
      const pi = ar * bi - ai * br;
      pRe[k] = pr;
      pIm[k] = pi;
      pRe[kConj] = pr;
      pIm[kConj] = -pi;
    }

    ifft(plan, pRe, pIm);

    // 3. Función de diferencia acumulada normalizada CMNDF d'(tau)
    const e0 = prefix[W];
    cmndf[0] = 1.0;
    let runningSum = 0.0;
    const maxEvalTau = tauMax + 1;

    for (let tau = 1; tau <= maxEvalTau; tau++) {
      const eTau = prefix[tau + W] - prefix[tau];
      let d = e0 + eTau - 2.0 * pRe[tau];
      if (d < 0.0) d = 0.0;
      runningSum += d;
      cmndf[tau] = runningSum > 1e-18 ? (d * tau) / runningSum : 1.0;
    }

    // 4. Búsqueda del primer mínimo bajo umbral 0.15 (respaldo 0.20)
    let bestTau = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmndf[tau] < threshold) {
        while (tau + 1 <= tauMax && cmndf[tau + 1] < cmndf[tau]) {
          tau++;
        }
        bestTau = tau;
        break;
      }
    }

    if (bestTau === -1 && fallbackThreshold > threshold) {
      for (let tau = tauMin; tau <= tauMax; tau++) {
        if (cmndf[tau] < fallbackThreshold) {
          while (tau + 1 <= tauMax && cmndf[tau + 1] < cmndf[tau]) {
            tau++;
          }
          bestTau = tau;
          break;
        }
      }
    }

    if (bestTau === -1) {
      // No alcanzó el umbral: reportar claridad del mínimo global y marcar sordo
      let minVal = 1.0;
      for (let tau = tauMin; tau <= tauMax; tau++) {
        if (cmndf[tau] < minVal) minVal = cmndf[tau];
      }
      const clarity = Math.max(0.0, Math.min(1.0, 1.0 - minVal));
      return { f0: null, voiced: false, clarity, rmsDb, zcr };
    }

    // 5. Interpolación parabólica del mínimo d'(tau*)
    const { delta, value } = parabolicPeak(cmndf, bestTau);
    const refinedTau = bestTau + delta;
    const minCmndf = Math.max(0.0, Math.min(1.0, value));
    const clarity = 1.0 - minCmndf;
    const f0Candidate = refinedTau > 0 ? fs / refinedTau : null;

    // 6. Compuerta estricta V/UV
    const voiced =
      f0Candidate !== null &&
      Number.isFinite(f0Candidate) &&
      f0Candidate >= f0Min &&
      f0Candidate <= f0Max &&
      rmsDb > minRmsDb &&
      clarity >= minClarity &&
      zcr <= maxZcr;

    return {
      f0: voiced ? f0Candidate : null,
      voiced,
      clarity,
      rmsDb,
      zcr
    };
  }

  return {
    fs,
    get fftPlan() {
      return plan;
    },
    estimate
  };
}

const estimatorCache = new Map();

/**
 * Estimación puntual de F0 por YIN acelerado sobre un frame.
 */
export function estimatePitchYIN(frame, fs, options = {}) {
  if (options.estimator) {
    return options.estimator.estimate(frame, options);
  }
  const key = Math.round(fs);
  let est = estimatorCache.get(key);
  if (!est) {
    est = createPitchEstimator(fs, options.fftPlan || null);
    if (estimatorCache.size > 12) estimatorCache.clear();
    estimatorCache.set(key, est);
  }
  return est.estimate(frame, options);
}

/**
 * Extrae armónicos H1..H_{maxK} sobre el espectro en dBFS sin recorte.
 * Búsqueda controlada alrededor de k*f0 + interpolación parabólica (con compensación
 * exacta del lóbulo principal Hann cuando corresponde).
 */
export function extractHarmonics(magDb, fs, fftSize, f0, voiced, maxK = SPECTRAL_CONFIG.MAX_HARMONICS) {
  const freqs = new Float32Array(maxK);
  const dbs = new Float32Array(maxK);
  const harmonics = new Array(maxK);

  if (!voiced || !Number.isFinite(f0) || f0 <= 0 || !magDb || !magDb.length || !fs || !fftSize) {
    dbs.fill(DB_FLOOR);
    for (let i = 0; i < maxK; i++) {
      harmonics[i] = {
        k: i + 1,
        freq: null,
        db: null,
        valid: false,
        inPlotRange: false,
        outOfBand: false
      };
    }
    return { freqs, dbs, harmonics };
  }

  const df = fs / fftSize;
  const maxBin = magDb.length - 1;
  const nyq = fs * 0.5;

  for (let i = 0; i < maxK; i++) {
    const k = i + 1;
    const targetFreq = k * f0;

    if (targetFreq >= nyq - df) {
      freqs[i] = targetFreq;
      dbs[i] = DB_FLOOR;
      harmonics[i] = {
        k,
        freq: targetFreq,
        db: null,
        valid: false,
        inPlotRange: false,
        outOfBand: true
      };
      continue;
    }

    const tol = Math.min(0.35 * f0, Math.max(2.0 * df, 0.04 * k * f0));
    const bLo = Math.max(1, Math.floor((targetFreq - tol) / df));
    const bHi = Math.min(maxBin - 1, Math.ceil((targetFreq + tol) / df));

    let peakBin = bLo;
    let peakVal = magDb[bLo];
    for (let b = bLo + 1; b <= bHi; b++) {
      const v = magDb[b];
      if (v > peakVal) {
        peakVal = v;
        peakBin = b;
      }
    }

    let delta = 0.0;
    let peakDb = peakVal;

    if (peakBin > 0 && peakBin < maxBin) {
      const y0 = magDb[peakBin - 1];
      const y1 = magDb[peakBin];
      const y2 = magDb[peakBin + 1];
      const isLocalMax = y1 >= y0 && y1 >= y2;
      const interp = parabolicPeak(magDb, peakBin);
      if (isLocalMax) {
        delta = interp.delta;
        const denom = y0 - 2.0 * y1 + y2;
        // Compensación exacta de ganancia del lóbulo principal de Hann para QIFFT
        // (corrige el sesgo de +0.32 dB de la parábola dB en offset de 0.5 bin)
        if (denom < -8.0 && denom > -20.0 && Math.abs(delta) > 1e-6) {
          const wHann = sinc(delta) / (1.0 - delta * delta);
          peakDb = wHann > 1e-6 ? y1 - 20.0 * Math.log10(wHann) : interp.value;
        } else {
          peakDb = interp.value;
        }
      }
    }

    const peakFreq = (peakBin + delta) * df;
    const outOfBand = peakFreq > SPECTRAL_CONFIG.F_MAX;
    const inPlotRange = peakFreq >= SPECTRAL_CONFIG.F_MIN && !outOfBand;

    freqs[i] = peakFreq;
    dbs[i] = peakDb;
    harmonics[i] = {
      k,
      freq: peakFreq,
      db: peakDb,
      valid: true,
      inPlotRange,
      outOfBand
    };
  }

  return { freqs, dbs, harmonics };
}

/**
 * Rastreador temporal de F0 con histéresis de octava y filtro de mediana de 3 frames.
 */
export function createPitchTracker(fs) {
  const buf = new Float64Array(PITCH_CONFIG.MEDIAN_FILTER_LEN);
  let bufCount = 0;
  let bufIdx = 0;
  let lastAcceptedF0 = null;
  let unvoicedRun = 0;
  let pendingOctaveCount = 0;

  function reset() {
    bufCount = 0;
    bufIdx = 0;
    lastAcceptedF0 = null;
    unvoicedRun = 0;
    pendingOctaveCount = 0;
  }

  function update(estimateOrF0, voicedArg, clarityArg) {
    const isObj = estimateOrF0 !== null && typeof estimateOrF0 === 'object';
    const rawF0 = isObj ? estimateOrF0.f0 : estimateOrF0;
    const voiced = isObj ? Boolean(estimateOrF0.voiced) : Boolean(voicedArg);
    const clarity = isObj ? estimateOrF0.clarity : (clarityArg ?? 0);

    if (!voiced || !Number.isFinite(rawF0) || rawF0 <= 0) {
      unvoicedRun++;
      bufCount = 0;
      bufIdx = 0;
      pendingOctaveCount = 0;
      if (unvoicedRun >= 2) {
        lastAcceptedF0 = null;
      }
      if (isObj) {
        return { ...estimateOrF0, f0: null, voiced: false };
      }
      return { f0: null, voiced: false, clarity };
    }

    unvoicedRun = 0;
    let f0 = rawF0;

    // Histéresis de octava: suprime saltos aislados de 1 frame cercanos a 2x o 0.5x
    if (lastAcceptedF0 !== null) {
      const ratio = f0 / lastAcceptedF0;
      const isOctaveUp = ratio >= 1.80 && ratio <= 2.22;
      const isOctaveDown = ratio >= 0.45 && ratio <= 0.56;
      if (isOctaveUp || isOctaveDown) {
        pendingOctaveCount++;
        if (pendingOctaveCount < 2) {
          // Mantener octava previa si la proyección cae en rango fisiológico
          const folded = isOctaveUp ? f0 * 0.5 : f0 * 2.0;
          f0 =
            folded >= PITCH_CONFIG.F0_MIN && folded <= PITCH_CONFIG.F0_MAX
              ? folded
              : lastAcceptedF0;
        } else {
          pendingOctaveCount = 0;
        }
      } else {
        pendingOctaveCount = 0;
      }
    }

    // Filtro de mediana de 3 frames
    buf[bufIdx] = f0;
    bufIdx = (bufIdx + 1) % 3;
    if (bufCount < 3) bufCount++;

    let smoothedF0;
    if (bufCount === 1) {
      smoothedF0 = buf[0];
    } else if (bufCount === 2) {
      smoothedF0 = 0.5 * (buf[0] + buf[1]);
    } else {
      smoothedF0 = median3(buf[0], buf[1], buf[2]);
    }

    lastAcceptedF0 = smoothedF0;

    if (isObj) {
      return { ...estimateOrF0, f0: smoothedF0, voiced: true };
    }
    return { f0: smoothedF0, voiced: true, clarity };
  }

  return {
    fs,
    update,
    reset
  };
}

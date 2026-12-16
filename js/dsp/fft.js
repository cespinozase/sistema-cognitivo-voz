/**
 * Núcleo matemático FFT/IFFT Radix-2 DIT in-place, ventanas espectrales,
 * espectro calibrado a dBFS, interpolación parabólica y diseño FIR Kaiser.
 * Plan Maestro v1.4 — Agente 3 (Procesamiento DSP).
 * Cero dependencias externas, ES Modules puro, zero-allocation en caliente.
 */

const TWO_PI = 2 * Math.PI;
const DB_FLOOR = -120.0;
const AMP_FLOOR = 1e-6; // 20 * log10(1e-6) = -120 dBFS

const windowSumCache = new WeakMap();

function getWindowSum(win, N) {
  if (!win) return N;
  let sum = windowSumCache.get(win);
  if (sum === undefined) {
    sum = 0;
    const len = Math.min(N, win.length);
    for (let i = 0; i < len; i++) sum += win[i];
    windowSumCache.set(win, sum);
  }
  return sum;
}

/**
 * Crea un plan reutilizable para FFT/IFFT Radix-2 de tamaño N (potencia de 2).
 * Incluye tablas de bit-reversal, twiddles en Float64 y buffers scratch.
 */
export function createFFTPlan(N) {
  if (!Number.isInteger(N) || N < 2 || (N & (N - 1)) !== 0) {
    throw new RangeError(`FFT size N must be a power of 2 >= 2, got ${N}`);
  }
  const log2N = Math.round(Math.log2(N));
  const halfN = N >> 1;
  const bitRev = new Uint32Array(N);

  for (let i = 0; i < N; i++) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < log2N; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const cosTable = new Float64Array(halfN);
  const sinTable = new Float64Array(halfN);
  const angleStep = TWO_PI / N;
  for (let k = 0; k < halfN; k++) {
    const angle = angleStep * k;
    cosTable[k] = Math.cos(angle);
    sinTable[k] = Math.sin(angle);
  }

  return {
    N,
    size: N,
    halfN,
    log2N,
    bitRev,
    cosTable,
    sinTable,
    scratchRe: new Float64Array(N),
    scratchIm: new Float64Array(N)
  };
}

function transformInPlace(plan, re, im, inverse) {
  const { N, bitRev, cosTable, sinTable } = plan;

  for (let i = 0; i < N; i++) {
    const j = bitRev[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  const sign = inverse ? 1 : -1;

  // Etapa len = 2 sin multiplicaciones (twiddle = 1 + 0j)
  for (let i = 0; i < N; i += 2) {
    const u = i;
    const v = i + 1;
    const tr = re[v];
    const ti = im[v];
    re[v] = re[u] - tr;
    im[v] = im[u] - ti;
    re[u] += tr;
    im[u] += ti;
  }

  for (let len = 4; len <= N; len <<= 1) {
    const half = len >> 1;
    const step = N / len;
    for (let i = 0; i < N; i += len) {
      let idx = 0;
      for (let k = 0; k < half; k++) {
        const wr = cosTable[idx];
        const wi = sign * sinTable[idx];
        idx += step;

        const u = i + k;
        const v = u + half;
        const rv = re[v];
        const iv = im[v];
        const tr = wr * rv - wi * iv;
        const ti = wr * iv + wi * rv;

        re[v] = re[u] - tr;
        im[v] = im[u] - ti;
        re[u] += tr;
        im[u] += ti;
      }
    }
  }

  if (inverse) {
    const invN = 1 / N;
    for (let i = 0; i < N; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * FFT directa Radix-2 DIT in-place: X[k] = sum_n x[n] * exp(-j 2pi kn / N).
 */
export function fft(plan, re, im) {
  transformInPlace(plan, re, im, false);
}

/**
 * IFFT Radix-2 DIT in-place: x[n] = (1/N) * sum_k X[k] * exp(+j 2pi kn / N).
 */
export function ifft(plan, re, im) {
  transformInPlace(plan, re, im, true);
}

/**
 * Crea una ventana 'hann' (periódica, CG exacta = 0.5) o 'hamming' (simétrica).
 */
export function createWindow(type, N) {
  if (!Number.isInteger(N) || N < 1) {
    throw new RangeError(`Window length N must be an integer >= 1, got ${N}`);
  }
  const win = new Float32Array(N);
  if (N === 1) {
    win[0] = 1.0;
    windowSumCache.set(win, 1.0);
    return win;
  }

  const kind = String(type || 'hann').toLowerCase();
  let sum = 0;
  if (kind === 'hamming') {
    const denom = N - 1;
    for (let n = 0; n < N; n++) {
      const v = 0.54 - 0.46 * Math.cos((TWO_PI * n) / denom);
      win[n] = v;
      sum += v;
    }
  } else if (kind === 'hann') {
    for (let n = 0; n < N; n++) {
      const v = 0.5 * (1.0 - Math.cos((TWO_PI * n) / N));
      win[n] = v;
      sum += v;
    }
  } else {
    throw new RangeError(`Unsupported window type: ${type}`);
  }

  windowSumCache.set(win, sum);
  return win;
}

/**
 * Calcula el espectro unilateral de magnitud en dBFS calibrado con ganancia
 * coherente CG = sum(w) / N (seno pico 1.0 -> 0.0 dBFS, pico 0.50119 -> -6.00 dBFS).
 * Sin recorte superior; piso numérico en -120 dBFS. Zero-allocation si se pasa outMagDb.
 */
export function computeSpectrumDb(samples, offset, plan, window, outMagDb) {
  const N = plan.N;
  const halfN = plan.halfN;
  const numBins = halfN + 1;
  const out = outMagDb || new Float32Array(numBins);

  const re = plan.scratchRe;
  const im = plan.scratchIm;
  const srcLen = samples ? samples.length : 0;
  const start = offset | 0;

  if (window) {
    for (let i = 0; i < N; i++) {
      const idx = start + i;
      re[i] = idx >= 0 && idx < srcLen ? samples[idx] * window[i] : 0.0;
      im[i] = 0.0;
    }
  } else {
    for (let i = 0; i < N; i++) {
      const idx = start + i;
      re[i] = idx >= 0 && idx < srcLen ? samples[idx] : 0.0;
      im[i] = 0.0;
    }
  }

  fft(plan, re, im);

  const sumW = getWindowSum(window, N);
  const cg = sumW > 0 ? sumW / N : 1.0;
  const scaleDC = 1.0 / (N * cg);
  const scaleAC = 2.0 * scaleDC;
  const limit = Math.min(out.length, numBins);

  for (let k = 0; k < limit; k++) {
    const scale = k === 0 || k === halfN ? scaleDC : scaleAC;
    const mag = Math.hypot(re[k], im[k]) * scale;
    out[k] = mag <= AMP_FLOOR ? DB_FLOOR : 20.0 * Math.log10(mag);
  }

  return out;
}

/**
 * Interpolación parabólica de 3 puntos alrededor de idx.
 * Válida tanto para máximos locales (espectro dB) como mínimos locales (YIN CMNDF).
 * Retorna { delta, value } con delta acotado a [-0.5, 0.5].
 */
export function parabolicPeak(arr, idx) {
  if (!arr || idx <= 0 || idx >= arr.length - 1) {
    const v = arr && idx >= 0 && idx < arr.length ? arr[idx] : 0;
    return { delta: 0, value: v };
  }
  const y0 = arr[idx - 1];
  const y1 = arr[idx];
  const y2 = arr[idx + 1];
  const denom = y0 - 2.0 * y1 + y2;

  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) {
    return { delta: 0, value: y1 };
  }

  let delta = (0.5 * (y0 - y2)) / denom;
  if (!Number.isFinite(delta)) {
    return { delta: 0, value: y1 };
  }
  if (delta < -0.5) delta = -0.5;
  else if (delta > 0.5) delta = 0.5;

  const value = y1 + 0.5 * (y2 - y0) * delta + 0.5 * denom * delta * delta;
  return { delta, value };
}

/**
 * Función sinc normalizada: sin(pi * x) / (pi * x), 1 si |x| < 1e-12.
 */
export function sinc(x) {
  if (Math.abs(x) < 1e-12) return 1.0;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

/**
 * Función de Bessel modificada de primera especie y orden 0: I0(x), serie k = 1..25.
 */
export function besselI0(x) {
  const halfX = 0.5 * x;
  let sum = 1.0;
  let term = 1.0;
  for (let k = 1; k <= 25; k++) {
    const ratio = halfX / k;
    term *= ratio * ratio;
    sum += term;
  }
  return sum;
}

/**
 * Diseña un filtro pasa-bajos FIR con ventana Kaiser (Plan Maestro v1.4, Sección 4.3).
 * Procedimiento exacto: r = 2n/(L-1) - 1, I0(k=1..25), sinc, normalización DC sum(h) = 1.
 */
export function designKaiserFIR(L, fc, fs, beta) {
  if (!Number.isInteger(L) || L < 1) {
    throw new RangeError(`Kaiser FIR length L must be an integer >= 1, got ${L}`);
  }
  if (L === 1) {
    const h1 = new Float64Array(1);
    h1[0] = 1.0;
    return h1;
  }
  const h = new Float64Array(L);
  const mid = (L - 1) * 0.5;
  const fcn = fc / fs;
  const twoFcn = 2.0 * fcn;
  const invI0Beta = 1.0 / besselI0(beta);
  const invLm1 = 1.0 / (L - 1);

  let sum = 0.0;
  for (let n = 0; n < L; n++) {
    const r = 2.0 * n * invLm1 - 1.0;
    const rad = Math.max(0.0, 1.0 - r * r);
    const w = besselI0(beta * Math.sqrt(rad)) * invI0Beta;
    const val = twoFcn * sinc(twoFcn * (n - mid)) * w;
    h[n] = val;
    sum += val;
  }

  if (Math.abs(sum) > 1e-18) {
    const invSum = 1.0 / sum;
    for (let n = 0; n < L; n++) {
      h[n] *= invSum;
    }
  }

  return h;
}

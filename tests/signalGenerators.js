/**
 * Generadores deterministas de señales acústicas sintéticas y utilidades matemáticas
 * para la validación automatizada del motor DSP (Fase 2A / 2B / 4A).
 *
 * Plan Maestro v1.4 — Sección 4.7 — Agente 7 (Control de Calidad).
 * Cero dependencias externas, 100 % determinista (PRNG Mulberry32 con semilla fija,
 * cero usos de Math.random()).
 */

const TWO_PI = 2 * Math.PI;

/**
 * Presets formánticos de referencia para vocales sintéticas /a/, /i/, /u/.
 * Plan Maestro v1.4 (F1, F2, F3 en Hz y anchos de banda estándar [80, 100, 140] Hz).
 */
export const VOWEL_PRESETS = Object.freeze({
  a: Object.freeze({
    symbol: 'a',
    formants: Object.freeze([750, 1200, 2600]),
    bandwidths: Object.freeze([80, 100, 140])
  }),
  i: Object.freeze({
    symbol: 'i',
    formants: Object.freeze([280, 2250, 3000]),
    bandwidths: Object.freeze([80, 100, 140])
  }),
  u: Object.freeze({
    symbol: 'u',
    formants: Object.freeze([310, 720, 2400]),
    bandwidths: Object.freeze([80, 100, 140])
  })
});

/**
 * PRNG determinista Mulberry32 (periodo 2^32).
 * Retorna una función `next()` que produce números pseudoaleatorios en [0, 1).
 * @param {number} [seed=1]
 * @returns {() => number}
 */
export function createSeededRng(seed = 1) {
  let state = (seed >>> 0) || 1;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generador determinista de muestras normales estándar N(0, 1) vía Box-Muller.
 * @param {() => number} rng
 * @returns {() => number}
 */
function createGaussianRng(rng) {
  let hasSpare = false;
  let spare = 0.0;
  return function nextGaussian() {
    if (hasSpare) {
      hasSpare = false;
      return spare;
    }
    let u1 = rng();
    while (u1 <= 1e-12) u1 = rng();
    const u2 = rng();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    const angle = TWO_PI * u2;
    spare = mag * Math.sin(angle);
    hasSpare = true;
    return mag * Math.cos(angle);
  };
}

/**
 * Genera una onda sinusoidal pura con amplitud pico y offset DC configurables.
 * Por defecto `peakAmp = 0.50119` equivale a `-6.00 dBFS` (20*log10(0.501187) = -6.00).
 * @param {number} freqHz
 * @param {number} sampleRate
 * @param {number} durationSec
 * @param {number} [peakAmp=0.50119]
 * @param {number} [dcOffset=0]
 * @returns {Float32Array}
 */
export function generateSine(freqHz, sampleRate, durationSec, peakAmp = 0.50119, dcOffset = 0) {
  const numSamples = Math.max(0, Math.round(sampleRate * durationSec));
  const out = new Float32Array(numSamples);
  const w = (TWO_PI * freqHz) / sampleRate;
  for (let n = 0; n < numSamples; n++) {
    out[n] = peakAmp * Math.sin(w * n) + dcOffset;
  }
  return out;
}

/**
 * Genera silencio digital exacto (todos ceros).
 * @param {number} sampleRate
 * @param {number} durationSec
 * @returns {Float32Array}
 */
export function generateSilence(sampleRate, durationSec) {
  const numSamples = Math.max(0, Math.round(sampleRate * durationSec));
  return new Float32Array(numSamples);
}

/**
 * Genera ruido blanco gaussiano de media cero calibrado a un nivel RMS exacto en dBFS.
 * @param {number} sampleRate
 * @param {number} durationSec
 * @param {number} [rmsDb=-12]
 * @param {number} [seed=42]
 * @returns {Float32Array}
 */
export function generateWhiteNoise(sampleRate, durationSec, rmsDb = -12, seed = 42) {
  const numSamples = Math.max(0, Math.round(sampleRate * durationSec));
  const out = new Float32Array(numSamples);
  if (numSamples === 0) return out;

  const rng = createSeededRng(seed);
  const gauss = createGaussianRng(rng);
  const buf = new Float64Array(numSamples);

  let mean = 0.0;
  for (let n = 0; n < numSamples; n++) {
    const v = gauss();
    buf[n] = v;
    mean += v;
  }
  mean /= numSamples;

  let sumSq = 0.0;
  for (let n = 0; n < numSamples; n++) {
    const v = buf[n] - mean;
    buf[n] = v;
    sumSq += v * v;
  }

  const currentRms = Math.sqrt(sumSq / numSamples);
  const targetRms = Math.pow(10, rmsDb / 20.0);
  const scale = currentRms > 1e-18 ? targetRms / currentRms : 0.0;

  for (let n = 0; n < numSamples; n++) {
    out[n] = buf[n] * scale;
  }
  return out;
}

/**
 * Genera una señal sinusoidal con sobremodulación (hard clipping en [-1.0, +1.0]).
 * @param {number} freqHz
 * @param {number} sampleRate
 * @param {number} durationSec
 * @param {number} [overdriveDb=6]
 * @returns {Float32Array}
 */
export function generateClippedSine(freqHz, sampleRate, durationSec, overdriveDb = 6) {
  const numSamples = Math.max(0, Math.round(sampleRate * durationSec));
  const out = new Float32Array(numSamples);
  const gain = Math.pow(10, overdriveDb / 20.0);
  const w = (TWO_PI * freqHz) / sampleRate;
  for (let n = 0; n < numSamples; n++) {
    const v = gain * Math.sin(w * n);
    out[n] = v > 1.0 ? 1.0 : v < -1.0 ? -1.0 : v;
  }
  return out;
}

/**
 * Aplica un resonador all-pole de segundo orden (modelo Klatt) in-place sobre un Float64Array.
 * H(z) = b0 / (1 + a1*z^-1 + a2*z^-2), con b0 = 1 + a1 + a2 (ganancia DC = 1).
 */
function applyFormantResonatorInPlace(buf, freqHz, bwHz, sampleRate) {
  const r = Math.exp((-Math.PI * bwHz) / sampleRate);
  const theta = (TWO_PI * freqHz) / sampleRate;
  const a1 = -2.0 * r * Math.cos(theta);
  const a2 = r * r;
  const b0 = 1.0 + a1 + a2;

  let y1 = 0.0;
  let y2 = 0.0;
  for (let n = 0; n < buf.length; n++) {
    const y0 = b0 * buf[n] - a1 * y1 - a2 * y2;
    buf[n] = y0;
    y2 = y1;
    y1 = y0;
  }
}

/**
 * Genera una vocal sintética mediante modelo fuente-filtro:
 * - Fuente glótica armónica con pendiente espectral de -12 dB/oct (amplitud ~ 1 / k^2).
 * - Cascada de resonadores biquad all-pole en F1, F2, F3 con anchos de banda [80, 100, 140] Hz.
 * - Radiación labial (+6 dB/oct, filtro de 1.er orden invariante en frecuencia de esquina)
 *   para reproducir el balance fisiológico glotis (-12 dB/oct) + radiación (+6 dB/oct) = -6 dB/oct,
 *   permitiendo recuperación exacta de F1–F3 tras el pre-énfasis LPC.
 * - Descarte de transitorio inicial (40 ms) y normalización exacta a `peakAmp`.
 *
 * @param {object} params
 * @param {number} [params.f0Hz=120]
 * @param {number[]|string|{formants: number[], bandwidths?: number[]}} [params.formants=VOWEL_PRESETS.a]
 * @param {number[]} [params.bandwidths]
 * @param {number} [params.sampleRate=48000]
 * @param {number} [params.durationSec=1.5]
 * @param {number} [params.peakAmp=0.5]
 * @param {number} [params.maxHarmFreqHz=7500]
 * @param {number} [params.glottalTiltExp=2.0]
 * @returns {Float32Array}
 */
export function generateSyntheticVowel({
  f0Hz = 120,
  formants = VOWEL_PRESETS.a,
  bandwidths = null,
  sampleRate = 48000,
  durationSec = 1.5,
  peakAmp = 0.5,
  maxHarmFreqHz = 7500,
  glottalTiltExp = 2.0
} = {}) {
  let formantList;
  let bwList;

  if (typeof formants === 'string') {
    const preset = VOWEL_PRESETS[formants.toLowerCase()] || VOWEL_PRESETS.a;
    formantList = preset.formants;
    bwList = bandwidths || preset.bandwidths;
  } else if (Array.isArray(formants)) {
    formantList = formants;
    bwList = bandwidths || [80, 100, 140];
  } else if (formants && Array.isArray(formants.formants)) {
    formantList = formants.formants;
    bwList = bandwidths || formants.bandwidths || [80, 100, 140];
  } else {
    formantList = VOWEL_PRESETS.a.formants;
    bwList = bandwidths || VOWEL_PRESETS.a.bandwidths;
  }

  const numSamples = Math.max(0, Math.round(sampleRate * durationSec));
  if (numSamples === 0) return new Float32Array(0);

  // Margen de calentamiento para eliminar transitorios de los resonadores IIR
  const warmupSamples = Math.round(0.05 * sampleRate);
  const totalLen = numSamples + warmupSamples;
  const buf = new Float64Array(totalLen);

  // Fuente glótica armónica con pendiente -12 dB/oct (1 / k^2), limitada bajo Nyquist
  const maxHarmFreq = Math.min(0.45 * sampleRate, maxHarmFreqHz);
  const maxK = Math.max(1, Math.floor(maxHarmFreq / f0Hz));
  const w0 = (TWO_PI * f0Hz) / sampleRate;

  // Fase determinista ligeramente dispersada (tipo Schroeder) para evitar factor de cresta extremo
  const amps = new Float64Array(maxK);
  const phases = new Float64Array(maxK);
  for (let k = 1; k <= maxK; k++) {
    amps[k - 1] = 1.0 / Math.pow(k, glottalTiltExp);
    phases[k - 1] = (Math.PI * k * (k - 1)) / Math.max(2, maxK);
  }

  for (let n = 0; n < totalLen; n++) {
    let acc = 0.0;
    const wn = w0 * n;
    for (let k = 1; k <= maxK; k++) {
      acc += amps[k - 1] * Math.sin(k * wn + phases[k - 1]);
    }
    buf[n] = acc;
  }

  // Cascada de resonadores biquad all-pole (F1, F2, F3)
  for (let i = 0; i < formantList.length; i++) {
    const fk = formantList[i];
    const bwk = bwList[i] ?? 120;
    if (fk > 0 && fk < sampleRate * 0.48) {
      applyFormantResonatorInPlace(buf, fk, bwk, sampleRate);
    }
  }

  // Radiación labial (+6 dB/oct, esquina fija a 80 Hz invariante a Fs)
  const radAlpha = Math.exp((-TWO_PI * 80.0) / sampleRate);
  let prev = 0.0;
  for (let n = 0; n < totalLen; n++) {
    const x = buf[n];
    buf[n] = x - radAlpha * prev;
    prev = x;
  }

  // Remover media DC residual y normalizar pico exacto sobre la porción útil
  let mean = 0.0;
  for (let n = 0; n < numSamples; n++) {
    mean += buf[warmupSamples + n];
  }
  mean /= numSamples;

  let maxAbs = 0.0;
  for (let n = 0; n < numSamples; n++) {
    const v = buf[warmupSamples + n] - mean;
    buf[warmupSamples + n] = v;
    const av = Math.abs(v);
    if (av > maxAbs) maxAbs = av;
  }

  const out = new Float32Array(numSamples);
  const scale = maxAbs > 1e-18 ? peakAmp / maxAbs : 0.0;
  for (let n = 0; n < numSamples; n++) {
    out[n] = buf[warmupSamples + n] * scale;
  }
  return out;
}

/**
 * Genera una señal periódica con Jitter local calibrado exacto:
 * Periodos alternantes T_i = T_0 * (1 ± delta/2) donde delta = jitterPct / 100,
 * de modo que Jitter_local = mean(|T_i - T_{i+1}|) / mean(T_i) * 100 = jitterPct exacto.
 * Cada marca glótica t_i coloca un pulso armónico C1 idéntico, simétrico y de media cero
 * con soporte compacto |t - t_i| <= 0.42 * T_0, garantizando:
 *  - Espaciado exacto T_i entre picos y entre ventanas de correlación cruzada.
 *  - Amplitud pico-a-pico idéntica en cada ciclo (ortogonalidad exacta Jitter <-> Shimmer).
 *
 * @param {object} params
 * @param {number} [params.f0Hz=150]
 * @param {number} [params.jitterPct=1.0]
 * @param {number} [params.sampleRate=48000]
 * @param {number} [params.durationSec=1.5]
 * @param {number} [params.peakAmp=0.5]
 * @returns {Float32Array}
 */
export function generateJitterSignal({
  f0Hz = 150,
  jitterPct = 1.0,
  sampleRate = 48000,
  durationSec = 1.5,
  peakAmp = 0.5
} = {}) {
  const numSamples = Math.max(0, Math.round(sampleRate * durationSec));
  const out = new Float32Array(numSamples);
  if (numSamples === 0) return out;

  const t0 = 1.0 / f0Hz;
  const delta = Math.max(0.0, jitterPct / 100.0);
  const halfDelta = 0.5 * delta;
  const halfWidth = 0.42 * t0;

  // Construir marcas temporales exactas t_i con T_i = T_0 * (1 + (-1)^i * delta/2)
  const marks = [];
  let tMark = 0.5 * t0;
  let cycleIdx = 0;
  const totalDur = numSamples / sampleRate;
  while (tMark <= totalDur + halfWidth) {
    marks.push(tMark);
    const sign = (cycleIdx & 1) === 0 ? 1.0 : -1.0;
    tMark += t0 * (1.0 + sign * halfDelta);
    cycleIdx++;
  }

  // Sintetizar cada pulso C1 de media cero: p(theta) = 0.5*(1 + cos(theta))*cos(2*theta)
  // con p(0) = +1.0, p(±pi) = 0, p'(±pi) = 0 e integral exacta = 0.
  for (let m = 0; m < marks.length; m++) {
    const center = marks[m];
    const nStart = Math.max(0, Math.floor((center - halfWidth) * sampleRate));
    const nEnd = Math.min(numSamples - 1, Math.ceil((center + halfWidth) * sampleRate));
    for (let n = nStart; n <= nEnd; n++) {
      const u = n / sampleRate - center;
      if (Math.abs(u) >= halfWidth) continue;
      const theta = (Math.PI * u) / halfWidth;
      const p = 0.5 * (1.0 + Math.cos(theta)) * Math.cos(2.0 * theta);
      out[n] += peakAmp * p;
    }
  }

  return out;
}

/**
 * Genera una señal periódica con Shimmer local calibrado exacto:
 * Periodo estrictamente constante T_0 = 1 / f0Hz (ortogonalidad Shimmer -> Jitter ~ 0 %)
 * y amplitud alternante por ciclo A_i = A_0 * (1 ± eps/2) donde eps = shimmerPct / 100,
 * de modo que Shimmer_local = mean(|A_i - A_{i+1}|) / mean(A_i) * 100 = shimmerPct exacto.
 * Perfil armónico impar g(0) = g(2*pi) = 0 para continuidad exacta en fronteras de ciclo.
 *
 * @param {object} params
 * @param {number} [params.f0Hz=150]
 * @param {number} [params.shimmerPct=5.0]
 * @param {number} [params.sampleRate=48000]
 * @param {number} [params.durationSec=1.5]
 * @param {number} [params.peakAmp=0.5]
 * @returns {Float32Array}
 */
export function generateShimmerSignal({
  f0Hz = 150,
  shimmerPct = 5.0,
  sampleRate = 48000,
  durationSec = 1.5,
  peakAmp = 0.5
} = {}) {
  const numSamples = Math.max(0, Math.round(sampleRate * durationSec));
  const out = new Float32Array(numSamples);
  if (numSamples === 0) return out;

  const t0 = 1.0 / f0Hz;
  const eps = Math.max(0.0, shimmerPct / 100.0);
  const halfEps = 0.5 * eps;

  const maxK = Math.min(8, Math.max(1, Math.floor((0.35 * sampleRate) / f0Hz)));
  const harmAmps = new Float64Array(maxK);
  for (let k = 1; k <= maxK; k++) {
    harmAmps[k - 1] = 1.0 / k;
  }

  // Perfil armónico g(phi) = sum (1/k) * sin(k * phi), g(0) = g(2*pi) = 0
  let refPeak = 0.0;
  for (let s = 0; s < 1024; s++) {
    const phi = (TWO_PI * s) / 1024;
    let val = 0.0;
    for (let k = 1; k <= maxK; k++) {
      val += harmAmps[k - 1] * Math.sin(k * phi);
    }
    const av = Math.abs(val);
    if (av > refPeak) refPeak = av;
  }
  const baseAmp = peakAmp / (1.0 + halfEps);
  const scale = refPeak > 1e-12 ? baseAmp / refPeak : baseAmp;

  for (let n = 0; n < numSamples; n++) {
    const t = n / sampleRate;
    const cyclePos = t / t0;
    const cycleIdx = Math.floor(cyclePos);
    const frac = cyclePos - cycleIdx;
    // Centrar el pulso bipolar en frac = 0.5 (phi = 0) para mantener ambos extremos
    // dentro del mismo ciclo y conservar continuidad exacta g(-pi) = g(+pi) = 0 en fronteras.
    const phi = TWO_PI * (frac - 0.5);

    const sign = (cycleIdx & 1) === 0 ? 1.0 : -1.0;
    const ampFactor = 1.0 + sign * halfEps;

    let val = 0.0;
    for (let k = 1; k <= maxK; k++) {
      val += harmAmps[k - 1] * Math.sin(k * phi);
    }
    out[n] = val * scale * ampFactor;
  }

  return out;
}

/**
 * Mezcla una señal de entrada con ruido blanco gaussiano aditivo (AWGN) calibrado
 * exactamente por potencia RMS para lograr el `snrDb` especificado.
 *
 * @param {Float32Array|Float64Array|number[]} signal
 * @param {number} snrDb
 * @param {number} [seed=123]
 * @returns {Float32Array}
 */
export function mixWithAWGN(signal, snrDb, seed = 123) {
  const N = signal ? signal.length : 0;
  const out = new Float32Array(N);
  if (N === 0) return out;

  let sigPower = 0.0;
  for (let n = 0; n < N; n++) {
    const v = signal[n];
    sigPower += v * v;
  }
  sigPower /= N;

  if (sigPower <= 1e-24) {
    for (let n = 0; n < N; n++) out[n] = signal[n];
    return out;
  }

  const rng = createSeededRng(seed);
  const gauss = createGaussianRng(rng);
  const noise = new Float64Array(N);

  let mean = 0.0;
  for (let n = 0; n < N; n++) {
    const g = gauss();
    noise[n] = g;
    mean += g;
  }
  mean /= N;

  let noisePower = 0.0;
  for (let n = 0; n < N; n++) {
    const g = noise[n] - mean;
    noise[n] = g;
    noisePower += g * g;
  }
  noisePower /= N;

  const targetNoisePower = sigPower * Math.pow(10, -snrDb / 10.0);
  const scale = noisePower > 1e-24 ? Math.sqrt(targetNoisePower / noisePower) : 0.0;

  for (let n = 0; n < N; n++) {
    out[n] = signal[n] + noise[n] * scale;
  }
  return out;
}

/**
 * Evalúa la Transformada de Fourier en Tiempo Discreto (DTFT) exacta de un filtro FIR `h`
 * en la frecuencia `freqHz` para una tasa `sampleRate`:
 *   H(e^{jw}) = sum_{n=0}^{L-1} h[n] * exp(-j * 2*pi * freqHz / sampleRate * (n - phaseOffset))
 *
 * @param {Float64Array|Float32Array|number[]} h
 * @param {number} freqHz
 * @param {number} sampleRate
 * @param {number} [phaseOffset=0]
 * @returns {{ re: number, im: number, mag: number, magDb: number, phaseRad: number }}
 */
export function computeFilterDTFT(h, freqHz, sampleRate, phaseOffset = 0) {
  const omega = (TWO_PI * freqHz) / sampleRate;
  let re = 0.0;
  let im = 0.0;
  for (let n = 0; n < h.length; n++) {
    const angle = omega * (n - phaseOffset);
    re += h[n] * Math.cos(angle);
    im -= h[n] * Math.sin(angle);
  }
  const mag = Math.hypot(re, im);
  const magDb = mag <= 1e-15 ? -300.0 : 20.0 * Math.log10(mag);
  const phaseRad = Math.atan2(im, re);
  return { re, im, mag, magDb, phaseRad };
}

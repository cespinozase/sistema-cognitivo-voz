/**
 * Motor puro y determinista de Escala Armónica Adaptativa para el eje vertical
 * de frecuencia del Espectrograma y el Espectro FFT Vertical.
 *
 * REGLAS CIENTÍFICAS:
 * - Solo afecta la proyección visual (viewport vertical [fMin, fMax]).
 * - Nunca filtra la señal, nunca elimina frecuencias ni modifica specU8 ni métricas DSP.
 * - Calcula el rango vertical de cada grabación a partir de su propio F0 y del
 *   número de armónicos visibles N (3, 4, 5, 6, 7, 8, 9 u 11) con margen visual limpio.
 * - Soporta retorno inmediato a la escala completa 100–4000 Hz ('full').
 *
 * Agente 2 — Escala Armónica Adaptativa (SISTEMA_COGNITIVO_VOZ).
 */
import { SPECTRAL_CONFIG } from '../config/constants.js';

const DEFAULT_FULL_MIN = SPECTRAL_CONFIG.F_MIN; // 100 Hz
const DEFAULT_FULL_MAX = SPECTRAL_CONFIG.F_MAX; // 4000 Hz
const FREQ_NICE_STEPS = Object.freeze([50, 100, 200, 250, 500, 1000]);

/**
 * Extrae una F0 de referencia robusta (mediana de frames sonoros válidos en [60, 1100] Hz)
 * directamente desde las pistas STFT de una grabación.
 *
 * @param {Float32Array|number[]|null} f0Track
 * @param {Uint8Array|number[]|null} voicedTrack
 * @param {number} [frameCount]
 * @returns {number|null}
 */
export function extractReferenceF0FromTrack(f0Track, voicedTrack, frameCount) {
  if (!f0Track || !f0Track.length) return null;
  const limit = Number.isInteger(frameCount) && frameCount >= 0
    ? Math.min(frameCount, f0Track.length)
    : f0Track.length;
  if (limit <= 0) return null;

  const valid = [];
  for (let i = 0; i < limit; i++) {
    if (voicedTrack && i < voicedTrack.length && voicedTrack[i] !== 1) continue;
    const f0 = f0Track[i];
    if (Number.isFinite(f0) && f0 >= 60 && f0 <= 1100) {
      valid.push(f0);
    }
  }
  if (valid.length === 0) return null;

  valid.sort((a, b) => a - b);
  const mid = valid.length >> 1;
  return valid.length % 2 === 1 ? valid[mid] : 0.5 * (valid[mid - 1] + valid[mid]);
}

/**
 * Calcula el rango vertical adaptativo [fMin, fMax] para mostrar cómodamente
 * los primeros `visibleHarmonics` armónicos (H1..HN) de una grabación según su F0.
 *
 * @param {{
 *   f0Hz?: number|null,
 *   visibleHarmonics?: number,
 *   mode?: 'harmonic'|'full',
 *   fullMin?: number,
 *   fullMax?: number
 * }} [params={}]
 */
export function computeHarmonicFreqRange({
  f0Hz = null,
  visibleHarmonics = SPECTRAL_CONFIG.DEFAULT_VISIBLE_HARMONICS || 4,
  mode = 'harmonic',
  fullMin = DEFAULT_FULL_MIN,
  fullMax = DEFAULT_FULL_MAX
} = {}) {
  const fMin = Number.isFinite(fullMin) && fullMin >= 0 ? fullMin : DEFAULT_FULL_MIN;
  const fMaxCap = Number.isFinite(fullMax) && fullMax > fMin ? fullMax : DEFAULT_FULL_MAX;
  const n = Math.max(1, Math.round(Number(visibleHarmonics) || 4));
  const hasF0 = Number.isFinite(f0Hz) && f0Hz >= 50 && f0Hz <= 1200;

  if (mode === 'full' || !hasF0) {
    return {
      fMin,
      fMax: fMaxCap,
      mode: 'full',
      f0RefHz: hasF0 ? f0Hz : null,
      visibleHarmonics: n,
      topHarmonicHz: hasF0 ? n * f0Hz : null,
      isZoomed: false
    };
  }

  const topHarmonicHz = n * f0Hz;
  // Margen visual superior limpio (~75 % de F0 o >=11 % del rango, mínimo 90 Hz)
  // para que H_N quede siempre despejado bajo el badge superior del espectrograma
  const marginHz = Math.max(0.75 * f0Hz, 0.11 * Math.max(0, topHarmonicHz - fMin), 90);
  const rawMax = topHarmonicHz + marginHz;
  const roundedMax = Math.ceil(rawMax / 25) * 25;
  const fMax = Math.min(fMaxCap, Math.max(fMin + 250, roundedMax));

  return {
    fMin,
    fMax,
    mode: 'harmonic',
    f0RefHz: f0Hz,
    visibleHarmonics: n,
    topHarmonicHz,
    isZoomed: fMax < fMaxCap - 1
  };
}

/**
 * Calcula marcas de frecuencia limpias y sin solapamientos para el rango [fMin, fMax].
 * En rango completo [100, 4000] Hz conserva las marcas originales [500..4000].
 *
 * @param {number} fMin
 * @param {number} fMax
 * @param {number} [maxTicks=8]
 * @returns {number[]}
 */
export function computeNiceFreqTicks(fMin, fMax, maxTicks = 8) {
  const lo = Number.isFinite(fMin) ? fMin : DEFAULT_FULL_MIN;
  const hi = Number.isFinite(fMax) && fMax > lo ? fMax : DEFAULT_FULL_MAX;
  const cap = Math.max(3, Math.floor(maxTicks));

  if (Math.abs(lo - 100) < 1e-6 && Math.abs(hi - 4000) < 1e-6 && cap >= 8) {
    return [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000];
  }

  const span = hi - lo;
  let step = FREQ_NICE_STEPS[FREQ_NICE_STEPS.length - 1];
  for (let i = 0; i < FREQ_NICE_STEPS.length; i++) {
    const candidate = FREQ_NICE_STEPS[i];
    const count = Math.floor(span / candidate) + 1;
    if (count <= cap) {
      step = candidate;
      break;
    }
  }

  const first = Math.ceil(lo / step) * step;
  const ticks = [];
  for (let f = first; f <= hi + 1e-6; f += step) {
    const rounded = Math.round(f);
    if (rounded >= lo && rounded <= hi) {
      ticks.push(rounded);
    }
  }

  if (ticks.length < 3) {
    const mid = Math.round(0.5 * (lo + hi));
    return [Math.round(lo), mid, Math.round(hi)];
  }
  return ticks;
}

/**
 * Proyecta una frecuencia `freq` dentro de `[fMin, fMax]` a coordenada vertical Y.
 */
export function freqToYInRange(freq, fMin, fMax, padT, plotH) {
  const span = Math.max(1, fMax - fMin);
  const norm = (freq - fMin) / span;
  return padT + (1 - norm) * plotH;
}

/**
 * Utilidades compartidas de renderizado Canvas 2D (HiDPI, escalas de frecuencia,
 * conversión Hz -> nota musical, LUT precalculada del espectrograma y coalescer rAF).
 * Plan Maestro v1.4 — Agente 6 (Interfaz y Visualización).
 */
import { AUDIO_CONFIG, SPECTRAL_CONFIG, PITCH_CONFIG } from '../config/constants.js';

const { F_MIN, F_MAX } = SPECTRAL_CONFIG;
const { NOTE_NAMES } = PITCH_CONFIG;

/**
 * Ajusta resolución física del canvas al DPR de pantalla (tope 2x) solo si cambian
 * sus dimensiones CSS reales.
 * @param {HTMLCanvasElement} canvas
 * @returns {{ w: number, h: number, dpr: number }}
 */
export function fitCanvas(canvas) {
  const host = canvas.parentElement || canvas;
  const rect = host.getBoundingClientRect();
  const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
  const wCss = Math.max(1, rect.width);
  const hCss = Math.max(1, rect.height);
  const wPx = Math.max(1, Math.floor(wCss * dpr));
  const hPx = Math.max(1, Math.floor(hCss * dpr));

  if (canvas.width !== wPx || canvas.height !== hPx) {
    canvas.width = wPx;
    canvas.height = hPx;
  }
  return { w: wCss, h: hCss, dpr };
}

/**
 * Convierte frecuencia en Hz a nota musical (A4 = 440 Hz) con desviación en cents.
 * @param {number} freq
 * @returns {{ label: string, full: string }}
 */
export function hzToNote(freq) {
  if (!Number.isFinite(freq) || freq <= 20) {
    return { label: '--', full: '--' };
  }
  const midiFloat = 69 + 12 * Math.log2(freq / 440);
  const midi = Math.round(midiFloat);
  const cents = Math.round((midiFloat - midi) * 100);
  const name = NOTE_NAMES[((midi % 12) + 12) % 12];
  const oct = Math.floor(midi / 12) - 1;
  const sign = cents >= 0 ? '+' : '';
  return {
    label: `${name}${oct}`,
    full: `${name}${oct}${sign}${cents}ct`
  };
}

/**
 * Proyecta frecuencia [100, 4000] Hz a coordenada vertical Y (alineación 1:1
 * compartida entre Espectrograma y Espectro FFT Vertical).
 * @param {number} freq
 * @param {number} padT
 * @param {number} plotH
 * @returns {number}
 */
export function freqToY(freq, padT, plotH) {
  const norm = (freq - F_MIN) / (F_MAX - F_MIN);
  return padT + (1 - norm) * plotH;
}

/**
 * Transformación inversa de coordenada vertical Y a frecuencia en Hz.
 * @param {number} y
 * @param {number} padT
 * @param {number} plotH
 * @returns {number}
 */
export function yToFreq(y, padT, plotH) {
  const norm = 1 - (y - padT) / plotH;
  return F_MIN + norm * (F_MAX - F_MIN);
}

/**
 * Calcula la ventana temporal deslizante de 5.0 s alrededor de cursorTime.
 * @param {number} cursorTime
 * @param {number} [duration]
 * @param {number} [windowSpan]
 * @returns {{ start: number, end: number }}
 */
export function getSpecWindow(
  cursorTime,
  duration = AUDIO_CONFIG.DURATION_SEC,
  windowSpan = AUDIO_CONFIG.WINDOW_SPAN_SEC
) {
  let start = cursorTime - windowSpan * 0.5;
  if (start < 0) start = 0;
  if (start + windowSpan > duration) start = Math.max(0, duration - windowSpan);
  return { start, end: start + windowSpan };
}

/**
 * Mapa de color futurista idéntico al prototipo original:
 * negro (#060812) -> azul profundo -> violeta -> cian eléctrico -> magenta/blanco.
 * @param {number} val Valor normalizado en [0, 1]
 * @returns {[number, number, number]}
 */
export function colorMapFuturistic(val) {
  const v = Math.max(0, Math.min(1, val));
  let r = 0;
  let g = 0;
  let b = 0;
  if (v < 0.22) {
    const k = v / 0.22;
    r = Math.floor(6 + 12 * k);
    g = Math.floor(8 + 14 * k);
    b = Math.floor(18 + 80 * k);
  } else if (v < 0.48) {
    const k = (v - 0.22) / 0.26;
    r = Math.floor(18 + 95 * k);
    g = Math.floor(22 + 30 * k);
    b = Math.floor(98 + 135 * k);
  } else if (v < 0.76) {
    const k = (v - 0.48) / 0.28;
    r = Math.floor(113 - 113 * k);
    g = Math.floor(52 + 188 * k);
    b = Math.floor(233 + 22 * k);
  } else {
    const k = (v - 0.76) / 0.24;
    r = Math.floor(255 * k);
    g = Math.floor(240 - 180 * k + 180 * k * k);
    b = Math.floor(255 - 110 * k + 110 * k * k);
  }
  return [
    Math.max(0, Math.min(255, r)),
    Math.max(0, Math.min(255, g)),
    Math.max(0, Math.min(255, b))
  ];
}

// Detección única de endianness para escritura directa en ImageData vía Uint32Array
const IS_LITTLE_ENDIAN = (() => {
  const buf = new ArrayBuffer(4);
  new Uint32Array(buf)[0] = 0x0a0b0c0d;
  return new Uint8Array(buf)[0] === 0x0d;
})();

/**
 * Tabla LUT de 256 entradas Uint32 precalculadas para pintar columnas del espectrograma
 * con 0 allocaciones por frame y orden de bytes adaptado a la arquitectura.
 */
export const COLOR_LUT_U32 = (() => {
  const lut = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = colorMapFuturistic(i / 255);
    lut[i] = IS_LITTLE_ENDIAN
      ? ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0
      : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
  }
  return lut;
})();

/**
 * Coalesce múltiples disparos consecutivos (p. ej. ResizeObserver) en una sola
 * ejecución por cuadro de animación (requestAnimationFrame).
 * @param {Function} fn
 * @returns {Function & { cancel: () => void }}
 */
export function createRafCoalescer(fn) {
  let rafId = null;
  let lastArgs = null;

  const run = () => {
    rafId = null;
    const args = lastArgs;
    lastArgs = null;
    if (args) {
      fn(...args);
    } else {
      fn();
    }
  };

  const schedule = (...args) => {
    lastArgs = args;
    if (rafId !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(run);
    } else {
      rafId = setTimeout(run, 16);
    }
  };

  schedule.cancel = () => {
    if (rafId === null) return;
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    } else {
      clearTimeout(rafId);
    }
    rafId = null;
    lastArgs = null;
  };

  return schedule;
}

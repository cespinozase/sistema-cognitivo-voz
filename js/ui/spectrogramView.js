/**
 * Vista de Espectrograma incremental y comparativa (BASAL vs POST-TAREA) sobre Canvas 2D.
 * - Distribución en 2 columnas lado a lado en modo 'dual' (w >= 520 px):
 *   Columna izquierda BASAL (violeta) | separador 10 px | Columna derecha POST-TAREA (cian),
 *   mismo eje Y de frecuencia [100, 4000] Hz y ejes X temporales dinámicos e independientes.
 * - Fallback automático a 2 bandas apiladas cuando w < 520 px.
 * - Proyección exacta del segmento STFT cargado [segmentStartSec, segmentEndSec] dentro de
 *   [viewStartSec, viewEndSec] con sombreado sutil fuera del tramo STFT.
 * - Marcadores de armónicos H1..H_visible en el cursor sin superposición (>= 11 px).
 * - Scrubbing por columna y zoom con rueda del ratón independiente (target 'basal' | 'post').
 */
import { FSM_STATES, SPECTRAL_CONFIG } from '../config/constants.js';
import {
  describeRecordingClinicalTarget,
  isInterSubjectReferenceScope
} from '../audio/basalPostLinker.js';
import { fitCanvas, COLOR_LUT_U32 } from './canvasUtils.js';
import { computeNiceFreqTicks, freqToYInRange } from './freqScale.js';

const PAD_L = 44;
const PAD_R = 6;
const PAD_T = 8;
const PAD_B = 22;
const BACKING_HEIGHT = 256;
const COL_GAP = 10;
const COL_GAP_DUAL_AXIS = 44; // Espacio para eje Y independiente de POST cuando F0_basal != F0_post
const STACK_GAP = 18;
const DUAL_COLUMNS_MIN_WIDTH = 520;
const BG_COLOR = '#04060d';
const DIFF_DB_RANGE = 24.0;
const DIFF_LUT_CENTER = 128;
const DIFF_LUT_SIZE = 257; // índices 0..256 -> [-24, +24] dB con 0 dB exacto en 128

const { F_MIN, F_MAX, DB_MIN, DB_MAX, FREQ_TICKS, ENVELOPE_POINTS } = SPECTRAL_CONFIG;
const DB_SPAN = DB_MAX - DB_MIN; // 80 dB
const U8_TO_DB_SCALE = DB_SPAN / 255;

const DUAL_FREQ_TICKS = Object.freeze([500, 1000, 2000, 3000, 4000]);
const DUAL_FREQ_TICKS_COMPACT = Object.freeze([1000, 2000, 3000, 4000]);
const DASH_PATTERN = Object.freeze([3, 3]);
const NICE_TIME_STEPS = Object.freeze([
  0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 15, 20, 30, 60, 120, 300
]);

const IS_LITTLE_ENDIAN = (() => {
  const buf = new ArrayBuffer(4);
  new Uint32Array(buf)[0] = 0x0a0b0c0d;
  return new Uint8Array(buf)[0] === 0x0d;
})();

function packRgbaU32(r, g, b, a = 255) {
  return IS_LITTLE_ENDIAN
    ? ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

function interpStops(t, stops) {
  if (t <= stops[0][0]) return [stops[0][1], stops[0][2], stops[0][3]];
  const last = stops[stops.length - 1];
  if (t >= last[0]) return [last[1], last[2], last[3]];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a[0] && t <= b[0]) {
      const k = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [
        Math.round(a[1] + (b[1] - a[1]) * k),
        Math.round(a[2] + (b[2] - a[2]) * k),
        Math.round(a[3] + (b[3] - a[3]) * k)
      ];
    }
  }
  return [last[1], last[2], last[3]];
}

const DIFF_NEG_STOPS = Object.freeze([
  Object.freeze([0.0, 7, 10, 20]),
  Object.freeze([0.33, 16, 60, 148]),
  Object.freeze([0.67, 0, 152, 225]),
  Object.freeze([0.88, 38, 222, 248]),
  Object.freeze([1.0, 175, 248, 255])
]);

const DIFF_POS_STOPS = Object.freeze([
  Object.freeze([0.0, 7, 10, 20]),
  Object.freeze([0.33, 124, 24, 106]),
  Object.freeze([0.67, 235, 68, 116]),
  Object.freeze([0.88, 255, 168, 42]),
  Object.freeze([1.0, 255, 226, 140])
]);

const DIFF_LUT_U32 = (() => {
  const lut = new Uint32Array(DIFF_LUT_SIZE);
  for (let i = 0; i < DIFF_LUT_SIZE; i++) {
    const norm = (i - DIFF_LUT_CENTER) / DIFF_LUT_CENTER;
    let rgb;
    if (norm < 0) {
      rgb = interpStops(-norm, DIFF_NEG_STOPS);
    } else if (norm > 0) {
      rgb = interpStops(norm, DIFF_POS_STOPS);
    } else {
      rgb = [7, 10, 20];
    }
    lut[i] = packRgbaU32(rgb[0], rgb[1], rgb[2], 255);
  }
  return lut;
})();

function formatTickTime(t, step) {
  const val = Math.abs(t) < 1e-6 ? 0 : t;
  if (step >= 1 && Math.abs(val - Math.round(val)) < 1e-3) {
    return `${Math.round(val)}s`;
  }
  if (step < 0.1) {
    return `${val.toFixed(2)}s`;
  }
  return `${val.toFixed(1)}s`;
}

function computeNiceTicks(startSec, endSec, maxTicks = 6) {
  const s = Number.isFinite(startSec) ? startSec : 0;
  const e = Number.isFinite(endSec) && endSec > s ? endSec : s + 5;
  const span = e - s;
  const targetCount = Math.max(2, Math.floor(maxTicks));
  const rawStep = span / Math.max(1, targetCount - 1);

  let step = NICE_TIME_STEPS[NICE_TIME_STEPS.length - 1];
  for (let i = 0; i < NICE_TIME_STEPS.length; i++) {
    if (NICE_TIME_STEPS[i] >= rawStep - 1e-9) {
      step = NICE_TIME_STEPS[i];
      break;
    }
  }

  const values = [s];
  const firstMultiple = Math.ceil((s + 1e-7) / step) * step;
  const minEdgeGap = step * 0.32;
  for (let t = firstMultiple; t < e - 1e-7; t += step) {
    const rounded = Math.round(t * 10000) / 10000;
    if (rounded - s >= minEdgeGap && e - rounded >= minEdgeGap) {
      values.push(rounded);
    }
  }
  if (e - values[values.length - 1] > 1e-5) {
    values.push(e);
  }

  return values.map((value) => ({
    value,
    label: formatTickTime(value, step)
  }));
}

function truncateLabel(raw, maxLen = 22) {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, Math.max(1, maxLen - 1)) + '…';
}

function formatKhz(fs) {
  if (!Number.isFinite(fs) || fs <= 0) return '-- kHz';
  const khz = fs / 1000;
  return `${Math.abs(khz - Math.round(khz)) < 0.05 ? Math.round(khz) : khz.toFixed(1)} kHz`;
}

function formatSec(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0.0s';
  if (sec >= 10 && Math.abs(sec - Math.round(sec)) < 0.05) {
    return `${Math.round(sec)}s`;
  }
  return `${sec.toFixed(1)}s`;
}

function hasValidBaseline(base) {
  return Boolean(
    base &&
      base.specU8 &&
      base.specU8.length > 0 &&
      Number.isFinite(base.frameCount) &&
      base.frameCount > 0 &&
      Number.isFinite(base.numDisplayBins) &&
      base.numDisplayBins > 0 &&
      Number.isFinite(base.hopSec) &&
      base.hopSec > 0
  );
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {ReturnType<import('../state/store.js').createStore>} store
 * @param {(tSec: number) => void} [onSeek]
 */
export function createSpectrogramView(canvas, store, onSeek) {
  const ctx = canvas.getContext('2d');

  // Backing canvas 1: toma activa / POST-TAREA (persistente, 0 allocaciones/frame)
  const postBackingCanvas = document.createElement('canvas');
  postBackingCanvas.width = 1;
  postBackingCanvas.height = BACKING_HEIGHT;
  const postCtx = postBackingCanvas.getContext('2d');

  // Backing canvas 2: toma de referencia BASAL (persistente, 0 allocaciones/frame)
  const basalBackingCanvas = document.createElement('canvas');
  basalBackingCanvas.width = 1;
  basalBackingCanvas.height = BACKING_HEIGHT;
  const basalCtx = basalBackingCanvas.getContext('2d');

  // Backing canvas 3: mapa real de diferencia espectral POST - BASAL (persistente)
  const diffBackingCanvas = document.createElement('canvas');
  diffBackingCanvas.width = 1;
  diffBackingCanvas.height = BACKING_HEIGHT;
  const diffCtx = diffBackingCanvas.getContext('2d');

  // Strip vertical reutilizable de 1 × 256 píxeles (0 alloc/frame)
  const colImageData = postCtx.createImageData(1, BACKING_HEIGHT);
  const colU32 = new Uint32Array(colImageData.data.buffer);

  // Buffers reutilizables para consulta de armónicos sin allocaciones por frame
  let scratchSpecDb = new Float32Array(Math.max(1, store.state.stft.numDisplayBins || 340));
  const scratchEnvDb = new Float32Array(ENVELOPE_POINTS);

  // Tablas independientes fila -> bin STFT para proyectar cada grabación a su rango [fMin, fMax]
  const postRowBin0 = new Uint16Array(BACKING_HEIGHT);
  const postRowBin1 = new Uint16Array(BACKING_HEIGHT);
  const postRowFrac = new Float32Array(BACKING_HEIGHT);

  const basalRowBin0 = new Uint16Array(BACKING_HEIGHT);
  const basalRowBin1 = new Uint16Array(BACKING_HEIGHT);
  const basalRowFrac = new Float32Array(BACKING_HEIGHT);

  // Tablas dedicadas para modo DIFF (mismo rango [fMin, fMax] común para POST y BASAL)
  const diffPostRowBin0 = new Uint16Array(BACKING_HEIGHT);
  const diffPostRowBin1 = new Uint16Array(BACKING_HEIGHT);
  const diffPostRowFrac = new Float32Array(BACKING_HEIGHT);

  const diffBasalRowBin0 = new Uint16Array(BACKING_HEIGHT);
  const diffBasalRowBin1 = new Uint16Array(BACKING_HEIGHT);
  const diffBasalRowFrac = new Float32Array(BACKING_HEIGHT);

  // Estado de sincronización de postBackingCanvas
  let postSessionId = -1;
  let postSampleRate = 0;
  let postMaxFrames = 0;
  let postNumBins = 0;
  let postBackingFMin = F_MIN;
  let postBackingFMax = F_MAX;
  let postLastDrawnFrame = 0;

  // Estado de sincronización de basalBackingCanvas
  let basalRef = null;
  let basalSpecU8Ref = null;
  let basalTakeId = null;
  let basalSampleRate = 0;
  let basalFrameCount = 0;
  let basalNumBins = 0;
  let basalBackingFMin = F_MIN;
  let basalBackingFMax = F_MAX;
  let basalLastDrawnFrame = 0;

  // Estado de sincronización de diffBackingCanvas
  let diffPostSessionId = -1;
  let diffPostSampleRate = 0;
  let diffPostNumBins = 0;
  let diffBasalRef = null;
  let diffBasalSpecU8Ref = null;
  let diffBasalTakeId = null;
  let diffBasalFrameCount = 0;
  let diffBackingFMin = F_MIN;
  let diffBackingFMax = F_MAX;
  let diffHopSec = 0;
  let diffLastDrawnFrame = 0;

  // Estado de arrastre sincronizado por columna/región
  let isDragging = false;
  let activePointerId = null;
  let frozenDrag = null; // { target, x, w, winStart, winEnd, maxT }

  function resolveFreqRange(target) {
    if (typeof store.getAdaptiveFreqRange === 'function') {
      const r = store.getAdaptiveFreqRange(target);
      if (r && Number.isFinite(r.fMin) && Number.isFinite(r.fMax) && r.fMax > r.fMin) {
        return r;
      }
    }
    return {
      fMin: F_MIN,
      fMax: F_MAX,
      mode: 'full',
      f0RefHz: null,
      visibleHarmonics: Math.max(1, store.state.ui?.visibleHarmonics || 4),
      topHarmonicHz: null,
      isZoomed: false
    };
  }

  function rebuildRowBinMap(stft, rowBin0, rowBin1, rowFrac, fMin = F_MIN, fMax = F_MAX) {
    const nBins = Math.max(1, stft.numDisplayBins || 1);
    const maxIdx = nBins - 1;
    const freqStep = stft.freqStep > 0 ? stft.freqStep : 1;
    const binMin = stft.binMin || 0;
    const span = Math.max(1, fMax - fMin);

    for (let y = 0; y < BACKING_HEIGHT; y++) {
      const freq = fMax - ((y + 0.5) / BACKING_HEIGHT) * span;
      const bFloat = freq / freqStep - binMin;
      if (bFloat <= 0) {
        rowBin0[y] = 0;
        rowBin1[y] = 0;
        rowFrac[y] = 0;
      } else if (bFloat >= maxIdx) {
        rowBin0[y] = maxIdx;
        rowBin1[y] = maxIdx;
        rowFrac[y] = 0;
      } else {
        const b0 = Math.floor(bFloat);
        rowBin0[y] = b0;
        rowBin1[y] = Math.min(maxIdx, b0 + 1);
        rowFrac[y] = bFloat - b0;
      }
    }
  }

  function clearPostBacking() {
    postCtx.fillStyle = BG_COLOR;
    postCtx.fillRect(0, 0, postBackingCanvas.width, BACKING_HEIGHT);
    postLastDrawnFrame = 0;
  }

  function clearBasalBacking() {
    basalCtx.fillStyle = BG_COLOR;
    basalCtx.fillRect(0, 0, basalBackingCanvas.width, BACKING_HEIGHT);
    basalLastDrawnFrame = 0;
  }

  function clearDiffBacking() {
    diffCtx.fillStyle = BG_COLOR;
    diffCtx.fillRect(0, 0, diffBackingCanvas.width, BACKING_HEIGHT);
    diffLastDrawnFrame = 0;
  }

  function ensurePostBackingSynced(postRange) {
    const stft = store.state.stft;
    const sessionId = store.state.capture.sessionId;
    const targetW = Math.max(1, stft.maxFrames || 1, stft.frameCount || 1);
    const fMin = postRange.fMin;
    const fMax = postRange.fMax;

    const needsResize =
      sessionId !== postSessionId ||
      stft.sampleRate !== postSampleRate ||
      targetW !== postMaxFrames ||
      stft.numDisplayBins !== postNumBins ||
      Math.abs(fMin - postBackingFMin) > 1e-6 ||
      Math.abs(fMax - postBackingFMax) > 1e-6;

    if (needsResize) {
      if (postBackingCanvas.width !== targetW || postBackingCanvas.height !== BACKING_HEIGHT) {
        postBackingCanvas.width = targetW;
        postBackingCanvas.height = BACKING_HEIGHT;
      }
      postSessionId = sessionId;
      postSampleRate = stft.sampleRate;
      postMaxFrames = targetW;
      postNumBins = stft.numDisplayBins;
      postBackingFMin = fMin;
      postBackingFMax = fMax;
      if (stft.numDisplayBins > 0 && scratchSpecDb.length !== stft.numDisplayBins) {
        scratchSpecDb = new Float32Array(stft.numDisplayBins);
      }
      rebuildRowBinMap(stft, postRowBin0, postRowBin1, postRowFrac, fMin, fMax);
      clearPostBacking();
    } else if (stft.frameCount < postLastDrawnFrame) {
      clearPostBacking();
    }
  }

  function paintNewPostColumns() {
    const stft = store.state.stft;
    const specU8 = stft.specU8;
    const nBins = stft.numDisplayBins;
    if (!specU8 || nBins <= 0) return;

    const maxSafeFrames = Math.floor(specU8.length / nBins);
    const totalFrames = Math.min(stft.frameCount, postBackingCanvas.width, maxSafeFrames);
    if (totalFrames <= postLastDrawnFrame) return;

    for (let f = postLastDrawnFrame; f < totalFrames; f++) {
      const base = f * nBins;
      for (let y = 0; y < BACKING_HEIGHT; y++) {
        const v0 = specU8[base + postRowBin0[y]];
        const v1 = specU8[base + postRowBin1[y]];
        const frac = postRowFrac[y];
        const u8 = frac === 0 ? v0 : ((v0 + (v1 - v0) * frac + 0.5) | 0);
        colU32[y] = COLOR_LUT_U32[u8 & 255];
      }
      postCtx.putImageData(colImageData, f, 0);
    }
    postLastDrawnFrame = totalFrames;
  }

  function ensureBasalBackingSynced(basalRange) {
    const base = store.state.session?.baselineStft;
    if (!hasValidBaseline(base)) {
      if (basalRef !== null || basalFrameCount > 0) {
        basalRef = null;
        basalSpecU8Ref = null;
        basalTakeId = null;
        basalSampleRate = 0;
        basalFrameCount = 0;
        basalNumBins = 0;
        clearBasalBacking();
      }
      return false;
    }

    const nBins = base.numDisplayBins;
    const maxSafeFrames = Math.floor(base.specU8.length / nBins);
    const validFrames = Math.min(base.frameCount, maxSafeFrames);
    const targetW = Math.max(1, validFrames);
    const fMin = basalRange.fMin;
    const fMax = basalRange.fMax;

    const needsRebuild =
      base !== basalRef ||
      base.specU8 !== basalSpecU8Ref ||
      base.takeId !== basalTakeId ||
      base.sampleRate !== basalSampleRate ||
      validFrames !== basalFrameCount ||
      nBins !== basalNumBins ||
      Math.abs(fMin - basalBackingFMin) > 1e-6 ||
      Math.abs(fMax - basalBackingFMax) > 1e-6 ||
      basalBackingCanvas.width !== targetW;

    if (needsRebuild) {
      if (basalBackingCanvas.width !== targetW || basalBackingCanvas.height !== BACKING_HEIGHT) {
        basalBackingCanvas.width = targetW;
        basalBackingCanvas.height = BACKING_HEIGHT;
      }
      basalRef = base;
      basalSpecU8Ref = base.specU8;
      basalTakeId = base.takeId;
      basalSampleRate = base.sampleRate;
      basalFrameCount = validFrames;
      basalNumBins = nBins;
      basalBackingFMin = fMin;
      basalBackingFMax = fMax;
      rebuildRowBinMap(base, basalRowBin0, basalRowBin1, basalRowFrac, fMin, fMax);
      clearBasalBacking();

      const specU8 = base.specU8;
      for (let f = 0; f < validFrames; f++) {
        const offset = f * nBins;
        for (let y = 0; y < BACKING_HEIGHT; y++) {
          const v0 = specU8[offset + basalRowBin0[y]];
          const v1 = specU8[offset + basalRowBin1[y]];
          const frac = basalRowFrac[y];
          const u8 = frac === 0 ? v0 : ((v0 + (v1 - v0) * frac + 0.5) | 0);
          colU32[y] = COLOR_LUT_U32[u8 & 255];
        }
        basalCtx.putImageData(colImageData, f, 0);
      }
      basalLastDrawnFrame = validFrames;
    }
    return true;
  }

  function getPostStftDuration() {
    const rec = store.state.audio?.recordedDuration;
    if (Number.isFinite(rec) && rec > 0) return rec;
    const stft = store.state.stft;
    if (stft && stft.frameCount > 0 && stft.hopSec > 0) {
      return stft.frameCount * stft.hopSec;
    }
    return 0;
  }

  function getPostTotalDuration() {
    const tsDur = store.state.capture?.postTimeScale?.totalDurationSec;
    if (Number.isFinite(tsDur) && tsDur > 0) return tsDur;
    const canonicalDur = store.state.source?.canonicalAudio?.durationSeconds;
    const stftDur = getPostStftDuration();
    if (Number.isFinite(canonicalDur) && canonicalDur > 0) {
      return Math.max(canonicalDur, stftDur);
    }
    return stftDur;
  }

  function getBasalStftDuration(base) {
    if (!base) return 0;
    if (Number.isFinite(base.recordedDuration) && base.recordedDuration > 0) {
      return base.recordedDuration;
    }
    if (
      Number.isFinite(base.frameCount) &&
      base.frameCount > 0 &&
      Number.isFinite(base.hopSec) &&
      base.hopSec > 0
    ) {
      return base.frameCount * base.hopSec;
    }
    return 0;
  }

  function getBasalTotalDuration(base) {
    const tsDur = store.state.capture?.basalTimeScale?.totalDurationSec;
    if (Number.isFinite(tsDur) && tsDur > 0) return tsDur;
    if (base && Number.isFinite(base.totalDurationSec) && base.totalDurationSec > 0) {
      return base.totalDurationSec;
    }
    return getBasalStftDuration(base);
  }

  /**
   * Resuelve la ventana temporal dinámica e independiente para 'post' o 'basal'.
   * Si totalDurationSec === 0, devuelve rejilla limpia en reposo [0.0, 5.0] s.
   */
  function getTimeWindow(target) {
    const isBasal = target === 'basal';
    const base = store.state.session?.baselineStft;
    const ts = isBasal
      ? store.state.capture?.basalTimeScale
      : store.state.capture?.postTimeScale;

    const stftDur = isBasal ? getBasalStftDuration(base) : getPostStftDuration();
    let totalDuration = 0;
    if (ts && Number.isFinite(ts.totalDurationSec) && ts.totalDurationSec > 0) {
      totalDuration = ts.totalDurationSec;
    } else {
      totalDuration = isBasal ? getBasalTotalDuration(base) : getPostTotalDuration();
    }

    if (totalDuration <= 0) {
      return {
        start: 0,
        end: 5.0,
        span: 5.0,
        totalDuration: 0,
        mode: 'idle',
        segmentStartSec: 0,
        segmentEndSec: 0
      };
    }

    let start = 0;
    let end = totalDuration;
    let mode = (ts && ts.mode) || 'auto';

    if (ts) {
      const win = typeof store.getSpecWindow === 'function'
        ? store.getSpecWindow(null, target)
        : null;
      if (
        win &&
        Number.isFinite(win.start) &&
        Number.isFinite(win.end) &&
        win.end > win.start &&
        (Number.isFinite(win.totalDuration) || win.mode !== undefined)
      ) {
        start = win.start;
        end = win.end;
        if (win.mode) mode = win.mode;
      } else if (
        Number.isFinite(ts.viewStartSec) &&
        Number.isFinite(ts.viewEndSec) &&
        ts.viewEndSec > ts.viewStartSec
      ) {
        start = ts.viewStartSec;
        end = ts.viewEndSec;
      }
    }

    if (isDragging && frozenDrag && frozenDrag.target === target) {
      start = frozenDrag.winStart;
      end = frozenDrag.winEnd;
    }

    if (!Number.isFinite(start) || start < 0) start = 0;
    if (!Number.isFinite(end) || end <= start) end = start + Math.max(0.25, totalDuration);

    let segmentStartSec = 0;
    let segmentEndSec = stftDur > 0 ? stftDur : totalDuration;

    if (ts && Number.isFinite(ts.segmentStartSec) && ts.segmentStartSec >= 0) {
      segmentStartSec = ts.segmentStartSec;
    } else if (!isBasal && Number.isFinite(store.state.source?.activeSegmentStartSec)) {
      segmentStartSec = Math.max(0, store.state.source.activeSegmentStartSec);
    } else if (isBasal && base && Number.isFinite(base.segmentStartSec)) {
      segmentStartSec = Math.max(0, base.segmentStartSec);
    }

    if (ts && Number.isFinite(ts.segmentEndSec) && ts.segmentEndSec > segmentStartSec) {
      segmentEndSec = ts.segmentEndSec;
    } else if (
      !isBasal &&
      Number.isFinite(store.state.source?.activeSegmentEndSec) &&
      store.state.source.activeSegmentEndSec > segmentStartSec
    ) {
      segmentEndSec = store.state.source.activeSegmentEndSec;
    } else if (
      isBasal &&
      base &&
      Number.isFinite(base.segmentEndSec) &&
      base.segmentEndSec > segmentStartSec
    ) {
      segmentEndSec = base.segmentEndSec;
    } else {
      segmentEndSec = Math.min(totalDuration, segmentStartSec + (stftDur > 0 ? stftDur : totalDuration));
    }

    return {
      start,
      end,
      span: Math.max(1e-4, end - start),
      totalDuration,
      mode,
      segmentStartSec,
      segmentEndSec
    };
  }

  function ensureDiffBackingSynced(diffRange) {
    const base = store.state.session?.baselineStft;
    const post = store.state.stft;
    if (!hasValidBaseline(base) || !post || !post.specU8 || post.numDisplayBins <= 0 || post.hopSec <= 0) {
      if (diffLastDrawnFrame > 0) clearDiffBacking();
      return 0;
    }

    const sessionId = store.state.capture.sessionId;
    const postBins = post.numDisplayBins;
    const postSafeFrames = Math.min(post.frameCount, Math.floor(post.specU8.length / postBins));
    const basalBins = base.numDisplayBins;
    const basalSafeFrames = Math.min(base.frameCount, Math.floor(base.specU8.length / basalBins));
    const fMin = diffRange.fMin;
    const fMax = diffRange.fMax;

    const targetHopSec = Math.max(0.002, Math.min(post.hopSec, base.hopSec));
    const capDur = Math.max(store.state.capture.duration || 12.0, postSafeFrames * post.hopSec);
    const basalDur = getBasalStftDuration(base);
    const maxCommonDur = Math.min(capDur, basalDur > 0 ? basalDur : basalSafeFrames * base.hopSec);
    const targetW = Math.max(1, Math.ceil(maxCommonDur / targetHopSec) + 2);

    const needsReset =
      sessionId !== diffPostSessionId ||
      post.sampleRate !== diffPostSampleRate ||
      postBins !== diffPostNumBins ||
      base !== diffBasalRef ||
      base.specU8 !== diffBasalSpecU8Ref ||
      base.takeId !== diffBasalTakeId ||
      basalSafeFrames !== diffBasalFrameCount ||
      Math.abs(fMin - diffBackingFMin) > 1e-6 ||
      Math.abs(fMax - diffBackingFMax) > 1e-6 ||
      Math.abs(targetHopSec - diffHopSec) > 1e-9 ||
      diffBackingCanvas.width !== targetW;

    if (needsReset) {
      diffBackingCanvas.width = targetW;
      diffBackingCanvas.height = BACKING_HEIGHT;
      diffPostSessionId = sessionId;
      diffPostSampleRate = post.sampleRate;
      diffPostNumBins = postBins;
      diffBasalRef = base;
      diffBasalSpecU8Ref = base.specU8;
      diffBasalTakeId = base.takeId;
      diffBasalFrameCount = basalSafeFrames;
      diffBackingFMin = fMin;
      diffBackingFMax = fMax;
      diffHopSec = targetHopSec;
      rebuildRowBinMap(post, diffPostRowBin0, diffPostRowBin1, diffPostRowFrac, fMin, fMax);
      rebuildRowBinMap(base, diffBasalRowBin0, diffBasalRowBin1, diffBasalRowFrac, fMin, fMax);
      clearDiffBacking();
    }

    if (postSafeFrames <= 0 || basalSafeFrames <= 0) {
      if (diffLastDrawnFrame > 0) clearDiffBacking();
      return 0;
    }

    const postDur = getPostStftDuration();
    const commonDur = Math.min(
      basalDur > 0 ? basalDur : basalSafeFrames * base.hopSec,
      postDur > 0 ? postDur : postSafeFrames * post.hopSec
    );
    const availDur = Math.min(postSafeFrames * post.hopSec, basalSafeFrames * base.hopSec);
    const effectiveCommonDur = Math.max(0, Math.min(commonDur, availDur));
    const totalDiffFrames = Math.min(
      diffBackingCanvas.width,
      Math.floor(effectiveCommonDur / diffHopSec + 1e-6)
    );

    if (totalDiffFrames < diffLastDrawnFrame) {
      clearDiffBacking();
    }

    if (totalDiffFrames > diffLastDrawnFrame) {
      const pSpec = post.specU8;
      const bSpec = base.specU8;
      const pMaxF = postSafeFrames - 1;
      const bMaxF = basalSafeFrames - 1;
      const pHop = post.hopSec;
      const bHop = base.hopSec;
      const invDiffScale = DIFF_LUT_CENTER / DIFF_DB_RANGE;

      for (let c = diffLastDrawnFrame; c < totalDiffFrames; c++) {
        const t = c * diffHopSec;

        let pf = t / pHop;
        if (pf < 0) pf = 0;
        else if (pf > pMaxF) pf = pMaxF;
        const pf0 = pf | 0;
        const pf1 = pf0 < pMaxF ? pf0 + 1 : pMaxF;
        const ptFrac = pf - pf0;
        const pBase0 = pf0 * postBins;
        const pBase1 = pf1 * postBins;
        const pHasTimeInterp = ptFrac > 1e-6 && pf1 !== pf0;

        let bf = t / bHop;
        if (bf < 0) bf = 0;
        else if (bf > bMaxF) bf = bMaxF;
        const bf0 = bf | 0;
        const bf1 = bf0 < bMaxF ? bf0 + 1 : bMaxF;
        const btFrac = bf - bf0;
        const bBase0 = bf0 * basalBins;
        const bBase1 = bf1 * basalBins;
        const bHasTimeInterp = btFrac > 1e-6 && bf1 !== bf0;

        for (let y = 0; y < BACKING_HEIGHT; y++) {
          const pr0 = diffPostRowBin0[y];
          const pr1 = diffPostRowBin1[y];
          const prf = diffPostRowFrac[y];
          const pv00 = pSpec[pBase0 + pr0];
          const ps0 = prf === 0 ? pv00 : pv00 + (pSpec[pBase0 + pr1] - pv00) * prf;
          let postU8 = ps0;
          if (pHasTimeInterp) {
            const pv10 = pSpec[pBase1 + pr0];
            const ps1 = prf === 0 ? pv10 : pv10 + (pSpec[pBase1 + pr1] - pv10) * prf;
            postU8 = ps0 + (ps1 - ps0) * ptFrac;
          }

          const br0 = diffBasalRowBin0[y];
          const br1 = diffBasalRowBin1[y];
          const brf = diffBasalRowFrac[y];
          const bv00 = bSpec[bBase0 + br0];
          const bs0 = brf === 0 ? bv00 : bv00 + (bSpec[bBase0 + br1] - bv00) * brf;
          let basalU8 = bs0;
          if (bHasTimeInterp) {
            const bv10 = bSpec[bBase1 + br0];
            const bs1 = brf === 0 ? bv10 : bv10 + (bSpec[bBase1 + br1] - bv10) * brf;
            basalU8 = bs0 + (bs1 - bs0) * btFrac;
          }

          const deltaDb = (postU8 - basalU8) * U8_TO_DB_SCALE;
          let lutIdx = Math.round(DIFF_LUT_CENTER + deltaDb * invDiffScale);
          if (lutIdx < 0) lutIdx = 0;
          else if (lutIdx >= DIFF_LUT_SIZE) lutIdx = DIFF_LUT_SIZE - 1;
          colU32[y] = DIFF_LUT_U32[lutIdx];
        }
        diffCtx.putImageData(colImageData, c, 0);
      }
      diffLastDrawnFrame = totalDiffFrames;
    }

    return diffLastDrawnFrame;
  }

  function getEffectiveMode() {
    const base = store.state.session?.baselineStft;
    if (!hasValidBaseline(base)) {
      return 'single';
    }
    const requested = store.state.ui?.spectrogramMode || 'auto';
    if (requested === 'dual' || requested === 'diff' || requested === 'post' || requested === 'basal') {
      return requested;
    }
    const hasSecondTake =
      base.takeId !== undefined &&
      base.takeId !== null &&
      store.state.capture.sessionId !== base.takeId;
    if (store.state.ui?.compareMode === true || hasSecondTake) {
      return 'dual';
    }
    return 'single';
  }

  function getBasalShortLabel(base, maxLen = 18) {
    const snap = store.state.session?.baselineSnapshot;
    const raw =
      base?.label ||
      snap?.provenance?.fileName ||
      snap?.provenance?.recordName ||
      snap?.provenance?.sourceLabel ||
      'Referencia';
    return truncateLabel(raw, maxLen) || 'Referencia';
  }

  function getPostShortLabel(maxLen = 18) {
    const canonical = store.state.source?.canonicalAudio;
    const snap = store.state.session?.currentSnapshot;
    const raw =
      canonical?.metadata?.fileName ||
      canonical?.metadata?.title ||
      canonical?.metadata?.recordLabel ||
      canonical?.fileName ||
      snap?.provenance?.fileName ||
      snap?.provenance?.sourceLabel ||
      (store.state.source?.sourceType === 'microphone'
        ? store.state.audio?.deviceLabel || 'Micrófono'
        : 'Toma activa');
    return truncateLabel(raw, maxLen) || 'Toma activa';
  }

  /**
   * Geometría determinística de las regiones interactivas (compartida entre render e interacción).
   */
  function getLayoutRegions(w, h) {
    const mode = getEffectiveMode();
    const hasBasal = hasValidBaseline(store.state.session?.baselineStft);
    const totalPlotW = Math.max(10, Math.floor(w - PAD_L - PAD_R));
    const totalPlotH = Math.max(10, Math.floor(h - PAD_T - PAD_B));

    if (mode === 'dual' && hasBasal) {
      if (w >= DUAL_COLUMNS_MIN_WIDTH) {
        const basalRange = resolveFreqRange('basal');
        const postRange = resolveFreqRange('post');
        const separateYAxis =
          Math.abs(basalRange.fMax - postRange.fMax) >= 10 ||
          Math.abs(basalRange.fMin - postRange.fMin) >= 10;
        const activeGap = separateYAxis ? COL_GAP_DUAL_AXIS : COL_GAP;
        const leftW = Math.max(20, Math.floor((totalPlotW - activeGap) / 2));
        const rightW = Math.max(20, totalPlotW - activeGap - leftW);
        return {
          mode,
          dualLayout: 'columns',
          separateYAxis,
          activeGap,
          regions: [
            {
              target: 'basal',
              x: PAD_L,
              y: PAD_T,
              w: leftW,
              h: totalPlotH,
              win: getTimeWindow('basal')
            },
            {
              target: 'post',
              x: PAD_L + leftW + activeGap,
              y: PAD_T,
              w: rightW,
              h: totalPlotH,
              win: getTimeWindow('post')
            }
          ]
        };
      }
      const topH = Math.max(24, Math.floor((totalPlotH - STACK_GAP) / 2));
      const botH = Math.max(24, totalPlotH - topH - STACK_GAP);
      return {
        mode,
        dualLayout: 'stacked',
        regions: [
          {
            target: 'basal',
            x: PAD_L,
            y: PAD_T,
            w: totalPlotW,
            h: topH,
            win: getTimeWindow('basal')
          },
          {
            target: 'post',
            x: PAD_L,
            y: PAD_T + topH + STACK_GAP,
            w: totalPlotW,
            h: botH,
            win: getTimeWindow('post')
          }
        ]
      };
    }

    if (mode === 'basal' && hasBasal) {
      return {
        mode,
        dualLayout: null,
        regions: [
          {
            target: 'basal',
            x: PAD_L,
            y: PAD_T,
            w: totalPlotW,
            h: totalPlotH,
            win: getTimeWindow('basal')
          }
        ]
      };
    }

    if (mode === 'diff' && hasBasal) {
      return {
        mode,
        dualLayout: null,
        regions: [
          {
            target: 'diff',
            x: PAD_L,
            y: PAD_T,
            w: totalPlotW,
            h: totalPlotH,
            win: getTimeWindow('post')
          }
        ]
      };
    }

    return {
      mode,
      dualLayout: null,
      regions: [
        {
          target: 'post',
          x: PAD_L,
          y: PAD_T,
          w: totalPlotW,
          h: totalPlotH,
          win: getTimeWindow('post')
        }
      ]
    };
  }

  function findRegionAt(localX, localY, rectW, rectH) {
    const layout = getLayoutRegions(rectW, rectH);
    const regions = layout.regions;
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (localX >= r.x && localX <= r.x + r.w && localY >= r.y && localY <= r.y + r.h) {
        return r;
      }
    }
    // Fallback al más cercano si el clic cae en margen/separador
    let best = regions[0];
    let bestDist = Infinity;
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      const dx = localX < r.x ? r.x - localX : localX > r.x + r.w ? localX - (r.x + r.w) : 0;
      const dy = localY < r.y ? r.y - localY : localY > r.y + r.h ? localY - (r.y + r.h) : 0;
      const dist = dx + dy;
      if (dist < bestDist) {
        bestDist = dist;
        best = r;
      }
    }
    return best;
  }

  function canScrubRegion(region) {
    if (!region || store.state.system.status === FSM_STATES.ACQUIRING) return false;
    return region.win.totalDuration > 0;
  }

  function seekWithFrozenDrag(clientX) {
    if (!frozenDrag) return;
    const rect = canvas.getBoundingClientRect();
    const localX = clientX - rect.left;
    const rel = Math.max(0, Math.min(1, (localX - frozenDrag.x) / Math.max(1, frozenDrag.w)));
    const span = Math.max(1e-4, frozenDrag.winEnd - frozenDrag.winStart);
    const t = Math.max(0, Math.min(frozenDrag.maxT, frozenDrag.winStart + rel * span));

    if (frozenDrag.target === 'basal') {
      if (typeof store.setBasalCursorTime === 'function') {
        store.setBasalCursorTime(t);
      } else {
        store.state.capture.basalCursorTime = t;
      }
      render();
      return;
    }

    if (typeof onSeek === 'function') {
      onSeek(t);
    } else {
      store.setCursorTime(t);
    }

    if (Math.abs(store.state.capture.cursorTime - t) > 1e-3 && t <= frozenDrag.maxT) {
      store.state.capture.cursorTime = t;
      render();
    }
  }

  function handlePointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const region = findRegionAt(localX, localY, rect.width, rect.height);
    if (!canScrubRegion(region)) return;

    frozenDrag = {
      target: region.target,
      x: region.x,
      w: region.w,
      winStart: region.win.start,
      winEnd: region.win.end,
      maxT: region.win.totalDuration
    };
    isDragging = true;
    activePointerId = e.pointerId;
    if (typeof canvas.setPointerCapture === 'function') {
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {
        // Ignorar en eventos sintéticos
      }
    }
    seekWithFrozenDrag(e.clientX);
  }

  function handlePointerMove(e) {
    if (!isDragging || e.pointerId !== activePointerId) return;
    if (store.state.system.status === FSM_STATES.ACQUIRING) {
      endDrag(e.pointerId);
      return;
    }
    seekWithFrozenDrag(e.clientX);
  }

  function endDrag(pointerId) {
    if (!isDragging || (pointerId !== undefined && pointerId !== activePointerId)) return;
    if (
      activePointerId !== null &&
      typeof canvas.hasPointerCapture === 'function' &&
      canvas.hasPointerCapture(activePointerId)
    ) {
      try {
        canvas.releasePointerCapture(activePointerId);
      } catch (_) {
        // Ignorar
      }
    }
    isDragging = false;
    activePointerId = null;
    frozenDrag = null;
    render();
  }

  function handlePointerUp(e) {
    endDrag(e.pointerId);
  }

  function handlePointerCancel(e) {
    endDrag(e.pointerId);
  }

  function handleWheel(e) {
    if (typeof store.updateTimeScale !== 'function') return;
    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const region = findRegionAt(localX, localY, rect.width, rect.height);
    if (!region || region.win.totalDuration <= 0) return;

    e.preventDefault();
    const rel = Math.max(0, Math.min(1, (localX - region.x) / Math.max(1, region.w)));
    const anchorSec = region.win.start + rel * region.win.span;
    const target = region.target === 'basal' ? 'basal' : 'post';
    const action = e.deltaY < 0 ? 'zoomIn' : 'zoomOut';
    store.updateTimeScale(action, { target, anchorSec });
    render();
  }

  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', handlePointerUp);
  canvas.addEventListener('pointercancel', handlePointerCancel);
  canvas.addEventListener('wheel', handleWheel, { passive: false });

  // =========================================================================
  // HELPERS DE DIBUJO (MODULARES Y ADAPTABLES A CUALQUIER COLUMNA/BANDA)
  // =========================================================================

  function drawBackingRegion(backing, validFrames, hopSec, win, plotX, bandY, plotW, bandH, segmentStartSec = 0) {
    if (validFrames <= 0 || hopSec <= 0) return;
    const segStart = Number.isFinite(segmentStartSec) && segmentStartSec >= 0 ? segmentStartSec : 0;
    const backingEnd = segStart + validFrames * hopSec;
    const visStart = Math.max(win.start, segStart);
    const visEnd = Math.min(win.end, backingEnd);
    if (visEnd <= visStart) return;

    const srcStart = Math.max(0, (visStart - segStart) / hopSec);
    const srcEnd = Math.min(validFrames, (visEnd - segStart) / hopSec);
    const srcW = srcEnd - srcStart;
    if (srcW <= 0) return;

    const dstX = plotX + ((visStart - win.start) / win.span) * plotW;
    const dstW = ((visEnd - visStart) / win.span) * plotW;

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(
      backing,
      srcStart,
      0,
      srcW,
      BACKING_HEIGHT,
      dstX,
      bandY,
      dstW,
      bandH
    );
  }

  /**
   * Sombrea con discreción las zonas visibles fuera del segmento STFT cargado
   * (ej. audio de 30 s con segmento STFT activo en 0–12 s o 10–22 s).
   */
  function drawOutOfSegmentShading(win, plotX, bandY, plotW, bandH, borderAccent) {
    if (win.totalDuration <= 0) return;
    const segStart = win.segmentStartSec;
    const segEnd = win.segmentEndSec;
    const hasPartialStft = segStart > 0.05 || (segEnd > segStart && win.totalDuration - segEnd > 0.25);
    if (!hasPartialStft) return;

    const shadeRanges = [];
    if (segStart > win.start) {
      const a = Math.max(win.start, 0);
      const b = Math.min(win.end, segStart);
      if (b > a) shadeRanges.push([a, b]);
    }
    if (segEnd < win.end) {
      const a = Math.max(win.start, segEnd);
      const b = Math.min(win.end, win.totalDuration);
      if (b > a) shadeRanges.push([a, b]);
    }

    for (let i = 0; i < shadeRanges.length; i++) {
      const [rStart, rEnd] = shadeRanges[i];
      const rx0 = plotX + ((rStart - win.start) / win.span) * plotW;
      const rx1 = plotX + ((rEnd - win.start) / win.span) * plotW;
      const rw = rx1 - rx0;
      if (rw < 2) continue;

      ctx.fillStyle = 'rgba(12, 18, 34, 0.58)';
      ctx.fillRect(rx0, bandY, rw, bandH);

      if (rw >= 72 && bandH >= 48) {
        ctx.save();
        ctx.font = '8.5px Consolas, monospace';
        ctx.fillStyle = 'rgba(159, 179, 204, 0.62)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const lbl = rw >= 130
          ? `STFT cargado: ${formatSec(segStart)}–${formatSec(segEnd)}`
          : 'Fuera de STFT';
        ctx.fillText(lbl, rx0 + rw * 0.5, bandY + bandH * 0.5);
        ctx.restore();
      }
    }

    // Límites punteados discretos del tramo STFT cargado
    ctx.save();
    ctx.strokeStyle = borderAccent;
    ctx.lineWidth = 1;
    ctx.setLineDash(DASH_PATTERN);
    ctx.beginPath();
    if (segStart > win.start && segStart < win.end) {
      const sx = Math.round(plotX + ((segStart - win.start) / win.span) * plotW) + 0.5;
      ctx.moveTo(sx, bandY);
      ctx.lineTo(sx, bandY + bandH);
    }
    if (segEnd > win.start && segEnd < win.end) {
      const ex = Math.round(plotX + ((segEnd - win.start) / win.span) * plotW) + 0.5;
      ctx.moveTo(ex, bandY);
      ctx.lineTo(ex, bandY + bandH);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawBandGrid(plotX, plotW, bandY, bandH, yTicks, xTicks, win, strokeStyle, fMin = F_MIN, fMax = F_MAX) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < yTicks.length; i++) {
      const y = Math.round(freqToYInRange(yTicks[i], fMin, fMax, bandY, bandH)) + 0.5;
      ctx.moveTo(plotX, y);
      ctx.lineTo(plotX + plotW, y);
    }
    for (let i = 0; i < xTicks.length; i++) {
      const rel = (xTicks[i].value - win.start) / win.span;
      if (rel < -1e-4 || rel > 1 + 1e-4) continue;
      const x = Math.round(plotX + rel * plotW) + 0.5;
      ctx.moveTo(x, bandY);
      ctx.lineTo(x, bandY + bandH);
    }
    ctx.stroke();
  }

  function drawDurationMarker(recDur, win, plotX, plotW, bandY, bandH, strokeStyle) {
    if (
      recDur > 0 &&
      win.totalDuration > 0 &&
      recDur < win.end - 0.02 &&
      recDur > win.start + 0.02 &&
      Math.abs(recDur - win.segmentEndSec) > 0.05
    ) {
      const recX = Math.round(plotX + ((recDur - win.start) / win.span) * plotW) + 0.5;
      ctx.save();
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 1;
      ctx.setLineDash(DASH_PATTERN);
      ctx.beginPath();
      ctx.moveTo(recX, bandY);
      ctx.lineTo(recX, bandY + bandH);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawYAxisTicks(bandY, bandH, ticks, color, fMin = F_MIN, fMax = F_MAX, rightEdgeX = PAD_L - 5) {
    ctx.fillStyle = color;
    ctx.font = '9.5px Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < ticks.length; i++) {
      const y = freqToYInRange(ticks[i], fMin, fMax, bandY, bandH);
      if (y < bandY - 2 || y > bandY + bandH + 2) continue;
      ctx.fillText(String(ticks[i]), rightEdgeX, y);
    }
  }

  function drawXAxisTicks(plotX, plotW, yTop, win, xTicks, fontPx = 9.5) {
    if (!xTicks || xTicks.length === 0) return;
    ctx.fillStyle = '#8b9bb4';
    ctx.font = `${fontPx}px Consolas, monospace`;
    ctx.textBaseline = 'top';

    const first = xTicks[0];
    const last = xTicks[xTicks.length - 1];
    const firstW = ctx.measureText(first.label).width;
    const lastW = ctx.measureText(last.label).width;
    const xEnd = plotX + plotW;

    // Primer tick alineado a la izquierda
    ctx.textAlign = 'left';
    ctx.fillText(first.label, plotX, yTop);
    let lastRightPx = plotX + firstW + 8;

    // Último tick alineado a la derecha (si cabe sin colisionar con el primero)
    const canDrawLast = xTicks.length > 1 && xEnd - lastW >= plotX + firstW + 4;
    const rightLimitPx = canDrawLast ? xEnd - lastW - 8 : xEnd;

    // Ticks intermedios centrados con protección estricta anticolisión
    ctx.textAlign = 'center';
    for (let i = 1; i < xTicks.length - 1; i++) {
      const tk = xTicks[i];
      const x = plotX + ((tk.value - win.start) / win.span) * plotW;
      const tw = ctx.measureText(tk.label).width;
      if (x - tw * 0.5 >= lastRightPx && x + tw * 0.5 <= rightLimitPx) {
        ctx.fillText(tk.label, x, yTop);
        lastRightPx = x + tw * 0.5 + 8;
      }
    }

    if (canDrawLast) {
      ctx.textAlign = 'right';
      ctx.fillText(last.label, xEnd, yTop);
    }
  }

  function drawCursorLine(cursorTime, win, plotX, plotW, topY, totalH, color = '#00ff9d') {
    if (cursorTime < win.start - 1e-4 || cursorTime > win.end + 1e-4) return null;
    const curX = Math.max(plotX, Math.min(plotX + plotW, plotX + ((cursorTime - win.start) / win.span) * plotW));
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(curX, topY);
    ctx.lineTo(curX, topY + totalH);
    ctx.stroke();
    return curX;
  }

  /**
   * Dibuja marcadores sutiles de los primeros `visibleHarmonics` armónicos reales
   * en el cursor temporal con anticolisión vertical (>= 11 px).
   */
  function drawCursorHarmonics(
    frame,
    visibleHarmonics,
    curX,
    plotX,
    plotW,
    bandY,
    bandH,
    dotColor,
    labelColor,
    fMin = F_MIN,
    fMax = F_MAX
  ) {
    if (curX === null || !frame || !frame.isVoiced) return;

    const rawHarmonics = Array.isArray(frame.harmonics) ? frame.harmonics : null;
    if (!rawHarmonics || rawHarmonics.length === 0) return;

    const limit = Math.min(rawHarmonics.length, Math.max(1, visibleHarmonics));
    const placeLeft = curX > plotX + plotW - 32;
    const labelX = placeLeft ? curX - 6 : curX + 6;
    const minLabelY = bandY + 22; // evitar superposición con el badge superior
    const maxLabelY = bandY + bandH - 6;

    ctx.save();
    ctx.font = '8.5px Consolas, monospace';
    ctx.textAlign = placeLeft ? 'right' : 'left';
    ctx.textBaseline = 'middle';

    let lastLabelY = Infinity;
    for (let i = 0; i < limit; i++) {
      const hm = rawHarmonics[i];
      if (!hm || hm.valid === false || !Number.isFinite(hm.freq)) continue;
      if (hm.freq < fMin || hm.freq > fMax) continue;

      const y = freqToYInRange(hm.freq, fMin, fMax, bandY, bandH);
      if (y < bandY + 1 || y > bandY + bandH - 1) continue;

      // Guía horizontal muy sutil del armónico dentro del plot
      ctx.save();
      ctx.strokeStyle = dotColor;
      ctx.globalAlpha = 0.16;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotX, Math.round(y) + 0.5);
      ctx.lineTo(plotX + plotW, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.restore();

      // Tick horizontal + punto en el cursor
      ctx.strokeStyle = dotColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.max(plotX, curX - 5), y);
      ctx.lineTo(Math.min(plotX + plotW, curX + 5), y);
      ctx.stroke();

      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(curX, y, 2.2, 0, Math.PI * 2);
      ctx.fill();

      // Etiqueta H1..Hk con anticolisión vertical >= 11 px (sin duplicados)
      if (Math.abs(lastLabelY - y) >= 11 && y >= minLabelY && y <= maxLabelY) {
        const kNum = Number.isFinite(hm.k) ? hm.k : i + 1;
        const lbl = `H${kNum}`;
        const tw = ctx.measureText(lbl).width;
        const bx = placeLeft ? labelX - tw - 2 : labelX - 2;
        ctx.fillStyle = 'rgba(4, 7, 16, 0.78)';
        ctx.fillRect(bx, y - 5, tw + 4, 10);
        ctx.fillStyle = labelColor;
        ctx.fillText(lbl, labelX, y + 0.5);
        lastLabelY = y;
      }
    }
    ctx.restore();
  }

  function drawBadge(x, y, text, dotColor, borderColor, textColor, maxWidth) {
    ctx.font = '9.5px Consolas, monospace';
    const padX = 5;
    const dotSpace = dotColor ? 8 : 0;
    const boxH = 15;
    let display = text;
    let textW = ctx.measureText(display).width;
    if (maxWidth > 24 && textW + padX * 2 + dotSpace > maxWidth) {
      while (display.length > 5 && ctx.measureText(display + '…').width + padX * 2 + dotSpace > maxWidth) {
        display = display.slice(0, -1);
      }
      display += '…';
      textW = ctx.measureText(display).width;
    }
    const boxW = Math.ceil(textW + padX * 2 + dotSpace);

    ctx.fillStyle = 'rgba(4, 7, 16, 0.82)';
    ctx.fillRect(x, y, boxW, boxH);
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, boxW - 1, boxH - 1);

    if (dotColor) {
      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(x + padX + 2.5, y + boxH * 0.5, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = textColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(display, x + padX + dotSpace, y + boxH * 0.5 + 0.5);
    return boxW;
  }

  function drawRightLegendPill(rightX, y, text, leftLimitX, plotW) {
    if (plotW < 230) return false;
    ctx.font = '9px Consolas, monospace';
    const padX = 6;
    const boxH = 15;
    const textW = ctx.measureText(text).width;
    const boxW = Math.ceil(textW + padX * 2);
    const x = rightX - boxW;
    if (x < leftLimitX + 6) return false;

    ctx.fillStyle = 'rgba(4, 7, 16, 0.78)';
    ctx.fillRect(x, y, boxW, boxH);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, boxW - 1, boxH - 1);

    ctx.fillStyle = '#9fb3cc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + padX, y + boxH * 0.5 + 0.5);
    return true;
  }

  function drawDiffColorbarLegend(rightX, y, leftLimitX, plotW) {
    if (plotW < 230) return false;
    ctx.font = '9px Consolas, monospace';
    const leftTxt = '−24';
    const rightTxt = '+24 dB';
    const wLeft = ctx.measureText(leftTxt).width;
    const wRight = ctx.measureText(rightTxt).width;
    const barW = 54;
    const barH = 6;
    const padX = 6;
    const gap = 4;
    const boxH = 15;
    const boxW = Math.ceil(padX * 2 + wLeft + gap + barW + gap + wRight);
    const x = rightX - boxW;
    if (x < leftLimitX + 6) return false;

    ctx.fillStyle = 'rgba(4, 7, 16, 0.82)';
    ctx.fillRect(x, y, boxW, boxH);
    ctx.strokeStyle = 'rgba(255, 184, 0, 0.32)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, boxW - 1, boxH - 1);

    const cy = y + boxH * 0.5 + 0.5;
    ctx.fillStyle = '#7ce8ff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(leftTxt, x + padX, cy);

    const barX = x + padX + wLeft + gap;
    const barY = y + Math.floor((boxH - barH) * 0.5);
    const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    grad.addColorStop(0.0, '#aff8ff');
    grad.addColorStop(0.25, '#0098e1');
    grad.addColorStop(0.5, '#070a14');
    grad.addColorStop(0.75, '#eb4474');
    grad.addColorStop(1.0, '#ffe28c');
    ctx.fillStyle = grad;
    ctx.fillRect(barX, barY, barW, barH);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

    ctx.fillStyle = '#ffd670';
    ctx.fillText(rightTxt, barX + barW + gap, cy);
    return true;
  }

  function drawCenterNotice(plotX, plotW, bandY, bandH, text, color) {
    ctx.fillStyle = color;
    ctx.font = '9.5px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, plotX + plotW * 0.5, bandY + bandH * 0.5);
  }

  function getMaxTicksForWidth(plotW) {
    return Math.max(3, Math.min(8, Math.floor(plotW / 54) + 1));
  }

  function formatColumnBadge(prefix, shortName, durSec, fs, plotW) {
    if (plotW < 185) {
      return `${prefix} · ${formatSec(durSec)}`;
    }
    if (plotW < 270) {
      return `${prefix} · ${shortName} · ${formatSec(durSec)}`;
    }
    return `${prefix} · ${shortName} · ${formatSec(durSec)} · ${formatKhz(fs)}`;
  }

  function getPostFrameIfInSegment(cursorTime, win) {
    if (win.totalDuration <= 0 || postLastDrawnFrame <= 0) return null;
    if (cursorTime < win.segmentStartSec - 0.02 || cursorTime > win.segmentEndSec + 0.02) {
      return null;
    }
    const localTime = Math.max(0, cursorTime - win.segmentStartSec);
    return store.getFrameAt(localTime, scratchSpecDb, scratchEnvDb);
  }

  function getBasalFrameIfInSegment(cursorTime, win) {
    if (win.totalDuration <= 0 || basalLastDrawnFrame <= 0) return null;
    if (cursorTime < win.segmentStartSec - 0.02 || cursorTime > win.segmentEndSec + 0.02) {
      return null;
    }
    if (typeof store.getBasalFrameAt === 'function') {
      const localTime = Math.max(0, cursorTime - win.segmentStartSec);
      return store.getBasalFrameAt(localTime);
    }
    return null;
  }

  // =========================================================================
  // RENDER PRINCIPAL
  // =========================================================================

  function render() {
    const postRange = resolveFreqRange('post');
    const basalRange = resolveFreqRange('basal');
    const diffRange = {
      fMin: Math.min(postRange.fMin, basalRange.fMin),
      fMax: Math.max(postRange.fMax, basalRange.fMax)
    };

    ensurePostBackingSynced(postRange);
    paintNewPostColumns();
    const hasBasal = ensureBasalBackingSynced(basalRange);
    const mode = getEffectiveMode();

    let diffFrames = 0;
    if (mode === 'diff' && hasBasal) {
      diffFrames = ensureDiffBackingSynced(diffRange);
    }

    const { w, h, dpr } = fitCanvas(canvas);
    ctx.save();
    ctx.scale(dpr, dpr);

    const layout = getLayoutRegions(w, h);
    const cursorTime = store.state.capture.cursorTime;
    const basalCursorTime = Number.isFinite(store.state.capture.basalCursorTime)
      ? store.state.capture.basalCursorTime
      : cursorTime;
    const visibleHarmonics = Math.max(1, store.state.ui?.visibleHarmonics || 4);
    const stft = store.state.stft;
    const base = store.state.session?.baselineStft;
    const postStftDur = getPostStftDuration();
    const basalStftDur = getBasalStftDuration(base);
    const isVowelRef = isInterSubjectReferenceScope(store.state.session?.pairingInfo?.comparisonScope);
    const postCanonicalMeta = store.state.source?.canonicalAudio?.metadata || {};
    const postClinical =
      store.state.session?.pairingInfo?.clinicalTarget ||
      describeRecordingClinicalTarget(
        postCanonicalMeta.recordId || store.state.source?.canonicalAudio?.fileName || '',
        postCanonicalMeta.fileName || store.state.source?.canonicalAudio?.fileName || '',
        {
          estimatedVowel:
            store.state.acoustic?.formants?.vowelEstimate ||
            store.state.acoustic?.formants?.estimatedVowel ||
            null,
          group: postCanonicalMeta.group || null,
          pathology: postCanonicalMeta.pathology || null,
          vowel: postCanonicalMeta.vowel || null,
          corpus: postCanonicalMeta.corpus || null
        }
      );
    const shortUnitSuffix =
      postClinical?.unitKind === 'vocal' && postClinical?.targetUnit
        ? ` /${postClinical.targetUnit.toLowerCase()}/`
        : postClinical?.unitKind === 'consonante' && postClinical?.targetUnit
          ? ` /${postClinical.targetUnit}/`
          : postClinical?.unitKind === 'letra' && postClinical?.targetUnit
            ? ` ${postClinical.targetUnit}`
            : postClinical?.acousticVowelEstimate
              ? ` est./${postClinical.acousticVowelEstimate}/`
              : '';
    const shortAltTag =
      postClinical?.alterationType === 'PARKINSON'
        ? 'EP'
        : postClinical?.alterationType === 'DYSARTHRIA'
          ? 'DISARTRIA'
          : postClinical?.alterationType === 'PHONOLOGICAL_OMISSION'
            ? 'OMISIÓN'
            : postClinical?.alterationType === 'PHONOLOGICAL_SUBSTITUTION'
              ? 'SUSTITUCIÓN'
              : postClinical?.alterationType === 'HEALTHY_CONTROL'
                ? 'SANO'
                : isVowelRef
                  ? 'ALTERADA'
                  : 'POST';
    const basalRoleTag = isVowelRef ? `REF. SANA${shortUnitSuffix}` : 'BASAL';
    const postRoleTag = `${shortAltTag}${shortUnitSuffix}`.trim();

    const fmtFreqPill = (range) =>
      range.isZoomed ? `${range.fMin}–${range.fMax} Hz` : '−80..0 dB';

    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, w, h);

    if (mode === 'dual' && hasBasal && layout.dualLayout === 'columns') {
      // ---------------------------------------------------------------------
      // MODO 'dual' EN 2 COLUMNAS (w >= 520 px): IZQUIERDA BASAL | DERECHA POST
      // ---------------------------------------------------------------------
      const leftReg = layout.regions[0];
      const rightReg = layout.regions[1];
      const basalWin = leftReg.win;
      const postWin = rightReg.win;
      const maxYTicks = leftReg.h >= 200 ? 8 : leftReg.h >= 120 ? 6 : 4;
      const basalYTicks = computeNiceFreqTicks(basalRange.fMin, basalRange.fMax, maxYTicks);
      const postYTicks = computeNiceFreqTicks(postRange.fMin, postRange.fMax, maxYTicks);
      const leftXTicks = computeNiceTicks(basalWin.start, basalWin.end, getMaxTicksForWidth(leftReg.w));
      const rightXTicks = computeNiceTicks(postWin.start, postWin.end, getMaxTicksForWidth(rightReg.w));

      // --- COLUMNA IZQUIERDA: BASAL ---
      drawBackingRegion(
        basalBackingCanvas,
        basalLastDrawnFrame,
        base.hopSec,
        basalWin,
        leftReg.x,
        leftReg.y,
        leftReg.w,
        leftReg.h,
        basalWin.segmentStartSec
      );
      drawOutOfSegmentShading(basalWin, leftReg.x, leftReg.y, leftReg.w, leftReg.h, 'rgba(138, 99, 255, 0.55)');
      drawBandGrid(
        leftReg.x,
        leftReg.w,
        leftReg.y,
        leftReg.h,
        basalYTicks,
        leftXTicks,
        basalWin,
        'rgba(138, 99, 255, 0.13)',
        basalRange.fMin,
        basalRange.fMax
      );
      drawDurationMarker(basalStftDur, basalWin, leftReg.x, leftReg.w, leftReg.y, leftReg.h, 'rgba(167, 139, 250, 0.60)');

      const basalCurX = drawCursorLine(basalCursorTime, basalWin, leftReg.x, leftReg.w, leftReg.y, leftReg.h, '#c4b5fd');
      const basalFrame = getBasalFrameIfInSegment(basalCursorTime, basalWin);
      drawCursorHarmonics(
        basalFrame,
        visibleHarmonics,
        basalCurX,
        leftReg.x,
        leftReg.w,
        leftReg.y,
        leftReg.h,
        '#c4b5fd',
        '#ede9fe',
        basalRange.fMin,
        basalRange.fMax
      );

      ctx.strokeStyle = '#8a63ff';
      ctx.lineWidth = 1;
      ctx.strokeRect(leftReg.x + 0.5, leftReg.y + 0.5, leftReg.w, leftReg.h);

      const basalNameLimit = leftReg.w < 230 ? 10 : leftReg.w < 320 ? 14 : 20;
      const basalBadge = formatColumnBadge(
        basalRoleTag,
        getBasalShortLabel(base, basalNameLimit),
        basalWin.totalDuration > 0 ? basalWin.totalDuration : basalStftDur,
        base.sampleRate,
        leftReg.w
      );
      const bW = drawBadge(
        leftReg.x + 5,
        leftReg.y + 4,
        basalBadge,
        '#a78bfa',
        'rgba(138, 99, 255, 0.55)',
        '#e2d9ff',
        Math.max(64, leftReg.w - 10)
      );
      drawRightLegendPill(
        leftReg.x + leftReg.w - 5,
        leftReg.y + 4,
        fmtFreqPill(basalRange),
        leftReg.x + 5 + bW,
        leftReg.w
      );

      // --- SEPARADOR VERTICAL LIMPIO ---
      const sepX = Math.round(leftReg.x + leftReg.w + (layout.separateYAxis ? 5 : COL_GAP * 0.5)) + 0.5;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sepX, leftReg.y);
      ctx.lineTo(sepX, leftReg.y + leftReg.h);
      ctx.stroke();

      // --- COLUMNA DERECHA: POST-TAREA ---
      drawBackingRegion(
        postBackingCanvas,
        postLastDrawnFrame,
        stft.hopSec,
        postWin,
        rightReg.x,
        rightReg.y,
        rightReg.w,
        rightReg.h,
        postWin.segmentStartSec
      );
      drawOutOfSegmentShading(postWin, rightReg.x, rightReg.y, rightReg.w, rightReg.h, 'rgba(0, 240, 255, 0.45)');
      drawBandGrid(
        rightReg.x,
        rightReg.w,
        rightReg.y,
        rightReg.h,
        postYTicks,
        rightXTicks,
        postWin,
        'rgba(0, 240, 255, 0.12)',
        postRange.fMin,
        postRange.fMax
      );
      drawDurationMarker(postStftDur, postWin, rightReg.x, rightReg.w, rightReg.y, rightReg.h, 'rgba(0, 240, 255, 0.42)');

      const postCurX = drawCursorLine(cursorTime, postWin, rightReg.x, rightReg.w, rightReg.y, rightReg.h, '#00ff9d');
      const postFrame = getPostFrameIfInSegment(cursorTime, postWin);
      drawCursorHarmonics(
        postFrame,
        visibleHarmonics,
        postCurX,
        rightReg.x,
        rightReg.w,
        rightReg.y,
        rightReg.h,
        '#00ff9d',
        '#d8fff0',
        postRange.fMin,
        postRange.fMax
      );

      ctx.strokeStyle = '#00f0ff';
      ctx.lineWidth = 1;
      ctx.strokeRect(rightReg.x + 0.5, rightReg.y + 0.5, rightReg.w, rightReg.h);

      const postNameLimit = rightReg.w < 230 ? 10 : rightReg.w < 320 ? 14 : 20;
      const postBadge = formatColumnBadge(
        postRoleTag,
        getPostShortLabel(postNameLimit),
        postWin.totalDuration > 0 ? postWin.totalDuration : postStftDur,
        stft.sampleRate,
        rightReg.w
      );
      const pW = drawBadge(
        rightReg.x + 5,
        rightReg.y + 4,
        postBadge,
        '#00f0ff',
        'rgba(0, 240, 255, 0.48)',
        '#d1faff',
        Math.max(64, rightReg.w - 10)
      );
      drawRightLegendPill(
        rightReg.x + rightReg.w - 5,
        rightReg.y + 4,
        fmtFreqPill(postRange),
        rightReg.x + 5 + pW,
        rightReg.w
      );

      if (postLastDrawnFrame === 0) {
        drawCenterNotice(
          rightReg.x,
          rightReg.w,
          rightReg.y,
          rightReg.h,
          'Esperando toma POST-TAREA…',
          'rgba(139, 155, 180, 0.72)'
        );
      }

      // Eje Y de BASAL a la izquierda; si POST tiene escala distinta por F0, eje Y propio de POST
      drawYAxisTicks(leftReg.y, leftReg.h, basalYTicks, layout.separateYAxis ? '#b3a3eb' : '#95a5bf', basalRange.fMin, basalRange.fMax, PAD_L - 5);
      if (layout.separateYAxis) {
        drawYAxisTicks(rightReg.y, rightReg.h, postYTicks, '#79d9e8', postRange.fMin, postRange.fMax, rightReg.x - 5);
      }
      const tickFontPx = leftReg.w < 240 ? 8.5 : 9.5;
      drawXAxisTicks(leftReg.x, leftReg.w, leftReg.y + leftReg.h + 5, basalWin, leftXTicks, tickFontPx);
      drawXAxisTicks(rightReg.x, rightReg.w, rightReg.y + rightReg.h + 5, postWin, rightXTicks, tickFontPx);
    } else if (mode === 'dual' && hasBasal) {
      // ---------------------------------------------------------------------
      // FALLBACK AUTOMÁTICO APILADO CUANDO w < 520 px
      // ---------------------------------------------------------------------
      const topReg = layout.regions[0];
      const botReg = layout.regions[1];
      const basalWin = topReg.win;
      const postWin = botReg.win;
      const stackTicksMax = topReg.h >= 90 ? 5 : 4;
      const basalYTicks = computeNiceFreqTicks(basalRange.fMin, basalRange.fMax, stackTicksMax);
      const postYTicks = computeNiceFreqTicks(postRange.fMin, postRange.fMax, stackTicksMax);
      const topXTicks = computeNiceTicks(basalWin.start, basalWin.end, getMaxTicksForWidth(topReg.w));
      const botXTicks = computeNiceTicks(postWin.start, postWin.end, getMaxTicksForWidth(botReg.w));

      // Banda superior: BASAL
      drawBackingRegion(
        basalBackingCanvas,
        basalLastDrawnFrame,
        base.hopSec,
        basalWin,
        topReg.x,
        topReg.y,
        topReg.w,
        topReg.h,
        basalWin.segmentStartSec
      );
      drawOutOfSegmentShading(basalWin, topReg.x, topReg.y, topReg.w, topReg.h, 'rgba(138, 99, 255, 0.55)');
      drawBandGrid(topReg.x, topReg.w, topReg.y, topReg.h, basalYTicks, topXTicks, basalWin, 'rgba(138, 99, 255, 0.13)', basalRange.fMin, basalRange.fMax);
      drawDurationMarker(basalStftDur, basalWin, topReg.x, topReg.w, topReg.y, topReg.h, 'rgba(167, 139, 250, 0.60)');

      const basalCurX = drawCursorLine(basalCursorTime, basalWin, topReg.x, topReg.w, topReg.y, topReg.h, '#c4b5fd');
      const basalFrame = getBasalFrameIfInSegment(basalCursorTime, basalWin);
      drawCursorHarmonics(basalFrame, visibleHarmonics, basalCurX, topReg.x, topReg.w, topReg.y, topReg.h, '#c4b5fd', '#ede9fe', basalRange.fMin, basalRange.fMax);

      ctx.strokeStyle = '#8a63ff';
      ctx.lineWidth = 1;
      ctx.strokeRect(topReg.x + 0.5, topReg.y + 0.5, topReg.w, topReg.h);

      const basalBadge = formatColumnBadge(
        basalRoleTag,
        getBasalShortLabel(base, 14),
        basalWin.totalDuration > 0 ? basalWin.totalDuration : basalStftDur,
        base.sampleRate,
        topReg.w
      );
      drawBadge(topReg.x + 5, topReg.y + 4, basalBadge, '#a78bfa', 'rgba(138, 99, 255, 0.52)', '#e2d9ff', Math.max(64, topReg.w - 10));
      drawYAxisTicks(topReg.y, topReg.h, basalYTicks, '#a198c9', basalRange.fMin, basalRange.fMax);
      drawXAxisTicks(topReg.x, topReg.w, topReg.y + topReg.h + 3, basalWin, topXTicks, 8.5);

      // Banda inferior: POST-TAREA
      drawBackingRegion(
        postBackingCanvas,
        postLastDrawnFrame,
        stft.hopSec,
        postWin,
        botReg.x,
        botReg.y,
        botReg.w,
        botReg.h,
        postWin.segmentStartSec
      );
      drawOutOfSegmentShading(postWin, botReg.x, botReg.y, botReg.w, botReg.h, 'rgba(0, 240, 255, 0.45)');
      drawBandGrid(botReg.x, botReg.w, botReg.y, botReg.h, postYTicks, botXTicks, postWin, 'rgba(0, 240, 255, 0.12)', postRange.fMin, postRange.fMax);
      drawDurationMarker(postStftDur, postWin, botReg.x, botReg.w, botReg.y, botReg.h, 'rgba(0, 240, 255, 0.42)');

      const postCurX = drawCursorLine(cursorTime, postWin, botReg.x, botReg.w, botReg.y, botReg.h, '#00ff9d');
      const postFrame = getPostFrameIfInSegment(cursorTime, postWin);
      drawCursorHarmonics(postFrame, visibleHarmonics, postCurX, botReg.x, botReg.w, botReg.y, botReg.h, '#00ff9d', '#d8fff0', postRange.fMin, postRange.fMax);

      ctx.strokeStyle = '#00f0ff';
      ctx.lineWidth = 1;
      ctx.strokeRect(botReg.x + 0.5, botReg.y + 0.5, botReg.w, botReg.h);

      const postBadge = formatColumnBadge(
        postRoleTag,
        getPostShortLabel(14),
        postWin.totalDuration > 0 ? postWin.totalDuration : postStftDur,
        stft.sampleRate,
        botReg.w
      );
      drawBadge(botReg.x + 5, botReg.y + 4, postBadge, '#00f0ff', 'rgba(0, 240, 255, 0.45)', '#d1faff', Math.max(64, botReg.w - 10));
      if (postLastDrawnFrame === 0) {
        drawCenterNotice(botReg.x, botReg.w, botReg.y, botReg.h, 'Esperando toma POST-TAREA…', 'rgba(139, 155, 180, 0.72)');
      }
      drawYAxisTicks(botReg.y, botReg.h, postYTicks, '#8b9bb4', postRange.fMin, postRange.fMax);
      drawXAxisTicks(botReg.x, botReg.w, botReg.y + botReg.h + 5, postWin, botXTicks, 8.5);
    } else if (mode === 'diff' && hasBasal) {
      // ---------------------------------------------------------------------
      // MODO 'diff': MAPA REAL DE DIFERENCIA ESPECTRAL (POST − BASAL en dB)
      // ---------------------------------------------------------------------
      const reg = layout.regions[0];
      const win = reg.win;
      const commonDur = Math.min(basalStftDur, postStftDur);
      const diffYTicks = computeNiceFreqTicks(diffRange.fMin, diffRange.fMax, reg.h >= 200 ? 8 : 5);
      const xTicks = computeNiceTicks(win.start, win.end, getMaxTicksForWidth(reg.w));

      if (diffFrames > 0 && diffHopSec > 0) {
        drawBackingRegion(diffBackingCanvas, diffFrames, diffHopSec, win, reg.x, reg.y, reg.w, reg.h, 0);
      }
      drawBandGrid(reg.x, reg.w, reg.y, reg.h, diffYTicks, xTicks, win, 'rgba(148, 163, 184, 0.13)', diffRange.fMin, diffRange.fMax);
      drawDurationMarker(commonDur, win, reg.x, reg.w, reg.y, reg.h, 'rgba(255, 184, 0, 0.55)');
      drawCursorLine(cursorTime, win, reg.x, reg.w, reg.y, reg.h, '#00ff9d');

      ctx.strokeStyle = 'rgba(255, 184, 0, 0.38)';
      ctx.lineWidth = 1;
      ctx.strokeRect(reg.x + 0.5, reg.y + 0.5, reg.w, reg.h);

      const fsNote =
        base.sampleRate && stft.sampleRate && Math.round(base.sampleRate) !== Math.round(stft.sampleRate)
          ? ` · ${formatKhz(base.sampleRate)}↔${formatKhz(stft.sampleRate)}`
          : '';
      const diffBadgeText =
        commonDur > 0
          ? `DIFF (POST − BASAL) · 0.0–${formatSec(commonDur)}${fsNote}`
          : 'DIFF (POST − BASAL) · Sin tramo común';
      const diffBadgeW = drawBadge(
        reg.x + 5,
        reg.y + 4,
        diffBadgeText,
        '#ffb800',
        'rgba(255, 184, 0, 0.42)',
        '#ffebb3',
        Math.max(80, reg.w - 12)
      );
      drawDiffColorbarLegend(reg.x + reg.w - 5, reg.y + 4, reg.x + 5 + diffBadgeW, reg.w);

      if (diffFrames === 0) {
        drawCenterNotice(
          reg.x,
          reg.w,
          reg.y,
          reg.h,
          'Grabe o cargue una toma POST-TAREA para calcular POST − BASAL (dB)',
          'rgba(159, 179, 204, 0.78)'
        );
      }

      drawYAxisTicks(reg.y, reg.h, diffYTicks, '#8b9bb4', diffRange.fMin, diffRange.fMax);
      drawXAxisTicks(reg.x, reg.w, reg.y + reg.h + 5, win, xTicks, 9.5);
    } else if (mode === 'basal' && hasBasal) {
      // ---------------------------------------------------------------------
      // MODO 'basal': VISTA INDIVIDUAL COMPLETA DE REFERENCIA BASAL
      // ---------------------------------------------------------------------
      const reg = layout.regions[0];
      const win = reg.win;
      const basalYTicks = computeNiceFreqTicks(basalRange.fMin, basalRange.fMax, reg.h >= 200 ? 8 : 5);
      const xTicks = computeNiceTicks(win.start, win.end, getMaxTicksForWidth(reg.w));

      drawBackingRegion(
        basalBackingCanvas,
        basalLastDrawnFrame,
        base.hopSec,
        win,
        reg.x,
        reg.y,
        reg.w,
        reg.h,
        win.segmentStartSec
      );
      drawOutOfSegmentShading(win, reg.x, reg.y, reg.w, reg.h, 'rgba(138, 99, 255, 0.55)');
      drawBandGrid(reg.x, reg.w, reg.y, reg.h, basalYTicks, xTicks, win, 'rgba(138, 99, 255, 0.13)', basalRange.fMin, basalRange.fMax);
      drawDurationMarker(basalStftDur, win, reg.x, reg.w, reg.y, reg.h, 'rgba(167, 139, 250, 0.65)');

      const basalCurX = drawCursorLine(basalCursorTime, win, reg.x, reg.w, reg.y, reg.h, '#c4b5fd');
      const basalFrame = getBasalFrameIfInSegment(basalCursorTime, win);
      drawCursorHarmonics(basalFrame, visibleHarmonics, basalCurX, reg.x, reg.w, reg.y, reg.h, '#c4b5fd', '#ede9fe', basalRange.fMin, basalRange.fMax);

      ctx.strokeStyle = '#8a63ff';
      ctx.lineWidth = 1;
      ctx.strokeRect(reg.x + 0.5, reg.y + 0.5, reg.w, reg.h);

      const basalBadgeText = formatColumnBadge(
        'BASAL',
        getBasalShortLabel(base, reg.w < 260 ? 12 : 22),
        win.totalDuration > 0 ? win.totalDuration : basalStftDur,
        base.sampleRate,
        reg.w
      );
      const bW = drawBadge(
        reg.x + 5,
        reg.y + 4,
        basalBadgeText,
        '#a78bfa',
        'rgba(138, 99, 255, 0.48)',
        '#e2d9ff',
        Math.max(80, reg.w - 12)
      );
      drawRightLegendPill(reg.x + reg.w - 5, reg.y + 4, fmtFreqPill(basalRange), reg.x + 5 + bW, reg.w);

      drawYAxisTicks(reg.y, reg.h, basalYTicks, '#a198c9', basalRange.fMin, basalRange.fMax);
      drawXAxisTicks(reg.x, reg.w, reg.y + reg.h + 5, win, xTicks, 9.5);
    } else {
      // ---------------------------------------------------------------------
      // MODOS 'single' / 'post': VISTA INDIVIDUAL COMPLETA DE TOMA ACTIVA
      // ---------------------------------------------------------------------
      const reg = layout.regions[0];
      const win = reg.win;
      const postYTicks = computeNiceFreqTicks(postRange.fMin, postRange.fMax, reg.h >= 200 ? 8 : 5);
      const xTicks = computeNiceTicks(win.start, win.end, getMaxTicksForWidth(reg.w));

      drawBackingRegion(
        postBackingCanvas,
        postLastDrawnFrame,
        stft.hopSec,
        win,
        reg.x,
        reg.y,
        reg.w,
        reg.h,
        win.segmentStartSec
      );
      drawOutOfSegmentShading(win, reg.x, reg.y, reg.w, reg.h, 'rgba(0, 240, 255, 0.45)');
      drawBandGrid(reg.x, reg.w, reg.y, reg.h, postYTicks, xTicks, win, 'rgba(0, 240, 255, 0.12)', postRange.fMin, postRange.fMax);
      drawDurationMarker(postStftDur, win, reg.x, reg.w, reg.y, reg.h, 'rgba(0, 240, 255, 0.36)');

      const postCurX = drawCursorLine(cursorTime, win, reg.x, reg.w, reg.y, reg.h, '#00ff9d');
      const postFrame = getPostFrameIfInSegment(cursorTime, win);
      drawCursorHarmonics(postFrame, visibleHarmonics, postCurX, reg.x, reg.w, reg.y, reg.h, '#00ff9d', '#d8fff0', postRange.fMin, postRange.fMax);

      ctx.strokeStyle = mode === 'post' ? '#00f0ff' : 'rgba(0, 240, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(reg.x + 0.5, reg.y + 0.5, reg.w, reg.h);

      if (mode === 'post' && hasBasal) {
        const postBadgeText = formatColumnBadge(
          'POST-TAREA',
          getPostShortLabel(reg.w < 260 ? 12 : 22),
          win.totalDuration > 0 ? win.totalDuration : postStftDur,
          stft.sampleRate,
          reg.w
        );
        const pW = drawBadge(
          reg.x + 5,
          reg.y + 4,
          postBadgeText,
          '#00f0ff',
          'rgba(0, 240, 255, 0.42)',
          '#d1faff',
          Math.max(80, reg.w - 12)
        );
        drawRightLegendPill(reg.x + reg.w - 5, reg.y + 4, fmtFreqPill(postRange), reg.x + 5 + pW, reg.w);
      } else if (postRange.isZoomed) {
        drawRightLegendPill(
          reg.x + reg.w - 5,
          reg.y + 4,
          `${postRange.fMin}–${postRange.fMax} Hz · H1–H${visibleHarmonics}`,
          reg.x + 5,
          reg.w
        );
      }

      drawYAxisTicks(reg.y, reg.h, postYTicks, '#8b9bb4', postRange.fMin, postRange.fMax);
      drawXAxisTicks(reg.x, reg.w, reg.y + reg.h + 5, win, xTicks, 9.5);
    }

    ctx.restore();
  }

  function reset() {
    postSessionId = -1;
    clearPostBacking();
    diffPostSessionId = -1;
    clearDiffBacking();
    if (!hasValidBaseline(store.state.session?.baselineStft)) {
      basalRef = null;
      basalSpecU8Ref = null;
      basalTakeId = null;
      basalSampleRate = 0;
      basalFrameCount = 0;
      basalNumBins = 0;
      clearBasalBacking();
    }
  }

  function destroy() {
    canvas.removeEventListener('pointerdown', handlePointerDown);
    canvas.removeEventListener('pointermove', handlePointerMove);
    canvas.removeEventListener('pointerup', handlePointerUp);
    canvas.removeEventListener('pointercancel', handlePointerCancel);
    canvas.removeEventListener('wheel', handleWheel);
  }

  return { render, reset, destroy, getEffectiveMode };
}

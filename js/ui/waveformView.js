/**
 * Vista de Forma de Onda temporal dinámica sobre Canvas 2D:
 * - Escala temporal real según duración del audio (1.8 s, 3 s, 5 s, 12 s, 30 s, etc.)
 *   sincronizada con postTimeScale (viewStartSec .. viewEndSec).
 * - Para archivos/BD con canonicalAudio.samples.workingMono: calcula picos reales min/max y
 *   clipping por columna directamente sobre [viewStartSec, viewEndSec] con caché sin mutar el audio.
 * - Resalta el segmento DSP activo [segmentStartSec, segmentEndSec] (violeta) y el segmento
 *   analizado store.state.analysis.segment (cian/verde).
 * - Para captura en vivo por micrófono: proyecta bufferRef.getWaveformColumns sobre la ventana real.
 * - Ticks X dinámicos sin recortes (primero 'left', último 'right') y scrubbing exacto.
 */
import { AUDIO_CONFIG, FSM_STATES } from '../config/constants.js';
import { fitCanvas } from './canvasUtils.js';
import { isInterSubjectReferenceScope } from '../audio/basalPostLinker.js';

const PAD_L = 44;
const PAD_R = 12;
const PAD_T = 6;
const PAD_B = 18;
const BG_COLOR = '#04060d';
const NICE_TIME_STEPS = Object.freeze([
  0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 15, 20, 30, 60, 120, 300
]);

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

function computeNiceTicks(startSec, endSec, maxTicks = 7) {
  const s = Number.isFinite(startSec) ? startSec : 0;
  const e = Number.isFinite(endSec) && endSec > s ? endSec : s + AUDIO_CONFIG.DURATION_SEC;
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

/**
 * @param {HTMLCanvasElement} canvas
 * @param {ReturnType<import('../state/store.js').createStore>} store
 * @param {(tSec: number) => void} [onSeek]
 */
export function createWaveformView(canvas, store, onSeek) {
  const ctx = canvas.getContext('2d');

  let isDragging = false;
  let activePointerId = null;

  // Caché de columnas calculadas desde canonicalAudio.samples.workingMono (0 alloc en scrub)
  let cacheSamplesRef = null;
  let cacheFs = 0;
  let cacheStart = -1;
  let cacheEnd = -1;
  let cacheCols = 0;
  let cacheMins = new Float32Array(0);
  let cacheMaxs = new Float32Array(0);
  let cacheClips = new Uint8Array(0);
  let cacheHasData = new Uint8Array(0);

  // Buffers reutilizables para proyección dinámica del buffer de micrófono y comparación dual BASAL
  let micMins = new Float32Array(0);
  let micMaxs = new Float32Array(0);
  let micClips = new Uint8Array(0);
  let micHasData = new Uint8Array(0);

  let dualBasalMins = new Float32Array(0);
  let dualBasalMaxs = new Float32Array(0);
  let dualBasalClips = new Uint8Array(0);
  let dualBasalHasData = new Uint8Array(0);
  let dualPostMins = new Float32Array(0);
  let dualPostMaxs = new Float32Array(0);
  let dualPostClips = new Uint8Array(0);
  let dualPostHasData = new Uint8Array(0);

  function computeWindowWaveformColumns(samples, fs, viewStart, viewEnd, cols, outMins, outMaxs, outClips, outHasData) {
    const totalLen = samples.length;
    const viewSpan = Math.max(1e-6, viewEnd - viewStart);
    const clipThr = AUDIO_CONFIG.CLIP_THRESHOLD;
    for (let i = 0; i < cols; i++) {
      const t0 = viewStart + (i / cols) * viewSpan;
      const t1 = viewStart + ((i + 1) / cols) * viewSpan;
      const s0 = Math.max(0, Math.floor(t0 * fs));
      if (s0 >= totalLen || t1 <= 0) {
        outMins[i] = 0;
        outMaxs[i] = 0;
        outClips[i] = 0;
        outHasData[i] = 0;
        continue;
      }
      const s1 = Math.min(totalLen, Math.max(s0 + 1, Math.ceil(t1 * fs)));
      let mn = samples[s0];
      let mx = mn;
      let clip = Math.abs(mn) >= clipThr ? 1 : 0;
      for (let s = s0 + 1; s < s1; s++) {
        const v = samples[s];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        if (!clip && (v >= clipThr || v <= -clipThr)) clip = 1;
      }
      outMins[i] = mn;
      outMaxs[i] = mx;
      outClips[i] = clip;
      outHasData[i] = 1;
    }
  }

  function getCanonicalInfo() {
    const canonical = store.state.source?.canonicalAudio;
    const samples = canonical?.samples?.workingMono;
    const fs = canonical?.originalSampleRate || canonical?.sampleRate || 0;
    if (samples && samples.length > 0 && Number.isFinite(fs) && fs > 0) {
      const dur = Number.isFinite(canonical.durationSeconds) && canonical.durationSeconds > 0
        ? canonical.durationSeconds
        : samples.length / fs;
      return { samples, fs, duration: dur };
    }
    return null;
  }

  function resolveTimeScale() {
    const ts = store.state.capture?.postTimeScale;
    const canonical = getCanonicalInfo();
    const recDur = Math.max(0, store.state.audio?.recordedDuration || 0);
    const defaultIdle = AUDIO_CONFIG.DURATION_SEC;

    let totalDuration = 0;
    if (ts && Number.isFinite(ts.totalDurationSec) && ts.totalDurationSec > 0) {
      totalDuration = ts.totalDurationSec;
    } else if (canonical) {
      totalDuration = canonical.duration;
    } else if (recDur > 0) {
      totalDuration = Math.max(recDur, 0.5);
    }

    if (totalDuration <= 0) {
      return {
        totalDuration: 0,
        viewStart: 0,
        viewEnd: defaultIdle,
        viewSpan: defaultIdle,
        segmentStart: 0,
        segmentEnd: 0,
        mode: 'idle',
        hasCanonical: Boolean(canonical)
      };
    }

    let viewStart = 0;
    let viewEnd = totalDuration;
    if (
      ts &&
      Number.isFinite(ts.viewStartSec) &&
      Number.isFinite(ts.viewEndSec) &&
      ts.viewEndSec > ts.viewStartSec
    ) {
      viewStart = Math.max(0, ts.viewStartSec);
      viewEnd = ts.viewEndSec;
    }

    let segmentStart = 0;
    let segmentEnd = Math.min(totalDuration, recDur > 0 ? recDur : totalDuration);
    if (ts && Number.isFinite(ts.segmentStartSec) && ts.segmentStartSec >= 0) {
      segmentStart = ts.segmentStartSec;
    } else if (Number.isFinite(store.state.source?.activeSegmentStartSec)) {
      segmentStart = Math.max(0, store.state.source.activeSegmentStartSec);
    }

    if (ts && Number.isFinite(ts.segmentEndSec) && ts.segmentEndSec > segmentStart) {
      segmentEnd = ts.segmentEndSec;
    } else if (
      Number.isFinite(store.state.source?.activeSegmentEndSec) &&
      store.state.source.activeSegmentEndSec > segmentStart
    ) {
      segmentEnd = store.state.source.activeSegmentEndSec;
    } else if (canonical) {
      segmentEnd = Math.min(totalDuration, segmentStart + AUDIO_CONFIG.DURATION_SEC);
    }

    return {
      totalDuration,
      viewStart,
      viewEnd,
      viewSpan: Math.max(1e-4, viewEnd - viewStart),
      segmentStart,
      segmentEnd,
      mode: (ts && ts.mode) || 'auto',
      hasCanonical: Boolean(canonical)
    };
  }

  function ensureCanonicalColumns(samples, fs, viewStart, viewEnd, cols) {
    if (
      cacheSamplesRef === samples &&
      cacheFs === fs &&
      Math.abs(cacheStart - viewStart) < 1e-6 &&
      Math.abs(cacheEnd - viewEnd) < 1e-6 &&
      cacheCols === cols
    ) {
      return;
    }

    if (cacheMins.length !== cols) {
      cacheMins = new Float32Array(cols);
      cacheMaxs = new Float32Array(cols);
      cacheClips = new Uint8Array(cols);
      cacheHasData = new Uint8Array(cols);
    }

    const totalLen = samples.length;
    const viewSpan = Math.max(1e-6, viewEnd - viewStart);
    const clipThr = AUDIO_CONFIG.CLIP_THRESHOLD;

    for (let i = 0; i < cols; i++) {
      const t0 = viewStart + (i / cols) * viewSpan;
      const t1 = viewStart + ((i + 1) / cols) * viewSpan;
      const s0 = Math.max(0, Math.floor(t0 * fs));
      if (s0 >= totalLen || t1 <= 0) {
        cacheMins[i] = 0;
        cacheMaxs[i] = 0;
        cacheClips[i] = 0;
        cacheHasData[i] = 0;
        continue;
      }
      const s1 = Math.min(totalLen, Math.max(s0 + 1, Math.ceil(t1 * fs)));
      let mn = samples[s0];
      let mx = mn;
      let clip = Math.abs(mn) >= clipThr ? 1 : 0;
      for (let s = s0 + 1; s < s1; s++) {
        const v = samples[s];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        if (!clip && (v >= clipThr || v <= -clipThr)) clip = 1;
      }
      cacheMins[i] = mn;
      cacheMaxs[i] = mx;
      cacheClips[i] = clip;
      cacheHasData[i] = 1;
    }

    cacheSamplesRef = samples;
    cacheFs = fs;
    cacheStart = viewStart;
    cacheEnd = viewEnd;
    cacheCols = cols;
  }

  function computeMicColumns(bufferRef, recDur, viewStart, viewEnd, cols) {
    if (micMins.length !== cols) {
      micMins = new Float32Array(cols);
      micMaxs = new Float32Array(cols);
      micClips = new Uint8Array(cols);
      micHasData = new Uint8Array(cols);
    } else {
      micHasData.fill(0);
      micClips.fill(0);
    }

    const bufCapDur = Number.isFinite(bufferRef.durationSec) && bufferRef.durationSec > 0
      ? bufferRef.durationSec
      : (store.state.capture.duration || AUDIO_CONFIG.DURATION_SEC);
    const viewSpan = Math.max(1e-4, viewEnd - viewStart);
    const desiredBufCols = Math.min(
      AUDIO_CONFIG.WAVEFORM_BINS,
      Math.max(cols, Math.ceil(cols * (bufCapDur / Math.max(0.25, viewSpan))))
    );
    const wf = bufferRef.getWaveformColumns(desiredBufCols);
    const mins = wf && (wf.mins || wf.min);
    const maxs = wf && (wf.maxs || wf.max);
    const clips = wf && (wf.clips || wf.clip);
    if (!mins || !maxs || mins.length === 0) return false;

    const totalBufCols = Math.min(mins.length, maxs.length);
    const reportedCols = Number.isFinite(wf.filledCols)
      ? wf.filledCols
      : Number.isFinite(wf.validCols)
        ? wf.validCols
        : Math.ceil((recDur / bufCapDur) * totalBufCols);
    const filledBufCols = Math.max(0, Math.min(totalBufCols, reportedCols));
    if (filledBufCols <= 0) return false;

    for (let i = 0; i < cols; i++) {
      const t0 = viewStart + (i / cols) * viewSpan;
      const t1 = viewStart + ((i + 1) / cols) * viewSpan;
      if (t0 >= recDur || t1 <= 0) continue;

      const b0 = Math.max(0, Math.floor((t0 / bufCapDur) * totalBufCols));
      const b1 = Math.min(filledBufCols, Math.max(b0 + 1, Math.ceil((t1 / bufCapDur) * totalBufCols)));
      if (b0 >= filledBufCols) continue;

      let mn = mins[b0];
      let mx = maxs[b0];
      let clip = clips && clips[b0] ? 1 : 0;
      for (let b = b0 + 1; b < b1; b++) {
        if (mins[b] < mn) mn = mins[b];
        if (maxs[b] > mx) mx = maxs[b];
        if (clips && clips[b]) clip = 1;
      }
      micMins[i] = mn;
      micMaxs[i] = mx;
      micClips[i] = clip;
      micHasData[i] = 1;
    }
    return true;
  }

  function isDualWaveformActive() {
    const basalCanon = store.state.session?.baselineCanonical;
    const hasBasalSamples = Boolean(basalCanon?.workingMono && basalCanon.workingMono.length > 0 && basalCanon.sampleRate > 0);
    if (!hasBasalSamples) return false;
    const mode = store.state.ui?.spectrogramMode || 'auto';
    if (mode === 'post') return false;
    return Boolean(store.state.ui?.compareMode || mode === 'dual' || mode === 'diff');
  }

  function resolveBasalTimeScale() {
    const basalCanon = store.state.session?.baselineCanonical;
    const ts = store.state.capture?.basalTimeScale;
    const baseDur =
      ts && Number.isFinite(ts.totalDurationSec) && ts.totalDurationSec > 0
        ? ts.totalDurationSec
        : basalCanon && Number.isFinite(basalCanon.durationSeconds) && basalCanon.durationSeconds > 0
          ? basalCanon.durationSeconds
          : 0;
    if (baseDur <= 0) return null;
    const viewStart = ts && Number.isFinite(ts.viewStartSec) ? Math.max(0, ts.viewStartSec) : 0;
    const viewEnd = ts && Number.isFinite(ts.viewEndSec) && ts.viewEndSec > viewStart ? ts.viewEndSec : baseDur;
    return {
      totalDuration: baseDur,
      viewStart,
      viewEnd,
      viewSpan: Math.max(1e-4, viewEnd - viewStart)
    };
  }

  function canScrub() {
    if (store.state.system.status === FSM_STATES.ACQUIRING) return false;
    const scale = resolveTimeScale();
    return scale.totalDuration > 0 || Boolean(resolveBasalTimeScale());
  }

  function seekFromClientX(clientX) {
    const rect = canvas.getBoundingClientRect();
    const localX = clientX - rect.left;

    if (isDualWaveformActive()) {
      const totalPlotW = Math.max(20, rect.width - PAD_L - PAD_R);
      const colGap = 12;
      const leftW = Math.floor((totalPlotW - colGap) * 0.5);
      const rightX = PAD_L + leftW + colGap;
      const rightW = totalPlotW - leftW - colGap;
      const basalScale = resolveBasalTimeScale();
      const postScale = resolveTimeScale();

      if (localX < PAD_L + leftW + colGap * 0.5 && basalScale) {
        const rel = Math.max(0, Math.min(1, (localX - PAD_L) / Math.max(1, leftW)));
        const t = Math.max(0, Math.min(basalScale.totalDuration, basalScale.viewStart + rel * basalScale.viewSpan));
        if (typeof store.setBasalCursorTime === 'function') {
          store.setBasalCursorTime(t);
        } else {
          store.state.capture.basalCursorTime = t;
        }
        render();
        return;
      }
      if (postScale.totalDuration > 0) {
        const rel = Math.max(0, Math.min(1, (localX - rightX) / Math.max(1, rightW)));
        const t = Math.max(0, Math.min(postScale.totalDuration, postScale.viewStart + rel * postScale.viewSpan));
        if (typeof onSeek === 'function') onSeek(t);
        else store.setCursorTime(t);
        render();
      }
      return;
    }

    const plotW = Math.max(10, rect.width - PAD_L - PAD_R);
    const relX = Math.max(0, Math.min(1, (localX - PAD_L) / plotW));
    const scale = resolveTimeScale();
    if (scale.totalDuration <= 0) return;

    const t = Math.max(0, Math.min(scale.totalDuration, scale.viewStart + relX * scale.viewSpan));
    if (typeof onSeek === 'function') {
      onSeek(t);
    } else {
      store.setCursorTime(t);
    }
    if (Math.abs(store.state.capture.cursorTime - t) > 1e-3 && t <= scale.totalDuration) {
      store.state.capture.cursorTime = t;
      render();
    }
  }

  function handlePointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (!canScrub()) return;

    isDragging = true;
    activePointerId = e.pointerId;
    if (typeof canvas.setPointerCapture === 'function') {
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {
        // Ignorar
      }
    }
    seekFromClientX(e.clientX);
  }

  function handlePointerMove(e) {
    if (!isDragging || e.pointerId !== activePointerId) return;
    if (!canScrub()) {
      endDrag(e.pointerId);
      return;
    }
    seekFromClientX(e.clientX);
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
  }

  function handlePointerUp(e) {
    endDrag(e.pointerId);
  }

  function handlePointerCancel(e) {
    endDrag(e.pointerId);
  }

  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', handlePointerUp);
  canvas.addEventListener('pointercancel', handlePointerCancel);

  function drawXAxisTicksInRegion(xStart, plotW, plotH, viewStart, viewSpan, ticks) {
    if (!ticks || ticks.length === 0) return;
    ctx.fillStyle = '#8b9bb4';
    ctx.font = '8.5px Consolas, monospace';
    ctx.textBaseline = 'top';
    const yTop = PAD_T + plotH + 4;
    const xEnd = xStart + plotW;

    const first = ticks[0];
    const last = ticks[ticks.length - 1];
    const firstW = ctx.measureText(first.label).width;
    const lastW = ctx.measureText(last.label).width;

    ctx.textAlign = 'left';
    ctx.fillText(first.label, xStart, yTop);
    let lastRightPx = xStart + firstW + 6;

    const canDrawLast = ticks.length > 1 && xEnd - lastW >= xStart + firstW + 4;
    const rightLimitPx = canDrawLast ? xEnd - lastW - 6 : xEnd;

    ctx.textAlign = 'center';
    for (let i = 1; i < ticks.length - 1; i++) {
      const tk = ticks[i];
      const x = xStart + ((tk.value - viewStart) / viewSpan) * plotW;
      const tw = ctx.measureText(tk.label).width;
      if (x - tw * 0.5 >= lastRightPx && x + tw * 0.5 <= rightLimitPx) {
        ctx.fillText(tk.label, x, yTop);
        lastRightPx = x + tw * 0.5 + 6;
      }
    }

    if (canDrawLast) {
      ctx.textAlign = 'right';
      ctx.fillText(last.label, xEnd, yTop);
    }
  }

  function drawXAxisTicks(plotW, plotH, viewStart, viewSpan, ticks) {
    drawXAxisTicksInRegion(PAD_L, plotW, plotH, viewStart, viewSpan, ticks);
  }

  function drawRegionWaveformColumns(xStart, cols, mins, maxs, clips, hasData, midY, halfH, plotH, hiColStart, hiColEnd, baseColor, hiColor) {
    let hasClips = false;

    ctx.strokeStyle = baseColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < cols; i++) {
      if (!hasData[i]) continue;
      if (i >= hiColStart && i <= hiColEnd) continue;
      const vMax = Math.max(-1, Math.min(1, maxs[i]));
      const vMin = Math.max(-1, Math.min(1, mins[i]));
      let yTop = midY - vMax * halfH;
      let yBot = midY - vMin * halfH;
      if (yBot - yTop < 1) {
        const c = (yTop + yBot) * 0.5;
        yTop = c - 0.5;
        yBot = c + 0.5;
      }
      const x = xStart + i + 0.5;
      ctx.moveTo(x, yTop);
      ctx.lineTo(x, yBot);
      if (clips[i]) hasClips = true;
    }
    ctx.stroke();

    if (hiColEnd >= hiColStart && hiColEnd >= 0) {
      ctx.strokeStyle = hiColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < cols; i++) {
        if (!hasData[i]) continue;
        if (i < hiColStart || i > hiColEnd) continue;
        const vMax = Math.max(-1, Math.min(1, maxs[i]));
        const vMin = Math.max(-1, Math.min(1, mins[i]));
        let yTop = midY - vMax * halfH;
        let yBot = midY - vMin * halfH;
        if (yBot - yTop < 1) {
          const c = (yTop + yBot) * 0.5;
          yTop = c - 0.5;
          yBot = c + 0.5;
        }
        const x = xStart + i + 0.5;
        ctx.moveTo(x, yTop);
        ctx.lineTo(x, yBot);
        if (clips[i]) hasClips = true;
      }
      ctx.stroke();
    }

    if (hasClips) {
      ctx.strokeStyle = '#ffae42';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      for (let i = 0; i < cols; i++) {
        if (!hasData[i] || !clips[i]) continue;
        const x = xStart + i + 0.5;
        ctx.moveTo(x, PAD_T + 1);
        ctx.lineTo(x, PAD_T + 5);
        ctx.moveTo(x, PAD_T + plotH - 5);
        ctx.lineTo(x, PAD_T + plotH - 1);
      }
      ctx.stroke();
    }
  }

  function drawWaveformColumns(cols, mins, maxs, clips, hasData, midY, halfH, plotH, hiColStart, hiColEnd) {
    drawRegionWaveformColumns(
      PAD_L,
      cols,
      mins,
      maxs,
      clips,
      hasData,
      midY,
      halfH,
      plotH,
      hiColStart,
      hiColEnd,
      '#00f0ff',
      '#ff2a85'
    );
  }

  function render() {
    const { w, h, dpr } = fitCanvas(canvas);
    ctx.save();
    ctx.scale(dpr, dpr);

    const plotW = Math.max(10, w - PAD_L - PAD_R);
    const plotH = Math.max(10, h - PAD_T - PAD_B);
    const midY = PAD_T + plotH * 0.5;
    const halfH = plotH * 0.45;

    // Fondo
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, w, h);

    // MODO DUAL: COMPARACIÓN VISUAL DOBLE DE LA SEÑAL TEMPORAL (BASAL/REF. SANA | POST/ALTERADA)
    if (isDualWaveformActive()) {
      const basalCanon = store.state.session.baselineCanonical;
      const basalScale = resolveBasalTimeScale();
      const postScale = resolveTimeScale();
      const canonical = getCanonicalInfo();

      const colGap = 12;
      const leftW = Math.max(20, Math.floor((plotW - colGap) * 0.5));
      const rightX = PAD_L + leftW + colGap;
      const rightW = Math.max(20, plotW - leftW - colGap);

      const isVowelRef = isInterSubjectReferenceScope(store.state.session?.pairingInfo?.comparisonScope);
      const basalRole = isVowelRef ? 'REF. SANA' : 'BASAL';
      const postRole = isVowelRef ? 'ALTERADA' : 'POST';

      const drawDualHalf = ({ xStart, regW, ts, samples, fs, anaSeg, curT, cursorColor = '#00ff9d', waveColor, borderColor, badgeBg, badgeColor, labelText, outBufKey }) => {
        const xTicks = computeNiceTicks(ts.viewStart, ts.viewEnd, Math.max(2, Math.min(5, Math.floor(regW / 70) + 1)));
        const toX = (t) => xStart + ((t - ts.viewStart) / ts.viewSpan) * regW;

        ctx.strokeStyle = borderColor === '#8a63ff' ? 'rgba(138, 99, 255, 0.14)' : 'rgba(0, 240, 255, 0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < xTicks.length; i++) {
          const gx = Math.round(toX(xTicks[i].value)) + 0.5;
          ctx.moveTo(gx, PAD_T);
          ctx.lineTo(gx, PAD_T + plotH);
        }
        const midLineY = Math.round(midY) + 0.5;
        ctx.moveTo(xStart, midLineY);
        ctx.lineTo(xStart + regW, midLineY);
        ctx.stroke();

        const cols = Math.max(1, Math.floor(regW));
        if (outBufKey === 'basal') {
          if (dualBasalMins.length !== cols) {
            dualBasalMins = new Float32Array(cols);
            dualBasalMaxs = new Float32Array(cols);
            dualBasalClips = new Uint8Array(cols);
            dualBasalHasData = new Uint8Array(cols);
          }
          if (samples && fs > 0) {
            computeWindowWaveformColumns(samples, fs, ts.viewStart, ts.viewEnd, cols, dualBasalMins, dualBasalMaxs, dualBasalClips, dualBasalHasData);
            drawRegionWaveformColumns(xStart, cols, dualBasalMins, dualBasalMaxs, dualBasalClips, dualBasalHasData, midY, halfH, plotH, -1, -1, waveColor, waveColor);
          }
        } else {
          if (dualPostMins.length !== cols) {
            dualPostMins = new Float32Array(cols);
            dualPostMaxs = new Float32Array(cols);
            dualPostClips = new Uint8Array(cols);
            dualPostHasData = new Uint8Array(cols);
          }
          if (samples && fs > 0) {
            computeWindowWaveformColumns(samples, fs, ts.viewStart, ts.viewEnd, cols, dualPostMins, dualPostMaxs, dualPostClips, dualPostHasData);
            drawRegionWaveformColumns(xStart, cols, dualPostMins, dualPostMaxs, dualPostClips, dualPostHasData, midY, halfH, plotH, -1, -1, waveColor, waveColor);
          } else {
            const bufferRef = store.state.audio?.bufferRef;
            const recDur = Math.max(0, store.state.audio?.recordedDuration || 0);
            if (bufferRef && typeof bufferRef.getWaveformColumns === 'function' && recDur > 0) {
              if (computeMicColumns(bufferRef, recDur, ts.viewStart, ts.viewEnd, cols)) {
                drawRegionWaveformColumns(xStart, cols, micMins, micMaxs, micClips, micHasData, midY, halfH, plotH, -1, -1, waveColor, waveColor);
              }
            }
          }
        }

        if (anaSeg && Number.isFinite(anaSeg.startSec) && Number.isFinite(anaSeg.endSec) && anaSeg.endSec > anaSeg.startSec) {
          const a0 = Number.isFinite(anaSeg.globalStartSec) ? anaSeg.globalStartSec : anaSeg.startSec;
          const a1 = Number.isFinite(anaSeg.globalEndSec) ? anaSeg.globalEndSec : anaSeg.endSec;
          const ax0 = Math.max(xStart, Math.min(xStart + regW, toX(a0)));
          const ax1 = Math.max(xStart, Math.min(xStart + regW, toX(a1)));
          if (ax1 > ax0 + 1) {
            ctx.fillStyle = 'rgba(0, 255, 157, 0.12)';
            ctx.fillRect(ax0, PAD_T, ax1 - ax0, plotH);
            ctx.strokeStyle = 'rgba(0, 255, 157, 0.45)';
            ctx.lineWidth = 1;
            ctx.strokeRect(ax0 + 0.5, PAD_T + 0.5, ax1 - ax0, plotH);
          }
        }

        if (curT >= ts.viewStart - 1e-4 && curT <= ts.viewEnd + 1e-4) {
          const cx = Math.max(xStart, Math.min(xStart + regW, toX(curT)));
          ctx.strokeStyle = cursorColor;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(cx, PAD_T);
          ctx.lineTo(cx, PAD_T + plotH);
          ctx.stroke();
        }

        ctx.strokeStyle = borderColor;
        ctx.lineWidth = 1;
        ctx.strokeRect(xStart + 0.5, PAD_T + 0.5, regW, plotH);

        ctx.font = '8.5px Consolas, monospace';
        const badgeTxt = `${labelText} (${ts.totalDuration.toFixed(1)}s)`;
        const bw = Math.min(regW - 8, ctx.measureText(badgeTxt).width + 8);
        ctx.fillStyle = badgeBg;
        ctx.fillRect(xStart + 4, PAD_T + 3, bw, 13);
        ctx.fillStyle = badgeColor;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeTxt, xStart + 7, PAD_T + 9.5, Math.max(10, bw - 6));

        drawXAxisTicksInRegion(xStart, regW, plotH, ts.viewStart, ts.viewSpan, xTicks);
      };

      if (basalScale && basalCanon) {
        drawDualHalf({
          xStart: PAD_L,
          regW: leftW,
          ts: basalScale,
          samples: basalCanon.workingMono,
          fs: basalCanon.sampleRate,
          anaSeg: store.state.session?.baselineSnapshot?.segment || null,
          curT: store.state.capture?.basalCursorTime ?? 0,
          cursorColor: '#c4b5fd',
          waveColor: '#b084ff',
          borderColor: '#8a63ff',
          badgeBg: 'rgba(138, 99, 255, 0.40)',
          badgeColor: '#e2d9ff',
          labelText: basalRole,
          outBufKey: 'basal'
        });
      }

      drawDualHalf({
        xStart: rightX,
        regW: rightW,
        ts: postScale,
        samples: canonical?.samples || null,
        fs: canonical?.fs || 0,
        anaSeg: store.state.analysis?.segment || null,
        curT: store.state.capture?.cursorTime ?? 0,
        waveColor: '#00f0ff',
        borderColor: '#00f0ff',
        badgeBg: 'rgba(0, 240, 255, 0.32)',
        badgeColor: '#d1faff',
        labelText: postRole,
        outBufKey: 'post'
      });

      ctx.fillStyle = '#8b9bb4';
      ctx.font = '9px Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('+1.0', PAD_L - 5, PAD_T + 5);
      ctx.fillText(' 0.0', PAD_L - 5, midY);
      ctx.fillText('-1.0', PAD_L - 5, PAD_T + plotH - 5);

      ctx.restore();
      return;
    }

    const scale = resolveTimeScale();
    const { totalDuration, viewStart, viewEnd, viewSpan, segmentStart, segmentEnd } = scale;
    const timeToX = (t) => PAD_L + ((t - viewStart) / viewSpan) * plotW;

    // Sombreado sutil si hay espacio no grabado al final (captura en vivo)
    const recDur = Math.max(0, store.state.audio?.recordedDuration || 0);
    const effectiveDataEnd = scale.hasCanonical ? totalDuration : recDur;
    if (effectiveDataEnd < viewEnd) {
      const rx = Math.max(PAD_L, Math.min(PAD_L + plotW, timeToX(effectiveDataEnd)));
      ctx.fillStyle = 'rgba(86, 101, 125, 0.08)';
      ctx.fillRect(rx, PAD_T, Math.max(0, PAD_L + plotW - rx), plotH);
    }

    // Ticks X dinámicos y cuadrícula técnica
    const maxTicks = Math.max(3, Math.min(9, Math.floor(plotW / 68) + 1));
    const xTicks = computeNiceTicks(viewStart, viewEnd, maxTicks);

    ctx.strokeStyle = 'rgba(0, 240, 255, 0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < xTicks.length; i++) {
      const x = Math.round(timeToX(xTicks[i].value)) + 0.5;
      ctx.moveTo(x, PAD_T);
      ctx.lineTo(x, PAD_T + plotH);
    }
    const midLineY = Math.round(midY) + 0.5;
    ctx.moveTo(PAD_L, midLineY);
    ctx.lineTo(PAD_L + plotW, midLineY);
    ctx.stroke();

    // Banda sutil violeta del segmento DSP activo [segmentStart, segmentEnd]
    const showDspBand =
      totalDuration > 0 &&
      segmentEnd > segmentStart &&
      (totalDuration > AUDIO_CONFIG.DURATION_SEC + 0.05 ||
        (scale.mode !== 'auto' && scale.mode !== 'idle') ||
        segmentStart > 0.05 ||
        totalDuration - segmentEnd > 0.25);

    let hiColStart = -1;
    let hiColEnd = -1;
    const cols = Math.max(1, Math.floor(plotW));

    if (showDspBand) {
      const bx0 = Math.max(PAD_L, Math.min(PAD_L + plotW, timeToX(segmentStart)));
      const bx1 = Math.max(PAD_L, Math.min(PAD_L + plotW, timeToX(segmentEnd)));
      if (bx1 > bx0 + 1) {
        ctx.fillStyle = 'rgba(138, 99, 255, 0.12)';
        ctx.fillRect(bx0, PAD_T, bx1 - bx0, plotH);
        ctx.strokeStyle = 'rgba(138, 99, 255, 0.52)';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx0 + 0.5, PAD_T + 0.5, bx1 - bx0, plotH);
        hiColStart = ((segmentStart - viewStart) / viewSpan) * cols;
        hiColEnd = ((segmentEnd - viewStart) / viewSpan) * cols;
      }
    }

    // Banda sutil cian/verde del segmento clínico analizado (store.state.analysis.segment)
    const analysisSeg = store.state.analysis?.segment;
    if (analysisSeg && totalDuration > 0) {
      const aStart = Number.isFinite(analysisSeg.globalStartSec)
        ? analysisSeg.globalStartSec
        : (Number.isFinite(analysisSeg.startSec) ? analysisSeg.startSec + segmentStart : null);
      const aEnd = Number.isFinite(analysisSeg.globalEndSec)
        ? analysisSeg.globalEndSec
        : (Number.isFinite(analysisSeg.endSec) ? analysisSeg.endSec + segmentStart : null);
      if (Number.isFinite(aStart) && Number.isFinite(aEnd) && aEnd > aStart) {
        const ax0 = Math.max(PAD_L, Math.min(PAD_L + plotW, timeToX(aStart)));
        const ax1 = Math.max(PAD_L, Math.min(PAD_L + plotW, timeToX(aEnd)));
        if (ax1 > ax0 + 1) {
          ctx.fillStyle = 'rgba(0, 255, 157, 0.11)';
          ctx.fillRect(ax0, PAD_T, ax1 - ax0, plotH);
          ctx.strokeStyle = 'rgba(0, 255, 157, 0.42)';
          ctx.lineWidth = 1;
          ctx.strokeRect(ax0 + 0.5, PAD_T + 0.5, ax1 - ax0, plotH);
        }
      }
    }

    // Dibujo de forma de onda real: prioridad a canonicalAudio.samples.workingMono (cualquier duración)
    const canonical = getCanonicalInfo();
    if (canonical) {
      ensureCanonicalColumns(canonical.samples, canonical.fs, viewStart, viewEnd, cols);
      drawWaveformColumns(
        cols,
        cacheMins,
        cacheMaxs,
        cacheClips,
        cacheHasData,
        midY,
        halfH,
        plotH,
        hiColStart,
        hiColEnd
      );
    } else {
      const bufferRef = store.state.audio?.bufferRef;
      if (bufferRef && typeof bufferRef.getWaveformColumns === 'function' && recDur > 0) {
        if (computeMicColumns(bufferRef, recDur, viewStart, viewEnd, cols)) {
          drawWaveformColumns(
            cols,
            micMins,
            micMaxs,
            micClips,
            micHasData,
            midY,
            halfH,
            plotH,
            hiColStart,
            hiColEnd
          );
        }
      }
    }

    // Marca sutil del límite grabado durante captura en vivo
    if (!scale.hasCanonical && recDur > 0 && recDur > viewStart && recDur < viewEnd) {
      const rx = Math.round(timeToX(recDur)) + 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.32)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(rx, PAD_T);
      ctx.lineTo(rx, PAD_T + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // Cursor vertical sincronizado (#00ff9d)
    const cursorTime = store.state.capture.cursorTime;
    if (cursorTime >= viewStart - 1e-4 && cursorTime <= viewEnd + 1e-4) {
      const curX = Math.max(PAD_L, Math.min(PAD_L + plotW, timeToX(cursorTime)));
      ctx.strokeStyle = '#00ff9d';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(curX, PAD_T);
      ctx.lineTo(curX, PAD_T + plotH);
      ctx.stroke();
    }

    // Borde y etiquetas de ejes
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD_L + 0.5, PAD_T + 0.5, plotW, plotH);

    ctx.fillStyle = '#8b9bb4';
    ctx.font = '9px Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('+1.0', PAD_L - 5, PAD_T + 5);
    ctx.fillText(' 0.0', PAD_L - 5, midY);
    ctx.fillText('-1.0', PAD_L - 5, PAD_T + plotH - 5);

    drawXAxisTicks(plotW, plotH, viewStart, viewSpan, xTicks);

    ctx.restore();
  }

  function destroy() {
    canvas.removeEventListener('pointerdown', handlePointerDown);
    canvas.removeEventListener('pointermove', handlePointerMove);
    canvas.removeEventListener('pointerup', handlePointerUp);
    canvas.removeEventListener('pointercancel', handlePointerCancel);
  }

  return { render, destroy };
}

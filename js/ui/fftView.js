/**
 * Vista de Espectro FFT Vertical (alineación 1:1 en Y con el espectrograma),
 * eje horizontal [-80, 0] dBFS adaptativo a panel compacto (175–250 px),
 * 1 pasada de bins con buffers reutilizables, superposición BASAL en violeta punteado,
 * envolvente LPC magenta, armónicos H1..H_visible con anticolisión y HUD adaptativo.
 */
import { SPECTRAL_CONFIG } from '../config/constants.js';
import { fitCanvas, hzToNote } from './canvasUtils.js';
import { computeNiceFreqTicks, freqToYInRange } from './freqScale.js';

const PAD_L = 6;
const PAD_R = 10;
const PAD_T = 8;
const PAD_B = 22;
const BG_COLOR = '#04060d';
const { F_MIN, F_MAX, DB_MIN, DB_MAX, DB_TICKS, FREQ_TICKS, ENVELOPE_POINTS } = SPECTRAL_CONFIG;
const DB_TICKS_COMPACT = Object.freeze([-80, -40, 0]);

/**
 * @param {HTMLCanvasElement} canvas
 * @param {ReturnType<import('../state/store.js').createStore>} store
 */
export function createFFTView(canvas, store) {
  const ctx = canvas.getContext('2d');

  // Buffers reutilizables (0 allocaciones por frame en render)
  let outSpecDb = new Float32Array(Math.max(1, store.state.stft.numDisplayBins || 340));
  const outEnvDb = new Float32Array(ENVELOPE_POINTS);
  let ptsX = new Float32Array(outSpecDb.length);
  let ptsY = new Float32Array(outSpecDb.length);

  function ensureBuffers(nBins) {
    if (nBins > 0 && outSpecDb.length !== nBins) {
      outSpecDb = new Float32Array(nBins);
      ptsX = new Float32Array(nBins);
      ptsY = new Float32Array(nBins);
    }
  }

  function render() {
    const { w, h, dpr } = fitCanvas(canvas);
    ctx.save();
    ctx.scale(dpr, dpr);

    const plotW = Math.max(10, w - PAD_L - PAD_R);
    const plotH = Math.max(10, h - PAD_T - PAD_B);

    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, w, h);

    const dbSpan = DB_MAX - DB_MIN;
    const dbToX = (db) => {
      const clamped = db < DB_MIN ? DB_MIN : db > DB_MAX ? DB_MAX : db;
      return PAD_L + ((clamped - DB_MIN) / dbSpan) * plotW;
    };

    const xTicks = plotW < 195 ? DB_TICKS_COMPACT : DB_TICKS;
    const freqRange =
      typeof store.getAdaptiveFreqRange === 'function'
        ? store.getAdaptiveFreqRange('post')
        : { fMin: F_MIN, fMax: F_MAX, mode: 'full', isZoomed: false };
    const fMin = freqRange.fMin;
    const fMax = freqRange.fMax;
    const yTicks = computeNiceFreqTicks(fMin, fMax, plotH < 220 ? 5 : 8);
    const mapFreqY = (freq) => freqToYInRange(freq, fMin, fMax, PAD_T, plotH);

    // Cuadrícula técnica sincronizada 1:1 en frecuencia [fMin, fMax] con el espectrograma POST
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.11)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < yTicks.length; i++) {
      const y = Math.round(mapFreqY(yTicks[i])) + 0.5;
      ctx.moveTo(PAD_L, y);
      ctx.lineTo(PAD_L + plotW, y);
    }
    for (let i = 0; i < DB_TICKS.length; i++) {
      const x = Math.round(dbToX(DB_TICKS[i])) + 0.5;
      ctx.moveTo(x, PAD_T);
      ctx.lineTo(x, PAD_T + plotH);
    }
    ctx.stroke();

    const stft = store.state.stft;
    ensureBuffers(stft.numDisplayBins);
    const postTs = store.state.capture?.postTimeScale;
    const segStart = Number.isFinite(postTs?.segmentStartSec) && postTs.segmentStartSec >= 0
      ? postTs.segmentStartSec
      : (Number.isFinite(store.state.source?.activeSegmentStartSec)
        ? Math.max(0, store.state.source.activeSegmentStartSec)
        : 0);
    const segEnd = Number.isFinite(postTs?.segmentEndSec) && postTs.segmentEndSec > segStart
      ? postTs.segmentEndSec
      : segStart + (stft.frameCount * (stft.hopSec || 0));
    const curT = store.state.capture.cursorTime;
    const inLoadedSeg = stft.frameCount > 0 && curT >= segStart - 0.02 && curT <= segEnd + 0.02;
    const frame = inLoadedSeg
      ? store.getFrameAt(Math.max(0, curT - segStart), outSpecDb, outEnvDb)
      : null;

    // Clipping estricto al área de plot para evitar desbordamientos en zoom armónico
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD_L, PAD_T, plotW, plotH);
    ctx.clip();

    // Superposición BASAL violeta/azul punteada vinculada al cursor independiente BASAL
    // (fallback a fftAvgDb promediado si el cursor BASAL está fuera del tramo STFT)
    const showBasalOverlay = Boolean(
      store.state.ui.compareMode ||
      store.state.ui.spectrogramMode === 'dual' ||
      store.state.session.baselineStft
    );
    if (showBasalOverlay) {
      const basalTs = store.state.capture?.basalTimeScale;
      const bSegStart = Number.isFinite(basalTs?.segmentStartSec) ? basalTs.segmentStartSec : 0;
      const bCurT = Number.isFinite(store.state.capture?.basalCursorTime)
        ? store.state.capture.basalCursorTime
        : curT;
      const basalFrame =
        typeof store.getBasalFrameAt === 'function' && store.state.session.baselineStft?.frameCount > 0
          ? store.getBasalFrameAt(Math.max(0, bCurT - bSegStart))
          : null;

      if (basalFrame && basalFrame.spectrumDb && basalFrame.spectrumDb.length > 1) {
        const bSpec = basalFrame.spectrumDb;
        const bBinMin = basalFrame.binMin;
        const bFreqStep = basalFrame.freqStep;
        ctx.save();
        ctx.strokeStyle = 'rgba(138, 99, 255, 0.85)';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        let started = false;
        for (let b = 0; b < bSpec.length; b++) {
          const freq = (bBinMin + b) * bFreqStep;
          if (freq < fMin - bFreqStep * 2 || freq > fMax + bFreqStep * 2) continue;
          const y = mapFreqY(freq);
          const x = dbToX(bSpec[b]);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (started) ctx.stroke();
        ctx.restore();
      } else {
        const baselineFft = store.state.session.baselineSnapshot?.spectral?.fftAvgDb;
        if (baselineFft && baselineFft.length > 1) {
          const nBase = baselineFft.length;
          const invN = 1 / (nBase - 1);
          ctx.save();
          ctx.strokeStyle = 'rgba(138, 99, 255, 0.78)';
          ctx.lineWidth = 1.15;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          let started = false;
          for (let i = 0; i < nBase; i++) {
            const freq = F_MIN + i * invN * (F_MAX - F_MIN);
            if (freq < fMin - 40 || freq > fMax + 40) continue;
            const y = mapFreqY(freq);
            const x = dbToX(baselineFft[i]);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
          if (started) ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Traza principal FFT y relleno en 1 sola pasada de bins dentro de [fMin, fMax]
    if (frame && frame.spectrumDb && frame.spectrumDb.length > 0) {
      const spec = frame.spectrumDb;
      const nBins = spec.length;
      if (ptsX.length < nBins) {
        ptsX = new Float32Array(nBins);
        ptsY = new Float32Array(nBins);
      }
      const binMin = frame.binMin;
      const freqStep = frame.freqStep;
      let count = 0;

      for (let b = 0; b < nBins; b++) {
        const freq = (binMin + b) * freqStep;
        if (freq < fMin - freqStep * 2 || freq > fMax + freqStep * 2) continue;
        ptsX[count] = dbToX(spec[b]);
        ptsY[count] = mapFreqY(freq);
        count++;
      }

      if (count > 0) {
        // Relleno sutil bajo la traza FFT en cian eléctrico
        ctx.beginPath();
        ctx.moveTo(PAD_L, ptsY[0]);
        for (let b = 0; b < count; b++) {
          ctx.lineTo(ptsX[b], ptsY[b]);
        }
        ctx.lineTo(PAD_L, ptsY[count - 1]);
        ctx.closePath();
        ctx.fillStyle = 'rgba(0, 240, 255, 0.14)';
        ctx.fill();

        // Traza principal FFT en cian eléctrico
        ctx.strokeStyle = '#00f0ff';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(ptsX[0], ptsY[0]);
        for (let b = 1; b < count; b++) {
          ctx.lineTo(ptsX[b], ptsY[b]);
        }
        ctx.stroke();
      }
    }

    // Envolvente LPC magenta real (#ff2a85) proyectada a [fMin, fMax]
    if (
      store.state.ui.showEnvelope &&
      frame?.isVoiced &&
      frame.lpcEnvelopeDb &&
      frame.lpcEnvelopeDb.length > 1
    ) {
      const env = frame.lpcEnvelopeDb;
      const nEnv = env.length;
      const invEnv = 1 / (nEnv - 1);
      ctx.strokeStyle = '#ff2a85';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < nEnv; i++) {
        const freq = F_MIN + i * invEnv * (F_MAX - F_MIN);
        if (freq < fMin - 40 || freq > fMax + 40) continue;
        const y = mapFreqY(freq);
        const x = dbToX(env[i]);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      if (started) ctx.stroke();
    }

    ctx.restore();

    // Marcadores H1..H_visible verdes (#00ff9d) con anticolisión vertical (>= 10 px)
    if (frame?.isVoiced && Array.isArray(frame.harmonics) && frame.harmonics.length > 0) {
      const visibleHarmonics = Math.max(1, store.state.ui?.visibleHarmonics || 4);
      const limit = Math.min(frame.harmonics.length, visibleHarmonics);
      ctx.font = plotW < 195 ? '8.5px Consolas, monospace' : '9px Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let lastLabelY = Infinity;

      for (let i = 0; i < limit; i++) {
        const hm = frame.harmonics[i];
        if (
          !hm ||
          !hm.valid ||
          !Number.isFinite(hm.freq) ||
          !Number.isFinite(hm.db) ||
          hm.freq < fMin ||
          hm.freq > fMax
        ) {
          continue;
        }
        const y = mapFreqY(hm.freq);
        const x = dbToX(hm.db);
        ctx.fillStyle = '#00ff9d';
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fill();

        if (Math.abs(lastLabelY - y) >= 10) {
          const kNum = Number.isFinite(hm.k) ? hm.k : i + 1;
          const lbl = `H${kNum}`;
          const rightReserve = kNum >= 10 ? 22 : 17;
          ctx.fillStyle = '#e2ecf8';
          ctx.fillText(lbl, Math.min(PAD_L + plotW - rightReserve, x + 5), y);
          lastLabelY = y;
        }
      }
    }

    // Recuadro HUD técnico inferior derecho adaptativo (F0, Nota, Nivel RMS real en dBFS)
    const hasVoicedF0 = Boolean(frame?.isVoiced && Number.isFinite(frame.f0) && frame.f0 > 0);
    const hasRms = Boolean(
      frame &&
      store.state.audio.recordedDuration > 0 &&
      Number.isFinite(frame.rmsDb) &&
      frame.rmsDb > DB_MIN + 0.5
    );

    const boxW = Math.min(100, Math.max(76, plotW - 8));
    const compactHud = boxW < 92 || plotW < 185;
    const boxH = compactHud ? 40 : 44;
    const bx = Math.max(PAD_L + 2, PAD_L + plotW - boxW - 4);
    const by = Math.max(PAD_T + 2, PAD_T + plotH - boxH - 4);

    ctx.fillStyle = 'rgba(11, 15, 30, 0.90)';
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, boxW, boxH);

    const pitchStr = hasVoicedF0
      ? (compactHud ? `${Math.round(frame.f0)}Hz` : `${frame.f0.toFixed(1)}Hz`)
      : '--';
    const noteStr = hasVoicedF0
      ? (compactHud ? hzToNote(frame.f0).label : hzToNote(frame.f0).full)
      : '--';
    const levelStr = hasRms
      ? (compactHud ? `${frame.rmsDb.toFixed(0)}dB` : `${frame.rmsDb.toFixed(1)}dB`)
      : '--';

    ctx.save();
    ctx.beginPath();
    ctx.rect(bx + 1, by + 1, Math.max(1, boxW - 2), Math.max(1, boxH - 2));
    ctx.clip();

    ctx.font = compactHud ? '8.5px Consolas, monospace' : '9px Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const rowStep = compactHud ? 12 : 13;
    ctx.fillStyle = '#00f0ff';
    ctx.fillText(`F0:  ${pitchStr}`, bx + 4, by + 4);
    ctx.fillStyle = '#c5b3ff';
    ctx.fillText(`Nota:${noteStr}`, bx + 4, by + 4 + rowStep);
    ctx.fillStyle = '#ff2a85';
    ctx.fillText(`Niv: ${levelStr}`, bx + 4, by + 4 + rowStep * 2);
    ctx.restore();

    // Borde y eje X adaptativo [-80, 0] dBFS
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD_L + 0.5, PAD_T + 0.5, plotW, plotH);

    ctx.fillStyle = '#8b9bb4';
    ctx.font = plotW < 230 ? '8.5px Consolas, monospace' : '9.5px Consolas, monospace';
    ctx.textBaseline = 'top';
    for (let i = 0; i < xTicks.length; i++) {
      const val = xTicks[i];
      const x = dbToX(val);
      ctx.textAlign = i === 0 ? 'left' : i === xTicks.length - 1 ? 'right' : 'center';
      const label = i === xTicks.length - 1 ? `${val}dB` : String(val);
      ctx.fillText(label, x, PAD_T + plotH + 5);
    }

    ctx.restore();
  }

  function destroy() {
    // Sin listeners propios
  }

  return { render, destroy };
}

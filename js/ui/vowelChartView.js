/**
 * Vista de Carta Vocálica (F1 vs F2) en Canvas 2D con polígono de referencia,
 * punto cian real + retícula magenta solo en frames sonoros, y punto fantasma BASAL
 * con vector punteado de desplazamiento en modo COMPARAR.
 * Ejes adaptativos a paneles compactos sin recortes ni superposición de etiquetas.
 * No escribe en el DOM (#read-fr1/#read-fr2 pertenecen a readoutsView.js).
 */
import { FORMANT_CONFIG } from '../config/constants.js';
import { fitCanvas } from './canvasUtils.js';

const PAD_L = 38;
const PAD_R = 10;
const PAD_T = 8;
const PAD_B = 20;
const BG_COLOR = '#04060d';

const [F1_MIN, F1_MAX] = FORMANT_CONFIG.VOWEL_CHART_F1; // [200, 1000]
const [F2_MIN, F2_MAX] = FORMANT_CONFIG.VOWEL_CHART_F2; // [400, 2500]
const VOWEL_REFS = FORMANT_CONFIG.VOWEL_REFS;
const X_TICKS = Object.freeze([200, 400, 600, 800, 1000]);
const X_TICKS_COMPACT = Object.freeze([200, 600, 1000]);
const Y_TICKS = Object.freeze([500, 1000, 1500, 2000, 2500]);
const Y_TICKS_COMPACT = Object.freeze([500, 1500, 2500]);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {ReturnType<import('../state/store.js').createStore>} store
 */
export function createVowelChartView(canvas, store) {
  const ctx = canvas.getContext('2d');

  function getCurrentFormants() {
    const stft = store.state.stft;
    if (!stft || stft.frameCount <= 0 || store.state.audio.recordedDuration <= 0 || stft.hopSec <= 0) {
      return null;
    }
    const segStart = Number.isFinite(store.state.capture?.postTimeScale?.segmentStartSec)
      ? store.state.capture.postTimeScale.segmentStartSec
      : (Number.isFinite(store.state.source?.activeSegmentStartSec)
        ? store.state.source.activeSegmentStartSec
        : 0);
    const localTime = store.state.capture.cursorTime - segStart;
    if (localTime < -0.02 || localTime > stft.frameCount * stft.hopSec + 0.02) {
      return null;
    }
    const idx = Math.max(
      0,
      Math.min(stft.frameCount - 1, Math.round(localTime / stft.hopSec))
    );
    if (stft.voicedTrack[idx] !== 1) return null;
    const f1 = stft.f1Track[idx];
    const f2 = stft.f2Track[idx];
    if (!Number.isFinite(f1) || !Number.isFinite(f2) || f1 <= 0 || f2 <= 0) {
      return null;
    }
    return { f1, f2 };
  }

  function getBasalFormants() {
    const bStft = store.state.session?.baselineStft;
    const bTs = store.state.capture?.basalTimeScale;
    const bCurT = Number.isFinite(store.state.capture?.basalCursorTime)
      ? store.state.capture.basalCursorTime
      : store.state.capture.cursorTime;
    if (bStft && bStft.frameCount > 0 && bStft.hopSec > 0 && bStft.f1Track && bStft.f2Track) {
      const segStart = Number.isFinite(bTs?.segmentStartSec) ? bTs.segmentStartSec : 0;
      const localTime = bCurT - segStart;
      if (localTime >= -0.02 && localTime <= bStft.frameCount * bStft.hopSec + 0.02) {
        const idx = Math.max(0, Math.min(bStft.frameCount - 1, Math.round(localTime / bStft.hopSec)));
        const f1 = bStft.f1Track[idx];
        const f2 = bStft.f2Track[idx];
        if (bStft.voicedTrack?.[idx] === 1 && Number.isFinite(f1) && Number.isFinite(f2) && f1 > 0 && f2 > 0) {
          return { f1, f2 };
        }
      }
    }
    const baseFormants = store.state.session?.baselineSnapshot?.formants;
    if (
      baseFormants &&
      Number.isFinite(baseFormants.f1Hz) &&
      Number.isFinite(baseFormants.f2Hz) &&
      baseFormants.f1Hz > 0 &&
      baseFormants.f2Hz > 0
    ) {
      return { f1: baseFormants.f1Hz, f2: baseFormants.f2Hz };
    }
    return null;
  }

  function render() {
    const { w, h, dpr } = fitCanvas(canvas);
    ctx.save();
    ctx.scale(dpr, dpr);

    const plotW = Math.max(10, w - PAD_L - PAD_R);
    const plotH = Math.max(10, h - PAD_T - PAD_B);

    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, w, h);

    const f1ToX = (f1) => PAD_L + ((f1 - F1_MIN) / (F1_MAX - F1_MIN)) * plotW;
    const f2ToY = (f2) => PAD_T + (1 - (f2 - F2_MIN) / (F2_MAX - F2_MIN)) * plotH;

    const xTicks = plotW < 140 ? X_TICKS_COMPACT : X_TICKS;
    const yTicks = plotH < 120 ? Y_TICKS_COMPACT : Y_TICKS;
    const isCompact = plotW < 175 || plotH < 120;

    // Cuadrícula técnica
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.11)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < X_TICKS.length; i++) {
      const x = Math.round(f1ToX(X_TICKS[i])) + 0.5;
      ctx.moveTo(x, PAD_T);
      ctx.lineTo(x, PAD_T + plotH);
    }
    for (let i = 0; i < Y_TICKS.length; i++) {
      const y = Math.round(f2ToY(Y_TICKS[i])) + 0.5;
      ctx.moveTo(PAD_L, y);
      ctx.lineTo(PAD_L + plotW, y);
    }
    ctx.stroke();

    // Polígono sutil del espacio vocálico (i, e, ε, a, ɔ, o, u)
    ctx.strokeStyle = 'rgba(138, 99, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < VOWEL_REFS.length; i++) {
      const vx = f1ToX(VOWEL_REFS[i].f1);
      const vy = f2ToY(VOWEL_REFS[i].f2);
      if (i === 0) ctx.moveTo(vx, vy);
      else ctx.lineTo(vx, vy);
    }
    ctx.closePath();
    ctx.stroke();

    // Etiquetas de referencia vocálica
    ctx.font = isCompact ? 'bold 10px Segoe UI, sans-serif' : 'bold 11px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(226, 236, 248, 0.65)';
    for (let i = 0; i < VOWEL_REFS.length; i++) {
      ctx.fillText(VOWEL_REFS[i].sym, f1ToX(VOWEL_REFS[i].f1), f2ToY(VOWEL_REFS[i].f2));
    }

    const cur = getCurrentFormants();
    const px = cur ? f1ToX(clamp(cur.f1, F1_MIN, F1_MAX)) : null;
    const py = cur ? f2ToY(clamp(cur.f2, F2_MIN, F2_MAX)) : null;

    // Punto BASAL violeta (vinculado a basalCursorTime o snapshot BASAL) + vector punteado hacia la toma evaluada
    const basePts = getBasalFormants();
    const hasBaseline = Boolean(
      (store.state.ui.compareMode || store.state.ui.spectrogramMode === 'dual' || store.state.session.baselineStft) &&
      basePts
    );

    if (hasBaseline) {
      const bx = f1ToX(clamp(basePts.f1, F1_MIN, F1_MAX));
      const by = f2ToY(clamp(basePts.f2, F2_MIN, F2_MAX));

      if (cur && px !== null && py !== null) {
        ctx.save();
        ctx.strokeStyle = 'rgba(138, 99, 255, 0.80)';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.restore();
      }

      // Halo y núcleo violeta BASAL
      ctx.fillStyle = 'rgba(138, 99, 255, 0.30)';
      ctx.beginPath();
      ctx.arc(bx, by, 6.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#c5b3ff';
      ctx.strokeStyle = '#8a63ff';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(bx, by, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.font = '8.5px Consolas, monospace';
      ctx.fillStyle = '#c5b3ff';
      ctx.textAlign = bx > PAD_L + plotW - 42 ? 'right' : 'left';
      ctx.textBaseline = 'bottom';
      const lblX = bx > PAD_L + plotW - 42 ? bx - 6 : bx + 6;
      const lblY = Math.max(PAD_T + 10, by - 4);
      ctx.fillText('BASAL', lblX, lblY);
    }

    // Punto cian real (DISARTRIA / POST) + retícula magenta únicamente si frame sonoro con F1 y F2 válidos
    if (cur && px !== null && py !== null) {
      ctx.strokeStyle = 'rgba(255, 42, 133, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD_L, py);
      ctx.lineTo(PAD_L + plotW, py);
      ctx.moveTo(px, PAD_T);
      ctx.lineTo(px, PAD_T + plotH);
      ctx.stroke();

      ctx.fillStyle = 'rgba(0, 240, 255, 0.28)';
      ctx.beginPath();
      ctx.arc(px, py, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#00f0ff';
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();

      if (hasBaseline) {
        const altType = store.state.session?.pairingInfo?.clinicalTarget?.alterationType || '';
        const postDotLabel =
          altType === 'DYSARTHRIA'
            ? 'DISARTRIA'
            : altType === 'PARKINSON'
              ? 'EP'
              : altType === 'PHONOLOGICAL_OMISSION' || altType === 'PHONOLOGICAL_SUBSTITUTION'
                ? 'ALTERADA'
                : 'EVAL.';
        ctx.font = '8.5px Consolas, monospace';
        ctx.fillStyle = '#79f2ff';
        ctx.textAlign = px > PAD_L + plotW - 54 ? 'right' : 'left';
        ctx.textBaseline = py < PAD_T + 14 ? 'top' : 'bottom';
        const pLblX = px > PAD_L + plotW - 54 ? px - 6 : px + 6;
        const pLblY = py < PAD_T + 14 ? py + 5 : py - 4;
        ctx.fillText(postDotLabel, pLblX, pLblY);
      }
    }

    // Borde y etiquetas de ejes adaptativos
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD_L + 0.5, PAD_T + 0.5, plotW, plotH);

    ctx.fillStyle = '#8b9bb4';
    ctx.font = isCompact ? '8.5px Consolas, monospace' : '9px Consolas, monospace';

    // Eje Y (F2): evita superposición vertical en alturas compactas (< 120 px)
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < yTicks.length; i++) {
      ctx.fillText(String(yTicks[i]), PAD_L - 4, f2ToY(yTicks[i]));
    }

    // Eje X (F1): primero 'left', último 'right' para que 1000 nunca se corte
    ctx.textBaseline = 'top';
    for (let i = 0; i < xTicks.length; i++) {
      ctx.textAlign = i === 0 ? 'left' : i === xTicks.length - 1 ? 'right' : 'center';
      ctx.fillText(String(xTicks[i]), f1ToX(xTicks[i]), PAD_T + plotH + 4);
    }

    ctx.restore();
  }

  function destroy() {
    // Sin listeners propios
  }

  return { render, destroy };
}

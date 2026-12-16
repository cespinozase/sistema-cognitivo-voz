/**
 * Suite de pruebas automatizadas para Visualización Dinámica y Diseño Responsivo:
 * - Suite 1: Selector de Armónicos (3, 4, 5, 6, 7, 8, 9, 11; inicial 4)
 * - Suite 2: Escalas Temporales Dinámicas (1.8 s, 3 s, 5 s, 12 s, 30 s) e independencia BASAL/POST
 * - Suite 3: Espectrogramas en 2 Columnas (BASAL izq | POST-TAREA der) + Fallback Estrecho + Restauración
 * - Suite 4: Auditoría Responsiva, Respaldo e Integridad DSP v1.4
 *
 * Agente 7 — QA, Pruebas y Validación Automatizada (cero dependencias externas, 100 % determinista).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { SPECTRAL_CONFIG, getFFTConfigForSampleRate } from '../js/config/constants.js';
import { createStore } from '../js/state/store.js';
import {
  MIN_ZOOM_SPAN_SEC,
  createTimeScale,
  fitAutoTimeScale,
  restoreTimeScale,
  zoomTimeScale,
  panTimeScaleByDelta,
  panTimeScaleToRatio,
  getPanRatio,
  fitSelectionTimeScale,
  computeNiceTimeTicks
} from '../js/ui/timeScale.js';
import {
  extractReferenceF0FromTrack,
  computeHarmonicFreqRange,
  computeNiceFreqTicks,
  freqToYInRange
} from '../js/ui/freqScale.js';
import { createFFTView } from '../js/ui/fftView.js';
import { createWaveformView } from '../js/ui/waveformView.js';
import { createSpectrogramView } from '../js/ui/spectrogramView.js';
import { analyzePerturbationSegment } from '../js/dsp/perturbation.js';
import { computeCPPS } from '../js/dsp/cpps.js';
import { VOWEL_PRESETS, generateSyntheticVowel } from './signalGenerators.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

// ============================================================================
// MOCK CANVAS 2D DETERMINISTA PARA PRUEBAS HEADLESS (FFT, WAVEFORM, ESPECTROGRAMA)
// ============================================================================

function createMockCanvasEnvironment(initialW = 820, initialH = 420) {
  const createdBackingCanvases = [];

  function makeCanvas(tag, initW = 820, initH = 420) {
    let cssW = initW;
    let cssH = initH;
    const listeners = new Map();
    const columns = new Map();
    const drawImageCalls = [];
    const fillTextCalls = [];
    const arcCalls = [];
    const strokeCalls = [];
    let lineToCount = 0;
    let clearCount = 0;

    const canvasObj = {
      tag,
      width: cssW,
      height: cssH,
      parentElement: null,
      columns,
      drawImageCalls,
      fillTextCalls,
      arcCalls,
      strokeCalls,
      get lineToCount() {
        return lineToCount;
      },
      get clearCount() {
        return clearCount;
      },
      setSize(w, h) {
        cssW = w;
        cssH = h;
      },
      resetTelemetry() {
        drawImageCalls.length = 0;
        fillTextCalls.length = 0;
        arcCalls.length = 0;
        strokeCalls.length = 0;
        lineToCount = 0;
      },
      getBoundingClientRect() {
        return { width: cssW, height: cssH, left: 0, top: 0, right: cssW, bottom: cssH };
      },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      removeEventListener(type) {
        listeners.delete(type);
      },
      getContext(kind) {
        if (kind !== '2d') return null;
        return ctx;
      }
    };

    const ctx = {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      font: '10px Consolas, monospace',
      textAlign: 'left',
      textBaseline: 'top',
      imageSmoothingEnabled: true,
      save() {},
      restore() {},
      scale() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {
        lineToCount += 1;
      },
      rect() {},
      clip() {},
      stroke() {
        strokeCalls.push({ strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth });
      },
      arc(x, y, radius, startAngle, endAngle) {
        arcCalls.push({ x, y, radius, startAngle, endAngle, fillStyle: ctx.fillStyle });
      },
      fill() {},
      setLineDash() {},
      strokeRect() {},
      measureText(text) {
        return { width: String(text ?? '').length * 6 };
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createImageData(w, h) {
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
      },
      fillRect(x, y, w, h) {
        if (x === 0 && y === 0 && w >= canvasObj.width && h >= canvasObj.height) {
          clearCount += 1;
          columns.clear();
        }
      },
      putImageData(imageData, dx) {
        columns.set(dx, new Uint8ClampedArray(imageData.data));
      },
      drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh) {
        drawImageCalls.push({ src, sx, sy, sw, sh, dx, dy, dw, dh });
      },
      fillText(text, x, y) {
        fillTextCalls.push({
          text: String(text),
          x,
          y,
          fillStyle: ctx.fillStyle,
          textAlign: ctx.textAlign
        });
      }
    };

    return canvasObj;
  }

  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;

  globalThis.window = { devicePixelRatio: 1, isSecureContext: true };
  globalThis.document = {
    createElement(tagName) {
      if (tagName === 'canvas') {
        const idx = createdBackingCanvases.length;
        const names = ['postBacking', 'basalBacking', 'diffBacking'];
        const c = makeCanvas(names[idx] || `backing_${idx}`, 1, 256);
        createdBackingCanvases.push(c);
        return c;
      }
      return {};
    }
  };

  const mainCanvas = makeCanvas('mainCanvas', initialW, initialH);

  return {
    mainCanvas,
    makeCanvas,
    createdBackingCanvases,
    restore() {
      if (prevDocument === undefined) delete globalThis.document;
      else globalThis.document = prevDocument;
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  };
}

/**
 * Pobla un lote STFT determinista en `store` incluyendo 11 armónicos reales
 * espaciados a `f0Hz` (todos dentro de [100, 4000] Hz si f0Hz = 300 Hz).
 */
function populateStftWithHarmonics(
  store,
  { sampleRate = 48000, durationSec = 2.0, peakFreqHz = 1200, peakU8 = 230, bgU8 = 25, f0Hz = 300 } = {}
) {
  const cfg = getFFTConfigForSampleRate(sampleRate);
  const frameCount = Math.min(cfg.maxFrames, Math.max(1, Math.round(durationSec / cfg.hopSec)));
  const nBins = cfg.numDisplayBins;
  const nHarm = SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS;
  const specU8 = new Uint8Array(frameCount * nBins);
  const f0 = new Float32Array(frameCount);
  const voiced = new Uint8Array(frameCount);
  const rmsDb = new Float32Array(frameCount);
  const harmFreqs = new Float32Array(frameCount * nHarm);
  const harmDbs = new Float32Array(frameCount * nHarm);

  const targetBin = Math.max(0, Math.min(nBins - 1, Math.round(peakFreqHz / cfg.freqStep - cfg.binMin)));

  for (let f = 0; f < frameCount; f++) {
    const base = f * nBins;
    for (let b = 0; b < nBins; b++) {
      specU8[base + b] = Math.abs(b - targetBin) <= 3 ? peakU8 : bgU8;
    }
    f0[f] = f0Hz;
    voiced[f] = 1;
    rmsDb[f] = -18.5;
    const hBase = f * nHarm;
    for (let k = 0; k < nHarm; k++) {
      harmFreqs[hBase + k] = (k + 1) * f0Hz;
      harmDbs[hBase + k] = -12 - k * 2.5;
    }
  }

  store.state.audio.recordedDuration = durationSec;
  const ok = store.appendStftBatch({
    sessionId: store.state.capture.sessionId,
    startFrameIndex: 0,
    frameCount,
    specU8,
    f0,
    voiced,
    rmsDb,
    harmStride: nHarm,
    harmFreqs,
    harmDbs
  });
  assert.equal(ok, true, 'appendStftBatch debe aceptar el lote STFT');
  store.syncLivePostDuration(durationSec);
  return { cfg, frameCount };
}

// ============================================================================
// SUITE 1 — SELECTOR DE ARMÓNICOS (3, 4, 5, 6, 7, 8, 9, 11; INICIAL 4)
// ============================================================================
describe('Suite 1 — Selector de Armónicos (3, 4, 5, 6, 7, 8, 9, 11; inicial 4)', () => {
  it('1.1 SPECTRAL_CONFIG expone HARMONIC_OPTIONS, DEFAULT_VISIBLE_HARMONICS=4, MAX_DISPLAY_HARMONICS=11 y preserva MAX_HARMONICS=7', () => {
    assert.deepEqual(
      Array.from(SPECTRAL_CONFIG.HARMONIC_OPTIONS),
      [3, 4, 5, 6, 7, 8, 9, 11],
      'HARMONIC_OPTIONS debe ser exactamente [3, 4, 5, 6, 7, 8, 9, 11]'
    );
    assert.equal(SPECTRAL_CONFIG.DEFAULT_VISIBLE_HARMONICS, 4);
    assert.equal(SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS, 11);
    assert.equal(SPECTRAL_CONFIG.MAX_HARMONICS, 7, 'MAX_HARMONICS v1.4 debe preservarse en 7');
  });

  it('1.2 index.html contiene un ÚNICO <select id="harmonics-select"> con etiqueta ARMÓNICOS VISIBLES, 8 opciones (4 por defecto) y 0 botones individuales de armónicos', () => {
    const html = fs.readFileSync(path.join(PROJECT_ROOT, 'index.html'), 'utf8');

    const selectIdMatches = html.match(/id="harmonics-select"/g) || [];
    assert.equal(selectIdMatches.length, 1, 'Debe existir un ÚNICO elemento con id="harmonics-select"');

    const labelRe = /<label\b[^>]*for="harmonics-select"[^>]*>\s*ARMÓNICOS VISIBLES\s*<\/label>/;
    assert.equal(labelRe.test(html), true, 'Debe existir la etiqueta ARMÓNICOS VISIBLES asociada a harmonics-select');

    const selectBlockMatch = html.match(/<select\b[^>]*id="harmonics-select"[^>]*>([\s\S]*?)<\/select>/);
    assert.ok(selectBlockMatch, 'Debe existir el bloque <select id="harmonics-select">...</select>');

    const optionRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/g;
    const options = [];
    let m;
    while ((m = optionRe.exec(selectBlockMatch[1])) !== null) {
      const attrs = m[1];
      const valMatch = attrs.match(/value="(\d+)"/);
      assert.ok(valMatch, `Cada <option> debe declarar value numérico: ${m[0]}`);
      options.push({
        value: Number(valMatch[1]),
        selected: /\bselected\b/.test(attrs),
        label: m[2].trim()
      });
    }

    assert.equal(options.length, 8, 'Deben existir exactamente 8 <option> en harmonics-select');
    assert.deepEqual(
      options.map((o) => o.value),
      [3, 4, 5, 6, 7, 8, 9, 11],
      'Las 8 opciones deben ser exactamente 3, 4, 5, 6, 7, 8, 9, 11'
    );

    const selectedOpts = options.filter((o) => o.selected);
    assert.equal(selectedOpts.length, 1, 'Solo una opción debe estar seleccionada por defecto');
    assert.equal(selectedOpts[0].value, 4, 'La opción seleccionada por defecto debe ser 4');

    // Verificar 0 botones individuales de armónicos en todo index.html
    const harmonicBtnMatches =
      html.match(/<button\b[^>]*(?:data-harmonic|btn-harm|harmonic-btn)[^>]*>/gi) || [];
    assert.equal(harmonicBtnMatches.length, 0, 'No deben existir botones individuales de armónicos');
  });

  it('1.3 store.js acepta las 8 opciones válidas, rechaza inválidas (2, 10, 12) y conserva visibleHarmonics tras beginNewSession() y setBaselineSnapshot()', () => {
    const store = createStore();
    assert.equal(store.state.ui.visibleHarmonics, 4, 'Valor inicial en store debe ser 4');

    const validOptions = [3, 4, 5, 6, 7, 8, 9, 11];
    for (const opt of validOptions) {
      assert.equal(store.setVisibleHarmonics(opt), true, `Debe aceptar visibleHarmonics=${opt}`);
      assert.equal(store.state.ui.visibleHarmonics, opt);
    }

    // Rechazar valores fuera del catálogo permitido
    store.setVisibleHarmonics(7);
    for (const bad of [2, 10, 12, 0, -1, 99, Number.NaN]) {
      assert.equal(store.setVisibleHarmonics(bad), false, `Debe rechazar valor inválido ${bad}`);
      assert.equal(store.state.ui.visibleHarmonics, 7, 'Un valor inválido no debe alterar visibleHarmonics');
    }

    // Conservación tras beginNewSession() y setBaselineSnapshot()
    assert.equal(store.setVisibleHarmonics(9), true);
    store.beginNewSession(48000, { deviceLabel: 'Mic Test' });
    assert.equal(store.state.ui.visibleHarmonics, 9, 'beginNewSession() debe conservar visibleHarmonics');

    populateStftWithHarmonics(store, { sampleRate: 48000, durationSec: 1.8, f0Hz: 300 });
    store.setBaselineSnapshot({
      takeId: store.state.capture.sessionId,
      sampleRate: 48000,
      segment: { recordedDuration: 1.8, durationSec: 1.8 },
      provenance: { displayName: 'BASAL_H9.wav', subjectId: 'S01' }
    });
    assert.equal(store.state.ui.visibleHarmonics, 9, 'setBaselineSnapshot() debe conservar visibleHarmonics');

    store.beginNewSession(16000, { deviceLabel: 'Mic Post' });
    assert.equal(store.state.ui.visibleHarmonics, 9, 'Segunda beginNewSession() debe conservar visibleHarmonics');
  });

  it('1.4 fftView.js actualiza inmediatamente marcadores H1..Hk (4 → 8 → 11 → 3) sin alterar los 11 armónicos en store ni las métricas DSP (F0, Jitter, Shimmer, HNR, CPPS)', () => {
    const env = createMockCanvasEnvironment(240, 420);
    try {
      const store = createStore();
      store.beginNewSession(48000, { deviceLabel: 'Mic FFT' });
      populateStftWithHarmonics(store, { sampleRate: 48000, durationSec: 2.0, f0Hz: 300 });

      // Calcular métricas DSP reales v1.4 sobre una vocal sintética /a/ y registrarlas en store
      const vowel = generateSyntheticVowel({
        f0Hz: 150,
        formants: VOWEL_PRESETS.a,
        sampleRate: 48000,
        durationSec: 1.2,
        peakAmp: 0.5
      });
      const pert = analyzePerturbationSegment(vowel, 48000, {
        recordedDuration: 1.2,
        browserDspDisabled: true
      });
      const cpps = computeCPPS(vowel, 48000, {
        recordedDuration: 1.2,
        rmsDb: pert.diagnostics.rmsDb,
        snrDb: pert.diagnostics.snrDb,
        voicedRatio: pert.diagnostics.voicedRatio,
        f0MedianHz: pert.f0.medianHz
      });
      store.setAnalysisResult({
        segment: { startSec: 0, endSec: 1.2, durationSec: 1.2 },
        metrics: {
          f0: pert.f0,
          jitter: pert.jitter,
          shimmer: pert.shimmer,
          hnr: pert.hnr,
          cpps
        },
        diagnostics: pert.diagnostics,
        snapshot: null
      });

      const metricsBefore = structuredClone(store.state.analysis.metrics);
      const harmFreqsBefore = new Float32Array(store.state.stft.harmFreqs);
      const harmDbsBefore = new Float32Array(store.state.stft.harmDbs);

      store.setCursorTime(0.5);
      const fftView = createFFTView(env.mainCanvas, store);

      for (const kVisible of [4, 8, 11, 3]) {
        assert.equal(store.setVisibleHarmonics(kVisible), true);
        env.mainCanvas.resetTelemetry();
        fftView.render();

        const drawnLabels = env.mainCanvas.fillTextCalls
          .map((c) => c.text)
          .filter((t) => /^H\d+$/.test(t));
        const expectedLabels = Array.from({ length: kVisible }, (_, idx) => `H${idx + 1}`);
        assert.deepEqual(
          drawnLabels,
          expectedLabels,
          `Con visibleHarmonics=${kVisible}, fftView debe dibujar exactamente ${expectedLabels.join(', ')}`
        );

        const greenDots = env.mainCanvas.arcCalls.filter((a) => a.fillStyle === '#00ff9d');
        assert.equal(
          greenDots.length,
          kVisible,
          `Con visibleHarmonics=${kVisible}, deben dibujarse exactamente ${kVisible} marcadores circulares verdes`
        );

        // El array completo de 11 armónicos en store y las métricas DSP permanecen inalterados
        const frame = store.getFrameAt(0.5);
        assert.equal(frame.harmonics.length, 11, 'store debe conservar siempre los 11 armónicos completos');
        assert.deepEqual(store.state.stft.harmFreqs, harmFreqsBefore);
        assert.deepEqual(store.state.stft.harmDbs, harmDbsBefore);
        assert.deepStrictEqual(store.state.analysis.metrics, metricsBefore);
      }

      fftView.destroy();
    } finally {
      env.restore();
    }
  });
});

// ============================================================================
// SUITE 2 — ESCALAS TEMPORALES DINÁMICAS (1.8 s, 3 s, 5 s, 12 s, 30 s)
// ============================================================================
describe('Suite 2 — Escalas Temporales Dinámicas (1.8 s, 3 s, 5 s, 12 s, 30 s)', () => {
  it('2.1 createTimeScale y store.setCanonicalAudio ajustan AUTO exactamente a [0, dur] para 1.8, 3.0, 5.0, 12.0 y 30.0 s sin topes fijos', () => {
    const durations = [1.8, 3.0, 5.0, 12.0, 30.0];
    const store = createStore();

    for (const dur of durations) {
      const ts = createTimeScale(dur);
      assert.equal(ts.totalDurationSec, dur);
      assert.equal(ts.viewStartSec, 0);
      assert.equal(ts.viewEndSec, dur);
      assert.equal(ts.mode, 'auto');

      store.setCanonicalAudio({
        sourceType: 'file',
        originalSampleRate: 16000,
        durationSeconds: dur,
        metadata: { fileName: `audio_${dur}s.wav` },
        samples: { channelPolicy: 'mono-native' }
      });

      const postTs = store.state.capture.postTimeScale;
      assert.equal(postTs.totalDurationSec, dur, `totalDurationSec debe ser exactamente ${dur} s`);
      assert.equal(postTs.viewStartSec, 0);
      assert.equal(postTs.viewEndSec, dur, `viewEndSec en AUTO debe ser exactamente ${dur} s`);
      assert.equal(postTs.mode, 'auto');

      const win = store.getSpecWindow(null, 'post');
      assert.equal(win.start, 0);
      assert.equal(win.end, dur);
      assert.equal(win.totalDuration, dur);
      assert.equal(win.mode, 'auto');

      const nice = computeNiceTimeTicks(0, dur, 7);
      assert.ok(nice.ticks.length >= 2, `Ticks válidos para ${dur} s`);
      assert.equal(nice.ticks[0], 0);
      assert.ok(nice.ticks[nice.ticks.length - 1] <= dur + 1e-6);
    }
  });

  it('2.2 Todos los controles temporales funcionan con exactitud: AUTO, ZOOM +, ZOOM -, AJUSTAR SELECCIÓN, DESPLAZAMIENTO (panDelta/panRatio/getPanRatio) y RESTAURAR', () => {
    // 1) Funciones puras de timeScale.js
    const base30 = createTimeScale(30.0, { segmentStartSec: 10.0, segmentEndSec: 14.0 });
    assert.equal(getPanRatio(base30), 0);

    const z1 = zoomTimeScale(base30, 0.5, 15.0);
    assert.equal(z1.mode, 'manual');
    assert.ok(Math.abs((z1.viewEndSec - z1.viewStartSec) - 15.0) < 1e-6);
    assert.ok(Math.abs(z1.viewStartSec - 7.5) < 1e-6);
    assert.ok(Math.abs(z1.viewEndSec - 22.5) < 1e-6);
    assert.ok(Math.abs(getPanRatio(z1) - 0.5) < 1e-6);

    // panDelta mantiene el ancho y acota estrictamente a [0, 30]
    const pPlus = panTimeScaleByDelta(z1, 5.0);
    assert.ok(Math.abs(pPlus.viewStartSec - 12.5) < 1e-6);
    assert.ok(Math.abs(pPlus.viewEndSec - 27.5) < 1e-6);

    const pClampRight = panTimeScaleByDelta(z1, 500.0);
    assert.ok(Math.abs(pClampRight.viewStartSec - 15.0) < 1e-6);
    assert.ok(Math.abs(pClampRight.viewEndSec - 30.0) < 1e-6);
    assert.ok(Math.abs(getPanRatio(pClampRight) - 1.0) < 1e-6);

    // panRatio + getPanRatio
    const pRatio0 = panTimeScaleToRatio(z1, 0);
    assert.equal(pRatio0.viewStartSec, 0);
    assert.equal(pRatio0.viewEndSec, 15.0);
    assert.equal(getPanRatio(pRatio0), 0);

    const pRatioHalf = panTimeScaleToRatio(z1, 0.5);
    assert.ok(Math.abs(pRatioHalf.viewStartSec - 7.5) < 1e-6);
    assert.ok(Math.abs(getPanRatio(pRatioHalf) - 0.5) < 1e-6);

    const pRatio1 = panTimeScaleToRatio(z1, 1.0);
    assert.ok(Math.abs(pRatio1.viewEndSec - 30.0) < 1e-6);
    assert.ok(Math.abs(getPanRatio(pRatio1) - 1.0) < 1e-6);

    // ZOOM - devuelve a AUTO cuando alcanza la duración total
    const zOut = zoomTimeScale(z1, 2.5, 15.0);
    assert.equal(zOut.mode, 'auto');
    assert.equal(zOut.viewStartSec, 0);
    assert.equal(zOut.viewEndSec, 30.0);

    // Límite inferior de zoom (MIN_ZOOM_SPAN_SEC = 0.15 s)
    let tiny = base30;
    for (let i = 0; i < 30; i++) tiny = zoomTimeScale(tiny, 0.5, 12.0);
    assert.ok(tiny.viewEndSec - tiny.viewStartSec >= MIN_ZOOM_SPAN_SEC - 1e-6);

    // fitSelection y restore / auto
    const sel = fitSelectionTimeScale(base30, 10.0, 14.0, 0.08);
    assert.equal(sel.mode, 'selection');
    assert.ok(sel.viewStartSec < 10.0 && sel.viewStartSec >= 0);
    assert.ok(sel.viewEndSec > 14.0 && sel.viewEndSec <= 30.0);

    const autoBack = fitAutoTimeScale(sel);
    assert.equal(autoBack.mode, 'auto');
    assert.equal(autoBack.viewStartSec, 0);
    assert.equal(autoBack.viewEndSec, 30.0);

    const restored = restoreTimeScale(z1);
    assert.equal(restored.mode, 'auto');
    assert.equal(restored.viewStartSec, 0);
    assert.equal(restored.viewEndSec, 30.0);

    // 2) Flujo equivalente vía store.updateTimeScale()
    const store = createStore();
    store.setCanonicalAudio({
      sourceType: 'file',
      durationSeconds: 30.0,
      samples: { channelPolicy: 'mono-native' }
    });

    store.updateTimeScale('zoomIn', { target: 'post', anchorSec: 15.0 });
    const afterZoomIn = store.state.capture.postTimeScale;
    assert.equal(afterZoomIn.mode, 'manual');
    assert.ok(afterZoomIn.viewEndSec - afterZoomIn.viewStartSec < 30.0);

    const spanAfterZoomIn = afterZoomIn.viewEndSec - afterZoomIn.viewStartSec;
    store.updateTimeScale('panDelta', { target: 'post', deltaSec: 2.0 });
    assert.ok(
      Math.abs((store.state.capture.postTimeScale.viewEndSec - store.state.capture.postTimeScale.viewStartSec) - spanAfterZoomIn) < 1e-6
    );

    store.updateTimeScale('panRatio', { target: 'post', ratio: 1.0 });
    assert.ok(Math.abs(store.state.capture.postTimeScale.viewEndSec - 30.0) < 1e-6);
    assert.ok(Math.abs(getPanRatio(store.state.capture.postTimeScale) - 1.0) < 1e-6);

    store.updateTimeScale('fitSelection', { target: 'post', startSec: 8.0, endSec: 12.0 });
    assert.equal(store.state.capture.postTimeScale.mode, 'selection');
    assert.ok(store.state.capture.postTimeScale.viewStartSec <= 8.0);
    assert.ok(store.state.capture.postTimeScale.viewEndSec >= 12.0);

    store.updateTimeScale('zoomOut', { target: 'post' });
    assert.ok(
      store.state.capture.postTimeScale.viewEndSec - store.state.capture.postTimeScale.viewStartSec > 4.0
    );

    store.updateTimeScale('auto', { target: 'post' });
    assert.equal(store.state.capture.postTimeScale.mode, 'auto');
    assert.equal(store.state.capture.postTimeScale.viewStartSec, 0);
    assert.equal(store.state.capture.postTimeScale.viewEndSec, 30.0);

    store.updateTimeScale('zoomIn', { target: 'post', anchorSec: 6.0 });
    assert.equal(store.state.capture.postTimeScale.mode, 'manual');
    store.updateTimeScale('restore', { target: 'post' });
    assert.equal(store.state.capture.postTimeScale.mode, 'auto');
    assert.equal(store.state.capture.postTimeScale.viewStartSec, 0);
    assert.equal(store.state.capture.postTimeScale.viewEndSec, 30.0);
  });

  it('2.3 Independencia total entre BASAL (1.8 s) y POST-TAREA (30.0 s): zoom/pan en POST no altera BASAL y zoom en BASAL no fuerza a POST a 1.8 s', () => {
    const store = createStore();

    // Fijar BASAL de 1.8 s
    store.beginNewSession(16000, { deviceLabel: 'Mic Basal' });
    populateStftWithHarmonics(store, { sampleRate: 16000, durationSec: 1.8, f0Hz: 200 });
    store.setBaselineSnapshot({
      takeId: store.state.capture.sessionId,
      sampleRate: 16000,
      segment: { recordedDuration: 1.8, durationSec: 1.8, startSec: 0, endSec: 1.8 },
      provenance: { displayName: 'BASAL_1_8s.wav', subjectId: 'P01', durationSeconds: 1.8 }
    });

    // Cargar POST-TAREA de 30.0 s
    store.beginNewSession(48000, { deviceLabel: 'Mic Post' });
    store.setCanonicalAudio({
      sourceType: 'file',
      originalSampleRate: 48000,
      durationSeconds: 30.0,
      metadata: { fileName: 'POST_30s.wav' },
      samples: { channelPolicy: 'mono-native' }
    });

    assert.equal(store.state.capture.basalTimeScale.totalDurationSec, 1.8);
    assert.equal(store.state.capture.basalTimeScale.viewEndSec, 1.8);
    assert.equal(store.state.capture.postTimeScale.totalDurationSec, 30.0);
    assert.equal(store.state.capture.postTimeScale.viewEndSec, 30.0);

    // Zoom y pan sobre POST NO modifican basalTimeScale
    const basalSnapshotBefore = structuredClone(store.state.capture.basalTimeScale);
    store.updateTimeScale('zoomIn', { target: 'post', anchorSec: 18.0 });
    store.updateTimeScale('panDelta', { target: 'post', deltaSec: 3.5 });
    store.updateTimeScale('panRatio', { target: 'post', ratio: 0.75 });
    assert.deepStrictEqual(
      store.state.capture.basalTimeScale,
      basalSnapshotBefore,
      'Zoom/pan en POST no debe modificar basalTimeScale'
    );

    // Zoom y pan sobre BASAL NO alteran postTimeScale ni fuerzan POST a 1.8 s
    const postSnapshotBefore = structuredClone(store.state.capture.postTimeScale);
    store.updateTimeScale('zoomIn', { target: 'basal', anchorSec: 0.9 });
    store.updateTimeScale('panRatio', { target: 'basal', ratio: 0.25 });

    assert.equal(store.state.capture.basalTimeScale.mode, 'manual');
    assert.ok(store.state.capture.basalTimeScale.viewEndSec - store.state.capture.basalTimeScale.viewStartSec < 1.8);
    assert.deepStrictEqual(
      store.state.capture.postTimeScale,
      postSnapshotBefore,
      'Zoom/pan en BASAL no debe modificar postTimeScale ni forzar POST a 1.8 s'
    );
    assert.equal(store.state.capture.postTimeScale.totalDurationSec, 30.0);
    assert.ok(store.state.capture.postTimeScale.viewEndSec > 1.8);
  });

  it('2.4 waveformView.js dibuja un canonicalAudio de 30.0 s sobre [0, 30.0] en AUTO y acerca al hacer ZOOM + sin modificar las muestras PCM originales', () => {
    const env = createMockCanvasEnvironment(900, 120);
    try {
      const FS = 16000;
      const DUR = 30.0;
      const totalSamples = Math.round(FS * DUR);
      const pcm = new Float32Array(totalSamples);
      for (let i = 0; i < totalSamples; i++) {
        const t = i / FS;
        const amp = t < 10 ? 0.35 : t < 20 ? 0.7 : 0.25;
        pcm[i] = amp * Math.sin(2 * Math.PI * 180 * t);
      }
      const pcmOriginalCopy = new Float32Array(pcm);

      const store = createStore();
      store.beginNewSession(FS, { deviceLabel: 'Archivo 30 s' });
      store.setCanonicalAudio(
        {
          sourceType: 'file',
          originalSampleRate: FS,
          durationSeconds: DUR,
          metadata: { fileName: 'voz_30s.wav' },
          samples: { workingMono: pcm, channelPolicy: 'mono-native' }
        },
        0,
        12.0
      );

      const wfView = createWaveformView(env.mainCanvas, store);

      // Render en modo AUTO -> eje X completo [0s .. 30s]
      env.mainCanvas.resetTelemetry();
      wfView.render();

      const autoTexts = env.mainCanvas.fillTextCalls.map((c) => c.text);
      assert.ok(
        autoTexts.some((t) => /^0(?:\.0)?s$/.test(t)),
        `En AUTO debe iniciar en 0s. Textos: ${autoTexts.join(' | ')}`
      );
      assert.ok(
        autoTexts.some((t) => /^30(?:\.0)?s$/.test(t)),
        `En AUTO un audio de 30 s debe mostrar 30s al final del eje X. Textos: ${autoTexts.join(' | ')}`
      );
      assert.ok(env.mainCanvas.lineToCount > 200, 'Debe dibujar las columnas PCM reales de la forma de onda');

      // Aplicar ZOOM + dos veces centrado en 15.0 s -> sub-ventana estrecha dentro de (0, 30)
      store.updateTimeScale('zoomIn', { target: 'post', anchorSec: 15.0 });
      store.updateTimeScale('zoomIn', { target: 'post', anchorSec: 15.0 });
      const zoomedTs = store.state.capture.postTimeScale;
      assert.ok(zoomedTs.viewStartSec > 5.0 && zoomedTs.viewEndSec < 25.0);

      env.mainCanvas.resetTelemetry();
      wfView.render();

      const zoomTimeTicks = env.mainCanvas.fillTextCalls
        .map((c) => c.text)
        .filter((t) => /^\d+(?:\.\d+)?s$/.test(t))
        .map((t) => parseFloat(t));

      assert.ok(zoomTimeTicks.length >= 2, 'En ZOOM + debe renderizar ticks temporales de la sub-ventana');
      assert.ok(zoomTimeTicks[0] > 4.0, `Primer tick tras ZOOM + debe ser > 4 s (obtuvo ${zoomTimeTicks[0]})`);
      assert.ok(
        zoomTimeTicks[zoomTimeTicks.length - 1] < 26.0,
        `Último tick tras ZOOM + debe ser < 26 s (obtuvo ${zoomTimeTicks[zoomTimeTicks.length - 1]})`
      );
      assert.ok(env.mainCanvas.lineToCount > 200, 'En ZOOM + debe seguir dibujando las columnas PCM');

      // Las muestras PCM originales permanecen 100 % intactas
      assert.deepEqual(pcm, pcmOriginalCopy, 'Renderizar y hacer zoom nunca debe mutar las muestras PCM originales');

      wfView.destroy();
    } finally {
      env.restore();
    }
  });
});

// ============================================================================
// SUITE 3 — ESPECTROGRAMAS EN 2 COLUMNAS + FALLBACK ESTRECHO + RESTAURACIÓN
// ============================================================================
describe('Suite 3 — Espectrogramas en 2 Columnas (BASAL izq | POST-TAREA der) + Fallback Estrecho + Restauración', () => {
  it('3.1 Cambia automáticamente de 2 columnas (820×420) → apilado vertical (420×420) → 2 columnas (1200×520) sin perder estado ni escalas', () => {
    const env = createMockCanvasEnvironment(820, 420);
    try {
      const store = createStore();
      const view = createSpectrogramView(env.mainCanvas, store);
      const [postBacking, basalBacking] = env.createdBackingCanvases;

      // Configurar BASAL (1.8 s @ 16 kHz)
      store.beginNewSession(16000, { deviceLabel: 'Mic Basal' });
      populateStftWithHarmonics(store, {
        sampleRate: 16000,
        durationSec: 1.8,
        peakFreqHz: 950,
        f0Hz: 250
      });
      store.setBaselineSnapshot({
        takeId: store.state.capture.sessionId,
        sampleRate: 16000,
        segment: { recordedDuration: 1.8, durationSec: 1.8, startSec: 0, endSec: 1.8 },
        provenance: { displayName: 'BASAL_2COL.wav', subjectId: 'CF02', durationSeconds: 1.8 }
      });

      // Configurar POST-TAREA (4.5 s @ 48 kHz)
      store.beginNewSession(48000, { deviceLabel: 'Mic Post' });
      populateStftWithHarmonics(store, {
        sampleRate: 48000,
        durationSec: 4.5,
        peakFreqHz: 2400,
        f0Hz: 280
      });
      store.setCanonicalAudio({
        sourceType: 'file',
        originalSampleRate: 48000,
        durationSeconds: 4.5,
        metadata: { fileName: 'POST_2COL.wav' },
        samples: { channelPolicy: 'mono-native' }
      });

      // Fijar estado personalizado (armónicos y escalas independientes)
      assert.equal(store.setVisibleHarmonics(8), true);
      assert.equal(store.setSpectrogramMode('dual'), true);
      store.updateTimeScale('zoomIn', { target: 'basal', anchorSec: 0.9 });
      store.updateTimeScale('zoomIn', { target: 'post', anchorSec: 2.2 });

      const baselineStftRef = store.state.session.baselineStft;
      const postStftRef = store.state.stft;
      const basalScaleBefore = structuredClone(store.state.capture.basalTimeScale);
      const postScaleBefore = structuredClone(store.state.capture.postTimeScale);

      // PASO 1: w = 820, h = 420 (>= 520 px) -> 2 columnas lado a lado
      env.mainCanvas.setSize(820, 420);
      env.mainCanvas.resetTelemetry();
      view.render();

      assert.equal(view.getEffectiveMode(), 'dual');
      assert.equal(env.mainCanvas.drawImageCalls.length, 2);
      const [leftDraw, rightDraw] = env.mainCanvas.drawImageCalls;
      assert.strictEqual(leftDraw.src, basalBacking, 'Columna izquierda debe ser BASAL');
      assert.strictEqual(rightDraw.src, postBacking, 'Columna derecha debe ser POST-TAREA');
      assert.ok(
        leftDraw.dx + leftDraw.dw <= rightDraw.dx,
        `En 820×420 BASAL debe quedar a la izquierda de POST sin solaparse (${leftDraw.dx + leftDraw.dw} <= ${rightDraw.dx})`
      );
      assert.equal(leftDraw.dy, rightDraw.dy, 'En 2 columnas ambos paneles comparten la misma coordenada Y');
      assert.equal(leftDraw.dh, rightDraw.dh, 'En 2 columnas ambos paneles comparten la misma altura de frecuencia');

      // PASO 2: w = 420, h = 420 (< 520 px) -> fallback automático a apilado vertical
      env.mainCanvas.setSize(420, 420);
      env.mainCanvas.resetTelemetry();
      view.render();

      assert.equal(env.mainCanvas.drawImageCalls.length, 2);
      const [topDraw, botDraw] = env.mainCanvas.drawImageCalls;
      assert.strictEqual(topDraw.src, basalBacking, 'En fallback estrecho la banda superior debe ser BASAL');
      assert.strictEqual(botDraw.src, postBacking, 'En fallback estrecho la banda inferior debe ser POST-TAREA');
      assert.ok(topDraw.dy < botDraw.dy, 'En 420×420 debe pasar automáticamente a apilado vertical');
      assert.ok(topDraw.dy + topDraw.dh < botDraw.dy, 'Las bandas apiladas no deben solaparse verticalmente');
      assert.equal(topDraw.dx, botDraw.dx, 'En apilado vertical ambas bandas comparten el mismo origen X');

      // PASO 3: w = 1200, h = 520 -> recupera automáticamente las 2 columnas sin perder estado
      env.mainCanvas.setSize(1200, 520);
      env.mainCanvas.resetTelemetry();
      view.render();

      assert.equal(env.mainCanvas.drawImageCalls.length, 2);
      const [restoredLeft, restoredRight] = env.mainCanvas.drawImageCalls;
      assert.strictEqual(restoredLeft.src, basalBacking);
      assert.strictEqual(restoredRight.src, postBacking);
      assert.ok(
        restoredLeft.dx + restoredLeft.dw <= restoredRight.dx,
        'Al restaurar a 1200×520 debe recuperar automáticamente las 2 columnas lado a lado'
      );
      assert.equal(restoredLeft.dy, restoredRight.dy);
      assert.equal(restoredLeft.dh, restoredRight.dh);

      // Verificación estricta de preservación de estado tras el ciclo completo de redimensionamiento
      assert.strictEqual(store.state.session.baselineStft, baselineStftRef, 'baselineStft intacto');
      assert.strictEqual(store.state.stft, postStftRef, 'stft activo intacto');
      assert.equal(store.state.ui.visibleHarmonics, 8, 'visibleHarmonics intacto');
      assert.deepStrictEqual(store.state.capture.basalTimeScale, basalScaleBefore, 'basalTimeScale intacta');
      assert.deepStrictEqual(store.state.capture.postTimeScale, postScaleBefore, 'postTimeScale intacta');

      view.destroy();
    } finally {
      env.restore();
    }
  });
});

// ============================================================================
// SUITE 4 — AUDITORÍA RESPONSIVA, RESPALDO E INTEGRIDAD DSP v1.4
// ============================================================================
describe('Suite 4 — Auditoría Responsiva, Respaldo e Integridad DSP v1.4', () => {
  it('4.1 index.html cumple auditoría responsiva (0 ocurrencias de 100vw, media queries 1179/679/720px, panel FFT reducido y los 6 controles temporales)', () => {
    const html = fs.readFileSync(path.join(PROJECT_ROOT, 'index.html'), 'utf8');

    assert.equal(/100vw/i.test(html), false, 'index.html no debe contener 100vw (evita overflow horizontal)');

    assert.equal(html.includes('1179px'), true, 'Debe incluir media query responsiva para 1179px');
    assert.equal(html.includes('679px'), true, 'Debe incluir media query responsiva para 679px');
    assert.equal(html.includes('720px'), true, 'Debe incluir media query responsiva para 720px');

    assert.equal(
      html.includes('clamp(178px, 16vw, 245px)'),
      true,
      'Debe incluir la reducción del panel FFT a clamp(178px, 16vw, 245px)'
    );

    const requiredTimeControls = [
      'id="btn-time-auto"',
      'id="btn-time-zoom-in"',
      'id="btn-time-zoom-out"',
      'id="btn-time-fit-sel"',
      'id="time-pan-slider"',
      'id="btn-time-reset"'
    ];
    for (const ctrl of requiredTimeControls) {
      assert.equal(html.includes(ctrl), true, `index.html debe incluir el control temporal ${ctrl}`);
    }
  });

  it('4.2 BACKUP_VERSION_ANTES_VISUALIZACION_DINAMICA/MANIFEST_SHA256.json íntegro y archivos protegidos (index_original_backup.html, AUDITORIA_TECNICA.md, js/dsp/pitch.js) intactos', () => {
    const backupDir = path.join(PROJECT_ROOT, 'BACKUP_VERSION_ANTES_VISUALIZACION_DINAMICA');
    const manifestPath = path.join(backupDir, 'MANIFEST_SHA256.json');
    assert.equal(fs.existsSync(manifestPath), true, 'MANIFEST_SHA256.json del respaldo debe existir');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.verifiedIntegrity, true, 'verifiedIntegrity debe ser true');
    assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0);
    assert.equal(manifest.files.length, manifest.totalFiles, 'files.length debe coincidir con totalFiles');

    const shaByRelPath = new Map();
    for (const entry of manifest.files) {
      const fullBackupPath = path.join(backupDir, entry.path);
      assert.equal(fs.existsSync(fullBackupPath), true, `Archivo respaldado faltante: ${entry.path}`);
      const buf = fs.readFileSync(fullBackupPath);
      assert.equal(buf.length, entry.sizeBytes, `Tamaño alterado en respaldo: ${entry.path}`);
      const digest = crypto.createHash('sha256').update(buf).digest('hex');
      assert.equal(digest, entry.sha256, `SHA-256 inválido en respaldo: ${entry.path}`);
      shaByRelPath.set(entry.path, entry.sha256);
    }

    // Verificar que los archivos protegidos en raíz permanecen bit-a-bit idénticos al respaldo
    const protectedFiles = ['index_original_backup.html', 'AUDITORIA_TECNICA.md', 'js/dsp/pitch.js'];
    for (const rel of protectedFiles) {
      const rootFile = path.join(PROJECT_ROOT, rel);
      assert.equal(fs.existsSync(rootFile), true, `Archivo protegido faltante en proyecto: ${rel}`);
      const expectedSha = shaByRelPath.get(rel);
      assert.ok(expectedSha, `El manifiesto debe registrar SHA-256 de ${rel}`);
      const currentSha = crypto.createHash('sha256').update(fs.readFileSync(rootFile)).digest('hex');
      assert.equal(currentSha, expectedSha, `${rel} debe permanecer intacto respecto al respaldo`);
    }

    // Confirmar símbolos críticos intactos en js/dsp/pitch.js
    const pitchSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'js/dsp/pitch.js'), 'utf8');
    for (const sym of ['createPitchEstimator', 'estimatePitchYIN', 'extractHarmonics', 'createPitchTracker']) {
      assert.equal(pitchSrc.includes(sym), true, `js/dsp/pitch.js debe conservar ${sym}`);
    }
  });
});

// ============================================================================
// SUITE 5 — ESCALA ARMÓNICA ADAPTATIVA DEL ESPECTROGRAMA Y FFT
// ============================================================================
describe('Suite 5 — Escala Armónica Adaptativa del Espectrograma y FFT (freqScale.js)', () => {
  it('5.1 computeHarmonicFreqRange escala monotónicamente para N=3..11 según F0, deja margen sobre H_N y vuelve a 100–4000 Hz en modo full', () => {
    for (const f0Hz of [120, 180, 280]) {
      let prevFMax = 0;
      for (const n of SPECTRAL_CONFIG.HARMONIC_OPTIONS) {
        const range = computeHarmonicFreqRange({ f0Hz, visibleHarmonics: n, mode: 'harmonic' });
        assert.equal(range.fMin, SPECTRAL_CONFIG.F_MIN);
        assert.ok(range.fMax >= prevFMax, `fMax debe ser monotónico para F0=${f0Hz} Hz, N=${n}`);
        assert.ok(range.fMax <= SPECTRAL_CONFIG.F_MAX, `fMax no debe exceder 4000 Hz (F0=${f0Hz}, N=${n})`);
        const expectedTop = Math.min(SPECTRAL_CONFIG.F_MAX, n * f0Hz);
        assert.ok(range.fMax >= expectedTop, `fMax (${range.fMax}) debe contener H${n} (${n * f0Hz} Hz)`);
        if (n * f0Hz + 120 < SPECTRAL_CONFIG.F_MAX) {
          assert.equal(range.isZoomed, true, `Debe activar zoom armónico para F0=${f0Hz}, N=${n}`);
          assert.ok(range.fMax > n * f0Hz, `Debe incluir margen visual superior sobre H${n}`);
        }
        const ticks = computeNiceFreqTicks(range.fMin, range.fMax, 6);
        assert.ok(ticks.length >= 2, 'computeNiceFreqTicks debe generar al menos 2 marcas');
        assert.ok(ticks[0] >= Math.round(range.fMin), 'Primera marca >= fMin');
        assert.ok(ticks[ticks.length - 1] <= Math.round(range.fMax), 'Última marca <= fMax');
        for (let i = 1; i < ticks.length; i++) {
          assert.ok(ticks[i] > ticks[i - 1], 'Las marcas de frecuencia deben ser estrictamente crecientes');
        }
        prevFMax = range.fMax;
      }

      // Modo full siempre retorna 100–4000 Hz sin zoom
      const full = computeHarmonicFreqRange({ f0Hz, visibleHarmonics: 4, mode: 'full' });
      assert.equal(full.fMin, SPECTRAL_CONFIG.F_MIN);
      assert.equal(full.fMax, SPECTRAL_CONFIG.F_MAX);
      assert.equal(full.isZoomed, false);
    }

    // Sin F0 válida retorna escala completa 100–4000 Hz
    const fallback = computeHarmonicFreqRange({ f0Hz: null, visibleHarmonics: 4, mode: 'harmonic' });
    assert.equal(fallback.fMin, 100);
    assert.equal(fallback.fMax, 4000);
    assert.equal(fallback.isZoomed, false);

    // Proyección vertical monotónica: fMax -> padT, fMin -> padT + plotH
    assert.equal(freqToYInRange(900, 100, 900, 10, 200), 10);
    assert.equal(freqToYInRange(100, 100, 900, 10, 200), 210);
    assert.equal(freqToYInRange(500, 100, 900, 10, 200), 110);

    // Mediana robusta de F0 desde pista STFT
    const f0Track = new Float32Array([0, 180, 182, 184, 360, 181]);
    const voicedTrack = new Uint8Array([0, 1, 1, 1, 1, 1]);
    assert.equal(extractReferenceF0FromTrack(f0Track, voicedTrack, 6), 182);
  });

  it('5.2 Cambiar visibleHarmonics (3 → 4 → 5 → 11) y alternar 4 kHz reescala espectrograma y FFT al instante sin alterar specU8 ni el zoom temporal', () => {
    const specEnv = createMockCanvasEnvironment(820, 380);
    const fftEnv = createMockCanvasEnvironment(210, 380);
    try {
      const store = createStore();
      store.beginNewSession(48000, { deviceLabel: 'Mic Adaptativo' });
      populateStftWithHarmonics(store, { sampleRate: 48000, durationSec: 4.0, f0Hz: 180 });
      store.setCanonicalAudio({
        sourceType: 'file',
        originalSampleRate: 48000,
        durationSeconds: 4.0,
        metadata: { fileName: 'VOZ_180HZ.wav' },
        samples: { channelPolicy: 'mono-native' }
      });

      // Posicionar cursor sobre un frame sonoro y aplicar zoom temporal antes de cambiar armónicos
      store.setCursorTime(2.0);
      store.updateTimeScale('zoomIn', { target: 'post', anchorSec: 2.0 });
      const timeScaleBefore = structuredClone(store.state.capture.postTimeScale);
      const specU8CopyBefore = new Uint8Array(store.state.stft.specU8.subarray(0, store.state.stft.numBins * 10));

      const specView = createSpectrogramView(specEnv.mainCanvas, store);
      const fftView = createFFTView(fftEnv.mainCanvas, store);

      const observedMaxByN = new Map();
      for (const n of [3, 4, 5, 11]) {
        assert.equal(store.setVisibleHarmonics(n), true);
        assert.equal(store.state.ui.freqScaleMode, 'harmonic');

        const range = store.getAdaptiveFreqRange('post');
        observedMaxByN.set(n, range.fMax);

        specEnv.mainCanvas.resetTelemetry();
        fftEnv.mainCanvas.resetTelemetry();
        specView.render();
        fftView.render();

        const specTexts = specEnv.mainCanvas.fillTextCalls.map((c) => c.text);
        const fftTexts = fftEnv.mainCanvas.fillTextCalls.map((c) => c.text);
        const expectedPill = `${Math.round(range.fMin)}–${Math.round(range.fMax)} Hz`;

        assert.ok(
          specTexts.some((t) => t.includes(expectedPill)),
          `Espectrograma debe mostrar rango ${expectedPill} para N=${n}. Textos: ${specTexts.join(' | ')}`
        );
        assert.ok(
          specTexts.includes(`H${n}`) && !specTexts.includes(`H${n + 1}`),
          `Espectrograma debe mostrar hasta H${n} sin H${n + 1}. Textos: ${specTexts.join(' | ')}`
        );
        assert.ok(
          fftTexts.includes(`H${n}`) && !fftTexts.includes(`H${n + 1}`),
          `FFT debe sincronizar marcadores hasta H${n} sin H${n + 1}. Textos: ${fftTexts.join(' | ')}`
        );
      }

      assert.ok(observedMaxByN.get(3) < observedMaxByN.get(4));
      assert.ok(observedMaxByN.get(4) < observedMaxByN.get(5));
      assert.ok(observedMaxByN.get(5) < observedMaxByN.get(11));

      // Botón 4 kHz (full) restaura 100–4000 Hz inmediatamente
      assert.equal(store.setFreqScaleMode('full'), true);
      specEnv.mainCanvas.resetTelemetry();
      specView.render();
      const fullTexts = specEnv.mainCanvas.fillTextCalls.map((c) => c.text);
      assert.ok(fullTexts.includes('4000'), 'Modo 4 kHz debe restaurar tope 4000 Hz en espectrograma');

      // Volver a elegir armónicos reactiva modo 'harmonic'
      assert.equal(store.setVisibleHarmonics(4), true);
      assert.equal(store.state.ui.freqScaleMode, 'harmonic');
      assert.equal(store.getAdaptiveFreqRange('post').fMax, observedMaxByN.get(4));

      // Integridad estricta: specU8 y zoom temporal NO fueron alterados
      assert.deepStrictEqual(
        store.state.stft.specU8.subarray(0, store.state.stft.numBins * 10),
        specU8CopyBefore,
        'Cambiar escala vertical no debe modificar el buffer STFT specU8'
      );
      assert.deepStrictEqual(
        store.state.capture.postTimeScale,
        timeScaleBefore,
        'Cambiar armónicos visibles no debe alterar ni reiniciar el zoom temporal'
      );

      specView.destroy();
      fftView.destroy();
    } finally {
      specEnv.restore();
      fftEnv.restore();
    }
  });

  it('5.3 En modo dual 2 columnas con distinta F0 (BASAL 125 Hz vs POST 215 Hz), cada grabación adapta su eje vertical de forma independiente', () => {
    const env = createMockCanvasEnvironment(900, 420);
    try {
      const store = createStore();
      store.setVisibleHarmonics(4);

      // BASAL: voz masculina ~125 Hz
      store.beginNewSession(16000, { deviceLabel: 'BASAL 125 Hz' });
      populateStftWithHarmonics(store, { sampleRate: 16000, durationSec: 2.0, f0Hz: 125 });
      store.setBaselineSnapshot({
        takeId: store.state.capture.sessionId,
        sampleRate: 16000,
        segment: { recordedDuration: 2.0, durationSec: 2.0, startSec: 0, endSec: 2.0 },
        provenance: { displayName: 'MC04_BASAL.wav', subjectId: 'MC04' }
      });

      // POST: voz femenina ~215 Hz
      store.beginNewSession(48000, { deviceLabel: 'POST 215 Hz' });
      populateStftWithHarmonics(store, { sampleRate: 48000, durationSec: 3.0, f0Hz: 215 });
      store.setCanonicalAudio({
        sourceType: 'file',
        originalSampleRate: 48000,
        durationSeconds: 3.0,
        metadata: { fileName: 'CF02_POST.wav' },
        samples: { channelPolicy: 'mono-native' }
      });
      store.setSpectrogramMode('dual');

      const basalRange = store.getAdaptiveFreqRange('basal');
      const postRange = store.getAdaptiveFreqRange('post');
      assert.equal(basalRange.isZoomed, true);
      assert.equal(postRange.isZoomed, true);
      assert.ok(basalRange.fMax < 700, `BASAL (125 Hz, N=4) debe enfocar <700 Hz (obtenido: ${basalRange.fMax})`);
      assert.ok(postRange.fMax > 900, `POST (215 Hz, N=4) debe enfocar >900 Hz (obtenido: ${postRange.fMax})`);
      assert.ok(postRange.fMax - basalRange.fMax >= 250, 'BASAL y POST deben conservar rangos verticales independientes');

      const view = createSpectrogramView(env.mainCanvas, store);
      env.mainCanvas.resetTelemetry();
      view.render();

      assert.equal(env.mainCanvas.drawImageCalls.length, 2, 'Debe dibujar las 2 columnas BASAL y POST');
      const [leftDraw, rightDraw] = env.mainCanvas.drawImageCalls;
      assert.ok(
        rightDraw.dx - (leftDraw.dx + leftDraw.dw) >= 40,
        'Debe reservar separación entre columnas para el eje Y independiente de POST'
      );

      const texts = env.mainCanvas.fillTextCalls.map((c) => c.text);
      assert.ok(
        texts.some((t) => t.includes(`100–${Math.round(basalRange.fMax)} Hz`)),
        `Debe rotular rango BASAL 100–${basalRange.fMax} Hz. Textos: ${texts.join(' | ')}`
      );
      assert.ok(
        texts.some((t) => t.includes(`100–${Math.round(postRange.fMax)} Hz`)),
        `Debe rotular rango independiente POST 100–${postRange.fMax} Hz. Textos: ${texts.join(' | ')}`
      );
      assert.ok(
        texts.includes('600') && texts.includes('1000'),
        `Debe dibujar marcas de eje Y independientes para BASAL y POST. Textos: ${texts.join(' | ')}`
      );

      view.destroy();
    } finally {
      env.restore();
    }
  });

  it('5.4 Respaldo BACKUP_ESCALA_ARMONICA_20261206 íntegro, control #btn-freq-full presente y 0 Math.random()/innerHTML en freqScale.js', () => {
    const html = fs.readFileSync(path.join(PROJECT_ROOT, 'index.html'), 'utf8');
    assert.equal(html.includes('id="btn-freq-full"'), true, 'index.html debe exponer el botón #btn-freq-full (4 kHz)');

    const freqSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'js/ui/freqScale.js'), 'utf8');
    assert.equal(/Math\.random\s*\(/.test(freqSrc), false, 'freqScale.js no debe usar Math.random()');
    assert.equal(/\.innerHTML\b/.test(freqSrc), false, 'freqScale.js no debe usar innerHTML');

    const manifestPath = path.join(PROJECT_ROOT, 'BACKUP_ESCALA_ARMONICA_20261206', 'MANIFEST_SHA256.json');
    assert.equal(fs.existsSync(manifestPath), true, 'MANIFEST_SHA256.json de BACKUP_ESCALA_ARMONICA_20261206 debe existir');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.verifiedIntegrity, true);
    assert.ok(Array.isArray(manifest.files) && manifest.files.length >= 6);
    for (const entry of manifest.files) {
      const fullPath = path.join(PROJECT_ROOT, 'BACKUP_ESCALA_ARMONICA_20261206', entry.path);
      assert.equal(fs.existsSync(fullPath), true, `Falta respaldo: ${entry.path}`);
      const digest = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
      assert.equal(digest, entry.sha256, `SHA-256 inválido en ${entry.path}`);
    }
  });
});

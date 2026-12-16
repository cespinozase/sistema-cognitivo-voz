/**
 * Suite de pruebas automatizadas para el Comparador Vocal (BASAL vs POST-TAREA),
 * persistencia dual en store.js, espectrogramas sincronizados/diferencia espectral
 * y auditoría de respaldo/producción.
 *
 * Agente 6 — Control de Calidad y Validación (cero dependencias externas, 100 % determinista).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { createStore } from '../js/state/store.js';
import { getFFTConfigForSampleRate, SPECTRAL_CONFIG } from '../js/config/constants.js';
import { computeVocalFatigueIAF } from '../js/cognitive/fatigueRules.js';
import { buildComparisonSummary } from '../js/cognitive/interpreter.js';
import { analyzePerturbationSegment } from '../js/dsp/perturbation.js';
import { computeCPPS } from '../js/dsp/cpps.js';
import { analyzeFormantsLPC, classifyVowel } from '../js/dsp/formants.js';
import { createSpectrogramView } from '../js/ui/spectrogramView.js';
import {
  VOWEL_PRESETS,
  generateSyntheticVowel,
  generateClippedSine,
  mixWithAWGN
} from './signalGenerators.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

// ============================================================================
// UTILIDADES DE PRUEBA (DSP REAL Y MOCK CANVAS 2D DETERMINISTA)
// ============================================================================

/**
 * Ejecuta el motor DSP real v1.4 (perturbation.js + cpps.js + formants.js) sobre
 * un buffer PCM y construye un VoiceSnapshot fiel al contrato de producción.
 */
function analyzeRealSignalToSnapshot(samples, sampleRate, meta = {}) {
  const durationSec = samples.length / sampleRate;
  const pert = analyzePerturbationSegment(samples, sampleRate, {
    recordedDuration: durationSec,
    browserDspDisabled: true
  });
  const cpps = computeCPPS(samples, sampleRate, {
    recordedDuration: durationSec,
    rmsDb: pert.diagnostics.rmsDb,
    snrDb: pert.diagnostics.snrDb,
    voicedRatio: pert.diagnostics.voicedRatio,
    f0MedianHz: pert.f0.medianHz
  });

  // Extraer ventana central de ~38 ms para análisis formántico LPC real
  const frameLen = Math.min(samples.length, Math.max(256, Math.round(0.038 * sampleRate)));
  const midStart = Math.max(0, Math.floor((samples.length - frameLen) / 2));
  const formants = analyzeFormantsLPC(samples.subarray(midStart, midStart + frameLen), sampleRate);
  const estimatedVowel =
    formants.valid && Number.isFinite(formants.f1) && Number.isFinite(formants.f2)
      ? classifyVowel(formants.f1, formants.f2)?.symbol ?? null
      : null;

  const subjectId = meta.subjectId ?? 'SUJ-01';
  const displayName = meta.displayName ?? 'Toma_Real.wav';
  const takeId = meta.takeId ?? 1;
  const measuredAt = meta.measuredAt ?? '2026-12-07T00:00:00.000Z';

  const flags = [...new Set([...(pert.diagnostics.flags || []), ...(cpps.flags || [])])];

  return {
    takeId,
    role: meta.role ?? 'current',
    sampleRate,
    deviceLabel: meta.deviceLabel ?? 'Micrófono Referencia',
    timestamp: measuredAt,
    measuredAt,
    analyzedAt: measuredAt,
    subjectId,
    segment: {
      startSec: 0,
      endSec: durationSec,
      globalStartSec: 0,
      globalEndSec: durationSec,
      durationSec,
      voicedDurationSec: pert.diagnostics.voicedDurationSec,
      recordedDuration: durationSec,
      recordedDurationSec: durationSec,
      voicedRatio: pert.diagnostics.voicedRatio,
      validCycles: Math.min(pert.diagnostics.validJitterPairs, pert.diagnostics.validShimmerPairs),
      rejectedPairRatio: pert.diagnostics.rejectedPairRatio,
      selectionMode: 'auto'
    },
    f0: {
      meanHz: pert.f0.meanHz,
      medianHz: pert.f0.medianHz,
      sdHz: pert.f0.sdHz,
      sdSemitones: pert.f0.sdSemitones,
      cvRobust: pert.f0.cvRob
    },
    perturbation: {
      jitterLocalPct: pert.jitter.value,
      shimmerLocalPct: pert.shimmer.value,
      shimmerDb: pert.shimmer.shimmerDb,
      hnrDb: pert.hnr.value,
      cppsDb: cpps.value,
      validCycles: pert.diagnostics.validJitterPairs,
      rejectedPairRatio: pert.diagnostics.rejectedPairRatio
    },
    formants: {
      f1Hz: formants.valid ? formants.f1 : null,
      f2Hz: formants.valid ? formants.f2 : null,
      f3Hz: formants.valid ? formants.f3 : null,
      estimatedVowel
    },
    spectral: {
      h1MinusH2Db: meta.h1MinusH2Db ?? 2.5,
      highEnergyRatioDb: meta.highEnergyRatioDb ?? -18.0,
      fftAvgDb: new Float32Array(SPECTRAL_CONFIG.SNAPSHOT_FFT_BINS).fill(-40)
    },
    quality: {
      grade: flags.includes('CLIPPING') ? 'INVALID' : 'OK',
      rmsDb: pert.diagnostics.rmsDb,
      snrDb: pert.diagnostics.snrDb,
      clippingRatio: pert.diagnostics.clippingRatio,
      maxConsecutiveClips: pert.diagnostics.maxConsecutiveClips,
      browserDspDisabled: true,
      dspBypassVerified: true,
      sampleRate,
      flags
    },
    metrics: {
      f0: pert.f0,
      jitter: pert.jitter,
      shimmer: pert.shimmer,
      hnr: pert.hnr,
      cpps
    },
    provenance: {
      sourceType: meta.sourceType ?? 'file',
      audioId: meta.audioId ?? `aud_${takeId}`,
      recordId: meta.recordId ?? `rec_${takeId}`,
      fileName: displayName,
      displayName,
      subjectId,
      originalSampleRate: sampleRate,
      originalFormat: 'wav-pcm',
      codec: 'pcm_f32',
      channelCount: 1,
      channelPolicy: 'mono-native',
      isLossy: false,
      durationSeconds: durationSec,
      recordedAt: measuredAt,
      analyzedAt: measuredAt
    }
  };
}

/**
 * Rellena un lote STFT determinista en `store` con un pico espectral centrado
 * en `peakFreqHz` (valor `peakU8`) sobre un fondo `bgU8`.
 */
function populateStoreStft(store, { sampleRate, durationSec, peakFreqHz, peakU8 = 230, bgU8 = 30, f0Hz = 150 }) {
  const cfg = getFFTConfigForSampleRate(sampleRate);
  const frameCount = Math.min(cfg.maxFrames, Math.max(1, Math.round(durationSec / cfg.hopSec)));
  const nBins = cfg.numDisplayBins;
  const specU8 = new Uint8Array(frameCount * nBins);
  const f0 = new Float32Array(frameCount);
  const voiced = new Uint8Array(frameCount);

  const targetBin = Math.max(
    0,
    Math.min(nBins - 1, Math.round(peakFreqHz / cfg.freqStep - cfg.binMin))
  );

  for (let f = 0; f < frameCount; f++) {
    const base = f * nBins;
    for (let b = 0; b < nBins; b++) {
      specU8[base + b] = Math.abs(b - targetBin) <= 3 ? peakU8 : bgU8;
    }
    f0[f] = f0Hz;
    voiced[f] = 1;
  }

  store.state.audio.recordedDuration = durationSec;
  const ok = store.appendStftBatch({
    sessionId: store.state.capture.sessionId,
    startFrameIndex: 0,
    frameCount,
    specU8,
    f0,
    voiced
  });
  assert.equal(ok, true, 'appendStftBatch debe aceptar el lote STFT');
  return { cfg, frameCount, targetBin };
}

/**
 * Mock Canvas 2D en memoria para pruebas headless de `spectrogramView.js`.
 * Captura `putImageData` columna a columna (RGBA real), `fillRect` (limpiezas),
 * `drawImage` (con referencia exacta al canvas origen y coordenadas destino)
 * y `fillText` (badges y leyendas).
 */
function createMockCanvasEnvironment() {
  const createdBackingCanvases = [];

  function makeCanvas(tag, cssW = 800, cssH = 360) {
    const listeners = new Map();
    const columns = new Map(); // x -> Uint8ClampedArray(height * 4)
    const drawImageCalls = [];
    const fillTextCalls = [];
    let clearCount = 0;
    let putImageDataCount = 0;

    const canvasObj = {
      tag,
      width: cssW,
      height: cssH,
      parentElement: null,
      columns,
      drawImageCalls,
      fillTextCalls,
      get clearCount() {
        return clearCount;
      },
      get putImageDataCount() {
        return putImageDataCount;
      },
      resetTelemetry() {
        drawImageCalls.length = 0;
        fillTextCalls.length = 0;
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
      font: '10px monospace',
      textAlign: 'left',
      textBaseline: 'top',
      imageSmoothingEnabled: true,
      save() {},
      restore() {},
      scale() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      arc() {},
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
        putImageDataCount += 1;
        columns.set(dx, new Uint8ClampedArray(imageData.data));
      },
      drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh) {
        drawImageCalls.push({ src, sx, sy, sw, sh, dx, dy, dw, dh });
      },
      fillText(text, x, y) {
        fillTextCalls.push({ text: String(text), x, y });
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

  const mainCanvas = makeCanvas('mainCanvas', 800, 360);

  return {
    mainCanvas,
    createdBackingCanvases,
    restore() {
      if (prevDocument === undefined) delete globalThis.document;
      else globalThis.document = prevDocument;
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  };
}

// ============================================================================
// SUITE A — PERSISTENCIA SIMULTÁNEA DE BASAL Y POST-TAREA EN store.js
// ============================================================================
describe('Suite A — Persistencia simultánea de BASAL y POST-TAREA en store.js', () => {
  it('A.1 setBaselineSnapshot guarda copia profunda independiente de baselineStft y metadatos', () => {
    const store = createStore();
    store.beginNewSession(16000, { deviceLabel: 'Mic Basal' });
    const { frameCount, cfg } = populateStoreStft(store, {
      sampleRate: 16000,
      durationSec: 1.8,
      peakFreqHz: 1000,
      peakU8: 215,
      bgU8: 25,
      f0Hz: 155
    });

    const fftAvg = new Float32Array(SPECTRAL_CONFIG.SNAPSHOT_FFT_BINS).fill(-32);
    const basalSnap = {
      takeId: store.state.capture.sessionId,
      sampleRate: 16000,
      timestamp: '2026-12-07T00:00:00.000Z',
      segment: { recordedDuration: 1.8, durationSec: 1.8 },
      spectral: { fftAvgDb: fftAvg },
      provenance: {
        displayName: 'CF02_basal.wav',
        subjectId: 'CF02',
        sourceType: 'database',
        audioId: 'aud_basal_1'
      }
    };

    store.setBaselineSnapshot(basalSnap);

    const bStft = store.state.session.baselineStft;
    assert.ok(bStft, 'baselineStft debe crearse al fijar BASAL');
    assert.equal(bStft.sampleRate, 16000);
    assert.equal(bStft.recordedDuration, 1.8);
    assert.equal(bStft.label, 'CF02_basal.wav');
    assert.equal(bStft.subjectId, 'CF02');
    assert.equal(bStft.frameCount, frameCount);
    assert.equal(bStft.specU8.length, frameCount * cfg.numDisplayBins);
    assert.equal(bStft.f0Track.length, frameCount);
    assert.equal(bStft.voicedTrack.length, frameCount);
    assert.equal(store.state.session.baselineLabel, 'CF02_basal.wav');
    assert.equal(store.state.session.phase, 'BASAL_CAPTURED');

    // Referencias independientes respecto al STFT activo y al snapshot de entrada
    assert.notEqual(bStft.specU8, store.state.stft.specU8);
    assert.notEqual(bStft.f0Track, store.state.stft.f0Track);
    assert.notEqual(bStft.voicedTrack, store.state.stft.voicedTrack);
    assert.notEqual(store.state.session.baselineSnapshot.spectral.fftAvgDb, fftAvg);

    // Mutar buffers originales NO altera la copia BASAL
    const savedSpecVal = bStft.specU8[0];
    const savedF0Val = bStft.f0Track[0];
    const savedVoicedVal = bStft.voicedTrack[0];
    store.state.stft.specU8[0] = 99;
    store.state.stft.f0Track[0] = 999;
    store.state.stft.voicedTrack[0] = 0;
    fftAvg[0] = -1;

    assert.equal(bStft.specU8[0], savedSpecVal);
    assert.equal(bStft.f0Track[0], savedF0Val);
    assert.equal(bStft.voicedTrack[0], savedVoicedVal);
    assert.equal(store.state.session.baselineSnapshot.spectral.fftAvgDb[0], -32);
  });

  it('A.2 beginNewSession para POST NO sobrescribe ni borra baselineSnapshot, baselineStft, baselineLabel ni comparisonHistory', () => {
    const store = createStore();
    store.beginNewSession(16000);
    populateStoreStft(store, { sampleRate: 16000, durationSec: 2.0, peakFreqHz: 900, peakU8: 200, bgU8: 20, f0Hz: 140 });

    store.setBaselineSnapshot({
      takeId: store.state.capture.sessionId,
      sampleRate: 16000,
      segment: { recordedDuration: 2.0 },
      provenance: { displayName: 'BASAL_CF02', subjectId: 'CF02' }
    });

    // Registrar una comparación previa en el historial
    store.setComparisonResult({
      comparisonId: 'cmp_hist_001',
      comparedAt: '2026-12-07T00:01:00.000Z',
      baselineLabel: 'BASAL_CF02',
      postLabel: 'POST_1',
      overallResult: { iafScore: 12, level: 'SIN_SIGNOS', confidence: 'ALTA', conclusive: true },
      rows: [],
      warnings: []
    });

    const baselineSnapRef = store.state.session.baselineSnapshot;
    const baselineStftRef = store.state.session.baselineStft;
    const baselineSpecCopy = new Uint8Array(baselineStftRef.specU8);

    // Cargar una segunda grabación (POST a 48 kHz)
    store.beginNewSession(48000, { deviceLabel: 'Mic Post' });
    populateStoreStft(store, { sampleRate: 48000, durationSec: 3.5, peakFreqHz: 2600, peakU8: 245, bgU8: 10, f0Hz: 185 });

    // Mutar explícitamente state.stft.specU8 en POST
    store.state.stft.specU8.fill(255);

    // Verificar persistencia íntegra de BASAL e historial
    assert.strictEqual(store.state.session.baselineSnapshot, baselineSnapRef);
    assert.strictEqual(store.state.session.baselineStft, baselineStftRef);
    assert.equal(store.state.session.baselineLabel, 'BASAL_CF02');
    assert.equal(store.state.session.phase, 'BASAL_CAPTURED');
    assert.equal(store.state.session.comparisonHistory.length, 1);
    assert.equal(store.state.session.comparisonHistory[0].comparisonId, 'cmp_hist_001');
    assert.deepEqual(store.state.session.baselineStft.specU8, baselineSpecCopy, 'Mutar POST specU8 no debe alterar baselineStft.specU8');
  });

  it('A.3 setComparisonResult deduplica consecutivos y clearComparison({ clearBaseline: true }) preserva comparisonHistory', () => {
    const store = createStore();
    store.beginNewSession(48000);
    populateStoreStft(store, { sampleRate: 48000, durationSec: 1.5, peakFreqHz: 1000 });
    store.setBaselineSnapshot({
      takeId: 1,
      sampleRate: 48000,
      segment: { recordedDuration: 1.5 },
      provenance: { displayName: 'BASAL_A', subjectId: 'P01' }
    });

    const cmp1 = {
      comparisonId: 'cmp_dup_test_1',
      comparedAt: '2026-12-07T00:02:00.000Z',
      baselineLabel: 'BASAL_A',
      postLabel: 'POST_A',
      overallResult: { iafScore: 18, level: 'SIN_SIGNOS', confidence: 'ALTA', conclusive: true },
      rows: [{ key: 'f0', label: 'F0' }],
      warnings: []
    };
    const cmp2 = {
      comparisonId: 'cmp_dup_test_2',
      comparedAt: '2026-12-07T00:03:00.000Z',
      baselineLabel: 'BASAL_A',
      postLabel: 'POST_B',
      overallResult: { iafScore: 42, level: 'FATIGA_LEVE', confidence: 'MEDIA', conclusive: true },
      rows: [{ key: 'f0', label: 'F0' }],
      warnings: []
    };

    store.setComparisonResult(cmp1);
    store.setComparisonResult(cmp1); // Duplicado consecutivo -> NO debe duplicar
    assert.equal(store.state.session.comparisonHistory.length, 1);
    assert.equal(store.state.session.phase, 'POST_COMPARING');

    store.setComparisonResult(cmp2);
    assert.equal(store.state.session.comparisonHistory.length, 2);
    assert.equal(store.state.session.comparisonHistory[0].comparisonId, 'cmp_dup_test_2');
    assert.equal(store.state.session.comparisonHistory[1].comparisonId, 'cmp_dup_test_1');

    // clearComparison({ clearBaseline: false }) limpia comparación activa pero mantiene BASAL e historial
    store.clearComparison({ clearBaseline: false });
    assert.equal(store.state.session.comparisonResult, null);
    assert.equal(store.state.session.fatigueReport, null);
    assert.ok(store.state.session.baselineSnapshot !== null);
    assert.ok(store.state.session.baselineStft !== null);
    assert.equal(store.state.session.phase, 'BASAL_CAPTURED');
    assert.equal(store.state.session.comparisonHistory.length, 2);

    // clearComparison({ clearBaseline: true }) limpia activa y BASAL, pero PRESERVA intacto comparisonHistory
    store.setComparisonResult(cmp2); // Duplicado consecutivo de top -> sigue siendo longitud 2
    assert.equal(store.state.session.comparisonHistory.length, 2);
    const historySnapshot = store.state.session.comparisonHistory.map((h) => h.comparisonId);

    store.clearComparison({ clearBaseline: true });
    assert.equal(store.state.session.comparisonResult, null);
    assert.equal(store.state.session.fatigueReport, null);
    assert.equal(store.state.session.baselineSnapshot, null);
    assert.equal(store.state.session.baselineStft, null);
    assert.equal(store.state.session.baselineLabel, '');
    assert.equal(store.state.session.phase, 'NONE');
    assert.equal(store.state.ui.compareMode, false);
    assert.equal(store.state.ui.comparisonDrawerOpen, false);
    assert.equal(store.state.ui.spectrogramMode, 'auto');
    assert.deepEqual(
      store.state.session.comparisonHistory.map((h) => h.comparisonId),
      historySnapshot,
      'clearComparison({ clearBaseline: true }) debe preservar intacto comparisonHistory'
    );
  });
});

// ============================================================================
// SUITE B — COMPARADOR CIENTÍFICO Y CÁLCULO EXACTO DE DELTAS
// ============================================================================
describe('Suite B — Comparador científico y cálculo exacto de deltas (buildComparisonSummary, computeVocalFatigueIAF)', () => {
  const FS = 48000;

  // Señales vocales reales deterministas (mismo sujeto, misma vocal /a/)
  const basalAudio = generateSyntheticVowel({
    f0Hz: 150,
    formants: VOWEL_PRESETS.a,
    sampleRate: FS,
    durationSec: 1.8,
    peakAmp: 0.5
  });
  const postClean = generateSyntheticVowel({
    f0Hz: 142,
    formants: VOWEL_PRESETS.a,
    sampleRate: FS,
    durationSec: 1.8,
    peakAmp: 0.45,
    glottalTiltExp: 2.25
  });
  const postAudio = mixWithAWGN(postClean, 24, 777);

  const basalSnap = analyzeRealSignalToSnapshot(basalAudio, FS, {
    takeId: 101,
    role: 'baseline',
    subjectId: 'CF02',
    displayName: 'CF02_basal_a.wav',
    audioId: 'aud_cf02_basal',
    recordId: 'rec_cf02_basal',
    measuredAt: '2026-12-07T00:10:00.000Z',
    h1MinusH2Db: 2.2,
    highEnergyRatioDb: -16.5
  });

  const postSnap = analyzeRealSignalToSnapshot(postAudio, FS, {
    takeId: 102,
    role: 'current',
    subjectId: 'CF02',
    displayName: 'CF02_post_a.wav',
    audioId: 'aud_cf02_post',
    recordId: 'rec_cf02_post',
    measuredAt: '2026-12-07T00:20:00.000Z',
    h1MinusH2Db: 5.4,
    highEnergyRatioDb: -21.0
  });

  it('B.1 BASAL y POST reales del mismo sujeto: verifica F0, Jitter, Shimmer, HNR, CPPS y deltas exactos sin intercambio', () => {
    const fixedTime = '2026-12-07T00:30:00.000Z';
    const summary = buildComparisonSummary(basalSnap, postSnap, { comparedAt: fixedTime });
    const iaf = computeVocalFatigueIAF(basalSnap, postSnap);

    assert.equal(summary.overallResult.conclusive, true);
    assert.equal(summary.overallResult.subjectMismatch, false);
    assert.equal(summary.overallResult.iafScore, iaf.iafScore);
    assert.equal(summary.overallResult.level, iaf.level);
    assert.ok(summary.overallResult.iafScore >= 0 && summary.overallResult.iafScore <= 100);

    // Verificar exactamente las 5 métricas primarias
    const expectedKeys = ['f0', 'jitter', 'shimmer', 'hnr', 'cpps'];
    assert.deepEqual(
      summary.rows.map((r) => r.key),
      expectedKeys
    );

    const byKey = Object.fromEntries(summary.rows.map((r) => [r.key, r]));

    // Verificar que NO hubo intercambio BASAL <-> POST
    assert.equal(byKey.f0.basal.value, basalSnap.f0.medianHz);
    assert.equal(byKey.f0.post.value, postSnap.f0.medianHz);
    assert.ok(byKey.f0.basal.value > 148 && byKey.f0.basal.value < 152, `BASAL F0 esperada ~150 Hz, obtuvo ${byKey.f0.basal.value}`);
    assert.ok(byKey.f0.post.value > 140 && byKey.f0.post.value < 144, `POST F0 esperada ~142 Hz, obtuvo ${byKey.f0.post.value}`);

    assert.equal(byKey.jitter.basal.value, basalSnap.perturbation.jitterLocalPct);
    assert.equal(byKey.jitter.post.value, postSnap.perturbation.jitterLocalPct);
    assert.equal(byKey.shimmer.basal.value, basalSnap.perturbation.shimmerLocalPct);
    assert.equal(byKey.shimmer.post.value, postSnap.perturbation.shimmerLocalPct);
    assert.equal(byKey.hnr.basal.value, basalSnap.perturbation.hnrDb);
    assert.equal(byKey.hnr.post.value, postSnap.perturbation.hnrDb);
    assert.equal(byKey.cpps.basal.value, basalSnap.perturbation.cppsDb);
    assert.equal(byKey.cpps.post.value, postSnap.perturbation.cppsDb);

    // Verificar deltas absolutos, porcentuales y semitonos exactos para las 5 métricas
    for (const key of expectedKeys) {
      const row = byKey[key];
      assert.equal(row.basal.valid, true, `${key} basal debe ser válida`);
      assert.equal(row.post.valid, true, `${key} post debe ser válida`);
      assert.equal(row.delta.valid, true, `${key} delta debe ser válido`);
      assert.equal(row.validityStatus, 'VALIDA');

      const expectedAbs = Number((row.post.value - row.basal.value).toFixed(4));
      assert.equal(row.delta.abs, expectedAbs, `Delta absoluto exacto para ${key}`);

      const denom = key === 'hnr' || key === 'cpps' ? Math.abs(row.basal.value) : row.basal.value;
      if (denom > 1e-6) {
        const expectedPct = Number((((row.post.value - row.basal.value) / denom) * 100).toFixed(2));
        assert.equal(row.delta.pct, expectedPct, `Delta porcentual exacto para ${key}`);
      }
    }

    const expectedSemitones = Number((12 * Math.log2(byKey.f0.post.value / byKey.f0.basal.value)).toFixed(3));
    assert.equal(byKey.f0.delta.semitones, expectedSemitones);
    assert.ok(byKey.hnr.delta.abs < 0, 'HNR debe caer en POST con ruido aditivo respecto a BASAL limpia');
  });

  it('B.2 Grabaciones de diferente duración (1.8 s vs 4.2 s): emite DURATION_DIFF y calcula solapamiento sin destruir audio original', () => {
    const longPostAudio = mixWithAWGN(
      generateSyntheticVowel({
        f0Hz: 146,
        formants: VOWEL_PRESETS.a,
        sampleRate: FS,
        durationSec: 4.2,
        peakAmp: 0.48
      }),
      28,
      901
    );
    const longPostSnap = analyzeRealSignalToSnapshot(longPostAudio, FS, {
      takeId: 103,
      subjectId: 'CF02',
      displayName: 'CF02_post_larga.wav',
      measuredAt: '2026-12-07T00:25:00.000Z'
    });

    const summary = buildComparisonSummary(basalSnap, longPostSnap, {
      comparedAt: '2026-12-07T00:30:00.000Z'
    });

    assert.equal(summary.durationComparison.differentDuration, true);
    assert.equal(summary.durationComparison.basalDurationSec, 1.8);
    assert.equal(summary.durationComparison.postDurationSec, 4.2);
    assert.notEqual(
      summary.durationComparison.basalDurationSec,
      summary.durationComparison.postDurationSec
    );
    assert.equal(summary.durationComparison.comparableOverlapSec, 1.8);
    assert.equal(summary.durationComparison.diffSec, 2.4);

    const durWarn = summary.warnings.find((w) => w.code === 'DURATION_DIFF');
    assert.ok(durWarn, 'Debe emitir advertencia DURATION_DIFF');

    // No destruye los metadatos ni el audio original
    assert.equal(basalAudio.length, Math.round(FS * 1.8));
    assert.equal(longPostAudio.length, Math.round(FS * 4.2));
    assert.equal(summary.baseline.durationSec, 1.8);
    assert.equal(summary.post.durationSec, 4.2);
  });

  it('B.3 Métricas inválidas (null/NaN o clipping real): NUNCA sustituye por 0, marca valid:false, formatted:"--", delta:"N/D"', () => {
    // Caso 1: Métricas nulas y NaN explícitas
    const corruptedPost = structuredClone(postSnap);
    corruptedPost.perturbation.jitterLocalPct = Number.NaN;
    corruptedPost.perturbation.shimmerLocalPct = null;
    corruptedPost.perturbation.hnrDb = undefined;
    corruptedPost.metrics.cpps = { value: null, valid: false, confidence: 'none', reasonCode: 'LOW_SNR' };
    corruptedPost.perturbation.cppsDb = null;

    const summaryNull = buildComparisonSummary(basalSnap, corruptedPost, {
      comparedAt: '2026-12-07T00:31:00.000Z'
    });
    const nullByKey = Object.fromEntries(summaryNull.rows.map((r) => [r.key, r]));

    for (const k of ['jitter', 'shimmer', 'hnr', 'cpps']) {
      const row = nullByKey[k];
      assert.equal(row.post.valid, false, `${k} post debe marcarse inválida`);
      assert.equal(row.post.value, null, `${k} post nunca debe sustituirse por 0`);
      assert.notEqual(row.post.value, 0);
      assert.equal(row.post.formatted, '--');
      assert.equal(row.delta.valid, false);
      assert.equal(row.delta.abs, null);
      assert.equal(row.delta.pct, null);
      assert.equal(row.delta.formatted, 'N/D');
      assert.equal(row.validityStatus, 'PARCIAL');
    }

    // Caso 2: Clipping real procesado por el motor DSP
    const clippedAudio = generateClippedSine(150, FS, 1.5, 6);
    const clippedSnap = analyzeRealSignalToSnapshot(clippedAudio, FS, {
      takeId: 104,
      subjectId: 'CF02',
      displayName: 'CF02_clipped.wav',
      measuredAt: '2026-12-07T00:32:00.000Z'
    });

    const summaryClip = buildComparisonSummary(basalSnap, clippedSnap, {
      comparedAt: '2026-12-07T00:32:30.000Z'
    });

    assert.equal(summaryClip.overallResult.conclusive, false);
    assert.equal(summaryClip.overallResult.blockingReason, 'CLIPPING');
    assert.ok(summaryClip.warnings.some((w) => w.code === 'CLIPPING'));

    for (const row of summaryClip.rows) {
      assert.equal(row.post.valid, false, `Con clipping real, ${row.key} post debe ser inválida`);
      assert.equal(row.post.value, null, `Con clipping real, ${row.key} post no debe ser 0`);
      assert.equal(row.post.formatted, '--');
      assert.equal(row.delta.valid, false);
      assert.equal(row.delta.formatted, 'N/D');
    }
  });

  it('B.4 Participantes diferentes (CF02 vs F02): bloquea con SUBJECT_MISMATCH, confianza NULA, alerta crítica y conserva valores reales', () => {
    const otherSubjectPost = structuredClone(postSnap);
    otherSubjectPost.subjectId = 'F02';
    otherSubjectPost.provenance.subjectId = 'F02';
    otherSubjectPost.provenance.displayName = 'F02_post_a.wav';

    const summary = buildComparisonSummary(basalSnap, otherSubjectPost, {
      comparedAt: '2026-12-07T00:35:00.000Z'
    });

    assert.equal(summary.overallResult.conclusive, false);
    assert.equal(summary.overallResult.blockingReason, 'SUBJECT_MISMATCH');
    assert.equal(summary.overallResult.confidence, 'NULA');
    assert.equal(summary.overallResult.subjectMismatch, true);
    assert.equal(summary.overallResult.iafScore, null);
    assert.equal(summary.overallResult.level, 'NO_CONCLUYENTE');

    const subjWarn = summary.warnings.find((w) => w.code === 'SUBJECT_MISMATCH');
    assert.ok(subjWarn, 'Debe existir alerta SUBJECT_MISMATCH en warnings');
    assert.equal(subjWarn.severity, 'ERROR', 'SUBJECT_MISMATCH debe ser alerta crítica (ERROR)');

    // Conserva los valores numéricos reales de ambas tomas para inspección científica
    for (const row of summary.rows) {
      assert.equal(row.basal.valid, true, `${row.key} debe conservar valor real BASAL`);
      assert.equal(row.post.valid, true, `${row.key} debe conservar valor real POST`);
      assert.equal(typeof row.basal.value, 'number');
      assert.equal(typeof row.post.value, 'number');
      assert.ok(Number.isFinite(row.basal.value));
      assert.ok(Number.isFinite(row.post.value));
      assert.equal(row.delta.valid, true);
    }
  });

  it('B.5 Determinismo absoluto (deepStrictEqual con mismo comparedAt) y ausencia total de sigla clínica prohibida', () => {
    const fixedTime = '2026-12-07T00:40:00.000Z';
    const run1 = buildComparisonSummary(basalSnap, postSnap, { comparedAt: fixedTime });
    const run2 = buildComparisonSummary(basalSnap, postSnap, { comparedAt: fixedTime });

    assert.deepStrictEqual(run1, run2, 'Dos ejecuciones con mismo comparedAt deben ser estrictamente idénticas');

    const serialized = JSON.stringify(run1);
    assert.equal(
      /\bVFI\b/i.test(serialized),
      false,
      'El resumen y reporte cognitivo jamás deben contener la sigla clínica prohibida VFI'
    );
  });
});

// ============================================================================
// SUITE C — ESPECTROGRAMAS DUALES SINCRONIZADOS Y DIFERENCIA ESPECTRAL
// ============================================================================
describe('Suite C — Espectrogramas duales sincronizados y diferencia espectral (spectrogramView.js)', () => {
  function setupDualStore(store, { basalPeakHz = 1000, postPeakHz = 2500, basalFs = 16000, postFs = 48000, basalDur = 1.8, postDur = 4.5 } = {}) {
    store.beginNewSession(basalFs, { deviceLabel: 'Mic Basal' });
    populateStoreStft(store, {
      sampleRate: basalFs,
      durationSec: basalDur,
      peakFreqHz: basalPeakHz,
      peakU8: 235,
      bgU8: 25,
      f0Hz: 145
    });
    store.setBaselineSnapshot({
      takeId: store.state.capture.sessionId,
      sampleRate: basalFs,
      segment: { recordedDuration: basalDur },
      provenance: { displayName: `BASAL_${Math.round(basalFs / 1000)}K.wav`, subjectId: 'CF02' }
    });

    store.beginNewSession(postFs, { deviceLabel: 'Mic Post' });
    populateStoreStft(store, {
      sampleRate: postFs,
      durationSec: postDur,
      peakFreqHz: postPeakHz,
      peakU8: 235,
      bgU8: 25,
      f0Hz: 165
    });
    store.setCanonicalAudio({
      sourceType: 'file',
      durationSeconds: postDur,
      metadata: { fileName: `POST_${Math.round(postFs / 1000)}K.wav` },
      samples: { channelPolicy: 'mono-native' }
    });
  }

  it('C.1 Modo dual sincronizado renderiza BASAL y POST-TAREA en 2 columnas lado a lado con distinta Fs (16 vs 48 kHz) y duración (1.8 vs 4.5 s)', () => {
    const env = createMockCanvasEnvironment();
    try {
      const store = createStore();
      const view = createSpectrogramView(env.mainCanvas, store);
      assert.equal(env.createdBackingCanvases.length, 3, 'Debe crear 3 backing canvases (post, basal, diff)');
      const [postBacking, basalBacking] = env.createdBackingCanvases;

      setupDualStore(store);

      // En modo 'auto' con segunda toma activa, resuelve automáticamente a 'dual'
      assert.equal(view.getEffectiveMode(), 'dual');
      assert.equal(store.setSpectrogramMode('dual'), true);

      env.mainCanvas.resetTelemetry();
      view.render();

      assert.equal(view.getEffectiveMode(), 'dual');
      assert.equal(env.mainCanvas.drawImageCalls.length, 2, 'Modo dual debe dibujar 2 columnas (BASAL y POST-TAREA)');

      const [basalDraw, postDraw] = env.mainCanvas.drawImageCalls;
      assert.strictEqual(basalDraw.src, basalBacking, 'La columna izquierda debe renderizar basalBacking');
      assert.strictEqual(postDraw.src, postBacking, 'La columna derecha debe renderizar postBacking');
      assert.ok(basalDraw.dx < postDraw.dx, 'BASAL debe renderizarse a la izquierda de POST-TAREA (w >= 520 px)');
      assert.ok(basalDraw.dx + basalDraw.dw <= postDraw.dx, 'Las columnas BASAL y POST-TAREA no deben solaparse horizontalmente');
      assert.equal(basalDraw.dy, postDraw.dy, 'BASAL y POST-TAREA deben compartir la misma coordenada vertical de frecuencia');
      assert.equal(basalDraw.dh, postDraw.dh, 'BASAL y POST-TAREA deben compartir la misma altura vertical (100–4000 Hz)');

      const dualTexts = env.mainCanvas.fillTextCalls.map((c) => c.text);
      assert.ok(
        dualTexts.some((t) => t.includes('BASAL') && /1\.8\s?s/.test(t) && t.includes('16 kHz')),
        `Badge BASAL debe reflejar 1.8 s y 16 kHz. Textos: ${dualTexts.join(' | ')}`
      );
      assert.ok(
        dualTexts.some((t) => (t.includes('POST-TAREA') || t.includes('POST')) && /4\.5\s?s/.test(t) && t.includes('48 kHz')),
        `Badge POST debe reflejar 4.5 s y 48 kHz. Textos: ${dualTexts.join(' | ')}`
      );
      assert.ok(
        dualTexts.some((t) => /^1\.8\s?s$/.test(t)),
        'La columna BASAL debe reflejar su duración independiente de 1.8 s en el eje X'
      );
      assert.ok(
        dualTexts.some((t) => /^4\.5\s?s$/.test(t)),
        'La columna POST-TAREA debe reflejar su duración independiente de 4.5 s en el eje X'
      );

      // En modo armónico adaptativo (por defecto, N=4), BASAL (145 Hz) y POST (165 Hz) tienen escalas verticales independientes
      const basalRange = store.getAdaptiveFreqRange('basal');
      const postRange = store.getAdaptiveFreqRange('post');
      assert.ok(basalRange.isZoomed && postRange.isZoomed, 'Modo dual por defecto debe enfocar H1–H4 según cada F0');
      assert.ok(postRange.fMax > basalRange.fMax, 'POST (165 Hz) debe tener fMax superior a BASAL (145 Hz)');
      assert.ok(
        dualTexts.some((t) => t.includes(`100–${Math.round(basalRange.fMax)} Hz`)) &&
          dualTexts.some((t) => t.includes(`100–${Math.round(postRange.fMax)} Hz`)) &&
          dualTexts.includes('700'),
        `Modo dual adaptativo debe rotular ejes Y y píldoras independientes (${basalRange.fMax} y ${postRange.fMax} Hz). Textos: ${dualTexts.join(' | ')}`
      );

      // Al conmutar a escala completa (4 kHz), modo dual muestra la escala vertical compartida 100–4000 Hz
      assert.equal(store.setFreqScaleMode('full'), true);
      env.mainCanvas.resetTelemetry();
      view.render();
      const fullTexts = env.mainCanvas.fillTextCalls.map((c) => c.text);
      assert.ok(
        fullTexts.includes('500') && fullTexts.includes('4000'),
        'En escala completa (4 kHz), modo dual debe mostrar la escala vertical compartida (100–4000 Hz)'
      );

      // BASAL conserva sus columnas independientes sin ser sobrescrito por POST
      assert.ok(basalBacking.columns.size > 0);
      assert.ok(postBacking.columns.size > 0);
      assert.notDeepEqual(basalBacking.columns.get(5), postBacking.columns.get(5));

      view.destroy();
    } finally {
      env.restore();
    }
  });

  it('C.2 Modo diff calcula diferencia espectral real POST − BASAL (positiva, negativa y exactamente 0 dB cuando son idénticas)', () => {
    const env = createMockCanvasEnvironment();
    try {
      const store = createStore();
      const view = createSpectrogramView(env.mainCanvas, store);
      const [, , diffBacking] = env.createdBackingCanvases;

      setupDualStore(store, { basalPeakHz: 1000, postPeakHz: 2500, basalFs: 16000, postFs: 48000, basalDur: 1.8, postDur: 4.5 });
      assert.equal(store.setSpectrogramMode('diff'), true);
      assert.equal(store.setFreqScaleMode('full'), true);

      env.mainCanvas.resetTelemetry();
      view.render();

      assert.equal(view.getEffectiveMode(), 'diff');
      assert.equal(env.mainCanvas.drawImageCalls.length, 1, 'Modo diff debe dibujar diffBacking');
      assert.strictEqual(env.mainCanvas.drawImageCalls[0].src, diffBacking);

      const diffTexts = env.mainCanvas.fillTextCalls.map((c) => c.text);
      assert.ok(
        diffTexts.some((t) => t.includes('DIFF (POST − BASAL)') && /0\.0–1\.8\s?s/.test(t) && t.includes('16 kHz↔48 kHz')),
        `Badge DIFF debe reflejar tramo común y tasas distintas. Textos: ${diffTexts.join(' | ')}`
      );

      assert.ok(diffBacking.columns.size > 10, 'diffBacking debe contener columnas reales del tramo común');
      const diffCol = diffBacking.columns.get(Math.floor(diffBacking.columns.size / 2));
      assert.ok(diffCol, 'Columna central de diffBacking debe existir');

      const BACKING_HEIGHT = 256;
      const { F_MIN, F_MAX } = SPECTRAL_CONFIG;
      const rowForFreq = (hz) =>
        Math.max(0, Math.min(BACKING_HEIGHT - 1, Math.round(((F_MAX - hz) / (F_MAX - F_MIN)) * BACKING_HEIGHT - 0.5)));

      // En 2500 Hz: POST > BASAL -> color cálido positivo (R > B)
      const yPos = rowForFreq(2500);
      assert.ok(
        diffCol[yPos * 4] > diffCol[yPos * 4 + 2] + 40,
        `En 2500 Hz (POST > BASAL) el píxel debe ser positivo cálido (R=${diffCol[yPos * 4]}, B=${diffCol[yPos * 4 + 2]})`
      );

      // En 1000 Hz: POST < BASAL -> color frío negativo (B > R)
      const yNeg = rowForFreq(1000);
      assert.ok(
        diffCol[yNeg * 4 + 2] > diffCol[yNeg * 4] + 40,
        `En 1000 Hz (POST < BASAL) el píxel debe ser negativo frío (R=${diffCol[yNeg * 4]}, B=${diffCol[yNeg * 4 + 2]})`
      );

      // En 3500 Hz: POST === BASAL -> neutro exacto [7, 10, 20]
      const yZero = rowForFreq(3500);
      assert.equal(diffCol[yZero * 4], 7);
      assert.equal(diffCol[yZero * 4 + 1], 10);
      assert.equal(diffCol[yZero * 4 + 2], 20);

      // Señales idénticas (mismo pico, misma Fs y duración) -> toda la columna debe ser 0 dB [7, 10, 20]
      setupDualStore(store, { basalPeakHz: 1500, postPeakHz: 1500, basalFs: 48000, postFs: 48000, basalDur: 2.0, postDur: 2.0 });
      store.setSpectrogramMode('diff');
      view.render();
      const identicalCol = diffBacking.columns.get(Math.floor(diffBacking.columns.size / 2));
      assert.ok(identicalCol);
      for (let y = 0; y < BACKING_HEIGHT; y++) {
        assert.equal(identicalCol[y * 4], 7, `Fila ${y} R debe ser neutro 7`);
        assert.equal(identicalCol[y * 4 + 1], 10, `Fila ${y} G debe ser neutro 10`);
        assert.equal(identicalCol[y * 4 + 2], 20, `Fila ${y} B debe ser neutro 20`);
      }

      view.destroy();
    } finally {
      env.restore();
    }
  });

  it('C.3 Modos individuales post y basal visualizan cada grabación por separado y reset() preserva BASAL mientras baselineStft exista', () => {
    const env = createMockCanvasEnvironment();
    try {
      const store = createStore();
      const view = createSpectrogramView(env.mainCanvas, store);
      const [postBacking, basalBacking, diffBacking] = env.createdBackingCanvases;

      setupDualStore(store);

      // Render inicial en dual para poblar ambos backing canvases
      store.setSpectrogramMode('dual');
      view.render();
      assert.ok(basalBacking.columns.size > 0);
      const basalCol10Before = new Uint8ClampedArray(basalBacking.columns.get(10));

      // Modo POST individual
      assert.equal(store.setSpectrogramMode('post'), true);
      env.mainCanvas.resetTelemetry();
      view.render();
      assert.equal(view.getEffectiveMode(), 'post');
      assert.equal(env.mainCanvas.drawImageCalls.length, 1);
      assert.strictEqual(env.mainCanvas.drawImageCalls[0].src, postBacking);
      assert.ok(env.mainCanvas.fillTextCalls.some((c) => c.text.includes('POST-TAREA')));

      // Modo BASAL individual
      assert.equal(store.setSpectrogramMode('basal'), true);
      env.mainCanvas.resetTelemetry();
      view.render();
      assert.equal(view.getEffectiveMode(), 'basal');
      assert.equal(env.mainCanvas.drawImageCalls.length, 1);
      assert.strictEqual(env.mainCanvas.drawImageCalls[0].src, basalBacking);
      assert.ok(env.mainCanvas.fillTextCalls.some((c) => c.text.includes('BASAL')));
      assert.deepEqual(basalBacking.columns.get(10), basalCol10Before);

      // reset() limpia POST y DIFF pero NO borra el canvas de BASAL mientras baselineStft exista
      const basalClearsBeforeReset = basalBacking.clearCount;
      const postClearsBeforeReset = postBacking.clearCount;
      const diffClearsBeforeReset = diffBacking.clearCount;

      view.reset();

      assert.equal(postBacking.clearCount, postClearsBeforeReset + 1, 'reset() debe limpiar postBacking');
      assert.equal(diffBacking.clearCount, diffClearsBeforeReset + 1, 'reset() debe limpiar diffBacking');
      assert.equal(
        basalBacking.clearCount,
        basalClearsBeforeReset,
        'reset() NO debe limpiar basalBacking mientras baselineStft exista'
      );
      assert.ok(basalBacking.columns.size > 0, 'Columnas de BASAL deben seguir intactas tras reset()');
      assert.deepEqual(basalBacking.columns.get(10), basalCol10Before);

      // Al limpiar explícitamente BASAL en el store, reset() sí limpia basalBacking y vuelve a 'single'
      store.clearComparison({ clearBaseline: true });
      view.reset();
      assert.equal(basalBacking.clearCount, basalClearsBeforeReset + 1);
      assert.equal(view.getEffectiveMode(), 'single');

      view.destroy();
    } finally {
      env.restore();
    }
  });
});

// ============================================================================
// SUITE D — AUDITORÍA DE INTEGRIDAD DEL RESPALDO Y REGLAS DE PRODUCCIÓN
// ============================================================================
describe('Suite D — Auditoría de integridad del respaldo y reglas de producción', () => {
  it('D.1 BACKUP_VERSION_ANTES_COMPARADOR/MANIFEST_SHA256.json existe, reporta verifiedIntegrity:true y los SHA-256 coinciden', () => {
    const backupDir = path.join(PROJECT_ROOT, 'BACKUP_VERSION_ANTES_COMPARADOR');
    const manifestPath = path.join(backupDir, 'MANIFEST_SHA256.json');
    assert.equal(fs.existsSync(manifestPath), true, 'MANIFEST_SHA256.json debe existir');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.verifiedIntegrity, true, 'verifiedIntegrity debe ser true');
    assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0);
    assert.equal(manifest.files.length, manifest.totalFiles);

    for (const entry of manifest.files) {
      const fullPath = path.join(backupDir, entry.path);
      assert.equal(fs.existsSync(fullPath), true, `Archivo respaldado faltante: ${entry.path}`);
      const buf = fs.readFileSync(fullPath);
      assert.equal(buf.length, entry.sizeBytes, `Tamaño distinto en respaldo: ${entry.path}`);
      const digest = crypto.createHash('sha256').update(buf).digest('hex');
      assert.equal(digest, entry.sha256, `SHA-256 corrupto en respaldo: ${entry.path}`);
    }
  });

  it('D.2 Cero Math.random() y cero innerHTML en comparisonView.js, spectrogramView.js, store.js y main.js', () => {
    const auditedFiles = [
      'js/ui/comparisonView.js',
      'js/ui/spectrogramView.js',
      'js/state/store.js',
      'js/main.js'
    ];

    for (const rel of auditedFiles) {
      const fullPath = path.join(PROJECT_ROOT, rel);
      assert.equal(fs.existsSync(fullPath), true, `Debe existir ${rel}`);
      const src = fs.readFileSync(fullPath, 'utf8');
      assert.equal(/\bMath\.random\s*\(/.test(src), false, `Prohibido Math.random() en ${rel}`);
      assert.equal(/\binnerHTML\b/.test(src), false, `Prohibido innerHTML en ${rel}`);
    }
  });

  it('D.3 index.html expone los controles y contenedores del comparador vocal', () => {
    const htmlPath = path.join(PROJECT_ROOT, 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');

    const requiredMarkers = [
      'RESULTADOS DE COMPARACIÓN',
      'id="comparison-drawer"',
      'id="cmp-metrics-table"',
      'id="spec-mode-group"',
      'id="btn-open-comparison"'
    ];

    for (const marker of requiredMarkers) {
      assert.equal(
        html.includes(marker),
        true,
        `index.html debe contener ${marker}`
      );
    }
  });
});

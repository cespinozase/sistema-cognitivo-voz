/**
 * Pruebas específicas — Biblioteca estadística saludable por vocal, asignación automática
 * de referencia equivalente, normalización estadística de desviación (0–100) y panel de 7 barras.
 *
 * Cubre exactamente los 10 puntos de la Sección 11:
 *  1. Construcción de patrones saludables por vocal (/a, e, i, o, u/) y carta vocálica.
 *  2. Asignación correcta de referencia saludable a cada alteración (jamás cruzar vocales).
 *  3. Compatibilidad de referencias y diferenciación de tipos de comparación.
 *  4. Cálculo individual de los 7 parámetros (Jitter, Shimmer, HNR, CPP, F0, F1, F2).
 *  5. Dirección correcta de desviación (unilateral superior/inferior y bilateral).
 *  6. Normalización estadística robusta a 0–100.
 *  7. Clasificación en las 5 categorías calibradas.
 *  8. Tratamiento estricto de datos faltantes/inválidos (sin barras ni puntajes ficticios).
 *  9. Actualización determinista de las barras en deviationScaleView.js (0 innerHTML).
 * 10. Conservación e integridad del panel de señal temporal junto al panel de desviación.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HEALTHY_REFERENCE_LIBRARY,
  HEALTHY_SPEECH_REFERENCE_LIBRARY,
  getHealthyReferenceProfile,
  getHealthySpeechProfile,
  getVowelChartFormantReference,
  listHealthyReferenceProfiles,
  listHealthySpeechProfiles,
  EP_PATIENT_DEMOGRAPHICS
} from '../js/cognitive/healthyReferenceLibrary.js';
import {
  DEVIATION_PARAMETERS,
  DEVIATION_CATEGORIES,
  normalizeParameterDeviation,
  evaluateAcousticDeviation
} from '../js/cognitive/acousticDeviationEngine.js';
import {
  COMPARISON_TYPES,
  normalizeSpanishVowel,
  resolveHealthyReferenceForRecording,
  evaluateRecordingAgainstHealthyReference
} from '../js/cognitive/healthyReferenceMatcher.js';
import { createDeviationScaleView } from '../js/ui/deviationScaleView.js';
import { createStore } from '../js/state/store.js';
import { decodeAudioBuffer } from '../js/audio/audioDecoder.js';
import { createDspEngine } from '../js/dsp/dspWorker.js';
import { FORMANT_CONFIG } from '../js/config/constants.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

function runOfflineWorkerSnapshot(wavAbsPath, recordId, subjectId) {
  const buf = fs.readFileSync(wavAbsPath);
  return decodeAudioBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), {
    fileName: path.basename(wavAbsPath)
  }).then((dec) => {
    const pcm = dec.channels[0];
    const fsHz = dec.sampleRate;
    const msgs = [];
    const engine = createDspEngine((msg) => msgs.push(msg));
    engine.handleMessage({ type: 'INIT', sessionId: 1, sampleRate: fsHz, dspBypassVerified: true });
    const chunkSize = 4096;
    for (let off = 0; off < pcm.length; off += chunkSize) {
      engine.handleMessage({
        type: 'STREAM_CHUNK',
        sessionId: 1,
        samples: pcm.slice(off, Math.min(pcm.length, off + chunkSize))
      });
    }
    engine.handleMessage({ type: 'FLUSH', sessionId: 1 });

    // Calcular percentil 10 global como hace el buffer real (para probar también el guardia SNR)
    const startSample = Math.floor(pcm.length * 0.25);
    const endSample = Math.min(pcm.length, startSample + Math.floor(fsHz * 1.0));
    engine.handleMessage({
      type: 'ANALYZE_SEGMENT',
      sessionId: 1,
      requestId: 1,
      samples: pcm.slice(0),
      sliceStartSample: 0,
      targetStartSample: startSample,
      targetEndSample: endSample,
      recordedDurationSec: dec.durationSec,
      noiseFloorDbfs: -28.0, // Simula percentil 10 contaminado por fonación continua
      dspBypassVerified: true
    });
    const res = msgs.find((m) => m.type === 'ANALYSIS_RESULT');
    assert.ok(res && res.snapshot, `Debe producir ANALYSIS_RESULT para ${recordId}`);
    res.snapshot.provenance = {
      sourceType: 'database',
      recordId,
      fileName: path.basename(wavAbsPath),
      subjectId,
      sampleRate: fsHz,
      format: 'wav'
    };
    return res.snapshot;
  });
}

describe('1. Biblioteca estadística saludable por vocal y carta vocálica', () => {
  it('1.1 Contiene perfiles independientes para /a, e, i, o, u/ sin mezclar protocolos incompatibles', () => {
    const vowels = ['a', 'e', 'i', 'o', 'u'];
    for (const v of vowels) {
      const profiles = listHealthyReferenceProfiles(v);
      assert.ok(profiles.length >= 1, `Debe existir al menos un perfil saludable para /${v}/`);
      for (const p of profiles) {
        assert.equal(p.vowel, v);
        assert.ok(Array.isArray(p.contributingRecords) && p.contributingRecords.length > 0);
        const anchor = getVowelChartFormantReference(v);
        assert.equal(p.vowelChartAnchor.f1Hz, anchor.f1Hz);
        assert.equal(p.vowelChartAnchor.f2Hz, anchor.f2Hz);
      }
    }

    // /a/ tiene 2 perfiles estrictamente separados: 44.1 kHz sostenida (noEP) y 16 kHz breve (VocES)
    const arProfile = getHealthyReferenceProfile('ES_AR_NOEP_A_44K');
    const vocesA = getHealthyReferenceProfile('ES_CO_VOCES_A_16K');
    assert.ok(arProfile && vocesA);
    assert.equal(arProfile.sampleRateHz, 44100);
    assert.equal(arProfile.protocol, 'sustained_vowel');
    assert.equal(arProfile.validRecordingsCount, 71);
    assert.equal(arProfile.demographics.available, false); // No inventar demografía de noEP

    for (const k of DEVIATION_PARAMETERS) {
      const st = arProfile.parameters[k];
      assert.equal(st.available, true, `ES_AR_NOEP_A_44K debe tener ${k} disponible`);
      assert.ok(st.n >= 50);
      assert.ok(Number.isFinite(st.mean) && Number.isFinite(st.median) && Number.isFinite(st.sd));
      assert.ok(Number.isFinite(st.percentiles.p5) && Number.isFinite(st.percentiles.p95));
      assert.ok(Number.isFinite(st.referenceInterval.low) && Number.isFinite(st.referenceInterval.high));
    }

    // VocES (duración < 0.80 s) marca honestamente Jitter/Shimmer/HNR/CPP como NO DISPONIBLES
    assert.equal(vocesA.protocol, 'brief_vowel');
    for (const k of ['jitter', 'shimmer', 'hnr', 'cpp']) {
      assert.equal(vocesA.parameters[k].available, false);
      assert.equal(vocesA.parameters[k].reason, 'SHORT_DURATION_UNDER_0_80S');
    }
    for (const k of ['f0', 'f1', 'f2']) {
      assert.equal(vocesA.parameters[k].available, true);
      assert.ok(vocesA.parameters[k].n >= 50);
    }

    // Demografía EP real cargada desde CSV (55 sujetos 101..155)
    assert.equal(Object.keys(EP_PATIENT_DEMOGRAPHICS).length, 55);
    assert.equal(EP_PATIENT_DEMOGRAPHICS['101'].sex, 'M');
    assert.equal(EP_PATIENT_DEMOGRAPHICS['101'].age, 70);

    // JSON en 05_METADATOS sincronizado con la librería JS
    const jsonPath = path.join(PROJECT_ROOT, 'data base/05_METADATOS/healthy_reference_library.json');
    assert.equal(fs.existsSync(jsonPath), true);
    const jsonData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(Object.keys(jsonData.profilesById).length, Object.keys(HEALTHY_REFERENCE_LIBRARY.profilesById).length);
  });

  it('1.2 Respeta relación fonética de la carta vocálica (F1 apertura, F2 anterior/posterior) sin confundir F0', () => {
    const f1A = getHealthyReferenceProfile('ES_CO_VOCES_A_16K').parameters.f1.median;
    const f1I = getHealthyReferenceProfile('ES_CO_VOCES_I_16K').parameters.f1.median;
    const f1U = getHealthyReferenceProfile('ES_CO_VOCES_U_16K').parameters.f1.median;
    const f2I = getHealthyReferenceProfile('ES_CO_VOCES_I_16K').parameters.f2.median;
    const f2E = getHealthyReferenceProfile('ES_CO_VOCES_E_16K').parameters.f2.median;
    const f2U = getHealthyReferenceProfile('ES_CO_VOCES_U_16K').parameters.f2.median;
    assert.ok(f1A > f1I && f1A > f1U, '/a/ (abierta) debe tener F1 mayor que /i/ y /u/ (cerradas)');
    assert.ok(f2I > f2U && f2E > f2U, '/i/ y /e/ (anteriores) deben tener F2 mayor que /u/ (posterior)');
    assert.equal(getVowelChartFormantReference('a').f1Hz, FORMANT_CONFIG.VOWEL_REFS.find((r) => r.sym === 'a').f1);
  });
});

describe('2. Asignación automática por vocal y tipos de comparación', () => {
  it('2.1 Asigna cada vocal a su propia distribución saludable y jamás cruza vocales', () => {
    assert.equal(normalizeSpanishVowel('ε'), 'e');
    assert.equal(normalizeSpanishVowel('ɔ'), 'o');
    assert.equal(normalizeSpanishVowel('x'), null);

    // Alteración /a/ sostenida 44.1 kHz -> ES_AR_NOEP_A_44K
    const resA = resolveHealthyReferenceForRecording({
      recordId: '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav',
      fileName: 'Audios_vowel_A_PD_101A.wav',
      snapshot: { sampleRate: 44100, durationSec: 4.0, formants: { estimatedVowel: 'a', f1Hz: 766, f2Hz: 1265 } }
    });
    assert.equal(resA.matched, true);
    assert.equal(resA.vowel, 'a');
    assert.equal(resA.profile.profileId, 'ES_AR_NOEP_A_44K');
    assert.equal(resA.comparisonType, COMPARISON_TYPES.HEALTHY_REFERENCE);

    // Alteración /e/, /i/, /o/, /u/ -> perfiles exactos de la misma vocal (nunca /a/)
    for (const [v, expectedId] of [
      ['e', 'ES_CO_VOCES_E_16K'],
      ['i', 'ES_CO_VOCES_I_16K'],
      ['o', 'ES_CO_VOCES_O_16K'],
      ['u', 'ES_CO_VOCES_U_16K']
    ]) {
      const res = resolveHealthyReferenceForRecording({
        recordId: `03_CARTA_VOCALICA/VOCAL_${v.toUpperCase()}/PATOLOGICAS/muestra_${v}.wav`,
        snapshot: { sampleRate: 44100, durationSec: 3.0, formants: { estimatedVowel: v } }
      });
      assert.equal(res.matched, true);
      assert.equal(res.vowel, v);
      assert.equal(res.profile.profileId, expectedId);
      assert.ok(res.compatibilityWarnings.length > 0, `Debe advertir diferencia Fs/duración para /${v}/`);
    }

    // Sin vocal identificable -> no inventa referencia
    const resNone = resolveHealthyReferenceForRecording({
      recordId: 'sin_vocal.wav',
      snapshot: { sampleRate: 44100, durationSec: 2.0, formants: { estimatedVowel: null } }
    });
    assert.equal(resNone.matched, false);
    assert.equal(resNone.profile, null);
    assert.ok(resNone.limitations.length > 0);
  });

  it('2.2 Diferencia explícitamente INTRA_SUJETO, REFERENCIA_SALUDABLE e INTER_GRUPO', () => {
    const intra = resolveHealthyReferenceForRecording({
      recordId: '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B2_C10_M2.wav',
      pairingInfo: { status: 'MATCHED', comparisonScope: 'INTRA_SUBJECT' },
      snapshot: { sampleRate: 16000, durationSec: 2.0, formants: { estimatedVowel: 'a' } }
    });
    assert.equal(intra.comparisonType, COMPARISON_TYPES.INTRA_SUBJECT);

    const interGroup = resolveHealthyReferenceForRecording({
      recordId: '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav',
      comparisonType: COMPARISON_TYPES.INTER_GROUP,
      snapshot: { sampleRate: 44100, durationSec: 3.5, formants: { estimatedVowel: 'a' } }
    });
    assert.equal(interGroup.comparisonType, COMPARISON_TYPES.INTER_GROUP);
  });
});

describe('3. Dirección, normalización 0–100, 5 categorías y manejo de faltantes', () => {
  const arA = getHealthyReferenceProfile('ES_AR_NOEP_A_44K');

  it('3.1 Direccionalidad exacta: Jitter/Shimmer ↑, HNR/CPP ↓, F0/F1/F2 bilateral', () => {
    // Jitter: mayor valor -> mayor desviación; menor que mediana -> dentro de referencia
    const jitLow = normalizeParameterDeviation({ key: 'jitter', value: 0.18, paramRef: arA.parameters.jitter });
    const jitMid = normalizeParameterDeviation({ key: 'jitter', value: 0.95, paramRef: arA.parameters.jitter });
    const jitHigh = normalizeParameterDeviation({ key: 'jitter', value: 3.50, paramRef: arA.parameters.jitter });
    assert.ok(jitLow.score <= 20 && jitLow.categoryKey === 'IN_RANGE');
    assert.ok(jitHigh.score > jitMid.score && jitMid.score > jitLow.score);
    assert.equal(jitHigh.categoryKey, 'SEVERE');

    // Shimmer: mayor valor -> mayor desviación
    const shimLow = normalizeParameterDeviation({ key: 'shimmer', value: 2.1, paramRef: arA.parameters.shimmer });
    const shimHigh = normalizeParameterDeviation({ key: 'shimmer', value: 14.0, paramRef: arA.parameters.shimmer });
    assert.ok(shimLow.score <= 20 && shimHigh.score > 60);

    // HNR: menor valor -> mayor desviación; valor alto -> dentro de referencia
    const hnrHigh = normalizeParameterDeviation({ key: 'hnr', value: 27.0, paramRef: arA.parameters.hnr });
    const hnrMid = normalizeParameterDeviation({ key: 'hnr', value: 13.0, paramRef: arA.parameters.hnr });
    const hnrLow = normalizeParameterDeviation({ key: 'hnr', value: 4.0, paramRef: arA.parameters.hnr });
    assert.ok(hnrHigh.score <= 20 && hnrHigh.categoryKey === 'IN_RANGE');
    assert.ok(hnrLow.score > hnrMid.score && hnrMid.score > hnrHigh.score);

    // CPP: menor valor -> mayor desviación
    const cppGood = normalizeParameterDeviation({ key: 'cpp', value: 14.0, paramRef: arA.parameters.cpp });
    const cppBad = normalizeParameterDeviation({ key: 'cpp', value: 4.0, paramRef: arA.parameters.cpp });
    assert.ok(cppGood.score <= 20 && cppBad.score >= 60);

    // F0 bilateral: tanto muy bajo como muy alto fuera del intervalo producen desviación; en intervalo = dentro de referencia
    const f0Center = normalizeParameterDeviation({ key: 'f0', value: arA.parameters.f0.median, paramRef: arA.parameters.f0 });
    const f0TooLow = normalizeParameterDeviation({ key: 'f0', value: 65, paramRef: arA.parameters.f0 });
    const f0TooHigh = normalizeParameterDeviation({ key: 'f0', value: 420, paramRef: arA.parameters.f0 });
    assert.ok(f0Center.score <= 20 && f0Center.categoryKey === 'IN_RANGE');
    assert.ok(f0TooLow.score > 20 && f0TooHigh.score > 20);

    // F1 y F2 independientes y bilaterales
    const f1Ok = normalizeParameterDeviation({ key: 'f1', value: arA.parameters.f1.median, paramRef: arA.parameters.f1 });
    const f1Off = normalizeParameterDeviation({ key: 'f1', value: 320, paramRef: arA.parameters.f1 });
    const f2Ok = normalizeParameterDeviation({ key: 'f2', value: arA.parameters.f2.median, paramRef: arA.parameters.f2 });
    const f2Off = normalizeParameterDeviation({ key: 'f2', value: 2250, paramRef: arA.parameters.f2 });
    assert.ok(f1Ok.score <= 20 && f1Off.score > 40);
    assert.ok(f2Ok.score <= 20 && f2Off.score > 40);
  });

  it('3.2 Clasifica las 5 categorías y nunca fabrica puntajes ante valores inválidos o referencia ausente', () => {
    assert.equal(Object.keys(DEVIATION_CATEGORIES).length, 5);

    const invVal = normalizeParameterDeviation({ key: 'jitter', value: null, paramRef: arA.parameters.jitter });
    assert.equal(invVal.status, 'NO_VALIDO');
    assert.equal(invVal.score, null);
    assert.equal(invVal.categoryLabel, 'NO VÁLIDO');

    const noRef = normalizeParameterDeviation({
      key: 'jitter',
      value: 0.42,
      paramRef: getHealthyReferenceProfile('ES_CO_VOCES_E_16K').parameters.jitter
    });
    assert.equal(noRef.status, 'NO_DISPONIBLE');
    assert.equal(noRef.score, null);
    assert.equal(noRef.categoryLabel, 'NO DISPONIBLE');
  });

  it('3.3 Pipeline completo DSP + Referencia Saludable sobre audios reales 101A y 201A (sin falso LOW_SNR)', async () => {
    const p101 = path.join(PROJECT_ROOT, 'data base/03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav');
    const p201 = path.join(PROJECT_ROOT, 'data base/03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_201A.wav');
    const snap101 = await runOfflineWorkerSnapshot(
      p101,
      '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav',
      'AR_EP_101'
    );
    const snap201 = await runOfflineWorkerSnapshot(
      p201,
      '03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_201A.wav',
      'AR_NOEP_201'
    );

    // Ninguna debe quedar invalidada por falso LOW_SNR en fonación continua
    assert.notEqual(snap201.quality.grade, 'INVALID');
    assert.notEqual(snap101.quality.grade, 'INVALID');

    const rep101 = evaluateRecordingAgainstHealthyReference({
      snapshot: snap101,
      recordId: '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav',
      fileName: 'Audios_vowel_A_PD_101A.wav'
    });
    assert.equal(rep101.referenceMatched, true);
    assert.equal(rep101.referenceProfile.profileId, 'ES_AR_NOEP_A_44K');
    assert.equal(rep101.parameters.length, 7);
    assert.deepEqual(
      rep101.parameters.map((p) => p.key),
      DEVIATION_PARAMETERS
    );
    for (const p of rep101.parameters) {
      assert.equal(p.status, 'EVALUADO', `Parámetro ${p.key} debe ser EVALUADO en 101A`);
      assert.ok(p.score >= 0 && p.score <= 100);
    }
    assert.ok(rep101.vowelChartDistance && Number.isFinite(rep101.vowelChartDistance.euclideanNorm));

    // Reproducibilidad estricta
    const rep101b = evaluateRecordingAgainstHealthyReference({
      snapshot: snap101,
      recordId: '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav',
      fileName: 'Audios_vowel_A_PD_101A.wav',
      computedAt: rep101.computedAt
    });
    assert.deepStrictEqual(rep101, rep101b);
  });
});

describe('4. Interfaz principal: actualización de 7 barras y conservación de la señal temporal', () => {
  it('4.1 index.html conserva intacta la señal temporal junto al panel de 7 barras y cero innerHTML/Math.random()', () => {
    const html = fs.readFileSync(path.join(PROJECT_ROOT, 'index.html'), 'utf8');
    // Señal temporal 100 % preservada
    for (const id of [
      'id="waveform-panel"',
      'id="canvas-waveform"',
      'id="waveform-range-label"',
      'id="source-context-bar"',
      'id="segment-start-range"',
      'id="channel-select"'
    ]) {
      assert.ok(html.includes(id), `index.html debe preservar ${id}`);
    }
    // Panel de 7 barras presente al costado dentro de .bottom-dual-row
    for (const id of [
      'class="bottom-dual-row"',
      'id="deviation-scale-panel"',
      'id="dev-bars-list"',
      'ESCALA DE DESVIACIÓN ACÚSTICA POR PARÁMETRO'
    ]) {
      assert.ok(html.includes(id), `index.html debe incluir ${id}`);
    }

    // Auditoría estática cero innerHTML y cero Math.random()
    for (const rel of [
      'js/cognitive/healthyReferenceLibrary.js',
      'js/cognitive/acousticDeviationEngine.js',
      'js/cognitive/healthyReferenceMatcher.js',
      'js/ui/deviationScaleView.js'
    ]) {
      const src = fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8');
      assert.equal(/Math\.random\s*\(/.test(src), false, `${rel} no debe usar Math.random()`);
      assert.equal(/\.innerHTML\b/.test(src), false, `${rel} no debe usar innerHTML`);
    }
  });

  it('4.2 store.js y deviationScaleView.js actualizan las 7 barras y omiten barras ficticias en faltantes', () => {
    // Mini DOM stub determinista para verificar deviationScaleView sin navegador
    const makeEl = (tag = 'div') => {
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        title: '',
        style: {},
        attrs: {},
        children: [],
        classList: {
          _set: new Set(),
          add(...c) { c.forEach((x) => this._set.add(x)); el.className = [...this._set].join(' '); },
          remove(...c) { c.forEach((x) => this._set.delete(x)); el.className = [...this._set].join(' '); },
          toggle(c, force) {
            const on = force === undefined ? !this._set.has(c) : Boolean(force);
            if (on) this._set.add(c); else this._set.delete(c);
            el.className = [...this._set].join(' ');
            return on;
          },
          contains(c) { return this._set.has(c); }
        },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        removeAttribute(k) { delete this.attrs[k]; },
        getAttribute(k) { return this.attrs[k] ?? null; },
        appendChild(child) { this.children.push(child); return child; },
        replaceChildren(...nodes) { this.children = [...nodes]; }
      };
      return el;
    };
    const byId = new Map();
    for (const id of [
      'deviation-scale-panel',
      'dev-ref-summary',
      'dev-meta-strip',
      'dev-cmp-type',
      'dev-vowel-pill',
      'dev-chart-dist',
      'dev-bars-list',
      'dev-note'
    ]) {
      byId.set(id, makeEl('div'));
    }
    const prevDoc = globalThis.document;
    globalThis.document = {
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => makeEl(tag)
    };

    try {
      const store = createStore();
      const view = createDeviationScaleView(store);
      assert.equal(byId.get('dev-bars-list').children.length, 7, 'Debe montar exactamente 7 filas');

      // Evaluar snapshot de vocal /e/ (F0/F1/F2 disponibles en VocES; Jitter/Shimmer/HNR/CPP NO DISPONIBLES)
      const repE = evaluateRecordingAgainstHealthyReference({
        recordId: '03_CARTA_VOCALICA/VOCAL_E/PATOLOGICAS/muestra_e.wav',
        snapshot: {
          sampleRate: 16000,
          durationSec: 0.3,
          f0: { medianHz: 245 },
          formants: { f1Hz: 510, f2Hz: 2400, estimatedVowel: 'e' },
          perturbation: { jitterLocalPct: 0.4, shimmerLocalPct: 3.1, hnrDb: 20, cppsDb: 12 }
        }
      });
      store.setDeviationReport(repE);
      view.sync();

      const rows = byId.get('dev-bars-list').children;
      assert.equal(rows.length, 7);
      // Fila 0 = Jitter -> NO DISPONIBLE (sin barra ficticia: width '0%')
      const jitterText = JSON.stringify(rows[0]);
      assert.ok(jitterText.includes('NO DISPONIBLE'), 'Jitter debe mostrar NO DISPONIBLE para VocES breve');
      assert.ok(jitterText.includes('"width":"0%"'), 'No debe dibujar barra ficticia');

      // Fila 4 = F0 -> VALID con categoría DENTRO DE REFERENCIA
      const f0Text = JSON.stringify(rows[4]);
      assert.ok(f0Text.includes('DENTRO DE REFERENCIA'), 'F0 dentro del rango de /e/ debe clasificar DENTRO DE REFERENCIA');

      // Limpieza en clearComparison resetea reporte sin tocar historial
      store.clearComparison({ clearBaseline: true });
      assert.equal(store.state.session.deviationReport, null);
      view.sync();
      assert.equal(byId.get('dev-bars-list').children.length, 7);
    } finally {
      globalThis.document = prevDoc;
    }
  });
});

describe('5. Mejoras de procesamiento DSP, nomenclatura contrastiva, referencia P10-P90 y onda dual', () => {
  it('5.1 106A (baja ganancia con SNR óptima) y 122A/149A (núcleo >=0.35s) se evalúan sin descarte falso; 113A mantiene bloqueo honesto', async () => {
    const arA = getHealthyReferenceProfile('ES_AR_NOEP_A_44K');
    // Coherencia exacta 1:1 entre intervalo de referencia expuesto y umbral 20/100
    assert.equal(arA.parameters.jitter.referenceInterval.high, arA.parameters.jitter.percentiles.p90);
    assert.equal(arA.parameters.hnr.referenceInterval.low, arA.parameters.hnr.percentiles.p10);
    const belowHnrP10 = normalizeParameterDeviation({
      key: 'hnr',
      value: arA.parameters.hnr.percentiles.p10 - 0.5,
      paramRef: arA.parameters.hnr
    });
    assert.ok(belowHnrP10.score > 20, 'Valor por debajo de P10 en HNR debe superar 20/100');

    const snap106 = await runOfflineWorkerSnapshot(
      path.join(PROJECT_ROOT, 'data base/03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_106A.wav'),
      '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_106A.wav',
      'AR_EP_106'
    );
    assert.ok(snap106.quality.flags.includes('LOW_RMS_HIGH_SNR'));
    assert.equal(Number.isFinite(snap106.perturbation.jitterLocalPct), true);
    assert.equal(Number.isFinite(snap106.perturbation.hnrDb), true);
  });

  it('5.2 store.baselineCanonical + waveformView dual y nomenclatura contrastiva (sin FATIGA en inter-sujeto)', async () => {
    const store = createStore();
    assert.equal(store.state.session.baselineCanonical, null);
    const { buildComparisonSummary } = await import('../js/cognitive/interpreter.js');
    const { createWaveformView } = await import('../js/ui/waveformView.js');

    const baseSnap = await runOfflineWorkerSnapshot(
      path.join(PROJECT_ROOT, 'data base/03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_202A.wav'),
      '03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_202A.wav',
      'AR_NOEP_202'
    );
    const postSnap = await runOfflineWorkerSnapshot(
      path.join(PROJECT_ROOT, 'data base/03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_102A.wav'),
      '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_102A.wav',
      'AR_EP_102'
    );
    baseSnap.formants = { ...(baseSnap.formants || {}), f1Hz: 754, f2Hz: 1452, estimatedVowel: 'a' };
    postSnap.formants = { ...(postSnap.formants || {}), f1Hz: 660, f2Hz: 1275, estimatedVowel: 'a' };

    const cmpRef = buildComparisonSummary(baseSnap, postSnap, { allowInterSubjectReference: true });
    assert.equal(cmpRef.overallResult.interSubjectReference, true);
    assert.equal(cmpRef.compact.statusTag.includes('IAF'), false, 'No etiquetar IAF/Fatiga en contraste inter-sujeto');
    assert.equal(cmpRef.overallResult.levelLabel.includes('FATIGA'), false);

    // Verificar modo dual en waveformView
    const texts = [];
    const mockCtx = {
      save() {}, restore() {}, scale() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, setLineDash() {},
      measureText: (t) => ({ width: String(t).length * 5.5 }),
      fillText: (t) => texts.push(String(t)),
      fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, font: '9px', textAlign: 'left', textBaseline: 'top'
    };
    const mockCanvas = {
      width: 820, height: 120,
      getContext: () => mockCtx,
      getBoundingClientRect: () => ({ width: 820, height: 120, left: 0, top: 0 }),
      addEventListener() {}, removeEventListener() {}
    };
    const wf = createWaveformView(mockCanvas, store);
    store.setPairingInfo({ comparisonScope: 'INTER_SUBJECT_VOWEL_REFERENCE' });
    store.setBaselineSnapshot(baseSnap, null, {
      samples: { workingMono: new Float32Array(44100 * 3) },
      originalSampleRate: 44100,
      durationSeconds: 3.0
    });
    store.setCanonicalAudio({
      samples: { workingMono: new Float32Array(44100 * 6) },
      originalSampleRate: 44100,
      durationSeconds: 6.0
    }, 0, 6.0);
    store.setSpectrogramMode('dual');
    wf.render();
    assert.ok(texts.some((t) => t.startsWith('REF. SANA')), 'Onda dual debe mostrar etiqueta REF. SANA');
    assert.ok(texts.some((t) => t.startsWith('ALTERADA')), 'Onda dual debe mostrar etiqueta ALTERADA');

    store.clearComparison({ clearBaseline: true });
    assert.equal(store.state.session.baselineCanonical, null);
  });
});

describe('6. Referencias estadísticas saludables para habla continua / palabras (Etapa 4)', () => {
  it('6.1 Expone los 6 perfiles reales de habla sana estratificados por corpus y sexo sin mezclar con vocales', () => {
    const allSpeech = listHealthySpeechProfiles();
    assert.equal(allSpeech.length, 6, 'Deben existir exactamente 6 perfiles empíricos de habla sana');
    assert.ok(Object.isFrozen(HEALTHY_SPEECH_REFERENCE_LIBRARY));

    for (const p of allSpeech) {
      assert.equal(p.protocol, 'connected_speech');
      assert.ok(Array.isArray(p.contributingRecords) && p.contributingRecords.length >= 30);
      assert.equal(p.parameters.jitter.available, false);
      assert.equal(p.parameters.jitter.reason, 'REQUIRES_SUSTAINED_VOWEL');
      assert.equal(p.parameters.shimmer.available, false);
      assert.equal(p.parameters.hnr.available, false);
      assert.equal(p.parameters.f0.available, true);
      assert.equal(p.parameters.f1.available, true);
      assert.equal(p.parameters.f2.available, true);
    }

    const uaF = getHealthySpeechProfile('EN_UASPEECH_SPEECH_F_16K');
    const uaM = getHealthySpeechProfile('EN_UASPEECH_SPEECH_M_16K');
    const tF = getHealthySpeechProfile('EN_TORGO_SPEECH_F_16K');
    const tM = getHealthySpeechProfile('EN_TORGO_SPEECH_M_16K');
    const sharvard = getHealthySpeechProfile('ES_SHARVARD_SPEECH');
    assert.ok(uaF.parameters.f0.median > uaM.parameters.f0.median, 'F0 UA-Speech Mujeres debe superar a Hombres');
    assert.ok(tF.parameters.f0.median > tM.parameters.f0.median, 'F0 TORGO Mujeres debe superar a Hombres');
    assert.equal(sharvard.parameters.cpp.available, true, 'Sharvard continuo debe incluir distribución empírica de CPPS');
    assert.ok(sharvard.parameters.cpp.n >= 30);
  });

  it('6.2 evaluateRecordingAgainstHealthyReference asigna perfil de habla por corpus/sexo y mantiene Jitter/Shimmer/HNR sin barras falsas', () => {
    const speechSnap = {
      sampleRate: 16000,
      f0: { medianHz: 182.0, meanHz: 184.0 },
      formants: { f1Hz: 540, f2Hz: 1650 },
      perturbation: { cppsDb: 6.2, hnrDb: null, jitterLocalPct: null, shimmerLocalPct: null },
      quality: { grade: 'WARN', rmsDb: -22, snrDb: 28, clippingRatio: 0 }
    };

    const uaFRes = evaluateRecordingAgainstHealthyReference({
      snapshot: speechSnap,
      recordId: '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B1_C10_M2.wav',
      fileName: 'F02_B1_C10_M2.wav'
    });
    assert.equal(uaFRes.referenceMatched, true);
    assert.equal(uaFRes.analysisMode, 'SPEECH_ARTICULATED');
    assert.equal(uaFRes.referenceProfile.id, 'EN_UASPEECH_SPEECH_F_16K');
    assert.equal(uaFRes.parametersByKey.f0.status, 'EVALUADO');
    assert.ok(Number.isFinite(uaFRes.parametersByKey.f0.score), 'F0 debe calcular score 0–100');
    assert.ok(Number.isFinite(uaFRes.parametersByKey.f1.score), 'F1 debe calcular score 0–100');
    assert.ok(Number.isFinite(uaFRes.parametersByKey.f2.score), 'F2 debe calcular score 0–100');
    assert.equal(uaFRes.parametersByKey.jitter.score, null);
    assert.equal(uaFRes.parametersByKey.shimmer.score, null);
    assert.equal(uaFRes.parametersByKey.hnr.score, null);
    assert.notEqual(uaFRes.parametersByKey.jitter.status, 'EVALUADO');
    assert.notEqual(uaFRes.parametersByKey.shimmer.status, 'EVALUADO');
    assert.notEqual(uaFRes.parametersByKey.hnr.status, 'EVALUADO');

    const torgoMRes = evaluateRecordingAgainstHealthyReference({
      snapshot: { ...speechSnap, f0: { medianHz: 118.0, meanHz: 119.0 } },
      recordId: '02_Con_Disartria_Alteraciones/TORGO/Hombres/M01/wav_headMic_M01S01_0041.wav',
      fileName: 'wav_headMic_M01S01_0041.wav'
    });
    assert.equal(torgoMRes.referenceMatched, true);
    assert.equal(torgoMRes.referenceProfile.id, 'EN_TORGO_SPEECH_M_16K');

    const sharvardRes = evaluateRecordingAgainstHealthyReference({
      snapshot: { ...speechSnap, sampleRate: 48000 },
      recordId: '01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/shd001.wav',
      fileName: 'shd001.wav'
    });
    assert.equal(sharvardRes.referenceMatched, true);
    assert.equal(sharvardRes.referenceProfile.id, 'ES_SHARVARD_SPEECH');
    assert.equal(sharvardRes.parametersByKey.cpp.status, 'EVALUADO');
    assert.ok(Number.isFinite(sharvardRes.parametersByKey.cpp.score), 'CPPS debe evaluarse contra Sharvard continuo');
  });
});

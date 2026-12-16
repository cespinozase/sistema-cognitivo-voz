/**
 * Suite Integral de Validación y Auditoría — Adquisición Universal de Audio
 * SISTEMA_COGNITIVO_VOZ (Plan Maestro v1.4 + ADR-001..ADR-008 — Agente 7 QA).
 *
 * Ejecución: `node --test tests/universalAudio.test.mjs`
 * Cero dependencias externas · 100 % determinista · ES Modules (Node.js).
 *
 * Cobertura integral (Sección 8 de la Orden Maestra):
 *   1. Decodificación real binaria: WAV PCM (8/16/24/32-bit, 0xFFFE, JUNK/LIST),
 *      WAV IEEE Float (32/64-bit), AIFF/AIFC (PCM BE/LE & Float, 80-bit Fs),
 *      FLAC RFC 9639 (VERBATIM/CONSTANT/FIXED mono y estéreo independent/mid-side/left-side/right-side)
 *      y detección por magic bytes de MP3, M4A/AAC, OGG/Vorbis, OGG/Opus y WebM/Opus (incl. fix 0x9F).
 *   2. Archivos corruptos, vacíos y extensiones falsas.
 *   3. Normalización no destructiva, calidad, preservación original y políticas de canal.
 *   4. Adaptador de base de datos desacoplado (`unconfigured` en producción + pruebas con mock).
 *   5. Grabaciones largas (> 12.0 s, 25.0 s con /a/ en 0–10 s y /i/ en 12–25 s) y selección de segmentos.
 *   6. Consistencia DSP idéntica entre Micrófono, Archivo y Base de Datos en el motor DSP único v1.4.
 *   7. Integración Basal / Post-Tarea con todas las combinaciones cruzadas de fuentes y códec lossy.
 *   8. Auditoría estática de producción (0 datos sintéticos, 0 Math.random(), archivos intocables).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join, relative } from 'node:path';

import {
  AUDIO_CONFIG,
  AUDIO_FORMATS,
  CHANNEL_POLICIES,
  SOURCE_TYPES,
  UI_CONFIG,
  UNIVERSAL_AUDIO_CONFIG
} from '../js/config/constants.js';
import { createStore } from '../js/state/store.js';
import { VoiceAudioBuffer } from '../js/audio/audioBuffer.js';
import {
  AudioDecodeError,
  DECODE_ERROR_CODES,
  inspectAudioContainer,
  decodeWav,
  decodeAiff,
  decodeFlac,
  decodeAudioBuffer,
  probeBrowserCodecSupport
} from '../js/audio/audioDecoder.js';
import {
  importAudioArrayBuffer,
  importAudioFile,
  computeAudioChecksum
} from '../js/audio/audioImporter.js';
import {
  analyzeAudioQuality,
  computeChannelCorrelation,
  buildWorkingMono,
  normalizeToCanonicalAudio,
  reselectWorkingChannel,
  extractWorkingSegment
} from '../js/audio/audioNormalizer.js';
import {
  DATABASE_ERROR_CODES,
  DatabaseAdapterError,
  validateDatabaseProvider,
  createDatabaseAdapter,
  createMockDatabaseProvider
} from '../js/audio/databaseAdapter.js';
import {
  buildAudioMetadata,
  summarizeProvenanceShort,
  attachProvenanceToSnapshot,
  compareAcquisitionProvenance
} from '../js/audio/audioMetadata.js';
import { createDspEngine } from '../js/dsp/dspWorker.js';
import {
  buildCanonicalFromMicrophone,
  buildCanonicalFromDecoded,
  changeCanonicalChannelPolicy,
  feedCanonicalSegmentToDsp,
  buildAnalyzeSegmentRequest,
  enrichAnalysisResultWithProvenance
} from '../js/dsp/universalDspBridge.js';
import {
  evaluateQualityGate,
  evaluatePairCompatibility,
  computeVocalFatigueIAF
} from '../js/cognitive/fatigueRules.js';
import {
  interpretSingleAnalysis,
  interpretFatigueComparison
} from '../js/cognitive/interpreter.js';

import {
  VOWEL_PRESETS,
  generateSine,
  generateSilence,
  generateClippedSine,
  generateSyntheticVowel
} from './signalGenerators.js';
import {
  encodeWavPcm,
  encodeWavFloat,
  encodeAiff,
  encodeFlac,
  makeMp3HeaderFixture,
  makeM4aHeaderFixture,
  makeOggVorbisHeaderFixture,
  makeOggOpusHeaderFixture,
  makeWebmOpusHeaderFixture,
  makeCorruptFixtures
} from './audioFixtureEncoders.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT_DIR = resolve(__dirname, '..');

const SAMPLE_RATES_6 = Object.freeze([16000, 22050, 44100, 48000, 88200, 96000]);

// ============================================================================
// UTILIDADES DE PRUEBA DETERMINISTAS
// ============================================================================

function maxAbsDiff(a, b) {
  assert.equal(a.length, b.length, `Longitudes distintas: ${a.length} vs ${b.length}`);
  let maxErr = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > maxErr) maxErr = d;
  }
  return maxErr;
}

function makeTestWave(length, sampleRate, freqHz = 220, amp = 0.6, phaseOffset = 0) {
  const out = new Float32Array(length);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < length; i++) {
    out[i] = amp * Math.sin(w * i + phaseOffset) + 0.12 * amp * Math.cos(3 * w * i);
  }
  return out;
}

function hasWarningCode(warnings, code) {
  if (!Array.isArray(warnings)) return false;
  return warnings.some((w) => (typeof w === 'string' ? w === code : w?.code === code));
}

/**
 * Ejecuta la tubería completa unificada del motor DSP v1.4 sobre un `CanonicalAudio`:
 * `feedCanonicalSegmentToDsp → createDspEngine (INIT + STREAM_CHUNK + FLUSH) →
 *  buildAnalyzeSegmentRequest → ANALYZE_SEGMENT → enrichAnalysisResultWithProvenance`.
 */
function runFullDspPipeline(canonicalAudio, { segmentStartSec = 0, cursorTimeSec = null } = {}) {
  const store = createStore();
  const engine = createDspEngine();
  let lastAnalysisResult = null;
  const workerErrors = [];

  const onWorkerOut = (out) => {
    if (!out || !out.type) return;
    if (out.type === 'READY') {
      store.state.system.fftSize = out.fftSize;
      store.state.system.hopSize = out.hopSize;
      store.state.system.nonStandardSampleRate = Boolean(out.nonStandardSampleRate);
    } else if (out.type === 'STFT_FRAMES') {
      store.appendStftBatch(out);
    } else if (out.type === 'ANALYSIS_RESULT') {
      lastAnalysisResult = out;
    } else if (out.type === 'WORKER_ERROR') {
      workerErrors.push(out);
    }
  };

  const postToWorker = (msg) => {
    engine.handleMessage(msg, onWorkerOut);
  };

  const fed = feedCanonicalSegmentToDsp({
    canonicalAudio,
    segmentStartSec,
    store,
    postToWorker
  });

  if (cursorTimeSec !== null) {
    store.setCursorTime(cursorTimeSec);
  }

  const req = buildAnalyzeSegmentRequest({ store, canonicalAudio });
  assert.equal(req.ok, true, `buildAnalyzeSegmentRequest falló: ${req.errorReason}`);
  postToWorker(req.requestPayload);

  assert.equal(workerErrors.length, 0, `Worker DSP emitió errores: ${JSON.stringify(workerErrors)}`);
  assert.ok(lastAnalysisResult, 'El Worker DSP no devolvió ANALYSIS_RESULT');

  const enriched = enrichAnalysisResultWithProvenance(
    lastAnalysisResult,
    canonicalAudio,
    store.state.source.activeSegmentStartSec
  );

  return {
    store,
    fed,
    selection: req.selection,
    rawResult: lastAnalysisResult,
    enriched,
    snapshot: enriched.snapshot
  };
}

function listFilesRecursive(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      files.push(...listFilesRecursive(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

function makeHealthySnapshotWithProvenance(canonicalOverrides = {}, snapshotOverrides = {}) {
  const baseSnap = {
    sampleRate: canonicalOverrides.originalSampleRate ?? 48000,
    deviceLabel: canonicalOverrides.deviceLabel ?? 'Micrófono Referencia USB',
    segment: {
      recordedDuration: 3.0,
      startSec: 0.5,
      endSec: 1.7,
      durationSec: 1.2,
      voicedDurationSec: 1.2,
      voicedRatio: 0.98,
      validCycles: 140,
      rejectedPairRatio: 0.01,
      selectionMode: 'cursor',
      isConnectedSpeech: false,
      ...(snapshotOverrides.segment || {})
    },
    f0: {
      meanHz: 150.0,
      medianHz: 150.0,
      sdHz: 1.1,
      sdSemitones: 0.13,
      cvRobust: 0.011,
      ...(snapshotOverrides.f0 || {})
    },
    perturbation: {
      jitterLocalPct: 0.35,
      shimmerLocalPct: 1.80,
      hnrDb: 24.5,
      cppsDb: 16.5,
      validCycles: 140,
      rejectedPairRatio: 0.01,
      ...(snapshotOverrides.perturbation || {})
    },
    formants: {
      f1Hz: 750,
      f2Hz: 1200,
      f3Hz: 2600,
      f1SdHz: 10,
      f2SdHz: 15,
      estimatedVowel: 'a',
      schwaDistNorm: Math.hypot((750 - 500) / 100, (1200 - 1500) / 300),
      ...(snapshotOverrides.formants || {})
    },
    spectral: {
      fftAvgDb: new Float32Array(256).fill(-40),
      h1MinusH2Db: 2.0,
      highEnergyRatioDb: -16.0,
      spectralSlopeDbOct: -10.5,
      ...(snapshotOverrides.spectral || {})
    },
    quality: {
      rmsDb: -18.0,
      noiseFloorDb: -54.0,
      snrDb: 36.0,
      clippingRatio: 0.0,
      maxConsecutiveClips: 0,
      browserDspDisabled: true,
      dspBypassVerified: true,
      grade: 'OK',
      flags: [],
      ...(snapshotOverrides.quality || {})
    }
  };

  const canonicalLike = {
    sourceType: SOURCE_TYPES.MICROPHONE,
    originalFormat: AUDIO_FORMATS.PCM_LIVE,
    codec: 'pcm_f32_webaudio',
    isLossy: false,
    originalSampleRate: 48000,
    channelCount: 1,
    channelPolicy: CHANNEL_POLICIES.MONO_NATIVE,
    activeChannelIndex: 0,
    bitDepth: 32,
    durationSeconds: 3.0,
    ...canonicalOverrides
  };

  return attachProvenanceToSnapshot(baseSnap, canonicalLike, canonicalOverrides.segmentOffsetSec ?? 0);
}

// ============================================================================
// SUITE 1 — DECODIFICACIÓN REAL BINARIA Y MAGIC BYTES
// ============================================================================
describe('Suite 1 — Decodificación real binaria (WAV PCM/Float, AIFF/AIFC, FLAC) y magic bytes', () => {
  it('1.1 WAV PCM 8/16/24/32-bit (clásico, WAVE_FORMAT_EXTENSIBLE 0xFFFE, JUNK/LIST) y 6 tasas intactas', async () => {
    const bitSpecs = [
      { bitDepth: 8, tol: 1 / 128 + 1e-6, opts: {} },
      { bitDepth: 16, tol: 1 / 32768 + 1e-6, opts: { extraChunk: 'BOTH' } },
      { bitDepth: 24, tol: 1 / 8388608 + 1e-6, opts: { extensible: true, extraChunk: 'JUNK' } },
      { bitDepth: 32, tol: 1e-6, opts: { extensible: true, extraChunk: 'LIST' } }
    ];

    // Verificar todas las profundidades en estéreo
    for (const { bitDepth, tol, opts } of bitSpecs) {
      const fs = 48000;
      const ch0 = makeTestWave(640, fs, 260, 0.72, 0.1);
      const ch1 = makeTestWave(640, fs, 390, 0.54, 0.9);
      const wavBytes = encodeWavPcm([ch0, ch1], fs, bitDepth, opts);

      const decoded = await decodeAudioBuffer(wavBytes, { fileName: `test_${bitDepth}b.wav` });
      assert.equal(decoded.format, AUDIO_FORMATS.WAV_PCM);
      assert.equal(decoded.originalSampleRate, fs);
      assert.equal(decoded.sampleRate, fs);
      assert.equal(decoded.channelCount, 2);
      assert.equal(decoded.bitDepth, bitDepth);
      assert.equal(decoded.isLossy, false);
      assert.equal(decoded.decoderUsed, 'pure-js-wav');
      assert.ok(maxAbsDiff(decoded.channels[0], ch0) <= tol, `Error WAV PCM ${bitDepth}-bit ch0 excede ${tol}`);
      assert.ok(maxAbsDiff(decoded.channels[1], ch1) <= tol, `Error WAV PCM ${bitDepth}-bit ch1 excede ${tol}`);
    }

    // Verificar conservación exacta de originalSampleRate en las 6 tasas
    for (const fs of SAMPLE_RATES_6) {
      const mono = makeTestWave(512, fs, 220, 0.65);
      const wavBytes = encodeWavPcm(mono, fs, 16);
      const decoded = decodeWav(wavBytes);
      assert.equal(decoded.originalSampleRate, fs);
      assert.equal(decoded.sampleRate, fs);
      assert.equal(decoded.channelCount, 1);
      assert.equal(decoded.bitDepth, 16);
      assert.equal(decoded.isLossy, false);
      assert.ok(maxAbsDiff(decoded.channels[0], mono) <= 1 / 32768 + 1e-6);
    }
  });

  it('1.2 WAV IEEE Float 32-bit y 64-bit (tag 3 y 0xFFFE Float GUID) con reconstrucción exacta', async () => {
    for (const bitDepth of [32, 64]) {
      for (const extensible of [false, true]) {
        const fs = bitDepth === 32 ? 44100 : 96000;
        const ch0 = makeTestWave(512, fs, 180, 0.85, 0.2);
        const ch1 = makeTestWave(512, fs, 320, 0.42, 1.1);
        const wavBytes = encodeWavFloat([ch0, ch1], fs, bitDepth, { extensible, extraChunk: 'BOTH' });

        const decoded = await decodeAudioBuffer(wavBytes, { fileName: `float_${bitDepth}.wav` });
        assert.equal(decoded.format, AUDIO_FORMATS.WAV_FLOAT);
        assert.equal(decoded.originalSampleRate, fs);
        assert.equal(decoded.channelCount, 2);
        assert.equal(decoded.bitDepth, bitDepth);
        assert.equal(decoded.isLossy, false);
        assert.equal(decoded.decoderUsed, 'pure-js-wav');

        const tol = bitDepth === 32 ? 0 : 1e-6;
        assert.ok(maxAbsDiff(decoded.channels[0], ch0) <= tol, `WAV Float ${bitDepth}-bit ch0 no exacto`);
        assert.ok(maxAbsDiff(decoded.channels[1], ch1) <= tol, `WAV Float ${bitDepth}-bit ch1 no exacto`);
      }
    }
  });

  it('1.3 AIFF / AIFC (PCM BE 8/16/24/32, sowt LE, fl32, fl64) y tasa IEEE 80-bit en las 6 Fs', async () => {
    const aiffCases = [
      { label: 'AIFF 8-bit BE', bitDepth: 8, opts: {}, tol: 1 / 128 + 1e-6 },
      { label: 'AIFF 16-bit BE', bitDepth: 16, opts: { extraChunk: true, ssndOffset: 8 }, tol: 1 / 32768 + 1e-6 },
      { label: 'AIFF 24-bit BE', bitDepth: 24, opts: {}, tol: 1 / 8388608 + 1e-6 },
      { label: 'AIFF 32-bit BE', bitDepth: 32, opts: {}, tol: 1e-6 },
      { label: 'AIFC NONE 16-bit', bitDepth: 16, opts: { aifc: true, compression: 'NONE' }, tol: 1 / 32768 + 1e-6 },
      { label: 'AIFC sowt 16-bit LE', bitDepth: 16, opts: { compression: 'sowt' }, tol: 1 / 32768 + 1e-6 },
      { label: 'AIFC sowt 24-bit LE', bitDepth: 24, opts: { compression: 'sowt' }, tol: 1 / 8388608 + 1e-6 },
      { label: 'AIFC fl32', bitDepth: 32, opts: { compression: 'fl32' }, tol: 0 },
      { label: 'AIFC fl64', bitDepth: 64, opts: { compression: 'fl64' }, tol: 1e-6 }
    ];

    for (const c of aiffCases) {
      const fs = 48000;
      const ch0 = makeTestWave(480, fs, 210, 0.7, 0.3);
      const ch1 = makeTestWave(480, fs, 315, 0.5, 1.4);
      const bytes = encodeAiff([ch0, ch1], fs, c.bitDepth, c.opts);

      const decoded = await decodeAudioBuffer(bytes, { fileName: 'sample.aiff' });
      assert.equal(decoded.format, AUDIO_FORMATS.AIFF, c.label);
      assert.equal(decoded.originalSampleRate, fs, c.label);
      assert.equal(decoded.channelCount, 2, c.label);
      assert.equal(decoded.bitDepth, c.bitDepth, c.label);
      assert.equal(decoded.isLossy, false, c.label);
      assert.equal(decoded.decoderUsed, 'pure-js-aiff', c.label);
      assert.ok(maxAbsDiff(decoded.channels[0], ch0) <= c.tol, `${c.label} ch0 error`);
      assert.ok(maxAbsDiff(decoded.channels[1], ch1) <= c.tol, `${c.label} ch1 error`);
    }

    // Verificar decodificación exacta de las 6 tasas de muestreo vía IEEE 80-bit extended
    for (const fs of SAMPLE_RATES_6) {
      const mono = makeTestWave(320, fs, 190, 0.6);
      const bytes = encodeAiff(mono, fs, 16);
      const decoded = decodeAiff(bytes);
      assert.equal(decoded.originalSampleRate, fs, `AIFF IEEE 80-bit sampleRate falló en ${fs}`);
      assert.equal(decoded.isLossy, false);
      assert.ok(maxAbsDiff(decoded.channels[0], mono) <= 1 / 32768 + 1e-6);
    }
  });

  it('1.4 FLAC RFC 9639 (VERBATIM, CONSTANT, FIXED) mono y estéreo independent/mid-side en las 6 Fs', async () => {
    const fs = 48000;
    const ch0 = makeTestWave(2500, fs, 150, 0.75, 0.15);
    const ch1 = makeTestWave(2500, fs, 150, 0.65, 0.45);
    const constSig = new Float32Array(1152).fill(0.25);

    const flacCases = [
      { label: 'FLAC mono VERBATIM 16-bit', ch: ch0, bitDepth: 16, opts: { subframeType: 'verbatim', blockSize: 1152 } },
      { label: 'FLAC mono CONSTANT 16-bit', ch: constSig, bitDepth: 16, opts: { subframeType: 'constant', blockSize: 576 } },
      { label: 'FLAC mono FIXED 16-bit', ch: ch0, bitDepth: 16, opts: { subframeType: 'fixed', blockSize: 1152 } },
      { label: 'FLAC mono FIXED 24-bit', ch: ch0, bitDepth: 24, opts: { subframeType: 'fixed', fixedOrder: 2, blockSize: 1024 } },
      { label: 'FLAC stereo independent FIXED', ch: [ch0, ch1], bitDepth: 16, opts: { subframeType: 'fixed', stereoMode: 'independent', blockSize: 1152 } },
      { label: 'FLAC stereo mid-side FIXED', ch: [ch0, ch1], bitDepth: 16, opts: { subframeType: 'fixed', stereoMode: 'mid-side', blockSize: 1152 } },
      { label: 'FLAC stereo mid-side VERBATIM', ch: [ch0, ch1], bitDepth: 16, opts: { subframeType: 'verbatim', stereoMode: 'mid-side', blockSize: 512 } },
      { label: 'FLAC stereo left-side FIXED', ch: [ch0, ch1], bitDepth: 16, opts: { subframeType: 'fixed', stereoMode: 'left-side', blockSize: 1024 } },
      { label: 'FLAC stereo right-side FIXED', ch: [ch0, ch1], bitDepth: 16, opts: { subframeType: 'fixed', stereoMode: 'right-side', blockSize: 1024 } }
    ];

    for (const c of flacCases) {
      const flacBytes = encodeFlac(c.ch, fs, c.bitDepth, c.opts);
      const decoded = await decodeAudioBuffer(flacBytes, { fileName: 'voice.flac' });
      const expectedChannels = Array.isArray(c.ch) ? c.ch : [c.ch];
      const tol = 1 / Math.pow(2, c.bitDepth - 1) + 1e-6;

      assert.equal(decoded.format, AUDIO_FORMATS.FLAC, c.label);
      assert.equal(decoded.originalSampleRate, fs, c.label);
      assert.equal(decoded.channelCount, expectedChannels.length, c.label);
      assert.equal(decoded.bitDepth, c.bitDepth, c.label);
      assert.equal(decoded.isLossy, false, c.label);
      assert.equal(decoded.decoderUsed, 'pure-js-flac', c.label);
      for (let k = 0; k < expectedChannels.length; k++) {
        assert.ok(
          maxAbsDiff(decoded.channels[k], expectedChannels[k]) <= tol,
          `${c.label} canal ${k} excedió tolerancia ${tol}`
        );
      }
    }

    // Verificar las 6 tasas de muestreo intactas en FLAC
    for (const rate of SAMPLE_RATES_6) {
      const sig = makeTestWave(600, rate, 200, 0.5);
      const flacBytes = encodeFlac(sig, rate, 16, { subframeType: 'fixed', blockSize: 256 });
      const decoded = decodeFlac(flacBytes);
      assert.equal(decoded.originalSampleRate, rate);
      assert.equal(decoded.isLossy, false);
      assert.ok(maxAbsDiff(decoded.channels[0], sig) <= 1 / 32768 + 1e-6);
    }
  });

  it('1.5 Magic bytes de MP3, M4A/AAC, OGG/Vorbis, OGG/Opus y WebM/Opus (incl. fix 0x9F) -> BROWSER_DECODER_REQUIRED + isLossy: true', async () => {
    const compressedFixtures = [
      {
        label: 'MP3 (ID3v2 + MPEG-1 L3)',
        bytes: makeMp3HeaderFixture(44100, 1),
        fileName: 'voz.mp3',
        format: AUDIO_FORMATS.MP3,
        sampleRateHint: 44100,
        channelCountHint: 1
      },
      {
        label: 'M4A/AAC (ftyp M4A + mp4a)',
        bytes: makeM4aHeaderFixture(48000, 2),
        fileName: 'voz.m4a',
        format: AUDIO_FORMATS.M4A_AAC,
        sampleRateHint: 48000,
        channelCountHint: 2
      },
      {
        label: 'OGG/Vorbis (OggS + \\x01vorbis)',
        bytes: makeOggVorbisHeaderFixture(44100, 1),
        fileName: 'voz.ogg',
        format: AUDIO_FORMATS.OGG_VORBIS,
        sampleRateHint: 44100,
        channelCountHint: 1
      },
      {
        label: 'OGG/Opus (OggS + OpusHead)',
        bytes: makeOggOpusHeaderFixture(48000, 2),
        fileName: 'voz.opus',
        format: AUDIO_FORMATS.OGG_OPUS,
        sampleRateHint: 48000,
        channelCountHint: 2
      },
      {
        label: 'WebM/Opus estéreo (EBML + fix 0x9F)',
        bytes: makeWebmOpusHeaderFixture(48000, 2),
        fileName: 'voz_stereo.webm',
        format: AUDIO_FORMATS.WEBM_OPUS,
        sampleRateHint: 48000,
        channelCountHint: 2
      },
      {
        label: 'WebM/Opus mono (EBML + fix 0x9F)',
        bytes: makeWebmOpusHeaderFixture(48000, 1),
        fileName: 'voz_mono.webm',
        format: AUDIO_FORMATS.WEBM_OPUS,
        sampleRateHint: 48000,
        channelCountHint: 1
      }
    ];

    for (const fx of compressedFixtures) {
      const info = inspectAudioContainer(fx.bytes, fx.fileName);
      assert.equal(info.format, fx.format, `${fx.label}: formato inesperado`);
      assert.equal(info.isLossy, true, `${fx.label}: debe marcar isLossy: true`);
      assert.equal(info.validHeader, true, `${fx.label}: cabecera debe ser válida`);
      assert.equal(info.sampleRateHint, fx.sampleRateHint, `${fx.label}: sampleRateHint`);
      assert.equal(info.channelCountHint, fx.channelCountHint, `${fx.label}: channelCountHint`);
      assert.equal(info.extensionMismatch, false, `${fx.label}: no debe haber extensionMismatch`);

      // En Node sin AudioContext debe rechazar honestamente con BROWSER_DECODER_REQUIRED
      await assert.rejects(
        () => decodeAudioBuffer(fx.bytes, { fileName: fx.fileName }),
        (err) => {
          assert.ok(err instanceof AudioDecodeError, `${fx.label}: error debe ser AudioDecodeError`);
          assert.equal(err.code, DECODE_ERROR_CODES.BROWSER_DECODER_REQUIRED, `${fx.label}: código esperado BROWSER_DECODER_REQUIRED`);
          assert.equal(err.format, fx.format, `${fx.label}: err.format`);
          return true;
        }
      );
    }

    const support = probeBrowserCodecSupport();
    assert.equal(support.runtime, 'node');
    assert.equal(support.hasAudioContext, false);
    assert.equal(support.formats[AUDIO_FORMATS.WAV_PCM].supported, true);
    assert.equal(support.formats[AUDIO_FORMATS.WAV_FLOAT].supported, true);
    assert.equal(support.formats[AUDIO_FORMATS.AIFF].supported, true);
    assert.equal(support.formats[AUDIO_FORMATS.FLAC].supported, true);
    assert.equal(support.formats[AUDIO_FORMATS.MP3].supported, false);
    assert.equal(support.formats[AUDIO_FORMATS.WEBM_OPUS].supported, false);
  });
});

// ============================================================================
// SUITE 2 — ARCHIVOS CORRUPTOS, VACÍOS Y EXTENSIONES FALSAS
// ============================================================================
describe('Suite 2 — Archivos corruptos, vacíos y extensiones falsas', () => {
  const corrupt = makeCorruptFixtures();

  it('2.1 Archivo vacío (0 bytes) -> EMPTY_FILE en inspect, decode e import', async () => {
    const info = inspectAudioContainer(corrupt.empty, 'vacio.wav');
    assert.equal(info.format, AUDIO_FORMATS.UNKNOWN);
    assert.ok(info.warnings.includes(DECODE_ERROR_CODES.EMPTY_FILE));

    await assert.rejects(
      () => decodeAudioBuffer(corrupt.empty, { fileName: 'vacio.wav' }),
      (err) => err instanceof AudioDecodeError && err.code === DECODE_ERROR_CODES.EMPTY_FILE
    );

    await assert.rejects(
      () => importAudioArrayBuffer(corrupt.empty, { fileName: 'vacio.wav' }),
      (err) => err instanceof AudioDecodeError && err.code === DECODE_ERROR_CODES.EMPTY_FILE
    );
  });

  it('2.2 WAV truncado -> TRUNCATED_DATA', async () => {
    const info = inspectAudioContainer(corrupt.truncatedWav, 'trunc.wav');
    assert.equal(info.format, AUDIO_FORMATS.WAV_PCM);
    assert.equal(info.validHeader, false);
    assert.ok(info.warnings.includes('TRUNCATED_DATA'));

    await assert.rejects(
      () => decodeAudioBuffer(corrupt.truncatedWav, { fileName: 'trunc.wav' }),
      (err) => err instanceof AudioDecodeError && err.code === DECODE_ERROR_CODES.TRUNCATED_DATA
    );
  });

  it('2.3 Basura aleatoria determinista -> UNSUPPORTED_FORMAT', async () => {
    const info = inspectAudioContainer(corrupt.garbageBytes, 'basura.bin');
    assert.equal(info.format, AUDIO_FORMATS.UNKNOWN);
    assert.ok(info.warnings.includes(DECODE_ERROR_CODES.UNSUPPORTED_FORMAT));

    await assert.rejects(
      () => decodeAudioBuffer(corrupt.garbageBytes, { fileName: 'basura.bin' }),
      (err) => err instanceof AudioDecodeError && err.code === DECODE_ERROR_CODES.UNSUPPORTED_FORMAT
    );
  });

  it('2.4 Texto renombrado a .wav -> EXTENSION_MISMATCH + rechazo UNSUPPORTED_FORMAT', async () => {
    const info = inspectAudioContainer(corrupt.plainTextAsWav, 'falso.wav');
    assert.equal(info.format, AUDIO_FORMATS.UNKNOWN);
    assert.equal(info.extensionMismatch, true);
    assert.ok(info.warnings.includes('EXTENSION_MISMATCH'));

    await assert.rejects(
      () => decodeAudioBuffer(corrupt.plainTextAsWav, { fileName: 'falso.wav' }),
      (err) => err instanceof AudioDecodeError && err.code === DECODE_ERROR_CODES.UNSUPPORTED_FORMAT
    );
  });

  it('2.5 WAV real renombrado a .mp3 -> decodifica por firma binaria como wav-pcm y emite EXTENSION_MISMATCH', async () => {
    const sig = makeTestWave(800, 44100, 220, 0.5);
    const wavBytes = encodeWavPcm(sig, 44100, 16);

    const info = inspectAudioContainer(wavBytes, 'disfrazado.mp3');
    assert.equal(info.format, AUDIO_FORMATS.WAV_PCM);
    assert.equal(info.isLossy, false);
    assert.equal(info.extensionMismatch, true);
    assert.ok(info.warnings.includes('EXTENSION_MISMATCH'));

    const imported = await importAudioArrayBuffer(wavBytes, { fileName: 'disfrazado.mp3' });
    assert.equal(imported.format, AUDIO_FORMATS.WAV_PCM);
    assert.equal(imported.isLossy, false);
    assert.equal(imported.originalSampleRate, 44100);
    assert.ok(imported.warnings.includes('EXTENSION_MISMATCH'));
    assert.ok(imported.checksum.startsWith('sha256:'));
    assert.ok(maxAbsDiff(imported.channels[0], sig) <= 1 / 32768 + 1e-6);

    const canonical = buildCanonicalFromDecoded(imported, { sourceType: SOURCE_TYPES.FILE });
    assert.equal(canonical.originalFormat, AUDIO_FORMATS.WAV_PCM);
    assert.equal(canonical.isLossy, false);
    assert.equal(canonical.metadata.extra.extensionMismatch, true);
    assert.ok(hasWarningCode(canonical.warnings, 'EXTENSION_MISMATCH'));
  });

  it('2.6 AIFF inválido -> CORRUPT_HEADER y FLAC truncado -> TRUNCATED_DATA', async () => {
    const aiffInfo = inspectAudioContainer(corrupt.invalidAiff, 'roto.aiff');
    assert.equal(aiffInfo.format, AUDIO_FORMATS.AIFF);
    assert.equal(aiffInfo.validHeader, false);
    assert.ok(aiffInfo.warnings.includes('CORRUPT_HEADER'));

    await assert.rejects(
      () => decodeAudioBuffer(corrupt.invalidAiff, { fileName: 'roto.aiff' }),
      (err) => err instanceof AudioDecodeError && err.code === DECODE_ERROR_CODES.CORRUPT_HEADER
    );

    await assert.rejects(
      () => decodeAudioBuffer(corrupt.truncatedFlac, { fileName: 'roto.flac' }),
      (err) => err instanceof AudioDecodeError && err.code === DECODE_ERROR_CODES.TRUNCATED_DATA
    );
  });
});

// ============================================================================
// SUITE 3 — NORMALIZACIÓN, CALIDAD, PRESERVACIÓN ORIGINAL Y POLÍTICAS DE CANAL
// ============================================================================
describe('Suite 3 — Normalización no destructiva, calidad y políticas de canal (audioNormalizer.js)', () => {
  it('3.1 Original nunca sobrescrito (originalPreserved: true) y ganancia = 1.0 sin normalización automática', () => {
    const fs = 48000;
    const quietTone = generateSine(220, fs, 1.0, 0.05);
    const inputCopy = new Float32Array(quietTone);

    const canonical = normalizeToCanonicalAudio(
      { channels: [inputCopy], sampleRate: fs, format: AUDIO_FORMATS.WAV_FLOAT, bitDepth: 32 },
      { sourceType: SOURCE_TYPES.FILE }
    );

    assert.equal(canonical.originalPreserved, true);
    assert.equal(canonical.metadata.normalizationGain, 1.0);
    assert.equal(canonical.metadata.resampled, false);
    assert.equal(canonical.metadata.noiseReductionApplied, false);
    assert.equal(canonical.metadata.dynamicCompressionApplied, false);
    assert.equal(canonical.originalSampleRate, fs);

    // Verificar ausencia de escalado automático de amplitud (pico sigue siendo ~0.05)
    let peak = 0;
    for (let i = 0; i < canonical.samples.workingMono.length; i++) {
      const a = Math.abs(canonical.samples.workingMono[i]);
      if (a > peak) peak = a;
    }
    assert.ok(Math.abs(peak - 0.05) < 1e-4, `Amplitud alterada: esperado 0.05, obtenido ${peak}`);

    // Mutar workingMono y el arreglo de entrada NO debe alterar originalChannels
    canonical.samples.workingMono.fill(0.99);
    inputCopy.fill(-0.88);
    assert.equal(maxAbsDiff(canonical.samples.originalChannels[0], quietTone), 0);
  });

  it('3.2 Estéreo en fase vs estéreo invertido 180° (r_LR < -0.2 -> PHASE_INVERSION_MIX_BLOCKED -> channel-0)', () => {
    const fs = 48000;
    const base = generateSine(200, fs, 0.5, 0.45);
    const inPhaseR = new Float32Array(base);
    const invertedR = new Float32Array(base.length);
    for (let i = 0; i < base.length; i++) invertedR[i] = -base[i];

    // Estéreo en fase -> r_LR ≈ +1.0, mezcla verificada permitida
    const rPos = computeChannelCorrelation(base, inPhaseR);
    assert.ok(rPos > 0.999, `Correlación en fase esperada ~1.0, obtenida ${rPos}`);

    const canonInPhase = normalizeToCanonicalAudio(
      { channels: [base, inPhaseR], sampleRate: fs, format: AUDIO_FORMATS.WAV_PCM, bitDepth: 16 },
      { channelPolicy: CHANNEL_POLICIES.MONO_MIX_PHASE_CHECKED }
    );
    assert.equal(canonInPhase.quality.phaseInversionRisk, false);
    assert.equal(canonInPhase.samples.channelPolicy, CHANNEL_POLICIES.MONO_MIX_PHASE_CHECKED);
    assert.equal(canonInPhase.samples.activeChannelIndex, null);
    assert.ok(maxAbsDiff(canonInPhase.samples.workingMono, base) < 1e-6);

    // Estéreo invertido 180° -> r_LR ≈ -1.0 < -0.2, mezcla bloqueada y caída segura a channel-0
    const rNeg = computeChannelCorrelation(base, invertedR);
    assert.ok(rNeg < UNIVERSAL_AUDIO_CONFIG.PHASE_INVERSION_CORR_THRESHOLD, `r_LR esperado < -0.2, obtenido ${rNeg}`);

    const canonInv = normalizeToCanonicalAudio(
      { channels: [base, invertedR], sampleRate: fs, format: AUDIO_FORMATS.WAV_PCM, bitDepth: 16 },
      { channelPolicy: CHANNEL_POLICIES.MONO_MIX_PHASE_CHECKED }
    );
    assert.equal(canonInv.quality.phaseInversionRisk, true);
    assert.equal(canonInv.samples.channelPolicy, CHANNEL_POLICIES.CHANNEL_0);
    assert.equal(canonInv.samples.activeChannelIndex, 0);
    assert.ok(hasWarningCode(canonInv.warnings, 'PHASE_INVERSION_RISK'));
    assert.ok(hasWarningCode(canonInv.warnings, 'PHASE_INVERSION_MIX_BLOCKED'));
    assert.equal(maxAbsDiff(canonInv.samples.workingMono, base), 0);
    // Originales intactos (canal 1 sigue invertido)
    assert.equal(maxAbsDiff(canonInv.samples.originalChannels[1], invertedR), 0);
  });

  it('3.3 Canal mudo auto-selecciona canal activo (CHANNEL_AUTO_SELECTED) y reselectWorkingChannel preserva original', () => {
    const fs = 48000;
    const silentCh0 = generateSilence(fs, 0.5);
    const activeCh1 = generateSine(300, fs, 0.5, 0.4);

    const canon = normalizeToCanonicalAudio(
      { channels: [silentCh0, activeCh1], sampleRate: fs, format: AUDIO_FORMATS.WAV_PCM, bitDepth: 16 }
    );
    assert.equal(canon.samples.channelPolicy, CHANNEL_POLICIES.BEST_ACTIVE);
    assert.equal(canon.samples.activeChannelIndex, 1);
    assert.ok(hasWarningCode(canon.warnings, 'CHANNEL_AUTO_SELECTED'));
    assert.equal(maxAbsDiff(canon.samples.workingMono, activeCh1), 0);

    // Cambiar política con reselectWorkingChannel no altera originalChannels
    const switchedTo0 = reselectWorkingChannel(canon, CHANNEL_POLICIES.CHANNEL_0);
    assert.equal(switchedTo0.samples.channelPolicy, CHANNEL_POLICIES.CHANNEL_0);
    assert.equal(switchedTo0.samples.activeChannelIndex, 0);
    assert.equal(maxAbsDiff(switchedTo0.samples.workingMono, silentCh0), 0);
    assert.equal(switchedTo0.samples.originalChannels, canon.samples.originalChannels);
    assert.equal(maxAbsDiff(switchedTo0.samples.originalChannels[1], activeCh1), 0);

    // También vía changeCanonicalChannelPolicy
    const backTo1 = changeCanonicalChannelPolicy(
      buildCanonicalFromDecoded({
        channels: [silentCh0, activeCh1],
        sampleRate: fs,
        originalSampleRate: fs,
        channelCount: 2,
        format: AUDIO_FORMATS.WAV_PCM,
        bitDepth: 16
      }),
      CHANNEL_POLICIES.CHANNEL_1
    );
    assert.equal(backTo1.samples.channelPolicy, CHANNEL_POLICIES.CHANNEL_1);
    assert.equal(backTo1.metadata.channelPolicy, CHANNEL_POLICIES.CHANNEL_1);
    assert.equal(backTo1.metadata.activeChannelIndex, 1);
    assert.equal(maxAbsDiff(backTo1.samples.workingMono, activeCh1), 0);
  });

  it('3.4 Detección de clipping, saturación, silencio, NaN/Infinity y LOSSY_FORMAT_DETECTED', () => {
    const fs = 48000;

    // a) Clipping leve aislado (sin llegar a saturación severa)
    const mildClip = generateSine(220, fs, 0.5, 0.5);
    mildClip[100] = 0.995;
    mildClip[500] = -0.996;
    const cMild = normalizeToCanonicalAudio({ channels: [mildClip], sampleRate: fs, format: AUDIO_FORMATS.WAV_FLOAT });
    assert.equal(cMild.quality.hasClipping, true);
    assert.equal(cMild.quality.hasSaturation, false);
    assert.equal(cMild.quality.grade, 'WARN');
    assert.ok(hasWarningCode(cMild.warnings, 'CLIPPING_DETECTED'));

    // b) Saturación severa (+6 dBFS hard clip)
    const clipped = generateClippedSine(220, fs, 0.5, 6);
    const cSat = normalizeToCanonicalAudio({ channels: [clipped], sampleRate: fs, format: AUDIO_FORMATS.WAV_FLOAT });
    assert.equal(cSat.quality.hasClipping, true);
    assert.equal(cSat.quality.hasSaturation, true);
    assert.ok(hasWarningCode(cSat.warnings, 'SATURATION_DETECTED'));

    // c) Silencio -> INVALID + SILENT_SIGNAL
    const silence = generateSilence(fs, 1.0);
    const cSil = normalizeToCanonicalAudio({ channels: [silence], sampleRate: fs, format: AUDIO_FORMATS.WAV_PCM });
    assert.equal(cSil.quality.isSilent, true);
    assert.equal(cSil.quality.grade, 'INVALID');
    assert.ok(hasWarningCode(cSil.warnings, 'SILENT_SIGNAL'));

    // d) NaN / Infinity -> sanitizado solo en workingMono, original preservado
    const dirty = generateSine(220, fs, 0.5, 0.4);
    dirty[10] = Number.NaN;
    dirty[20] = Number.POSITIVE_INFINITY;
    dirty[30] = Number.NEGATIVE_INFINITY;
    const cDirty = normalizeToCanonicalAudio({ channels: [dirty], sampleRate: fs, format: AUDIO_FORMATS.WAV_FLOAT });
    assert.equal(cDirty.quality.hasNanOrInf, true);
    assert.equal(cDirty.quality.nonFiniteSamples, 3);
    assert.ok(hasWarningCode(cDirty.warnings, 'NON_FINITE_SAMPLES_DETECTED'));
    assert.equal(cDirty.samples.workingMono[10], 0);
    assert.equal(cDirty.samples.workingMono[20], 0);
    assert.equal(cDirty.samples.workingMono[30], 0);
    assert.ok(Number.isNaN(cDirty.samples.originalChannels[0][10]), 'originalChannels debe preservar el NaN original');
    assert.equal(cDirty.samples.originalChannels[0][20], Number.POSITIVE_INFINITY);

    // e) LOSSY_FORMAT_DETECTED
    const clean = generateSine(220, fs, 0.5, 0.4);
    const cLossy = normalizeToCanonicalAudio({
      channels: [clean],
      sampleRate: fs,
      format: AUDIO_FORMATS.MP3,
      isLossy: true
    });
    assert.equal(cLossy.isLossy, true);
    assert.equal(cLossy.quality.grade, 'WARN');
    assert.ok(hasWarningCode(cLossy.warnings, 'LOSSY_FORMAT_DETECTED'));
  });
});

// ============================================================================
// SUITE 4 — BASE DE DATOS DESACOPLADA (databaseAdapter.js)
// ============================================================================
describe('Suite 4 — Base de datos desacoplada (databaseAdapter.js)', () => {
  it('4.1 Arranque en producción unconfigured (0 registros ficticios, DB_NOT_CONNECTED) y validación de proveedor inválido', async () => {
    const adapter = createDatabaseAdapter();
    assert.equal(adapter.isConnected(), false);
    const info = adapter.getConnectionInfo();
    assert.equal(info.connected, false);
    assert.equal(info.status, 'unconfigured');
    assert.equal(info.providerId, null);
    assert.equal(info.providerName, null);
    assert.ok(info.requirements && info.requirements.mode === 'unconfigured');

    await assert.rejects(
      () => adapter.listRecordings(),
      (err) => err instanceof DatabaseAdapterError && err.code === DATABASE_ERROR_CODES.DB_NOT_CONNECTED
    );
    await assert.rejects(
      () => adapter.getRecordingById('rec-1'),
      (err) => err instanceof DatabaseAdapterError && err.code === DATABASE_ERROR_CODES.DB_NOT_CONNECTED
    );
    await assert.rejects(
      () => adapter.fetchRecording('rec-1'),
      (err) => err instanceof DatabaseAdapterError && err.code === DATABASE_ERROR_CODES.DB_NOT_CONNECTED
    );

    // Proveedores inválidos -> INVALID_DB_PROVIDER
    for (const bad of [null, undefined, {}, { id: 'x' }, { id: 'x', name: 'X', isConnected: () => true }]) {
      assert.throws(
        () => validateDatabaseProvider(bad),
        (err) => err instanceof DatabaseAdapterError && err.code === DATABASE_ERROR_CODES.INVALID_DB_PROVIDER
      );
    }
    assert.throws(
      () => adapter.setProvider({ id: 'incomplete', name: 'Incompleto' }),
      (err) => err instanceof DatabaseAdapterError && err.code === DATABASE_ERROR_CODES.INVALID_DB_PROVIDER
    );
  });

  it('4.2 MockDatabaseProvider: listado, metadatos incompletos, ausentes, binario vacío, desconexión y WAV/AIFF/FLAC reales', async () => {
    const fs = 48000;
    const toneA = makeTestWave(1024, fs, 180, 0.55);
    const toneB = makeTestWave(1024, fs, 260, 0.45);
    const wavBytes = encodeWavPcm(toneA, fs, 16);
    const aiffBytes = encodeAiff(toneB, 44100, 16);
    const flacBytes = encodeFlac(toneA, fs, 16, { subframeType: 'fixed', blockSize: 512 });

    const mockProvider = createMockDatabaseProvider([
      {
        recordId: 'rec-wav-01',
        audioId: 'aud-db-wav-01',
        name: 'Toma Basal WAV',
        subjectId: 'SUJ-01',
        recordedAt: '2026-12-06T10:00:00Z',
        format: 'wav-pcm',
        sampleRate: fs,
        channelCount: 1,
        durationSeconds: 1024 / fs,
        tags: ['basal', 'vocal-a'],
        fileName: 'suj01_basal.wav',
        mimeType: 'audio/wav',
        arrayBuffer: wavBytes
      },
      {
        recordId: 'rec-aiff-02',
        name: 'Toma AIFF Incompleta',
        // Intencionalmente sin subjectId, recordedAt, sampleRate, channelCount, durationSeconds
        fileName: 'suj02.aiff',
        arrayBuffer: aiffBytes
      },
      {
        recordId: 'rec-flac-03',
        name: 'Toma FLAC',
        subjectId: 'SUJ-01',
        recordedAt: '2026-12-06T11:00:00Z',
        format: 'flac',
        sampleRate: fs,
        channelCount: 1,
        durationSeconds: 1024 / fs,
        tags: ['post'],
        fileName: 'suj01_post.flac',
        mimeType: 'audio/flac',
        arrayBuffer: flacBytes
      },
      {
        recordId: 'rec-empty-04',
        name: 'Registro Binario Vacío',
        simulateEmpty: true
      }
    ]);

    const adapter = createDatabaseAdapter();
    const conn = adapter.setProvider(mockProvider);
    assert.equal(conn.connected, true);
    assert.equal(conn.status, 'connected');

    // Listado completo y filtros
    const all = await adapter.listRecordings();
    assert.equal(all.length, 4);
    const filtered = await adapter.listRecordings({ subjectId: 'SUJ-01' });
    assert.equal(filtered.length, 2);

    // Metadatos incompletos -> incompleteFields[] poblado + advertencia INCOMPLETE_DB_METADATA
    const aiffMeta = all.find((r) => r.recordId === 'rec-aiff-02');
    assert.ok(aiffMeta.incompleteFields.includes('subjectId'));
    assert.ok(aiffMeta.incompleteFields.includes('recordedAt'));
    assert.ok(aiffMeta.incompleteFields.includes('sampleRate'));

    const fetchedAiff = await adapter.fetchRecording('rec-aiff-02');
    assert.ok(hasWarningCode(fetchedAiff.warnings, 'INCOMPLETE_DB_METADATA'));
    const decAiff = await decodeAudioBuffer(fetchedAiff.arrayBuffer, { fileName: fetchedAiff.fileName });
    assert.equal(decAiff.format, AUDIO_FORMATS.AIFF);
    assert.equal(decAiff.originalSampleRate, 44100);
    assert.ok(maxAbsDiff(decAiff.channels[0], toneB) <= 1 / 32768 + 1e-6);

    // Descarga + decodificación real de WAV y FLAC desde BD -> CanonicalAudio
    const fetchedWav = await adapter.fetchRecording('rec-wav-01');
    const decWav = await decodeAudioBuffer(fetchedWav.arrayBuffer, { fileName: fetchedWav.fileName });
    const canonWav = buildCanonicalFromDecoded(decWav, { sourceType: SOURCE_TYPES.DATABASE, dbFetch: fetchedWav });
    assert.equal(canonWav.sourceType, SOURCE_TYPES.DATABASE);
    assert.equal(canonWav.originalFormat, AUDIO_FORMATS.WAV_PCM);
    assert.equal(canonWav.metadata.recordId, 'rec-wav-01');
    assert.equal(canonWav.metadata.subjectId, 'SUJ-01');
    assert.ok(maxAbsDiff(canonWav.samples.workingMono, toneA) <= 1 / 32768 + 1e-6);

    const fetchedFlac = await adapter.fetchRecording('rec-flac-03');
    const decFlac = await decodeAudioBuffer(fetchedFlac.arrayBuffer, { fileName: fetchedFlac.fileName });
    const canonFlac = buildCanonicalFromDecoded(decFlac, { sourceType: SOURCE_TYPES.DATABASE, dbFetch: fetchedFlac });
    assert.equal(canonFlac.sourceType, SOURCE_TYPES.DATABASE);
    assert.equal(canonFlac.originalFormat, AUDIO_FORMATS.FLAC);
    assert.ok(maxAbsDiff(canonFlac.samples.workingMono, toneA) <= 1 / 32768 + 1e-6);

    // Registro inexistente -> null en getRecordingById y RECORD_NOT_FOUND en fetchRecording
    assert.equal(await adapter.getRecordingById('no-existe'), null);
    await assert.rejects(
      () => adapter.fetchRecording('no-existe'),
      (err) => err instanceof DatabaseAdapterError && err.code === DATABASE_ERROR_CODES.RECORD_NOT_FOUND
    );

    // Binario vacío -> EMPTY_AUDIO_BINARY
    await assert.rejects(
      () => adapter.fetchRecording('rec-empty-04'),
      (err) => err instanceof DatabaseAdapterError && err.code === DATABASE_ERROR_CODES.EMPTY_AUDIO_BINARY
    );

    // Desconexión en caliente -> DB_NOT_CONNECTED
    mockProvider.setConnected(false);
    assert.equal(adapter.isConnected(), false);
    assert.equal(adapter.getConnectionInfo().status, 'disconnected');
    await assert.rejects(
      () => adapter.listRecordings(),
      (err) => err instanceof DatabaseAdapterError && err.code === DATABASE_ERROR_CODES.DB_NOT_CONNECTED
    );

    // Desconexión completa del adaptador -> unconfigured
    const disconn = adapter.disconnect();
    assert.equal(disconn.status, 'unconfigured');
    assert.equal(adapter.getProvider(), null);
  });
});

// ============================================================================
// SUITE 5 — GRABACIONES LARGAS (> 12.0 s) Y SELECCIÓN DE SEGMENTOS
// ============================================================================
describe('Suite 5 — Grabaciones largas (25.0 s) y selección de segmentos [0, 12] s vs [10, 22] s', () => {
  it('conserva 25.0 s intactos y distingue formantes /a/ en [0, 12] s vs /i/ en [10, 22] s con globalStartSec/globalEndSec exactos', async () => {
    const fs = 48000;
    const totalSec = 25.0;
    const totalSamples = Math.round(totalSec * fs);

    // 0–10 s: vocal /a/ (F1=750, F2=1200, F3=2600), 10–12 s: silencio, 12–25 s: vocal /i/ (F1=280, F2=2250, F3=3000)
    const vowelA = generateSyntheticVowel({
      f0Hz: 150,
      formants: VOWEL_PRESETS.a,
      sampleRate: fs,
      durationSec: 10.0,
      peakAmp: 0.5
    });
    const vowelI = generateSyntheticVowel({
      f0Hz: 150,
      formants: VOWEL_PRESETS.i,
      sampleRate: fs,
      durationSec: 13.0,
      peakAmp: 0.5
    });

    const longSignal = new Float32Array(totalSamples);
    longSignal.set(vowelA, 0);
    longSignal.set(vowelI, Math.round(12.0 * fs));

    const wavBytes = encodeWavPcm(longSignal, fs, 16);
    const imported = await importAudioArrayBuffer(wavBytes, { fileName: 'sesion_25s.wav' });
    const canonical = buildCanonicalFromDecoded(imported, { sourceType: SOURCE_TYPES.FILE });

    assert.equal(canonical.durationSeconds, 25.0);
    assert.equal(canonical.samples.originalChannels[0].length, totalSamples);
    assert.equal(canonical.originalPreserved, true);

    // Segmento 1: [0, 12] s -> cursor centrado en 6.0 s (dentro de /a/ en 0–10 s)
    const resA = runFullDspPipeline(canonical, { segmentStartSec: 0.0 });
    assert.equal(resA.fed.segment.startSec, 0.0);
    assert.equal(resA.fed.segment.endSec, 12.0);
    assert.equal(resA.snapshot.formants.estimatedVowel, 'a');
    assert.ok(
      Math.abs(resA.snapshot.formants.f1Hz - 750) <= 80,
      `Tramo [0,12] s F1 esperado ~750 Hz, obtenido ${resA.snapshot.formants.f1Hz}`
    );
    assert.ok(
      Math.abs(resA.snapshot.formants.f2Hz - 1200) <= 120,
      `Tramo [0,12] s F2 esperado ~1200 Hz, obtenido ${resA.snapshot.formants.f2Hz}`
    );
    assert.equal(resA.snapshot.segment.segmentOffsetSec, 0);
    assert.ok(Math.abs(resA.snapshot.segment.globalStartSec - resA.snapshot.segment.startSec) < 1e-5);
    assert.ok(Math.abs(resA.snapshot.segment.globalEndSec - resA.snapshot.segment.endSec) < 1e-5);
    assert.ok(resA.snapshot.segment.globalStartSec >= 0.0 && resA.snapshot.segment.globalEndSec <= 10.0);

    // Segmento 2: [10, 22] s -> cursor centrado en local 6.0 s = global 16.0 s (dentro de /i/ en 12–25 s)
    const resI = runFullDspPipeline(canonical, { segmentStartSec: 10.0 });
    assert.equal(resI.fed.segment.startSec, 10.0);
    assert.equal(resI.fed.segment.endSec, 22.0);
    assert.equal(resI.snapshot.formants.estimatedVowel, 'i');
    assert.ok(
      Math.abs(resI.snapshot.formants.f1Hz - 280) <= 80,
      `Tramo [10,22] s F1 esperado ~280 Hz, obtenido ${resI.snapshot.formants.f1Hz}`
    );
    assert.ok(
      Math.abs(resI.snapshot.formants.f2Hz - 2250) <= 150,
      `Tramo [10,22] s F2 esperado ~2250 Hz, obtenido ${resI.snapshot.formants.f2Hz}`
    );
    assert.equal(resI.snapshot.segment.segmentOffsetSec, 10);
    assert.ok(
      Math.abs(resI.snapshot.segment.globalStartSec - (10.0 + resI.snapshot.segment.startSec)) < 1e-5,
      `globalStartSec inconsistente: ${resI.snapshot.segment.globalStartSec} vs ${10 + resI.snapshot.segment.startSec}`
    );
    assert.ok(
      Math.abs(resI.snapshot.segment.globalEndSec - (10.0 + resI.snapshot.segment.endSec)) < 1e-5,
      `globalEndSec inconsistente: ${resI.snapshot.segment.globalEndSec} vs ${10 + resI.snapshot.segment.endSec}`
    );
    assert.ok(resI.snapshot.segment.globalStartSec >= 12.0 && resI.snapshot.segment.globalEndSec <= 22.0);

    // Verificar que el original de 25 s sigue intacto después de proyectar ambos segmentos
    assert.equal(canonical.durationSeconds, 25.0);
    assert.equal(canonical.samples.originalChannels[0].length, totalSamples);
    const segCheck = extractWorkingSegment(canonical, 10.0, AUDIO_CONFIG.DURATION_SEC);
    assert.equal(segCheck.startSec, 10.0);
    assert.equal(segCheck.endSec, 22.0);
  });
});

// ============================================================================
// SUITE 6 — CONSISTENCIA DSP IDÉNTICA ENTRE LAS 3 FUENTES Y MOTOR DSP ÚNICO
// ============================================================================
describe('Suite 6 — Consistencia DSP idéntica entre Micrófono, Archivo y Base de Datos (motor DSP único v1.4)', () => {
  it('misma vocal /a/ (150 Hz, 48 kHz) en Mic, Archivo (Float32/PCM16/FLAC) y BD produce métricas equivalentes/idénticas', async () => {
    const fs = 48000;
    const vowelA = generateSyntheticVowel({
      f0Hz: 150,
      formants: VOWEL_PRESETS.a,
      sampleRate: fs,
      durationSec: 2.5,
      peakAmp: 0.5
    });

    // 1. Fuente Micrófono (VoiceAudioBuffer -> buildCanonicalFromMicrophone)
    const micBuf = new VoiceAudioBuffer(fs, AUDIO_CONFIG.DURATION_SEC);
    for (let off = 0; off < vowelA.length; off += AUDIO_CONFIG.WORKLET_BLOCK_SIZE) {
      micBuf.appendBlock(vowelA.subarray(off, Math.min(vowelA.length, off + AUDIO_CONFIG.WORKLET_BLOCK_SIZE)));
    }
    const canonMic = buildCanonicalFromMicrophone(micBuf, { deviceLabel: 'Micrófono Estudio QA' });

    // 2. Fuente Archivo — WAV Float32, WAV PCM 16-bit y FLAC 16-bit
    const wavFloatBytes = encodeWavFloat(vowelA, fs, 32);
    const wavPcm16Bytes = encodeWavPcm(vowelA, fs, 16);
    const flac16Bytes = encodeFlac(vowelA, fs, 16, { subframeType: 'fixed', blockSize: 1152 });

    const impFloat = await importAudioArrayBuffer(wavFloatBytes, { fileName: 'vocal_a_f32.wav' });
    const impPcm16 = await importAudioArrayBuffer(wavPcm16Bytes, { fileName: 'vocal_a_16.wav' });
    const impFlac16 = await importAudioArrayBuffer(flac16Bytes, { fileName: 'vocal_a_16.flac' });

    const canonFileFloat = buildCanonicalFromDecoded(impFloat, { sourceType: SOURCE_TYPES.FILE });
    const canonFilePcm16 = buildCanonicalFromDecoded(impPcm16, { sourceType: SOURCE_TYPES.FILE });
    const canonFileFlac16 = buildCanonicalFromDecoded(impFlac16, { sourceType: SOURCE_TYPES.FILE });

    // 3. Fuente Base de Datos — WAV Float32 y FLAC 16-bit
    const dbProvider = createMockDatabaseProvider([
      {
        recordId: 'db-f32',
        name: 'Vocal /a/ Float32 BD',
        subjectId: 'SUJ-QA',
        recordedAt: '2026-12-06T12:00:00Z',
        format: 'wav-float',
        sampleRate: fs,
        channelCount: 1,
        durationSeconds: 2.5,
        fileName: 'vocal_a_f32.wav',
        arrayBuffer: wavFloatBytes
      },
      {
        recordId: 'db-flac16',
        name: 'Vocal /a/ FLAC16 BD',
        subjectId: 'SUJ-QA',
        recordedAt: '2026-12-06T12:05:00Z',
        format: 'flac',
        sampleRate: fs,
        channelCount: 1,
        durationSeconds: 2.5,
        fileName: 'vocal_a_16.flac',
        arrayBuffer: flac16Bytes
      }
    ]);
    const dbAdapter = createDatabaseAdapter(dbProvider);

    const fetchDbF32 = await dbAdapter.fetchRecording('db-f32');
    const decDbF32 = await decodeAudioBuffer(fetchDbF32.arrayBuffer, { fileName: fetchDbF32.fileName });
    const canonDbFloat = buildCanonicalFromDecoded(decDbF32, { sourceType: SOURCE_TYPES.DATABASE, dbFetch: fetchDbF32 });

    const fetchDbFlac = await dbAdapter.fetchRecording('db-flac16');
    const decDbFlac = await decodeAudioBuffer(fetchDbFlac.arrayBuffer, { fileName: fetchDbFlac.fileName });
    const canonDbFlac = buildCanonicalFromDecoded(decDbFlac, { sourceType: SOURCE_TYPES.DATABASE, dbFetch: fetchDbFlac });

    // Ejecutar motor DSP único v1.4 en todas las fuentes
    const snapMic = runFullDspPipeline(canonMic).snapshot;
    const snapFileF32 = runFullDspPipeline(canonFileFloat).snapshot;
    const snapDbF32 = runFullDspPipeline(canonDbFloat).snapshot;
    const snapFilePcm16 = runFullDspPipeline(canonFilePcm16).snapshot;
    const snapFileFlac16 = runFullDspPipeline(canonFileFlac16).snapshot;
    const snapDbFlac16 = runFullDspPipeline(canonDbFlac).snapshot;

    // Verificar sanidad base de las métricas DSP sobre vocal /a/ 150 Hz
    assert.ok(Math.abs(snapMic.f0.medianHz - 150) < 0.5, `F0 Mic: ${snapMic.f0.medianHz}`);
    assert.equal(snapMic.formants.estimatedVowel, 'a');
    assert.ok(Number.isFinite(snapMic.perturbation.jitterLocalPct));
    assert.ok(Number.isFinite(snapMic.perturbation.shimmerLocalPct));
    assert.ok(Number.isFinite(snapMic.perturbation.hnrDb));
    assert.ok(Number.isFinite(snapMic.perturbation.cppsDb));

    // A) Bit-a-bit idénticos entre Float32 Mic, Float32 Archivo y Float32 BD
    for (const [label, other] of [
      ['File Float32 vs Mic', snapFileF32],
      ['DB Float32 vs Mic', snapDbF32]
    ]) {
      assert.equal(other.f0.medianHz, snapMic.f0.medianHz, `${label}: F0 debe ser bit-a-bit idéntico`);
      assert.equal(other.formants.f1Hz, snapMic.formants.f1Hz, `${label}: F1 debe ser bit-a-bit idéntico`);
      assert.equal(other.formants.f2Hz, snapMic.formants.f2Hz, `${label}: F2 debe ser bit-a-bit idéntico`);
      assert.equal(other.perturbation.jitterLocalPct, snapMic.perturbation.jitterLocalPct, `${label}: Jitter bit-a-bit`);
      assert.equal(other.perturbation.shimmerLocalPct, snapMic.perturbation.shimmerLocalPct, `${label}: Shimmer bit-a-bit`);
      assert.equal(other.perturbation.hnrDb, snapMic.perturbation.hnrDb, `${label}: HNR bit-a-bit`);
      assert.equal(other.perturbation.cppsDb, snapMic.perturbation.cppsDb, `${label}: CPPS bit-a-bit`);
    }

    // B) Bit-a-bit idénticos entre WAV PCM 16-bit, FLAC 16-bit Archivo y FLAC 16-bit BD
    for (const [label, other] of [
      ['FLAC16 File vs WAV PCM16 File', snapFileFlac16],
      ['FLAC16 DB vs WAV PCM16 File', snapDbFlac16]
    ]) {
      assert.equal(other.f0.medianHz, snapFilePcm16.f0.medianHz, `${label}: F0 exacto`);
      assert.equal(other.perturbation.hnrDb, snapFilePcm16.perturbation.hnrDb, `${label}: HNR exacto`);
      assert.equal(other.perturbation.cppsDb, snapFilePcm16.perturbation.cppsDb, `${label}: CPPS exacto`);
    }

    // C) Tolerancia estricta entre 16-bit PCM/FLAC y Float32
    for (const [label, snap16] of [
      ['WAV PCM16 vs Float32', snapFilePcm16],
      ['FLAC16 File vs Float32', snapFileFlac16],
      ['FLAC16 DB vs Float32', snapDbFlac16]
    ]) {
      const dF0 = Math.abs(snap16.f0.medianHz - snapMic.f0.medianHz);
      const dF1 = Math.abs(snap16.formants.f1Hz - snapMic.formants.f1Hz);
      const dF2 = Math.abs(snap16.formants.f2Hz - snapMic.formants.f2Hz);
      const dJit = Math.abs(snap16.perturbation.jitterLocalPct - snapMic.perturbation.jitterLocalPct);
      const dShim = Math.abs(snap16.perturbation.shimmerLocalPct - snapMic.perturbation.shimmerLocalPct);
      const dHnr = Math.abs(snap16.perturbation.hnrDb - snapMic.perturbation.hnrDb);
      const dCpps = Math.abs(snap16.perturbation.cppsDb - snapMic.perturbation.cppsDb);

      assert.ok(dF0 < 0.05, `${label}: |ΔF0| = ${dF0} Hz >= 0.05 Hz`);
      assert.ok(dF1 < 1.0, `${label}: |ΔF1| = ${dF1} Hz >= 1.0 Hz`);
      assert.ok(dF2 < 2.0, `${label}: |ΔF2| = ${dF2} Hz >= 2.0 Hz`);
      assert.ok(dJit < 0.05, `${label}: |ΔJitter| = ${dJit} pp >= 0.05 pp`);
      assert.ok(dShim < 0.05, `${label}: |ΔShimmer| = ${dShim} pp >= 0.05 pp`);
      assert.ok(dHnr < 0.1, `${label}: |ΔHNR| = ${dHnr} dB >= 0.1 dB`);
      assert.ok(dCpps < 0.2, `${label}: |ΔCPPS| = ${dCpps} dB >= 0.2 dB`);
    }

    // Verificar procedencias distintas conservadas en cada snapshot
    assert.equal(snapMic.provenance.sourceType, SOURCE_TYPES.MICROPHONE);
    assert.equal(snapFileF32.provenance.sourceType, SOURCE_TYPES.FILE);
    assert.equal(snapDbF32.provenance.sourceType, SOURCE_TYPES.DATABASE);
    assert.ok(summarizeProvenanceShort(snapMic).startsWith('[MIC]'));
    assert.ok(summarizeProvenanceShort(snapFileF32).startsWith('[ARCHIVO]'));
    assert.ok(summarizeProvenanceShort(snapDbF32).startsWith('[BD]'));
  });
});

// ============================================================================
// SUITE 7 — INTEGRACIÓN BASAL / POST-TAREA CON TODAS LAS COMBINACIONES DE FUENTES
// ============================================================================
describe('Suite 7 — Integración Basal / Post-Tarea con combinaciones cruzadas de fuentes y códec lossy', () => {
  const snapDbWav48 = makeHealthySnapshotWithProvenance({
    sourceType: SOURCE_TYPES.DATABASE,
    recordId: 'db-rec-01',
    subjectId: 'SUJ-10',
    originalFormat: AUDIO_FORMATS.WAV_PCM,
    codec: 'pcm_s16le',
    bitDepth: 16,
    isLossy: false,
    originalSampleRate: 48000
  });

  const snapMic48 = makeHealthySnapshotWithProvenance({
    sourceType: SOURCE_TYPES.MICROPHONE,
    deviceLabel: 'Micrófono USB Referencia',
    originalFormat: AUDIO_FORMATS.PCM_LIVE,
    codec: 'pcm_f32_webaudio',
    bitDepth: 32,
    isLossy: false,
    originalSampleRate: 48000
  });

  const snapFileWav48 = makeHealthySnapshotWithProvenance({
    sourceType: SOURCE_TYPES.FILE,
    fileName: 'basal_48k.wav',
    originalFormat: AUDIO_FORMATS.WAV_PCM,
    codec: 'pcm_s16le',
    bitDepth: 16,
    isLossy: false,
    originalSampleRate: 48000
  });

  const snapFileWav44 = makeHealthySnapshotWithProvenance({
    sourceType: SOURCE_TYPES.FILE,
    fileName: 'post_44k.wav',
    originalFormat: AUDIO_FORMATS.WAV_PCM,
    codec: 'pcm_s16le',
    bitDepth: 16,
    isLossy: false,
    originalSampleRate: 44100
  });

  const snapFileMp3 = makeHealthySnapshotWithProvenance({
    sourceType: SOURCE_TYPES.FILE,
    fileName: 'post_comprimido.mp3',
    originalFormat: AUDIO_FORMATS.MP3,
    codec: 'mp3',
    bitDepth: null,
    isLossy: true,
    originalSampleRate: 48000
  });

  it('7.1 BD -> Micrófono y Micrófono -> BD: SOURCE_TYPE_MISMATCH advertida y comparación concluyente', () => {
    for (const [label, base, post] of [
      ['BD -> Micrófono', snapDbWav48, snapMic48],
      ['Micrófono -> BD', snapMic48, snapDbWav48]
    ]) {
      const compat = evaluatePairCompatibility(base, post);
      assert.equal(compat.compatible, true, `${label}: debe ser compatible (no bloqueante)`);
      assert.ok(compat.flags.includes('SOURCE_TYPE_MISMATCH'), `${label}: falta SOURCE_TYPE_MISMATCH`);
      assert.ok(compat.provenance.sourceTypeMismatch === true);

      const res = interpretFatigueComparison(base, post);
      assert.equal(res.report.conclusive, true, `${label}: debe ser concluyente`);
      assert.ok(res.report.flags.includes('SOURCE_TYPE_MISMATCH'));
      assert.ok(res.report.confidence === 'MEDIA' || res.report.confidence === 'BAJA', `${label}: confianza degradada`);
      assert.ok(res.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
      assert.ok(res.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);
      assert.ok(res.tooltip.includes('SOURCE_TYPE_MISMATCH'));
    }
  });

  it('7.2 Archivo -> Archivo (misma Fs sin alertas vs distinta Fs 44.1 vs 48 kHz -> SAMPLE_RATE_MISMATCH)', () => {
    // Misma fuente y misma Fs -> sin SOURCE_TYPE_MISMATCH ni SAMPLE_RATE_MISMATCH, confianza ALTA
    const sameFilePost = makeHealthySnapshotWithProvenance({
      sourceType: SOURCE_TYPES.FILE,
      fileName: 'post_48k.wav',
      originalFormat: AUDIO_FORMATS.WAV_PCM,
      codec: 'pcm_s16le',
      bitDepth: 16,
      isLossy: false,
      originalSampleRate: 48000
    });
    const rSame = computeVocalFatigueIAF(snapFileWav48, sameFilePost);
    assert.equal(rSame.conclusive, true);
    assert.equal(rSame.confidence, 'ALTA');
    assert.ok(!rSame.flags.includes('SOURCE_TYPE_MISMATCH'));
    assert.ok(!rSame.flags.includes('SAMPLE_RATE_MISMATCH'));

    // Distinta Fs (44.1 vs 48 kHz) -> SAMPLE_RATE_MISMATCH advertida, concluyente
    const rDiffFs = interpretFatigueComparison(snapFileWav44, snapFileWav48);
    assert.equal(rDiffFs.report.conclusive, true);
    assert.ok(rDiffFs.report.flags.includes('SAMPLE_RATE_MISMATCH'));
    assert.ok(!rDiffFs.report.flags.includes('SOURCE_TYPE_MISMATCH'));
    assert.equal(rDiffFs.report.qualityGate.compatibility.provenance.sampleRateMismatch, true);
    assert.equal(rDiffFs.report.confidence, 'MEDIA');
    assert.ok(rDiffFs.tooltip.includes('SAMPLE_RATE_MISMATCH'));
  });

  it('7.3 BD -> BD y Micrófono -> Micrófono (mismo dispositivo vs cambio de dispositivo)', () => {
    // BD -> BD homogéneo
    const snapDbPost = makeHealthySnapshotWithProvenance({
      sourceType: SOURCE_TYPES.DATABASE,
      recordId: 'db-rec-02',
      subjectId: 'SUJ-10',
      originalFormat: AUDIO_FORMATS.WAV_PCM,
      codec: 'pcm_s16le',
      bitDepth: 16,
      isLossy: false,
      originalSampleRate: 48000
    });
    const rDb = computeVocalFatigueIAF(snapDbWav48, snapDbPost);
    assert.equal(rDb.conclusive, true);
    assert.equal(rDb.confidence, 'ALTA');
    assert.ok(!rDb.flags.includes('SOURCE_TYPE_MISMATCH'));

    // Micrófono -> Micrófono mismo dispositivo
    const snapMicPostSame = makeHealthySnapshotWithProvenance({
      sourceType: SOURCE_TYPES.MICROPHONE,
      deviceLabel: 'Micrófono USB Referencia',
      originalFormat: AUDIO_FORMATS.PCM_LIVE,
      codec: 'pcm_f32_webaudio',
      bitDepth: 32,
      isLossy: false,
      originalSampleRate: 48000
    });
    const rMicSame = computeVocalFatigueIAF(snapMic48, snapMicPostSame);
    assert.equal(rMicSame.conclusive, true);
    assert.equal(rMicSame.confidence, 'ALTA');
    assert.ok(!rMicSame.flags.includes('DEVICE_CHANGED'));

    // Micrófono -> Micrófono distinto dispositivo
    const snapMicPostOther = makeHealthySnapshotWithProvenance({
      sourceType: SOURCE_TYPES.MICROPHONE,
      deviceLabel: 'Micrófono Integrado Laptop',
      originalFormat: AUDIO_FORMATS.PCM_LIVE,
      codec: 'pcm_f32_webaudio',
      bitDepth: 32,
      isLossy: false,
      originalSampleRate: 48000
    });
    const rMicDiff = computeVocalFatigueIAF(snapMic48, snapMicPostOther);
    assert.equal(rMicDiff.conclusive, true);
    assert.ok(rMicDiff.flags.includes('DEVICE_CHANGED'));
    assert.equal(rMicDiff.confidence, 'MEDIA');
  });

  it('7.4 Combinación con archivo lossy -> LOSSY_COMPRESSION_PRESENT, confianza degradada y advertencia científica en tooltip sin bloquear', () => {
    // Archivo WAV -> Archivo MP3
    const singleGate = evaluateQualityGate(snapFileMp3);
    assert.equal(singleGate.grade, 'WARN');
    assert.ok(singleGate.flags.includes('LOSSY_COMPRESSION_PRESENT'));
    assert.equal(singleGate.confidence, 'MEDIA');

    const singleInterp = interpretSingleAnalysis(snapFileMp3, true);
    assert.ok(singleInterp.tooltip.includes('LOSSY_COMPRESSION_PRESENT'));

    const resFileLossy = interpretFatigueComparison(snapFileWav48, snapFileMp3);
    assert.equal(resFileLossy.report.conclusive, true, 'Lossy NO debe bloquear comparación');
    assert.ok(resFileLossy.report.flags.includes('LOSSY_COMPRESSION_PRESENT'));
    assert.ok(
      resFileLossy.report.confidence === 'MEDIA' || resFileLossy.report.confidence === 'BAJA',
      `Confianza esperada degradada, obtenida ${resFileLossy.report.confidence}`
    );
    assert.ok(resFileLossy.tooltip.includes('LOSSY_COMPRESSION_PRESENT'));
    assert.ok(resFileLossy.tooltip.includes('2–4 kHz'), 'Tooltip debe incluir advertencia científica sobre 2–4 kHz');
    assert.ok(resFileLossy.tooltip.includes('HNR') && resFileLossy.tooltip.includes('CPPS'));
    assert.ok(resFileLossy.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
    assert.ok(resFileLossy.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);

    // BD WAV -> Archivo MP3 (lossy + sourceTypeMismatch -> confianza BAJA)
    const cmpCrossLossy = compareAcquisitionProvenance(snapDbWav48, snapFileMp3);
    assert.equal(cmpCrossLossy.lossyCompressionPresent, true);
    assert.equal(cmpCrossLossy.sourceTypeMismatch, true);
    assert.equal(cmpCrossLossy.recommendedMaxConfidence, 'BAJA');

    const resCrossLossy = interpretFatigueComparison(snapDbWav48, snapFileMp3);
    assert.equal(resCrossLossy.report.conclusive, true);
    assert.equal(resCrossLossy.report.confidence, 'BAJA');
  });
});

// ============================================================================
// SUITE 8 — AUDITORÍA ESTÁTICA DE PRODUCCIÓN
// ============================================================================
describe('Suite 8 — Auditoría estática de producción (0 datos sintéticos, 0 Math.random(), archivos intocables)', () => {
  const jsDir = resolve(ROOT_DIR, 'js');
  const jsFiles = listFilesRecursive(jsDir).filter((f) => f.endsWith('.js'));

  it('8.1 Cero Math.random() y cero importaciones de generadores sintéticos en todo js/ e index.html', () => {
    const prodFiles = [...jsFiles, resolve(ROOT_DIR, 'index.html')];
    assert.ok(jsFiles.length >= 15, `Se esperaban >= 15 archivos en js/, encontrados ${jsFiles.length}`);

    for (const filePath of prodFiles) {
      const rel = relative(ROOT_DIR, filePath);
      const src = readFileSync(filePath, 'utf8');

      assert.ok(!/\bMath\.random\s*\(/.test(src), `Uso prohibido de Math.random() en producción: ${rel}`);
      assert.ok(
        !/signalGenerators\.js|audioFixtureEncoders\.js|generateSyntheticVowel|getSyntheticF0|getSyntheticFormants/.test(src),
        `Referencia prohibida a generadores sintéticos en producción: ${rel}`
      );

      // Ningún archivo de producción excepto databaseAdapter.js (que la exporta solo para tests) debe mencionar createMockDatabaseProvider
      if (rel.replace(/\\/g, '/') !== 'js/audio/databaseAdapter.js') {
        assert.ok(
          !/createMockDatabaseProvider/.test(src),
          `createMockDatabaseProvider no puede usarse en producción (${rel})`
        );
      }
    }
  });

  it('8.2 js/main.js arranca BD en modo unconfigured (null) e index.html expone los controles ADR-007', () => {
    const mainSrc = readFileSync(resolve(ROOT_DIR, 'js/main.js'), 'utf8');
    assert.ok(
      /createDatabaseAdapter\(\s*null\s*\)/.test(mainSrc),
      'js/main.js debe inicializar createDatabaseAdapter(null) sin proveedor inventado'
    );
    assert.ok(
      /setDatabaseProvider/.test(mainSrc),
      'js/main.js debe exponer el punto de extensión setDatabaseProvider (ADR-004)'
    );

    const indexHtml = readFileSync(resolve(ROOT_DIR, 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('id="btn-import-file"'), 'Falta botón ARCHIVO en index.html');
    assert.ok(indexHtml.includes('id="btn-open-db"'), 'Falta botón BD en index.html');
    assert.ok(indexHtml.includes('id="db-drawer"'), 'Falta drawer #db-drawer en index.html');
    assert.ok(indexHtml.includes('id="source-context-bar"'), 'Falta barra contextual de procedencia en index.html');
  });

  it('8.3 index_original_backup.html, AUDITORIA_TECNICA.md y algoritmos DSP v1.4 permanecen intactos', () => {
    const backupPath = resolve(ROOT_DIR, 'index_original_backup.html');
    const auditPath = resolve(ROOT_DIR, 'AUDITORIA_TECNICA.md');
    assert.equal(existsSync(backupPath), true, 'index_original_backup.html debe existir');
    assert.equal(existsSync(auditPath), true, 'AUDITORIA_TECNICA.md debe existir');

    const backupContent = readFileSync(backupPath, 'utf8');
    const backupLines = backupContent.split(/\r?\n/).length;
    assert.equal(backupLines, 1601, `index_original_backup.html alterado: ${backupLines} líneas (esperadas 1601)`);

    const auditContent = readFileSync(auditPath, 'utf8');
    assert.ok(auditContent.includes('# AUDITORÍA TÉCNICA — SISTEMA COGNITIVO DE ANÁLISIS ACÚSTICO DE LA VOZ'));
    assert.ok(auditContent.split(/\r?\n/).length >= 330, 'AUDITORIA_TECNICA.md parece truncado');

    // Verificar existencia e independencia de los módulos DSP validados v1.4
    const protectedV14 = [
      { path: 'js/dsp/fft.js', exports: ['createFFTPlan', 'fft', 'ifft', 'designKaiserFIR'] },
      { path: 'js/dsp/pitch.js', exports: ['createPitchEstimator', 'estimatePitchYIN', 'extractHarmonics'] },
      { path: 'js/dsp/formants.js', exports: ['createDecimator', 'analyzeFormantsLPC', 'classifyVowel'] },
      { path: 'js/dsp/perturbation.js', exports: ['applyZeroPhaseHighPass55', 'selectAnalysisSegment', 'analyzePerturbationSegment'] },
      { path: 'js/dsp/cpps.js', exports: ['evaluateStage2KaiserKernel', 'resampleTo10kHzKaiser', 'computeCPPS'] },
      { path: 'js/audio/micCapture.js', exports: ['createMicCapture'] },
      { path: 'js/audio/pcmWorklet.js', exports: ['registerProcessor'] }
    ];

    for (const mod of protectedV14) {
      const full = resolve(ROOT_DIR, mod.path);
      assert.equal(existsSync(full), true, `Falta módulo v1.4: ${mod.path}`);
      const src = readFileSync(full, 'utf8');
      for (const sym of mod.exports) {
        assert.ok(src.includes(sym), `Módulo v1.4 ${mod.path} perdió símbolo esperado: ${sym}`);
      }
      assert.ok(
        !/audioDecoder|audioImporter|audioNormalizer|databaseAdapter/.test(src),
        `Módulo v1.4 ${mod.path} no debe acoplarse a módulos de adquisición universal`
      );
    }
  });
});

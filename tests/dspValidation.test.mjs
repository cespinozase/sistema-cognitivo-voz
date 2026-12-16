/**
 * Suite de validación automatizada del motor DSP, buffer de audio y motor cognitivo IAF.
 * Plan Maestro v1.4 — Sección 4.7 — Agente 7 (Control de Calidad).
 *
 * Ejecución: `node --test tests/dspValidation.test.mjs`
 * Cero dependencias externas, 100 % determinista.
 *
 * Cobertura completa (Fase 2A + Fase 2B):
 *   1. Generadores deterministas (`signalGenerators.js`)
 *   2. Núcleo FFT/IFFT, ventanas y diseño Kaiser (`js/dsp/fft.js`)
 *   3. Estimación de F0 (YIN), VAD/VUV y armónicos H1–H7 (`js/dsp/pitch.js`)
 *   4. Decimador FIR Kaiser Etapa 1 (7 tasas estándar + 8 kHz) y Formantes LPC (`js/dsp/formants.js`)
 *   5. Buffer maestro PCM crudo, HPF 55 Hz, clipping pre-HPF y 2400 cubetas (`js/audio/audioBuffer.js`)
 *   6. Motor cognitivo IAF e intérprete (`js/cognitive/fatigueRules.js`, `js/cognitive/interpreter.js`)
 *   7. Filtros FIR Kaiser CPPS en múltiples fases fraccionales μ ∈ [0, 1) y cascada completa (`js/dsp/cpps.js`)
 *   8. Métricas vocales T1, T2, T3a, T3b, T3c (`js/dsp/perturbation.js`, `js/dsp/cpps.js`)
 *   9. Casos límite E1–E7, selector jerárquico `selectAnalysisSegment` y determinismo absoluto
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import {
  AUDIO_CONFIG,
  SPECTRAL_CONFIG,
  CPPS_CONFIG,
  VALIDITY_THRESHOLDS,
  UI_CONFIG,
  IAF_CONFIG,
  getFFTConfigForSampleRate,
  getDecimationFactor,
  getKaiserStage1Spec,
  getCPPSStage2Spec,
  dbToU8,
  u8ToDb
} from '../js/config/constants.js';

import {
  createFFTPlan,
  fft,
  ifft,
  createWindow,
  computeSpectrumDb,
  parabolicPeak,
  sinc,
  besselI0,
  designKaiserFIR
} from '../js/dsp/fft.js';

import {
  createPitchEstimator,
  estimatePitchYIN,
  extractHarmonics,
  createPitchTracker
} from '../js/dsp/pitch.js';

import {
  createDecimator,
  computeLPC,
  findLPCRoots,
  analyzeFormantsLPC,
  createFormantSmoother,
  classifyVowel
} from '../js/dsp/formants.js';

import {
  applyZeroPhaseHighPass55,
  selectAnalysisSegment,
  segmentGlottalCycles,
  computeJitterAndShimmer,
  computeHNRBoersma,
  analyzePerturbationSegment
} from '../js/dsp/perturbation.js';

import {
  evaluateStage2KaiserKernel,
  resampleTo10kHzKaiser,
  computeCPPS
} from '../js/dsp/cpps.js';

import {
  VoiceAudioBuffer,
  createVoiceAudioBuffer
} from '../js/audio/audioBuffer.js';

import {
  evaluateQualityGate,
  evaluatePairCompatibility,
  computeVocalFatigueIAF
} from '../js/cognitive/fatigueRules.js';

import {
  interpretSingleAnalysis,
  interpretFatigueComparison,
  interpretSystemEvent
} from '../js/cognitive/interpreter.js';

import {
  VOWEL_PRESETS,
  createSeededRng,
  generateSine,
  generateSilence,
  generateWhiteNoise,
  generateClippedSine,
  generateSyntheticVowel,
  generateJitterSignal,
  generateShimmerSignal,
  mixWithAWGN,
  computeFilterDTFT
} from './signalGenerators.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT_DIR = resolve(__dirname, '..');

const MULTI_FS = [44100, 48000, 96000];

function assertAllFinite(arr, label = 'array') {
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}[${i}] debe ser finito, recibido ${arr[i]}`);
  }
}

function computeRms(signal) {
  let sumSq = 0;
  for (let i = 0; i < signal.length; i++) {
    sumSq += signal[i] * signal[i];
  }
  return Math.sqrt(sumSq / Math.max(1, signal.length));
}

function makeHealthySnapshot(overrides = {}) {
  const base = {
    sampleRate: 48000,
    deviceLabel: 'Micrófono Referencia USB',
    segment: {
      recordedDuration: 3.2,
      startSec: 0.6,
      endSec: 1.8,
      durationSec: 1.2,
      voicedDurationSec: 1.2,
      voicedRatio: 0.98,
      validCycles: 140,
      rejectedPairRatio: 0.01,
      selectionMode: 'cursor',
      isConnectedSpeech: false
    },
    f0: {
      meanHz: 140.0,
      medianHz: 140.0,
      sdHz: 1.2,
      sdSemitones: 0.15,
      cvRobust: 0.012
    },
    perturbation: {
      jitterLocalPct: 0.35,
      shimmerLocalPct: 1.80,
      hnrDb: 24.0,
      cppsDb: 16.5,
      validCycles: 140,
      rejectedPairRatio: 0.01
    },
    formants: {
      f1: 750,
      f2: 1200,
      f3: 2600,
      f1SdHz: 12,
      f2SdHz: 18,
      estimatedVowel: 'a',
      schwaDistNorm: Math.hypot((750 - 500) / 100, (1200 - 1500) / 300)
    },
    spectral: {
      h1MinusH2Db: 2.0,
      highEnergyRatioDb: -16.0,
      spectralSlopeDbOct: -10.5
    },
    quality: {
      rmsDb: -18.0,
      noiseFloorDb: -52.0,
      snrDb: 34.0,
      clippingRatio: 0.0,
      maxConsecutiveClips: 0,
      browserDspDisabled: true,
      dspBypassVerified: true,
      grade: 'OK',
      flags: []
    }
  };

  return {
    ...base,
    ...overrides,
    segment: { ...base.segment, ...(overrides.segment || {}) },
    f0: { ...base.f0, ...(overrides.f0 || {}) },
    perturbation: { ...base.perturbation, ...(overrides.perturbation || {}) },
    formants: { ...base.formants, ...(overrides.formants || {}) },
    spectral: { ...base.spectral, ...(overrides.spectral || {}) },
    quality: { ...base.quality, ...(overrides.quality || {}) }
  };
}

// ============================================================================
// 1. GENERADORES DETERMINISTAS (tests/signalGenerators.js)
// ============================================================================
describe('1. signalGenerators.js — Determinismo y calibración exacta', () => {
  it('createSeededRng (Mulberry32) es 100 % reproducible para la misma semilla', () => {
    const a = createSeededRng(2026);
    const b = createSeededRng(2026);
    const c = createSeededRng(2027);
    const seqA = Array.from({ length: 16 }, () => a());
    const seqB = Array.from({ length: 16 }, () => b());
    const seqC = Array.from({ length: 16 }, () => c());
    assert.deepStrictEqual(seqA, seqB);
    assert.notDeepStrictEqual(seqA, seqC);
    for (const v of seqA) {
      assert.ok(v >= 0 && v < 1, `Valor fuera de [0,1): ${v}`);
    }
  });

  it('generateWhiteNoise y mixWithAWGN calibran potencia RMS y SNR con exactitud', () => {
    const noise = generateWhiteNoise(48000, 1.0, -12.0, 42);
    const noiseRmsDb = 20 * Math.log10(computeRms(noise));
    assert.ok(Math.abs(noiseRmsDb - -12.0) < 0.02, `RMS ruido esperado -12 dBFS, obtenido ${noiseRmsDb}`);

    const clean = generateSine(200, 48000, 1.0, 0.5);
    const mixed = mixWithAWGN(clean, 15.0, 123);
    const diff = new Float32Array(clean.length);
    for (let i = 0; i < clean.length; i++) diff[i] = mixed[i] - clean[i];

    const sigP = computeRms(clean) ** 2;
    const noiP = computeRms(diff) ** 2;
    const measuredSnr = 10 * Math.log10(sigP / noiP);
    assert.ok(Math.abs(measuredSnr - 15.0) < 0.05, `SNR esperado 15 dB, medido ${measuredSnr}`);
  });

  it('generateJitterSignal y generateShimmerSignal generan señales deterministas y exactamente calibradas (ortogonales)', () => {
    const fs = 48000;
    const f0 = 150;
    const j1 = generateJitterSignal({ f0Hz: f0, jitterPct: 2.0, sampleRate: fs, durationSec: 0.6 });
    const j2 = generateJitterSignal({ f0Hz: f0, jitterPct: 2.0, sampleRate: fs, durationSec: 0.6 });
    assert.deepStrictEqual(j1, j2);
    assertAllFinite(j1, 'jitterSignal');

    // Medir periodos reales entre picos positivos máximos de cada ciclo (refinamiento parabólico)
    const minDist = Math.floor((fs / f0) * 0.7);
    const jPeaks = [];
    for (let i = 1; i < j1.length - 1; i++) {
      if (j1[i] > 0.35 && j1[i] >= j1[i - 1] && j1[i] >= j1[i + 1]) {
        if (jPeaks.length === 0 || i - jPeaks[jPeaks.length - 1].idx >= minDist) {
          const { delta, value } = parabolicPeak(j1, i);
          jPeaks.push({ idx: i, pos: i + delta, amp: value });
        }
      }
    }
    assert.ok(jPeaks.length >= 40);
    let sumT = 0;
    let sumDiffT = 0;
    const periods = [];
    for (let i = 1; i < jPeaks.length; i++) periods.push(jPeaks[i].pos - jPeaks[i - 1].pos);
    for (let i = 0; i < periods.length; i++) sumT += periods[i];
    for (let i = 1; i < periods.length; i++) sumDiffT += Math.abs(periods[i] - periods[i - 1]);
    const measuredJitter = ((sumDiffT / (periods.length - 1)) / (sumT / periods.length)) * 100;
    assert.ok(
      Math.abs(measuredJitter - 2.0) < 0.05,
      `generateJitterSignal: esperado 2.0 %, medido ${measuredJitter.toFixed(4)} %`
    );

    const s1 = generateShimmerSignal({ f0Hz: f0, shimmerPct: 6.0, sampleRate: fs, durationSec: 0.6 });
    const s2 = generateShimmerSignal({ f0Hz: f0, shimmerPct: 6.0, sampleRate: fs, durationSec: 0.6 });
    assert.deepStrictEqual(s1, s2);
    assertAllFinite(s1, 'shimmerSignal');

    const cycleLen = Math.round(fs / f0);
    const numCycles = Math.floor(s1.length / cycleLen);
    const ppAmps = [];
    for (let c = 0; c < numCycles; c++) {
      const start = c * cycleLen;
      let mn = Infinity;
      let mx = -Infinity;
      for (let i = start; i < start + cycleLen; i++) {
        if (s1[i] < mn) mn = s1[i];
        if (s1[i] > mx) mx = s1[i];
      }
      ppAmps.push(mx - mn);
    }
    let sumA = 0;
    let sumDiffA = 0;
    for (let i = 0; i < ppAmps.length; i++) sumA += ppAmps[i];
    for (let i = 1; i < ppAmps.length; i++) sumDiffA += Math.abs(ppAmps[i] - ppAmps[i - 1]);
    const measuredShimmer = ((sumDiffA / (ppAmps.length - 1)) / (sumA / ppAmps.length)) * 100;
    assert.ok(
      Math.abs(measuredShimmer - 6.0) < 0.05,
      `generateShimmerSignal: esperado 6.0 %, medido ${measuredShimmer.toFixed(4)} %`
    );
  });
});

// ============================================================================
// 2. NÚCLEO FFT / IFFT / VENTANAS / CALIBRACIÓN dBFS (js/dsp/fft.js)
// ============================================================================
describe('2. fft.js — Radix-2 FFT/IFFT, ventana Hann y calibración exacta dBFS', () => {
  it('ida y vuelta fft() -> ifft() reconstruye señales complejas y cumple Parseval en N=512..8192', () => {
    const rng = createSeededRng(777);
    for (const N of [512, 2048, 4096, 8192]) {
      const plan = createFFTPlan(N);
      const origRe = new Float64Array(N);
      const origIm = new Float64Array(N);
      const re = new Float64Array(N);
      const im = new Float64Array(N);

      let timeEnergy = 0;
      for (let i = 0; i < N; i++) {
        origRe[i] = rng() * 2 - 1;
        origIm[i] = rng() * 2 - 1;
        re[i] = origRe[i];
        im[i] = origIm[i];
        timeEnergy += origRe[i] * origRe[i] + origIm[i] * origIm[i];
      }

      fft(plan, re, im);

      let freqEnergy = 0;
      for (let k = 0; k < N; k++) {
        freqEnergy += re[k] * re[k] + im[k] * im[k];
      }
      freqEnergy /= N;
      assert.ok(
        Math.abs(timeEnergy - freqEnergy) / timeEnergy < 1e-11,
        `Parseval falló en N=${N}: time=${timeEnergy}, freq=${freqEnergy}`
      );

      ifft(plan, re, im);

      let maxErr = 0;
      for (let i = 0; i < N; i++) {
        const err = Math.hypot(re[i] - origRe[i], im[i] - origIm[i]);
        if (err > maxErr) maxErr = err;
      }
      assert.ok(maxErr < 1e-10, `Error FFT/IFFT en N=${N} excesivo: ${maxErr}`);
    }
  });

  it('createWindow("hann", N) cumple simetría periódica y ganancia coherente CG = 0.5 exacta', () => {
    for (const N of [1024, 2048, 4096, 8192]) {
      const win = createWindow('hann', N);
      assert.equal(win.length, N);
      assert.ok(Math.abs(win[0]) < 1e-7, `w[0] debe ser 0`);
      assert.ok(Math.abs(win[N / 2] - 1.0) < 1e-6, `w[N/2] debe ser 1.0`);

      let sum = 0;
      for (let i = 0; i < N; i++) {
        assert.ok(win[i] >= 0 && win[i] <= 1.000001);
        sum += win[i];
        if (i > 0) {
          assert.ok(Math.abs(win[i] - win[N - i]) < 1e-6, `Asimetría periódica en i=${i}`);
        }
      }
      const cg = sum / N;
      assert.ok(Math.abs(cg - 0.5) < 1e-6, `CG Hann esperada 0.5, obtenida ${cg}`);
    }

    const ham = createWindow('hamming', 512);
    assert.equal(ham.length, 512);
    assert.ok(Math.abs(ham[0] - 0.08) < 1e-5);
    assert.ok(Math.abs(ham[0] - ham[511]) < 1e-6);

    assert.throws(() => createFFTPlan(1000), RangeError);
    assert.throws(() => createWindow('blackman', 512), RangeError);
  });

  it('computeSpectrumDb calibra exactamente 0.0 dBFS (pico 1.0) y -6.0 ± 0.3 dBFS (pico 0.50119)', () => {
    for (const fs of MULTI_FS) {
      const cfg = getFFTConfigForSampleRate(fs);
      const plan = createFFTPlan(cfg.fftSize);
      const win = createWindow('hann', cfg.fftSize);
      const outDb = new Float32Array((cfg.fftSize >> 1) + 1);

      // 1. Seno exacto en centro de bin a 0 dBFS (amplitud pico = 1.0)
      const exactBin = Math.round(440 / cfg.freqStep);
      const binFreq = exactBin * cfg.freqStep;
      const sig0 = generateSine(binFreq, fs, (cfg.fftSize + 256) / fs, 1.0);
      computeSpectrumDb(sig0, 0, plan, win, outDb);
      assertAllFinite(outDb, `spectrum0dB@${fs}`);
      assert.ok(
        Math.abs(outDb[exactBin] - 0.0) < 0.02,
        `Calibración 0 dBFS@${fs} Hz: esperado 0.0, obtenido ${outDb[exactBin]}`
      );

      // 2. Seno 440 Hz (off-bin) a -6.0 dBFS (amplitud pico = 0.50119)
      const sig6 = generateSine(440, fs, (cfg.fftSize + 256) / fs, 0.50119);
      computeSpectrumDb(sig6, 0, plan, win, outDb);
      const approxBin = Math.round(440 / cfg.freqStep);
      let peakBin = approxBin;
      for (let b = approxBin - 2; b <= approxBin + 2; b++) {
        if (outDb[b] > outDb[peakBin]) peakBin = b;
      }
      // Con QIFFT / compensación Hann vía extractHarmonics debe caer en -6.0 ± 0.3 dBFS
      const h = extractHarmonics(outDb, fs, cfg.fftSize, 440, true, 1);
      assert.ok(
        Math.abs(h.harmonics[0].db - -6.0) <= 0.3,
        `Nivel -6 dBFS@${fs} Hz fuera de tolerancia: ${h.harmonics[0].db}`
      );
      // Y el pico binario directo sin compensación nunca supera 0 dBFS ni cae debajo de -7.8 dBFS
      assert.ok(outDb[peakBin] <= -5.9 && outDb[peakBin] >= -7.8);

      // 3. Cuantización dBFS [-80, 0] <-> Uint8 [0, 255]
      assert.equal(dbToU8(0), 255);
      assert.equal(dbToU8(-80), 0);
      assert.ok(Math.abs(u8ToDb(dbToU8(-6.0)) - -6.0) < 0.2);
    }
  });

  it('parabolicPeak, sinc, besselI0 y designKaiserFIR cumplen propiedades matemáticas exactas', () => {
    const arr = new Float64Array([-10, -2, -1.25, -4, -12]); // y(x) = -2.375*(x-1.8)^2 + peak aprox
    const p = parabolicPeak(arr, 2);
    assert.ok(p.delta >= -0.5 && p.delta <= 0.5);
    assert.ok(p.value >= arr[2]);

    assert.equal(sinc(0), 1.0);
    assert.ok(Math.abs(sinc(1)) < 1e-12);
    assert.ok(Math.abs(besselI0(0) - 1.0) < 1e-12);
    assert.ok(besselI0(5.65) > 40 && Number.isFinite(besselI0(5.65)));

    const h = designKaiserFIR(89, 5000, 48000, 5.65);
    assert.equal(h.length, 89);
    let dc = 0;
    for (let i = 0; i < h.length; i++) {
      dc += h[i];
      assert.ok(Math.abs(h[i] - h[h.length - 1 - i]) < 1e-12, `FIR asimétrico en ${i}`);
    }
    assert.ok(Math.abs(dc - 1.0) < 1e-12, `Ganancia DC debe ser 1.0, obtenida ${dc}`);
  });
});

// ============================================================================
// 3. ESTIMACIÓN DE F0 (YIN), V/UV Y ARMÓNICOS H1–H7 (js/dsp/pitch.js)
// ============================================================================
describe('3. pitch.js — T1, T2, E1, E2, E4, E5 y rastreador de pitch', () => {
  it('T1: tonos puros 200 Hz y 440 Hz (-6.0 dBFS) en 44.1 / 48 / 96 kHz -> F0 ± 0.5 Hz y H1 -6.0 ± 0.3 dBFS', () => {
    for (const fs of MULTI_FS) {
      const cfg = getFFTConfigForSampleRate(fs);
      const plan = createFFTPlan(cfg.fftSize);
      const win = createWindow('hann', cfg.fftSize);
      const magDb = new Float32Array((cfg.fftSize >> 1) + 1);
      const estimator = createPitchEstimator(fs);

      for (const freq of [200, 440]) {
        const sig = generateSine(freq, fs, 0.5, 0.50119);
        const start = Math.floor(0.1 * fs);
        const frame = sig.subarray(start, start + cfg.fftSize);

        const res = estimator.estimate(frame, { noiseFloorDb: -90 });
        assert.equal(res.voiced, true, `T1 ${freq}Hz@${fs}: debe ser voiced`);
        assert.ok(res.f0 !== null && Math.abs(res.f0 - freq) <= 0.5,
          `T1 ${freq}Hz@${fs}: F0=${res.f0} fuera de ±0.5 Hz`);
        assert.ok(res.clarity > 0.95, `T1 ${freq}Hz@${fs}: clarity=${res.clarity}`);

        computeSpectrumDb(frame, 0, plan, win, magDb);
        const harm = extractHarmonics(magDb, fs, cfg.fftSize, res.f0, res.voiced, 7);
        const h1 = harm.harmonics[0];
        assert.equal(h1.valid, true);
        assert.equal(h1.inPlotRange, true);
        assert.equal(h1.outOfBand, false);
        assert.ok(Math.abs(h1.freq - freq) <= 0.6,
          `T1 H1 freq ${freq}Hz@${fs}: obtenida ${h1.freq}`);
        assert.ok(Math.abs(h1.db - -6.0) <= 0.3,
          `T1 H1 dB ${freq}Hz@${fs}: esperado -6.0 ± 0.3 dBFS, obtenido ${h1.db}`);
      }
    }
  });

  it('T2: vocales sintéticas /a, i, u/ (F0 = 120 Hz) en 44.1 / 48 / 96 kHz -> F0 ± 0.5 Hz y H1–H7 ± 1.5 Hz', () => {
    const f0Target = 120;
    for (const fs of MULTI_FS) {
      const cfg = getFFTConfigForSampleRate(fs);
      const plan = createFFTPlan(cfg.fftSize);
      const win = createWindow('hann', cfg.fftSize);
      const magDb = new Float32Array((cfg.fftSize >> 1) + 1);
      const estimator = createPitchEstimator(fs);

      for (const vowelKey of ['a', 'i', 'u']) {
        const sig = generateSyntheticVowel({
          f0Hz: f0Target,
          formants: VOWEL_PRESETS[vowelKey],
          sampleRate: fs,
          durationSec: 0.6,
          peakAmp: 0.5
        });
        const start = Math.floor(0.15 * fs);
        const frame = sig.subarray(start, start + cfg.fftSize);

        const res = estimator.estimate(frame, { noiseFloorDb: -90 });
        assert.equal(res.voiced, true, `T2 /${vowelKey}/@${fs}: debe ser voiced`);
        assert.ok(Math.abs(res.f0 - f0Target) <= 0.5,
          `T2 /${vowelKey}/@${fs}: F0=${res.f0} fuera de 120 ± 0.5 Hz`);

        computeSpectrumDb(frame, 0, plan, win, magDb);
        const { harmonics } = extractHarmonics(magDb, fs, cfg.fftSize, res.f0, true, 7);
        assert.equal(harmonics.length, 7);

        for (let i = 0; i < 7; i++) {
          const hk = harmonics[i];
          const expectedFreq = (i + 1) * f0Target;
          assert.equal(hk.valid, true, `T2 /${vowelKey}/@${fs} H${i + 1} debe ser válido`);
          assert.equal(hk.inPlotRange, true);
          assert.equal(hk.outOfBand, false);
          assert.ok(
            Math.abs(hk.freq - expectedFreq) <= 1.5,
            `T2 /${vowelKey}/@${fs} H${i + 1}: esperado ${expectedFreq} ± 1.5 Hz, obtenido ${hk.freq}`
          );
          assert.ok(Number.isFinite(hk.db));
        }
      }
    }
  });

  it('E1: silencio digital -> voiced: false, f0: null, 0 NaN/Infinity y armónicos nulos', () => {
    const fs = 48000;
    const cfg = getFFTConfigForSampleRate(fs);
    const silence = generateSilence(fs, 0.2);
    const frame = silence.subarray(0, cfg.fftSize);

    const res = estimatePitchYIN(frame, fs, { noiseFloorDb: -90 });
    assert.equal(res.voiced, false);
    assert.equal(res.f0, null);
    assert.equal(res.clarity, 0);
    assert.ok(Number.isFinite(res.rmsDb));

    const plan = createFFTPlan(cfg.fftSize);
    const win = createWindow('hann', cfg.fftSize);
    const magDb = computeSpectrumDb(frame, 0, plan, win);
    assertAllFinite(magDb, 'silenceMagDb');

    const harm = extractHarmonics(magDb, fs, cfg.fftSize, res.f0, res.voiced, 7);
    for (const h of harm.harmonics) {
      assert.equal(h.valid, false);
      assert.equal(h.freq, null);
      assert.equal(h.db, null);
    }
  });

  it('E2: ruido blanco (-12 dBFS) -> voiced: false en >= 98 % de 100 frames deterministas', () => {
    const fs = 48000;
    const cfg = getFFTConfigForSampleRate(fs);
    const numFrames = 100;
    const neededSec = ((numFrames - 1) * cfg.hopSize + cfg.fftSize) / fs + 0.05;
    const noise = generateWhiteNoise(fs, neededSec, -12, 42);
    const estimator = createPitchEstimator(fs);

    let unvoicedCount = 0;
    for (let i = 0; i < numFrames; i++) {
      const start = i * cfg.hopSize;
      const frame = noise.subarray(start, start + cfg.fftSize);
      const res = estimator.estimate(frame, { noiseFloorDb: -60 });
      assert.ok(Number.isFinite(res.clarity) && Number.isFinite(res.rmsDb) && Number.isFinite(res.zcr));
      if (!res.voiced) {
        assert.equal(res.f0, null);
        unvoicedCount++;
      }
    }
    const unvoicedPct = (unvoicedCount / numFrames) * 100;
    assert.ok(
      unvoicedPct >= 98.0,
      `E2 ruido blanco: tasa unvoiced esperada >= 98 %, obtenida ${unvoicedPct.toFixed(1)} %`
    );
  });

  it('E4: voz muy grave (85 Hz) -> F0 = 85 ± 0.5 Hz y H1 fuera del rango visual [100, 4000] Hz', () => {
    const fs = 48000;
    const cfg = getFFTConfigForSampleRate(fs);
    const plan = createFFTPlan(cfg.fftSize);
    const win = createWindow('hann', cfg.fftSize);
    const sig = generateSyntheticVowel({
      f0Hz: 85,
      formants: VOWEL_PRESETS.a,
      sampleRate: fs,
      durationSec: 0.5,
      peakAmp: 0.5
    });
    const frame = sig.subarray(Math.floor(0.1 * fs), Math.floor(0.1 * fs) + cfg.fftSize);
    const res = estimatePitchYIN(frame, fs, { noiseFloorDb: -90 });

    assert.equal(res.voiced, true);
    assert.ok(Math.abs(res.f0 - 85) <= 0.5, `E4 85 Hz: F0=${res.f0}`);

    const magDb = computeSpectrumDb(frame, 0, plan, win);
    const { harmonics } = extractHarmonics(magDb, fs, cfg.fftSize, res.f0, true, 7);
    assert.equal(harmonics[0].valid, true);
    assert.equal(harmonics[0].inPlotRange, false, 'H1 = 85 Hz debe tener inPlotRange: false (< 100 Hz)');
    assert.equal(harmonics[0].outOfBand, false);
    assert.equal(harmonics[1].inPlotRange, true, 'H2 = 170 Hz debe estar en rango de gráfica');
  });

  it('E5: voz muy aguda (600 Hz) -> F0 = 600 ± 1.0 Hz y H7 (4200 Hz) marcado outOfBand: true', () => {
    const fs = 48000;
    const cfg = getFFTConfigForSampleRate(fs);
    const plan = createFFTPlan(cfg.fftSize);
    const win = createWindow('hann', cfg.fftSize);
    const sig = generateSyntheticVowel({
      f0Hz: 600,
      formants: VOWEL_PRESETS.a,
      sampleRate: fs,
      durationSec: 0.5,
      peakAmp: 0.5
    });
    const frame = sig.subarray(Math.floor(0.1 * fs), Math.floor(0.1 * fs) + cfg.fftSize);
    const res = estimatePitchYIN(frame, fs, { noiseFloorDb: -90 });

    assert.equal(res.voiced, true);
    assert.ok(Math.abs(res.f0 - 600) <= 1.0, `E5 600 Hz: F0=${res.f0}`);

    const magDb = computeSpectrumDb(frame, 0, plan, win);
    const { harmonics } = extractHarmonics(magDb, fs, cfg.fftSize, res.f0, true, 7);

    // H1..H6 (600..3600 Hz) dentro de banda [100, 4000] Hz
    for (let i = 0; i < 6; i++) {
      assert.equal(harmonics[i].valid, true);
      assert.equal(harmonics[i].outOfBand, false, `H${i + 1} (${(i + 1) * 600} Hz) no debe ser outOfBand`);
      assert.equal(harmonics[i].inPlotRange, true);
    }
    // H7 (4200 Hz > 4000 Hz) debe marcarse outOfBand: true
    assert.equal(harmonics[6].outOfBand, true, 'H7 (4200 Hz) debe marcarse outOfBand: true');
    assert.equal(harmonics[6].inPlotRange, false);
  });

  it('createPitchTracker suprime saltos aislados de octava (2x) y reinicia tras pausa sorda', () => {
    const tracker = createPitchTracker(48000);
    const r1 = tracker.update({ f0: 150, voiced: true, clarity: 0.96 });
    const r2 = tracker.update({ f0: 151, voiced: true, clarity: 0.96 });
    const r3 = tracker.update({ f0: 300, voiced: true, clarity: 0.92 }); // Salto aislado 2x
    assert.ok(Math.abs(r1.f0 - 150) < 1);
    assert.ok(Math.abs(r2.f0 - 150.5) < 1);
    assert.ok(Math.abs(r3.f0 - 150.5) < 2, `Salto de octava no suprimido: ${r3.f0}`);

    const u1 = tracker.update({ f0: null, voiced: false, clarity: 0.1 });
    assert.equal(u1.voiced, false);
    assert.equal(u1.f0, null);
  });
});

// ============================================================================
// 4. FORMANTES LPC Y FIR KAISER ETAPA 1 (js/dsp/formants.js)
// ============================================================================
describe('4. formants.js — FIR Kaiser Etapa 1 (7 tasas + 8 kHz) y precisión LPC en /a, i, u/', () => {
  const STAGE1_EXPECTED = [
    { fs: 16000, M: 1, fsDec: 16000, L: 0, bypass: true },
    { fs: 22050, M: 2, fsDec: 11025, L: 55, bypass: false },
    { fs: 32000, M: 2, fsDec: 16000, L: 31, bypass: false },
    { fs: 44100, M: 4, fsDec: 11025, L: 107, bypass: false },
    { fs: 48000, M: 4, fsDec: 12000, L: 89, bypass: false },
    { fs: 88200, M: 8, fsDec: 11025, L: 213, bypass: false },
    { fs: 96000, M: 8, fsDec: 12000, L: 175, bypass: false }
  ];

  it('FIR Kaiser Etapa 1 en las 7 tasas estándar: longitudes exactas (0,55,31,107,89,213,175), ≤ 0.02 dB @ 4 kHz y ≥ 60 dB @ Nyq_dec', () => {
    for (const row of STAGE1_EXPECTED) {
      const spec = getKaiserStage1Spec(row.fs);
      assert.equal(getDecimationFactor(row.fs), row.M, `M incorrecto @ ${row.fs} Hz`);
      assert.equal(spec.M, row.M);
      assert.equal(spec.fsDec, row.fsDec);
      assert.equal(spec.L, row.L, `Longitud L incorrecta @ ${row.fs} Hz: esperada ${row.L}, obtenida ${spec.L}`);
      assert.equal(spec.bypass, row.bypass);
      assert.equal(spec.unsupportedLowFs, false);
      assert.equal(spec.nonStandardSampleRate, false);

      const dec = createDecimator(row.fs);
      assert.equal(dec.L, row.L);
      assert.equal(dec.M, row.M);
      assert.equal(dec.bypass, row.bypass);

      if (!row.bypass) {
        assert.equal(dec.coeffs.length, row.L);
        assert.equal(dec.delaySamples, (row.L - 1) / 2);

        // Ganancia DC exacta = 0 dB
        const dcResp = computeFilterDTFT(dec.coeffs, 0, row.fs);
        assert.ok(Math.abs(dcResp.magDb) < 1e-3, `DC @ ${row.fs}: ${dcResp.magDb} dB`);

        // Atenuación en banda de paso @ 4 000 Hz: ≤ 0.02 dB
        const passResp = computeFilterDTFT(dec.coeffs, 4000, row.fs);
        assert.ok(
          Math.abs(passResp.magDb) <= 0.02,
          `Banda de paso 4000 Hz @ ${row.fs} Hz: esperado |H| <= 0.02 dB, obtenido ${passResp.magDb.toFixed(4)} dB`
        );

        // Atenuación en banda de rechazo @ Nyq_dec: ≥ 60 dB (magDb <= -60.0 dB)
        const nyqDec = row.fsDec / 2;
        const stopResp = computeFilterDTFT(dec.coeffs, nyqDec, row.fs);
        assert.ok(
          stopResp.magDb <= -60.0,
          `Rechazo Nyq_dec (${nyqDec} Hz) @ ${row.fs} Hz: esperado <= -60 dB, obtenido ${stopResp.magDb.toFixed(2)} dB`
        );
      }
    }
  });

  it('guarda de tasa baja 8 kHz: unsupportedLowFs = true y analyzeFormantsLPC devuelve inválido sin fallar', () => {
    const spec8k = getKaiserStage1Spec(8000);
    assert.equal(spec8k.unsupportedLowFs, true);
    assert.equal(spec8k.bypass, true);

    const dec8k = createDecimator(8000);
    assert.equal(dec8k.spec.unsupportedLowFs, true);

    const frame8k = generateSine(300, 8000, 0.08, 0.5);
    const res = analyzeFormantsLPC(frame8k, 8000);
    assert.equal(res.valid, false);
    assert.equal(res.f1, null);
    assert.equal(res.f2, null);
    assert.equal(res.f3, null);
    assert.equal(res.envelopeDb.length, SPECTRAL_CONFIG.ENVELOPE_POINTS);
    assertAllFinite(res.envelopeDb, 'env8k');
  });

  it('precisión LPC sobre vocales sintéticas /a, i, u/ (F1 ± 50, F2 ± 70, F3 ± 80 Hz) e invarianza 44.1 vs 48 vs 96 kHz', () => {
    for (const vowelKey of ['a', 'i', 'u']) {
      const preset = VOWEL_PRESETS[vowelKey];
      const [expF1, expF2, expF3] = preset.formants;
      const resultsByFs = [];

      for (const fs of MULTI_FS) {
        const cfg = getFFTConfigForSampleRate(fs);
        const sig = generateSyntheticVowel({
          f0Hz: 120,
          formants: preset,
          sampleRate: fs,
          durationSec: 0.5,
          peakAmp: 0.5
        });

        const start = Math.floor(0.15 * fs);
        const frame = sig.subarray(start, start + cfg.fftSize);
        const plan = createFFTPlan(cfg.fftSize);
        const win = createWindow('hann', cfg.fftSize);
        const magDb = computeSpectrumDb(frame, 0, plan, win);

        const res = analyzeFormantsLPC(frame, fs, { fftMagDb: magDb, fftSize: cfg.fftSize });
        assert.equal(res.valid, true, `LPC /${vowelKey}/@${fs} debe ser válido`);
        assert.equal(res.envelopeDb.length, SPECTRAL_CONFIG.ENVELOPE_POINTS);
        assertAllFinite(res.envelopeDb, `lpcEnv_${vowelKey}_${fs}`);

        assert.ok(
          res.f1 !== null && Math.abs(res.f1 - expF1) <= 50,
          `/${vowelKey}/@${fs} F1: esperado ${expF1} ± 50 Hz, obtenido ${res.f1}`
        );
        assert.ok(
          res.f2 !== null && Math.abs(res.f2 - expF2) <= 70,
          `/${vowelKey}/@${fs} F2: esperado ${expF2} ± 70 Hz, obtenido ${res.f2}`
        );
        assert.ok(
          res.f3 !== null && Math.abs(res.f3 - expF3) <= 80,
          `/${vowelKey}/@${fs} F3: esperado ${expF3} ± 80 Hz, obtenido ${res.f3}`
        );

        const cls = classifyVowel(res.f1, res.f2);
        assert.equal(cls.vowel, vowelKey, `Clasificación vocálica /${vowelKey}/@${fs}: obtuvo /${cls.vowel}/`);
        assert.ok(Number.isFinite(cls.schwaDistNorm) && cls.schwaDistNorm > 0);

        resultsByFs.push({ fs, f1: res.f1, f2: res.f2, f3: res.f3 });
      }

      // Invarianza entre 44.1, 48 y 96 kHz
      const spread = (key) => {
        const vals = resultsByFs.map((r) => r[key]);
        return Math.max(...vals) - Math.min(...vals);
      };
      assert.ok(
        spread('f1') <= 35,
        `Invarianza F1 /${vowelKey}/ entre 44.1/48/96 kHz excesiva: ${spread('f1').toFixed(1)} Hz`
      );
      assert.ok(
        spread('f2') <= 45,
        `Invarianza F2 /${vowelKey}/ entre 44.1/48/96 kHz excesiva: ${spread('f2').toFixed(1)} Hz`
      );
      assert.ok(
        spread('f3') <= 60,
        `Invarianza F3 /${vowelKey}/ entre 44.1/48/96 kHz excesiva: ${spread('f3').toFixed(1)} Hz`
      );
    }
  });

  it('computeLPC, findLPCRoots y createFormantSmoother funcionan de forma estable y determinista', () => {
    const sig = generateSyntheticVowel({ f0Hz: 120, formants: VOWEL_PRESETS.a, sampleRate: 16000, durationSec: 0.1 });
    const lpc = computeLPC(sig.subarray(400, 1000), 16);
    assert.equal(lpc.a.length, 17);
    assert.equal(lpc.a[0], 1.0);
    assert.ok(lpc.gain > 0);

    const roots = findLPCRoots(lpc.a);
    assert.equal(roots.length, 16);
    for (const rt of roots) {
      assert.ok(Number.isFinite(rt.re) && Number.isFinite(rt.im));
      assert.ok(rt.r < 1.01, `Polo LPC inestable: r=${rt.r}`);
    }

    const smoother = createFormantSmoother();
    const s1 = smoother.update({ f1: 740, f2: 1210, f3: 2590, valid: true });
    const s2 = smoother.update({ f1: 760, f2: 1190, f3: 2610, valid: true });
    assert.equal(s1.valid, true);
    assert.equal(s2.valid, true);
    assert.ok(s2.f1 > 740 && s2.f1 < 760);

    const inv = smoother.update({ f1: null, f2: null, f3: null, valid: false });
    assert.equal(inv.valid, false);
    assert.equal(inv.f1, null);
  });
});

// ============================================================================
// 5. BUFFER MAESTRO DE AUDIO (js/audio/audioBuffer.js)
// ============================================================================
describe('5. audioBuffer.js — PCM crudo intacto, remoción DC +0.25, clipping pre-HPF y 2400 cubetas', () => {
  it('almacena PCM crudo intacto y remueve offset DC +0.25 en filteredChunk', () => {
    const fs = 48000;
    const dur = 0.6;
    const rawInput = generateSine(200, fs, dur, 0.4, 0.25); // Seno 200 Hz + DC +0.25
    const buf = createVoiceAudioBuffer(fs, AUDIO_CONFIG.DURATION_SEC);
    const blockSize = AUDIO_CONFIG.WORKLET_BLOCK_SIZE; // 512

    const filteredOut = new Float32Array(rawInput.length);
    let offset = 0;
    let lastMeta = null;

    while (offset < rawInput.length) {
      const chunk = rawInput.subarray(offset, Math.min(rawInput.length, offset + blockSize));
      const meta = buf.appendBlock(chunk);
      filteredOut.set(meta.filteredChunk, offset);
      offset += meta.sampleCount;
      lastMeta = meta;
    }

    assert.equal(buf.recordedSamples, rawInput.length);
    assert.ok(Math.abs(buf.recordedDuration - dur) < 1e-6);

    // 1. PCM crudo intacto en getRawSlice (conserva exactamente el DC +0.25)
    const slice = buf.getRawSlice(0, dur);
    assert.equal(slice.samples.length, rawInput.length);
    let maxRawDiff = 0;
    let rawMean = 0;
    for (let i = 0; i < rawInput.length; i++) {
      const d = Math.abs(slice.samples[i] - rawInput[i]);
      if (d > maxRawDiff) maxRawDiff = d;
      rawMean += slice.samples[i];
    }
    rawMean /= rawInput.length;
    assert.equal(maxRawDiff, 0, 'rawPcm debe ser bit-a-bit idéntico a la entrada');
    assert.ok(Math.abs(rawMean - 0.25) < 0.005, `Media PCM crudo esperada ~+0.25, obtenida ${rawMean}`);

    // 2. Remoción de DC +0.25 en filteredChunk tras asentamiento del HPF 55 Hz (últimos 0.25 s)
    const steadyStart = Math.floor(0.35 * fs);
    let filtMean = 0;
    let filtSumSq = 0;
    const steadyLen = filteredOut.length - steadyStart;
    for (let i = steadyStart; i < filteredOut.length; i++) {
      filtMean += filteredOut[i];
      filtSumSq += filteredOut[i] * filteredOut[i];
    }
    filtMean /= steadyLen;
    const filtRms = Math.sqrt(filtSumSq / steadyLen);
    const expectedSineRms = 0.4 / Math.SQRT2; // ~0.2828

    assert.ok(Math.abs(filtMean) < 0.005, `HPF debe remover DC +0.25; media residual = ${filtMean}`);
    assert.ok(
      Math.abs(filtRms - expectedSineRms) < 0.015,
      `HPF debe preservar 200 Hz: RMS esperado ~${expectedSineRms.toFixed(4)}, obtenido ${filtRms.toFixed(4)}`
    );
    assert.ok(Number.isFinite(lastMeta.rmsDbfs) && Number.isFinite(lastMeta.noiseFloorDbfs));
  });

  it('detecta clipping PRE-HPF y ráfagas sostenidas (>= 3 y >= 10 consecutivas)', () => {
    const fs = 48000;
    const buf = new VoiceAudioBuffer(fs, AUDIO_CONFIG.DURATION_SEC);

    // Señal que solo satura PRE-HPF debido a offset DC (+0.75 + 0.30*sin -> pico crudo +1.05, post-HPF solo ±0.30)
    const preHpfClipSig = generateSine(200, fs, 0.25, 0.30, 0.75);
    let sawClipping = false;
    for (let off = 0; off < preHpfClipSig.length; off += 512) {
      const m = buf.appendBlock(preHpfClipSig.subarray(off, Math.min(preHpfClipSig.length, off + 512)));
      if (m.isClipping) sawClipping = true;
    }

    assert.equal(sawClipping, true, 'Debe detectar clipping sobre PCM crudo antes del HPF');
    assert.ok(buf.totalClippedSamples > 0);
    assert.equal(buf.sustainedClip, true, 'Debe marcar sustainedClip (>= 3 muestras consecutivas)');
    assert.ok(buf.maxConsecutiveClips >= 10, `Esperado >= 10 consecutivas, obtenido ${buf.maxConsecutiveClips}`);

    const slice = buf.getSlice(0, 0.25);
    assert.equal(slice.clippedSamples, buf.totalClippedSamples);
    assert.ok(slice.maxConsecutiveClips >= 10);

    // Verificación adicional con generateClippedSine (+6 dB overdrive)
    const buf2 = createVoiceAudioBuffer(fs, AUDIO_CONFIG.DURATION_SEC);
    const clipped = generateClippedSine(200, fs, 0.2, 6);
    buf2.appendBlock(clipped);
    assert.ok(buf2.totalClippedSamples / clipped.length > 0.4);
    assert.equal(buf2.sustainedClip, true);
    assert.ok(buf2.maxConsecutiveClips >= 10);
  });

  it('getWaveformColumns(2400) proyecta exactamente 2400 cubetas con min/max/clipping y reset() limpia todo', () => {
    const fs = 48000;
    const buf = createVoiceAudioBuffer(fs, 12.0);
    // Grabar 3.0 s exactos (25 % de 12.0 s -> ~600 columnas llenas de 2400)
    const sig = generateClippedSine(250, fs, 3.0, 6);
    for (let off = 0; off < sig.length; off += 512) {
      buf.appendBlock(sig.subarray(off, Math.min(sig.length, off + 512)));
    }

    const wf = buf.getWaveformColumns(2400);
    assert.equal(wf.mins.length, 2400);
    assert.equal(wf.maxs.length, 2400);
    assert.equal(wf.clips.length, 2400);
    assert.equal(wf.filledCols, 600);

    let clippedCols = 0;
    for (let c = 0; c < wf.filledCols; c++) {
      assert.ok(wf.mins[c] <= wf.maxs[c], `Columna ${c}: min (${wf.mins[c]}) > max (${wf.maxs[c]})`);
      if (wf.clips[c] === 1) clippedCols++;
    }
    assert.ok(clippedCols > 500, `Esperadas >500 columnas con clipping, obtenidas ${clippedCols}`);

    // Las columnas no grabadas permanecen en cero
    for (let c = wf.filledCols; c < 2400; c++) {
      assert.equal(wf.mins[c], 0);
      assert.equal(wf.maxs[c], 0);
      assert.equal(wf.clips[c], 0);
    }

    buf.reset();
    assert.equal(buf.recordedSamples, 0);
    assert.equal(buf.totalClippedSamples, 0);
    assert.equal(buf.sustainedClip, false);
    const wfEmpty = buf.getWaveformColumns(2400);
    assert.equal(wfEmpty.filledCols, 0);
  });
});

// ============================================================================
// 6. MOTOR COGNITIVO IAF E INTÉRPRETE (fatigueRules.js + interpreter.js)
// ============================================================================
describe('6. fatigueRules.js & interpreter.js — Determinismo IAF, escenarios, longitudes y ausencia de VFI', () => {
  it('determinismo 100 %: computeVocalFatigueIAF y interpretFatigueComparison son idénticos entre ejecuciones', () => {
    const basal = makeHealthySnapshot();
    const post = makeHealthySnapshot({
      perturbation: { cppsDb: 14.5, hnrDb: 21.0, jitterLocalPct: 0.65, shimmerLocalPct: 3.1 },
      spectral: { h1MinusH2Db: 4.5, highEnergyRatioDb: -19.0 }
    });

    const r1 = computeVocalFatigueIAF(basal, post);
    const r2 = computeVocalFatigueIAF(structuredClone(basal), structuredClone(post));
    assert.deepStrictEqual(r1, r2);

    const i1 = interpretFatigueComparison(basal, post);
    const i2 = interpretFatigueComparison(structuredClone(basal), structuredClone(post));
    assert.deepStrictEqual(i1, i2);
  });

  it('escenario SANO (SIN_SIGNOS): cambios dentro de zona muerta -> IAF < 25 y fenotipo neutro', () => {
    const basal = makeHealthySnapshot();
    const post = makeHealthySnapshot({
      perturbation: { cppsDb: 16.3, hnrDb: 23.7, jitterLocalPct: 0.37, shimmerLocalPct: 1.9 },
      spectral: { h1MinusH2Db: 2.3, highEnergyRatioDb: -16.4 }
    });

    const out = interpretFatigueComparison(basal, post);
    assert.equal(out.report.conclusive, true);
    assert.equal(out.report.level, 'SIN_SIGNOS');
    assert.ok(out.report.iafScore < 25, `IAF sano esperado < 25, obtenido ${out.report.iafScore}`);
    assert.equal(out.report.phenotype, 'neutro');
    assert.ok(out.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
    assert.ok(out.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);
    assert.ok(out.message.includes(IAF_CONFIG.DISCLAIMER_SHORT));
  });

  it('escenario FATIGA LEVE: degradación moderada convergente en >= 2 bloques -> 25 <= IAF < 55', () => {
    const basal = makeHealthySnapshot();
    const post = makeHealthySnapshot({
      perturbation: {
        cppsDb: 14.9, // Δ = -1.6 dB
        hnrDb: 21.6, // Δ = -2.4 dB
        jitterLocalPct: 0.65, // Δ = +0.30 pp (ratio 1.86)
        shimmerLocalPct: 2.9 // Δ = +1.10 pp (ratio 1.61)
      },
      spectral: {
        h1MinusH2Db: 4.0, // Δ = +2.0 dB
        highEnergyRatioDb: -18.2 // Δ = -2.2 dB
      }
    });

    const out = interpretFatigueComparison(basal, post);
    assert.equal(out.report.conclusive, true);
    assert.equal(out.report.level, 'FATIGA_LEVE');
    assert.ok(
      out.report.iafScore >= 25 && out.report.iafScore < 55,
      `IAF leve esperado en [25, 55), obtenido ${out.report.iafScore}`
    );
    assert.ok(out.report.triggers.length >= 2);
    assert.ok(out.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
    assert.ok(out.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);
    assert.ok(out.message.includes(IAF_CONFIG.DISCLAIMER_SHORT));
  });

  it('escenario FATIGA MODERADA-ALTA: degradación marcada multi-dominio (soplado y tenso) -> IAF >= 55', () => {
    const basal = makeHealthySnapshot();

    // Fenotipo soplado / hipofuncional
    const postSoplado = makeHealthySnapshot({
      f0: { meanHz: 126.0, medianHz: 126.0, sdSemitones: 0.50 },
      perturbation: {
        cppsDb: 13.0, // Δ = -3.5 dB (s=1)
        hnrDb: 18.5, // Δ = -5.5 dB (s=1)
        jitterLocalPct: 0.95, // Δ = +0.60 pp (s=1)
        shimmerLocalPct: 4.2 // Δ = +2.40 pp (s=1)
      },
      spectral: {
        h1MinusH2Db: 7.0, // Δ = +5.0 dB (soplado)
        highEnergyRatioDb: -22.5 // Δ = -6.5 dB
      }
    });
    const outSop = interpretFatigueComparison(basal, postSoplado);
    assert.equal(outSop.report.conclusive, true);
    assert.equal(outSop.report.level, 'FATIGA_MODERADA_ALTA');
    assert.ok(outSop.report.iafScore >= 55, `IAF mod-alta esperado >= 55, obtenido ${outSop.report.iafScore}`);
    assert.equal(outSop.report.phenotype, 'soplado');
    assert.ok(outSop.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
    assert.ok(outSop.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);

    // Fenotipo tenso / hiperfuncional
    const postTenso = makeHealthySnapshot({
      f0: { meanHz: 162.0, medianHz: 162.0, sdSemitones: 0.50 },
      perturbation: {
        cppsDb: 13.4, // Δ = -3.1 dB
        hnrDb: 19.5, // Δ = -4.5 dB
        jitterLocalPct: 0.90,
        shimmerLocalPct: 4.0
      },
      spectral: {
        h1MinusH2Db: -2.5, // Δ = -4.5 dB (tenso)
        highEnergyRatioDb: -11.5 // Δ = +4.5 dB
      }
    });
    const outTen = interpretFatigueComparison(basal, postTenso);
    assert.equal(outTen.report.conclusive, true);
    assert.equal(outTen.report.level, 'FATIGA_MODERADA_ALTA');
    assert.ok(outTen.report.iafScore >= 55);
    assert.equal(outTen.report.phenotype, 'tenso');
    assert.ok(outTen.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
    assert.ok(outTen.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);
  });

  it('compuertas bloqueantes VOWEL_MISMATCH y CLIPPING -> NO_CONCLUYENTE y guía clara', () => {
    const basalA = makeHealthySnapshot();

    // 1. VOWEL_MISMATCH (/a/ vs /i/)
    const postI = makeHealthySnapshot({
      formants: {
        f1: 280,
        f2: 2250,
        f3: 3000,
        estimatedVowel: 'i',
        schwaDistNorm: Math.hypot((280 - 500) / 100, (2250 - 1500) / 300)
      }
    });
    const compat = evaluatePairCompatibility(basalA, postI);
    assert.equal(compat.compatible, false);
    assert.equal(compat.vowelMismatch, true);
    assert.equal(compat.reason, 'VOWEL_MISMATCH');

    const outVowel = interpretFatigueComparison(basalA, postI);
    assert.equal(outVowel.report.conclusive, false);
    assert.equal(outVowel.report.level, 'NO_CONCLUYENTE');
    assert.equal(outVowel.report.blockingReason, 'VOWEL_MISMATCH');
    assert.equal(outVowel.report.confidence, 'NULA');
    assert.ok(outVowel.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
    assert.ok(outVowel.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);

    // 2. CLIPPING (> 0.5 % o >= 10 consecutivas)
    const postClipped = makeHealthySnapshot({
      quality: {
        clippingRatio: 0.02,
        maxConsecutiveClips: 14,
        grade: 'INVALID',
        flags: ['CLIPPING']
      }
    });
    const gateClip = evaluateQualityGate(postClipped);
    assert.equal(gateClip.grade, 'INVALID');
    assert.equal(gateClip.blockingReason, 'CLIPPING');

    const outClipCmp = interpretFatigueComparison(basalA, postClipped);
    assert.equal(outClipCmp.report.conclusive, false);
    assert.equal(outClipCmp.report.level, 'NO_CONCLUYENTE');
    assert.equal(outClipCmp.report.blockingReason, 'CLIPPING');
    assert.ok(outClipCmp.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
    assert.ok(outClipCmp.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);

    const outClipSingle = interpretSingleAnalysis(postClipped, false);
    assert.equal(outClipSingle.quality.grade, 'INVALID');
    assert.ok(outClipSingle.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
    assert.ok(outClipSingle.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);
  });

  it('longitudes estrictas (<= 27 / <= 118) en todos los eventos y ausencia total de sigla clínica VFI', () => {
    const events = [
      ['IDLE', {}],
      ['ACQUIRING', { sampleRate: 48000, dspBypassVerified: false }],
      ['FROZEN', { durationSec: 4.25 }],
      ['ANALYZING', {}],
      ['BASELINE_SET', { vowel: 'a', cppsDb: 16.4 }],
      ['BASELINE_UPDATED', { vowel: 'i', cppsDb: 15.1 }],
      ['BASELINE_CLEARED', {}],
      ['ERROR_MIC', { errorCode: 'PERMISSION_DENIED' }],
      ['CLIPPING', { clippingRatio: 0.032 }],
      ['INSECURE_CONTEXT', {}]
    ];

    const outputsToScan = [];
    for (const [ev, ctx] of events) {
      const res = interpretSystemEvent(ev, ctx);
      assert.ok(
        res.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS,
        `Event ${ev}: statusTag (${res.statusTag.length}) > ${UI_CONFIG.MAX_COG_STATUS_CHARS}`
      );
      assert.ok(
        res.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS,
        `Event ${ev}: message (${res.message.length}) > ${UI_CONFIG.MAX_COG_MSG_CHARS}`
      );
      outputsToScan.push(res.statusTag, res.message, res.tooltip);
    }

    const healthy = makeHealthySnapshot();
    const singleOk = interpretSingleAnalysis(healthy, true);
    assert.ok(singleOk.statusTag.length <= UI_CONFIG.MAX_COG_STATUS_CHARS);
    assert.ok(singleOk.message.length <= UI_CONFIG.MAX_COG_MSG_CHARS);
    outputsToScan.push(singleOk.statusTag, singleOk.message, singleOk.tooltip);

    const cmp = interpretFatigueComparison(healthy, healthy);
    outputsToScan.push(cmp.statusTag, cmp.message, cmp.tooltip, cmp.report.disclaimer);

    // Ninguna salida generada debe mencionar "VFI"
    for (const txt of outputsToScan) {
      assert.equal(/\bVFI\b/i.test(txt), false, `Se encontró referencia prohibida a VFI en: ${txt}`);
    }

    // Ningún módulo fuente de configuración o cognitivo debe contener la sigla clínica "VFI"
    const sourceFiles = [
      resolve(ROOT_DIR, 'js/config/constants.js'),
      resolve(ROOT_DIR, 'js/cognitive/fatigueRules.js'),
      resolve(ROOT_DIR, 'js/cognitive/interpreter.js')
    ];
    for (const filePath of sourceFiles) {
      const src = readFileSync(filePath, 'utf8');
      assert.equal(/\bVFI\b/i.test(src), false, `Sigla prohibida VFI encontrada en ${filePath}`);
    }
  });
});

// ============================================================================
// 7. FILTROS KAISER CPPS (MÚLTIPLES FASES μ) Y CASCADA COMPLETA (js/dsp/cpps.js)
// ============================================================================
describe('7. cpps.js — Filtros Kaiser Etapa 2 (fases μ ∈ [0, 1)), cascada 7 tasas y aliasing temporal', () => {
  const FRACTIONAL_PHASES = [0.0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9];
  const STAGE2_CASES = [
    { fsDec: 11025, rIn: 23, L2: 47 },
    { fsDec: 12000, rIn: 24, L2: 49 },
    { fsDec: 16000, rIn: 32, L2: 65 }
  ];
  const STANDARD_RATES = [16000, 22050, 32000, 44100, 48000, 88200, 96000];

  it('evaluateStage2KaiserKernel(fsDec, μ) cumple L2 = 47/49/65, DC = 1, banda pasante y rechazo <= -60 dB en TODAS las fases μ', () => {
    for (const sc of STAGE2_CASES) {
      const spec = getCPPSStage2Spec(sc.fsDec);
      assert.equal(spec.rIn, sc.rIn, `rIn @ fsDec=${sc.fsDec}`);
      assert.equal(spec.L2, sc.L2, `L2 @ fsDec=${sc.fsDec}`);

      const nyqDec = sc.fsDec / 2;

      for (const mu of FRACTIONAL_PHASES) {
        const kernel = evaluateStage2KaiserKernel(sc.fsDec, mu);
        assert.equal(kernel.rIn, sc.rIn);
        assert.equal(kernel.L2, sc.L2);
        assert.equal(kernel.weights.length, sc.L2);
        assert.equal(kernel.offsets.length, sc.L2);
        assertAllFinite(kernel.weights, `stage2Weights_${sc.fsDec}_mu${mu}`);

        // Normalización exacta de ganancia DC: |sum(weights) - 1| < 1e-12
        let sumW = 0.0;
        for (let i = 0; i < kernel.L2; i++) {
          assert.equal(kernel.offsets[i], i - sc.rIn);
          sumW += kernel.weights[i];
        }
        assert.ok(
          Math.abs(sumW - 1.0) < 1e-12,
          `Ganancia DC fsDec=${sc.fsDec} μ=${mu}: |∑w - 1| = ${Math.abs(sumW - 1.0)}`
        );

        // Banda pasante plana @ 4 000 Hz: |dB| <= 0.05 dB
        const resp4000 = computeFilterDTFT(kernel.weights, 4000, sc.fsDec);
        assert.ok(
          Math.abs(resp4000.magDb) <= 0.05,
          `Etapa 2 @ 4000 Hz (fsDec=${sc.fsDec}, μ=${mu}): ${resp4000.magDb.toFixed(4)} dB fuera de ±0.05 dB`
        );

        // Transición suave @ 4 200 Hz: >= -0.7 dB
        const resp4200 = computeFilterDTFT(kernel.weights, 4200, sc.fsDec);
        assert.ok(
          resp4200.magDb >= -0.7 && resp4200.magDb <= 0.05,
          `Etapa 2 @ 4200 Hz (fsDec=${sc.fsDec}, μ=${mu}): ${resp4200.magDb.toFixed(4)} dB fuera de [-0.7, +0.05] dB`
        );

        // Supresión en Nyq_cpps = 5 000 Hz y TODA la banda de rechazo [5 000, Nyq_dec] <= -60.0 dB
        const numStopPts = 40;
        for (let p = 0; p <= numStopPts; p++) {
          const fStop = 5000 + ((nyqDec - 5000) * p) / numStopPts;
          const stopResp = computeFilterDTFT(kernel.weights, fStop, sc.fsDec);
          assert.ok(
            stopResp.magDb <= -60.0,
            `Etapa 2 rechazo @ ${fStop.toFixed(1)} Hz (fsDec=${sc.fsDec}, μ=${mu}): ${stopResp.magDb.toFixed(2)} dB > -60.0 dB`
          );
        }
      }
    }
  });

  it('cascada completa (Etapa 1 + Etapa 2) en las 7 tasas estándar: rizado ±0.05 dB en [0, 4 kHz], <= -70 dB @ 5 kHz (μ=0), <= -60 dB (μ=0.5) y alias Etapa 1 <= -65 dB', () => {
    for (const fs of STANDARD_RATES) {
      const dec = createDecimator(fs);
      const fsDec = dec.fsDec;
      const nyqDec = fsDec / 2;

      const stage1Db = (freqHz) => {
        if (dec.bypass) return 0.0;
        return computeFilterDTFT(dec.coeffs, freqHz, fs).magDb;
      };

      // Precalcular kernels Etapa 2 para todas las fases
      const kernelsByMu = new Map();
      for (const mu of FRACTIONAL_PHASES) {
        kernelsByMu.set(mu, evaluateStage2KaiserKernel(fsDec, mu));
      }

      // 1. Rizado total en banda pasante [0, 4 000] Hz dentro de ±0.05 dB para todas las fases μ
      for (const mu of FRACTIONAL_PHASES) {
        const k2 = kernelsByMu.get(mu);
        for (let f = 0; f <= 4000; f += 100) {
          const totalDb = stage1Db(f) + computeFilterDTFT(k2.weights, f, fsDec).magDb;
          assert.ok(
            Math.abs(totalDb) <= 0.05,
            `Cascada rizado @ ${f} Hz (Fs=${fs}, μ=${mu}): ${totalDb.toFixed(4)} dB fuera de ±0.05 dB`
          );
        }
      }

      // 2. Supresión en 5 000 Hz: μ = 0 <= -70 dB, peor fase μ = 0.5 <= -60 dB y todas las fases <= -60 dB
      const s1At5k = stage1Db(5000);
      const db5kMu0 = s1At5k + computeFilterDTFT(kernelsByMu.get(0.0).weights, 5000, fsDec).magDb;
      assert.ok(
        db5kMu0 <= -70.0,
        `Cascada @ 5000 Hz (Fs=${fs}, μ=0): esperado <= -70 dB, obtenido ${db5kMu0.toFixed(2)} dB`
      );

      const db5kMuHalf = s1At5k + computeFilterDTFT(kernelsByMu.get(0.5).weights, 5000, fsDec).magDb;
      assert.ok(
        db5kMuHalf <= -60.0,
        `Cascada @ 5000 Hz (Fs=${fs}, μ=0.5): esperado <= -60 dB, obtenido ${db5kMuHalf.toFixed(2)} dB`
      );

      for (const mu of FRACTIONAL_PHASES) {
        const db5k = s1At5k + computeFilterDTFT(kernelsByMu.get(mu).weights, 5000, fsDec).magDb;
        assert.ok(
          db5k <= -60.0,
          `Cascada @ 5000 Hz (Fs=${fs}, μ=${mu}): esperado <= -60 dB, obtenido ${db5k.toFixed(2)} dB`
        );
      }

      // 3. Peor alias plegado desde [Nyq_dec, Fs/2] a través de Etapa 1 hacia [0, 5 000] Hz <= -65 dB
      if (!dec.bypass) {
        const nyqIn = fs / 2;
        const k2Mu0 = kernelsByMu.get(0.0);
        const k2MuHalf = kernelsByMu.get(0.5);
        const testFreqs = [];
        const steps = 400;
        for (let p = 0; p <= steps; p++) {
          testFreqs.push(nyqDec + ((nyqIn - nyqDec) * p) / steps);
        }
        // Incluir explícitamente bordes críticos donde f_fold = 5000 Hz (k * fsDec ± 5000)
        for (let k = 1; k * fsDec - 5000 <= nyqIn; k++) {
          const fLo = k * fsDec - 5000;
          const fHi = k * fsDec + 5000;
          if (fLo >= nyqDec && fLo <= nyqIn) testFreqs.push(fLo);
          if (fHi >= nyqDec && fHi <= nyqIn) testFreqs.push(fHi);
        }

        let worstAliasDb = -Infinity;
        let worstFreq = 0;
        for (const fIn of testFreqs) {
          const fFold = Math.abs(fIn - Math.round(fIn / fsDec) * fsDec);
          const s1 = stage1Db(fIn);
          const s2Mu0 = computeFilterDTFT(k2Mu0.weights, fFold, fsDec).magDb;
          const s2MuHalf = computeFilterDTFT(k2MuHalf.weights, fFold, fsDec).magDb;
          const aliasDb = s1 + Math.max(s2Mu0, s2MuHalf);
          if (aliasDb > worstAliasDb) {
            worstAliasDb = aliasDb;
            worstFreq = fIn;
          }
        }
        assert.ok(
          worstAliasDb <= -65.0,
          `Peor alias plegado Etapa 1->2 @ Fs=${fs} Hz (f_in=${worstFreq.toFixed(1)} Hz): ${worstAliasDb.toFixed(2)} dB > -65.0 dB`
        );
      }
    }
  });

  it('prueba temporal real de resampleTo10kHzKaiser: tonos fuera de banda (5600 / 7000 / 8500 Hz @ 48 kHz y 5600 Hz @ 16 kHz) suprimidos >= 60 dB respecto a 1000 Hz', () => {
    const plan = createFFTPlan(2048);
    const win = createWindow('hann', 2048);
    const magDb = new Float32Array(1025);

    const measureSteadyLevel = (samples10k) => {
      assertAllFinite(samples10k, 'samples10k');
      // Descartar 60 ms de transitorios de borde en ambos extremos
      const trim = 600;
      const steady = samples10k.subarray(trim, samples10k.length - trim);
      assert.ok(steady.length >= 2048, `Segmento estacionario demasiado corto: ${steady.length}`);
      const rms = computeRms(steady);
      const rmsDb = rms > 1e-12 ? 20 * Math.log10(rms) : -240.0;

      computeSpectrumDb(steady, 0, plan, win, magDb);
      let peakDb = -Infinity;
      let peakBin = 0;
      for (let b = 1; b < magDb.length; b++) {
        if (magDb[b] > peakDb) {
          peakDb = magDb[b];
          peakBin = b;
        }
      }
      return { rmsDb, peakDb, peakFreqHz: (peakBin * 10000) / 2048 };
    };

    // Caso 1: Fs = 48 kHz (Etapa 1 M=4 + Etapa 2)
    const fs48 = 48000;
    const dur = 0.5;
    const ref48 = resampleTo10kHzKaiser(generateSine(1000, fs48, dur, 0.5), fs48);
    assert.equal(ref48.sampleRate, 10000);
    const refStats48 = measureSteadyLevel(ref48.samples10k);
    const expectedRefRmsDb = 20 * Math.log10(0.5 / Math.SQRT2);
    assert.ok(
      Math.abs(refStats48.rmsDb - expectedRefRmsDb) <= 0.05,
      `Tono 1000 Hz @ 48 kHz debe conservar nivel exacto: esperado ${expectedRefRmsDb.toFixed(3)}, obtenido ${refStats48.rmsDb.toFixed(3)} dB`
    );
    assert.ok(
      Math.abs(refStats48.peakFreqHz - 1000) <= 6,
      `Pico 1000 Hz tras remuestreo esperado ~1000 Hz, obtenido ${refStats48.peakFreqHz.toFixed(1)} Hz`
    );

    for (const oobFreq of [5600, 7000, 8500]) {
      const oobRes = resampleTo10kHzKaiser(generateSine(oobFreq, fs48, dur, 0.5), fs48);
      const oobStats = measureSteadyLevel(oobRes.samples10k);
      const suppressionRmsDb = refStats48.rmsDb - oobStats.rmsDb;
      const suppressionPeakDb = refStats48.peakDb - oobStats.peakDb;
      assert.ok(
        suppressionRmsDb >= 60.0,
        `Aliasing temporal RMS @ ${oobFreq} Hz (48 kHz): supresión ${suppressionRmsDb.toFixed(2)} dB < 60 dB`
      );
      assert.ok(
        suppressionPeakDb >= 58.0,
        `Aliasing espectral pico @ ${oobFreq} Hz (48 kHz): supresión ${suppressionPeakDb.toFixed(2)} dB < 58 dB`
      );
    }

    // Caso 2: Fs = 16 kHz (Etapa 1 bypass, prueba temporal pura de Etapa 2)
    const fs16 = 16000;
    const ref16 = resampleTo10kHzKaiser(generateSine(1000, fs16, dur, 0.5), fs16);
    const refStats16 = measureSteadyLevel(ref16.samples10k);
    const oob16 = resampleTo10kHzKaiser(generateSine(5600, fs16, dur, 0.5), fs16);
    const oobStats16 = measureSteadyLevel(oob16.samples10k);
    const supp16Rms = refStats16.rmsDb - oobStats16.rmsDb;
    assert.ok(
      supp16Rms >= 58.0,
      `Aliasing temporal RMS @ 5600 Hz (16 kHz, Etapa 2 pura): supresión ${supp16Rms.toFixed(2)} dB < 58 dB`
    );
  });
});

// ============================================================================
// 8. MÉTRICAS VOCALES: perturbation.js y cpps.js (T1, T2, T3a, T3b, T3c)
// ============================================================================
describe('8. perturbation.js & cpps.js — Calibración vocal T1, T2, T3a, T3b y T3c', () => {
  function sliceOptsForCenteredCore(totalSamples, fs, padSec = 0.25) {
    const pad = Math.round(padSec * fs);
    return {
      targetOffsetSamples: pad,
      targetEndOffsetSamples: totalSamples - pad,
      recordedDuration: totalSamples / fs
    };
  }

  function assertPerturbationFinite(res, label) {
    const nums = [
      res.f0.value,
      res.f0.meanHz,
      res.f0.medianHz,
      res.f0.sdHz,
      res.f0.sdSemitones,
      res.f0.cvRob,
      res.jitter.value,
      res.shimmer.value,
      res.shimmer.shimmerDb,
      res.hnr.value,
      res.hnr.stdDb,
      res.diagnostics.rmsDb,
      res.diagnostics.noiseFloorDb,
      res.diagnostics.snrDb,
      res.diagnostics.clippingRatio,
      res.diagnostics.voicedRatio,
      res.diagnostics.rejectedPairRatio
    ];
    for (const v of nums) {
      if (v !== null) {
        assert.ok(Number.isFinite(v), `${label}: valor no finito detectado (${v})`);
      }
    }
  }

  it('T1: tonos puros 200 Hz y 440 Hz (-6 dBFS, 44.1 y 48 kHz) -> Jitter < 0.05 %, Shimmer < 0.10 %, HNR >= 35 dB, 0 NaN', () => {
    for (const fs of [44100, 48000]) {
      for (const freq of [200, 440]) {
        const sig = generateSine(freq, fs, 1.5, 0.50119);
        const opts = sliceOptsForCenteredCore(sig.length, fs, 0.25);
        const res = analyzePerturbationSegment(sig, fs, opts);
        assertPerturbationFinite(res, `T1_${freq}Hz_${fs}`);

        assert.equal(res.f0.valid, true, `T1 ${freq}Hz@${fs}: F0 inválido (${res.f0.reasonCode})`);
        assert.ok(
          Math.abs(res.f0.medianHz - freq) <= 0.5,
          `T1 ${freq}Hz@${fs}: F0=${res.f0.medianHz} fuera de ±0.5 Hz`
        );
        assert.equal(res.jitter.valid, true, `T1 ${freq}Hz@${fs}: Jitter inválido (${res.jitter.reasonCode})`);
        assert.ok(
          res.jitter.value < 0.05,
          `T1 ${freq}Hz@${fs}: Jitter=${res.jitter.value.toFixed(4)} % >= 0.05 %`
        );
        assert.equal(res.shimmer.valid, true, `T1 ${freq}Hz@${fs}: Shimmer inválido (${res.shimmer.reasonCode})`);
        assert.ok(
          res.shimmer.value < 0.10,
          `T1 ${freq}Hz@${fs}: Shimmer=${res.shimmer.value.toFixed(4)} % >= 0.10 %`
        );
        assert.equal(res.hnr.valid, true, `T1 ${freq}Hz@${fs}: HNR inválido (${res.hnr.reasonCode})`);
        assert.ok(
          res.hnr.value >= 35.0,
          `T1 ${freq}Hz@${fs}: HNR=${res.hnr.value.toFixed(2)} dB < 35 dB`
        );
      }
    }
  });

  it('T2: vocal sintética /a/ a 120 Hz y 150 Hz -> Jitter < 0.10 %, Shimmer < 0.25 %, HNR >= 25 dB y CPPS >= 15.0 dB', () => {
    for (const fs of [44100, 48000]) {
      for (const f0Hz of [120, 150]) {
        const sig = generateSyntheticVowel({
          f0Hz,
          formants: VOWEL_PRESETS.a,
          sampleRate: fs,
          durationSec: 1.5,
          peakAmp: 0.5
        });
        const opts = sliceOptsForCenteredCore(sig.length, fs, 0.25);

        const pert = analyzePerturbationSegment(sig, fs, opts);
        assertPerturbationFinite(pert, `T2_a_${f0Hz}Hz_${fs}`);

        assert.equal(pert.f0.valid, true);
        assert.ok(Math.abs(pert.f0.medianHz - f0Hz) <= 0.5, `T2 /a/ ${f0Hz}Hz@${fs}: F0=${pert.f0.medianHz}`);
        assert.equal(pert.jitter.valid, true, `T2 /a/ ${f0Hz}Hz@${fs}: Jitter inválido (${pert.jitter.reasonCode})`);
        assert.ok(
          pert.jitter.value < 0.10,
          `T2 /a/ ${f0Hz}Hz@${fs}: Jitter=${pert.jitter.value.toFixed(4)} % >= 0.10 %`
        );
        assert.equal(pert.shimmer.valid, true, `T2 /a/ ${f0Hz}Hz@${fs}: Shimmer inválido (${pert.shimmer.reasonCode})`);
        assert.ok(
          pert.shimmer.value < 0.25,
          `T2 /a/ ${f0Hz}Hz@${fs}: Shimmer=${pert.shimmer.value.toFixed(4)} % >= 0.25 %`
        );
        assert.equal(pert.hnr.valid, true, `T2 /a/ ${f0Hz}Hz@${fs}: HNR inválido (${pert.hnr.reasonCode})`);
        assert.ok(
          pert.hnr.value >= 25.0,
          `T2 /a/ ${f0Hz}Hz@${fs}: HNR=${pert.hnr.value.toFixed(2)} dB < 25 dB`
        );

        const cpps = computeCPPS(sig, fs, { ...opts, f0MedianHz: pert.f0.medianHz });
        assert.equal(cpps.valid, true, `T2 /a/ ${f0Hz}Hz@${fs}: CPPS inválido (${cpps.reasonCode})`);
        assert.ok(Number.isFinite(cpps.value));
        assert.ok(
          cpps.value >= 15.0,
          `T2 /a/ ${f0Hz}Hz@${fs}: CPPS=${cpps.value.toFixed(2)} dB < 15.0 dB`
        );
      }
    }
  });

  it('T3a: Jitter FM controlado (0.5 / 1.5 / 3.0 % @ 150 Hz) -> precisión <= max(0.15 pp, 15 % rel.), monotonicidad y ortogonalidad (Shimmer < 0.50 %)', () => {
    const fs = 48000;
    const targets = [0.5, 1.5, 3.0];
    const measured = [];

    for (const targetPct of targets) {
      const sig = generateJitterSignal({
        f0Hz: 150,
        jitterPct: targetPct,
        sampleRate: fs,
        durationSec: 1.5,
        peakAmp: 0.5
      });
      const opts = sliceOptsForCenteredCore(sig.length, fs, 0.25);
      const res = analyzePerturbationSegment(sig, fs, opts);
      assertPerturbationFinite(res, `T3a_${targetPct}`);

      assert.equal(res.jitter.valid, true, `T3a ${targetPct}%: Jitter inválido (${res.jitter.reasonCode})`);
      const tol = Math.max(0.15, 0.15 * targetPct);
      const err = Math.abs(res.jitter.value - targetPct);
      assert.ok(
        err <= tol,
        `T3a Jitter ${targetPct}%: medido ${res.jitter.value.toFixed(4)} % (error ${err.toFixed(4)} > tol ${tol.toFixed(4)})`
      );

      // Ortogonalidad: Jitter FM puro no debe contaminar Shimmer
      assert.equal(res.shimmer.valid, true, `T3a ${targetPct}%: Shimmer inválido (${res.shimmer.reasonCode})`);
      assert.ok(
        res.shimmer.value < 0.50,
        `T3a ortogonalidad @ ${targetPct}%: Shimmer=${res.shimmer.value.toFixed(4)} % >= 0.50 %`
      );

      measured.push(res.jitter.value);
    }

    assert.ok(
      measured[0] < measured[1] && measured[1] < measured[2],
      `T3a monotonicidad violada: J(0.5)=${measured[0]}, J(1.5)=${measured[1]}, J(3.0)=${measured[2]}`
    );
  });

  it('T3b: Shimmer AM controlado (2.0 / 5.0 / 10.0 % @ 150 Hz) -> precisión <= max(0.35 pp, 15 % rel.), monotonicidad y ortogonalidad (Jitter < 0.15 %)', () => {
    const fs = 48000;
    const targets = [2.0, 5.0, 10.0];
    const measured = [];

    for (const targetPct of targets) {
      const sig = generateShimmerSignal({
        f0Hz: 150,
        shimmerPct: targetPct,
        sampleRate: fs,
        durationSec: 1.5,
        peakAmp: 0.5
      });
      const opts = sliceOptsForCenteredCore(sig.length, fs, 0.25);
      const res = analyzePerturbationSegment(sig, fs, opts);
      assertPerturbationFinite(res, `T3b_${targetPct}`);

      assert.equal(res.shimmer.valid, true, `T3b ${targetPct}%: Shimmer inválido (${res.shimmer.reasonCode})`);
      const tol = Math.max(0.35, 0.15 * targetPct);
      const err = Math.abs(res.shimmer.value - targetPct);
      assert.ok(
        err <= tol,
        `T3b Shimmer ${targetPct}%: medido ${res.shimmer.value.toFixed(4)} % (error ${err.toFixed(4)} > tol ${tol.toFixed(4)})`
      );

      // Ortogonalidad: Shimmer AM puro no debe contaminar Jitter
      assert.equal(res.jitter.valid, true, `T3b ${targetPct}%: Jitter inválido (${res.jitter.reasonCode})`);
      assert.ok(
        res.jitter.value < 0.15,
        `T3b ortogonalidad @ ${targetPct}%: Jitter=${res.jitter.value.toFixed(4)} % >= 0.15 %`
      );

      measured.push(res.shimmer.value);
    }

    assert.ok(
      measured[0] < measured[1] && measured[1] < measured[2],
      `T3b monotonicidad violada: S(2)=${measured[0]}, S(5)=${measured[1]}, S(10)=${measured[2]}`
    );
  });

  it('T3c: AWGN (SNR = ∞, 20, 15, 10 dB sobre /a/ 150 Hz) -> |HNR - SNR| <= 2.0 dB, ΔHNR(20->15) = 5.0 ± 1.0 dB y caída monotónica CPPS >= 1.0 dB/paso', () => {
    const fs = 48000;
    // Vocal /a/ con modelo Klatt de 5 formantes (F1..F5 cubriendo la banda [0, 5 kHz] de CPPS)
    const clean = generateSyntheticVowel({
      f0Hz: 150,
      formants: [750, 1200, 2600, 3550, 4550],
      bandwidths: [80, 100, 140, 180, 220],
      sampleRate: fs,
      durationSec: 1.5,
      peakAmp: 0.5,
      glottalTiltExp: 1.5
    });
    const opts = sliceOptsForCenteredCore(clean.length, fs, 0.25);

    const levels = [
      { label: 'inf', snr: Infinity, sig: clean },
      { label: '20', snr: 20, sig: mixWithAWGN(clean, 20, 123) },
      { label: '15', snr: 15, sig: mixWithAWGN(clean, 15, 123) },
      { label: '10', snr: 10, sig: mixWithAWGN(clean, 10, 123) }
    ];

    const hnrMap = new Map();
    const cppsMap = new Map();

    for (const lv of levels) {
      const pert = analyzePerturbationSegment(lv.sig, fs, opts);
      assertPerturbationFinite(pert, `T3c_pert_${lv.label}`);
      assert.equal(pert.hnr.valid, true, `T3c SNR=${lv.label}: HNR inválido (${pert.hnr.reasonCode})`);
      hnrMap.set(lv.label, pert.hnr.value);

      if (Number.isFinite(lv.snr)) {
        assert.ok(
          Math.abs(pert.hnr.value - lv.snr) <= 2.0,
          `T3c HNR @ SNR=${lv.snr} dB: obtenido ${pert.hnr.value.toFixed(2)} dB (|err| > 2.0 dB)`
        );
      }

      const cpps = computeCPPS(lv.sig, fs, { ...opts, f0MedianHz: 150 });
      assert.equal(cpps.valid, true, `T3c SNR=${lv.label}: CPPS inválido (${cpps.reasonCode})`);
      assert.ok(Number.isFinite(cpps.value));
      cppsMap.set(lv.label, cpps.value);
    }

    const deltaHnr20to15 = hnrMap.get('20') - hnrMap.get('15');
    assert.ok(
      Math.abs(deltaHnr20to15 - 5.0) <= 1.0,
      `T3c ΔHNR(20->15) esperado 5.0 ± 1.0 dB, obtenido ${deltaHnr20to15.toFixed(2)} dB`
    );

    const cInf = cppsMap.get('inf');
    const c20 = cppsMap.get('20');
    const c15 = cppsMap.get('15');
    const c10 = cppsMap.get('10');
    assert.ok(
      cInf > c20 && c20 > c15 && c15 > c10,
      `T3c monotonicidad CPPS violada: ∞=${cInf.toFixed(2)}, 20=${c20.toFixed(2)}, 15=${c15.toFixed(2)}, 10=${c10.toFixed(2)}`
    );
    assert.ok(
      c20 - c15 >= 1.0,
      `T3c caída CPPS(20->15) = ${(c20 - c15).toFixed(2)} dB < 1.0 dB`
    );
    assert.ok(
      c15 - c10 >= 1.0,
      `T3c caída CPPS(15->10) = ${(c15 - c10).toFixed(2)} dB < 1.0 dB`
    );
  });
});

// ============================================================================
// 9. CASOS LÍMITE E1–E7, selectAnalysisSegment Y DETERMINISMO ABSOLUTO
// ============================================================================
describe('9. Casos límite E1–E7, selectAnalysisSegment y determinismo bit-a-bit', () => {
  it('E1 (silencio) y E2 (ruido blanco) -> todas las métricas inválidas, E1 = TOO_QUIET, 0 NaN/Infinity', () => {
    const fs = 48000;

    // E1: silencio digital
    const silence = generateSilence(fs, 1.2);
    const pSil = analyzePerturbationSegment(silence, fs);
    for (const metric of [pSil.f0, pSil.jitter, pSil.shimmer, pSil.hnr]) {
      assert.equal(metric.valid, false);
      assert.equal(metric.value, null);
      assert.equal(metric.reasonCode, 'TOO_QUIET');
    }
    assert.ok(Number.isFinite(pSil.diagnostics.rmsDb));

    const cSil = computeCPPS(silence, fs);
    assert.equal(cSil.valid, false);
    assert.equal(cSil.value, null);
    assert.equal(cSil.reasonCode, 'TOO_QUIET');

    // E2: ruido blanco (-12 dBFS)
    const noise = generateWhiteNoise(fs, 1.2, -12, 42);
    const pNoi = analyzePerturbationSegment(noise, fs);
    for (const metric of [pNoi.f0, pNoi.jitter, pNoi.shimmer, pNoi.hnr]) {
      assert.equal(metric.valid, false, `E2 ruido blanco no debe validar métrica (${metric.reasonCode})`);
      assert.equal(metric.value, null);
    }
    assert.ok(Number.isFinite(pNoi.diagnostics.rmsDb));

    const cNoi = computeCPPS(noise, fs);
    assert.equal(cNoi.valid, false, `E2 ruido blanco no debe validar CPPS (value=${cNoi.value})`);
    assert.equal(cNoi.value, null);
  });

  it('E3: clipping severo (+6 dBFS) -> rechazo CLIPPING en perturbación y CPPS', () => {
    const fs = 48000;
    const clipped = generateClippedSine(200, fs, 1.2, 6);

    const pClip = analyzePerturbationSegment(clipped, fs);
    for (const metric of [pClip.f0, pClip.jitter, pClip.shimmer, pClip.hnr]) {
      assert.equal(metric.valid, false);
      assert.equal(metric.value, null);
      assert.equal(metric.reasonCode, 'CLIPPING');
    }
    assert.ok(pClip.diagnostics.flags.includes('CLIPPING'));
    assert.ok(pClip.diagnostics.clippingRatio > VALIDITY_THRESHOLDS.CLIP_INVALID_RATIO);

    const cClip = computeCPPS(clipped, fs);
    assert.equal(cClip.valid, false);
    assert.equal(cClip.value, null);
    assert.equal(cClip.reasonCode, 'CLIPPING');
    assert.ok(cClip.flags.includes('CLIPPING'));
  });

  it('E5: voz aguda 600 Hz -> CPPS válido con bandera obligatoria HIGH_F0_CPPS_EXTENDED y rango extendido', () => {
    const fs = 48000;
    const sig = generateSyntheticVowel({
      f0Hz: 600,
      formants: VOWEL_PRESETS.a,
      sampleRate: fs,
      durationSec: 1.5,
      peakAmp: 0.5
    });
    const pad = Math.round(0.25 * fs);
    const cpps = computeCPPS(sig, fs, {
      targetOffsetSamples: pad,
      targetEndOffsetSamples: sig.length - pad,
      recordedDuration: 1.5
    });

    assert.equal(cpps.valid, true, `E5 600 Hz CPPS inválido (${cpps.reasonCode})`);
    assert.ok(Number.isFinite(cpps.value));
    assert.ok(
      cpps.flags.includes('HIGH_F0_CPPS_EXTENDED'),
      `E5 600 Hz debe emitir bandera HIGH_F0_CPPS_EXTENDED, flags=${JSON.stringify(cpps.flags)}`
    );
    assert.ok(
      Array.isArray(cpps.pitchRangeHz) && cpps.pitchRangeHz[1] > CPPS_CONFIG.PITCH_MAX_STANDARD_HZ,
      `E5 600 Hz debe extender pitchRangeHz[1] > 330 Hz, obtenido ${JSON.stringify(cpps.pitchRangeHz)}`
    );
  });

  it('E6: invarianza multi-tasa en las 7 tasas estándar (16–96 kHz, vocal bandlimited <= 4 kHz) y rechazo controlado de 8 kHz', () => {
    const rates = [16000, 22050, 32000, 44100, 48000, 88200, 96000];
    const results = [];

    for (const fs of rates) {
      const sig = generateSyntheticVowel({
        f0Hz: 120,
        formants: VOWEL_PRESETS.a,
        sampleRate: fs,
        durationSec: 1.5,
        peakAmp: 0.5,
        maxHarmFreqHz: 4000
      });
      const pad = Math.round(0.25 * fs);
      const opts = {
        targetOffsetSamples: pad,
        targetEndOffsetSamples: sig.length - pad,
        recordedDuration: 1.5
      };

      const pert = analyzePerturbationSegment(sig, fs, opts);
      const cpps = computeCPPS(sig, fs, { ...opts, f0MedianHz: pert.f0.medianHz });

      assert.equal(pert.f0.valid, true, `E6 @ ${fs}: F0 inválido (${pert.f0.reasonCode})`);
      assert.equal(pert.jitter.valid, true, `E6 @ ${fs}: Jitter inválido (${pert.jitter.reasonCode})`);
      assert.equal(pert.shimmer.valid, true, `E6 @ ${fs}: Shimmer inválido (${pert.shimmer.reasonCode})`);
      assert.equal(pert.hnr.valid, true, `E6 @ ${fs}: HNR inválido (${pert.hnr.reasonCode})`);
      assert.equal(cpps.valid, true, `E6 @ ${fs}: CPPS inválido (${cpps.reasonCode})`);

      assert.ok(Math.abs(pert.f0.medianHz - 120) <= 0.5, `E6 @ ${fs}: F0=${pert.f0.medianHz}`);
      assert.ok(pert.jitter.value < 0.15, `E6 @ ${fs}: Jitter=${pert.jitter.value}`);
      assert.ok(pert.shimmer.value < 0.30, `E6 @ ${fs}: Shimmer=${pert.shimmer.value}`);
      assert.ok(pert.hnr.value >= 25.0, `E6 @ ${fs}: HNR=${pert.hnr.value}`);
      assert.ok(cpps.value >= 14.0, `E6 @ ${fs}: CPPS=${cpps.value}`);

      results.push({
        fs,
        f0: pert.f0.medianHz,
        hnr: pert.hnr.value,
        cpps: cpps.value
      });
    }

    const spread = (key) => {
      const vals = results.map((r) => r[key]);
      return Math.max(...vals) - Math.min(...vals);
    };
    assert.ok(
      spread('f0') <= 0.5,
      `E6 invarianza F0 entre 7 tasas excesiva: ${spread('f0').toFixed(3)} Hz`
    );
    assert.ok(
      spread('cpps') <= 0.8,
      `E6 invarianza CPPS entre 7 tasas excesiva: ${spread('cpps').toFixed(3)} dB (${results.map((r) => `${r.fs}:${r.cpps.toFixed(2)}`).join(', ')})`
    );

    // Rechazo controlado de 8 kHz (UNSUPPORTED_LOW_SAMPLE_RATE)
    const sig8k = generateSine(200, 8000, 1.2, 0.5);
    const res8k = computeCPPS(sig8k, 8000);
    assert.equal(res8k.valid, false);
    assert.equal(res8k.value, null);
    assert.equal(res8k.reasonCode, 'UNSUPPORTED_LOW_SAMPLE_RATE');
    assert.ok(res8k.flags.includes('UNSUPPORTED_LOW_SAMPLE_RATE'));

    const resamp8k = resampleTo10kHzKaiser(sig8k, 8000);
    assert.equal(resamp8k.samples10k.length, 0);
    assert.equal(resamp8k.stage1Spec.unsupportedLowFs, true);
  });

  it('E7: offset DC +0.25 eliminado por applyZeroPhaseHighPass55 (|ΔShimmer| < 0.1 pp) y rechazo limpio de < 0.80 s / < 20 ciclos', () => {
    const fs = 48000;
    const clean = generateSyntheticVowel({
      f0Hz: 150,
      formants: VOWEL_PRESETS.a,
      sampleRate: fs,
      durationSec: 1.5,
      peakAmp: 0.45
    });
    const withDc = new Float32Array(clean.length);
    for (let i = 0; i < clean.length; i++) {
      withDc[i] = clean[i] + 0.25;
    }

    // 1. Verificar eliminación directa de DC en applyZeroPhaseHighPass55
    const hp = applyZeroPhaseHighPass55(withDc, fs);
    const pad = Math.round(0.25 * fs);
    let hpMean = 0.0;
    for (let i = pad; i < hp.length - pad; i++) hpMean += hp[i];
    hpMean /= hp.length - 2 * pad;
    assert.ok(Math.abs(hpMean) < 1e-3, `applyZeroPhaseHighPass55 dejó media residual ${hpMean}`);

    // 2. Comparar métricas de perturbación con y sin DC +0.25
    const opts = {
      targetOffsetSamples: pad,
      targetEndOffsetSamples: clean.length - pad,
      recordedDuration: 1.5
    };
    const resClean = analyzePerturbationSegment(clean, fs, opts);
    const resDc = analyzePerturbationSegment(withDc, fs, opts);
    assert.equal(resClean.shimmer.valid, true);
    assert.equal(resDc.shimmer.valid, true);
    const deltaShimmer = Math.abs(resDc.shimmer.value - resClean.shimmer.value);
    assert.ok(
      deltaShimmer < 0.1,
      `E7 DC +0.25: |ΔShimmer| = ${deltaShimmer.toFixed(4)} pp >= 0.1 pp`
    );

    // 3. Grabación < 0.80 s -> RECORDING_TOO_SHORT
    const shortSig = generateSine(200, fs, 0.6, 0.5);
    const pShort = analyzePerturbationSegment(shortSig, fs);
    assert.equal(pShort.jitter.valid, false);
    assert.equal(pShort.jitter.reasonCode, 'RECORDING_TOO_SHORT');
    assert.equal(pShort.shimmer.reasonCode, 'RECORDING_TOO_SHORT');
    assert.equal(pShort.hnr.reasonCode, 'RECORDING_TOO_SHORT');

    const cShort = computeCPPS(shortSig, fs);
    assert.equal(cShort.valid, false);
    assert.equal(cShort.reasonCode, 'RECORDING_TOO_SHORT');

    // 4. < 20 ciclos -> INSUFFICIENT_CYCLES (directo en computeJitterAndShimmer y en analyzePerturbationSegment)
    const fewCyclesDirect = generateSine(100, fs, 0.18, 0.5); // ~18 ciclos (< 20 pares)
    const jsFew = computeJitterAndShimmer(fewCyclesDirect, fs, 100);
    assert.equal(jsFew.validJitter, false);
    assert.equal(jsFew.validShimmer, false);
    assert.equal(jsFew.reasonJitter, 'INSUFFICIENT_CYCLES');
    assert.equal(jsFew.reasonShimmer, 'INSUFFICIENT_CYCLES');

    // En analyzePerturbationSegment: duración grabada >= 0.80 s, núcleo >= 0.35 s, F0 = 65 Hz (19 pares útiles < 20)
    const lowF0ShortCore = generateSine(65, fs, 0.352, 0.5);
    const nLowFrames = Math.ceil(lowF0ShortCore.length / 512);
    const pFew = analyzePerturbationSegment(lowF0ShortCore, fs, {
      recordedDuration: 1.2,
      f0Track: new Float32Array(nLowFrames).fill(65),
      voicedTrack: new Uint8Array(nLowFrames).fill(1)
    });
    assert.ok(pFew.diagnostics.validJitterPairs < VALIDITY_THRESHOLDS.MIN_CYCLES_VALID);
    assert.equal(pFew.jitter.valid, false);
    assert.equal(pFew.jitter.reasonCode, 'INSUFFICIENT_CYCLES');
    assert.equal(pFew.shimmer.valid, false);
    assert.equal(pFew.shimmer.reasonCode, 'INSUFFICIENT_CYCLES');
  });

  it('selectAnalysisSegment cumple Prioridades 1 (cursor), 2 (auto_window), 3 (auto_full), < 0.80 s y márgenes ±0.25 s', () => {
    const fs = 48000;
    const hopSize = 512;
    const hopSec = hopSize / fs;

    const makeTracks = (totalSec, voicedIntervals) => {
      const frameCount = Math.floor(totalSec / hopSec);
      const f0Track = new Float32Array(frameCount);
      const voicedTrack = new Uint8Array(frameCount);
      const rmsDbTrack = new Float32Array(frameCount).fill(-75.0);
      const clarityTrack = new Float32Array(frameCount).fill(0.05);

      for (const [t0, t1, f0Val = 150.0, rmsVal = -18.0] of voicedIntervals) {
        const fStart = Math.max(0, Math.floor(t0 / hopSec));
        const fEnd = Math.min(frameCount - 1, Math.floor(t1 / hopSec));
        for (let i = fStart; i <= fEnd; i++) {
          voicedTrack[i] = 1;
          f0Track[i] = f0Val;
          rmsDbTrack[i] = rmsVal;
          clarityTrack[i] = 0.96;
        }
      }
      return { sampleRate: fs, hopSize, hopSec, frameCount, f0Track, voicedTrack, rmsDbTrack, clarityTrack };
    };

    // 1. Grabación < 0.80 s -> RECORDING_TOO_SHORT
    const shortTracks = makeTracks(0.6, [[0.0, 0.6]]);
    const rShort = selectAnalysisSegment(shortTracks, { recordedDuration: 0.6, cursorTime: 0.3 });
    assert.equal(rShort.valid, false);
    assert.equal(rShort.selectionMode, 'none');
    assert.equal(rShort.reasonCode, 'RECORDING_TOO_SHORT');

    // 2. Prioridad 1 ('cursor'): cursor dentro de isla estacionaria [1.0, 3.0] s
    const tP1 = makeTracks(6.0, [[1.0, 3.0]]);
    const rP1 = selectAnalysisSegment(tP1, {
      recordedDuration: 6.0,
      cursorTime: 2.0,
      windowStart: 0.0,
      windowEnd: 5.0
    });
    assert.equal(rP1.valid, true);
    assert.equal(rP1.isStationaryCore, true);
    assert.equal(rP1.selectionMode, 'cursor');
    assert.ok(rP1.startSec >= 1.15 && rP1.endSec <= 2.85, `Transitorios no recortados: [${rP1.startSec}, ${rP1.endSec}]`);
    assert.ok(Math.abs(rP1.durationSec - 1.0) <= 0.05, `Duración objetivo ~1.0 s, obtenida ${rP1.durationSec}`);
    assert.equal(rP1.targetStartSample - rP1.sliceStartSample, rP1.targetOffsetSamples);
    assert.equal(rP1.targetEndSample - rP1.sliceStartSample, rP1.targetEndOffsetSamples);
    assert.ok(
      Math.abs((rP1.targetStartSample - rP1.sliceStartSample) / fs - 0.25) < 0.002,
      'Padding izquierdo debe ser 0.25 s'
    );

    // 3. Prioridad 2 ('auto_window'): cursor en silencio (4.5 s), isla en ventana activa [0, 5] s
    const tP2 = makeTracks(8.0, [[1.0, 3.0]]);
    const rP2 = selectAnalysisSegment(tP2, {
      recordedDuration: 8.0,
      cursorTime: 4.5,
      windowStart: 0.0,
      windowEnd: 5.0
    });
    assert.equal(rP2.valid, true);
    assert.equal(rP2.isStationaryCore, true);
    assert.equal(rP2.selectionMode, 'auto_window');
    assert.ok(rP2.startSec >= 1.0 && rP2.endSec <= 3.0);

    // 4. Prioridad 3 ('auto_full'): cursor y ventana [5, 10] s en silencio, isla en [0.5, 2.5] s
    const tP3 = makeTracks(10.0, [[0.5, 2.5]]);
    const rP3 = selectAnalysisSegment(tP3, {
      recordedDuration: 10.0,
      cursorTime: 8.0,
      windowStart: 5.0,
      windowEnd: 10.0
    });
    assert.equal(rP3.valid, true);
    assert.equal(rP3.isStationaryCore, true);
    assert.equal(rP3.selectionMode, 'auto_full');
    assert.ok(rP3.flags.includes('AUTO_SEGMENT_OUTSIDE_WINDOW'));
    assert.ok(rP3.startSec >= 0.5 && rP3.endSec <= 2.5);
  });

  it('determinismo absoluto: 2 ejecuciones consecutivas de perturbation, CPPS, remuestreo y selector son bit-a-bit idénticas', () => {
    const fs = 48000;
    const vowel = generateSyntheticVowel({
      f0Hz: 150,
      formants: VOWEL_PRESETS.a,
      sampleRate: fs,
      durationSec: 1.5,
      peakAmp: 0.5
    });
    const noisy = mixWithAWGN(vowel, 18, 2026);
    const pad = Math.round(0.25 * fs);
    const opts = {
      targetOffsetSamples: pad,
      targetEndOffsetSamples: noisy.length - pad,
      recordedDuration: 1.5
    };

    const p1 = analyzePerturbationSegment(noisy, fs, opts);
    const p2 = analyzePerturbationSegment(noisy, fs, opts);
    assert.deepStrictEqual(p1, p2);

    const c1 = computeCPPS(noisy, fs, opts);
    const c2 = computeCPPS(noisy, fs, opts);
    assert.deepStrictEqual(c1, c2);

    const r1 = resampleTo10kHzKaiser(noisy, fs);
    const r2 = resampleTo10kHzKaiser(noisy, fs);
    assert.deepStrictEqual(r1.samples10k, r2.samples10k);

    const seg1 = segmentGlottalCycles(noisy, fs, 150);
    const seg2 = segmentGlottalCycles(noisy, fs, 150);
    assert.deepStrictEqual(seg1, seg2);

    const hnr1 = computeHNRBoersma(noisy, fs, 150);
    const hnr2 = computeHNRBoersma(noisy, fs, 150);
    assert.deepStrictEqual(hnr1, hnr2);
  });
});

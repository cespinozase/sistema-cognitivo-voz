/**
 * Store centralizado reactivo (Pub/Sub) para SISTEMA_COGNITIVO_VOZ.
 * Almacena estado FSM, telemetría de audio, pistas STFT compactas (Uint8 [-80, 0] dBFS),
 * análisis clínico puntual, Instantánea BASAL (VoiceSnapshot) e informe IAF.
 * Plan Maestro v1.4 — Agente 1 (Arquitectura).
 */
import {
  FSM_STATES,
  AUDIO_CONFIG,
  SPECTRAL_CONFIG,
  getFFTConfigForSampleRate,
  u8ToDb
} from '../config/constants.js';
import {
  createTimeScale,
  clampTimeScale,
  fitAutoTimeScale,
  restoreTimeScale,
  zoomTimeScale,
  panTimeScaleByDelta,
  panTimeScaleToRatio,
  fitSelectionTimeScale
} from '../ui/timeScale.js';
import {
  computeHarmonicFreqRange,
  extractReferenceF0FromTrack
} from '../ui/freqScale.js';

const VALID_SPECTROGRAM_MODES = new Set(['auto', 'dual', 'diff', 'post', 'basal']);
const VALID_FREQ_SCALE_MODES = new Set(['harmonic', 'full']);
const MAX_COMPARISON_HISTORY = 25;

function cloneStftSnapshot(stft, meta = {}) {
  if (!stft || !stft.specU8 || stft.frameCount <= 0) return null;
  const frameCount = stft.frameCount;
  const specLength = frameCount * stft.numDisplayBins;
  const nHarm = stft.harmStride || SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS || 11;
  const harmLength = frameCount * nHarm;
  const resolvedDuration =
    Number.isFinite(meta.recordedDuration) && meta.recordedDuration > 0
      ? meta.recordedDuration
      : frameCount * stft.hopSec;
  const f0Slice = stft.f0Track ? stft.f0Track.slice(0, frameCount) : new Float32Array(frameCount);
  const voicedSlice = stft.voicedTrack ? stft.voicedTrack.slice(0, frameCount) : new Uint8Array(frameCount);
  const referenceF0Hz =
    Number.isFinite(meta.referenceF0Hz) && meta.referenceF0Hz > 0
      ? meta.referenceF0Hz
      : extractReferenceF0FromTrack(f0Slice, voicedSlice, frameCount);
  return {
    sampleRate: stft.sampleRate,
    fftSize: stft.fftSize,
    hopSize: stft.hopSize,
    hopSec: stft.hopSec,
    frameCount,
    maxFrames: stft.maxFrames,
    binMin: stft.binMin,
    binMax: stft.binMax,
    numDisplayBins: stft.numDisplayBins,
    freqStep: stft.freqStep,
    harmStride: nHarm,
    specU8: stft.specU8.slice(0, specLength),
    f0Track: f0Slice,
    voicedTrack: voicedSlice,
    rmsDbTrack: stft.rmsDbTrack ? stft.rmsDbTrack.slice(0, frameCount) : new Float32Array(frameCount).fill(-90),
    f1Track: stft.f1Track ? stft.f1Track.slice(0, frameCount) : new Float32Array(frameCount),
    f2Track: stft.f2Track ? stft.f2Track.slice(0, frameCount) : new Float32Array(frameCount),
    referenceF0Hz,
    harmFreqs: stft.harmFreqs ? stft.harmFreqs.slice(0, harmLength) : new Float32Array(harmLength),
    harmDbs: stft.harmDbs
      ? stft.harmDbs.slice(0, harmLength)
      : new Float32Array(harmLength).fill(SPECTRAL_CONFIG.DB_MIN),
    recordedDuration: resolvedDuration,
    timeScale: createTimeScale(resolvedDuration, {
      segmentStartSec: meta.segmentStartSec ?? 0,
      segmentEndSec: meta.segmentEndSec ?? resolvedDuration
    }),
    takeId: meta.takeId ?? null,
    label: meta.label || '',
    subjectId: meta.subjectId || null,
    sourceType: meta.sourceType || null,
    audioId: meta.audioId || null,
    recordedAt: meta.recordedAt || null,
    analyzedAt: meta.analyzedAt || null
  };
}

function createEmptyStft(fs = 48000) {
  const cfg = getFFTConfigForSampleRate(fs);
  const nHarm = SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS || 11;
  return {
    sampleRate: fs,
    fftSize: cfg.fftSize,
    hopSize: cfg.hopSize,
    hopSec: cfg.hopSec,
    maxFrames: cfg.maxFrames,
    frameCount: 0,
    binMin: cfg.binMin,
    binMax: cfg.binMax,
    numDisplayBins: cfg.numDisplayBins,
    freqStep: cfg.freqStep,
    envPoints: SPECTRAL_CONFIG.ENVELOPE_POINTS,
    harmStride: nHarm,

    // Almacenamiento compacto preasignado (0 presión de GC en streaming)
    specU8: new Uint8Array(cfg.maxFrames * cfg.numDisplayBins),
    envU8: new Uint8Array(cfg.maxFrames * SPECTRAL_CONFIG.ENVELOPE_POINTS),
    f0Track: new Float32Array(cfg.maxFrames), // 0 si unvoiced
    voicedTrack: new Uint8Array(cfg.maxFrames), // 0 o 1
    clarityTrack: new Float32Array(cfg.maxFrames),
    rmsDbTrack: new Float32Array(cfg.maxFrames).fill(SPECTRAL_CONFIG.DB_MIN),
    f1Track: new Float32Array(cfg.maxFrames),
    f2Track: new Float32Array(cfg.maxFrames),
    f3Track: new Float32Array(cfg.maxFrames),
    harmFreqs: new Float32Array(cfg.maxFrames * nHarm),
    harmDbs: new Float32Array(cfg.maxFrames * nHarm).fill(SPECTRAL_CONFIG.DB_MIN),

    // Frame activo en vivo con máxima precisión Float32
    liveFrameIndex: -1,
    liveSpectrumDb: new Float32Array(cfg.numDisplayBins).fill(SPECTRAL_CONFIG.DB_MIN),
    liveEnvelopeDb: new Float32Array(SPECTRAL_CONFIG.ENVELOPE_POINTS).fill(SPECTRAL_CONFIG.DB_MIN),
    cachedMedianF0: null,
    cachedMedianF0Frames: 0,

    dirtyFromFrame: 0
  };
}

function createEmptyAnalysis() {
  return {
    ready: false,
    segment: null,
    metrics: {
      f0: { value: null, valid: false, confidence: 'none', reasonCode: null },
      jitter: { value: null, valid: false, confidence: 'none', reasonCode: null },
      shimmer: { value: null, valid: false, confidence: 'none', reasonCode: null },
      hnr: { value: null, valid: false, confidence: 'none', reasonCode: null },
      cpps: { value: null, valid: false, confidence: 'none', reasonCode: null }
    },
    diagnostics: null,
    snapshot: null
  };
}

export function createStore() {
  const listeners = new Map();

  const state = {
    system: {
      status: FSM_STATES.IDLE,
      error: null,
      isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true,
      sampleRate: 0,
      fftSize: 4096,
      hopSize: 512,
      nonStandardSampleRate: false
    },
    audio: {
      status: 'idle',
      sampleRate: 0,
      durationSec: AUDIO_CONFIG.DURATION_SEC,
      mode: 'linear',
      captureEngine: null,
      deviceLabel: '',
      dspBypassVerified: false,
      recordedSamples: 0,
      recordedDuration: 0.0,
      rmsDbfs: -96.0,
      peakDbfs: -96.0,
      noiseFloorDbfs: null,
      isClipping: false,
      sustainedClip: false,
      totalClippedSamples: 0,
      maxConsecutiveClips: 0,
      lastError: null,
      bufferRef: null
    },
    capture: {
      duration: AUDIO_CONFIG.DURATION_SEC,
      windowSpan: AUDIO_CONFIG.WINDOW_SPAN_SEC,
      sessionId: 0,
      activeRequestId: 0,
      cursorTime: 0.0,
      basalCursorTime: 0.0,
      windowMeanF0: null,
      postTimeScale: createTimeScale(0),
      basalTimeScale: createTimeScale(0)
    },
    stft: createEmptyStft(48000),
    analysis: createEmptyAnalysis(),
    session: {
      phase: 'NONE', // 'NONE' | 'BASAL_CAPTURED' | 'POST_COMPARING'
      baselineSnapshot: null,
      baselineStft: null,
      baselineCanonical: null,
      baselineLabel: '',
      currentSnapshot: null,
      fatigueReport: null,
      comparisonResult: null,
      comparisonHistory: [],
      pairingInfo: null,
      healthyReference: null,
      deviationReport: null
    },
    source: {
      sourceType: 'microphone', // 'microphone' | 'file' | 'database'
      canonicalAudio: null, // Contrato PCM canónico completo (original intacto)
      activeSegmentStartSec: 0.0,
      activeSegmentEndSec: 0.0,
      channelPolicy: 'mono-native',
      dbConnected: false,
      dbProviderName: 'No configurado',
      dbCatalog: [],
      dbError: null,
      dbServerPaginated: false,
      dbTotalRecords: 0,
      dbTotalMatches: 0,
      dbOffset: 0,
      dbLimit: 50,
      dbGroup: 'all',
      dbRole: 'all',
      dbQuery: '',
      dbGroups: [],
      dbLoading: false
    },
    ui: {
      showEnvelope: true,
      visibleHarmonics: SPECTRAL_CONFIG.DEFAULT_VISIBLE_HARMONICS,
      freqScaleMode: 'harmonic', // 'harmonic' (acercamiento a H1..HN según F0) | 'full' (100–4000 Hz)
      compareMode: false,
      spectrogramMode: 'auto', // 'auto' | 'dual' | 'diff' | 'post' | 'basal'
      comparisonDrawerOpen: false,
      cognitiveStatus: 'MODO: EN ESPERA',
      cognitiveMsg: 'Sistema listo. Pulse ADQUIRIR para capturar voz humana real por micrófono.',
      cognitiveTooltip: ''
    }
  };

  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload, state);
      } catch (err) {
        console.error(`[Store] Error en listener "${event}":`, err);
      }
    }
  }

  function on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event)?.delete(fn);
  }

  function setStatus(status, error = null) {
    state.system.status = status;
    state.system.error = error;
    emit('state:changed', { status, error });
  }

  function beginNewSession(sampleRate, meta = {}) {
    state.capture.sessionId += 1;
    state.capture.activeRequestId += 1;
    state.capture.cursorTime = 0.0;
    state.capture.windowMeanF0 = null;
    state.capture.postTimeScale = createTimeScale(0);

    state.system.sampleRate = sampleRate;
    const cfg = getFFTConfigForSampleRate(sampleRate);
    state.system.fftSize = cfg.fftSize;
    state.system.hopSize = cfg.hopSize;
    state.system.nonStandardSampleRate = Boolean(meta.nonStandardSampleRate);

    state.audio.sampleRate = sampleRate;
    state.audio.captureEngine = meta.captureEngine || state.audio.captureEngine;
    state.audio.deviceLabel = meta.deviceLabel || '';
    state.audio.dspBypassVerified = Boolean(meta.dspBypassVerified);
    state.audio.recordedSamples = 0;
    state.audio.recordedDuration = 0.0;
    state.audio.rmsDbfs = -96.0;
    state.audio.peakDbfs = -96.0;
    state.audio.noiseFloorDbfs = null;
    state.audio.isClipping = false;
    state.audio.sustainedClip = false;
    state.audio.totalClippedSamples = 0;
    state.audio.maxConsecutiveClips = 0;
    state.audio.lastError = null;
    if (meta.bufferRef !== undefined) {
      state.audio.bufferRef = meta.bufferRef;
    }

    state.stft = createEmptyStft(sampleRate);
    state.analysis = createEmptyAnalysis();
    state.session.currentSnapshot = null;
    state.session.fatigueReport = null;
    state.session.comparisonResult = null;
    state.session.healthyReference = null;
    state.session.deviationReport = null;
    state.session.phase = state.session.baselineSnapshot ? 'BASAL_CAPTURED' : 'NONE';

    emit('session:reset', { sessionId: state.capture.sessionId, sampleRate });
    return state.capture.sessionId;
  }

  function appendStftBatch(payload) {
    if (payload.sessionId !== state.capture.sessionId) return false;
    const stft = state.stft;
    const startIdx = payload.startFrameIndex;
    const count = payload.frameCount;
    if (count <= 0 || startIdx < 0 || startIdx >= stft.maxFrames) return false;

    const validCount = Math.min(count, stft.maxFrames - startIdx);
    const nBins = stft.numDisplayBins;
    const nEnv = stft.envPoints;
    const stftHarmStride = stft.harmStride || SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS || 11;
    const nHarm = payload.harmStride || stftHarmStride;

    if (payload.specU8) {
      stft.specU8.set(
        payload.specU8.subarray(0, validCount * nBins),
        startIdx * nBins
      );
    }
    if (payload.envU8) {
      stft.envU8.set(
        payload.envU8.subarray(0, validCount * nEnv),
        startIdx * nEnv
      );
    }
    if (payload.f0) stft.f0Track.set(payload.f0.subarray(0, validCount), startIdx);
    if (payload.voiced) stft.voicedTrack.set(payload.voiced.subarray(0, validCount), startIdx);
    if (payload.clarity) stft.clarityTrack.set(payload.clarity.subarray(0, validCount), startIdx);
    if (payload.rmsDb) stft.rmsDbTrack.set(payload.rmsDb.subarray(0, validCount), startIdx);
    if (payload.f1) stft.f1Track.set(payload.f1.subarray(0, validCount), startIdx);
    if (payload.f2) stft.f2Track.set(payload.f2.subarray(0, validCount), startIdx);
    if (payload.f3) stft.f3Track.set(payload.f3.subarray(0, validCount), startIdx);
    if (payload.harmFreqs) {
      if (nHarm === stftHarmStride && payload.harmFreqs.length >= validCount * stftHarmStride) {
        stft.harmFreqs.set(payload.harmFreqs.subarray(0, validCount * nHarm), startIdx * stftHarmStride);
      } else {
        const srcStride = payload.harmStride || Math.floor(payload.harmFreqs.length / count) || stftHarmStride;
        const copyK = Math.min(srcStride, stftHarmStride);
        for (let f = 0; f < validCount; f++) {
          const srcBase = f * srcStride;
          const dstBase = (startIdx + f) * stftHarmStride;
          for (let k = 0; k < copyK; k++) {
            stft.harmFreqs[dstBase + k] = payload.harmFreqs[srcBase + k];
          }
        }
      }
    }
    if (payload.harmDbs) {
      if (nHarm === stftHarmStride && payload.harmDbs.length >= validCount * stftHarmStride) {
        stft.harmDbs.set(payload.harmDbs.subarray(0, validCount * nHarm), startIdx * stftHarmStride);
      } else {
        const srcStride = payload.harmStride || Math.floor(payload.harmDbs.length / count) || stftHarmStride;
        const copyK = Math.min(srcStride, stftHarmStride);
        for (let f = 0; f < validCount; f++) {
          const srcBase = f * srcStride;
          const dstBase = (startIdx + f) * stftHarmStride;
          for (let k = 0; k < copyK; k++) {
            stft.harmDbs[dstBase + k] = payload.harmDbs[srcBase + k];
          }
        }
      }
    }
    if (payload.liveSpectrumDb && payload.liveSpectrumDb.length === nBins) {
      stft.liveSpectrumDb.set(payload.liveSpectrumDb);
      stft.liveFrameIndex = startIdx + validCount - 1;
    }
    if (payload.liveEnvelopeDb && payload.liveEnvelopeDb.length === nEnv) {
      stft.liveEnvelopeDb.set(payload.liveEnvelopeDb);
    }

    stft.frameCount = Math.max(stft.frameCount, startIdx + validCount);
    recomputeWindowMeanF0();
    emit('stft:frames', { startFrameIndex: startIdx, frameCount: validCount });
    return true;
  }

  function getSpecWindow(cursorOverride = null, target = 'post') {
    if (target === 'basal') {
      const ts = state.capture.basalTimeScale;
      if (ts && ts.totalDurationSec > 0) {
        return {
          start: ts.viewStartSec,
          end: ts.viewEndSec,
          totalDuration: ts.totalDurationSec,
          mode: ts.mode
        };
      }
      return {
        start: 0,
        end: state.capture.windowSpan,
        totalDuration: state.capture.duration,
        mode: 'auto'
      };
    }

    const ts = state.capture.postTimeScale;
    if (ts && ts.totalDurationSec > 0) {
      return {
        start: ts.viewStartSec,
        end: ts.viewEndSec,
        totalDuration: ts.totalDurationSec,
        mode: ts.mode
      };
    }

    // Fallback retrocompatible en reposo (IDLE)
    return {
      start: 0,
      end: state.capture.windowSpan,
      totalDuration: state.capture.duration,
      mode: 'auto'
    };
  }

  function recomputeWindowMeanF0() {
    const stft = state.stft;
    if (stft.frameCount === 0) {
      state.capture.windowMeanF0 = null;
      return null;
    }
    const win = getSpecWindow();
    const iStart = Math.max(0, Math.floor(win.start / stft.hopSec));
    const iEnd = Math.min(stft.frameCount - 1, Math.ceil(win.end / stft.hopSec));
    let sum = 0;
    let cnt = 0;
    for (let i = iStart; i <= iEnd; i++) {
      if (stft.voicedTrack[i] === 1 && stft.f0Track[i] > 0) {
        sum += stft.f0Track[i];
        cnt++;
      }
    }
    state.capture.windowMeanF0 = cnt >= 5 ? sum / cnt : null;
    return state.capture.windowMeanF0;
  }

  function findBestActiveTimeFromStft(stftObj, fallbackDur = 0, segStartSec = 0) {
    if (!stftObj || !stftObj.frameCount || stftObj.frameCount <= 0 || !stftObj.hopSec) {
      return fallbackDur > 0 ? fallbackDur * 0.5 : 0;
    }
    const n = stftObj.frameCount;
    const voiced = stftObj.voicedTrack;
    const rms = stftObj.rmsDbTrack;
    let bestVoicedIdx = -1;
    let bestVoicedRms = -Infinity;
    let voicedSumIdx = 0;
    let voicedCount = 0;
    let bestEnergyIdx = 0;
    let bestEnergyRms = -Infinity;
    for (let i = 0; i < n; i++) {
      const r = rms && Number.isFinite(rms[i]) ? rms[i] : -90;
      if (r > bestEnergyRms) {
        bestEnergyRms = r;
        bestEnergyIdx = i;
      }
      if (voiced && voiced[i] === 1) {
        voicedSumIdx += i;
        voicedCount += 1;
        if (r > bestVoicedRms) {
          bestVoicedRms = r;
          bestVoicedIdx = i;
        }
      }
    }
    const chosenIdx =
      bestVoicedIdx >= 0
        ? bestVoicedIdx
        : voicedCount > 0
          ? Math.round(voicedSumIdx / voicedCount)
          : bestEnergyIdx;
    const t = segStartSec + chosenIdx * stftObj.hopSec;
    return fallbackDur > 0 ? Math.max(0, Math.min(fallbackDur, t)) : Math.max(0, t);
  }

  function setCursorTime(t) {
    const postDur =
      state.capture.postTimeScale && state.capture.postTimeScale.totalDurationSec > 0
        ? state.capture.postTimeScale.totalDurationSec
        : Math.min(state.capture.duration, state.audio.recordedDuration);
    const maxT = Math.max(0, postDur);
    state.capture.cursorTime = Math.max(0, Math.min(maxT, t));
    recomputeWindowMeanF0();
    emit('cursor:moved', { cursorTime: state.capture.cursorTime, target: 'post' });
  }

  function setBasalCursorTime(t) {
    const basalDur =
      state.capture.basalTimeScale && state.capture.basalTimeScale.totalDurationSec > 0
        ? state.capture.basalTimeScale.totalDurationSec
        : state.session.baselineStft && Number.isFinite(state.session.baselineStft.recordedDuration)
          ? state.session.baselineStft.recordedDuration
          : 0;
    const maxT = Math.max(0, basalDur);
    state.capture.basalCursorTime = Math.max(0, Math.min(maxT, t));
    emit('cursor:moved', {
      cursorTime: state.capture.cursorTime,
      basalCursorTime: state.capture.basalCursorTime,
      target: 'basal'
    });
  }

  /**
   * Obtiene vista de lectura del frame STFT correspondiente al tiempo `t` (en segundos).
   * Reutiliza buffers temporales internos si se le pasan `outSpecDb`/`outEnvDb` para evitar GC.
   */
  function getFrameAt(t, outSpecDb = null, outEnvDb = null) {
    const stft = state.stft;
    if (stft.frameCount === 0 || state.audio.recordedDuration <= 0) return null;
    const idx = Math.max(0, Math.min(stft.frameCount - 1, Math.round(t / stft.hopSec)));
    const nBins = stft.numDisplayBins;
    const nEnv = stft.envPoints;
    const nHarm = stft.harmStride || SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS || 11;

    let spectrumDb;
    if (idx === stft.liveFrameIndex && stft.liveSpectrumDb) {
      spectrumDb = stft.liveSpectrumDb;
    } else {
      spectrumDb = outSpecDb && outSpecDb.length === nBins ? outSpecDb : new Float32Array(nBins);
      const base = idx * nBins;
      for (let b = 0; b < nBins; b++) {
        spectrumDb[b] = u8ToDb(stft.specU8[base + b]);
      }
    }

    let lpcEnvelopeDb = null;
    const isVoiced = stft.voicedTrack[idx] === 1;
    if (isVoiced) {
      if (idx === stft.liveFrameIndex && stft.liveEnvelopeDb) {
        lpcEnvelopeDb = stft.liveEnvelopeDb;
      } else {
        lpcEnvelopeDb = outEnvDb && outEnvDb.length === nEnv ? outEnvDb : new Float32Array(nEnv);
        const eBase = idx * nEnv;
        for (let i = 0; i < nEnv; i++) {
          lpcEnvelopeDb[i] = u8ToDb(stft.envU8[eBase + i]);
        }
      }
    }

    const harmonics = new Array(nHarm);
    const hBase = idx * nHarm;
    for (let k = 0; k < nHarm; k++) {
      const freq = stft.harmFreqs[hBase + k];
      const db = stft.harmDbs[hBase + k];
      const valid = isVoiced && freq > 0;
      harmonics[k] = {
        k: k + 1,
        freq: valid ? freq : null,
        db: valid ? db : null,
        inPlotRange: valid && freq >= SPECTRAL_CONFIG.F_MIN && freq <= SPECTRAL_CONFIG.F_MAX,
        valid
      };
    }

    return {
      index: idx,
      timeSec: idx * stft.hopSec,
      isVoiced,
      f0: isVoiced && stft.f0Track[idx] > 0 ? stft.f0Track[idx] : null,
      clarity: stft.clarityTrack[idx],
      rmsDb: stft.rmsDbTrack[idx],
      f1: isVoiced && stft.f1Track[idx] > 0 ? stft.f1Track[idx] : null,
      f2: isVoiced && stft.f2Track[idx] > 0 ? stft.f2Track[idx] : null,
      f3: isVoiced && stft.f3Track[idx] > 0 ? stft.f3Track[idx] : null,
      spectrumDb,
      lpcEnvelopeDb,
      harmonics,
      binMin: stft.binMin,
      freqStep: stft.freqStep
    };
  }

  function getBasalFrameAt(t) {
    const bstft = state.session.baselineStft;
    if (!bstft || bstft.frameCount <= 0) return null;
    const hopSec = bstft.hopSec > 0 ? bstft.hopSec : 512 / (bstft.sampleRate || 48000);
    const clampedT = Number.isFinite(t) ? Math.max(0, t) : 0;
    const idx = Math.max(0, Math.min(bstft.frameCount - 1, Math.round(clampedT / hopSec)));
    const nHarm = bstft.harmStride || SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS || 11;
    const isVoiced = Boolean(bstft.voicedTrack && bstft.voicedTrack[idx] === 1);
    const f0Val = isVoiced && bstft.f0Track && bstft.f0Track[idx] > 0 ? bstft.f0Track[idx] : null;
    const f1Val = isVoiced && bstft.f1Track && bstft.f1Track[idx] > 0 ? bstft.f1Track[idx] : null;
    const f2Val = isVoiced && bstft.f2Track && bstft.f2Track[idx] > 0 ? bstft.f2Track[idx] : null;
    const harmonics = new Array(nHarm);
    const hBase = idx * nHarm;
    const hasHarm = Boolean(bstft.harmFreqs && bstft.harmDbs && bstft.harmFreqs.length >= hBase + nHarm);

    for (let k = 0; k < nHarm; k++) {
      const freq = hasHarm ? bstft.harmFreqs[hBase + k] : 0;
      const db = hasHarm ? bstft.harmDbs[hBase + k] : SPECTRAL_CONFIG.DB_MIN;
      const valid = isVoiced && freq > 0;
      harmonics[k] = {
        k: k + 1,
        freq: valid ? freq : null,
        db: valid ? db : null,
        inPlotRange: valid && freq >= SPECTRAL_CONFIG.F_MIN && freq <= SPECTRAL_CONFIG.F_MAX,
        valid
      };
    }

    let spectrumDb = null;
    const nBins = bstft.numDisplayBins || 0;
    if (bstft.specU8 && nBins > 0 && bstft.specU8.length >= (idx + 1) * nBins) {
      spectrumDb = new Float32Array(nBins);
      const base = idx * nBins;
      for (let b = 0; b < nBins; b++) {
        spectrumDb[b] = u8ToDb(bstft.specU8[base + b]);
      }
    }

    return {
      index: idx,
      timeSec: idx * hopSec,
      f0: f0Val,
      f1: f1Val,
      f2: f2Val,
      voiced: isVoiced,
      isVoiced,
      harmonics,
      spectrumDb,
      binMin: bstft.binMin,
      freqStep: bstft.freqStep
    };
  }

  function setAnalysisResult(result) {
    state.analysis = {
      ready: true,
      segment: result.segment || null,
      metrics: result.metrics || createEmptyAnalysis().metrics,
      diagnostics: result.diagnostics || null,
      snapshot: result.snapshot || null
    };
    state.session.currentSnapshot = result.snapshot || null;
    emit('analysis:complete', state.analysis);
  }

  function setBaselineSnapshot(snapshot, stftOverride = null, canonicalOverride = null) {
    if (!snapshot) {
      state.session.baselineSnapshot = null;
      state.session.baselineStft = null;
      state.session.baselineCanonical = null;
      state.session.baselineLabel = '';
      state.session.fatigueReport = null;
      state.session.comparisonResult = null;
      state.session.phase = 'NONE';
      state.ui.compareMode = false;
      state.ui.comparisonDrawerOpen = false;
      state.ui.spectrogramMode = 'auto';
      state.capture.basalTimeScale = createTimeScale(0);
      state.capture.basalCursorTime = 0.0;
    } else {
      const clonedSpectral = snapshot.spectral
        ? {
            ...snapshot.spectral,
            ...(snapshot.spectral.fftAvgDb
              ? { fftAvgDb: new Float32Array(snapshot.spectral.fftAvgDb) }
              : {})
          }
        : undefined;

      state.session.baselineSnapshot = {
        ...snapshot,
        role: 'baseline',
        ...(clonedSpectral ? { spectral: clonedSpectral } : {})
      };

      const label =
        snapshot.provenance?.displayName ||
        snapshot.provenance?.fileName ||
        snapshot.provenance?.recordId ||
        snapshot.deviceLabel ||
        'BASAL';

      const canonSamples = canonicalOverride?.samples?.workingMono || canonicalOverride?.workingMono || null;
      const canonFs =
        canonicalOverride?.originalSampleRate ||
        canonicalOverride?.sampleRate ||
        snapshot.sampleRate ||
        0;
      const canonDur =
        Number.isFinite(canonicalOverride?.durationSeconds) && canonicalOverride.durationSeconds > 0
          ? canonicalOverride.durationSeconds
          : canonSamples && canonFs > 0
            ? canonSamples.length / canonFs
            : snapshot.provenance?.durationSeconds ?? snapshot.segment?.recordedDurationSec ?? 0;
      state.session.baselineCanonical =
        canonSamples && canonSamples.length > 0 && canonFs > 0
          ? {
              workingMono: canonSamples,
              sampleRate: canonFs,
              durationSeconds: canonDur,
              label
            }
          : null;

      const sourceStft = stftOverride || state.stft;
      const baseDurCandidate =
        snapshot.provenance?.durationSeconds ??
        snapshot.segment?.recordedDuration ??
        snapshot.segment?.recordedDurationSec ??
        (stftOverride && Number.isFinite(stftOverride.recordedDuration)
          ? stftOverride.recordedDuration
          : null) ??
        (state.capture.postTimeScale.totalDurationSec > 0
          ? state.capture.postTimeScale.totalDurationSec
          : null) ??
        (state.audio.recordedDuration > 0 ? state.audio.recordedDuration : 0);
      const baseDur = Number.isFinite(baseDurCandidate) && baseDurCandidate > 0 ? baseDurCandidate : 0;

      const resolvedDuration =
        snapshot.segment?.recordedDuration ??
        snapshot.segment?.recordedDurationSec ??
        (stftOverride && Number.isFinite(stftOverride.recordedDuration)
          ? stftOverride.recordedDuration
          : baseDur > 0
            ? baseDur
            : undefined);

      // Origen y fin del bloque STFT cargado (NO el subsegmento estacionario analizado)
      const baseSegStart = Number.isFinite(state.capture.postTimeScale?.segmentStartSec)
        ? state.capture.postTimeScale.segmentStartSec
        : Number.isFinite(snapshot.segment?.segmentOffsetSec)
          ? snapshot.segment.segmentOffsetSec
          : Number.isFinite(state.source.activeSegmentStartSec)
            ? state.source.activeSegmentStartSec
            : 0;
      const baseSegEnd =
        Number.isFinite(state.capture.postTimeScale?.segmentEndSec) &&
        state.capture.postTimeScale.segmentEndSec > baseSegStart
          ? state.capture.postTimeScale.segmentEndSec
          : Number.isFinite(state.source.activeSegmentEndSec) &&
              state.source.activeSegmentEndSec > baseSegStart
            ? state.source.activeSegmentEndSec
            : Math.min(baseDur, baseSegStart + AUDIO_CONFIG.DURATION_SEC);

      const baselineStft = cloneStftSnapshot(sourceStft, {
        recordedDuration: resolvedDuration,
        segmentStartSec: baseSegStart,
        segmentEndSec: baseSegEnd,
        referenceF0Hz:
          Number.isFinite(snapshot.f0?.medianHz) && snapshot.f0.medianHz > 0
            ? snapshot.f0.medianHz
            : Number.isFinite(snapshot.f0?.meanHz) && snapshot.f0.meanHz > 0
              ? snapshot.f0.meanHz
              : null,
        takeId: snapshot.takeId ?? state.capture.sessionId,
        label,
        subjectId: snapshot.provenance?.subjectId ?? snapshot.subjectId ?? null,
        sourceType: snapshot.provenance?.sourceType ?? state.source.sourceType,
        audioId: snapshot.provenance?.audioId ?? null,
        recordedAt: snapshot.provenance?.recordedAt ?? null,
        analyzedAt: snapshot.analyzedAt ?? snapshot.timestamp ?? new Date().toISOString()
      });

      const finalBaseDur =
        baseDur > 0
          ? baseDur
          : baselineStft && Number.isFinite(baselineStft.recordedDuration)
            ? baselineStft.recordedDuration
            : 0;
      const basalTs = createTimeScale(finalBaseDur, {
        segmentStartSec: baseSegStart,
        segmentEndSec: baseSegEnd > 0 ? baseSegEnd : finalBaseDur
      });
      state.capture.basalTimeScale = basalTs;
      const autoBasalCursor = baselineStft
        ? findBestActiveTimeFromStft(baselineStft, finalBaseDur, baseSegStart)
        : (Number.isFinite(snapshot.segment?.startSec) && Number.isFinite(snapshot.segment?.endSec)
          ? (snapshot.segment.startSec + snapshot.segment.endSec) * 0.5
          : Math.min(finalBaseDur, state.capture.cursorTime));
      state.capture.basalCursorTime = Math.max(0, Math.min(finalBaseDur, autoBasalCursor));
      if (baselineStft) {
        baselineStft.timeScale = basalTs;
      }

      state.session.baselineStft = baselineStft;
      state.session.baselineLabel = baselineStft?.label || snapshot.provenance?.displayName || 'BASAL';
      state.session.phase = 'BASAL_CAPTURED';
      state.session.fatigueReport = null;
      state.session.comparisonResult = null;
    }
    emit('session:updated', state.session);
  }

  function setFatigueReport(report) {
    state.session.fatigueReport = report;
    if (report && state.session.baselineSnapshot) {
      state.session.phase = 'POST_COMPARING';
    }
    emit('session:updated', state.session);
  }

  function setComparisonResult(comparisonResult, options = {}) {
    state.session.comparisonResult = comparisonResult || null;
    if (comparisonResult?.iafReport) {
      state.session.fatigueReport = comparisonResult.iafReport;
    }
    if (comparisonResult && state.session.baselineSnapshot) {
      state.session.phase = 'POST_COMPARING';
    }
    if (comparisonResult && options.recordHistory !== false) {
      const entry = {
        comparisonId: comparisonResult.comparisonId ?? null,
        comparedAt: comparisonResult.comparedAt ?? new Date().toISOString(),
        baselineLabel:
          comparisonResult.baselineLabel ??
          comparisonResult.baseline?.displayName ??
          comparisonResult.baseline?.label ??
          state.session.baselineLabel ??
          'BASAL',
        postLabel:
          comparisonResult.postLabel ??
          comparisonResult.post?.displayName ??
          comparisonResult.post?.label ??
          state.session.currentSnapshot?.provenance?.displayName ??
          state.session.currentSnapshot?.provenance?.fileName ??
          'POST',
        baselineSubjectId:
          comparisonResult.baselineSubjectId ??
          comparisonResult.baseline?.subjectId ??
          state.session.baselineStft?.subjectId ??
          state.session.baselineSnapshot?.provenance?.subjectId ??
          null,
        postSubjectId:
          comparisonResult.postSubjectId ??
          comparisonResult.post?.subjectId ??
          state.session.currentSnapshot?.provenance?.subjectId ??
          null,
        overallResult: comparisonResult.overallResult ?? null,
        rows: Array.isArray(comparisonResult.rows)
          ? comparisonResult.rows.map((row) => (row && typeof row === 'object' ? { ...row } : row))
          : [],
        warnings: Array.isArray(comparisonResult.warnings)
          ? comparisonResult.warnings.map((w) => (w && typeof w === 'object' ? { ...w } : w))
          : [],
        iafScore:
          comparisonResult.iafScore ??
          comparisonResult.overallResult?.iafScore ??
          comparisonResult.iafReport?.iafScore ??
          comparisonResult.iafReport?.score ??
          null,
        level:
          comparisonResult.level ??
          comparisonResult.overallResult?.level ??
          comparisonResult.iafReport?.level ??
          null,
        confidence:
          comparisonResult.confidence ??
          comparisonResult.overallResult?.confidence ??
          comparisonResult.iafReport?.confidence ??
          null,
        conclusive: Boolean(
          comparisonResult.conclusive ??
            comparisonResult.overallResult?.conclusive ??
            comparisonResult.iafReport?.conclusive ??
            false
        ),
        comparisonResult
      };

      const prevTop = state.session.comparisonHistory[0];
      const isConsecutiveDuplicate =
        entry.comparisonId !== null &&
        entry.comparisonId !== undefined &&
        entry.comparisonId !== '' &&
        prevTop?.comparisonId === entry.comparisonId;

      if (!isConsecutiveDuplicate) {
        state.session.comparisonHistory = [
          entry,
          ...state.session.comparisonHistory
        ].slice(0, MAX_COMPARISON_HISTORY);
      }
    }
    emit('session:updated', state.session);
  }

  function clearComparison({ clearBaseline = false } = {}) {
    state.session.fatigueReport = null;
    state.session.comparisonResult = null;
    state.session.healthyReference = null;
    state.session.deviationReport = null;
    state.ui.compareMode = false;
    state.ui.comparisonDrawerOpen = false;
    state.ui.spectrogramMode = 'auto';

    if (clearBaseline === true) {
      state.session.baselineSnapshot = null;
      state.session.baselineStft = null;
      state.session.baselineCanonical = null;
      state.session.baselineLabel = '';
      state.session.pairingInfo = null;
      state.session.phase = 'NONE';
      state.capture.basalTimeScale = createTimeScale(0);
      state.capture.basalCursorTime = 0.0;
    } else {
      state.session.phase = state.session.baselineSnapshot ? 'BASAL_CAPTURED' : 'NONE';
    }

    emit('session:updated', state.session);
    emit('ui:changed', state.ui);
  }

  function setPairingInfo(info) {
    state.session.pairingInfo = info && typeof info === 'object' ? { ...info } : null;
    emit('session:updated', state.session);
  }

  function setHealthyReference(reference) {
    state.session.healthyReference =
      reference && typeof reference === 'object' ? reference : null;
    emit('session:updated', state.session);
  }

  function setDeviationReport(report) {
    if (report && typeof report === 'object') {
      state.session.deviationReport = report;
      if (report.healthyReference !== undefined) {
        state.session.healthyReference = report.healthyReference;
      } else if (report.reference !== undefined) {
        state.session.healthyReference = report.reference;
      } else if (report.resolution !== undefined) {
        state.session.healthyReference = report.resolution;
      } else if (report.profile !== undefined) {
        state.session.healthyReference = report.profile;
      }
    } else {
      state.session.deviationReport = null;
      state.session.healthyReference = null;
    }
    emit('session:updated', state.session);
  }

  function setSpectrogramMode(mode) {
    if (!VALID_SPECTROGRAM_MODES.has(mode)) return false;
    state.ui.spectrogramMode = mode;
    emit('ui:changed', state.ui);
    return true;
  }

  function setVisibleHarmonics(count) {
    const n = Number(count);
    if (!SPECTRAL_CONFIG.HARMONIC_OPTIONS.includes(n)) return false;
    state.ui.visibleHarmonics = n;
    // Seleccionar N armónicos activa inmediatamente el acercamiento armónico vertical
    state.ui.freqScaleMode = 'harmonic';
    emit('ui:changed', state.ui);
    return true;
  }

  function setFreqScaleMode(mode) {
    if (!VALID_FREQ_SCALE_MODES.has(mode)) return false;
    state.ui.freqScaleMode = mode;
    emit('ui:changed', state.ui);
    return true;
  }

  function resolveReferenceF0(target = 'post') {
    if (target === 'basal') {
      const bSnapF0 = state.session.baselineSnapshot?.f0;
      if (Number.isFinite(bSnapF0?.medianHz) && bSnapF0.medianHz > 0) return bSnapF0.medianHz;
      if (Number.isFinite(bSnapF0?.meanHz) && bSnapF0.meanHz > 0) return bSnapF0.meanHz;
      const bStft = state.session.baselineStft;
      if (bStft) {
        if (!Number.isFinite(bStft.referenceF0Hz) || bStft.referenceF0Hz <= 0) {
          bStft.referenceF0Hz = extractReferenceF0FromTrack(
            bStft.f0Track,
            bStft.voicedTrack,
            bStft.frameCount
          );
        }
        if (Number.isFinite(bStft.referenceF0Hz) && bStft.referenceF0Hz > 0) {
          return bStft.referenceF0Hz;
        }
        // Si no hubo suficientes tramas sonoras para mediana global, revisar cualquier trama sonora real
        if (bStft.f0Track && bStft.frameCount > 0) {
          for (let i = 0; i < bStft.frameCount; i++) {
            const v = bStft.f0Track[i];
            if (Number.isFinite(v) && v >= 55 && v <= 650) {
              bStft.referenceF0Hz = v;
              return v;
            }
          }
        }
      }
      // Respaldo visual de escala: si BASAL no tuvo F0 detectable (ej. consonante sorda muy breve),
      // usar la F0 de POST para que ambos espectrogramas respondan al selector de armónicos H1..HN
      return resolveReferenceF0('post');
    }

    const aSnapF0 = state.analysis?.ready ? state.analysis.snapshot?.f0 : null;
    if (Number.isFinite(aSnapF0?.medianHz) && aSnapF0.medianHz > 0) return aSnapF0.medianHz;
    if (Number.isFinite(aSnapF0?.meanHz) && aSnapF0.meanHz > 0) return aSnapF0.meanHz;

    const stft = state.stft;
    if (stft && stft.frameCount > 0) {
      if (stft.cachedMedianF0Frames !== stft.frameCount) {
        stft.cachedMedianF0 = extractReferenceF0FromTrack(
          stft.f0Track,
          stft.voicedTrack,
          stft.frameCount
        );
        stft.cachedMedianF0Frames = stft.frameCount;
      }
      if (Number.isFinite(stft.cachedMedianF0) && stft.cachedMedianF0 > 0) {
        return stft.cachedMedianF0;
      }
    }

    if (Number.isFinite(state.capture.windowMeanF0) && state.capture.windowMeanF0 > 0) {
      return state.capture.windowMeanF0;
    }
    return null;
  }

  function getAdaptiveFreqRange(target = 'post') {
    const f0Hz = resolveReferenceF0(target);
    return computeHarmonicFreqRange({
      f0Hz,
      visibleHarmonics: state.ui.visibleHarmonics,
      mode: state.ui.freqScaleMode,
      fullMin: SPECTRAL_CONFIG.F_MIN,
      fullMax: SPECTRAL_CONFIG.F_MAX
    });
  }

  function syncLivePostDuration(recordedSec) {
    const dur = Number.isFinite(recordedSec) && recordedSec > 0 ? recordedSec : 0;
    const prev = state.capture.postTimeScale;
    if (!prev || prev.mode === 'auto' || prev.totalDurationSec <= 0) {
      state.capture.postTimeScale = createTimeScale(dur, {
        segmentStartSec: 0,
        segmentEndSec: dur
      });
    } else {
      state.capture.postTimeScale = clampTimeScale({
        ...prev,
        totalDurationSec: dur,
        segmentEndSec: Math.max(prev.segmentEndSec, dur)
      });
    }
    return state.capture.postTimeScale;
  }

  function updateTimeScale(action, payload = {}) {
    const target =
      payload && (payload.target === 'basal' || payload.target === 'both' || payload.target === 'post')
        ? payload.target
        : 'post';

    const applyAction = (ts, which) => {
      switch (action) {
        case 'auto':
          return fitAutoTimeScale(ts);
        case 'restore':
          return restoreTimeScale(ts);
        case 'zoomIn': {
          const factor =
            Number.isFinite(payload.factor) && payload.factor > 0 && payload.factor < 1
              ? payload.factor
              : 0.65;
          return zoomTimeScale(ts, factor, payload.anchorSec ?? null);
        }
        case 'zoomOut': {
          const factor =
            Number.isFinite(payload.factor) && payload.factor > 1 ? payload.factor : 1.54;
          return zoomTimeScale(ts, factor, payload.anchorSec ?? null);
        }
        case 'fitSelection': {
          let selStart = Number.isFinite(payload.startSec) ? payload.startSec : null;
          let selEnd = Number.isFinite(payload.endSec) ? payload.endSec : null;
          if (selStart === null || selEnd === null || selEnd <= selStart) {
            if (which === 'basal') {
              const bSeg = state.session.baselineSnapshot?.segment;
              const bs = Number.isFinite(bSeg?.globalStartSec) ? bSeg.globalStartSec : bSeg?.startSec;
              const be = Number.isFinite(bSeg?.globalEndSec) ? bSeg.globalEndSec : bSeg?.endSec;
              if (Number.isFinite(bs) && Number.isFinite(be) && be > bs) {
                selStart = bs;
                selEnd = be;
              }
            } else {
              const aSeg = state.analysis?.segment;
              const as = Number.isFinite(aSeg?.globalStartSec) ? aSeg.globalStartSec : aSeg?.startSec;
              const ae = Number.isFinite(aSeg?.globalEndSec) ? aSeg.globalEndSec : aSeg?.endSec;
              if (Number.isFinite(as) && Number.isFinite(ae) && ae > as) {
                selStart = as;
                selEnd = ae;
              } else if (
                Number.isFinite(state.source.activeSegmentStartSec) &&
                Number.isFinite(state.source.activeSegmentEndSec) &&
                state.source.activeSegmentEndSec > state.source.activeSegmentStartSec
              ) {
                selStart = state.source.activeSegmentStartSec;
                selEnd = state.source.activeSegmentEndSec;
              }
            }
          }
          return fitSelectionTimeScale(ts, selStart, selEnd, payload.padFrac ?? 0.08);
        }
        case 'panDelta':
          return panTimeScaleByDelta(ts, payload.deltaSec ?? 0);
        case 'panRatio':
          return panTimeScaleToRatio(ts, payload.ratio ?? payload.ratio01 ?? 0);
        case 'setRange': {
          const start = Number.isFinite(payload.startSec) ? payload.startSec : ts.viewStartSec;
          const end = Number.isFinite(payload.endSec) ? payload.endSec : ts.viewEndSec;
          const next = clampTimeScale({ ...ts, viewStartSec: start, viewEndSec: end, mode: 'manual' });
          if (next.totalDurationSec > 0 && next.viewEndSec - next.viewStartSec >= next.totalDurationSec - 1e-4) {
            return fitAutoTimeScale(next);
          }
          return next;
        }
        default:
          return ts;
      }
    };

    if (target === 'post' || target === 'both') {
      state.capture.postTimeScale = applyAction(state.capture.postTimeScale, 'post');
    }
    if (target === 'basal' || target === 'both') {
      state.capture.basalTimeScale = applyAction(state.capture.basalTimeScale, 'basal');
      if (state.session.baselineStft) {
        state.session.baselineStft.timeScale = state.capture.basalTimeScale;
      }
    }

    emit('timescale:changed', {
      target,
      action,
      postTimeScale: state.capture.postTimeScale,
      basalTimeScale: state.capture.basalTimeScale
    });
    emit('ui:changed', state.ui);

    return {
      postTimeScale: state.capture.postTimeScale,
      basalTimeScale: state.capture.basalTimeScale
    };
  }

  function setComparisonDrawerOpen(open) {
    state.ui.comparisonDrawerOpen = Boolean(open);
    emit('ui:changed', state.ui);
  }

  function setCognitive(statusTag, message, tooltip = '') {
    state.ui.cognitiveStatus = statusTag;
    state.ui.cognitiveMsg = message;
    state.ui.cognitiveTooltip = tooltip || message;
    emit('ui:changed', state.ui);
  }

  function setCanonicalAudio(canonicalAudio, segmentStartSec = 0.0, segmentEndSec = null) {
    state.source.canonicalAudio = canonicalAudio || null;
    if (canonicalAudio) {
      state.source.sourceType = canonicalAudio.sourceType || 'file';
      state.source.channelPolicy = canonicalAudio.samples?.channelPolicy || 'mono-native';
      const dur = Number.isFinite(canonicalAudio.durationSeconds) ? canonicalAudio.durationSeconds : 0;
      const start = Math.max(0, Math.min(dur, segmentStartSec || 0));
      const end = Number.isFinite(segmentEndSec)
        ? Math.max(start, Math.min(dur, segmentEndSec))
        : Math.min(dur, start + AUDIO_CONFIG.DURATION_SEC);
      state.source.activeSegmentStartSec = start;
      state.source.activeSegmentEndSec = end;
      state.capture.postTimeScale = createTimeScale(dur, {
        segmentStartSec: start,
        segmentEndSec: end
      });
    } else {
      state.source.activeSegmentStartSec = 0.0;
      state.source.activeSegmentEndSec = 0.0;
      state.capture.postTimeScale = createTimeScale(0);
    }
    emit('source:updated', state.source);
  }

  function setActiveSegment(startSec, endSec) {
    const dur = state.source.canonicalAudio?.durationSeconds ?? state.audio.recordedDuration;
    const s = Math.max(0, Math.min(dur, startSec));
    const e = Math.max(s, Math.min(dur, endSec));
    state.source.activeSegmentStartSec = s;
    state.source.activeSegmentEndSec = e;
    if (state.capture.postTimeScale.totalDurationSec > 0) {
      state.capture.postTimeScale = clampTimeScale({
        ...state.capture.postTimeScale,
        segmentStartSec: s,
        segmentEndSec: e
      });
    }
    emit('source:updated', state.source);
  }

  function setDatabaseState({
    connected,
    providerName,
    catalog,
    error,
    serverPaginated,
    totalRecords,
    totalMatches,
    offset,
    limit,
    group,
    role,
    query,
    groups,
    loading
  } = {}) {
    if (connected !== undefined) state.source.dbConnected = Boolean(connected);
    if (providerName !== undefined) state.source.dbProviderName = String(providerName);
    if (Array.isArray(catalog)) state.source.dbCatalog = catalog;
    if (error !== undefined) state.source.dbError = error;
    if (serverPaginated !== undefined) state.source.dbServerPaginated = Boolean(serverPaginated);
    if (totalRecords !== undefined) state.source.dbTotalRecords = Number(totalRecords) || 0;
    if (totalMatches !== undefined) state.source.dbTotalMatches = Number(totalMatches) || 0;
    if (offset !== undefined) state.source.dbOffset = Math.max(0, Number(offset) || 0);
    if (limit !== undefined) state.source.dbLimit = Math.max(1, Number(limit) || 50);
    if (group !== undefined) state.source.dbGroup = String(group || 'all');
    if (role !== undefined) state.source.dbRole = String(role || 'all');
    if (query !== undefined) state.source.dbQuery = String(query ?? '');
    if (Array.isArray(groups)) state.source.dbGroups = groups;
    if (loading !== undefined) state.source.dbLoading = Boolean(loading);
    emit('db:updated', state.source);
  }

  return {
    state,
    on,
    emit,
    setStatus,
    beginNewSession,
    appendStftBatch,
    getSpecWindow,
    recomputeWindowMeanF0,
    findBestActiveTimeFromStft,
    setCursorTime,
    setBasalCursorTime,
    getFrameAt,
    getBasalFrameAt,
    setAnalysisResult,
    setBaselineSnapshot,
    setFatigueReport,
    setComparisonResult,
    clearComparison,
    setPairingInfo,
    setHealthyReference,
    setDeviationReport,
    setSpectrogramMode,
    setVisibleHarmonics,
    setFreqScaleMode,
    getAdaptiveFreqRange,
    syncLivePostDuration,
    updateTimeScale,
    setComparisonDrawerOpen,
    setCognitive,
    setCanonicalAudio,
    setActiveSegment,
    setDatabaseState
  };
}

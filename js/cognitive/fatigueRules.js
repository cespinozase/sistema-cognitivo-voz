/**
 * Motor cognitivo de reglas acústicas para el Índice Acústico de Fatiga (IAF: 0–100).
 * Indicador compuesto heurístico exploratorio, 100 % determinista, NO diagnóstico.
 * Plan Maestro v1.4 — Secciones 4.4.1 y 4.5 — Agente 5 (Análisis Cognitivo).
 */
import {
  AUDIO_CONFIG,
  FORMANT_CONFIG,
  IAF_CONFIG,
  VALIDITY_THRESHOLDS
} from '../config/constants.js';
import { compareAcquisitionProvenance } from '../audio/audioMetadata.js';
import {
  ACOUSTIC_ANALYSIS_MODES,
  resolveAcousticAnalysisMode
} from '../audio/basalPostLinker.js';

const CONFIDENCE_RANK = Object.freeze({
  NULA: 0,
  BAJA: 1,
  MEDIA: 2,
  ALTA: 3
});

const RANK_TO_CONFIDENCE = Object.freeze(['NULA', 'BAJA', 'MEDIA', 'ALTA']);

const BLOCKING_PRIORITY = Object.freeze([
  'MISSING_SNAPSHOT',
  'SUBJECT_MISMATCH',
  'UNSUPPORTED_LOW_SAMPLE_RATE',
  'CLIPPING',
  'RECORDING_TOO_SHORT',
  'TOO_QUIET',
  'LOW_SNR',
  'SHORT_VOICED',
  'INSUFFICIENT_CYCLES',
  'NON_STATIONARY_SEGMENT',
  'EXCESSIVE_APERIODICITY',
  'INSUFFICIENT_METRICS',
  'VOWEL_MISMATCH'
]);

const KNOWN_BLOCKING_FLAGS = new Set(BLOCKING_PRIORITY);

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function linearRamp(x, lo, hi) {
  if (!isFiniteNum(x) || x <= lo) return 0;
  if (x >= hi) return 1;
  return (x - lo) / (hi - lo);
}

function minConfidence(a, b) {
  const ra = CONFIDENCE_RANK[a] ?? 0;
  const rb = CONFIDENCE_RANK[b] ?? 0;
  return RANK_TO_CONFIDENCE[Math.min(ra, rb)];
}

function addUnique(list, item) {
  if (item && !list.includes(item)) list.push(item);
}

function pickPrimaryBlockingReason(blockingFlags) {
  for (const code of BLOCKING_PRIORITY) {
    if (blockingFlags.includes(code)) return code;
  }
  return blockingFlags[0] || null;
}

function extractFormantPair(snapshot) {
  const f = snapshot?.formants;
  if (!f) return { f1: null, f2: null, f3: null };
  const f1 = isFiniteNum(f.f1Hz) ? f.f1Hz : (isFiniteNum(f.f1) ? f.f1 : null);
  const f2 = isFiniteNum(f.f2Hz) ? f.f2Hz : (isFiniteNum(f.f2) ? f.f2 : null);
  const f3 = isFiniteNum(f.f3Hz) ? f.f3Hz : (isFiniteNum(f.f3) ? f.f3 : null);
  return { f1, f2, f3 };
}

function estimateVowelFromFormants(f1, f2) {
  if (!isFiniteNum(f1) || !isFiniteNum(f2)) return null;
  const { scaleF1, scaleF2 } = FORMANT_CONFIG.SCHWA_REF;
  let bestSym = null;
  let bestDist = Infinity;
  for (const ref of FORMANT_CONFIG.VOWEL_REFS) {
    const d = Math.hypot((f1 - ref.f1) / scaleF1, (f2 - ref.f2) / scaleF2);
    if (d < bestDist) {
      bestDist = d;
      bestSym = ref.sym;
    }
  }
  return bestSym;
}

function extractVowel(snapshot) {
  const explicit = snapshot?.formants?.estimatedVowel;
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return explicit.trim();
  }
  const { f1, f2 } = extractFormantPair(snapshot);
  return estimateVowelFromFormants(f1, f2);
}

function extractSchwaDistance(snapshot) {
  const explicit = snapshot?.formants?.schwaDistNorm;
  if (isFiniteNum(explicit) && explicit >= 0) return explicit;
  const { f1, f2 } = extractFormantPair(snapshot);
  if (!isFiniteNum(f1) || !isFiniteNum(f2)) return null;
  const { f1: sF1, f2: sF2, scaleF1, scaleF2 } = FORMANT_CONFIG.SCHWA_REF;
  return Math.hypot((f1 - sF1) / scaleF1, (f2 - sF2) / scaleF2);
}

function extractF0ReferenceHz(snapshot) {
  const f0 = snapshot?.f0;
  if (!f0) return null;
  if (isFiniteNum(f0.medianHz) && f0.medianHz > 0) return f0.medianHz;
  if (isFiniteNum(f0.meanHz) && f0.meanHz > 0) return f0.meanHz;
  return null;
}

function extractSdF0Semitones(snapshot) {
  const f0 = snapshot?.f0;
  if (!f0) return null;
  if (isFiniteNum(f0.sdSemitones) && f0.sdSemitones >= 0) return f0.sdSemitones;
  if (isFiniteNum(f0.sdHz) && f0.sdHz >= 0 && isFiniteNum(f0.meanHz) && f0.meanHz > 0) {
    return (12 * (f0.sdHz / f0.meanHz)) / Math.LN2;
  }
  return null;
}

function extractRecordedDuration(snapshot) {
  const seg = snapshot?.segment;
  const q = snapshot?.quality;
  if (isFiniteNum(seg?.recordedDuration)) return seg.recordedDuration;
  if (isFiniteNum(seg?.recordedDurationSec)) return seg.recordedDurationSec;
  if (isFiniteNum(q?.recordedDuration)) return q.recordedDuration;
  if (isFiniteNum(snapshot?.recordedDuration)) return snapshot.recordedDuration;
  return null;
}

function extractVoicedDuration(snapshot) {
  const seg = snapshot?.segment;
  if (isFiniteNum(seg?.voicedDurationSec)) return seg.voicedDurationSec;
  if (isFiniteNum(seg?.durationSec)) return seg.durationSec;
  if (isFiniteNum(seg?.startSec) && isFiniteNum(seg?.endSec)) {
    return Math.max(0, seg.endSec - seg.startSec);
  }
  return null;
}

function extractValidCycles(snapshot) {
  if (isFiniteNum(snapshot?.segment?.validCycles)) return snapshot.segment.validCycles;
  if (isFiniteNum(snapshot?.perturbation?.validCycles)) return snapshot.perturbation.validCycles;
  if (isFiniteNum(snapshot?.perturbation?.validCyclePairs)) return snapshot.perturbation.validCyclePairs;
  return null;
}

function extractRejectedPairRatio(snapshot) {
  if (isFiniteNum(snapshot?.segment?.rejectedPairRatio)) return snapshot.segment.rejectedPairRatio;
  if (isFiniteNum(snapshot?.perturbation?.rejectedPairRatio)) return snapshot.perturbation.rejectedPairRatio;
  return null;
}

function extractDeviceLabel(snapshot) {
  const raw = snapshot?.deviceLabel ?? snapshot?.audio?.deviceLabel ?? snapshot?.quality?.deviceLabel ?? '';
  return typeof raw === 'string' ? raw.trim() : '';
}

function extractSubjectId(snapshot) {
  const raw =
    snapshot?.provenance?.subjectId ??
    snapshot?.subjectId ??
    snapshot?.provenance?.dbMetadata?.subjectId ??
    null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (isFiniteNum(raw)) return String(raw);
  return null;
}

function resolveSnapshotAnalysisMode(snapshot, options = {}) {
  if (
    options?.analysisMode === ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED ||
    options?.analysisMode === ACOUSTIC_ANALYSIS_MODES.SUSTAINED_VOWEL
  ) {
    return options.analysisMode;
  }
  const prov = snapshot?.provenance;
  if (prov && (prov.recordId || prov.corpus)) {
    return resolveAcousticAnalysisMode({
      snapshot,
      recordId: prov.recordId || null,
      fileName: prov.fileName || null,
      metadata: prov
    }).mode;
  }
  return ACOUSTIC_ANALYSIS_MODES.SUSTAINED_VOWEL;
}

/**
 * Compuerta de validez estricta sobre un VoiceSnapshot (Sección 4.4.1, VALIDITY_THRESHOLDS).
 * En MODO HABLA / PALABRA (`SPEECH_ARTICULATED`), relaja únicamente bloqueos de estacionariedad
 * cuando CPPS o F0 válido están disponibles, preservando intactas las compuertas de SNR, clipping, nivel y duración.
 * @param {object} snapshot
 * @param {{ analysisMode?: string }} [options={}]
 * @returns {{ grade: 'OK'|'WARN'|'INVALID', confidence: 'ALTA'|'MEDIA'|'BAJA'|'NULA', flags: string[], blockingReason: string|null, analysisMode?: string }}
 */
export function evaluateQualityGate(snapshot, options = {}) {
  if (!snapshot || typeof snapshot !== 'object') {
    return {
      grade: 'INVALID',
      confidence: 'NULA',
      flags: ['MISSING_SNAPSHOT'],
      blockingReason: 'MISSING_SNAPSHOT'
    };
  }

  const analysisMode = resolveSnapshotAnalysisMode(snapshot, options);
  const isSpeechMode = analysisMode === ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED;
  const flags = [];
  const blockingFlags = [];
  const warnFlags = [];
  let confidence = 'ALTA';

  const q = snapshot.quality || {};
  const seg = snapshot.segment || {};
  const pert = snapshot.perturbation || {};
  const f0 = snapshot.f0 || {};

  // Conservar banderas previas emitidas por adquisición/DSP
  if (Array.isArray(q.flags)) {
    for (const fl of q.flags) {
      if (typeof fl === 'string' && fl.length > 0) {
        addUnique(flags, fl);
      }
    }
  }

  // 1. Frecuencia de muestreo mínima soportada
  const fs = snapshot.sampleRate ?? q.sampleRate;
  if (isFiniteNum(fs) && fs > 0 && fs < AUDIO_CONFIG.MIN_SUPPORTED_FS) {
    addUnique(flags, 'UNSUPPORTED_LOW_SAMPLE_RATE');
    addUnique(blockingFlags, 'UNSUPPORTED_LOW_SAMPLE_RATE');
  }

  // 2. Duración mínima de grabación (>= 0.80 s)
  const recordedDur = extractRecordedDuration(snapshot);
  if (isFiniteNum(recordedDur) && recordedDur < VALIDITY_THRESHOLDS.MIN_RECORDING_SEC) {
    addUnique(flags, 'RECORDING_TOO_SHORT');
    addUnique(blockingFlags, 'RECORDING_TOO_SHORT');
  }

  // 3. Núcleo estacionario sonoro (>= 0.35 s INVALID; < 0.80 s WARN)
  const voicedDur = extractVoicedDuration(snapshot);
  const minVoicedWithTolerance =
    VALIDITY_THRESHOLDS.MIN_CORE_VOICED_SEC * VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_PERTURB;
  if (isFiniteNum(voicedDur)) {
    const segDur = isFiniteNum(seg.durationSec) ? seg.durationSec : voicedDur;
    const validCoreBySpan =
      segDur >= VALIDITY_THRESHOLDS.MIN_CORE_VOICED_SEC - 0.005 &&
      voicedDur >= minVoicedWithTolerance;
    if (!validCoreBySpan && voicedDur < VALIDITY_THRESHOLDS.MIN_CORE_VOICED_SEC) {
      addUnique(flags, 'SHORT_VOICED');
      addUnique(blockingFlags, 'SHORT_VOICED');
    } else if (voicedDur < VALIDITY_THRESHOLDS.HIGH_CONF_VOICED_SEC) {
      addUnique(flags, 'SHORT_VOICED');
      addUnique(warnFlags, 'SHORT_VOICED');
      confidence = minConfidence(confidence, 'MEDIA');
    }
  }

  // 4. Pares de ciclos glóticos (>= 20 INVALID; 20–39 confianza MEDIA)
  const validCycles = extractValidCycles(snapshot);
  if (isFiniteNum(validCycles)) {
    if (validCycles < VALIDITY_THRESHOLDS.MIN_CYCLES_VALID) {
      addUnique(flags, 'INSUFFICIENT_CYCLES');
      addUnique(blockingFlags, 'INSUFFICIENT_CYCLES');
    } else if (validCycles < VALIDITY_THRESHOLDS.HIGH_CONF_CYCLES) {
      confidence = minConfidence(confidence, 'MEDIA');
    }
  }

  // 5. Nivel RMS del segmento (>= -42.0 dBFS para perturbación e IAF; excepción limpia de baja ganancia y SNR óptima)
  if (isFiniteNum(q.rmsDb) && q.rmsDb < VALIDITY_THRESHOLDS.MIN_RMS_PERTURB_DB) {
    const isLowGainHighSnr =
      q.rmsDb >= -48.0 &&
      isFiniteNum(q.snrDb) &&
      q.snrDb >= VALIDITY_THRESHOLDS.SNR_OPTIMAL_DB &&
      flags.includes('LOW_RMS_HIGH_SNR');
    if (isLowGainHighSnr) {
      addUnique(flags, 'LOW_RMS_HIGH_SNR');
      addUnique(warnFlags, 'LOW_RMS_HIGH_SNR');
      confidence = minConfidence(confidence, 'MEDIA');
    } else {
      addUnique(flags, 'TOO_QUIET');
      addUnique(blockingFlags, 'TOO_QUIET');
    }
  }

  // 6. SNR estimada (< 12 dB INVALID; 12–20 dB WARN)
  if (isFiniteNum(q.snrDb)) {
    if (q.snrDb < VALIDITY_THRESHOLDS.SNR_INVALID_DB) {
      addUnique(flags, 'LOW_SNR');
      addUnique(blockingFlags, 'LOW_SNR');
    } else if (q.snrDb < VALIDITY_THRESHOLDS.SNR_WARN_DB) {
      addUnique(flags, 'LOW_SNR');
      addUnique(warnFlags, 'LOW_SNR');
      confidence = minConfidence(confidence, 'MEDIA');
    }
  }

  // 7. Clipping (> 0.5 % o >= 10 consec. INVALID; 0.1–0.5 % WARN baja confianza)
  const clipRatio = isFiniteNum(q.clippingRatio) ? q.clippingRatio : null;
  const maxConsecClips = isFiniteNum(q.maxConsecutiveClips) ? q.maxConsecutiveClips : 0;
  if (
    (clipRatio !== null && clipRatio > VALIDITY_THRESHOLDS.CLIP_INVALID_RATIO) ||
    maxConsecClips >= VALIDITY_THRESHOLDS.CLIP_INVALID_CONSECUTIVE
  ) {
    addUnique(flags, 'CLIPPING');
    addUnique(blockingFlags, 'CLIPPING');
  } else if (clipRatio !== null && clipRatio > VALIDITY_THRESHOLDS.CLIP_WARN_RATIO) {
    addUnique(flags, 'CLIPPING');
    addUnique(warnFlags, 'CLIPPING');
    confidence = minConfidence(confidence, 'BAJA');
  }

  // 8. Estabilidad / Habla conectada
  const voicedRatio = isFiniteNum(seg.voicedRatio) ? seg.voicedRatio : null;
  const cvF0 = isFiniteNum(f0.cvRobust) ? f0.cvRobust : null;
  const sdSt = extractSdF0Semitones(snapshot);
  const nonStationary =
    seg.isConnectedSpeech === true ||
    (voicedRatio !== null && voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_PERTURB) ||
    (cvF0 !== null && cvF0 > VALIDITY_THRESHOLDS.MAX_CV_F0_PERTURB) ||
    (sdSt !== null && sdSt > VALIDITY_THRESHOLDS.UNSTABLE_SD_SEMITONES);

  if (voicedRatio !== null && voicedRatio < VALIDITY_THRESHOLDS.MIN_VOICED_RATIO_CPPS) {
    addUnique(flags, 'NON_STATIONARY_SEGMENT');
    addUnique(blockingFlags, 'NON_STATIONARY_SEGMENT');
  } else if (nonStationary) {
    addUnique(flags, 'NON_STATIONARY_SEGMENT');
    addUnique(warnFlags, 'NON_STATIONARY_SEGMENT');
    confidence = minConfidence(confidence, 'MEDIA');
  }

  // 9. Saltos de periodo rechazados (> 20 % invalida Jitter/Shimmer)
  const rejRatio = extractRejectedPairRatio(snapshot);
  const hasCppsOrHnr = isFiniteNum(pert.cppsDb) || isFiniteNum(pert.hnrDb);
  if (rejRatio !== null && rejRatio > VALIDITY_THRESHOLDS.MAX_REJECTED_PAIR_RATIO) {
    addUnique(flags, 'EXCESSIVE_APERIODICITY');
    if (!hasCppsOrHnr) {
      addUnique(blockingFlags, 'EXCESSIVE_APERIODICITY');
    } else {
      addUnique(warnFlags, 'EXCESSIVE_APERIODICITY');
      confidence = minConfidence(confidence, 'BAJA');
    }
  }

  // 10. DSP del navegador activo
  const browserDspActive =
    q.browserDspDisabled === false ||
    q.dspBypassVerified === false ||
    flags.includes('BROWSER_DSP_ON');
  if (browserDspActive) {
    addUnique(flags, 'BROWSER_DSP_ON');
    addUnique(warnFlags, 'BROWSER_DSP_ON');
    confidence = minConfidence(confidence, 'MEDIA');
  }

  // 10b. Compresión con pérdida en origen (si existe bloque de procedencia o bandera upstream)
  const hasLossyProvenance =
    snapshot.provenance?.isLossy === true ||
    flags.includes('LOSSY_COMPRESSION_PRESENT');
  if (hasLossyProvenance) {
    addUnique(flags, 'LOSSY_COMPRESSION_PRESENT');
    addUnique(warnFlags, 'LOSSY_COMPRESSION_PRESENT');
    confidence = minConfidence(confidence, 'MEDIA');
  }

  // 11. Disponibilidad mínima de métricas acústicas
  const hasSpeechCoreMetric =
    isSpeechMode &&
    isFiniteNum(f0.medianHz) &&
    f0.medianHz > 0 &&
    (!isFiniteNum(voicedDur) || voicedDur >= 0.12);
  const hasAnyCoreMetric =
    isFiniteNum(pert.cppsDb) ||
    isFiniteNum(pert.hnrDb) ||
    isFiniteNum(pert.jitterLocalPct) ||
    isFiniteNum(pert.shimmerLocalPct) ||
    hasSpeechCoreMetric;
  if (!hasAnyCoreMetric) {
    addUnique(flags, 'INSUFFICIENT_METRICS');
    addUnique(blockingFlags, 'INSUFFICIENT_METRICS');
  }

  // En MODO HABLA / PALABRA, cuando existe CPPS/F0 válido y NO hay falla dura de señal,
  // la falta de núcleo vocal estacionario para Jitter/Shimmer/HNR pasa a advertencia informativa.
  if (isSpeechMode && (isFiniteNum(pert.cppsDb) || hasSpeechCoreMetric)) {
    const SPEECH_RELAXABLE_FLAGS = new Set([
      'SHORT_VOICED',
      'INSUFFICIENT_CYCLES',
      'NON_STATIONARY_SEGMENT',
      'EXCESSIVE_APERIODICITY'
    ]);
    let relaxedAny = false;
    for (let i = blockingFlags.length - 1; i >= 0; i--) {
      if (SPEECH_RELAXABLE_FLAGS.has(blockingFlags[i])) {
        addUnique(warnFlags, blockingFlags[i]);
        blockingFlags.splice(i, 1);
        relaxedAny = true;
      }
    }
    if (relaxedAny || !isFiniteNum(pert.jitterLocalPct) || !isFiniteNum(pert.hnrDb)) {
      addUnique(flags, 'SPEECH_MODE_PERTURBATION_NA');
      addUnique(warnFlags, 'SPEECH_MODE_PERTURBATION_NA');
      confidence = minConfidence(confidence, 'MEDIA');
    }
  }

  // Respetar rechazo previo explícito del pipeline upstream
  if (q.grade === 'INVALID' && blockingFlags.length === 0) {
    const inheritedBlocking = flags.find((fl) => KNOWN_BLOCKING_FLAGS.has(fl));
    if (isSpeechMode && inheritedBlocking && !isFiniteNum(pert.cppsDb) && !hasSpeechCoreMetric) {
      addUnique(blockingFlags, inheritedBlocking || 'INSUFFICIENT_METRICS');
    } else if (!isSpeechMode) {
      addUnique(blockingFlags, inheritedBlocking || 'INSUFFICIENT_METRICS');
    }
  }

  if (blockingFlags.length > 0) {
    return {
      grade: 'INVALID',
      confidence: 'NULA',
      flags,
      blockingReason: pickPrimaryBlockingReason(blockingFlags),
      analysisMode
    };
  }

  if (warnFlags.length > 0 || q.grade === 'WARN') {
    if (warnFlags.length >= 3) {
      confidence = minConfidence(confidence, 'BAJA');
    } else {
      confidence = minConfidence(confidence, 'MEDIA');
    }
    return {
      grade: 'WARN',
      confidence,
      flags,
      blockingReason: null,
      analysisMode
    };
  }

  return {
    grade: 'OK',
    confidence,
    flags,
    blockingReason: null,
    analysisMode
  };
}

/**
 * Evalúa compatibilidad entre Instantánea BASAL y POST (Sección 4.4.1).
 * @param {object} baseline
 * @param {object} post
 * @returns {{ compatible: boolean, subjectMismatch: boolean, baselineSubjectId: string|null, postSubjectId: string|null, vowelMismatch: boolean, levelMismatch: boolean, deviceChanged: boolean, flags: string[], reason: string|null }}
 */
export function evaluatePairCompatibility(baseline, post, options = {}) {
  const allowInterSubjectReference = Boolean(options?.allowInterSubjectReference);
  if (!baseline || !post) {
    return {
      compatible: false,
      subjectMismatch: false,
      interSubjectReference: false,
      baselineSubjectId: extractSubjectId(baseline),
      postSubjectId: extractSubjectId(post),
      vowelMismatch: false,
      levelMismatch: false,
      deviceChanged: false,
      flags: ['MISSING_SNAPSHOT'],
      reason: 'MISSING_SNAPSHOT',
      provenance: null,
      provenanceFlags: [],
      provenanceWarnings: [],
      confidenceCap: 'NULA'
    };
  }

  const flags = [];

  // Comparabilidad de procedencia (ADR-006): retrocompatible cuando no existe bloque `provenance`
  const provenanceCmp = compareAcquisitionProvenance(baseline, post);

  // Detección estricta de participantes distintos (solo si AMBOS subjectId existen y difieren)
  const baselineSubjectId = provenanceCmp.baselineSubjectId ?? extractSubjectId(baseline);
  const postSubjectId = provenanceCmp.postSubjectId ?? extractSubjectId(post);
  const rawSubjectMismatch = Boolean(
    provenanceCmp.subjectMismatch ||
    (baselineSubjectId &&
      postSubjectId &&
      baselineSubjectId.toLowerCase() !== postSubjectId.toLowerCase())
  );
  const interSubjectReference = Boolean(rawSubjectMismatch && allowInterSubjectReference);
  const subjectMismatch = Boolean(rawSubjectMismatch && !allowInterSubjectReference);
  if (subjectMismatch) {
    addUnique(flags, 'SUBJECT_MISMATCH');
  } else if (interSubjectReference) {
    addUnique(flags, 'INTER_SUBJECT_REFERENCE');
  }

  const fBase = extractFormantPair(baseline);
  const fPost = extractFormantPair(post);
  const vowelBase = extractVowel(baseline);
  const vowelPost = extractVowel(post);

  const hasFormants =
    isFiniteNum(fBase.f1) &&
    isFiniteNum(fPost.f1) &&
    isFiniteNum(fBase.f2) &&
    isFiniteNum(fPost.f2);

  const vowelDiffers = Boolean(vowelBase && vowelPost && vowelBase !== vowelPost);
  const formantShiftExceeds =
    hasFormants &&
    (Math.abs(fPost.f1 - fBase.f1) > VALIDITY_THRESHOLDS.VOWEL_MISMATCH_F1_HZ ||
      Math.abs(fPost.f2 - fBase.f2) > VALIDITY_THRESHOLDS.VOWEL_MISMATCH_F2_HZ);

  // Tabla 4.4.1: Vocal distinta Y (|ΔF1| > 180 o |ΔF2| > 420 Hz)
  const vowelMismatch = hasFormants ? vowelDiffers && formantShiftExceeds : vowelDiffers;
  if (vowelMismatch) {
    addUnique(flags, 'VOWEL_MISMATCH');
  }

  // Tabla 4.4.1: |ΔRMS| > 6.0 dB -> WARN (confidence: 'MEDIA')
  const rmsBase = baseline.quality?.rmsDb;
  const rmsPost = post.quality?.rmsDb;
  const levelMismatch =
    isFiniteNum(rmsBase) &&
    isFiniteNum(rmsPost) &&
    Math.abs(rmsPost - rmsBase) > VALIDITY_THRESHOLDS.LEVEL_MISMATCH_DB;
  if (levelMismatch) {
    addUnique(flags, 'LEVEL_MISMATCH');
  }

  let deviceChanged = false;
  let confidenceCap = 'ALTA';
  const effectiveProvenanceFlags = interSubjectReference
    ? (provenanceCmp.flags || []).filter((fl) => fl !== 'SUBJECT_MISMATCH')
    : (provenanceCmp.flags || []);
  const effectiveProvenanceWarnings = interSubjectReference
    ? (provenanceCmp.warnings || []).filter((w) => w?.code !== 'SUBJECT_MISMATCH')
    : (provenanceCmp.warnings || []);

  if (provenanceCmp.hasProvenance) {
    deviceChanged = provenanceCmp.deviceChanged;
    for (const fl of effectiveProvenanceFlags) {
      addUnique(flags, fl);
    }

    confidenceCap =
      interSubjectReference && provenanceCmp.recommendedMaxConfidence === 'NULA'
        ? 'MEDIA'
        : provenanceCmp.recommendedMaxConfidence;
    if (levelMismatch && (deviceChanged || provenanceCmp.factorCount >= 2)) {
      confidenceCap = minConfidence(confidenceCap, 'BAJA');
    } else if (levelMismatch) {
      confidenceCap = minConfidence(confidenceCap, 'MEDIA');
    }
  } else {
    // Comportamiento heredado exacto cuando no existe bloque `provenance`
    const devBase = extractDeviceLabel(baseline);
    const devPost = extractDeviceLabel(post);
    const fsBase = baseline.sampleRate ?? baseline.quality?.sampleRate;
    const fsPost = post.sampleRate ?? post.quality?.sampleRate;
    deviceChanged = Boolean(
      (devBase && devPost && devBase !== devPost) ||
        (isFiniteNum(fsBase) && isFiniteNum(fsPost) && Math.round(fsBase) !== Math.round(fsPost))
    );
    if (deviceChanged) {
      addUnique(flags, 'DEVICE_CHANGED');
    }

    if (levelMismatch && deviceChanged) {
      confidenceCap = 'BAJA';
    } else if (levelMismatch || deviceChanged) {
      confidenceCap = 'MEDIA';
    }
  }

  if (subjectMismatch) {
    confidenceCap = 'NULA';
  } else if (interSubjectReference) {
    confidenceCap = minConfidence(confidenceCap, 'MEDIA');
  }

  const compatible = !subjectMismatch && !vowelMismatch;
  const reason = subjectMismatch ? 'SUBJECT_MISMATCH' : (vowelMismatch ? 'VOWEL_MISMATCH' : null);

  return {
    compatible,
    subjectMismatch,
    interSubjectReference,
    baselineSubjectId,
    postSubjectId,
    vowelMismatch,
    levelMismatch,
    deviceChanged,
    flags,
    reason,
    provenance: provenanceCmp,
    provenanceFlags: effectiveProvenanceFlags,
    provenanceWarnings: effectiveProvenanceWarnings,
    confidenceCap
  };
}

function classifyPhenotype(level, deltas, ramps) {
  if (level === 'NO_CONCLUYENTE') return null;
  if (level === 'SIN_SIGNOS') return 'neutro';

  const R = IAF_CONFIG.RAMPS;
  const sH1H2Pos =
    isFiniteNum(deltas.h1MinusH2Db) && deltas.h1MinusH2Db > 0
      ? linearRamp(deltas.h1MinusH2Db, R.H1_H2_POS_DB[0], R.H1_H2_POS_DB[1])
      : 0;
  const sH1H2Neg =
    isFiniteNum(deltas.h1MinusH2Db) && deltas.h1MinusH2Db < 0
      ? linearRamp(-deltas.h1MinusH2Db, R.H1_H2_NEG_DB[0], R.H1_H2_NEG_DB[1])
      : 0;

  const sHighDrop = ramps.highEnergy ?? 0;
  const sHighRise =
    isFiniteNum(deltas.highEnergyRatioDb) && deltas.highEnergyRatioDb > 0
      ? linearRamp(deltas.highEnergyRatioDb, R.HIGH_ENERGY_DROP_DB[0], R.HIGH_ENERGY_DROP_DB[1])
      : 0;

  const sF0Drop =
    isFiniteNum(deltas.f0Semitones) && deltas.f0Semitones < 0
      ? linearRamp(-deltas.f0Semitones, R.DELTA_F0_ST[0], R.DELTA_F0_ST[1])
      : 0;
  const sF0Rise =
    isFiniteNum(deltas.f0Semitones) && deltas.f0Semitones > 0
      ? linearRamp(deltas.f0Semitones, R.DELTA_F0_ST[0], R.DELTA_F0_ST[1])
      : 0;

  const sHnr = ramps.hnr ?? 0;
  const sCpps = ramps.cpps ?? 0;
  const sPertMax = Math.max(ramps.jitter ?? 0, ramps.shimmer ?? 0);

  // Evidencia de patrón soplado / hipofuncional
  const sopladoScore =
    2.0 * sH1H2Pos +
    1.5 * sHighDrop +
    1.0 * sHnr +
    0.8 * sCpps +
    0.7 * sF0Drop;

  // Evidencia de patrón tenso / hiperfuncional
  const pressedPertBonus =
    !isFiniteNum(deltas.h1MinusH2Db) || deltas.h1MinusH2Db <= 0 ? 0.6 * sPertMax : 0;
  const tensoScore =
    2.0 * sH1H2Neg +
    1.5 * sHighRise +
    1.2 * sF0Rise +
    pressedPertBonus;

  const maxScore = Math.max(sopladoScore, tensoScore);
  const minScore = Math.min(sopladoScore, tensoScore);

  if (maxScore < 0.5) return 'mixto';
  if (minScore >= 0.5 && minScore / maxScore >= 0.55) return 'mixto';
  return sopladoScore > tensoScore ? 'soplado' : 'tenso';
}

function buildDeltas(baselineSnapshot, postSnapshot) {
  const bPert = baselineSnapshot?.perturbation || {};
  const pPert = postSnapshot?.perturbation || {};
  const bSpec = baselineSnapshot?.spectral || {};
  const pSpec = postSnapshot?.spectral || {};
  const bF = extractFormantPair(baselineSnapshot);
  const pF = extractFormantPair(postSnapshot);

  const cppsDb =
    isFiniteNum(bPert.cppsDb) && isFiniteNum(pPert.cppsDb)
      ? pPert.cppsDb - bPert.cppsDb
      : null;

  const hnrDb =
    isFiniteNum(bPert.hnrDb) && isFiniteNum(pPert.hnrDb)
      ? pPert.hnrDb - bPert.hnrDb
      : null;

  const jitterPct =
    isFiniteNum(bPert.jitterLocalPct) && isFiniteNum(pPert.jitterLocalPct)
      ? pPert.jitterLocalPct - bPert.jitterLocalPct
      : null;

  const jitterRatio =
    isFiniteNum(bPert.jitterLocalPct) && isFiniteNum(pPert.jitterLocalPct)
      ? bPert.jitterLocalPct > 1e-6
        ? pPert.jitterLocalPct / bPert.jitterLocalPct
        : pPert.jitterLocalPct > 0
          ? Infinity
          : 1
      : null;

  const shimmerPct =
    isFiniteNum(bPert.shimmerLocalPct) && isFiniteNum(pPert.shimmerLocalPct)
      ? pPert.shimmerLocalPct - bPert.shimmerLocalPct
      : null;

  const shimmerRatio =
    isFiniteNum(bPert.shimmerLocalPct) && isFiniteNum(pPert.shimmerLocalPct)
      ? bPert.shimmerLocalPct > 1e-6
        ? pPert.shimmerLocalPct / bPert.shimmerLocalPct
        : pPert.shimmerLocalPct > 0
          ? Infinity
          : 1
      : null;

  const h1MinusH2Db =
    isFiniteNum(bSpec.h1MinusH2Db) && isFiniteNum(pSpec.h1MinusH2Db)
      ? pSpec.h1MinusH2Db - bSpec.h1MinusH2Db
      : null;

  const highEnergyRatioDb =
    isFiniteNum(bSpec.highEnergyRatioDb) && isFiniteNum(pSpec.highEnergyRatioDb)
      ? pSpec.highEnergyRatioDb - bSpec.highEnergyRatioDb
      : null;

  const f0Base = extractF0ReferenceHz(baselineSnapshot);
  const f0Post = extractF0ReferenceHz(postSnapshot);
  const f0Hz = isFiniteNum(f0Base) && isFiniteNum(f0Post) ? f0Post - f0Base : null;
  const f0Semitones =
    isFiniteNum(f0Base) && isFiniteNum(f0Post) && f0Base > 0 && f0Post > 0
      ? 12 * Math.log2(f0Post / f0Base)
      : null;

  const sdBase = extractSdF0Semitones(baselineSnapshot);
  const sdPost = extractSdF0Semitones(postSnapshot);
  const sdF0Semitones = isFiniteNum(sdBase) && isFiniteNum(sdPost) ? sdPost - sdBase : null;

  const schwaBase = extractSchwaDistance(baselineSnapshot);
  const schwaPost = extractSchwaDistance(postSnapshot);
  const vowelCentralizationPct =
    isFiniteNum(schwaBase) && isFiniteNum(schwaPost) && schwaBase >= 0.5
      ? ((schwaBase - schwaPost) / schwaBase) * 100
      : null;

  const rmsBase = baselineSnapshot?.quality?.rmsDb;
  const rmsPost = postSnapshot?.quality?.rmsDb;
  const rmsDb = isFiniteNum(rmsBase) && isFiniteNum(rmsPost) ? rmsPost - rmsBase : null;

  const f1Hz = isFiniteNum(bF.f1) && isFiniteNum(pF.f1) ? pF.f1 - bF.f1 : null;
  const f2Hz = isFiniteNum(bF.f2) && isFiniteNum(pF.f2) ? pF.f2 - bF.f2 : null;

  return {
    cppsDb,
    hnrDb,
    jitterPct,
    jitterRatio,
    shimmerPct,
    shimmerRatio,
    h1MinusH2Db,
    highEnergyRatioDb,
    f0Hz,
    f0Semitones,
    sdF0Semitones,
    vowelCentralizationPct,
    rmsDb,
    f1Hz,
    f2Hz
  };
}

/**
 * Calcula el Índice Acústico de Fatiga (IAF: 0–100) — indicador heurístico exploratorio, NO diagnóstico.
 * Implementa exactamente las rampas, pesos, renormalización y reglas de convergencia de la Sección 4.5.
 * @param {object} baselineSnapshot
 * @param {object} postSnapshot
 */
export function computeVocalFatigueIAF(baselineSnapshot, postSnapshot, options = {}) {
  const baseMode = resolveSnapshotAnalysisMode(baselineSnapshot, options);
  const postMode = resolveSnapshotAnalysisMode(postSnapshot, options);
  const analysisMode =
    options?.analysisMode ||
    (postMode === ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED ||
    baseMode === ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED
      ? ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED
      : ACOUSTIC_ANALYSIS_MODES.SUSTAINED_VOWEL);

  const baseGate = evaluateQualityGate(baselineSnapshot, { analysisMode });
  const postGate = evaluateQualityGate(postSnapshot, { analysisMode });
  const compatibility = evaluatePairCompatibility(baselineSnapshot, postSnapshot, options);

  const flags = [];
  for (const fl of baseGate.flags) addUnique(flags, fl);
  for (const fl of postGate.flags) addUnique(flags, fl);
  for (const fl of compatibility.flags) addUnique(flags, fl);

  const deltas = buildDeltas(baselineSnapshot, postSnapshot);

  const emptyBlocks = {
    periodicityNoise: {
      score: 0,
      maxWeight: IAF_CONFIG.WEIGHTS.CPPS + IAF_CONFIG.WEIGHTS.HNR,
      normalized: null,
      metrics: { cpps: null, hnr: null }
    },
    glottalPerturbation: {
      score: 0,
      maxWeight: IAF_CONFIG.WEIGHTS.JITTER + IAF_CONFIG.WEIGHTS.SHIMMER,
      normalized: null,
      metrics: { jitter: null, shimmer: null }
    },
    sourceSpectral: {
      score: 0,
      maxWeight: IAF_CONFIG.WEIGHTS.H1_H2 + IAF_CONFIG.WEIGHTS.HIGH_ENERGY,
      normalized: null,
      metrics: { h1MinusH2: null, highEnergy: null }
    },
    laryngealTract: {
      score: 0,
      maxWeight:
        IAF_CONFIG.WEIGHTS.DELTA_F0 +
        IAF_CONFIG.WEIGHTS.DELTA_SD_F0 +
        IAF_CONFIG.WEIGHTS.VOWEL_CENT,
      normalized: null,
      metrics: { deltaF0: null, deltaSdF0: null, vowelCentralization: null }
    }
  };

  // Compuertas bloqueantes -> NO_CONCLUYENTE
  if (
    baseGate.grade === 'INVALID' ||
    postGate.grade === 'INVALID' ||
    !compatibility.compatible
  ) {
    const blockingCandidates = [];
    if (baseGate.blockingReason) addUnique(blockingCandidates, baseGate.blockingReason);
    if (postGate.blockingReason) addUnique(blockingCandidates, postGate.blockingReason);
    if (compatibility.reason) addUnique(blockingCandidates, compatibility.reason);

    return {
      conclusive: false,
      analysisMode,
      iafScore: null,
      level: 'NO_CONCLUYENTE',
      phenotype: null,
      confidence: 'NULA',
      deltas,
      blockScores: emptyBlocks,
      triggers: [],
      flags,
      blockingReason: pickPrimaryBlockingReason(blockingCandidates),
      qualityGate: { baseline: baseGate, post: postGate, compatibility },
      disclaimer: IAF_CONFIG.DISCLAIMER_SHORT
    };
  }

  // Evaluar rampas continuas s_i in [0, 1]
  const W = IAF_CONFIG.WEIGHTS;
  const R = IAF_CONFIG.RAMPS;

  const sCpps =
    deltas.cppsDb !== null ? linearRamp(-deltas.cppsDb, R.CPPS_DROP_DB[0], R.CPPS_DROP_DB[1]) : null;

  const sHnr =
    deltas.hnrDb !== null ? linearRamp(-deltas.hnrDb, R.HNR_DROP_DB[0], R.HNR_DROP_DB[1]) : null;

  const sJitter =
    deltas.jitterPct !== null
      ? deltas.jitterPct > 0 && deltas.jitterRatio >= R.JITTER_MIN_RATIO
        ? linearRamp(deltas.jitterPct, R.JITTER_INC_PP[0], R.JITTER_INC_PP[1])
        : 0
      : null;

  const sShimmer =
    deltas.shimmerPct !== null
      ? deltas.shimmerPct > 0 && deltas.shimmerRatio >= R.SHIMMER_MIN_RATIO
        ? linearRamp(deltas.shimmerPct, R.SHIMMER_INC_PP[0], R.SHIMMER_INC_PP[1])
        : 0
      : null;

  const sH1H2 =
    deltas.h1MinusH2Db !== null
      ? deltas.h1MinusH2Db >= 0
        ? linearRamp(deltas.h1MinusH2Db, R.H1_H2_POS_DB[0], R.H1_H2_POS_DB[1])
        : linearRamp(-deltas.h1MinusH2Db, R.H1_H2_NEG_DB[0], R.H1_H2_NEG_DB[1])
      : null;

  const sHighEnergy =
    deltas.highEnergyRatioDb !== null
      ? linearRamp(-deltas.highEnergyRatioDb, R.HIGH_ENERGY_DROP_DB[0], R.HIGH_ENERGY_DROP_DB[1])
      : null;

  const sDeltaF0 =
    deltas.f0Semitones !== null
      ? linearRamp(Math.abs(deltas.f0Semitones), R.DELTA_F0_ST[0], R.DELTA_F0_ST[1])
      : null;

  const sDeltaSdF0 =
    deltas.sdF0Semitones !== null
      ? linearRamp(deltas.sdF0Semitones, R.DELTA_SD_F0_ST[0], R.DELTA_SD_F0_ST[1])
      : null;

  const sVowelCent =
    deltas.vowelCentralizationPct !== null
      ? linearRamp(deltas.vowelCentralizationPct, R.VOWEL_CENT_PCT[0], R.VOWEL_CENT_PCT[1])
      : null;

  const metricDefs = [
    {
      key: 'cpps',
      block: 'periodicityNoise',
      label: 'ΔCPPS',
      s: sCpps,
      weight: W.CPPS,
      delta: deltas.cppsDb,
      unit: 'dB',
      direction: 'caída'
    },
    {
      key: 'hnr',
      block: 'periodicityNoise',
      label: 'ΔHNR',
      s: sHnr,
      weight: W.HNR,
      delta: deltas.hnrDb,
      unit: 'dB',
      direction: 'caída'
    },
    {
      key: 'jitter',
      block: 'glottalPerturbation',
      label: 'ΔJit',
      s: sJitter,
      weight: W.JITTER,
      delta: deltas.jitterPct,
      unit: 'pp',
      direction: 'aumento'
    },
    {
      key: 'shimmer',
      block: 'glottalPerturbation',
      label: 'ΔShim',
      s: sShimmer,
      weight: W.SHIMMER,
      delta: deltas.shimmerPct,
      unit: 'pp',
      direction: 'aumento'
    },
    {
      key: 'h1MinusH2',
      block: 'sourceSpectral',
      label: 'ΔH1-H2',
      s: sH1H2,
      weight: W.H1_H2,
      delta: deltas.h1MinusH2Db,
      unit: 'dB',
      direction: deltas.h1MinusH2Db !== null && deltas.h1MinusH2Db < 0 ? 'caída' : 'aumento'
    },
    {
      key: 'highEnergy',
      block: 'sourceSpectral',
      label: 'ΔE2-4k',
      s: sHighEnergy,
      weight: W.HIGH_ENERGY,
      delta: deltas.highEnergyRatioDb,
      unit: 'dB',
      direction: 'caída'
    },
    {
      key: 'deltaF0',
      block: 'laryngealTract',
      label: 'ΔF0',
      s: sDeltaF0,
      weight: W.DELTA_F0,
      delta: deltas.f0Semitones,
      unit: 'st',
      direction: deltas.f0Semitones !== null && deltas.f0Semitones < 0 ? 'descenso' : 'ascenso'
    },
    {
      key: 'deltaSdF0',
      block: 'laryngealTract',
      label: 'ΔSD_F0',
      s: sDeltaSdF0,
      weight: W.DELTA_SD_F0,
      delta: deltas.sdF0Semitones,
      unit: 'st',
      direction: 'aumento'
    },
    {
      key: 'vowelCentralization',
      block: 'laryngealTract',
      label: 'ΔCent',
      s: sVowelCent,
      weight: W.VOWEL_CENT,
      delta: deltas.vowelCentralizationPct,
      unit: '%',
      direction: 'centralización'
    }
  ];

  // Renormalización exacta de pesos sobre métricas disponibles (s !== null)
  let availableWeightSum = 0;
  for (const m of metricDefs) {
    if (m.s !== null) availableWeightSum += m.weight;
  }

  if (availableWeightSum <= 0) {
    addUnique(flags, 'INSUFFICIENT_METRICS');
    return {
      conclusive: false,
      analysisMode,
      iafScore: null,
      level: 'NO_CONCLUYENTE',
      phenotype: null,
      confidence: 'NULA',
      deltas,
      blockScores: emptyBlocks,
      triggers: [],
      flags,
      blockingReason: 'INSUFFICIENT_METRICS',
      qualityGate: { baseline: baseGate, post: postGate, compatibility },
      disclaimer: IAF_CONFIG.DISCLAIMER_SHORT
    };
  }

  const renormFactor = 100.0 / availableWeightSum;
  if (availableWeightSum < 99.99) {
    addUnique(flags, 'WEIGHTS_RENORMALIZED');
  }

  const blockAccum = {
    periodicityNoise: { score: 0, effectiveMaxWeight: 0, metrics: { cpps: sCpps, hnr: sHnr } },
    glottalPerturbation: { score: 0, effectiveMaxWeight: 0, metrics: { jitter: sJitter, shimmer: sShimmer } },
    sourceSpectral: { score: 0, effectiveMaxWeight: 0, metrics: { h1MinusH2: sH1H2, highEnergy: sHighEnergy } },
    laryngealTract: {
      score: 0,
      effectiveMaxWeight: 0,
      metrics: { deltaF0: sDeltaF0, deltaSdF0: sDeltaSdF0, vowelCentralization: sVowelCent }
    }
  };

  let rawScore = 0;
  const triggers = [];

  for (const m of metricDefs) {
    if (m.s === null) continue;
    const effectiveWeight = m.weight * renormFactor;
    const contribution = effectiveWeight * m.s;
    rawScore += contribution;
    blockAccum[m.block].score += contribution;
    blockAccum[m.block].effectiveMaxWeight += effectiveWeight;

    if (m.s > 0) {
      triggers.push({
        key: m.key,
        block: m.block,
        label: m.label,
        s: Number(m.s.toFixed(3)),
        weight: m.weight,
        effectiveWeight: Number(effectiveWeight.toFixed(2)),
        contribution: Number(contribution.toFixed(2)),
        delta: m.delta,
        unit: m.unit,
        direction: m.direction
      });
    }
  }

  triggers.sort((a, b) => b.contribution - a.contribution || b.s - a.s);

  const blockScores = {};
  for (const [bKey, bVal] of Object.entries(blockAccum)) {
    blockScores[bKey] = {
      score: Number(bVal.score.toFixed(2)),
      maxWeight: Number(bVal.effectiveMaxWeight.toFixed(2)),
      normalized:
        bVal.effectiveMaxWeight > 0
          ? Number((bVal.score / bVal.effectiveMaxWeight).toFixed(3))
          : null,
      metrics: bVal.metrics
    };
  }

  const iafScore = Math.round(clamp(rawScore, 0, 100));

  // Reglas de convergencia multi-dominio (Sección 4.5)
  const C = IAF_CONFIG.CLASSIFICATION;
  const activeModHigh = metricDefs.filter((m) => m.s !== null && m.s >= C.MOD_HIGH_METRIC_FLOOR);
  const primaryActiveModHigh =
    (sCpps !== null && sCpps >= C.MOD_HIGH_METRIC_FLOOR) ||
    (sHnr !== null && sHnr >= C.MOD_HIGH_METRIC_FLOOR);

  const activeMild = metricDefs.filter((m) => m.s !== null && m.s >= C.MILD_METRIC_FLOOR);
  const mildBlocks = new Set(activeMild.map((m) => m.block));

  const strongPrimaryKey =
    sCpps !== null && sCpps >= C.STRONG_PRIMARY_FLOOR
      ? 'cpps'
      : sHnr !== null && sHnr >= C.STRONG_PRIMARY_FLOOR
        ? 'hnr'
        : null;
  const hasSecondaryWithStrongPrimary =
    strongPrimaryKey !== null &&
    activeMild.some((m) => m.key !== strongPrimaryKey);

  const passesModHighConvergence =
    iafScore >= C.MOD_HIGH_MIN_SCORE &&
    activeModHigh.length >= 3 &&
    primaryActiveModHigh;

  const passesMildConvergence =
    iafScore >= C.MILD_MIN_SCORE &&
    ((activeMild.length >= 2 && mildBlocks.size >= 2) || hasSecondaryWithStrongPrimary);

  let level = 'SIN_SIGNOS';
  if (passesModHighConvergence) {
    level = 'FATIGA_MODERADA_ALTA';
  } else if (passesMildConvergence) {
    level = 'FATIGA_LEVE';
    if (iafScore >= C.MOD_HIGH_MIN_SCORE) {
      addUnique(flags, 'CONVERGENCE_CAPPED_TO_MILD');
    }
  } else {
    level = 'SIN_SIGNOS';
    if (iafScore >= C.MILD_MIN_SCORE) {
      addUnique(flags, 'SINGLE_DOMAIN_ISOLATED');
    }
  }

  // Confianza combinada (incluye degradación por nivel/dispositivo y procedencia cruzada)
  let confidence = minConfidence(baseGate.confidence, postGate.confidence);
  if (compatibility.provenance?.hasProvenance) {
    confidence = minConfidence(confidence, compatibility.confidenceCap || 'ALTA');
  } else if (compatibility.levelMismatch && compatibility.deviceChanged) {
    confidence = minConfidence(confidence, 'BAJA');
  } else if (compatibility.levelMismatch || compatibility.deviceChanged) {
    confidence = minConfidence(confidence, 'MEDIA');
  }

  const phenotype = classifyPhenotype(level, deltas, {
    cpps: sCpps,
    hnr: sHnr,
    jitter: sJitter,
    shimmer: sShimmer,
    h1MinusH2: sH1H2,
    highEnergy: sHighEnergy,
    deltaF0: sDeltaF0,
    deltaSdF0: sDeltaSdF0,
    vowelCentralization: sVowelCent
  });

  return {
    conclusive: true,
    analysisMode,
    iafScore,
    level,
    phenotype,
    confidence,
    deltas,
    blockScores,
    triggers,
    flags,
    blockingReason: null,
    qualityGate: { baseline: baseGate, post: postGate, compatibility },
    disclaimer: IAF_CONFIG.DISCLAIMER_SHORT
  };
}

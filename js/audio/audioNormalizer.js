/**
 * Normalización canónica no destructiva y análisis de integridad/calidad de audio.
 *
 * Cumple ADR-001, ADR-002 y ADR-005 del Contrato PCM Canónico (SISTEMA_COGNITIVO_VOZ):
 * - NUNCA sobrescribe ni altera los canales originales (`originalPreserved: true`).
 * - NUNCA aplica normalización automática de amplitud (gain = 1.0), reducción de ruido,
 *   compresión dinámica ni remuestreo (`originalSampleRate` se conserva intacta).
 * - Sanitiza `NaN`/`Infinity` exclusivamente en copias de trabajo, registrando
 *   `hasNanOrInf: true` y la advertencia `NON_FINITE_SAMPLES_DETECTED`.
 * - Aplica política explícita de canales con verificación de correlación de Pearson `r_LR`
 *   y bloqueo automático de mezcla ante riesgo de inversión de fase (`r_LR < -0.20`).
 *
 * Agente 3 — Normalización y Calidad de Audio.
 */

import {
  AUDIO_CONFIG,
  AUDIO_FORMATS,
  CHANNEL_POLICIES,
  LOSSY_FORMATS,
  SOURCE_TYPES,
  UNIVERSAL_AUDIO_CONFIG
} from '../config/constants.js';

const DB_FLOOR = -96.0;
const LINEAR_FLOOR = Math.pow(10, DB_FLOOR / 20);
const SILENCE_WINDOW_SEC = 0.020; // Ventanas de 20 ms
const SILENCE_RATIO_LIMIT = 0.98;
const DC_OFFSET_WARN_THRESHOLD = 0.05;
const SEVERE_NON_FINITE_RATIO = 0.01; // >= 1 % de muestras no finitas -> INVALID

const CHANNEL_WARNING_CODES = new Set([
  'CHANNEL_AUTO_SELECTED',
  'MULTICHANNEL_CH0_SELECTED',
  'PHASE_INVERSION_MIX_BLOCKED',
  'CHANNEL_INDEX_OUT_OF_RANGE'
]);

const QUALITY_WARNING_CODES = new Set([
  'AUDIO_EMPTY',
  'DURATION_TOO_SHORT',
  'SILENT_SIGNAL',
  'NON_FINITE_SAMPLES_DETECTED',
  'CLIPPING_DETECTED',
  'SATURATION_DETECTED',
  'PHASE_INVERSION_RISK',
  'UNSUPPORTED_LOW_SAMPLE_RATE',
  'NON_STANDARD_SAMPLE_RATE',
  'HIGH_DC_OFFSET'
]);

function linearToDbfs(value) {
  if (!Number.isFinite(value) || value <= LINEAR_FLOOR) {
    return DB_FLOOR;
  }
  return 20 * Math.log10(value);
}

function makeWarning(code, severity, message, details = null) {
  const w = { code, severity, message };
  if (details && typeof details === 'object') {
    w.details = details;
  }
  return w;
}

function normalizeIncomingWarnings(warnings) {
  if (!Array.isArray(warnings)) return [];
  const out = [];
  for (const item of warnings) {
    if (!item) continue;
    if (typeof item === 'string') {
      out.push(makeWarning(item, 'warn', item));
    } else if (typeof item === 'object' && typeof item.code === 'string') {
      out.push(
        makeWarning(
          item.code,
          item.severity === 'error' || item.severity === 'info' ? item.severity : 'warn',
          typeof item.message === 'string' && item.message.length > 0 ? item.message : item.code,
          item.details || null
        )
      );
    }
  }
  return out;
}

function mergeUniqueWarnings(...lists) {
  const seen = new Set();
  const merged = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const w of list) {
      if (!w || typeof w.code !== 'string') continue;
      if (seen.has(w.code)) continue;
      seen.add(w.code);
      merged.push(w);
    }
  }
  return merged;
}

function toFloat32Copy(arr) {
  if (arr instanceof Float32Array) {
    return new Float32Array(arr);
  }
  if (ArrayBuffer.isView(arr)) {
    return Float32Array.from(arr);
  }
  if (Array.isArray(arr)) {
    return Float32Array.from(arr);
  }
  return new Float32Array(0);
}

function sanitizeChannelCopy(channel) {
  const len = channel ? channel.length : 0;
  const out = new Float32Array(len);
  let sanitizedCount = 0;
  for (let i = 0; i < len; i++) {
    const v = channel[i];
    if (Number.isFinite(v)) {
      out[i] = v;
    } else {
      out[i] = 0.0;
      sanitizedCount++;
    }
  }
  return { copy: out, sanitizedCount };
}

function normalizeChannelsArg(channels) {
  if (!channels) return [];
  if (Array.isArray(channels)) return channels;
  if (ArrayBuffer.isView(channels)) return [channels];
  return [];
}

function extractInputChannels(decodedInput) {
  if (!decodedInput || typeof decodedInput !== 'object') {
    return [];
  }

  let rawList = null;

  if (Array.isArray(decodedInput.channels)) {
    rawList = decodedInput.channels;
  } else if (Array.isArray(decodedInput.originalChannels)) {
    rawList = decodedInput.originalChannels;
  } else if (decodedInput.samples && Array.isArray(decodedInput.samples.originalChannels)) {
    rawList = decodedInput.samples.originalChannels;
  } else if (Array.isArray(decodedInput.channelData)) {
    rawList = decodedInput.channelData;
  } else if (
    typeof decodedInput.getChannelData === 'function' &&
    Number.isInteger(decodedInput.numberOfChannels) &&
    decodedInput.numberOfChannels > 0
  ) {
    rawList = [];
    for (let c = 0; c < decodedInput.numberOfChannels; c++) {
      rawList.push(decodedInput.getChannelData(c));
    }
  } else if (decodedInput.rawPcm && ArrayBuffer.isView(decodedInput.rawPcm)) {
    const pcm = decodedInput.rawPcm;
    if (
      Number.isInteger(decodedInput.recordedSamples) &&
      decodedInput.recordedSamples >= 0 &&
      decodedInput.recordedSamples <= pcm.length
    ) {
      rawList = [pcm.subarray(0, decodedInput.recordedSamples)];
    } else {
      rawList = [pcm];
    }
  } else if (decodedInput.pcm && ArrayBuffer.isView(decodedInput.pcm)) {
    rawList = [decodedInput.pcm];
  } else if (decodedInput.samples && ArrayBuffer.isView(decodedInput.samples)) {
    rawList = [decodedInput.samples];
  }

  if (!rawList || rawList.length === 0) {
    return [];
  }

  return rawList.map((ch) => toFloat32Copy(ch));
}

function analyzeSingleSignal(samples, sampleRate, index = 0) {
  const len = samples ? samples.length : 0;
  const clipThreshold = AUDIO_CONFIG.CLIP_THRESHOLD;

  let sum = 0.0;
  let sumSq = 0.0;
  let peak = 0.0;
  let finiteCount = 0;
  let nonFiniteCount = 0;
  let clippingSamples = 0;
  let currentClipRun = 0;
  let maxConsecutiveClips = 0;

  for (let i = 0; i < len; i++) {
    const x = samples[i];
    if (!Number.isFinite(x)) {
      nonFiniteCount++;
      currentClipRun = 0;
      continue;
    }
    finiteCount++;
    sum += x;
    sumSq += x * x;

    const absX = x < 0 ? -x : x;
    if (absX > peak) peak = absX;

    if (absX >= clipThreshold) {
      clippingSamples++;
      currentClipRun++;
      if (currentClipRun > maxConsecutiveClips) {
        maxConsecutiveClips = currentClipRun;
      }
    } else {
      currentClipRun = 0;
    }
  }

  const rms = finiteCount > 0 ? Math.sqrt(sumSq / finiteCount) : 0.0;
  const rmsDb = linearToDbfs(rms);
  const peakDb = linearToDbfs(peak);
  const dcOffset = finiteCount > 0 ? sum / finiteCount : 0.0;
  const clippingRatio = finiteCount > 0 ? clippingSamples / finiteCount : 0.0;

  let silenceRatio = 1.0;
  if (len > 0 && Number.isFinite(sampleRate) && sampleRate > 0) {
    const winSamples = Math.max(1, Math.round(sampleRate * SILENCE_WINDOW_SEC));
    let totalWindows = 0;
    let silentWindows = 0;
    for (let start = 0; start < len; start += winSamples) {
      const end = Math.min(len, start + winSamples);
      let wSumSq = 0.0;
      let wFinite = 0;
      for (let j = start; j < end; j++) {
        const v = samples[j];
        if (Number.isFinite(v)) {
          wSumSq += v * v;
          wFinite++;
        }
      }
      const wRms = wFinite > 0 ? Math.sqrt(wSumSq / wFinite) : 0.0;
      const wRmsDb = linearToDbfs(wRms);
      if (wRmsDb < UNIVERSAL_AUDIO_CONFIG.SILENCE_RMS_THRESHOLD_DB) {
        silentWindows++;
      }
      totalWindows++;
    }
    silenceRatio = totalWindows > 0 ? silentWindows / totalWindows : 1.0;
  }

  const isSilent =
    finiteCount === 0 ||
    rmsDb < UNIVERSAL_AUDIO_CONFIG.SILENCE_RMS_THRESHOLD_DB ||
    silenceRatio >= SILENCE_RATIO_LIMIT;

  return {
    index,
    sampleCount: len,
    finiteCount,
    nonFiniteCount,
    rmsDb,
    peakDb,
    dcOffset,
    clippingSamples,
    clippingRatio,
    maxConsecutiveClips,
    silenceRatio,
    isSilent,
    hasNanOrInf: nonFiniteCount > 0
  };
}

/**
 * Calcula la correlación de Pearson r_LR entre dos canales sobre muestras finitas.
 * Retorna `null` si hay menos de 2 pares finitos o si algún canal tiene varianza nula.
 */
export function computeChannelCorrelation(ch0, ch1) {
  if (!ch0 || !ch1) return null;
  const len = Math.min(ch0.length, ch1.length);
  if (len < 2) return null;

  let sum0 = 0.0;
  let sum1 = 0.0;
  let count = 0;
  for (let i = 0; i < len; i++) {
    const x = ch0[i];
    const y = ch1[i];
    if (Number.isFinite(x) && Number.isFinite(y)) {
      sum0 += x;
      sum1 += y;
      count++;
    }
  }
  if (count < 2) return null;

  const mean0 = sum0 / count;
  const mean1 = sum1 / count;
  let cov = 0.0;
  let var0 = 0.0;
  let var1 = 0.0;
  for (let i = 0; i < len; i++) {
    const x = ch0[i];
    const y = ch1[i];
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const dx = x - mean0;
      const dy = y - mean1;
      cov += dx * dy;
      var0 += dx * dx;
      var1 += dy * dy;
    }
  }

  if (var0 <= 1e-18 || var1 <= 1e-18) {
    return null;
  }

  const r = cov / Math.sqrt(var0 * var1);
  if (!Number.isFinite(r)) return null;
  if (r > 1.0) return 1.0;
  if (r < -1.0) return -1.0;
  return r;
}

/**
 * Evalúa integridad técnica y métricas de calidad acústica sobre los canales originales
 * y (si se provee) sobre la señal de trabajo `options.workingMono`.
 */
export function analyzeAudioQuality(channels, sampleRate, options = {}) {
  const chList = normalizeChannelsArg(channels);
  const channelCount = chList.length;
  const validFs = Number.isFinite(sampleRate) && sampleRate > 0;
  const maxLen = channelCount > 0 ? chList.reduce((m, c) => Math.max(m, c ? c.length : 0), 0) : 0;
  const durationSeconds = validFs && maxLen > 0 ? maxLen / sampleRate : 0.0;

  const perChannelStats = chList.map((ch, idx) => analyzeSingleSignal(ch, sampleRate, idx));

  let totalSamplesAll = 0;
  let totalFiniteAll = 0;
  let totalNonFiniteAll = 0;
  for (const s of perChannelStats) {
    totalSamplesAll += s.sampleCount;
    totalFiniteAll += s.finiteCount;
    totalNonFiniteAll += s.nonFiniteCount;
  }

  const hasNanOrInf = totalNonFiniteAll > 0;
  const nonFiniteRatio = totalSamplesAll > 0 ? totalNonFiniteAll / totalSamplesAll : 0.0;

  const channelCorrelation =
    channelCount >= 2 ? computeChannelCorrelation(chList[0], chList[1]) : null;
  const phaseInversionRisk =
    channelCorrelation !== null &&
    channelCorrelation < UNIVERSAL_AUDIO_CONFIG.PHASE_INVERSION_CORR_THRESHOLD;

  let rmsDb = DB_FLOOR;
  let peakDb = DB_FLOOR;
  let dcOffset = 0.0;
  let clippingSamples = 0;
  let clippingRatio = 0.0;
  let maxConsecutiveClips = 0;
  let silenceRatio = 1.0;
  let isSilent = true;

  if (options.workingMono && ArrayBuffer.isView(options.workingMono)) {
    const workStats = analyzeSingleSignal(options.workingMono, sampleRate, -1);
    rmsDb = workStats.rmsDb;
    peakDb = workStats.peakDb;
    dcOffset = workStats.dcOffset;
    clippingSamples = workStats.clippingSamples;
    clippingRatio = workStats.clippingRatio;
    maxConsecutiveClips = workStats.maxConsecutiveClips;
    silenceRatio = workStats.silenceRatio;
    isSilent = workStats.isSilent;
  } else if (channelCount === 1) {
    const s0 = perChannelStats[0];
    rmsDb = s0.rmsDb;
    peakDb = s0.peakDb;
    dcOffset = s0.dcOffset;
    clippingSamples = s0.clippingSamples;
    clippingRatio = s0.clippingRatio;
    maxConsecutiveClips = s0.maxConsecutiveClips;
    silenceRatio = s0.silenceRatio;
    isSilent = s0.isSilent;
  } else if (channelCount > 1) {
    let sumSqAll = 0.0;
    let sumAll = 0.0;
    let maxPeakDb = DB_FLOOR;
    let totalClips = 0;
    let maxClipRatio = 0.0;
    let maxConsec = 0;

    for (let c = 0; c < channelCount; c++) {
      const ch = chList[c];
      const st = perChannelStats[c];
      if (st.peakDb > maxPeakDb) maxPeakDb = st.peakDb;
      totalClips += st.clippingSamples;
      if (st.clippingRatio > maxClipRatio) maxClipRatio = st.clippingRatio;
      if (st.maxConsecutiveClips > maxConsec) maxConsec = st.maxConsecutiveClips;
      for (let i = 0; i < ch.length; i++) {
        const v = ch[i];
        if (Number.isFinite(v)) {
          sumAll += v;
          sumSqAll += v * v;
        }
      }
    }

    const rmsAll = totalFiniteAll > 0 ? Math.sqrt(sumSqAll / totalFiniteAll) : 0.0;
    rmsDb = linearToDbfs(rmsAll);
    peakDb = maxPeakDb;
    dcOffset = totalFiniteAll > 0 ? sumAll / totalFiniteAll : 0.0;
    clippingSamples = totalClips;
    clippingRatio = maxClipRatio;
    maxConsecutiveClips = maxConsec;

    if (maxLen > 0 && validFs) {
      const winSamples = Math.max(1, Math.round(sampleRate * SILENCE_WINDOW_SEC));
      let totalWindows = 0;
      let silentWindows = 0;
      for (let start = 0; start < maxLen; start += winSamples) {
        const end = Math.min(maxLen, start + winSamples);
        let wSumSq = 0.0;
        let wFinite = 0;
        for (let c = 0; c < channelCount; c++) {
          const ch = chList[c];
          const cEnd = Math.min(ch.length, end);
          for (let j = start; j < cEnd; j++) {
            const v = ch[j];
            if (Number.isFinite(v)) {
              wSumSq += v * v;
              wFinite++;
            }
          }
        }
        const wRms = wFinite > 0 ? Math.sqrt(wSumSq / wFinite) : 0.0;
        if (linearToDbfs(wRms) < UNIVERSAL_AUDIO_CONFIG.SILENCE_RMS_THRESHOLD_DB) {
          silentWindows++;
        }
        totalWindows++;
      }
      silenceRatio = totalWindows > 0 ? silentWindows / totalWindows : 1.0;
    }

    isSilent =
      totalFiniteAll === 0 ||
      rmsDb < UNIVERSAL_AUDIO_CONFIG.SILENCE_RMS_THRESHOLD_DB ||
      silenceRatio >= SILENCE_RATIO_LIMIT;
  }

  const hasClipping = clippingSamples > 0;
  const hasSaturation =
    clippingRatio >= UNIVERSAL_AUDIO_CONFIG.SATURATION_RATIO_HIGH ||
    maxConsecutiveClips >= AUDIO_CONFIG.CLIP_INVALID_CONSECUTIVE;

  const unsupportedLowSampleRate = !validFs || sampleRate < AUDIO_CONFIG.MIN_SUPPORTED_FS;
  const nonStandardSampleRate =
    !validFs || !AUDIO_CONFIG.VERIFIED_SAMPLE_RATES.includes(Math.round(sampleRate));

  const isLossy = Boolean(options.isLossy);
  const isEmpty = channelCount === 0 || maxLen === 0 || !validFs;
  const isTooShort = durationSeconds < UNIVERSAL_AUDIO_CONFIG.MIN_DURATION_SEC;
  const severeNanOrInf = hasNanOrInf && (nonFiniteRatio >= SEVERE_NON_FINITE_RATIO || totalFiniteAll === 0);

  let grade = 'OK';
  if (isEmpty || isTooShort || isSilent || severeNanOrInf) {
    grade = 'INVALID';
  } else if (
    hasClipping ||
    hasSaturation ||
    isLossy ||
    phaseInversionRisk ||
    unsupportedLowSampleRate ||
    Math.abs(dcOffset) > DC_OFFSET_WARN_THRESHOLD ||
    hasNanOrInf
  ) {
    grade = 'WARN';
  }

  return {
    rmsDb,
    peakDb,
    dcOffset,
    clippingSamples,
    clippingRatio,
    maxConsecutiveClips,
    hasClipping,
    hasSaturation,
    silenceRatio,
    isSilent,
    hasNanOrInf,
    nonFiniteSamples: totalNonFiniteAll,
    nonFiniteRatio,
    channelCorrelation,
    phaseInversionRisk,
    perChannelStats,
    unsupportedLowSampleRate,
    nonStandardSampleRate,
    durationSeconds,
    grade
  };
}

function parseExplicitChannelIndex(policy) {
  if (typeof policy === 'number' && Number.isInteger(policy)) {
    return policy;
  }
  if (typeof policy === 'string') {
    if (policy === CHANNEL_POLICIES.CHANNEL_0) return 0;
    if (policy === CHANNEL_POLICIES.CHANNEL_1) return 1;
    const match = /^channel-(\d+)$/.exec(policy.trim().toLowerCase());
    if (match) {
      return Number.parseInt(match[1], 10);
    }
  }
  return null;
}

function policyNameForChannelIndex(idx) {
  if (idx === 0) return CHANNEL_POLICIES.CHANNEL_0;
  if (idx === 1) return CHANNEL_POLICIES.CHANNEL_1;
  return `channel-${idx}`;
}

/**
 * Construye una copia de trabajo mono (`workingMono`, ganancia 1.0) desde `originalChannels`
 * aplicando una política explícita y segura respecto a fase. NUNCA modifica `originalChannels`.
 */
export function buildWorkingMono(
  originalChannels,
  policy = CHANNEL_POLICIES.BEST_ACTIVE,
  qualityInfo = null
) {
  const channels = normalizeChannelsArg(originalChannels);
  const channelCount = channels.length;
  const warnings = [];
  const requestedPolicy =
    typeof policy === 'number' ? policyNameForChannelIndex(policy) : String(policy || CHANNEL_POLICIES.BEST_ACTIVE);

  if (channelCount === 0) {
    return {
      workingMono: new Float32Array(0),
      activeChannelIndex: null,
      channelPolicy: CHANNEL_POLICIES.MONO_NATIVE,
      requestedPolicy,
      warnings,
      sanitizedCount: 0
    };
  }

  if (channelCount === 1) {
    const explicitIdx = parseExplicitChannelIndex(policy);
    if (explicitIdx !== null && explicitIdx !== 0) {
      warnings.push(
        makeWarning(
          'CHANNEL_INDEX_OUT_OF_RANGE',
          'warn',
          `Canal solicitado (${explicitIdx}) no existe en señal mono; se conserva el canal 0.`
        )
      );
    }
    const { copy, sanitizedCount } = sanitizeChannelCopy(channels[0]);
    return {
      workingMono: copy,
      activeChannelIndex: 0,
      channelPolicy: CHANNEL_POLICIES.MONO_NATIVE,
      requestedPolicy,
      warnings,
      sanitizedCount
    };
  }

  // Señal multicanal (>= 2 canales): obtener estadísticas y correlación de fase
  const perChannelStats =
    qualityInfo && Array.isArray(qualityInfo.perChannelStats) && qualityInfo.perChannelStats.length === channelCount
      ? qualityInfo.perChannelStats
      : channels.map((ch, idx) => analyzeSingleSignal(ch, 48000, idx));

  const channelCorrelation =
    qualityInfo && qualityInfo.channelCorrelation !== undefined
      ? qualityInfo.channelCorrelation
      : computeChannelCorrelation(channels[0], channels[1]);

  const phaseInversionRisk =
    qualityInfo && typeof qualityInfo.phaseInversionRisk === 'boolean'
      ? qualityInfo.phaseInversionRisk
      : channelCorrelation !== null &&
        channelCorrelation < UNIVERSAL_AUDIO_CONFIG.PHASE_INVERSION_CORR_THRESHOLD;

  if (phaseInversionRisk) {
    warnings.push(
      makeWarning(
        'PHASE_INVERSION_RISK',
        'warn',
        `Riesgo de inversión de fase entre canales (r_LR = ${channelCorrelation.toFixed(3)} < ${UNIVERSAL_AUDIO_CONFIG.PHASE_INVERSION_CORR_THRESHOLD}). No se recomienda mezclar a mono.`,
        { channelCorrelation }
      )
    );
  }

  // 1. Selección explícita de canal ('channel-0', 'channel-1', índice numérico, 'channel-N')
  const explicitIdx = parseExplicitChannelIndex(policy);
  if (explicitIdx !== null) {
    if (explicitIdx >= 0 && explicitIdx < channelCount) {
      const { copy, sanitizedCount } = sanitizeChannelCopy(channels[explicitIdx]);
      return {
        workingMono: copy,
        activeChannelIndex: explicitIdx,
        channelPolicy: policyNameForChannelIndex(explicitIdx),
        requestedPolicy,
        warnings,
        sanitizedCount
      };
    }
    warnings.push(
      makeWarning(
        'CHANNEL_INDEX_OUT_OF_RANGE',
        'warn',
        `Canal solicitado (${explicitIdx}) fuera de rango [0..${channelCount - 1}]; se selecciona canal 0.`
      )
    );
    const { copy, sanitizedCount } = sanitizeChannelCopy(channels[0]);
    return {
      workingMono: copy,
      activeChannelIndex: 0,
      channelPolicy: CHANNEL_POLICIES.CHANNEL_0,
      requestedPolicy,
      warnings,
      sanitizedCount
    };
  }

  // 2. Mezcla mono verificada en fase ('mono-mix-phase-checked')
  if (requestedPolicy === CHANNEL_POLICIES.MONO_MIX_PHASE_CHECKED) {
    if (phaseInversionRisk) {
      warnings.push(
        makeWarning(
          'PHASE_INVERSION_MIX_BLOCKED',
          'warn',
          `Mezcla mono bloqueada por inversión de fase (r_LR = ${channelCorrelation.toFixed(3)}). Se selecciona canal 0 de forma segura sin alterar el original.`,
          { channelCorrelation, fallbackChannelIndex: 0 }
        )
      );
      const { copy, sanitizedCount } = sanitizeChannelCopy(channels[0]);
      return {
        workingMono: copy,
        activeChannelIndex: 0,
        channelPolicy: CHANNEL_POLICIES.CHANNEL_0,
        requestedPolicy,
        warnings,
        sanitizedCount
      };
    }

    const ch0 = channels[0];
    const ch1 = channels[1];
    const len = Math.min(ch0.length, ch1.length);
    const mixed = new Float32Array(len);
    let sanitizedCount = 0;
    for (let i = 0; i < len; i++) {
      const a = ch0[i];
      const b = ch1[i];
      const fa = Number.isFinite(a) ? a : (sanitizedCount++, 0.0);
      const fb = Number.isFinite(b) ? b : (sanitizedCount++, 0.0);
      mixed[i] = 0.5 * (fa + fb);
    }
    return {
      workingMono: mixed,
      activeChannelIndex: null,
      channelPolicy: CHANNEL_POLICIES.MONO_MIX_PHASE_CHECKED,
      requestedPolicy,
      warnings,
      sanitizedCount
    };
  }

  // 3. Política 'mono-native' recibida sobre multicanal -> canal 0 conservando original intacto
  if (requestedPolicy === CHANNEL_POLICIES.MONO_NATIVE) {
    warnings.push(
      makeWarning(
        'MULTICHANNEL_CH0_SELECTED',
        'info',
        `Audio de ${channelCount} canales: se analiza canal 0 conservando el multicanal original intacto.`
      )
    );
    const { copy, sanitizedCount } = sanitizeChannelCopy(channels[0]);
    return {
      workingMono: copy,
      activeChannelIndex: 0,
      channelPolicy: CHANNEL_POLICIES.CHANNEL_0,
      requestedPolicy,
      warnings,
      sanitizedCount
    };
  }

  // 4. Política por defecto para estéreo/multicanal: 'best-active'
  let bestIdx = 0;
  let bestRmsDb = perChannelStats[0].rmsDb;
  for (let c = 1; c < channelCount; c++) {
    if (perChannelStats[c].rmsDb > bestRmsDb) {
      bestRmsDb = perChannelStats[c].rmsDb;
      bestIdx = c;
    }
  }

  const bestStats = perChannelStats[bestIdx];
  const hasMutedOrMuchWeakerChannel =
    !bestStats.isSilent &&
    perChannelStats.some(
      (st, idx) =>
        idx !== bestIdx &&
        (st.isSilent || bestStats.rmsDb - st.rmsDb > UNIVERSAL_AUDIO_CONFIG.DEAD_CHANNEL_DIFF_DB)
    );

  if (hasMutedOrMuchWeakerChannel) {
    warnings.push(
      makeWarning(
        'CHANNEL_AUTO_SELECTED',
        'warn',
        `Se seleccionó automáticamente el canal ${bestIdx} (RMS ${bestStats.rmsDb.toFixed(1)} dBFS) porque otro canal está mudo o > ${UNIVERSAL_AUDIO_CONFIG.DEAD_CHANNEL_DIFF_DB} dB más débil. El original multicanal permanece intacto.`,
        { selectedChannelIndex: bestIdx, rmsDb: bestStats.rmsDb }
      )
    );
    const { copy, sanitizedCount } = sanitizeChannelCopy(channels[bestIdx]);
    return {
      workingMono: copy,
      activeChannelIndex: bestIdx,
      channelPolicy: CHANNEL_POLICIES.BEST_ACTIVE,
      requestedPolicy,
      warnings,
      sanitizedCount
    };
  }

  // Energía similar en los canales -> canal 0 conservando el estéreo/multicanal original intacto
  warnings.push(
    makeWarning(
      'MULTICHANNEL_CH0_SELECTED',
      'info',
      `Audio multicanal (${channelCount} ch) con energía equilibrada: se analiza canal 0 sin mezclar automáticamente; original preservado intacto.`
    )
  );
  const { copy, sanitizedCount } = sanitizeChannelCopy(channels[0]);
  return {
    workingMono: copy,
    activeChannelIndex: 0,
    channelPolicy: CHANNEL_POLICIES.CHANNEL_0,
    requestedPolicy,
    warnings,
    sanitizedCount
  };
}

function buildQualityWarnings(quality, isLossy, originalFormat) {
  const warnings = [];

  if (quality.durationSeconds <= 0) {
    warnings.push(makeWarning('AUDIO_EMPTY', 'error', 'La señal de audio está vacía o no tiene muestras válidas.'));
  } else if (quality.durationSeconds < UNIVERSAL_AUDIO_CONFIG.MIN_DURATION_SEC) {
    warnings.push(
      makeWarning(
        'DURATION_TOO_SHORT',
        'error',
        `Duración insuficiente (${quality.durationSeconds.toFixed(3)} s < ${UNIVERSAL_AUDIO_CONFIG.MIN_DURATION_SEC} s).`
      )
    );
  }

  if (quality.isSilent) {
    warnings.push(
      makeWarning(
        'SILENT_SIGNAL',
        'error',
        `Señal silenciosa detectada (RMS ${quality.rmsDb.toFixed(1)} dBFS, silencio ${(quality.silenceRatio * 100).toFixed(1)}%).`
      )
    );
  }

  if (quality.hasNanOrInf) {
    warnings.push(
      makeWarning(
        'NON_FINITE_SAMPLES_DETECTED',
        quality.nonFiniteRatio >= SEVERE_NON_FINITE_RATIO ? 'error' : 'warn',
        `Se detectaron ${quality.nonFiniteSamples} muestras NaN/Infinity; sanitizadas a 0 solo en la copia de trabajo (original preservado).`,
        { nonFiniteSamples: quality.nonFiniteSamples, nonFiniteRatio: quality.nonFiniteRatio }
      )
    );
  }

  if (isLossy) {
    warnings.push(
      makeWarning(
        'LOSSY_FORMAT_DETECTED',
        'warn',
        `Formato con pérdida (${originalFormat}): la compresión lossy puede alterar HNR, Shimmer, CPPS y energía de alta frecuencia (2–4 kHz).`
      )
    );
  }

  if (quality.hasSaturation) {
    warnings.push(
      makeWarning(
        'SATURATION_DETECTED',
        'warn',
        `Saturación severa detectada (${quality.clippingSamples} muestras >= 0.99, ratio ${(quality.clippingRatio * 100).toFixed(2)}%, máx. consecutivas ${quality.maxConsecutiveClips}).`
      )
    );
  } else if (quality.hasClipping) {
    warnings.push(
      makeWarning(
        'CLIPPING_DETECTED',
        'warn',
        `Clipping detectado (${quality.clippingSamples} muestras con |x| >= ${AUDIO_CONFIG.CLIP_THRESHOLD}).`
      )
    );
  }

  if (quality.phaseInversionRisk) {
    warnings.push(
      makeWarning(
        'PHASE_INVERSION_RISK',
        'warn',
        `Riesgo de inversión de fase entre canales (r_LR = ${quality.channelCorrelation.toFixed(3)} < ${UNIVERSAL_AUDIO_CONFIG.PHASE_INVERSION_CORR_THRESHOLD}).`,
        { channelCorrelation: quality.channelCorrelation }
      )
    );
  }

  if (quality.unsupportedLowSampleRate) {
    warnings.push(
      makeWarning(
        'UNSUPPORTED_LOW_SAMPLE_RATE',
        'warn',
        `Frecuencia de muestreo inferior al mínimo científico (${AUDIO_CONFIG.MIN_SUPPORTED_FS} Hz); métricas formánticas y espectrales degradadas.`
      )
    );
  } else if (quality.nonStandardSampleRate) {
    warnings.push(
      makeWarning(
        'NON_STANDARD_SAMPLE_RATE',
        'info',
        'Frecuencia de muestreo no estándar; se conserva intacta sin remuestreo destructivo.'
      )
    );
  }

  if (Math.abs(quality.dcOffset) > DC_OFFSET_WARN_THRESHOLD) {
    warnings.push(
      makeWarning(
        'HIGH_DC_OFFSET',
        'warn',
        `Desplazamiento DC elevado (${quality.dcOffset.toFixed(4)}). El original no se modifica.`
      )
    );
  }

  return warnings;
}

function toByteChunks(input) {
  if (!input) return [];
  if (input instanceof ArrayBuffer) {
    return [new Uint8Array(input)];
  }
  if (ArrayBuffer.isView(input)) {
    return [new Uint8Array(input.buffer, input.byteOffset, input.byteLength)];
  }
  if (Array.isArray(input)) {
    const chunks = [];
    for (let i = 0; i < input.length; i++) {
      const item = input[i];
      if (item instanceof ArrayBuffer) {
        chunks.push(new Uint8Array(item));
      } else if (ArrayBuffer.isView(item)) {
        chunks.push(new Uint8Array(item.buffer, item.byteOffset, item.byteLength));
      }
    }
    return chunks;
  }
  if (typeof input === 'string') {
    if (typeof TextEncoder !== 'undefined') {
      return [new TextEncoder().encode(input)];
    }
    const arr = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i++) {
      arr[i] = input.charCodeAt(i) & 0xff;
    }
    return [arr];
  }
  return [];
}

/**
 * Checksum determinista ligero síncrono de 64 bits (FNV-1a doble carril 2×32-bit -> 16 hex chars)
 * sobre bytes crudos o canales originales Float32Array[].
 */
export function computeFastChecksumHex(input) {
  const chunks = toByteChunks(input);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const FNV_PRIME = 0x01000193;

  // Incorporar cantidad de bloques/canales para distinguir arreglos con distinta partición
  h1 = Math.imul(h1 ^ chunks.length, FNV_PRIME);
  h2 = Math.imul(h2 ^ (chunks.length + 0x5a), FNV_PRIME);

  for (let c = 0; c < chunks.length; c++) {
    const bytes = chunks[c];
    const len = bytes.length;
    h1 = Math.imul(h1 ^ (len & 0xff), FNV_PRIME);
    h2 = Math.imul(h2 ^ ((len >>> 8) & 0xff), FNV_PRIME);
    for (let i = 0; i < len; i++) {
      const b = bytes[i];
      h1 = Math.imul(h1 ^ b, FNV_PRIME);
      h2 = Math.imul(h2 ^ (b ^ 0x5a), FNV_PRIME);
    }
    // Mezcla cruzada por bloque/canal
    h2 = Math.imul(h2 ^ (h1 >>> 16), FNV_PRIME);
    h1 = Math.imul(h1 ^ (h2 >>> 16), FNV_PRIME);
  }

  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

// Constantes FIPS 180-4 para fallback SHA-256 en entornos sin Web Crypto Subtle
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function sha256PureJs(bytes) {
  const bitLen = bytes.length * 8;
  const paddedLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const msg = new Uint8Array(paddedLen);
  msg.set(bytes, 0);
  msg[bytes.length] = 0x80;

  const view = new DataView(msg.buffer);
  const hiBits = Math.floor(bitLen / 0x100000000);
  const loBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hiBits, false);
  view.setUint32(paddedLen - 4, loBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Calcula SHA-256 hexadecimal (64 chars) asíncrono usando `globalThis.crypto.subtle`
 * si está disponible, con fallback puro JS FIPS 180-4 para entornos sin SubtleCrypto.
 */
export async function computeSha256Hex(arrayBuffer) {
  const chunks = toByteChunks(arrayBuffer);
  let bytes;
  if (chunks.length === 0) {
    bytes = new Uint8Array(0);
  } else if (chunks.length === 1) {
    bytes = chunks[0];
  } else {
    const totalLen = chunks.reduce((sum, ch) => sum + ch.byteLength, 0);
    bytes = new Uint8Array(totalLen);
    let offset = 0;
    for (const ch of chunks) {
      bytes.set(ch, offset);
      offset += ch.byteLength;
    }
  }

  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    const digest = await subtle.digest('SHA-256', bytes);
    const out = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < out.length; i++) {
      hex += out[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  return sha256PureJs(bytes);
}

/**
 * Re-selecciona el canal de trabajo (`Ch1 / Ch2 / Mezcla verificada / Best-Active`)
 * sobre un objeto `CanonicalAudio` existente SIN modificar nunca `originalChannels`.
 */
export function reselectWorkingChannel(canonicalAudio, requestedPolicy) {
  if (!canonicalAudio || !canonicalAudio.samples || !Array.isArray(canonicalAudio.samples.originalChannels)) {
    throw new TypeError('canonicalAudio inválido: falta samples.originalChannels.');
  }

  const originalChannels = canonicalAudio.samples.originalChannels;
  const originalSampleRate = canonicalAudio.originalSampleRate;
  const isLossy = Boolean(canonicalAudio.isLossy);

  const preQuality = analyzeAudioQuality(originalChannels, originalSampleRate, { isLossy });
  const channelSelection = buildWorkingMono(originalChannels, requestedPolicy, preQuality);
  const quality = analyzeAudioQuality(originalChannels, originalSampleRate, {
    isLossy,
    workingMono: channelSelection.workingMono
  });

  // Conservar advertencias externas/de fuente (p.ej. EXTENSION_MISMATCH, LOSSY_FORMAT_DETECTED)
  // reemplazando las advertencias previas de selección de canal y calidad por las actualizadas.
  const preservedSourceWarnings = normalizeIncomingWarnings(canonicalAudio.warnings).filter(
    (w) => !CHANNEL_WARNING_CODES.has(w.code) && !QUALITY_WARNING_CODES.has(w.code)
  );
  const qualityWarnings = buildQualityWarnings(quality, isLossy, canonicalAudio.originalFormat);
  const warnings = mergeUniqueWarnings(preservedSourceWarnings, channelSelection.warnings, qualityWarnings);

  return {
    ...canonicalAudio,
    samples: {
      workingMono: channelSelection.workingMono,
      originalChannels,
      activeChannelIndex: channelSelection.activeChannelIndex,
      channelPolicy: channelSelection.channelPolicy
    },
    originalPreserved: true,
    quality,
    warnings
  };
}

/**
 * Constructor principal del Contrato PCM Canónico (`CanonicalAudio`).
 * Acepta entradas de `audioDecoder.js`/`audioImporter.js`, `databaseAdapter.js`
 * o captura de micrófono (`micCapture.js` / `VoiceAudioBuffer`).
 */
export function normalizeToCanonicalAudio(decodedInput, options = {}) {
  const input = decodedInput && typeof decodedInput === 'object' ? decodedInput : {};
  const originalChannels = extractInputChannels(input);
  const channelCount = originalChannels.length;

  const originalSampleRate = Number(
    options.originalSampleRate ??
      options.sampleRate ??
      input.originalSampleRate ??
      input.sampleRate ??
      0
  );

  const inferredSourceType =
    input.rawPcm || input.recordedSamples !== undefined
      ? SOURCE_TYPES.MICROPHONE
      : SOURCE_TYPES.FILE;
  const sourceType = options.sourceType ?? input.sourceType ?? inferredSourceType;

  const originalFormat =
    options.originalFormat ??
    input.originalFormat ??
    input.format ??
    (sourceType === SOURCE_TYPES.MICROPHONE ? AUDIO_FORMATS.PCM_LIVE : AUDIO_FORMATS.UNKNOWN);

  const codec = options.codec ?? input.codec ?? originalFormat;

  const bitDepth =
    options.bitDepth ??
    input.bitDepth ??
    (sourceType === SOURCE_TYPES.MICROPHONE ? 32 : null);

  const encoding =
    options.encoding ??
    input.encoding ??
    (sourceType === SOURCE_TYPES.MICROPHONE ? 'float32-pcm' : 'pcm');

  const normalizedFmtLower = typeof originalFormat === 'string' ? originalFormat.toLowerCase() : '';
  const formatIsLossy =
    LOSSY_FORMATS.includes(originalFormat) || LOSSY_FORMATS.includes(normalizedFmtLower);
  const isLossy = Boolean(options.isLossy ?? input.isLossy ?? formatIsLossy);

  const durationSeconds =
    channelCount > 0 && Number.isFinite(originalSampleRate) && originalSampleRate > 0
      ? originalChannels[0].length / originalSampleRate
      : 0.0;

  const defaultPolicy =
    channelCount <= 1 ? CHANNEL_POLICIES.MONO_NATIVE : CHANNEL_POLICIES.BEST_ACTIVE;
  const requestedPolicy = options.channelPolicy ?? input.channelPolicy ?? defaultPolicy;

  // Paso 1: Calidad sobre canales originales (sin modificarlos)
  const preQuality = analyzeAudioQuality(originalChannels, originalSampleRate, { isLossy });

  // Paso 2: Construcción de copia de trabajo mono (ganancia 1.0, sin normalización destructiva)
  const channelSelection = buildWorkingMono(originalChannels, requestedPolicy, preQuality);

  // Paso 3: Métricas de calidad integradas (canales originales + copia de trabajo)
  const quality = analyzeAudioQuality(originalChannels, originalSampleRate, {
    isLossy,
    workingMono: channelSelection.workingMono
  });

  // Paso 4: Checksum determinista sobre bytes originales (si existen) o muestras originales intactas
  const rawBytes = options.rawBytes ?? input.rawBytes ?? options.arrayBuffer ?? input.arrayBuffer ?? null;
  const checksum =
    typeof options.checksum === 'string' && options.checksum.length > 0
      ? options.checksum
      : typeof input.checksum === 'string' && input.checksum.length > 0
        ? input.checksum
        : computeFastChecksumHex(rawBytes || originalChannels);

  const audioId =
    options.audioId ??
    input.audioId ??
    input.recordingId ??
    input.id ??
    `${sourceType}-${checksum.slice(0, 12)}`;

  const incomingWarnings = normalizeIncomingWarnings(input.warnings);
  const optionWarnings = normalizeIncomingWarnings(options.warnings);
  const qualityWarnings = buildQualityWarnings(quality, isLossy, originalFormat);
  const warnings = mergeUniqueWarnings(
    incomingWarnings,
    optionWarnings,
    channelSelection.warnings,
    qualityWarnings
  );

  const metadata = {
    ...(input.metadata && typeof input.metadata === 'object' ? input.metadata : {}),
    ...(options.metadata && typeof options.metadata === 'object' ? options.metadata : {}),
    fileName: options.fileName ?? input.fileName ?? input.metadata?.fileName ?? null,
    fileSize: options.fileSize ?? input.fileSize ?? input.metadata?.fileSize ?? null,
    normalizationGain: 1.0,
    resampled: false,
    noiseReductionApplied: false,
    dynamicCompressionApplied: false
  };

  return {
    audioId: String(audioId),
    sourceType,
    originalFormat,
    codec,
    originalSampleRate,
    channelCount,
    durationSeconds,
    bitDepth,
    encoding,
    isLossy,
    samples: {
      workingMono: channelSelection.workingMono,
      originalChannels,
      activeChannelIndex: channelSelection.activeChannelIndex,
      channelPolicy: channelSelection.channelPolicy
    },
    originalPreserved: true,
    checksum,
    quality,
    warnings,
    metadata
  };
}

/**
 * Extrae una copia de trabajo independiente de un segmento temporal `[startSec, startSec + maxDurationSec]`
 * desde `canonicalAudio.samples.workingMono`, sin modificar nunca la señal original ni la copia maestra.
 */
export function extractWorkingSegment(
  canonicalAudio,
  startSec = 0.0,
  maxDurationSec = UNIVERSAL_AUDIO_CONFIG.SEGMENT_WINDOW_SEC
) {
  if (!canonicalAudio || !canonicalAudio.samples || !(canonicalAudio.samples.workingMono instanceof Float32Array)) {
    throw new TypeError('canonicalAudio inválido: falta samples.workingMono.');
  }

  const workingMono = canonicalAudio.samples.workingMono;
  const fs = canonicalAudio.originalSampleRate;
  const totalSamples = workingMono.length;

  if (totalSamples === 0 || !Number.isFinite(fs) || fs <= 0) {
    return {
      samples: new Float32Array(0),
      startSec: 0.0,
      endSec: 0.0,
      durationSec: 0.0,
      startSample: 0,
      endSample: 0
    };
  }

  const safeStartSec = Number.isFinite(startSec) && startSec > 0 ? startSec : 0.0;
  const safeMaxDur =
    Number.isFinite(maxDurationSec) && maxDurationSec > 0
      ? maxDurationSec
      : UNIVERSAL_AUDIO_CONFIG.SEGMENT_WINDOW_SEC;

  const startSample = Math.min(totalSamples, Math.max(0, Math.round(safeStartSec * fs)));
  const maxSamples = Math.max(0, Math.round(safeMaxDur * fs));
  const endSample = Math.min(totalSamples, startSample + maxSamples);

  // .slice() garantiza una copia independiente (no comparte buffer con workingMono ni originalChannels)
  const samples = workingMono.slice(startSample, endSample);
  const actualStartSec = startSample / fs;
  const actualEndSec = endSample / fs;
  const durationSec = (endSample - startSample) / fs;

  return {
    samples,
    startSec: actualStartSec,
    endSec: actualEndSec,
    durationSec,
    startSample,
    endSample
  };
}

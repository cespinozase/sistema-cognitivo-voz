/**
 * Módulo de Metadatos, Trazabilidad y Comparabilidad de Procedencia de Audio.
 * Implementa ADR-001, ADR-005 y ADR-006 para SISTEMA_COGNITIVO_VOZ.
 * Cero dependencias externas, 100 % compatible con Node.js y navegador (structuredClone-safe).
 */
import {
  ALGORITHM_VERSIONS,
  AUDIO_CONFIG,
  AUDIO_FORMATS,
  CHANNEL_POLICIES,
  CPPS_CONFIG,
  LOSSY_FORMATS,
  SOURCE_TYPES,
  getFFTConfigForSampleRate,
  getKaiserStage1Spec
} from '../config/constants.js';

let _audioIdSeq = 0;

const VALID_SOURCE_TYPES = new Set([
  SOURCE_TYPES.DATABASE,
  SOURCE_TYPES.FILE,
  SOURCE_TYPES.MICROPHONE
]);

const SOURCE_BADGES = Object.freeze({
  [SOURCE_TYPES.DATABASE]: '[BD]',
  [SOURCE_TYPES.FILE]: '[ARCHIVO]',
  [SOURCE_TYPES.MICROPHONE]: '[MIC]'
});

const SOURCE_LABELS_ES = Object.freeze({
  [SOURCE_TYPES.DATABASE]: 'Base de datos',
  [SOURCE_TYPES.FILE]: 'Archivo local',
  [SOURCE_TYPES.MICROPHONE]: 'Micrófono en vivo'
});

const FORMAT_SHORT_LABELS = Object.freeze({
  [AUDIO_FORMATS.WAV_PCM]: 'WAV',
  [AUDIO_FORMATS.WAV_FLOAT]: 'WAV Float',
  [AUDIO_FORMATS.AIFF]: 'AIFF',
  [AUDIO_FORMATS.FLAC]: 'FLAC',
  [AUDIO_FORMATS.MP3]: 'MP3',
  [AUDIO_FORMATS.M4A_AAC]: 'M4A/AAC',
  [AUDIO_FORMATS.OGG_VORBIS]: 'OGG/Vorbis',
  [AUDIO_FORMATS.OGG_OPUS]: 'OGG/Opus',
  [AUDIO_FORMATS.WEBM_OPUS]: 'WebM/Opus',
  [AUDIO_FORMATS.PCM_LIVE]: 'PCM',
  [AUDIO_FORMATS.UNKNOWN]: 'Audio'
});

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPlainObject(v) {
  if (!v || typeof v !== 'object') return false;
  if (Array.isArray(v) || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function deepClonePlain(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value;
  if (Array.isArray(value)) return value.map((item) => deepClonePlain(item));
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v !== 'function' && v !== undefined) {
        out[k] = deepClonePlain(v);
      }
    }
    return out;
  }
  return value;
}

function deepFreeze(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value;
  if (Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
    return Object.freeze(value);
  }
  return value;
}

function cleanString(v) {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function fnv1a32FromString(str, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function fnv64HexFromBytes(bytes) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  const len = bytes.length;
  const stride = len > 2000000 ? Math.max(1, Math.floor(len / 500000)) : 1;

  for (let i = 0; i < len; i += stride) {
    const b = bytes[i] & 0xff;
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (b ^ (i & 0xff)) & 0xff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }

  // Incluir longitud exacta para evitar colisiones por stride
  h1 ^= len >>> 0;
  h1 = Math.imul(h1, 0x01000193) >>> 0;
  h2 ^= (len ^ 0xa5a5a5a5) >>> 0;
  h2 = Math.imul(h2, 0x01000193) >>> 0;

  return `fnv64:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function fnv64HexFromSamples(samples, sampleRate, channelCount) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  const len = samples.length;
  const stride = len > 1000000 ? Math.max(1, Math.floor(len / 500000)) : 1;

  const mixInt = (val) => {
    const v = val | 0;
    h1 ^= v & 0xff;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h1 ^= (v >>> 8) & 0xff;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (v >>> 16) & 0xff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
    h2 ^= (v >>> 24) & 0xff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  };

  mixInt(Math.round(isFiniteNum(sampleRate) ? sampleRate : 0));
  mixInt(Math.round(isFiniteNum(channelCount) ? channelCount : 1));
  mixInt(len);

  for (let i = 0; i < len; i += stride) {
    const x = samples[i];
    const clamped = Number.isFinite(x) ? Math.max(-2.0, Math.min(2.0, x)) : 0;
    const q = Math.round(clamped * 32768);
    h1 ^= q & 0xff;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (q >>> 8) & 0xff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }

  return `fnv64:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function fnv64HexFromString(text) {
  const h1 = fnv1a32FromString(text, 0x811c9dc5);
  const h2 = fnv1a32FromString(`${text}|${text.length}`, 0x9e3779b1);
  return `fnv64:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function normalizeSourceType(rawSource, fallbackHints = {}) {
  if (typeof rawSource === 'string') {
    const s = rawSource.trim().toLowerCase();
    if (s === 'database' || s === 'db' || s === 'bd') return SOURCE_TYPES.DATABASE;
    if (s === 'file' || s === 'archivo' || s === 'local' || s === 'upload') return SOURCE_TYPES.FILE;
    if (s === 'microphone' || s === 'mic' || s === 'microfono' || s === 'micrófono' || s === 'live') {
      return SOURCE_TYPES.MICROPHONE;
    }
    if (VALID_SOURCE_TYPES.has(s)) return s;
  }
  if (fallbackHints.recordId) return SOURCE_TYPES.DATABASE;
  if (fallbackHints.fileName) return SOURCE_TYPES.FILE;
  return SOURCE_TYPES.MICROPHONE;
}

function normalizeFormat(rawFormat, sourceType) {
  const s = cleanString(rawFormat)?.toLowerCase();
  if (!s) {
    return sourceType === SOURCE_TYPES.MICROPHONE ? AUDIO_FORMATS.PCM_LIVE : AUDIO_FORMATS.UNKNOWN;
  }
  if (Object.values(AUDIO_FORMATS).includes(s)) return s;
  if (s === 'wav' || s === 'wave' || s === 'riff-wav' || s === 'pcm-wav') return AUDIO_FORMATS.WAV_PCM;
  if (s === 'wav-ieee-float' || s === 'ieee-float') return AUDIO_FORMATS.WAV_FLOAT;
  if (s === 'aif' || s === 'aifc') return AUDIO_FORMATS.AIFF;
  if (s === 'm4a' || s === 'aac' || s === 'mp4' || s === 'mp4-aac') return AUDIO_FORMATS.M4A_AAC;
  if (s === 'ogg' || s === 'vorbis') return AUDIO_FORMATS.OGG_VORBIS;
  if (s === 'opus') return AUDIO_FORMATS.OGG_OPUS;
  if (s === 'webm') return AUDIO_FORMATS.WEBM_OPUS;
  if (s === 'pcm' || s === 'live-pcm') return AUDIO_FORMATS.PCM_LIVE;
  return s;
}

function inferIsLossy(explicitIsLossy, originalFormat, codec) {
  if (typeof explicitIsLossy === 'boolean') return explicitIsLossy;
  if (LOSSY_FORMATS.includes(originalFormat)) return true;
  const combined = `${originalFormat || ''} ${codec || ''}`.toLowerCase();
  return /\b(mp3|mpeg|aac|m4a|mp4|ogg|vorbis|opus|webm|wma|amr|lossy)\b/.test(combined);
}

function inferCodec(rawCodec, originalFormat, bitDepth) {
  const c = cleanString(rawCodec);
  if (c) return c;
  switch (originalFormat) {
    case AUDIO_FORMATS.WAV_PCM:
      return isFiniteNum(bitDepth) ? `pcm_s${Math.round(bitDepth)}le` : 'pcm';
    case AUDIO_FORMATS.WAV_FLOAT:
      return isFiniteNum(bitDepth) ? `pcm_f${Math.round(bitDepth)}le` : 'pcm_f32le';
    case AUDIO_FORMATS.AIFF:
      return isFiniteNum(bitDepth) ? `pcm_s${Math.round(bitDepth)}be` : 'aiff_pcm';
    case AUDIO_FORMATS.FLAC:
      return 'flac';
    case AUDIO_FORMATS.MP3:
      return 'mp3';
    case AUDIO_FORMATS.M4A_AAC:
      return 'aac';
    case AUDIO_FORMATS.OGG_VORBIS:
      return 'vorbis';
    case AUDIO_FORMATS.OGG_OPUS:
    case AUDIO_FORMATS.WEBM_OPUS:
      return 'opus';
    case AUDIO_FORMATS.PCM_LIVE:
      return 'pcm_f32';
    default:
      return 'unknown';
  }
}

function inferEncoding(rawEncoding, originalFormat, codec, bitDepth) {
  const e = cleanString(rawEncoding);
  if (e) return e;
  switch (originalFormat) {
    case AUDIO_FORMATS.WAV_PCM:
      return isFiniteNum(bitDepth) ? `WAV PCM ${Math.round(bitDepth)}-bit` : 'WAV PCM';
    case AUDIO_FORMATS.WAV_FLOAT:
      return isFiniteNum(bitDepth) ? `WAV IEEE Float ${Math.round(bitDepth)}-bit` : 'WAV IEEE Float 32-bit';
    case AUDIO_FORMATS.AIFF:
      return isFiniteNum(bitDepth) ? `AIFF PCM ${Math.round(bitDepth)}-bit` : 'AIFF PCM';
    case AUDIO_FORMATS.FLAC:
      return isFiniteNum(bitDepth) ? `FLAC ${Math.round(bitDepth)}-bit` : 'FLAC sin pérdida';
    case AUDIO_FORMATS.MP3:
      return 'MP3 (con pérdida)';
    case AUDIO_FORMATS.M4A_AAC:
      return 'M4A/AAC (con pérdida)';
    case AUDIO_FORMATS.OGG_VORBIS:
      return 'OGG Vorbis (con pérdida)';
    case AUDIO_FORMATS.OGG_OPUS:
      return 'OGG Opus (con pérdida)';
    case AUDIO_FORMATS.WEBM_OPUS:
      return 'WebM Opus (con pérdida)';
    case AUDIO_FORMATS.PCM_LIVE:
      return 'PCM Float32 en vivo';
    default:
      return codec && codec !== 'unknown' ? codec : 'Desconocido';
  }
}

function formatSampleRateKHz(fs) {
  if (!isFiniteNum(fs) || fs <= 0) return '-- kHz';
  const khz = fs / 1000;
  const rounded1 = Math.round(khz * 10) / 10;
  if (Math.abs(khz - rounded1) < 1e-4) {
    return `${rounded1.toFixed(1)} kHz`;
  }
  return `${khz.toFixed(2)} kHz`;
}

function computeAnalysisParams(sampleRate, overrideParams = null) {
  const ov = isPlainObject(overrideParams) ? overrideParams : {};
  const hasValidFs = isFiniteNum(sampleRate) && sampleRate >= AUDIO_CONFIG.MIN_SUPPORTED_FS;
  const fftCfg = hasValidFs ? getFFTConfigForSampleRate(sampleRate) : null;
  const kaiserSpec = hasValidFs ? getKaiserStage1Spec(sampleRate) : null;

  return {
    fftSize: isFiniteNum(ov.fftSize) ? ov.fftSize : (fftCfg ? fftCfg.fftSize : 4096),
    hopSize: isFiniteNum(ov.hopSize) ? ov.hopSize : (fftCfg ? fftCfg.hopSize : 512),
    lpcOrder: isFiniteNum(ov.lpcOrder) ? ov.lpcOrder : (kaiserSpec ? kaiserSpec.lpcOrder : 14),
    cppsTargetFs: isFiniteNum(ov.cppsTargetFs) ? ov.cppsTargetFs : CPPS_CONFIG.TARGET_FS
  };
}

function extractDeviceLabelFromAny(obj) {
  if (!obj || typeof obj !== 'object') return null;
  return (
    cleanString(obj.deviceLabel) ||
    cleanString(obj.extra?.deviceLabel) ||
    cleanString(obj.metadata?.extra?.deviceLabel) ||
    cleanString(obj.metadata?.deviceLabel) ||
    cleanString(obj.provenance?.extra?.deviceLabel) ||
    cleanString(obj.audio?.deviceLabel) ||
    cleanString(obj.quality?.deviceLabel) ||
    null
  );
}

/**
 * Genera un identificador único y trazable con formato `aud_<source>_<ts>_<seq>`.
 * @param {'database'|'file'|'microphone'|string} sourceType
 * @param {string|number} [seedHint]
 * @returns {string}
 */
export function generateAudioId(sourceType, seedHint) {
  _audioIdSeq = (_audioIdSeq + 1) >>> 0;
  const normalized = normalizeSourceType(sourceType, {});
  const srcToken = VALID_SOURCE_TYPES.has(normalized)
    ? normalized
    : (cleanString(sourceType)?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'audio');
  const ts = Date.now();
  const seqStr = String(_audioIdSeq).padStart(4, '0');
  const hintStr = seedHint !== undefined && seedHint !== null ? String(seedHint).trim() : '';
  if (hintStr.length > 0) {
    const tag = fnv1a32FromString(hintStr).toString(36).padStart(6, '0').slice(0, 6);
    return `aud_${srcToken}_${ts}_${seqStr}${tag}`;
  }
  return `aud_${srcToken}_${ts}_${seqStr}`;
}

/**
 * Construye una estructura completa e inmutable de metadatos de procedencia y análisis.
 * @param {object} canonicalAudio - Contrato CanonicalAudio o metadatos parciales
 * @param {object} [context={}] - Contexto adicional (override no destructivo)
 * @returns {Readonly<object>}
 */
export function buildAudioMetadata(canonicalAudio, context = {}) {
  const ca = canonicalAudio && typeof canonicalAudio === 'object' ? canonicalAudio : {};
  const caMeta = isPlainObject(ca.metadata) ? ca.metadata : {};
  const caFmt = isPlainObject(ca.format) ? ca.format : {};
  const caSamples = isPlainObject(ca.samples) ? ca.samples : {};
  const ctx = context && typeof context === 'object' ? context : {};

  const fileName =
    cleanString(ctx.fileName) ??
    cleanString(ca.fileName) ??
    cleanString(caMeta.fileName) ??
    cleanString(ca.file?.name) ??
    null;

  const recordId =
    cleanString(ctx.recordId) ??
    cleanString(ca.recordId) ??
    cleanString(caMeta.recordId) ??
    cleanString(ctx.dbMetadata?.recordId) ??
    cleanString(ca.dbMetadata?.recordId) ??
    null;

  const subjectId =
    cleanString(ctx.subjectId) ??
    cleanString(ca.subjectId) ??
    cleanString(caMeta.subjectId) ??
    cleanString(ctx.dbMetadata?.subjectId) ??
    cleanString(ca.dbMetadata?.subjectId) ??
    cleanString(caMeta.dbMetadata?.subjectId) ??
    null;

  const sourceType = normalizeSourceType(
    ctx.sourceType ?? ca.sourceType ?? caMeta.sourceType,
    { fileName, recordId }
  );

  const deviceLabel =
    cleanString(ctx.deviceLabel) ??
    cleanString(ctx.extra?.deviceLabel) ??
    extractDeviceLabelFromAny(ca) ??
    null;

  const displayName =
    cleanString(ctx.displayName) ??
    cleanString(ca.displayName) ??
    cleanString(caMeta.displayName) ??
    fileName ??
    (recordId ? (subjectId ? `${recordId} (${subjectId})` : recordId) : null) ??
    deviceLabel ??
    SOURCE_LABELS_ES[sourceType] ??
    'Señal de audio';

  const originalSampleRateCandidate =
    ctx.originalSampleRate ??
    ctx.sampleRate ??
    ca.originalSampleRate ??
    ca.sampleRate ??
    caMeta.originalSampleRate ??
    caFmt.sampleRate ??
    caSamples.sampleRate;
  const originalSampleRate =
    isFiniteNum(originalSampleRateCandidate) && originalSampleRateCandidate > 0
      ? Math.round(originalSampleRateCandidate)
      : null;

  const rawChannels = Array.isArray(caSamples.originalChannels) ? caSamples.originalChannels : null;
  const channelCountCandidate =
    ctx.channelCount ??
    ca.channelCount ??
    caMeta.channelCount ??
    caFmt.channelCount ??
    (rawChannels ? rawChannels.length : null);
  const channelCount =
    isFiniteNum(channelCountCandidate) && channelCountCandidate >= 1
      ? Math.round(channelCountCandidate)
      : 1;

  const channelPolicy =
    cleanString(ctx.channelPolicy) ??
    cleanString(caSamples.channelPolicy) ??
    cleanString(ca.channelPolicy) ??
    cleanString(caMeta.channelPolicy) ??
    (channelCount === 1 ? CHANNEL_POLICIES.MONO_NATIVE : CHANNEL_POLICIES.BEST_ACTIVE);

  const rawActiveCh =
    ctx.activeChannelIndex ??
    caSamples.activeChannelIndex ??
    ca.activeChannelIndex ??
    caMeta.activeChannelIndex;
  let activeChannelIndex;
  if (channelPolicy === CHANNEL_POLICIES.MONO_MIX_PHASE_CHECKED) {
    activeChannelIndex = null;
  } else if (isFiniteNum(rawActiveCh) && rawActiveCh >= 0) {
    activeChannelIndex = Math.min(channelCount - 1, Math.round(rawActiveCh));
  } else if (channelPolicy === CHANNEL_POLICIES.CHANNEL_1 && channelCount > 1) {
    activeChannelIndex = 1;
  } else {
    activeChannelIndex = 0;
  }

  const originalFormat = normalizeFormat(
    ctx.originalFormat ?? ca.originalFormat ?? caMeta.originalFormat ?? caFmt.format ?? caFmt.container,
    sourceType
  );

  const bitDepthCandidate =
    ctx.bitDepth ??
    ca.bitDepth ??
    caMeta.bitDepth ??
    caFmt.bitDepth;
  const bitDepth =
    isFiniteNum(bitDepthCandidate) && bitDepthCandidate > 0
      ? Math.round(bitDepthCandidate)
      : (originalFormat === AUDIO_FORMATS.PCM_LIVE ? 32 : null);

  const codec = inferCodec(
    ctx.codec ?? ca.codec ?? caMeta.codec ?? caFmt.codec,
    originalFormat,
    bitDepth
  );

  const encoding = inferEncoding(
    ctx.encoding ?? ca.encoding ?? caMeta.encoding ?? caFmt.encoding,
    originalFormat,
    codec,
    bitDepth
  );

  const isLossy = inferIsLossy(
    ctx.isLossy ?? ca.isLossy ?? caMeta.isLossy ?? caFmt.isLossy,
    originalFormat,
    codec
  );

  const workingMono = ArrayBuffer.isView(caSamples.workingMono)
    ? caSamples.workingMono
    : (rawChannels && rawChannels.length > 0 && ArrayBuffer.isView(rawChannels[0]) ? rawChannels[0] : null);

  const durationCandidate =
    ctx.durationSeconds ??
    ctx.durationSec ??
    ca.durationSeconds ??
    ca.durationSec ??
    caMeta.durationSeconds ??
    (workingMono && originalSampleRate ? workingMono.length / originalSampleRate : null);
  const durationSeconds =
    isFiniteNum(durationCandidate) && durationCandidate >= 0
      ? Number(durationCandidate.toFixed(6))
      : 0;

  let checksum =
    cleanString(ctx.checksum) ??
    cleanString(ca.checksum) ??
    cleanString(caMeta.checksum) ??
    null;

  if (!checksum) {
    const rawBytes = ctx.rawBytes ?? ca.rawBytes;
    if (rawBytes instanceof Uint8Array) {
      checksum = fnv64HexFromBytes(rawBytes);
    } else if (rawBytes instanceof ArrayBuffer) {
      checksum = fnv64HexFromBytes(new Uint8Array(rawBytes));
    } else if (workingMono && workingMono.length > 0) {
      checksum = fnv64HexFromSamples(workingMono, originalSampleRate, channelCount);
    } else {
      const fingerprint = [
        sourceType,
        displayName,
        fileName || '',
        recordId || '',
        originalFormat,
        codec,
        String(originalSampleRate ?? ''),
        String(channelCount),
        String(durationSeconds)
      ].join('|');
      checksum = fnv64HexFromString(fingerprint);
    }
  }

  const audioId =
    cleanString(ctx.audioId) ??
    cleanString(ca.audioId) ??
    cleanString(caMeta.audioId) ??
    generateAudioId(sourceType, recordId || fileName || checksum);

  const rawSeg = ctx.activeSegment ?? ca.activeSegment ?? caMeta.activeSegment ?? null;
  let segStart = isFiniteNum(rawSeg?.startSec) ? Math.max(0, rawSeg.startSec) : 0;
  if (durationSeconds > 0 && segStart > durationSeconds) segStart = durationSeconds;

  let segEnd;
  if (isFiniteNum(rawSeg?.endSec)) {
    segEnd = Math.max(segStart, durationSeconds > 0 ? Math.min(durationSeconds, rawSeg.endSec) : rawSeg.endSec);
  } else if (isFiniteNum(rawSeg?.durationSec)) {
    const tentativeEnd = segStart + Math.max(0, rawSeg.durationSec);
    segEnd = durationSeconds > 0 ? Math.min(durationSeconds, tentativeEnd) : tentativeEnd;
  } else {
    segEnd = durationSeconds > 0 ? Math.min(durationSeconds, segStart + AUDIO_CONFIG.DURATION_SEC) : 0;
  }
  const activeSegment = {
    startSec: Number(segStart.toFixed(6)),
    endSec: Number(segEnd.toFixed(6)),
    durationSec: Number(Math.max(0, segEnd - segStart).toFixed(6))
  };

  const analysisParams = computeAnalysisParams(
    originalSampleRate,
    ctx.analysisParams ?? ca.analysisParams ?? caMeta.analysisParams
  );

  const decoderUsed =
    cleanString(ctx.decoderUsed) ??
    cleanString(ca.decoderUsed) ??
    cleanString(caMeta.decoderUsed) ??
    cleanString(caFmt.decoderUsed) ??
    (sourceType === SOURCE_TYPES.MICROPHONE ? 'live-pcm-capture' : 'unknown');

  const recordedAt =
    cleanString(ctx.recordedAt) ??
    cleanString(ca.recordedAt) ??
    cleanString(caMeta.recordedAt) ??
    cleanString(ctx.dbMetadata?.recordedAt) ??
    cleanString(ca.dbMetadata?.recordedAt) ??
    null;

  const importedAt =
    cleanString(ctx.importedAt) ??
    cleanString(ca.importedAt) ??
    cleanString(caMeta.importedAt) ??
    null;

  const analyzedAt =
    cleanString(ctx.analyzedAt) ??
    cleanString(ca.analyzedAt) ??
    cleanString(caMeta.analyzedAt) ??
    null;

  const rawDbMeta = ctx.dbMetadata ?? ca.dbMetadata ?? caMeta.dbMetadata ?? null;
  const dbMetadata = isPlainObject(rawDbMeta) ? deepClonePlain(rawDbMeta) : null;

  const mergedExtra = {
    ...(isPlainObject(caMeta.extra) ? deepClonePlain(caMeta.extra) : {}),
    ...(isPlainObject(ca.extra) ? deepClonePlain(ca.extra) : {}),
    ...(isPlainObject(ctx.extra) ? deepClonePlain(ctx.extra) : {})
  };
  if (deviceLabel && !mergedExtra.deviceLabel) {
    mergedExtra.deviceLabel = deviceLabel;
  }
  if (typeof caSamples.originalPreserved === 'boolean' && mergedExtra.originalPreserved === undefined) {
    mergedExtra.originalPreserved = caSamples.originalPreserved;
  }
  if (isFiniteNum(caSamples.phaseCorrelation) && mergedExtra.phaseCorrelation === undefined) {
    mergedExtra.phaseCorrelation = caSamples.phaseCorrelation;
  }
  if (typeof caFmt.extensionMismatch === 'boolean' && mergedExtra.extensionMismatch === undefined) {
    mergedExtra.extensionMismatch = caFmt.extensionMismatch;
  }
  if (isFiniteNum(ca.fileSizeBytes) && mergedExtra.fileSizeBytes === undefined) {
    mergedExtra.fileSizeBytes = ca.fileSizeBytes;
  }

  const metadata = {
    audioId,
    sourceType,
    displayName,
    fileName,
    recordId,
    subjectId,
    originalFormat,
    codec,
    encoding,
    isLossy,
    originalSampleRate,
    channelCount,
    channelPolicy,
    activeChannelIndex,
    bitDepth,
    durationSeconds,
    checksum,
    recordedAt,
    importedAt,
    analyzedAt,
    decoderUsed,
    activeSegment,
    analysisParams,
    algorithmVersions: ALGORITHM_VERSIONS,
    dbMetadata,
    extra: mergedExtra
  };

  return deepFreeze(metadata);
}

/**
 * Genera un resumen compacto de procedencia para la interfaz de usuario.
 * Ej.: "[ARCHIVO] toma.wav · WAV 16-bit · 44.1 kHz · 2ch"
 * @param {object} canonicalAudioOrMeta
 * @returns {string}
 */
export function summarizeProvenanceShort(canonicalAudioOrMeta) {
  if (!canonicalAudioOrMeta || typeof canonicalAudioOrMeta !== 'object') {
    return '[AUDIO] Sin metadatos';
  }

  const src = canonicalAudioOrMeta.provenance
    ? canonicalAudioOrMeta.provenance
    : (isPlainObject(canonicalAudioOrMeta.metadata) && canonicalAudioOrMeta.metadata.audioId
      ? canonicalAudioOrMeta.metadata
      : canonicalAudioOrMeta);

  const meta = src.audioId && src.originalFormat
    ? src
    : buildAudioMetadata(src, { audioId: 'aud_summary_0_0000' });

  const badge = SOURCE_BADGES[meta.sourceType] || '[AUDIO]';
  const name =
    meta.fileName ||
    meta.displayName ||
    meta.recordId ||
    meta.extra?.deviceLabel ||
    SOURCE_LABELS_ES[meta.sourceType] ||
    'Señal';

  const baseFmtLabel = FORMAT_SHORT_LABELS[meta.originalFormat] || String(meta.originalFormat || 'Audio').toUpperCase();
  const showBitDepth =
    !meta.isLossy &&
    isFiniteNum(meta.bitDepth) &&
    meta.originalFormat !== AUDIO_FORMATS.PCM_LIVE;
  const fmtPart = showBitDepth ? `${baseFmtLabel} ${meta.bitDepth}-bit` : baseFmtLabel;
  const fsPart = formatSampleRateKHz(meta.originalSampleRate);
  const chPart = `${meta.channelCount || 1}ch`;

  return `${badge} ${name} · ${fmtPart} · ${fsPart} · ${chPart}`;
}

/**
 * Enriquece un VoiceSnapshot con bloque `provenance` inmutable sin alterar campos existentes,
 * y añade coordenadas temporales globales (`segment.globalStartSec`, `segment.globalEndSec`).
 * @param {object} snapshot
 * @param {object} canonicalAudio
 * @param {number} [segmentOffsetSec]
 * @returns {object|null}
 */
export function attachProvenanceToSnapshot(snapshot, canonicalAudio, segmentOffsetSec) {
  if (!snapshot || typeof snapshot !== 'object') return null;

  const offset = isFiniteNum(segmentOffsetSec)
    ? Math.max(0, segmentOffsetSec)
    : (isFiniteNum(canonicalAudio?.activeSegment?.startSec)
      ? Math.max(0, canonicalAudio.activeSegment.startSec)
      : (isFiniteNum(canonicalAudio?.metadata?.activeSegment?.startSec)
        ? Math.max(0, canonicalAudio.metadata.activeSegment.startSec)
        : 0));

  const existingSeg = snapshot.segment && typeof snapshot.segment === 'object' ? snapshot.segment : {};
  const localStart = isFiniteNum(existingSeg.startSec) ? existingSeg.startSec : 0;
  const localEnd = isFiniteNum(existingSeg.endSec)
    ? existingSeg.endSec
    : (isFiniteNum(existingSeg.durationSec) ? localStart + existingSeg.durationSec : localStart);

  const globalStartSec = Number((offset + localStart).toFixed(6));
  const globalEndSec = Number((offset + localEnd).toFixed(6));

  const fallbackDur =
    canonicalAudio?.durationSeconds ??
    canonicalAudio?.metadata?.durationSeconds ??
    existingSeg.recordedDuration ??
    existingSeg.durationSec ??
    0;

  const viewportEnd = isFiniteNum(canonicalAudio?.activeSegment?.endSec)
    ? canonicalAudio.activeSegment.endSec
    : (fallbackDur > 0 ? Math.min(fallbackDur, offset + AUDIO_CONFIG.DURATION_SEC) : globalEndSec);

  const baseMeta = buildAudioMetadata(canonicalAudio || {}, {
    originalSampleRate:
      canonicalAudio?.originalSampleRate ??
      canonicalAudio?.sampleRate ??
      canonicalAudio?.metadata?.originalSampleRate ??
      snapshot.sampleRate,
    durationSeconds: fallbackDur,
    analyzedAt:
      cleanString(snapshot.analyzedAt) ??
      cleanString(snapshot.timestamp) ??
      cleanString(canonicalAudio?.analyzedAt) ??
      cleanString(canonicalAudio?.metadata?.analyzedAt) ??
      null,
    activeSegment: {
      startSec: offset,
      endSec: viewportEnd,
      durationSec: Math.max(0, viewportEnd - offset)
    },
    extra: {
      ...(cleanString(snapshot.deviceLabel) ? { deviceLabel: snapshot.deviceLabel.trim() } : {})
    }
  });

  const provenance = deepFreeze({
    ...baseMeta,
    segmentOffsetSec: Number(offset.toFixed(6)),
    globalStartSec,
    globalEndSec,
    summaryShort: summarizeProvenanceShort(baseMeta)
  });

  const enrichedSegment = {
    ...existingSeg,
    segmentOffsetSec: Number(offset.toFixed(6)),
    globalStartSec,
    globalEndSec
  };

  return {
    ...snapshot,
    segment: enrichedSegment,
    provenance
  };
}

function hasExplicitProvenance(input) {
  if (!input || typeof input !== 'object') return false;
  if (isPlainObject(input.provenance)) return true;
  // Aceptar también objetos metadata directos (salida de buildAudioMetadata)
  if (
    typeof input.audioId === 'string' &&
    typeof input.sourceType === 'string' &&
    typeof input.originalFormat === 'string'
  ) {
    return true;
  }
  return false;
}

function extractNormalizedProvenance(input) {
  if (!input || typeof input !== 'object') return null;
  if (isPlainObject(input.provenance)) return input.provenance;
  if (
    typeof input.audioId === 'string' &&
    typeof input.sourceType === 'string' &&
    typeof input.originalFormat === 'string'
  ) {
    return input;
  }

  // Fallback determinista cuando solo una de las dos instantáneas trae bloque provenance
  const fs = input.sampleRate ?? input.quality?.sampleRate ?? null;
  const dev = extractDeviceLabelFromAny(input);
  const seg = input.segment || {};
  const dur = seg.recordedDuration ?? seg.durationSec ?? 0;

  return buildAudioMetadata(
    {
      audioId: 'aud_legacy_0_0000',
      sourceType: SOURCE_TYPES.MICROPHONE,
      displayName: dev || 'Micrófono (sin procedencia explícita)',
      originalFormat: AUDIO_FORMATS.PCM_LIVE,
      codec: 'pcm_f32',
      isLossy: false,
      originalSampleRate: isFiniteNum(fs) ? fs : null,
      channelCount: 1,
      channelPolicy: CHANNEL_POLICIES.MONO_NATIVE,
      activeChannelIndex: 0,
      bitDepth: 32,
      durationSeconds: isFiniteNum(dur) ? dur : 0,
      checksum: 'legacy-unhashed',
      decoderUsed: 'live-pcm-capture',
      extra: dev ? { deviceLabel: dev } : {}
    },
    {}
  );
}

function describeChannels(meta) {
  const ch = isFiniteNum(meta?.channelCount) ? meta.channelCount : 1;
  const policy = meta?.channelPolicy || CHANNEL_POLICIES.MONO_NATIVE;
  const idx = isFiniteNum(meta?.activeChannelIndex) ? ` ch#${meta.activeChannelIndex}` : '';
  return `${ch}ch (${policy}${idx})`;
}

function describeFormat(meta) {
  const fmt = FORMAT_SHORT_LABELS[meta?.originalFormat] || meta?.originalFormat || 'desconocido';
  const codec = meta?.codec && meta.codec !== 'unknown' ? `/${meta.codec}` : '';
  return `${fmt}${codec}`;
}

function normalizeSubjectId(v) {
  if (typeof v === 'string') return cleanString(v);
  if (isFiniteNum(v)) return String(v);
  return null;
}

/**
 * Compara la procedencia de adquisición entre BASAL y POST-TAREA.
 * Detecta diferencias trazables y emite advertencias científicas claras sobre posibles sesgos.
 * Las diferencias técnicas de procedencia son no bloqueantes (WARN/cautela) para permitir
 * comparación heterogénea transparente (ADR-006); la discrepancia confirmada de participante
 * (`SUBJECT_MISMATCH`, ambos `subjectId` presentes y distintos) sí es bloqueante (`comparable: false`).
 *
 * @param {object} baselineSnap - VoiceSnapshot (con o sin `.provenance`) o metadata
 * @param {object} postSnap - VoiceSnapshot (con o sin `.provenance`) o metadata
 */
export function compareAcquisitionProvenance(baselineSnap, postSnap) {
  const baseHasProv = hasExplicitProvenance(baselineSnap);
  const postHasProv = hasExplicitProvenance(postSnap);

  if (!baseHasProv && !postHasProv) {
    return {
      hasProvenance: false,
      comparable: true,
      flags: [],
      warnings: [],
      warningMessages: [],
      subjectMismatch: false,
      baselineSubjectId: null,
      postSubjectId: null,
      sourceTypeMismatch: false,
      sampleRateMismatch: false,
      channelPolicyMismatch: false,
      formatMismatch: false,
      lossyCompressionPresent: false,
      deviceChanged: false,
      factorCount: 0,
      recommendedMaxConfidence: 'ALTA',
      segmentOffsetDiffSec: null,
      baseline: null,
      post: null
    };
  }

  const baseMeta = extractNormalizedProvenance(baselineSnap);
  const postMeta = extractNormalizedProvenance(postSnap);

  const flags = [];
  const warnings = [];

  const pushWarning = (code, message, affectedMetrics, severity = 'WARN') => {
    if (!flags.includes(code)) flags.push(code);
    warnings.push({
      code,
      severity: severity || 'WARN',
      message,
      affectedMetrics
    });
  };

  // 0. SUBJECT_MISMATCH (solo cuando AMBOS snapshots tienen subjectId no vacío y difieren)
  const baseSubj =
    normalizeSubjectId(baseMeta?.subjectId) ??
    normalizeSubjectId(baselineSnap?.subjectId) ??
    normalizeSubjectId(baseMeta?.dbMetadata?.subjectId);
  const postSubj =
    normalizeSubjectId(postMeta?.subjectId) ??
    normalizeSubjectId(postSnap?.subjectId) ??
    normalizeSubjectId(postMeta?.dbMetadata?.subjectId);
  const subjectMismatch = Boolean(
    baseSubj &&
    postSubj &&
    baseSubj.toLowerCase() !== postSubj.toLowerCase()
  );
  if (subjectMismatch) {
    pushWarning(
      'SUBJECT_MISMATCH',
      `Participantes distintos detectados entre BASAL ("${baseSubj}") y POST ("${postSubj}"): las tomas pertenecen a personas diferentes y no deben compararse como cambios intra-sujeto de fatiga vocal.`,
      ['IAF', 'F0', 'CPPS', 'HNR', 'Jitter', 'Shimmer'],
      'ERROR'
    );
  }

  // 1. SOURCE_TYPE_MISMATCH
  const sourceTypeMismatch = Boolean(
    baseMeta?.sourceType &&
    postMeta?.sourceType &&
    baseMeta.sourceType !== postMeta.sourceType
  );
  if (sourceTypeMismatch) {
    const bLabel = SOURCE_LABELS_ES[baseMeta.sourceType] || baseMeta.sourceType;
    const pLabel = SOURCE_LABELS_ES[postMeta.sourceType] || postMeta.sourceType;
    pushWarning(
      'SOURCE_TYPE_MISMATCH',
      `Origen de adquisición distinto entre BASAL (${bLabel}) y POST (${pLabel}): diferencias en cadena analógica/digital, ruido de fondo y respuesta en frecuencia del transductor pueden sesgar HNR, CPPS, H1–H2 y energía 2–4 kHz.`,
      ['HNR', 'CPPS', 'H1-H2', 'E2-4k', 'Jitter', 'Shimmer']
    );
  }

  // 2. SAMPLE_RATE_MISMATCH
  const bFs = baseMeta?.originalSampleRate;
  const pFs = postMeta?.originalSampleRate;
  const sampleRateMismatch = Boolean(
    isFiniteNum(bFs) && isFiniteNum(pFs) && Math.round(bFs) !== Math.round(pFs)
  );
  if (sampleRateMismatch) {
    pushWarning(
      'SAMPLE_RATE_MISMATCH',
      `Frecuencia de muestreo distinta (${formatSampleRateKHz(bFs)} vs ${formatSampleRateKHz(pFs)}): distinta resolución temporal de ciclos glóticos y filtrado antialiasing pueden sesgar Jitter, Shimmer y pendiente espectral (CPPS remuestrea a 10 kHz).`,
      ['Jitter', 'Shimmer', 'F1-F3', 'E2-4k']
    );
  }

  // 3. CHANNEL_POLICY_MISMATCH
  const bCh = isFiniteNum(baseMeta?.channelCount) ? baseMeta.channelCount : null;
  const pCh = isFiniteNum(postMeta?.channelCount) ? postMeta.channelCount : null;
  const bPol = cleanString(baseMeta?.channelPolicy);
  const pPol = cleanString(postMeta?.channelPolicy);
  const bIdx = baseMeta?.activeChannelIndex;
  const pIdx = postMeta?.activeChannelIndex;
  const channelPolicyMismatch = Boolean(
    (bCh !== null && pCh !== null && bCh !== pCh) ||
    (bPol && pPol && bPol !== pPol) ||
    (isFiniteNum(bIdx) && isFiniteNum(pIdx) && bIdx !== pIdx)
  );
  if (channelPolicyMismatch) {
    pushWarning(
      'CHANNEL_POLICY_MISMATCH',
      `Configuración de canales distinta (${describeChannels(baseMeta)} vs ${describeChannels(postMeta)}): diferencias de captación mono/estéreo o selección de canal pueden alterar la amplitud relativa, la fase y las estimaciones de Shimmer, HNR y espectro.`,
      ['Shimmer', 'HNR', 'E2-4k', 'RMS']
    );
  }

  // 4. FORMAT_MISMATCH
  const bFmt = cleanString(baseMeta?.originalFormat);
  const pFmt = cleanString(postMeta?.originalFormat);
  const bCodec = cleanString(baseMeta?.codec);
  const pCodec = cleanString(postMeta?.codec);
  const formatMismatch = Boolean(
    (bFmt && pFmt && bFmt !== pFmt) ||
    (bCodec && pCodec && bCodec !== pCodec && bCodec !== 'unknown' && pCodec !== 'unknown')
  );
  if (formatMismatch) {
    pushWarning(
      'FORMAT_MISMATCH',
      `Formato o códec de audio distinto (${describeFormat(baseMeta)} vs ${describeFormat(postMeta)}): diferencias de cuantización, contenedor o decodificación pueden modificar el piso de ruido y sesgar HNR, Shimmer y componentes armónicos altos.`,
      ['HNR', 'Shimmer', 'CPPS', 'E2-4k']
    );
  }

  // 5. LOSSY_COMPRESSION_PRESENT
  const baseLossy = Boolean(baseMeta?.isLossy);
  const postLossy = Boolean(postMeta?.isLossy);
  const lossyCompressionPresent = baseLossy || postLossy;
  if (lossyCompressionPresent) {
    const which =
      baseLossy && postLossy
        ? `BASAL (${describeFormat(baseMeta)}) y POST (${describeFormat(postMeta)})`
        : baseLossy
          ? `BASAL (${describeFormat(baseMeta)})`
          : `POST (${describeFormat(postMeta)})`;
    pushWarning(
      'LOSSY_COMPRESSION_PRESENT',
      `Compresión psicoacústica con pérdida detectada en ${which}: códecs con pérdida (MP3/AAC/OGG/Opus) atenúan armónicos en 2–4 kHz e introducen ruido de cuantización y artefactos temporales que pueden sesgar HNR, Shimmer, Jitter, CPPS y H1–H2.`,
      ['CPPS', 'HNR', 'Shimmer', 'Jitter', 'H1-H2', 'E2-4k']
    );
  }

  // 6. DEVICE_CHANGED (si ambos son micrófono y cambió deviceLabel)
  const bDev = extractDeviceLabelFromAny(baselineSnap) || extractDeviceLabelFromAny(baseMeta);
  const pDev = extractDeviceLabelFromAny(postSnap) || extractDeviceLabelFromAny(postMeta);
  const deviceChanged = Boolean(
    baseMeta?.sourceType === SOURCE_TYPES.MICROPHONE &&
    postMeta?.sourceType === SOURCE_TYPES.MICROPHONE &&
    bDev &&
    pDev &&
    bDev !== pDev
  );
  if (deviceChanged) {
    pushWarning(
      'DEVICE_CHANGED',
      `Cambio de micrófono entre BASAL ("${bDev}") y POST ("${pDev}"): distinta respuesta en frecuencia y ganancia de cápsula pueden sesgar H1–H2, energía 2–4 kHz, HNR y nivel RMS.`,
      ['H1-H2', 'E2-4k', 'HNR', 'RMS']
    );
  }

  const factorCount = flags.length;
  let recommendedMaxConfidence = 'ALTA';
  if (subjectMismatch) {
    recommendedMaxConfidence = 'NULA';
  } else if ((lossyCompressionPresent && sourceTypeMismatch) || factorCount >= 3) {
    recommendedMaxConfidence = 'BAJA';
  } else if (factorCount >= 1) {
    recommendedMaxConfidence = 'MEDIA';
  }

  const bOff = isFiniteNum(baseMeta?.segmentOffsetSec)
    ? baseMeta.segmentOffsetSec
    : (isFiniteNum(baseMeta?.activeSegment?.startSec) ? baseMeta.activeSegment.startSec : null);
  const pOff = isFiniteNum(postMeta?.segmentOffsetSec)
    ? postMeta.segmentOffsetSec
    : (isFiniteNum(postMeta?.activeSegment?.startSec) ? postMeta.activeSegment.startSec : null);
  const segmentOffsetDiffSec =
    isFiniteNum(bOff) && isFiniteNum(pOff) ? Number(Math.abs(pOff - bOff).toFixed(6)) : null;

  if (segmentOffsetDiffSec !== null && segmentOffsetDiffSec >= 1.0) {
    pushWarning(
      'SEGMENT_OFFSET_DIFF',
      `Desplazamiento de segmento analizado distinto entre BASAL (${bOff.toFixed(1)} s) y POST (${pOff.toFixed(1)} s; Δ=${segmentOffsetDiffSec.toFixed(1)} s).`,
      ['segment'],
      'info'
    );
  }

  return {
    hasProvenance: true,
    comparable: !subjectMismatch,
    flags,
    warnings,
    warningMessages: warnings.map((w) => w.message),
    subjectMismatch,
    baselineSubjectId: baseSubj || null,
    postSubjectId: postSubj || null,
    sourceTypeMismatch,
    sampleRateMismatch,
    channelPolicyMismatch,
    formatMismatch,
    lossyCompressionPresent,
    deviceChanged,
    factorCount,
    recommendedMaxConfidence,
    segmentOffsetDiffSec,
    baseline: {
      audioId: baseMeta?.audioId || null,
      sourceType: baseMeta?.sourceType || null,
      subjectId: baseMeta?.subjectId || baseSubj || null,
      displayName: baseMeta?.displayName || null,
      originalFormat: baseMeta?.originalFormat || null,
      codec: baseMeta?.codec || null,
      isLossy: baseLossy,
      originalSampleRate: isFiniteNum(bFs) ? bFs : null,
      channelCount: bCh,
      channelPolicy: bPol,
      summaryShort: baseMeta ? summarizeProvenanceShort(baseMeta) : null
    },
    post: {
      audioId: postMeta?.audioId || null,
      sourceType: postMeta?.sourceType || null,
      subjectId: postMeta?.subjectId || postSubj || null,
      displayName: postMeta?.displayName || null,
      originalFormat: postMeta?.originalFormat || null,
      codec: postMeta?.codec || null,
      isLossy: postLossy,
      originalSampleRate: isFiniteNum(pFs) ? pFs : null,
      channelCount: pCh,
      channelPolicy: pPol,
      summaryShort: postMeta ? summarizeProvenanceShort(postMeta) : null
    }
  };
}

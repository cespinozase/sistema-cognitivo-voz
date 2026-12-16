/**
 * Puente universal de integración DSP (Adquisición Universal → Motor DSP Único v1.4).
 *
 * Cumple ADR-001, ADR-002, ADR-005 y ADR-006 de SISTEMA_COGNITIVO_VOZ:
 * - Convergencia total de Micrófono, Archivo local y Base de Datos hacia un único
 *   contrato `CanonicalAudio` y el motor DSP validado v1.4 (`VoiceAudioBuffer` +
 *   `dspWorker.js` + `perturbation.js` + `cpps.js` + `formants.js`) sin duplicar
 *   ningún algoritmo DSP.
 * - Preserva `originalSampleRate` intacta (sin remuestreo destructivo) y mantiene
 *   `originalChannels` inmutables (`originalPreserved: true`).
 * - Soporta grabaciones > 12.0 s proyectando ventanas de trabajo de hasta 12.0 s
 *   con trazabilidad exacta de `segmentOffsetSec` (`globalStartSec` / `globalEndSec`).
 * - Propaga procedencia y banderas de calidad de adquisición hacia `VoiceSnapshot`
 *   sin alterar ninguna métrica numérica ni compuerta de validez v1.4.
 *
 * Agente 4 — Integración con el Motor DSP y Métricas.
 */

import {
  AUDIO_CONFIG,
  AUDIO_FORMATS,
  CHANNEL_POLICIES,
  FSM_STATES,
  SOURCE_TYPES,
  VALIDITY_THRESHOLDS
} from '../config/constants.js';
import { VoiceAudioBuffer } from '../audio/audioBuffer.js';
import {
  normalizeToCanonicalAudio,
  reselectWorkingChannel,
  extractWorkingSegment
} from '../audio/audioNormalizer.js';
import {
  buildAudioMetadata,
  attachProvenanceToSnapshot,
  generateAudioId
} from '../audio/audioMetadata.js';
import { selectAnalysisSegment } from './perturbation.js';

const DB_FLOOR = -96.0;
const LINEAR_FLOOR = Math.pow(10, DB_FLOOR / 20);

const PROPAGABLE_ACQUISITION_FLAGS = new Set([
  'LOSSY_FORMAT_DETECTED',
  'PHASE_INVERSION_RISK',
  'PHASE_INVERSION_MIX_BLOCKED',
  'EXTENSION_MISMATCH',
  'NON_FINITE_SAMPLES_DETECTED',
  'HIGH_DC_OFFSET',
  'CHANNEL_AUTO_SELECTED',
  'CHANNEL_INDEX_OUT_OF_RANGE',
  'SATURATION_DETECTED',
  'CLIPPING_DETECTED',
  'UNSUPPORTED_LOW_SAMPLE_RATE',
  'NON_STANDARD_SAMPLE_RATE',
  'INCOMPLETE_DB_METADATA',
  'LOW_METADATA_SAMPLE_RATE',
  'SUSPICIOUSLY_SMALL_BINARY',
  'SILENT_SIGNAL',
  'DURATION_TOO_SHORT',
  'AUDIO_EMPTY'
]);

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function linearToDbfs(value) {
  if (!Number.isFinite(value) || value <= LINEAR_FLOOR) {
    return DB_FLOOR;
  }
  return 20.0 * Math.log10(value);
}

function cleanString(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

function addUnique(list, code) {
  if (typeof code === 'string' && code.length > 0 && !list.includes(code)) {
    list.push(code);
  }
}

function collectWarningCodes(warnings) {
  const codes = [];
  if (!Array.isArray(warnings)) return codes;
  for (const item of warnings) {
    if (!item) continue;
    if (typeof item === 'string') {
      addUnique(codes, item.trim());
    } else if (typeof item === 'object' && typeof item.code === 'string') {
      addUnique(codes, item.code.trim());
    }
  }
  return codes;
}

function collectAcquisitionFlags(canonicalAudio) {
  const flags = [];
  if (!canonicalAudio || typeof canonicalAudio !== 'object') return flags;

  if (Array.isArray(canonicalAudio.warnings)) {
    for (const w of canonicalAudio.warnings) {
      if (!w) continue;
      if (typeof w === 'string') {
        const code = w.trim();
        if (code) addUnique(flags, code);
      } else if (typeof w === 'object' && typeof w.code === 'string') {
        const code = w.code.trim();
        if (!code) continue;
        const sev = typeof w.severity === 'string' ? w.severity.toLowerCase() : 'warn';
        if (sev === 'warn' || sev === 'error' || PROPAGABLE_ACQUISITION_FLAGS.has(code)) {
          addUnique(flags, code);
        }
      }
    }
  }

  if (canonicalAudio.isLossy === true || canonicalAudio.metadata?.isLossy === true) {
    addUnique(flags, 'LOSSY_FORMAT_DETECTED');
  }
  if (canonicalAudio.quality?.phaseInversionRisk === true) {
    addUnique(flags, 'PHASE_INVERSION_RISK');
  }
  if (canonicalAudio.quality?.hasNanOrInf === true) {
    addUnique(flags, 'NON_FINITE_SAMPLES_DETECTED');
  }
  if (canonicalAudio.metadata?.extra?.extensionMismatch === true) {
    addUnique(flags, 'EXTENSION_MISMATCH');
  }

  return flags;
}

function mergeRawWarnings(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item) continue;
      const code = typeof item === 'string' ? item.trim() : (typeof item.code === 'string' ? item.code.trim() : null);
      if (!code || seen.has(code)) continue;
      seen.add(code);
      out.push(item);
    }
  }
  return out;
}

/**
 * Construye un `CanonicalAudio` inmutable a partir de una captura en vivo de micrófono
 * almacenada en `VoiceAudioBuffer`, sin mutar `audioBuffer.rawPcm`.
 *
 * @param {VoiceAudioBuffer|{ rawPcm: Float32Array, recordedSamples?: number, sampleRate: number }} audioBuffer
 * @param {object} [captureContext={}]
 * @returns {object} CanonicalAudio con bloque `metadata` inmutable de `buildAudioMetadata`
 */
export function buildCanonicalFromMicrophone(audioBuffer, captureContext = {}) {
  if (!audioBuffer || typeof audioBuffer !== 'object' || !ArrayBuffer.isView(audioBuffer.rawPcm)) {
    throw new TypeError('buildCanonicalFromMicrophone: audioBuffer inválido (se requiere rawPcm).');
  }

  const fs = Number(audioBuffer.sampleRate);
  if (!isFiniteNum(fs) || fs <= 0) {
    throw new RangeError(`buildCanonicalFromMicrophone: sampleRate inválido (${audioBuffer.sampleRate}).`);
  }

  const ctx = captureContext && typeof captureContext === 'object' ? captureContext : {};
  const rawPcm = audioBuffer.rawPcm;
  const recordedSamples = Number.isInteger(audioBuffer.recordedSamples)
    ? Math.max(0, Math.min(rawPcm.length, audioBuffer.recordedSamples))
    : rawPcm.length;

  // Copia independiente del tramo grabado sin alterar audioBuffer.rawPcm
  const rawCopy = new Float32Array(rawPcm.subarray(0, recordedSamples));

  const deviceLabel = cleanString(ctx.deviceLabel) || cleanString(ctx.extra?.deviceLabel) || null;
  const captureEngine = cleanString(ctx.captureEngine) || cleanString(ctx.decoderUsed) || 'live-pcm-capture';
  const dspBypassVerified = ctx.dspBypassVerified !== undefined ? Boolean(ctx.dspBypassVerified) : true;
  const audioId = cleanString(ctx.audioId) || generateAudioId(SOURCE_TYPES.MICROPHONE, deviceLabel || 'mic');
  const recordedAt = cleanString(ctx.recordedAt) || new Date().toISOString();

  const canonical = normalizeToCanonicalAudio(
    {
      channels: [rawCopy],
      sampleRate: fs,
      originalSampleRate: fs,
      sourceType: SOURCE_TYPES.MICROPHONE,
      originalFormat: AUDIO_FORMATS.PCM_LIVE,
      codec: 'pcm_f32_webaudio',
      encoding: 'pcm_float32_live',
      bitDepth: 32,
      isLossy: false,
      warnings: ctx.warnings
    },
    {
      audioId,
      sourceType: SOURCE_TYPES.MICROPHONE,
      originalFormat: AUDIO_FORMATS.PCM_LIVE,
      codec: 'pcm_f32_webaudio',
      encoding: 'pcm_float32_live',
      bitDepth: 32,
      isLossy: false,
      originalSampleRate: fs,
      channelPolicy: CHANNEL_POLICIES.MONO_NATIVE,
      checksum: ctx.checksum,
      warnings: ctx.warnings
    }
  );

  const metadata = buildAudioMetadata(canonical, {
    audioId: canonical.audioId,
    sourceType: SOURCE_TYPES.MICROPHONE,
    displayName: cleanString(ctx.displayName) || deviceLabel || 'Micrófono en vivo',
    subjectId: cleanString(ctx.subjectId),
    deviceLabel,
    originalFormat: AUDIO_FORMATS.PCM_LIVE,
    codec: 'pcm_f32_webaudio',
    encoding: 'pcm_float32_live',
    isLossy: false,
    originalSampleRate: fs,
    channelCount: canonical.channelCount,
    channelPolicy: canonical.samples.channelPolicy,
    activeChannelIndex: canonical.samples.activeChannelIndex,
    bitDepth: 32,
    durationSeconds: canonical.durationSeconds,
    checksum: canonical.checksum,
    recordedAt,
    decoderUsed: captureEngine,
    activeSegment: ctx.activeSegment,
    extra: {
      ...(ctx.extra && typeof ctx.extra === 'object' ? ctx.extra : {}),
      deviceLabel,
      captureEngine,
      dspBypassVerified,
      originalPreserved: true,
      normalizationGain: 1.0,
      resampled: false,
      noiseReductionApplied: false,
      dynamicCompressionApplied: false,
      phaseCorrelation: canonical.quality?.channelCorrelation ?? null
    }
  });

  return {
    ...canonical,
    metadata
  };
}

/**
 * Construye un `CanonicalAudio` inmutable a partir de la salida de `audioImporter.js`
 * o de `databaseAdapter.js` + `audioDecoder.js`, conservando `originalSampleRate`,
 * `originalChannels` intactos, política de canal explícita y advertencias.
 *
 * @param {object} decodedResult - Salida de `importAudioFile`, `importAudioArrayBuffer` o `decodeAudioBuffer`
 * @param {object} [sourceContext={}] - Contexto de origen (`file` / `database`, `dbMetadata`, `channelPolicy`, etc.)
 * @returns {object} CanonicalAudio con bloque `metadata` inmutable de `buildAudioMetadata`
 */
export function buildCanonicalFromDecoded(decodedResult, sourceContext = {}) {
  if (!decodedResult || typeof decodedResult !== 'object') {
    throw new TypeError('buildCanonicalFromDecoded: decodedResult inválido.');
  }

  const ctx = sourceContext && typeof sourceContext === 'object' ? sourceContext : {};
  const dbFetch = ctx.dbFetch && typeof ctx.dbFetch === 'object' ? ctx.dbFetch : null;
  const dbMetadata =
    (ctx.dbMetadata && typeof ctx.dbMetadata === 'object' ? ctx.dbMetadata : null) ||
    (dbFetch?.dbMetadata && typeof dbFetch.dbMetadata === 'object' ? dbFetch.dbMetadata : null) ||
    (decodedResult.dbMetadata && typeof decodedResult.dbMetadata === 'object' ? decodedResult.dbMetadata : null);

  const recordId =
    cleanString(ctx.recordId) ||
    cleanString(dbFetch?.recordId) ||
    cleanString(dbMetadata?.recordId) ||
    cleanString(decodedResult.recordId) ||
    null;

  const subjectId =
    cleanString(ctx.subjectId) ||
    cleanString(dbMetadata?.subjectId) ||
    cleanString(decodedResult.subjectId) ||
    null;

  const inferredSource = recordId || dbMetadata ? SOURCE_TYPES.DATABASE : null;
  const sourceType =
    cleanString(ctx.sourceType) ||
    inferredSource ||
    cleanString(decodedResult.sourceType) ||
    SOURCE_TYPES.FILE;

  const fileName =
    cleanString(ctx.fileName) ||
    cleanString(dbFetch?.fileName) ||
    cleanString(decodedResult.fileName) ||
    cleanString(dbMetadata?.fileName) ||
    null;

  const displayName =
    cleanString(ctx.displayName) ||
    cleanString(dbMetadata?.name) ||
    fileName ||
    recordId ||
    null;

  const originalSampleRate = Number(
    decodedResult.originalSampleRate ??
    decodedResult.sampleRate ??
    ctx.originalSampleRate ??
    ctx.sampleRate ??
    0
  );
  if (!isFiniteNum(originalSampleRate) || originalSampleRate <= 0) {
    throw new RangeError(
      `buildCanonicalFromDecoded: originalSampleRate inválido (${originalSampleRate}).`
    );
  }

  // Priorizar formato y parámetros reales detectados por firma binaria (ADR-003)
  const originalFormat =
    decodedResult.originalFormat ??
    decodedResult.format ??
    ctx.originalFormat ??
    ctx.format ??
    AUDIO_FORMATS.UNKNOWN;

  const codec = decodedResult.codec ?? ctx.codec ?? originalFormat;
  const encoding = decodedResult.encoding ?? ctx.encoding ?? undefined;
  const bitDepth = decodedResult.bitDepth ?? ctx.bitDepth ?? null;
  const isLossy =
    decodedResult.isLossy !== undefined
      ? Boolean(decodedResult.isLossy)
      : (ctx.isLossy !== undefined ? Boolean(ctx.isLossy) : undefined);

  const decoderUsed =
    cleanString(decodedResult.decoderUsed) ||
    cleanString(ctx.decoderUsed) ||
    'unknown';

  const combinedWarnings = mergeRawWarnings(
    decodedResult.warnings,
    dbFetch?.warnings,
    ctx.warnings
  );

  const rawBytes =
    ctx.rawBytes ??
    ctx.arrayBuffer ??
    dbFetch?.arrayBuffer ??
    decodedResult.originalArrayBuffer ??
    decodedResult.rawBytes ??
    null;

  const checksum =
    cleanString(ctx.checksum) ||
    cleanString(decodedResult.checksum) ||
    undefined;

  const explicitAudioId =
    cleanString(ctx.audioId) ||
    cleanString(dbFetch?.audioId) ||
    cleanString(dbMetadata?.audioId) ||
    cleanString(decodedResult.audioId) ||
    null;

  const resolvedAudioId =
    explicitAudioId ||
    generateAudioId(sourceType, recordId || fileName || checksum || 'decoded');

  const requestedPolicy = ctx.channelPolicy ?? decodedResult.channelPolicy;

  const canonical = normalizeToCanonicalAudio(decodedResult, {
    audioId: resolvedAudioId,
    sourceType,
    originalFormat,
    codec,
    encoding,
    bitDepth,
    isLossy,
    originalSampleRate,
    channelPolicy: requestedPolicy,
    checksum,
    rawBytes,
    fileName,
    fileSize:
      ctx.fileSizeBytes ??
      ctx.fileSize ??
      decodedResult.rawByteLength ??
      decodedResult.fileSizeBytes ??
      (rawBytes?.byteLength ?? null),
    warnings: combinedWarnings
  });

  const warningCodes = collectWarningCodes(canonical.warnings);
  const extensionMismatch =
    Boolean(decodedResult.containerInfo?.extensionMismatch) ||
    warningCodes.includes('EXTENSION_MISMATCH');

  const fileSizeBytes =
    ctx.fileSizeBytes ??
    ctx.fileSize ??
    decodedResult.rawByteLength ??
    decodedResult.fileSizeBytes ??
    (rawBytes?.byteLength ?? null);

  const mimeType =
    cleanString(ctx.mimeType) ||
    cleanString(dbFetch?.mimeType) ||
    cleanString(decodedResult.mimeType) ||
    cleanString(dbMetadata?.mimeType) ||
    null;

  const recordedAt =
    cleanString(ctx.recordedAt) ||
    cleanString(dbMetadata?.recordedAt) ||
    cleanString(decodedResult.recordedAt) ||
    null;

  const importedAt =
    cleanString(ctx.importedAt) ||
    cleanString(decodedResult.importedAt) ||
    new Date().toISOString();

  const metadata = buildAudioMetadata(canonical, {
    audioId: canonical.audioId,
    sourceType: canonical.sourceType,
    displayName,
    fileName,
    recordId,
    subjectId,
    originalFormat: canonical.originalFormat,
    codec: canonical.codec,
    encoding: canonical.encoding,
    isLossy: canonical.isLossy,
    originalSampleRate: canonical.originalSampleRate,
    channelCount: canonical.channelCount,
    channelPolicy: canonical.samples.channelPolicy,
    activeChannelIndex: canonical.samples.activeChannelIndex,
    bitDepth: canonical.bitDepth,
    durationSeconds: canonical.durationSeconds,
    checksum: canonical.checksum,
    recordedAt,
    importedAt,
    decoderUsed,
    activeSegment: ctx.activeSegment,
    dbMetadata,
    extra: {
      ...(ctx.extra && typeof ctx.extra === 'object' ? ctx.extra : {}),
      originalPreserved: true,
      normalizationGain: 1.0,
      resampled: false,
      noiseReductionApplied: false,
      dynamicCompressionApplied: false,
      phaseCorrelation: canonical.quality?.channelCorrelation ?? null,
      extensionMismatch,
      ...(isFiniteNum(fileSizeBytes) ? { fileSizeBytes } : {}),
      ...(mimeType ? { mimeType } : {}),
      ...(decodedResult.containerInfo && typeof decodedResult.containerInfo === 'object'
        ? { containerInfo: decodedResult.containerInfo }
        : {})
    }
  });

  return {
    ...canonical,
    metadata
  };
}

/**
 * Cambia la política de selección de canal sobre un `CanonicalAudio` existente
 * invocando `reselectWorkingChannel` y refrescando `metadata` sin alterar nunca
 * `samples.originalChannels`.
 *
 * @param {object} canonicalAudio
 * @param {string|number} requestedPolicy
 * @returns {object} Nuevo CanonicalAudio con `workingMono` y `metadata` actualizados
 */
export function changeCanonicalChannelPolicy(canonicalAudio, requestedPolicy) {
  if (!canonicalAudio || typeof canonicalAudio !== 'object') {
    throw new TypeError('changeCanonicalChannelPolicy: canonicalAudio inválido.');
  }

  const updated = reselectWorkingChannel(canonicalAudio, requestedPolicy);
  const prevMeta = canonicalAudio.metadata && typeof canonicalAudio.metadata === 'object'
    ? canonicalAudio.metadata
    : {};

  const metadata = buildAudioMetadata(updated, {
    audioId: prevMeta.audioId || updated.audioId,
    sourceType: prevMeta.sourceType || updated.sourceType,
    displayName: prevMeta.displayName || null,
    fileName: prevMeta.fileName || null,
    recordId: prevMeta.recordId || null,
    subjectId: prevMeta.subjectId || null,
    originalFormat: prevMeta.originalFormat || updated.originalFormat,
    codec: prevMeta.codec || updated.codec,
    encoding: prevMeta.encoding || updated.encoding,
    isLossy: updated.isLossy,
    originalSampleRate: updated.originalSampleRate,
    channelCount: updated.channelCount,
    channelPolicy: updated.samples.channelPolicy,
    activeChannelIndex: updated.samples.activeChannelIndex,
    bitDepth: prevMeta.bitDepth ?? updated.bitDepth,
    durationSeconds: updated.durationSeconds,
    checksum: prevMeta.checksum || updated.checksum,
    recordedAt: prevMeta.recordedAt || null,
    importedAt: prevMeta.importedAt || null,
    analyzedAt: prevMeta.analyzedAt || null,
    decoderUsed: prevMeta.decoderUsed || 'unknown',
    activeSegment: prevMeta.activeSegment || null,
    dbMetadata: prevMeta.dbMetadata || null,
    extra: {
      ...(prevMeta.extra && typeof prevMeta.extra === 'object' ? prevMeta.extra : {}),
      originalPreserved: true,
      phaseCorrelation: updated.quality?.channelCorrelation ?? null
    }
  });

  return {
    ...updated,
    metadata
  };
}

/**
 * Proyecta un tramo de hasta `12.0 s` de `CanonicalAudio` hacia el motor DSP único
 * (`VoiceAudioBuffer` + `dspWorker.js`), conservando `originalSampleRate` exacta,
 * preservando `baselineSnapshot` en el store y posicionando `cursorTime` al centro.
 *
 * @param {{
 *   canonicalAudio: object,
 *   segmentStartSec?: number,
 *   store: ReturnType<import('../state/store.js').createStore>,
 *   postToWorker: (msg: object, transferList?: ArrayBuffer[]) => void,
 *   onResetSpectrogram?: () => void
 * }} params
 * @returns {{
 *   sessionId: number,
 *   audioBuffer: VoiceAudioBuffer,
 *   segment: { startSec: number, endSec: number, durationSec: number }
 * }}
 */
export function feedCanonicalSegmentToDsp({
  canonicalAudio,
  segmentStartSec = 0,
  store,
  postToWorker,
  onResetSpectrogram
} = {}) {
  if (!canonicalAudio || typeof canonicalAudio !== 'object' || !canonicalAudio.samples?.workingMono) {
    throw new TypeError('feedCanonicalSegmentToDsp: canonicalAudio inválido.');
  }
  if (!store || typeof store.beginNewSession !== 'function' || typeof store.setCanonicalAudio !== 'function') {
    throw new TypeError('feedCanonicalSegmentToDsp: store inválido.');
  }
  if (typeof postToWorker !== 'function') {
    throw new TypeError('feedCanonicalSegmentToDsp: postToWorker debe ser una función.');
  }

  const fs = Number(canonicalAudio.originalSampleRate);
  if (!isFiniteNum(fs) || fs <= 0) {
    throw new RangeError(`feedCanonicalSegmentToDsp: originalSampleRate inválido (${fs}).`);
  }

  // 1. Copia independiente de trabajo de hasta 12.0 s (nunca muta canonicalAudio)
  const seg = extractWorkingSegment(canonicalAudio, segmentStartSec, AUDIO_CONFIG.DURATION_SEC);

  // 2. VoiceAudioBuffer con frecuencia de muestreo original exacta (0 remuestreo)
  const audioBuffer = new VoiceAudioBuffer(fs, AUDIO_CONFIG.DURATION_SEC);

  const meta = canonicalAudio.metadata && typeof canonicalAudio.metadata === 'object'
    ? canonicalAudio.metadata
    : {};
  const sourceType = canonicalAudio.sourceType || meta.sourceType || SOURCE_TYPES.FILE;

  const deviceLabel =
    cleanString(meta.extra?.deviceLabel) ||
    cleanString(meta.displayName) ||
    cleanString(meta.fileName) ||
    cleanString(meta.recordId) ||
    (sourceType === SOURCE_TYPES.DATABASE
      ? 'Base de datos'
      : sourceType === SOURCE_TYPES.MICROPHONE
        ? 'Micrófono en vivo'
        : 'Archivo local');

  const captureEngine =
    cleanString(meta.extra?.captureEngine) ||
    cleanString(meta.decoderUsed) ||
    `${sourceType}-canonical`;

  const dspBypassVerified =
    sourceType === SOURCE_TYPES.MICROPHONE
      ? (meta.extra?.dspBypassVerified !== undefined ? Boolean(meta.extra.dspBypassVerified) : true)
      : true;

  const nonStandardSampleRate = !AUDIO_CONFIG.VERIFIED_SAMPLE_RATES.includes(Math.round(fs));

  // 3. Iniciar nueva sesión en store (preserva baselineSnapshot) y registrar CanonicalAudio
  const sessionId = store.beginNewSession(fs, {
    captureEngine,
    deviceLabel,
    dspBypassVerified,
    nonStandardSampleRate,
    bufferRef: audioBuffer
  });
  store.setCanonicalAudio(canonicalAudio, seg.startSec, seg.endSec);

  if (typeof onResetSpectrogram === 'function') {
    onResetSpectrogram();
  }

  // 4. Enviar INIT -> bloques STREAM_CHUNK (512 muestras filtradas HPF auxiliar) -> FLUSH
  postToWorker({
    type: 'INIT',
    sessionId,
    sampleRate: fs,
    deviceLabel,
    dspBypassVerified
  });

  const step = AUDIO_CONFIG.WORKLET_BLOCK_SIZE; // 512
  let lastBlk = null;
  let totalFilteredSumSq = 0.0;
  let totalFilteredCount = 0;
  let maxFilteredPeak = 0.0;

  for (let off = 0; off < seg.samples.length; off += step) {
    const sub = seg.samples.subarray(off, Math.min(seg.samples.length, off + step));
    const blk = audioBuffer.appendBlock(sub);
    lastBlk = blk;

    if (blk.filteredChunk && blk.filteredChunk.length > 0) {
      const fc = blk.filteredChunk;
      for (let i = 0; i < fc.length; i++) {
        const y = fc[i];
        totalFilteredSumSq += y * y;
        const absY = y < 0 ? -y : y;
        if (absY > maxFilteredPeak) maxFilteredPeak = absY;
      }
      totalFilteredCount += fc.length;

      const chunkCopy = fc.slice();
      postToWorker(
        {
          type: 'STREAM_CHUNK',
          sessionId,
          samples: chunkCopy,
          rmsDbfs: blk.rmsDbfs,
          noiseFloorDbfs: blk.noiseFloorDbfs
        },
        [chunkCopy.buffer]
      );
    }

    if (blk.isFull) break;
  }

  const segRmsDbfs =
    totalFilteredCount > 0
      ? linearToDbfs(Math.sqrt(totalFilteredSumSq / totalFilteredCount))
      : (lastBlk ? lastBlk.rmsDbfs : DB_FLOOR);
  const segPeakDbfs =
    totalFilteredCount > 0
      ? linearToDbfs(maxFilteredPeak)
      : (lastBlk ? lastBlk.peakDbfs : DB_FLOOR);

  // Actualizar telemetría de audio en store
  store.state.audio.status = audioBuffer.recordedSamples > 0 ? 'stopped' : 'idle';
  store.state.audio.sampleRate = fs;
  store.state.audio.bufferRef = audioBuffer;
  store.state.audio.recordedSamples = audioBuffer.recordedSamples;
  store.state.audio.recordedDuration = audioBuffer.recordedDuration;
  store.state.audio.rmsDbfs = segRmsDbfs;
  store.state.audio.peakDbfs = segPeakDbfs;
  store.state.audio.noiseFloorDbfs = audioBuffer.noiseFloorDbfs;
  store.state.audio.isClipping = audioBuffer.totalClippedSamples > 0;
  store.state.audio.sustainedClip = audioBuffer.sustainedClip;
  store.state.audio.totalClippedSamples = audioBuffer.totalClippedSamples;
  store.state.audio.maxConsecutiveClips = audioBuffer.maxConsecutiveClips;

  // Posicionar cursorTime exactamente al centro del tramo cargado
  const centerTime = audioBuffer.recordedDuration * 0.5;
  if (typeof store.setCursorTime === 'function') {
    store.setCursorTime(centerTime);
  } else {
    store.state.capture.cursorTime = centerTime;
  }

  // Transición FSM a FROZEN (si hay señal) antes de FLUSH
  if (typeof store.setStatus === 'function') {
    store.setStatus(audioBuffer.recordedDuration > 0 ? FSM_STATES.FROZEN : FSM_STATES.IDLE);
  }

  postToWorker({
    type: 'FLUSH',
    sessionId
  });

  const loadedDurationSec = audioBuffer.recordedDuration;
  const loadedEndSec = seg.startSec + loadedDurationSec;

  return {
    sessionId,
    audioBuffer,
    segment: {
      startSec: seg.startSec,
      endSec: loadedEndSec,
      durationSec: loadedDurationSec
    }
  };
}

/**
 * Construye la solicitud `ANALYZE_SEGMENT` (Opción A / C1) reutilizando
 * `selectAnalysisSegment` de `perturbation.js` y `VoiceAudioBuffer.getRawSlice(...)`,
 * adjuntando `segmentOffsetSec` y pistas de procedencia de `canonicalAudio`.
 *
 * @param {{
 *   store: ReturnType<import('../state/store.js').createStore>,
 *   canonicalAudio?: object|null
 * }} params
 * @returns {{
 *   ok: boolean,
 *   requestPayload: object|null,
 *   transferList: ArrayBuffer[],
 *   selection: object|null,
 *   errorReason: string|null
 * }}
 */
export function buildAnalyzeSegmentRequest({ store, canonicalAudio } = {}) {
  if (!store || !store.state) {
    return {
      ok: false,
      requestPayload: null,
      transferList: [],
      selection: null,
      errorReason: 'INVALID_STORE'
    };
  }

  const audio = store.state.audio;
  const stft = store.state.stft;
  const buf = audio?.bufferRef;
  const resolvedCanonical = canonicalAudio ?? store.state.source?.canonicalAudio ?? null;

  if (!buf || typeof buf.getRawSlice !== 'function') {
    return {
      ok: false,
      requestPayload: null,
      transferList: [],
      selection: null,
      errorReason: 'NO_AUDIO_BUFFER'
    };
  }

  if (!isFiniteNum(audio.recordedDuration) || audio.recordedDuration < VALIDITY_THRESHOLDS.MIN_RECORDING_SEC) {
    return {
      ok: false,
      requestPayload: null,
      transferList: [],
      selection: null,
      errorReason: 'RECORDING_TOO_SHORT'
    };
  }

  const win = typeof store.getSpecWindow === 'function' ? store.getSpecWindow() : null;
  const selection = selectAnalysisSegment(stft, {
    sampleRate: audio.sampleRate,
    hopSize: stft.hopSize,
    recordedDuration: audio.recordedDuration,
    cursorTime: store.state.capture.cursorTime,
    windowStart: win ? win.start : undefined,
    windowEnd: win ? win.end : undefined,
    windowSpan: store.state.capture.windowSpan
  });

  const sliceStartSec = selection.sliceStartSample / audio.sampleRate;
  const sliceEndSec = selection.sliceEndSample / audio.sampleRate;
  const rawSlice = buf.getRawSlice(sliceStartSec, sliceEndSec);

  if (!rawSlice || !rawSlice.samples || rawSlice.samples.length === 0) {
    return {
      ok: false,
      requestPayload: null,
      transferList: [],
      selection,
      errorReason: selection.reasonCode || 'EMPTY_SLICE'
    };
  }

  const fStart = Math.max(0, Math.min(stft.frameCount, selection.startFrame));
  const fEnd = Math.max(fStart, Math.min(stft.frameCount, selection.endFrame + 1));

  const f0Slice = stft.f0Track.slice(fStart, fEnd);
  const voicedSlice = stft.voicedTrack.slice(fStart, fEnd);
  const rmsSlice = stft.rmsDbTrack.slice(fStart, fEnd);
  const f1Slice = stft.f1Track.slice(fStart, fEnd);
  const f2Slice = stft.f2Track.slice(fStart, fEnd);
  const f3Slice = stft.f3Track.slice(fStart, fEnd);

  store.state.capture.activeRequestId += 1;
  const requestId = store.state.capture.activeRequestId;

  const segmentOffsetSec = isFiniteNum(store.state.source?.activeSegmentStartSec)
    ? Math.max(0, store.state.source.activeSegmentStartSec)
    : 0.0;

  const provenanceHints = {
    audioId: resolvedCanonical?.audioId ?? resolvedCanonical?.metadata?.audioId ?? null,
    sourceType:
      resolvedCanonical?.sourceType ??
      resolvedCanonical?.metadata?.sourceType ??
      store.state.source?.sourceType ??
      SOURCE_TYPES.MICROPHONE,
    originalFormat:
      resolvedCanonical?.originalFormat ??
      resolvedCanonical?.metadata?.originalFormat ??
      null,
    codec: resolvedCanonical?.codec ?? resolvedCanonical?.metadata?.codec ?? null,
    isLossy: Boolean(resolvedCanonical?.isLossy ?? resolvedCanonical?.metadata?.isLossy),
    originalSampleRate: resolvedCanonical?.originalSampleRate ?? audio.sampleRate,
    channelCount:
      resolvedCanonical?.channelCount ??
      resolvedCanonical?.samples?.originalChannels?.length ??
      1,
    channelPolicy:
      resolvedCanonical?.samples?.channelPolicy ??
      resolvedCanonical?.metadata?.channelPolicy ??
      store.state.source?.channelPolicy ??
      CHANNEL_POLICIES.MONO_NATIVE,
    activeChannelIndex:
      resolvedCanonical?.samples?.activeChannelIndex ??
      resolvedCanonical?.metadata?.activeChannelIndex ??
      0,
    checksum: resolvedCanonical?.checksum ?? resolvedCanonical?.metadata?.checksum ?? null,
    segmentOffsetSec: Number(segmentOffsetSec.toFixed(6)),
    globalStartSec: Number((segmentOffsetSec + selection.startSec).toFixed(6)),
    globalEndSec: Number((segmentOffsetSec + selection.endSec).toFixed(6))
  };

  const requestPayload = {
    type: 'ANALYZE_SEGMENT',
    sessionId: store.state.capture.sessionId,
    requestId,
    sampleRate: audio.sampleRate,
    samples: rawSlice.samples,
    sliceStartSample: rawSlice.startSample,
    targetStartSample: selection.targetStartSample,
    targetEndSample: selection.targetEndSample,
    hopSize: stft.hopSize,
    f0Slice,
    voicedSlice,
    rmsSlice,
    f1Slice,
    f2Slice,
    f3Slice,
    recordedDurationSec: audio.recordedDuration,
    noiseFloorDbfs: audio.noiseFloorDbfs,
    clippedSamplesInSegment: rawSlice.clippedSamples,
    maxConsecutiveClips: rawSlice.maxConsecutiveClips,
    selectionMode: selection.selectionMode,
    selectionFlags: selection.flags || [],
    deviceLabel: audio.deviceLabel,
    dspBypassVerified: audio.dspBypassVerified,
    segmentOffsetSec,
    provenanceHints
  };

  const transferList = [rawSlice.samples.buffer];

  return {
    ok: true,
    requestPayload,
    transferList,
    selection,
    errorReason: null
  };
}

/**
 * Enriquece un `ANALYSIS_RESULT` devuelto por `dspWorker.js` aplicando
 * `attachProvenanceToSnapshot` y propagando advertencias de calidad de adquisición
 * (ej. `LOSSY_FORMAT_DETECTED`, `PHASE_INVERSION_RISK`, `EXTENSION_MISMATCH`) hacia
 * `snapshot.quality.flags` sin modificar ninguna métrica numérica ni compuerta v1.4.
 *
 * @param {object} analysisResult - Payload `ANALYSIS_RESULT` de `dspWorker.js`
 * @param {object|null} canonicalAudio - Contrato PCM canónico origen
 * @param {number} [segmentOffsetSec=0] - Desplazamiento global del tramo activo en segundos
 * @returns {object} Nuevo resultado enriquecido con `provenance` y banderas de adquisición
 */
export function enrichAnalysisResultWithProvenance(
  analysisResult,
  canonicalAudio,
  segmentOffsetSec = 0
) {
  if (!analysisResult || typeof analysisResult !== 'object') {
    return analysisResult;
  }

  const offset = isFiniteNum(segmentOffsetSec) ? Math.max(0, segmentOffsetSec) : 0.0;
  const acquisitionFlags = collectAcquisitionFlags(canonicalAudio);

  let enrichedSnapshot = analysisResult.snapshot || null;
  if (enrichedSnapshot && typeof enrichedSnapshot === 'object') {
    const withProv = attachProvenanceToSnapshot(enrichedSnapshot, canonicalAudio, offset);
    const existingQuality = withProv.quality && typeof withProv.quality === 'object' ? withProv.quality : {};
    const mergedQualityFlags = Array.isArray(existingQuality.flags) ? [...existingQuality.flags] : [];

    for (const flag of acquisitionFlags) {
      addUnique(mergedQualityFlags, flag);
    }

    // Preservar todas las métricas numéricas y compuertas de validez v1.4 intactas
    enrichedSnapshot = {
      ...withProv,
      quality: {
        ...existingQuality,
        flags: mergedQualityFlags
      }
    };
  }

  let enrichedSegment = analysisResult.segment || null;
  if (enrichedSnapshot?.segment) {
    enrichedSegment = {
      ...(enrichedSegment && typeof enrichedSegment === 'object' ? enrichedSegment : {}),
      segmentOffsetSec: enrichedSnapshot.segment.segmentOffsetSec,
      globalStartSec: enrichedSnapshot.segment.globalStartSec,
      globalEndSec: enrichedSnapshot.segment.globalEndSec
    };
  } else if (enrichedSegment && typeof enrichedSegment === 'object') {
    const localStart = isFiniteNum(enrichedSegment.startSec) ? enrichedSegment.startSec : 0;
    const localEnd = isFiniteNum(enrichedSegment.endSec)
      ? enrichedSegment.endSec
      : (isFiniteNum(enrichedSegment.durationSec) ? localStart + enrichedSegment.durationSec : localStart);
    enrichedSegment = {
      ...enrichedSegment,
      segmentOffsetSec: Number(offset.toFixed(6)),
      globalStartSec: Number((offset + localStart).toFixed(6)),
      globalEndSec: Number((offset + localEnd).toFixed(6))
    };
  }

  let enrichedDiagnostics = analysisResult.diagnostics || null;
  if (enrichedDiagnostics && typeof enrichedDiagnostics === 'object') {
    const mergedDiagFlags = Array.isArray(enrichedDiagnostics.flags) ? [...enrichedDiagnostics.flags] : [];
    for (const flag of acquisitionFlags) {
      addUnique(mergedDiagFlags, flag);
    }
    enrichedDiagnostics = {
      ...enrichedDiagnostics,
      flags: mergedDiagFlags
    };
  }

  return {
    ...analysisResult,
    segment: enrichedSegment,
    diagnostics: enrichedDiagnostics,
    snapshot: enrichedSnapshot
  };
}

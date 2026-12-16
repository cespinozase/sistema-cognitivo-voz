/**
 * Detección binaria real de contenedores de audio y decodificación universal
 * (WAV PCM, WAV IEEE Float, AIFF/AIFC, FLAC RFC 9639 en JS puro + puente
 * AudioContext.decodeAudioData para códecs comprimidos en navegador).
 *
 * 0 dependencias externas · 100 % ES Modules · Compatible con navegador y Node.js.
 * ADR-002 / ADR-003 — Agente 2 (Importación y Decodificación Universal).
 */

import {
  AUDIO_FORMATS,
  LOSSY_FORMATS,
  UNIVERSAL_AUDIO_CONFIG
} from '../config/constants.js';

export const DECODE_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  EMPTY_FILE: 'EMPTY_FILE',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  CORRUPT_HEADER: 'CORRUPT_HEADER',
  TRUNCATED_DATA: 'TRUNCATED_DATA',
  UNSUPPORTED_FORMAT: 'UNSUPPORTED_FORMAT',
  UNSUPPORTED_SUBFORMAT: 'UNSUPPORTED_SUBFORMAT',
  UNSUPPORTED_BIT_DEPTH: 'UNSUPPORTED_BIT_DEPTH',
  DECODE_FAILED: 'DECODE_FAILED',
  BROWSER_DECODER_REQUIRED: 'BROWSER_DECODER_REQUIRED',
  CODEC_UNSUPPORTED_IN_RUNTIME: 'CODEC_UNSUPPORTED_IN_RUNTIME'
});

export class AudioDecodeError extends Error {
  constructor(code, message, optionsOrFormat = {}, maybeCause = null) {
    super(message);
    this.name = 'AudioDecodeError';
    this.code = code || DECODE_ERROR_CODES.DECODE_FAILED;
    if (optionsOrFormat && typeof optionsOrFormat === 'object') {
      this.format = optionsOrFormat.format ?? AUDIO_FORMATS.UNKNOWN;
      this.cause = optionsOrFormat.cause ?? maybeCause ?? null;
    } else {
      this.format = typeof optionsOrFormat === 'string' ? optionsOrFormat : AUDIO_FORMATS.UNKNOWN;
      this.cause = maybeCause ?? null;
    }
  }
}

const LOSSY_FORMAT_SET = new Set(LOSSY_FORMATS);

const EXTENSION_TO_FORMATS = Object.freeze({
  wav: Object.freeze([AUDIO_FORMATS.WAV_PCM, AUDIO_FORMATS.WAV_FLOAT]),
  wave: Object.freeze([AUDIO_FORMATS.WAV_PCM, AUDIO_FORMATS.WAV_FLOAT]),
  aif: Object.freeze([AUDIO_FORMATS.AIFF]),
  aiff: Object.freeze([AUDIO_FORMATS.AIFF]),
  aifc: Object.freeze([AUDIO_FORMATS.AIFF]),
  flac: Object.freeze([AUDIO_FORMATS.FLAC]),
  fla: Object.freeze([AUDIO_FORMATS.FLAC]),
  mp3: Object.freeze([AUDIO_FORMATS.MP3]),
  m4a: Object.freeze([AUDIO_FORMATS.M4A_AAC]),
  m4b: Object.freeze([AUDIO_FORMATS.M4A_AAC]),
  aac: Object.freeze([AUDIO_FORMATS.M4A_AAC]),
  mp4: Object.freeze([AUDIO_FORMATS.M4A_AAC]),
  ogg: Object.freeze([AUDIO_FORMATS.OGG_VORBIS, AUDIO_FORMATS.OGG_OPUS]),
  oga: Object.freeze([AUDIO_FORMATS.OGG_VORBIS, AUDIO_FORMATS.OGG_OPUS]),
  opus: Object.freeze([AUDIO_FORMATS.OGG_OPUS, AUDIO_FORMATS.WEBM_OPUS]),
  webm: Object.freeze([AUDIO_FORMATS.WEBM_OPUS]),
  mka: Object.freeze([AUDIO_FORMATS.WEBM_OPUS]),
  mkv: Object.freeze([AUDIO_FORMATS.WEBM_OPUS])
});

// Base GUID para WAVE_FORMAT_EXTENSIBLE: xxxxxxxx-0000-0010-8000-00aa00389b71
const WAV_EXTENSIBLE_GUID_TAIL = new Uint8Array([
  0x00, 0x00, 0x10, 0x00,
  0x80, 0x00, 0x00, 0xaa,
  0x00, 0x38, 0x9b, 0x71
]);

const MP4_AUDIO_BRANDS = new Set([
  'M4A ', 'M4B ', 'M4P ', 'mp42', 'mp41', 'isom', 'iso2', 'iso5', 'iso6', 'qt  ', 'aac ', '3gp4', '3gp5'
]);

const ADTS_SAMPLE_RATES = Object.freeze([
  96000, 88200, 64000, 48000, 44100, 32000,
  24000, 22050, 16000, 12000, 11025, 8000, 7350
]);

const MPEG_SAMPLE_RATES = Object.freeze({
  3: Object.freeze([44100, 48000, 32000]), // MPEG 1
  2: Object.freeze([22050, 24000, 16000]), // MPEG 2
  0: Object.freeze([11025, 12000, 8000])   // MPEG 2.5
});

const MPEG1_L3_BITRATES = Object.freeze([
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0
]);
const MPEG2_L3_BITRATES = Object.freeze([
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0
]);
const MPEG1_L2_BITRATES = Object.freeze([
  0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0
]);
const MPEG1_L1_BITRATES = Object.freeze([
  0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0
]);
const MPEG2_L1_BITRATES = Object.freeze([
  0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0
]);

// Tablas CRC precalculadas para validación RFC 9639 de tramas FLAC
const FLAC_CRC8_TABLE = (() => {
  const table = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x80) ? (((crc << 1) ^ 0x07) & 0xff) : ((crc << 1) & 0xff);
    }
    table[i] = crc;
  }
  return table;
})();

const FLAC_CRC16_TABLE = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 8;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x8000) ? (((crc << 1) ^ 0x8005) & 0xffff) : ((crc << 1) & 0xffff);
    }
    table[i] = crc;
  }
  return table;
})();

function computeFlacCrc8(bytes, start, end) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc = FLAC_CRC8_TABLE[crc ^ bytes[i]];
  }
  return crc;
}

function computeFlacCrc16(bytes, start, end) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc = ((crc << 8) ^ FLAC_CRC16_TABLE[((crc >>> 8) ^ bytes[i]) & 0xff]) & 0xffff;
  }
  return crc;
}

function addUnique(list, item) {
  if (item && !list.includes(item)) {
    list.push(item);
  }
}

function normalizeBinaryInput(input) {
  if (input instanceof ArrayBuffer) {
    const bytes = new Uint8Array(input);
    return {
      arrayBuffer: input,
      bytes,
      view: new DataView(input)
    };
  }
  if (typeof SharedArrayBuffer !== 'undefined' && input instanceof SharedArrayBuffer) {
    const copy = new Uint8Array(input.byteLength);
    copy.set(new Uint8Array(input));
    return {
      arrayBuffer: copy.buffer,
      bytes: copy,
      view: new DataView(copy.buffer)
    };
  }
  if (ArrayBuffer.isView(input)) {
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return {
      arrayBuffer: input.buffer,
      bytes,
      view: new DataView(input.buffer, input.byteOffset, input.byteLength)
    };
  }
  throw new AudioDecodeError(
    DECODE_ERROR_CODES.INVALID_INPUT,
    'Se esperaba un ArrayBuffer o TypedArray válido.'
  );
}

function cloneToStandaloneArrayBuffer(bytes) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function readAscii(bytes, offset, length) {
  if (offset < 0 || offset + length > bytes.length) return '';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function formatMagicHex(bytes, maxBytes = 16) {
  const count = Math.min(bytes.length, maxBytes);
  const parts = [];
  for (let i = 0; i < count; i++) {
    parts.push(bytes[i].toString(16).padStart(2, '0').toUpperCase());
  }
  return parts.join(' ');
}

function extractExtensionHint(fileName = '') {
  if (typeof fileName !== 'string' || !fileName.trim()) return '';
  const cleaned = fileName.trim().split(/[\\/]/).pop() || '';
  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === cleaned.length - 1) return '';
  return cleaned.slice(dotIdx + 1).toLowerCase();
}

function findAsciiSequence(bytes, needle, start = 0, end = bytes.length) {
  const limit = Math.min(bytes.length, end) - needle.length;
  if (limit < start || needle.length === 0) return -1;
  const firstCode = needle.charCodeAt(0);
  for (let i = start; i <= limit; i++) {
    if (bytes[i] !== firstCode) continue;
    let match = true;
    for (let j = 1; j < needle.length; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        match = false;
        break;
      }
    }
    if (match) return i;
  }
  return -1;
}

/**
 * Lector exacto de punto flotante IEEE 754 extendido de 80 bits (big-endian)
 * utilizado en la cabecera COMM de AIFF / AIFC para almacenar sampleRate.
 */
function readIeee80BitFloat(bytes, offset) {
  if (offset + 10 > bytes.length) return NaN;
  const sign = (bytes[offset] & 0x80) !== 0 ? -1 : 1;
  const exponent = ((bytes[offset] & 0x7f) << 8) | bytes[offset + 1];
  const hiMant = (
    ((bytes[offset + 2] << 24) >>> 0) |
    (bytes[offset + 3] << 16) |
    (bytes[offset + 4] << 8) |
    bytes[offset + 5]
  ) >>> 0;
  const loMant = (
    ((bytes[offset + 6] << 24) >>> 0) |
    (bytes[offset + 7] << 16) |
    (bytes[offset + 8] << 8) |
    bytes[offset + 9]
  ) >>> 0;

  if (exponent === 0 && hiMant === 0 && loMant === 0) return 0;
  if (exponent === 0x7fff) {
    return (hiMant === 0 && loMant === 0) ? sign * Infinity : NaN;
  }

  const unbiased = exponent - 16383;
  return sign * (
    hiMant * Math.pow(2, unbiased - 31) +
    loMant * Math.pow(2, unbiased - 63)
  );
}

function getId3v2Size(bytes) {
  if (bytes.length < 10) return 0;
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return 0; // 'ID3'
  if (bytes[3] === 0xff || bytes[4] === 0xff) return 0;
  if ((bytes[6] & 0x80) || (bytes[7] & 0x80) || (bytes[8] & 0x80) || (bytes[9] & 0x80)) {
    return -1; // Cabecera ID3v2 corrupta (tamaño no synchsafe)
  }
  const tagSize = (
    ((bytes[6] & 0x7f) << 21) |
    ((bytes[7] & 0x7f) << 14) |
    ((bytes[8] & 0x7f) << 7) |
    (bytes[9] & 0x7f)
  );
  const hasFooter = (bytes[5] & 0x10) !== 0;
  return 10 + tagSize + (hasFooter ? 10 : 0);
}

// ---------------------------------------------------------------------------
// 1. PARSEADORES DE CABECERA POR CONTENEDOR
// ---------------------------------------------------------------------------

function parseWavStructure(bytes, view) {
  const warnings = [];
  if (bytes.length < 12 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') {
    return null;
  }

  let fmt = null;
  let dataChunk = null;
  let factSamples = null;
  let offset = 12;

  while (offset + 8 <= bytes.length) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;

    if (chunkId === 'fmt ') {
      if (chunkSize < 16 || payloadStart + 16 > bytes.length) {
        addUnique(warnings, 'CORRUPT_HEADER');
        return {
          matched: true,
          validHeader: false,
          format: AUDIO_FORMATS.WAV_PCM,
          codec: 'unknown',
          encoding: 'unknown',
          container: 'riff-wave',
          warnings,
          fmt: null,
          dataChunk: null
        };
      }
      const formatTag = view.getUint16(payloadStart, true);
      const channels = view.getUint16(payloadStart + 2, true);
      const sampleRate = view.getUint32(payloadStart + 4, true);
      const byteRate = view.getUint32(payloadStart + 8, true);
      const blockAlign = view.getUint16(payloadStart + 12, true);
      const bitsPerSample = view.getUint16(payloadStart + 14, true);

      let effectiveTag = formatTag;
      let validBitsPerSample = bitsPerSample;
      let isExtensible = false;
      let subFormatValid = true;

      if (formatTag === 0xfffe) {
        isExtensible = true;
        if (chunkSize < 40 || payloadStart + 40 > bytes.length) {
          addUnique(warnings, 'CORRUPT_HEADER');
          subFormatValid = false;
        } else {
          validBitsPerSample = view.getUint16(payloadStart + 18, true) || bitsPerSample;
          const guidSubTag = view.getUint16(payloadStart + 24, true);
          const guidSubTagHi = view.getUint16(payloadStart + 26, true);
          let tailMatch = guidSubTagHi === 0;
          for (let i = 0; i < WAV_EXTENSIBLE_GUID_TAIL.length && tailMatch; i++) {
            if (bytes[payloadStart + 28 + i] !== WAV_EXTENSIBLE_GUID_TAIL[i]) {
              tailMatch = false;
            }
          }
          if (tailMatch && (guidSubTag === 1 || guidSubTag === 3)) {
            effectiveTag = guidSubTag;
          } else {
            subFormatValid = false;
            addUnique(warnings, 'UNSUPPORTED_WAV_EXTENSIBLE_SUBFORMAT');
          }
        }
      }

      fmt = {
        formatTag,
        effectiveTag,
        isExtensible,
        subFormatValid,
        channels,
        sampleRate,
        byteRate,
        blockAlign,
        bitsPerSample,
        validBitsPerSample
      };
    } else if (chunkId === 'data') {
      const availableBytes = Math.max(0, bytes.length - payloadStart);
      const truncated = payloadStart + chunkSize > bytes.length;
      if (truncated) {
        addUnique(warnings, 'TRUNCATED_DATA');
      }
      dataChunk = {
        offset: payloadStart,
        declaredSize: chunkSize,
        availableBytes,
        truncated
      };
    } else if (chunkId === 'fact' && chunkSize >= 4 && payloadStart + 4 <= bytes.length) {
      factSamples = view.getUint32(payloadStart, true);
    }

    const paddedSize = chunkSize + (chunkSize & 1);
    const nextOffset = payloadStart + paddedSize;
    if (nextOffset <= offset || nextOffset > bytes.length + 1) {
      // Evitar bucle infinito o avance más allá del archivo
      if (chunkId !== 'data' && payloadStart + chunkSize > bytes.length) {
        addUnique(warnings, 'TRUNCATED_DATA');
      }
      break;
    }
    offset = nextOffset;
  }

  if (!fmt) {
    addUnique(warnings, 'CORRUPT_HEADER');
    return {
      matched: true,
      validHeader: false,
      format: AUDIO_FORMATS.WAV_PCM,
      codec: 'unknown',
      encoding: 'unknown',
      container: 'riff-wave',
      warnings,
      fmt: null,
      dataChunk
    };
  }

  const isPcm = fmt.effectiveTag === 1 && fmt.subFormatValid;
  const isFloat = fmt.effectiveTag === 3 && fmt.subFormatValid;
  const format = isFloat ? AUDIO_FORMATS.WAV_FLOAT : AUDIO_FORMATS.WAV_PCM;
  const encoding = isFloat ? 'ieee-float' : (isPcm ? 'pcm-int' : `wav-tag-${fmt.formatTag}`);
  let codec = 'unknown';
  if (isPcm) {
    codec = fmt.bitsPerSample === 8 ? 'pcm_u8' : `pcm_s${fmt.bitsPerSample}le`;
  } else if (isFloat) {
    codec = `pcm_f${fmt.bitsPerSample}le`;
  } else {
    addUnique(warnings, `UNSUPPORTED_WAV_FORMAT_TAG_${fmt.formatTag}`);
  }

  const bytesPerSample = fmt.bitsPerSample / 8;
  const validDims = (
    fmt.channels >= 1 &&
    fmt.channels <= 64 &&
    fmt.sampleRate >= 1 &&
    fmt.sampleRate <= 768000 &&
    Number.isInteger(bytesPerSample) &&
    bytesPerSample >= 1 &&
    fmt.blockAlign >= fmt.channels * bytesPerSample
  );

  const validBitDepth = (
    (isPcm && (fmt.bitsPerSample === 8 || fmt.bitsPerSample === 16 || fmt.bitsPerSample === 24 || fmt.bitsPerSample === 32)) ||
    (isFloat && (fmt.bitsPerSample === 32 || fmt.bitsPerSample === 64))
  );

  if (!validDims || !dataChunk) {
    addUnique(warnings, 'CORRUPT_HEADER');
  }
  if ((isPcm || isFloat) && !validBitDepth) {
    addUnique(warnings, 'UNSUPPORTED_BIT_DEPTH');
  }

  let durationHint = null;
  if (validDims && dataChunk) {
    const effectiveBytes = Math.min(dataChunk.declaredSize, dataChunk.availableBytes);
    const frameCount = Math.floor(effectiveBytes / fmt.blockAlign);
    durationHint = frameCount / fmt.sampleRate;
  } else if (factSamples && fmt.sampleRate > 0) {
    durationHint = factSamples / fmt.sampleRate;
  }

  const validHeader = Boolean((isPcm || isFloat) && validDims && validBitDepth && dataChunk && !dataChunk.truncated);

  return {
    matched: true,
    validHeader,
    format,
    codec,
    encoding,
    container: 'riff-wave',
    sampleRateHint: fmt.sampleRate || null,
    channelCountHint: fmt.channels || null,
    bitDepthHint: fmt.bitsPerSample || null,
    durationHint,
    warnings,
    fmt,
    dataChunk
  };
}

function parseAiffStructure(bytes, view) {
  const warnings = [];
  if (bytes.length < 12 || readAscii(bytes, 0, 4) !== 'FORM') {
    return null;
  }
  const formType = readAscii(bytes, 8, 4);
  if (formType !== 'AIFF' && formType !== 'AIFC') {
    return null;
  }

  const container = formType === 'AIFC' ? 'aifc' : 'aiff';
  let comm = null;
  let ssnd = null;
  let offset = 12;

  while (offset + 8 <= bytes.length) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, false);
    const payloadStart = offset + 8;

    if (chunkId === 'COMM') {
      if (chunkSize < 18 || payloadStart + 18 > bytes.length) {
        addUnique(warnings, 'CORRUPT_HEADER');
        return {
          matched: true,
          validHeader: false,
          format: AUDIO_FORMATS.AIFF,
          codec: 'unknown',
          encoding: 'unknown',
          container,
          warnings,
          comm: null,
          ssnd: null
        };
      }
      const channels = view.getInt16(payloadStart, false);
      const numSampleFrames = view.getUint32(payloadStart + 2, false);
      const sampleSize = view.getInt16(payloadStart + 6, false);
      const sampleRate = readIeee80BitFloat(bytes, payloadStart + 8);
      let compressionType = 'NONE';
      if (formType === 'AIFC' && chunkSize >= 22 && payloadStart + 22 <= bytes.length) {
        compressionType = readAscii(bytes, payloadStart + 18, 4);
      }
      comm = {
        channels,
        numSampleFrames,
        sampleSize,
        sampleRate,
        compressionType
      };
    } else if (chunkId === 'SSND') {
      if (chunkSize < 8 || payloadStart + 8 > bytes.length) {
        addUnique(warnings, 'CORRUPT_HEADER');
      } else {
        const ssndOffset = view.getUint32(payloadStart, false);
        const ssndBlockSize = view.getUint32(payloadStart + 4, false);
        const audioStart = payloadStart + 8 + ssndOffset;
        const chunkEnd = payloadStart + chunkSize;
        const truncated = chunkEnd > bytes.length || audioStart > bytes.length;
        if (truncated) {
          addUnique(warnings, 'TRUNCATED_DATA');
        }
        ssnd = {
          payloadStart,
          chunkSize,
          ssndOffset,
          ssndBlockSize,
          audioStart,
          availableBytes: Math.max(0, Math.min(chunkEnd, bytes.length) - audioStart),
          truncated
        };
      }
    }

    const paddedSize = chunkSize + (chunkSize & 1);
    const nextOffset = payloadStart + paddedSize;
    if (nextOffset <= offset || nextOffset > bytes.length + 1) {
      if (payloadStart + chunkSize > bytes.length) {
        addUnique(warnings, 'TRUNCATED_DATA');
      }
      break;
    }
    offset = nextOffset;
  }

  if (!comm) {
    addUnique(warnings, 'CORRUPT_HEADER');
    return {
      matched: true,
      validHeader: false,
      format: AUDIO_FORMATS.AIFF,
      codec: 'unknown',
      encoding: 'unknown',
      container,
      warnings,
      comm: null,
      ssnd
    };
  }

  const comp = comm.compressionType;
  const isPcmBe = comp === 'NONE' || comp === 'twos';
  const isPcmLe = comp === 'sowt';
  const isFloat32 = comp === 'fl32' || comp === 'FL32';
  const isFloat64 = comp === 'fl64' || comp === 'FL64';
  const supportedComp = isPcmBe || isPcmLe || isFloat32 || isFloat64;

  let encoding = `aifc-${comp}`;
  let codec = 'unknown';
  let bitDepth = comm.sampleSize;

  if (isFloat32) {
    encoding = 'ieee-float';
    codec = 'pcm_f32be';
    bitDepth = 32;
  } else if (isFloat64) {
    encoding = 'ieee-float';
    codec = 'pcm_f64be';
    bitDepth = 64;
  } else if (isPcmBe) {
    encoding = 'pcm-int-be';
    codec = `pcm_s${comm.sampleSize}be`;
  } else if (isPcmLe) {
    encoding = 'pcm-int-le';
    codec = `pcm_s${comm.sampleSize}le`;
  } else {
    addUnique(warnings, `UNSUPPORTED_AIFC_COMPRESSION_${comp}`);
  }

  const validSampleRate = Number.isFinite(comm.sampleRate) && comm.sampleRate >= 1 && comm.sampleRate <= 768000;
  const validDims = comm.channels >= 1 && comm.channels <= 64 && validSampleRate;
  const validBitDepth = (
    isFloat32 ||
    isFloat64 ||
    (comm.sampleSize === 8 || comm.sampleSize === 16 || comm.sampleSize === 24 || comm.sampleSize === 32)
  );

  if (!validDims || (!ssnd && comm.numSampleFrames > 0)) {
    addUnique(warnings, 'CORRUPT_HEADER');
  }
  if (supportedComp && !validBitDepth) {
    addUnique(warnings, 'UNSUPPORTED_BIT_DEPTH');
  }

  const bytesPerSample = Math.ceil(bitDepth / 8);
  const requiredBytes = comm.numSampleFrames * comm.channels * bytesPerSample;
  if (ssnd && requiredBytes > ssnd.availableBytes) {
    addUnique(warnings, 'TRUNCATED_DATA');
  }

  const durationHint = validSampleRate && comm.numSampleFrames >= 0
    ? comm.numSampleFrames / comm.sampleRate
    : null;

  const validHeader = Boolean(
    supportedComp &&
    validDims &&
    validBitDepth &&
    (comm.numSampleFrames === 0 || (ssnd && !ssnd.truncated && requiredBytes <= ssnd.availableBytes))
  );

  return {
    matched: true,
    validHeader,
    format: AUDIO_FORMATS.AIFF,
    codec,
    encoding,
    container,
    sampleRateHint: validSampleRate ? comm.sampleRate : null,
    channelCountHint: comm.channels > 0 ? comm.channels : null,
    bitDepthHint: bitDepth > 0 ? bitDepth : null,
    durationHint,
    warnings,
    comm,
    ssnd
  };
}

function parseFlacStructure(bytes) {
  const warnings = [];
  let startOffset = 0;

  // Permitir etiqueta ID3v2 opcional antepuesta a fLaC
  if (bytes.length >= 10 && readAscii(bytes, 0, 3) === 'ID3') {
    const id3Len = getId3v2Size(bytes);
    if (id3Len > 0 && id3Len + 4 <= bytes.length && readAscii(bytes, id3Len, 4) === 'fLaC') {
      startOffset = id3Len;
    }
  }

  if (bytes.length < startOffset + 4 || readAscii(bytes, startOffset, 4) !== 'fLaC') {
    return null;
  }

  let offset = startOffset + 4;
  let streamInfo = null;
  let isFirstBlock = true;
  let validMetadata = true;

  while (offset + 4 <= bytes.length) {
    const headerByte = bytes[offset];
    const isLast = (headerByte & 0x80) !== 0;
    const blockType = headerByte & 0x7f;
    const blockLength = (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
    const payloadStart = offset + 4;
    const payloadEnd = payloadStart + blockLength;

    if (blockType === 127 || payloadEnd > bytes.length) {
      validMetadata = false;
      addUnique(warnings, payloadEnd > bytes.length ? 'TRUNCATED_DATA' : 'CORRUPT_HEADER');
      break;
    }

    if (isFirstBlock) {
      isFirstBlock = false;
      if (blockType !== 0 || blockLength !== 34) {
        validMetadata = false;
        addUnique(warnings, 'CORRUPT_HEADER');
        break;
      }
      const p = payloadStart;
      const minBlockSize = (bytes[p] << 8) | bytes[p + 1];
      const maxBlockSize = (bytes[p + 2] << 8) | bytes[p + 3];
      const minFrameSize = (bytes[p + 4] << 16) | (bytes[p + 5] << 8) | bytes[p + 6];
      const maxFrameSize = (bytes[p + 7] << 16) | (bytes[p + 8] << 8) | bytes[p + 9];
      const sampleRate = (bytes[p + 10] << 12) | (bytes[p + 11] << 4) | (bytes[p + 12] >>> 4);
      const channels = ((bytes[p + 12] >>> 1) & 0x07) + 1;
      const bitsPerSample = (((bytes[p + 12] & 0x01) << 4) | (bytes[p + 13] >>> 4)) + 1;
      const totalSamplesHi = bytes[p + 13] & 0x0f;
      const totalSamplesLo = (
        ((bytes[p + 14] << 24) >>> 0) |
        (bytes[p + 15] << 16) |
        (bytes[p + 16] << 8) |
        bytes[p + 17]
      ) >>> 0;
      const totalSamples = totalSamplesHi * 0x100000000 + totalSamplesLo;
      const md5 = bytes.subarray(p + 18, p + 34);

      streamInfo = {
        minBlockSize,
        maxBlockSize,
        minFrameSize,
        maxFrameSize,
        sampleRate,
        channels,
        bitsPerSample,
        totalSamples,
        md5
      };
    }

    offset = payloadEnd;
    if (isLast) break;
  }

  if (!streamInfo) {
    validMetadata = false;
    addUnique(warnings, 'CORRUPT_HEADER');
  } else if (
    streamInfo.sampleRate <= 0 ||
    streamInfo.channels < 1 ||
    streamInfo.channels > 8 ||
    streamInfo.bitsPerSample < 4 ||
    streamInfo.bitsPerSample > 32
  ) {
    validMetadata = false;
    addUnique(warnings, 'CORRUPT_HEADER');
  }

  const durationHint = (streamInfo && streamInfo.sampleRate > 0 && streamInfo.totalSamples > 0)
    ? streamInfo.totalSamples / streamInfo.sampleRate
    : null;

  return {
    matched: true,
    validHeader: validMetadata,
    format: AUDIO_FORMATS.FLAC,
    codec: 'flac',
    encoding: 'flac',
    container: 'flac',
    sampleRateHint: streamInfo ? streamInfo.sampleRate : null,
    channelCountHint: streamInfo ? streamInfo.channels : null,
    bitDepthHint: streamInfo ? streamInfo.bitsPerSample : null,
    durationHint,
    warnings,
    streamInfo,
    audioDataOffset: offset
  };
}

function parseOggStructure(bytes, view) {
  const warnings = [];
  if (bytes.length < 4 || readAscii(bytes, 0, 4) !== 'OggS') {
    return null;
  }
  if (bytes.length < 28 || bytes[4] !== 0) {
    addUnique(warnings, 'CORRUPT_HEADER');
    return {
      matched: true,
      validHeader: false,
      format: AUDIO_FORMATS.UNKNOWN,
      codec: 'unknown',
      encoding: 'unknown',
      container: 'ogg',
      sampleRateHint: null,
      channelCountHint: null,
      bitDepthHint: null,
      durationHint: null,
      warnings
    };
  }

  const numSegments = bytes[26];
  const payloadStart = 27 + numSegments;
  if (payloadStart >= bytes.length) {
    addUnique(warnings, 'TRUNCATED_DATA');
    return {
      matched: true,
      validHeader: false,
      format: AUDIO_FORMATS.UNKNOWN,
      codec: 'unknown',
      encoding: 'unknown',
      container: 'ogg',
      sampleRateHint: null,
      channelCountHint: null,
      bitDepthHint: null,
      durationHint: null,
      warnings
    };
  }

  // OGG / Vorbis: \x01vorbis
  if (
    payloadStart + 7 <= bytes.length &&
    bytes[payloadStart] === 0x01 &&
    readAscii(bytes, payloadStart + 1, 6) === 'vorbis'
  ) {
    if (payloadStart + 30 > bytes.length) {
      addUnique(warnings, 'TRUNCATED_DATA');
      return {
        matched: true,
        validHeader: false,
        format: AUDIO_FORMATS.OGG_VORBIS,
        codec: 'vorbis',
        encoding: 'vorbis',
        container: 'ogg',
        sampleRateHint: null,
        channelCountHint: null,
        bitDepthHint: null,
        durationHint: null,
        warnings
      };
    }
    const vorbisVersion = view.getUint32(payloadStart + 7, true);
    const channels = bytes[payloadStart + 11];
    const sampleRate = view.getUint32(payloadStart + 12, true);
    const valid = vorbisVersion === 0 && channels >= 1 && sampleRate > 0;
    if (!valid) addUnique(warnings, 'CORRUPT_HEADER');
    return {
      matched: true,
      validHeader: valid,
      format: AUDIO_FORMATS.OGG_VORBIS,
      codec: 'vorbis',
      encoding: 'vorbis',
      container: 'ogg',
      sampleRateHint: sampleRate || null,
      channelCountHint: channels || null,
      bitDepthHint: null,
      durationHint: null,
      warnings
    };
  }

  // OGG / Opus: OpusHead
  if (
    payloadStart + 8 <= bytes.length &&
    readAscii(bytes, payloadStart, 8) === 'OpusHead'
  ) {
    if (payloadStart + 19 > bytes.length) {
      addUnique(warnings, 'TRUNCATED_DATA');
      return {
        matched: true,
        validHeader: false,
        format: AUDIO_FORMATS.OGG_OPUS,
        codec: 'opus',
        encoding: 'opus',
        container: 'ogg',
        sampleRateHint: 48000,
        channelCountHint: null,
        bitDepthHint: null,
        durationHint: null,
        warnings
      };
    }
    const opusVersion = bytes[payloadStart + 8];
    const channels = bytes[payloadStart + 9];
    const preSkip = view.getUint16(payloadStart + 10, true);
    const inputSampleRate = view.getUint32(payloadStart + 12, true);
    const valid = (opusVersion & 0xf0) === 0 && channels >= 1;
    if (!valid) addUnique(warnings, 'CORRUPT_HEADER');
    return {
      matched: true,
      validHeader: valid,
      format: AUDIO_FORMATS.OGG_OPUS,
      codec: 'opus',
      encoding: 'opus',
      container: 'ogg',
      sampleRateHint: inputSampleRate > 0 ? inputSampleRate : 48000,
      channelCountHint: channels || null,
      bitDepthHint: null,
      durationHint: null,
      opusPreSkip: preSkip,
      opusInputSampleRate: inputSampleRate,
      warnings
    };
  }

  addUnique(warnings, 'UNSUPPORTED_OGG_CODEC');
  return {
    matched: true,
    validHeader: false,
    format: AUDIO_FORMATS.UNKNOWN,
    codec: 'unknown',
    encoding: 'unknown',
    container: 'ogg',
    sampleRateHint: null,
    channelCountHint: null,
    bitDepthHint: null,
    durationHint: null,
    warnings
  };
}

function parseEbmlVintLength(bytes, pos) {
  if (pos >= bytes.length) return null;
  const first = bytes[pos];
  if (first === 0) return null;
  let mask = 0x80;
  let len = 1;
  while (len <= 8 && (first & mask) === 0) {
    mask >>>= 1;
    len++;
  }
  if (len > 8 || pos + len > bytes.length) return null;
  let value = first & (mask - 1);
  for (let i = 1; i < len; i++) {
    value = value * 256 + bytes[pos + i];
  }
  return { value, byteLength: len };
}

function parseWebmStructure(bytes, view) {
  const warnings = [];
  if (
    bytes.length < 4 ||
    bytes[0] !== 0x1a ||
    bytes[1] !== 0x45 ||
    bytes[2] !== 0xdf ||
    bytes[3] !== 0xa3
  ) {
    return null;
  }

  const scanEnd = Math.min(bytes.length, 32768);
  const hasWebm = findAsciiSequence(bytes, 'webm', 4, scanEnd) !== -1;
  const hasMatroska = findAsciiSequence(bytes, 'matroska', 4, scanEnd) !== -1;
  const hasOpus = findAsciiSequence(bytes, 'A_OPUS', 4, scanEnd) !== -1;
  const hasVorbis = findAsciiSequence(bytes, 'A_VORBIS', 4, scanEnd) !== -1;

  // Intentar extraer SamplingFrequency (0xB5) y Channels (0x9F) dentro de Audio (0xE1)
  let sampleRateHint = null;
  let channelCountHint = null;
  for (let i = 4; i < scanEnd - 2; i++) {
    if (bytes[i] === 0xb5 && sampleRateHint === null) {
      const sz = parseEbmlVintLength(bytes, i + 1);
      if (sz && (sz.value === 4 || sz.value === 8)) {
        const valOff = i + 1 + sz.byteLength;
        if (valOff + sz.value <= bytes.length) {
          const fs = sz.value === 4
            ? view.getFloat32(valOff, false)
            : view.getFloat64(valOff, false);
          if (Number.isFinite(fs) && fs >= 8000 && fs <= 192000) {
            sampleRateHint = Math.round(fs);
          }
        }
      }
    } else if (bytes[i] === 0x9f && channelCountHint === null) {
      const sz = parseEbmlVintLength(bytes, i + 1);
      if (sz && sz.value === 1) {
        const valOff = i + 1 + sz.byteLength;
        if (valOff < bytes.length && bytes[valOff] >= 1 && bytes[valOff] <= 8) {
          channelCountHint = bytes[valOff];
        }
      }
    }
  }

  const container = hasWebm ? 'webm' : (hasMatroska ? 'matroska' : 'ebml');
  const codec = hasOpus ? 'opus' : (hasVorbis ? 'vorbis' : (hasWebm ? 'opus' : 'unknown'));
  const valid = hasWebm || hasMatroska || hasOpus || hasVorbis;
  if (!valid) {
    addUnique(warnings, 'CORRUPT_HEADER');
  }
  if (codec === 'opus' && sampleRateHint === null) {
    sampleRateHint = 48000;
  }

  return {
    matched: true,
    validHeader: valid,
    format: valid ? AUDIO_FORMATS.WEBM_OPUS : AUDIO_FORMATS.UNKNOWN,
    codec,
    encoding: codec,
    container,
    sampleRateHint,
    channelCountHint,
    bitDepthHint: null,
    durationHint: null,
    warnings
  };
}

function parseMp4M4aStructure(bytes, view) {
  const warnings = [];
  if (bytes.length < 12 || readAscii(bytes, 4, 4) !== 'ftyp') {
    return null;
  }

  const boxSize = view.getUint32(0, false);
  if (boxSize < 16 || boxSize > bytes.length) {
    addUnique(warnings, boxSize > bytes.length ? 'TRUNCATED_DATA' : 'CORRUPT_HEADER');
    return {
      matched: true,
      validHeader: false,
      format: AUDIO_FORMATS.M4A_AAC,
      codec: 'aac',
      encoding: 'aac',
      container: 'mp4-m4a',
      sampleRateHint: null,
      channelCountHint: null,
      bitDepthHint: null,
      durationHint: null,
      warnings
    };
  }

  const majorBrand = readAscii(bytes, 8, 4);
  const brands = [majorBrand];
  for (let pos = 16; pos + 4 <= boxSize; pos += 4) {
    brands.push(readAscii(bytes, pos, 4));
  }

  const isAudioBrand = brands.some((b) => MP4_AUDIO_BRANDS.has(b));
  const scanEnd = Math.min(bytes.length, 65536);

  // Buscar AudioSampleEntry 'mp4a' para extraer sampleRate y channelCount reales
  let sampleRateHint = null;
  let channelCountHint = null;
  let bitDepthHint = null;
  const mp4aIdx = findAsciiSequence(bytes, 'mp4a', 12, scanEnd);
  if (mp4aIdx >= 4 && mp4aIdx + 32 <= bytes.length) {
    const ch = view.getUint16(mp4aIdx + 20, false);
    const bps = view.getUint16(mp4aIdx + 22, false);
    const sr = view.getUint16(mp4aIdx + 28, false);
    if (ch >= 1 && ch <= 8) channelCountHint = ch;
    if (bps >= 8 && bps <= 32) bitDepthHint = bps;
    if (sr >= 8000 && sr <= 192000) sampleRateHint = sr;
  }

  if (!isAudioBrand && mp4aIdx === -1) {
    return null;
  }

  return {
    matched: true,
    validHeader: true,
    format: AUDIO_FORMATS.M4A_AAC,
    codec: 'aac',
    encoding: 'aac',
    container: 'mp4-m4a',
    sampleRateHint,
    channelCountHint,
    bitDepthHint,
    durationHint: null,
    majorBrand,
    warnings
  };
}

function parseAdtsAacStructure(bytes) {
  if (bytes.length < 7) return null;
  // Syncword ADTS: 12 bits '1' (0xFFF) y layer == 00 ((bytes[1] & 0x06) === 0x00)
  if (bytes[0] !== 0xff || (bytes[1] & 0xf6) !== 0xf0) return null;

  const samplingFreqIdx = (bytes[2] >>> 2) & 0x0f;
  if (samplingFreqIdx >= ADTS_SAMPLE_RATES.length) return null;
  const sampleRate = ADTS_SAMPLE_RATES[samplingFreqIdx];

  const channelConfig = ((bytes[2] & 0x01) << 2) | ((bytes[3] >>> 6) & 0x03);
  if (channelConfig === 0 || channelConfig > 7) return null;
  const channels = channelConfig === 7 ? 8 : channelConfig;

  const frameLength = ((bytes[3] & 0x03) << 11) | (bytes[4] << 3) | ((bytes[5] >>> 5) & 0x07);
  if (frameLength < 7) return null;

  // Si hay más bytes después de la primera trama, verificar segundo syncword ADTS
  if (frameLength + 2 <= bytes.length) {
    if (bytes[frameLength] !== 0xff || (bytes[frameLength + 1] & 0xf6) !== 0xf0) {
      return null;
    }
  } else if (frameLength > bytes.length) {
    return null;
  }

  return {
    matched: true,
    validHeader: true,
    format: AUDIO_FORMATS.M4A_AAC,
    codec: 'aac',
    encoding: 'aac-adts',
    container: 'adts',
    sampleRateHint: sampleRate,
    channelCountHint: channels,
    bitDepthHint: null,
    durationHint: null,
    warnings: []
  };
}

function parseMpegFrameHeaderAt(bytes, offset) {
  if (offset + 4 > bytes.length) return null;
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  const b3 = bytes[offset + 3];

  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;

  const versionBits = (b1 >>> 3) & 0x03; // 0=MPEG2.5, 1=reserved, 2=MPEG2, 3=MPEG1
  const layerBits = (b1 >>> 1) & 0x03;   // 0=reserved, 1=Layer III, 2=Layer II, 3=Layer I
  const bitrateIdx = (b2 >>> 4) & 0x0f;
  const sampleRateIdx = (b2 >>> 2) & 0x03;
  const padding = (b2 >>> 1) & 0x01;
  const channelMode = (b3 >>> 6) & 0x03;

  if (versionBits === 1 || layerBits === 0 || bitrateIdx === 0x0f || sampleRateIdx === 0x03) {
    return null;
  }

  const srTable = MPEG_SAMPLE_RATES[versionBits];
  if (!srTable) return null;
  const sampleRate = srTable[sampleRateIdx];

  let bitrateKbps = 0;
  if (layerBits === 1) {
    bitrateKbps = versionBits === 3 ? MPEG1_L3_BITRATES[bitrateIdx] : MPEG2_L3_BITRATES[bitrateIdx];
  } else if (layerBits === 2) {
    bitrateKbps = versionBits === 3 ? MPEG1_L2_BITRATES[bitrateIdx] : MPEG2_L3_BITRATES[bitrateIdx];
  } else if (layerBits === 3) {
    bitrateKbps = versionBits === 3 ? MPEG1_L1_BITRATES[bitrateIdx] : MPEG2_L1_BITRATES[bitrateIdx];
  }
  if (!bitrateKbps) return null;

  let frameSize = 0;
  if (layerBits === 3) {
    frameSize = (Math.floor((12000 * bitrateKbps) / sampleRate) + padding) * 4;
  } else if (layerBits === 1 && versionBits !== 3) {
    frameSize = Math.floor((72000 * bitrateKbps) / sampleRate) + padding;
  } else {
    frameSize = Math.floor((144000 * bitrateKbps) / sampleRate) + padding;
  }
  if (frameSize < 24) return null;

  const channels = channelMode === 3 ? 1 : 2;
  const mpegVersion = versionBits === 3 ? 'MPEG-1' : (versionBits === 2 ? 'MPEG-2' : 'MPEG-2.5');
  const layerName = layerBits === 1 ? 'Layer III' : (layerBits === 2 ? 'Layer II' : 'Layer I');

  return {
    offset,
    versionBits,
    layerBits,
    mpegVersion,
    layerName,
    bitrateKbps,
    sampleRate,
    padding,
    channelMode,
    channels,
    frameSize
  };
}

function parseMp3Structure(bytes) {
  const warnings = [];
  const hasId3 = bytes.length >= 3 && readAscii(bytes, 0, 3) === 'ID3';
  let searchStart = 0;

  if (hasId3) {
    const id3Len = getId3v2Size(bytes);
    if (id3Len < 0 || id3Len > bytes.length) {
      addUnique(warnings, 'CORRUPT_HEADER');
      return {
        matched: true,
        validHeader: false,
        format: AUDIO_FORMATS.MP3,
        codec: 'mp3',
        encoding: 'mpeg-layer3',
        container: 'mp3',
        sampleRateHint: null,
        channelCountHint: null,
        bitDepthHint: null,
        durationHint: null,
        warnings
      };
    }
    searchStart = id3Len;
  }

  const maxScan = Math.min(bytes.length - 4, searchStart + 4096);
  let frame = null;

  for (let pos = searchStart; pos <= maxScan; pos++) {
    const candidate = parseMpegFrameHeaderAt(bytes, pos);
    if (!candidate) continue;
    // Sin cabecera ID3 exigimos Layer III y verificación de tamaño / segunda trama si existe
    if (!hasId3) {
      if (candidate.layerBits !== 1) continue;
      if (pos > 0) continue; // Sync directo al inicio
      const nextPos = pos + candidate.frameSize;
      if (nextPos + 4 <= bytes.length) {
        const nextFrame = parseMpegFrameHeaderAt(bytes, nextPos);
        if (!nextFrame) continue;
      } else if (nextPos > bytes.length) {
        continue;
      }
    }
    frame = candidate;
    break;
  }

  if (!frame) {
    if (hasId3) {
      // Etiqueta ID3 presente pero sin tramas MPEG válidas
      addUnique(warnings, 'CORRUPT_HEADER');
      return {
        matched: true,
        validHeader: false,
        format: AUDIO_FORMATS.MP3,
        codec: 'mp3',
        encoding: 'mpeg-layer3',
        container: 'mp3',
        sampleRateHint: null,
        channelCountHint: null,
        bitDepthHint: null,
        durationHint: null,
        warnings
      };
    }
    return null;
  }

  const audioBytes = Math.max(0, bytes.length - frame.offset);
  const durationHint = frame.bitrateKbps > 0
    ? (audioBytes * 8) / (frame.bitrateKbps * 1000)
    : null;

  return {
    matched: true,
    validHeader: true,
    format: AUDIO_FORMATS.MP3,
    codec: frame.layerBits === 1 ? 'mp3' : (frame.layerBits === 2 ? 'mp2' : 'mp1'),
    encoding: frame.layerBits === 1 ? 'mpeg-layer3' : `mpeg-layer${4 - frame.layerBits}`,
    container: 'mp3',
    sampleRateHint: frame.sampleRate,
    channelCountHint: frame.channels,
    bitDepthHint: null,
    durationHint,
    bitrateKbps: frame.bitrateKbps,
    mpegVersion: frame.mpegVersion,
    warnings
  };
}

// ---------------------------------------------------------------------------
// 2. INSPECCIÓN BINARIA UNIVERSAL (EXPORTADA)
// ---------------------------------------------------------------------------

/**
 * Inspecciona los bytes reales de un archivo/buffer de audio sin fiarse de la extensión.
 */
export function inspectAudioContainer(arrayBuffer, hintFileName = '', hintMimeType = '') {
  const extensionHint = extractExtensionHint(hintFileName);
  const warnings = [];

  if (!arrayBuffer || (!(arrayBuffer instanceof ArrayBuffer) && !ArrayBuffer.isView(arrayBuffer) && !(typeof SharedArrayBuffer !== 'undefined' && arrayBuffer instanceof SharedArrayBuffer))) {
    return {
      format: AUDIO_FORMATS.UNKNOWN,
      codec: 'unknown',
      encoding: 'unknown',
      isLossy: false,
      container: 'unknown',
      sampleRateHint: null,
      channelCountHint: null,
      bitDepthHint: null,
      durationHint: null,
      extensionHint,
      extensionMismatch: false,
      magicHex: '',
      validHeader: false,
      warnings: [DECODE_ERROR_CODES.INVALID_INPUT]
    };
  }

  const { bytes, view } = normalizeBinaryInput(arrayBuffer);
  const magicHex = formatMagicHex(bytes, 16);

  if (bytes.length === 0) {
    return {
      format: AUDIO_FORMATS.UNKNOWN,
      codec: 'unknown',
      encoding: 'unknown',
      isLossy: false,
      container: 'unknown',
      sampleRateHint: null,
      channelCountHint: null,
      bitDepthHint: null,
      durationHint: null,
      extensionHint,
      extensionMismatch: Boolean(extensionHint && EXTENSION_TO_FORMATS[extensionHint]),
      magicHex: '',
      validHeader: false,
      warnings: [DECODE_ERROR_CODES.EMPTY_FILE]
    };
  }

  // Orden de detección binaria real por firmas inequívocas
  const parsed =
    parseWavStructure(bytes, view) ||
    parseAiffStructure(bytes, view) ||
    parseFlacStructure(bytes) ||
    parseOggStructure(bytes, view) ||
    parseWebmStructure(bytes, view) ||
    parseMp4M4aStructure(bytes, view) ||
    parseAdtsAacStructure(bytes) ||
    parseMp3Structure(bytes);

  let format = AUDIO_FORMATS.UNKNOWN;
  let codec = 'unknown';
  let encoding = 'unknown';
  let container = 'unknown';
  let sampleRateHint = null;
  let channelCountHint = null;
  let bitDepthHint = null;
  let durationHint = null;
  let validHeader = false;

  if (parsed && parsed.matched) {
    format = parsed.format;
    codec = parsed.codec;
    encoding = parsed.encoding;
    container = parsed.container;
    sampleRateHint = parsed.sampleRateHint ?? null;
    channelCountHint = parsed.channelCountHint ?? null;
    bitDepthHint = parsed.bitDepthHint ?? null;
    durationHint = parsed.durationHint ?? null;
    validHeader = Boolean(parsed.validHeader);
    for (const w of (parsed.warnings || [])) {
      addUnique(warnings, w);
    }
  } else {
    addUnique(warnings, DECODE_ERROR_CODES.UNSUPPORTED_FORMAT);
  }

  // Comparar extensión declarada vs formato real detectado por contenido binario
  let extensionMismatch = false;
  if (extensionHint) {
    const expectedFormats = EXTENSION_TO_FORMATS[extensionHint] || null;
    if (format === AUDIO_FORMATS.UNKNOWN) {
      if (expectedFormats) {
        extensionMismatch = true;
        addUnique(warnings, 'EXTENSION_MISMATCH');
      }
    } else if (!expectedFormats || !expectedFormats.includes(format)) {
      extensionMismatch = true;
      addUnique(warnings, 'EXTENSION_MISMATCH');
    }
  }

  const isLossy = LOSSY_FORMAT_SET.has(format);

  return {
    format,
    codec,
    encoding,
    isLossy,
    container,
    sampleRateHint,
    channelCountHint,
    bitDepthHint,
    durationHint,
    extensionHint,
    extensionMismatch,
    magicHex,
    validHeader,
    warnings,
    mimeTypeHint: typeof hintMimeType === 'string' ? hintMimeType : ''
  };
}

// ---------------------------------------------------------------------------
// 3. DECODIFICADOR WAV EN JAVASCRIPT PURO (PCM 8/16/24/32 + FLOAT 32/64 + 0xFFFE)
// ---------------------------------------------------------------------------

export function decodeWav(arrayBuffer) {
  const { bytes, view } = normalizeBinaryInput(arrayBuffer);
  if (bytes.length === 0) {
    throw new AudioDecodeError(DECODE_ERROR_CODES.EMPTY_FILE, 'El archivo WAV está vacío.', {
      format: AUDIO_FORMATS.WAV_PCM
    });
  }

  const parsed = parseWavStructure(bytes, view);
  if (!parsed || !parsed.matched) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      'Cabecera RIFF/WAVE inválida o ausente.',
      { format: AUDIO_FORMATS.WAV_PCM }
    );
  }

  const { fmt, dataChunk, format, codec, encoding, warnings } = parsed;
  if (!fmt) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      'Subchunk "fmt " ausente o corrupto en archivo WAV.',
      { format }
    );
  }

  const isPcm = fmt.effectiveTag === 1 && fmt.subFormatValid;
  const isFloat = fmt.effectiveTag === 3 && fmt.subFormatValid;
  if (!isPcm && !isFloat) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.UNSUPPORTED_SUBFORMAT,
      `Subformato WAV no soportado (formatTag=0x${fmt.formatTag.toString(16)}). Solo se soporta PCM e IEEE Float.`,
      { format }
    );
  }

  if (fmt.channels < 1 || fmt.channels > 64 || fmt.sampleRate < 1 || fmt.sampleRate > 768000) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      `Parámetros WAV inválidos (canales=${fmt.channels}, sampleRate=${fmt.sampleRate}).`,
      { format }
    );
  }

  const bps = fmt.bitsPerSample;
  if (
    (isPcm && bps !== 8 && bps !== 16 && bps !== 24 && bps !== 32) ||
    (isFloat && bps !== 32 && bps !== 64)
  ) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.UNSUPPORTED_BIT_DEPTH,
      `Profundidad de bits WAV no soportada: ${bps}-bit (${encoding}).`,
      { format }
    );
  }

  const bytesPerSample = bps / 8;
  const expectedBlockAlign = fmt.channels * bytesPerSample;
  if (fmt.blockAlign < expectedBlockAlign) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      `blockAlign inválido (${fmt.blockAlign} < ${expectedBlockAlign}).`,
      { format }
    );
  }

  if (!dataChunk) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      'Subchunk "data" ausente en archivo WAV.',
      { format }
    );
  }

  if (dataChunk.truncated) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.TRUNCATED_DATA,
      `Datos WAV truncados: declarados ${dataChunk.declaredSize} bytes, disponibles ${dataChunk.availableBytes} bytes.`,
      { format }
    );
  }

  if (dataChunk.declaredSize === 0) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.EMPTY_FILE,
      'El subchunk "data" del archivo WAV no contiene muestras.',
      { format }
    );
  }

  const frameCount = Math.floor(dataChunk.declaredSize / fmt.blockAlign);
  if (frameCount <= 0) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.TRUNCATED_DATA,
      'El subchunk "data" del WAV es más corto que una trama completa.',
      { format }
    );
  }

  const decodeWarnings = [...warnings];
  if (dataChunk.declaredSize % fmt.blockAlign !== 0) {
    addUnique(decodeWarnings, 'UNALIGNED_DATA_CHUNK');
  }

  const channels = Array.from({ length: fmt.channels }, () => new Float32Array(frameCount));
  const dataStart = dataChunk.offset;
  const stride = fmt.blockAlign;
  const numCh = fmt.channels;

  if (isPcm && bps === 8) {
    for (let i = 0; i < frameCount; i++) {
      const base = dataStart + i * stride;
      for (let ch = 0; ch < numCh; ch++) {
        channels[ch][i] = (bytes[base + ch] - 128) / 128.0;
      }
    }
  } else if (isPcm && bps === 16) {
    for (let i = 0; i < frameCount; i++) {
      let pos = dataStart + i * stride;
      for (let ch = 0; ch < numCh; ch++, pos += 2) {
        channels[ch][i] = view.getInt16(pos, true) / 32768.0;
      }
    }
  } else if (isPcm && bps === 24) {
    for (let i = 0; i < frameCount; i++) {
      let pos = dataStart + i * stride;
      for (let ch = 0; ch < numCh; ch++, pos += 3) {
        let sample = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
        if (sample & 0x800000) sample |= ~0xffffff;
        channels[ch][i] = sample / 8388608.0;
      }
    }
  } else if (isPcm && bps === 32) {
    for (let i = 0; i < frameCount; i++) {
      let pos = dataStart + i * stride;
      for (let ch = 0; ch < numCh; ch++, pos += 4) {
        channels[ch][i] = view.getInt32(pos, true) / 2147483648.0;
      }
    }
  } else if (isFloat && bps === 32) {
    for (let i = 0; i < frameCount; i++) {
      let pos = dataStart + i * stride;
      for (let ch = 0; ch < numCh; ch++, pos += 4) {
        channels[ch][i] = view.getFloat32(pos, true);
      }
    }
  } else if (isFloat && bps === 64) {
    for (let i = 0; i < frameCount; i++) {
      let pos = dataStart + i * stride;
      for (let ch = 0; ch < numCh; ch++, pos += 8) {
        channels[ch][i] = view.getFloat64(pos, true);
      }
    }
  }

  return {
    channels,
    sampleRate: fmt.sampleRate,
    originalSampleRate: fmt.sampleRate,
    channelCount: numCh,
    frameCount,
    durationSeconds: frameCount / fmt.sampleRate,
    bitDepth: bps,
    format,
    codec,
    encoding,
    isLossy: false,
    decoderUsed: 'pure-js-wav',
    warnings: decodeWarnings
  };
}

// ---------------------------------------------------------------------------
// 4. DECODIFICADOR AIFF / AIFC EN JAVASCRIPT PURO
// ---------------------------------------------------------------------------

export function decodeAiff(arrayBuffer) {
  const { bytes, view } = normalizeBinaryInput(arrayBuffer);
  if (bytes.length === 0) {
    throw new AudioDecodeError(DECODE_ERROR_CODES.EMPTY_FILE, 'El archivo AIFF está vacío.', {
      format: AUDIO_FORMATS.AIFF
    });
  }

  const parsed = parseAiffStructure(bytes, view);
  if (!parsed || !parsed.matched) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      'Cabecera FORM/AIFF o FORM/AIFC inválida o ausente.',
      { format: AUDIO_FORMATS.AIFF }
    );
  }

  const { comm, ssnd, codec, encoding, warnings } = parsed;
  if (!comm) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      'Subchunk "COMM" ausente o corrupto en archivo AIFF/AIFC.',
      { format: AUDIO_FORMATS.AIFF }
    );
  }

  const comp = comm.compressionType;
  const isPcmBe = comp === 'NONE' || comp === 'twos';
  const isPcmLe = comp === 'sowt';
  const isFloat32 = comp === 'fl32' || comp === 'FL32';
  const isFloat64 = comp === 'fl64' || comp === 'FL64';
  if (!isPcmBe && !isPcmLe && !isFloat32 && !isFloat64) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.UNSUPPORTED_SUBFORMAT,
      `Compresión AIFC no soportada: "${comp}". Se soportan NONE, sowt, fl32 y fl64.`,
      { format: AUDIO_FORMATS.AIFF }
    );
  }

  if (
    comm.channels < 1 ||
    comm.channels > 64 ||
    !Number.isFinite(comm.sampleRate) ||
    comm.sampleRate < 1 ||
    comm.sampleRate > 768000
  ) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      `Parámetros AIFF inválidos (canales=${comm.channels}, sampleRate=${comm.sampleRate}).`,
      { format: AUDIO_FORMATS.AIFF }
    );
  }

  const bitDepth = isFloat32 ? 32 : (isFloat64 ? 64 : comm.sampleSize);
  if (
    !isFloat32 &&
    !isFloat64 &&
    bitDepth !== 8 &&
    bitDepth !== 16 &&
    bitDepth !== 24 &&
    bitDepth !== 32
  ) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.UNSUPPORTED_BIT_DEPTH,
      `Profundidad de bits AIFF no soportada: ${bitDepth}-bit.`,
      { format: AUDIO_FORMATS.AIFF }
    );
  }

  const frameCount = comm.numSampleFrames;
  if (frameCount === 0) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.EMPTY_FILE,
      'El archivo AIFF/AIFC no contiene muestras (numSampleFrames = 0).',
      { format: AUDIO_FORMATS.AIFF }
    );
  }

  if (!ssnd) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      'Subchunk "SSND" ausente en archivo AIFF/AIFC.',
      { format: AUDIO_FORMATS.AIFF }
    );
  }

  const bytesPerSample = bitDepth / 8;
  const requiredBytes = frameCount * comm.channels * bytesPerSample;
  if (ssnd.truncated || ssnd.audioStart + requiredBytes > bytes.length || requiredBytes > ssnd.availableBytes) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.TRUNCATED_DATA,
      `Datos SSND truncados en AIFF: requeridos ${requiredBytes} bytes, disponibles ${ssnd.availableBytes} bytes.`,
      { format: AUDIO_FORMATS.AIFF }
    );
  }

  const numCh = comm.channels;
  const channels = Array.from({ length: numCh }, () => new Float32Array(frameCount));
  let pos = ssnd.audioStart;
  const littleEndian = isPcmLe;

  if (isFloat32) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numCh; ch++, pos += 4) {
        channels[ch][i] = view.getFloat32(pos, false);
      }
    }
  } else if (isFloat64) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numCh; ch++, pos += 8) {
        channels[ch][i] = view.getFloat64(pos, false);
      }
    }
  } else if (bitDepth === 8) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numCh; ch++, pos += 1) {
        channels[ch][i] = view.getInt8(pos) / 128.0;
      }
    }
  } else if (bitDepth === 16) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numCh; ch++, pos += 2) {
        channels[ch][i] = view.getInt16(pos, littleEndian) / 32768.0;
      }
    }
  } else if (bitDepth === 24) {
    if (littleEndian) {
      for (let i = 0; i < frameCount; i++) {
        for (let ch = 0; ch < numCh; ch++, pos += 3) {
          let sample = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
          if (sample & 0x800000) sample |= ~0xffffff;
          channels[ch][i] = sample / 8388608.0;
        }
      }
    } else {
      for (let i = 0; i < frameCount; i++) {
        for (let ch = 0; ch < numCh; ch++, pos += 3) {
          let sample = (bytes[pos] << 16) | (bytes[pos + 1] << 8) | bytes[pos + 2];
          if (sample & 0x800000) sample |= ~0xffffff;
          channels[ch][i] = sample / 8388608.0;
        }
      }
    }
  } else if (bitDepth === 32) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numCh; ch++, pos += 4) {
        channels[ch][i] = view.getInt32(pos, littleEndian) / 2147483648.0;
      }
    }
  }

  return {
    channels,
    sampleRate: comm.sampleRate,
    originalSampleRate: comm.sampleRate,
    channelCount: numCh,
    frameCount,
    durationSeconds: frameCount / comm.sampleRate,
    bitDepth,
    format: AUDIO_FORMATS.AIFF,
    codec,
    encoding,
    isLossy: false,
    decoderUsed: 'pure-js-aiff',
    warnings: [...warnings]
  };
}

// ---------------------------------------------------------------------------
// 5. DECODIFICADOR FLAC RFC 9639 EN JAVASCRIPT PURO
//    Soporta CONSTANT, VERBATIM, FIXED (0-4), LPC (1-32), Golomb-Rice 4/5-bit
//    y decorrelación estéreo INDEPENDENT, LEFT_SIDE, RIGHT_SIDE, MID_SIDE.
// ---------------------------------------------------------------------------

class FlacBitReader {
  constructor(bytes, startByte = 0) {
    this.bytes = bytes;
    this.bytePos = startByte;
    this.bitPos = 0; // 0..7 desde MSB hacia LSB
  }

  hasMoreBytes() {
    return this.bytePos < this.bytes.length;
  }

  alignToByte() {
    if (this.bitPos !== 0) {
      this.bitPos = 0;
      this.bytePos++;
    }
  }

  readByteAligned() {
    if (this.bitPos !== 0) {
      return this.readBitsUnsigned(8);
    }
    if (this.bytePos >= this.bytes.length) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.TRUNCATED_DATA,
        'Fin inesperado del flujo de bits FLAC.',
        { format: AUDIO_FORMATS.FLAC }
      );
    }
    return this.bytes[this.bytePos++];
  }

  readUint16BEAligned() {
    const hi = this.readByteAligned();
    const lo = this.readByteAligned();
    return (hi << 8) | lo;
  }

  readBitsUnsigned(n) {
    if (n === 0) return 0;
    let remaining = n;
    let result = 0;

    while (remaining > 0) {
      if (this.bytePos >= this.bytes.length) {
        throw new AudioDecodeError(
          DECODE_ERROR_CODES.TRUNCATED_DATA,
          'Fin inesperado del flujo de bits FLAC al leer bits.',
          { format: AUDIO_FORMATS.FLAC }
        );
      }
      const avail = 8 - this.bitPos;
      const take = remaining < avail ? remaining : avail;
      const shift = avail - take;
      const mask = (1 << take) - 1;
      const chunk = (this.bytes[this.bytePos] >>> shift) & mask;

      // Aritmética segura hasta 53 bits sin desbordamiento de int32
      result = result * (1 << take) + chunk;

      this.bitPos += take;
      if (this.bitPos === 8) {
        this.bitPos = 0;
        this.bytePos++;
      }
      remaining -= take;
    }

    return result;
  }

  readBitsSigned(n) {
    if (n === 0) return 0;
    const u = this.readBitsUnsigned(n);
    const signBit = n <= 31 ? (1 << (n - 1)) : Math.pow(2, n - 1);
    return u >= signBit ? u - signBit * 2 : u;
  }

  readUnary() {
    let count = 0;
    while (true) {
      if (this.bytePos >= this.bytes.length) {
        throw new AudioDecodeError(
          DECODE_ERROR_CODES.TRUNCATED_DATA,
          'Fin inesperado del flujo de bits FLAC al leer código unario.',
          { format: AUDIO_FORMATS.FLAC }
        );
      }
      const byte = this.bytes[this.bytePos];
      const avail = 8 - this.bitPos;
      const masked = byte & ((1 << avail) - 1);
      if (masked === 0) {
        count += avail;
        this.bitPos = 0;
        this.bytePos++;
      } else {
        // Encontrar primer bit 1 desde bitPos
        let bitMask = 1 << (avail - 1);
        while ((masked & bitMask) === 0) {
          count++;
          this.bitPos++;
          bitMask >>>= 1;
        }
        // Consumir el bit 1 terminador
        this.bitPos++;
        if (this.bitPos === 8) {
          this.bitPos = 0;
          this.bytePos++;
        }
        return count;
      }
    }
  }

  readUtf8Uint() {
    const b0 = this.readByteAligned();
    if ((b0 & 0x80) === 0) return b0;

    let ones = 0;
    let mask = 0x80;
    while ((b0 & mask) !== 0 && ones < 8) {
      ones++;
      mask >>>= 1;
    }
    if (ones < 2 || ones > 7) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Número de trama/muestra UTF-8 inválido en cabecera FLAC (0x${b0.toString(16)}).`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }

    let val = b0 & ((1 << (7 - ones)) - 1);
    for (let i = 1; i < ones; i++) {
      const bk = this.readByteAligned();
      if ((bk & 0xc0) !== 0x80) {
        throw new AudioDecodeError(
          DECODE_ERROR_CODES.CORRUPT_HEADER,
          'Byte de continuación UTF-8 inválido en cabecera de trama FLAC.',
          { format: AUDIO_FORMATS.FLAC }
        );
      }
      val = val * 64 + (bk & 0x3f);
    }
    return val;
  }
}

function decodeFlacResidual(reader, blockSize, predictorOrder, output) {
  const codingMethod = reader.readBitsUnsigned(2);
  if (codingMethod !== 0 && codingMethod !== 1) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      `Método de codificación residual FLAC reservado: ${codingMethod}.`,
      { format: AUDIO_FORMATS.FLAC }
    );
  }
  const paramBits = codingMethod === 0 ? 4 : 5;
  const escapeCode = codingMethod === 0 ? 15 : 31;

  const partitionOrder = reader.readBitsUnsigned(4);
  const numPartitions = 1 << partitionOrder;
  if (blockSize % numPartitions !== 0) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      `Tamaño de bloque FLAC (${blockSize}) no divisible por particiones (${numPartitions}).`,
      { format: AUDIO_FORMATS.FLAC }
    );
  }

  const partitionBaseSize = blockSize / numPartitions;
  if (partitionBaseSize < predictorOrder) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      `Partición FLAC (${partitionBaseSize}) menor que el orden del predictor (${predictorOrder}).`,
      { format: AUDIO_FORMATS.FLAC }
    );
  }

  let sampleIdx = predictorOrder;
  for (let p = 0; p < numPartitions; p++) {
    const partSamples = p === 0 ? partitionBaseSize - predictorOrder : partitionBaseSize;
    const riceParam = reader.readBitsUnsigned(paramBits);

    if (riceParam === escapeCode) {
      const rawBits = reader.readBitsUnsigned(5);
      if (rawBits === 0) {
        for (let i = 0; i < partSamples; i++) {
          output[sampleIdx++] = 0;
        }
      } else {
        for (let i = 0; i < partSamples; i++) {
          output[sampleIdx++] = reader.readBitsSigned(rawBits);
        }
      }
    } else {
      const riceScale = Math.pow(2, riceParam);
      for (let i = 0; i < partSamples; i++) {
        const q = reader.readUnary();
        const r = riceParam > 0 ? reader.readBitsUnsigned(riceParam) : 0;
        const folded = q * riceScale + r;
        // Decodificación zigzag: par -> +folded/2, impar -> -(folded+1)/2
        output[sampleIdx++] = (folded % 2 === 0) ? (folded / 2) : -((folded + 1) / 2);
      }
    }
  }
}

function decodeFlacSubframe(reader, blockSize, subBps) {
  const zeroPad = reader.readBitsUnsigned(1);
  if (zeroPad !== 0) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      'Bit de relleno de subtrama FLAC distinto de cero.',
      { format: AUDIO_FORMATS.FLAC }
    );
  }

  const typeCode = reader.readBitsUnsigned(6);
  const hasWastedBits = reader.readBitsUnsigned(1);
  let wastedBits = 0;
  if (hasWastedBits === 1) {
    wastedBits = reader.readUnary() + 1;
  }

  const effectiveBps = subBps - wastedBits;
  if (effectiveBps < 1) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      `Bits efectivos de subtrama FLAC inválidos (${effectiveBps}).`,
      { format: AUDIO_FORMATS.FLAC }
    );
  }

  const out = new Float64Array(blockSize);

  if (typeCode === 0) {
    // SUBFRAME_CONSTANT
    const val = reader.readBitsSigned(effectiveBps);
    out.fill(val);
  } else if (typeCode === 1) {
    // SUBFRAME_VERBATIM
    for (let i = 0; i < blockSize; i++) {
      out[i] = reader.readBitsSigned(effectiveBps);
    }
  } else if (typeCode >= 8 && typeCode <= 12) {
    // SUBFRAME_FIXED (orden 0..4)
    const order = typeCode - 8;
    if (order > blockSize) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Orden FIXED (${order}) excede blockSize (${blockSize}).`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }
    for (let i = 0; i < order; i++) {
      out[i] = reader.readBitsSigned(effectiveBps);
    }
    decodeFlacResidual(reader, blockSize, order, out);

    if (order === 1) {
      for (let i = 1; i < blockSize; i++) {
        out[i] += out[i - 1];
      }
    } else if (order === 2) {
      for (let i = 2; i < blockSize; i++) {
        out[i] += 2 * out[i - 1] - out[i - 2];
      }
    } else if (order === 3) {
      for (let i = 3; i < blockSize; i++) {
        out[i] += 3 * out[i - 1] - 3 * out[i - 2] + out[i - 3];
      }
    } else if (order === 4) {
      for (let i = 4; i < blockSize; i++) {
        out[i] += 4 * out[i - 1] - 6 * out[i - 2] + 4 * out[i - 3] - out[i - 4];
      }
    }
  } else if (typeCode >= 32 && typeCode <= 63) {
    // SUBFRAME_LPC (orden 1..32)
    const order = typeCode - 32 + 1;
    if (order > blockSize) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Orden LPC (${order}) excede blockSize (${blockSize}).`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }
    for (let i = 0; i < order; i++) {
      out[i] = reader.readBitsSigned(effectiveBps);
    }

    const qlpPrecisionRaw = reader.readBitsUnsigned(4);
    if (qlpPrecisionRaw === 15) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        'Precisión QLP FLAC inválida (15).',
        { format: AUDIO_FORMATS.FLAC }
      );
    }
    const qlpPrecision = qlpPrecisionRaw + 1;
    const qlpShift = reader.readBitsSigned(5);
    if (qlpShift < 0) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Desplazamiento QLP negativo prohibido en FLAC (${qlpShift}).`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }

    const coefs = new Int32Array(order);
    for (let j = 0; j < order; j++) {
      coefs[j] = reader.readBitsSigned(qlpPrecision);
    }

    decodeFlacResidual(reader, blockSize, order, out);

    if (effectiveBps <= 24) {
      // Precisión entera exacta dentro de 53 bits de IEEE-754 double
      const shiftDivisor = Math.pow(2, qlpShift);
      for (let i = order; i < blockSize; i++) {
        let sum = 0;
        for (let j = 0; j < order; j++) {
          sum += coefs[j] * out[i - 1 - j];
        }
        out[i] += Math.floor(sum / shiftDivisor);
      }
    } else {
      // Ruta BigInt exacta para FLAC > 24 bits (p. ej. 32-bit con LPC alto)
      const shiftBig = BigInt(qlpShift);
      const coefsBig = Array.from(coefs, (c) => BigInt(c));
      const outBig = new Array(blockSize);
      for (let i = 0; i < order; i++) {
        outBig[i] = BigInt(Math.trunc(out[i]));
      }
      for (let i = order; i < blockSize; i++) {
        let sum = 0n;
        for (let j = 0; j < order; j++) {
          sum += coefsBig[j] * outBig[i - 1 - j];
        }
        const sampleBig = BigInt(Math.trunc(out[i])) + (sum >> shiftBig);
        outBig[i] = sampleBig;
        out[i] = Number(sampleBig);
      }
    }
  } else {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.UNSUPPORTED_SUBFORMAT,
      `Tipo de subtrama FLAC reservado o no soportado: ${typeCode}.`,
      { format: AUDIO_FORMATS.FLAC }
    );
  }

  if (wastedBits > 0) {
    const wastedScale = Math.pow(2, wastedBits);
    for (let i = 0; i < blockSize; i++) {
      out[i] *= wastedScale;
    }
  }

  return out;
}

function decodeFlacFrameBlockSize(code, reader) {
  if (code === 0) {
    throw new AudioDecodeError(DECODE_ERROR_CODES.CORRUPT_HEADER, 'blockSizeCode FLAC reservado (0).', {
      format: AUDIO_FORMATS.FLAC
    });
  }
  if (code === 1) return 192;
  if (code >= 2 && code <= 5) return 576 << (code - 2);
  if (code === 6) return reader.readByteAligned() + 1;
  if (code === 7) return reader.readUint16BEAligned() + 1;
  return 256 << (code - 8);
}

function decodeFlacFrameSampleRate(code, streamInfoSampleRate, reader) {
  switch (code) {
    case 0: return streamInfoSampleRate;
    case 1: return 88200;
    case 2: return 176400;
    case 3: return 192000;
    case 4: return 8000;
    case 5: return 16000;
    case 6: return 22050;
    case 7: return 24000;
    case 8: return 32000;
    case 9: return 44100;
    case 10: return 48000;
    case 11: return 96000;
    case 12: return reader.readByteAligned() * 1000;
    case 13: return reader.readUint16BEAligned();
    case 14: return reader.readUint16BEAligned() * 10;
    default:
      throw new AudioDecodeError(DECODE_ERROR_CODES.CORRUPT_HEADER, 'sampleRateCode FLAC inválido (15).', {
        format: AUDIO_FORMATS.FLAC
      });
  }
}

function decodeFlacFrameBitsPerSample(code, streamInfoBps) {
  switch (code) {
    case 0: return streamInfoBps;
    case 1: return 8;
    case 2: return 12;
    case 4: return 16;
    case 5: return 20;
    case 6: return 24;
    case 7: return 32;
    default:
      throw new AudioDecodeError(DECODE_ERROR_CODES.CORRUPT_HEADER, `sampleSizeCode FLAC reservado (${code}).`, {
        format: AUDIO_FORMATS.FLAC
      });
  }
}

export function decodeFlac(arrayBuffer) {
  const { bytes } = normalizeBinaryInput(arrayBuffer);
  if (bytes.length === 0) {
    throw new AudioDecodeError(DECODE_ERROR_CODES.EMPTY_FILE, 'El archivo FLAC está vacío.', {
      format: AUDIO_FORMATS.FLAC
    });
  }

  const parsed = parseFlacStructure(bytes);
  if (!parsed || !parsed.matched) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      'Cabecera "fLaC" inválida o ausente.',
      { format: AUDIO_FORMATS.FLAC }
    );
  }
  if (!parsed.validHeader || !parsed.streamInfo) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CORRUPT_HEADER,
      'Bloque STREAMINFO de FLAC ausente o corrupto.',
      { format: AUDIO_FORMATS.FLAC }
    );
  }

  const { streamInfo, audioDataOffset, warnings } = parsed;
  const numChannels = streamInfo.channels;
  const sampleRate = streamInfo.sampleRate;
  const bitsPerSample = streamInfo.bitsPerSample;

  if (audioDataOffset >= bytes.length) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.TRUNCATED_DATA,
      'El archivo FLAC no contiene tramas de audio después de los metadatos.',
      { format: AUDIO_FORMATS.FLAC }
    );
  }

  const reader = new FlacBitReader(bytes, audioDataOffset);
  const frameBlocksPerChannel = Array.from({ length: numChannels }, () => []);
  let totalDecodedSamples = 0;
  let frameIndex = 0;

  while (reader.hasMoreBytes()) {
    reader.alignToByte();
    const frameStartByte = reader.bytePos;
    if (frameStartByte + 6 > bytes.length) {
      // Tolerar si ya alcanzamos totalSamples exacto y queda padding nulo residual
      if (streamInfo.totalSamples > 0 && totalDecodedSamples >= streamInfo.totalSamples) {
        break;
      }
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.TRUNCATED_DATA,
        `Trama FLAC #${frameIndex} truncada al inicio.`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }

    const b0 = reader.readByteAligned();
    const b1 = reader.readByteAligned();
    if (b0 !== 0xff || (b1 & 0xfc) !== 0xf8) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Código de sincronización FLAC inválido en trama #${frameIndex} (0x${b0.toString(16)} 0x${b1.toString(16)}).`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }
    if ((b1 & 0x02) !== 0) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Bit reservado en sincronización de trama FLAC #${frameIndex}.`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }

    const b2 = reader.readByteAligned();
    const b3 = reader.readByteAligned();
    const blockSizeCode = (b2 >>> 4) & 0x0f;
    const sampleRateCode = b2 & 0x0f;
    const channelAssignment = (b3 >>> 4) & 0x0f;
    const sampleSizeCode = (b3 >>> 1) & 0x07;
    if ((b3 & 0x01) !== 0) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Bit reservado en cabecera de trama FLAC #${frameIndex}.`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }

    // Número de trama o muestra codificado en UTF-8 extendido
    reader.readUtf8Uint();

    const blockSize = decodeFlacFrameBlockSize(blockSizeCode, reader);
    const frameSampleRate = decodeFlacFrameSampleRate(sampleRateCode, sampleRate, reader);
    const frameBps = decodeFlacFrameBitsPerSample(sampleSizeCode, bitsPerSample);

    let frameChannels;
    if (channelAssignment <= 7) {
      frameChannels = channelAssignment + 1;
    } else if (channelAssignment <= 10) {
      frameChannels = 2;
    } else {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Asignación de canales FLAC reservada (${channelAssignment}).`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }

    if (frameChannels !== numChannels) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Conteo de canales inconsistente en trama FLAC #${frameIndex} (${frameChannels} vs ${numChannels}).`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }

    // Verificar CRC-8 de cabecera de trama
    const headerEndByte = reader.bytePos;
    const expectedCrc8 = reader.readByteAligned();
    const actualCrc8 = computeFlacCrc8(bytes, frameStartByte, headerEndByte);
    if (actualCrc8 !== expectedCrc8) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `CRC-8 de cabecera FLAC inválido en trama #${frameIndex} (esperado 0x${expectedCrc8.toString(16)}, calculado 0x${actualCrc8.toString(16)}).`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }

    // Decodificar cada subtrama
    const subframes = new Array(frameChannels);
    for (let ch = 0; ch < frameChannels; ch++) {
      let subBps = frameBps;
      if (
        (channelAssignment === 8 && ch === 1) ||
        (channelAssignment === 9 && ch === 0) ||
        (channelAssignment === 10 && ch === 1)
      ) {
        subBps = frameBps + 1;
      }
      subframes[ch] = decodeFlacSubframe(reader, blockSize, subBps);
    }

    // Decorrelación estéreo RFC 9639
    if (channelAssignment === 8) {
      // LEFT_SIDE: ch0 = left, ch1 = side = left - right => right = left - side
      const left = subframes[0];
      const side = subframes[1];
      for (let i = 0; i < blockSize; i++) {
        side[i] = left[i] - side[i];
      }
    } else if (channelAssignment === 9) {
      // RIGHT_SIDE: ch0 = side = left - right, ch1 = right => left = side + right
      const side = subframes[0];
      const right = subframes[1];
      for (let i = 0; i < blockSize; i++) {
        side[i] = side[i] + right[i];
      }
    } else if (channelAssignment === 10) {
      // MID_SIDE: ch0 = mid, ch1 = side
      const mid = subframes[0];
      const side = subframes[1];
      for (let i = 0; i < blockSize; i++) {
        const s = side[i];
        const m2 = mid[i] * 2 + (s % 2 !== 0 ? 1 : 0);
        mid[i] = (m2 + s) / 2;
        side[i] = (m2 - s) / 2;
      }
    }

    // Alinear al límite de byte y verificar CRC-16 de pie de trama
    reader.alignToByte();
    const framePayloadEnd = reader.bytePos;
    const expectedCrc16 = reader.readUint16BEAligned();
    const actualCrc16 = computeFlacCrc16(bytes, frameStartByte, framePayloadEnd);
    if (actualCrc16 !== expectedCrc16) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.DECODE_FAILED,
        `CRC-16 de trama FLAC inválido en trama #${frameIndex} (esperado 0x${expectedCrc16.toString(16)}, calculado 0x${actualCrc16.toString(16)}).`,
        { format: AUDIO_FORMATS.FLAC }
      );
    }

    // Convertir muestras enteras a Float32 normalizado en [-1.0, 1.0] sin alterar ganancia
    const invScale = 1.0 / Math.pow(2, frameBps - 1);
    for (let ch = 0; ch < frameChannels; ch++) {
      const src = subframes[ch];
      const dst = new Float32Array(blockSize);
      for (let i = 0; i < blockSize; i++) {
        dst[i] = src[i] * invScale;
      }
      frameBlocksPerChannel[ch].push(dst);
    }

    totalDecodedSamples += blockSize;
    frameIndex++;

    if (frameSampleRate !== sampleRate) {
      addUnique(warnings, 'FLAC_VARIABLE_SAMPLE_RATE_FRAME');
    }
    if (streamInfo.totalSamples > 0 && totalDecodedSamples >= streamInfo.totalSamples) {
      break;
    }
  }

  if (totalDecodedSamples === 0) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.EMPTY_FILE,
      'No se decodificaron muestras válidas del archivo FLAC.',
      { format: AUDIO_FORMATS.FLAC }
    );
  }

  if (streamInfo.totalSamples > 0 && totalDecodedSamples < streamInfo.totalSamples) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.TRUNCATED_DATA,
      `Flujo FLAC truncado: esperadas ${streamInfo.totalSamples} muestras, decodificadas ${totalDecodedSamples}.`,
      { format: AUDIO_FORMATS.FLAC }
    );
  }

  const finalSampleCount = streamInfo.totalSamples > 0
    ? Math.min(totalDecodedSamples, streamInfo.totalSamples)
    : totalDecodedSamples;

  const channels = Array.from({ length: numChannels }, (_, ch) => {
    const merged = new Float32Array(finalSampleCount);
    let writePos = 0;
    for (const block of frameBlocksPerChannel[ch]) {
      const copyLen = Math.min(block.length, finalSampleCount - writePos);
      if (copyLen <= 0) break;
      merged.set(copyLen === block.length ? block : block.subarray(0, copyLen), writePos);
      writePos += copyLen;
    }
    return merged;
  });

  return {
    channels,
    sampleRate,
    originalSampleRate: sampleRate,
    channelCount: numChannels,
    frameCount: finalSampleCount,
    durationSeconds: finalSampleCount / sampleRate,
    bitDepth: bitsPerSample,
    format: AUDIO_FORMATS.FLAC,
    codec: 'flac',
    encoding: 'flac',
    isLossy: false,
    decoderUsed: 'pure-js-flac',
    warnings: [...warnings]
  };
}

// ---------------------------------------------------------------------------
// 6. EVALUACIÓN DE CAPACIDADES DEL NAVEGADOR Y PUENTE AudioContext
// ---------------------------------------------------------------------------

function getAudioContextConstructor() {
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

function getOfflineAudioContextConstructor() {
  return globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext || null;
}

export function probeBrowserCodecSupport() {
  const AudioCtxCtor = getAudioContextConstructor();
  const OfflineCtxCtor = getOfflineAudioContextConstructor();
  const hasAudioContext = typeof AudioCtxCtor === 'function';
  const hasOfflineAudioContext = typeof OfflineCtxCtor === 'function';
  const hasWebCodecsAudioDecoder = typeof globalThis.AudioDecoder === 'function';
  const hasHtmlAudioElement = (
    typeof globalThis.document !== 'undefined' &&
    typeof globalThis.document.createElement === 'function'
  );

  let audioEl = null;
  if (hasHtmlAudioElement) {
    try {
      audioEl = globalThis.document.createElement('audio');
    } catch {
      audioEl = null;
    }
  }

  const probeMime = (mimes) => {
    if (!audioEl || typeof audioEl.canPlayType !== 'function') return '';
    for (const mime of mimes) {
      const res = audioEl.canPlayType(mime);
      if (res === 'probably') return 'probably';
    }
    for (const mime of mimes) {
      const res = audioEl.canPlayType(mime);
      if (res === 'maybe') return 'maybe';
    }
    return '';
  };

  const canDecodeInBrowser = hasAudioContext || hasOfflineAudioContext;
  const runtime = (typeof globalThis.window !== 'undefined' && typeof globalThis.document !== 'undefined')
    ? 'browser'
    : 'node';

  const browserEntry = (mimes) => {
    const canPlayType = probeMime(mimes);
    return {
      supported: canDecodeInBrowser && (canPlayType !== '' || !hasHtmlAudioElement),
      decoder: canDecodeInBrowser ? 'browser-audio-context' : 'unavailable',
      canPlayType
    };
  };

  return {
    runtime,
    hasAudioContext,
    hasOfflineAudioContext,
    hasWebCodecsAudioDecoder,
    hasHtmlAudioElement,
    pureJsFormats: [
      AUDIO_FORMATS.WAV_PCM,
      AUDIO_FORMATS.WAV_FLOAT,
      AUDIO_FORMATS.AIFF,
      AUDIO_FORMATS.FLAC
    ],
    formats: {
      [AUDIO_FORMATS.WAV_PCM]: {
        supported: true,
        decoder: 'pure-js',
        canPlayType: probeMime(['audio/wav; codecs="1"', 'audio/wav'])
      },
      [AUDIO_FORMATS.WAV_FLOAT]: {
        supported: true,
        decoder: 'pure-js',
        canPlayType: probeMime(['audio/wav; codecs="3"', 'audio/wav'])
      },
      [AUDIO_FORMATS.AIFF]: {
        supported: true,
        decoder: 'pure-js',
        canPlayType: probeMime(['audio/aiff', 'audio/x-aiff'])
      },
      [AUDIO_FORMATS.FLAC]: {
        supported: true,
        decoder: 'pure-js',
        browserFallback: canDecodeInBrowser,
        canPlayType: probeMime(['audio/flac', 'audio/x-flac'])
      },
      [AUDIO_FORMATS.MP3]: browserEntry(['audio/mpeg', 'audio/mp3']),
      [AUDIO_FORMATS.M4A_AAC]: browserEntry(['audio/mp4; codecs="mp4a.40.2"', 'audio/aac', 'audio/mp4']),
      [AUDIO_FORMATS.OGG_VORBIS]: browserEntry(['audio/ogg; codecs="vorbis"', 'audio/ogg']),
      [AUDIO_FORMATS.OGG_OPUS]: browserEntry(['audio/ogg; codecs="opus"', 'audio/opus']),
      [AUDIO_FORMATS.WEBM_OPUS]: browserEntry(['audio/webm; codecs="opus"', 'audio/webm; codecs="vorbis"', 'audio/webm'])
    }
  };
}

async function decodeWithBrowserAudioContext(bytes, containerInfo) {
  const AudioCtxCtor = getAudioContextConstructor();
  const OfflineCtxCtor = getOfflineAudioContextConstructor();

  if (!AudioCtxCtor && !OfflineCtxCtor) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.BROWSER_DECODER_REQUIRED,
      `El formato "${containerInfo.format}" (${containerInfo.codec}) requiere AudioContext.decodeAudioData del navegador y no está disponible en este entorno.`,
      { format: containerInfo.format }
    );
  }

  const sampleRateHint = (
    typeof containerInfo.sampleRateHint === 'number' &&
    Number.isFinite(containerInfo.sampleRateHint) &&
    containerInfo.sampleRateHint >= 8000 &&
    containerInfo.sampleRateHint <= 192000
  ) ? Math.round(containerInfo.sampleRateHint) : null;

  const channelHint = (
    typeof containerInfo.channelCountHint === 'number' &&
    containerInfo.channelCountHint >= 1 &&
    containerInfo.channelCountHint <= 8
  ) ? containerInfo.channelCountHint : 1;

  let ctx = null;
  let shouldClose = false;

  // Intentar primero AudioContext con sampleRateHint para preservar originalSampleRate
  if (AudioCtxCtor) {
    if (sampleRateHint) {
      try {
        ctx = new AudioCtxCtor({ sampleRate: sampleRateHint });
        shouldClose = true;
      } catch {
        ctx = null;
      }
    }
    if (!ctx) {
      try {
        ctx = new AudioCtxCtor();
        shouldClose = true;
      } catch {
        ctx = null;
      }
    }
  }

  // Fallback a OfflineAudioContext si AudioContext fue rechazado o no existe
  if (!ctx && OfflineCtxCtor) {
    if (sampleRateHint) {
      try {
        ctx = new OfflineCtxCtor(channelHint, 1, sampleRateHint);
      } catch {
        ctx = null;
      }
    }
    if (!ctx) {
      ctx = new OfflineCtxCtor(1, 1, 48000);
    }
  }

  const warnings = [...(containerInfo.warnings || [])];
  try {
    const abCopy = cloneToStandaloneArrayBuffer(bytes);
    const audioBuffer = await new Promise((resolve, reject) => {
      try {
        const promise = ctx.decodeAudioData(abCopy, resolve, reject);
        if (promise && typeof promise.then === 'function') {
          promise.then(resolve, reject);
        }
      } catch (err) {
        reject(err);
      }
    });

    if (!audioBuffer || audioBuffer.length === 0 || audioBuffer.numberOfChannels === 0) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.DECODE_FAILED,
        `El decodificador del navegador devolvió un AudioBuffer vacío para "${containerInfo.format}".`,
        { format: containerInfo.format }
      );
    }

    const numChannels = audioBuffer.numberOfChannels;
    const channels = new Array(numChannels);
    for (let ch = 0; ch < numChannels; ch++) {
      channels[ch] = new Float32Array(audioBuffer.getChannelData(ch));
    }

    const decodedSampleRate = audioBuffer.sampleRate;
    const originalSampleRate = sampleRateHint || decodedSampleRate;

    if (sampleRateHint && Math.round(decodedSampleRate) !== Math.round(sampleRateHint)) {
      addUnique(warnings, 'BROWSER_DECODER_RESAMPLED');
    }

    return {
      channels,
      sampleRate: decodedSampleRate,
      originalSampleRate,
      channelCount: numChannels,
      durationSeconds: channels[0].length / decodedSampleRate,
      bitDepth: containerInfo.bitDepthHint ?? null,
      format: containerInfo.format,
      codec: containerInfo.codec,
      encoding: containerInfo.encoding,
      isLossy: containerInfo.isLossy,
      decoderUsed: 'browser-audio-context',
      warnings,
      containerInfo
    };
  } catch (err) {
    if (err instanceof AudioDecodeError) throw err;
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.CODEC_UNSUPPORTED_IN_RUNTIME,
      `El navegador no pudo decodificar el archivo "${containerInfo.format}" (${containerInfo.codec}): ${err?.message || String(err)}`,
      { format: containerInfo.format, cause: err }
    );
  } finally {
    if (shouldClose && ctx && typeof ctx.close === 'function') {
      try {
        await ctx.close();
      } catch {
        // Ignorar error de cierre de AudioContext
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 7. FLUJO UNIFICADO DE DECODIFICACIÓN (EXPORTADO)
// ---------------------------------------------------------------------------

/**
 * Decodifica un ArrayBuffer de audio mediante detección binaria real:
 * - WAV PCM / WAV Float / AIFF-AIFC / FLAC: decodificadores JS puros (preservan originalSampleRate intacta).
 * - MP3 / M4A-AAC / OGG-Vorbis / OGG-Opus / WebM-Opus: AudioContext.decodeAudioData del navegador.
 */
export async function decodeAudioBuffer(arrayBuffer, options = {}) {
  const {
    fileName = '',
    mimeType = '',
    allowBrowserFallback = true,
    maxFileSizeBytes = UNIVERSAL_AUDIO_CONFIG.MAX_FILE_SIZE_BYTES
  } = options || {};

  const { bytes } = normalizeBinaryInput(arrayBuffer);

  if (bytes.length === 0) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.EMPTY_FILE,
      'El archivo de audio está vacío (0 bytes).',
      { format: AUDIO_FORMATS.UNKNOWN }
    );
  }

  if (bytes.length > maxFileSizeBytes) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.FILE_TOO_LARGE,
      `El archivo excede el tamaño máximo permitido (${bytes.length} > ${maxFileSizeBytes} bytes).`,
      { format: AUDIO_FORMATS.UNKNOWN }
    );
  }

  const containerInfo = inspectAudioContainer(bytes, fileName, mimeType);
  const { format } = containerInfo;

  if (format === AUDIO_FORMATS.UNKNOWN) {
    const isCorruptKnownMagic = containerInfo.warnings.includes('CORRUPT_HEADER') ||
      containerInfo.warnings.includes('TRUNCATED_DATA');
    throw new AudioDecodeError(
      isCorruptKnownMagic ? DECODE_ERROR_CODES.CORRUPT_HEADER : DECODE_ERROR_CODES.UNSUPPORTED_FORMAT,
      isCorruptKnownMagic
        ? `Cabecera de contenedor corrupta o truncada (firma: ${containerInfo.magicHex}).`
        : `Formato de audio no reconocido o no soportado por firma binaria (firma: ${containerInfo.magicHex}).`,
      { format: AUDIO_FORMATS.UNKNOWN }
    );
  }

  const mergeResult = (decoded) => {
    const mergedWarnings = [...containerInfo.warnings];
    for (const w of (decoded.warnings || [])) {
      addUnique(mergedWarnings, w);
    }
    return {
      channels: decoded.channels,
      sampleRate: decoded.sampleRate,
      originalSampleRate: decoded.originalSampleRate,
      channelCount: decoded.channelCount,
      durationSeconds: decoded.durationSeconds,
      bitDepth: decoded.bitDepth ?? containerInfo.bitDepthHint ?? null,
      format: decoded.format,
      codec: decoded.codec,
      encoding: decoded.encoding,
      isLossy: Boolean(decoded.isLossy),
      decoderUsed: decoded.decoderUsed,
      warnings: mergedWarnings,
      containerInfo
    };
  };

  // Ruta 1: WAV PCM / WAV Float -> JS puro (evita remuestreo silencioso del navegador)
  if (format === AUDIO_FORMATS.WAV_PCM || format === AUDIO_FORMATS.WAV_FLOAT) {
    return mergeResult(decodeWav(bytes));
  }

  // Ruta 2: AIFF / AIFC -> JS puro (preserva originalSampleRate exacta)
  if (format === AUDIO_FORMATS.AIFF) {
    return mergeResult(decodeAiff(bytes));
  }

  // Ruta 3: FLAC -> JS puro primero; fallback a AudioContext si aparece característica no cubierta
  if (format === AUDIO_FORMATS.FLAC) {
    try {
      return mergeResult(decodeFlac(bytes));
    } catch (flacErr) {
      const canFallback = (
        allowBrowserFallback &&
        (getAudioContextConstructor() || getOfflineAudioContextConstructor()) &&
        flacErr instanceof AudioDecodeError &&
        flacErr.code !== DECODE_ERROR_CODES.EMPTY_FILE &&
        flacErr.code !== DECODE_ERROR_CODES.TRUNCATED_DATA
      );
      if (!canFallback) {
        throw flacErr;
      }
      try {
        const browserDecoded = await decodeWithBrowserAudioContext(bytes, containerInfo);
        addUnique(browserDecoded.warnings, 'FLAC_PURE_JS_FALLBACK_TO_BROWSER');
        return mergeResult(browserDecoded);
      } catch {
        throw flacErr;
      }
    }
  }

  // Ruta 4: Formatos comprimidos (MP3, M4A/AAC, OGG/Vorbis, OGG/Opus, WebM/Opus) -> navegador
  if (
    format === AUDIO_FORMATS.MP3 ||
    format === AUDIO_FORMATS.M4A_AAC ||
    format === AUDIO_FORMATS.OGG_VORBIS ||
    format === AUDIO_FORMATS.OGG_OPUS ||
    format === AUDIO_FORMATS.WEBM_OPUS
  ) {
    if (!containerInfo.validHeader) {
      throw new AudioDecodeError(
        DECODE_ERROR_CODES.CORRUPT_HEADER,
        `Cabecera corrupta o truncada en archivo "${format}" (firma: ${containerInfo.magicHex}).`,
        { format }
      );
    }
    const decoded = await decodeWithBrowserAudioContext(bytes, containerInfo);
    return mergeResult(decoded);
  }

  throw new AudioDecodeError(
    DECODE_ERROR_CODES.UNSUPPORTED_FORMAT,
    `Formato de audio no soportado: "${format}".`,
    { format }
  );
}

/**
 * Importación universal de archivos y buffers binarios de audio
 * (File/Blob del navegador o descriptores ArrayBuffer en Node/tests/BD).
 * Valida tamaño y existencia, calcula checksum SHA-256 inmutable antes de
 * decodificar y delega a `audioDecoder.js`.
 *
 * 0 dependencias externas · 100 % ES Modules · Compatible con navegador y Node.js.
 * ADR-001 / ADR-002 / ADR-003 — Agente 2 (Importación y Decodificación Universal).
 */

import {
  AUDIO_FORMATS,
  SOURCE_TYPES,
  UNIVERSAL_AUDIO_CONFIG
} from '../config/constants.js';
import {
  AudioDecodeError,
  DECODE_ERROR_CODES,
  decodeAudioBuffer
} from './audioDecoder.js';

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

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * SHA-256 puro en JS (FIPS 180-4) como respaldo determinista para contextos
 * donde `crypto.subtle` no esté disponible (p. ej. `file://` o HTTP no seguro).
 */
function sha256PureJs(bytes) {
  const len = bytes.length;
  const totalPadded = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(totalPadded);
  padded.set(bytes);
  padded[len] = 0x80;

  const bitLen = len * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(totalPadded - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalPadded - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < totalPadded; offset += 64) {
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

  const digest = new Uint8Array(32);
  const dv = new DataView(digest.buffer);
  dv.setUint32(0, h0, false);
  dv.setUint32(4, h1, false);
  dv.setUint32(8, h2, false);
  dv.setUint32(12, h3, false);
  dv.setUint32(16, h4, false);
  dv.setUint32(20, h5, false);
  dv.setUint32(24, h6, false);
  dv.setUint32(28, h7, false);
  return bytesToHex(digest);
}

/**
 * Calcula un checksum SHA-256 determinista (`sha256:<hex>`) sobre los bytes originales.
 */
export async function computeAudioChecksum(bytesOrBuffer) {
  const bytes = bytesOrBuffer instanceof Uint8Array
    ? bytesOrBuffer
    : (ArrayBuffer.isView(bytesOrBuffer)
      ? new Uint8Array(bytesOrBuffer.buffer, bytesOrBuffer.byteOffset, bytesOrBuffer.byteLength)
      : new Uint8Array(bytesOrBuffer));

  if (globalThis.crypto?.subtle && typeof globalThis.crypto.subtle.digest === 'function') {
    try {
      const digestBuf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return `sha256:${bytesToHex(new Uint8Array(digestBuf))}`;
    } catch {
      // Respaldo JS puro
    }
  }
  return `sha256:${sha256PureJs(bytes)}`;
}

function toImmutableArrayBuffer(input) {
  if (input instanceof ArrayBuffer) {
    return input.slice(0);
  }
  if (typeof SharedArrayBuffer !== 'undefined' && input instanceof SharedArrayBuffer) {
    const copy = new Uint8Array(input.byteLength);
    copy.set(new Uint8Array(input));
    return copy.buffer;
  }
  if (ArrayBuffer.isView(input)) {
    const copy = new Uint8Array(input.byteLength);
    copy.set(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    return copy.buffer;
  }
  throw new AudioDecodeError(
    DECODE_ERROR_CODES.INVALID_INPUT,
    'El contenido binario de audio debe ser un ArrayBuffer o TypedArray válido.',
    { format: AUDIO_FORMATS.UNKNOWN }
  );
}

async function readBlobAsArrayBuffer(blob) {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  if (typeof globalThis.FileReader === 'function') {
    return new Promise((resolve, reject) => {
      const reader = new globalThis.FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(
        new AudioDecodeError(
          DECODE_ERROR_CODES.DECODE_FAILED,
          'No se pudo leer el archivo de audio con FileReader.',
          { format: AUDIO_FORMATS.UNKNOWN, cause: reader.error }
        )
      );
      reader.readAsArrayBuffer(blob);
    });
  }
  throw new AudioDecodeError(
    DECODE_ERROR_CODES.INVALID_INPUT,
    'El objeto proporcionado no expone arrayBuffer() ni FileReader.',
    { format: AUDIO_FORMATS.UNKNOWN }
  );
}

function validateDeclaredSize(size, maxFileSizeBytes) {
  if (typeof size !== 'number' || !Number.isFinite(size)) return;
  if (size <= 0) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.EMPTY_FILE,
      'El archivo de audio está vacío (0 bytes).',
      { format: AUDIO_FORMATS.UNKNOWN }
    );
  }
  if (size > maxFileSizeBytes) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.FILE_TOO_LARGE,
      `El archivo excede el límite máximo permitido (${size} > ${maxFileSizeBytes} bytes).`,
      { format: AUDIO_FORMATS.UNKNOWN }
    );
  }
}

/**
 * Importa y decodifica un ArrayBuffer (o TypedArray) junto con su descriptor de metadatos.
 * Devuelve un paquete listo para `audioNormalizer.js` y `audioMetadata.js`.
 */
export async function importAudioArrayBuffer(arrayBuffer, descriptor = {}) {
  if (!arrayBuffer) {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.INVALID_INPUT,
      'No se proporcionó ningún ArrayBuffer de audio para importar.',
      { format: AUDIO_FORMATS.UNKNOWN }
    );
  }

  const desc = descriptor && typeof descriptor === 'object' ? descriptor : {};
  const maxFileSizeBytes = Number.isFinite(desc.maxFileSizeBytes) && desc.maxFileSizeBytes > 0
    ? desc.maxFileSizeBytes
    : UNIVERSAL_AUDIO_CONFIG.MAX_FILE_SIZE_BYTES;

  if (typeof desc.size === 'number') {
    validateDeclaredSize(desc.size, maxFileSizeBytes);
  }

  const rawCopy = toImmutableArrayBuffer(arrayBuffer);
  const rawByteLength = rawCopy.byteLength;
  validateDeclaredSize(rawByteLength, maxFileSizeBytes);

  const fileName = typeof desc.fileName === 'string'
    ? desc.fileName
    : (typeof desc.name === 'string' ? desc.name : '');
  const mimeType = typeof desc.mimeType === 'string'
    ? desc.mimeType
    : (typeof desc.type === 'string' ? desc.type : '');
  const lastModified = Number.isFinite(desc.lastModified) ? desc.lastModified : null;
  const sourceType = desc.sourceType || SOURCE_TYPES.FILE;
  const preserveRawBytes = Boolean(desc.preserveRawBytes);
  const allowBrowserFallback = desc.allowBrowserFallback !== false;

  // Calcular checksum SHA-256 antes de decodificar (inmutabilidad garantizada)
  const checksum = await computeAudioChecksum(rawCopy);

  const decoded = await decodeAudioBuffer(rawCopy, {
    fileName,
    mimeType,
    allowBrowserFallback,
    maxFileSizeBytes
  });

  return {
    sourceType,
    fileName,
    mimeType,
    lastModified,
    rawByteLength,
    checksum,
    originalArrayBuffer: preserveRawBytes ? rawCopy.slice(0) : null,
    channels: decoded.channels,
    sampleRate: decoded.sampleRate,
    originalSampleRate: decoded.originalSampleRate,
    channelCount: decoded.channelCount,
    durationSeconds: decoded.durationSeconds,
    bitDepth: decoded.bitDepth,
    format: decoded.format,
    codec: decoded.codec,
    encoding: decoded.encoding,
    isLossy: decoded.isLossy,
    decoderUsed: decoded.decoderUsed,
    warnings: [...decoded.warnings],
    containerInfo: decoded.containerInfo,
    importedAt: new Date().toISOString()
  };
}

/**
 * Importa y decodifica un archivo local (`File` / `Blob` del navegador) o un descriptor
 * `{ arrayBuffer, fileName, mimeType, size, lastModified }` en Node.js / tests / BD.
 */
export async function importAudioFile(fileOrBlob, options = {}) {
  if (!fileOrBlob || typeof fileOrBlob !== 'object') {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.INVALID_INPUT,
      'No se proporcionó ningún archivo o descriptor de audio válido.',
      { format: AUDIO_FORMATS.UNKNOWN }
    );
  }

  const opts = options && typeof options === 'object' ? options : {};
  const maxFileSizeBytes = Number.isFinite(opts.maxFileSizeBytes) && opts.maxFileSizeBytes > 0
    ? opts.maxFileSizeBytes
    : UNIVERSAL_AUDIO_CONFIG.MAX_FILE_SIZE_BYTES;

  // Caso 1: Se pasó directamente un ArrayBuffer o TypedArray
  if (
    fileOrBlob instanceof ArrayBuffer ||
    ArrayBuffer.isView(fileOrBlob) ||
    (typeof SharedArrayBuffer !== 'undefined' && fileOrBlob instanceof SharedArrayBuffer)
  ) {
    return importAudioArrayBuffer(fileOrBlob, opts);
  }

  const fileName = typeof opts.fileName === 'string' && opts.fileName.length > 0
    ? opts.fileName
    : (typeof fileOrBlob.fileName === 'string'
      ? fileOrBlob.fileName
      : (typeof fileOrBlob.name === 'string' ? fileOrBlob.name : ''));

  const mimeType = typeof opts.mimeType === 'string' && opts.mimeType.length > 0
    ? opts.mimeType
    : (typeof fileOrBlob.mimeType === 'string'
      ? fileOrBlob.mimeType
      : (typeof fileOrBlob.type === 'string' ? fileOrBlob.type : ''));

  const lastModified = Number.isFinite(opts.lastModified)
    ? opts.lastModified
    : (Number.isFinite(fileOrBlob.lastModified) ? fileOrBlob.lastModified : null);

  const declaredSize = Number.isFinite(fileOrBlob.size)
    ? fileOrBlob.size
    : (Number.isFinite(opts.size) ? opts.size : undefined);

  if (typeof declaredSize === 'number') {
    validateDeclaredSize(declaredSize, maxFileSizeBytes);
  }

  let rawBuffer = null;

  // Caso 2: Descriptor con propiedad arrayBuffer (ArrayBuffer / TypedArray)
  if (
    fileOrBlob.arrayBuffer instanceof ArrayBuffer ||
    ArrayBuffer.isView(fileOrBlob.arrayBuffer) ||
    (typeof SharedArrayBuffer !== 'undefined' && fileOrBlob.arrayBuffer instanceof SharedArrayBuffer)
  ) {
    rawBuffer = fileOrBlob.arrayBuffer;
  } else if (typeof fileOrBlob.arrayBuffer === 'function') {
    // Caso 3: File / Blob nativo (o mock con método .arrayBuffer())
    rawBuffer = await readBlobAsArrayBuffer(fileOrBlob);
  } else if (typeof globalThis.Blob === 'function' && fileOrBlob instanceof globalThis.Blob) {
    rawBuffer = await readBlobAsArrayBuffer(fileOrBlob);
  } else {
    throw new AudioDecodeError(
      DECODE_ERROR_CODES.INVALID_INPUT,
      'El objeto de archivo debe ser un File/Blob o contener un ArrayBuffer válido.',
      { format: AUDIO_FORMATS.UNKNOWN }
    );
  }

  return importAudioArrayBuffer(rawBuffer, {
    fileName,
    mimeType,
    lastModified,
    size: declaredSize,
    sourceType: opts.sourceType || SOURCE_TYPES.FILE,
    preserveRawBytes: Boolean(opts.preserveRawBytes),
    allowBrowserFallback: opts.allowBrowserFallback !== false,
    maxFileSizeBytes
  });
}

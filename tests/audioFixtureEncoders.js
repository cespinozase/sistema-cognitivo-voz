/**
 * Codificadores binarios reales conformes a especificación y constructores de
 * fixtures de contenedores de audio para validación de extremo a extremo.
 *
 * Plan Maestro v1.4 — ADR-002 / ADR-003 — Agente 7 (QA, Validación y Auditoría).
 * Cero dependencias externas · 100 % determinista · ES Modules (Node.js y navegador).
 *
 * Formatos codificados reales (round-trip completo):
 *  - WAV PCM 8/16/24/32-bit LE (clásico y WAVE_FORMAT_EXTENSIBLE 0xFFFE, chunks JUNK/LIST)
 *  - WAV IEEE Float 32/64-bit LE (formatTag 3 y 0xFFFE Float GUID)
 *  - AIFF (PCM big-endian 8/16/24/32-bit con Fs en IEEE 80-bit extended exacto)
 *  - AIFC (NONE, twos, sowt, fl32, fl64)
 *  - FLAC RFC 9639 (fLaC + STREAMINFO con MD5 real + frames sync 0xFFF8 + CRC-8 +
 *    subtramas verbatim/constant/fixed + estéreo independent/mid-side/left-side/right-side + CRC-16)
 *
 * Constructores de cabeceras binarias reales para detección por magic bytes y casos corruptos:
 *  - MP3 (ID3v2 + MPEG-1 Layer III sync 0xFFFB), M4A/AAC (ftypM4A + mp4a),
 *    OGG Vorbis (OggS + \x01vorbis), OGG Opus (OggS + OpusHead),
 *    WebM Opus (EBML 1A 45 DF A3 + webm + A_OPUS), y fixtures corruptos/truncados.
 */

// ---------------------------------------------------------------------------
// 0. UTILIDADES INTERNAS DETERMINISTAS
// ---------------------------------------------------------------------------

// Base GUID de WAVE_FORMAT_EXTENSIBLE: xxxxxxxx-0000-0010-8000-00aa00389b71
const WAV_EXTENSIBLE_GUID_TAIL = new Uint8Array([
  0x00, 0x00, 0x10, 0x00,
  0x80, 0x00, 0x00, 0xaa,
  0x00, 0x38, 0x9b, 0x71
]);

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

const OGG_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = (i << 24) >>> 0;
    for (let b = 0; b < 8; b++) {
      r = (r & 0x80000000) ? (((r << 1) ^ 0x04c11db7) >>> 0) : ((r << 1) >>> 0);
    }
    table[i] = r;
  }
  return table;
})();

const MD5_SHIFTS = new Uint8Array([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
]);

const MD5_K = (() => {
  const k = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }
  return k;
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

function computeOggCrc32(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = (((crc << 8) >>> 0) ^ OGG_CRC32_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  }
  return crc;
}

/**
 * Implementación pura en JavaScript de MD5 (RFC 1321) para firma STREAMINFO de FLAC.
 * @param {Uint8Array} data
 * @returns {Uint8Array} 16 bytes
 */
function computeMd5(data) {
  const len = data.length;
  const paddedLen = (((len + 8) >>> 6) + 1) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[len] = 0x80;

  const bitLen = len * 8;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const M = new Uint32Array(16);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(offset + j * 4, true);
    }

    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i++) {
      let F;
      let g;
      if (i < 16) {
        F = (B & C) | ((~B) & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | ((~D) & C);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) & 15;
      } else {
        F = C ^ (B | (~D));
        g = (7 * i) & 15;
      }

      const sum = (A + F + MD5_K[i] + M[g]) >>> 0;
      const s = MD5_SHIFTS[i];
      const rot = ((sum << s) | (sum >>> (32 - s))) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rot) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return out;
}

function writeAscii(bytes, offset, str) {
  for (let i = 0; i < str.length; i++) {
    bytes[offset + i] = str.charCodeAt(i) & 0xff;
  }
}

function concatBytes(chunks) {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) {
    total += chunks[i].length;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], pos);
    pos += chunks[i].length;
  }
  return out;
}

/**
 * Normaliza la entrada `channels` aceptando un único canal (Float32Array / Float64Array / number[])
 * o un arreglo de canales `[ch0, ch1, ...]`.
 * @param {Float32Array|Float64Array|number[]|Array<Float32Array|Float64Array|number[]>} channels
 * @returns {{ channelArrays: Array<Float32Array|Float64Array|number[]>, numChannels: number, frameCount: number }}
 */
function normalizeChannels(channels) {
  let list;
  if (ArrayBuffer.isView(channels)) {
    list = [channels];
  } else if (Array.isArray(channels)) {
    if (channels.length === 0) {
      throw new RangeError('Se requiere al menos un canal de audio.');
    }
    if (typeof channels[0] === 'number') {
      list = [channels];
    } else {
      list = channels;
    }
  } else {
    throw new TypeError('`channels` debe ser un TypedArray o un arreglo de canales.');
  }

  const numChannels = list.length;
  if (numChannels < 1 || numChannels > 64) {
    throw new RangeError(`Número de canales fuera de rango: ${numChannels}.`);
  }

  const frameCount = list[0]?.length ?? 0;
  for (let ch = 0; ch < numChannels; ch++) {
    const arr = list[ch];
    if (!arr || typeof arr.length !== 'number') {
      throw new TypeError(`Canal ${ch} inválido.`);
    }
    if (arr.length !== frameCount) {
      throw new RangeError(`Todos los canales deben tener la misma longitud (${arr.length} != ${frameCount}).`);
    }
  }

  return { channelArrays: list, numChannels, frameCount };
}

function clampUnit(x) {
  if (!Number.isFinite(x)) return 0;
  if (x > 1.0) return 1.0;
  if (x < -1.0) return -1.0;
  return x;
}

function quantizeSignedInt(sample, bitDepth) {
  const scale = Math.pow(2, bitDepth - 1);
  const minVal = -scale;
  const maxVal = scale - 1;
  const q = Math.round(clampUnit(sample) * scale);
  return q < minVal ? minVal : (q > maxVal ? maxVal : q);
}

function quantizeUnsigned8(sample) {
  const q = Math.round(clampUnit(sample) * 128.0 + 128.0);
  return q < 0 ? 0 : (q > 255 ? 255 : q);
}

function defaultWavChannelMask(numChannels) {
  switch (numChannels) {
    case 1: return 0x00000004; // SPEAKER_FRONT_CENTER
    case 2: return 0x00000003; // SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT
    case 3: return 0x00000007;
    case 4: return 0x00000033;
    case 6: return 0x0000003f;
    case 8: return 0x0000063f;
    default: return 0;
  }
}

/**
 * Construye un subchunk RIFF (little-endian) con relleno de alineación par.
 */
function buildRiffChunk(fourCC, payload) {
  const pad = payload.length & 1;
  const out = new Uint8Array(8 + payload.length + pad);
  const view = new DataView(out.buffer);
  writeAscii(out, 0, fourCC);
  view.setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

/**
 * Construye un subchunk IFF/AIFF (big-endian) con relleno de alineación par.
 */
function buildIffChunk(fourCC, payload) {
  const pad = payload.length & 1;
  const out = new Uint8Array(8 + payload.length + pad);
  const view = new DataView(out.buffer);
  writeAscii(out, 0, fourCC);
  view.setUint32(4, payload.length, false);
  out.set(payload, 8);
  return out;
}

function buildWavExtraChunks(extraChunkOpt) {
  if (!extraChunkOpt) return [];
  const chunks = [];
  const mode = typeof extraChunkOpt === 'string' ? extraChunkOpt.toUpperCase() : 'BOTH';

  if (mode === 'BOTH' || mode === 'JUNK') {
    // 13 bytes (tamaño impar deliberado para verificar padding de 1 byte en RIFF)
    const junkPayload = new Uint8Array(13);
    writeAscii(junkPayload, 0, 'JUNK_FIXTURE!');
    chunks.push(buildRiffChunk('JUNK', junkPayload));
  }

  if (mode === 'BOTH' || mode === 'LIST') {
    const swText = 'SISTEMA_COGNITIVO_VOZ_QA\0';
    const isftPayload = new Uint8Array(swText.length);
    writeAscii(isftPayload, 0, swText);
    const isftChunk = buildRiffChunk('ISFT', isftPayload);
    const infoTag = new Uint8Array(4);
    writeAscii(infoTag, 0, 'INFO');
    const listPayload = concatBytes([infoTag, isftChunk]);
    chunks.push(buildRiffChunk('LIST', listPayload));
  }

  return chunks;
}

function buildWavContainer(fmtPayload, dataPayload, options, frameCount, isNonPcm) {
  const chunks = [buildRiffChunk('fmt ', fmtPayload)];

  const includeFact = options.includeFact !== undefined ? Boolean(options.includeFact) : isNonPcm;
  if (includeFact) {
    const factPayload = new Uint8Array(4);
    new DataView(factPayload.buffer).setUint32(0, frameCount >>> 0, true);
    chunks.push(buildRiffChunk('fact', factPayload));
  }

  if (options.extraChunk) {
    chunks.push(...buildWavExtraChunks(options.extraChunk));
  }

  chunks.push(buildRiffChunk('data', dataPayload));

  const body = concatBytes(chunks);
  const riff = new Uint8Array(12 + body.length);
  const view = new DataView(riff.buffer);
  writeAscii(riff, 0, 'RIFF');
  view.setUint32(4, 4 + body.length, true);
  writeAscii(riff, 8, 'WAVE');
  riff.set(body, 12);
  return riff;
}

function buildWavFmtPayload({
  baseFormatTag,
  numChannels,
  sampleRate,
  bitDepth,
  extensible = false,
  validBitsPerSample = bitDepth,
  channelMask = defaultWavChannelMask(numChannels)
}) {
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;

  if (!extensible) {
    const payload = new Uint8Array(16);
    const view = new DataView(payload.buffer);
    view.setUint16(0, baseFormatTag, true);
    view.setUint16(2, numChannels, true);
    view.setUint32(4, sampleRate >>> 0, true);
    view.setUint32(8, byteRate >>> 0, true);
    view.setUint16(12, blockAlign, true);
    view.setUint16(14, bitDepth, true);
    return payload;
  }

  // WAVE_FORMAT_EXTENSIBLE (40 bytes)
  const payload = new Uint8Array(40);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0xfffe, true);
  view.setUint16(2, numChannels, true);
  view.setUint32(4, sampleRate >>> 0, true);
  view.setUint32(8, byteRate >>> 0, true);
  view.setUint16(12, blockAlign, true);
  view.setUint16(14, bitDepth, true);
  view.setUint16(16, 22, true); // cbSize = 22
  view.setUint16(18, validBitsPerSample, true);
  view.setUint32(20, channelMask >>> 0, true);
  // SubFormat GUID: Data1 (uint32 LE = baseFormatTag), seguido de tail estándar
  view.setUint32(24, baseFormatTag >>> 0, true);
  payload.set(WAV_EXTENSIBLE_GUID_TAIL, 28);
  return payload;
}

/**
 * Codifica un número de punto flotante en IEEE 754 extendido de 80 bits (big-endian)
 * para el campo sampleRate del chunk COMM de AIFF / AIFC.
 * @param {number} value
 * @returns {Uint8Array} 10 bytes
 */
export function encodeIeee80BitFloat(value) {
  const out = new Uint8Array(10);
  if (value === 0) return out;

  const sign = value < 0 ? 0x80 : 0x00;
  const absVal = Math.abs(value);

  if (!Number.isFinite(absVal)) {
    out[0] = sign | 0x7f;
    out[1] = 0xff;
    if (Number.isNaN(value)) {
      out[2] = 0xc0;
    }
    return out;
  }

  let exp = Math.floor(Math.log2(absVal));
  while (absVal >= Math.pow(2, exp + 1)) exp++;
  while (absVal < Math.pow(2, exp)) exp--;

  let biasedExp = exp + 16383;
  const norm = absVal * Math.pow(2, -exp); // en [1, 2)
  const scaledHi = norm * 2147483648.0; // * 2^31
  let hiMant = Math.floor(scaledHi);
  const rem = scaledHi - hiMant;
  let loMant = Math.round(rem * 4294967296.0); // * 2^32

  if (loMant >= 4294967296) {
    loMant -= 4294967296;
    hiMant += 1;
  }
  if (hiMant >= 4294967296) {
    hiMant = 2147483648;
    biasedExp += 1;
  }

  const view = new DataView(out.buffer);
  out[0] = sign | ((biasedExp >>> 8) & 0x7f);
  out[1] = biasedExp & 0xff;
  view.setUint32(2, hiMant >>> 0, false);
  view.setUint32(6, loMant >>> 0, false);
  return out;
}

// ---------------------------------------------------------------------------
// 1. CODIFICADOR WAV PCM (8 / 16 / 24 / 32-bit LE, 0xFFFE, JUNK/LIST)
// ---------------------------------------------------------------------------

/**
 * Codifica audio PCM en contenedor RIFF/WAVE conforme a especificación.
 * @param {Float32Array|Float64Array|number[]|Array<Float32Array|Float64Array|number[]>} channels
 * @param {number} sampleRate
 * @param {8|16|24|32} [bitDepth=16]
 * @param {object} [options={}]
 * @param {boolean} [options.extensible=false] Usa WAVE_FORMAT_EXTENSIBLE (0xFFFE) con SubFormat GUID PCM.
 * @param {boolean|'JUNK'|'LIST'} [options.extraChunk=false] Inserta chunks JUNK/LIST antes de data.
 * @param {boolean} [options.includeFact] Inserta chunk fact con conteo de muestras.
 * @param {number} [options.validBitsPerSample]
 * @param {number} [options.channelMask]
 * @returns {Uint8Array}
 */
export function encodeWavPcm(channels, sampleRate, bitDepth = 16, options = {}) {
  if (bitDepth !== 8 && bitDepth !== 16 && bitDepth !== 24 && bitDepth !== 32) {
    throw new RangeError(`bitDepth PCM WAV no soportado: ${bitDepth}. Use 8, 16, 24 o 32.`);
  }
  if (!Number.isFinite(sampleRate) || sampleRate < 1 || sampleRate > 768000) {
    throw new RangeError(`sampleRate inválido: ${sampleRate}.`);
  }

  const { channelArrays, numChannels, frameCount } = normalizeChannels(channels);
  const bytesPerSample = bitDepth / 8;
  const dataPayload = new Uint8Array(frameCount * numChannels * bytesPerSample);
  const view = new DataView(dataPayload.buffer);

  let pos = 0;
  if (bitDepth === 8) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        dataPayload[pos++] = quantizeUnsigned8(channelArrays[ch][i]);
      }
    }
  } else if (bitDepth === 16) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        view.setInt16(pos, quantizeSignedInt(channelArrays[ch][i], 16), true);
        pos += 2;
      }
    }
  } else if (bitDepth === 24) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const q = quantizeSignedInt(channelArrays[ch][i], 24);
        const u = q < 0 ? q + 0x1000000 : q;
        dataPayload[pos++] = u & 0xff;
        dataPayload[pos++] = (u >>> 8) & 0xff;
        dataPayload[pos++] = (u >>> 16) & 0xff;
      }
    }
  } else if (bitDepth === 32) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        view.setInt32(pos, quantizeSignedInt(channelArrays[ch][i], 32), true);
        pos += 4;
      }
    }
  }

  const extensible = Boolean(options.extensible);
  const fmtPayload = buildWavFmtPayload({
    baseFormatTag: 1,
    numChannels,
    sampleRate: Math.round(sampleRate),
    bitDepth,
    extensible,
    validBitsPerSample: options.validBitsPerSample ?? bitDepth,
    channelMask: options.channelMask ?? defaultWavChannelMask(numChannels)
  });

  return buildWavContainer(fmtPayload, dataPayload, options, frameCount, extensible);
}

// ---------------------------------------------------------------------------
// 2. CODIFICADOR WAV IEEE FLOAT (32 / 64-bit LE, tag 3 o 0xFFFE Float GUID)
// ---------------------------------------------------------------------------

/**
 * Codifica audio IEEE Float (32-bit o 64-bit LE) en contenedor RIFF/WAVE.
 * @param {Float32Array|Float64Array|number[]|Array<Float32Array|Float64Array|number[]>} channels
 * @param {number} sampleRate
 * @param {32|64} [bitDepth=32]
 * @param {object} [options={}]
 * @param {boolean} [options.extensible=false] Usa WAVE_FORMAT_EXTENSIBLE (0xFFFE) con SubFormat GUID Float.
 * @param {boolean|'JUNK'|'LIST'} [options.extraChunk=false] Inserta chunks JUNK/LIST antes de data.
 * @param {boolean} [options.includeFact=true] Inserta chunk fact requerido por especificación para WAV float.
 * @returns {Uint8Array}
 */
export function encodeWavFloat(channels, sampleRate, bitDepth = 32, options = {}) {
  if (bitDepth !== 32 && bitDepth !== 64) {
    throw new RangeError(`bitDepth Float WAV no soportado: ${bitDepth}. Use 32 o 64.`);
  }
  if (!Number.isFinite(sampleRate) || sampleRate < 1 || sampleRate > 768000) {
    throw new RangeError(`sampleRate inválido: ${sampleRate}.`);
  }

  const { channelArrays, numChannels, frameCount } = normalizeChannels(channels);
  const bytesPerSample = bitDepth / 8;
  const dataPayload = new Uint8Array(frameCount * numChannels * bytesPerSample);
  const view = new DataView(dataPayload.buffer);

  let pos = 0;
  if (bitDepth === 32) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        view.setFloat32(pos, channelArrays[ch][i], true);
        pos += 4;
      }
    }
  } else {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        view.setFloat64(pos, channelArrays[ch][i], true);
        pos += 8;
      }
    }
  }

  const fmtPayload = buildWavFmtPayload({
    baseFormatTag: 3,
    numChannels,
    sampleRate: Math.round(sampleRate),
    bitDepth,
    extensible: Boolean(options.extensible),
    validBitsPerSample: options.validBitsPerSample ?? bitDepth,
    channelMask: options.channelMask ?? defaultWavChannelMask(numChannels)
  });

  return buildWavContainer(fmtPayload, dataPayload, options, frameCount, true);
}

// ---------------------------------------------------------------------------
// 3. CODIFICADOR AIFF / AIFC (PCM BE 8/16/24/32 + AIFC NONE/sowt/fl32/fl64)
// ---------------------------------------------------------------------------

/**
 * Codifica audio en contenedor FORM/AIFF o FORM/AIFC conforme a especificación Apple IFF.
 * @param {Float32Array|Float64Array|number[]|Array<Float32Array|Float64Array|number[]>} channels
 * @param {number} sampleRate
 * @param {8|16|24|32|64} [bitDepth=16]
 * @param {object} [options={}]
 * @param {boolean} [options.aifc=false] Fuerza contenedor FORM/AIFC (automático si `compression` está definido).
 * @param {'NONE'|'twos'|'sowt'|'fl32'|'FL32'|'fl64'|'FL64'} [options.compression] Compresión AIFC.
 * @param {number} [options.ssndOffset=0] Desplazamiento de bytes antes de muestras en SSND.
 * @param {number} [options.ssndBlockSize=0] Campo blockSize de SSND.
 * @param {boolean} [options.extraChunk=false] Inserta chunk ANNO antes de SSND.
 * @returns {Uint8Array}
 */
export function encodeAiff(channels, sampleRate, bitDepth = 16, options = {}) {
  if (!Number.isFinite(sampleRate) || sampleRate < 1 || sampleRate > 768000) {
    throw new RangeError(`sampleRate inválido: ${sampleRate}.`);
  }

  const hasExplicitComp = typeof options.compression === 'string' && options.compression.length === 4;
  const isAifc = Boolean(options.aifc) || hasExplicitComp;
  const compression = hasExplicitComp ? options.compression : 'NONE';

  const isFloat32 = compression === 'fl32' || compression === 'FL32';
  const isFloat64 = compression === 'fl64' || compression === 'FL64';
  const isPcmLe = compression === 'sowt';
  const isPcmBe = compression === 'NONE' || compression === 'twos';

  if (!isFloat32 && !isFloat64 && !isPcmLe && !isPcmBe) {
    throw new RangeError(`Compresión AIFF/AIFC no soportada: "${compression}".`);
  }

  const effectiveBitDepth = isFloat32 ? 32 : (isFloat64 ? 64 : bitDepth);
  if (
    !isFloat32 &&
    !isFloat64 &&
    effectiveBitDepth !== 8 &&
    effectiveBitDepth !== 16 &&
    effectiveBitDepth !== 24 &&
    effectiveBitDepth !== 32
  ) {
    throw new RangeError(`bitDepth AIFF no soportado: ${bitDepth}. Use 8, 16, 24 o 32.`);
  }

  const { channelArrays, numChannels, frameCount } = normalizeChannels(channels);
  const bytesPerSample = effectiveBitDepth / 8;

  // 1. Chunk FVER (obligatorio en AIFC según especificación AIFF-C)
  const chunks = [];
  if (isAifc) {
    const fverPayload = new Uint8Array(4);
    new DataView(fverPayload.buffer).setUint32(0, 0xa2805140, false); // 2726318400
    chunks.push(buildIffChunk('FVER', fverPayload));
  }

  // 2. Chunk COMM
  const sr80 = encodeIeee80BitFloat(sampleRate);
  let commPayload;
  if (!isAifc) {
    commPayload = new Uint8Array(18);
    const commView = new DataView(commPayload.buffer);
    commView.setInt16(0, numChannels, false);
    commView.setUint32(2, frameCount >>> 0, false);
    commView.setInt16(6, effectiveBitDepth, false);
    commPayload.set(sr80, 8);
  } else {
    const compNames = {
      NONE: 'not compressed',
      twos: 'twos complement',
      sowt: 'little-endian PCM',
      fl32: '32-bit floating point',
      FL32: '32-bit floating point',
      fl64: '64-bit floating point',
      FL64: '64-bit floating point'
    };
    const compName = compNames[compression] || compression;
    const pstrLen = 1 + compName.length + ((1 + compName.length) & 1);
    commPayload = new Uint8Array(22 + pstrLen);
    const commView = new DataView(commPayload.buffer);
    commView.setInt16(0, numChannels, false);
    commView.setUint32(2, frameCount >>> 0, false);
    commView.setInt16(6, effectiveBitDepth, false);
    commPayload.set(sr80, 8);
    writeAscii(commPayload, 18, compression);
    commPayload[22] = compName.length;
    writeAscii(commPayload, 23, compName);
  }
  chunks.push(buildIffChunk('COMM', commPayload));

  if (options.extraChunk) {
    const annoText = 'SISTEMA_COGNITIVO_VOZ_AIFF_QA';
    const annoPayload = new Uint8Array(annoText.length);
    writeAscii(annoPayload, 0, annoText);
    chunks.push(buildIffChunk('ANNO', annoPayload));
  }

  // 3. Chunk SSND
  const ssndOffset = Math.max(0, options.ssndOffset | 0);
  const ssndBlockSize = Math.max(0, options.ssndBlockSize | 0);
  const audioBytes = frameCount * numChannels * bytesPerSample;
  const ssndPayload = new Uint8Array(8 + ssndOffset + audioBytes);
  const ssndView = new DataView(ssndPayload.buffer);
  ssndView.setUint32(0, ssndOffset >>> 0, false);
  ssndView.setUint32(4, ssndBlockSize >>> 0, false);

  let pos = 8 + ssndOffset;
  if (isFloat32) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        ssndView.setFloat32(pos, channelArrays[ch][i], false);
        pos += 4;
      }
    }
  } else if (isFloat64) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        ssndView.setFloat64(pos, channelArrays[ch][i], false);
        pos += 8;
      }
    }
  } else if (effectiveBitDepth === 8) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        ssndView.setInt8(pos++, quantizeSignedInt(channelArrays[ch][i], 8));
      }
    }
  } else if (effectiveBitDepth === 16) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        ssndView.setInt16(pos, quantizeSignedInt(channelArrays[ch][i], 16), isPcmLe);
        pos += 2;
      }
    }
  } else if (effectiveBitDepth === 24) {
    if (isPcmLe) {
      for (let i = 0; i < frameCount; i++) {
        for (let ch = 0; ch < numChannels; ch++) {
          const q = quantizeSignedInt(channelArrays[ch][i], 24);
          const u = q < 0 ? q + 0x1000000 : q;
          ssndPayload[pos++] = u & 0xff;
          ssndPayload[pos++] = (u >>> 8) & 0xff;
          ssndPayload[pos++] = (u >>> 16) & 0xff;
        }
      }
    } else {
      for (let i = 0; i < frameCount; i++) {
        for (let ch = 0; ch < numChannels; ch++) {
          const q = quantizeSignedInt(channelArrays[ch][i], 24);
          const u = q < 0 ? q + 0x1000000 : q;
          ssndPayload[pos++] = (u >>> 16) & 0xff;
          ssndPayload[pos++] = (u >>> 8) & 0xff;
          ssndPayload[pos++] = u & 0xff;
        }
      }
    }
  } else if (effectiveBitDepth === 32) {
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        ssndView.setInt32(pos, quantizeSignedInt(channelArrays[ch][i], 32), isPcmLe);
        pos += 4;
      }
    }
  }

  chunks.push(buildIffChunk('SSND', ssndPayload));

  const body = concatBytes(chunks);
  const form = new Uint8Array(12 + body.length);
  const formView = new DataView(form.buffer);
  writeAscii(form, 0, 'FORM');
  formView.setUint32(4, 4 + body.length, false);
  writeAscii(form, 8, isAifc ? 'AIFC' : 'AIFF');
  form.set(body, 12);
  return form;
}

// ---------------------------------------------------------------------------
// 4. CODIFICADOR FLAC RFC 9639 EN JAVASCRIPT PURO
// ---------------------------------------------------------------------------

class FlacBitWriter {
  constructor(initialCapacity = 4096) {
    this.buf = new Uint8Array(initialCapacity);
    this.bytePos = 0;
    this.bitPos = 0; // número de bits acumulados en currentByte (0..7)
    this.currentByte = 0;
  }

  ensureCapacity(extraBytes) {
    const needed = this.bytePos + extraBytes + 4;
    if (needed <= this.buf.length) return;
    let nextLen = this.buf.length * 2;
    while (nextLen < needed) nextLen *= 2;
    const next = new Uint8Array(nextLen);
    next.set(this.buf.subarray(0, this.bytePos));
    this.buf = next;
  }

  writeByteAligned(byte) {
    if (this.bitPos !== 0) {
      this.writeBitsUnsigned(byte & 0xff, 8);
      return;
    }
    this.ensureCapacity(1);
    this.buf[this.bytePos++] = byte & 0xff;
  }

  writeUint16BEAligned(val) {
    this.writeByteAligned((val >>> 8) & 0xff);
    this.writeByteAligned(val & 0xff);
  }

  writeBitsUnsigned(value, n) {
    if (n <= 0) return;
    let remaining = n;
    let val = value;
    while (remaining > 0) {
      const space = 8 - this.bitPos;
      const take = remaining < space ? remaining : space;
      const shiftRight = remaining - take;
      let chunk;
      if (shiftRight === 0) {
        chunk = val;
        val = 0;
      } else {
        const div = Math.pow(2, shiftRight);
        chunk = Math.floor(val / div);
        val -= chunk * div;
      }
      this.currentByte = (this.currentByte << take) | (chunk & ((1 << take) - 1));
      this.bitPos += take;
      if (this.bitPos === 8) {
        this.ensureCapacity(1);
        this.buf[this.bytePos++] = this.currentByte & 0xff;
        this.currentByte = 0;
        this.bitPos = 0;
      }
      remaining -= take;
    }
  }

  writeBitsSigned(value, n) {
    if (n <= 0) return;
    const mod = Math.pow(2, n);
    const unsigned = value < 0 ? value + mod : value;
    this.writeBitsUnsigned(unsigned, n);
  }

  writeUnary(quotient) {
    let zeros = quotient;
    while (zeros > 0) {
      const space = 8 - this.bitPos;
      if (zeros >= space) {
        this.currentByte <<= space;
        this.ensureCapacity(1);
        this.buf[this.bytePos++] = this.currentByte & 0xff;
        this.currentByte = 0;
        this.bitPos = 0;
        zeros -= space;
      } else {
        this.currentByte <<= zeros;
        this.bitPos += zeros;
        zeros = 0;
      }
    }
    this.writeBitsUnsigned(1, 1);
  }

  writeUtf8Uint(value) {
    if (value <= 0x7f) {
      this.writeByteAligned(value);
      return;
    }
    let byteCount;
    if (value <= 0x7ff) byteCount = 2;
    else if (value <= 0xffff) byteCount = 3;
    else if (value <= 0x1fffff) byteCount = 4;
    else if (value <= 0x3ffffff) byteCount = 5;
    else if (value <= 0x7fffffff) byteCount = 6;
    else byteCount = 7;

    const out = new Uint8Array(byteCount);
    let rem = value;
    for (let i = byteCount - 1; i >= 1; i--) {
      out[i] = 0x80 | (rem % 64);
      rem = Math.floor(rem / 64);
    }
    const leadMask = (0xff << (8 - byteCount)) & 0xff;
    out[0] = leadMask | rem;
    for (let i = 0; i < byteCount; i++) {
      this.writeByteAligned(out[i]);
    }
  }

  alignToByte() {
    if (this.bitPos !== 0) {
      this.currentByte <<= (8 - this.bitPos);
      this.ensureCapacity(1);
      this.buf[this.bytePos++] = this.currentByte & 0xff;
      this.currentByte = 0;
      this.bitPos = 0;
    }
  }

  toUint8Array() {
    this.alignToByte();
    return this.buf.slice(0, this.bytePos);
  }
}

function getFlacBlockSizeCode(blockSize) {
  switch (blockSize) {
    case 192: return { code: 1, extraBytes: 0 };
    case 576: return { code: 2, extraBytes: 0 };
    case 1152: return { code: 3, extraBytes: 0 };
    case 2304: return { code: 4, extraBytes: 0 };
    case 4608: return { code: 5, extraBytes: 0 };
    case 256: return { code: 8, extraBytes: 0 };
    case 512: return { code: 9, extraBytes: 0 };
    case 1024: return { code: 10, extraBytes: 0 };
    case 2048: return { code: 11, extraBytes: 0 };
    case 4096: return { code: 12, extraBytes: 0 };
    case 8192: return { code: 13, extraBytes: 0 };
    case 16384: return { code: 14, extraBytes: 0 };
    case 32768: return { code: 15, extraBytes: 0 };
    default:
      if (blockSize >= 1 && blockSize <= 256) {
        return { code: 6, extraBytes: 1 };
      }
      return { code: 7, extraBytes: 2 };
  }
}

function getFlacSampleRateCode(sampleRate) {
  switch (sampleRate) {
    case 88200: return { code: 1, extraBytes: 0 };
    case 176400: return { code: 2, extraBytes: 0 };
    case 192000: return { code: 3, extraBytes: 0 };
    case 8000: return { code: 4, extraBytes: 0 };
    case 16000: return { code: 5, extraBytes: 0 };
    case 22050: return { code: 6, extraBytes: 0 };
    case 24000: return { code: 7, extraBytes: 0 };
    case 32000: return { code: 8, extraBytes: 0 };
    case 44100: return { code: 9, extraBytes: 0 };
    case 48000: return { code: 10, extraBytes: 0 };
    case 96000: return { code: 11, extraBytes: 0 };
    default:
      if (sampleRate % 1000 === 0 && sampleRate / 1000 <= 255) {
        return { code: 12, extraBytes: 1 };
      }
      if (sampleRate <= 65535) {
        return { code: 13, extraBytes: 2 };
      }
      if (sampleRate % 10 === 0 && sampleRate / 10 <= 65535) {
        return { code: 14, extraBytes: 2 };
      }
      return { code: 0, extraBytes: 0 };
  }
}

function getFlacSampleSizeCode(bitDepth) {
  switch (bitDepth) {
    case 8: return 1;
    case 12: return 2;
    case 16: return 4;
    case 20: return 5;
    case 24: return 6;
    case 32: return 7;
    default: return 0;
  }
}

function computeFlacFixedResiduals(samples, order) {
  const n = samples.length;
  const count = n - order;
  const residuals = new Float64Array(count);
  if (order === 0) {
    for (let i = 0; i < count; i++) residuals[i] = samples[i];
  } else if (order === 1) {
    for (let i = 1; i < n; i++) residuals[i - 1] = samples[i] - samples[i - 1];
  } else if (order === 2) {
    for (let i = 2; i < n; i++) residuals[i - 2] = samples[i] - 2 * samples[i - 1] + samples[i - 2];
  } else if (order === 3) {
    for (let i = 3; i < n; i++) {
      residuals[i - 3] = samples[i] - 3 * samples[i - 1] + 3 * samples[i - 2] - samples[i - 3];
    }
  } else if (order === 4) {
    for (let i = 4; i < n; i++) {
      residuals[i - 4] = samples[i] - 4 * samples[i - 1] + 6 * samples[i - 2] - 4 * samples[i - 3] + samples[i - 4];
    }
  }
  return residuals;
}

function encodeFlacRiceResiduals(writer, residuals) {
  const count = residuals.length;
  let sumFolded = 0;
  let maxFolded = 0;
  const folded = new Float64Array(count);

  for (let i = 0; i < count; i++) {
    const r = residuals[i];
    const u = r >= 0 ? r * 2 : (-r * 2 - 1);
    folded[i] = u;
    sumFolded += u;
    if (u > maxFolded) maxFolded = u;
  }

  const meanFolded = count > 0 ? sumFolded / count : 0;
  let riceParam = meanFolded >= 1 ? Math.floor(Math.log2(meanFolded)) : 0;

  // Asegurar que el cociente unario máximo sea acotado (<= 256)
  while (riceParam < 30 && Math.floor(maxFolded / Math.pow(2, riceParam)) > 256) {
    riceParam++;
  }

  const useRice2 = riceParam > 14;
  const codingMethod = useRice2 ? 1 : 0;
  const paramBits = useRice2 ? 5 : 4;
  const maxParam = useRice2 ? 30 : 14;
  if (riceParam > maxParam) riceParam = maxParam;

  // 2 bits codingMethod + 4 bits partitionOrder (0 -> 1 partición)
  writer.writeBitsUnsigned(codingMethod, 2);
  writer.writeBitsUnsigned(0, 4);

  // Si incluso con riceParam = 30 el cociente superara 512, usar escape raw bits
  const riceScale = Math.pow(2, riceParam);
  if (Math.floor(maxFolded / riceScale) > 512) {
    const escapeCode = useRice2 ? 31 : 15;
    let maxAbs = 0;
    for (let i = 0; i < count; i++) {
      const a = Math.abs(residuals[i]);
      if (a > maxAbs) maxAbs = a;
    }
    const rawBits = maxAbs === 0 ? 0 : Math.min(31, Math.floor(Math.log2(maxAbs)) + 2);
    writer.writeBitsUnsigned(escapeCode, paramBits);
    writer.writeBitsUnsigned(rawBits, 5);
    if (rawBits > 0) {
      for (let i = 0; i < count; i++) {
        writer.writeBitsSigned(residuals[i], rawBits);
      }
    }
    return;
  }

  writer.writeBitsUnsigned(riceParam, paramBits);
  for (let i = 0; i < count; i++) {
    const u = folded[i];
    const q = Math.floor(u / riceScale);
    const rem = u - q * riceScale;
    writer.writeUnary(q);
    if (riceParam > 0) {
      writer.writeBitsUnsigned(rem, riceParam);
    }
  }
}

function encodeFlacSubframe(writer, samples, subBps, subframeType, fixedOrder) {
  const n = samples.length;
  let allEqual = true;
  const firstVal = samples[0];
  for (let i = 1; i < n; i++) {
    if (samples[i] !== firstVal) {
      allEqual = false;
      break;
    }
  }

  let effectiveType = subframeType;
  if (effectiveType === 'constant' && !allEqual) {
    // Una señal no constante no puede representarse sin pérdida con SUBFRAME_CONSTANT
    effectiveType = 'verbatim';
  }

  // Bit de relleno obligatorio = 0
  writer.writeBitsUnsigned(0, 1);

  if (effectiveType === 'constant') {
    // typeCode = 0 (SUBFRAME_CONSTANT), hasWastedBits = 0
    writer.writeBitsUnsigned(0, 6);
    writer.writeBitsUnsigned(0, 1);
    writer.writeBitsSigned(firstVal, subBps);
    return;
  }

  if (effectiveType === 'verbatim') {
    // typeCode = 1 (SUBFRAME_VERBATIM), hasWastedBits = 0
    writer.writeBitsUnsigned(1, 6);
    writer.writeBitsUnsigned(0, 1);
    for (let i = 0; i < n; i++) {
      writer.writeBitsSigned(samples[i], subBps);
    }
    return;
  }

  // SUBFRAME_FIXED (orden 0..4)
  let order;
  if (Number.isInteger(fixedOrder) && fixedOrder >= 0 && fixedOrder <= 4) {
    order = Math.min(fixedOrder, n);
  } else {
    // Selección determinista del mejor orden FIXED (0..min(4, n)) por menor suma |residual|
    const maxOrder = Math.min(4, n);
    let bestOrder = 0;
    let bestCost = Infinity;
    for (let cand = 0; cand <= maxOrder; cand++) {
      const res = computeFlacFixedResiduals(samples, cand);
      let cost = cand * subBps;
      for (let i = 0; i < res.length; i++) {
        cost += Math.abs(res[i]);
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestOrder = cand;
      }
    }
    order = bestOrder;
  }

  const typeCode = 8 + order;
  writer.writeBitsUnsigned(typeCode, 6);
  writer.writeBitsUnsigned(0, 1); // hasWastedBits = 0

  for (let i = 0; i < order; i++) {
    writer.writeBitsSigned(samples[i], subBps);
  }

  const residuals = computeFlacFixedResiduals(samples, order);
  encodeFlacRiceResiduals(writer, residuals);
}

function encodeFlacFrame({
  intChannels,
  startSample,
  blockSize,
  frameIndex,
  sampleRate,
  bitDepth,
  stereoMode,
  subframeType,
  fixedOrder
}) {
  const numChannels = intChannels.length;
  const writer = new FlacBitWriter(blockSize * numChannels * 4 + 64);

  // Sync code 0xFFF8 (fixed-blocksize strategy = 0)
  writer.writeByteAligned(0xff);
  writer.writeByteAligned(0xf8);

  const bsInfo = getFlacBlockSizeCode(blockSize);
  const srInfo = getFlacSampleRateCode(sampleRate);
  writer.writeByteAligned((bsInfo.code << 4) | srInfo.code);

  let channelAssignment = numChannels - 1;
  if (numChannels === 2) {
    if (stereoMode === 'mid-side') channelAssignment = 10;
    else if (stereoMode === 'left-side') channelAssignment = 8;
    else if (stereoMode === 'right-side') channelAssignment = 9;
    else channelAssignment = 1; // independent
  }

  const sampleSizeCode = getFlacSampleSizeCode(bitDepth);
  writer.writeByteAligned((channelAssignment << 4) | (sampleSizeCode << 1));

  // Número de trama UTF-8 (estrategia de tamaño de bloque fijo)
  writer.writeUtf8Uint(frameIndex);

  if (bsInfo.code === 6) {
    writer.writeByteAligned(blockSize - 1);
  } else if (bsInfo.code === 7) {
    writer.writeUint16BEAligned(blockSize - 1);
  }

  if (srInfo.code === 12) {
    writer.writeByteAligned(sampleRate / 1000);
  } else if (srInfo.code === 13) {
    writer.writeUint16BEAligned(sampleRate);
  } else if (srInfo.code === 14) {
    writer.writeUint16BEAligned(sampleRate / 10);
  }

  // CRC-8 de cabecera de trama
  const crc8 = computeFlacCrc8(writer.buf, 0, writer.bytePos);
  writer.writeByteAligned(crc8);

  // Preparar bloques por canal y decorrelación estéreo RFC 9639
  const subBlocks = new Array(numChannels);
  const subBitDepths = new Array(numChannels).fill(bitDepth);

  if (numChannels === 2 && channelAssignment >= 8 && channelAssignment <= 10) {
    const left = intChannels[0].subarray(startSample, startSample + blockSize);
    const right = intChannels[1].subarray(startSample, startSample + blockSize);
    const ch0 = new Float64Array(blockSize);
    const ch1 = new Float64Array(blockSize);

    if (channelAssignment === 8) {
      // LEFT_SIDE: ch0 = left, ch1 = left - right
      for (let i = 0; i < blockSize; i++) {
        ch0[i] = left[i];
        ch1[i] = left[i] - right[i];
      }
      subBitDepths[1] = bitDepth + 1;
    } else if (channelAssignment === 9) {
      // RIGHT_SIDE: ch0 = left - right, ch1 = right
      for (let i = 0; i < blockSize; i++) {
        ch0[i] = left[i] - right[i];
        ch1[i] = right[i];
      }
      subBitDepths[0] = bitDepth + 1;
    } else {
      // MID_SIDE: ch0 = floor((left + right) / 2), ch1 = left - right
      for (let i = 0; i < blockSize; i++) {
        ch0[i] = Math.floor((left[i] + right[i]) / 2);
        ch1[i] = left[i] - right[i];
      }
      subBitDepths[1] = bitDepth + 1;
    }
    subBlocks[0] = ch0;
    subBlocks[1] = ch1;
  } else {
    for (let ch = 0; ch < numChannels; ch++) {
      subBlocks[ch] = intChannels[ch].subarray(startSample, startSample + blockSize);
    }
  }

  for (let ch = 0; ch < numChannels; ch++) {
    encodeFlacSubframe(writer, subBlocks[ch], subBitDepths[ch], subframeType, fixedOrder);
  }

  // Alinear a byte y anexar CRC-16 big-endian del pie de trama
  writer.alignToByte();
  const crc16 = computeFlacCrc16(writer.buf, 0, writer.bytePos);
  writer.writeUint16BEAligned(crc16);

  return writer.toUint8Array();
}

function computeFlacStreamMd5(intChannels, frameCount, bitDepth) {
  const numChannels = intChannels.length;
  const bytesPerSample = Math.ceil(bitDepth / 8);
  const raw = new Uint8Array(frameCount * numChannels * bytesPerSample);
  const mod = Math.pow(2, bytesPerSample * 8);

  let pos = 0;
  for (let i = 0; i < frameCount; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const val = intChannels[ch][i];
      let u = val < 0 ? val + mod : val;
      for (let b = 0; b < bytesPerSample; b++) {
        raw[pos++] = u & 0xff;
        u = Math.floor(u / 256);
      }
    }
  }
  return computeMd5(raw);
}

/**
 * Codifica audio en un stream FLAC RFC 9639 real y 100 % decodificable por `decodeFlac`.
 * @param {Float32Array|Float64Array|number[]|Array<Float32Array|Float64Array|number[]>} channels
 * @param {number} sampleRate
 * @param {number} [bitDepth=16] Profundidad de bits entera (4..32; típicamente 8, 16, 24 o 32).
 * @param {object} [options={}]
 * @param {'verbatim'|'constant'|'fixed'} [options.subframeType='fixed'] Tipo de subtrama.
 * @param {'independent'|'mid-side'|'left-side'|'right-side'} [options.stereoMode='independent']
 * @param {'independent'|'mid-side'|'left-side'|'right-side'} [options.channelAssignment] Alias de stereoMode.
 * @param {number} [options.fixedOrder] Orden FIXED explícito (0..4) cuando `subframeType === 'fixed'`.
 * @param {number} [options.blockSize=1152] Tamaño de bloque de trama (16..65535).
 * @returns {Uint8Array}
 */
export function encodeFlac(channels, sampleRate, bitDepth = 16, options = {}) {
  const sr = Math.round(sampleRate);
  if (!Number.isFinite(sr) || sr < 1 || sr > 655350) {
    throw new RangeError(`sampleRate FLAC inválido: ${sampleRate}.`);
  }
  if (!Number.isInteger(bitDepth) || bitDepth < 4 || bitDepth > 32) {
    throw new RangeError(`bitDepth FLAC inválido: ${bitDepth} (rango RFC 9639: 4..32).`);
  }

  const { channelArrays, numChannels, frameCount } = normalizeChannels(channels);
  if (numChannels < 1 || numChannels > 8) {
    throw new RangeError(`FLAC soporta entre 1 y 8 canales (recibidos ${numChannels}).`);
  }
  if (frameCount < 1) {
    throw new RangeError('Se requiere al menos 1 muestra para codificar FLAC.');
  }

  const subframeType = options.subframeType || 'fixed';
  if (subframeType !== 'verbatim' && subframeType !== 'constant' && subframeType !== 'fixed') {
    throw new RangeError(`subframeType FLAC no soportado: "${subframeType}".`);
  }

  const stereoMode = options.stereoMode || options.channelAssignment || 'independent';
  const requestedBlockSize = Number.isInteger(options.blockSize) ? options.blockSize : 1152;
  const nominalBlockSize = Math.max(16, Math.min(65535, requestedBlockSize));

  // Cuantizar muestras a enteros con signo de `bitDepth` bits (almacenados en Float64Array para exactitud hasta 53 bits)
  const intChannels = Array.from({ length: numChannels }, (_, ch) => {
    const src = channelArrays[ch];
    const dst = new Float64Array(frameCount);
    for (let i = 0; i < frameCount; i++) {
      dst[i] = quantizeSignedInt(src[i], bitDepth);
    }
    return dst;
  });

  // MD5 RFC 9639 de las muestras PCM sin comprimir
  const md5 = computeFlacStreamMd5(intChannels, frameCount, bitDepth);

  // Codificar todas las tramas
  const frames = [];
  let minBlockSize = Infinity;
  let maxBlockSize = 0;
  let minFrameSize = Infinity;
  let maxFrameSize = 0;

  let startSample = 0;
  let frameIndex = 0;
  while (startSample < frameCount) {
    const bs = Math.min(nominalBlockSize, frameCount - startSample);
    const frameBytes = encodeFlacFrame({
      intChannels,
      startSample,
      blockSize: bs,
      frameIndex,
      sampleRate: sr,
      bitDepth,
      stereoMode,
      subframeType,
      fixedOrder: options.fixedOrder
    });
    frames.push(frameBytes);
    if (bs < minBlockSize) minBlockSize = bs;
    if (bs > maxBlockSize) maxBlockSize = bs;
    if (frameBytes.length < minFrameSize) minFrameSize = frameBytes.length;
    if (frameBytes.length > maxFrameSize) maxFrameSize = frameBytes.length;

    startSample += bs;
    frameIndex++;
  }

  // RFC 9639: minBlockSize y maxBlockSize en STREAMINFO >= 16 si existe al menos un bloque >= 16
  const streamMinBs = Math.min(65535, Math.max(16, minBlockSize));
  const streamMaxBs = Math.min(65535, Math.max(16, maxBlockSize));
  const streamMinFs = Math.min(0xffffff, minFrameSize);
  const streamMaxFs = Math.min(0xffffff, maxFrameSize);

  // Cabecera 'fLaC' (4 bytes) + cabecera de bloque STREAMINFO (4 bytes) + payload STREAMINFO (34 bytes) = 42 bytes
  const header = new Uint8Array(42);
  writeAscii(header, 0, 'fLaC');
  header[4] = 0x80; // isLast = 1, blockType = 0 (STREAMINFO)
  header[5] = 0x00;
  header[6] = 0x00;
  header[7] = 34; // longitud exacta de STREAMINFO

  const p = 8;
  header[p + 0] = (streamMinBs >>> 8) & 0xff;
  header[p + 1] = streamMinBs & 0xff;
  header[p + 2] = (streamMaxBs >>> 8) & 0xff;
  header[p + 3] = streamMaxBs & 0xff;
  header[p + 4] = (streamMinFs >>> 16) & 0xff;
  header[p + 5] = (streamMinFs >>> 8) & 0xff;
  header[p + 6] = streamMinFs & 0xff;
  header[p + 7] = (streamMaxFs >>> 16) & 0xff;
  header[p + 8] = (streamMaxFs >>> 8) & 0xff;
  header[p + 9] = streamMaxFs & 0xff;

  header[p + 10] = (sr >>> 12) & 0xff;
  header[p + 11] = (sr >>> 4) & 0xff;
  header[p + 12] = ((sr & 0x0f) << 4) | (((numChannels - 1) & 0x07) << 1) | (((bitDepth - 1) >>> 4) & 0x01);

  const totalHi = Math.floor(frameCount / 0x100000000) & 0x0f;
  const totalLo = frameCount >>> 0;
  header[p + 13] = (((bitDepth - 1) & 0x0f) << 4) | totalHi;
  header[p + 14] = (totalLo >>> 24) & 0xff;
  header[p + 15] = (totalLo >>> 16) & 0xff;
  header[p + 16] = (totalLo >>> 8) & 0xff;
  header[p + 17] = totalLo & 0xff;

  header.set(md5, p + 18);

  return concatBytes([header, ...frames]);
}

// ---------------------------------------------------------------------------
// 5. CONSTRUCTORES DE CABECERAS BINARIAS VÁLIDAS (MAGIC BYTES Y EXTENSIONES)
// ---------------------------------------------------------------------------

/**
 * Genera un fixture binario MP3 válido con etiqueta ID3v2.3 seguida de dos tramas
 * MPEG-1 Layer III con código de sincronización `0xFFFB`.
 * @param {number} [sampleRate=44100] 44100, 48000 o 32000 Hz (MPEG-1).
 * @param {number} [channels=1] 1 (mono) o 2 (estéreo).
 * @returns {Uint8Array}
 */
export function makeMp3HeaderFixture(sampleRate = 44100, channels = 1) {
  const srMap = { 44100: 0, 48000: 1, 32000: 2 };
  const srIdx = srMap[sampleRate] !== undefined ? srMap[sampleRate] : 0;
  const resolvedSr = srIdx === 0 ? 44100 : (srIdx === 1 ? 48000 : 32000);

  // Etiqueta ID3v2.3 de 10 bytes + 16 bytes de payload (tamaño synchsafe = 16)
  const id3PayloadSize = 16;
  const id3 = new Uint8Array(10 + id3PayloadSize);
  writeAscii(id3, 0, 'ID3');
  id3[3] = 0x03; // v2.3
  id3[4] = 0x00;
  id3[5] = 0x00;
  id3[6] = (id3PayloadSize >>> 21) & 0x7f;
  id3[7] = (id3PayloadSize >>> 14) & 0x7f;
  id3[8] = (id3PayloadSize >>> 7) & 0x7f;
  id3[9] = id3PayloadSize & 0x7f;
  writeAscii(id3, 10, 'TIT2');
  id3[17] = 5; // tamaño de sub-trama TIT2
  id3[20] = 0x00; // ISO-8859-1
  writeAscii(id3, 21, 'TEST');

  // Trama MPEG-1 Layer III, sin CRC (0xFFFB), 128 kbps (bitrateIdx = 9), sin padding
  const bitrateIdx = 9;
  const bitrateKbps = 128;
  const channelMode = channels === 1 ? 3 : 0; // 3 = mono, 0 = stereo
  const frameSize = Math.floor((144000 * bitrateKbps) / resolvedSr);

  const makeFrame = () => {
    const frame = new Uint8Array(frameSize);
    frame[0] = 0xff;
    frame[1] = 0xfb; // Sync (11b) + MPEG-1 (11b) + Layer III (01b) + no CRC (1b)
    frame[2] = (bitrateIdx << 4) | (srIdx << 2);
    frame[3] = (channelMode << 6) | 0x00;
    return frame;
  };

  return concatBytes([id3, makeFrame(), makeFrame()]);
}

/**
 * Genera un fixture binario M4A/AAC válido con caja `ftyp` (`M4A `) y una caja
 * `moov`/`mp4a` ISO BMFF con metadatos de frecuencia de muestreo y canales.
 * @param {number} [sampleRate=44100]
 * @param {number} [channels=2]
 * @returns {Uint8Array}
 */
export function makeM4aHeaderFixture(sampleRate = 44100, channels = 2) {
  // Caja ftyp (28 bytes)
  const ftyp = new Uint8Array(28);
  const ftypView = new DataView(ftyp.buffer);
  ftypView.setUint32(0, 28, false);
  writeAscii(ftyp, 4, 'ftyp');
  writeAscii(ftyp, 8, 'M4A ');
  ftypView.setUint32(12, 0, false);
  writeAscii(ftyp, 16, 'M4A ');
  writeAscii(ftyp, 20, 'mp42');
  writeAscii(ftyp, 24, 'isom');

  // Caja AudioSampleEntry 'mp4a' (36 bytes) conforme a ISO/IEC 14496-12
  const mp4a = new Uint8Array(36);
  const mp4aView = new DataView(mp4a.buffer);
  mp4aView.setUint32(0, 36, false);
  writeAscii(mp4a, 4, 'mp4a');
  mp4aView.setUint16(14, 1, false); // data_reference_index
  mp4aView.setUint16(24, channels, false); // channelcount (mp4aIdx + 20)
  mp4aView.setUint16(26, 16, false); // samplesize (mp4aIdx + 22)
  mp4aView.setUint16(32, Math.round(sampleRate) & 0xffff, false); // samplerate 16.16 hi (mp4aIdx + 28)

  // Envolver en caja moov mínima
  const moov = new Uint8Array(8 + mp4a.length);
  const moovView = new DataView(moov.buffer);
  moovView.setUint32(0, moov.length, false);
  writeAscii(moov, 4, 'moov');
  moov.set(mp4a, 8);

  return concatBytes([ftyp, moov]);
}

function buildOggPage(payload, { bos = true, serial = 1, pageSeq = 0, granulePos = 0 } = {}) {
  const numSegments = Math.max(1, Math.ceil(payload.length / 255));
  const page = new Uint8Array(27 + numSegments + payload.length);
  const view = new DataView(page.buffer);

  writeAscii(page, 0, 'OggS');
  page[4] = 0; // capture_pattern version
  page[5] = bos ? 0x02 : 0x00; // BOS flag
  view.setUint32(6, granulePos >>> 0, true);
  view.setUint32(10, Math.floor(granulePos / 0x100000000) >>> 0, true);
  view.setUint32(14, serial >>> 0, true);
  view.setUint32(18, pageSeq >>> 0, true);
  view.setUint32(22, 0, true); // CRC placeholder
  page[26] = numSegments;

  let rem = payload.length;
  for (let s = 0; s < numSegments; s++) {
    const segLen = Math.min(255, rem);
    page[27 + s] = segLen;
    rem -= segLen;
  }

  page.set(payload, 27 + numSegments);

  const crc = computeOggCrc32(page);
  view.setUint32(22, crc, true);
  return page;
}

/**
 * Genera una página Ogg BOS válida con cabecera de identificación Vorbis (`\x01vorbis`).
 * @param {number} [sampleRate=48000]
 * @param {number} [channels=1]
 * @returns {Uint8Array}
 */
export function makeOggVorbisHeaderFixture(sampleRate = 48000, channels = 1) {
  const idHeader = new Uint8Array(30);
  const view = new DataView(idHeader.buffer);
  idHeader[0] = 0x01;
  writeAscii(idHeader, 1, 'vorbis');
  view.setUint32(7, 0, true); // vorbis_version = 0
  idHeader[11] = channels & 0xff;
  view.setUint32(12, Math.round(sampleRate) >>> 0, true);
  view.setInt32(16, 0, true); // bitrate_maximum
  view.setInt32(20, 128000, true); // bitrate_nominal
  view.setInt32(24, 0, true); // bitrate_minimum
  idHeader[28] = 0xb8; // blocksize_0 = 256 (8), blocksize_1 = 2048 (11)
  idHeader[29] = 0x01; // framing_flag

  return buildOggPage(idHeader, { bos: true, serial: 0x01020304, pageSeq: 0 });
}

/**
 * Genera una página Ogg BOS válida con cabecera de identificación Opus (`OpusHead`, RFC 7845).
 * @param {number} [sampleRate=48000]
 * @param {number} [channels=2]
 * @returns {Uint8Array}
 */
export function makeOggOpusHeaderFixture(sampleRate = 48000, channels = 2) {
  const opusHead = new Uint8Array(19);
  const view = new DataView(opusHead.buffer);
  writeAscii(opusHead, 0, 'OpusHead');
  opusHead[8] = 1; // version = 1
  opusHead[9] = channels & 0xff;
  view.setUint16(10, 312, true); // pre-skip estándar
  view.setUint32(12, Math.round(sampleRate) >>> 0, true); // input sample rate
  view.setInt16(16, 0, true); // output gain
  opusHead[18] = 0; // channel mapping family = 0

  return buildOggPage(opusHead, { bos: true, serial: 0x05060708, pageSeq: 0 });
}

function encodeEbmlVintSize(value) {
  if (value < 0x7f) {
    return new Uint8Array([0x80 | value]);
  }
  if (value < 0x3fff) {
    return new Uint8Array([0x40 | (value >>> 8), value & 0xff]);
  }
  return new Uint8Array([0x20 | (value >>> 16), (value >>> 8) & 0xff, value & 0xff]);
}

function buildEbmlElement(idBytes, payload) {
  const sizeBytes = encodeEbmlVintSize(payload.length);
  return concatBytes([new Uint8Array(idBytes), sizeBytes, payload]);
}

/**
 * Genera una cabecera WebM/EBML válida (`1A 45 DF A3` + DocType `webm` + Track `A_OPUS`
 * con elementos Audio `SamplingFrequency` 0xB5 y `Channels` 0x9F).
 * @param {number} [sampleRate=48000]
 * @param {number} [channels=2]
 * @returns {Uint8Array}
 */
export function makeWebmOpusHeaderFixture(sampleRate = 48000, channels = 2) {
  const docTypePayload = new Uint8Array([0x77, 0x65, 0x62, 0x6d]); // 'webm'
  const ebmlBody = concatBytes([
    buildEbmlElement([0x42, 0x86], new Uint8Array([0x01])), // EBMLVersion = 1
    buildEbmlElement([0x42, 0xf7], new Uint8Array([0x01])), // EBMLReadVersion = 1
    buildEbmlElement([0x42, 0xf2], new Uint8Array([0x04])), // EBMLMaxIDLength = 4
    buildEbmlElement([0x42, 0xf3], new Uint8Array([0x08])), // EBMLMaxSizeLength = 8
    buildEbmlElement([0x42, 0x82], docTypePayload),         // DocType = 'webm'
    buildEbmlElement([0x42, 0x87], new Uint8Array([0x04])), // DocTypeVersion = 4
    buildEbmlElement([0x42, 0x85], new Uint8Array([0x02]))  // DocTypeReadVersion = 2
  ]);
  // Tamaño EBML en VINT de 2 bytes (evita colisión con byte 0x9F cuando ebmlBody.length === 31)
  const ebmlHeader = concatBytes([
    new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x40 | (ebmlBody.length >>> 8), ebmlBody.length & 0xff]),
    ebmlBody
  ]);

  const srBytes = new Uint8Array(4);
  new DataView(srBytes.buffer).setFloat32(0, sampleRate, false);
  const audioElem = buildEbmlElement([0xe1], concatBytes([
    buildEbmlElement([0xb5], srBytes),
    buildEbmlElement([0x9f], new Uint8Array([channels & 0xff]))
  ]));

  const codecIdPayload = new Uint8Array(6);
  writeAscii(codecIdPayload, 0, 'A_OPUS');

  // CodecPrivate (0x63 0xA2): cabecera OpusHead de 19 bytes requerida por Matroska/WebM Opus
  const opusPrivate = new Uint8Array(19);
  const opusPrivateView = new DataView(opusPrivate.buffer);
  writeAscii(opusPrivate, 0, 'OpusHead');
  opusPrivate[8] = 1; // version
  opusPrivate[9] = channels & 0xff;
  opusPrivateView.setUint16(10, 312, true); // pre-skip
  opusPrivateView.setUint32(12, Math.round(sampleRate) >>> 0, true);
  opusPrivateView.setInt16(16, 0, true); // output gain
  opusPrivate[18] = 0; // channel mapping family

  const trackEntry = buildEbmlElement([0xae], concatBytes([
    buildEbmlElement([0xd7], new Uint8Array([0x01])), // TrackNumber = 1
    buildEbmlElement([0x73, 0xc5], new Uint8Array([0x01])), // TrackUID = 1
    buildEbmlElement([0x83], new Uint8Array([0x02])), // TrackType = 2 (audio)
    buildEbmlElement([0x86], codecIdPayload),         // CodecID = 'A_OPUS'
    audioElem,
    buildEbmlElement([0x63, 0xa2], opusPrivate)       // CodecPrivate = OpusHead
  ]));

  const tracks = buildEbmlElement([0x16, 0x54, 0xae, 0x6b], trackEntry);
  const segment = buildEbmlElement([0x18, 0x53, 0x80, 0x67], tracks);

  return concatBytes([ebmlHeader, segment]);
}

/**
 * Genera el conjunto determinista de fixtures corruptos/truncados/inválidos
 * para validación negativa de `inspectAudioContainer` y `decodeAudioBuffer`.
 * @returns {{
 *   empty: Uint8Array,
 *   truncatedWav: Uint8Array,
 *   garbageBytes: Uint8Array,
 *   plainTextAsWav: Uint8Array,
 *   invalidAiff: Uint8Array,
 *   truncatedFlac: Uint8Array
 * }}
 */
export function makeCorruptFixtures() {
  // 1. Archivo vacío (0 bytes)
  const empty = new Uint8Array(0);

  // 2. WAV con cabecera fmt válida pero chunk data truncado (declara 2048 bytes, solo tiene 16)
  const validWav = encodeWavPcm(new Float32Array(1024), 48000, 16);
  const truncatedWav = validWav.slice(0, 44 + 16);

  // 3. Bytes basura deterministas (Mulberry32, garantizando ausencia de firmas mágicas al inicio)
  const garbageBytes = new Uint8Array(256);
  let state = 0x51a7c0de;
  for (let i = 0; i < garbageBytes.length; i++) {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    garbageBytes[i] = ((t ^ (t >>> 14)) >>> 0) & 0xff;
  }
  // Evitar cualquier coincidencia accidental con firmas de contenedor o sync MPEG/ADTS
  garbageBytes[0] = 0x2b;
  garbageBytes[1] = 0x7e;
  garbageBytes[2] = 0x15;
  garbageBytes[3] = 0x16;

  // 4. Texto plano disfrazado de archivo .wav
  const text = 'Este archivo contiene texto plano UTF-8 y NO datos binarios RIFF/WAVE.\n';
  const plainTextAsWav = new Uint8Array(text.length);
  writeAscii(plainTextAsWav, 0, text);

  // 5. Cabecera FORM/AIFF con chunk COMM corrupto (tamaño 8 < 18 mínimos)
  const invalidAiff = new Uint8Array(28);
  const aiffView = new DataView(invalidAiff.buffer);
  writeAscii(invalidAiff, 0, 'FORM');
  aiffView.setUint32(4, 20, false);
  writeAscii(invalidAiff, 8, 'AIFF');
  writeAscii(invalidAiff, 12, 'COMM');
  aiffView.setUint32(16, 8, false); // tamaño inválido (< 18)

  // 6. Stream FLAC real con STREAMINFO intacto pero truncado en medio de las tramas de audio
  const testTone = new Float32Array(2048);
  for (let i = 0; i < testTone.length; i++) {
    testTone[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000);
  }
  const validFlac = encodeFlac(testTone, 48000, 16, { subframeType: 'fixed', blockSize: 1024 });
  const truncatedFlac = validFlac.slice(0, Math.min(validFlac.length - 10, 42 + 24));

  return {
    empty,
    truncatedWav,
    garbageBytes,
    plainTextAsWav,
    invalidAiff,
    truncatedFlac
  };
}

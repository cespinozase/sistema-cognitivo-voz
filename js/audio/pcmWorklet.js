/**
 * AudioWorkletProcessor para captura de PCM crudo intacto (canal 0).
 * Acumula bloques de tamaño fijo (por defecto 512 muestras) usando un pool
 * reciclable de Float32Array para minimizar presión de GC y los transfiere
 * al hilo principal vía Transferable ArrayBuffer.
 *
 * Plan Maestro v1.4 — Agente 2 (Audio).
 */

const DEFAULT_BLOCK_SIZE = 512;
const MAX_POOL_SIZE = 24;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    const requestedBlockSize = options?.processorOptions?.blockSize;
    this._blockSize =
      Number.isInteger(requestedBlockSize) && requestedBlockSize >= 128
        ? requestedBlockSize
        : DEFAULT_BLOCK_SIZE;

    this._maxPoolSize = MAX_POOL_SIZE;
    this._pool = [];
    this._activeBuffer = this._acquireBuffer();
    this._writeOffset = 0;
    this._blockStartSample = 0;
    this._capturing = options?.processorOptions?.autoStart === true;

    this.port.onmessage = (event) => {
      this._handleMessage(event.data);
    };
  }

  _acquireBuffer() {
    while (this._pool.length > 0) {
      const candidate = this._pool.pop();
      if (
        candidate instanceof Float32Array &&
        candidate.length === this._blockSize &&
        candidate.byteLength === this._blockSize * Float32Array.BYTES_PER_ELEMENT
      ) {
        return candidate;
      }
    }
    return new Float32Array(this._blockSize);
  }

  _recycleBuffer(raw) {
    if (this._pool.length >= this._maxPoolSize || !raw) {
      return;
    }

    let floatBuf = null;
    const expectedBytes = this._blockSize * Float32Array.BYTES_PER_ELEMENT;

    if (raw instanceof Float32Array) {
      if (raw.length === this._blockSize && raw.byteLength === expectedBytes) {
        floatBuf = raw;
      }
    } else if (raw instanceof ArrayBuffer) {
      if (raw.byteLength === expectedBytes) {
        floatBuf = new Float32Array(raw);
      }
    }

    if (floatBuf) {
      this._pool.push(floatBuf);
    }
  }

  _handleMessage(msg) {
    if (!msg || typeof msg !== 'object') {
      return;
    }

    switch (msg.type) {
      case 'start': {
        this._writeOffset = 0;
        this._blockStartSample = 0;
        if (!this._activeBuffer || this._activeBuffer.byteLength === 0) {
          this._activeBuffer = this._acquireBuffer();
        }
        this._capturing = true;
        break;
      }

      case 'flush': {
        this._capturing = false;
        this._flushPartial();
        this.port.postMessage({
          type: 'flushed',
          totalSamples: this._blockStartSample,
          contextTime: currentTime
        });
        break;
      }

      case 'recycle': {
        this._recycleBuffer(msg.buffer);
        break;
      }

      default:
        break;
    }
  }

  _emitFullBlock() {
    const buf = this._activeBuffer;
    const startSample = this._blockStartSample;
    const sampleCount = this._blockSize;

    this._blockStartSample += sampleCount;
    this._activeBuffer = this._acquireBuffer();
    this._writeOffset = 0;

    this.port.postMessage(
      {
        type: 'pcm',
        samples: buf,
        startSample,
        sampleCount,
        contextTime: currentTime,
        isFinal: false
      },
      [buf.buffer]
    );
  }

  _flushPartial() {
    if (this._writeOffset <= 0 || !this._activeBuffer || this._activeBuffer.byteLength === 0) {
      this._writeOffset = 0;
      return;
    }

    const sampleCount = this._writeOffset;
    const startSample = this._blockStartSample;
    const partial = this._activeBuffer.slice(0, sampleCount);

    this._blockStartSample += sampleCount;
    this._writeOffset = 0;

    this.port.postMessage(
      {
        type: 'pcm',
        samples: partial,
        startSample,
        sampleCount,
        contextTime: currentTime,
        isFinal: true
      },
      [partial.buffer]
    );
  }

  process(inputs) {
    if (!this._capturing) {
      return true;
    }

    const channel0 = inputs[0]?.[0];
    if (!channel0 || channel0.length === 0) {
      return true;
    }

    let srcOffset = 0;
    const srcLen = channel0.length;

    while (srcOffset < srcLen) {
      const remainingBlock = this._blockSize - this._writeOffset;
      const remainingInput = srcLen - srcOffset;
      const copyLen = remainingInput < remainingBlock ? remainingInput : remainingBlock;

      this._activeBuffer.set(channel0.subarray(srcOffset, srcOffset + copyLen), this._writeOffset);
      this._writeOffset += copyLen;
      srcOffset += copyLen;

      if (this._writeOffset === this._blockSize) {
        this._emitFullBlock();
      }
    }

    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);

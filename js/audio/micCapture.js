/**
 * Controlador de adquisición de voz real por micrófono (Web Audio API + AudioWorklet).
 * - Valida contexto seguro y soporte getUserMedia.
 * - Desactiva explícitamente el DSP del navegador (AEC, NS, AGC = false) con reintento ideal
 *   ante OverconstrainedError y auditoría posterior de track.getSettings().
 * - Gestiona recreación segura de AudioContext ante cambios de dispositivo/Fs o NotSupportedError (I3).
 * - Conecta source -> worklet -> GainNode(0.0) -> destination, con fallback controlado a ScriptProcessorNode(1024).
 * - Soporta stop() con flush de worklet (timeout 60 ms), apagado real del track y conservación de audioBuffer.
 *
 * Plan Maestro v1.4 — Agente 2 (Audio).
 */

import { AUDIO_CONFIG } from '../config/constants.js';
import { VoiceAudioBuffer } from './audioBuffer.js';

const WORKLET_FLUSH_TIMEOUT_MS = 60;

function createNormalizedError(code, message, cause = null, recoverable = true) {
  return {
    code,
    message,
    recoverable,
    cause: cause ? (cause.name ? `${cause.name}: ${cause.message || ''}`.trim() : String(cause)) : null
  };
}

function mapMediaError(err) {
  const name = err?.name || '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return createNormalizedError(
        'PERMISSION_DENIED',
        'Permiso de micrófono denegado. Autorice el acceso al micrófono en el navegador y vuelva a pulsar ADQUIRIR.',
        err,
        true
      );
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return createNormalizedError(
        'NO_MICROPHONE',
        'No se detectó ningún micrófono disponible. Conecte un dispositivo de entrada e intente nuevamente.',
        err,
        true
      );
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return createNormalizedError(
        'DEVICE_BUSY',
        'El micrófono está ocupado o no pudo iniciarse. Cierre otras aplicaciones que usen el audio e intente nuevamente.',
        err,
        true
      );
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return createNormalizedError(
        'CONSTRAINTS_ERROR',
        'El dispositivo de audio no aceptó las restricciones de captura solicitadas.',
        err,
        true
      );
    default:
      return createNormalizedError(
        'CAPTURE_ERROR',
        err?.message || 'Error inesperado al inicializar la captura de audio.',
        err,
        true
      );
  }
}

export class MicCapture {
  constructor(callbacks = {}, options = {}) {
    this._callbacks = {
      onState: typeof callbacks.onState === 'function' ? callbacks.onState : null,
      onReady: typeof callbacks.onReady === 'function' ? callbacks.onReady : null,
      onBlock: typeof callbacks.onBlock === 'function' ? callbacks.onBlock : null,
      onComplete: typeof callbacks.onComplete === 'function' ? callbacks.onComplete : null,
      onDeviceLost: typeof callbacks.onDeviceLost === 'function' ? callbacks.onDeviceLost : null,
      onError: typeof callbacks.onError === 'function' ? callbacks.onError : null
    };

    this._durationSec =
      Number.isFinite(options.durationSec) && options.durationSec > 0
        ? options.durationSec
        : AUDIO_CONFIG.DURATION_SEC;

    this._state = 'idle'; // 'idle' | 'starting' | 'running' | 'stopping' | 'stopped' | 'error' | 'destroyed'
    this._audioCtx = null;
    this._workletLoaded = false;

    this._stream = null;
    this._track = null;
    this._sourceNode = null;
    this._workletNode = null;
    this._scriptNode = null;
    this._muteGain = null;

    this.audioBuffer = null;

    this._captureEngine = null;
    this._blockSize = AUDIO_CONFIG.WORKLET_BLOCK_SIZE;
    this._deviceLabel = '';
    this._dspBypassVerified = false;
    this._dspSettings = null;

    this._opToken = 0;
    this._activeSessionId = 0;
    this._intentionalStop = false;
    this._flushResolver = null;
    this._flushTimer = null;
  }

  get state() {
    return this._state;
  }

  get sampleRate() {
    return this.audioBuffer ? this.audioBuffer.sampleRate : (this._audioCtx?.sampleRate || 0);
  }

  get captureEngine() {
    return this._captureEngine;
  }

  get isCapturing() {
    return this._state === 'running';
  }

  getAudioBuffer() {
    return this.audioBuffer;
  }

  _emit(name, payload) {
    const fn = this._callbacks[name];
    if (!fn) return;
    try {
      fn(payload);
    } catch (err) {
      console.error(`[MicCapture] Error en callback "${name}":`, err);
    }
  }

  _setState(nextState, detail = null) {
    this._state = nextState;
    this._emit('onState', { state: nextState, detail });
  }

  _fail(errorObj) {
    this._setState('error', errorObj);
    this._emit('onError', errorObj);
    return null;
  }

  /**
   * Validación pre-flight de contexto seguro y disponibilidad de MediaDevices.
   */
  preflight() {
    const isFileProtocol =
      typeof location !== 'undefined' && location && location.protocol === 'file:';
    const isSecure =
      typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true;

    if (!isSecure || isFileProtocol) {
      return {
        ok: false,
        error: createNormalizedError(
          'INSECURE_CONTEXT',
          'Contexto no seguro (file:// o HTTP remoto). Ejecute "node server.mjs" y abra http://localhost:8080.',
          null,
          false
        )
      };
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      return {
        ok: false,
        error: createNormalizedError(
          'UNSUPPORTED_BROWSER',
          'Este navegador no soporta navigator.mediaDevices.getUserMedia.',
          null,
          false
        )
      };
    }

    const AudioCtxCtor =
      typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
    if (!AudioCtxCtor) {
      return {
        ok: false,
        error: createNormalizedError(
          'UNSUPPORTED_BROWSER',
          'Este navegador no soporta Web Audio API (AudioContext).',
          null,
          false
        )
      };
    }

    return { ok: true, error: null };
  }

  async _requestMicrophoneStream() {
    const strictConstraints = {
      audio: {
        echoCancellation: { exact: false },
        noiseSuppression: { exact: false },
        autoGainControl: { exact: false },
        channelCount: { ideal: 1 }
      },
      video: false
    };

    try {
      const stream = await navigator.mediaDevices.getUserMedia(strictConstraints);
      return { stream, usedStrictConstraints: true };
    } catch (err) {
      if (err?.name === 'OverconstrainedError' || err?.name === 'ConstraintNotSatisfiedError') {
        const idealConstraints = {
          audio: {
            echoCancellation: { ideal: false },
            noiseSuppression: { ideal: false },
            autoGainControl: { ideal: false },
            channelCount: { ideal: 1 }
          },
          video: false
        };
        const stream = await navigator.mediaDevices.getUserMedia(idealConstraints);
        return { stream, usedStrictConstraints: false };
      }
      throw err;
    }
  }

  _auditTrackSettings(track, usedStrictConstraints) {
    const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
    const ec = settings.echoCancellation;
    const ns = settings.noiseSuppression;
    const agc = settings.autoGainControl;

    let dspBypassVerified = false;
    if (ec === true || ns === true || agc === true) {
      dspBypassVerified = false;
    } else if (ec === false && ns === false && agc === false) {
      dspBypassVerified = true;
    } else if (usedStrictConstraints) {
      // El navegador aceptó { exact: false } para las 3 restricciones y no reportó ninguna activa
      dspBypassVerified = true;
    }

    return {
      dspBypassVerified,
      dspSettings: {
        echoCancellation: ec,
        noiseSuppression: ns,
        autoGainControl: agc,
        channelCount: settings.channelCount,
        sampleRate: settings.sampleRate
      },
      trackSampleRate: Number.isFinite(settings.sampleRate) ? settings.sampleRate : null,
      deviceLabel: track.label || 'Micrófono del sistema'
    };
  }

  async _closeAudioContext() {
    const ctx = this._audioCtx;
    this._audioCtx = null;
    this._workletLoaded = false;
    if (ctx && ctx.state !== 'closed') {
      try {
        await ctx.close();
      } catch (_err) {
        // Ignorar errores al cerrar un contexto ya invalidado
      }
    }
  }

  async _createFreshAudioContext() {
    const AudioCtxCtor = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtxCtor({ latencyHint: 'interactive' });
    this._audioCtx = ctx;
    this._workletLoaded = false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx;
  }

  /**
   * Gestión robusta de AudioContext (I3):
   * - Reutiliza contexto suspendido si coincide sampleRate y createMediaStreamSource funciona.
   * - Si el stream difiere en sampleRate o lanza NotSupportedError/InvalidStateError,
   *   cierra y recrea AudioContext forzando recarga de pcmWorklet.js.
   */
  async _prepareContextAndSource(stream, trackSampleRate) {
    if (this._audioCtx && this._audioCtx.state === 'closed') {
      this._audioCtx = null;
      this._workletLoaded = false;
    }

    if (
      this._audioCtx &&
      trackSampleRate &&
      Math.abs(trackSampleRate - this._audioCtx.sampleRate) > 1
    ) {
      await this._closeAudioContext();
    }

    if (!this._audioCtx) {
      await this._createFreshAudioContext();
    } else if (this._audioCtx.state === 'suspended') {
      await this._audioCtx.resume();
    }

    try {
      const source = this._audioCtx.createMediaStreamSource(stream);
      return source;
    } catch (err) {
      const isMismatchOrUnsupported =
        err?.name === 'NotSupportedError' ||
        err?.name === 'InvalidStateError' ||
        err?.name === 'NotReadableError';

      if (!isMismatchOrUnsupported) {
        throw err;
      }

      // Recrear AudioContext limpio y reintentar una vez
      await this._closeAudioContext();
      await this._createFreshAudioContext();
      return this._audioCtx.createMediaStreamSource(stream);
    }
  }

  async _attachCaptureGraph(sourceNode, sessionId) {
    const ctx = this._audioCtx;
    const muteGain = ctx.createGain();
    muteGain.gain.value = 0.0;
    this._muteGain = muteGain;

    // Intento principal: AudioWorkletNode ('pcm-capture-processor')
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        if (!this._workletLoaded) {
          const workletUrl = new URL('./pcmWorklet.js', import.meta.url);
          await ctx.audioWorklet.addModule(workletUrl);
          this._workletLoaded = true;
        }

        const workletNode = new AudioWorkletNode(ctx, 'pcm-capture-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          processorOptions: {
            blockSize: AUDIO_CONFIG.WORKLET_BLOCK_SIZE,
            autoStart: false
          }
        });

        workletNode.port.onmessage = (event) => {
          this._handleWorkletMessage(event.data, sessionId);
        };

        sourceNode.connect(workletNode);
        workletNode.connect(muteGain);
        muteGain.connect(ctx.destination);

        this._workletNode = workletNode;
        this._captureEngine = 'AudioWorklet';
        this._blockSize = AUDIO_CONFIG.WORKLET_BLOCK_SIZE;
        return;
      } catch (workletErr) {
        this._workletLoaded = false;
        console.warn('[MicCapture] AudioWorklet falló; activando fallback a ScriptProcessorNode:', workletErr);
      }
    }

    // Fallback controlado: ScriptProcessorNode(1024, 1, 1)
    if (typeof ctx.createScriptProcessor === 'function') {
      const blockSize = AUDIO_CONFIG.FALLBACK_BLOCK_SIZE;
      const scriptNode = ctx.createScriptProcessor(blockSize, 1, 1);

      scriptNode.onaudioprocess = (audioEvent) => {
        const out = audioEvent.outputBuffer.getChannelData(0);
        out.fill(0);

        if (this._state !== 'running' || this._activeSessionId !== sessionId) {
          return;
        }
        const ch0 = audioEvent.inputBuffer.getChannelData(0);
        this._handleRawBlock(ch0, false, sessionId);
      };

      sourceNode.connect(scriptNode);
      scriptNode.connect(muteGain);
      muteGain.connect(ctx.destination);

      this._scriptNode = scriptNode;
      this._captureEngine = 'ScriptProcessor';
      this._blockSize = blockSize;
      return;
    }

    throw createNormalizedError(
      'CAPTURE_ENGINE_UNAVAILABLE',
      'Ni AudioWorklet ni ScriptProcessorNode están disponibles en este navegador.',
      null,
      false
    );
  }

  _handleWorkletMessage(msg, sessionId) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'flushed') {
      this._resolveFlush();
      return;
    }

    if (msg.type === 'pcm') {
      const samples = msg.samples;
      const isFinal = Boolean(msg.isFinal);

      if (
        samples instanceof Float32Array &&
        samples.length > 0 &&
        this._activeSessionId === sessionId &&
        (this._state === 'running' || this._state === 'stopping')
      ) {
        const sliceLen =
          Number.isInteger(msg.sampleCount) && msg.sampleCount > 0 && msg.sampleCount <= samples.length
            ? msg.sampleCount
            : samples.length;
        const view = sliceLen === samples.length ? samples : samples.subarray(0, sliceLen);

        this._handleRawBlock(view, isFinal, sessionId);
      }

      // Reciclar bloques completos de tamaño estándar de vuelta al Worklet
      if (
        !isFinal &&
        samples instanceof Float32Array &&
        samples.length === AUDIO_CONFIG.WORKLET_BLOCK_SIZE &&
        samples.byteLength > 0 &&
        this._workletNode
      ) {
        try {
          this._workletNode.port.postMessage({ type: 'recycle', buffer: samples }, [samples.buffer]);
        } catch (_err) {
          // Puerto cerrado o buffer ya transferido
        }
      }
    }
  }

  _handleRawBlock(rawSamples, isFinal, sessionId) {
    if (!this.audioBuffer || this._activeSessionId !== sessionId) {
      return;
    }

    const blockInfo = this.audioBuffer.appendBlock(rawSamples);
    if (blockInfo.sampleCount > 0) {
      this._emit('onBlock', {
        ...blockInfo,
        isFinal: Boolean(isFinal || blockInfo.isFull),
        sampleRate: this.audioBuffer.sampleRate
      });
    }

    if (blockInfo.isFull && this._state === 'running') {
      void this.stop('duration_reached');
    }
  }

  _resolveFlush() {
    if (this._flushTimer !== null) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
    }
    if (this._flushResolver) {
      const resolve = this._flushResolver;
      this._flushResolver = null;
      resolve();
    }
  }

  _flushWorklet() {
    if (!this._workletNode) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      this._flushResolver = resolve;
      this._flushTimer = setTimeout(() => {
        this._resolveFlush();
      }, WORKLET_FLUSH_TIMEOUT_MS);

      try {
        this._workletNode.port.postMessage({ type: 'flush' });
      } catch (_err) {
        this._resolveFlush();
      }
    });
  }

  _disconnectNodes() {
    if (this._workletNode) {
      try {
        this._workletNode.port.onmessage = null;
        this._workletNode.disconnect();
      } catch (_err) {
        // Ignorar
      }
      this._workletNode = null;
    }

    if (this._scriptNode) {
      try {
        this._scriptNode.onaudioprocess = null;
        this._scriptNode.disconnect();
      } catch (_err) {
        // Ignorar
      }
      this._scriptNode = null;
    }

    if (this._sourceNode) {
      try {
        this._sourceNode.disconnect();
      } catch (_err) {
        // Ignorar
      }
      this._sourceNode = null;
    }

    if (this._muteGain) {
      try {
        this._muteGain.disconnect();
      } catch (_err) {
        // Ignorar
      }
      this._muteGain = null;
    }
  }

  _stopStreamTracks(stream = this._stream) {
    if (this._track) {
      this._track.onended = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        track.onended = null;
        try {
          track.stop();
        } catch (_err) {
          // Ignorar
        }
      }
    }
    if (stream === this._stream) {
      this._stream = null;
      this._track = null;
    }
  }

  _buildSummary(reason) {
    const buf = this.audioBuffer;
    return {
      reason,
      sampleRate: buf ? buf.sampleRate : 0,
      recordedSamples: buf ? buf.recordedSamples : 0,
      recordedDuration: buf ? buf.recordedDuration : 0,
      isFull: buf ? buf.isFull : false,
      totalClippedSamples: buf ? buf.totalClippedSamples : 0,
      maxConsecutiveClips: buf ? buf.maxConsecutiveClips : 0,
      noiseFloorDbfs: buf ? buf.noiseFloorDbfs : null,
      dspBypassVerified: this._dspBypassVerified,
      deviceLabel: this._deviceLabel,
      captureEngine: this._captureEngine,
      audioBuffer: buf
    };
  }

  async _handleDeviceLost(endedTrack) {
    if (this._track !== endedTrack || this._intentionalStop || this._state !== 'running') {
      return;
    }

    this._opToken += 1;
    this._state = 'stopping';
    this._disconnectNodes();
    this._stopStreamTracks();

    if (this._audioCtx && this._audioCtx.state === 'running') {
      try {
        await this._audioCtx.suspend();
      } catch (_err) {
        // Ignorar
      }
    }

    const summary = this._buildSummary('device_lost');
    this._setState('stopped', summary);
    this._emit('onDeviceLost', {
      code: 'DEVICE_LOST',
      message: 'Se perdió la conexión con el micrófono durante la grabación.',
      ...summary
    });
  }

  async start() {
    if (this._state === 'starting' || this._state === 'running') {
      return null;
    }

    const check = this.preflight();
    if (!check.ok) {
      return this._fail(check.error);
    }

    const opToken = ++this._opToken;
    const sessionId = ++this._activeSessionId;
    this._intentionalStop = false;
    this._setState('starting');

    let stream = null;
    let usedStrictConstraints = true;

    try {
      const req = await this._requestMicrophoneStream();
      stream = req.stream;
      usedStrictConstraints = req.usedStrictConstraints;

      if (opToken !== this._opToken) {
        this._stopStreamTracks(stream);
        return null;
      }

      const track = stream.getAudioTracks()[0];
      if (!track) {
        this._stopStreamTracks(stream);
        return this._fail(
          createNormalizedError(
            'NO_MICROPHONE',
            'El flujo de audio no contiene pistas activas de micrófono.',
            null,
            true
          )
        );
      }

      const audit = this._auditTrackSettings(track, usedStrictConstraints);
      this._stream = stream;
      this._track = track;
      this._dspBypassVerified = audit.dspBypassVerified;
      this._dspSettings = audit.dspSettings;
      this._deviceLabel = audit.deviceLabel;

      const sourceNode = await this._prepareContextAndSource(stream, audit.trackSampleRate);

      if (opToken !== this._opToken) {
        try {
          sourceNode.disconnect();
        } catch (_err) {
          // Ignorar
        }
        this._stopStreamTracks(stream);
        return null;
      }

      this._sourceNode = sourceNode;
      const sampleRate = this._audioCtx.sampleRate;

      // Crear o reiniciar buffer maestro PCM crudo (0..12 s)
      if (
        !this.audioBuffer ||
        this.audioBuffer.sampleRate !== sampleRate ||
        this.audioBuffer.durationSec !== this._durationSec
      ) {
        this.audioBuffer = new VoiceAudioBuffer(sampleRate, this._durationSec);
      } else {
        this.audioBuffer.reset();
      }

      await this._attachCaptureGraph(sourceNode, sessionId);

      if (opToken !== this._opToken) {
        this._disconnectNodes();
        this._stopStreamTracks(stream);
        return null;
      }

      // Escuchar desconexión física en caliente
      track.onended = () => {
        void this._handleDeviceLost(track);
      };

      const unsupportedLowFs = sampleRate < AUDIO_CONFIG.MIN_SUPPORTED_FS;
      const nonStandardSampleRate = !AUDIO_CONFIG.VERIFIED_SAMPLE_RATES.includes(
        Math.round(sampleRate)
      );

      const readyInfo = {
        sampleRate,
        durationSec: this._durationSec,
        blockSize: this._blockSize,
        captureEngine: this._captureEngine,
        deviceLabel: this._deviceLabel,
        dspBypassVerified: this._dspBypassVerified,
        browserDspOn: !this._dspBypassVerified,
        dspSettings: this._dspSettings,
        unsupportedLowFs,
        nonStandardSampleRate,
        audioBuffer: this.audioBuffer,
        bufferRef: this.audioBuffer
      };

      this._setState('running', readyInfo);
      this._emit('onReady', readyInfo);

      if (this._workletNode && this._state === 'running' && opToken === this._opToken) {
        this._workletNode.port.postMessage({ type: 'start' });
      }

      return readyInfo;
    } catch (err) {
      this._disconnectNodes();
      this._stopStreamTracks(stream);

      if (opToken !== this._opToken) {
        return null;
      }

      const normalized =
        err && typeof err === 'object' && typeof err.code === 'string' && typeof err.message === 'string'
          ? err
          : mapMediaError(err);

      return this._fail(normalized);
    }
  }

  async stop(reason = 'user') {
    if (this._state === 'idle' || this._state === 'stopped' || this._state === 'destroyed') {
      return this._buildSummary(reason);
    }

    this._opToken += 1;
    this._intentionalStop = true;
    const wasRunning = this._state === 'running';
    this._state = 'stopping';

    if (wasRunning && this._workletNode) {
      await this._flushWorklet();
    } else {
      this._resolveFlush();
    }

    this._disconnectNodes();
    this._stopStreamTracks();

    if (this._audioCtx && this._audioCtx.state === 'running') {
      try {
        await this._audioCtx.suspend();
      } catch (_err) {
        // Ignorar si el contexto ya cambió de estado
      }
    }

    const summary = this._buildSummary(reason);
    this._setState('stopped', summary);
    this._emit('onComplete', summary);
    return summary;
  }

  async destroy() {
    if (this._state === 'destroyed') {
      return;
    }

    this._opToken += 1;
    this._intentionalStop = true;
    this._resolveFlush();
    this._disconnectNodes();
    this._stopStreamTracks();
    await this._closeAudioContext();

    this.audioBuffer = null;
    this._setState('destroyed');
  }
}

export function createMicCapture(callbacks = {}, options = {}) {
  return new MicCapture(callbacks, options);
}

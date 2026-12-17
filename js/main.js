/**
 * Punto de entrada y orquestador principal de SISTEMA_COGNITIVO_VOZ.
 * Integra adquisición universal (Base de Datos + Archivos Locales + Micrófono)
 * convergiendo al Contrato PCM Canónico y al motor DSP único (Plan Maestro v1.4 + ADR).
 * Agente 0 (Director de Arquitectura e Integración).
 */
import {
  FSM_STATES,
  AUDIO_CONFIG,
  VALIDITY_THRESHOLDS,
  UI_CONFIG
} from './config/constants.js';
import { createStore } from './state/store.js';
import { createMicCapture } from './audio/micCapture.js';
import { createVoiceAudioBuffer } from './audio/audioBuffer.js';
import { createDatabaseAdapter } from './audio/databaseAdapter.js';
import { createLocalFolderDatabaseProvider } from './audio/localDatabaseProvider.js';
import {
  PAIRING_STATUS,
  buildPairIndex,
  describeRecordingClinicalTarget,
  isInterSubjectReferenceScope,
  parseLibraryRecordDescriptor,
  validateBasalPostPair
} from './audio/basalPostLinker.js';
import { importAudioFile, importAudioArrayBuffer } from './audio/audioImporter.js';
import { decodeAudioBuffer } from './audio/audioDecoder.js';
import {
  buildCanonicalFromMicrophone,
  buildCanonicalFromDecoded,
  changeCanonicalChannelPolicy,
  feedCanonicalSegmentToDsp,
  buildAnalyzeSegmentRequest,
  enrichAnalysisResultWithProvenance
} from './dsp/universalDspBridge.js';
import {
  interpretSingleAnalysis,
  interpretFatigueComparison,
  interpretSystemEvent,
  buildComparisonSummary
} from './cognitive/interpreter.js';
import { evaluateRecordingAgainstHealthyReference } from './cognitive/healthyReferenceMatcher.js';
import { createRafCoalescer } from './ui/canvasUtils.js';
import { createSpectrogramView } from './ui/spectrogramView.js';
import { createFFTView } from './ui/fftView.js';
import { createVowelChartView } from './ui/vowelChartView.js';
import { createWaveformView } from './ui/waveformView.js';
import { createReadoutsView } from './ui/readoutsView.js';
import { createUniversalSourceView } from './ui/universalSourceView.js';
import { createComparisonView } from './ui/comparisonView.js';
import { createDeviationScaleView } from './ui/deviationScaleView.js';
import { createVoiceCloud, mountVoiceAccount } from './cloud/voiceCloud.js';

function initApp() {
  const store = createStore();
  const dbAdapter = createDatabaseAdapter(null); // Producción arranca sin proveedor inventado
  const voiceCloud = createVoiceCloud();
  const voiceAccount = mountVoiceAccount(voiceCloud);
  let cloudSaveInProgress = false;
  store.on('analysis:complete', async (analysis) => {
    if (!voiceCloud.configured || cloudSaveInProgress || localStorage.getItem('voice-cloud-consent') !== 'accepted') return;
    try {
      const user = await voiceCloud.getUser();
      const canonicalAudio = store.state.source?.canonicalAudio;
      if (!user || !canonicalAudio || !analysis?.snapshot) return;
      cloudSaveInProgress = true;
      const result = await voiceCloud.saveRecording({
        canonicalAudio,
        snapshot: analysis.snapshot,
        durationSeconds: store.state.audio.recordedDuration,
        sourceType: store.state.source?.sourceType
      });
      if (result.saved) {
        console.info('[VoiceCloud] Análisis guardado en el historial privado.', result.id);
        voiceAccount.notifySaved();
      }
    } catch (error) {
      console.error('[VoiceCloud] No se pudo guardar el análisis. La sesión local permanece disponible.', error);
      store.setCognitive('NO SE GUARDÓ EN LA NUBE', 'El análisis permanece en esta sesión. Comprueba la conexión e inténtalo de nuevo.');
    } finally {
      cloudSaveInProgress = false;
    }
  });

  // Referencias DOM esenciales
  const cSpec = document.getElementById('canvas-spectrogram');
  const cFFT = document.getElementById('canvas-fft');
  const cVowel = document.getElementById('canvas-vowel');
  const cWave = document.getElementById('canvas-waveform');

  const btnAcquire = document.getElementById('btn-acquire');
  const btnStop = document.getElementById('btn-stop');
  const btnFFT = document.getElementById('btn-fft');
  const btnAnalyze = document.getElementById('btn-analyze');
  const btnCompare = document.getElementById('btn-compare');

  // Controles de Armónicos Visibles, Escala Armónica y Escalas Temporales Dinámicas
  const harmonicsSelect = document.getElementById('harmonics-select');
  const btnFreqFull = document.getElementById('btn-freq-full');
  const btnTimeAuto = document.getElementById('btn-time-auto');
  const btnTimeZoomIn = document.getElementById('btn-time-zoom-in');
  const btnTimeZoomOut = document.getElementById('btn-time-zoom-out');
  const btnTimeFitSel = document.getElementById('btn-time-fit-sel');
  const btnTimePanLeft = document.getElementById('btn-time-pan-left');
  const btnTimePanRight = document.getElementById('btn-time-pan-right');
  const timePanSlider = document.getElementById('time-pan-slider');
  const btnTimeReset = document.getElementById('btn-time-reset');

  // Vistas UI (Canvas 2D + DOM optimizado + Controles Universales)
  const readoutsView = createReadoutsView(store);
  readoutsView.init();

  let spectrogramView = null;
  let fftView = null;
  let vowelChartView = null;
  let waveformView = null;
  let universalSourceView = null;
  let comparisonView = null;
  let deviationScaleView = null;

  function renderAll({ forceReadouts = false } = {}) {
    if (spectrogramView) spectrogramView.render();
    if (fftView) fftView.render();
    if (vowelChartView) vowelChartView.render();
    if (waveformView) waveformView.render();
    readoutsView.update(performance.now(), { force: forceReadouts });
    if (universalSourceView && forceReadouts) {
      universalSourceView.sync();
    }
    if (comparisonView && forceReadouts) {
      comparisonView.sync();
    }
    if (deviationScaleView && forceReadouts) {
      deviationScaleView.sync();
    }
  }

  const scheduleRender = createRafCoalescer((forceReadouts = false) => {
    renderAll({ forceReadouts });
  });

  function handleSeek(timeSec) {
    if (store.state.system.status === FSM_STATES.ACQUIRING) return;
    store.setCursorTime(timeSec);
    scheduleRender(true);
  }

  spectrogramView = createSpectrogramView(cSpec, store, handleSeek);
  fftView = createFFTView(cFFT, store);
  vowelChartView = createVowelChartView(cVowel, store);
  waveformView = createWaveformView(cWave, store, handleSeek);
  deviationScaleView = createDeviationScaleView(store);

  function updateDeviationScaleForSnapshot(snapshot, extra = {}) {
    if (!snapshot) {
      store.setDeviationReport(null);
      deviationScaleView?.reset();
      return null;
    }
    const canonical = store.state.source.canonicalAudio;
    const report = evaluateRecordingAgainstHealthyReference({
      snapshot,
      recordId: extra.recordId ?? canonical?.metadata?.recordId ?? snapshot?.provenance?.recordId ?? null,
      fileName: extra.fileName ?? canonical?.metadata?.fileName ?? snapshot?.provenance?.fileName ?? null,
      pairingInfo: extra.pairingInfo ?? store.state.session.pairingInfo ?? null,
      metadata: extra.metadata ?? canonical?.metadata?.dbMetadata ?? canonical?.metadata ?? null
    });
    store.setDeviationReport(report);
    deviationScaleView?.sync(report);
    return report;
  }

  // Estado operativo interno de orquestación
  let worker = null;
  let rafLoopId = null;
  let pendingAnalyzeAfterFlush = false;
  let pendingBaselineAfterAnalyze = false;
  let pendingReplaceBaseline = false;
  let pendingCompareAfterAnalyze = false;
  let compareLongPressTimer = null;
  let compareLongPressFired = false;
  let lastClipNoticeTs = 0;

  // =========================================================================
  // WORKER DSP ÚNICO (Module Web Worker con resolución segura de URL — I3)
  // =========================================================================
  function ensureWorker() {
    if (worker) return worker;
    try {
      worker = new Worker(new URL('./dsp/dspWorker.js', import.meta.url), {
        type: 'module'
      });
    } catch (err) {
      const ev = interpretSystemEvent('ERROR_MIC', {
        code: 'WORKER_INIT_FAILED',
        message: `No se pudo iniciar el Worker DSP: ${err?.message || err}`
      });
      store.setStatus(FSM_STATES.ERROR, { code: 'WORKER_INIT_FAILED', message: ev.message });
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
      return null;
    }

    worker.onmessage = (event) => {
      handleWorkerMessage(event.data);
    };

    worker.onerror = (errEvent) => {
      const msg = errEvent?.message || 'Error inesperado en Worker DSP.';
      const ev = interpretSystemEvent('ERROR_MIC', {
        code: 'WORKER_RUNTIME_ERROR',
        message: `Error Worker DSP: ${msg}`
      });
      store.setStatus(FSM_STATES.ERROR, { code: 'WORKER_RUNTIME_ERROR', message: msg });
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
    };

    worker.onmessageerror = () => {
      const ev = interpretSystemEvent('ERROR_MIC', {
        code: 'WORKER_MESSAGE_ERROR',
        message: 'Error de deserialización de mensajes desde Worker DSP.'
      });
      store.setStatus(FSM_STATES.ERROR, { code: 'WORKER_MESSAGE_ERROR', message: ev.message });
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
    };

    return worker;
  }

  function handleWorkerMessage(msg) {
    if (!msg || !msg.type) return;
    const curSessionId = store.state.capture.sessionId;

    switch (msg.type) {
      case 'READY': {
        if (msg.sessionId !== curSessionId) return;
        store.state.system.fftSize = msg.fftSize;
        store.state.system.hopSize = msg.hopSize;
        store.state.system.nonStandardSampleRate = Boolean(msg.nonStandardSampleRate);
        scheduleRender(true);
        break;
      }

      case 'STFT_FRAMES': {
        if (msg.sessionId !== curSessionId) return;
        store.appendStftBatch(msg);
        if (store.state.system.status !== FSM_STATES.ACQUIRING) {
          scheduleRender(true);
        }
        break;
      }

      case 'FLUSHED': {
        if (msg.sessionId !== curSessionId) return;
        store.recomputeWindowMeanF0();
        scheduleRender(true);
        if (pendingFlushWaiter && pendingFlushWaiter.sessionId === msg.sessionId) {
          const waiter = pendingFlushWaiter;
          pendingFlushWaiter = null;
          waiter.resolve(true);
        }
        if (pendingAnalyzeAfterFlush) {
          pendingAnalyzeAfterFlush = false;
          dispatchAnalyzeSegment();
        }
        break;
      }

      case 'ANALYSIS_RESULT': {
        if (msg.sessionId !== curSessionId) return;
        if (msg.requestId !== store.state.capture.activeRequestId) return;

        // Enriquecer con procedencia completa del Contrato PCM Canónico (sin alterar números DSP)
        const canonical = store.state.source.canonicalAudio;
        const segOffset = store.state.source.activeSegmentStartSec || 0;
        const enriched = canonical
          ? enrichAnalysisResultWithProvenance(msg, canonical, segOffset)
          : msg;

        if (enriched.snapshot) {
          enriched.snapshot.takeId = curSessionId;
        }
        store.setAnalysisResult(enriched);
        store.setStatus(FSM_STATES.FROZEN);
        readoutsView.pulseParamCells();

        if (
          pendingAnalysisWaiter &&
          pendingAnalysisWaiter.sessionId === curSessionId &&
          pendingAnalysisWaiter.requestId === msg.requestId
        ) {
          const waiter = pendingAnalysisWaiter;
          pendingAnalysisWaiter = null;
          waiter.resolve(enriched);
          readoutsView.syncButtonsAndIndicators();
          scheduleRender(true);
          break;
        }

        applyPostAnalysisCognitive(enriched);
        updateDeviationScaleForSnapshot(enriched.snapshot);
        readoutsView.syncButtonsAndIndicators();
        scheduleRender(true);
        break;
      }

      case 'WORKER_ERROR': {
        if (msg.sessionId !== undefined && msg.sessionId !== curSessionId) return;
        pendingAnalyzeAfterFlush = false;
        pendingBaselineAfterAnalyze = false;
        pendingReplaceBaseline = false;
        pendingCompareAfterAnalyze = false;
        if (pendingFlushWaiter) {
          const fw = pendingFlushWaiter;
          pendingFlushWaiter = null;
          fw.reject(new Error(msg.message || 'WORKER_ERROR'));
        }
        if (pendingAnalysisWaiter) {
          const aw = pendingAnalysisWaiter;
          pendingAnalysisWaiter = null;
          aw.reject(new Error(msg.message || 'WORKER_ERROR'));
        }
        const ev = interpretSystemEvent('ERROR_MIC', {
          code: msg.code || 'WORKER_ERROR',
          message: msg.message || 'Error en procesamiento DSP.'
        });
        store.setStatus(FSM_STATES.ERROR, { code: msg.code, message: msg.message });
        store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
        readoutsView.syncButtonsAndIndicators();
        scheduleRender(true);
        break;
      }

      default:
        break;
    }
  }

  function executeBasalPostComparison(
    baseSnap,
    postSnap,
    { openDrawer = false, recordHistory = true, allowInterSubjectReference = false } = {}
  ) {
    const cmpOpts = allowInterSubjectReference ? { allowInterSubjectReference: true } : {};
    const summary = buildComparisonSummary(baseSnap, postSnap, cmpOpts);
    store.setComparisonResult(summary, { recordHistory });
    store.state.ui.compareMode = true;
    const compact = summary.compact || interpretFatigueComparison(baseSnap, postSnap, cmpOpts);
    store.setCognitive(compact.statusTag, compact.message, compact.tooltip);
    if (openDrawer) {
      store.setComparisonDrawerOpen(true);
      comparisonView?.open();
    }
    return summary;
  }

  function applyPostAnalysisCognitive(analysisPayload) {
    const snap = analysisPayload.snapshot;
    const base = store.state.session.baselineSnapshot;

    if (pendingBaselineAfterAnalyze) {
      const wasReplace = pendingReplaceBaseline;
      pendingBaselineAfterAnalyze = false;
      pendingReplaceBaseline = false;
      pendingCompareAfterAnalyze = false;

      if (!snap || snap.quality?.grade === 'INVALID') {
        const single = interpretSingleAnalysis(analysisPayload, Boolean(base));
        store.setCognitive(
          single.statusTag,
          `No se fijó BASAL: ${single.message}`,
          single.tooltip
        );
        return;
      }

      store.setBaselineSnapshot(snap, store.state.stft);
      store.state.ui.compareMode = true;
      readoutsView.flashFftPane();
      const ev = interpretSystemEvent(wasReplace ? 'BASELINE_UPDATED' : 'BASELINE_SET', {
        snapshot: snap,
        vowel: snap.formants?.estimatedVowel ?? null,
        cppsDb: snap.perturbation?.cppsDb ?? null
      });
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      return;
    }

    if (base && snap && base.takeId !== snap.takeId) {
      const shouldOpenDrawer = pendingCompareAfterAnalyze;
      pendingCompareAfterAnalyze = false;
      const summary = executeBasalPostComparison(base, snap, {
        openDrawer: shouldOpenDrawer,
        recordHistory: true
      });
      if (!store.state.ui.compareMode && !shouldOpenDrawer) {
        const single = interpretSingleAnalysis(analysisPayload, true);
        store.setCognitive(
          single.statusTag,
          single.message,
          `${single.tooltip}\n\n${summary.compact?.tooltip || ''}`
        );
      }
      return;
    }

    pendingCompareAfterAnalyze = false;
    const single = interpretSingleAnalysis(analysisPayload, Boolean(base));
    store.setCognitive(single.statusTag, single.message, single.tooltip);
  }

  // =========================================================================
  // CONVERGENCIA UNIVERSAL: CARGA DE CANONICAL AUDIO AL MOTOR DSP ÚNICO
  // =========================================================================
  function loadCanonicalIntoEngine(canonicalAudio, segmentStartSec = 0) {
    const w = ensureWorker();
    if (!w) return null;

    if (store.state.system.status === FSM_STATES.ACQUIRING) {
      micCapture.stop('source-switch');
      stopLiveRenderLoop();
    }

    pendingAnalyzeAfterFlush = false;
    pendingBaselineAfterAnalyze = false;
    pendingReplaceBaseline = false;
    pendingCompareAfterAnalyze = false;

    const fed = feedCanonicalSegmentToDsp({
      canonicalAudio,
      segmentStartSec,
      store,
      postToWorker: (payload, transferList) => {
        if (transferList && transferList.length > 0) {
          w.postMessage(payload, transferList);
        } else {
          w.postMessage(payload);
        }
      },
      onResetSpectrogram: () => spectrogramView.reset()
    });

    const srcTag =
      canonicalAudio.sourceType === 'database'
        ? 'BD'
        : canonicalAudio.sourceType === 'file'
          ? 'ARCHIVO'
          : 'MIC';
    const lossyNote = canonicalAudio.isLossy ? ' (formato con pérdida)' : '';
    const durStr = canonicalAudio.durationSeconds.toFixed(1);
    const segNote =
      canonicalAudio.durationSeconds > AUDIO_CONFIG.DURATION_SEC
        ? ` · Ventana ${fed.segment.startSec.toFixed(1)}–${fed.segment.endSec.toFixed(1)} s de ${durStr} s`
        : ` · ${durStr} s`;
    const name = canonicalAudio.metadata?.displayName || canonicalAudio.audioId;

    store.setCognitive(
      `${srcTag}: SEÑAL CARGADA`,
      `[${srcTag}] ${name} (${(canonicalAudio.originalSampleRate / 1000).toFixed(1)} kHz, ${canonicalAudio.channelCount}ch${lossyNote})${segNote}. Pulse ANALIZAR.`,
      `Fuente: ${srcTag}\nAudio ID: ${canonicalAudio.audioId}\nFormato: ${canonicalAudio.originalFormat} (${canonicalAudio.codec})\nFs original: ${canonicalAudio.originalSampleRate} Hz\nCanales: ${canonicalAudio.channelCount} (política: ${canonicalAudio.samples.channelPolicy})\nChecksum: ${canonicalAudio.checksum || '--'}`
    );

    readoutsView.syncButtonsAndIndicators();
    universalSourceView?.sync();
    scheduleRender(true);
    return fed;
  }

  async function handleImportFile(file) {
    if (!file) return null;
    try {
      store.setCognitive('IMPORTANDO ARCHIVO...', `Decodificando "${file.name}" (identificación binaria real)...`);
      scheduleRender(true);

      const imported = await importAudioFile(file);
      const canonical = buildCanonicalFromDecoded(imported, {
        sourceType: 'file',
        fileName: imported.fileName,
        displayName: imported.fileName,
        mimeType: imported.mimeType,
        importedAt: new Date().toISOString()
      });
      loadCanonicalIntoEngine(canonical, 0);
      return canonical;
    } catch (err) {
      const msg = err?.message || 'No se pudo importar o decodificar el archivo de audio.';
      universalSourceView?.showImportError(msg);
      store.setCognitive('ERROR IMPORTACIÓN', msg, `${err?.code || 'IMPORT_ERROR'}: ${msg}`);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
      return null;
    }
  }

  let dbQuerySeq = 0;
  let dbLoadSeq = 0;
  let pendingFlushWaiter = null;
  let pendingAnalysisWaiter = null;

  function cancelPendingWorkerWaiters() {
    if (pendingFlushWaiter) {
      pendingFlushWaiter.resolve(false);
      pendingFlushWaiter = null;
    }
    if (pendingAnalysisWaiter) {
      pendingAnalysisWaiter.resolve(null);
      pendingAnalysisWaiter = null;
    }
  }

  function buildFallbackSnapshotForShortOrInvalid(canonical, segStartSec, sessionId, reasonCode = 'RECORDING_TOO_SHORT') {
    const dur = Number.isFinite(canonical?.durationSeconds) ? canonical.durationSeconds : 0;
    return {
      takeId: sessionId,
      timestamp: Date.now(),
      sampleRate: canonical?.originalSampleRate || store.state.system.sampleRate || 0,
      segment: {
        startSec: segStartSec || 0,
        endSec: dur,
        durationSec: dur,
        recordedDuration: dur,
        voicedDurationSec: 0,
        selectionMode: 'none'
      },
      f0: null,
      perturbation: null,
      formants: null,
      quality: {
        grade: 'INVALID',
        flags: [reasonCode],
        hasClipping: Boolean(canonical?.quality?.hasClipping || canonical?.quality?.hasSaturation),
        isSilent: Boolean(canonical?.quality?.isSilent),
        rmsDb: canonical?.quality?.rmsDb ?? null,
        snrDb: null
      },
      provenance: {
        sourceType: canonical?.sourceType || 'database',
        audioId: canonical?.audioId || null,
        recordId: canonical?.metadata?.recordId || null,
        fileName: canonical?.metadata?.fileName || null,
        displayName: canonical?.metadata?.displayName || canonical?.metadata?.fileName || null,
        subjectId: canonical?.metadata?.subjectId || null,
        recordedAt: canonical?.metadata?.recordedAt || null,
        originalFormat: canonical?.originalFormat || null,
        codec: canonical?.codec || null,
        isLossy: Boolean(canonical?.isLossy),
        originalSampleRate: canonical?.originalSampleRate || null,
        channelCount: canonical?.channelCount || 1,
        channelPolicy: canonical?.samples?.channelPolicy || 'mono-native',
        durationSeconds: dur,
        checksum: canonical?.checksum || null,
        segmentStartSec: segStartSec || 0
      }
    };
  }

  /**
   * Ejecuta una toma `CanonicalAudio` por el motor DSP v1.4 único (Worker) y espera
   * tanto la finalización del STFT (`FLUSHED`) como el análisis acústico (`ANALYSIS_RESULT`).
   */
  async function runCanonicalThroughDspAndAnalyze(canonicalAudio, segmentStartSec = 0) {
    const w = ensureWorker();
    if (!w) throw new Error('Motor DSP Worker no disponible.');

    cancelPendingWorkerWaiters();
    if (store.state.system.status === FSM_STATES.ACQUIRING) {
      micCapture.stop('source-switch');
      stopLiveRenderLoop();
    }
    pendingAnalyzeAfterFlush = false;
    pendingBaselineAfterAnalyze = false;
    pendingReplaceBaseline = false;
    pendingCompareAfterAnalyze = false;

    let flushResolve = null;
    let flushReject = null;
    const flushPromise = new Promise((resolve, reject) => {
      flushResolve = resolve;
      flushReject = reject;
    });

    const fed = feedCanonicalSegmentToDsp({
      canonicalAudio,
      segmentStartSec,
      store,
      postToWorker: (payload, transferList) => {
        if (payload?.type === 'INIT' && payload.sessionId !== undefined) {
          pendingFlushWaiter = {
            sessionId: payload.sessionId,
            resolve: flushResolve,
            reject: flushReject
          };
        }
        if (transferList && transferList.length > 0) {
          w.postMessage(payload, transferList);
        } else {
          w.postMessage(payload);
        }
      },
      onResetSpectrogram: () => spectrogramView.reset()
    });

    const sessionId = store.state.capture.sessionId;
    await flushPromise;

    const req = buildAnalyzeSegmentRequest({
      store,
      canonicalAudio
    });

    if (!req.ok || !req.requestPayload) {
      const fallbackSnap = buildFallbackSnapshotForShortOrInvalid(
        canonicalAudio,
        fed.segment.startSec,
        sessionId,
        'RECORDING_TOO_SHORT'
      );
      store.setStatus(FSM_STATES.FROZEN);
      return {
        sessionId,
        fed,
        analysisResult: null,
        snapshot: fallbackSnap
      };
    }

    store.state.capture.activeRequestId += 1;
    const requestId = store.state.capture.activeRequestId;
    req.requestPayload.requestId = requestId;
    store.setStatus(FSM_STATES.ANALYZING);

    const analysisPromise = new Promise((resolve, reject) => {
      pendingAnalysisWaiter = { sessionId, requestId, resolve, reject };
    });

    w.postMessage(req.requestPayload, req.transferList);
    const enriched = await analysisPromise;
    const snapshot =
      enriched?.snapshot ||
      buildFallbackSnapshotForShortOrInvalid(canonicalAudio, fed.segment.startSec, sessionId, 'ANALYSIS_EMPTY');

    // Auto-centrar el cursor de la toma activa en el pico de voz real para inspección inmediata
    if (typeof store.findBestActiveTimeFromStft === 'function' && store.state.stft?.frameCount > 0) {
      const activeDur = canonicalAudio?.durationSeconds ?? store.state.audio.recordedDuration ?? 0;
      const bestPostT = store.findBestActiveTimeFromStft(
        store.state.stft,
        activeDur,
        fed?.segment?.startSec || 0
      );
      if (Number.isFinite(bestPostT) && bestPostT >= 0) {
        store.setCursorTime(bestPostT);
      }
    }

    return {
      sessionId,
      fed,
      analysisResult: enriched,
      snapshot
    };
  }

  async function resolveDatabasePairInfo(recordId) {
    try {
      const serverResolved = await dbAdapter.resolveBasalPair(recordId);
      if (serverResolved && typeof serverResolved === 'object') {
        return serverResolved;
      }
    } catch {
      // Continuar con resolución local si el proveedor no implementa /api/db/pair
    }
    const catalog = Array.isArray(store.state.source.dbCatalog) ? store.state.source.dbCatalog : [];
    if (catalog.length > 0) {
      const localIndex = buildPairIndex(catalog);
      const resolved = localIndex.resolvePairForRecord(recordId);
      if (resolved) return resolved;
    }
    const desc = parseLibraryRecordDescriptor(recordId);
    return {
      status: PAIRING_STATUS.UNPAIRED,
      role: desc.roleHint,
      pairKey: desc.pairKey,
      selectedRecordId: recordId,
      basalRecordId: null,
      postRecordId: null,
      hasBasalMatch: false,
      descriptor: desc,
      basalDescriptor: null,
      reasonCode: 'PROVIDER_NO_PAIR_INDEX',
      message: `No se encontró correspondencia BASAL real para "${desc.fileName || recordId}".`
    };
  }

  async function handleQueryDatabase(queryOpts = {}) {
    const info = dbAdapter.getConnectionInfo();
    const provider = dbAdapter.getProvider();
    if (!info.connected || !provider) {
      store.setDatabaseState({
        connected: false,
        providerName: 'No configurado',
        catalog: [],
        error: null,
        serverPaginated: false,
        totalRecords: 0,
        totalMatches: 0,
        offset: 0,
        groups: [],
        loading: false
      });
      universalSourceView?.sync();
      return [];
    }

    const serverPaginated = Boolean(provider.supportsServerPagination);
    const cur = store.state.source;
    const filter = serverPaginated
      ? {
          group: queryOpts.group !== undefined ? queryOpts.group : cur.dbGroup || 'all',
          role: queryOpts.role !== undefined ? queryOpts.role : cur.dbRole || 'all',
          search: queryOpts.search !== undefined ? queryOpts.search : cur.dbQuery || '',
          offset: queryOpts.offset !== undefined ? queryOpts.offset : cur.dbOffset || 0,
          limit: queryOpts.limit !== undefined ? queryOpts.limit : cur.dbLimit || 50,
          refresh: Boolean(queryOpts.refresh)
        }
      : {};

    const mySeq = ++dbQuerySeq;
    store.setDatabaseState({
      connected: true,
      providerName: info.providerName,
      serverPaginated,
      group: filter.group ?? 'all',
      role: filter.role ?? 'all',
      query: filter.search ?? '',
      loading: true,
      error: null
    });
    universalSourceView?.sync();

    try {
      const records = await dbAdapter.listRecordings(filter);
      if (mySeq !== dbQuerySeq) return records;

      const pageMeta =
        serverPaginated && typeof provider.getLastPageMeta === 'function'
          ? provider.getLastPageMeta()
          : null;

      store.setDatabaseState({
        connected: true,
        providerName: info.providerName,
        catalog: records,
        error: null,
        serverPaginated,
        totalRecords: pageMeta ? pageMeta.totalRecords : records.length,
        totalMatches: pageMeta ? pageMeta.totalMatches : records.length,
        offset: pageMeta ? pageMeta.offset : 0,
        limit: pageMeta ? pageMeta.limit : 50,
        group: pageMeta ? pageMeta.group : 'all',
        role: pageMeta ? pageMeta.role || 'all' : 'all',
        query: pageMeta ? pageMeta.query : '',
        groups: pageMeta ? pageMeta.groups : [],
        loading: false
      });
      universalSourceView?.sync();
      return records;
    } catch (err) {
      if (mySeq !== dbQuerySeq) return [];
      store.setDatabaseState({
        connected: dbAdapter.isConnected(),
        providerName: info.providerName || 'Error',
        catalog: [],
        error: err?.message || 'Error al consultar la base de datos.',
        loading: false
      });
      universalSourceView?.sync();
      return [];
    }
  }

  async function handleRefreshDatabase() {
    const provider = dbAdapter.getProvider();
    const serverPaginated = Boolean(provider?.supportsServerPagination);
    return await handleQueryDatabase(serverPaginated ? { refresh: true } : {});
  }

  function buildCanonicalFromDbFetch(fetched, decoded) {
    return buildCanonicalFromDecoded(
      {
        ...decoded,
        warnings: [...(decoded.warnings || []), ...(fetched.warnings || [])]
      },
      {
        sourceType: 'database',
        audioId: fetched.audioId,
        recordId: fetched.recordId,
        fileName: fetched.fileName,
        displayName: fetched.dbMetadata?.name || fetched.fileName || fetched.recordId,
        subjectId: fetched.dbMetadata?.subjectId || null,
        recordedAt: fetched.dbMetadata?.recordedAt || null,
        dbMetadata: fetched.dbMetadata,
        importedAt: new Date().toISOString()
      }
    );
  }

  async function handleSelectDatabaseRecord(recordId) {
    const myLoadSeq = ++dbLoadSeq;
    try {
      store.setCognitive('VINCULANDO REGISTRO BD...', `Resolviendo correspondencia BASAL/POST para "${recordId}"...`);
      scheduleRender(true);

      const pairInfo = await resolveDatabasePairInfo(recordId);
      if (myLoadSeq !== dbLoadSeq) return null;

      // Limpiar siempre referencias BASAL/comparación previas para evitar contaminación entre selecciones
      store.clearComparison({ clearBaseline: true });
      universalSourceView?.closeDbDrawer();

      // CASO A: POST con correspondencia BASAL real verificada -> carga y comparación automática
      if (
        pairInfo?.status === PAIRING_STATUS.MATCHED &&
        pairInfo.basalRecordId &&
        pairInfo.basalRecordId !== recordId
      ) {
        const basalId = pairInfo.basalRecordId;
        const postId = recordId;
        const subj = pairInfo.descriptor?.subjectId || '--';
        const stim = pairInfo.descriptor?.stimulusId || '--';

        store.setCognitive(
          'CARGANDO PAR BASAL/POST...',
          `Vinculando automáticamente BASAL (${pairInfo.basalDescriptor?.fileName || basalId}) y POST (${pairInfo.descriptor?.fileName || postId}) [${subj} · ${stim}]...`
        );
        scheduleRender(true);

        const [basalFetched, postFetched] = await Promise.all([
          dbAdapter.fetchRecording(basalId),
          dbAdapter.fetchRecording(postId)
        ]);
        if (myLoadSeq !== dbLoadSeq) return null;

        const [basalDecoded, postDecoded] = await Promise.all([
          decodeAudioBuffer(basalFetched.arrayBuffer, {
            fileName: basalFetched.fileName,
            mimeType: basalFetched.mimeType
          }),
          decodeAudioBuffer(postFetched.arrayBuffer, {
            fileName: postFetched.fileName,
            mimeType: postFetched.mimeType
          })
        ]);
        if (myLoadSeq !== dbLoadSeq) return null;

        const basalCanonical = buildCanonicalFromDbFetch(basalFetched, basalDecoded);
        const postCanonical = buildCanonicalFromDbFetch(postFetched, postDecoded);

        // Validación previa estricta de identidad, sujeto, estímulo y checksum
        const preValidation = validateBasalPostPair({
          basalRecordId: basalId,
          postRecordId: postId,
          basalCanonical,
          postCanonical,
          pairMeta: pairInfo
        });

        if (!preValidation.validForComparison) {
          const blockMsg =
            preValidation.warnings.find((w) => w.severity === 'ERROR')?.message ||
            'Emparejamiento BASAL/POST bloqueado por validación de identidad.';
          store.setPairingInfo({
            ...pairInfo,
            status: PAIRING_STATUS.INVALID_SELF_MATCH,
            hasBasalMatch: false,
            basalRecordId: null,
            validation: preValidation,
            message: blockMsg
          });
          loadCanonicalIntoEngine(postCanonical, 0);
          store.setCognitive('VINCULACIÓN BLOQUEADA', blockMsg, blockMsg);
          readoutsView.syncButtonsAndIndicators();
          comparisonView?.sync();
          scheduleRender(true);
          return postCanonical;
        }

        // 1. Procesar BASAL por el motor DSP v1.4 único y fijar snapshot + STFT reales
        const basalRun = await runCanonicalThroughDspAndAnalyze(basalCanonical, 0);
        if (myLoadSeq !== dbLoadSeq) return null;
        store.setBaselineSnapshot(basalRun.snapshot, store.state.stft, basalCanonical);

        // 2. Procesar POST por el motor DSP v1.4 único (actualiza panel POST, FFT, carta vocálica y métricas)
        const postRun = await runCanonicalThroughDspAndAnalyze(postCanonical, 0);
        if (myLoadSeq !== dbLoadSeq) return null;

        // 3. Validación post-análisis (incluye vocal/formantes y calidad real sin inventar métricas)
        const postValidation = validateBasalPostPair({
          basalRecordId: basalId,
          postRecordId: postId,
          basalCanonical,
          postCanonical,
          basalSnapshot: basalRun.snapshot,
          postSnapshot: postRun.snapshot,
          pairMeta: pairInfo
        });

        const postClinicalTarget = describeRecordingClinicalTarget(
          pairInfo?.descriptor || postId,
          postFetched.fileName,
          {
            estimatedVowel:
              postRun.snapshot?.formants?.vowelEstimate ||
              postRun.snapshot?.formants?.estimatedVowel ||
              null,
            group: postFetched.dbMetadata?.group || null,
            pathology: postFetched.dbMetadata?.pathology || null,
            vowel: postFetched.dbMetadata?.vowel || null,
            corpus: postFetched.dbMetadata?.corpus || null
          }
        );

        store.setPairingInfo({
          ...pairInfo,
          basalFileName: basalFetched.fileName,
          postFileName: postFetched.fileName,
          basalMeta: basalFetched.dbMetadata,
          postMeta: postFetched.dbMetadata,
          clinicalTarget: postClinicalTarget,
          validation: postValidation,
          linkedAt: new Date().toISOString()
        });

        // 4. Ejecutar comparación científica y activar vista dual sincronizada inmediatamente
        const allowInterSubjectReference = isInterSubjectReferenceScope(pairInfo?.comparisonScope);
        const summary = executeBasalPostComparison(basalRun.snapshot, postRun.snapshot, {
          openDrawer: false,
          recordHistory: true,
          allowInterSubjectReference
        });
        updateDeviationScaleForSnapshot(postRun.snapshot, {
          recordId: postId,
          fileName: postFetched.fileName,
          pairingInfo: store.state.session.pairingInfo,
          metadata: postFetched.dbMetadata
        });
        store.setSpectrogramMode('dual');

        const pairTag = `${pairInfo.descriptor?.subjectId || '--'} · ${pairInfo.descriptor?.stimulusId || '--'}${pairInfo.descriptor?.micId ? ` · ${pairInfo.descriptor.micId}` : ''}`;
        const sessPair = `${pairInfo.basalDescriptor?.sessionLabel || 'BASAL'}→${pairInfo.descriptor?.sessionLabel || 'POST'}`;
        const cmpMsg = summary?.compact?.message || pairInfo.message;
        const cmpStatus = summary?.compact?.statusTag || `PAR AUTO · ${sessPair}`;
        const targetBadge = `[${postClinicalTarget.alterationLabel} · ${postClinicalTarget.displayUnit}]`;
        store.setCognitive(
          `${cmpStatus} (${sessPair})`,
          `${targetBadge} [PAR AUTO ${pairTag}] BASAL: ${basalFetched.fileName} ↔ POST: ${postFetched.fileName} · ${cmpMsg}`,
          `${targetBadge}\n${pairInfo.message}\nBASAL: ${basalId}\nPOST: ${postId}\n${summary?.compact?.tooltip || ''}`
        );

        readoutsView.syncButtonsAndIndicators();
        comparisonView?.sync();
        universalSourceView?.sync();
        scheduleRender(true);
        return postCanonical;
      }

      // CASO B: Sin correspondencia BASAL (es un registro BASAL B1/S01, falta B1, o sin par correlativo)
      // Nunca reutilizar referencias anteriores ni inventar datos
      store.setPairingInfo({
        ...pairInfo,
        linkedAt: new Date().toISOString()
      });

      const fetched = await dbAdapter.fetchRecording(recordId);
      if (myLoadSeq !== dbLoadSeq) return null;
      const decoded = await decodeAudioBuffer(fetched.arrayBuffer, {
        fileName: fetched.fileName,
        mimeType: fetched.mimeType
      });
      if (myLoadSeq !== dbLoadSeq) return null;

      const canonical = buildCanonicalFromDbFetch(fetched, decoded);
      let singleRun = null;
      const canAutoAnalyze =
        Number.isFinite(decoded.durationSeconds) &&
        decoded.durationSeconds >= VALIDITY_THRESHOLDS.MIN_RECORDING_SEC;

      if (canAutoAnalyze) {
        singleRun = await runCanonicalThroughDspAndAnalyze(canonical, 0);
        if (myLoadSeq !== dbLoadSeq) return null;
      } else {
        loadCanonicalIntoEngine(canonical, 0);
      }

      const singleClinicalTarget = describeRecordingClinicalTarget(
        pairInfo?.descriptor || recordId,
        fetched.fileName,
        {
          estimatedVowel:
            singleRun?.snapshot?.formants?.vowelEstimate ||
            singleRun?.snapshot?.formants?.estimatedVowel ||
            null,
          group: fetched.dbMetadata?.group || null,
          pathology: fetched.dbMetadata?.pathology || null,
          vowel: fetched.dbMetadata?.vowel || null,
          corpus: fetched.dbMetadata?.corpus || null
        }
      );

      store.setPairingInfo({
        ...store.state.session.pairingInfo,
        postFileName: fetched.fileName,
        postMeta: fetched.dbMetadata,
        clinicalTarget: singleClinicalTarget
      });

      if (singleRun) {
        updateDeviationScaleForSnapshot(singleRun.snapshot, {
          recordId,
          fileName: fetched.fileName,
          pairingInfo: store.state.session.pairingInfo,
          metadata: fetched.dbMetadata
        });
      } else {
        updateDeviationScaleForSnapshot(null);
      }

      const isBasalSelf = pairInfo?.status === PAIRING_STATUS.IS_BASAL;
      const statusBadge = isBasalSelf
        ? `BD · REGISTRO BASAL (${pairInfo.descriptor?.sessionLabel || 'B1'})`
        : 'BD · SIN CORRESPONDENCIA BASAL';
      const infoMsg =
        pairInfo?.message ||
        `[BD] ${fetched.fileName}: sin correspondencia BASAL real. No se reutilizan referencias anteriores ni se inventan datos.`;
      const singleTargetBadge = `[${singleClinicalTarget.alterationLabel} · ${singleClinicalTarget.displayUnit}]`;
      const autoHint = singleRun
        ? 'Análisis acústico automático completado (toma individual).'
        : `Duración (${Number(decoded.durationSeconds || 0).toFixed(2)} s) inferior al mínimo DSP (${VALIDITY_THRESHOLDS.MIN_RECORDING_SEC.toFixed(2)} s); cargada sin análisis automático.`;
      store.setCognitive(
        statusBadge,
        `${singleTargetBadge} ${infoMsg} ${autoHint}`,
        `${singleTargetBadge}\nRegistro: ${recordId}\nEstado de vinculación: ${pairInfo?.status || 'UNPAIRED'}\nMotivo: ${pairInfo?.reasonCode || 'NO_MATCH'}\n${infoMsg}\n${autoHint}`
      );
      readoutsView.syncButtonsAndIndicators();
      comparisonView?.sync();
      universalSourceView?.sync();
      scheduleRender(true);
      return canonical;
    } catch (err) {
      if (myLoadSeq !== dbLoadSeq) return null;
      const msg = err?.message || `Error al cargar registro "${recordId}" desde BD.`;
      store.setDatabaseState({ error: msg });
      universalSourceView?.showImportError(msg);
      store.setCognitive('ERROR BASE DE DATOS', msg, `${err?.code || 'DB_ERROR'}: ${msg}`);
      readoutsView.syncButtonsAndIndicators();
      comparisonView?.sync();
      scheduleRender(true);
      return null;
    }
  }

  function handleSegmentChange(startSec) {
    const canonical = store.state.source.canonicalAudio;
    if (!canonical) return;
    loadCanonicalIntoEngine(canonical, startSec);
  }

  function handleChannelPolicyChange(policy) {
    const canonical = store.state.source.canonicalAudio;
    if (!canonical) return;
    const updated = changeCanonicalChannelPolicy(canonical, policy);
    const curStart = store.state.source.activeSegmentStartSec || 0;
    loadCanonicalIntoEngine(updated, curStart);
  }

  universalSourceView = createUniversalSourceView(store, {
    onImportFile: handleImportFile,
    onSelectDbRecord: handleSelectDatabaseRecord,
    onRefreshDb: handleRefreshDatabase,
    onQueryDb: handleQueryDatabase,
    onSegmentChange: handleSegmentChange,
    onChannelPolicyChange: handleChannelPolicyChange
  });
  universalSourceView.init();

  comparisonView = createComparisonView(store, {
    onSetCurrentAsBasal: () => {
      triggerSetOrReplaceBaseline(Boolean(store.state.session.baselineSnapshot));
    },
    onClearComparison: ({ clearBaseline = true } = {}) => {
      store.clearComparison({ clearBaseline });
      const ev = interpretSystemEvent(clearBaseline ? 'BASELINE_CLEARED' : 'IDLE', {});
      store.setCognitive(
        clearBaseline ? ev.statusTag : 'COMPARACIÓN LIMPIADA',
        clearBaseline
          ? 'Comparación y BASAL limpiadas (historial preservado). Analice una toma para iniciar nueva BASAL.'
          : 'Comparación activa limpiada. Referencia BASAL e historial conservados.',
        ev.tooltip
      );
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
    },
    onSpectrogramModeChange: (mode) => {
      store.setSpectrogramMode(mode);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
    },
    onClose: () => {
      store.setComparisonDrawerOpen(false);
    },
    onToggleDrawer: (isOpen) => {
      store.setComparisonDrawerOpen(isOpen);
    }
  });
  comparisonView.init();

  // =========================================================================
  // BUCLE DE RENDERIZADO EN VIVO (60 fps durante ACQUIRING)
  // =========================================================================
  function startLiveRenderLoop() {
    if (rafLoopId !== null) return;
    const step = () => {
      if (store.state.system.status !== FSM_STATES.ACQUIRING) {
        rafLoopId = null;
        return;
      }
      renderAll({ forceReadouts: false });
      rafLoopId = requestAnimationFrame(step);
    };
    rafLoopId = requestAnimationFrame(step);
  }

  function stopLiveRenderLoop() {
    if (rafLoopId !== null) {
      cancelAnimationFrame(rafLoopId);
      rafLoopId = null;
    }
  }

  // =========================================================================
  // CAPTURA REAL DE MICRÓFONO (Conserva micCapture.js y pcmWorklet.js intactos)
  // =========================================================================
  const micCapture = createMicCapture({
    onState({ status, reason }) {
      store.state.audio.status = status;
      if (status === 'requesting') {
        store.setCognitive('SOLICITANDO MIC...', 'Esperando permiso de micrófono del navegador...');
        readoutsView.syncButtonsAndIndicators();
      } else if (status === 'stopped' && store.state.system.status === FSM_STATES.ACQUIRING) {
        finalizeAcquisitionStop(reason || 'user');
      }
    },

    onReady(info) {
      const w = ensureWorker();
      if (!w) {
        micCapture.stop('worker-error');
        return;
      }

      const sessionId = store.beginNewSession(info.sampleRate, {
        captureEngine: info.captureEngine,
        deviceLabel: info.deviceLabel,
        dspBypassVerified: info.dspBypassVerified,
        nonStandardSampleRate: !AUDIO_CONFIG.VERIFIED_SAMPLE_RATES.includes(Math.round(info.sampleRate)),
        bufferRef: micCapture.getAudioBuffer()
      });

      store.setCanonicalAudio(null);
      store.state.source.sourceType = 'microphone';
      spectrogramView.reset();

      w.postMessage({
        type: 'INIT',
        sessionId,
        sampleRate: info.sampleRate,
        deviceLabel: info.deviceLabel,
        dspBypassVerified: info.dspBypassVerified
      });

      store.setStatus(FSM_STATES.ACQUIRING);
      const hasBase = Boolean(store.state.session.baselineSnapshot);
      const ev = interpretSystemEvent('ACQUIRING', {
        sampleRate: info.sampleRate,
        hasBaseline: hasBase,
        dspBypassVerified: info.dspBypassVerified,
        captureEngine: info.captureEngine
      });
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      readoutsView.syncButtonsAndIndicators();
      universalSourceView.sync();
      startLiveRenderLoop();
    },

    onBlock(block) {
      if (store.state.system.status !== FSM_STATES.ACQUIRING) return;

      store.state.audio.recordedSamples = block.recordedSamples;
      store.state.audio.recordedDuration = block.recordedDuration;
      store.state.audio.rmsDbfs = block.rmsDbfs;
      store.state.audio.peakDbfs = block.peakDbfs;
      store.state.audio.noiseFloorDbfs = block.noiseFloorDbfs;
      store.state.audio.isClipping = block.isClipping;
      store.state.audio.sustainedClip = block.sustainedClip;
      store.state.audio.totalClippedSamples = block.totalClippedSamples;
      store.state.audio.maxConsecutiveClips = block.maxConsecutiveClips;
      store.state.capture.cursorTime = block.recordedDuration;
      store.syncLivePostDuration(block.recordedDuration);

      if (block.sustainedClip && performance.now() - lastClipNoticeTs > 1500) {
        lastClipNoticeTs = performance.now();
        const ev = interpretSystemEvent('CLIPPING', {
          totalClippedSamples: block.totalClippedSamples
        });
        store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      }

      if (worker && block.filteredChunk && block.filteredChunk.length > 0) {
        const chunkCopy = block.filteredChunk.slice();
        worker.postMessage(
          {
            type: 'STREAM_CHUNK',
            sessionId: store.state.capture.sessionId,
            samples: chunkCopy,
            rmsDbfs: block.rmsDbfs,
            noiseFloorDbfs: block.noiseFloorDbfs
          },
          [chunkCopy.buffer]
        );
      }
    },

    onComplete() {
      finalizeAcquisitionStop('buffer-full');
    },

    onDeviceLost(info) {
      finalizeAcquisitionStop('device-lost');
      const ev = interpretSystemEvent('ERROR_MIC', {
        code: 'DEVICE_LOST',
        message: `Micrófono desconectado (${info?.deviceLabel || 'entrada'}). Toma congelada en ${store.state.audio.recordedDuration.toFixed(2)} s.`
      });
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      scheduleRender(true);
    },

    onError(err) {
      stopLiveRenderLoop();
      store.state.audio.lastError = err;
      const evType = err?.code === 'INSECURE_CONTEXT' ? 'INSECURE_CONTEXT' : 'ERROR_MIC';
      const ev = interpretSystemEvent(evType, err || {});
      store.setStatus(FSM_STATES.ERROR, err);
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
    }
  });

  function finalizeAcquisitionStop(reason) {
    stopLiveRenderLoop();
    const hasAudio = store.state.audio.recordedDuration > 0;
    const nextStatus = hasAudio ? FSM_STATES.FROZEN : FSM_STATES.IDLE;
    store.setStatus(nextStatus);

    // Convergencia al Contrato PCM Canónico para captura de micrófono
    if (hasAudio && store.state.audio.bufferRef) {
      try {
        const micCanonical = buildCanonicalFromMicrophone(store.state.audio.bufferRef, {
          deviceLabel: store.state.audio.deviceLabel || 'Micrófono',
          dspBypassVerified: store.state.audio.dspBypassVerified,
          captureEngine: store.state.audio.captureEngine,
          recordedAt: new Date().toISOString()
        });
        store.setCanonicalAudio(micCanonical, 0, micCanonical.durationSeconds);
      } catch (err) {
        console.warn('[Main] Error construyendo CanonicalAudio de micrófono:', err);
      }
    }

    if (worker && hasAudio) {
      worker.postMessage({
        type: 'FLUSH',
        sessionId: store.state.capture.sessionId
      });
    }

    if (hasAudio && !pendingAnalyzeAfterFlush) {
      const ev = interpretSystemEvent('FROZEN', {
        recordedDuration: store.state.audio.recordedDuration,
        reason,
        hasBaseline: Boolean(store.state.session.baselineSnapshot)
      });
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
    } else if (!hasAudio) {
      const ev = interpretSystemEvent('IDLE', {});
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
    }

    readoutsView.syncButtonsAndIndicators();
    universalSourceView?.sync();
    scheduleRender(true);
  }

  // =========================================================================
  // EJECUCIÓN DE ANALIZAR (Opción A / C1 vía universalDspBridge)
  // =========================================================================
  function dispatchAnalyzeSegment() {
    const audio = store.state.audio;
    const buf = audio.bufferRef;

    if (!buf || audio.recordedDuration < VALIDITY_THRESHOLDS.MIN_RECORDING_SEC) {
      pendingBaselineAfterAnalyze = false;
      pendingReplaceBaseline = false;
      const ev = interpretSingleAnalysis(
        {
          segment: { durationSec: audio.recordedDuration, selectionMode: 'none' },
          metrics: {
            f0: { value: null, valid: false, reasonCode: 'RECORDING_TOO_SHORT' },
            jitter: { value: null, valid: false, reasonCode: 'RECORDING_TOO_SHORT' },
            shimmer: { value: null, valid: false, reasonCode: 'RECORDING_TOO_SHORT' },
            hnr: { value: null, valid: false, reasonCode: 'RECORDING_TOO_SHORT' },
            cpps: { value: null, valid: false, reasonCode: 'RECORDING_TOO_SHORT' }
          },
          diagnostics: { errors: ['RECORDING_TOO_SHORT'], warnings: [] },
          snapshot: null
        },
        Boolean(store.state.session.baselineSnapshot)
      );
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
      return;
    }

    const w = ensureWorker();
    if (!w) return;

    const req = buildAnalyzeSegmentRequest({
      store,
      canonicalAudio: store.state.source.canonicalAudio
    });

    if (!req.ok || !req.requestPayload) {
      pendingBaselineAfterAnalyze = false;
      pendingReplaceBaseline = false;
      store.setCognitive('ANÁLISIS NO DISPONIBLE', req.errorReason || 'No hay audio suficiente para analizar.');
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
      return;
    }

    store.state.capture.activeRequestId += 1;
    req.requestPayload.requestId = store.state.capture.activeRequestId;

    store.setStatus(FSM_STATES.ANALYZING);
    const ev = interpretSystemEvent('ANALYZING', {
      selectionMode: req.selection.selectionMode,
      startSec: req.selection.startSec,
      endSec: req.selection.endSec
    });
    store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
    readoutsView.syncButtonsAndIndicators();
    scheduleRender(true);

    w.postMessage(req.requestPayload, req.transferList);
  }

  // =========================================================================
  // INTERACCIÓN DE LOS 5 BOTONES ORIGINALES (100 % OPERATIVOS)
  // =========================================================================
  btnAcquire?.addEventListener('click', async () => {
    const status = store.state.system.status;
    if (status === FSM_STATES.ACQUIRING || status === FSM_STATES.ANALYZING) return;
    pendingAnalyzeAfterFlush = false;
    pendingBaselineAfterAnalyze = false;
    pendingReplaceBaseline = false;
    pendingCompareAfterAnalyze = false;
    await micCapture.start();
  });

  btnStop?.addEventListener('click', async () => {
    const status = store.state.system.status;
    if (status === FSM_STATES.ACQUIRING) {
      pendingAnalyzeAfterFlush = false;
      await micCapture.stop('user');
      finalizeAcquisitionStop('user');
    } else if (status === FSM_STATES.ANALYZING) {
      store.state.capture.activeRequestId += 1;
      pendingBaselineAfterAnalyze = false;
      pendingReplaceBaseline = false;
      store.setStatus(store.state.audio.recordedDuration > 0 ? FSM_STATES.FROZEN : FSM_STATES.IDLE);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
    }
  });

  btnFFT?.addEventListener('click', () => {
    store.state.ui.showEnvelope = !store.state.ui.showEnvelope;
    readoutsView.syncButtonsAndIndicators();
    scheduleRender(true);
  });

  btnAnalyze?.addEventListener('click', async () => {
    const status = store.state.system.status;
    if (status === FSM_STATES.ANALYZING) return;

    if (status === FSM_STATES.ACQUIRING) {
      pendingAnalyzeAfterFlush = true;
      await micCapture.stop('analyze');
      finalizeAcquisitionStop('analyze');
      return;
    }

    dispatchAnalyzeSegment();
  });

  function triggerSetOrReplaceBaseline(isReplace) {
    const curSnap = store.state.session.currentSnapshot;
    const hasAudio = store.state.audio.recordedDuration >= VALIDITY_THRESHOLDS.MIN_RECORDING_SEC;

    if (!hasAudio) {
      store.setCognitive(
        'SIN SEÑAL GRABADA',
        'Capture o cargue al menos 0.80 s de voz sostenida antes de fijar la referencia BASAL.'
      );
      scheduleRender(true);
      return;
    }

    if (curSnap && curSnap.takeId === store.state.capture.sessionId) {
      if (curSnap.quality?.grade === 'INVALID') {
        store.setCognitive(
          'BASAL NO FIJADA',
          'La toma actual es inválida por calidad de señal. Repita o seleccione otra toma antes de fijar BASAL.'
        );
        scheduleRender(true);
        return;
      }
      store.setBaselineSnapshot(curSnap, store.state.stft, store.state.source.canonicalAudio);
      store.state.ui.compareMode = true;
      readoutsView.flashFftPane();
      const ev = interpretSystemEvent(isReplace ? 'BASELINE_UPDATED' : 'BASELINE_SET', {
        snapshot: curSnap,
        vowel: curSnap.formants?.estimatedVowel ?? null,
        cppsDb: curSnap.perturbation?.cppsDb ?? null
      });
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      readoutsView.syncButtonsAndIndicators();
      comparisonView?.sync();
      scheduleRender(true);
      return;
    }

    pendingBaselineAfterAnalyze = true;
    pendingReplaceBaseline = isReplace;
    pendingCompareAfterAnalyze = false;
    if (store.state.system.status === FSM_STATES.ACQUIRING) {
      pendingAnalyzeAfterFlush = true;
      micCapture.stop('baseline').then(() => finalizeAcquisitionStop('baseline'));
    } else {
      dispatchAnalyzeSegment();
    }
  }

  function handleCompareAction() {
    const base = store.state.session.baselineSnapshot;
    if (!base) {
      triggerSetOrReplaceBaseline(false);
      return;
    }

    const curSnap = store.state.session.currentSnapshot;
    const curSessionId = store.state.capture.sessionId;
    const hasAudio = store.state.audio.recordedDuration >= VALIDITY_THRESHOLDS.MIN_RECORDING_SEC;

    // Caso 1: Ya existe una segunda toma analizada distinta a BASAL -> ejecutar/mostrar RESULTADOS DE COMPARACIÓN
    if (curSnap && curSnap.takeId !== base.takeId) {
      executeBasalPostComparison(base, curSnap, { openDrawer: true, recordHistory: true });
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
      return;
    }

    // Caso 2: Hay una segunda toma cargada aún sin analizar -> analizar automáticamente y abrir RESULTADOS DE COMPARACIÓN
    if (curSessionId !== base.takeId && hasAudio) {
      pendingCompareAfterAnalyze = true;
      pendingBaselineAfterAnalyze = false;
      pendingReplaceBaseline = false;
      if (store.state.system.status === FSM_STATES.ACQUIRING) {
        pendingAnalyzeAfterFlush = true;
        micCapture.stop('compare').then(() => finalizeAcquisitionStop('compare'));
      } else {
        dispatchAnalyzeSegment();
      }
      return;
    }

    // Caso 3: Solo existe la toma BASAL -> mantener BASAL activa y abrir panel con guía clara
    store.state.ui.compareMode = true;
    const ev = interpretSystemEvent('BASELINE_SET', {
      snapshot: base,
      vowel: base.formants?.estimatedVowel ?? null,
      cppsDb: base.perturbation?.cppsDb ?? null
    });
    store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
    store.setComparisonDrawerOpen(true);
    comparisonView?.open();
    readoutsView.syncButtonsAndIndicators();
    scheduleRender(true);
  }

  btnCompare?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.shiftKey || e.altKey) return;
    compareLongPressFired = false;
    clearTimeout(compareLongPressTimer);
    compareLongPressTimer = setTimeout(() => {
      compareLongPressFired = true;
      triggerSetOrReplaceBaseline(Boolean(store.state.session.baselineSnapshot));
    }, UI_CONFIG.LONG_PRESS_COMPARE_MS);
  });

  const cancelLongPress = () => {
    clearTimeout(compareLongPressTimer);
    compareLongPressTimer = null;
  };
  btnCompare?.addEventListener('pointerup', cancelLongPress);
  btnCompare?.addEventListener('pointerleave', cancelLongPress);
  btnCompare?.addEventListener('pointercancel', cancelLongPress);

  btnCompare?.addEventListener('click', (e) => {
    if (compareLongPressFired) {
      compareLongPressFired = false;
      return;
    }

    if (e.altKey) {
      store.clearComparison({ clearBaseline: true });
      const ev = interpretSystemEvent('BASELINE_CLEARED', {});
      store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
      return;
    }

    if (e.shiftKey) {
      triggerSetOrReplaceBaseline(Boolean(store.state.session.baselineSnapshot));
      return;
    }

    handleCompareAction();
  });

  // =========================================================================
  // SELECTOR ÚNICO DE ARMÓNICOS VISIBLES Y CONTROLES DE ESCALA TEMPORAL DINÁMICA
  // =========================================================================
  function resolveActiveTimeTarget() {
    const mode = spectrogramView?.getEffectiveMode?.() || store.state.ui.spectrogramMode || 'single';
    if (mode === 'basal') return 'basal';
    if (mode === 'dual' && store.state.capture.basalTimeScale?.totalDurationSec > 0) {
      return 'both';
    }
    return 'post';
  }

  function applyTimeControl(action, payload = {}) {
    const target = payload.target || resolveActiveTimeTarget();
    store.updateTimeScale(action, { ...payload, target });
    scheduleRender(true);
  }

  harmonicsSelect?.addEventListener('change', () => {
    const selected = Number(harmonicsSelect.value);
    if (store.setVisibleHarmonics(selected)) {
      scheduleRender(true);
    }
  });

  btnFreqFull?.addEventListener('click', () => {
    const nextMode = store.state.ui.freqScaleMode === 'full' ? 'harmonic' : 'full';
    if (store.setFreqScaleMode(nextMode)) {
      scheduleRender(true);
    }
  });

  btnTimeAuto?.addEventListener('click', () => {
    applyTimeControl('auto');
  });

  btnTimeZoomIn?.addEventListener('click', () => {
    const target = resolveActiveTimeTarget();
    const anchor = target === 'basal' ? store.state.capture.basalCursorTime : store.state.capture.cursorTime;
    applyTimeControl('zoomIn', {
      target,
      anchorSec: target === 'both' ? null : anchor
    });
  });

  btnTimeZoomOut?.addEventListener('click', () => {
    const target = resolveActiveTimeTarget();
    const anchor = target === 'basal' ? store.state.capture.basalCursorTime : store.state.capture.cursorTime;
    applyTimeControl('zoomOut', {
      target,
      anchorSec: target === 'both' ? null : anchor
    });
  });

  btnTimeFitSel?.addEventListener('click', () => {
    applyTimeControl('fitSelection');
  });

  btnTimePanLeft?.addEventListener('click', () => {
    const target = resolveActiveTimeTarget();
    const ts =
      target === 'basal'
        ? store.state.capture.basalTimeScale
        : store.state.capture.postTimeScale;
    const span = Math.max(0.05, (ts?.viewEndSec || 0) - (ts?.viewStartSec || 0));
    applyTimeControl('panDelta', { target, deltaSec: -span * 0.25 });
  });

  btnTimePanRight?.addEventListener('click', () => {
    const target = resolveActiveTimeTarget();
    const ts =
      target === 'basal'
        ? store.state.capture.basalTimeScale
        : store.state.capture.postTimeScale;
    const span = Math.max(0.05, (ts?.viewEndSec || 0) - (ts?.viewStartSec || 0));
    applyTimeControl('panDelta', { target, deltaSec: span * 0.25 });
  });

  timePanSlider?.addEventListener('input', () => {
    const raw = Number(timePanSlider.value);
    const max = Number(timePanSlider.max) || 1000;
    const ratio = Number.isFinite(raw) && max > 0 ? Math.max(0, Math.min(1, raw / max)) : 0;
    applyTimeControl('panRatio', { ratio });
  });

  btnTimeReset?.addEventListener('click', () => {
    applyTimeControl('restore', { target: 'both' });
  });

  // Redibujar todas las vistas ante zoom o movimiento de cursor (BASAL o POST)
  const unsubTimeScale = store.on('timescale:changed', () => {
    scheduleRender(true);
  });
  const unsubCursor = store.on('cursor:moved', () => {
    scheduleRender(true);
  });

  // =========================================================================
  // RESIZE OBSERVER COALESCIDO POR rAF, ADAPTACIÓN RESPONSIVA Y LIMPIEZA
  // =========================================================================
  const handleViewportResize = () => scheduleRender(true);
  const ro = new ResizeObserver(handleViewportResize);
  const appShellEl = document.querySelector('.app-shell');
  const mainGridEl = document.querySelector('.main-grid');
  if (appShellEl) ro.observe(appShellEl);
  if (mainGridEl) ro.observe(mainGridEl);
  if (cSpec?.parentElement) ro.observe(cSpec.parentElement);
  if (cFFT?.parentElement) ro.observe(cFFT.parentElement);
  if (cVowel?.parentElement) ro.observe(cVowel.parentElement);
  if (cWave?.parentElement) ro.observe(cWave.parentElement);

  window.addEventListener('resize', handleViewportResize, { passive: true });
  window.visualViewport?.addEventListener('resize', handleViewportResize, { passive: true });

  const cleanup = () => {
    stopLiveRenderLoop();
    unsubTimeScale?.();
    unsubCursor?.();
    ro.disconnect();
    window.removeEventListener('resize', handleViewportResize);
    window.visualViewport?.removeEventListener('resize', handleViewportResize);
    universalSourceView?.destroy();
    comparisonView?.destroy();
    micCapture.destroy();
    if (worker) {
      worker.terminate();
      worker = null;
    }
  };
  window.addEventListener('pagehide', cleanup);
  window.addEventListener('beforeunload', cleanup);

  // =========================================================================
  // GUARDA DE CONTEXTO SEGURO Y ARRANQUE LIMPIO EN IDLE
  // =========================================================================
  if (!window.isSecureContext || window.location.protocol === 'file:') {
    const ev = interpretSystemEvent('INSECURE_CONTEXT', {});
    store.setStatus(FSM_STATES.ERROR, { code: 'INSECURE_CONTEXT', message: ev.message });
    store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
  } else {
    const ev = interpretSystemEvent('IDLE', {});
    store.setStatus(FSM_STATES.IDLE);
    store.setCognitive(ev.statusTag, ev.message, ev.tooltip);
  }

  readoutsView.syncButtonsAndIndicators();
  universalSourceView.sync();
  renderAll({ forceReadouts: true });

  // Detección automática no bloqueante de carpeta local `data base/` servida por server.mjs
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    const localDbProvider = createLocalFolderDatabaseProvider();
    localDbProvider
      .probe(false)
      .then((probeInfo) => {
        if (probeInfo && probeInfo.connected && !dbAdapter.getProvider()) {
          dbAdapter.setProvider(localDbProvider);
          handleQueryDatabase({ group: 'all', search: '', offset: 0, limit: 50 });
        }
      })
      .catch(() => {
        // Si no existe carpeta local o no hay backend /api/db, permanece en modo unconfigured
      });
  }

  // API pública local para conectar proveedor real de BD y automatización QA/Praat
  window.__VOICE_APP__ = Object.freeze({
    getState: () => store.state,
    getDatabaseConnectionInfo: () => dbAdapter.getConnectionInfo(),
    async setDatabaseProvider(provider) {
      dbAdapter.setProvider(provider);
      return await handleRefreshDatabase();
    },
    importAudioFile: handleImportFile,
    async importArrayBuffer(arrayBuffer, descriptor = {}) {
      const imported = await importAudioArrayBuffer(arrayBuffer, descriptor);
      const canonical = buildCanonicalFromDecoded(imported, {
        sourceType: descriptor.sourceType || 'file',
        fileName: imported.fileName,
        displayName: descriptor.displayName || imported.fileName,
        mimeType: imported.mimeType
      });
      loadCanonicalIntoEngine(canonical, descriptor.segmentStartSec || 0);
      return canonical;
    },
    loadDatabaseRecord: handleSelectDatabaseRecord,
    resolveBasalPair: resolveDatabasePairInfo,
    getPairingInfo: () => store.state.session.pairingInfo,
    setSegmentStart: handleSegmentChange,
    setChannelPolicy: handleChannelPolicyChange,
    compareNow: handleCompareAction,
    setCurrentAsBasal: () => triggerSetOrReplaceBaseline(Boolean(store.state.session.baselineSnapshot)),
    clearComparison: (opts) => {
      store.clearComparison(opts);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
    },
    setSpectrogramMode: (mode) => {
      store.setSpectrogramMode(mode);
      readoutsView.syncButtonsAndIndicators();
      scheduleRender(true);
    },
    openComparisonDrawer: () => {
      store.setComparisonDrawerOpen(true);
      comparisonView?.open();
    },
    closeComparisonDrawer: () => {
      store.setComparisonDrawerOpen(false);
      comparisonView?.close();
    },
    setVisibleHarmonics: (n) => {
      const ok = store.setVisibleHarmonics(n);
      if (ok) scheduleRender(true);
      return ok;
    },
    setFreqScaleMode: (mode) => {
      const ok = store.setFreqScaleMode(mode);
      if (ok) scheduleRender(true);
      return ok;
    },
    getAdaptiveFreqRange: (target = 'post') => store.getAdaptiveFreqRange(target),
    updateTimeScale: (action, payload = {}) => {
      const res = store.updateTimeScale(action, payload);
      scheduleRender(true);
      return res;
    },
    getTimeScales: () => ({
      post: { ...store.state.capture.postTimeScale },
      basal: { ...store.state.capture.basalTimeScale }
    }),
    injectOfflineAudio(samplesFloat32, sampleRate = 48000, label = 'WAV/Test') {
      const buf = createVoiceAudioBuffer(sampleRate, AUDIO_CONFIG.DURATION_SEC);
      const step = AUDIO_CONFIG.WORKLET_BLOCK_SIZE;
      for (let off = 0; off < samplesFloat32.length; off += step) {
        const sub = samplesFloat32.subarray(off, Math.min(samplesFloat32.length, off + step));
        const blk = buf.appendBlock(sub);
        if (blk.isFull) break;
      }
      const canonical = buildCanonicalFromMicrophone(buf, {
        deviceLabel: label,
        dspBypassVerified: true,
        captureEngine: 'offline-injection',
        recordedAt: new Date().toISOString()
      });
      loadCanonicalIntoEngine(canonical, 0);
      return true;
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp, { once: true });
} else {
  initApp();
}

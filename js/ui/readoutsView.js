/**
 * Gestor de lecturas DOM sincronizadas (0 innerHTML tras init, pool fijo de 11 filas H1-H11,
 * visibilidad dinámica H1..HN, barra de escala temporal, throttling a 80 ms durante adquisición en vivo,
 * estados '--', deltas compactos y avisos).
 * Plan Maestro v1.4 — Agente 6 (Interfaz y Visualización).
 */
import {
  FSM_STATES,
  AUDIO_CONFIG,
  AUDIO_FORMATS,
  SPECTRAL_CONFIG,
  SOURCE_TYPES,
  IAF_CONFIG,
  UI_CONFIG
} from '../config/constants.js';
import { summarizeProvenanceShort } from '../audio/audioMetadata.js';
import {
  ACOUSTIC_ANALYSIS_MODES,
  PERTURBATION_SUSTAINED_ONLY_METRICS,
  resolveAcousticAnalysisMode
} from '../audio/basalPostLinker.js';
import { hzToNote } from './canvasUtils.js';

const PARAM_DEFS = Object.freeze([
  { key: 'f0', baseLabel: 'F0', decimals: 1, valId: 'val-f0', cellId: 'cell-f0' },
  { key: 'jitter', baseLabel: 'Jitter', decimals: 2, valId: 'val-jitter', cellId: 'cell-jitter' },
  { key: 'shimmer', baseLabel: 'Shimmer', decimals: 2, valId: 'val-shimmer', cellId: 'cell-shimmer' },
  { key: 'hnr', baseLabel: 'HNR', decimals: 1, valId: 'val-hnr', cellId: 'cell-hnr' },
  { key: 'cpps', baseLabel: 'CPPS', decimals: 1, valId: 'val-cpps', cellId: 'cell-cpps' }
]);

function setTextIfChanged(el, text) {
  if (!el) return;
  const next = String(text);
  if (el.textContent !== next) {
    el.textContent = next;
  }
}

function setTitleIfChanged(el, title) {
  if (!el) return;
  const next = String(title || '');
  if (el.title !== next) {
    el.title = next;
  }
}

function truncateText(text, maxChars) {
  const s = String(text || '');
  if (s.length <= maxChars) return s;
  return s.slice(0, Math.max(1, maxChars - 1)) + '…';
}

function formatSecCompact(sec) {
  const v = Number.isFinite(sec) && sec > 0 ? sec : 0;
  return `${v.toFixed(1)} s`;
}

function formatTimeRange(startSec, endSec) {
  const s = Number.isFinite(startSec) && startSec >= 0 ? startSec : 0;
  const e = Number.isFinite(endSec) && endSec >= s ? endSec : s;
  const span = e - s;
  const dec = span > 0 && span < 0.5 ? 2 : 1;
  return `${s.toFixed(dec)}–${e.toFixed(dec)} s`;
}

function getSourceShortTag(sourceType) {
  if (sourceType === SOURCE_TYPES.DATABASE) return '[BD]';
  if (sourceType === SOURCE_TYPES.FILE) return '[ARCHIVO]';
  return '[MIC]';
}

function formatCompactAudioFormat(canonicalAudio) {
  const rawFmt = String(
    canonicalAudio?.originalFormat || canonicalAudio?.format || ''
  )
    .trim()
    .toLowerCase();
  const bitDepth =
    Number.isFinite(canonicalAudio?.bitDepth) && canonicalAudio.bitDepth > 0
      ? Math.round(canonicalAudio.bitDepth)
      : null;
  const isLossy = Boolean(canonicalAudio?.isLossy);

  switch (rawFmt) {
    case AUDIO_FORMATS.WAV_PCM:
      return bitDepth ? `WAV ${bitDepth}b` : 'WAV';
    case AUDIO_FORMATS.WAV_FLOAT:
      return bitDepth ? `WAV F${bitDepth}` : 'WAV FLOAT';
    case AUDIO_FORMATS.AIFF:
      return bitDepth ? `AIFF ${bitDepth}b` : 'AIFF';
    case AUDIO_FORMATS.FLAC:
      return bitDepth ? `FLAC ${bitDepth}b` : 'FLAC';
    case AUDIO_FORMATS.MP3:
      return 'MP3 (LOSSY)';
    case AUDIO_FORMATS.M4A_AAC:
      return 'M4A/AAC (LOSSY)';
    case AUDIO_FORMATS.OGG_VORBIS:
      return 'OGG (LOSSY)';
    case AUDIO_FORMATS.OGG_OPUS:
      return 'OPUS (LOSSY)';
    case AUDIO_FORMATS.WEBM_OPUS:
      return 'WEBM (LOSSY)';
    case AUDIO_FORMATS.PCM_LIVE:
      return 'PCM 32b';
    default: {
      if (rawFmt && rawFmt !== AUDIO_FORMATS.UNKNOWN) {
        const up = rawFmt.toUpperCase();
        return isLossy ? `${up} (LOSSY)` : up;
      }
      const codec =
        typeof canonicalAudio?.codec === 'string' &&
        canonicalAudio.codec.trim() &&
        canonicalAudio.codec !== 'unknown'
          ? canonicalAudio.codec.trim().toUpperCase()
          : '';
      if (codec) {
        return isLossy ? `${codec} (LOSSY)` : codec;
      }
      return isLossy ? 'AUDIO (LOSSY)' : 'PCM';
    }
  }
}

function unwrapNumeric(val) {
  if (Number.isFinite(val)) return val;
  if (val && typeof val === 'object') {
    if (val.valid === false) return null;
    if (Number.isFinite(val.delta)) return val.delta;
    if (Number.isFinite(val.value)) return val.value;
    if (Number.isFinite(val.diff)) return val.diff;
  }
  return null;
}

function formatCompactDelta(key, report, baseline, current) {
  if (Array.isArray(report?.rows)) {
    const matchedRow = report.rows.find(
      (r) => r && String(r.key || '').toLowerCase() === key
    );
    if (matchedRow && matchedRow.valid === false) {
      return '';
    }
  }
  const d = report?.deltas || report?.report?.deltas || report?.metrics || null;

  if (key === 'f0') {
    let st = unwrapNumeric(d?.deltaF0St ?? d?.f0St ?? d?.f0Semitones ?? d?.f0);
    if (st === null) {
      const curF0 = unwrapNumeric(current?.f0?.meanHz ?? current?.f0?.medianHz);
      const baseF0 = unwrapNumeric(baseline?.f0?.meanHz ?? baseline?.f0?.medianHz);
      if (curF0 !== null && baseF0 !== null && baseF0 > 0 && curF0 > 0) {
        st = 12 * Math.log2(curF0 / baseF0);
      }
    }
    if (st !== null) {
      const sign = st >= 0 ? '+' : '';
      return `(${sign}${st.toFixed(1)} st)`;
    }
    return '';
  }

  if (key === 'jitter') {
    let val = unwrapNumeric(d?.jitterPp ?? d?.deltaJitterPp ?? d?.jitterLocalPct ?? d?.jitterPct ?? d?.jitter);
    if (val === null) {
      const curV = unwrapNumeric(current?.perturbation?.jitterLocalPct);
      const baseV = unwrapNumeric(baseline?.perturbation?.jitterLocalPct);
      if (curV !== null && baseV !== null) val = curV - baseV;
    }
    if (val !== null) {
      const sign = val >= 0 ? '+' : '';
      return `(${sign}${val.toFixed(2)}%)`;
    }
    return '';
  }

  if (key === 'shimmer') {
    let val = unwrapNumeric(d?.shimmerPp ?? d?.deltaShimmerPp ?? d?.shimmerLocalPct ?? d?.shimmerPct ?? d?.shimmer);
    if (val === null) {
      const curV = unwrapNumeric(current?.perturbation?.shimmerLocalPct);
      const baseV = unwrapNumeric(baseline?.perturbation?.shimmerLocalPct);
      if (curV !== null && baseV !== null) val = curV - baseV;
    }
    if (val !== null) {
      const sign = val >= 0 ? '+' : '';
      return `(${sign}${val.toFixed(2)}%)`;
    }
    return '';
  }

  if (key === 'hnr') {
    let val = unwrapNumeric(d?.hnrDb ?? d?.deltaHnrDb ?? d?.hnr);
    if (val === null) {
      const curV = unwrapNumeric(current?.perturbation?.hnrDb);
      const baseV = unwrapNumeric(baseline?.perturbation?.hnrDb);
      if (curV !== null && baseV !== null) val = curV - baseV;
    }
    if (val !== null) {
      const sign = val >= 0 ? '+' : '';
      return `(${sign}${val.toFixed(1)} dB)`;
    }
    return '';
  }

  if (key === 'cpps') {
    let val = unwrapNumeric(d?.cppsDb ?? d?.deltaCppsDb ?? d?.cpps);
    if (val === null) {
      const curV = unwrapNumeric(current?.perturbation?.cppsDb);
      const baseV = unwrapNumeric(baseline?.perturbation?.cppsDb);
      if (curV !== null && baseV !== null) val = curV - baseV;
    }
    if (val !== null) {
      const sign = val >= 0 ? '+' : '';
      return `(${sign}${val.toFixed(1)} dB)`;
    }
    return '';
  }

  return '';
}

/**
 * @param {ReturnType<import('../state/store.js').createStore>} store
 */
export function createReadoutsView(store) {
  let dom = null;
  let harmonicRows = [];
  let initialized = false;
  let lastUpdateTs = -Infinity;
  let pulseTimerId = null;
  let flashTimerId = null;

  function queryDom() {
    const byId = (id) => document.getElementById(id);

    const paramMap = {};
    for (let i = 0; i < PARAM_DEFS.length; i++) {
      const def = PARAM_DEFS[i];
      const cell = byId(def.cellId);
      paramMap[def.key] = {
        def,
        val: byId(def.valId),
        cell,
        label: cell ? cell.querySelector('.param-cell__label') : null
      };
    }

    const metaFs = byId('meta-fs');
    const metaContainer = !metaFs ? document.querySelector('.top-bar__meta') : null;
    const metaFsTextNode =
      metaContainer && metaContainer.firstChild && metaContainer.firstChild.nodeType === 3
        ? metaContainer.firstChild
        : null;
    const metaSource = byId('meta-source') || document.querySelector('.top-bar__meta strong');
    const specSubLabel = byId('spec-sub-label') || document.querySelector('.spectral-pane--left .panel__sub');
    const controlBarNote = byId('control-bar-note') || document.querySelector('.control-bar__note');

    return {
      statTime: byId('stat-time'),
      statPitch: byId('stat-pitch'),
      statMeanPitch: byId('stat-mean-pitch'),
      readFR1: byId('read-fr1'),
      readFR2: byId('read-fr2'),
      vowelChartSub: byId('vowel-chart-sub'),
      harmTbody: byId('harmonics-tbody'),
      cogMsg: byId('cog-msg'),
      cogStatus: byId('cog-status'),
      acqIndicator: byId('acq-indicator'),
      acqIndicatorText: byId('acq-indicator-text'),
      fftSubLabel: byId('fft-sub-label'),
      paneFft: byId('pane-fft'),
      btnAcquire: byId('btn-acquire'),
      btnStop: byId('btn-stop'),
      btnFFT: byId('btn-fft'),
      btnAnalyze: byId('btn-analyze'),
      btnCompare: byId('btn-compare'),
      metaFs,
      metaFsTextNode,
      metaRange: byId('meta-range'),
      metaSource,
      specTitleLabel: byId('spec-title-label'),
      specSubLabel,
      harmSubLabel: byId('harm-sub-label'),
      waveformRangeLabel: byId('waveform-range-label'),
      harmonicsSelect: byId('harmonics-select'),
      btnFreqFull: byId('btn-freq-full'),
      btnTimeAuto: byId('btn-time-auto'),
      btnTimeZoomIn: byId('btn-time-zoom-in'),
      btnTimeZoomOut: byId('btn-time-zoom-out'),
      btnTimeFitSel: byId('btn-time-fit-sel'),
      btnTimePanLeft: byId('btn-time-pan-left'),
      timePanSlider: byId('time-pan-slider'),
      btnTimePanRight: byId('btn-time-pan-right'),
      btnTimeReset: byId('btn-time-reset'),
      timeScaleReadout: byId('time-scale-readout'),
      controlBarNote,
      params: paramMap
    };
  }

  function getVisibleHarmonicsCount(maxCount) {
    const cap =
      Number.isFinite(maxCount) && maxCount > 0
        ? maxCount
        : harmonicRows.length || SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS || 11;
    const raw = Number(
      store.state.ui?.visibleHarmonics ??
      SPECTRAL_CONFIG.DEFAULT_VISIBLE_HARMONICS ??
      4
    );
    const val = Number.isFinite(raw) ? Math.round(raw) : 4;
    return Math.max(1, Math.min(cap, val));
  }

  function initHarmonicsPool() {
    const tbody = dom?.harmTbody;
    if (!tbody) return;

    // Crea una única vez las 11 filas H1..H11 sin usar innerHTML
    tbody.replaceChildren();
    harmonicRows = [];
    const frag = document.createDocumentFragment();
    const count = SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS || 11;
    const visibleH = getVisibleHarmonicsCount(count);

    for (let k = 1; k <= count; k++) {
      const tr = document.createElement('tr');
      tr.hidden = k > visibleH;

      const idTd = document.createElement('td');
      idTd.className = 'h-id';
      idTd.textContent = `H${k}`;

      const basalFreqTd = document.createElement('td');
      basalFreqTd.className = 'num';
      basalFreqTd.style.color = '#c4b5fd';
      basalFreqTd.textContent = '--';

      const basalDbTd = document.createElement('td');
      basalDbTd.className = 'num';
      basalDbTd.style.color = '#a78bfa';
      basalDbTd.textContent = '--';

      const freqTd = document.createElement('td');
      freqTd.className = 'num';
      freqTd.textContent = '--';

      const dbTd = document.createElement('td');
      dbTd.className = 'num h-db';
      dbTd.textContent = '--';

      tr.appendChild(idTd);
      tr.appendChild(basalFreqTd);
      tr.appendChild(basalDbTd);
      tr.appendChild(freqTd);
      tr.appendChild(dbTd);
      frag.appendChild(tr);

      harmonicRows.push({ tr, idTd, basalFreqTd, basalDbTd, freqTd, dbTd });
    }

    tbody.appendChild(frag);
  }

  function init() {
    dom = queryDom();
    initHarmonicsPool();
    initialized = true;
    syncButtonsAndIndicators();
    update(performance.now(), { force: true });
  }

  function readCursorTrackData() {
    const stft = store.state.stft;
    if (!stft || stft.frameCount <= 0 || store.state.audio.recordedDuration <= 0 || stft.hopSec <= 0) {
      return null;
    }
    const idx = Math.max(
      0,
      Math.min(stft.frameCount - 1, Math.round(store.state.capture.cursorTime / stft.hopSec))
    );
    const isVoiced = stft.voicedTrack[idx] === 1;
    const f0 = isVoiced && stft.f0Track[idx] > 0 ? stft.f0Track[idx] : null;
    const f1 = isVoiced && stft.f1Track[idx] > 0 ? stft.f1Track[idx] : null;
    const f2 = isVoiced && stft.f2Track[idx] > 0 ? stft.f2Track[idx] : null;
    return { idx, isVoiced, f0, f1, f2, stft };
  }

  function buildMetaSourceInfo({ isError, hasClipWarn, fs }) {
    const { system, audio } = store.state;
    const source = store.state.source || null;
    const canonicalAudio = source?.canonicalAudio || null;
    const sourceType =
      canonicalAudio?.sourceType || source?.sourceType || SOURCE_TYPES.MICROPHONE;

    if (isError) {
      return {
        text: 'ERROR AUDIO',
        title: system.error?.message || 'Error en adquisición o decodificación de audio.'
      };
    }

    if (fs <= 0 && !canonicalAudio) {
      return {
        text: 'VOZ REAL · EN ESPERA',
        title: 'Sistema en espera de captura por micrófono, archivo o base de datos.'
      };
    }

    if (hasClipWarn) {
      return {
        text: 'ALERTA CLIPPING',
        title: 'Saturación / clipping detectado en la señal de audio activa.'
      };
    }

    if (sourceType === SOURCE_TYPES.FILE || sourceType === SOURCE_TYPES.DATABASE) {
      const prefix = sourceType === SOURCE_TYPES.DATABASE ? 'BD' : 'ARCHIVO';
      const fmtTag = formatCompactAudioFormat(canonicalAudio);
      const text = `${prefix} · ${fmtTag}`;
      const title = canonicalAudio ? summarizeProvenanceShort(canonicalAudio) : text;
      return { text, title };
    }

    if (!audio.dspBypassVerified) {
      return {
        text: 'MIC REAL · DSP NAV.',
        title: 'Micrófono real con procesamiento DSP del navegador activo.'
      };
    }

    return {
      text: 'MICRÓFONO REAL',
      title: audio.deviceLabel
        ? `Micrófono real: ${audio.deviceLabel}`
        : 'Micrófono real sin procesamiento destructivo.'
    };
  }

  function buildControlBarNoteInfo() {
    const { system, audio, session, ui } = store.state;
    const source = store.state.source || null;
    const canonicalAudio = source?.canonicalAudio || null;
    const sourceType =
      canonicalAudio?.sourceType || source?.sourceType || SOURCE_TYPES.MICROPHONE;
    const originTag = getSourceShortTag(sourceType);
    const chCount = Number.isFinite(canonicalAudio?.channelCount)
      ? canonicalAudio.channelCount
      : 1;
    const chPart = chCount > 1 ? ` ${chCount}ch` : '';
    const fs =
      system.sampleRate ||
      audio.sampleRate ||
      canonicalAudio?.originalSampleRate ||
      0;

    let originPart;
    if (system.status === FSM_STATES.ERROR) {
      originPart = `${originTag}${chPart} ERROR`;
    } else if (sourceType === SOURCE_TYPES.MICROPHONE) {
      originPart =
        !audio.dspBypassVerified && fs > 0
          ? `${originTag} DSP NAV.`
          : `${originTag} DSP REAL`;
    } else {
      originPart = `${originTag}${chPart}`;
    }

    let basalPart = 'BASAL: NO FIJADA';
    const baseSnap = session.baselineSnapshot;
    if (baseSnap) {
      const baseSourceType =
        baseSnap.provenance?.sourceType ||
        baseSnap.sourceType ||
        SOURCE_TYPES.MICROPHONE;
      const baseDiffers = baseSourceType !== sourceType;
      const baseTag = getSourceShortTag(baseSourceType);
      if (baseDiffers) {
        basalPart = ui.compareMode
          ? `BASAL ${baseTag} vs POST`
          : `BASAL ${baseTag}`;
      } else {
        basalPart = ui.compareMode ? 'BASAL vs POST ACTIVO' : 'BASAL FIJADA';
      }
    }

    const compactNote = `${originPart} · ${basalPart} · ${IAF_CONFIG.DISCLAIMER_BAR}`;
    const shortNote = truncateText(compactNote, UI_CONFIG.MAX_CONTROL_NOTE_CHARS);

    const fullParts = [
      canonicalAudio ? summarizeProvenanceShort(canonicalAudio) : originPart
    ];
    if (chCount > 1 && canonicalAudio?.samples?.channelPolicy) {
      fullParts.push(`Política canal: ${canonicalAudio.samples.channelPolicy}`);
    }
    if (baseSnap) {
      fullParts.push(
        baseSnap.provenance?.summaryShort
          ? `Basal: ${baseSnap.provenance.summaryShort}`
          : basalPart
      );
    } else {
      fullParts.push('Basal: no fijada');
    }
    fullParts.push(IAF_CONFIG.DISCLAIMER_BAR);

    return {
      shortNote,
      fullNote: fullParts.join(' · ')
    };
  }

  function getActiveAudioDurationSec() {
    const { audio, stft, source } = store.state;
    const recDur = Number(audio?.recordedDuration);
    if (Number.isFinite(recDur) && recDur > 0) return recDur;
    if (stft && stft.frameCount > 0 && stft.hopSec > 0) {
      return stft.frameCount * stft.hopSec;
    }
    const canonDur = Number(source?.canonicalAudio?.durationSeconds);
    if (Number.isFinite(canonDur) && canonDur > 0) return canonDur;
    return 0;
  }

  function getBaselineAudioDurationSec() {
    const base = store.state.session?.baselineStft;
    if (!base) return 0;
    const recDur = Number(base.recordedDuration);
    if (Number.isFinite(recDur) && recDur > 0) return recDur;
    if (base.frameCount > 0 && base.hopSec > 0) {
      return base.frameCount * base.hopSec;
    }
    return 0;
  }

  function resolveTimeScaleInfo() {
    const state = store.state;
    const ui = state.ui || {};
    const capture = state.capture || {};
    const session = state.session || {};
    const activeDur = getActiveAudioDurationSec();
    const baseDur = getBaselineAudioDurationSec();

    const hasBaseStft = Boolean(session.baselineStft);
    const specMode =
      ui.spectrogramMode ||
      ui.specMode ||
      (ui.compareMode && hasBaseStft ? 'dual' : 'post');
    const isEffectiveDual =
      hasBaseStft &&
      (specMode === 'dual' ||
        (specMode === 'auto' &&
          (Boolean(ui.compareMode) || capture.sessionId !== session.baselineStft?.takeId)));
    const isOnlyBasal = hasBaseStft && specMode === 'basal';

    const primaryDur = isOnlyBasal && baseDur > 0 ? baseDur : activeDur;

    const ts = ui.timeScale || ui.timeView || state.timeScale || capture.timeScale || null;
    const winFromStore =
      typeof store.getTimeScale === 'function'
        ? store.getTimeScale()
        : typeof store.getVisibleTimeRange === 'function'
          ? store.getVisibleTimeRange()
          : typeof store.getTimeWindow === 'function'
            ? store.getTimeWindow()
            : typeof store.getSpecWindow === 'function'
              ? store.getSpecWindow()
              : null;

    const modeRaw = String(
      ts?.mode ?? ui.timeScaleMode ?? winFromStore?.mode ?? 'auto'
    ).toLowerCase();

    let startSec = 0;
    let endSec = primaryDur;

    if (primaryDur > 0) {
      const rawStart = Number(
        ts?.startSec ??
        ts?.viewStartSec ??
        ts?.start ??
        winFromStore?.startSec ??
        winFromStore?.start
      );
      const rawEnd = Number(
        ts?.endSec ??
        ts?.viewEndSec ??
        ts?.end ??
        winFromStore?.endSec ??
        winFromStore?.end
      );
      const hasExplicitDynamicRange = Boolean(
        ts ||
        winFromStore?.isDynamic === true ||
        winFromStore?.mode !== undefined ||
        Number.isFinite(winFromStore?.totalDuration)
      );
      if (Number.isFinite(rawStart) && Number.isFinite(rawEnd) && rawEnd > rawStart) {
        if (modeRaw === 'auto' && !hasExplicitDynamicRange) {
          startSec = 0;
          endSec = primaryDur;
        } else {
          startSec = Math.max(0, Math.min(primaryDur, rawStart));
          endSec = Math.max(startSec, Math.min(primaryDur, rawEnd));
        }
      }
    }

    const spanSec = Math.max(0, endSec - startSec);
    const minSpanSec = Number.isFinite(ts?.minSpanSec) ? ts.minSpanSec : 0.25;
    const eps = Math.max(0.02, primaryDur * 0.005);
    const hasAudio = primaryDur > 0.01;

    const isZoomed = Boolean(
      ts?.isZoomed ??
      ts?.zoomed ??
      winFromStore?.isZoomed ??
      winFromStore?.zoomed ??
      (hasAudio && spanSec < primaryDur - eps)
    );

    const isFitSel =
      modeRaw === 'selection' ||
      modeRaw === 'fit-selection' ||
      modeRaw === 'segment' ||
      Boolean(ts?.isSelectionFit);
    const isAuto = modeRaw === 'auto' || (!isZoomed && !isFitSel);

    const seg = state.analysis?.segment;
    const segStart = Number(seg?.startSec ?? seg?.start);
    const segEnd = Number(seg?.endSec ?? seg?.end);
    const hasAnalysisSegment = Number.isFinite(segStart) && Number.isFinite(segEnd) && segEnd > segStart;
    const hasManualSelection =
      Number.isFinite(ts?.selectionStartSec) &&
      Number.isFinite(ts?.selectionEndSec) &&
      ts.selectionEndSec > ts.selectionStartSec;
    const canFitSel = hasAudio && (hasAnalysisSegment || hasManualSelection);

    const canZoomIn =
      ts?.canZoomIn !== undefined
        ? Boolean(ts.canZoomIn)
        : hasAudio && spanSec > minSpanSec + 0.01;
    const canZoomOut =
      ts?.canZoomOut !== undefined
        ? Boolean(ts.canZoomOut)
        : hasAudio && isZoomed;

    const maxStart = Math.max(0, primaryDur - spanSec);
    const canPan =
      ts?.canPan !== undefined
        ? Boolean(ts.canPan)
        : hasAudio && isZoomed && maxStart > eps * 0.5;
    const canPanLeft =
      ts?.canPanLeft !== undefined
        ? Boolean(ts.canPanLeft)
        : canPan && startSec > eps * 0.25;
    const canPanRight =
      ts?.canPanRight !== undefined
        ? Boolean(ts.canPanRight)
        : canPan && startSec < maxStart - eps * 0.25;
    const canReset =
      ts?.canReset !== undefined
        ? Boolean(ts.canReset)
        : hasAudio && (isZoomed || !isAuto);

    const rawPanNorm = Number(ts?.panNorm ?? ts?.panRatio ?? winFromStore?.panNorm);
    const panNorm = Number.isFinite(rawPanNorm)
      ? Math.max(0, Math.min(1, rawPanNorm))
      : canPan && maxStart > 0
        ? Math.max(0, Math.min(1, startSec / maxStart))
        : 0;

    // Rango temporal de la pista BASAL para modo dual
    let basalStartSec = 0;
    let basalEndSec = baseDur;
    if (isEffectiveDual && baseDur > 0) {
      const baseWin =
        typeof store.getBaselineTimeRange === 'function'
          ? store.getBaselineTimeRange()
          : typeof store.getSpecWindowFor === 'function'
            ? store.getSpecWindowFor('basal')
            : ts?.basalWindow || null;
      const bStart = Number(baseWin?.startSec ?? baseWin?.start);
      const bEnd = Number(baseWin?.endSec ?? baseWin?.end);
      if (Number.isFinite(bStart) && Number.isFinite(bEnd) && bEnd > bStart) {
        basalStartSec = Math.max(0, Math.min(baseDur, bStart));
        basalEndSec = Math.max(basalStartSec, Math.min(baseDur, bEnd));
      } else if (isZoomed && primaryDur > 0) {
        basalStartSec = Math.max(0, Math.min(baseDur, startSec));
        basalEndSec = Math.max(basalStartSec, Math.min(baseDur, endSec));
        if (basalEndSec - basalStartSec <= 0.01) {
          basalStartSec = 0;
          basalEndSec = baseDur;
        }
      }
    }

    return {
      hasAudio,
      activeDur,
      baseDur,
      primaryDur,
      startSec,
      endSec,
      basalStartSec,
      basalEndSec,
      isAuto,
      isFitSel,
      isZoomed,
      canZoomIn,
      canZoomOut,
      canFitSel,
      canPan,
      canPanLeft,
      canPanRight,
      canReset,
      panNorm,
      isEffectiveDual,
      isOnlyBasal
    };
  }

  function syncHarmonicsAndTimeControls() {
    if (!dom) return;
    const visibleH = getVisibleHarmonicsCount();

    // Sincronizar etiquetas H1..HN y filas visibles del pool fijo
    setTextIfChanged(dom.specTitleLabel, `ESPECTROGRAMA · ARMÓNICOS H1–H${visibleH}`);
    setTextIfChanged(dom.harmSubLabel, `H1–H${visibleH} · Sincr.`);

    for (let k = 0; k < harmonicRows.length; k++) {
      const shouldHide = k >= visibleH;
      if (harmonicRows[k].tr.hidden !== shouldHide) {
        harmonicRows[k].tr.hidden = shouldHide;
      }
    }

    if (dom.harmonicsSelect) {
      const targetVal = String(visibleH);
      if (dom.harmonicsSelect.value !== targetVal) {
        for (let i = 0; i < dom.harmonicsSelect.options.length; i++) {
          if (dom.harmonicsSelect.options[i].value === targetVal) {
            dom.harmonicsSelect.value = targetVal;
            break;
          }
        }
      }
    }

    if (dom.btnFreqFull) {
      const isFullScale = store.state.ui?.freqScaleMode === 'full';
      dom.btnFreqFull.classList.toggle('spec-tool-btn--active', isFullScale);
      dom.btnFreqFull.setAttribute('aria-pressed', String(isFullScale));
      const postFreq =
        typeof store.getAdaptiveFreqRange === 'function'
          ? store.getAdaptiveFreqRange('post')
          : null;
      const tip = isFullScale
        ? 'Escala completa 100–4000 Hz activa (clic para volver al zoom armónico)'
        : postFreq && postFreq.isZoomed
          ? `Zoom armónico activo (${Math.round(postFreq.fMin)}–${Math.round(postFreq.fMax)} Hz · H1–H${visibleH}). Clic para ver 100–4000 Hz`
          : 'Mostrar espectro completo (100–4000 Hz)';
      setTitleIfChanged(dom.btnFreqFull, tip);
    }

    // Sincronizar duración real y controles de escala temporal
    const tsInfo = resolveTimeScaleInfo();

    if (dom.metaRange) {
      setTextIfChanged(
        dom.metaRange,
        tsInfo.activeDur > 0 ? formatSecCompact(tsInfo.activeDur) : 'AUTO'
      );
    }

    if (dom.waveformRangeLabel) {
      if (tsInfo.activeDur > 0) {
        const wfStart = tsInfo.isOnlyBasal ? 0 : tsInfo.startSec;
        const wfEnd = tsInfo.isOnlyBasal ? tsInfo.activeDur : tsInfo.endSec;
        setTextIfChanged(dom.waveformRangeLabel, formatTimeRange(wfStart, wfEnd));
      } else {
        setTextIfChanged(dom.waveformRangeLabel, 'ESCALA DINÁMICA');
      }
    }

    if (dom.timeScaleReadout) {
      let readoutText = '0.0–0.0 s';
      if (tsInfo.isEffectiveDual && tsInfo.baseDur > 0) {
        const postRange = tsInfo.activeDur > 0
          ? formatTimeRange(tsInfo.startSec, tsInfo.endSec)
          : '0.0–0.0 s';
        const basalRange = formatTimeRange(tsInfo.basalStartSec, tsInfo.basalEndSec);
        readoutText = `B: ${basalRange} | P: ${postRange}`;
      } else if (tsInfo.hasAudio) {
        readoutText = formatTimeRange(tsInfo.startSec, tsInfo.endSec);
      }
      setTextIfChanged(dom.timeScaleReadout, readoutText);
    }

    if (dom.btnTimeAuto) {
      dom.btnTimeAuto.classList.toggle('spec-tool-btn--active', tsInfo.isAuto);
      dom.btnTimeAuto.setAttribute('aria-pressed', String(tsInfo.isAuto));
    }

    if (dom.btnTimeFitSel) {
      dom.btnTimeFitSel.classList.toggle('spec-tool-btn--active', tsInfo.isFitSel);
      dom.btnTimeFitSel.setAttribute('aria-pressed', String(tsInfo.isFitSel));
      dom.btnTimeFitSel.disabled = !tsInfo.canFitSel;
    }

    if (dom.btnTimeZoomIn) dom.btnTimeZoomIn.disabled = !tsInfo.canZoomIn;
    if (dom.btnTimeZoomOut) dom.btnTimeZoomOut.disabled = !tsInfo.canZoomOut;
    if (dom.btnTimePanLeft) dom.btnTimePanLeft.disabled = !tsInfo.canPanLeft;
    if (dom.btnTimePanRight) dom.btnTimePanRight.disabled = !tsInfo.canPanRight;
    if (dom.btnTimeReset) dom.btnTimeReset.disabled = !tsInfo.canReset;

    if (dom.timePanSlider) {
      dom.timePanSlider.disabled = !tsInfo.canPan;
      if (!tsInfo.canPan) {
        if (dom.timePanSlider.value !== '0') dom.timePanSlider.value = '0';
      } else if (document.activeElement !== dom.timePanSlider) {
        const nextSliderVal = String(Math.round(tsInfo.panNorm * 1000));
        if (dom.timePanSlider.value !== nextSliderVal) {
          dom.timePanSlider.value = nextSliderVal;
        }
      }
    }
  }

  function syncButtonsAndIndicators() {
    if (!initialized || !dom) return;
    const { system, audio, ui, session } = store.state;
    const source = store.state.source || null;
    const canonicalAudio = source?.canonicalAudio || null;
    const status = system.status;
    const isAcq = status === FSM_STATES.ACQUIRING;
    const isAnalyzing = status === FSM_STATES.ANALYZING;
    const isError = status === FSM_STATES.ERROR;
    const hasClipWarn = Boolean(
      audio.isClipping ||
      audio.sustainedClip ||
      audio.maxConsecutiveClips >= AUDIO_CONFIG.CLIP_INVALID_CONSECUTIVE ||
      canonicalAudio?.quality?.hasSaturation
    );

    if (dom.btnAcquire) dom.btnAcquire.classList.toggle('sci-btn--active-green', isAcq);
    if (dom.btnStop) dom.btnStop.classList.toggle('sci-btn--active-cyan', !isAcq && !isError);
    if (dom.btnFFT) dom.btnFFT.classList.toggle('sci-btn--active-magenta', Boolean(ui.showEnvelope));
    if (dom.btnAnalyze) dom.btnAnalyze.classList.toggle('sci-btn--active-cyan', isAnalyzing);
    if (dom.btnCompare) dom.btnCompare.classList.toggle('sci-btn--active-violet', Boolean(ui.compareMode));

    // Subetiqueta panel FFT (compacta para evitar recorte en panel lateral estrecho)
    const envTag = ui.showEnvelope ? 'Env: ON' : 'Env: OFF';
    const fftSub = ui.compareMode && session.baselineSnapshot ? `${envTag} · BASAL` : envTag;
    setTextIfChanged(dom.fftSubLabel, fftSub);

    // Indicador de adquisición (incluyendo .acq-indicator--warn en clipping/error)
    if (dom.acqIndicator) {
      let active = false;
      let idle = false;
      let warn = false;
      let label = 'EN ESPERA';

      if (isError) {
        warn = true;
        label = 'ERROR';
      } else if (isAcq) {
        active = true;
        warn = hasClipWarn;
        label = hasClipWarn ? 'CLIPPING' : 'ADQUIRIENDO';
      } else if (isAnalyzing) {
        active = true;
        label = 'ANALIZANDO';
      } else if (status === FSM_STATES.FROZEN) {
        warn = hasClipWarn;
        idle = !hasClipWarn;
        label = hasClipWarn ? 'CLIPPING' : 'CONGELADO';
      } else {
        idle = true;
        label = 'EN ESPERA';
      }

      dom.acqIndicator.classList.toggle('acq-indicator--active', active);
      dom.acqIndicator.classList.toggle('acq-indicator--idle', idle);
      dom.acqIndicator.classList.toggle('acq-indicator--warn', warn);
      setTextIfChanged(dom.acqIndicatorText, label);
    }

    // Metadatos opcionales (#meta-fs, #meta-source, #spec-sub-label, #control-bar-note)
    const fs =
      system.sampleRate ||
      audio.sampleRate ||
      canonicalAudio?.originalSampleRate ||
      0;
    if (dom.metaFs) {
      const fsText = fs > 0 ? `${(fs / 1000).toFixed(1)} kHz` : '-- kHz';
      setTextIfChanged(dom.metaFs, fsText);
    } else if (dom.metaFsTextNode) {
      const fsStr = fs > 0 ? `${(fs / 1000).toFixed(1)} kHz` : '-- kHz';
      const fullPrefix = `Fs: ${fsStr} · 16-bit · RANGO: ${AUDIO_CONFIG.DURATION_SEC.toFixed(1)} s · `;
      if (dom.metaFsTextNode.nodeValue !== fullPrefix) {
        dom.metaFsTextNode.nodeValue = fullPrefix;
      }
    }

    if (dom.metaSource) {
      const metaSrc = buildMetaSourceInfo({ isError, hasClipWarn, fs });
      setTextIfChanged(dom.metaSource, metaSrc.text);
      setTitleIfChanged(dom.metaSource, metaSrc.title);
    }

    if (dom.specSubLabel) {
      const hasBaseStft = Boolean(session.baselineStft);
      const visibleH = getVisibleHarmonicsCount();
      const postFreqRange =
        typeof store.getAdaptiveFreqRange === 'function'
          ? store.getAdaptiveFreqRange('post')
          : { fMin: SPECTRAL_CONFIG.FMIN, fMax: SPECTRAL_CONFIG.FMAX, isZoomed: false };
      const basalFreqRange =
        typeof store.getAdaptiveFreqRange === 'function'
          ? store.getAdaptiveFreqRange('basal')
          : { fMin: SPECTRAL_CONFIG.FMIN, fMax: SPECTRAL_CONFIG.FMAX, isZoomed: false };
      const fmtFreqBand = (r) => `${Math.round(r.fMin)}–${Math.round(r.fMax)} Hz`;
      const specMode =
        ui.spectrogramMode ||
        ui.specMode ||
        (ui.compareMode && hasBaseStft ? 'dual' : 'post');
      const isEffectiveDual =
        specMode === 'dual' ||
        (specMode === 'auto' &&
          hasBaseStft &&
          (Boolean(ui.compareMode) || store.state.capture.sessionId !== session.baselineStft?.takeId));
      let specSub;
      if (hasBaseStft && isEffectiveDual) {
        const diffRanges = Math.abs(basalFreqRange.fMax - postFreqRange.fMax) >= 10;
        if (diffRanges) {
          specSub = `DUAL · B:${Math.round(basalFreqRange.fMin)}–${Math.round(basalFreqRange.fMax)} | P:${Math.round(postFreqRange.fMin)}–${Math.round(postFreqRange.fMax)} Hz`;
        } else if (postFreqRange.isZoomed) {
          specSub = `DUAL · ${fmtFreqBand(postFreqRange)} · H1–H${visibleH}`;
        } else {
          specSub = `DUAL BASAL/POST · ${fmtFreqBand(postFreqRange)}`;
        }
      } else if (hasBaseStft && specMode === 'diff') {
        specSub = `Δ POST−BASAL · ${fmtFreqBand(postFreqRange)}`;
      } else if (hasBaseStft && specMode === 'basal') {
        const baseFs = Number.isFinite(session.baselineStft?.sampleRate)
          ? session.baselineStft.sampleRate
          : 0;
        specSub = baseFs > 0
          ? `BASAL · ${fmtFreqBand(basalFreqRange)} · ${(baseFs / 1000).toFixed(1)} kHz`
          : `BASAL · ${fmtFreqBand(basalFreqRange)}`;
      } else if (postFreqRange.isZoomed) {
        specSub = fs > 0
          ? `${fmtFreqBand(postFreqRange)} · H1–H${visibleH} · ${(fs / 1000).toFixed(1)} kHz`
          : `${fmtFreqBand(postFreqRange)} · H1–H${visibleH}`;
      } else {
        specSub = fs > 0
          ? `${fmtFreqBand(postFreqRange)} · STFT N=${system.fftSize} · ${(fs / 1000).toFixed(1)} kHz`
          : `${fmtFreqBand(postFreqRange)} · STFT real`;
      }
      setTextIfChanged(dom.specSubLabel, specSub);
    }

    if (dom.controlBarNote) {
      const { shortNote, fullNote } = buildControlBarNoteInfo();
      setTextIfChanged(dom.controlBarNote, shortNote);
      setTitleIfChanged(dom.controlBarNote, fullNote);
    }

    syncHarmonicsAndTimeControls();
  }

  function update(now = performance.now(), options = {}) {
    if (!initialized || !dom) return;
    const force = Boolean(options && options.force);
    const isAcq = store.state.system.status === FSM_STATES.ACQUIRING;

    if (isAcq && !force && now - lastUpdateTs < UI_CONFIG.READOUT_THROTTLE_MS) {
      return;
    }
    lastUpdateTs = now;

    const { capture, audio, analysis, session, ui } = store.state;
    const cursorData = readCursorTrackData();

    // Posición temporal
    const posStr = audio.recordedDuration > 0 ? `${capture.cursorTime.toFixed(2)} s` : '0.00 s';
    setTextIfChanged(dom.statTime, posStr);

    // Pitch instantáneo y Pitch medio
    if (cursorData && cursorData.isVoiced && Number.isFinite(cursorData.f0)) {
      const note = hzToNote(cursorData.f0);
      setTextIfChanged(dom.statPitch, `${cursorData.f0.toFixed(1)} Hz · ${note.label}`);
    } else {
      setTextIfChanged(dom.statPitch, '--');
    }

    if (Number.isFinite(capture.windowMeanF0) && capture.windowMeanF0 > 0) {
      setTextIfChanged(dom.statMeanPitch, `${capture.windowMeanF0.toFixed(1)} Hz`);
    } else {
      setTextIfChanged(dom.statMeanPitch, '--');
    }

    // Pie numérico de carta vocálica (#read-fr1, #read-fr2)
    if (cursorData && cursorData.isVoiced && Number.isFinite(cursorData.f1)) {
      setTextIfChanged(dom.readFR1, `${Math.round(cursorData.f1)} Hz (${hzToNote(cursorData.f1).label})`);
    } else {
      setTextIfChanged(dom.readFR1, '--');
    }

    if (cursorData && cursorData.isVoiced && Number.isFinite(cursorData.f2)) {
      setTextIfChanged(dom.readFR2, `${Math.round(cursorData.f2)} Hz (${hzToNote(cursorData.f2).label})`);
    } else {
      setTextIfChanged(dom.readFR2, '--');
    }

    if (dom.vowelChartSub) {
      const ct = session?.pairingInfo?.clinicalTarget || null;
      if (ct && (ct.unitKind || ct.acousticUnitLabel)) {
        const shortUnit = ct.targetUnitLabel
          ? ct.targetUnitLabel.replace(/\s*\(habla EN; sin texto fonémico local\)/i, '').replace(/\s*\(palabra EN; sin texto fonémico local\)/i, '')
          : ct.displayUnit;
        setTextIfChanged(dom.vowelChartSub, shortUnit || 'Tracto vocal');
        setTitleIfChanged(dom.vowelChartSub, ct.compactBadge || shortUnit || 'Tracto vocal');
      } else {
        setTextIfChanged(dom.vowelChartSub, 'Tracto vocal');
        setTitleIfChanged(dom.vowelChartSub, 'Espacio vocálico F1 vs F2');
      }
    }

    // Tabla fija de 11 armónicos H1..H11 con visibilidad dinámica H1..HN (0 innerHTML)
    // Columnas: # | Frec. Basal (Hz) | Int. Basal (dB) | Frec (Hz) | Intensidad (dB)
    const visibleH = getVisibleHarmonicsCount();
    const nHarm = harmonicRows.length;

    // Frame de la onda BASAL vinculado al cursor perpendicular BASAL (basalCursorTime)
    let basalFrame = null;
    if (session?.baselineStft?.frameCount > 0 && typeof store.getBasalFrameAt === 'function') {
      const bTs = capture?.basalTimeScale;
      const bSegStart = Number.isFinite(bTs?.segmentStartSec) ? bTs.segmentStartSec : 0;
      const bCurT = Number.isFinite(capture?.basalCursorTime) ? capture.basalCursorTime : capture.cursorTime;
      const bLocalT = bCurT - bSegStart;
      const bMaxT = session.baselineStft.frameCount * (session.baselineStft.hopSec || 0);
      if (bLocalT >= -0.02 && bLocalT <= bMaxT + 0.02) {
        basalFrame = store.getBasalFrameAt(Math.max(0, bLocalT));
      }
    }

    const postVoiced = Boolean(cursorData && cursorData.isVoiced);
    let postStride = 0;
    let postHBase = 0;
    let postStft = null;
    if (postVoiced) {
      postStft = cursorData.stft;
      postStride =
        Number.isFinite(postStft.harmStride) && postStft.harmStride > 0
          ? postStft.harmStride
          : postStft.maxFrames > 0 && postStft.harmFreqs && postStft.harmFreqs.length > 0
            ? Math.round(postStft.harmFreqs.length / postStft.maxFrames)
            : SPECTRAL_CONFIG.MAX_DISPLAY_HARMONICS || 11;
      postHBase = cursorData.idx * postStride;
    }

    for (let k = 0; k < nHarm; k++) {
      const row = harmonicRows[k];
      const shouldHide = k >= visibleH;
      if (row.tr.hidden !== shouldHide) row.tr.hidden = shouldHide;
      if (shouldHide) continue;

      // Onda BASAL (cursor violeta)
      const bh = basalFrame && basalFrame.isVoiced && Array.isArray(basalFrame.harmonics)
        ? basalFrame.harmonics[k]
        : null;
      if (bh && bh.valid && Number.isFinite(bh.freq) && Number.isFinite(bh.db)) {
        setTextIfChanged(row.basalFreqTd, bh.freq.toFixed(1));
        setTextIfChanged(row.basalDbTd, bh.db.toFixed(1));
      } else {
        setTextIfChanged(row.basalFreqTd, '--');
        setTextIfChanged(row.basalDbTd, '--');
      }

      // Onda alterada / evaluada (cursor verde — intacta)
      if (postVoiced && postStft) {
        const freq = k < postStride ? postStft.harmFreqs[postHBase + k] : 0;
        const db = k < postStride ? postStft.harmDbs[postHBase + k] : NaN;
        if (Number.isFinite(freq) && freq > 0 && Number.isFinite(db)) {
          setTextIfChanged(row.freqTd, freq.toFixed(1));
          setTextIfChanged(row.dbTd, db.toFixed(1));
        } else {
          setTextIfChanged(row.freqTd, '--');
          setTextIfChanged(row.dbTd, '--');
        }
      } else {
        setTextIfChanged(row.freqTd, '--');
        setTextIfChanged(row.dbTd, '--');
      }
    }

    // Tarjetas de parámetros acústicos (F0, Jitter, Shimmer, HNR, CPPS)
    // Los valores numéricos originales (#val-f0 .. #val-cpps) permanecen siempre intactos.
    const activeReport =
      session.fatigueReport ||
      session.comparisonResult?.report ||
      session.comparisonResult ||
      null;
    const showDeltas = Boolean(ui.compareMode && activeReport);
    const canonicalMeta = store.state.source?.canonicalAudio?.metadata || {};
    const analysisModeInfo = resolveAcousticAnalysisMode({
      snapshot: session.currentSnapshot,
      pairingInfo: session.pairingInfo,
      recordId: canonicalMeta.recordId || store.state.source?.canonicalAudio?.fileName || null,
      fileName: canonicalMeta.fileName || store.state.source?.canonicalAudio?.fileName || null,
      metadata: canonicalMeta
    });
    const HARD_SIGNAL_FAILURES = new Set([
      'CLIPPING',
      'TOO_QUIET',
      'LOW_SNR',
      'RECORDING_TOO_SHORT',
      'UNSUPPORTED_LOW_SAMPLE_RATE',
      'SILENT'
    ]);

    for (let i = 0; i < PARAM_DEFS.length; i++) {
      const def = PARAM_DEFS[i];
      const entry = dom.params[def.key];
      if (!entry) continue;

      let isSpeechNa = false;
      if (analysis.ready) {
        const m = analysis.metrics?.[def.key];
        const isValid = Boolean(m && m.valid && Number.isFinite(m.value));
        const isExplicitInvalid = Boolean(m && m.valid === false);
        const reasonUpper = String(m?.reasonCode || '').toUpperCase();
        isSpeechNa =
          !isValid &&
          analysisModeInfo.mode === ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED &&
          PERTURBATION_SUSTAINED_ONLY_METRICS.has(def.key) &&
          !HARD_SIGNAL_FAILURES.has(reasonUpper);

        setTextIfChanged(entry.val, isValid ? m.value.toFixed(def.decimals) : '--');
        if (entry.cell) {
          entry.cell.classList.toggle('param-cell--invalid', isExplicitInvalid && !isSpeechNa);
          const tip = isSpeechNa
            ? 'N/A en habla/palabra o consonante (requiere vocal sostenida estacionaria). Evalúe CPPS, F0 y formantes.'
            : isExplicitInvalid && m.reasonCode
              ? `No válido: ${m.reasonCode}`
              : '';
          setTitleIfChanged(entry.cell, tip);
        }
      } else {
        if (def.key === 'f0' && cursorData && cursorData.isVoiced && Number.isFinite(cursorData.f0)) {
          setTextIfChanged(entry.val, cursorData.f0.toFixed(def.decimals));
        } else {
          setTextIfChanged(entry.val, '--');
        }
        if (entry.cell) {
          entry.cell.classList.remove('param-cell--invalid');
          setTitleIfChanged(entry.cell, '');
        }
      }

      // Delta compacto en .param-cell__label sin romper la altura ni alterar #val-*
      if (entry.label) {
        if (showDeltas) {
          const deltaStr = formatCompactDelta(
            def.key,
            activeReport,
            session.baselineSnapshot,
            session.currentSnapshot
          );
          const fallbackLabel = isSpeechNa ? `${def.baseLabel} (N/A habla)` : def.baseLabel;
          setTextIfChanged(entry.label, deltaStr ? `${def.baseLabel} ${deltaStr}` : fallbackLabel);
        } else {
          setTextIfChanged(entry.label, isSpeechNa ? `${def.baseLabel} (N/A habla)` : def.baseLabel);
        }
      }
    }

    // Panel cognitivo (#cog-msg y #cog-status + title): integra interpretación sin reemplazar valores numéricos
    const fallbackCmpMsg =
      ui.compareMode && session.comparisonResult
        ? session.comparisonResult.resultSummary ||
          session.comparisonResult.interpretationText ||
          ''
        : '';
    const msgText = ui.cognitiveMsg || fallbackCmpMsg;
    const statusText = ui.cognitiveStatus || '';
    const tooltipText = ui.cognitiveTooltip || msgText;
    setTextIfChanged(dom.cogMsg, msgText);
    setTitleIfChanged(dom.cogMsg, tooltipText);
    setTextIfChanged(dom.cogStatus, statusText);
    setTitleIfChanged(dom.cogStatus, tooltipText || statusText);

    syncButtonsAndIndicators();
  }

  function pulseParamCells() {
    if (!initialized || !dom) return;
    if (pulseTimerId !== null) {
      clearTimeout(pulseTimerId);
      pulseTimerId = null;
    }
    for (let i = 0; i < PARAM_DEFS.length; i++) {
      const cell = dom.params[PARAM_DEFS[i].key]?.cell;
      if (cell) cell.classList.add('param-cell--pulse');
    }
    pulseTimerId = setTimeout(() => {
      pulseTimerId = null;
      if (!dom) return;
      for (let i = 0; i < PARAM_DEFS.length; i++) {
        const cell = dom.params[PARAM_DEFS[i].key]?.cell;
        if (cell) cell.classList.remove('param-cell--pulse');
      }
    }, UI_CONFIG.PULSE_DURATION_MS);
  }

  function flashFftPane() {
    if (!initialized || !dom || !dom.paneFft) return;
    if (flashTimerId !== null) {
      clearTimeout(flashTimerId);
      flashTimerId = null;
    }
    dom.paneFft.classList.add('panel--flash');
    flashTimerId = setTimeout(() => {
      flashTimerId = null;
      if (dom?.paneFft) dom.paneFft.classList.remove('panel--flash');
    }, UI_CONFIG.FLASH_DURATION_MS);
  }

  function destroy() {
    if (pulseTimerId !== null) {
      clearTimeout(pulseTimerId);
      pulseTimerId = null;
    }
    if (flashTimerId !== null) {
      clearTimeout(flashTimerId);
      flashTimerId = null;
    }
    harmonicRows = [];
    dom = null;
    initialized = false;
  }

  return {
    init,
    update,
    pulseParamCells,
    flashFftPane,
    syncButtonsAndIndicators,
    destroy
  };
}

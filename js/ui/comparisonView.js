/**
 * Vista UI dedicada para Resultados de Comparación Vocal (BASAL vs POST-TAREA),
 * selector de vista del espectrograma (DUAL / DIF / POST / BASAL) e historial de sesión.
 *
 * Reglas estrictas:
 * - Construcción 100 % DOM API segura (document.createElement / textContent / replaceChildren).
 * - Procesamiento 100 % determinista (sin generadores aleatorios).
 * - Cero impacto en el layout 1366x768 (panel flotante fuera del grid principal).
 * - Nunca sustituye métricas inválidas o ausentes por 0 (muestra '--' y estado 'INVÁLIDA').
 *
 * Agente 4 — Interfaz y Experiencia de Usuario.
 */
import { FSM_STATES, IAF_CONFIG, SOURCE_TYPES } from '../config/constants.js';
import {
  describeRecordingClinicalTarget,
  isInterSubjectReferenceScope
} from '../audio/basalPostLinker.js';

const SPEC_MODES = Object.freeze(['dual', 'diff', 'post', 'basal']);

const PRIMARY_ROW_KEYS = new Set([
  'f0',
  'f0Hz',
  'f0MeanHz',
  'f0MedianHz',
  'jitter',
  'jitterLocalPct',
  'shimmer',
  'shimmerLocalPct',
  'hnr',
  'hnrDb',
  'cpps',
  'cppsDb'
]);

const BLOCKING_WARNING_CODES = new Set([
  'SUBJECT_MISMATCH',
  'VOWEL_MISMATCH',
  'MISSING_SNAPSHOT',
  'UNSUPPORTED_LOW_SAMPLE_RATE',
  'CLIPPING',
  'RECORDING_TOO_SHORT',
  'TOO_QUIET',
  'LOW_SNR',
  'SHORT_VOICED',
  'INSUFFICIENT_CYCLES',
  'NON_STATIONARY_SEGMENT',
  'EXCESSIVE_APERIODICITY',
  'INSUFFICIENT_METRICS',
  'SAME_RECORDING'
]);

const WARNING_EXPLANATIONS = Object.freeze({
  SUBJECT_MISMATCH:
    'Los identificadores de participante/sujeto difieren entre BASAL y POST-TAREA. El IAF es un indicador intra-sujeto; comparar dos personas distintas invalida la interpretación de fatiga.',
  VOWEL_MISMATCH:
    'Vocal incompatible entre BASAL y POST-TAREA (|ΔF1| > 180 Hz o |ΔF2| > 420 Hz). Repita usando la misma vocal sostenida.',
  LEVEL_MISMATCH:
    'Diferencia de nivel vocal |ΔRMS| > 6.0 dB entre BASAL y POST-TAREA; puede afectar HNR, CPPS y amplitud glótica.',
  SOURCE_TYPE_MISMATCH:
    'Origen de adquisición distinto entre BASAL y POST-TAREA (micrófono, archivo o base de datos); puede sesgar espectro, HNR y CPPS.',
  SAMPLE_RATE_MISMATCH:
    'Frecuencia de muestreo (Fs) distinta entre BASAL y POST-TAREA; puede alterar precisión temporal y banda alta.',
  CHANNEL_POLICY_MISMATCH:
    'Política o número de canales distinto entre BASAL y POST-TAREA; puede modificar amplitud relativa, fase y HNR.',
  FORMAT_MISMATCH:
    'Formato o códec de audio diferente entre BASAL y POST-TAREA.',
  LOSSY_COMPRESSION_PRESENT:
    'Compresión con pérdida (MP3/AAC/OGG/Opus) presente en al menos una toma; puede atenuar 2–4 kHz y sesgar HNR, Shimmer y CPPS.',
  SEGMENT_OFFSET_DIFF:
    'Ventanas temporales distintas seleccionadas entre BASAL y POST-TAREA.',
  DEVICE_CHANGED:
    'Cambio de micrófono o tasa de muestreo entre BASAL y POST-TAREA.',
  CLIPPING:
    'Saturación de amplitud (|x| ≥ 0.99) detectada; distorsiona armónicos, Jitter, Shimmer, HNR y CPPS.',
  CLIPPING_DETECTED:
    'Picos cercanos a 0 dBFS (|x| ≥ 0.99) detectados en la grabación; verifique que no haya distorsión.',
  DURATION_DIFF:
    'Las grabaciones tienen duraciones distintas; se comparan los núcleos vocales equivalentes sin alterar los audios originales.',
  LOW_SNR:
    'Relación señal/ruido (SNR) reducida (< 20 dB alerta, < 12 dB inválida).',
  TOO_QUIET:
    'Nivel RMS por debajo del umbral mínimo (-42 dBFS).',
  RECORDING_TOO_SHORT:
    'Grabación total inferior al mínimo científico (0.80 s).',
  SHORT_VOICED:
    'Núcleo sonoro estacionario breve (< 0.80 s óptimo / < 0.35 s mínimo).',
  INSUFFICIENT_CYCLES:
    'Menos de 20 pares de ciclos glóticos válidos para perturbación.',
  NON_STATIONARY_SEGMENT:
    'Segmento no estacionario o habla conectada; Jitter y Shimmer pueden perder validez y se prioriza CPPS.',
  EXCESSIVE_APERIODICITY:
    'Alta proporción de saltos de periodo o ciclos aperiódicos (> 20 %).',
  BROWSER_DSP_ON:
    'Procesamiento DSP automático del navegador parcialmente activo.',
  UNSUPPORTED_LOW_SAMPLE_RATE:
    'Frecuencia de muestreo inferior a 11 kHz no soportada para análisis acústico fiable.',
  INSUFFICIENT_METRICS:
    'No hay métricas acústicas válidas suficientes para emitir una comparación concluyente.',
  MISSING_SNAPSHOT:
    'Falta una de las instantáneas de análisis necesarias para comparar.',
  SAME_RECORDING:
    'Se está comparando la misma grabación consigo misma.',
  PHASE_INVERSION_RISK:
    'Correlación negativa entre canales (riesgo de cancelación de fase).',
  EXTENSION_MISMATCH:
    'La extensión del archivo no coincide con la firma binaria real del contenedor.',
  WEIGHTS_RENORMALIZED:
    'Pesos del IAF renormalizados por métrica puntual no disponible.',
  CONVERGENCE_CAPPED_TO_MILD:
    'Puntaje acotado a FATIGA LEVE por criterio de convergencia multi-dominio.',
  SINGLE_DOMAIN_ISOLATED:
    'Variación aislada en un solo dominio acústico sin convergencia multi-dominio.',
  HIGH_F0_CPPS_EXTENDED:
    'F0 ≥ 280 Hz: búsqueda CPPS en rango extendido.',
  REQUIRES_SUSTAINED_VOWEL:
    'En habla continua o consonantes, Jitter, Shimmer y HNR requieren vocal sostenida estacionaria; evalúe CPPS, F0 y formantes.',
  SPEECH_MODE_PERTURBATION_NA:
    'Comparación ejecutada en Modo Habla / Palabra (prioriza CPPS, F0 y formantes).'
});

const LEVEL_LABELS = Object.freeze({
  NO_CONCLUYENTE: 'NO CONCLUYENTE',
  SIN_SIGNOS: 'SIN SIGNOS DE FATIGA',
  FATIGA_LEVE: 'FATIGA LEVE',
  FATIGA_MODERADA_ALTA: 'FATIGA MODERADA-ALTA'
});

const PHENOTYPE_LABELS = Object.freeze({
  soplado: 'soplado (hipofuncional)',
  tenso: 'tenso (hiperfuncional)',
  mixto: 'mixto',
  neutro: 'neutro'
});

const DEFAULT_DISCLAIMER =
  'AVISO METODOLÓGICO: El Índice Acústico de Fatiga (IAF) y las diferencias mostradas son indicadores heurísticos exploratorios basados en parámetros acústicos. No constituyen un diagnóstico clínico ni reemplazan una evaluación médica o fonoaudiológica.';

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function setTextIfChanged(el, text) {
  if (!el) return;
  const next = String(text ?? '');
  if (el.textContent !== next) {
    el.textContent = next;
  }
}

function setTitleIfChanged(el, title) {
  if (!el) return;
  const next = String(title ?? '');
  if (el.title !== next) {
    el.title = next;
  }
}

function setVisible(el, visible) {
  if (!el) return;
  const show = Boolean(visible);
  el.hidden = !show;
  el.classList.toggle('is-hidden', !show);
}

function formatDateTimeReadable(raw) {
  if (raw === null || raw === undefined || raw === '') {
    return 'Fecha/hora no registrada';
  }
  const d = raw instanceof Date ? raw : new Date(raw);
  if (!Number.isFinite(d.getTime())) {
    return String(raw);
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function formatSourceType(sourceType) {
  if (sourceType === SOURCE_TYPES.DATABASE) return 'Base de datos';
  if (sourceType === SOURCE_TYPES.FILE) return 'Archivo local';
  if (sourceType === SOURCE_TYPES.MICROPHONE) return 'Micrófono en vivo';
  return sourceType ? String(sourceType) : 'Micrófono en vivo';
}

function formatSampleRate(fs) {
  if (!isFiniteNum(fs) || fs <= 0) return '-- kHz';
  const khz = fs / 1000;
  const r1 = Math.round(khz * 10) / 10;
  return Math.abs(khz - r1) < 1e-4 ? `${r1.toFixed(1)} kHz` : `${khz.toFixed(2)} kHz`;
}

function formatNum(val, decimals = 1, unit = '') {
  if (!isFiniteNum(val)) return '--';
  const txt = val.toFixed(decimals);
  return unit ? `${txt} ${unit}` : txt;
}

function formatSigned(val, decimals = 1, unit = '') {
  if (!isFiniteNum(val)) return '--';
  const sign = val > 0 ? '+' : '';
  const txt = `${sign}${val.toFixed(decimals)}`;
  return unit ? `${txt} ${unit}` : txt;
}

function normalizeQualityGrade(grade) {
  const g = String(grade || '').trim().toUpperCase();
  if (g === 'INVALID' || g === 'INVÁLIDA' || g === 'ERROR') return 'INVALID';
  if (g === 'WARN' || g === 'WARNING' || g === 'ALERTA') return 'WARN';
  if (g === 'OK' || g === 'VALID' || g === 'VÁLIDA') return 'OK';
  return 'N/D';
}

function extractRecordingInfo(metaObj, fallbackSnapshot) {
  const m = metaObj && typeof metaObj === 'object' ? metaObj : {};
  const snap =
    (m.snapshot && typeof m.snapshot === 'object' ? m.snapshot : null) ||
    (fallbackSnapshot && typeof fallbackSnapshot === 'object' ? fallbackSnapshot : null) ||
    m;
  const prov = m.provenance || snap.provenance || {};
  const seg = m.segment || snap.segment || {};
  const qual = (m.quality && typeof m.quality === 'object' ? m.quality : null) || snap.quality || {};

  const recordId = m.recordId || prov.recordId || null;
  const audioId = m.audioId || prov.audioId || null;
  const rawName =
    m.displayName ||
    m.name ||
    m.label ||
    m.fileName ||
    prov.fileName ||
    prov.recordName ||
    prov.name ||
    recordId ||
    audioId ||
    (snap.takeId != null ? `Toma #${snap.takeId}` : null) ||
    'Grabación sin identificador';

  const idSuffix =
    recordId && !String(rawName).includes(String(recordId))
      ? ` [${recordId}]`
      : audioId && !String(rawName).includes(String(audioId))
        ? ` [${audioId}]`
        : '';

  const name = `${rawName}${idSuffix}`;

  const subjectId =
    m.subjectId ||
    prov.subjectId ||
    m.participantId ||
    prov.participantId ||
    snap.subjectId ||
    null;

  const sourceType =
    m.sourceType ||
    prov.sourceType ||
    snap.sourceType ||
    SOURCE_TYPES.MICROPHONE;

  const deviceOrOrigin =
    m.deviceLabel ||
    snap.deviceLabel ||
    prov.providerName ||
    '';

  const timestampRaw =
    m.recordedAt ||
    m.measuredAt ||
    m.timestamp ||
    m.createdAt ||
    prov.recordedAt ||
    prov.acquiredAt ||
    prov.createdAt ||
    snap.recordedAt ||
    snap.timestamp ||
    snap.createdAt ||
    null;

  const durationSec = isFiniteNum(m.durationSeconds)
    ? m.durationSeconds
    : isFiniteNum(m.durationSec)
      ? m.durationSec
      : isFiniteNum(prov.durationSeconds)
        ? prov.durationSeconds
        : isFiniteNum(seg.recordedDurationSec)
          ? seg.recordedDurationSec
          : isFiniteNum(seg.recordedDuration)
            ? seg.recordedDuration
            : isFiniteNum(seg.durationSec)
              ? seg.durationSec
              : null;

  const segStart = isFiniteNum(m.segmentStartSec)
    ? m.segmentStartSec
    : isFiniteNum(seg.globalStartSec)
      ? seg.globalStartSec
      : isFiniteNum(prov.globalStartSec)
        ? prov.globalStartSec
        : isFiniteNum(seg.startSec)
          ? seg.startSec
          : null;

  const segEnd = isFiniteNum(m.segmentEndSec)
    ? m.segmentEndSec
    : isFiniteNum(seg.globalEndSec)
      ? seg.globalEndSec
      : isFiniteNum(prov.globalEndSec)
        ? prov.globalEndSec
        : isFiniteNum(seg.endSec)
          ? seg.endSec
          : null;

  const sampleRate = isFiniteNum(m.sampleRate)
    ? m.sampleRate
    : isFiniteNum(prov.originalSampleRate)
      ? prov.originalSampleRate
      : isFiniteNum(snap.sampleRate)
        ? snap.sampleRate
        : isFiniteNum(qual.sampleRate)
          ? qual.sampleRate
          : null;

  const qualityGrade = normalizeQualityGrade(
    m.qualityGrade ||
      (typeof m.quality === 'string' ? m.quality : m.quality?.grade) ||
      m.grade ||
      qual.grade ||
      'OK'
  );

  const vowel = m.vowel || m.estimatedVowel || snap.formants?.estimatedVowel || snap.formants?.vowelEstimate || null;
  const clinicalTarget = describeRecordingClinicalTarget(recordId || rawName || '', String(rawName || ''), {
    estimatedVowel: vowel,
    group: m.group || prov.group || null,
    pathology: m.pathology || prov.pathology || null,
    vowel: m.vowel || prov.vowel || null,
    corpus: m.corpus || prov.corpus || null
  });
  const f0Hz = isFiniteNum(snap.f0?.medianHz)
    ? snap.f0.medianHz
    : isFiniteNum(snap.f0?.meanHz)
      ? snap.f0.meanHz
      : null;
  const cppsDb = isFiniteNum(snap.perturbation?.cppsDb) ? snap.perturbation.cppsDb : null;

  const metaParts = [
    `Sujeto: ${subjectId || 'No especificado'}`,
    clinicalTarget.alterationType !== 'UNSPECIFIED' ? `Condición: ${clinicalTarget.alterationLabel}` : '',
    `Fuente: ${formatSourceType(sourceType)}${deviceOrOrigin ? ` (${deviceOrOrigin})` : ''}`
  ].filter(Boolean);

  const techParts = [
    `Dur: ${durationSec !== null ? `${durationSec.toFixed(2)} s` : '--'}`,
    segStart !== null && segEnd !== null
      ? `Seg: ${segStart.toFixed(2)}–${segEnd.toFixed(2)} s`
      : 'Seg: --',
    `Fs: ${formatSampleRate(sampleRate)}`
  ];
  if (clinicalTarget.unitKind || clinicalTarget.acousticUnitLabel) {
    techParts.push(`Evalúa: ${clinicalTarget.displayUnit}`);
  } else if (vowel && vowel !== '--') {
    techParts.push(`Vocal: /${vowel}/`);
  }

  return {
    name,
    rawName: String(rawName),
    recordId,
    audioId,
    subjectId,
    sourceType,
    metaLine: metaParts.join(' · '),
    timeLine: `Medición: ${formatDateTimeReadable(timestampRaw)}`,
    techLine: techParts.join(' · '),
    qualityGrade,
    vowel,
    clinicalTarget,
    f0Hz,
    cppsDb
  };
}

function normalizeWarningList(comparisonResult, fatigueReport) {
  const byCode = new Map();

  const pushWarning = (rawItem, defaultSeverity = 'warn') => {
    if (!rawItem) return;
    let code = '';
    let message = '';
    let severity = defaultSeverity;
    let blocking = false;

    if (typeof rawItem === 'string') {
      code = rawItem.trim();
      message = WARNING_EXPLANATIONS[code] || 'Alerta operativa o acústica detectada.';
    } else if (typeof rawItem === 'object') {
      code = String(rawItem.code || rawItem.flag || rawItem.id || 'ALERTA').trim();
      message =
        String(rawItem.message || rawItem.description || rawItem.text || '').trim() ||
        WARNING_EXPLANATIONS[code] ||
        'Alerta operativa o acústica detectada.';
      if (rawItem.severity) {
        severity = String(rawItem.severity).toLowerCase();
      }
      blocking = Boolean(rawItem.blocking);
    } else {
      return;
    }

    if (!code) return;

    const reportBlockingReason =
      comparisonResult?.blockingReason ||
      comparisonResult?.overallResult?.blockingReason ||
      fatigueReport?.blockingReason ||
      null;
    const isConclusive =
      typeof comparisonResult?.overallResult?.conclusive === 'boolean'
        ? comparisonResult.overallResult.conclusive
        : typeof fatigueReport?.conclusive === 'boolean'
          ? fatigueReport.conclusive
          : true;

    const isSubjectMismatch = code === 'SUBJECT_MISMATCH';
    const isCritical =
      isSubjectMismatch ||
      blocking ||
      severity === 'critical' ||
      severity === 'blocking' ||
      severity === 'error' ||
      (!isConclusive && (code === reportBlockingReason || BLOCKING_WARNING_CODES.has(code)));

    const existing = byCode.get(code);
    if (!existing) {
      byCode.set(code, {
        code,
        message,
        isSubjectMismatch,
        isCritical
      });
    } else {
      if (isCritical) existing.isCritical = true;
      if (isSubjectMismatch) existing.isSubjectMismatch = true;
      if (message.length > existing.message.length) existing.message = message;
    }
  };

  const explicitWarnings = comparisonResult?.warnings || comparisonResult?.alerts || [];
  if (Array.isArray(explicitWarnings)) {
    for (let i = 0; i < explicitWarnings.length; i++) {
      pushWarning(explicitWarnings[i]);
    }
  }

  const provWarnings = fatigueReport?.qualityGate?.compatibility?.provenanceWarnings || [];
  if (Array.isArray(provWarnings)) {
    for (let i = 0; i < provWarnings.length; i++) {
      pushWarning(provWarnings[i], 'warn');
    }
  }

  const blockingReason =
    comparisonResult?.blockingReason ||
    fatigueReport?.blockingReason ||
    null;
  if (blockingReason) {
    pushWarning({ code: blockingReason, blocking: true, severity: 'blocking' }, 'blocking');
  }

  const flagLists = [comparisonResult?.flags, fatigueReport?.flags];
  for (let l = 0; l < flagLists.length; l++) {
    const flags = flagLists[l];
    if (!Array.isArray(flags)) continue;
    for (let i = 0; i < flags.length; i++) {
      pushWarning(flags[i], 'warn');
    }
  }

  const items = Array.from(byCode.values());
  items.sort((a, b) => {
    if (a.isSubjectMismatch !== b.isSubjectMismatch) return a.isSubjectMismatch ? -1 : 1;
    if (a.isCritical !== b.isCritical) return a.isCritical ? -1 : 1;
    return a.code.localeCompare(b.code);
  });
  return items;
}

function unwrapMetricCell(raw, decimals, unit) {
  if (raw === null || raw === undefined) {
    return { valid: false, num: null, text: '--', reasonCode: null };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { valid: false, num: null, text: '--', reasonCode: null };
    }
    return { valid: true, num: raw, text: formatNum(raw, decimals, unit), reasonCode: null };
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s || s === '--' || s === 'NaN' || s === 'N/A' || s === 'INVÁLIDA') {
      return { valid: false, num: null, text: '--', reasonCode: null };
    }
    return { valid: true, num: null, text: s, reasonCode: null };
  }
  if (typeof raw === 'object') {
    if (raw.valid === false) {
      return {
        valid: false,
        num: null,
        text: '--',
        reasonCode: raw.reasonCode || raw.reason || null
      };
    }
    const formatted = raw.formatted ?? raw.text ?? raw.display;
    const val = raw.value ?? raw.num;
    if (isFiniteNum(val)) {
      return {
        valid: true,
        num: val,
        text: typeof formatted === 'string' && formatted.trim() ? formatted.trim() : formatNum(val, decimals, unit),
        reasonCode: raw.reasonCode || null
      };
    }
    if (typeof formatted === 'string' && formatted.trim() && formatted.trim() !== '--' && formatted.trim() !== 'NaN') {
      return { valid: true, num: null, text: formatted.trim(), reasonCode: raw.reasonCode || null };
    }
    return { valid: false, num: null, text: '--', reasonCode: raw.reasonCode || raw.reason || null };
  }
  return { valid: false, num: null, text: '--', reasonCode: null };
}

function unwrapDeltaCell(row, decimals, unit, basalCell, postCell) {
  if (row.valid === false) {
    return { valid: false, text: '--', num: null };
  }

  const rawDelta = row.delta ?? row.diff ?? row.deltaValue ?? null;
  const formattedExplicit = row.formattedDelta ?? row.deltaText ?? row.diffText ?? null;

  if (typeof formattedExplicit === 'string' && formattedExplicit.trim() && formattedExplicit.trim() !== '--' && formattedExplicit.trim() !== 'NaN') {
    const num = isFiniteNum(rawDelta) ? rawDelta : isFiniteNum(rawDelta?.value) ? rawDelta.value : null;
    return { valid: true, text: formattedExplicit.trim(), num };
  }

  if (rawDelta && typeof rawDelta === 'object') {
    if (rawDelta.valid === false) {
      return { valid: false, text: '--', num: null };
    }
    if (typeof rawDelta.formatted === 'string' && rawDelta.formatted.trim() && rawDelta.formatted.trim() !== '--') {
      return { valid: true, text: rawDelta.formatted.trim(), num: isFiniteNum(rawDelta.value) ? rawDelta.value : null };
    }
    const v = rawDelta.value ?? rawDelta.delta ?? rawDelta.diff;
    const u = rawDelta.unit ?? row.deltaUnit ?? unit;
    const dec = Number.isInteger(rawDelta.decimals) ? rawDelta.decimals : decimals;
    if (isFiniteNum(v)) {
      const extraSt = isFiniteNum(rawDelta.semitones)
        ? ` (${formatSigned(rawDelta.semitones, 2, 'st')})`
        : '';
      return { valid: true, text: `${formatSigned(v, dec, u)}${extraSt}`, num: v };
    }
    return { valid: false, text: '--', num: null };
  }

  if (isFiniteNum(rawDelta)) {
    const u = row.deltaUnit ?? unit;
    const dec = Number.isInteger(row.deltaDecimals) ? row.deltaDecimals : decimals;
    const extraSt = isFiniteNum(row.deltaSemitones)
      ? ` (${formatSigned(row.deltaSemitones, 2, 'st')})`
      : '';
    return { valid: true, text: `${formatSigned(rawDelta, dec, u)}${extraSt}`, num: rawDelta };
  }

  if (typeof rawDelta === 'string' && rawDelta.trim() && rawDelta.trim() !== '--' && rawDelta.trim() !== 'NaN') {
    return { valid: true, text: rawDelta.trim(), num: null };
  }

  if (basalCell.valid && postCell.valid && isFiniteNum(basalCell.num) && isFiniteNum(postCell.num)) {
    const diff = postCell.num - basalCell.num;
    const u = row.deltaUnit ?? unit;
    const dec = Number.isInteger(row.deltaDecimals) ? row.deltaDecimals : decimals;
    return { valid: true, text: formatSigned(diff, dec, u), num: diff };
  }

  return { valid: false, text: '--', num: null };
}

function buildFallbackRows(baselineSnapshot, postSnapshot, fatigueReport) {
  const b = baselineSnapshot || {};
  const p = postSnapshot || {};
  const d = fatigueReport?.deltas || {};

  const bF0 = isFiniteNum(b.f0?.medianHz) ? b.f0.medianHz : (isFiniteNum(b.f0?.meanHz) ? b.f0.meanHz : null);
  const pF0 = isFiniteNum(p.f0?.medianHz) ? p.f0.medianHz : (isFiniteNum(p.f0?.meanHz) ? p.f0.meanHz : null);
  const f0DeltaHz = isFiniteNum(d.f0Hz) ? d.f0Hz : (bF0 !== null && pF0 !== null ? pF0 - bF0 : null);
  const f0DeltaSt = isFiniteNum(d.f0Semitones)
    ? d.f0Semitones
    : (bF0 !== null && pF0 !== null && bF0 > 0 && pF0 > 0 ? 12 * Math.log2(pF0 / bF0) : null);

  const makeRow = ({
    key,
    label,
    group,
    unit,
    deltaUnit,
    decimals = 1,
    basalVal,
    postVal,
    deltaVal,
    extraDeltaText = '',
    reasonCode = null
  }) => {
    const bOk = isFiniteNum(basalVal);
    const pOk = isFiniteNum(postVal);
    const valid = bOk && pOk;
    const computedDelta = isFiniteNum(deltaVal) ? deltaVal : (valid ? postVal - basalVal : null);
    const formattedDelta =
      valid && isFiniteNum(computedDelta)
        ? `${formatSigned(computedDelta, decimals, deltaUnit || unit)}${extraDeltaText}`
        : '--';

    return {
      key,
      label,
      group,
      unit,
      decimals,
      basal: bOk ? basalVal : null,
      post: pOk ? postVal : null,
      delta: valid ? computedDelta : null,
      formattedDelta,
      valid,
      status: valid ? 'OK' : 'INVALID',
      reasonCode: valid ? null : (reasonCode || 'METRIC_UNAVAILABLE')
    };
  };

  const bF1 = isFiniteNum(b.formants?.f1Hz) ? b.formants.f1Hz : (isFiniteNum(b.formants?.f1) ? b.formants.f1 : null);
  const pF1 = isFiniteNum(p.formants?.f1Hz) ? p.formants.f1Hz : (isFiniteNum(p.formants?.f1) ? p.formants.f1 : null);
  const bF2 = isFiniteNum(b.formants?.f2Hz) ? b.formants.f2Hz : (isFiniteNum(b.formants?.f2) ? b.formants.f2 : null);
  const pF2 = isFiniteNum(p.formants?.f2Hz) ? p.formants.f2Hz : (isFiniteNum(p.formants?.f2) ? p.formants.f2 : null);

  return [
    makeRow({
      key: 'f0',
      label: 'F0',
      group: 'primary',
      unit: 'Hz',
      deltaUnit: 'Hz',
      decimals: 1,
      basalVal: bF0,
      postVal: pF0,
      deltaVal: f0DeltaHz,
      extraDeltaText: isFiniteNum(f0DeltaSt) ? ` (${formatSigned(f0DeltaSt, 2, 'st')})` : ''
    }),
    makeRow({
      key: 'jitter',
      label: 'Jitter',
      group: 'primary',
      unit: '%',
      deltaUnit: 'pp',
      decimals: 2,
      basalVal: b.perturbation?.jitterLocalPct,
      postVal: p.perturbation?.jitterLocalPct,
      deltaVal: d.jitterPct
    }),
    makeRow({
      key: 'shimmer',
      label: 'Shimmer',
      group: 'primary',
      unit: '%',
      deltaUnit: 'pp',
      decimals: 2,
      basalVal: b.perturbation?.shimmerLocalPct,
      postVal: p.perturbation?.shimmerLocalPct,
      deltaVal: d.shimmerPct
    }),
    makeRow({
      key: 'hnr',
      label: 'HNR',
      group: 'primary',
      unit: 'dB',
      deltaUnit: 'dB',
      decimals: 1,
      basalVal: b.perturbation?.hnrDb,
      postVal: p.perturbation?.hnrDb,
      deltaVal: d.hnrDb
    }),
    makeRow({
      key: 'cpps',
      label: 'CPPS',
      group: 'primary',
      unit: 'dB',
      deltaUnit: 'dB',
      decimals: 1,
      basalVal: b.perturbation?.cppsDb,
      postVal: p.perturbation?.cppsDb,
      deltaVal: d.cppsDb
    }),
    makeRow({
      key: 'h1MinusH2',
      label: 'H1–H2',
      group: 'secondary',
      unit: 'dB',
      deltaUnit: 'dB',
      decimals: 1,
      basalVal: b.spectral?.h1MinusH2Db,
      postVal: p.spectral?.h1MinusH2Db,
      deltaVal: d.h1MinusH2Db
    }),
    makeRow({
      key: 'highEnergy',
      label: 'E 2–4 kHz',
      group: 'secondary',
      unit: 'dB',
      deltaUnit: 'dB',
      decimals: 1,
      basalVal: b.spectral?.highEnergyRatioDb,
      postVal: p.spectral?.highEnergyRatioDb,
      deltaVal: d.highEnergyRatioDb
    }),
    makeRow({
      key: 'f1',
      label: 'Formante F1',
      group: 'secondary',
      unit: 'Hz',
      deltaUnit: 'Hz',
      decimals: 0,
      basalVal: bF1,
      postVal: pF1,
      deltaVal: d.f1Hz
    }),
    makeRow({
      key: 'f2',
      label: 'Formante F2',
      group: 'secondary',
      unit: 'Hz',
      deltaUnit: 'Hz',
      decimals: 0,
      basalVal: bF2,
      postVal: pF2,
      deltaVal: d.f2Hz
    }),
    makeRow({
      key: 'rms',
      label: 'Nivel RMS',
      group: 'secondary',
      unit: 'dBFS',
      deltaUnit: 'dB',
      decimals: 1,
      basalVal: b.quality?.rmsDb,
      postVal: p.quality?.rmsDb,
      deltaVal: d.rmsDb
    })
  ];
}

function classifyRowGroup(row) {
  const g = String(row.group || row.tier || row.category || '').toLowerCase();
  if (g === 'primary' || g === 'core' || g === 'main') return 'primary';
  if (g === 'secondary' || g === 'extra' || g === 'context') return 'secondary';
  if (row.isSecondary === true) return 'secondary';
  if (row.isPrimary === true) return 'primary';
  const key = String(row.key || row.id || '').trim();
  return PRIMARY_ROW_KEYS.has(key) ? 'primary' : 'secondary';
}

function resolveOverallSummary(comparisonResult, fatigueReport, warnings) {
  const report =
    comparisonResult?.iafReport ||
    comparisonResult?.report ||
    comparisonResult?.fatigueReport ||
    fatigueReport ||
    null;
  const overall =
    comparisonResult?.overallResult ||
    comparisonResult?.overall ||
    comparisonResult?.summary ||
    null;

  const hasSubjectMismatch = warnings.some((w) => w.isSubjectMismatch);
  const level =
    overall?.level ||
    comparisonResult?.level ||
    report?.level ||
    (hasSubjectMismatch ? 'NO_CONCLUYENTE' : null);

  const conclusive =
    typeof overall?.conclusive === 'boolean'
      ? overall.conclusive
      : typeof comparisonResult?.conclusive === 'boolean'
        ? comparisonResult.conclusive
        : typeof report?.conclusive === 'boolean'
          ? report.conclusive
          : level !== 'NO_CONCLUYENTE' && !hasSubjectMismatch;

  const score = isFiniteNum(overall?.iafScore)
    ? overall.iafScore
    : isFiniteNum(overall?.score)
      ? overall.score
      : isFiniteNum(comparisonResult?.iafScore)
        ? comparisonResult.iafScore
        : isFiniteNum(report?.iafScore)
          ? report.iafScore
          : null;

  const confidence =
    overall?.confidence ||
    comparisonResult?.confidence ||
    report?.confidence ||
    (conclusive ? 'MEDIA' : 'NULA');

  const phenotype =
    overall?.phenotype ||
    comparisonResult?.phenotype ||
    report?.phenotype ||
    null;

  const blockingReason =
    overall?.blockingReason ||
    comparisonResult?.blockingReason ||
    report?.blockingReason ||
    (hasSubjectMismatch ? 'SUBJECT_MISMATCH' : null);

  let badgeText =
    overall?.badgeText ||
    comparisonResult?.badgeText ||
    '';
  let badgeTone = 'neutral';
  const isInterSubjectRef = Boolean(
    overall?.interSubjectReference || report?.qualityGate?.compatibility?.interSubjectReference
  );

  if (!conclusive || level === 'NO_CONCLUYENTE') {
    badgeText = badgeText || (hasSubjectMismatch ? 'NO CONCLUYENTE · SUJETO ≠' : 'NO CONCLUYENTE');
    badgeTone = 'danger';
  } else if (level === 'FATIGA_MODERADA_ALTA') {
    badgeText =
      badgeText ||
      (isInterSubjectRef
        ? score !== null ? `CONTRASTE MOD-ALTO (${Math.round(score)}/100)` : 'CONTRASTE MOD-ALTO'
        : score !== null ? `FATIGA MOD-ALTA (${Math.round(score)}/100)` : 'FATIGA MOD-ALTO');
    badgeTone = 'danger';
  } else if (level === 'FATIGA_LEVE') {
    badgeText =
      badgeText ||
      (isInterSubjectRef
        ? score !== null ? `CONTRASTE LEVE (${Math.round(score)}/100)` : 'CONTRASTE LEVE'
        : score !== null ? `FATIGA LEVE (${Math.round(score)}/100)` : 'FATIGA LEVE');
    badgeTone = 'warn';
  } else if (level === 'SIN_SIGNOS') {
    badgeText =
      badgeText ||
      (isInterSubjectRef
        ? score !== null ? `EN REF. SANA (${Math.round(score)}/100)` : 'EN REF. SANA'
        : score !== null ? `SIN SIGNOS (${Math.round(score)}/100)` : 'SIN SIGNOS');
    badgeTone = 'ok';
  } else {
    badgeText = badgeText || 'COMPARACIÓN LISTA';
    badgeTone = 'ok';
  }

  let summaryText =
    comparisonResult?.resultSummary ||
    overall?.summaryText ||
    '';
  if (!summaryText) {
    if (!conclusive || level === 'NO_CONCLUYENTE') {
      const reasonDesc = blockingReason
        ? WARNING_EXPLANATIONS[blockingReason] || blockingReason
        : 'Compuerta de calidad o comparabilidad no superada.';
      summaryText = `Resultado general: NO CONCLUYENTE · Confianza: ${confidence} · Motivo: ${reasonDesc}`;
    } else if (isInterSubjectRef) {
      const refLbl =
        overall?.levelLabel ||
        (level === 'FATIGA_MODERADA_ALTA'
          ? 'CONTRASTE ACÚSTICO MOD-ALTO'
          : level === 'FATIGA_LEVE'
            ? 'CONTRASTE ACÚSTICO LEVE'
            : 'SIN DESVIACIÓN RELEVANTE');
      const scoreTxt = score !== null ? `${Math.round(score)}/100` : '--/100';
      summaryText = `Contraste frente a referencia sana: ${refLbl} (${scoreTxt}) · Confianza: ${confidence}`;
    } else {
      const lvlLabel = LEVEL_LABELS[level] || String(level || 'EVALUADO');
      const scoreTxt = score !== null ? `${Math.round(score)}/100` : '--/100';
      const phenoTxt = phenotype ? ` · Fenotipo acústico: ${PHENOTYPE_LABELS[phenotype] || phenotype}` : '';
      summaryText = `Nivel IAF: ${lvlLabel} (${scoreTxt}) · Confianza: ${confidence}${phenoTxt}`;
    }
  }

  let interpretationText =
    comparisonResult?.interpretationText ||
    comparisonResult?.interpretation ||
    comparisonResult?.narrative ||
    overall?.interpretation ||
    '';

  if (!interpretationText) {
    if (!conclusive || level === 'NO_CONCLUYENTE') {
      interpretationText = hasSubjectMismatch
        ? 'Las mediciones corresponden a participantes distintos. Aunque la tabla muestra los valores acústicos individuales para inspección técnica, el Índice Acústico de Fatiga (IAF) no debe interpretarse como cambio vocal intra-sujeto.'
        : 'La comparación no supera todos los criterios de validez o compatibilidad acústica requeridos para emitir un puntaje IAF concluyente. Revise las alertas detalladas arriba y repita la toma en condiciones comparables.';
    } else {
      const triggers = Array.isArray(report?.triggers) ? report.triggers : [];
      if (triggers.length > 0) {
        const triggerParts = triggers.slice(0, 4).map((t) => {
          const dec = t.unit === 'pp' ? 2 : 1;
          return `${t.label} (${formatSigned(t.delta, dec, t.unit || '')})`;
        });
        interpretationText = `Se observan variaciones acústicas exploratorias respecto a la referencia BASAL en: ${triggerParts.join(', ')}. La magnitud y dirección del cambio orientan al patrón acústico mostrado arriba y deben interpretarse considerando el contexto de grabación y las alertas de calidad.`;
      } else {
        interpretationText =
          'Los parámetros acústicos principales (F0, Jitter, Shimmer, HNR y CPPS) se mantienen dentro de rangos estables frente a la referencia BASAL, sin evidencia acústica convergente de fatiga vocal en esta toma.';
      }
    }
  }

  const disclaimerText =
    comparisonResult?.disclaimer ||
    overall?.disclaimer ||
    DEFAULT_DISCLAIMER;

  return {
    conclusive,
    level,
    score,
    confidence,
    phenotype,
    badgeText,
    badgeTone,
    summaryText,
    interpretationText,
    disclaimerText
  };
}

function summarizeHistoryDeltas(entry) {
  const cmp = entry?.comparisonResult || entry?.result || entry || {};
  const rows = Array.isArray(cmp.rows) ? cmp.rows : null;
  const parts = [];

  if (rows && rows.length > 0) {
    const wanted = ['f0', 'jitter', 'shimmer', 'hnr', 'cpps'];
    for (let i = 0; i < wanted.length; i++) {
      const key = wanted[i];
      const row = rows.find((r) => String(r?.key || '').toLowerCase() === key);
      if (!row || row.valid === false) continue;
      const d = unwrapDeltaCell(row, Number.isInteger(row.decimals) ? row.decimals : 1, row.unit || '', { valid: true, num: null }, { valid: true, num: null });
      if (d.valid && d.text !== '--') {
        parts.push(`Δ${row.label || key.toUpperCase()} ${d.text}`);
      }
    }
  } else {
    const d = cmp.report?.deltas || cmp.fatigueReport?.deltas || cmp.deltas || {};
    if (isFiniteNum(d.f0Semitones)) parts.push(`ΔF0 ${formatSigned(d.f0Semitones, 1, 'st')}`);
    if (isFiniteNum(d.jitterPct)) parts.push(`ΔJit ${formatSigned(d.jitterPct, 2, 'pp')}`);
    if (isFiniteNum(d.shimmerPct)) parts.push(`ΔShim ${formatSigned(d.shimmerPct, 2, 'pp')}`);
    if (isFiniteNum(d.hnrDb)) parts.push(`ΔHNR ${formatSigned(d.hnrDb, 1, 'dB')}`);
    if (isFiniteNum(d.cppsDb)) parts.push(`ΔCPPS ${formatSigned(d.cppsDb, 1, 'dB')}`);
  }

  return parts.length > 0 ? parts.join(' · ') : 'Sin deltas válidos';
}

/**
 * Crea el controlador UI para el panel flotante RESULTADOS DE COMPARACIÓN
 * y el selector compacto de vista del espectrograma.
 *
 * @param {ReturnType<import('../state/store.js').createStore>} store
 * @param {{
 *   onSetCurrentAsBasal?: () => void,
 *   onClearComparison?: (opts?: { clearBaseline?: boolean }) => void,
 *   onSpectrogramModeChange?: (mode: string) => void,
 *   onClose?: () => void,
 *   onToggleDrawer?: () => void
 * }} [callbacks={}]
 */
export function createComparisonView(store, callbacks = {}) {
  const cb = callbacks && typeof callbacks === 'object' ? callbacks : {};

  let dom = null;
  let initialized = false;
  let drawerOpen = false;
  let showingHistory = false;
  let selectedHistoryIndex = null;
  let lastStoreDrawerOpen = undefined;
  let inToggleCallback = false;
  let inCloseCallback = false;

  const unsubscribers = [];
  const domCleanups = [];

  function addListener(target, eventName, handler, options) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(eventName, handler, options);
    domCleanups.push(() => target.removeEventListener(eventName, handler, options));
  }

  function queryDom() {
    if (typeof document === 'undefined') return null;
    const byId = (id) => document.getElementById(id);
    const specModeGroup = byId('spec-mode-group');
    const specModeButtons = specModeGroup
      ? Array.from(specModeGroup.querySelectorAll('button[data-spec-mode]'))
      : [];

    return {
      specModeGroup,
      specModeButtons,
      btnOpenComparison: byId('btn-open-comparison'),
      drawer: byId('comparison-drawer'),
      overallBadge: byId('cmp-overall-badge'),
      btnSetBasal: byId('btn-cmp-set-basal'),
      btnHistory: byId('btn-cmp-history'),
      btnClear: byId('btn-cmp-clear'),
      btnClose: byId('btn-cmp-close'),
      mainContent: byId('cmp-main-content'),
      historyBanner: byId('cmp-history-banner'),
      historyBannerText: byId('cmp-history-banner-text'),
      pairBanner: byId('cmp-pair-banner'),
      pairBannerText: byId('cmp-pair-banner-text'),
      btnBackActive: byId('btn-cmp-back-active'),
      basalCardRole: byId('cmp-card-basal-role'),
      postCardRole: byId('cmp-card-post-role'),
      basalColTh: byId('cmp-col-basal-th'),
      postColTh: byId('cmp-col-post-th'),
      basalName: byId('cmp-basal-name'),
      basalMeta: byId('cmp-basal-meta'),
      basalTime: byId('cmp-basal-time'),
      basalQuality: byId('cmp-basal-quality'),
      postName: byId('cmp-post-name'),
      postMeta: byId('cmp-post-meta'),
      postTime: byId('cmp-post-time'),
      postQuality: byId('cmp-post-quality'),
      warningsBox: byId('cmp-warnings-box'),
      metricsTbody: byId('cmp-metrics-tbody'),
      resultSummary: byId('cmp-result-summary'),
      interpretationText: byId('cmp-interpretation-text'),
      disclaimer: byId('cmp-disclaimer'),
      waitingBox: byId('cmp-waiting-box'),
      historyView: byId('cmp-history-view'),
      historyList: byId('cmp-history-list')
    };
  }

  function getSessionHistory() {
    const hist = store?.state?.session?.comparisonHistory;
    return Array.isArray(hist) ? hist : [];
  }

  function getActiveComparisonResult() {
    const session = store?.state?.session || {};
    if (session.comparisonResult) return session.comparisonResult;
    if (session.baselineSnapshot && session.currentSnapshot && session.fatigueReport) {
      return {
        baseline: session.baselineSnapshot,
        post: session.currentSnapshot,
        report: session.fatigueReport,
        rows: buildFallbackRows(session.baselineSnapshot, session.currentSnapshot, session.fatigueReport)
      };
    }
    return null;
  }

  function getDisplayedComparison() {
    const history = getSessionHistory();
    if (selectedHistoryIndex !== null) {
      if (selectedHistoryIndex >= 0 && selectedHistoryIndex < history.length) {
        const entry = history[selectedHistoryIndex];
        return {
          isHistorical: true,
          historyIndex: selectedHistoryIndex,
          comparison: entry?.comparisonResult || entry?.result || entry
        };
      }
      selectedHistoryIndex = null;
    }
    return {
      isHistorical: false,
      historyIndex: null,
      comparison: getActiveComparisonResult()
    };
  }

  function applyBadgeTone(el, tone) {
    if (!el) return;
    el.classList.remove('cmp-badge--ok', 'cmp-badge--warn', 'cmp-badge--danger', 'cmp-badge--violet');
    if (tone === 'ok') el.classList.add('cmp-badge--ok');
    else if (tone === 'warn') el.classList.add('cmp-badge--warn');
    else if (tone === 'danger') el.classList.add('cmp-badge--danger');
    else if (tone === 'violet') el.classList.add('cmp-badge--violet');
  }

  function createQualityPill(grade) {
    const span = document.createElement('span');
    span.className = 'cmp-validity';
    if (grade === 'OK') {
      span.classList.add('cmp-validity--ok');
      span.textContent = 'OK';
    } else if (grade === 'WARN') {
      span.classList.add('cmp-validity--warn');
      span.textContent = 'WARN';
    } else if (grade === 'INVALID') {
      span.classList.add('cmp-validity--invalid');
      span.textContent = 'INVALID';
    } else {
      span.classList.add('cmp-validity--na');
      span.textContent = 'N/D';
    }
    return span;
  }

  function renderRecordingCard(info, els) {
    setTextIfChanged(els.name, info.name);
    setTitleIfChanged(els.name, info.name);
    setTextIfChanged(els.meta, info.metaLine);
    setTitleIfChanged(els.meta, info.metaLine);
    setTextIfChanged(els.time, info.timeLine);

    if (els.quality) {
      els.quality.replaceChildren();
      const techSpan = document.createElement('span');
      techSpan.textContent = info.techLine;
      els.quality.appendChild(techSpan);
      els.quality.appendChild(createQualityPill(info.qualityGrade));
    }
  }

  function renderWarnings(warnings) {
    if (!dom?.warningsBox) return;
    if (!Array.isArray(warnings) || warnings.length === 0) {
      dom.warningsBox.replaceChildren();
      setVisible(dom.warningsBox, false);
      dom.warningsBox.classList.remove('cmp-warnings-box--critical');
      return;
    }

    const hasCritical = warnings.some((w) => w.isCritical || w.isSubjectMismatch);
    const hasSubjectMismatch = warnings.some((w) => w.isSubjectMismatch);

    dom.warningsBox.classList.toggle('cmp-warnings-box--critical', hasCritical);
    setVisible(dom.warningsBox, true);
    dom.warningsBox.replaceChildren();

    const titleEl = document.createElement('div');
    titleEl.className = 'cmp-warnings-box__title';
    titleEl.textContent = hasSubjectMismatch
      ? 'INCOMPATIBILIDAD CRÍTICA · PARTICIPANTE / SUJETO DISTINTO'
      : hasCritical
        ? `ADVERTENCIAS BLOQUEANTES / INCOMPATIBILIDAD (${warnings.length})`
        : `ADVERTENCIAS DE COMPARABILIDAD Y CALIDAD (${warnings.length})`;
    dom.warningsBox.appendChild(titleEl);

    const ul = document.createElement('ul');
    ul.className = 'cmp-warning-list';

    for (let i = 0; i < warnings.length; i++) {
      const w = warnings[i];
      const li = document.createElement('li');
      li.className = w.isCritical || w.isSubjectMismatch
        ? 'cmp-warning-item cmp-warning-item--critical'
        : 'cmp-warning-item';

      const codeSpan = document.createElement('span');
      codeSpan.className = 'cmp-warning-code';
      codeSpan.textContent = w.code;

      const msgSpan = document.createElement('span');
      msgSpan.textContent = w.message;

      li.appendChild(codeSpan);
      li.appendChild(msgSpan);
      ul.appendChild(li);
    }

    dom.warningsBox.appendChild(ul);
  }

  function renderMetricsTable(comparison, baselineSnap, postSnap, fatigueReport) {
    if (!dom?.metricsTbody) return;
    dom.metricsTbody.replaceChildren();

    const primaryInput = Array.isArray(comparison?.rows) ? comparison.rows : [];
    const secondaryInput = Array.isArray(comparison?.secondaryRows) ? comparison.secondaryRows : [];
    const rawRows =
      primaryInput.length > 0
        ? [...primaryInput, ...secondaryInput]
        : buildFallbackRows(baselineSnap, postSnap, fatigueReport);

    const primaryRows = [];
    const secondaryRows = [];
    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i];
      if (!r || typeof r !== 'object') continue;
      if (classifyRowGroup(r) === 'primary') primaryRows.push(r);
      else secondaryRows.push(r);
    }

    const frag = document.createDocumentFragment();

    const appendMetricRow = (row) => {
      const tr = document.createElement('tr');
      const decimals = Number.isInteger(row.decimals) ? row.decimals : 1;
      const unit = row.unit ? String(row.unit) : '';

      const basalCell = unwrapMetricCell(
        row.basal ?? row.baseline ?? row.basalValue ?? row.baselineValue ?? row.basalText ?? row.baselineText,
        decimals,
        unit
      );
      const postCell = unwrapMetricCell(
        row.post ?? row.current ?? row.postValue ?? row.postText,
        decimals,
        unit
      );
      const deltaCell = unwrapDeltaCell(row, decimals, unit, basalCell, postCell);

      const statusUpper = String(row.status || '').trim().toUpperCase();
      const rowExplicitInvalid =
        row.valid === false ||
        statusUpper === 'INVALID' ||
        statusUpper === 'INVÁLIDA';
      const isRowValid = !rowExplicitInvalid && basalCell.valid && postCell.valid && deltaCell.valid;
      const isRowWarn = isRowValid && (statusUpper === 'WARN' || statusUpper === 'ALERTA' || row.warning === true);
      const isRowNa = !isRowValid && (statusUpper === 'N/A' || statusUpper === 'UNAVAILABLE') && !rowExplicitInvalid;

      if (!isRowValid) {
        tr.className = 'cmp-row--invalid';
      }

      // 1. Parámetro
      const tdParam = document.createElement('td');
      tdParam.className = 'cmp-col-param';
      const paramLabel = row.label || row.name || row.key || '--';
      tdParam.textContent = unit && !String(paramLabel).includes(unit)
        ? `${paramLabel} (${unit})`
        : String(paramLabel);
      tr.appendChild(tdParam);

      // 2. BASAL
      const tdBasal = document.createElement('td');
      tdBasal.className = 'num cmp-col-basal';
      tdBasal.textContent = basalCell.valid ? basalCell.text : '--';
      tr.appendChild(tdBasal);

      // 3. POST-TAREA
      const tdPost = document.createElement('td');
      tdPost.className = 'num cmp-col-post';
      tdPost.textContent = postCell.valid ? postCell.text : '--';
      tr.appendChild(tdPost);

      // 4. Diferencia
      const tdDelta = document.createElement('td');
      tdDelta.className = 'num cmp-col-delta';
      if (isRowValid && deltaCell.valid) {
        tdDelta.textContent = deltaCell.text;
        const sev = String(row.deltaSeverity || row.severity || '').toLowerCase();
        if (sev === 'danger' || sev === 'high' || sev === 'worsening') {
          tdDelta.classList.add('cmp-delta--danger');
        } else if (sev === 'warn' || sev === 'mild') {
          tdDelta.classList.add('cmp-delta--warn');
        } else if (sev === 'ok' || sev === 'favorable' || sev === 'stable') {
          tdDelta.classList.add('cmp-delta--ok');
        }
      } else {
        tdDelta.textContent = '--';
        tdDelta.classList.add('cmp-delta--muted');
      }
      tr.appendChild(tdDelta);

      // 5. Validez
      const tdVal = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = 'cmp-validity';
      const reasonCode =
        row.reasonCode ||
        row.invalidReason ||
        basalCell.reasonCode ||
        postCell.reasonCode ||
        null;
      const reasonDetail =
        row.reason ||
        row.validityDetail ||
        (reasonCode ? WARNING_EXPLANATIONS[reasonCode] || reasonCode : '');

      if (isRowValid && !isRowWarn) {
        badge.classList.add('cmp-validity--ok');
        badge.textContent = 'VÁLIDA';
        if (reasonDetail) badge.title = String(reasonDetail);
      } else if (isRowWarn) {
        badge.classList.add('cmp-validity--warn');
        badge.textContent = 'ALERTA';
        badge.title = reasonCode
          ? `${reasonCode}${reasonDetail && reasonDetail !== reasonCode ? `: ${reasonDetail}` : ''}`
          : String(reasonDetail || 'Métrica válida con advertencia de calidad.');
      } else if (isRowNa) {
        badge.classList.add('cmp-validity--na');
        badge.textContent = reasonCode === 'REQUIRES_SUSTAINED_VOWEL' ? 'N/A HABLA' : 'N/D';
        badge.title = reasonCode === 'REQUIRES_SUSTAINED_VOWEL'
          ? WARNING_EXPLANATIONS.REQUIRES_SUSTAINED_VOWEL
          : reasonCode
            ? `No disponible (${reasonCode})`
            : 'Métrica no disponible en al menos una toma.';
      } else {
        badge.classList.add('cmp-validity--invalid');
        badge.textContent = 'INVÁLIDA';
        badge.title = reasonCode
          ? `Motivo (${reasonCode})${reasonDetail && reasonDetail !== reasonCode ? `: ${reasonDetail}` : ''}`
          : String(reasonDetail || 'Métrica no válida; no se sustituye por 0.');
      }
      tdVal.appendChild(badge);
      tr.appendChild(tdVal);

      frag.appendChild(tr);
    };

    for (let i = 0; i < primaryRows.length; i++) {
      appendMetricRow(primaryRows[i]);
    }

    if (secondaryRows.length > 0) {
      const sepTr = document.createElement('tr');
      sepTr.className = 'cmp-row-separator';
      const sepTd = document.createElement('td');
      sepTd.colSpan = 5;
      sepTd.textContent = 'MÉTRICAS SECUNDARIAS · ESPECTRO, FORMANTES Y NIVEL';
      sepTr.appendChild(sepTd);
      frag.appendChild(sepTr);

      for (let i = 0; i < secondaryRows.length; i++) {
        appendMetricRow(secondaryRows[i]);
      }
    }

    dom.metricsTbody.appendChild(frag);
  }

  function renderWaitingBox(baselineSnapshot) {
    if (!dom?.waitingBox) return;
    dom.waitingBox.replaceChildren();

    const titleEl = document.createElement('div');
    titleEl.className = 'cmp-waiting-box__title';

    if (baselineSnapshot) {
      const info = extractRecordingInfo(baselineSnapshot, baselineSnapshot);
      titleEl.textContent = 'BASAL FIJADA · ESPERANDO SEGUNDA GRABACIÓN (POST-TAREA)';
      dom.waitingBox.appendChild(titleEl);

      const summaryBox = document.createElement('div');
      summaryBox.className = 'cmp-waiting-box__summary';

      const line1 = document.createElement('div');
      line1.textContent = `Grabación BASAL: ${info.name}`;
      const line2 = document.createElement('div');
      line2.textContent = info.metaLine;
      const line3 = document.createElement('div');
      line3.textContent = info.timeLine;
      const line4 = document.createElement('div');
      line4.textContent = `${info.techLine} · Calidad: ${info.qualityGrade}`;

      summaryBox.appendChild(line1);
      summaryBox.appendChild(line2);
      summaryBox.appendChild(line3);
      summaryBox.appendChild(line4);

      if (info.f0Hz !== null || info.cppsDb !== null) {
        const line5 = document.createElement('div');
        line5.textContent = `Referencia rápida: F0 ${formatNum(info.f0Hz, 1, 'Hz')} · CPPS ${formatNum(info.cppsDb, 1, 'dB')}`;
        summaryBox.appendChild(line5);
      }
      dom.waitingBox.appendChild(summaryBox);

      const steps = document.createElement('ol');
      steps.className = 'cmp-waiting-box__steps';
      const stepTexts = [
        'Capture por micrófono, importe un archivo local o cargue una grabación desde la Base de Datos correspondiente a la toma POST-TAREA (idealmente del mismo sujeto y la misma vocal).',
        'Pulse ANALIZAR para extraer F0, Jitter, Shimmer, HNR, CPPS y formantes, o pulse COMPARAR directamente para ejecutar la comparación.',
        'También puede usar FIJAR ACTUAL COMO BASAL en esta cabecera para sustituir la grabación de referencia.'
      ];
      for (let i = 0; i < stepTexts.length; i++) {
        const li = document.createElement('li');
        li.textContent = stepTexts[i];
        steps.appendChild(li);
      }
      dom.waitingBox.appendChild(steps);
    } else {
      const pairing = store?.state?.session?.pairingInfo || null;
      if (pairing && pairing.status && pairing.status !== 'MATCHED') {
        titleEl.textContent =
          pairing.status === 'IS_BASAL'
            ? `REGISTRO BASAL SELECCIONADO (${pairing.descriptor?.sessionLabel || 'B1'})`
            : 'SIN CORRESPONDENCIA BASAL EN LA BIBLIOTECA';
        dom.waitingBox.appendChild(titleEl);

        const notice = document.createElement('div');
        notice.className = 'cmp-pair-banner cmp-pair-banner--warn';
        notice.textContent =
          pairing.message ||
          'No existe un registro BASAL correlativo para esta toma. No se reutilizan referencias anteriores ni se inventan datos.';
        dom.waitingBox.appendChild(notice);
      } else {
        titleEl.textContent = 'SIN GRABACIÓN BASAL NI COMPARACIÓN ACTIVA';
        dom.waitingBox.appendChild(titleEl);
      }

      const steps = document.createElement('ol');
      steps.className = 'cmp-waiting-box__steps';
      const stepTexts = [
        'En la Base de Datos (BD), seleccione un registro POST (ej. B2/B3 o S02/S03) para vincular automáticamente su BASAL real del mismo sujeto y estímulo.',
        'O capture/importe una grabación vocal, pulse ANALIZAR y luego COMPARAR para fijarla manualmente como referencia BASAL.',
        'Al seleccionar otro POST, la referencia BASAL se reemplaza automáticamente sin reutilizar registros previos.'
      ];
      for (let i = 0; i < stepTexts.length; i++) {
        const li = document.createElement('li');
        li.textContent = stepTexts[i];
        steps.appendChild(li);
      }
      dom.waitingBox.appendChild(steps);
    }
  }

  function renderHistoryView(history) {
    if (!dom?.historyList) return;
    dom.historyList.replaceChildren();

    if (!Array.isArray(history) || history.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cmp-history-empty';
      empty.textContent = 'Aún no hay comparaciones registradas en esta sesión.';
      dom.historyList.appendChild(empty);
      return;
    }

    const table = document.createElement('table');
    table.className = 'cmp-history-table';

    const thead = document.createElement('thead');
    const headTr = document.createElement('tr');
    const headers = ['Fecha / Hora', 'BASAL vs POST-TAREA', 'Deltas Clave', 'Resultado', 'Acción'];
    for (let i = 0; i < headers.length; i++) {
      const th = document.createElement('th');
      th.textContent = headers[i];
      headTr.appendChild(th);
    }
    thead.appendChild(headTr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    // store.js inserta la comparación más reciente al inicio (índice 0)
    for (let i = 0; i < history.length; i++) {
      const entry = history[i];
      const cmp = entry?.comparisonResult || entry?.result || entry || {};
      const report = cmp.iafReport || cmp.report || cmp.fatigueReport || null;
      const warnings = normalizeWarningList(cmp, report);
      const overall = resolveOverallSummary(cmp, report, warnings);
      const basalInfo = extractRecordingInfo(cmp.baseline || cmp.basal || cmp.baselineSnapshot, cmp.baselineSnapshot);
      const postInfo = extractRecordingInfo(cmp.post || cmp.postSnapshot || cmp.currentSnapshot, cmp.postSnapshot);
      const ts = entry?.comparedAt || entry?.timestamp || cmp.comparedAt || cmp.timestamp || null;

      const tr = document.createElement('tr');
      if (selectedHistoryIndex === i) {
        tr.className = 'cmp-history-row--selected';
      }

      const tdTime = document.createElement('td');
      tdTime.textContent = formatDateTimeReadable(ts);
      tr.appendChild(tdTime);

      const tdPair = document.createElement('td');
      const pairMain = document.createElement('div');
      pairMain.textContent = `${basalInfo.rawName} → ${postInfo.rawName}`;
      const pairSub = document.createElement('div');
      pairSub.className = 'cmp-history-deltas';
      pairSub.textContent = `Sujetos: ${basalInfo.subjectId || '--'} vs ${postInfo.subjectId || '--'}`;
      tdPair.appendChild(pairMain);
      tdPair.appendChild(pairSub);
      tr.appendChild(tdPair);

      const tdDeltas = document.createElement('td');
      tdDeltas.className = 'cmp-history-deltas';
      tdDeltas.textContent = summarizeHistoryDeltas(entry);
      tr.appendChild(tdDeltas);

      const tdRes = document.createElement('td');
      const resBadge = document.createElement('span');
      resBadge.className = 'cmp-badge';
      applyBadgeTone(resBadge, overall.badgeTone);
      resBadge.textContent = overall.badgeText;
      tdRes.appendChild(resBadge);
      tr.appendChild(tdRes);

      const tdAct = document.createElement('td');
      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.className = 'sci-btn cmp-action-btn';
      viewBtn.textContent = 'VER';
      viewBtn.dataset.historyIndex = String(i);
      tdAct.appendChild(viewBtn);
      tr.appendChild(tdAct);

      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    dom.historyList.appendChild(table);
  }

  function syncSpectrogramModeButtons() {
    if (!dom) return;
    const session = store?.state?.session || {};
    const ui = store?.state?.ui || {};
    const hasBaselineStft = Boolean(session.baselineStft);

    setVisible(dom.specModeGroup, hasBaselineStft);
    if (!hasBaselineStft) return;

    const rawMode = ui.spectrogramMode || ui.specMode || 'auto';
    const isDualAuto =
      Boolean(ui.compareMode) ||
      (Boolean(session.baselineStft) &&
        store?.state?.capture?.sessionId !== session.baselineStft.takeId);
    const activeMode = SPEC_MODES.includes(rawMode) ? rawMode : (isDualAuto ? 'dual' : 'post');

    for (let i = 0; i < dom.specModeButtons.length; i++) {
      const btn = dom.specModeButtons[i];
      const mode = btn.dataset.specMode;
      const isActive = mode === activeMode;
      btn.classList.toggle('spec-mode-btn--active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }

  function syncDrawerVisibility() {
    if (!dom) return;
    if (dom.drawer) {
      dom.drawer.hidden = !drawerOpen;
      dom.drawer.classList.toggle('cmp-drawer--open', drawerOpen);
    }
    if (dom.btnOpenComparison) {
      dom.btnOpenComparison.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false');
      dom.btnOpenComparison.classList.toggle('sci-btn--active-cyan', drawerOpen);
    }
  }

  function sync() {
    if (!initialized || !dom) return;

    const session = store?.state?.session || {};
    const ui = store?.state?.ui || {};
    const system = store?.state?.system || {};
    const analysis = store?.state?.analysis || {};
    const history = getSessionHistory();

    // Sincronizar con bandera opcional store.state.ui.comparisonDrawerOpen si cambió externamente
    if (typeof ui.comparisonDrawerOpen === 'boolean' && ui.comparisonDrawerOpen !== lastStoreDrawerOpen) {
      lastStoreDrawerOpen = ui.comparisonDrawerOpen;
      drawerOpen = ui.comparisonDrawerOpen;
    }

    // 1. Botones de modo del espectrograma
    syncSpectrogramModeButtons();

    // 2. Botón RESULTADOS en la barra inferior
    const hasAnyComparisonState = Boolean(
      session.baselineSnapshot ||
      session.comparisonResult ||
      (session.baselineSnapshot && session.fatigueReport) ||
      history.length > 0
    );
    setVisible(dom.btnOpenComparison, hasAnyComparisonState);

    // 3. Visibilidad del cajón flotante
    syncDrawerVisibility();

    // 4. Botones de cabecera
    if (dom.btnHistory) {
      setTextIfChanged(dom.btnHistory, `HISTORIAL (${history.length})`);
      dom.btnHistory.classList.toggle('sci-btn--active-cyan', showingHistory);
    }

    const isBusy = system.status === FSM_STATES.ANALYZING || system.status === FSM_STATES.ACQUIRING;
    const hasCurrentAnalysis = Boolean(analysis.ready && (analysis.snapshot || session.currentSnapshot));
    if (dom.btnSetBasal) {
      dom.btnSetBasal.disabled = isBusy || !hasCurrentAnalysis;
    }
    if (dom.btnClear) {
      const canClear = Boolean(
        session.comparisonResult ||
        session.fatigueReport ||
        session.baselineSnapshot ||
        selectedHistoryIndex !== null
      );
      dom.btnClear.disabled = !canClear;
    }

    // 5. Renderizado de vista (Historial vs Comparación vs Esperando)
    const displayed = getDisplayedComparison();
    const comparison = displayed.comparison;

    if (showingHistory) {
      setVisible(dom.mainContent, false);
      setVisible(dom.waitingBox, false);
      setVisible(dom.historyView, true);
      renderHistoryView(history);
      if (dom.overallBadge) {
        setTextIfChanged(dom.overallBadge, `HISTORIAL · ${history.length}`);
        applyBadgeTone(dom.overallBadge, 'violet');
      }
      return;
    }

    setVisible(dom.historyView, false);

    if (comparison) {
      setVisible(dom.mainContent, true);
      setVisible(dom.waitingBox, false);

      if (dom.historyBanner) {
        setVisible(dom.historyBanner, displayed.isHistorical);
        if (displayed.isHistorical && dom.historyBannerText) {
          setTextIfChanged(
            dom.historyBannerText,
            `Visualizando registro #${displayed.historyIndex + 1} del historial de sesión.`
          );
        }
      }

      if (dom.pairBanner) {
        const pairing = !displayed.isHistorical ? session.pairingInfo : null;
        const showPair = Boolean(pairing && pairing.status === 'MATCHED' && pairing.pairKey);
        setVisible(dom.pairBanner, showPair);
        if (showPair && dom.pairBannerText) {
          const d = pairing.descriptor || {};
          const bd = pairing.basalDescriptor || {};
          const ct = pairing.clinicalTarget || null;
          const modeLabel =
            comparison?.overallResult?.analysisModeLabel ||
            comparison?.analysisModeLabel ||
            '';
          const pairSummary = [
            'VINCULACIÓN AUTOMÁTICA VERIFICADA',
            modeLabel || '',
            ct && ct.alterationType !== 'UNSPECIFIED' ? `Alteración: ${ct.alterationLabel}` : '',
            ct && (ct.unitKind || ct.acousticUnitLabel) ? `Unidad: ${ct.displayUnit}` : '',
            d.corpus ? `Corpus: ${d.corpus}` : '',
            d.subjectId ? `Sujeto: ${d.subjectId}` : '',
            d.stimulusId ? `Estímulo: ${d.stimulusId}` : '',
            d.micId ? `Mic: ${d.micId}` : '',
            `${bd.sessionLabel || 'BASAL'} ↔ ${d.sessionLabel || 'POST'}`,
            `ID Par: ${pairing.pairKey}`
          ]
            .filter(Boolean)
            .join(' · ');
          setTextIfChanged(dom.pairBannerText, pairSummary);
          dom.pairBanner.classList.toggle(
            'cmp-pair-banner--warn',
            Boolean(pairing.validation && pairing.validation.warnings?.length > 0)
          );
        }
      }

      const fatigueReport =
        comparison.iafReport ||
        comparison.report ||
        comparison.fatigueReport ||
        session.fatigueReport ||
        null;
      const basalFallback = displayed.isHistorical ? comparison.baselineSnapshot || comparison.baseline : session.baselineSnapshot;
      const postFallback = displayed.isHistorical ? comparison.postSnapshot || comparison.post : session.currentSnapshot;

      const basalInfo = extractRecordingInfo(comparison.baseline || comparison.basal || basalFallback, basalFallback);
      const postInfo = extractRecordingInfo(comparison.post || comparison.current || postFallback, postFallback);

      const isVowelRef = Boolean(
        comparison.overallResult?.interSubjectReference ||
        (!displayed.isHistorical && isInterSubjectReferenceScope(session.pairingInfo?.comparisonScope))
      );
      const isVowelOnlyScope = session.pairingInfo?.comparisonScope === 'INTER_SUBJECT_VOWEL_REFERENCE';
      setTextIfChanged(
        dom.basalCardRole,
        isVowelRef ? (isVowelOnlyScope ? 'REFERENCIA SANA · VOCAL' : 'CONTROL SANO · REFERENCIA') : 'BASAL · REFERENCIA'
      );
      setTextIfChanged(dom.postCardRole, isVowelRef ? 'VOZ ALTERADA · COMPARADA' : 'POST-TAREA · COMPARADA');
      setTextIfChanged(dom.basalColTh, isVowelRef ? 'REF. SANA' : 'BASAL');
      setTextIfChanged(dom.postColTh, isVowelRef ? 'ALTERADA' : 'POST-TAREA');

      renderRecordingCard(basalInfo, {
        name: dom.basalName,
        meta: dom.basalMeta,
        time: dom.basalTime,
        quality: dom.basalQuality
      });
      renderRecordingCard(postInfo, {
        name: dom.postName,
        meta: dom.postMeta,
        time: dom.postTime,
        quality: dom.postQuality
      });

      const warnings = normalizeWarningList(comparison, fatigueReport);
      renderWarnings(warnings);

      renderMetricsTable(comparison, basalFallback, postFallback, fatigueReport);

      const overall = resolveOverallSummary(comparison, fatigueReport, warnings);
      if (dom.overallBadge) {
        setTextIfChanged(dom.overallBadge, overall.badgeText);
        applyBadgeTone(dom.overallBadge, overall.badgeTone);
      }
      setTextIfChanged(dom.resultSummary, overall.summaryText);
      setTextIfChanged(dom.interpretationText, overall.interpretationText);
      setTextIfChanged(dom.disclaimer, overall.disclaimerText || IAF_CONFIG.DISCLAIMER_SHORT);
    } else {
      setVisible(dom.mainContent, false);
      setVisible(dom.waitingBox, true);
      renderWaitingBox(session.baselineSnapshot || null);

      if (dom.overallBadge) {
        if (session.baselineSnapshot) {
          setTextIfChanged(dom.overallBadge, 'BASAL FIJADA · ESPERANDO POST');
          applyBadgeTone(dom.overallBadge, 'violet');
        } else {
          setTextIfChanged(dom.overallBadge, 'SIN COMPARACIÓN');
          applyBadgeTone(dom.overallBadge, 'neutral');
        }
      }
    }
  }

  function syncStoreDrawerFlag(nextOpen) {
    if (store?.state?.ui && 'comparisonDrawerOpen' in store.state.ui) {
      store.state.ui.comparisonDrawerOpen = Boolean(nextOpen);
      lastStoreDrawerOpen = Boolean(nextOpen);
    }
  }

  function open() {
    if (!initialized) return;
    drawerOpen = true;
    showingHistory = false;
    syncStoreDrawerFlag(true);
    sync();
  }

  function close() {
    if (!initialized) return;
    const wasOpen = drawerOpen;
    if (!wasOpen && dom?.drawer?.hidden) return;
    drawerOpen = false;
    syncDrawerVisibility();

    if (wasOpen && typeof cb.onClose === 'function' && !inCloseCallback) {
      const prevStoreOpen = store?.state?.ui?.comparisonDrawerOpen;
      inCloseCallback = true;
      try {
        cb.onClose();
      } finally {
        inCloseCallback = false;
      }
      if (store?.state?.ui && 'comparisonDrawerOpen' in store.state.ui && store.state.ui.comparisonDrawerOpen === prevStoreOpen) {
        syncStoreDrawerFlag(false);
      }
    } else {
      syncStoreDrawerFlag(false);
    }
  }

  function toggle() {
    if (!initialized || inToggleCallback) return;
    const nextOpen = !drawerOpen;
    drawerOpen = nextOpen;
    if (nextOpen) {
      showingHistory = false;
    }
    sync();

    if (typeof cb.onToggleDrawer === 'function') {
      const prevStoreOpen = store?.state?.ui?.comparisonDrawerOpen;
      inToggleCallback = true;
      try {
        cb.onToggleDrawer(drawerOpen);
      } finally {
        inToggleCallback = false;
      }
      if (store?.state?.ui && 'comparisonDrawerOpen' in store.state.ui && store.state.ui.comparisonDrawerOpen === prevStoreOpen) {
        syncStoreDrawerFlag(drawerOpen);
      }
    } else {
      syncStoreDrawerFlag(drawerOpen);
    }
  }

  function bindEvents() {
    if (!dom) return;

    // 1. Selector compacto de modo del espectrograma (DUAL / DIF / POST / BASAL)
    for (let i = 0; i < dom.specModeButtons.length; i++) {
      const btn = dom.specModeButtons[i];
      addListener(btn, 'click', () => {
        const mode = btn.dataset.specMode;
        if (!mode || !SPEC_MODES.includes(mode)) return;
        if (typeof cb.onSpectrogramModeChange === 'function') {
          cb.onSpectrogramModeChange(mode);
        } else if (store?.state?.ui) {
          store.state.ui.spectrogramMode = mode;
          if (typeof store.emit === 'function') {
            store.emit('ui:changed', store.state.ui);
          } else {
            sync();
          }
        }
      });
    }

    // 2. Botón RESULTADOS en la barra inferior
    addListener(dom.btnOpenComparison, 'click', (e) => {
      e.stopPropagation();
      toggle();
    });

    // 3. Botones de cabecera del cajón #comparison-drawer
    addListener(dom.btnClose, 'click', () => {
      close();
    });

    addListener(dom.btnSetBasal, 'click', () => {
      showingHistory = false;
      selectedHistoryIndex = null;
      if (typeof cb.onSetCurrentAsBasal === 'function') {
        cb.onSetCurrentAsBasal();
      }
    });

    addListener(dom.btnHistory, 'click', () => {
      showingHistory = !showingHistory;
      sync();
    });

    addListener(dom.btnClear, 'click', (e) => {
      selectedHistoryIndex = null;
      showingHistory = false;
      // Por defecto limpia la comparación activa y la referencia BASAL para iniciar una nueva comparación (preservando historial);
      // Shift+Clic conserva la BASAL actual y limpia solo la comparación activa.
      const clearBaseline = !e.shiftKey;
      if (typeof cb.onClearComparison === 'function') {
        cb.onClearComparison({ clearBaseline });
      } else if (typeof store?.clearComparison === 'function') {
        store.clearComparison({ clearBaseline });
      }
    });

    addListener(dom.btnBackActive, 'click', () => {
      selectedHistoryIndex = null;
      showingHistory = false;
      sync();
    });

    // 4. Delegación de clic en botones VER del historial
    addListener(dom.historyList, 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const btn = target.closest('button[data-history-index]');
      if (!btn) return;
      const idx = Number.parseInt(btn.dataset.historyIndex, 10);
      if (!Number.isInteger(idx) || idx < 0) return;
      selectedHistoryIndex = idx;
      showingHistory = false;
      sync();
    });

    // 5. Cerrar con tecla Escape
    if (typeof document !== 'undefined') {
      addListener(document, 'keydown', (e) => {
        if (drawerOpen && e.key === 'Escape') {
          e.preventDefault();
          close();
          if (dom?.btnOpenComparison && !dom.btnOpenComparison.hidden) {
            dom.btnOpenComparison.focus();
          }
        }
      });
    }
  }

  function init() {
    if (initialized) {
      sync();
      return;
    }
    dom = queryDom();
    initialized = true;
    if (typeof store?.state?.ui?.comparisonDrawerOpen === 'boolean') {
      lastStoreDrawerOpen = store.state.ui.comparisonDrawerOpen;
      drawerOpen = store.state.ui.comparisonDrawerOpen;
    }
    bindEvents();

    if (typeof store?.on === 'function') {
      unsubscribers.push(store.on('session:updated', () => {
        // Si llega una nueva comparación activa, salir del preview histórico si estaba vacío
        if (store.state.session?.comparisonResult && selectedHistoryIndex !== null && !showingHistory) {
          selectedHistoryIndex = null;
        }
        sync();
      }));
      unsubscribers.push(store.on('ui:changed', () => sync()));
      unsubscribers.push(store.on('state:changed', () => sync()));
      unsubscribers.push(store.on('analysis:complete', () => sync()));
    }

    sync();
  }

  function destroy() {
    for (let i = 0; i < domCleanups.length; i++) {
      try {
        domCleanups[i]();
      } catch {
        // Ignorar errores de limpieza en teardown
      }
    }
    domCleanups.length = 0;

    for (let i = 0; i < unsubscribers.length; i++) {
      try {
        unsubscribers[i]();
      } catch {
        // Ignorar errores de desuscripción
      }
    }
    unsubscribers.length = 0;

    drawerOpen = false;
    showingHistory = false;
    selectedHistoryIndex = null;
    lastStoreDrawerOpen = undefined;
    inToggleCallback = false;
    inCloseCallback = false;
    dom = null;
    initialized = false;
  }

  return {
    init,
    sync,
    open,
    close,
    toggle,
    destroy
  };
}

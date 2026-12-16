/**
 * Intérprete cognitivo acústico-orientativo para SISTEMA_COGNITIVO_VOZ.
 * Traduce métricas puntuales, informes IAF (Basal vs. Post-Tarea) y eventos operativos
 * a textos compactos (#cog-status <= 27 car., #cog-msg <= 118 car.) y tooltips detallados.
 * Lenguaje estrictamente descriptivo y exploratorio; prohibido vocabulario diagnóstico clínico.
 * Plan Maestro v1.4 — Secciones 4.4.1 y 4.5 — Agente 5 (Análisis Cognitivo).
 */
import {
  ALGORITHM_VERSIONS,
  IAF_CONFIG,
  NORMATIVE_RANGES,
  UI_CONFIG
} from '../config/constants.js';
import { summarizeProvenanceShort } from '../audio/audioMetadata.js';
import {
  ACOUSTIC_ANALYSIS_MODES,
  PERTURBATION_SUSTAINED_ONLY_METRICS,
  resolveAcousticAnalysisMode
} from '../audio/basalPostLinker.js';
import {
  computeVocalFatigueIAF,
  evaluateQualityGate
} from './fatigueRules.js';

const MAX_STATUS = UI_CONFIG.MAX_COG_STATUS_CHARS; // 27
const MAX_MSG = UI_CONFIG.MAX_COG_MSG_CHARS; // 118

const BLOCK_LABELS = Object.freeze({
  periodicityNoise: 'Periodicidad / Ruido',
  glottalPerturbation: 'Perturbación Glótica',
  sourceSpectral: 'Fuente / Pendiente',
  laryngealTract: 'Control Laríngeo / Tracto'
});

const PHENOTYPE_LABELS = Object.freeze({
  soplado: 'soplado (hipofuncional)',
  tenso: 'tenso (hiperfuncional)',
  mixto: 'mixto',
  neutro: 'neutro'
});

const LEVEL_LABELS = Object.freeze({
  NO_CONCLUYENTE: 'NO CONCLUYENTE',
  SIN_SIGNOS: 'SIN SIGNOS DE FATIGA',
  FATIGA_LEVE: 'FATIGA LEVE',
  FATIGA_MODERADA_ALTA: 'FATIGA MODERADA-ALTA'
});

const FLAG_DESCRIPTIONS = Object.freeze({
  MISSING_SNAPSHOT: 'Falta instantánea de análisis.',
  SUBJECT_MISMATCH: 'Participantes distintos entre BASAL y POST: no deben compararse como cambios intra-sujeto de fatiga vocal.',
  INTER_SUBJECT_REFERENCE: 'Comparación inter-sujeto frente a referencia basal sana de la misma vocal: los deltas reflejan diferencias acústicas respecto al hablante sano de referencia y no cambios longitudinales intra-sujeto.',
  UNSUPPORTED_LOW_SAMPLE_RATE: 'Frecuencia de muestreo < 11 kHz no soportada.',
  RECORDING_TOO_SHORT: 'Grabación total inferior a 0.80 s.',
  SHORT_VOICED: 'Núcleo vocal estacionario breve (< 0.80 s óptimo / < 0.35 s mínimo).',
  INSUFFICIENT_CYCLES: 'Menos de 20 pares de ciclos glóticos válidos.',
  TOO_QUIET: 'Nivel RMS del segmento por debajo de -42 dBFS.',
  LOW_SNR: 'Relación señal/ruido (SNR) reducida (< 20 dB alerta, < 12 dB inválida).',
  CLIPPING: 'Saturación de entrada (|x| ≥ 0.99) detectada.',
  NON_STATIONARY_SEGMENT: 'Segmento no estacionario o habla conectada (se prioriza CPPS).',
  EXCESSIVE_APERIODICITY: 'Alta proporción de ciclos irregulares rechazados (> 20 %).',
  BROWSER_DSP_ON: 'Procesamiento automático del navegador/SO parcialmente activo.',
  VOWEL_MISMATCH: 'Vocal incompatible entre BASAL y POST (|ΔF1| > 180 Hz o |ΔF2| > 420 Hz).',
  LEVEL_MISMATCH: 'Diferencia de nivel vocal |ΔRMS| > 6.0 dB entre BASAL y POST.',
  DEVICE_CHANGED: 'Cambio de dispositivo de micrófono o tasa de muestreo entre tomas.',
  HIGH_F0_CPPS_EXTENDED: 'F0 ≥ 280 Hz: rango de búsqueda CPPS extendido (> 330 Hz).',
  AUTO_SEGMENT_OUTSIDE_WINDOW: 'Segmento estacionario seleccionado fuera de la ventana visible de 5 s.',
  NON_STANDARD_SAMPLE_RATE: 'Frecuencia de muestreo no estándar detectada.',
  WEIGHTS_RENORMALIZED: 'Pesos del IAF renormalizados por métrica puntual no disponible.',
  CONVERGENCE_CAPPED_TO_MILD: 'Puntaje ≥ 55 acotado a LEVE por criterio de convergencia multi-dominio.',
  SINGLE_DOMAIN_ISOLATED: 'Variación aislada en un solo dominio; sin convergencia multi-dominio.',
  INSUFFICIENT_METRICS: 'Sin métricas acústicas suficientes para emitir estimación.',
  SOURCE_TYPE_MISMATCH: 'Origen de adquisición distinto entre BASAL y POST (BD, archivo o micrófono): puede sesgar HNR, CPPS y espectro.',
  SAMPLE_RATE_MISMATCH: 'Frecuencia de muestreo (Fs) distinta entre BASAL y POST: puede afectar Jitter, Shimmer y alta frecuencia.',
  CHANNEL_POLICY_MISMATCH: 'Número de canales o política de canal distinta entre BASAL y POST: puede alterar amplitud relativa, fase, Shimmer y HNR.',
  FORMAT_MISMATCH: 'Formato o códec de audio distinto entre BASAL y POST: diferencias de contenedor/cuantización pueden sesgar HNR y espectro.',
  LOSSY_COMPRESSION_PRESENT: 'Compresión con pérdida presente (MP3/AAC/OGG/Opus): puede atenuar 2–4 kHz y sesgar HNR, Shimmer, CPPS y H1–H2.',
  SEGMENT_OFFSET_DIFF: 'Desplazamiento temporal distinto entre los segmentos seleccionados de BASAL y POST.',
  DURATION_DIFF: 'Duración analizada distinta entre BASAL y POST (> 0.25 s).',
  PHASE_INVERSION_RISK: 'Correlación negativa entre canales (r < -0.20): riesgo de cancelación de fase; se evitó mezcla automática.',
  EXTENSION_MISMATCH: 'La extensión del archivo no coincide con la firma binaria real del contenedor de audio.',
  LOW_RMS_HIGH_SNR: 'Nivel de grabación moderadamente bajo (-48 a -42 dBFS) con SNR óptima (>= 30 dB) y ciclos glóticos válidos.',
  SPEECH_MODE_PERTURBATION_NA: 'Modo Habla/Palabra: Jitter, Shimmer y HNR requieren vocal sostenida estacionaria; la comparación se apoya en CPPS, F0 y formantes.'
});

const FLAG_TITLES = Object.freeze({
  MISSING_SNAPSHOT: 'Instantánea faltante',
  SUBJECT_MISMATCH: 'Participantes distintos',
  INTER_SUBJECT_REFERENCE: 'Referencia basal inter-sujeto (misma vocal)',
  UNSUPPORTED_LOW_SAMPLE_RATE: 'Frecuencia de muestreo no soportada',
  RECORDING_TOO_SHORT: 'Grabación demasiado corta',
  SHORT_VOICED: 'Núcleo sonoro breve',
  INSUFFICIENT_CYCLES: 'Ciclos glóticos insuficientes',
  TOO_QUIET: 'Nivel vocal muy bajo',
  LOW_SNR: 'Relación señal/ruido baja',
  CLIPPING: 'Saturación (clipping)',
  NON_STATIONARY_SEGMENT: 'Segmento no estacionario',
  EXCESSIVE_APERIODICITY: 'Aperiodicidad elevada',
  BROWSER_DSP_ON: 'DSP del navegador activo',
  VOWEL_MISMATCH: 'Vocal incompatible',
  LEVEL_MISMATCH: 'Diferencia de nivel vocal (RMS)',
  SPEECH_MODE_PERTURBATION_NA: 'Modo Habla / Palabra (CPPS · F0 · Formantes)',
  DEVICE_CHANGED: 'Cambio de micrófono',
  HIGH_F0_CPPS_EXTENDED: 'Rango CPPS extendido (F0 alta)',
  AUTO_SEGMENT_OUTSIDE_WINDOW: 'Segmento fuera de ventana visible',
  NON_STANDARD_SAMPLE_RATE: 'Frecuencia de muestreo no estándar',
  WEIGHTS_RENORMALIZED: 'Pesos IAF renormalizados',
  CONVERGENCE_CAPPED_TO_MILD: 'IAF acotado por convergencia',
  SINGLE_DOMAIN_ISOLATED: 'Variación aislada en un dominio',
  INSUFFICIENT_METRICS: 'Métricas insuficientes',
  SOURCE_TYPE_MISMATCH: 'Origen de adquisición distinto',
  SAMPLE_RATE_MISMATCH: 'Frecuencia de muestreo distinta',
  CHANNEL_POLICY_MISMATCH: 'Configuración de canales distinta',
  FORMAT_MISMATCH: 'Formato o códec distinto',
  LOSSY_COMPRESSION_PRESENT: 'Compresión con pérdida',
  SEGMENT_OFFSET_DIFF: 'Desplazamiento de segmento distinto',
  DURATION_DIFF: 'Duración analizada distinta',
  PHASE_INVERSION_RISK: 'Riesgo de inversión de fase',
  EXTENSION_MISMATCH: 'Extensión de archivo no coincidente',
  LOW_RMS_HIGH_SNR: 'Baja ganancia con SNR óptima'
});

const INFO_ONLY_FLAGS = new Set([
  'HIGH_F0_CPPS_EXTENDED',
  'AUTO_SEGMENT_OUTSIDE_WINDOW',
  'NON_STANDARD_SAMPLE_RATE',
  'WEIGHTS_RENORMALIZED',
  'CONVERGENCE_CAPPED_TO_MILD',
  'SINGLE_DOMAIN_ISOLATED',
  'SEGMENT_OFFSET_DIFF',
  'DURATION_DIFF',
  'INTER_SUBJECT_REFERENCE',
  'LOW_RMS_HIGH_SNR',
  'SPEECH_MODE_PERTURBATION_NA'
]);

const SPEECH_STATIONARITY_REASONS = new Set([
  'SHORT_VOICED',
  'INSUFFICIENT_CYCLES',
  'NON_STATIONARY_SEGMENT',
  'EXCESSIVE_APERIODICITY',
  'UNSTABLE_PERIODICITY',
  'TOO_FEW_CYCLES',
  'NO_PERIODIC_CORE',
  'LOW_PERIODICITY',
  'METRIC_UNAVAILABLE'
]);

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clampText(str, maxLen) {
  const s = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function composeWithSuffix(body, suffix, maxLen = MAX_MSG) {
  const cleanBody = String(body ?? '').replace(/\s+/g, ' ').trim();
  const cleanSuffix = String(suffix ?? '').replace(/\s+/g, ' ').trim();
  if (!cleanSuffix) return clampText(cleanBody, maxLen);
  if (cleanSuffix.length >= maxLen) return clampText(cleanSuffix, maxLen);
  const full = cleanBody ? `${cleanBody} ${cleanSuffix}` : cleanSuffix;
  if (full.length <= maxLen) return full;
  const budget = maxLen - cleanSuffix.length - 1;
  return `${clampText(cleanBody, budget)} ${cleanSuffix}`;
}

function fmtNum(v, decimals = 1, unit = '') {
  if (!isFiniteNum(v)) return '--';
  const txt = v.toFixed(decimals);
  return unit ? `${txt} ${unit}` : txt;
}

function fmtSigned(v, decimals = 1, unit = '', compact = false) {
  if (!isFiniteNum(v)) return '--';
  const norm = Math.abs(v) < 0.5 * Math.pow(10, -decimals) ? 0 : v;
  const sign = norm > 0 ? '+' : '';
  const sep = compact || !unit ? '' : ' ';
  return `${sign}${norm.toFixed(decimals)}${sep}${unit}`;
}

function extractSubjectIdFromSnapshot(snapshot) {
  const raw =
    snapshot?.provenance?.subjectId ??
    snapshot?.subjectId ??
    snapshot?.provenance?.dbMetadata?.subjectId ??
    null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (isFiniteNum(raw)) return String(raw);
  return null;
}

function fnv1a32Str(str, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function formatTriggerCompact(trigger) {
  const dec = trigger.unit === 'pp' ? 2 : trigger.unit === '%' ? 0 : 1;
  return `${trigger.label} ${fmtSigned(trigger.delta, dec, trigger.unit, true)}`;
}

function extractFormants(snapshot) {
  const f = snapshot?.formants || {};
  const f1 = isFiniteNum(f.f1Hz) ? f.f1Hz : (isFiniteNum(f.f1) ? f.f1 : null);
  const f2 = isFiniteNum(f.f2Hz) ? f.f2Hz : (isFiniteNum(f.f2) ? f.f2 : null);
  const f3 = isFiniteNum(f.f3Hz) ? f.f3Hz : (isFiniteNum(f.f3) ? f.f3 : null);
  return { f1, f2, f3, vowel: f.estimatedVowel || null };
}

function extractF0Ref(snapshot) {
  const f0 = snapshot?.f0 || {};
  if (isFiniteNum(f0.medianHz) && f0.medianHz > 0) return f0.medianHz;
  if (isFiniteNum(f0.meanHz) && f0.meanHz > 0) return f0.meanHz;
  return null;
}

function describeFlags(flags) {
  if (!Array.isArray(flags) || flags.length === 0) return 'Ninguna.';
  return flags.map((fl) => `• ${fl}: ${FLAG_DESCRIPTIONS[fl] || 'Alerta acústica operativa.'}`).join('\n');
}

function formatSourceTypeLabel(sourceType) {
  switch (sourceType) {
    case 'database':
      return 'Base de datos';
    case 'file':
      return 'Archivo local';
    case 'microphone':
      return 'Micrófono en vivo';
    default:
      return sourceType || 'Micrófono en vivo';
  }
}

function formatSampleRateLabel(fs) {
  if (!isFiniteNum(fs) || fs <= 0) return '--';
  const khz = fs / 1000;
  const rounded1 = Math.round(khz * 10) / 10;
  return Math.abs(khz - rounded1) < 1e-4 ? `${rounded1.toFixed(1)} kHz` : `${khz.toFixed(2)} kHz`;
}

function formatAlgorithmSummary(versions) {
  const v = versions && typeof versions === 'object' ? versions : ALGORITHM_VERSIONS;
  return `plan=${v.planVersion || '--'} | fft=${v.fft || '--'} | pitch=${v.pitch || '--'} | formants=${v.formants || '--'} | pert=${v.perturbation || '--'} | cpps=${v.cpps || '--'} | cog=${v.cognitive || '--'}`;
}

function formatProvenanceBlockLines(snapshot, indent = '') {
  const prov = snapshot?.provenance || null;
  const seg = snapshot?.segment || {};
  const gStart = isFiniteNum(seg.globalStartSec)
    ? seg.globalStartSec
    : (isFiniteNum(prov?.globalStartSec) ? prov.globalStartSec : seg.startSec);
  const gEnd = isFiniteNum(seg.globalEndSec)
    ? seg.globalEndSec
    : (isFiniteNum(prov?.globalEndSec) ? prov.globalEndSec : seg.endSec);

  if (prov) {
    const idParts = [`ID: ${prov.audioId || '--'}`];
    if (prov.recordId) idParts.push(`Reg: ${prov.recordId}`);
    if (prov.subjectId) idParts.push(`Sujeto: ${prov.subjectId}`);

    const chIdxTxt = isFiniteNum(prov.activeChannelIndex) ? `, ch#${prov.activeChannelIndex}` : '';
    const bitTxt = isFiniteNum(prov.bitDepth) ? ` (${prov.bitDepth}-bit)` : '';
    const durTotalTxt =
      isFiniteNum(prov.durationSeconds) && prov.durationSeconds > 0
        ? ` de ${fmtNum(prov.durationSeconds, 2, 's')}`
        : '';

    return [
      `${indent}Resumen          : ${prov.summaryShort || summarizeProvenanceShort(prov)}`,
      `${indent}Fuente           : ${formatSourceTypeLabel(prov.sourceType)} (${idParts.join(' | ')})`,
      `${indent}Formato / Códec  : ${prov.originalFormat || '--'} / ${prov.codec || '--'}${bitTxt} | Con pérdida: ${prov.isLossy ? 'SÍ' : 'NO'}`,
      `${indent}Muestreo / Can.  : ${formatSampleRateLabel(prov.originalSampleRate)} | ${prov.channelCount || 1}ch (${prov.channelPolicy || 'mono-native'}${chIdxTxt})`,
      `${indent}Segmento global  : [${fmtNum(gStart, 2, 's')} – ${fmtNum(gEnd, 2, 's')}]${durTotalTxt}`,
      `${indent}Checksum         : ${prov.checksum || '--'}`,
      `${indent}Algoritmos       : ${formatAlgorithmSummary(prov.algorithmVersions)}`
    ];
  }

  const fs = snapshot?.sampleRate ?? snapshot?.quality?.sampleRate;
  const dev = snapshot?.deviceLabel ? ` (${snapshot.deviceLabel})` : '';
  return [
    `${indent}Fuente           : Micrófono en vivo${dev}`,
    `${indent}Formato / Códec  : pcm-live / pcm_f32 | Con pérdida: NO`,
    `${indent}Muestreo / Can.  : ${formatSampleRateLabel(fs)} | 1ch (mono-native)`,
    `${indent}Segmento global  : [${fmtNum(gStart, 2, 's')} – ${fmtNum(gEnd, 2, 's')}]`,
    `${indent}Checksum         : --`,
    `${indent}Algoritmos       : ${formatAlgorithmSummary(ALGORITHM_VERSIONS)}`
  ];
}

function getBlockingGuidance(reason, baseline, post, deltas) {
  switch (reason) {
    case 'SUBJECT_MISMATCH': {
      const bSubj = extractSubjectIdFromSnapshot(baseline) || 'BASAL';
      const pSubj = extractSubjectIdFromSnapshot(post) || 'POST';
      return {
        statusTag: 'IAF: SUJETOS DISTINTOS',
        body: `Participantes distintos (${bSubj} vs ${pSubj}). No compare personas distintas.`
      };
    }
    case 'VOWEL_MISMATCH': {
      const vb = extractFormants(baseline).vowel;
      const vp = extractFormants(post).vowel;
      const vPair = vb && vp ? `/${vb}/ vs /${vp}/` : 'distinta';
      const shift =
        isFiniteNum(deltas?.f1Hz) && Math.abs(deltas.f1Hz) > 180
          ? `, ΔF1 ${fmtSigned(deltas.f1Hz, 0, 'Hz', true)}`
          : isFiniteNum(deltas?.f2Hz) && Math.abs(deltas.f2Hz) > 420
            ? `, ΔF2 ${fmtSigned(deltas.f2Hz, 0, 'Hz', true)}`
            : '';
      return {
        statusTag: 'IAF: VOCAL INCOMPATIBLE',
        body: `Vocal incompatible (${vPair}${shift}). Repita la misma vocal.`
      };
    }
    case 'CLIPPING':
      return {
        statusTag: 'IAF: NO CONCL. (CLIPPING)',
        body: 'Saturación (clipping) detectada. Baje ganancia y repita.'
      };
    case 'LOW_SNR':
      return {
        statusTag: 'IAF: NO CONCL. (BAJA SNR)',
        body: 'SNR insuficiente (<12 dB). Reduzca ruido de fondo y repita.'
      };
    case 'TOO_QUIET':
      return {
        statusTag: 'IAF: NO CONCL. (NIVEL)',
        body: 'Señal muy débil (<-42 dBFS). Acérquese al micro y repita.'
      };
    case 'RECORDING_TOO_SHORT':
    case 'SHORT_VOICED':
      return {
        statusTag: 'IAF: NO CONCL. (CORTA)',
        body: 'Vocal sostenida muy corta. Sostenga ≥1.5 s estables y repita.'
      };
    case 'INSUFFICIENT_CYCLES':
      return {
        statusTag: 'IAF: NO CONCL. (CICLOS)',
        body: 'Ciclos glóticos insuficientes (<20). Sostenga vocal estable.'
      };
    case 'UNSUPPORTED_LOW_SAMPLE_RATE':
      return {
        statusTag: 'IAF: Fs NO SOPORTADA',
        body: 'Frecuencia de muestreo <11 kHz. Use micrófono ≥16 kHz.'
      };
    case 'NON_STATIONARY_SEGMENT':
      return {
        statusTag: 'IAF: NO CONCL. (ESTABIL.)',
        body: 'Segmento inestable. Sostenga una vocal continua y repita.'
      };
    default:
      return {
        statusTag: 'IAF: NO CONCLUYENTE',
        body: 'Compuerta de calidad no superada. Repita en entorno estable.'
      };
  }
}

/**
 * Interpreta un análisis puntual único (tras pulsar ANALIZAR) en lenguaje acústico orientativo.
 * @param {object} analysisResult - store.state.analysis o VoiceSnapshot directo
 * @param {boolean} [hasBaseline=false]
 * @returns {{ statusTag: string, message: string, tooltip: string, quality: object }}
 */
export function interpretSingleAnalysis(analysisResult, hasBaseline = false) {
  const snapshot = analysisResult?.snapshot ?? analysisResult ?? null;
  const quality = evaluateQualityGate(snapshot);

  const pert = snapshot?.perturbation || {};
  const q = snapshot?.quality || {};
  const f0Hz = extractF0Ref(snapshot);
  const f = extractFormants(snapshot);
  const seg = snapshot?.segment || {};
  const isConnectedSpeech =
    Boolean(seg.isConnectedSpeech) || quality.flags.includes('NON_STATIONARY_SEGMENT');

  const tooltipLines = [
    'ANÁLISIS ACÚSTICO PUNTUAL (ORIENTATIVO)',
    `Validez: ${quality.grade} | Confianza: ${quality.confidence}${quality.blockingReason ? ` | Bloqueo: ${quality.blockingReason}` : ''}`,
    `Segmento: ${fmtNum(seg.durationSec ?? seg.voicedDurationSec, 2, 's')} (modo: ${seg.selectionMode || 'auto'}) | Vocal est.: ${f.vowel ? `/${f.vowel}/` : '--'}`,
    '--------------------------------------------------',
    `F0 mediana/media : ${fmtNum(f0Hz, 1, 'Hz')} (SD: ${fmtNum(snapshot?.f0?.sdSemitones, 2, 'st')})`,
    `CPPS             : ${fmtNum(pert.cppsDb, 2, 'dB')}`,
    `HNR              : ${fmtNum(pert.hnrDb, 2, 'dB')}`,
    `Jitter local     : ${fmtNum(pert.jitterLocalPct, 2, '%')}`,
    `Shimmer local    : ${fmtNum(pert.shimmerLocalPct, 2, '%')}`,
    `Formantes F1/F2  : ${fmtNum(f.f1, 0, 'Hz')} / ${fmtNum(f.f2, 0, 'Hz')} (F3: ${fmtNum(f.f3, 0, 'Hz')})`,
    `Nivel / SNR      : RMS ${fmtNum(q.rmsDb, 1, 'dBFS')} | SNR ${fmtNum(q.snrDb, 1, 'dB')} | Clip ${isFiniteNum(q.clippingRatio) ? `${(q.clippingRatio * 100).toFixed(2)} %` : '--'}`,
    '--------------------------------------------------',
    'PROCEDENCIA Y TRAZABILIDAD:',
    ...formatProvenanceBlockLines(snapshot),
    '--------------------------------------------------',
    `Alertas:\n${describeFlags(quality.flags)}`,
    `Nota: ${IAF_CONFIG.DISCLAIMER_SHORT} No constituye evaluación ni diagnóstico clínico.`
  ];

  // Caso 1: Compuerta de calidad inválida
  if (quality.grade === 'INVALID') {
    const invalidMap = {
      CLIPPING: {
        statusTag: 'MUESTRA: CLIPPING',
        message: 'Saturación detectada (|x|≥0.99). Reduzca la ganancia del micrófono y repita la toma.'
      },
      RECORDING_TOO_SHORT: {
        statusTag: 'MUESTRA: MUY CORTA',
        message: 'Grabación inferior a 0.80 s. Capture al menos 1.5–2.0 s de vocal sostenida.'
      },
      SHORT_VOICED: {
        statusTag: 'MUESTRA: VOCAL CORTA',
        message: 'Núcleo sonoro <0.35 s. Sostenga una vocal estable ≥1.5 s y vuelva a analizar.'
      },
      TOO_QUIET: {
        statusTag: 'MUESTRA: NIVEL BAJO',
        message: 'Nivel RMS <-42 dBFS. Acérquese al micrófono o aumente ganancia y repita.'
      },
      LOW_SNR: {
        statusTag: 'MUESTRA: SNR BAJA',
        message: 'SNR <12 dB (ruido ambiental alto). Grabe en un lugar más silencioso y repita.'
      },
      INSUFFICIENT_CYCLES: {
        statusTag: 'MUESTRA: POCOS CICLOS',
        message: 'Menos de 20 ciclos glóticos válidos. Sostenga una vocal continua y estable.'
      },
      UNSUPPORTED_LOW_SAMPLE_RATE: {
        statusTag: 'ERROR: Fs < 11 kHz',
        message: 'Frecuencia de muestreo no soportada. Configure el micrófono a ≥16 kHz.'
      }
    };
    const chosen = invalidMap[quality.blockingReason] || {
      statusTag: 'MUESTRA NO VÁLIDA',
      message: 'La señal no supera los criterios mínimos de validez acústica. Repita la toma.'
    };
    return {
      statusTag: clampText(chosen.statusTag, MAX_STATUS),
      message: clampText(chosen.message, MAX_MSG),
      tooltip: tooltipLines.join('\n'),
      quality
    };
  }

  // Caso 2: Evaluación acústica orientativa frente a rangos de referencia (NORMATIVE_RANGES)
  const cppsRef = isConnectedSpeech ? NORMATIVE_RANGES.CPPS_SPEECH_DB : NORMATIVE_RANGES.CPPS_VOWEL_DB;
  let elevatedCount = 0;
  let borderCount = 0;

  if (isFiniteNum(pert.cppsDb)) {
    if (pert.cppsDb < cppsRef.borderMin) elevatedCount++;
    else if (pert.cppsDb < cppsRef.optimalMin) borderCount++;
  }
  if (isFiniteNum(pert.hnrDb)) {
    if (pert.hnrDb < NORMATIVE_RANGES.HNR_DB.borderMin) elevatedCount++;
    else if (pert.hnrDb < NORMATIVE_RANGES.HNR_DB.optimalMin) borderCount++;
  }
  if (isFiniteNum(pert.jitterLocalPct)) {
    if (pert.jitterLocalPct > NORMATIVE_RANGES.JITTER_LOCAL_PCT.borderMax) elevatedCount++;
    else if (pert.jitterLocalPct > NORMATIVE_RANGES.JITTER_LOCAL_PCT.optimalMax) borderCount++;
  }
  if (isFiniteNum(pert.shimmerLocalPct)) {
    if (pert.shimmerLocalPct > NORMATIVE_RANGES.SHIMMER_LOCAL_PCT.borderMax) elevatedCount++;
    else if (pert.shimmerLocalPct > NORMATIVE_RANGES.SHIMMER_LOCAL_PCT.optimalMax) borderCount++;
  }

  let statusTag;
  if (elevatedCount >= 2) {
    statusTag = 'PERIODICIDAD REDUCIDA';
  } else if (elevatedCount === 1 || borderCount >= 2) {
    statusTag = 'VARIACIÓN ACÚSTICA LEVE';
  } else if (quality.grade === 'WARN') {
    statusTag = 'PERFIL ESTABLE (ALERTA)';
  } else {
    statusTag = 'PERFIL ACÚSTICO ESTABLE';
  }

  const metricParts = [];
  if (isFiniteNum(pert.cppsDb)) metricParts.push(`CPPS ${pert.cppsDb.toFixed(1)}dB`);
  if (isFiniteNum(pert.hnrDb)) metricParts.push(`HNR ${pert.hnrDb.toFixed(1)}dB`);
  if (isFiniteNum(pert.jitterLocalPct)) metricParts.push(`Jit ${pert.jitterLocalPct.toFixed(2)}%`);
  const summaryMetrics = metricParts.length > 0 ? `${metricParts.join(', ')}.` : 'Métricas listas.';
  const nextStep = hasBaseline
    ? 'Pulse COMPARAR para IAF vs BASAL.'
    : 'Pulse COMPARAR para fijar BASAL.';
  const warnPrefix = quality.grade === 'WARN' ? `Conf. ${quality.confidence}: ` : '';

  const message = composeWithSuffix(`${warnPrefix}${summaryMetrics}`, nextStep, MAX_MSG);

  return {
    statusTag: clampText(statusTag, MAX_STATUS),
    message,
    tooltip: tooltipLines.join('\n'),
    quality
  };
}

/**
 * Compara BASAL vs POST-TAREA invocando computeVocalFatigueIAF y genera salida compacta + tooltip completo.
 * @param {object} baselineSnapshot
 * @param {object} postSnapshot
 * @returns {{ statusTag: string, message: string, tooltip: string, report: object }}
 */
export function interpretFatigueComparison(baselineSnapshot, postSnapshot, options = {}) {
  const report = computeVocalFatigueIAF(baselineSnapshot, postSnapshot, options);
  const disclaimer = IAF_CONFIG.DISCLAIMER_SHORT;
  const d = report.deltas;

  // Construcción de tabla Basal -> Post -> Delta para tooltip
  const bPert = baselineSnapshot?.perturbation || {};
  const pPert = postSnapshot?.perturbation || {};
  const bSpec = baselineSnapshot?.spectral || {};
  const pSpec = postSnapshot?.spectral || {};
  const bF0 = extractF0Ref(baselineSnapshot);
  const pF0 = extractF0Ref(postSnapshot);
  const bF = extractFormants(baselineSnapshot);
  const pF = extractFormants(postSnapshot);
  const bs = report.blockScores;

  const sMap = {
    cpps: bs.periodicityNoise.metrics.cpps,
    hnr: bs.periodicityNoise.metrics.hnr,
    jitter: bs.glottalPerturbation.metrics.jitter,
    shimmer: bs.glottalPerturbation.metrics.shimmer,
    h1MinusH2: bs.sourceSpectral.metrics.h1MinusH2,
    highEnergy: bs.sourceSpectral.metrics.highEnergy,
    deltaF0: bs.laryngealTract.metrics.deltaF0,
    deltaSdF0: bs.laryngealTract.metrics.deltaSdF0,
    vowelCent: bs.laryngealTract.metrics.vowelCentralization
  };

  const fmtS = (s) => (isFiniteNum(s) ? `s=${s.toFixed(2)}` : 's=--');

  const tableRows = [
    `CPPS (dB)        : ${fmtNum(bPert.cppsDb, 2)} → ${fmtNum(pPert.cppsDb, 2)} | Δ ${fmtSigned(d.cppsDb, 2, 'dB')} (${fmtS(sMap.cpps)})`,
    `HNR (dB)         : ${fmtNum(bPert.hnrDb, 2)} → ${fmtNum(pPert.hnrDb, 2)} | Δ ${fmtSigned(d.hnrDb, 2, 'dB')} (${fmtS(sMap.hnr)})`,
    `Jitter local (%) : ${fmtNum(bPert.jitterLocalPct, 2)} → ${fmtNum(pPert.jitterLocalPct, 2)} | Δ ${fmtSigned(d.jitterPct, 2, 'pp')} (${fmtS(sMap.jitter)})`,
    `Shimmer local (%): ${fmtNum(bPert.shimmerLocalPct, 2)} → ${fmtNum(pPert.shimmerLocalPct, 2)} | Δ ${fmtSigned(d.shimmerPct, 2, 'pp')} (${fmtS(sMap.shimmer)})`,
    `H1–H2 (dB)       : ${fmtNum(bSpec.h1MinusH2Db, 2)} → ${fmtNum(pSpec.h1MinusH2Db, 2)} | Δ ${fmtSigned(d.h1MinusH2Db, 2, 'dB')} (${fmtS(sMap.h1MinusH2)})`,
    `E_high 2-4k (dB) : ${fmtNum(bSpec.highEnergyRatioDb, 2)} → ${fmtNum(pSpec.highEnergyRatioDb, 2)} | Δ ${fmtSigned(d.highEnergyRatioDb, 2, 'dB')} (${fmtS(sMap.highEnergy)})`,
    `F0 mediana (Hz)  : ${fmtNum(bF0, 1)} → ${fmtNum(pF0, 1)} | Δ ${fmtSigned(d.f0Semitones, 2, 'st')} (${fmtS(sMap.deltaF0)})`,
    `SD F0 (st)       : ${fmtNum(baselineSnapshot?.f0?.sdSemitones, 2)} → ${fmtNum(postSnapshot?.f0?.sdSemitones, 2)} | Δ ${fmtSigned(d.sdF0Semitones, 2, 'st')} (${fmtS(sMap.deltaSdF0)})`,
    `Centraliz. F1-F2 : Δ ${fmtSigned(d.vowelCentralizationPct, 1, '%')} (${fmtS(sMap.vowelCent)})`,
    `Nivel RMS (dBFS) : ${fmtNum(baselineSnapshot?.quality?.rmsDb, 1)} → ${fmtNum(postSnapshot?.quality?.rmsDb, 1)} | Δ ${fmtSigned(d.rmsDb, 1, 'dB')}`,
    `Vocal / F1-F2    : /${bF.vowel || '?'}/ (${fmtNum(bF.f1, 0)}/${fmtNum(bF.f2, 0)}) → /${pF.vowel || '?'}/ (${fmtNum(pF.f1, 0)}/${fmtNum(pF.f2, 0)} Hz)`
  ];

  const blockLines = Object.entries(bs).map(
    ([key, val]) =>
      `• ${BLOCK_LABELS[key] || key}: ${val.score.toFixed(1)} / ${val.maxWeight.toFixed(1)} pts`
  );

  const isInterSubjectRef = Boolean(report.qualityGate?.compatibility?.interSubjectReference);
  const refLevelLabels = {
    NO_CONCLUYENTE: 'NO CONCLUYENTE',
    SIN_SIGNOS: 'SIN DESVIACIÓN RELEVANTE',
    FATIGA_LEVE: 'CONTRASTE ACÚSTICO LEVE',
    FATIGA_MODERADA_ALTA: 'CONTRASTE ACÚSTICO MOD-ALTO'
  };
  const headerLine = isInterSubjectRef
    ? report.conclusive
      ? `Contraste de referencia sana (${report.iafScore}/100) — ${refLevelLabels[report.level] || report.level} | Confianza: ${report.confidence} | Perfil: ${PHENOTYPE_LABELS[report.phenotype] || '--'}`
      : `Contraste de referencia sana: NO CONCLUYENTE | Bloqueo: ${report.blockingReason || 'CALIDAD'} | Confianza: NULA`
    : report.conclusive
      ? `IAF (Índice Acústico de Fatiga): ${report.iafScore}/100 — ${LEVEL_LABELS[report.level]} | Confianza: ${report.confidence} | Fenotipo: ${PHENOTYPE_LABELS[report.phenotype] || '--'}`
      : `IAF (Índice Acústico de Fatiga): NO CONCLUYENTE | Bloqueo: ${report.blockingReason || 'CALIDAD'} | Confianza: NULA`;

  const provenanceWarnings = report.qualityGate?.compatibility?.provenanceWarnings || [];
  const provenanceWarnLines = provenanceWarnings.map((w) =>
    typeof w === 'string' ? `• ${w}` : `• [${w.code}] ${w.message}`
  );

  const tooltip = [
    headerLine,
    '--------------------------------------------------',
    'TABLA BASAL → POST → Δ:',
    ...tableRows,
    '--------------------------------------------------',
    'PUNTAJES POR BLOQUE:',
    ...blockLines,
    '--------------------------------------------------',
    'PROCEDENCIA Y TRAZABILIDAD:',
    '[BASAL]',
    ...formatProvenanceBlockLines(baselineSnapshot, '  '),
    '[POST]',
    ...formatProvenanceBlockLines(postSnapshot, '  '),
    ...(provenanceWarnLines.length > 0
      ? ['--------------------------------------------------', 'ADVERTENCIAS DE PROCEDENCIA CRUZADA:', ...provenanceWarnLines]
      : []),
    '--------------------------------------------------',
    `ALERTAS (${report.flags.length}):\n${describeFlags(report.flags)}`,
    '--------------------------------------------------',
    'NOTA METODOLÓGICA: El IAF (0–100) es un indicador compuesto heurístico exploratorio basado en cambios intra-sujeto (Basal vs. Post-Tarea). No constituye un índice validado ni un diagnóstico clínico.'
  ].join('\n');

  // Caso NO CONCLUYENTE
  if (!report.conclusive) {
    const guidance = getBlockingGuidance(report.blockingReason, baselineSnapshot, postSnapshot, d);
    return {
      statusTag: clampText(guidance.statusTag, MAX_STATUS),
      message: composeWithSuffix(guidance.body, disclaimer, MAX_MSG),
      tooltip,
      report
    };
  }

  // Construcción de statusTag compacto (<= 27 car.)
  let statusTag;
  if (isInterSubjectRef) {
    if (report.level === 'FATIGA_MODERADA_ALTA') {
      statusTag = `CONTRASTE MOD (${report.iafScore}/100)`;
    } else if (report.level === 'FATIGA_LEVE') {
      statusTag = `CONTRASTE LEVE (${report.iafScore}/100)`;
    } else {
      statusTag = `EN REF. SANA (${report.iafScore}/100)`;
    }
  } else if (report.level === 'FATIGA_MODERADA_ALTA') {
    statusTag = `IAF: MOD-ALTA (${report.iafScore}/100)`;
  } else if (report.level === 'FATIGA_LEVE') {
    statusTag = `IAF: LEVE (${report.iafScore}/100)`;
  } else {
    statusTag = `IAF: SIN SIGNOS (${report.iafScore}/100)`;
  }

  // Construcción de top 2–3 deltas exactos causantes para message (<= 118 car.)
  const top3 = report.triggers.slice(0, 3).map(formatTriggerCompact);

  // Si no hubo triggers activos (ej. SIN_SIGNOS con s=0), incluir los 2–3 deltas principales de referencia
  if (top3.length < 2) {
    const fallbackDeltas = [
      { key: 'cpps', label: 'ΔCPPS', val: d.cppsDb, dec: 1, unit: 'dB' },
      { key: 'hnr', label: 'ΔHNR', val: d.hnrDb, dec: 1, unit: 'dB' },
      { key: 'jitter', label: 'ΔJit', val: d.jitterPct, dec: 2, unit: 'pp' }
    ];
    for (const item of fallbackDeltas) {
      if (top3.length >= 3) break;
      if (isFiniteNum(item.val) && !report.triggers.some((t) => t.key === item.key)) {
        top3.push(`${item.label} ${fmtSigned(item.val, item.dec, item.unit, true)}`);
      }
    }
  }

  let lead = isInterSubjectRef ? 'Acorde a ref. sana' : 'Estable vs basal';
  if (report.level === 'FATIGA_MODERADA_ALTA' || report.level === 'FATIGA_LEVE') {
    if (report.phenotype === 'soplado') lead = isInterSubjectRef ? 'Perfil soplado' : 'Patrón soplado';
    else if (report.phenotype === 'tenso') lead = isInterSubjectRef ? 'Perfil tenso' : 'Patrón tenso';
    else lead = isInterSubjectRef ? 'Perfil mixto' : 'Patrón mixto';
  }

  const provFlags = report.qualityGate?.compatibility?.provenanceFlags || [];
  const confNote = provFlags.length > 0 ? ` [Conf. ${report.confidence}]` : '';
  const budgetForBody = MAX_MSG - disclaimer.length - 1;
  let body = top3.length > 0 ? `${lead}: ${top3.join(', ')}${confNote}.` : `${lead}${confNote}.`;
  if (body.length > budgetForBody && top3.length > 2) {
    body = `${lead}: ${top3.slice(0, 2).join(', ')}${confNote}.`;
  }
  if (body.length > budgetForBody && confNote) {
    body = top3.length > 0 ? `${lead}: ${top3.slice(0, 2).join(', ')}.` : `${lead}.`;
  }

  const message = composeWithSuffix(body, disclaimer, MAX_MSG);

  return {
    statusTag: clampText(statusTag, MAX_STATUS),
    message,
    tooltip,
    report
  };
}

/**
 * Genera mensajes operativos compactos y consistentes para eventos del ciclo de vida del sistema.
 * @param {'IDLE'|'ACQUIRING'|'FROZEN'|'ANALYZING'|'BASELINE_SET'|'BASELINE_UPDATED'|'BASELINE_CLEARED'|'ERROR_MIC'|'CLIPPING'|'INSECURE_CONTEXT'} eventType
 * @param {object} [context={}]
 * @returns {{ statusTag: string, message: string, tooltip: string }}
 */
export function interpretSystemEvent(eventType, context = {}) {
  let statusTag = 'ESTADO DEL SISTEMA';
  let message = 'Sistema operativo en espera.';
  let tooltip = 'Estado operativo del analizador acústico vocal.';

  switch (eventType) {
    case 'IDLE': {
      statusTag = 'MODO: EN ESPERA';
      message = 'Sistema listo. Pulse ADQUIRIR para capturar voz humana real por micrófono.';
      tooltip =
        'Sistema en reposo.\nPulse ADQUIRIR para iniciar una captura de hasta 12.0 s con DSP del navegador desactivado.\nUso exploratorio, no diagnóstico.';
      break;
    }

    case 'ACQUIRING': {
      const fsTxt = isFiniteNum(context.sampleRate) ? `${(context.sampleRate / 1000).toFixed(1)} kHz` : 'Fs nativa';
      const dspWarn = context.dspBypassVerified === false ? ' (DSP navegador activo)' : '';
      statusTag = 'CAPTURANDO VOZ REAL';
      message = `Adquiriendo audio a ${fsTxt}${dspWarn}. Sostenga una vocal estable ≥1.5 s y pulse DETENER.`;
      tooltip = `Captura en curso a ${fsTxt}.\nDispositivo: ${context.deviceLabel || 'Micrófono del sistema'}.\nDSP navegador desactivado: ${context.dspBypassVerified === false ? 'NO (advertencia de validez)' : 'Verificado'}.\nDuración máxima lineal: 12.0 s.`;
      break;
    }

    case 'FROZEN': {
      const durTxt = isFiniteNum(context.durationSec) ? `${context.durationSec.toFixed(2)} s` : 'toma lista';
      statusTag = 'SEÑAL CONGELADA';
      message = `Captura finalizada (${durTxt}). Navegue en el espectrograma y pulse ANALIZAR.`;
      tooltip = `Adquisición detenida (${durTxt}).\nPuede hacer clic o arrastrar sobre la onda o el espectrograma para inspeccionar frames y luego pulsar ANALIZAR.`;
      break;
    }

    case 'ANALYZING': {
      statusTag = 'ANALIZANDO SEGMENTO';
      message = 'Calculando F0, formantes, Jitter, Shimmer, HNR y CPPS sobre el núcleo vocal...';
      tooltip =
        'Procesamiento acústico de alta precisión en Worker.\nAplicando filtro fase cero (55 Hz), segmentación glótica y cepstro suavizado 2D (CPPS @ 10 kHz).';
      break;
    }

    case 'BASELINE_SET': {
      const rawVowel = context.vowel ?? context.snapshot?.formants?.estimatedVowel ?? null;
      const vTxt = typeof rawVowel === 'string' && rawVowel.trim() ? ` /${rawVowel.trim()}/` : '';
      const cppsVal = isFiniteNum(context.cppsDb) ? context.cppsDb : context.snapshot?.perturbation?.cppsDb;
      const cppsTxt = isFiniteNum(cppsVal) ? ` (CPPS ${cppsVal.toFixed(1)}dB)` : '';
      statusTag = 'BASAL FIJADA';
      message = `Referencia BASAL${vTxt}${cppsTxt} guardada. Grabe y analice la toma POST para comparar.`;
      tooltip = `Instantánea BASAL registrada${vTxt}${cppsTxt}.\nPasos siguientes:\n1. Realice la tarea vocal.\n2. Capture y analice la misma vocal.\n3. Pulse COMPARAR para calcular el IAF (heurístico exploratorio).\nAtajos en COMPARAR: Shift+Clic o pulsación larga reemplaza BASAL; Alt+Clic la borra.`;
      break;
    }

    case 'BASELINE_UPDATED': {
      const rawVowel = context.vowel ?? context.snapshot?.formants?.estimatedVowel ?? null;
      const vTxt = typeof rawVowel === 'string' && rawVowel.trim() ? ` /${rawVowel.trim()}/` : '';
      const cppsVal = isFiniteNum(context.cppsDb) ? context.cppsDb : context.snapshot?.perturbation?.cppsDb;
      const cppsTxt = isFiniteNum(cppsVal) ? ` (CPPS ${cppsVal.toFixed(1)}dB)` : '';
      statusTag = 'BASAL ACTUALIZADA';
      message = `Nueva referencia BASAL${vTxt}${cppsTxt} registrada. Lista para comparar frente a POST.`;
      tooltip = `La instantánea BASAL anterior fue reemplazada por el análisis actual${vTxt}${cppsTxt}.\nUse la misma vocal y distancia al micrófono en la toma POST.`;
      break;
    }

    case 'BASELINE_CLEARED': {
      statusTag = 'BASAL ELIMINADA';
      message = 'Referencia BASAL borrada. Analice una toma y pulse COMPARAR para fijar nueva BASAL.';
      tooltip =
        'La referencia BASAL y el modo de comparación han sido limpiados.\nEl análisis puntual actual permanece visible.';
      break;
    }

    case 'ERROR_MIC': {
      const code = context.errorCode || 'MIC_ERROR';
      const errorMessages = {
        PERMISSION_DENIED: 'Permiso de micrófono denegado. Habilítelo en el navegador y pulse ADQUIRIR.',
        NO_MICROPHONE: 'No se detectó ningún micrófono disponible. Conecte uno y pulse ADQUIRIR.',
        DEVICE_BUSY: 'El micrófono está ocupado por otra aplicación. Libérelo y pulse ADQUIRIR.',
        DEVICE_DISCONNECTED: 'Micrófono desconectado durante la toma. Reconéctelo y pulse ADQUIRIR.'
      };
      statusTag = 'ERROR DE MICRÓFONO';
      message = errorMessages[code] || (context.reason ? `Error de captura: ${context.reason}` : 'No fue posible abrir el micrófono. Revise permisos y reintente.');
      tooltip = `Error de adquisición (${code}).\nDetalle: ${context.reason || 'Fallo al inicializar MediaStream/AudioContext.'}\nVerifique permisos de micrófono del navegador y del sistema operativo.`;
      break;
    }

    case 'CLIPPING': {
      const pct = isFiniteNum(context.clippingRatio) ? ` (${(context.clippingRatio * 100).toFixed(2)}%)` : '';
      statusTag = 'ALERTA: CLIPPING';
      message = `Saturación de entrada detectada${pct}. Aléjese del micrófono o reduzca la ganancia.`;
      tooltip = `Clipping detectado (|x| ≥ 0.99)${pct}.\nLa saturación distorsiona los armónicos, Jitter, Shimmer, HNR y CPPS.\nReduzca el nivel de entrada hasta evitar picos en 0 dBFS.`;
      break;
    }

    case 'INSECURE_CONTEXT': {
      statusTag = 'CONTEXTO NO SEGURO';
      message = 'Micrófono bloqueado fuera de HTTPS/localhost. Ejecute "node server.mjs" y abra localhost:8080.';
      tooltip =
        'Web Audio / getUserMedia requiere un contexto seguro (HTTPS o http://localhost).\nAbra una terminal en la carpeta del proyecto, ejecute:\n  node server.mjs\ny abra http://localhost:8080 en su navegador.';
      break;
    }

    default: {
      statusTag = `EVENTO: ${String(eventType || 'INFO')}`;
      message = context.reason || 'Estado operativo actualizado.';
      tooltip = `Evento del sistema: ${String(eventType || 'INFO')}\n${context.reason || ''}`.trim();
      break;
    }
  }

  return {
    statusTag: clampText(statusTag, MAX_STATUS),
    message: clampText(message, MAX_MSG),
    tooltip
  };
}

// ============================================================================
// RESUMEN ESTRUCTURADO PARA PANEL "RESULTADOS DE COMPARACIÓN" (PURO Y DETERMINISTA)
// ============================================================================

function normalizeSeverity(rawSeverity, fallback = 'WARN') {
  const s = typeof rawSeverity === 'string' ? rawSeverity.trim().toUpperCase() : '';
  if (s === 'ERROR' || s === 'WARN' || s === 'INFO') return s;
  return fallback;
}

function extractMeasuredAtIso(snapshot) {
  const prov = snapshot?.provenance || null;
  const raw =
    snapshot?.measuredAt ??
    prov?.analyzedAt ??
    prov?.recordedAt ??
    snapshot?.analyzedAt ??
    snapshot?.timestamp ??
    null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (isFiniteNum(raw) && raw > 0) {
    return new Date(raw).toISOString();
  }
  return null;
}

function extractEffectiveDurationSec(snapshot) {
  const seg = snapshot?.segment || {};
  if (isFiniteNum(seg.durationSec) && seg.durationSec > 0) return Number(seg.durationSec.toFixed(4));
  if (isFiniteNum(seg.voicedDurationSec) && seg.voicedDurationSec > 0) return Number(seg.voicedDurationSec.toFixed(4));
  if (isFiniteNum(seg.startSec) && isFiniteNum(seg.endSec) && seg.endSec >= seg.startSec) {
    return Number((seg.endSec - seg.startSec).toFixed(4));
  }
  if (isFiniteNum(seg.recordedDuration) && seg.recordedDuration > 0) return Number(seg.recordedDuration.toFixed(4));
  if (isFiniteNum(seg.recordedDurationSec) && seg.recordedDurationSec > 0) return Number(seg.recordedDurationSec.toFixed(4));
  if (isFiniteNum(snapshot?.provenance?.durationSeconds) && snapshot.provenance.durationSeconds > 0) {
    return Number(snapshot.provenance.durationSeconds.toFixed(4));
  }
  return null;
}

function buildSnapshotDescriptor(snapshot, gate) {
  if (!snapshot || typeof snapshot !== 'object') {
    return {
      takeId: null,
      audioId: null,
      recordId: null,
      displayName: null,
      fileName: null,
      subjectId: null,
      sourceType: null,
      sourceLabel: 'Sin toma',
      measuredAt: null,
      durationSec: null,
      segmentStartSec: null,
      segmentEndSec: null,
      sampleRate: null,
      format: null,
      codec: null,
      isLossy: false,
      vowel: null,
      f1Hz: null,
      f2Hz: null,
      rmsDb: null,
      snrDb: null,
      quality: gate
    };
  }

  const prov = snapshot.provenance || null;
  const seg = snapshot.segment || {};
  const q = snapshot.quality || {};
  const f = extractFormants(snapshot);

  const sourceType = prov?.sourceType ?? snapshot.sourceType ?? 'microphone';
  const sourceLabel = formatSourceTypeLabel(sourceType);
  const fileName = prov?.fileName ?? snapshot.fileName ?? prov?.dbMetadata?.fileName ?? null;
  const recordId = prov?.recordId ?? snapshot.recordId ?? prov?.dbMetadata?.recordId ?? null;
  const displayName =
    prov?.displayName ||
    snapshot.displayName ||
    fileName ||
    recordId ||
    snapshot.deviceLabel ||
    sourceLabel;

  const segmentStartSec = isFiniteNum(seg.globalStartSec)
    ? Number(seg.globalStartSec.toFixed(4))
    : (isFiniteNum(seg.startSec) ? Number(seg.startSec.toFixed(4)) : null);
  const segmentEndSec = isFiniteNum(seg.globalEndSec)
    ? Number(seg.globalEndSec.toFixed(4))
    : (isFiniteNum(seg.endSec) ? Number(seg.endSec.toFixed(4)) : null);

  const rawFs = prov?.originalSampleRate ?? snapshot.sampleRate ?? q.sampleRate ?? null;
  const sampleRate = isFiniteNum(rawFs) && rawFs > 0 ? rawFs : null;

  return {
    takeId: snapshot.takeId ?? null,
    audioId: prov?.audioId ?? snapshot.audioId ?? null,
    recordId,
    displayName,
    fileName,
    subjectId: extractSubjectIdFromSnapshot(snapshot),
    sourceType,
    sourceLabel,
    measuredAt: extractMeasuredAtIso(snapshot),
    durationSec: extractEffectiveDurationSec(snapshot),
    segmentStartSec,
    segmentEndSec,
    sampleRate,
    format: prov?.originalFormat ?? (sourceType === 'microphone' ? 'pcm-live' : null),
    codec: prov?.codec ?? (sourceType === 'microphone' ? 'pcm_f32' : null),
    isLossy: Boolean(prov?.isLossy),
    vowel: f.vowel,
    f1Hz: isFiniteNum(f.f1) ? f.f1 : null,
    f2Hz: isFiniteNum(f.f2) ? f.f2 : null,
    rmsDb: isFiniteNum(q.rmsDb) ? q.rmsDb : null,
    snrDb: isFiniteNum(q.snrDb) ? q.snrDb : null,
    quality: gate
  };
}

function buildDeterministicComparisonId(baselineSnapshot, postSnapshot, baseDesc, postDesc) {
  const bF0 = extractF0Ref(baselineSnapshot);
  const pF0 = extractF0Ref(postSnapshot);
  const bCpps = baselineSnapshot?.perturbation?.cppsDb;
  const pCpps = postSnapshot?.perturbation?.cppsDb;
  const bHnr = baselineSnapshot?.perturbation?.hnrDb;
  const pHnr = postSnapshot?.perturbation?.hnrDb;

  const seedParts = [
    baseDesc.takeId ?? '',
    postDesc.takeId ?? '',
    baseDesc.audioId ?? '',
    postDesc.audioId ?? '',
    baseDesc.recordId ?? '',
    postDesc.recordId ?? '',
    baseDesc.subjectId ?? '',
    postDesc.subjectId ?? '',
    baseDesc.measuredAt ?? (isFiniteNum(baselineSnapshot?.timestamp) ? String(baselineSnapshot.timestamp) : ''),
    postDesc.measuredAt ?? (isFiniteNum(postSnapshot?.timestamp) ? String(postSnapshot.timestamp) : ''),
    isFiniteNum(bF0) ? bF0.toFixed(3) : 'nd',
    isFiniteNum(pF0) ? pF0.toFixed(3) : 'nd',
    isFiniteNum(bCpps) ? bCpps.toFixed(3) : 'nd',
    isFiniteNum(pCpps) ? pCpps.toFixed(3) : 'nd',
    isFiniteNum(bHnr) ? bHnr.toFixed(3) : 'nd',
    isFiniteNum(pHnr) ? pHnr.toFixed(3) : 'nd'
  ].join('|');

  const h1 = fnv1a32Str(seedParts, 0x811c9dc5);
  const h2 = fnv1a32Str(`${seedParts}#${seedParts.length}`, 0x9e3779b1);
  return `cmp_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function buildMetricCell(
  rawValue,
  metricMeta,
  gate,
  { decimals, unit, mustBePositive = false, mustBeNonNegative = false, key = '' },
  analysisMode = ACOUSTIC_ANALYSIS_MODES.SUSTAINED_VOWEL
) {
  const explicitlyInvalid = metricMeta && metricMeta.valid === false;
  const numericOk =
    !explicitlyInvalid &&
    isFiniteNum(rawValue) &&
    (!mustBePositive || rawValue > 0) &&
    (!mustBeNonNegative || rawValue >= 0);

  if (!numericOk) {
    const rawReason = metricMeta?.reasonCode ?? gate?.blockingReason ?? 'METRIC_UNAVAILABLE';
    const isSpeechNa =
      analysisMode === ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED &&
      PERTURBATION_SUSTAINED_ONLY_METRICS.has(key) &&
      (!rawReason || SPEECH_STATIONARITY_REASONS.has(String(rawReason).toUpperCase()));
    if (isSpeechNa) {
      return {
        value: null,
        formatted: '--',
        valid: false,
        speechNotApplicable: true,
        statusLabel: 'N/A (Habla)',
        reasonCode: 'REQUIRES_SUSTAINED_VOWEL'
      };
    }
    return {
      value: null,
      formatted: '--',
      valid: false,
      statusLabel: explicitlyInvalid ? 'Inválida' : 'No disponible',
      reasonCode: rawReason
    };
  }

  let statusLabel = 'Válida';
  if (gate?.grade === 'INVALID') statusLabel = 'Calidad inválida';
  else if (gate?.grade === 'WARN') statusLabel = 'Válida (alerta)';

  return {
    value: rawValue,
    formatted: fmtNum(rawValue, decimals, unit),
    valid: true,
    statusLabel,
    reasonCode: metricMeta?.reasonCode ?? null
  };
}

function buildComparisonRow(spec, baselineSnapshot, postSnapshot, baseGate, postGate, analysisMode = ACOUSTIC_ANALYSIS_MODES.SUSTAINED_VOWEL) {
  const bRaw = spec.extract(baselineSnapshot);
  const pRaw = spec.extract(postSnapshot);
  const bMeta = spec.metricKey ? baselineSnapshot?.metrics?.[spec.metricKey] : null;
  const pMeta = spec.metricKey ? postSnapshot?.metrics?.[spec.metricKey] : null;

  const basal = buildMetricCell(bRaw, bMeta, baseGate, spec, analysisMode);
  const post = buildMetricCell(pRaw, pMeta, postGate, spec, analysisMode);

  let validityStatus = 'INVALIDA';
  if (basal.valid && post.valid) validityStatus = 'VALIDA';
  else if (basal.speechNotApplicable || post.speechNotApplicable) validityStatus = 'N/A';
  else if (basal.valid || post.valid) validityStatus = 'PARCIAL';

  if (!basal.valid || !post.valid) {
    const isNaRow = validityStatus === 'N/A';
    return {
      key: spec.key,
      label: spec.label,
      unit: spec.unit,
      basal,
      post,
      delta: {
        abs: null,
        pct: null,
        semitones: null,
        formatted: isNaRow ? 'N/A' : 'N/D',
        valid: false,
        direction: 'none'
      },
      validityStatus,
      ...(isNaRow
        ? {
            reasonCode: 'REQUIRES_SUSTAINED_VOWEL',
            validityDetail:
              'No aplica en habla/palabra o consonante (requiere vocal sostenida estacionaria). Evalúe CPPS, F0 y formantes.'
          }
        : {})
    };
  }

  const rawAbs = post.value - basal.value;
  const abs = Number(rawAbs.toFixed(4));

  let pct = null;
  if (spec.pctMode === 'positive') {
    if (basal.value > 1e-6) {
      pct = Number((((post.value - basal.value) / basal.value) * 100).toFixed(2));
    }
  } else if (spec.pctMode === 'abs') {
    if (Math.abs(basal.value) > 1e-6) {
      pct = Number((((post.value - basal.value) / Math.abs(basal.value)) * 100).toFixed(2));
    }
  }

  let semitones = null;
  if (spec.includeSemitones && basal.value > 0 && post.value > 0) {
    semitones = Number((12 * Math.log2(post.value / basal.value)).toFixed(3));
  }

  const direction = Math.abs(rawAbs) <= 1e-6 ? 'stable' : (rawAbs > 0 ? 'up' : 'down');

  const deltaUnit = spec.deltaUnit ?? spec.unit;
  const absStr = fmtSigned(rawAbs, spec.decimals, deltaUnit);
  const extras = [];
  if (spec.showPctInFormatted && isFiniteNum(pct)) {
    extras.push(fmtSigned(pct, 1, '%', true));
  }
  if (spec.includeSemitones && isFiniteNum(semitones)) {
    extras.push(fmtSigned(semitones, 2, 'st'));
  }
  const formatted = extras.length > 0 ? `${absStr} (${extras.join(', ')})` : absStr;

  return {
    key: spec.key,
    label: spec.label,
    unit: spec.unit,
    basal,
    post,
    delta: {
      abs,
      pct,
      semitones,
      formatted,
      valid: true,
      direction
    },
    validityStatus
  };
}

const PRIMARY_ROW_SPECS = Object.freeze([
  {
    key: 'f0',
    metricKey: 'f0',
    label: 'F0',
    unit: 'Hz',
    deltaUnit: 'Hz',
    decimals: 1,
    mustBePositive: true,
    pctMode: 'positive',
    includeSemitones: true,
    showPctInFormatted: true,
    extract: (snap) => extractF0Ref(snap)
  },
  {
    key: 'jitter',
    metricKey: 'jitter',
    label: 'Jitter',
    unit: '%',
    deltaUnit: 'pp',
    decimals: 2,
    mustBeNonNegative: true,
    pctMode: 'positive',
    includeSemitones: false,
    showPctInFormatted: true,
    extract: (snap) => snap?.perturbation?.jitterLocalPct
  },
  {
    key: 'shimmer',
    metricKey: 'shimmer',
    label: 'Shimmer',
    unit: '%',
    deltaUnit: 'pp',
    decimals: 2,
    mustBeNonNegative: true,
    pctMode: 'positive',
    includeSemitones: false,
    showPctInFormatted: true,
    extract: (snap) => snap?.perturbation?.shimmerLocalPct
  },
  {
    key: 'hnr',
    metricKey: 'hnr',
    label: 'HNR',
    unit: 'dB',
    deltaUnit: 'dB',
    decimals: 1,
    pctMode: 'abs',
    includeSemitones: false,
    showPctInFormatted: true,
    extract: (snap) => snap?.perturbation?.hnrDb
  },
  {
    key: 'cpps',
    metricKey: 'cpps',
    label: 'CPPS',
    unit: 'dB',
    deltaUnit: 'dB',
    decimals: 1,
    pctMode: 'abs',
    includeSemitones: false,
    showPctInFormatted: true,
    extract: (snap) => snap?.perturbation?.cppsDb
  }
]);

const SECONDARY_ROW_SPECS = Object.freeze([
  {
    key: 'h1MinusH2',
    label: 'H1–H2',
    unit: 'dB',
    deltaUnit: 'dB',
    decimals: 1,
    pctMode: 'abs',
    includeSemitones: false,
    showPctInFormatted: false,
    extract: (snap) => snap?.spectral?.h1MinusH2Db
  },
  {
    key: 'highEnergyRatio',
    label: 'E 2–4 kHz',
    unit: 'dB',
    deltaUnit: 'dB',
    decimals: 1,
    pctMode: 'abs',
    includeSemitones: false,
    showPctInFormatted: false,
    extract: (snap) => snap?.spectral?.highEnergyRatioDb
  },
  {
    key: 'f1',
    label: 'F1',
    unit: 'Hz',
    deltaUnit: 'Hz',
    decimals: 0,
    mustBePositive: true,
    pctMode: 'positive',
    includeSemitones: false,
    showPctInFormatted: false,
    extract: (snap) => extractFormants(snap).f1
  },
  {
    key: 'f2',
    label: 'F2',
    unit: 'Hz',
    deltaUnit: 'Hz',
    decimals: 0,
    mustBePositive: true,
    pctMode: 'positive',
    includeSemitones: false,
    showPctInFormatted: false,
    extract: (snap) => extractFormants(snap).f2
  },
  {
    key: 'rms',
    label: 'RMS',
    unit: 'dBFS',
    deltaUnit: 'dB',
    decimals: 1,
    pctMode: 'abs',
    includeSemitones: false,
    showPctInFormatted: false,
    extract: (snap) => snap?.quality?.rmsDb
  }
]);

function buildStructuredWarnings(report, baseDesc, postDesc, durationComparison) {
  const warnings = [];
  const seen = new Set();

  const pushUnique = (code, severity, title, message) => {
    if (!code || seen.has(code)) return;
    seen.add(code);
    warnings.push({
      code,
      severity: normalizeSeverity(severity, 'WARN'),
      title: title || FLAG_TITLES[code] || code,
      message: message || FLAG_DESCRIPTIONS[code] || 'Alerta acústica operativa.'
    });
  };

  const compat = report.qualityGate?.compatibility || {};
  const baseGate = report.qualityGate?.baseline || {};
  const postGate = report.qualityGate?.post || {};
  const blockingSet = new Set(
    [report.blockingReason, baseGate.blockingReason, postGate.blockingReason].filter(Boolean)
  );
  const provenanceWarnings = Array.isArray(compat.provenanceWarnings) ? compat.provenanceWarnings : [];

  // 1. SUBJECT_MISMATCH siempre primero si aplica
  if (compat.subjectMismatch || report.flags.includes('SUBJECT_MISMATCH')) {
    const provSubj = provenanceWarnings.find((w) => w && typeof w === 'object' && w.code === 'SUBJECT_MISMATCH');
    const bSubj = compat.baselineSubjectId || baseDesc.subjectId || 'BASAL';
    const pSubj = compat.postSubjectId || postDesc.subjectId || 'POST';
    pushUnique(
      'SUBJECT_MISMATCH',
      'ERROR',
      FLAG_TITLES.SUBJECT_MISMATCH,
      provSubj?.message ||
        `Participantes distintos detectados entre BASAL ("${bSubj}") y POST ("${pSubj}"): no deben compararse como cambios intra-sujeto de fatiga vocal.`
    );
  }

  // 2. VOWEL_MISMATCH
  if (compat.vowelMismatch || report.flags.includes('VOWEL_MISMATCH')) {
    const vPair =
      baseDesc.vowel && postDesc.vowel ? ` (/${baseDesc.vowel}/ vs /${postDesc.vowel}/)` : '';
    pushUnique(
      'VOWEL_MISMATCH',
      'ERROR',
      FLAG_TITLES.VOWEL_MISMATCH,
      `Vocal incompatible entre BASAL y POST${vPair}: las diferencias formánticas impiden comparar fatiga vocal de manera válida.`
    );
  }

  // 3. CLIPPING
  if (report.flags.includes('CLIPPING')) {
    pushUnique(
      'CLIPPING',
      blockingSet.has('CLIPPING') ? 'ERROR' : 'WARN',
      FLAG_TITLES.CLIPPING,
      FLAG_DESCRIPTIONS.CLIPPING
    );
  }

  // 4. Alertas detalladas de procedencia cruzada
  for (const w of provenanceWarnings) {
    if (!w) continue;
    if (typeof w === 'string') {
      pushUnique('PROVENANCE_WARNING', 'WARN', 'Diferencia de procedencia', w);
    } else if (w.code) {
      pushUnique(
        w.code,
        normalizeSeverity(w.severity, 'WARN'),
        FLAG_TITLES[w.code] || w.code,
        w.message
      );
    }
  }

  // 5. LEVEL_MISMATCH
  if (compat.levelMismatch || report.flags.includes('LEVEL_MISMATCH')) {
    const dRms = report.deltas?.rmsDb;
    const dRmsTxt = isFiniteNum(dRms) ? ` (ΔRMS ${fmtSigned(dRms, 1, 'dB')})` : '';
    pushUnique(
      'LEVEL_MISMATCH',
      'WARN',
      FLAG_TITLES.LEVEL_MISMATCH,
      `Diferencia de nivel vocal superior a 6.0 dB entre BASAL y POST${dRmsTxt}: puede sesgar HNR, CPPS y amplitud glótica.`
    );
  }

  // 6. Diferencia de duración de segmento (> 0.25 s) o duración total de grabación
  if (durationComparison.differentDuration) {
    pushUnique(
      'DURATION_DIFF',
      'INFO',
      FLAG_TITLES.DURATION_DIFF,
      `La duración analizada difiere entre ${compat.interSubjectReference ? 'REF. SANA' : 'BASAL'} (${fmtNum(durationComparison.basalDurationSec, 2, 's')}) y ${compat.interSubjectReference ? 'ALTERADA' : 'POST'} (${fmtNum(durationComparison.postDurationSec, 2, 's')}; Δ ${fmtSigned(durationComparison.diffSec, 2, 's')}, solapamiento comparable ${fmtNum(durationComparison.comparableOverlapSec, 2, 's')}).`
    );
  } else if (durationComparison.differentTotalDuration) {
    pushUnique(
      'DURATION_DIFF',
      'INFO',
      'Duración total de grabación distinta',
      `Duración total distinta (${fmtNum(durationComparison.basalTotalDurationSec, 2, 's')} vs ${fmtNum(durationComparison.postTotalDurationSec, 2, 's')}); ambos comparan núcleos fonatorios equivalentes de ${fmtNum(durationComparison.basalDurationSec, 2, 's')} y ${fmtNum(durationComparison.postDurationSec, 2, 's')}.`
    );
  }

  // 7. Resto de banderas en report.flags
  for (const code of report.flags || []) {
    if (seen.has(code)) continue;
    let sev = 'WARN';
    if (blockingSet.has(code)) sev = 'ERROR';
    else if (INFO_ONLY_FLAGS.has(code)) sev = 'INFO';
    pushUnique(code, sev, FLAG_TITLES[code] || code, FLAG_DESCRIPTIONS[code]);
  }

  return warnings;
}

function buildScientificInterpretation(report, baseDesc, postDesc, rows, durationComparison, overallResult) {
  const sentences = [];
  const compat = report.qualityGate?.compatibility || {};

  // Oración 1: Estado global de la comparación
  if (overallResult.subjectMismatch) {
    const bSubj = compat.baselineSubjectId || baseDesc.subjectId || 'BASAL';
    const pSubj = compat.postSubjectId || postDesc.subjectId || 'POST';
    sentences.push(
      `Comparación no concluyente: las tomas corresponden a participantes distintos (${bSubj} en BASAL frente a ${pSubj} en POST), por lo que las diferencias acústicas observadas reflejan variabilidad inter-sujeto y no deben interpretarse como fatiga vocal intra-sujeto.`
    );
  } else if (!overallResult.conclusive) {
    if (overallResult.blockingReason === 'VOWEL_MISMATCH') {
      const bV = baseDesc.vowel ? `/${baseDesc.vowel}/` : 'no identificada';
      const pV = postDesc.vowel ? `/${postDesc.vowel}/` : 'no identificada';
      sentences.push(
        `Comparación no concluyente: se detectó vocal incompatible entre BASAL (${bV}) y POST (${pV}), lo cual impide emitir un Índice Acústico de Fatiga (IAF) válido.`
      );
    } else {
      const reasonTitle =
        FLAG_TITLES[overallResult.blockingReason] || overallResult.blockingReason || 'compuerta de calidad';
      sentences.push(
        `Comparación no concluyente debido a criterios de calidad acústica (${reasonTitle.toLowerCase()}), por lo que no se emite un puntaje IAF.`
      );
    }
  } else if (overallResult.interSubjectReference) {
    sentences.push(
      `La comparación frente a referencia sana de la misma vocal arroja un contraste acústico de ${overallResult.iafScore}/100 (${overallResult.levelLabel}, confianza ${overallResult.confidence}); los deltas reflejan diferencias transversales entre hablantes y no fatiga vocal intra-sujeto.`
    );
  } else if (overallResult.level === 'SIN_SIGNOS') {
    sentences.push(
      `La comparación intra-sujeto arroja un IAF de ${overallResult.iafScore}/100 (${overallResult.levelLabel}, confianza ${overallResult.confidence}), sin convergencia acústica sugerente de carga vocal respecto a la referencia basal.`
    );
  } else {
    sentences.push(
      `La comparación intra-sujeto arroja un IAF de ${overallResult.iafScore}/100 (${overallResult.levelLabel}, patrón ${overallResult.phenotypeLabel || 'mixto'}, confianza ${overallResult.confidence}).`
    );
  }

  // Oración 2: Resumen descriptivo de cambios en métricas válidas
  const validChanges = [];
  const invalidLabels = [];
  const speechNaLabels = [];
  for (const r of rows) {
    if (r.delta.valid) {
      validChanges.push(`${r.label} ${r.delta.formatted}`);
    } else if (r.validityStatus === 'N/A') {
      speechNaLabels.push(r.label);
    } else {
      invalidLabels.push(r.label);
    }
  }
  if (validChanges.length > 0) {
    const naNote =
      speechNaLabels.length > 0
        ? ` ${speechNaLabels.join(', ')} no aplican en habla/palabra (requieren vocal sostenida).`
        : '';
    const missingNote =
      invalidLabels.length > 0
        ? ` No fue posible calcular diferencias en ${invalidLabels.join(', ')} por datos no válidos.`
        : '';
    sentences.push(
      `En las métricas válidas se observaron variaciones (POST vs. BASAL) de ${validChanges.join('; ')}.${naNote}${missingNote}`
    );
  } else {
    sentences.push(
      'No se dispuso de pares válidos en las métricas principales para cuantificar diferencias entre BASAL y POST.'
    );
  }

  // Oración 3: Condiciones técnicas de grabación (sin confundirlas con fatiga vocal)
  const condFactors = [];
  const flags = report.flags || [];
  if (flags.includes('SOURCE_TYPE_MISMATCH')) condFactors.push('origen de adquisición distinto');
  if (flags.includes('SAMPLE_RATE_MISMATCH')) condFactors.push('frecuencia de muestreo diferente');
  if (flags.includes('CHANNEL_POLICY_MISMATCH')) condFactors.push('configuración de canales distinta');
  if (flags.includes('FORMAT_MISMATCH')) condFactors.push('formato o códec distinto');
  if (flags.includes('LOSSY_COMPRESSION_PRESENT')) condFactors.push('compresión con pérdida');
  if (flags.includes('DEVICE_CHANGED')) condFactors.push('cambio de micrófono');
  if (flags.includes('LEVEL_MISMATCH')) condFactors.push('diferencia de nivel RMS > 6 dB');
  if (durationComparison.differentDuration) condFactors.push('duración de segmento distinta');

  if (condFactors.length > 0) {
    sentences.push(
      `Advertencia metodológica sobre condiciones de grabación (${condFactors.join(', ')}): estas diferencias técnicas pueden influir en las métricas espectrales y de perturbación y no deben confundirse con fatiga vocal fisiológica.`
    );
  }

  // Oración final: Descargo explícito orientativo y no diagnóstico
  sentences.push(
    'Este informe es estrictamente orientativo y exploratorio; no constituye un diagnóstico ni una evaluación clínica.'
  );

  return sentences.join(' ');
}

/**
 * Construye el resumen estructurado, puro y determinista para el panel RESULTADOS DE COMPARACIÓN.
 * @param {object} baselineSnapshot
 * @param {object} postSnapshot
 * @param {{ comparedAt?: string }} [options={}]
 */
export function buildComparisonSummary(baselineSnapshot, postSnapshot, options = {}) {
  const modeInfo = resolveAcousticAnalysisMode({
    snapshot: postSnapshot,
    recordId: postSnapshot?.provenance?.recordId || options?.recordId || null,
    fileName: postSnapshot?.provenance?.fileName || null,
    metadata: postSnapshot?.provenance || null
  });
  const effectiveAnalysisMode = options?.analysisMode || modeInfo.mode;
  const cmp = interpretFatigueComparison(baselineSnapshot, postSnapshot, {
    ...options,
    analysisMode: effectiveAnalysisMode
  });
  const report = cmp.report;
  const baseGate = report.qualityGate?.baseline || evaluateQualityGate(baselineSnapshot, { analysisMode: effectiveAnalysisMode });
  const postGate = report.qualityGate?.post || evaluateQualityGate(postSnapshot, { analysisMode: effectiveAnalysisMode });
  const compatibility = report.qualityGate?.compatibility || {};

  const baseline = buildSnapshotDescriptor(baselineSnapshot, baseGate);
  const post = buildSnapshotDescriptor(postSnapshot, postGate);

  const comparisonId = buildDeterministicComparisonId(baselineSnapshot, postSnapshot, baseline, post);
  const comparedAt =
    typeof options?.comparedAt === 'string' && options.comparedAt.trim().length > 0
      ? options.comparedAt.trim()
      : new Date().toISOString();

  const rows = PRIMARY_ROW_SPECS.map((spec) =>
    buildComparisonRow(spec, baselineSnapshot, postSnapshot, baseGate, postGate, effectiveAnalysisMode)
  );
  const secondaryRows = SECONDARY_ROW_SPECS.map((spec) =>
    buildComparisonRow(spec, baselineSnapshot, postSnapshot, baseGate, postGate, effectiveAnalysisMode)
  );

  const bDur = baseline.durationSec;
  const pDur = post.durationSec;
  const diffSec = isFiniteNum(bDur) && isFiniteNum(pDur) ? Number((pDur - bDur).toFixed(4)) : null;
  const bTotalDur = isFiniteNum(baselineSnapshot?.segment?.recordedDurationSec)
    ? baselineSnapshot.segment.recordedDurationSec
    : isFiniteNum(baselineSnapshot?.provenance?.durationSeconds)
      ? baselineSnapshot.provenance.durationSeconds
      : bDur;
  const pTotalDur = isFiniteNum(postSnapshot?.segment?.recordedDurationSec)
    ? postSnapshot.segment.recordedDurationSec
    : isFiniteNum(postSnapshot?.provenance?.durationSeconds)
      ? postSnapshot.provenance.durationSeconds
      : pDur;
  const totalDiffSec = isFiniteNum(bTotalDur) && isFiniteNum(pTotalDur) ? Number((pTotalDur - bTotalDur).toFixed(4)) : null;
  const durationComparison = {
    basalDurationSec: bDur,
    postDurationSec: pDur,
    diffSec,
    differentDuration: isFiniteNum(diffSec) ? Math.abs(diffSec) > 0.25 : false,
    basalTotalDurationSec: bTotalDur,
    postTotalDurationSec: pTotalDur,
    totalDiffSec,
    differentTotalDuration: isFiniteNum(totalDiffSec) ? Math.abs(totalDiffSec) > 0.25 : false,
    comparableOverlapSec:
      isFiniteNum(bDur) && isFiniteNum(pDur) ? Number(Math.min(bDur, pDur).toFixed(4)) : null
  };

  const interSubjectRef = Boolean(compatibility.interSubjectReference);
  const interSubjectLabels = {
    NO_CONCLUYENTE: 'NO CONCLUYENTE',
    SIN_SIGNOS: 'SIN DESVIACIÓN RELEVANTE',
    FATIGA_LEVE: 'CONTRASTE ACÚSTICO LEVE',
    FATIGA_MODERADA_ALTA: 'CONTRASTE ACÚSTICO MOD-ALTO'
  };
  const analysisModeLabel =
    effectiveAnalysisMode === ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED
      ? 'MODO HABLA / PALABRA'
      : 'MODO VOCAL SOSTENIDA';
  const overallResult = {
    conclusive: Boolean(report.conclusive),
    analysisMode: effectiveAnalysisMode,
    analysisModeLabel,
    level: report.level,
    levelLabel: interSubjectRef
      ? (interSubjectLabels[report.level] || report.level)
      : (LEVEL_LABELS[report.level] || report.level),
    iafScore: report.iafScore,
    confidence: report.confidence,
    phenotype: report.phenotype,
    phenotypeLabel: report.phenotype ? (PHENOTYPE_LABELS[report.phenotype] || report.phenotype) : null,
    blockingReason: report.blockingReason ?? null,
    subjectMismatch: Boolean(compatibility.subjectMismatch),
    interSubjectReference: interSubjectRef
  };

  const warnings = buildStructuredWarnings(report, baseline, post, durationComparison);
  const interpretation = buildScientificInterpretation(
    report,
    baseline,
    post,
    rows,
    durationComparison,
    overallResult
  );

  return {
    comparisonId,
    comparedAt,
    baseline,
    post,
    rows,
    secondaryRows,
    durationComparison,
    warnings,
    overallResult,
    interpretation,
    iafReport: report,
    compact: {
      statusTag: cmp.statusTag,
      message: cmp.message,
      tooltip: cmp.tooltip
    }
  };
}

/**
 * Motor de Vinculación y Asignación Automática de Referencia Saludable
 * para SISTEMA_COGNITIVO_VOZ.
 *
 * Asigna determinísticamente la distribución estadística saludable compatible
 * de la MISMA vocal a cualquier grabación analizada o alterada, respetando
 * compatibilidad estricta de vocal, diferenciando el tipo de comparación
 * (intra-sujeto vs referencia saludable vs inter-grupo) y documentando de
 * forma transparente limitaciones demográficas, de frecuencia de muestreo y
 * de protocolo/duración sin inventar ni extrapolar métricas.
 *
 * - 100 % puro (compatible con Node.js y navegador ES Modules).
 * - Cero dependencias externas, 100 % determinista y libre de manipulación HTML directa.
 */
import {
  HEALTHY_REFERENCE_LIBRARY,
  getHealthyReferenceProfile,
  getVowelChartFormantReference,
  listHealthyReferenceProfiles,
  EP_PATIENT_DEMOGRAPHICS,
  getHealthySpeechProfile
} from './healthyReferenceLibrary.js';
import { evaluateAcousticDeviation } from './acousticDeviationEngine.js';
import {
  ACOUSTIC_ANALYSIS_MODES,
  isInterSubjectReferenceScope,
  resolveAcousticAnalysisMode
} from '../audio/basalPostLinker.js';

export const COMPARISON_TYPES = Object.freeze({
  INTRA_SUBJECT: 'COMPARACION_INTRA_SUJETO',
  HEALTHY_REFERENCE: 'COMPARACION_REFERENCIA_SALUDABLE',
  INTER_GROUP: 'COMPARACION_INTER_GRUPO'
});

export const COMPARISON_TYPE_LABELS = Object.freeze({
  [COMPARISON_TYPES.INTRA_SUBJECT]: 'Comparación intra-sujeto (BASAL vs POST)',
  [COMPARISON_TYPES.HEALTHY_REFERENCE]: 'Comparación contra referencia saludable',
  [COMPARISON_TYPES.INTER_GROUP]: 'Comparación inter-grupo'
});

const VOWEL_NORMALIZATION_MAP = Object.freeze({
  a: 'a',
  á: 'a',
  e: 'e',
  é: 'e',
  ε: 'e', // Greek small letter epsilon (U+03B5, usado en FORMANT_CONFIG.VOWEL_REFS)
  ɛ: 'e', // Latin small letter open e (U+025B, IPA)
  i: 'i',
  í: 'i',
  o: 'o',
  ó: 'o',
  ɔ: 'o', // Latin small letter open o (U+0254, IPA / FORMANT_CONFIG.VOWEL_REFS)
  u: 'u',
  ú: 'u',
  ü: 'u'
});

const PATH_VOCAL_RE = /VOCAL_([AEIOU])/i;
const AR_PD_WAV_RE = /(\d{3})([AEIOU])\.wav$/i;
const AR_PD_ANY_EXT_RE = /(?:^|[\\/_-])(\d{3})([AEIOU])(?:\.[^.]+)?$/i;
const EP_SUBJECT_RE = /\bAR_EP_(\d{3})\b/i;

const DEMOGRAPHIC_UNAVAILABLE_LIMITATION =
  'La cohorte sana de referencia no dispone de desglose demográfico completo por edad/sexo; se utiliza la distribución saludable general de la vocal.';

function isFinitePositive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function cleanText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizePath(value) {
  const s = cleanText(value);
  return s ? s.replace(/\\/g, '/') : null;
}

function extractBaseName(pathValue) {
  const norm = normalizePath(pathValue);
  if (!norm) return null;
  const parts = norm.split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : norm;
}

function normalizeCorpusKey(corpus) {
  const raw = cleanText(corpus);
  if (!raw) return null;
  const low = raw.toLowerCase();
  if (low.includes('audios_vowel_a_pd') || low.includes('vowel_a_pd') || low.includes('pd_argentina')) {
    return 'Audios_vowel_A_PD';
  }
  if (low.includes('voces')) {
    return 'VocES_Colombia';
  }
  if (low.includes('ua-speech') || low.includes('uaspeech')) {
    return 'UA-Speech';
  }
  if (low.includes('torgo')) {
    return 'TORGO';
  }
  if (low.includes('carta_vocalica')) {
    return 'CARTA_VOCALICA';
  }
  return raw;
}

function inferCorpusFromPaths(recordId, fileName) {
  const combined = [normalizePath(recordId), cleanText(fileName)].filter(Boolean).join(' / ');
  if (!combined) return null;
  const low = combined.toLowerCase();
  if (low.includes('audios_vowel_a_pd') || low.includes('vowel_a_pd')) {
    return 'Audios_vowel_A_PD';
  }
  if (low.includes('voces')) {
    return 'VocES_Colombia';
  }
  if (low.includes('ua-speech')) {
    return 'UA-Speech';
  }
  if (low.includes('torgo')) {
    return 'TORGO';
  }
  const pdMatch = AR_PD_WAV_RE.exec(combined) || AR_PD_ANY_EXT_RE.exec(combined);
  if (pdMatch) {
    const num = Number.parseInt(pdMatch[1], 10);
    if ((num >= 101 && num <= 155) || (num >= 201 && num <= 255)) {
      return 'Audios_vowel_A_PD';
    }
  }
  if (low.includes('03_carta_vocalica')) {
    return 'CARTA_VOCALICA';
  }
  return null;
}

function getProfileCorpus(profile) {
  if (!profile || typeof profile !== 'object') return null;
  return normalizeCorpusKey(
    profile.corpus ||
      profile.corpusId ||
      profile.sourceCorpus ||
      profile.provenance?.corpus ||
      profile.source?.corpus ||
      null
  );
}

function getProfileSampleRate(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const candidates = [
    profile.sampleRateHz,
    profile.sampleRate,
    profile.audio?.sampleRateHz,
    profile.audio?.sampleRate,
    profile.recordingConditions?.sampleRateHz
  ];
  for (let i = 0; i < candidates.length; i++) {
    if (isFinitePositive(candidates[i])) return candidates[i];
  }
  return null;
}

function getProfileDuration(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const candidates = [
    profile.durationSec,
    profile.meanDurationSec,
    profile.medianDurationSec,
    profile.typicalDurationSec,
    profile.duration?.mean,
    profile.duration?.median,
    profile.audio?.meanDurationSec,
    profile.recordingConditions?.typicalDurationSec
  ];
  for (let i = 0; i < candidates.length; i++) {
    if (isFinitePositive(candidates[i])) return candidates[i];
  }
  return null;
}

function getProfileProtocol(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const raw = cleanText(
    profile.protocol ||
      profile.taskProtocol ||
      profile.recordingProtocol ||
      profile.recordingConditions?.protocol ||
      null
  );
  if (raw) {
    const low = raw.toLowerCase();
    if (low.includes('brief') || low.includes('short') || low.includes('breve')) {
      return 'brief_vowel';
    }
    if (low.includes('sustain') || low.includes('sostenid')) {
      return 'sustained_vowel';
    }
    return raw;
  }
  const corpus = getProfileCorpus(profile);
  const dur = getProfileDuration(profile);
  const fs = getProfileSampleRate(profile);
  if (corpus === 'VocES_Colombia' || (isFinitePositive(dur) && dur < 0.80)) {
    return 'brief_vowel';
  }
  if ((isFinitePositive(dur) && dur >= 0.80) || (isFinitePositive(fs) && fs >= 32000)) {
    return 'sustained_vowel';
  }
  return null;
}

function getProfileSampleSize(profile) {
  if (!profile || typeof profile !== 'object') return 0;
  const candidates = [
    profile.sampleSize,
    profile.n,
    profile.nRecordings,
    profile.nSubjects,
    profile.cohortSize,
    profile.cohort?.n
  ];
  for (let i = 0; i < candidates.length; i++) {
    if (isFinitePositive(candidates[i])) return candidates[i];
  }
  return 0;
}

function countAvailableMetrics(profile) {
  const metrics = profile?.metrics || profile?.distributions;
  if (!metrics || typeof metrics !== 'object') return 0;
  let count = 0;
  const values = Object.values(metrics);
  for (let i = 0; i < values.length; i++) {
    const m = values[i];
    if (m && typeof m === 'object' && m.available !== false) {
      if (
        Number.isFinite(m.mean) ||
        Number.isFinite(m.median) ||
        Number.isFinite(m.p50)
      ) {
        count += 1;
      }
    }
  }
  return count;
}

function resolveComparisonTypeValue(explicitType, pairingInfo) {
  if (typeof explicitType === 'string' && explicitType.trim()) {
    const normalized = explicitType.trim().toUpperCase();
    if (Object.values(COMPARISON_TYPES).includes(normalized)) {
      return normalized;
    }
    if (COMPARISON_TYPES[normalized]) {
      return COMPARISON_TYPES[normalized];
    }
  }

  if (
    pairingInfo &&
    pairingInfo.status === 'MATCHED' &&
    !isInterSubjectReferenceScope(pairingInfo.comparisonScope)
  ) {
    return COMPARISON_TYPES.INTRA_SUBJECT;
  }

  return COMPARISON_TYPES.HEALTHY_REFERENCE;
}

function getComparisonTypeLabel(comparisonType) {
  return COMPARISON_TYPE_LABELS[comparisonType] || COMPARISON_TYPE_LABELS[COMPARISON_TYPES.HEALTHY_REFERENCE];
}

/**
 * Normaliza una representación textual de vocal al inventario vocálico del español:
 * 'a', 'e', 'i', 'o', 'u'; devuelve null para cualquier símbolo no reconocido.
 *
 * @param {unknown} rawVowel
 * @returns {'a'|'e'|'i'|'o'|'u'|null}
 */
export function normalizeSpanishVowel(rawVowel) {
  if (typeof rawVowel !== 'string') return null;
  let cleaned = rawVowel.trim();
  if (!cleaned) return null;

  // Permitir delimitadores fonémicos/fonéticos habituales (/a/, [e])
  if (
    (cleaned.startsWith('/') && cleaned.endsWith('/')) ||
    (cleaned.startsWith('[') && cleaned.endsWith(']'))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || cleaned.length > 2) return null;

  const lower = cleaned.toLowerCase();
  return VOWEL_NORMALIZATION_MAP[lower] || null;
}

/**
 * Busca datos demográficos reales de pacientes EP (101A..155A) en EP_PATIENT_DEMOGRAPHICS
 * sin inventar edad ni sexo cuando el registro no pertenece a esa tabla.
 */
function lookupEpPatientDemographics(recordId, fileName, subjectId) {
  if (!EP_PATIENT_DEMOGRAPHICS) return null;

  let code = null;
  let numStr = null;

  const sources = [cleanText(fileName), normalizePath(recordId), cleanText(subjectId)].filter(Boolean);
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    const wavMatch = AR_PD_WAV_RE.exec(src) || AR_PD_ANY_EXT_RE.exec(src);
    if (wavMatch) {
      const n = Number.parseInt(wavMatch[1], 10);
      const v = wavMatch[2].toUpperCase();
      if (n >= 101 && n <= 155 && v === 'A') {
        numStr = wavMatch[1];
        code = `${wavMatch[1]}${v}`;
        break;
      }
    }
    const epSubjMatch = EP_SUBJECT_RE.exec(src);
    if (epSubjMatch) {
      const n = Number.parseInt(epSubjMatch[1], 10);
      if (n >= 101 && n <= 155) {
        numStr = epSubjMatch[1];
        code = `${epSubjMatch[1]}A`;
        break;
      }
    }
  }

  if (!code || !numStr) return null;

  const candidateKeys = [
    code,
    code.toLowerCase(),
    numStr,
    `AR_EP_${numStr}`,
    `${code}.wav`
  ];

  let entry = null;
  if (EP_PATIENT_DEMOGRAPHICS instanceof Map) {
    for (let i = 0; i < candidateKeys.length; i++) {
      if (EP_PATIENT_DEMOGRAPHICS.has(candidateKeys[i])) {
        entry = EP_PATIENT_DEMOGRAPHICS.get(candidateKeys[i]);
        break;
      }
    }
  } else if (Array.isArray(EP_PATIENT_DEMOGRAPHICS)) {
    const keySet = new Set(candidateKeys.map((k) => String(k).toUpperCase()));
    entry =
      EP_PATIENT_DEMOGRAPHICS.find((item) => {
        if (!item || typeof item !== 'object') return false;
        const fields = [item.code, item.id, item.patientId, item.subjectId, item.recordId, item.fileName];
        return fields.some((f) => f != null && keySet.has(String(f).trim().toUpperCase()));
      }) || null;
  } else if (typeof EP_PATIENT_DEMOGRAPHICS === 'object') {
    for (let i = 0; i < candidateKeys.length; i++) {
      const k = candidateKeys[i];
      if (Object.prototype.hasOwnProperty.call(EP_PATIENT_DEMOGRAPHICS, k) && EP_PATIENT_DEMOGRAPHICS[k]) {
        entry = EP_PATIENT_DEMOGRAPHICS[k];
        break;
      }
    }
  }

  if (!entry || typeof entry !== 'object') return null;

  const age = Number.isFinite(entry.age)
    ? entry.age
    : Number.isFinite(entry.ageYears)
      ? entry.ageYears
      : null;
  const sex = cleanText(entry.sex || entry.gender || null);
  const yearsOfSickness = Number.isFinite(entry.yearsOfSickness)
    ? entry.yearsOfSickness
    : Number.isFinite(entry.diseaseDurationYears)
      ? entry.diseaseDurationYears
      : null;

  return {
    code,
    id: numStr,
    age,
    sex,
    yearsOfSickness,
    raw: { ...entry }
  };
}

/**
 * Paso 1: Identificación de vocal con prioridad explícita:
 *  a) Metadatos / ruta / nombre de archivo -> vowelSource = 'metadata'
 *  b) Estimación acústica por formantes F1–F2 -> vowelSource = 'formants'
 *  c) No identificable -> vowel = null
 */
function identifyRecordingVowel({ snapshot, recordId, fileName, pairingInfo, metadata }) {
  // a) Prioridad 1: Metadatos explícitos y patrones reales de ruta/archivo
  const directMetaCandidates = [
    pairingInfo?.vowel,
    pairingInfo?.descriptor?.vowel,
    metadata?.vowel,
    snapshot?.provenance?.vowel,
    pairingInfo?.descriptor?.stimulusId,
    metadata?.stimulusId,
    snapshot?.provenance?.stimulusId
  ];

  for (let i = 0; i < directMetaCandidates.length; i++) {
    const raw = directMetaCandidates[i];
    const direct = normalizeSpanishVowel(raw);
    if (direct) {
      return { vowel: direct, vowelSource: 'metadata' };
    }
    if (typeof raw === 'string') {
      const vocalTag = PATH_VOCAL_RE.exec(raw);
      if (vocalTag) {
        const norm = normalizeSpanishVowel(vocalTag[1]);
        if (norm) return { vowel: norm, vowelSource: 'metadata' };
      }
    }
  }

  const pathCandidates = [
    normalizePath(recordId),
    cleanText(fileName),
    normalizePath(pairingInfo?.selectedRecordId),
    normalizePath(pairingInfo?.postRecordId),
    normalizePath(pairingInfo?.descriptor?.recordId),
    cleanText(pairingInfo?.descriptor?.fileName),
    normalizePath(metadata?.recordId),
    cleanText(metadata?.fileName),
    normalizePath(snapshot?.provenance?.recordId),
    cleanText(snapshot?.provenance?.fileName)
  ].filter(Boolean);

  for (let i = 0; i < pathCandidates.length; i++) {
    const candidate = pathCandidates[i];
    const vocalMatch = PATH_VOCAL_RE.exec(candidate);
    if (vocalMatch) {
      const norm = normalizeSpanishVowel(vocalMatch[1]);
      if (norm) return { vowel: norm, vowelSource: 'metadata' };
    }
    const wavMatch = AR_PD_WAV_RE.exec(candidate);
    if (wavMatch) {
      const norm = normalizeSpanishVowel(wavMatch[2]);
      if (norm) return { vowel: norm, vowelSource: 'metadata' };
    }
  }

  // b) Prioridad 2: Estimación acústica de formantes
  const formantCandidates = [
    snapshot?.formants?.estimatedVowel,
    snapshot?.formants?.vowel
  ];
  for (let i = 0; i < formantCandidates.length; i++) {
    const norm = normalizeSpanishVowel(formantCandidates[i]);
    if (norm) {
      return { vowel: norm, vowelSource: 'formants' };
    }
  }

  return { vowel: null, vowelSource: null };
}

/**
 * Paso 2: Extracción factual de procedencia, parámetros acústicos y demografía real (sin inventar).
 */
function extractRecordingMetadata({ snapshot, recordId, fileName, pairingInfo, metadata }) {
  const effectiveRecordId =
    normalizePath(recordId) ||
    normalizePath(pairingInfo?.selectedRecordId) ||
    normalizePath(pairingInfo?.postRecordId) ||
    normalizePath(pairingInfo?.descriptor?.recordId) ||
    normalizePath(metadata?.recordId) ||
    normalizePath(snapshot?.provenance?.recordId) ||
    null;

  const effectiveFileName =
    cleanText(fileName) ||
    cleanText(pairingInfo?.descriptor?.fileName) ||
    cleanText(metadata?.fileName) ||
    cleanText(snapshot?.provenance?.fileName) ||
    extractBaseName(effectiveRecordId) ||
    null;

  const corpus =
    normalizeCorpusKey(
      metadata?.corpus ||
        pairingInfo?.descriptor?.corpus ||
        snapshot?.provenance?.corpus ||
        inferCorpusFromPaths(effectiveRecordId, effectiveFileName)
    ) || null;

  const sampleRateCandidates = [
    snapshot?.sampleRate,
    snapshot?.quality?.sampleRate,
    snapshot?.provenance?.sampleRate,
    snapshot?.provenance?.originalSampleRate,
    metadata?.sampleRateHz,
    metadata?.sampleRate
  ];
  let sampleRateHz = null;
  for (let i = 0; i < sampleRateCandidates.length; i++) {
    if (isFinitePositive(sampleRateCandidates[i])) {
      sampleRateHz = sampleRateCandidates[i];
      break;
    }
  }

  const durationCandidates = [
    snapshot?.segment?.recordedDurationSec,
    snapshot?.segment?.recordedDuration,
    snapshot?.provenance?.durationSeconds,
    metadata?.durationSec,
    metadata?.durationSeconds,
    snapshot?.segment?.durationSec
  ];
  let durationSec = null;
  for (let i = 0; i < durationCandidates.length; i++) {
    if (isFinitePositive(durationCandidates[i])) {
      durationSec = durationCandidates[i];
      break;
    }
  }

  const voicedDurationSec = isFinitePositive(snapshot?.segment?.voicedDurationSec)
    ? snapshot.segment.voicedDurationSec
    : null;
  const analyzedDurationSec = isFinitePositive(snapshot?.segment?.durationSec)
    ? snapshot.segment.durationSec
    : null;

  const subjectId =
    cleanText(metadata?.subjectId) ||
    cleanText(pairingInfo?.descriptor?.subjectId) ||
    cleanText(snapshot?.provenance?.subjectId) ||
    cleanText(snapshot?.subjectId) ||
    null;

  const epDemographics = lookupEpPatientDemographics(effectiveRecordId, effectiveFileName, subjectId);

  const age = epDemographics?.age ?? (Number.isFinite(metadata?.age) ? metadata.age : null);
  const sex = epDemographics?.sex ?? cleanText(metadata?.sex || metadata?.gender || null);
  const yearsOfSickness =
    epDemographics?.yearsOfSickness ??
    (Number.isFinite(metadata?.yearsOfSickness) ? metadata.yearsOfSickness : null);
  const demographicsSource = epDemographics
    ? 'EP_PATIENT_DEMOGRAPHICS'
    : age !== null || sex !== null
      ? 'metadata'
      : null;

  let inferredProtocol = 'unknown';
  if (corpus === 'VocES_Colombia' || (isFinitePositive(durationSec) && durationSec < 0.80)) {
    inferredProtocol = 'brief_vowel';
  } else if (
    (isFinitePositive(durationSec) && durationSec >= 0.80) ||
    (isFinitePositive(sampleRateHz) && sampleRateHz >= 32000)
  ) {
    inferredProtocol = 'sustained_vowel';
  }

  return {
    recordId: effectiveRecordId,
    fileName: effectiveFileName,
    corpus,
    sampleRateHz,
    durationSec,
    voicedDurationSec,
    analyzedDurationSec,
    subjectId,
    protocol: inferredProtocol,
    age,
    sex,
    yearsOfSickness,
    demographicsSource,
    epPatientCode: epDemographics?.code ?? null,
    epDemographics: epDemographics ? epDemographics.raw : null
  };
}

/**
 * Paso 3: Obtiene únicamente perfiles saludables de la MISMA vocal (jamás cruza vocales).
 */
function fetchCompatibleVowelProfiles(vowel) {
  const candidates = [];
  if (typeof listHealthyReferenceProfiles === 'function') {
    const listed = listHealthyReferenceProfiles(vowel);
    if (Array.isArray(listed)) {
      for (let i = 0; i < listed.length; i++) {
        const profile = listed[i];
        if (profile && normalizeSpanishVowel(profile.vowel) === vowel) {
          candidates.push(profile);
        }
      }
    }
  }

  if (candidates.length === 0 && typeof getHealthyReferenceProfile === 'function') {
    const single = getHealthyReferenceProfile(vowel);
    if (single && normalizeSpanishVowel(single.vowel) === vowel) {
      candidates.push(single);
    }
  }

  // Último respaldo defensivo sobre HEALTHY_REFERENCE_LIBRARY manteniendo aislamiento estricto de vocal
  if (candidates.length === 0 && HEALTHY_REFERENCE_LIBRARY && typeof HEALTHY_REFERENCE_LIBRARY === 'object') {
    const pool = Array.isArray(HEALTHY_REFERENCE_LIBRARY.profiles)
      ? HEALTHY_REFERENCE_LIBRARY.profiles
      : Object.values(HEALTHY_REFERENCE_LIBRARY.profiles || HEALTHY_REFERENCE_LIBRARY);
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (p && typeof p === 'object' && normalizeSpanishVowel(p.vowel) === vowel) {
        candidates.push(p);
      }
    }
  }

  return candidates;
}

/**
 * Paso 4: Ranking determinista de perfiles saludables dentro de la misma vocal.
 */
function scoreCandidateProfile(profile, recordingMeta) {
  let score = 0;
  const profileProtocol = getProfileProtocol(profile);
  const profileCorpus = getProfileCorpus(profile);
  const profileFs = getProfileSampleRate(profile);

  // 1. Preferencia de protocolo:
  //    - 'brief_vowel' si corpus VocES o duración < 0.80 s
  //    - 'sustained_vowel' si duración >= 0.80 s o Fs >= 32000 Hz
  const targetProtocol =
    recordingMeta.corpus === 'VocES_Colombia' ||
    (isFinitePositive(recordingMeta.durationSec) && recordingMeta.durationSec < 0.80)
      ? 'brief_vowel'
      : (isFinitePositive(recordingMeta.durationSec) && recordingMeta.durationSec >= 0.80) ||
          (isFinitePositive(recordingMeta.sampleRateHz) && recordingMeta.sampleRateHz >= 32000)
        ? 'sustained_vowel'
        : null;

  if (targetProtocol && profileProtocol === targetProtocol) {
    score += 40;
  } else if (!targetProtocol && profileProtocol === 'sustained_vowel') {
    score += 10;
  }

  // 2. Preferencia de corpus exacto (p. ej., Audios_vowel_A_PD <-> Audios_vowel_A_PD)
  if (recordingMeta.corpus && profileCorpus && recordingMeta.corpus === profileCorpus) {
    score += 35;
  }

  // 3. Preferencia de frecuencia de muestreo (44100 Hz vs 16000 Hz)
  if (isFinitePositive(recordingMeta.sampleRateHz) && isFinitePositive(profileFs)) {
    const recFs = recordingMeta.sampleRateHz;
    if (recFs === profileFs) {
      score += 25;
    } else if (recFs >= 32000 && profileFs >= 32000) {
      // Misma banda de alta frecuencia (p. ej. 48 kHz de micrófono vs 44.1 kHz de referencia)
      score += 18;
    } else if (recFs <= 22050 && profileFs <= 22050) {
      const ratio = Math.max(recFs, profileFs) / Math.min(recFs, profileFs);
      if (ratio <= 1.4) score += 10;
    }
  }

  // 4. Desempates deterministas (riqueza de métricas disponibles y tamaño de cohorte)
  score += Math.min(5, countAvailableMetrics(profile) * 0.5);
  const sampleSize = getProfileSampleSize(profile);
  if (sampleSize > 0) {
    score += Math.min(3, Math.log10(sampleSize + 1));
  }

  return score;
}

function selectBestHealthyProfile(candidates, recordingMeta) {
  if (!candidates || candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  const ranked = candidates.map((profile, idx) => ({
    profile,
    score: scoreCandidateProfile(profile, recordingMeta),
    id: String(profile.id || profile.profileId || idx)
  }));

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return ranked[0].profile;
}

function pushUniqueString(list, text) {
  if (!text || typeof text !== 'string') return;
  const cleaned = text.trim();
  if (!cleaned) return;
  if (!list.includes(cleaned)) {
    list.push(cleaned);
  }
}

function buildCompatibilityAudit(profile, recordingMeta, vowel, vowelSource) {
  const compatibilityWarnings = [];
  const limitations = [];

  const profileCorpus = getProfileCorpus(profile) || profile?.label || profile?.id || 'cohorte sana';
  const profileFs = getProfileSampleRate(profile);
  const profileDur = getProfileDuration(profile);
  const profileProtocol = getProfileProtocol(profile);

  // 1. Origen formántico de la vocal (si no hubo etiqueta en metadatos)
  if (vowelSource === 'formants') {
    compatibilityWarnings.push({
      code: 'VOWEL_ESTIMATED_FROM_FORMANTS',
      severity: 'INFO',
      message: `La vocal /${vowel}/ se infirió a partir de formantes F1–F2 al no disponer de etiqueta explícita en metadatos.`
    });
  }

  // 2. Compatibilidad demográfica (transparencia estricta; jamás inventar estratos)
  const demographicsAvailable = Boolean(profile?.demographics?.available);
  if (!demographicsAvailable) {
    pushUniqueString(limitations, DEMOGRAPHIC_UNAVAILABLE_LIMITATION);
    const patientDemoDetail =
      recordingMeta.age !== null || recordingMeta.sex !== null
        ? ` (grabación con demografía real: ${recordingMeta.sex || 'sexo N/D'}, ${recordingMeta.age !== null ? `${recordingMeta.age} años` : 'edad N/D'})`
        : '';
    compatibilityWarnings.push({
      code: 'REFERENCE_DEMOGRAPHICS_UNAVAILABLE',
      severity: 'INFO',
      message: `${DEMOGRAPHIC_UNAVAILABLE_LIMITATION}${patientDemoDetail}`
    });
  }

  // 3. Compatibilidad de frecuencia de muestreo (p. ej. 44.1/48 kHz vs 16 kHz)
  if (isFinitePositive(recordingMeta.sampleRateHz) && isFinitePositive(profileFs)) {
    const maxFs = Math.max(recordingMeta.sampleRateHz, profileFs);
    const relDiff = Math.abs(recordingMeta.sampleRateHz - profileFs) / maxFs;
    if (relDiff > 0.15) {
      const msg =
        `Diferencia de frecuencia de muestreo: grabación a ${Math.round(recordingMeta.sampleRateHz)} Hz ` +
        `frente a referencia sana ${profileCorpus} a ${Math.round(profileFs)} Hz. ` +
        'Las métricas no comparables o ausentes en la referencia se reportarán como NO DISPONIBLE sin extrapolar.';
      compatibilityWarnings.push({
        code: 'REFERENCE_SAMPLE_RATE_MISMATCH',
        severity: 'WARN',
        message: msg
      });
      pushUniqueString(limitations, msg);
    }
  }

  // 4. Compatibilidad de protocolo y duración (vocal sostenida vs vocal breve)
  const recordingIsSustained =
    recordingMeta.protocol === 'sustained_vowel' ||
    (isFinitePositive(recordingMeta.durationSec) && recordingMeta.durationSec >= 0.80) ||
    (isFinitePositive(recordingMeta.sampleRateHz) && recordingMeta.sampleRateHz >= 32000);

  const recordingIsBrief =
    isFinitePositive(recordingMeta.durationSec) && recordingMeta.durationSec < 0.80;

  if (recordingIsSustained && profileProtocol === 'brief_vowel') {
    const recDurLabel = isFinitePositive(recordingMeta.durationSec)
      ? `${recordingMeta.durationSec.toFixed(2)} s`
      : 'duración sostenida';
    const recFsLabel = isFinitePositive(recordingMeta.sampleRateHz)
      ? `${(recordingMeta.sampleRateHz / 1000).toFixed(1)} kHz`
      : 'Fs N/D';
    const refFsLabel = isFinitePositive(profileFs) ? `${(profileFs / 1000).toFixed(1)} kHz` : 'Fs N/D';
    const refDurLabel = isFinitePositive(profileDur) ? ` ~${profileDur.toFixed(2)} s` : '';
    const msg =
      `Incompatibilidad de protocolo/duración para /${vowel}/: la grabación es sostenida (${recDurLabel}, ${recFsLabel}) ` +
      `mientras que la única referencia sana disponible proviene de vocal breve (${profileCorpus}, ${refFsLabel}${refDurLabel}). ` +
      'Las métricas de perturbación no disponibles en la cohorte sana se marcarán como NO DISPONIBLE.';
    compatibilityWarnings.push({
      code: 'REFERENCE_PROTOCOL_MISMATCH',
      severity: 'WARN',
      message: msg
    });
    pushUniqueString(limitations, msg);
  } else if (recordingIsBrief && profileProtocol === 'sustained_vowel') {
    const msg =
      `La grabación analizada (${recordingMeta.durationSec.toFixed(2)} s) es más breve que el protocolo ` +
      `de vocal sostenida de la referencia sana (${profileCorpus}); interprete la desviación con cautela.`;
    compatibilityWarnings.push({
      code: 'RECORDING_SHORTER_THAN_REFERENCE_PROTOCOL',
      severity: 'WARN',
      message: msg
    });
    pushUniqueString(limitations, msg);
  }

  // 5. Incorporar limitaciones intrínsecas declaradas por el propio perfil sano
  if (Array.isArray(profile?.limitations)) {
    for (let i = 0; i < profile.limitations.length; i++) {
      pushUniqueString(limitations, profile.limitations[i]);
    }
  }

  return { compatibilityWarnings, limitations };
}

/**
 * Resuelve automáticamente el perfil estadístico saludable compatible para una grabación,
 * respetando aislamiento estricto por vocal y clasificando el tipo de comparación.
 *
 * @param {{
 *   snapshot?: Object|null,
 *   recordId?: string|null,
 *   fileName?: string|null,
 *   pairingInfo?: Object|null,
 *   metadata?: Object|null,
 *   comparisonType?: string|null
 * }} [input]
 */
function detectSpeakerSexFromInput({ recordId, fileName, pairingInfo, metadata, snapshot }) {
  const rawSex = String(
    metadata?.sex ||
      metadata?.gender ||
      pairingInfo?.descriptor?.gender ||
      snapshot?.provenance?.gender ||
      ''
  ).toLowerCase();
  if (rawSex === 'f' || rawSex.includes('mujer') || rawSex.includes('fem')) return 'F';
  if (rawSex === 'm' || rawSex.includes('hombre') || rawSex.includes('masc') || rawSex.includes('male')) return 'M';
  const norm = `${recordId || ''}/${fileName || ''}`.replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/mujeres/')) return 'F';
  if (norm.includes('/hombres/')) return 'M';
  // Convención UA-Speech/TORGO: CF*/F* -> F, CM*/M* -> M
  const subj = String(
    pairingInfo?.descriptor?.subjectId ||
      metadata?.subjectId ||
      snapshot?.provenance?.subjectId ||
      ''
  ).toUpperCase();
  if (/^(?:CF|FC|F)\d/.test(subj)) return 'F';
  if (/^(?:CM|MC|M)\d/.test(subj)) return 'M';
  return null;
}

function resolveSpeechReferenceProfile(input = {}) {
  const { recordId = null, fileName = null, pairingInfo = null, metadata = null, snapshot = null } = input;
  const norm = `${recordId || snapshot?.provenance?.recordId || ''}/${fileName || snapshot?.provenance?.fileName || ''}`
    .replace(/\\/g, '/')
    .toLowerCase();
  const corpus = String(
    pairingInfo?.descriptor?.corpus || metadata?.corpus || snapshot?.provenance?.corpus || ''
  ).toLowerCase();
  const sex = detectSpeakerSexFromInput(input);

  let profileId = null;
  const extraWarnings = [];
  const extraLimitations = [];

  if (corpus.includes('ua-speech') || norm.includes('ua-speech')) {
    if (sex === 'F') profileId = 'EN_UASPEECH_SPEECH_F_16K';
    else if (sex === 'M') profileId = 'EN_UASPEECH_SPEECH_M_16K';
  } else if (corpus.includes('torgo') || norm.includes('torgo')) {
    if (sex === 'F') profileId = 'EN_TORGO_SPEECH_F_16K';
    else if (sex === 'M') profileId = 'EN_TORGO_SPEECH_M_16K';
  } else if (corpus.includes('openslr') || norm.includes('openslr_slr73_peru')) {
    profileId = 'ES_PE_OPENSLR_SPEECH';
  } else if (corpus.includes('mendeley') || norm.includes('mendeley_upc_peru')) {
    profileId = 'ES_PE_OPENSLR_SPEECH';
    const msg =
      'Referencia estadística de habla continua peruana adulta (OpenSLR SLR73 Perú) aplicada como referencia exploratoria para palabras Mendeley UPC Perú; F0 y formantes pueden diferir por edad/tarea.';
    extraWarnings.push({
      code: 'REFERENCE_AGE_OR_TASK_DIFFERENCE',
      severity: 'WARN',
      message: msg
    });
    extraLimitations.push(msg);
  } else if (corpus.includes('sharvard') || norm.includes('sharvard_corpus')) {
    profileId = 'ES_SHARVARD_SPEECH';
  }

  if (!profileId) return null;
  const profile = getHealthySpeechProfile(profileId);
  if (!profile) return null;
  return { profile, extraWarnings, extraLimitations };
}

export function resolveHealthyReferenceForRecording({
  snapshot = null,
  recordId = null,
  fileName = null,
  pairingInfo = null,
  metadata = null,
  comparisonType = null
} = {}) {
  // Paso 2 (provenance) y Paso 5 (tipo de comparación) se resuelven siempre para trazabilidad completa
  const recordingMeta = extractRecordingMetadata({
    snapshot,
    recordId,
    fileName,
    pairingInfo,
    metadata
  });
  const resolvedComparisonType = resolveComparisonTypeValue(comparisonType, pairingInfo);
  const comparisonTypeLabel = getComparisonTypeLabel(resolvedComparisonType);

  // Etapa 4: si la grabación corresponde a Modo Habla / Palabra, asignar su perfil estadístico de habla sana
  const modeInfo = resolveAcousticAnalysisMode({
    snapshot,
    recordId,
    fileName,
    pairingInfo,
    metadata
  });
  if (modeInfo.mode === ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED) {
    const speechMatch = resolveSpeechReferenceProfile({
      snapshot,
      recordId,
      fileName,
      pairingInfo,
      metadata
    });
    if (speechMatch?.profile) {
      const { vowel, vowelSource } = identifyRecordingVowel({
        snapshot,
        recordId,
        fileName,
        pairingInfo,
        metadata
      });
      const compatibilityWarnings = [...speechMatch.extraWarnings];
      const limitations = [...speechMatch.extraLimitations];
      const profileFs = getProfileSampleRate(speechMatch.profile);
      if (isFinitePositive(recordingMeta.sampleRateHz) && isFinitePositive(profileFs)) {
        const maxFs = Math.max(recordingMeta.sampleRateHz, profileFs);
        if (Math.abs(recordingMeta.sampleRateHz - profileFs) / maxFs > 0.15) {
          const msg = `Diferencia de frecuencia de muestreo: grabación a ${Math.round(recordingMeta.sampleRateHz)} Hz frente a referencia de habla a ${Math.round(profileFs)} Hz.`;
          compatibilityWarnings.push({
            code: 'REFERENCE_SAMPLE_RATE_MISMATCH',
            severity: 'WARN',
            message: msg
          });
          pushUniqueString(limitations, msg);
        }
      }
      if (Array.isArray(speechMatch.profile.limitations)) {
        for (const lim of speechMatch.profile.limitations) pushUniqueString(limitations, lim);
      }
      return {
        matched: true,
        vowel: vowel || null,
        vowelSource: vowelSource || null,
        analysisMode: modeInfo.mode,
        analysisModeLabel: modeInfo.label,
        comparisonType: resolvedComparisonType,
        comparisonTypeLabel,
        profile: speechMatch.profile,
        vowelChartAnchor: null,
        recordingMeta,
        compatibilityWarnings,
        limitations
      };
    }
  }

  // Paso 1: Identificación de vocal (prioridad metadatos/ruta -> formantes -> null)
  const { vowel, vowelSource } = identifyRecordingVowel({
    snapshot,
    recordId,
    fileName,
    pairingInfo,
    metadata
  });

  if (!vowel) {
    return {
      matched: false,
      vowel: null,
      vowelSource: null,
      comparisonType: resolvedComparisonType,
      comparisonTypeLabel,
      profile: null,
      vowelChartAnchor: null,
      recordingMeta,
      compatibilityWarnings: [],
      limitations: [
        'No se pudo identificar la vocal de la grabación; no se asigna referencia inventada.'
      ]
    };
  }

  const vowelChartAnchor =
    typeof getVowelChartFormantReference === 'function'
      ? getVowelChartFormantReference(vowel) || null
      : null;

  // Paso 3: Buscar perfiles saludables exclusivamente para la MISMA vocal (jamás cruzar vocales)
  const compatibleProfiles = fetchCompatibleVowelProfiles(vowel);
  if (compatibleProfiles.length === 0) {
    return {
      matched: false,
      vowel,
      vowelSource,
      comparisonType: resolvedComparisonType,
      comparisonTypeLabel,
      profile: null,
      vowelChartAnchor,
      recordingMeta,
      compatibilityWarnings: [],
      limitations: [
        `No existe distribución estadística saludable disponible para la vocal /${vowel}/; no se cruzan vocales distintas ni se inventan referencias.`
      ]
    };
  }

  // Paso 4: Seleccionar el perfil más compatible y documentar limitaciones transparentemente
  const selectedProfile = selectBestHealthyProfile(compatibleProfiles, recordingMeta);
  const { compatibilityWarnings, limitations } = buildCompatibilityAudit(
    selectedProfile,
    recordingMeta,
    vowel,
    vowelSource
  );

  return {
    matched: true,
    vowel,
    vowelSource,
    comparisonType: resolvedComparisonType,
    comparisonTypeLabel,
    profile: selectedProfile,
    vowelChartAnchor,
    recordingMeta,
    compatibilityWarnings,
    limitations
  };
}

/**
 * Pipeline unificado: resuelve la referencia saludable compatible para la grabación
 * y evalúa las desviaciones acústicas mediante el motor de desviación estadística.
 *
 * @param {{
 *   snapshot?: Object|null,
 *   recordId?: string|null,
 *   fileName?: string|null,
 *   pairingInfo?: Object|null,
 *   metadata?: Object|null,
 *   comparisonType?: string|null,
 *   computedAt?: string
 * }} [input]
 */
export function evaluateRecordingAgainstHealthyReference(input = {}) {
  const resolution = resolveHealthyReferenceForRecording(input);
  const modeInfo = resolveAcousticAnalysisMode(input);
  const evaluated = evaluateAcousticDeviation(input.snapshot ?? null, resolution, {
    computedAt: input.computedAt
  });
  return {
    ...evaluated,
    analysisMode: modeInfo.mode,
    analysisModeLabel: modeInfo.label
  };
}

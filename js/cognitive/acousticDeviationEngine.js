/**
 * Motor de normalización estadística de desviación acústica por parámetro (0–100).
 *
 * Principios de diseño:
 * - 100 % módulo ES puro, determinista, sin dependencias externas ni aleatoriedad.
 * - Evalúa cada uno de los 7 parámetros de forma estrictamente independiente:
 *   `['jitter', 'shimmer', 'hnr', 'cpp', 'f0', 'f1', 'f2']`.
 * - NUNCA combina parámetros con unidades distintas en un puntaje global único.
 * - Respeta direccionalidad física/acústica exacta:
 *     * Unilateral superior (`higher_altered`): `jitter`, `shimmer`.
 *     * Unilateral inferior (`lower_altered`): `hnr`, `cpp`.
 *     * Bilateral (`bilateral`): `f0`, `f1`, `f2` (nunca asume que solo subir o solo bajar es alterado).
 * - NUNCA fabrica puntajes: valores no finitos/inválidos devuelven `NO_VALIDO` (`score: null`);
 *   referencias ausentes o con `n < 5` devuelven `NO_DISPONIBLE` (`score: null`).
 * - Lenguaje estrictamente descriptivo/exploratorio; cero afirmaciones diagnósticas clínicas.
 */

export const DEVIATION_PARAMETERS = Object.freeze([
  'jitter',
  'shimmer',
  'hnr',
  'cpp',
  'f0',
  'f1',
  'f2'
]);

export const DEVIATION_CATEGORIES = Object.freeze({
  IN_RANGE: Object.freeze({
    key: 'IN_RANGE',
    min: 0,
    max: 20,
    label: 'DENTRO DE REFERENCIA',
    shortLabel: 'En referencia',
    tone: 'ok'
  }),
  MILD: Object.freeze({
    key: 'MILD',
    min: 21,
    max: 40,
    label: 'DESVIACIÓN LEVE',
    shortLabel: 'Leve',
    tone: 'mild'
  }),
  MODERATE: Object.freeze({
    key: 'MODERATE',
    min: 41,
    max: 60,
    label: 'DESVIACIÓN MODERADA',
    shortLabel: 'Moderada',
    tone: 'moderate'
  }),
  MARKED: Object.freeze({
    key: 'MARKED',
    min: 61,
    max: 80,
    label: 'DESVIACIÓN MARCADA',
    shortLabel: 'Marcada',
    tone: 'marked'
  }),
  SEVERE: Object.freeze({
    key: 'SEVERE',
    min: 81,
    max: 100,
    label: 'DESVIACIÓN SEVERA',
    shortLabel: 'Severa',
    tone: 'severe'
  })
});

export const PARAMETER_METADATA = Object.freeze({
  jitter: Object.freeze({
    key: 'jitter',
    label: 'Jitter local',
    shortLabel: 'Jitter',
    unit: '%',
    decimals: 2,
    directionality: 'higher_altered',
    minScaleFloor: 0.05,
    allowNegative: false,
    requirePositive: false
  }),
  shimmer: Object.freeze({
    key: 'shimmer',
    label: 'Shimmer local',
    shortLabel: 'Shimmer',
    unit: '%',
    decimals: 2,
    directionality: 'higher_altered',
    minScaleFloor: 0.25,
    allowNegative: false,
    requirePositive: false
  }),
  hnr: Object.freeze({
    key: 'hnr',
    label: 'HNR',
    shortLabel: 'HNR',
    unit: 'dB',
    decimals: 1,
    directionality: 'lower_altered',
    minScaleFloor: 0.8,
    allowNegative: true,
    requirePositive: false
  }),
  cpp: Object.freeze({
    key: 'cpp',
    label: 'CPPS',
    shortLabel: 'CPPS',
    unit: 'dB',
    decimals: 1,
    directionality: 'lower_altered',
    minScaleFloor: 0.6,
    allowNegative: true,
    requirePositive: false
  }),
  f0: Object.freeze({
    key: 'f0',
    label: 'F0 (Frecuencia fundamental)',
    shortLabel: 'F0',
    unit: 'Hz',
    decimals: 1,
    directionality: 'bilateral',
    minScaleFloor: 8.0,
    allowNegative: false,
    requirePositive: true
  }),
  f1: Object.freeze({
    key: 'f1',
    label: 'F1 (Primer formante)',
    shortLabel: 'F1',
    unit: 'Hz',
    decimals: 0,
    directionality: 'bilateral',
    minScaleFloor: 25.0,
    allowNegative: false,
    requirePositive: true
  }),
  f2: Object.freeze({
    key: 'f2',
    label: 'F2 (Segundo formante)',
    shortLabel: 'F2',
    unit: 'Hz',
    decimals: 0,
    directionality: 'bilateral',
    minScaleFloor: 60.0,
    allowNegative: false,
    requirePositive: true
  })
});

const MIN_REFERENCE_N = 5;
const CORE_MAX_SCORE = 10.0;
const REFERENCE_BOUNDARY_MAX_SCORE = 20.0;
const HEALTHY_Z_BOUNDARY = 1.65;
const SEVERE_DECAY_SCALE = 2.2;

const DEFAULT_DISCLAIMER =
  'Comparación acústica descriptiva frente a una referencia sana compatible. ' +
  'Cada barra expresa una distancia estadística independiente (0–100) en su propia unidad y escala robusta; ' +
  'no constituye diagnóstico clínico ni reemplaza la evaluación profesional.';

const DEFAULT_COMPARISON_LABELS = Object.freeze({
  INTER_SUBJECT_HEALTHY_REFERENCE: 'Comparación inter-sujeto frente a referencia sana compatible',
  INTRA_SUBJECT_BASAL_POST: 'Comparación intra-sujeto (Basal vs. Post-Tarea)',
  UNMATCHED_REFERENCE: 'Sin referencia sana compatible disponible'
});

const QUALITY_FLAG_WARNINGS = Object.freeze({
  CLIPPING: 'Se detectó saturación (clipping) en la señal analizada; las métricas de perturbación y amplitud pueden verse sesgadas.',
  LOW_SNR: 'Relación señal/ruido reducida; HNR, CPPS y perturbación pueden presentar mayor incertidumbre.',
  TOO_QUIET: 'Nivel RMS bajo en el segmento analizado.',
  SHORT_VOICED: 'Duración sonora breve en el segmento estacionario analizado.',
  BROWSER_DSP_ON: 'Procesamiento automático de audio del navegador/SO parcialmente activo.',
  LOSSY_COMPRESSION_PRESENT: 'Compresión con pérdida presente en el archivo; puede atenuar armónicos altos y sesgar HNR/CPPS/Shimmer.',
  LOSSY_FORMAT_DETECTED: 'Formato de audio con pérdida detectado; interpretar métricas espectrales y de ruido con cautela.',
  NON_STATIONARY_SEGMENT: 'Variabilidad no estacionaria detectada en el segmento analizado.',
  EXCESSIVE_APERIODICITY: 'Proporción elevada de ciclos irregulares rechazados.'
});

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function firstFinite(...values) {
  for (const v of values) {
    if (isFiniteNum(v)) return v;
  }
  return null;
}

function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function roundTo(v, decimals) {
  if (!isFiniteNum(v)) return null;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(v * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function addUniqueString(list, msg) {
  if (typeof msg !== 'string') return;
  const clean = msg.trim();
  if (clean.length > 0 && !list.includes(clean)) {
    list.push(clean);
  }
}

/**
 * Clasifica un puntaje normalizado de desviación (0–100) en una de las 5 categorías calibradas.
 *
 * @param {number|null|undefined} score
 * @returns {object|null}
 */
export function classifyDeviationScore(score) {
  if (!isFiniteNum(score)) return null;
  const s = clamp(score, 0, 100);
  if (s <= DEVIATION_CATEGORIES.IN_RANGE.max) return DEVIATION_CATEGORIES.IN_RANGE;
  if (s <= DEVIATION_CATEGORIES.MILD.max) return DEVIATION_CATEGORIES.MILD;
  if (s <= DEVIATION_CATEGORIES.MODERATE.max) return DEVIATION_CATEGORIES.MODERATE;
  if (s <= DEVIATION_CATEGORIES.MARKED.max) return DEVIATION_CATEGORIES.MARKED;
  return DEVIATION_CATEGORIES.SEVERE;
}

/**
 * Mapea un exceso robusto `zExcess > 0` por fuera de la frontera sana hacia `21..100`
 * de forma suave, continua por tramos y estrictamente monotónica:
 *   - 0 < zExcess <= 1.0  -> 21..40  (DESVIACIÓN LEVE)
 *   - 1.0 < zExcess <= 2.2 -> 41..60 (DESVIACIÓN MODERADA)
 *   - 2.2 < zExcess <= 3.8 -> 61..80 (DESVIACIÓN MARCADA)
 *   - zExcess > 3.8        -> 81..100 (DESVIACIÓN SEVERA, acotado a 100)
 *
 * @param {number} zExcess
 * @returns {number}
 */
function mapExcessZToScore(zExcess) {
  if (!isFiniteNum(zExcess) || zExcess <= 0) {
    return REFERENCE_BOUNDARY_MAX_SCORE;
  }

  let raw;
  if (zExcess <= 1.0) {
    const t = zExcess / 1.0;
    raw = 21.0 + 19.0 * t;
  } else if (zExcess <= 2.2) {
    const t = (zExcess - 1.0) / 1.2;
    raw = 41.0 + 19.0 * t;
  } else if (zExcess <= 3.8) {
    const t = (zExcess - 2.2) / 1.6;
    raw = 61.0 + 19.0 * t;
  } else {
    const excessOverSevere = zExcess - 3.8;
    raw = 81.0 + 19.0 * (1.0 - Math.exp(-excessOverSevere / SEVERE_DECAY_SCALE));
  }

  return roundTo(clamp(raw, 21.0, 100.0), 1);
}

/**
 * Normaliza la desviación de un parámetro acústico individual frente a su distribución
 * empírica de referencia sana (0–100), respetando direccionalidad y escala robusta.
 *
 * @param {{
 *   key: 'jitter'|'shimmer'|'hnr'|'cpp'|'f0'|'f1'|'f2',
 *   value: number|null|undefined,
 *   paramRef: object|null|undefined
 * }} input
 * @returns {object}
 */
export function normalizeParameterDeviation({ key, value, paramRef } = {}) {
  const meta = PARAMETER_METADATA[key] || {
    key: String(key || 'unknown'),
    label: String(key || 'Parámetro'),
    shortLabel: String(key || 'Parámetro'),
    unit: '',
    decimals: 2,
    directionality: 'bilateral',
    minScaleFloor: 1e-3,
    allowNegative: true,
    requirePositive: false
  };

  const baseResult = {
    key: meta.key,
    label: meta.label,
    shortLabel: meta.shortLabel,
    unit: meta.unit,
    decimals: meta.decimals,
    directionality: meta.directionality
  };

  // 1. Validación estricta del valor medido (nunca fabricar puntajes)
  const measuredInvalid =
    !isFiniteNum(value) ||
    (meta.requirePositive && value <= 0) ||
    (!meta.allowNegative && value < 0);

  if (measuredInvalid) {
    return {
      ...baseResult,
      status: 'NO_VALIDO',
      value: null,
      score: null,
      categoryKey: null,
      categoryLabel: 'NO VÁLIDO',
      direction: null,
      deltaFromMedian: null,
      zRobust: null,
      zExcess: null,
      sigmaRobust: null,
      reference: null,
      reason: 'Medición no válida o fuera de compuertas de calidad DSP para este parámetro.'
    };
  }

  // 2. Validación estricta de disponibilidad de referencia sana (n >= 5)
  const refN = isFiniteNum(paramRef?.n) ? Math.floor(paramRef.n) : 0;
  const refMedian = firstFinite(paramRef?.median, paramRef?.p50, paramRef?.mean);
  const refAvailable =
    Boolean(paramRef) &&
    paramRef.available === true &&
    refN >= MIN_REFERENCE_N &&
    isFiniteNum(refMedian);

  if (!refAvailable) {
    return {
      ...baseResult,
      status: 'NO_DISPONIBLE',
      value,
      score: null,
      categoryKey: null,
      categoryLabel: 'NO DISPONIBLE',
      direction: null,
      deltaFromMedian: null,
      zRobust: null,
      zExcess: null,
      sigmaRobust: null,
      reference: null,
      reason:
        refN > 0 && refN < MIN_REFERENCE_N
          ? `Referencia sana insuficiente (n = ${refN} < ${MIN_REFERENCE_N}).`
          : 'Sin distribución de referencia sana compatible disponible para este parámetro.'
    };
  }

  // 3. Escala robusta calibrada: max(MAD*1.4826, IQR/1.349, SD*0.5, minFloorForUnit)
  const rawIqr = firstFinite(
    paramRef.iqr,
    isFiniteNum(paramRef.p75) && isFiniteNum(paramRef.p25) ? paramRef.p75 - paramRef.p25 : null
  );
  const madScale = isFiniteNum(paramRef.mad) && paramRef.mad > 0 ? paramRef.mad * 1.4826 : 0;
  const iqrScale = isFiniteNum(rawIqr) && rawIqr > 0 ? rawIqr / 1.349 : 0;
  const sdScale = isFiniteNum(paramRef.sd) && paramRef.sd > 0 ? paramRef.sd * 0.5 : 0;
  const sigmaRob = Math.max(madScale, iqrScale, sdScale, meta.minScaleFloor);

  // 4. Percentiles empíricos reales con respaldo robusto únicamente si falta algún percentil auxiliar
  const p50 = firstFinite(paramRef.p50, refMedian);
  const p25 = firstFinite(paramRef.p25, p50 - 0.6745 * sigmaRob);
  const p75 = firstFinite(paramRef.p75, p50 + 0.6745 * sigmaRob);
  const p10 = firstFinite(paramRef.p10, p50 - 1.2816 * sigmaRob);
  const p90 = firstFinite(paramRef.p90, p50 + 1.2816 * sigmaRob);
  const p5 = firstFinite(paramRef.p5, p50 - 1.6449 * sigmaRob);
  const p95 = firstFinite(paramRef.p95, p50 + 1.6449 * sigmaRob);

  const hasExplicitInterval =
    isFiniteNum(paramRef.referenceInterval?.low) &&
    isFiniteNum(paramRef.referenceInterval?.high);
  const fallbackLow = meta.directionality === 'lower_altered' ? p10 : meta.directionality === 'bilateral' ? p10 : p5;
  const fallbackHigh = meta.directionality === 'higher_altered' ? p90 : meta.directionality === 'bilateral' ? p90 : p95;

  const rawRefLow = firstFinite(
    paramRef.referenceInterval?.low,
    paramRef.refLow,
    Array.isArray(paramRef.interval) ? paramRef.interval[0] : null,
    fallbackLow
  );
  const rawRefHigh = firstFinite(
    paramRef.referenceInterval?.high,
    paramRef.refHigh,
    Array.isArray(paramRef.interval) ? paramRef.interval[1] : null,
    fallbackHigh
  );

  const refLow = Math.min(rawRefLow, p50);
  const refHigh = Math.max(rawRefHigh, p50);

  // Frontera sana efectiva alineada 1:1 con el intervalo de referencia expuesto en UI
  const boundaryLow = hasExplicitInterval ? refLow : Math.min(refLow, p50 - 1.2816 * sigmaRob);
  const boundaryHigh = hasExplicitInterval ? refHigh : Math.max(refHigh, p50 + 1.2816 * sigmaRob);

  let coreLow = Math.min(p25, p50);
  if (coreLow <= boundaryLow || coreLow >= p50) {
    coreLow = p50 - 0.5 * (p50 - boundaryLow);
  }
  let coreHigh = Math.max(p75, p50);
  if (coreHigh >= boundaryHigh || coreHigh <= p50) {
    coreHigh = p50 + 0.5 * (boundaryHigh - p50);
  }

  const deltaFromMedian = value - p50;
  const zSigned = deltaFromMedian / sigmaRob;

  let score = 0;
  let zExcess = 0;
  let direction = 'within_reference';

  if (meta.directionality === 'higher_altered') {
    // Unilateral superior (jitter, shimmer): <= mediana es lado favorable (desviación 0)
    if (value <= p50) {
      score = 0;
      zExcess = 0;
      direction = 'within_reference';
    } else if (value <= coreHigh) {
      const span = Math.max(coreHigh - p50, 1e-9);
      score = roundTo(clamp(CORE_MAX_SCORE * ((value - p50) / span), 0, CORE_MAX_SCORE), 1);
      zExcess = 0;
      direction = 'within_reference';
    } else if (value <= boundaryHigh) {
      const span = Math.max(boundaryHigh - coreHigh, 1e-9);
      score = roundTo(
        clamp(
          CORE_MAX_SCORE + (REFERENCE_BOUNDARY_MAX_SCORE - CORE_MAX_SCORE) * ((value - coreHigh) / span),
          CORE_MAX_SCORE,
          REFERENCE_BOUNDARY_MAX_SCORE
        ),
        1
      );
      zExcess = 0;
      direction = 'within_reference';
    } else {
      zExcess = (value - boundaryHigh) / sigmaRob;
      score = mapExcessZToScore(zExcess);
      direction = 'above_reference';
    }
  } else if (meta.directionality === 'lower_altered') {
    // Unilateral inferior (hnr, cpp): >= mediana es lado favorable (desviación 0)
    if (value >= p50) {
      score = 0;
      zExcess = 0;
      direction = 'within_reference';
    } else if (value >= coreLow) {
      const span = Math.max(p50 - coreLow, 1e-9);
      score = roundTo(clamp(CORE_MAX_SCORE * ((p50 - value) / span), 0, CORE_MAX_SCORE), 1);
      zExcess = 0;
      direction = 'within_reference';
    } else if (value >= boundaryLow) {
      const span = Math.max(coreLow - boundaryLow, 1e-9);
      score = roundTo(
        clamp(
          CORE_MAX_SCORE + (REFERENCE_BOUNDARY_MAX_SCORE - CORE_MAX_SCORE) * ((coreLow - value) / span),
          CORE_MAX_SCORE,
          REFERENCE_BOUNDARY_MAX_SCORE
        ),
        1
      );
      zExcess = 0;
      direction = 'within_reference';
    } else {
      zExcess = (boundaryLow - value) / sigmaRob;
      score = mapExcessZToScore(zExcess);
      direction = 'below_reference';
    }
  } else {
    // Bilateral (f0, f1, f2): simétrico en distancia fuera del intervalo sano compatible
    if (value === p50) {
      score = 0;
      zExcess = 0;
      direction = 'within_reference';
    } else if (value > p50) {
      if (value <= coreHigh) {
        const span = Math.max(coreHigh - p50, 1e-9);
        score = roundTo(clamp(CORE_MAX_SCORE * ((value - p50) / span), 0, CORE_MAX_SCORE), 1);
        zExcess = 0;
        direction = 'within_reference';
      } else if (value <= boundaryHigh) {
        const span = Math.max(boundaryHigh - coreHigh, 1e-9);
        score = roundTo(
          clamp(
            CORE_MAX_SCORE + (REFERENCE_BOUNDARY_MAX_SCORE - CORE_MAX_SCORE) * ((value - coreHigh) / span),
            CORE_MAX_SCORE,
            REFERENCE_BOUNDARY_MAX_SCORE
          ),
          1
        );
        zExcess = 0;
        direction = 'within_reference';
      } else {
        zExcess = (value - boundaryHigh) / sigmaRob;
        score = mapExcessZToScore(zExcess);
        direction = 'above_reference';
      }
    } else {
      if (value >= coreLow) {
        const span = Math.max(p50 - coreLow, 1e-9);
        score = roundTo(clamp(CORE_MAX_SCORE * ((p50 - value) / span), 0, CORE_MAX_SCORE), 1);
        zExcess = 0;
        direction = 'within_reference';
      } else if (value >= boundaryLow) {
        const span = Math.max(coreLow - boundaryLow, 1e-9);
        score = roundTo(
          clamp(
            CORE_MAX_SCORE + (REFERENCE_BOUNDARY_MAX_SCORE - CORE_MAX_SCORE) * ((coreLow - value) / span),
            CORE_MAX_SCORE,
            REFERENCE_BOUNDARY_MAX_SCORE
          ),
          1
        );
        zExcess = 0;
        direction = 'within_reference';
      } else {
        zExcess = (boundaryLow - value) / sigmaRob;
        score = mapExcessZToScore(zExcess);
        direction = 'below_reference';
      }
    }
  }

  const category = classifyDeviationScore(score);

  return {
    ...baseResult,
    status: 'EVALUADO',
    value,
    measured: value,
    score,
    categoryKey: category.key,
    categoryLabel: category.label,
    direction,
    deltaFromMedian: roundTo(deltaFromMedian, Math.max(meta.decimals, 2)),
    zRobust: roundTo(zSigned, 3),
    zExcess: roundTo(zExcess, 3),
    sigmaRobust: roundTo(sigmaRob, Math.max(meta.decimals, 3)),
    referenceMedian: p50,
    referenceInterval: { low: refLow, high: refHigh },
    referenceN: refN,
    reference: {
      n: refN,
      median: p50,
      mean: firstFinite(paramRef.mean),
      sd: firstFinite(paramRef.sd),
      mad: firstFinite(paramRef.mad),
      iqr: rawIqr,
      p5,
      p10,
      p25,
      p50,
      p75,
      p90,
      p95,
      interval: {
        low: refLow,
        high: refHigh
      },
      effectiveBoundary: {
        low: roundTo(boundaryLow, Math.max(meta.decimals, 3)),
        high: roundTo(boundaryHigh, Math.max(meta.decimals, 3))
      }
    },
    reason: null
  };
}

function extractMeasuredValues(snapshot) {
  const pert = snapshot?.perturbation || {};
  const f0 = snapshot?.f0 || {};
  const formants = snapshot?.formants || {};

  return {
    jitter: firstFinite(pert.jitterLocalPct),
    shimmer: firstFinite(pert.shimmerLocalPct),
    hnr: firstFinite(pert.hnrDb),
    cpp: firstFinite(pert.cppsDb),
    f0: firstFinite(f0.medianHz, f0.meanHz),
    f1: firstFinite(formants.f1Hz, formants.f1),
    f2: firstFinite(formants.f2Hz, formants.f2)
  };
}

function extractReferenceParamMap(referenceMatch) {
  if (!referenceMatch || typeof referenceMatch !== 'object') return null;
  if (referenceMatch.matched === false || referenceMatch.referenceMatched === false) {
    return null;
  }

  const candidates = [
    referenceMatch.parameters,
    referenceMatch.profile?.parameters,
    referenceMatch.referenceProfile?.parameters,
    referenceMatch.metrics,
    referenceMatch.profile?.metrics,
    referenceMatch.stats
  ];

  for (const map of candidates) {
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      return map;
    }
  }
  return null;
}

function resolveParamRef(paramMap, key) {
  if (!paramMap) return null;
  if (paramMap[key] && typeof paramMap[key] === 'object') return paramMap[key];
  if (key === 'cpp' && paramMap.cpps && typeof paramMap.cpps === 'object') return paramMap.cpps;
  return null;
}

function summarizeReferenceProfile(referenceMatch) {
  if (!referenceMatch || typeof referenceMatch !== 'object') return null;
  const raw =
    referenceMatch.referenceProfile ||
    referenceMatch.profile ||
    (referenceMatch.matched === true || referenceMatch.referenceMatched === true ? referenceMatch : null);
  if (!raw || typeof raw !== 'object') return null;

  const resolvedId = raw.profileId ?? raw.id ?? referenceMatch.profileId ?? null;
  const resolvedFs = firstFinite(raw.sampleRateHz, raw.sampleRate, referenceMatch.sampleRateHz, referenceMatch.sampleRate);
  const resolvedN = firstFinite(raw.validRecordingsCount, raw.n, raw.sampleCount, raw.recordingsCount, referenceMatch.n);
  const resolvedCorpus = raw.corpus ?? raw.source ?? raw.dataset ?? referenceMatch.corpus ?? referenceMatch.source ?? null;
  return {
    id: resolvedId,
    profileId: resolvedId,
    label: raw.label ?? raw.name ?? referenceMatch.profileLabel ?? null,
    vowel: raw.vowel ?? referenceMatch.vowel ?? null,
    corpus: resolvedCorpus,
    protocol: raw.protocol ?? referenceMatch.protocol ?? null,
    demographics: raw.demographics ?? referenceMatch.demographics ?? null,
    sex: raw.sex ?? raw.gender ?? referenceMatch.sex ?? null,
    f0Band: raw.f0Band ?? raw.pitchBand ?? referenceMatch.f0Band ?? null,
    sampleRate: resolvedFs,
    sampleRateHz: resolvedFs,
    n: resolvedN,
    validRecordingsCount: resolvedN,
    source: resolvedCorpus,
    matchedCriteria: Array.isArray(referenceMatch.matchedCriteria)
      ? [...referenceMatch.matchedCriteria]
      : Array.isArray(raw.matchedCriteria)
        ? [...raw.matchedCriteria]
        : []
  };
}

function computeVowelChartDistance(measured, f1Eval, f2Eval) {
  const anchorF1Hz = firstFinite(f1Eval?.reference?.median);
  const anchorF2Hz = firstFinite(f2Eval?.reference?.median);

  const hasF1 = isFiniteNum(measured.f1) && measured.f1 > 0 && isFiniteNum(anchorF1Hz) && anchorF1Hz > 0;
  const hasF2 = isFiniteNum(measured.f2) && measured.f2 > 0 && isFiniteNum(anchorF2Hz) && anchorF2Hz > 0;

  if (!hasF1 || !hasF2) {
    return {
      available: false,
      euclideanNorm: null,
      f1DeltaHz: hasF1 ? roundTo(measured.f1 - anchorF1Hz, 1) : null,
      f2DeltaHz: hasF2 ? roundTo(measured.f2 - anchorF2Hz, 1) : null,
      anchorF1Hz: isFiniteNum(anchorF1Hz) ? roundTo(anchorF1Hz, 1) : null,
      anchorF2Hz: isFiniteNum(anchorF2Hz) ? roundTo(anchorF2Hz, 1) : null
    };
  }

  const f1DeltaHz = measured.f1 - anchorF1Hz;
  const f2DeltaHz = measured.f2 - anchorF2Hz;
  const scaleF1 = isFiniteNum(f1Eval?.sigmaRobust) && f1Eval.sigmaRobust > 0 ? f1Eval.sigmaRobust : 100.0;
  const scaleF2 = isFiniteNum(f2Eval?.sigmaRobust) && f2Eval.sigmaRobust > 0 ? f2Eval.sigmaRobust : 300.0;
  const euclideanNorm = Math.hypot(f1DeltaHz / scaleF1, f2DeltaHz / scaleF2);
  const euclideanHz = Math.hypot(f1DeltaHz, f2DeltaHz);

  return {
    available: true,
    euclideanNorm: roundTo(euclideanNorm, 3),
    normalizedDistance: roundTo(euclideanNorm, 3),
    euclideanHz: roundTo(euclideanHz, 1),
    f1DeltaHz: roundTo(f1DeltaHz, 1),
    f2DeltaHz: roundTo(f2DeltaHz, 1),
    anchorF1Hz: roundTo(anchorF1Hz, 1),
    anchorF2Hz: roundTo(anchorF2Hz, 1)
  };
}

/**
 * Evalúa la desviación acústica independiente de los 7 parámetros
 * (`jitter`, `shimmer`, `hnr`, `cpp`, `f0`, `f1`, `f2`) para un `VoiceSnapshot`
 * frente a un `referenceMatch` sano compatible.
 *
 * @param {object|null|undefined} snapshot
 * @param {object|null|undefined} referenceMatch
 * @param {object} [options={}]
 * @returns {object} deviationReport
 */
export function evaluateAcousticDeviation(snapshot, referenceMatch, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const measured = extractMeasuredValues(snapshot);
  const paramMap = extractReferenceParamMap(referenceMatch);

  const parameters = [];
  const parametersByKey = {};

  let evaluatedCount = 0;
  let invalidCount = 0;
  let unavailableCount = 0;

  for (const key of DEVIATION_PARAMETERS) {
    const paramRef = resolveParamRef(paramMap, key);
    const evaluated = normalizeParameterDeviation({
      key,
      value: measured[key],
      paramRef
    });
    parameters.push(evaluated);
    parametersByKey[key] = evaluated;

    if (evaluated.status === 'EVALUADO') evaluatedCount++;
    else if (evaluated.status === 'NO_VALIDO') invalidCount++;
    else unavailableCount++;
  }

  const explicitMatch =
    typeof referenceMatch?.referenceMatched === 'boolean'
      ? referenceMatch.referenceMatched
      : typeof referenceMatch?.matched === 'boolean'
        ? referenceMatch.matched
        : null;
  const referenceMatched =
    explicitMatch !== null ? explicitMatch : Boolean(paramMap && evaluatedCount > 0);

  const comparisonType =
    opts.comparisonType ??
    referenceMatch?.comparisonType ??
    (referenceMatched ? 'INTER_SUBJECT_HEALTHY_REFERENCE' : 'UNMATCHED_REFERENCE');

  const comparisonTypeLabel =
    opts.comparisonTypeLabel ??
    referenceMatch?.comparisonTypeLabel ??
    DEFAULT_COMPARISON_LABELS[comparisonType] ??
    DEFAULT_COMPARISON_LABELS.INTER_SUBJECT_HEALTHY_REFERENCE;

  const rawVowel =
    opts.vowel ??
    referenceMatch?.vowel ??
    referenceMatch?.profile?.vowel ??
    referenceMatch?.referenceProfile?.vowel ??
    snapshot?.formants?.estimatedVowel ??
    null;
  const vowel = typeof rawVowel === 'string' && rawVowel.trim().length > 0 ? rawVowel.trim() : null;

  const vowelSource =
    opts.vowelSource ??
    referenceMatch?.vowelSource ??
    (opts.vowel
      ? 'explicit'
      : referenceMatch?.vowel
        ? 'reference_match'
        : snapshot?.formants?.estimatedVowel
          ? 'estimated_formants'
          : 'unknown');

  const referenceProfile = referenceMatched ? summarizeReferenceProfile(referenceMatch) : null;

  // Advertencias de compatibilidad (sin duplicados y sin fabricar alertas inexistentes)
  const compatibilityWarnings = [];
  const sourceWarningLists = [
    referenceMatch?.compatibilityWarnings,
    referenceMatch?.warnings,
    opts.compatibilityWarnings
  ];
  for (const list of sourceWarningLists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string') {
        addUniqueString(compatibilityWarnings, item);
      } else if (item && typeof item === 'object' && typeof item.message === 'string') {
        addUniqueString(compatibilityWarnings, item.message);
      }
    }
  }

  const snapFlags = Array.isArray(snapshot?.quality?.flags) ? snapshot.quality.flags : [];
  for (const flag of snapFlags) {
    if (QUALITY_FLAG_WARNINGS[flag]) {
      addUniqueString(compatibilityWarnings, QUALITY_FLAG_WARNINGS[flag]);
    }
  }

  const snapFs = firstFinite(snapshot?.sampleRate, snapshot?.quality?.sampleRate);
  const refFs = firstFinite(referenceProfile?.sampleRate);
  if (isFiniteNum(snapFs) && isFiniteNum(refFs) && Math.abs(snapFs - refFs) > 100) {
    addUniqueString(
      compatibilityWarnings,
      `Diferencia de frecuencia de muestreo entre la grabación (${Math.round(snapFs)} Hz) y la referencia (${Math.round(refFs)} Hz).`
    );
  }

  // Limitaciones metodológicas explícitas
  const limitations = [];
  const sourceLimitationLists = [referenceMatch?.limitations, opts.limitations];
  for (const list of sourceLimitationLists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      addUniqueString(limitations, item);
    }
  }

  if (!referenceMatched) {
    addUniqueString(
      limitations,
      'No se encontró un perfil de referencia sana compatible con tamaño muestral suficiente (n >= 5); no se emitieron puntajes sintéticos.'
    );
  } else if (comparisonType === 'INTER_SUBJECT_HEALTHY_REFERENCE') {
    addUniqueString(
      limitations,
      'Comparación inter-sujeto frente a grupo de referencia sano compatible: refleja distancia estadística transversal y no cambio longitudinal intra-sujeto.'
    );
  }

  if (invalidCount > 0) {
    addUniqueString(
      limitations,
      `${invalidCount} parámetro(s) marcado(s) como NO VÁLIDO por ausencia de medición fiable; no se imputaron valores.`
    );
  }
  if (unavailableCount > 0 && referenceMatched) {
    addUniqueString(
      limitations,
      `${unavailableCount} parámetro(s) marcado(s) como NO DISPONIBLE por falta de referencia empírica suficiente (n >= 5).`
    );
  }
  addUniqueString(
    limitations,
    'Cada parámetro se normaliza de forma independiente en su propia unidad; no se agrega un puntaje compuesto global.'
  );

  // Metadato secundario complementario de carta vocálica (no sustituye barras F1 y F2 individuales)
  const vowelChartDistance = computeVowelChartDistance(
    measured,
    parametersByKey.f1,
    parametersByKey.f2
  );

  const computedAt =
    typeof opts.computedAt === 'string' && opts.computedAt.trim().length > 0
      ? opts.computedAt
      : new Date().toISOString();

  const disclaimer =
    typeof opts.disclaimer === 'string' && opts.disclaimer.trim().length > 0
      ? opts.disclaimer
      : DEFAULT_DISCLAIMER;

  return {
    comparisonType,
    comparisonTypeLabel,
    vowel,
    vowelSource,
    referenceMatched,
    referenceProfile,
    compatibilityWarnings,
    limitations,
    vowelChartDistance,
    parameters,
    parametersByKey,
    evaluatedCount,
    invalidCount,
    unavailableCount,
    computedAt,
    disclaimer
  };
}

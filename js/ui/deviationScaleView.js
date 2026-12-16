/**
 * Vista UI dedicada para el panel "ESCALA DE DESVIACIÓN ACÚSTICA POR PARÁMETRO"
 * (7 barras independientes: Jitter, Shimmer, HNR, CPP, F0, F1, F2) ubicada junto a
 * la forma de onda temporal en la zona inferior derecha de la ventana principal.
 *
 * Reglas estrictas:
 * - Construcción y actualización 100 % vía DOM API segura (document.createElement,
 *   textContent, classList, setAttribute, replaceChildren). Sin inyección HTML.
 * - Comportamiento 100 % determinista (sin generadores aleatorios).
 * - Jamás colapsa los 7 parámetros en una sola barra global.
 * - Jamás dibuja barras falsas para parámetros NO DISPONIBLE o NO VÁLIDO:
 *   muestra pista vacía atenuada, puntaje '--' y etiqueta explícita.
 *
 * Agente 4 — Interfaz Principal (Escala de Desviación Acústica por Parámetro).
 */

export const DEVIATION_PARAMETERS = Object.freeze([
  Object.freeze({
    key: 'jitter',
    label: 'Jitter',
    fullName: 'Jitter local',
    unit: '%',
    decimals: 2,
    aliases: Object.freeze(['jitter', 'jitterLocalPct', 'jitter_local_pct', 'Jitter'])
  }),
  Object.freeze({
    key: 'shimmer',
    label: 'Shimmer',
    fullName: 'Shimmer local',
    unit: '%',
    decimals: 2,
    aliases: Object.freeze(['shimmer', 'shimmerLocalPct', 'shimmer_local_pct', 'Shimmer'])
  }),
  Object.freeze({
    key: 'hnr',
    label: 'HNR',
    fullName: 'Relación Armónico-Ruido (HNR)',
    unit: 'dB',
    decimals: 1,
    aliases: Object.freeze(['hnr', 'hnrDb', 'hnr_db', 'HNR'])
  }),
  Object.freeze({
    key: 'cpp',
    label: 'CPPS',
    fullName: 'Prominencia del Pico Cepstral (CPP/CPPS)',
    unit: 'dB',
    decimals: 1,
    aliases: Object.freeze(['cpp', 'cpps', 'cppsDb', 'cppDb', 'cpps_db', 'cpp_db', 'CPP', 'CPPS'])
  }),
  Object.freeze({
    key: 'f0',
    label: 'F0',
    fullName: 'Frecuencia Fundamental (F0)',
    unit: 'Hz',
    decimals: 1,
    aliases: Object.freeze(['f0', 'f0Hz', 'f0MedianHz', 'f0MeanHz', 'f0_hz', 'F0'])
  }),
  Object.freeze({
    key: 'f1',
    label: 'F1',
    fullName: 'Primer Formante (F1)',
    unit: 'Hz',
    decimals: 0,
    aliases: Object.freeze(['f1', 'f1Hz', 'f1_hz', 'F1'])
  }),
  Object.freeze({
    key: 'f2',
    label: 'F2',
    fullName: 'Segundo Formante (F2)',
    unit: 'Hz',
    decimals: 0,
    aliases: Object.freeze(['f2', 'f2Hz', 'f2_hz', 'F2'])
  })
]);

const CATEGORY_META = Object.freeze({
  IN_RANGE: Object.freeze({
    code: 'IN_RANGE',
    label: 'DENTRO DE REFERENCIA',
    className: 'dev-cat--in-range',
    plottable: true
  }),
  MILD: Object.freeze({
    code: 'MILD',
    label: 'DESVIACIÓN LEVE',
    className: 'dev-cat--mild',
    plottable: true
  }),
  MODERATE: Object.freeze({
    code: 'MODERATE',
    label: 'DESVIACIÓN MODERADA',
    className: 'dev-cat--moderate',
    plottable: true
  }),
  MARKED: Object.freeze({
    code: 'MARKED',
    label: 'DESVIACIÓN MARCADA',
    className: 'dev-cat--marked',
    plottable: true
  }),
  SEVERE: Object.freeze({
    code: 'SEVERE',
    label: 'DESVIACIÓN SEVERA',
    className: 'dev-cat--severe',
    plottable: true
  }),
  UNAVAILABLE: Object.freeze({
    code: 'UNAVAILABLE',
    label: 'NO DISPONIBLE',
    className: 'dev-cat--unavailable',
    plottable: false
  }),
  INVALID: Object.freeze({
    code: 'INVALID',
    label: 'NO VÁLIDO',
    className: 'dev-cat--invalid',
    plottable: false
  }),
  STANDBY: Object.freeze({
    code: 'STANDBY',
    label: 'EN ESPERA',
    className: 'dev-cat--standby',
    plottable: false
  })
});

const ALL_CATEGORY_CLASSES = Object.freeze(
  Object.values(CATEGORY_META).map((c) => c.className)
);

const ALL_BADGE_CLASSES = Object.freeze([
  'dev-badge--standby',
  'dev-badge--ref',
  'dev-badge--intra',
  'dev-badge--hybrid'
]);

const DEFAULT_DISCLAIMER =
  'Escala acústica exploratoria no diagnóstica. Las barras reflejan desviación independiente por parámetro respecto a la referencia indicada y no sustituyen una evaluación médica ni fonoaudiológica.';

const STANDBY_NOTE_TEXT =
  'Escala acústica exploratoria no diagnóstica · Ejecute ANALIZAR para evaluar los 7 parámetros.';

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

function normalizeToken(raw) {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

function formatNumber(val, decimals) {
  if (!isFiniteNum(val)) return '--';
  const d = Number.isInteger(decimals) && decimals >= 0 ? decimals : 1;
  return val.toFixed(d);
}

function formatValueWithUnit(val, decimals, unit) {
  if (!isFiniteNum(val)) return '--';
  const numStr = formatNumber(val, decimals);
  return unit ? `${numStr} ${unit}` : numStr;
}

function formatVowelTag(rawVowel) {
  if (rawVowel === null || rawVowel === undefined) return null;
  const s = String(rawVowel).trim();
  if (!s) return null;
  const norm = normalizeToken(s);
  if (norm === 'UNKNOWN' || norm === 'NONE' || norm === 'NA' || norm === 'ALL' || norm === 'GENERAL') {
    return null;
  }
  if (s.startsWith('/') && s.endsWith('/')) return s;
  if (s.length <= 3) return `/${s.toLowerCase()}/`;
  return s;
}

function resolveCategoryCode(entry, score) {
  if (!entry || typeof entry !== 'object') {
    return 'UNAVAILABLE';
  }

  const statusTok = normalizeToken(entry.status ?? entry.state ?? '');
  if (entry.available === false || statusTok === 'UNAVAILABLE' || statusTok === 'NO_DISPONIBLE' || statusTok === 'MISSING' || statusTok === 'NOT_AVAILABLE' || statusTok === 'NA') {
    return 'UNAVAILABLE';
  }
  if (entry.valid === false || statusTok === 'INVALID' || statusTok === 'NO_VALIDO' || statusTok === 'INVALIDO' || statusTok === 'UNRELIABLE') {
    return 'INVALID';
  }

  const rawCat = entry.category ?? entry.categoryCode ?? entry.band ?? entry.level ?? entry.severity ?? entry.categoryLabel;
  const catTok = normalizeToken(rawCat);

  if (catTok) {
    if (
      catTok === 'IN_RANGE' ||
      catTok === 'DENTRO_DE_REFERENCIA' ||
      catTok === 'WITHIN_REFERENCE' ||
      catTok === 'NORMAL' ||
      catTok === 'OPTIMAL' ||
      catTok === 'OK'
    ) {
      return isFiniteNum(score) ? 'IN_RANGE' : 'UNAVAILABLE';
    }
    if (catTok === 'MILD' || catTok === 'DESVIACION_LEVE' || catTok === 'LEVE' || catTok === 'SLIGHT') {
      return isFiniteNum(score) ? 'MILD' : 'UNAVAILABLE';
    }
    if (catTok === 'MODERATE' || catTok === 'DESVIACION_MODERADA' || catTok === 'MODERADA') {
      return isFiniteNum(score) ? 'MODERATE' : 'UNAVAILABLE';
    }
    if (catTok === 'MARKED' || catTok === 'DESVIACION_MARCADA' || catTok === 'MARCADA' || catTok === 'HIGH') {
      return isFiniteNum(score) ? 'MARKED' : 'UNAVAILABLE';
    }
    if (catTok === 'SEVERE' || catTok === 'DESVIACION_SEVERA' || catTok === 'SEVERA' || catTok === 'EXTREME') {
      return isFiniteNum(score) ? 'SEVERE' : 'UNAVAILABLE';
    }
    if (catTok === 'UNAVAILABLE' || catTok === 'NO_DISPONIBLE' || catTok === 'MISSING' || catTok === 'NA' || catTok === 'N/A') {
      return 'UNAVAILABLE';
    }
    if (catTok === 'INVALID' || catTok === 'NO_VALIDO' || catTok === 'INVALIDO' || catTok === 'UNRELIABLE') {
      return 'INVALID';
    }
  }

  if (!isFiniteNum(score)) {
    return entry.reasonCode || entry.reason ? 'INVALID' : 'UNAVAILABLE';
  }

  if (score <= 20) return 'IN_RANGE';
  if (score <= 40) return 'MILD';
  if (score <= 60) return 'MODERATE';
  if (score <= 80) return 'MARKED';
  return 'SEVERE';
}

function extractParameterEntry(report, spec) {
  if (!report || typeof report !== 'object') return null;

  const collections = [
    report.parameters,
    report.items,
    report.bars,
    report.scales,
    report.metrics
  ];

  for (const col of collections) {
    if (!col) continue;
    if (Array.isArray(col)) {
      for (const item of col) {
        if (!item || typeof item !== 'object') continue;
        const candidates = [item.key, item.id, item.param, item.parameter, item.name, item.label];
        for (const cand of candidates) {
          if (typeof cand !== 'string') continue;
          const normCand = cand.trim().toLowerCase();
          for (const alias of spec.aliases) {
            if (normCand === alias.toLowerCase()) {
              return item;
            }
          }
        }
      }
    } else if (typeof col === 'object') {
      for (const alias of spec.aliases) {
        if (Object.prototype.hasOwnProperty.call(col, alias) && col[alias] && typeof col[alias] === 'object') {
          return col[alias];
        }
      }
      const lowerKeys = Object.keys(col);
      for (const k of lowerKeys) {
        const lk = k.trim().toLowerCase();
        for (const alias of spec.aliases) {
          if (lk === alias.toLowerCase() && col[k] && typeof col[k] === 'object') {
            return col[k];
          }
        }
      }
    }
  }

  return null;
}

function extractNumericScore(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const candidates = [
    entry.score,
    entry.deviationScore,
    entry.normalizedScore,
    entry.score0to100,
    entry.index
  ];
  for (const c of candidates) {
    if (isFiniteNum(c)) return c;
  }
  return null;
}

function extractMeasuredValue(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const candidates = [
    entry.value,
    entry.measured,
    entry.measuredValue,
    entry.currentValue,
    entry.observed
  ];
  for (const c of candidates) {
    if (isFiniteNum(c)) return c;
  }
  return null;
}

function extractReferenceNumbers(entry) {
  if (!entry || typeof entry !== 'object') {
    return { center: null, low: null, high: null, customText: null };
  }

  const customText =
    typeof entry.referenceText === 'string' && entry.referenceText.trim()
      ? entry.referenceText.trim()
      : typeof entry.refLabel === 'string' && entry.refLabel.trim()
        ? entry.refLabel.trim()
        : typeof entry.referenceSummary === 'string' && entry.referenceSummary.trim()
          ? entry.referenceSummary.trim()
          : null;

  const refObj =
    (entry.reference && typeof entry.reference === 'object' ? entry.reference : null) ||
    (entry.ref && typeof entry.ref === 'object' ? entry.ref : null) ||
    (entry.norm && typeof entry.norm === 'object' ? entry.norm : null) ||
    (entry.healthyReference && typeof entry.healthyReference === 'object' ? entry.healthyReference : null) ||
    null;

  const centerCandidates = [
    refObj?.median,
    refObj?.p50,
    refObj?.center,
    refObj?.mean,
    refObj?.value,
    entry.refMedian,
    entry.referenceMedian,
    entry.baselineValue,
    entry.basalValue
  ];

  const rangeArr = Array.isArray(refObj?.iqr)
    ? refObj.iqr
    : Array.isArray(refObj?.range)
      ? refObj.range
      : Array.isArray(entry.refRange)
        ? entry.refRange
        : null;

  const lowCandidates = [
    entry.referenceInterval?.low,
    refObj?.interval?.low,
    refObj?.low,
    refObj?.lower,
    entry.refLow,
    entry.referenceLow,
    refObj?.p10,
    refObj?.p05,
    refObj?.q25,
    refObj?.p25,
    refObj?.iqrLow,
    refObj?.min,
    entry.refQ25,
    rangeArr ? rangeArr[0] : null
  ];

  const highCandidates = [
    entry.referenceInterval?.high,
    refObj?.interval?.high,
    refObj?.high,
    refObj?.upper,
    entry.refHigh,
    entry.referenceHigh,
    refObj?.p90,
    refObj?.p95,
    refObj?.q75,
    refObj?.p75,
    refObj?.iqrHigh,
    refObj?.max,
    entry.refQ75,
    rangeArr ? rangeArr[1] : null
  ];

  let center = null;
  for (const c of centerCandidates) {
    if (isFiniteNum(c)) {
      center = c;
      break;
    }
  }

  let low = null;
  for (const c of lowCandidates) {
    if (isFiniteNum(c)) {
      low = c;
      break;
    }
  }

  let high = null;
  for (const c of highCandidates) {
    if (isFiniteNum(c)) {
      high = c;
      break;
    }
  }

  return { center, low, high, customText };
}

function formatReferenceCompact(entry, spec, isIntra) {
  const { center, low, high, customText } = extractReferenceNumbers(entry);
  if (customText) return customText;

  const prefix = isIntra && low === null && high === null ? 'Basal' : 'Ref';
  if (isFiniteNum(center) && isFiniteNum(low) && isFiniteNum(high)) {
    return `${prefix} ${formatNumber(center, spec.decimals)} [${formatNumber(low, spec.decimals)}–${formatNumber(high, spec.decimals)}]`;
  }
  if (isFiniteNum(center)) {
    return `${prefix} ${formatNumber(center, spec.decimals)}`;
  }
  if (isFiniteNum(low) && isFiniteNum(high)) {
    return `${prefix} [${formatNumber(low, spec.decimals)}–${formatNumber(high, spec.decimals)}]`;
  }
  return `${prefix} --`;
}

function resolveComparisonBadge(report) {
  const raw = normalizeToken(
    report?.comparisonType ??
    report?.mode ??
    report?.referenceType ??
    report?.comparisonMode ??
    ''
  );

  if (raw.includes('HYBRID') || raw.includes('HIBRID') || raw.includes('COMBIN')) {
    return { text: 'REF. + INTRA-SUJETO', className: 'dev-badge--hybrid', isIntra: false };
  }
  if (raw.includes('INTRA') || raw.includes('BASAL')) {
    return { text: 'INTRA-SUJETO', className: 'dev-badge--intra', isIntra: true };
  }
  return { text: 'REFERENCIA BASAL', className: 'dev-badge--ref', isIntra: false };
}

function resolveReferenceProfile(report, store) {
  return (
    report?.healthyReference ||
    report?.reference ||
    report?.resolution ||
    report?.profile ||
    store?.state?.session?.healthyReference ||
    null
  );
}

function formatVowelReferencePill(report, refProfile, isIntra, store = null) {
  if (typeof report?.vowelReferenceLabel === 'string' && report.vowelReferenceLabel.trim()) {
    return report.vowelReferenceLabel.trim();
  }

  const pairing = store?.state?.session?.pairingInfo || null;
  const ct = pairing?.clinicalTarget || null;
  const isSpeechUnit = Boolean(
    ct &&
    ct.unitKind &&
    ct.unitKind !== 'vocal'
  );
  const rawVowel =
    report?.vowel ??
    report?.detectedVowel ??
    report?.vowelLabel ??
    refProfile?.vowel ??
    refProfile?.resolvedVowel ??
    refProfile?.selectedVowel ??
    refProfile?.targetVowel ??
    null;

  const vowelTag = formatVowelTag(rawVowel);
  const nVal =
    refProfile?.n ??
    refProfile?.sampleSize ??
    refProfile?.count ??
    refProfile?.subjects ??
    report?.sampleSize ??
    report?.n ??
    null;

  const cohortRaw =
    refProfile?.cohort ??
    refProfile?.group ??
    refProfile?.cohortLabel ??
    refProfile?.sourceShort ??
    refProfile?.corpus ??
    report?.cohort ??
    '';
  const cohort = typeof cohortRaw === 'string' ? cohortRaw.trim() : '';

  const sexRaw = refProfile?.sex ?? refProfile?.sexGroup ?? refProfile?.demographics?.sex ?? report?.sex ?? '';
  const sexNorm = normalizeToken(sexRaw);
  let sexTag = '';
  if (sexNorm === 'F' || sexNorm === 'FEMALE' || sexNorm === 'FEMENINO' || sexNorm === 'MUJER') {
    sexTag = 'F';
  } else if (sexNorm === 'M' || sexNorm === 'MALE' || sexNorm === 'MASCULINO' || sexNorm === 'HOMBRE') {
    sexTag = 'M';
  }

  const parts = [];
  if (isSpeechUnit) {
    const cleanUnit = String(ct.targetUnitLabel || ct.displayUnit || '')
      .replace(/\s*\(habla EN; sin texto fonémico local\)/i, '')
      .replace(/\s*\(palabra EN; sin texto fonémico local\)/i, '')
      .trim();
    parts.push(cleanUnit || 'Habla / Palabra');
  } else if (vowelTag) {
    parts.push(`Vocal ${vowelTag}`);
  } else if (refProfile?.fallback || report?.vowelFallback) {
    parts.push('Vocal general');
  } else {
    parts.push('Unidad --');
  }

  const activeBasalSubj =
    pairing?.basalDescriptor?.subjectId ||
    store?.state?.session?.baselineSnapshot?.provenance?.subjectId ||
    null;

  if (isIntra) {
    const basalName =
      typeof report?.baselineLabel === 'string' && report.baselineLabel.trim()
        ? report.baselineLabel.trim()
        : activeBasalSubj
          ? `Basal ${activeBasalSubj}`
          : 'Basal propio';
    parts.push(basalName);
  } else {
    const metaBits = [];
    if (activeBasalSubj) {
      metaBits.push(`Ref. basal: ${activeBasalSubj}`);
    }
    if (isFiniteNum(nVal) && nVal > 0) {
      metaBits.push(`n=${Math.round(nVal)}`);
    }
    const parenBits = [];
    if (cohort) parenBits.push(cohort);
    if (sexTag) parenBits.push(sexTag);

    if (metaBits.length > 0 && parenBits.length > 0) {
      parts.push(`${metaBits.join(' · ')} (${parenBits.join(' · ')})`);
    } else if (metaBits.length > 0) {
      parts.push(metaBits.join(' · '));
    } else if (parenBits.length > 0) {
      parts.push(`Ref. basal (${parenBits.join(' · ')})`);
    } else if (typeof refProfile?.label === 'string' && refProfile.label.trim()) {
      parts.push(refProfile.label.trim());
    } else {
      parts.push('Referencia basal');
    }
  }

  return parts.join(' · ');
}

function formatVowelChartDistance(report) {
  const raw =
    report?.vowelChartDistance ??
    report?.formantDistance ??
    report?.f1f2Distance ??
    report?.chartDistance ??
    report?.vowelSpaceDistance ??
    null;

  if (raw === null || raw === undefined) {
    return {
      text: 'Carta F1–F2: --',
      muted: true,
      title: 'Distancia complementaria en la Carta Vocálica F1–F2 no disponible para esta toma.'
    };
  }

  if (isFiniteNum(raw)) {
    return {
      text: `Carta F1–F2: ${raw.toFixed(2)}`,
      muted: false,
      title: `Distancia complementaria F1–F2 en carta vocálica: ${raw.toFixed(2)}.`
    };
  }

  if (typeof raw === 'object') {
    const statusTok = normalizeToken(raw.status ?? '');
    if (raw.valid === false || raw.available === false || statusTok === 'UNAVAILABLE' || statusTok === 'INVALID') {
      const reason = typeof raw.reason === 'string' && raw.reason.trim()
        ? ` (${raw.reason.trim()})`
        : '';
      return {
        text: 'Carta F1–F2: --',
        muted: true,
        title: `Distancia complementaria F1–F2 no disponible${reason}.`
      };
    }

    const vowelTag = formatVowelTag(raw.targetVowel ?? raw.vowel ?? raw.nearestVowel ?? null);
    const vowelSuffix = vowelTag ? ` ${vowelTag}` : '';

    if (typeof raw.displayText === 'string' && raw.displayText.trim()) {
      return {
        text: `Carta F1–F2: ${raw.displayText.trim()}`,
        muted: false,
        title: `Distancia complementaria en la Carta Vocálica F1–F2: ${raw.displayText.trim()}.`
      };
    }

    const scoreVal = isFiniteNum(raw.score) ? raw.score : null;
    const normDist =
      isFiniteNum(raw.normalizedDistance)
        ? raw.normalizedDistance
        : isFiniteNum(raw.zDistance)
          ? raw.zDistance
          : isFiniteNum(raw.mahalanobis)
            ? raw.mahalanobis
            : null;
    const hzDist =
      isFiniteNum(raw.euclideanHz)
        ? raw.euclideanHz
        : isFiniteNum(raw.distanceHz)
          ? raw.distanceHz
          : isFiniteNum(raw.distance)
            ? raw.distance
            : null;

    let mainVal = '--';
    if (scoreVal !== null) {
      mainVal = `${Math.round(Math.max(0, Math.min(100, scoreVal)))}/100`;
    } else if (normDist !== null) {
      mainVal = `${normDist.toFixed(2)}`;
    } else if (hzDist !== null) {
      mainVal = `${Math.round(hzDist)} Hz`;
    }

    const muted = mainVal === '--';
    const titleBits = ['Distancia complementaria en la Carta Vocálica F1–F2 (no reemplaza las 7 barras).'];
    if (hzDist !== null) titleBits.push(`Euclídea: ${Math.round(hzDist)} Hz.`);
    if (normDist !== null) titleBits.push(`Normalizada: ${normDist.toFixed(2)}.`);
    if (scoreVal !== null) titleBits.push(`Índice F1–F2: ${Math.round(scoreVal)}/100.`);
    if (vowelTag) titleBits.push(`Referencia vocal: ${vowelTag}.`);

    return {
      text: muted ? 'Carta F1–F2: --' : `Carta F1–F2: ${mainVal}${vowelSuffix}`,
      muted,
      title: titleBits.join(' ')
    };
  }

  return {
    text: 'Carta F1–F2: --',
    muted: true,
    title: 'Distancia complementaria en la Carta Vocálica F1–F2 no disponible.'
  };
}

function collectNoteMessages(report, refProfile, rowIssues) {
  const warnings = [];
  const seen = new Set();

  function pushMsg(item) {
    if (!item) return;
    let text = '';
    if (typeof item === 'string') {
      text = item.trim();
    } else if (typeof item === 'object') {
      text = String(item.message ?? item.text ?? item.label ?? item.detail ?? item.code ?? '').trim();
    }
    if (!text || seen.has(text)) return;
    seen.add(text);
    warnings.push(text);
  }

  const listSources = [
    report?.compatibilityWarnings,
    report?.warnings,
    report?.limitations,
    report?.methodologicalNotes,
    report?.notes,
    refProfile?.warnings,
    refProfile?.limitations
  ];

  for (const src of listSources) {
    if (Array.isArray(src)) {
      for (const entry of src) pushMsg(entry);
    } else if (typeof src === 'string') {
      pushMsg(src);
    }
  }

  for (const issue of rowIssues) {
    pushMsg(issue);
  }

  const disclaimer =
    typeof report?.disclaimer === 'string' && report.disclaimer.trim()
      ? report.disclaimer.trim()
      : DEFAULT_DISCLAIMER;

  if (warnings.length > 0) {
    const shortLine = `⚠ ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1})` : ''} · Escala exploratoria no diagnóstica.`;
    const fullTooltip = [
      'LIMITACIONES Y ADVERTENCIAS DE COMPATIBILIDAD:',
      ...warnings.map((w) => `• ${w}`),
      '',
      `AVISO: ${disclaimer}`
    ].join('\n');
    return { text: shortLine, title: fullTooltip, hasWarn: true };
  }

  return {
    text: `${disclaimer}`,
    title: `AVISO METODOLÓGICO:\n${disclaimer}`,
    hasWarn: false
  };
}

function buildRowTooltip(spec, entry, catMeta, valueStr, refStr, score) {
  const lines = [`${spec.fullName} (${spec.label})`];
  lines.push(`Valor medido: ${valueStr}`);
  lines.push(`Referencia: ${refStr}`);
  lines.push(`Estado: ${catMeta.label}${catMeta.plottable && isFiniteNum(score) ? ` (${Math.round(score)}/100)` : ''}`);

  if (entry && typeof entry === 'object') {
    const zVal = entry.robustZ ?? entry.zScore ?? entry.z;
    if (isFiniteNum(zVal)) {
      const sign = zVal > 0 ? '+' : '';
      lines.push(`Desviación robusta (z): ${sign}${zVal.toFixed(2)}`);
    }
    if (typeof entry.direction === 'string' && entry.direction.trim()) {
      lines.push(`Dirección: ${entry.direction.trim()}`);
    }
    const reason = entry.explanation ?? entry.reason ?? entry.note ?? entry.compatibilityWarning ?? entry.reasonCode;
    if (typeof reason === 'string' && reason.trim()) {
      lines.push(`Detalle: ${reason.trim()}`);
    }
  }

  return lines.join('\n');
}

/**
 * Crea y monta la vista de la Escala de Desviación Acústica por Parámetro.
 * @param {ReturnType<import('../state/store.js').createStore>} store
 */
export function createDeviationScaleView(store) {
  const hasDoc = typeof document !== 'undefined' && document !== null;

  const panelEl = hasDoc ? document.getElementById('deviation-scale-panel') : null;
  const summaryEl = hasDoc ? document.getElementById('dev-ref-summary') : null;
  const cmpTypeEl = hasDoc ? document.getElementById('dev-cmp-type') : null;
  const vowelPillEl = hasDoc ? document.getElementById('dev-vowel-pill') : null;
  const chartDistEl = hasDoc ? document.getElementById('dev-chart-dist') : null;
  const barsListEl = hasDoc ? document.getElementById('dev-bars-list') : null;
  const noteEl = hasDoc ? document.getElementById('dev-note') : null;

  /** @type {Map<string, { spec: typeof DEVIATION_PARAMETERS[number], rowEl: HTMLElement, nameEl: HTMLElement, valEl: HTMLElement, refEl: HTMLElement, trackEl: HTMLElement, fillEl: HTMLElement, scoreEl: HTMLElement, catEl: HTMLElement }>} */
  const rowMap = new Map();

  function applyBadgeClass(activeClass) {
    if (!cmpTypeEl) return;
    for (const cls of ALL_BADGE_CLASSES) {
      cmpTypeEl.classList.toggle(cls, cls === activeClass);
    }
  }

  function applyRowCategoryClass(rowEl, activeClass) {
    if (!rowEl) return;
    for (const cls of ALL_CATEGORY_CLASSES) {
      rowEl.classList.toggle(cls, cls === activeClass);
    }
  }

  function buildInitialRows() {
    if (!hasDoc || !barsListEl) return;
    const nodes = [];

    for (const spec of DEVIATION_PARAMETERS) {
      const rowEl = document.createElement('div');
      rowEl.className = 'dev-row dev-cat--standby';
      rowEl.setAttribute('role', 'listitem');
      rowEl.setAttribute('data-param', spec.key);

      const nameEl = document.createElement('span');
      nameEl.className = 'dev-row__name';
      nameEl.textContent = spec.label;

      const valEl = document.createElement('span');
      valEl.className = 'dev-row__val';
      valEl.textContent = '--';

      const refEl = document.createElement('span');
      refEl.className = 'dev-row__ref';
      refEl.textContent = 'Ref --';

      const trackEl = document.createElement('div');
      trackEl.className = 'dev-bar__track';
      trackEl.setAttribute('role', 'progressbar');
      trackEl.setAttribute('aria-label', `Desviación de ${spec.label}`);
      trackEl.setAttribute('aria-valuemin', '0');
      trackEl.setAttribute('aria-valuemax', '100');
      trackEl.setAttribute('aria-valuetext', 'En espera');

      const fillEl = document.createElement('span');
      fillEl.className = 'dev-bar__fill dev-bar__fill--empty';
      fillEl.style.width = '0%';
      trackEl.appendChild(fillEl);

      const scoreEl = document.createElement('span');
      scoreEl.className = 'dev-row__score';
      scoreEl.textContent = '--';

      const catEl = document.createElement('span');
      catEl.className = 'dev-row__cat';
      catEl.textContent = CATEGORY_META.STANDBY.label;

      rowEl.appendChild(nameEl);
      rowEl.appendChild(valEl);
      rowEl.appendChild(refEl);
      rowEl.appendChild(trackEl);
      rowEl.appendChild(scoreEl);
      rowEl.appendChild(catEl);

      rowMap.set(spec.key, {
        spec,
        rowEl,
        nameEl,
        valEl,
        refEl,
        trackEl,
        fillEl,
        scoreEl,
        catEl
      });
      nodes.push(rowEl);
    }

    barsListEl.replaceChildren(...nodes);
  }

  function reset() {
    setTextIfChanged(summaryEl, 'Sin análisis · Referencia por vocal');
    setTitleIfChanged(summaryEl, 'Ejecute ANALIZAR sobre una toma vocal para calcular la escala de desviación por parámetro.');

    setTextIfChanged(cmpTypeEl, 'EN ESPERA');
    applyBadgeClass('dev-badge--standby');

    setTextIfChanged(vowelPillEl, 'Unidad -- · Referencia basal');
    setTitleIfChanged(vowelPillEl, 'Referencia normativa por vocal (sin análisis activo).');

    setTextIfChanged(chartDistEl, 'Carta F1–F2: --');
    if (chartDistEl) {
      chartDistEl.classList.add('dev-pill--dist-muted');
    }
    setTitleIfChanged(chartDistEl, 'Distancia complementaria en la Carta Vocálica F1–F2.');

    for (const refs of rowMap.values()) {
      applyRowCategoryClass(refs.rowEl, CATEGORY_META.STANDBY.className);
      refs.rowEl.setAttribute('data-category', CATEGORY_META.STANDBY.code);
      setTextIfChanged(refs.valEl, '--');
      setTextIfChanged(refs.refEl, 'Ref --');
      refs.fillEl.style.width = '0%';
      refs.fillEl.classList.add('dev-bar__fill--empty');
      refs.trackEl.removeAttribute('aria-valuenow');
      refs.trackEl.setAttribute('aria-valuetext', CATEGORY_META.STANDBY.label);
      setTextIfChanged(refs.scoreEl, '--');
      setTextIfChanged(refs.catEl, CATEGORY_META.STANDBY.label);
      setTitleIfChanged(refs.rowEl, `${refs.spec.fullName}: en espera de análisis.`);
    }

    setTextIfChanged(noteEl, STANDBY_NOTE_TEXT);
    setTitleIfChanged(noteEl, `AVISO METODOLÓGICO:\n${DEFAULT_DISCLAIMER}`);
    if (noteEl) {
      noteEl.classList.remove('dev-note--warn');
    }
    if (panelEl) {
      panelEl.setAttribute('data-state', 'standby');
    }
  }

  function sync(reportOverride = null) {
    const report =
      reportOverride !== null && reportOverride !== undefined
        ? reportOverride
        : store?.state?.session?.deviationReport ?? null;

    if (!report || typeof report !== 'object') {
      reset();
      return;
    }

    const refProfile = resolveReferenceProfile(report, store);
    const badgeInfo = resolveComparisonBadge(report);

    setTextIfChanged(cmpTypeEl, badgeInfo.text);
    applyBadgeClass(badgeInfo.className);

    const vowelPillText = formatVowelReferencePill(report, refProfile, badgeInfo.isIntra, store);
    setTextIfChanged(vowelPillEl, vowelPillText);
    setTitleIfChanged(vowelPillEl, vowelPillText);

    const distInfo = formatVowelChartDistance(report);
    setTextIfChanged(chartDistEl, distInfo.text);
    setTitleIfChanged(chartDistEl, distInfo.title);
    if (chartDistEl) {
      chartDistEl.classList.toggle('dev-pill--dist-muted', distInfo.muted);
    }

    let evaluatedCount = 0;
    let unavailableCount = 0;
    let invalidCount = 0;
    const isSpeechMode = report.analysisMode === 'SPEECH_ARTICULATED';
    const rowIssues = [];

    for (const spec of DEVIATION_PARAMETERS) {
      const refs = rowMap.get(spec.key);
      if (!refs) continue;

      const entry = extractParameterEntry(report, spec);
      const rawScore = extractNumericScore(entry);
      const catCode = resolveCategoryCode(entry, rawScore);
      const catMeta = CATEGORY_META[catCode] || CATEGORY_META.UNAVAILABLE;

      const unit =
        entry && typeof entry.unit === 'string' && entry.unit.trim()
          ? entry.unit.trim()
          : spec.unit;
      const decimals =
        entry && Number.isInteger(entry.decimals) && entry.decimals >= 0
          ? entry.decimals
          : spec.decimals;

      const measuredVal = extractMeasuredValue(entry);
      const valueStr =
        catCode === 'UNAVAILABLE'
          ? '--'
          : formatValueWithUnit(measuredVal, decimals, unit);

      const refStr = formatReferenceCompact(entry, spec, badgeInfo.isIntra);

      applyRowCategoryClass(refs.rowEl, catMeta.className);
      refs.rowEl.setAttribute('data-category', catMeta.code);

      setTextIfChanged(refs.valEl, valueStr);
      setTextIfChanged(refs.refEl, refStr);

      if (catMeta.plottable && isFiniteNum(rawScore)) {
        const clampedScore = Math.max(0, Math.min(100, rawScore));
        const roundedScore = Math.round(clampedScore);
        const widthPct = `${Number(clampedScore.toFixed(1))}%`;

        refs.fillEl.classList.remove('dev-bar__fill--empty');
        refs.fillEl.style.width = widthPct;
        refs.trackEl.setAttribute('aria-valuenow', String(roundedScore));
        refs.trackEl.setAttribute('aria-valuetext', `${roundedScore}/100 · ${catMeta.label}`);

        setTextIfChanged(refs.scoreEl, `${roundedScore}/100`);
        setTextIfChanged(refs.catEl, catMeta.label);
        evaluatedCount += 1;
      } else {
        // Estricto: nunca dibujar barras falsas para parámetros NO DISPONIBLE o NO VÁLIDO
        refs.fillEl.style.width = '0%';
        refs.fillEl.classList.add('dev-bar__fill--empty');
        refs.trackEl.removeAttribute('aria-valuenow');
        const isSpeechPerturbNa =
          isSpeechMode &&
          catCode === 'UNAVAILABLE' &&
          (spec.key === 'jitter' || spec.key === 'shimmer' || spec.key === 'hnr');
        const catDisplayLabel = isSpeechPerturbNa ? 'N/A HABLA' : catMeta.label;
        refs.trackEl.setAttribute('aria-valuetext', catDisplayLabel);

        setTextIfChanged(refs.scoreEl, '--');
        setTextIfChanged(refs.catEl, catDisplayLabel);

        if (catCode === 'INVALID') {
          invalidCount += 1;
        } else {
          unavailableCount += 1;
        }
      }

      if (entry && typeof entry.compatibilityWarning === 'string' && entry.compatibilityWarning.trim()) {
        rowIssues.push(`${spec.label}: ${entry.compatibilityWarning.trim()}`);
      }

      const rowTooltip =
        isSpeechMode &&
        catCode === 'UNAVAILABLE' &&
        (spec.key === 'jitter' || spec.key === 'shimmer' || spec.key === 'hnr')
          ? `${spec.fullName}: N/A en habla/palabra (requiere vocal sostenida estacionaria). Evalúe CPPS, F0 y formantes.`
          : buildRowTooltip(spec, entry, catMeta, valueStr, refStr, rawScore);
      setTitleIfChanged(refs.rowEl, rowTooltip);
    }

    const customSubtitle =
      typeof report.summarySubtitle === 'string' && report.summarySubtitle.trim()
        ? report.summarySubtitle.trim()
        : typeof report.referenceSummary === 'string' && report.referenceSummary.trim()
          ? report.referenceSummary.trim()
          : '';

    let subtitleText = customSubtitle;
    if (!subtitleText) {
      const missingTotal = unavailableCount + invalidCount;
      const sourceName =
        typeof refProfile?.sourceShort === 'string' && refProfile.sourceShort.trim()
          ? refProfile.sourceShort.trim()
          : typeof refProfile?.dataset === 'string' && refProfile.dataset.trim()
            ? refProfile.dataset.trim()
            : '';
      const bits = [
        isSpeechMode ? 'MODO HABLA · CPPS/F0/F1–F2' : '',
        `${evaluatedCount}/7 evaluados`
      ].filter(Boolean);
      if (missingTotal > 0) {
        bits.push(`${missingTotal} sin barra`);
      }
      if (sourceName) {
        bits.push(sourceName);
      }
      subtitleText = bits.join(' · ');
    }

    setTextIfChanged(summaryEl, subtitleText);
    setTitleIfChanged(summaryEl, subtitleText);

    const noteInfo = collectNoteMessages(report, refProfile, rowIssues);
    setTextIfChanged(noteEl, noteInfo.text);
    setTitleIfChanged(noteEl, noteInfo.title);
    if (noteEl) {
      noteEl.classList.toggle('dev-note--warn', noteInfo.hasWarn);
    }
    if (panelEl) {
      panelEl.setAttribute('data-state', evaluatedCount > 0 ? 'ready' : 'partial');
    }
  }

  // Montaje inicial determinista: crea las 7 filas independientes en estado de espera
  buildInitialRows();
  reset();
  if (store?.state?.session?.deviationReport) {
    sync();
  }

  return { sync, reset };
}

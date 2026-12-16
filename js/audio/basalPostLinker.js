/**
 * Motor determinista de vinculación automática BASAL ↔ POST-TAREA y validación científica
 * para la biblioteca de grabaciones de SISTEMA_COGNITIVO_VOZ.
 *
 * - 100 % puro (compatible con Node.js `server.mjs` y navegador ES Modules).
 * - Cero dependencias externas, 100 % determinista, cero modificación de archivos originales.
 * - Utiliza identificadores reales y explícitos de la biblioteca:
 *   1. UA-Speech: `<SUJETO>_B<BLOQUE>_<ESTÍMULO>_M<MIC>.wav`
 *      pairKey = `UA:<GRUPO>:<SUJETO>:<ESTÍMULO>:<MIC>`
 *      BASAL = B1 (bloque 1) ; POST = B2 / B3 (solo si existe exactamente B1 del mismo par).
 *   2. TORGO: `wav_<headMic|arrayMic>_<SUJETO>S<SESIÓN>_<ENUNCIADO>.wav`
 *      pairKey = `TORGO:<GRUPO>:<SUJETO>:<MIC>:<ENUNCIADO>`
 *      BASAL = sesión más temprana estrictamente menor (S01 preferida; S02 si no existe S01).
 *   3. Convención explícita opcional: `<SUJETO>_(BASAL|POST)_<ESTÍMULO>*.wav`
 *      pairKey = `EXPLICIT:<GRUPO>:<SUJETO>:<ESTÍMULO>`
 *
 * Garantías estrictas:
 * - Jamás compara una muestra consigo misma (`recordId`, `audioId` o `checksum`).
 * - Jamás reutiliza referencias antiguas ni inventa una BASAL inexistente.
 *
 * Agentes: Biblioteca, Vinculación y Validación.
 */

export const PAIRING_STATUS = Object.freeze({
  MATCHED: 'MATCHED',
  IS_BASAL: 'IS_BASAL',
  NO_BASAL_MATCH: 'NO_BASAL_MATCH',
  UNPAIRED: 'UNPAIRED',
  INVALID_SELF_MATCH: 'INVALID_SELF_MATCH'
});

export const RECORD_ROLES = Object.freeze({
  BASAL: 'basal',
  POST: 'post',
  UNPAIRED: 'unpaired'
});

export const ACOUSTIC_ANALYSIS_MODES = Object.freeze({
  SUSTAINED_VOWEL: 'SUSTAINED_VOWEL',
  SPEECH_ARTICULATED: 'SPEECH_ARTICULATED'
});

export const PERTURBATION_SUSTAINED_ONLY_METRICS = new Set(['jitter', 'shimmer', 'hnr']);

/**
 * Resuelve determinísticamente el modo acústico adecuado según el corpus, unidad clínica
 * o naturaleza de la señal (Vocal sostenida vs Habla/Palabra/Consonante).
 *
 * @param {{
 *   recordId?: string|null,
 *   fileName?: string|null,
 *   pairingInfo?: Object|null,
 *   metadata?: Object|null,
 *   snapshot?: Object|null,
 *   clinicalTarget?: Object|null
 * }} [input={}]
 */
export function resolveAcousticAnalysisMode(input = {}) {
  const {
    recordId = null,
    fileName = null,
    pairingInfo = null,
    metadata = null,
    snapshot = null,
    clinicalTarget = null
  } = input || {};

  const prov = snapshot?.provenance || {};
  const resolvedId = recordId || prov.recordId || metadata?.recordId || pairingInfo?.postRecordId || pairingInfo?.selectedRecordId || '';
  const resolvedFile = fileName || prov.fileName || metadata?.fileName || '';
  const target =
    clinicalTarget ||
    pairingInfo?.clinicalTarget ||
    describeRecordingClinicalTarget(resolvedId || resolvedFile || '', resolvedFile || '', {
      group: metadata?.group || prov.group || null,
      pathology: metadata?.pathology || prov.pathology || null,
      vowel: metadata?.vowel || prov.vowel || null,
      corpus: metadata?.corpus || prov.corpus || null
    });

  const normLower = String(resolvedId || '').replace(/\\/g, '/').toLowerCase();
  const isSustainedCorpus =
    normLower.includes('03_carta_vocalica') ||
    normLower.includes('audios_vowel_a_pd') ||
    normLower.includes('voces_colombia');

  const isSpeechUnit =
    target?.unitKind === 'consonante' ||
    target?.unitKind === 'letra' ||
    target?.unitKind === 'digito' ||
    target?.unitKind === 'palabra' ||
    target?.unitKind === 'enunciado' ||
    target?.unitKind === 'habla' ||
    (target?.unitKind === 'vocal' && Boolean(target?.wordContrast));

  const isSpeechCorpus =
    normLower.includes('ua-speech') ||
    normLower.includes('torgo') ||
    normLower.includes('mendeley_upc_peru') ||
    normLower.includes('openslr_slr73_peru') ||
    normLower.includes('sharvard_corpus');

  const isConnectedSpeech = snapshot?.segment?.isConnectedSpeech === true;

  if (!isSustainedCorpus && (isSpeechUnit || isSpeechCorpus || isConnectedSpeech)) {
    return {
      mode: ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED,
      label: 'MODO HABLA / PALABRA',
      shortLabel: 'HABLA / PALABRA',
      perturbationExpected: false,
      note: 'En habla/palabra o consonantes, Jitter/Shimmer/HNR requieren vocal sostenida estacionaria; se evalúan CPPS, F0 y formantes.'
    };
  }

  return {
    mode: ACOUSTIC_ANALYSIS_MODES.SUSTAINED_VOWEL,
    label: 'MODO VOCAL SOSTENIDA',
    shortLabel: 'VOCAL SOSTENIDA',
    perturbationExpected: true,
    note: 'Análisis completo de vocal sostenida (F0, Jitter, Shimmer, HNR, CPPS y formantes F1–F2).'
  };
}

/**
 * Devuelve true cuando el alcance del emparejamiento corresponde a una comparación
 * inter-sujeto contra referencia sana equivalente (vocal española o control sano del mismo estímulo/fonema).
 *
 * @param {string|null|undefined} scope
 */
export function isInterSubjectReferenceScope(scope) {
  return (
    scope === 'INTER_SUBJECT_VOWEL_REFERENCE' ||
    scope === 'INTER_SUBJECT_HEALTHY_REFERENCE'
  );
}

const UA_FILENAME_RE = /^([A-Za-z]{1,4}\d{1,4})_B(\d+)_(.+)_(M\d+)\.[^.]+$/i;
const TORGO_SESSION_RE = /^wav_(headMic|arrayMic)_([A-Za-z]{1,4}\d{1,4})S(\d+)_(\d+)\.[^.]+$/i;
const TORGO_NOSESSION_RE = /^wav_(headMic|arrayMic)_([A-Za-z]{1,4}\d{1,4})_(\d+)\.[^.]+$/i;
const EXPLICIT_TAG_RE = /^([A-Za-z0-9-]+)_(BASAL|POST)(?:_([A-Za-z0-9-]+))?(?:_([A-Za-z0-9-]+))?\.[^.]+$/i;
const MENDELEY_PERU_FILE_RE = /^([A-Za-zñÑ]{1,4})_(omision|sustitucion|logrado)_([^_]*)_([^_]*)_([A-Za-z]+)[^.]*\.[^.]+$/i;
const CARTA_VOCALICA_PATH_RE = /^03_CARTA_VOCALICA\/VOCAL_([AEIOU])\/(SANAS|PATOLOGICAS)\/([^/]+)$/i;
const AR_PD_BASAL_PATH_RE = /^01_VOCES_SANAS\/ESPANOL_LATINOAMERICANO\/Audios_vowel_A_PD_Argentina_noEP\/(\d{3})([AEIOU])\.[^.]+$/i;
const AR_PD_PATHO_PATH_RE = /^02_VOCES_PATOLOGICAS\/PARKINSON\/Audios_vowel_A_PD_Argentina\/(\d{3})([AEIOU])\.[^.]+$/i;
const VOCES_CATALOG_PATH_RE = /^01_VOCES_SANAS\/ESPANOL_LATINOAMERICANO\/VocES_Colombia\/VOCAL_([AEIOU])\/([^/]+)$/i;
const AR_PD_FILE_RE = /^(?:Audios_vowel_A_PD_)?(\d{3})([AEIOU])\.[^.]+$/i;
const VOCES_FILE_RE = /^(?:VocES_)?(\d+_\d+)_\d+\.[^.]+$/i;

function normalizeRecordPath(rawId) {
  return String(rawId || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

function extractBaseName(recordId, explicitFileName) {
  if (explicitFileName && typeof explicitFileName === 'string' && explicitFileName.trim()) {
    return explicitFileName.trim();
  }
  const norm = normalizeRecordPath(recordId);
  const parts = norm.split('/');
  return parts[parts.length - 1] || norm;
}

function extractPathContext(recordId) {
  const norm = normalizeRecordPath(recordId);
  const parts = norm.split('/').filter(Boolean);
  const group = parts.length >= 2 ? parts[0] : null;
  let pathCorpus = null;
  let gender = null;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (seg === 'UA-Speech' || seg === 'TORGO') pathCorpus = seg;
    if (seg === 'Mujeres' || seg === 'Hombres') gender = seg;
  }
  return { norm, group, pathCorpus, gender };
}

/**
 * Extrae metadatos estructurados e identificador de relación explícito (`pairKey`)
 * a partir del `recordId` / `fileName` real de la biblioteca.
 *
 * @param {string} recordId
 * @param {string|null} [fileName=null]
 */
export function parseLibraryRecordDescriptor(recordId, fileName = null) {
  const ctx = extractPathContext(recordId);
  const baseName = extractBaseName(ctx.norm, fileName);
  const groupKey = ctx.group || '*';

  if (!baseName || baseName.startsWith('.')) {
    return {
      recordId: ctx.norm,
      fileName: baseName,
      group: ctx.group,
      gender: ctx.gender,
      corpus: ctx.pathCorpus,
      subjectId: null,
      stimulusId: null,
      micId: null,
      sessionLabel: null,
      sessionOrder: null,
      pairKey: null,
      roleHint: RECORD_ROLES.UNPAIRED,
      strategy: 'none'
    };
  }

  // 0. Biblioteca organizada de vocales en español (BASAL sano ↔ ALTERADO de la misma vocal)
  const cartaMatch = CARTA_VOCALICA_PATH_RE.exec(ctx.norm);
  if (cartaMatch) {
    const vowel = cartaMatch[1].toUpperCase();
    const isHealthy = cartaMatch[2].toUpperCase() === 'SANAS';
    const pdFile = AR_PD_FILE_RE.exec(baseName);
    const vocesFile = VOCES_FILE_RE.exec(baseName);

    let corpus = 'CARTA_VOCALICA';
    let subjectId = baseName.replace(/\.[^.]+$/, '').toUpperCase();
    let slotId = null;
    let pathology = isHealthy ? null : 'PATOLOGICA';
    let sessionLabel = isHealthy ? 'BASAL_SANO' : 'ALTERADO';

    if (pdFile) {
      const num = Number.parseInt(pdFile[1], 10);
      corpus = 'Audios_vowel_A_PD';
      subjectId = isHealthy ? `AR_NOEP_${pdFile[1]}` : `AR_EP_${pdFile[1]}`;
      slotId = isHealthy ? (num >= 200 ? num - 200 : num) : (num >= 100 ? num - 100 : num);
      pathology = isHealthy ? null : 'PARKINSON';
      sessionLabel = isHealthy ? 'BASAL_SANO' : 'ALTERADO_EP';
    } else if (vocesFile) {
      corpus = 'VocES_Colombia';
      subjectId = `VOCES_${vocesFile[1]}`;
    }

    return {
      recordId: ctx.norm,
      fileName: baseName,
      group: ctx.group,
      gender: ctx.gender,
      corpus,
      subjectId,
      stimulusId: `VOCAL_${vowel}`,
      vowel,
      pathology,
      slotId,
      namespace: '03_CARTA_VOCALICA',
      micId: null,
      sessionLabel,
      sessionOrder: isHealthy ? 1 : 2,
      pairKey: `ES_VOWEL:03_CARTA_VOCALICA:VOCAL_${vowel}:${corpus}`,
      roleHint: isHealthy ? RECORD_ROLES.BASAL : RECORD_ROLES.POST,
      strategy: 'spanish-vowel-reference',
      comparisonScope: 'INTER_SUBJECT_VOWEL_REFERENCE'
    };
  }

  const arPdBasal = AR_PD_BASAL_PATH_RE.exec(ctx.norm);
  const arPdPatho = !arPdBasal ? AR_PD_PATHO_PATH_RE.exec(ctx.norm) : null;
  if (arPdBasal || arPdPatho) {
    const isHealthy = Boolean(arPdBasal);
    const m = arPdBasal || arPdPatho;
    const num = Number.parseInt(m[1], 10);
    const vowel = m[2].toUpperCase();
    return {
      recordId: ctx.norm,
      fileName: baseName,
      group: ctx.group,
      gender: ctx.gender,
      corpus: 'Audios_vowel_A_PD',
      subjectId: isHealthy ? `AR_NOEP_${m[1]}` : `AR_EP_${m[1]}`,
      stimulusId: `VOCAL_${vowel}`,
      vowel,
      pathology: isHealthy ? null : 'PARKINSON',
      slotId: isHealthy ? (num >= 200 ? num - 200 : num) : (num >= 100 ? num - 100 : num),
      namespace: 'CORPUS_CATALOG',
      micId: null,
      sessionLabel: isHealthy ? 'BASAL_SANO' : 'ALTERADO_EP',
      sessionOrder: isHealthy ? 1 : 2,
      pairKey: `ES_VOWEL:CORPUS_CATALOG:VOCAL_${vowel}:Audios_vowel_A_PD`,
      roleHint: isHealthy ? RECORD_ROLES.BASAL : RECORD_ROLES.POST,
      strategy: 'spanish-vowel-reference',
      comparisonScope: 'INTER_SUBJECT_VOWEL_REFERENCE'
    };
  }

  const vocesCat = VOCES_CATALOG_PATH_RE.exec(ctx.norm);
  if (vocesCat) {
    const vowel = vocesCat[1].toUpperCase();
    const vf = VOCES_FILE_RE.exec(baseName);
    return {
      recordId: ctx.norm,
      fileName: baseName,
      group: ctx.group,
      gender: ctx.gender,
      corpus: 'VocES_Colombia',
      subjectId: vf ? `VOCES_${vf[1]}` : baseName.replace(/\.[^.]+$/, '').toUpperCase(),
      stimulusId: `VOCAL_${vowel}`,
      vowel,
      pathology: null,
      slotId: null,
      namespace: 'CORPUS_CATALOG',
      micId: null,
      sessionLabel: 'BASAL_SANO',
      sessionOrder: 1,
      pairKey: `ES_VOWEL:CORPUS_CATALOG:VOCAL_${vowel}:VocES_Colombia`,
      roleHint: RECORD_ROLES.BASAL,
      strategy: 'spanish-vowel-reference',
      comparisonScope: 'INTER_SUBJECT_VOWEL_REFERENCE'
    };
  }

  // 0.4 Mendeley UPC Perú (Trastornos fonético-fonológicos vs Logrado del mismo fonema/palabra)
  const mendeleyM = MENDELEY_PERU_FILE_RE.exec(baseName);
  if (mendeleyM && ctx.norm.toLowerCase().includes('mendeley_upc_peru')) {
    const phoneme = mendeleyM[1].toLowerCase();
    const proc = mendeleyM[2].toLowerCase();
    const targetWord = (mendeleyM[3] || '').toLowerCase();
    const isHealthy = proc === 'logrado' || ctx.norm.toLowerCase().includes('mendeley_upc_peru_logrado');
    const isAugmented = /_augmented_/i.test(baseName);
    const stimulusId = targetWord ? `${phoneme}:${targetWord}` : phoneme;
    return {
      recordId: ctx.norm,
      fileName: baseName,
      group: ctx.group,
      gender: ctx.gender,
      corpus: 'Mendeley_UPC_Peru',
      phoneme,
      targetWord: targetWord || null,
      isAugmented,
      pathology: isHealthy ? null : proc === 'sustitucion' ? 'SUSTITUCION' : 'OMISION',
      subjectId: isHealthy ? 'PERU_LOGRADO' : 'PERU_TRAST_FONO',
      stimulusId,
      micId: null,
      sessionLabel: isHealthy ? 'SANO' : proc.toUpperCase(),
      sessionOrder: isHealthy ? 1 : 2,
      pairKey: `MENDELEY_PE:${stimulusId}`,
      roleHint: isHealthy ? RECORD_ROLES.BASAL : RECORD_ROLES.POST,
      strategy: 'mendeley-peru-reference',
      comparisonScope: 'INTER_SUBJECT_HEALTHY_REFERENCE'
    };
  }

  // 1. UA-Speech: CF02_B2_C10_M2.wav
  const ua = UA_FILENAME_RE.exec(baseName);
  if (ua) {
    const subjectId = ua[1].toUpperCase();
    const blockNum = Number.parseInt(ua[2], 10);
    const stimulusId = ua[3].toUpperCase();
    const micId = ua[4].toUpperCase();
    const sessionLabel = `B${blockNum}`;
    return {
      recordId: ctx.norm,
      fileName: baseName,
      group: ctx.group,
      gender: ctx.gender,
      corpus: 'UA-Speech',
      subjectId,
      stimulusId,
      micId,
      sessionLabel,
      sessionOrder: Number.isFinite(blockNum) ? blockNum : null,
      pairKey: `UA:${groupKey}:${subjectId}:${stimulusId}:${micId}`,
      roleHint: blockNum === 1 ? RECORD_ROLES.BASAL : blockNum > 1 ? RECORD_ROLES.POST : RECORD_ROLES.UNPAIRED,
      strategy: 'ua-speech-block'
    };
  }

  // 2. TORGO con sesión: wav_headMic_MC04S02_0001.wav
  const torgoS = TORGO_SESSION_RE.exec(baseName);
  if (torgoS) {
    const micId = torgoS[1];
    const subjectId = torgoS[2].toUpperCase();
    const sessNum = Number.parseInt(torgoS[3], 10);
    const stimulusId = torgoS[4];
    const sessionLabel = `S${String(sessNum).padStart(2, '0')}`;
    return {
      recordId: ctx.norm,
      fileName: baseName,
      group: ctx.group,
      gender: ctx.gender,
      corpus: 'TORGO',
      subjectId,
      stimulusId,
      micId,
      sessionLabel,
      sessionOrder: Number.isFinite(sessNum) ? sessNum : null,
      pairKey: `TORGO:${groupKey}:${subjectId}:${micId}:${stimulusId}`,
      roleHint: sessNum === 1 ? RECORD_ROLES.BASAL : sessNum > 1 ? RECORD_ROLES.POST : RECORD_ROLES.UNPAIRED,
      strategy: 'torgo-session'
    };
  }

  // 3. TORGO sin sesión explícita (ej. F01: wav_arrayMic_F01_0001.wav) -> sin par temporal
  const torgoSingle = TORGO_NOSESSION_RE.exec(baseName);
  if (torgoSingle) {
    return {
      recordId: ctx.norm,
      fileName: baseName,
      group: ctx.group,
      gender: ctx.gender,
      corpus: 'TORGO',
      subjectId: torgoSingle[2].toUpperCase(),
      stimulusId: torgoSingle[3],
      micId: torgoSingle[1],
      sessionLabel: null,
      sessionOrder: null,
      pairKey: null,
      roleHint: RECORD_ROLES.UNPAIRED,
      strategy: 'torgo-single-session'
    };
  }

  // 4. Convención explícita opcional: SUJ01_BASAL_A.wav / SUJ01_POST_A.wav
  const exp = EXPLICIT_TAG_RE.exec(baseName);
  if (exp) {
    const subjectId = exp[1].toUpperCase();
    const tag = exp[2].toUpperCase();
    const stimulusId = (exp[3] || 'DEFAULT').toUpperCase();
    const micId = exp[4] ? exp[4].toUpperCase() : null;
    const isBasal = tag === 'BASAL';
    return {
      recordId: ctx.norm,
      fileName: baseName,
      group: ctx.group,
      gender: ctx.gender,
      corpus: ctx.pathCorpus || 'EXPLICIT',
      subjectId,
      stimulusId,
      micId,
      sessionLabel: tag,
      sessionOrder: isBasal ? 1 : 2,
      pairKey: `EXPLICIT:${groupKey}:${subjectId}:${stimulusId}:${micId || '*'}`,
      roleHint: isBasal ? RECORD_ROLES.BASAL : RECORD_ROLES.POST,
      strategy: 'explicit-tag'
    };
  }

  return {
    recordId: ctx.norm,
    fileName: baseName,
    group: ctx.group,
    gender: ctx.gender,
    corpus: ctx.pathCorpus,
    subjectId: null,
    stimulusId: null,
    micId: null,
    sessionLabel: null,
    sessionOrder: null,
    pairKey: null,
    roleHint: RECORD_ROLES.UNPAIRED,
    strategy: 'none'
  };
}

/**
 * Describe de forma determinista y sin fabricar transcripciones inexistentes:
 * - qué alteración o condición clínica evalúa la grabación, y
 * - qué vocal, diptongo, consonante, letra, dígito o estímulo representa.
 *
 * @param {string|Object|null} input `recordId` o descriptor de `parseLibraryRecordDescriptor`
 * @param {string|null} [fileName=null]
 * @param {{ estimatedVowel?: string|null, group?: string|null, pathology?: string|null, vowel?: string|null, corpus?: string|null }} [extra={}]
 */
export function describeRecordingClinicalTarget(input, fileName = null, extra = {}) {
  const isDescriptorObj = input && typeof input === 'object' && ('recordId' in input || 'strategy' in input);
  const desc = isDescriptorObj
    ? input
    : parseLibraryRecordDescriptor(typeof input === 'string' ? input : '', fileName);
  const norm = normalizeRecordPath(desc?.recordId || (typeof input === 'string' ? input : ''));
  const baseName = extractBaseName(norm, fileName || desc?.fileName || null);
  const group = desc?.group || extra?.group || extractPathContext(norm).group || null;
  const pathologyRaw = String(desc?.pathology || extra?.pathology || '').toUpperCase();
  const corpus = desc?.corpus || extra?.corpus || null;
  const lowerPath = norm.toLowerCase();

  let alterationType = 'UNSPECIFIED';
  let alterationLabel = 'Sin diagnóstico registrado';
  let unitKind = null;
  let targetUnit = null;
  let targetUnitLabel = 'Sin unidad declarada';
  let wordContrast = null;

  const estRaw = typeof extra?.estimatedVowel === 'string' ? extra.estimatedVowel.trim() : '';
  const estimatedVowel = /^[AEIOUaeiou]$/.test(estRaw) ? estRaw.toLowerCase() : null;

  // 1. Mendeley UPC Perú: <fonema>_(omision|sustitucion|logrado)_<palabraObjetivo>_<producida>_<posicion>.wav
  const mendMatch = baseName.match(MENDELEY_PERU_FILE_RE);
  if (mendMatch || lowerPath.includes('mendeley_upc_peru')) {
    if (mendMatch) {
      const phoneme = mendMatch[1].toLowerCase();
      const proc = mendMatch[2].toLowerCase();
      const targetWord = mendMatch[3] || '';
      const producedWord = mendMatch[4] || '';
      const position = mendMatch[5] || '';

      if (proc === 'logrado' || lowerPath.includes('mendeley_upc_peru_logrado')) {
        alterationType = 'HEALTHY_CONTROL';
        alterationLabel = 'CONTROL SANO · LOGRADO (Perú)';
      } else if (proc === 'sustitucion') {
        alterationType = 'PHONOLOGICAL_SUBSTITUTION';
        alterationLabel = 'TRAST. FONOLÓGICO · SUSTITUCIÓN';
      } else {
        alterationType = 'PHONOLOGICAL_OMISSION';
        alterationLabel = 'TRAST. FONOLÓGICO · OMISIÓN';
      }

      if (/^[aeiouáéíóúü]$/.test(phoneme)) {
        unitKind = 'vocal';
        targetUnit = phoneme.toUpperCase();
        targetUnitLabel = `Vocal /${phoneme}/`;
      } else if (/^[aeiouáéíóúü]{2,3}$/.test(phoneme)) {
        unitKind = 'vocal';
        targetUnit = phoneme;
        targetUnitLabel = `Diptongo /${phoneme}/`;
      } else {
        unitKind = 'consonante';
        targetUnit = phoneme;
        targetUnitLabel = `Consonante /${phoneme}/`;
      }

      if (targetWord) {
        if (producedWord && producedWord !== targetWord) {
          wordContrast = `${targetWord} → ${producedWord}`;
        } else if (proc === 'omision' && !producedWord) {
          wordContrast = `${targetWord} → omisión`;
        } else {
          wordContrast = targetWord;
        }
        const posText = position ? ` · ${position}` : '';
        targetUnitLabel = `${targetUnitLabel} (${wordContrast}${posText})`;
      }
    } else {
      alterationType = lowerPath.includes('logrado') ? 'HEALTHY_CONTROL' : 'PHONOLOGICAL_DISORDER';
      alterationLabel =
        alterationType === 'HEALTHY_CONTROL'
          ? 'CONTROL SANO · LOGRADO (Perú)'
          : 'TRAST. FONÉTICO-FONOLÓGICO (Perú)';
      unitKind = 'habla';
      targetUnitLabel = 'Palabra/Fonema (Perú)';
    }
  } else {
    // 2. Vocales sostenidas / breves en español (Parkinson / Control sano / Carta vocálica)
    const vowel = (desc?.vowel || extra?.vowel || '').toUpperCase();
    if (/^[AEIOU]$/.test(vowel)) {
      unitKind = 'vocal';
      targetUnit = vowel;
      targetUnitLabel = `Vocal /${vowel.toLowerCase()}/`;
      if (pathologyRaw === 'PARKINSON' || lowerPath.includes('parkinson') || lowerPath.includes('audios_vowel_a_pd_argentina/')) {
        alterationType = 'PARKINSON';
        alterationLabel = 'PARKINSON (EP)';
      } else if (
        lowerPath.includes('/sanas/') ||
        lowerPath.includes('01_voces_sanas') ||
        pathologyRaw === 'CONTROL_SANO' ||
        corpus === 'VocES_Colombia' ||
        corpus === 'Audios_vowel_A_PD_noEP'
      ) {
        alterationType = 'HEALTHY_CONTROL';
        alterationLabel = corpus === 'VocES_Colombia' ? 'CONTROL SANO (VocES)' : 'CONTROL SANO';
      } else {
        alterationType = 'PATHOLOGIC';
        alterationLabel = pathologyRaw || 'VOZ PATOLÓGICA';
      }
    } else if (corpus === 'UA-Speech' || desc?.strategy === 'ua-speech-block' || lowerPath.includes('ua-speech')) {
      const isHealthy = group === '01_Hablantes_Sanos' || lowerPath.includes('01_hablantes_sanos');
      alterationType = isHealthy ? 'HEALTHY_CONTROL' : 'DYSARTHRIA';
      alterationLabel = isHealthy ? 'CONTROL SANO (UA-Speech)' : 'DISARTRIA (UA-Speech)';
      const stim = String(desc?.stimulusId || '').trim();
      const letterMatch = stim.match(/^L([A-Z])$/i);
      const digitMatch = stim.match(/^D(\d)$/i);
      if (letterMatch) {
        unitKind = 'letra';
        targetUnit = letterMatch[1].toUpperCase();
        targetUnitLabel = `Letra ${targetUnit} (UA-Speech)`;
      } else if (digitMatch) {
        unitKind = 'digito';
        targetUnit = digitMatch[1];
        targetUnitLabel = `Dígito ${targetUnit} (UA-Speech)`;
      } else if (stim) {
        unitKind = 'palabra';
        targetUnit = stim;
        targetUnitLabel = `Estímulo ${stim} (palabra EN; sin texto fonémico local)`;
      } else {
        unitKind = 'habla';
        targetUnitLabel = 'Habla aislada (UA-Speech)';
      }
    } else if (corpus === 'TORGO' || desc?.strategy === 'torgo-session' || desc?.strategy === 'torgo-single-session' || lowerPath.includes('torgo')) {
      const isHealthy = group === '01_Hablantes_Sanos' || lowerPath.includes('01_hablantes_sanos');
      alterationType = isHealthy ? 'HEALTHY_CONTROL' : 'DYSARTHRIA';
      alterationLabel = isHealthy ? 'CONTROL SANO (TORGO)' : 'DISARTRIA (TORGO)';
      const stim = String(desc?.stimulusId || '').trim();
      unitKind = 'enunciado';
      targetUnit = stim || null;
      targetUnitLabel = stim
        ? `Enunciado ${stim} (habla EN; sin texto fonémico local)`
        : 'Habla continua (TORGO; sin texto fonémico local)';
    } else if (lowerPath.includes('openslr_slr73_peru')) {
      alterationType = 'HEALTHY_CONTROL';
      alterationLabel = 'CONTROL SANO (OpenSLR Perú)';
      unitKind = 'habla';
      targetUnitLabel = 'Habla continua (ES-PE)';
    } else if (lowerPath.includes('sharvard_corpus')) {
      alterationType = 'HEALTHY_CONTROL';
      alterationLabel = 'CONTROL SANO (Sharvard ES)';
      unitKind = 'enunciado';
      targetUnitLabel = 'Enunciado (ES · Sharvard)';
    } else if (group === '02_Con_Disartria_Alteraciones' || group === '02_VOCES_PATOLOGICAS') {
      alterationType = 'PATHOLOGIC';
      alterationLabel = 'ALTERACIÓN VOCAL';
    } else if (group === '01_Hablantes_Sanos' || group === '01_VOCES_SANAS') {
      alterationType = 'HEALTHY_CONTROL';
      alterationLabel = 'CONTROL SANO';
    }
  }

  const acousticUnitLabel = estimatedVowel ? `Vocal est. /${estimatedVowel}/` : null;
  const displayUnit =
    acousticUnitLabel && unitKind !== 'vocal'
      ? `${targetUnitLabel} · ${acousticUnitLabel}`
      : targetUnitLabel;

  return {
    alterationType,
    alterationLabel,
    unitKind,
    targetUnit,
    targetUnitLabel,
    wordContrast,
    acousticVowelEstimate: estimatedVowel,
    acousticUnitLabel,
    displayUnit,
    compactBadge: `${alterationLabel} · ${displayUnit}`
  };
}

/**
 * Construye un índice O(1) en memoria de pares BASAL ↔ POST a partir del catálogo real.
 *
 * @param {Array<{ recordId: string, fileName?: string, group?: string }>} records
 */
export function buildPairIndex(records) {
  const byRecordId = new Map();
  const byPairKey = new Map();
  const bySpanishVowelBasals = new Map();
  const healthySpeechIndex = new Map();

  const pushMapBucket = (map, key, val) => {
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(val);
  };

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || !rec.recordId) continue;
    const desc = parseLibraryRecordDescriptor(rec.recordId, rec.fileName || null);
    if (!desc.group && rec.group) desc.group = rec.group;

    const item = { rec, desc };
    byRecordId.set(desc.recordId, item);

    if (desc.pairKey) {
      pushMapBucket(byPairKey, desc.pairKey, item);
    }

    if (desc.strategy === 'spanish-vowel-reference' && desc.sessionOrder === 1 && desc.vowel && desc.namespace) {
      pushMapBucket(bySpanishVowelBasals, `${desc.namespace}:VOCAL_${desc.vowel}`, item);
    }

    // Índice cruzado de controles sanos reales (UA-Speech, TORGO y Mendeley Perú Logrado)
    if (
      desc.group === '01_Hablantes_Sanos' &&
      (desc.corpus === 'UA-Speech' || desc.corpus === 'TORGO') &&
      desc.stimulusId
    ) {
      if (desc.gender && desc.micId) {
        pushMapBucket(healthySpeechIndex, `SPEECH:${desc.corpus}:${desc.gender}:${desc.stimulusId}:${desc.micId}`, item);
      }
      if (desc.gender) {
        pushMapBucket(healthySpeechIndex, `SPEECH:${desc.corpus}:${desc.gender}:${desc.stimulusId}`, item);
      }
      pushMapBucket(healthySpeechIndex, `SPEECH:${desc.corpus}:*:${desc.stimulusId}`, item);
    } else if (desc.strategy === 'mendeley-peru-reference' && desc.sessionOrder === 1 && desc.phoneme) {
      pushMapBucket(healthySpeechIndex, `MENDELEY_PE:${desc.phoneme}:${desc.targetWord || '*'}`, item);
    }
  }

  // Orden determinista dentro de cada par por sessionOrder ascendente y recordId lexicográfico
  for (const bucket of byPairKey.values()) {
    bucket.sort((a, b) => {
      const oa = a.desc.sessionOrder ?? 9999;
      const ob = b.desc.sessionOrder ?? 9999;
      if (oa !== ob) return oa - ob;
      return a.desc.recordId < b.desc.recordId ? -1 : a.desc.recordId > b.desc.recordId ? 1 : 0;
    });
  }
  for (const vBucket of bySpanishVowelBasals.values()) {
    vBucket.sort((a, b) => (a.desc.recordId < b.desc.recordId ? -1 : a.desc.recordId > b.desc.recordId ? 1 : 0));
  }
  for (const hBucket of healthySpeechIndex.values()) {
    hBucket.sort((a, b) => {
      const augA = a.desc.isAugmented ? 1 : 0;
      const augB = b.desc.isAugmented ? 1 : 0;
      if (augA !== augB) return augA - augB;
      const oa = a.desc.sessionOrder ?? 9999;
      const ob = b.desc.sessionOrder ?? 9999;
      if (oa !== ob) return oa - ob;
      return a.desc.recordId < b.desc.recordId ? -1 : a.desc.recordId > b.desc.recordId ? 1 : 0;
    });
  }

  function findHealthySpeechReference(desc) {
    if (!desc) return null;
    const keys = [];
    if (desc.strategy === 'mendeley-peru-reference') {
      if (desc.phoneme && desc.targetWord) {
        keys.push(`MENDELEY_PE:${desc.phoneme}:${desc.targetWord}`);
      }
    } else if (
      desc.group === '02_Con_Disartria_Alteraciones' &&
      (desc.corpus === 'UA-Speech' || desc.corpus === 'TORGO') &&
      desc.stimulusId
    ) {
      if (desc.gender && desc.micId) {
        keys.push(`SPEECH:${desc.corpus}:${desc.gender}:${desc.stimulusId}:${desc.micId}`);
      }
      if (desc.gender) {
        keys.push(`SPEECH:${desc.corpus}:${desc.gender}:${desc.stimulusId}`);
      }
      keys.push(`SPEECH:${desc.corpus}:*:${desc.stimulusId}`);
    }
    for (let k = 0; k < keys.length; k++) {
      const list = healthySpeechIndex.get(keys[k]);
      if (!list || list.length === 0) continue;
      for (let i = 0; i < list.length; i++) {
        const cand = list[i];
        if (cand.desc.recordId !== desc.recordId && cand.desc.group !== desc.group) {
          return cand;
        }
      }
    }
    return null;
  }

  function buildHealthySpeechMatchResult(desc, healthyRef) {
    if (
      !healthyRef ||
      healthyRef.desc.recordId === desc.recordId ||
      healthyRef.desc.group === desc.group ||
      healthyRef.desc.stimulusId !== desc.stimulusId
    ) {
      return null;
    }
    return {
      status: PAIRING_STATUS.MATCHED,
      role: RECORD_ROLES.POST,
      pairKey: desc.pairKey || `HEALTHY_REF:${desc.corpus}:${desc.stimulusId}`,
      comparisonScope: 'INTER_SUBJECT_HEALTHY_REFERENCE',
      pathology: desc.pathology || 'DISARTRIA',
      selectedRecordId: desc.recordId,
      basalRecordId: healthyRef.desc.recordId,
      postRecordId: desc.recordId,
      hasBasalMatch: true,
      postCandidatesCount: 0,
      descriptor: desc,
      basalDescriptor: healthyRef.desc,
      reasonCode: 'AUTO_PAIRED_HEALTHY_SPEECH_REF',
      message: `Referencia sana emparejada (${desc.corpus} · ${desc.stimulusId}): Control sano (${healthyRef.desc.subjectId || 'SANO'}) ↔ Alterada (${desc.subjectId || desc.fileName}).`
    };
  }

  /**
   * Resuelve determinísticamente la correspondencia BASAL real para un `recordId`.
   *
   * @param {string} recordId
   */
  function resolvePairForRecordInner(recordId) {
    const normId = normalizeRecordPath(recordId);
    const entry = byRecordId.get(normId);
    if (!entry) {
      return {
        status: PAIRING_STATUS.UNPAIRED,
        role: RECORD_ROLES.UNPAIRED,
        pairKey: null,
        selectedRecordId: normId,
        basalRecordId: null,
        postRecordId: null,
        hasBasalMatch: false,
        postCandidatesCount: 0,
        descriptor: parseLibraryRecordDescriptor(normId),
        basalDescriptor: null,
        reasonCode: 'RECORD_NOT_IN_INDEX',
        message: `El registro "${normId}" no existe en el índice actual de la biblioteca.`
      };
    }

    const { desc } = entry;
    if (!desc.pairKey || !Number.isFinite(desc.sessionOrder)) {
      if (desc.group === '02_Con_Disartria_Alteraciones' && desc.corpus === 'TORGO') {
        const healthyMatch = buildHealthySpeechMatchResult(desc, findHealthySpeechReference(desc));
        if (healthyMatch) return healthyMatch;
      }
      return {
        status: PAIRING_STATUS.UNPAIRED,
        role: RECORD_ROLES.UNPAIRED,
        pairKey: null,
        selectedRecordId: desc.recordId,
        basalRecordId: null,
        postRecordId: null,
        hasBasalMatch: false,
        postCandidatesCount: 0,
        descriptor: desc,
        basalDescriptor: null,
        reasonCode: 'NO_PAIR_IDENTIFIER',
        message:
          desc.strategy === 'torgo-single-session'
            ? `El registro "${desc.fileName}" (${desc.subjectId}) pertenece a una sesión única sin bloque BASAL/POST correlativo. No se reutilizan referencias anteriores.`
            : `El registro "${desc.fileName}" no posee identificador correlativo BASAL/POST. No se inventan ni reutilizan referencias.`
      };
    }

    const bucket = byPairKey.get(desc.pairKey) || [];

    // Estrategia específica: Mendeley UPC Perú (Logrado sano ↔ Omisión/Sustitución del mismo fonema/palabra)
    if (desc.strategy === 'mendeley-peru-reference') {
      if (desc.sessionOrder === 1) {
        const postCount = bucket.filter(
          (b) => b.desc.recordId !== desc.recordId && b.desc.sessionOrder === 2
        ).length;
        return {
          status: PAIRING_STATUS.IS_BASAL,
          role: RECORD_ROLES.BASAL,
          pairKey: desc.pairKey,
          comparisonScope: 'INTER_SUBJECT_HEALTHY_REFERENCE',
          selectedRecordId: desc.recordId,
          basalRecordId: null,
          postRecordId: null,
          hasBasalMatch: false,
          postCandidatesCount: postCount,
          descriptor: desc,
          basalDescriptor: null,
          reasonCode: 'SELECTED_IS_BASAL',
          message:
            postCount > 0
              ? `Referencia sana Mendeley Perú (${desc.stimulusId}). Seleccione un registro con alteración equivalente (${postCount} disponibles) para comparación automática.`
              : `Referencia sana Mendeley Perú (${desc.stimulusId}) sin muestras alteradas equivalentes en la biblioteca.`
        };
      }

      const mendeleyMatch = buildHealthySpeechMatchResult(desc, findHealthySpeechReference(desc));
      if (mendeleyMatch) return mendeleyMatch;

      return {
        status: PAIRING_STATUS.NO_BASAL_MATCH,
        role: RECORD_ROLES.POST,
        pairKey: desc.pairKey,
        comparisonScope: 'INTER_SUBJECT_HEALTHY_REFERENCE',
        pathology: desc.pathology || null,
        selectedRecordId: desc.recordId,
        basalRecordId: null,
        postRecordId: desc.recordId,
        hasBasalMatch: false,
        postCandidatesCount: 0,
        descriptor: desc,
        basalDescriptor: null,
        reasonCode: 'MISSING_HEALTHY_CONTROL_REF',
        message: `No existe toma sana equivalente en Mendeley Perú Logrado para "${desc.fileName}" (${desc.stimulusId}). No se cruzan fonemas distintos.`
      };
    }

    // Estrategia específica: Biblioteca de vocales en español (BASAL sano ↔ ALTERADO de la misma vocal)
    if (desc.strategy === 'spanish-vowel-reference') {
      if (desc.sessionOrder === 1) {
        const postCount = bucket.filter(
          (b) => b.desc.recordId !== desc.recordId && b.desc.sessionOrder === 2
        ).length;
        return {
          status: PAIRING_STATUS.IS_BASAL,
          role: RECORD_ROLES.BASAL,
          pairKey: desc.pairKey,
          comparisonScope: 'INTER_SUBJECT_VOWEL_REFERENCE',
          vowel: desc.vowel,
          pathology: null,
          selectedRecordId: desc.recordId,
          basalRecordId: null,
          postRecordId: null,
          hasBasalMatch: false,
          postCandidatesCount: postCount,
          descriptor: desc,
          basalDescriptor: null,
          reasonCode: 'SELECTED_IS_BASAL',
          message:
            postCount > 0
              ? `Referencia BASAL sana (/${desc.vowel}/ · ${desc.subjectId} · ${desc.corpus}). Seleccione un registro alterado de la misma vocal (${postCount} disponibles) para comparación automática.`
              : `Referencia BASAL sana (/${desc.vowel}/ · ${desc.subjectId} · ${desc.corpus}) sin registros alterados de la misma vocal en la biblioteca.`
        };
      }

      // Registro alterado (sessionOrder === 2): buscar BASAL sana real de la MISMA vocal (y mismo corpus prioritario)
      const sameCorpusBasals = bucket.filter(
        (b) => b.desc.sessionOrder === 1 && b.desc.recordId !== desc.recordId && b.desc.vowel === desc.vowel
      );
      let vowelBasal = null;
      if (sameCorpusBasals.length > 0) {
        if (Number.isFinite(desc.slotId)) {
          vowelBasal =
            sameCorpusBasals.find((b) => b.desc.slotId === desc.slotId) ||
            sameCorpusBasals[(Math.max(0, desc.slotId - 1)) % sameCorpusBasals.length];
        } else {
          vowelBasal = sameCorpusBasals[0];
        }
      } else if (desc.corpus !== 'Audios_vowel_A_PD' && desc.namespace && desc.vowel) {
        const fallbackBasals = (bySpanishVowelBasals.get(`${desc.namespace}:VOCAL_${desc.vowel}`) || []).filter(
          (b) => b.desc.recordId !== desc.recordId && b.desc.vowel === desc.vowel
        );
        vowelBasal = fallbackBasals[0] || null;
      }

      if (!vowelBasal) {
        return {
          status: PAIRING_STATUS.NO_BASAL_MATCH,
          role: RECORD_ROLES.POST,
          pairKey: desc.pairKey,
          comparisonScope: 'INTER_SUBJECT_VOWEL_REFERENCE',
          vowel: desc.vowel,
          pathology: desc.pathology || null,
          selectedRecordId: desc.recordId,
          basalRecordId: null,
          postRecordId: desc.recordId,
          hasBasalMatch: false,
          postCandidatesCount: 0,
          descriptor: desc,
          basalDescriptor: null,
          reasonCode: 'MISSING_VOWEL_BASAL',
          message: `No existe referencia BASAL sana de la vocal /${desc.vowel}/ para "${desc.fileName}". No se cruzan vocales distintas ni se inventan referencias.`
        };
      }

      if (
        vowelBasal.desc.recordId === desc.recordId ||
        vowelBasal.desc.vowel !== desc.vowel ||
        vowelBasal.desc.stimulusId !== desc.stimulusId ||
        vowelBasal.desc.sessionOrder !== 1
      ) {
        return {
          status: PAIRING_STATUS.INVALID_SELF_MATCH,
          role: RECORD_ROLES.UNPAIRED,
          pairKey: desc.pairKey,
          comparisonScope: 'INTER_SUBJECT_VOWEL_REFERENCE',
          vowel: desc.vowel,
          pathology: desc.pathology || null,
          selectedRecordId: desc.recordId,
          basalRecordId: null,
          postRecordId: null,
          hasBasalMatch: false,
          postCandidatesCount: 0,
          descriptor: desc,
          basalDescriptor: null,
          reasonCode: 'SAME_RECORD_BLOCKED',
          message: `Emparejamiento vocálico bloqueado por seguridad de identidad para "${desc.fileName}".`
        };
      }

      return {
        status: PAIRING_STATUS.MATCHED,
        role: RECORD_ROLES.POST,
        pairKey: desc.pairKey,
        comparisonScope: 'INTER_SUBJECT_VOWEL_REFERENCE',
        vowel: desc.vowel,
        pathology: desc.pathology || null,
        selectedRecordId: desc.recordId,
        basalRecordId: vowelBasal.desc.recordId,
        postRecordId: desc.recordId,
        hasBasalMatch: true,
        postCandidatesCount: 0,
        descriptor: desc,
        basalDescriptor: vowelBasal.desc,
        reasonCode: 'AUTO_PAIRED_VOWEL_REF',
        message: `Par vocálico verificado (/${desc.vowel}/ · ${desc.corpus}): BASAL sano (${vowelBasal.desc.subjectId}) ↔ ALTERADO (${desc.subjectId}${desc.pathology ? ` · ${desc.pathology}` : ''}).`
      };
    }

    // Determinar cuál es la toma BASAL real del grupo
    let basalCandidate = null;
    if (desc.strategy === 'ua-speech-block' || desc.strategy === 'explicit-tag') {
      // Estricto: en UA-Speech y etiquetas explícitas, la BASAL real es estrictamente B1 / BASAL (sessionOrder === 1)
      basalCandidate = bucket.find((b) => b.desc.sessionOrder === 1) || null;
    } else if (desc.strategy === 'torgo-session') {
      // En TORGO: la sesión más temprana estrictamente menor (S01 preferida; S02 si el sujeto inicia en S02 como FC02)
      const earliest = bucket[0] || null;
      if (earliest && earliest.desc.sessionOrder < desc.sessionOrder) {
        basalCandidate = earliest;
      } else if (earliest && earliest.desc.recordId === desc.recordId) {
        basalCandidate = earliest;
      }
    }

    // Caso 1: El registro seleccionado ES la toma BASAL
    const isEarliestInBucket =
      bucket.length > 0 &&
      bucket[0].desc.recordId === desc.recordId &&
      (desc.sessionOrder === 1 || desc.strategy === 'torgo-session');

    if (desc.sessionOrder === 1 || isEarliestInBucket) {
      if (
        desc.group === '02_Con_Disartria_Alteraciones' &&
        (desc.corpus === 'UA-Speech' || desc.corpus === 'TORGO')
      ) {
        const healthyMatch = buildHealthySpeechMatchResult(desc, findHealthySpeechReference(desc));
        if (healthyMatch) return healthyMatch;
      }
      const postCount = bucket.filter(
        (b) => b.desc.recordId !== desc.recordId && (b.desc.sessionOrder ?? 0) > desc.sessionOrder
      ).length;
      return {
        status: PAIRING_STATUS.IS_BASAL,
        role: RECORD_ROLES.BASAL,
        pairKey: desc.pairKey,
        selectedRecordId: desc.recordId,
        basalRecordId: null,
        postRecordId: null,
        hasBasalMatch: false,
        postCandidatesCount: postCount,
        descriptor: desc,
        basalDescriptor: null,
        reasonCode: 'SELECTED_IS_BASAL',
        message:
          postCount > 0
            ? `Registro BASAL (${desc.sessionLabel} · ${desc.subjectId} · ${desc.stimulusId}). Seleccione un registro POST posterior del mismo par (${postCount} disponibles) para vinculación automática.`
            : `Registro BASAL (${desc.sessionLabel} · ${desc.subjectId} · ${desc.stimulusId}) sin tomas POST posteriores en la biblioteca.`
      };
    }

    // Caso 2: El registro seleccionado es POST (B2/B3 o S02/S03) pero NO existe BASAL real
    if (!basalCandidate) {
      if (
        desc.group === '02_Con_Disartria_Alteraciones' &&
        (desc.corpus === 'UA-Speech' || desc.corpus === 'TORGO')
      ) {
        const healthyMatch = buildHealthySpeechMatchResult(desc, findHealthySpeechReference(desc));
        if (healthyMatch) return healthyMatch;
      }
      return {
        status: PAIRING_STATUS.NO_BASAL_MATCH,
        role: RECORD_ROLES.POST,
        pairKey: desc.pairKey,
        selectedRecordId: desc.recordId,
        basalRecordId: null,
        postRecordId: desc.recordId,
        hasBasalMatch: false,
        postCandidatesCount: 0,
        descriptor: desc,
        basalDescriptor: null,
        reasonCode: 'MISSING_BASAL_SESSION',
        message: `No existe toma BASAL real correspondiente para "${desc.fileName}" (${desc.subjectId} · ${desc.stimulusId} · ${desc.micId || '--'}). No se reutilizan registros anteriores ni se inventan referencias.`
      };
    }

    // Guarda estricta: jamás emparejar una grabación consigo misma ni con distinto sujeto/estímulo/micrófono
    if (
      basalCandidate.desc.recordId === desc.recordId ||
      basalCandidate.desc.subjectId !== desc.subjectId ||
      basalCandidate.desc.stimulusId !== desc.stimulusId ||
      basalCandidate.desc.micId !== desc.micId ||
      basalCandidate.desc.group !== desc.group ||
      !(basalCandidate.desc.sessionOrder < desc.sessionOrder)
    ) {
      return {
        status: PAIRING_STATUS.INVALID_SELF_MATCH,
        role: RECORD_ROLES.UNPAIRED,
        pairKey: desc.pairKey,
        selectedRecordId: desc.recordId,
        basalRecordId: null,
        postRecordId: null,
        hasBasalMatch: false,
        postCandidatesCount: 0,
        descriptor: desc,
        basalDescriptor: null,
        reasonCode: 'SAME_RECORD_BLOCKED',
        message: `Emparejamiento bloqueado por seguridad de identidad para "${desc.fileName}".`
      };
    }

    // Caso 3: Emparejamiento real BASAL ↔ POST verificado
    return {
      status: PAIRING_STATUS.MATCHED,
      role: RECORD_ROLES.POST,
      pairKey: desc.pairKey,
      selectedRecordId: desc.recordId,
      basalRecordId: basalCandidate.desc.recordId,
      postRecordId: desc.recordId,
      hasBasalMatch: true,
      postCandidatesCount: 0,
      descriptor: desc,
      basalDescriptor: basalCandidate.desc,
      reasonCode: 'AUTO_PAIRED',
      message: `Par BASAL/POST verificado (${desc.subjectId} · ${desc.stimulusId} · ${desc.micId || '--'}): ${basalCandidate.desc.sessionLabel} → ${desc.sessionLabel}.`
    };
  }

  function resolvePairForRecord(recordId) {
    const resolved = resolvePairForRecordInner(recordId);
    if (!resolved || typeof resolved !== 'object') return resolved;
    const clinicalTarget = describeRecordingClinicalTarget(resolved.descriptor || recordId);
    const basalClinicalTarget = resolved.basalDescriptor
      ? describeRecordingClinicalTarget(resolved.basalDescriptor)
      : null;
    return {
      ...resolved,
      clinicalTarget,
      basalClinicalTarget
    };
  }

  return {
    byRecordId,
    byPairKey,
    resolvePairForRecord
  };
}

/**
 * Validación científica completa de un par BASAL/POST antes o después del análisis DSP.
 * Comprueba identidad, sujeto, estímulo/vocal y calidad sin alterar métricas DSP ni inventar datos.
 *
 * @param {{
 *   basalRecordId?: string|null,
 *   postRecordId?: string|null,
 *   basalCanonical?: Object|null,
 *   postCanonical?: Object|null,
 *   basalSnapshot?: Object|null,
 *   postSnapshot?: Object|null,
 *   pairMeta?: Object|null
 * }} input
 */
export function validateBasalPostPair(input = {}) {
  const {
    basalRecordId = null,
    postRecordId = null,
    basalCanonical = null,
    postCanonical = null,
    basalSnapshot = null,
    postSnapshot = null,
    pairMeta = null
  } = input;

  const blockingCodes = [];
  const warnings = [];
  const pushBlock = (code, message) => {
    if (!blockingCodes.includes(code)) blockingCodes.push(code);
    warnings.push({ code, severity: 'ERROR', message });
  };
  const pushWarn = (code, message) => {
    warnings.push({ code, severity: 'WARN', message });
  };

  // 1. Identidad: jamás comparar una muestra consigo misma
  const normB = normalizeRecordPath(
    basalRecordId || basalCanonical?.metadata?.recordId || basalSnapshot?.provenance?.recordId || ''
  );
  const normP = normalizeRecordPath(
    postRecordId || postCanonical?.metadata?.recordId || postSnapshot?.provenance?.recordId || ''
  );
  if (!normB || !normP) {
    pushBlock('MISSING_PAIR_RECORD', 'Falta el identificador de registro BASAL o POST.');
  } else if (normB === normP) {
    pushBlock('SAME_RECORDING', `Bloqueado: no se puede comparar la muestra "${normP}" consigo misma.`);
  }

  const audioIdB = basalCanonical?.audioId || basalSnapshot?.provenance?.audioId || null;
  const audioIdP = postCanonical?.audioId || postSnapshot?.provenance?.audioId || null;
  if (audioIdB && audioIdP && audioIdB === audioIdP) {
    pushBlock('SAME_RECORDING', `Bloqueado: mismo audioId (${audioIdP}) en BASAL y POST.`);
  }

  const chkB = basalCanonical?.checksum || basalSnapshot?.provenance?.checksum || null;
  const chkP = postCanonical?.checksum || postSnapshot?.provenance?.checksum || null;
  if (chkB && chkP && chkB === chkP) {
    pushBlock('IDENTICAL_AUDIO_BINARY', 'Los archivos BASAL y POST tienen exactamente el mismo checksum binario.');
  }

  // 2. Sujeto: debe coincidir exactamente en comparaciones intra-sujeto;
  // en comparaciones inter-sujeto de referencia vocálica sana ↔ patológica, se registra como aviso informativo.
  const isInterSubjectRef = isInterSubjectReferenceScope(pairMeta?.comparisonScope);
  const subjB = (
    basalCanonical?.metadata?.subjectId ||
    basalSnapshot?.provenance?.subjectId ||
    pairMeta?.basalDescriptor?.subjectId ||
    ''
  ).trim().toUpperCase();
  const subjP = (
    postCanonical?.metadata?.subjectId ||
    postSnapshot?.provenance?.subjectId ||
    pairMeta?.descriptor?.subjectId ||
    ''
  ).trim().toUpperCase();
  if (subjB && subjP && subjB !== subjP) {
    if (isInterSubjectRef) {
      pushWarn(
        'INTER_SUBJECT_REFERENCE',
        `Comparación inter-sujeto contra control sano: REF. SANA "${subjB}" ↔ ALTERADA "${subjP}".`
      );
    } else {
      pushBlock('SUBJECT_MISMATCH', `Sujeto incompatible: BASAL="${subjB}" vs POST="${subjP}".`);
    }
  }

  // 3. Estímulo y vocal (estrictamente coincidente)
  const vowelB = pairMeta?.basalDescriptor?.vowel || null;
  const vowelP = pairMeta?.descriptor?.vowel || null;
  if (vowelB && vowelP && vowelB !== vowelP) {
    pushBlock('VOWEL_TARGET_MISMATCH', `Vocal objetivo incompatible: BASAL="/${vowelB}/" vs ALTERADO="/${vowelP}/".`);
  }
  const stimB = pairMeta?.basalDescriptor?.stimulusId || null;
  const stimP = pairMeta?.descriptor?.stimulusId || null;
  if (stimB && stimP && stimB !== stimP) {
    pushBlock('STIMULUS_MISMATCH', `Estímulo incompatible: BASAL="${stimB}" vs POST="${stimP}".`);
  }

  const micB = pairMeta?.basalDescriptor?.micId || null;
  const micP = pairMeta?.descriptor?.micId || null;
  if (micB && micP && micB !== micP) {
    pushWarn('MIC_MISMATCH', `Micrófono distinto entre BASAL (${micB}) y POST (${micP}).`);
  }

  const f1B = basalSnapshot?.formants?.f1Hz ?? null;
  const f2B = basalSnapshot?.formants?.f2Hz ?? null;
  const f1P = postSnapshot?.formants?.f1Hz ?? null;
  const f2P = postSnapshot?.formants?.f2Hz ?? null;
  if (
    Number.isFinite(f1B) &&
    Number.isFinite(f1P) &&
    Number.isFinite(f2B) &&
    Number.isFinite(f2P)
  ) {
    const df1 = Math.abs(f1P - f1B);
    const df2 = Math.abs(f2P - f2B);
    if (df1 > 180 || df2 > 420) {
      pushWarn(
        'VOWEL_MISMATCH',
        `Diferencia formántica elevada entre BASAL y POST (|ΔF1|=${Math.round(df1)} Hz, |ΔF2|=${Math.round(df2)} Hz).`
      );
    }
  }

  // 4. Calidad de señal (sin inventar ni sustituir valores)
  const checkQuality = (label, canon, snap) => {
    if (canon?.quality?.isSilent) {
      pushWarn(`${label}_SILENT`, `${label}: señal silenciosa detectada.`);
    }
    if (canon?.quality?.hasSaturation || snap?.quality?.hasClipping) {
      pushWarn(`${label}_CLIPPING`, `${label}: saturación/clipping presente en la grabación original.`);
    }
    if (snap?.quality?.grade === 'INVALID') {
      pushWarn(`${label}_LOW_QUALITY`, `${label}: análisis con grado INVÁLIDO (métricas no concluyentes; no se inventan valores).`);
    }
  };
  checkQuality('BASAL', basalCanonical, basalSnapshot);
  checkQuality('POST', postCanonical, postSnapshot);

  return {
    validForComparison: blockingCodes.length === 0,
    blockingCodes,
    warnings,
    identity: {
      basalRecordId: normB || null,
      postRecordId: normP || null,
      subjectId: subjP || subjB || null,
      stimulusId: stimP || stimB || null,
      micId: micP || micB || null,
      pairKey: pairMeta?.pairKey || null
    }
  };
}

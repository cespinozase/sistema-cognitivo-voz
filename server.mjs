/**
 * Servidor HTTP local sin dependencias externas para SISTEMA_COGNITIVO_VOZ.
 * - Garantiza contexto seguro (http://localhost:8080), MIME estricto UTF-8 para ES Modules / AudioWorklet / Workers
 *   y Cache-Control: no-store para evitar caché obsoleta en desarrollo.
 * - Expone una API de solo lectura `/api/db/*` sobre la carpeta local `data base/` (si existe),
 *   con indexación en memoria, filtrado por subcarpeta/búsqueda, paginación y lectura diferida de cabeceras WAV
 *   para escalar sin bloquear ante catálogos de cientos de miles de grabaciones.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPairIndex, PAIRING_STATUS, RECORD_ROLES } from './js/audio/basalPostLinker.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.wave': 'audio/wav',
  '.aif': 'audio/aiff',
  '.aiff': 'audio/aiff',
  '.aifc': 'audio/aiff',
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.webm': 'audio/webm',
  '.md': 'text/markdown; charset=utf-8',
  '.praat': 'text/plain; charset=utf-8'
};

const AUDIO_EXTENSIONS = new Set([
  '.wav',
  '.wave',
  '.aif',
  '.aiff',
  '.aifc',
  '.flac',
  '.mp3',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.webm'
]);

const EXT_TO_DECLARED_FORMAT = {
  '.wav': 'wav-pcm',
  '.wave': 'wav-pcm',
  '.aif': 'aiff',
  '.aiff': 'aiff',
  '.aifc': 'aiff',
  '.flac': 'flac',
  '.mp3': 'mp3',
  '.m4a': 'm4a-aac',
  '.aac': 'm4a-aac',
  '.ogg': 'ogg-vorbis',
  '.opus': 'ogg-opus',
  '.webm': 'webm-opus'
};

const DB_CANDIDATE_DIRS = ['data base', 'database'];
const MAX_PAGE_LIMIT = 100;
const DEFAULT_PAGE_LIMIT = 50;
const MAX_HEADER_CACHE = 4000;

/** @type {{
 *   builtAt: number,
 *   rootDir: string|null,
 *   rootFolder: string|null,
 *   records: Array<{ recordId: string, group: string, fileName: string, subjectId: string|null, ext: string, searchKey: string, fullPath: string }>,
 *   recordById: Map<string, { recordId: string, group: string, fileName: string, subjectId: string|null, ext: string, searchKey: string, fullPath: string }>,
 *   groups: Array<{ id: string, label: string, count: number }>
 * } | null} */
let dbIndex = null;
let dbIndexPromise = null;
const headerMetaCache = new Map();

const EXCLUDED_TOP_DIRS = new Set([
  '04_BASES_ORIGINALES',
  '05_METADATOS',
  '06_DOCUMENTACION',
  '07_INVENTARIO',
  '08_REPORTES'
]);

function extractSubjectId(fileName) {
  if (!fileName || fileName.startsWith('.')) return null;
  // Audios_vowel_A_PD Argentina: 101A.wav / Audios_vowel_A_PD_101A.wav (EP) y 201A.wav / Audios_vowel_A_PD_201A.wav (noEP)
  const arPdMatch = /^(?:Audios_vowel_A_PD_)?(\d{3})[AEIOU]\.[^.]+$/i.exec(fileName);
  if (arPdMatch) {
    const num = Number.parseInt(arPdMatch[1], 10);
    return num >= 200 ? `AR_NOEP_${arPdMatch[1]}` : `AR_EP_${arPdMatch[1]}`;
  }

  // VocES Colombia: 0_099_03.wav / VocES_0_099_03.wav -> VOCES_0_099
  const vocesMatch = /^(?:VocES_)?(\d+_\d+)_\d+\.[^.]+$/i.exec(fileName);
  if (vocesMatch) return `VOCES_${vocesMatch[1]}`;

  // Ejemplo: wav_headMic_MC04S01_0652.wav -> MC04 ; wav_arrayMic_F01_0001.wav -> F01
  const micMatch = /(?:^|_)(?:headMic|arrayMic)_([A-Za-z]{1,4}\d{1,4})/i.exec(fileName);
  if (micMatch) return micMatch[1].toUpperCase();

  // Ejemplo: CF02_B1_C10_M2.wav -> CF02 ; F02_B1_C10_M2.wav -> F02
  const prefixMatch = /^([A-Za-z]{1,4}\d{1,4})(?:[_\-.]|$)/.exec(fileName);
  if (prefixMatch) return prefixMatch[1].toUpperCase();

  return null;
}

function formatGroupLabel(groupId) {
  if (groupId === 'raiz') return 'Raíz';
  const parts = groupId.split('/');
  const cleanPart = (seg) => seg.replace(/^\d+_/, '').replace(/_/g, ' ');
  if (parts.length === 1) {
    return cleanPart(parts[0]);
  }
  return `${cleanPart(parts[0])} · ${parts.slice(1).map(cleanPart).join(' · ')}`;
}

async function detectDatabaseRoot() {
  for (const dirName of DB_CANDIDATE_DIRS) {
    const candidate = path.resolve(__dirname, dirName);
    try {
      const st = await fs.stat(candidate);
      if (st.isDirectory()) {
        return { rootDir: candidate, rootFolder: dirName };
      }
    } catch {
      // Continuar con el siguiente candidato
    }
  }
  return { rootDir: null, rootFolder: null };
}

async function scanDirectoryRecursive(dirPath, rootDir, groupId, outRecords) {
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  // Orden lexicográfico determinista por carpeta
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      await scanDirectoryRecursive(fullPath, rootDir, groupId, outRecords);
      continue;
    }
    if (!entry.isFile()) continue;

    const ext = path.extname(entry.name).toLowerCase();
    if (!AUDIO_EXTENSIONS.has(ext)) continue;

    const relPosix = path.relative(rootDir, fullPath).split(path.sep).join('/');
    const subjectId = extractSubjectId(entry.name);
    const searchKey = `${relPosix} ${subjectId || ''} ${groupId}`.toLowerCase();

    outRecords.push({
      recordId: relPosix,
      group: groupId,
      fileName: entry.name,
      subjectId,
      ext,
      searchKey,
      fullPath
    });
  }
}

async function buildDatabaseIndex() {
  const { rootDir, rootFolder } = await detectDatabaseRoot();
  headerMetaCache.clear();

  if (!rootDir) {
    return {
      builtAt: Date.now(),
      rootDir: null,
      rootFolder: null,
      records: [],
      recordById: new Map(),
      groups: []
    };
  }

  let topEntries = [];
  try {
    topEntries = await fs.readdir(rootDir, { withFileTypes: true });
  } catch {
    return {
      builtAt: Date.now(),
      rootDir,
      rootFolder,
      records: [],
      recordById: new Map(),
      groups: []
    };
  }

  topEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const records = [];
  const groupCounts = new Map();

  // Archivos sueltos directamente en la raíz de `data base/`
  for (let i = 0; i < topEntries.length; i++) {
    const entry = topEntries[i];
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!AUDIO_EXTENSIONS.has(ext)) continue;
    const fullPath = path.join(rootDir, entry.name);
    const subjectId = extractSubjectId(entry.name);
    const groupId = 'raiz';
    records.push({
      recordId: entry.name,
      group: groupId,
      fileName: entry.name,
      subjectId,
      ext,
      searchKey: `${entry.name} ${subjectId || ''} ${groupId}`.toLowerCase(),
      fullPath
    });
    groupCounts.set(groupId, (groupCounts.get(groupId) || 0) + 1);
  }

  // Subcarpetas inmediatas (excluyendo archivos/respaldos/documentación para evitar duplicados)
  for (let i = 0; i < topEntries.length; i++) {
    const entry = topEntries[i];
    if (!entry.isDirectory()) continue;
    if (EXCLUDED_TOP_DIRS.has(entry.name)) continue;
    const groupId = entry.name;
    const beforeLen = records.length;
    await scanDirectoryRecursive(path.join(rootDir, entry.name), rootDir, groupId, records);
    const added = records.length - beforeLen;
    if (added > 0) {
      groupCounts.set(groupId, (groupCounts.get(groupId) || 0) + added);
      // Agregar subgrupos jerárquicos hasta nivel 3 (Grupo / Corpus / Género) sin inundar por hablante
      const subCounts = new Map();
      for (let k = beforeLen; k < records.length; k++) {
        const segs = records[k].recordId.split('/');
        // segs = [Grupo, Corpus, Genero, Hablante?, Archivo]
        if (segs.length >= 4) {
          const cat3 = `${segs[0]}/${segs[1]}/${segs[2]}`;
          subCounts.set(cat3, (subCounts.get(cat3) || 0) + 1);
        } else if (segs.length === 3 && segs[1] !== 'Sin_Clasificar') {
          const cat2 = `${segs[0]}/${segs[1]}`;
          subCounts.set(cat2, (subCounts.get(cat2) || 0) + 1);
        }
      }
      const sortedSubs = Array.from(subCounts.entries()).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      for (let s = 0; s < sortedSubs.length; s++) {
        groupCounts.set(sortedSubs[s][0], sortedSubs[s][1]);
      }
    }
  }

  const recordById = new Map();
  for (let i = 0; i < records.length; i++) {
    recordById.set(records[i].recordId, records[i]);
  }

  // Índice determinista O(1) de correspondencia real BASAL ↔ POST (sin alterar archivos originales)
  const pairIndex = buildPairIndex(records);
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const resolved = pairIndex.resolvePairForRecord(rec.recordId);
    rec.pairStatus = resolved.status;
    rec.pairRole = resolved.role;
    rec.pairKey = resolved.pairKey;
    rec.pairedBasalId = resolved.basalRecordId;
    rec.hasBasalMatch = Boolean(resolved.hasBasalMatch);
    rec.sessionLabel = resolved.descriptor?.sessionLabel || null;
    rec.stimulusId = resolved.descriptor?.stimulusId || null;
    rec.micId = resolved.descriptor?.micId || null;
    rec.corpus = resolved.descriptor?.corpus || null;
    rec.comparisonScope = resolved.comparisonScope || null;
    rec.alterationType = resolved.clinicalTarget?.alterationType || null;
    rec.alterationLabel = resolved.clinicalTarget?.alterationLabel || null;
    rec.unitKind = resolved.clinicalTarget?.unitKind || null;
    rec.targetUnit = resolved.clinicalTarget?.targetUnit || null;
    rec.targetUnitLabel = resolved.clinicalTarget?.targetUnitLabel || null;
    if (resolved.vowel) rec.searchKey += ` vocal_${resolved.vowel.toLowerCase()}`;
    if (resolved.pathology) rec.searchKey += ` ${resolved.pathology.toLowerCase()} patologica alterada`;
    if (resolved.clinicalTarget?.alterationLabel) {
      rec.searchKey += ` ${resolved.clinicalTarget.alterationLabel.toLowerCase()}`;
    }
    if (resolved.clinicalTarget?.targetUnitLabel) {
      rec.searchKey += ` ${resolved.clinicalTarget.targetUnitLabel.toLowerCase()}`;
    }
    if (resolved.clinicalTarget?.unitKind) {
      rec.searchKey += ` ${resolved.clinicalTarget.unitKind.toLowerCase()}`;
    }
    if (rec.pairRole === RECORD_ROLES.POST && rec.hasBasalMatch) {
      rec.searchKey += ' post paired vinculable alterada';
    } else if (rec.pairRole === RECORD_ROLES.BASAL) {
      rec.searchKey += ' basal referencia sana';
    }
  }

  const groups = Array.from(groupCounts.entries()).map(([id, count]) => ({
    id,
    label: formatGroupLabel(id),
    count
  }));

  return {
    builtAt: Date.now(),
    rootDir,
    rootFolder,
    records,
    recordById,
    pairIndex,
    groups
  };
}

async function getDatabaseIndex(forceRefresh = false) {
  if (!forceRefresh && dbIndex) return dbIndex;
  if (!forceRefresh && dbIndexPromise) return dbIndexPromise;

  dbIndexPromise = buildDatabaseIndex()
    .then((idx) => {
      dbIndex = idx;
      dbIndexPromise = null;
      return idx;
    })
    .catch((err) => {
      dbIndexPromise = null;
      throw err;
    });

  return dbIndexPromise;
}

function parseWavHeaderQuick(buf, fileSize) {
  if (!buf || buf.byteLength < 12) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let audioFormat = null;
  let channelCount = null;
  let sampleRate = null;
  let byteRate = null;
  let blockAlign = null;
  let bitsPerSample = null;
  let dataSize = null;

  while (offset + 8 <= buf.byteLength) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === 'fmt ' && dataStart + 16 <= buf.byteLength) {
      audioFormat = buf.readUInt16LE(dataStart);
      channelCount = buf.readUInt16LE(dataStart + 2);
      sampleRate = buf.readUInt32LE(dataStart + 4);
      byteRate = buf.readUInt32LE(dataStart + 8);
      blockAlign = buf.readUInt16LE(dataStart + 12);
      bitsPerSample = buf.readUInt16LE(dataStart + 14);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
      break;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    offset = dataStart + paddedSize;
    if (paddedSize === 0) break;
  }

  let format = 'wav-pcm';
  if (audioFormat === 3) format = 'wav-float';

  let durationSeconds = null;
  if (dataSize !== null && dataSize > 0) {
    if (byteRate && byteRate > 0) {
      durationSeconds = dataSize / byteRate;
    } else if (sampleRate && blockAlign && blockAlign > 0) {
      durationSeconds = dataSize / (sampleRate * blockAlign);
    }
  } else if (fileSize > 44 && byteRate && byteRate > 0) {
    // Si el chunk data estaba más allá de los primeros bytes leídos, estimar por tamaño de archivo
    durationSeconds = Math.max(0, (fileSize - 44) / byteRate);
  }

  return {
    format,
    sampleRate: sampleRate && sampleRate > 0 ? sampleRate : null,
    channelCount: channelCount && channelCount > 0 ? channelCount : null,
    bitDepth: bitsPerSample && bitsPerSample > 0 ? bitsPerSample : null,
    durationSeconds:
      Number.isFinite(durationSeconds) && durationSeconds > 0
        ? Math.round(durationSeconds * 1000) / 1000
        : null
  };
}

async function inspectRecordMetadata(entry) {
  const cached = headerMetaCache.get(entry.recordId);
  if (cached) return cached;

  let stat = null;
  let wavInfo = null;
  try {
    stat = await fs.stat(entry.fullPath);
    if (entry.ext === '.wav' || entry.ext === '.wave') {
      const fh = await fs.open(entry.fullPath, 'r');
      try {
        const readLen = Math.min(256, stat.size);
        const buf = Buffer.allocUnsafe(readLen);
        const { bytesRead } = await fh.read(buf, 0, readLen, 0);
        wavInfo = parseWavHeaderQuick(buf.subarray(0, bytesRead), stat.size);
      } finally {
        await fh.close();
      }
    }
  } catch {
    // Si falla la inspección puntual, devolver metadatos básicos sin tumbar la página
  }

  const displayName =
    entry.fileName === '.wav' || entry.fileName.startsWith('.')
      ? entry.recordId
      : entry.fileName;

  const meta = {
    recordId: entry.recordId,
    audioId: `db:local-folder-db:${entry.recordId}`,
    name: displayName,
    fileName: entry.fileName === '.wav' ? `carpeta_${entry.group}_sin_nombre.wav` : entry.fileName,
    subjectId: entry.subjectId,
    recordedAt: stat?.mtime ? stat.mtime.toISOString() : null,
    format: wavInfo?.format || EXT_TO_DECLARED_FORMAT[entry.ext] || 'unknown',
    sampleRate: wavInfo?.sampleRate ?? null,
    channelCount: wavInfo?.channelCount ?? null,
    bitDepth: wavInfo?.bitDepth ?? null,
    durationSeconds: wavInfo?.durationSeconds ?? null,
    fileSizeBytes: stat?.size ?? null,
    mimeType: MIME_TYPES[entry.ext] || 'application/octet-stream',
    tags: [
      `carpeta:${entry.group}`,
      entry.pairRole ? `rol:${entry.pairRole}` : null,
      entry.stimulusId ? `estimulo:${entry.stimulusId}` : null,
      entry.sessionLabel ? `bloque:${entry.sessionLabel}` : null
    ].filter(Boolean),
    group: entry.group,
    pairRole: entry.pairRole || RECORD_ROLES.UNPAIRED,
    pairStatus: entry.pairStatus || PAIRING_STATUS.UNPAIRED,
    pairKey: entry.pairKey || null,
    pairedBasalId: entry.pairedBasalId || null,
    hasBasalMatch: Boolean(entry.hasBasalMatch),
    sessionLabel: entry.sessionLabel || null,
    stimulusId: entry.stimulusId || null,
    micId: entry.micId || null,
    corpus: entry.corpus || null,
    comparisonScope: entry.comparisonScope || null,
    alterationType: entry.alterationType || null,
    alterationLabel: entry.alterationLabel || null,
    unitKind: entry.unitKind || null,
    targetUnit: entry.targetUnit || null,
    targetUnitLabel: entry.targetUnitLabel || null
  };

  if (headerMetaCache.size >= MAX_HEADER_CACHE) {
    const oldestKey = headerMetaCache.keys().next().value;
    if (oldestKey !== undefined) headerMetaCache.delete(oldestKey);
  }
  headerMetaCache.set(entry.recordId, meta);
  return meta;
}

function sendJson(res, statusCode, payload, method = 'GET') {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.byteLength,
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff'
  };
  res.writeHead(statusCode, headers);
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(body);
}

async function handleDatabaseApi(parsedUrl, res, method) {
  const pathname = parsedUrl.pathname;
  const params = parsedUrl.searchParams;
  const forceRefresh = params.get('refresh') === '1' || params.get('refresh') === 'true';

  if (pathname === '/api/db/info') {
    const idx = await getDatabaseIndex(forceRefresh);
    const connected = Boolean(idx.rootDir);
    sendJson(
      res,
      200,
      {
        connected,
        providerId: connected ? 'local-folder-db' : null,
        providerName: connected ? `BD Local (${idx.rootFolder})` : null,
        rootFolder: idx.rootFolder,
        totalRecords: idx.records.length,
        groups: idx.groups
      },
      method
    );
    return true;
  }

  if (pathname === '/api/db/recordings') {
    const idx = await getDatabaseIndex(forceRefresh);
    if (!idx.rootDir) {
      sendJson(res, 404, { error: 'DB_NOT_FOUND', message: 'No se encontró la carpeta local "data base".' }, method);
      return true;
    }

    const group = (params.get('group') || 'all').trim();
    const roleFilter = (params.get('role') || 'all').trim().toLowerCase();
    const rawQuery = (params.get('q') || params.get('search') || '').trim();
    const queryTokens = rawQuery ? rawQuery.toLowerCase().split(/\s+/).filter(Boolean) : [];
    const offsetRaw = Number.parseInt(params.get('offset') || '0', 10);
    const limitRaw = Number.parseInt(params.get('limit') || String(DEFAULT_PAGE_LIMIT), 10);

    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0
      ? Math.min(MAX_PAGE_LIMIT, limitRaw)
      : DEFAULT_PAGE_LIMIT;

    let totalMatches = 0;
    const pageEntries = [];
    const allRecords = idx.records;

    const groupPrefix = group && group !== 'all' ? `${group}/` : '';
    for (let i = 0; i < allRecords.length; i++) {
      const rec = allRecords[i];
      if (group && group !== 'all' && rec.group !== group && !rec.recordId.startsWith(groupPrefix)) continue;

      if (roleFilter === 'post_matched') {
        if (!rec.hasBasalMatch) continue;
      } else if (roleFilter === 'basal') {
        if (rec.pairRole !== RECORD_ROLES.BASAL) continue;
      } else if (roleFilter === 'unpaired') {
        if (rec.hasBasalMatch || rec.pairRole === RECORD_ROLES.BASAL) continue;
      }

      if (queryTokens.length > 0) {
        let matched = true;
        for (let t = 0; t < queryTokens.length; t++) {
          if (!rec.searchKey.includes(queryTokens[t])) {
            matched = false;
            break;
          }
        }
        if (!matched) continue;
      }

      if (totalMatches >= offset && pageEntries.length < limit) {
        pageEntries.push(rec);
      }
      totalMatches += 1;
    }

    const records = await Promise.all(pageEntries.map((entry) => inspectRecordMetadata(entry)));

    sendJson(
      res,
      200,
      {
        connected: true,
        providerId: 'local-folder-db',
        providerName: `BD Local (${idx.rootFolder})`,
        totalRecords: idx.records.length,
        totalMatches,
        offset,
        limit,
        group: group || 'all',
        role: roleFilter || 'all',
        query: rawQuery,
        groups: idx.groups,
        records
      },
      method
    );
    return true;
  }

  if (pathname === '/api/db/pair') {
    const idx = await getDatabaseIndex(forceRefresh);
    if (!idx.rootDir || !idx.pairIndex) {
      sendJson(res, 404, { error: 'DB_NOT_FOUND', message: 'Carpeta local "data base" no disponible.' }, method);
      return true;
    }
    const recordId = (params.get('id') || '').trim();
    if (!recordId) {
      sendJson(res, 400, { error: 'INVALID_RECORD_ID', message: 'Falta parámetro "id".' }, method);
      return true;
    }
    const resolved = idx.pairIndex.resolvePairForRecord(recordId);
    let basalMeta = null;
    if (resolved.basalRecordId) {
      const basalEntry = idx.recordById.get(resolved.basalRecordId);
      if (basalEntry) {
        basalMeta = await inspectRecordMetadata(basalEntry);
      }
    }
    sendJson(
      res,
      200,
      {
        ...resolved,
        basalMeta
      },
      method
    );
    return true;
  }

  if (pathname === '/api/db/recording') {
    const idx = await getDatabaseIndex(false);
    if (!idx.rootDir) {
      sendJson(res, 404, { error: 'DB_NOT_FOUND', message: 'Carpeta local "data base" no disponible.' }, method);
      return true;
    }

    const recordId = (params.get('id') || '').trim();
    if (!recordId) {
      sendJson(res, 400, { error: 'INVALID_RECORD_ID', message: 'Falta parámetro "id".' }, method);
      return true;
    }

    const entry = idx.recordById.get(recordId);
    if (!entry) {
      sendJson(res, 404, { error: 'RECORD_NOT_FOUND', message: `Registro no encontrado: ${recordId}` }, method);
      return true;
    }

    // Defensa en profundidad contra path traversal
    const rootPrefix = idx.rootDir.endsWith(path.sep) ? idx.rootDir : idx.rootDir + path.sep;
    const resolvedFull = path.resolve(entry.fullPath);
    if (!resolvedFull.startsWith(rootPrefix)) {
      sendJson(res, 403, { error: 'FORBIDDEN', message: 'Ruta fuera del directorio de base de datos.' }, method);
      return true;
    }

    const wantsMeta = params.get('meta') === '1' || params.get('meta') === 'true';
    if (wantsMeta) {
      const meta = await inspectRecordMetadata(entry);
      sendJson(res, 200, meta, method);
      return true;
    }

    const stat = await fs.stat(resolvedFull);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'RECORD_NOT_FOUND', message: 'El archivo de grabación ya no existe.' }, method);
      return true;
    }

    const contentType = MIME_TYPES[entry.ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff'
    };

    if (method === 'HEAD') {
      headers['Content-Length'] = stat.size;
      res.writeHead(200, headers);
      res.end();
      return true;
    }

    const data = await fs.readFile(resolvedFull);
    headers['Content-Length'] = data.byteLength;
    res.writeHead(200, headers);
    res.end(data);
    return true;
  }

  return false;
}

function resolveSafePath(urlPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  const cleanRel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const fullPath = path.resolve(__dirname, cleanRel);
  const rootPrefix = __dirname.endsWith(path.sep) ? __dirname : __dirname + path.sep;
  if (fullPath !== __dirname && !fullPath.startsWith(rootPrefix)) {
    return null;
  }
  return fullPath;
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('405 Method Not Allowed');
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }

  if (parsedUrl.pathname.startsWith('/api/db/')) {
    try {
      const handled = await handleDatabaseApi(parsedUrl, res, method);
      if (handled) return;
      sendJson(res, 404, { error: 'NOT_FOUND', message: 'Endpoint de BD no encontrado.' }, method);
    } catch (err) {
      sendJson(
        res,
        500,
        { error: 'INTERNAL_ERROR', message: err?.message || 'Error interno en API de BD local.' },
        method
      );
    }
    return;
  }

  const filePath = resolveSafePath(parsedUrl.pathname);
  if (!filePath) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff'
    };

    if (method === 'HEAD') {
      headers['Content-Length'] = stat.size;
      res.writeHead(200, headers);
      res.end();
      return;
    }

    const data = await fs.readFile(filePath);
    headers['Content-Length'] = data.byteLength;
    res.writeHead(200, headers);
    res.end(data);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    } else {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('500 Internal Server Error');
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[SISTEMA_COGNITIVO_VOZ] Servidor listo en http://localhost:${PORT} (bind ${HOST}:${PORT})`);
});

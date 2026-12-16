/**
 * Adaptador de adquisición de audio desde Base de Datos — SISTEMA_COGNITIVO_VOZ.
 *
 * Cumple ADR-001 (convergencia al contrato PCM canónico) y ADR-004 (adaptador
 * desacoplado sin proveedor inventado en producción).
 *
 * En producción arranca sin proveedor configurado (`provider = null`,
 * `isConnected() === false`, cero credenciales, cero endpoints falsos y cero
 * registros ficticios). El proveedor real (REST, IndexedDB, Supabase, Firebase,
 * SQL, etc.) se conecta mediante `adapter.setProvider(provider)` o a través del
 * punto de extensión `window.__VOICE_APP__.setDatabaseProvider(provider)`.
 *
 * Agente 1 — Adquisición desde Base de Datos.
 */

import {
  SOURCE_TYPES,
  AUDIO_CONFIG,
  UNIVERSAL_AUDIO_CONFIG
} from '../config/constants.js';

/**
 * @typedef {Object} DatabaseQueryFilter
 * @property {string} [search] Texto libre para filtrar por nombre, ID o sujeto.
 * @property {string} [subjectId] Filtrar por identificador del sujeto/participante.
 * @property {string} [format] Filtrar por formato declarado (ej. 'wav-pcm', 'flac').
 * @property {string} [tag] Filtrar por una etiqueta específica.
 * @property {string[]} [tags] Filtrar por un conjunto de etiquetas.
 * @property {string} [fromDate] Fecha/hora ISO mínima de grabación.
 * @property {string} [toDate] Fecha/hora ISO máxima de grabación.
 * @property {number} [limit] Límite máximo de resultados.
 * @property {number} [offset] Desplazamiento para paginación.
 */

/**
 * @typedef {Object} DatabaseRecordMeta
 * @property {string} recordId Identificador único del registro en la base de datos.
 * @property {string} audioId Identificador trazable del recurso de audio.
 * @property {string} name Nombre legible de la grabación.
 * @property {string|null} subjectId Identificador del sujeto o hablante (si existe).
 * @property {string|null} recordedAt Fecha y hora ISO-8601 de la grabación (si existe).
 * @property {string|null} format Formato o códec declarado en la BD (informativo; el binario se verifica en audioDecoder.js).
 * @property {number|null} sampleRate Frecuencia de muestreo declarada en Hz (si existe).
 * @property {number|null} channelCount Número de canales declarado (si existe).
 * @property {number|null} durationSeconds Duración declarada en segundos (si existe).
 * @property {string[]} tags Etiquetas asociadas al registro.
 * @property {string|null} fileName Nombre de archivo asociado (si existe).
 * @property {string|null} mimeType Tipo MIME declarado (si existe).
 * @property {string} sourceType Siempre 'database'.
 * @property {string|null} providerId Identificador del proveedor que sirvió el registro.
 * @property {string|null} providerName Nombre del proveedor que sirvió el registro.
 * @property {string[]} incompleteFields Lista de campos de metadatos ausentes o inválidos.
 */

/**
 * @typedef {Object} DatabaseBinaryPayload
 * @property {ArrayBuffer} arrayBuffer Binario crudo del audio (WAV, AIFF, FLAC, MP3, etc.).
 * @property {string} [mimeType] Tipo MIME opcional reportado por el proveedor.
 * @property {string} [fileName] Nombre de archivo opcional reportado por el proveedor.
 * @property {Object} [metadata] Metadatos adicionales opcionales asociados al binario.
 */

/**
 * Contrato formal de proveedor de Base de Datos (ADR-004).
 * Todo proveedor real o de prueba debe implementar esta interfaz:
 *
 * @typedef {Object} DatabaseProvider
 * @property {string} id Identificador único y no vacío del proveedor (ej. 'postgres-api', 'indexeddb-local').
 * @property {string} name Nombre descriptivo del proveedor mostrado en la interfaz.
 * @property {() => boolean} isConnected Indica si la conexión con la base de datos está activa.
 * @property {(filter?: DatabaseQueryFilter) => Promise<Array<Object>>} listRecordings Lista los registros de audio disponibles.
 * @property {(recordId: string) => Promise<Object|null>} getRecordingById Recupera los metadatos de un registro por su ID o `null` si no existe.
 * @property {(recordId: string) => Promise<DatabaseBinaryPayload|null>} getAudioBinary Recupera el binario crudo del registro para decodificación.
 */

/**
 * @typedef {Object} DatabaseWarning
 * @property {string} code Código legible de advertencia (ej. 'INCOMPLETE_DB_METADATA').
 * @property {'info'|'warn'} severity Nivel de severidad.
 * @property {string} message Descripción clara de la advertencia.
 * @property {string} [field] Campo específico relacionado, cuando aplique.
 * @property {string[]} [fields] Lista de campos incompletos, cuando aplique.
 */

/**
 * @typedef {Object} DatabaseConnectionInfo
 * @property {boolean} connected `true` solo si hay proveedor configurado y `isConnected()` es verdadero.
 * @property {'connected'|'disconnected'|'unconfigured'} status Estado explícito de conexión.
 * @property {string|null} providerId Identificador del proveedor activo o `null`.
 * @property {string|null} providerName Nombre del proveedor activo o `null`.
 * @property {Object|null} requirements Requisitos técnicos para conectar el proveedor real cuando no está configurado o está desconectado.
 */

/**
 * @typedef {Object} DatabaseFetchResult
 * @property {string} recordId Identificador del registro recuperado.
 * @property {string} audioId Identificador trazable del audio.
 * @property {ArrayBuffer} arrayBuffer Copia independiente del binario crudo listo para `audioDecoder.js`.
 * @property {string} fileName Nombre de archivo (real o derivado del registro).
 * @property {string|null} mimeType Tipo MIME reportado (puede ser `null`; el formato real se detecta por firma binaria).
 * @property {DatabaseRecordMeta} dbMetadata Metadatos normalizados del registro en la base de datos.
 * @property {DatabaseWarning[]} warnings Advertencias explícitas (metadatos incompletos, MIME ausente, etc.).
 */

export const DATABASE_ERROR_CODES = Object.freeze({
  INVALID_DB_PROVIDER: 'INVALID_DB_PROVIDER',
  DB_NOT_CONNECTED: 'DB_NOT_CONNECTED',
  INVALID_RECORD_ID: 'INVALID_RECORD_ID',
  RECORD_NOT_FOUND: 'RECORD_NOT_FOUND',
  EMPTY_AUDIO_BINARY: 'EMPTY_AUDIO_BINARY',
  AUDIO_BINARY_TOO_LARGE: 'AUDIO_BINARY_TOO_LARGE',
  DB_PROVIDER_ERROR: 'DB_PROVIDER_ERROR'
});

export const DATABASE_PROVIDER_REQUIREMENTS = Object.freeze({
  mode: 'unconfigured',
  summary:
    'No hay un proveedor de base de datos configurado. En producción no se inyectan credenciales, endpoints ni grabaciones ficticias.',
  registrationHook: 'window.__VOICE_APP__.setDatabaseProvider(provider)',
  requiredProperties: Object.freeze(['id (string no vacío)', 'name (string no vacío)']),
  requiredMethods: Object.freeze([
    'isConnected(): boolean',
    'async listRecordings(filter?): Promise<DatabaseRecordMeta[]>',
    'async getRecordingById(recordId): Promise<DatabaseRecordMeta | null>',
    'async getAudioBinary(recordId): Promise<{ arrayBuffer: ArrayBuffer, mimeType?: string, fileName?: string, metadata?: Object }>'
  ]),
  expectedRecordFields: Object.freeze([
    'recordId',
    'audioId',
    'name',
    'subjectId',
    'recordedAt',
    'format',
    'sampleRate',
    'channelCount',
    'durationSeconds',
    'tags'
  ])
});

const REQUIRED_PROVIDER_METHODS = Object.freeze([
  'isConnected',
  'listRecordings',
  'getRecordingById',
  'getAudioBinary'
]);

/**
 * Error tipado del adaptador de Base de Datos.
 * Expone `{ code, message, recordId, cause }`.
 */
export class DatabaseAdapterError extends Error {
  /**
   * @param {string|{ code: string, message: string, recordId?: string|null, cause?: unknown }} codeOrParams
   * @param {string} [message]
   * @param {{ recordId?: string|null, cause?: unknown }} [options]
   */
  constructor(codeOrParams, message, options = {}) {
    let resolvedCode;
    let resolvedMessage;
    let resolvedRecordId = null;
    let resolvedCause = null;

    if (codeOrParams && typeof codeOrParams === 'object') {
      resolvedCode = String(codeOrParams.code || DATABASE_ERROR_CODES.DB_PROVIDER_ERROR);
      resolvedMessage = String(codeOrParams.message || 'Error en adaptador de base de datos.');
      resolvedRecordId = codeOrParams.recordId ?? null;
      resolvedCause = codeOrParams.cause ?? null;
    } else {
      resolvedCode = String(codeOrParams || DATABASE_ERROR_CODES.DB_PROVIDER_ERROR);
      resolvedMessage = String(message || 'Error en adaptador de base de datos.');
      resolvedRecordId = options?.recordId ?? null;
      resolvedCause = options?.cause ?? null;
    }

    super(resolvedMessage, resolvedCause !== null ? { cause: resolvedCause } : undefined);
    this.name = 'DatabaseAdapterError';
    this.code = resolvedCode;
    this.recordId = resolvedRecordId;
    this.cause = resolvedCause;
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      recordId: this.recordId,
      cause: this.cause instanceof Error
        ? { name: this.cause.name, message: this.cause.message }
        : this.cause
    };
  }
}

function asNonEmptyString(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function asIdentifierString(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function asPositiveNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim().length === 0) return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function asPositiveInteger(value) {
  const num = asPositiveNumber(value);
  if (num === null || !Number.isInteger(num)) return null;
  return num;
}

function asIsoDateString(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed)) return null;
    return new Date(parsed).toISOString();
  }
  return null;
}

function normalizeTags(value) {
  let rawList = [];
  if (Array.isArray(value)) {
    rawList = value;
  } else if (typeof value === 'string' && value.trim().length > 0) {
    rawList = value.split(',');
  } else {
    return [];
  }

  const seen = new Set();
  const tags = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    tags.push(clean);
  }
  return tags;
}

function toIndependentArrayBuffer(value) {
  if (value instanceof ArrayBuffer) {
    return value.slice(0);
  }
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }
  return null;
}

/**
 * Valida que un objeto cumpla estrictamente con el contrato `DatabaseProvider`.
 * Lanza `DatabaseAdapterError` con código `INVALID_DB_PROVIDER` si falta alguna
 * propiedad o método obligatorio.
 *
 * @param {unknown} provider
 * @returns {DatabaseProvider}
 */
export function validateDatabaseProvider(provider) {
  if (!provider || typeof provider !== 'object') {
    throw new DatabaseAdapterError(
      DATABASE_ERROR_CODES.INVALID_DB_PROVIDER,
      'El proveedor de base de datos debe ser un objeto que implemente el contrato DatabaseProvider.'
    );
  }

  const issues = [];
  if (!asNonEmptyString(provider.id)) {
    issues.push('propiedad "id" (string no vacío)');
  }
  if (!asNonEmptyString(provider.name)) {
    issues.push('propiedad "name" (string no vacío)');
  }
  for (const methodName of REQUIRED_PROVIDER_METHODS) {
    if (typeof provider[methodName] !== 'function') {
      issues.push(`método "${methodName}()"`);
    }
  }

  if (issues.length > 0) {
    throw new DatabaseAdapterError(
      DATABASE_ERROR_CODES.INVALID_DB_PROVIDER,
      `El proveedor de base de datos no cumple el contrato DatabaseProvider. Faltan o son inválidos: ${issues.join(', ')}.`
    );
  }

  return /** @type {DatabaseProvider} */ (provider);
}

/**
 * Normaliza un registro crudo proveniente del proveedor de BD sin lanzar excepciones
 * ante campos faltantes, nulos o con tipos inconsistentes.
 *
 * @param {unknown} rawRecord
 * @param {{
 *   index?: number,
 *   fallbackRecordId?: string|null,
 *   providerId?: string|null,
 *   providerName?: string|null,
 *   usedRecordIds?: Set<string>
 * }} [context]
 * @returns {DatabaseRecordMeta}
 */
export function normalizeDatabaseRecord(rawRecord, context = {}) {
  const src = rawRecord && typeof rawRecord === 'object' ? rawRecord : {};
  const index = Number.isInteger(context.index) ? context.index : 0;
  const providerId = asNonEmptyString(context.providerId) || null;
  const providerName = asNonEmptyString(context.providerName) || null;
  const usedRecordIds = context.usedRecordIds instanceof Set ? context.usedRecordIds : null;

  const incompleteFields = [];

  // 1. recordId único
  const rawRecordId = asIdentifierString(src.recordId ?? src.id ?? src._id);
  let recordId;
  if (rawRecordId) {
    recordId = rawRecordId;
  } else {
    incompleteFields.push('recordId');
    recordId = asIdentifierString(context.fallbackRecordId) || `db-record-missing-${index + 1}`;
  }

  if (usedRecordIds) {
    if (usedRecordIds.has(recordId)) {
      let suffix = 2;
      while (usedRecordIds.has(`${recordId}#${suffix}`)) {
        suffix += 1;
      }
      recordId = `${recordId}#${suffix}`;
      if (!incompleteFields.includes('recordId')) {
        incompleteFields.push('recordId');
      }
    }
    usedRecordIds.add(recordId);
  }

  // 2. audioId
  const rawAudioId = asIdentifierString(src.audioId ?? src.audio_id ?? src.fileId);
  let audioId;
  if (rawAudioId) {
    audioId = rawAudioId;
  } else {
    incompleteFields.push('audioId');
    audioId = providerId ? `db:${providerId}:${recordId}` : `db:${recordId}`;
  }

  // 3. fileName y mimeType auxiliares
  const fileName = asNonEmptyString(src.fileName ?? src.filename ?? src.file_name);
  const mimeType = asNonEmptyString(src.mimeType ?? src.mime_type);

  // 4. name
  const rawName = asNonEmptyString(src.name ?? src.title) || fileName;
  let name;
  if (rawName) {
    name = rawName;
  } else {
    incompleteFields.push('name');
    name = `Grabación sin nombre (${recordId})`;
  }

  // 5. subjectId
  const subjectId = asIdentifierString(
    src.subjectId ?? src.subject_id ?? src.participantId ?? src.patientId
  );
  if (!subjectId) {
    incompleteFields.push('subjectId');
  }

  // 6. recordedAt
  const recordedAt = asIsoDateString(
    src.recordedAt ?? src.recorded_at ?? src.createdAt ?? src.timestamp
  );
  if (!recordedAt) {
    incompleteFields.push('recordedAt');
  }

  // 7. format
  const rawFormat = asNonEmptyString(src.format ?? src.codec);
  const format = rawFormat ? rawFormat.toLowerCase() : null;
  if (!format) {
    incompleteFields.push('format');
  }

  // 8. sampleRate
  const sampleRate = asPositiveNumber(src.sampleRate ?? src.sample_rate ?? src.fs);
  if (sampleRate === null) {
    incompleteFields.push('sampleRate');
  }

  // 9. channelCount
  const channelCount = asPositiveInteger(src.channelCount ?? src.channel_count ?? src.channels);
  if (channelCount === null) {
    incompleteFields.push('channelCount');
  }

  // 10. durationSeconds
  const durationSeconds = asPositiveNumber(
    src.durationSeconds ?? src.duration_seconds ?? src.durationSec ?? src.duration
  );
  if (durationSeconds === null) {
    incompleteFields.push('durationSeconds');
  }

  // 11. tags
  const tags = normalizeTags(src.tags);

  // 12. metadatos opcionales de vinculación BASAL ↔ POST (si los aporta el proveedor)
  const pairMeta =
    src.pairRole ||
    src.pairStatus ||
    src.pairKey ||
    src.pairedBasalId ||
    src.stimulusId ||
    src.sessionLabel ||
    src.alterationLabel ||
    src.targetUnitLabel
      ? {
          pairRole: asNonEmptyString(src.pairRole),
          pairStatus: asNonEmptyString(src.pairStatus),
          pairKey: asNonEmptyString(src.pairKey),
          pairedBasalId: asNonEmptyString(src.pairedBasalId),
          hasBasalMatch: Boolean(src.hasBasalMatch),
          sessionLabel: asNonEmptyString(src.sessionLabel),
          stimulusId: asNonEmptyString(src.stimulusId),
          micId: asNonEmptyString(src.micId),
          corpus: asNonEmptyString(src.corpus),
          comparisonScope: asNonEmptyString(src.comparisonScope),
          alterationType: asNonEmptyString(src.alterationType),
          alterationLabel: asNonEmptyString(src.alterationLabel),
          unitKind: asNonEmptyString(src.unitKind),
          targetUnit: asNonEmptyString(src.targetUnit),
          targetUnitLabel: asNonEmptyString(src.targetUnitLabel)
        }
      : null;

  const baseNormalized = {
    recordId,
    audioId,
    name,
    subjectId,
    recordedAt,
    format,
    sampleRate,
    channelCount,
    durationSeconds,
    tags,
    fileName,
    mimeType,
    sourceType: SOURCE_TYPES.DATABASE,
    providerId,
    providerName,
    incompleteFields
  };

  return pairMeta ? { ...baseNormalized, ...pairMeta } : baseNormalized;
}

function mergeRecordMetadata(primaryMeta, secondaryMeta) {
  const primary = primaryMeta && typeof primaryMeta === 'object' ? primaryMeta : {};
  const secondary = secondaryMeta && typeof secondaryMeta === 'object' ? secondaryMeta : {};
  const merged = { ...secondary };
  for (const [key, value] of Object.entries(primary)) {
    if (value !== undefined && value !== null && value !== '') {
      merged[key] = value;
    } else if (!(key in merged)) {
      merged[key] = value;
    }
  }
  return merged;
}

/**
 * Adaptador universal de adquisición desde Base de Datos.
 * Desacopla la aplicación del motor/API de persistencia concreto.
 */
export class DatabaseAdapter {
  /**
   * @param {DatabaseProvider|null} [initialProvider=null]
   */
  constructor(initialProvider = null) {
    /** @type {DatabaseProvider|null} */
    this._provider = null;
    if (initialProvider !== null) {
      this.setProvider(initialProvider);
    }
  }

  /**
   * Asigna un proveedor validado o desconecta el adaptador pasando `null`.
   *
   * @param {DatabaseProvider|null} provider
   * @returns {DatabaseConnectionInfo}
   */
  setProvider(provider) {
    if (provider === null) {
      this._provider = null;
      return this.getConnectionInfo();
    }
    this._provider = validateDatabaseProvider(provider);
    return this.getConnectionInfo();
  }

  /**
   * Desconecta y elimina el proveedor actual.
   * @returns {DatabaseConnectionInfo}
   */
  disconnect() {
    return this.setProvider(null);
  }

  /**
   * Retorna la referencia al proveedor actual o `null` si no hay ninguno configurado.
   * @returns {DatabaseProvider|null}
   */
  getProvider() {
    return this._provider;
  }

  /**
   * Indica si existe un proveedor configurado y conectado activamente.
   * @returns {boolean}
   */
  isConnected() {
    if (!this._provider) return false;
    try {
      return Boolean(this._provider.isConnected());
    } catch {
      return false;
    }
  }

  /**
   * Retorna el estado actual de conexión y los requisitos para conectar un proveedor real.
   * @returns {DatabaseConnectionInfo}
   */
  getConnectionInfo() {
    if (!this._provider) {
      return {
        connected: false,
        status: 'unconfigured',
        providerId: null,
        providerName: null,
        requirements: DATABASE_PROVIDER_REQUIREMENTS
      };
    }

    const connected = this.isConnected();
    return {
      connected,
      status: connected ? 'connected' : 'disconnected',
      providerId: this._provider.id,
      providerName: this._provider.name,
      requirements: connected
        ? null
        : {
            ...DATABASE_PROVIDER_REQUIREMENTS,
            mode: 'provider-disconnected',
            summary: `El proveedor "${this._provider.name}" (${this._provider.id}) está registrado pero desconectado.`
          }
    };
  }

  /**
   * Verifica que exista proveedor y que esté conectado; lanza `DB_NOT_CONNECTED` si no.
   * @private
   */
  _ensureConnected(recordId = null) {
    if (!this._provider) {
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.DB_NOT_CONNECTED,
        'No hay proveedor de base de datos configurado. Conecte un proveedor real mediante setProvider(provider).',
        { recordId }
      );
    }
    if (!this.isConnected()) {
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.DB_NOT_CONNECTED,
        `La base de datos "${this._provider.name}" (${this._provider.id}) está desconectada.`,
        { recordId }
      );
    }
  }

  /**
   * Valida que `recordId` sea un string no vacío; lanza `INVALID_RECORD_ID` si no.
   * @private
   * @param {unknown} recordId
   * @returns {string}
   */
  _validateRecordId(recordId) {
    if (typeof recordId !== 'string' || recordId.trim().length === 0) {
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.INVALID_RECORD_ID,
        'El identificador de registro (recordId) debe ser una cadena no vacía.',
        { recordId: recordId ?? null }
      );
    }
    return recordId.trim();
  }

  /**
   * Lista las grabaciones disponibles en el proveedor conectado y normaliza sus metadatos.
   *
   * @param {DatabaseQueryFilter} [filter={}]
   * @returns {Promise<DatabaseRecordMeta[]>}
   */
  async listRecordings(filter = {}) {
    this._ensureConnected();
    const safeFilter = filter && typeof filter === 'object' ? { ...filter } : {};

    let rawRecords;
    try {
      rawRecords = await this._provider.listRecordings(safeFilter);
    } catch (err) {
      if (err instanceof DatabaseAdapterError) throw err;
      if (!this.isConnected()) {
        throw new DatabaseAdapterError(
          DATABASE_ERROR_CODES.DB_NOT_CONNECTED,
          `Se perdió la conexión con "${this._provider.name}" al listar grabaciones.`,
          { cause: err }
        );
      }
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.DB_PROVIDER_ERROR,
        `Error al listar grabaciones en "${this._provider.name}": ${err?.message || String(err)}`,
        { cause: err }
      );
    }

    if (!Array.isArray(rawRecords)) {
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.DB_PROVIDER_ERROR,
        `El proveedor "${this._provider.name}" devolvió una respuesta inválida en listRecordings() (se esperaba un arreglo).`
      );
    }

    const usedRecordIds = new Set();
    return rawRecords.map((raw, index) =>
      normalizeDatabaseRecord(raw, {
        index,
        providerId: this._provider.id,
        providerName: this._provider.name,
        usedRecordIds
      })
    );
  }

  /**
   * Recupera y normaliza únicamente los metadatos de un registro por ID.
   * Retorna `null` si el registro no existe en el proveedor.
   *
   * @param {string} recordId
   * @returns {Promise<DatabaseRecordMeta|null>}
   */
  async getRecordingById(recordId) {
    const cleanId = this._validateRecordId(recordId);
    this._ensureConnected(cleanId);

    let rawMeta;
    try {
      rawMeta = await this._provider.getRecordingById(cleanId);
    } catch (err) {
      if (err instanceof DatabaseAdapterError) throw err;
      if (!this.isConnected()) {
        throw new DatabaseAdapterError(
          DATABASE_ERROR_CODES.DB_NOT_CONNECTED,
          `Se perdió la conexión con "${this._provider.name}" al consultar el registro "${cleanId}".`,
          { recordId: cleanId, cause: err }
        );
      }
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.DB_PROVIDER_ERROR,
        `Error al consultar metadatos del registro "${cleanId}": ${err?.message || String(err)}`,
        { recordId: cleanId, cause: err }
      );
    }

    if (rawMeta === null || rawMeta === undefined) {
      return null;
    }

    return normalizeDatabaseRecord(rawMeta, {
      fallbackRecordId: cleanId,
      providerId: this._provider.id,
      providerName: this._provider.name
    });
  }

  /**
   * Recupera metadatos y binario de audio de un registro de la base de datos,
   * validando integridad mínima del paquete para entregarlo a la tubería
   * `audioDecoder.js → audioNormalizer.js → audioMetadata.js`.
   *
   * @param {string} recordId
   * @returns {Promise<DatabaseFetchResult>}
   */
  async fetchRecording(recordId) {
    const cleanId = this._validateRecordId(recordId);
    this._ensureConnected(cleanId);

    let rawMeta;
    try {
      rawMeta = await this._provider.getRecordingById(cleanId);
    } catch (err) {
      if (err instanceof DatabaseAdapterError) throw err;
      if (!this.isConnected()) {
        throw new DatabaseAdapterError(
          DATABASE_ERROR_CODES.DB_NOT_CONNECTED,
          `Se perdió la conexión con "${this._provider.name}" al consultar "${cleanId}".`,
          { recordId: cleanId, cause: err }
        );
      }
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.DB_PROVIDER_ERROR,
        `Error al obtener metadatos de "${cleanId}": ${err?.message || String(err)}`,
        { recordId: cleanId, cause: err }
      );
    }

    if (rawMeta === null || rawMeta === undefined) {
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.RECORD_NOT_FOUND,
        `No se encontró el registro de audio "${cleanId}" en "${this._provider.name}".`,
        { recordId: cleanId }
      );
    }

    let binaryResponse;
    try {
      binaryResponse = await this._provider.getAudioBinary(cleanId);
    } catch (err) {
      if (err instanceof DatabaseAdapterError) throw err;
      if (!this.isConnected()) {
        throw new DatabaseAdapterError(
          DATABASE_ERROR_CODES.DB_NOT_CONNECTED,
          `Se perdió la conexión con "${this._provider.name}" al descargar el audio "${cleanId}".`,
          { recordId: cleanId, cause: err }
        );
      }
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.DB_PROVIDER_ERROR,
        `Error al obtener el binario de audio de "${cleanId}": ${err?.message || String(err)}`,
        { recordId: cleanId, cause: err }
      );
    }

    if (!binaryResponse || typeof binaryResponse !== 'object') {
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.EMPTY_AUDIO_BINARY,
        `El registro "${cleanId}" no contiene un paquete binario de audio válido.`,
        { recordId: cleanId }
      );
    }

    const arrayBuffer = toIndependentArrayBuffer(binaryResponse.arrayBuffer);
    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.EMPTY_AUDIO_BINARY,
        `El binario de audio del registro "${cleanId}" está vacío o no es un ArrayBuffer válido.`,
        { recordId: cleanId }
      );
    }

    if (arrayBuffer.byteLength > UNIVERSAL_AUDIO_CONFIG.MAX_FILE_SIZE_BYTES) {
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.AUDIO_BINARY_TOO_LARGE,
        `El binario de audio de "${cleanId}" (${arrayBuffer.byteLength} bytes) excede el límite permitido de ${UNIVERSAL_AUDIO_CONFIG.MAX_FILE_SIZE_BYTES} bytes.`,
        { recordId: cleanId }
      );
    }

    const mergedRawMeta = mergeRecordMetadata(rawMeta, binaryResponse.metadata);
    const dbMetadata = normalizeDatabaseRecord(mergedRawMeta, {
      fallbackRecordId: cleanId,
      providerId: this._provider.id,
      providerName: this._provider.name
    });

    const binaryFileName = asNonEmptyString(binaryResponse.fileName);
    const binaryMimeType = asNonEmptyString(binaryResponse.mimeType);

    const fileName = binaryFileName || dbMetadata.fileName || dbMetadata.name || dbMetadata.recordId;
    const mimeType = binaryMimeType || dbMetadata.mimeType || null;

    if (binaryFileName && !dbMetadata.fileName) {
      dbMetadata.fileName = binaryFileName;
    }
    if (binaryMimeType && !dbMetadata.mimeType) {
      dbMetadata.mimeType = binaryMimeType;
    }

    /** @type {DatabaseWarning[]} */
    const warnings = [];

    if (dbMetadata.incompleteFields.length > 0) {
      warnings.push({
        code: 'INCOMPLETE_DB_METADATA',
        severity: 'warn',
        fields: [...dbMetadata.incompleteFields],
        message: `Metadatos incompletos en el registro "${dbMetadata.recordId}": faltan ${dbMetadata.incompleteFields.join(', ')}.`
      });
    }

    if (!mimeType) {
      warnings.push({
        code: 'MISSING_MIME_TYPE',
        severity: 'info',
        field: 'mimeType',
        message: 'El registro no declara tipo MIME; el formato se detectará mediante firma binaria (magic bytes).'
      });
    }

    if (dbMetadata.sampleRate !== null && dbMetadata.sampleRate < AUDIO_CONFIG.MIN_SUPPORTED_FS) {
      warnings.push({
        code: 'LOW_METADATA_SAMPLE_RATE',
        severity: 'warn',
        field: 'sampleRate',
        message: `La frecuencia declarada en BD (${dbMetadata.sampleRate} Hz) está por debajo del mínimo recomendado (${AUDIO_CONFIG.MIN_SUPPORTED_FS} Hz).`
      });
    }

    if (arrayBuffer.byteLength < 12) {
      warnings.push({
        code: 'SUSPICIOUSLY_SMALL_BINARY',
        severity: 'warn',
        field: 'arrayBuffer',
        message: `El binario de "${dbMetadata.recordId}" mide solo ${arrayBuffer.byteLength} bytes; podría estar truncado o corrupto.`
      });
    }

    return {
      recordId: dbMetadata.recordId,
      audioId: dbMetadata.audioId,
      arrayBuffer,
      fileName,
      mimeType,
      dbMetadata,
      warnings
    };
  }

  /**
   * Resuelve el registro BASAL correspondiente a `recordId` usando la capacidad nativa
   * del proveedor (`resolveBasalPair`) o, si no existe, inspeccionando el catálogo conectado.
   *
   * @param {string} recordId
   * @returns {Promise<Object|null>}
   */
  async resolveBasalPair(recordId) {
    this._ensureConnected(recordId);
    const cleanId = asIdentifierString(recordId);
    if (!cleanId) return null;
    if (typeof this._provider.resolveBasalPair === 'function') {
      return await this._provider.resolveBasalPair(cleanId);
    }
    return null;
  }
}

/**
 * Factory para instanciar `DatabaseAdapter`.
 * En producción se invoca sin argumentos (`initialProvider = null`) para arrancar
 * en estado `unconfigured` sin credenciales ni registros ficticios.
 *
 * @param {DatabaseProvider|null} [initialProvider=null]
 * @returns {DatabaseAdapter}
 */
export function createDatabaseAdapter(initialProvider = null) {
  return new DatabaseAdapter(initialProvider);
}

/**
 * Repositorio de base de datos en memoria EXCLUSIVAMENTE PARA PRUEBAS.
 *
 * @internal Solo para pruebas unitarias e integración — NO usar como datos de producción.
 *
 * Permite:
 * - Inyectar registros binarios reales (`ArrayBuffer` de WAV/AIFF/FLAC reales generados en tests).
 * - Simular registros faltantes (`removeRecord`, `simulateMissingRecord`).
 * - Simular binarios vacíos o corruptos (`simulateEmptyBinary`, `simulateCorruptBinary`).
 * - Simular caídas y recuperaciones de conexión (`setConnected(false/true)`).
 *
 * @param {Array<Object>} [initialRecords=[]]
 * @param {{ id?: string, name?: string, connected?: boolean }} [options={}]
 * @returns {DatabaseProvider & {
 *   isMock: true,
 *   setConnected: (connected: boolean) => void,
 *   addRecord: (entry: Object) => string,
 *   removeRecord: (recordId: string) => boolean,
 *   simulateMissingRecord: (recordId: string) => void,
 *   simulateEmptyBinary: (recordId: string) => void,
 *   simulateCorruptBinary: (recordId: string, bytes?: Uint8Array) => void,
 *   setBinary: (recordId: string, binaryPayload: DatabaseBinaryPayload|null) => void,
 *   clear: () => void
 * }}
 */
export function createMockDatabaseProvider(initialRecords = [], options = {}) {
  const providerId = asNonEmptyString(options.id) || 'mock-test-db';
  const providerName = asNonEmptyString(options.name) || 'Repositorio Simulado (Solo Pruebas)';
  let connected = options.connected !== undefined ? Boolean(options.connected) : true;

  /** @type {Map<string, { meta: Object, binary: DatabaseBinaryPayload|null, missing: boolean }>} */
  const records = new Map();
  let autoKeySeq = 0;

  function splitEntry(entry) {
    const src = entry && typeof entry === 'object' ? entry : {};
    const {
      arrayBuffer,
      binary,
      binaryMetadata,
      simulateMissing,
      simulateEmpty,
      ...rawMeta
    } = src;

    const explicitKey = asIdentifierString(src.recordId ?? src.id ?? src._id);
    const storageKey = explicitKey || `mock-auto-${++autoKeySeq}`;

    let resolvedBinary = null;
    if (simulateEmpty) {
      resolvedBinary = {
        arrayBuffer: new ArrayBuffer(0),
        mimeType: src.mimeType ?? undefined,
        fileName: src.fileName ?? undefined,
        metadata: binaryMetadata ?? undefined
      };
    } else if (binary && typeof binary === 'object') {
      resolvedBinary = {
        arrayBuffer: binary.arrayBuffer !== undefined ? toIndependentArrayBuffer(binary.arrayBuffer) : null,
        mimeType: binary.mimeType ?? src.mimeType ?? undefined,
        fileName: binary.fileName ?? src.fileName ?? undefined,
        metadata: binary.metadata ?? binaryMetadata ?? undefined
      };
    } else if (arrayBuffer !== undefined) {
      resolvedBinary = {
        arrayBuffer: toIndependentArrayBuffer(arrayBuffer),
        mimeType: src.mimeType ?? undefined,
        fileName: src.fileName ?? undefined,
        metadata: binaryMetadata ?? undefined
      };
    }

    return {
      storageKey,
      record: {
        meta: { ...rawMeta },
        binary: resolvedBinary,
        missing: Boolean(simulateMissing)
      }
    };
  }

  function addRecord(entry) {
    const { storageKey, record } = splitEntry(entry);
    records.set(storageKey, record);
    return storageKey;
  }

  if (Array.isArray(initialRecords)) {
    for (const entry of initialRecords) {
      addRecord(entry);
    }
  }

  function ensureMockConnected(recordId = null) {
    if (!connected) {
      throw new DatabaseAdapterError(
        DATABASE_ERROR_CODES.DB_NOT_CONNECTED,
        `Conexión simulada caída en "${providerName}".`,
        { recordId }
      );
    }
  }

  function matchesFilter(meta, filter) {
    if (!filter || typeof filter !== 'object') return true;

    if (typeof filter.subjectId === 'string' && filter.subjectId.trim()) {
      const target = filter.subjectId.trim().toLowerCase();
      const val = String(meta.subjectId ?? meta.subject_id ?? '').toLowerCase();
      if (val !== target) return false;
    }

    if (typeof filter.format === 'string' && filter.format.trim()) {
      const target = filter.format.trim().toLowerCase();
      const val = String(meta.format ?? meta.codec ?? '').toLowerCase();
      if (val !== target) return false;
    }

    if (typeof filter.tag === 'string' && filter.tag.trim()) {
      const target = filter.tag.trim().toLowerCase();
      const tags = normalizeTags(meta.tags).map((t) => t.toLowerCase());
      if (!tags.includes(target)) return false;
    }

    if (Array.isArray(filter.tags) && filter.tags.length > 0) {
      const tags = normalizeTags(meta.tags).map((t) => t.toLowerCase());
      for (const reqTag of filter.tags) {
        if (!tags.includes(String(reqTag).trim().toLowerCase())) return false;
      }
    }

    if (typeof filter.search === 'string' && filter.search.trim()) {
      const q = filter.search.trim().toLowerCase();
      const haystack = [
        meta.recordId,
        meta.id,
        meta.audioId,
        meta.name,
        meta.fileName,
        meta.subjectId,
        meta.format,
        ...normalizeTags(meta.tags)
      ]
        .filter((v) => v !== null && v !== undefined)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  }

  return {
    id: providerId,
    name: providerName,
    isMock: true,

    isConnected() {
      return connected;
    },

    setConnected(nextState) {
      connected = Boolean(nextState);
    },

    addRecord,

    removeRecord(recordId) {
      return records.delete(String(recordId));
    },

    simulateMissingRecord(recordId) {
      const key = String(recordId);
      const existing = records.get(key);
      if (existing) {
        existing.missing = true;
      } else {
        records.delete(key);
      }
    },

    simulateEmptyBinary(recordId) {
      const key = String(recordId);
      const existing = records.get(key);
      if (existing) {
        existing.binary = {
          ...(existing.binary || {}),
          arrayBuffer: new ArrayBuffer(0)
        };
      } else {
        records.set(key, {
          meta: { recordId: key },
          binary: { arrayBuffer: new ArrayBuffer(0) },
          missing: false
        });
      }
    },

    simulateCorruptBinary(recordId, bytes = new Uint8Array([0x00, 0xff, 0xde, 0xad, 0xbe, 0xef, 0x13, 0x37])) {
      const key = String(recordId);
      const corruptCopy = toIndependentArrayBuffer(bytes) || new Uint8Array([0xff, 0x00, 0xfe, 0x01]).buffer;
      const existing = records.get(key);
      if (existing) {
        existing.binary = {
          ...(existing.binary || {}),
          arrayBuffer: corruptCopy
        };
      } else {
        records.set(key, {
          meta: { recordId: key, name: `Corrupto (${key})` },
          binary: { arrayBuffer: corruptCopy, fileName: `${key}.bin` },
          missing: false
        });
      }
    },

    setBinary(recordId, binaryPayload) {
      const key = String(recordId);
      const existing = records.get(key);
      const stored = binaryPayload && typeof binaryPayload === 'object'
        ? {
            arrayBuffer: binaryPayload.arrayBuffer !== undefined
              ? toIndependentArrayBuffer(binaryPayload.arrayBuffer)
              : null,
            mimeType: binaryPayload.mimeType,
            fileName: binaryPayload.fileName,
            metadata: binaryPayload.metadata
          }
        : null;
      if (existing) {
        existing.binary = stored;
      } else {
        records.set(key, { meta: { recordId: key }, binary: stored, missing: false });
      }
    },

    clear() {
      records.clear();
    },

    async listRecordings(filter = {}) {
      ensureMockConnected();
      const matched = [];
      for (const entry of records.values()) {
        if (entry.missing) continue;
        if (matchesFilter(entry.meta, filter)) {
          matched.push({ ...entry.meta });
        }
      }
      const offset = Number.isInteger(filter?.offset) && filter.offset > 0 ? filter.offset : 0;
      const limit = Number.isInteger(filter?.limit) && filter.limit >= 0 ? filter.limit : matched.length;
      return matched.slice(offset, offset + limit);
    },

    async getRecordingById(recordId) {
      ensureMockConnected(recordId);
      const entry = records.get(String(recordId));
      if (!entry || entry.missing) return null;
      return { ...entry.meta };
    },

    async getAudioBinary(recordId) {
      ensureMockConnected(recordId);
      const entry = records.get(String(recordId));
      if (!entry || entry.missing || !entry.binary) return null;
      return {
        arrayBuffer: entry.binary.arrayBuffer ? entry.binary.arrayBuffer.slice(0) : null,
        mimeType: entry.binary.mimeType,
        fileName: entry.binary.fileName,
        metadata: entry.binary.metadata ? { ...entry.binary.metadata } : undefined
      };
    }
  };
}

/**
 * Proveedor real de Base de Datos local sobre HTTP (`/api/db/*`) servido por `server.mjs`
 * leyendo en modo solo lectura la carpeta `data base/` del proyecto.
 *
 * Implementa estrictamente el contrato `DatabaseProvider` de ADR-004 (`databaseAdapter.js`):
 * - `id`, `name`, `isConnected()`
 * - `listRecordings(filter)` -> retorna Array de registros paginados (servidor)
 * - `getRecordingById(recordId)` -> metadatos del registro o `null`
 * - `getAudioBinary(recordId)` -> `{ arrayBuffer, mimeType, fileName, metadata }`
 *
 * Adicionalmente expone `probe(forceRefresh)` y `getLastPageMeta()` para paginación
 * y filtrado eficiente del lado del servidor sobre catálogos de >100 000 grabaciones.
 */

export function createLocalFolderDatabaseProvider(baseUrl = '') {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  const apiPrefix = cleanBase ? `${cleanBase}` : '';
  const staticPrefix = cleanBase ? `${cleanBase}/` : './';
  let connected = false;
  let staticMode = false;
  let staticCatalog = null;
  let staticById = new Map();
  let providerId = 'local-folder-db';
  let providerName = 'BD Local (data base)';
  let lastPageMeta = {
    totalRecords: 0,
    totalMatches: 0,
    offset: 0,
    limit: 50,
    group: 'all',
    role: 'all',
    query: '',
    groups: []
  };

  async function loadStaticDemoCatalog() {
    try {
      const resp = await fetch(`${staticPrefix}demo_db/catalog.json`, {
        method: 'GET',
        cache: 'no-store'
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      if (!data || !Array.isArray(data.records) || data.records.length === 0) return null;
      staticCatalog = data;
      staticById = new Map();
      for (const r of data.records) {
        if (r && r.recordId) staticById.set(r.recordId, r);
      }
      staticMode = true;
      connected = true;
      providerId = data.providerId || 'static-demo-db';
      providerName = data.providerName || 'BD Demo Web (20 audios · Sanos + Parkinson)';
      lastPageMeta = {
        ...lastPageMeta,
        totalRecords: data.records.length,
        totalMatches: data.records.length,
        groups: Array.isArray(data.groups) ? data.groups : []
      };
      return {
        connected: true,
        providerId,
        providerName,
        totalRecords: data.records.length,
        groups: lastPageMeta.groups
      };
    } catch {
      return null;
    }
  }

  async function probe(forceRefresh = false) {
    try {
      const qs = forceRefresh ? '?refresh=1' : '';
      const resp = await fetch(`${apiPrefix}/api/db/info${qs}`, {
        method: 'GET',
        cache: 'no-store'
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.connected) {
          staticMode = false;
          connected = true;
          providerId = data.providerId || 'local-folder-db';
          providerName = data.providerName || 'BD Local (data base)';
          lastPageMeta = {
            ...lastPageMeta,
            totalRecords: Number(data.totalRecords) || 0,
            totalMatches: Number(data.totalRecords) || 0,
            groups: Array.isArray(data.groups) ? data.groups : []
          };
          return data;
        }
      }
    } catch {
      // Sin servidor local /api/db/* -> intentar catálogo estático demo_db/catalog.json
    }

    const staticInfo = await loadStaticDemoCatalog();
    if (staticInfo) return staticInfo;

    connected = false;
    return { connected: false };
  }

  return {
    get id() {
      return providerId;
    },
    get name() {
      return providerName;
    },
    supportsServerPagination: true,

    isConnected() {
      return connected;
    },

    probe,

    getLastPageMeta() {
      return {
        ...lastPageMeta,
        groups: Array.isArray(lastPageMeta.groups) ? [...lastPageMeta.groups] : []
      };
    },

    async listRecordings(filter = {}) {
      const group = filter?.group ? String(filter.group) : 'all';
      const role = filter?.role ? String(filter.role) : 'all';
      const q = filter?.search ?? filter?.q ?? '';
      const offset = Number.isFinite(Number(filter?.offset)) ? Math.max(0, Number(filter.offset)) : 0;
      const limit = Number.isFinite(Number(filter?.limit)) ? Math.max(1, Number(filter.limit)) : 50;

      if (staticMode && staticCatalog) {
        const tokens = String(q).trim().toLowerCase().split(/\s+/).filter(Boolean);
        const filtered = staticCatalog.records.filter((rec) => {
          if (group && group !== 'all' && rec.group !== group && !String(rec.recordId).startsWith(`${group}/`)) {
            return false;
          }
          if (role === 'post_matched' && !rec.hasBasalMatch) return false;
          if (role === 'basal' && rec.pairRole !== 'basal') return false;
          if (role === 'unpaired' && (rec.hasBasalMatch || rec.pairRole === 'basal')) return false;
          if (tokens.length > 0) {
            const hay = `${rec.recordId} ${rec.fileName} ${rec.subjectId || ''} ${rec.alterationLabel || ''} ${rec.targetUnitLabel || ''} ${rec.pairRole || ''}`.toLowerCase();
            for (const tk of tokens) {
              if (!hay.includes(tk)) return false;
            }
          }
          return true;
        });
        lastPageMeta = {
          totalRecords: staticCatalog.records.length,
          totalMatches: filtered.length,
          offset,
          limit,
          group,
          role,
          query: String(q),
          groups: Array.isArray(staticCatalog.groups) ? staticCatalog.groups : []
        };
        return filtered.slice(offset, offset + limit);
      }

      const params = new URLSearchParams();
      params.set('group', group);
      if (role && role !== 'all') params.set('role', role);
      if (q) params.set('q', String(q));
      params.set('offset', String(offset));
      params.set('limit', String(limit));
      if (filter?.refresh) params.set('refresh', '1');

      const resp = await fetch(`${apiPrefix}/api/db/recordings?${params.toString()}`, {
        method: 'GET',
        cache: 'no-store'
      });

      if (!resp.ok) {
        let msg = `HTTP ${resp.status}`;
        try {
          const errJson = await resp.json();
          if (errJson?.message) msg = errJson.message;
        } catch {
          // Mantener mensaje HTTP
        }
        if (resp.status === 404) {
          connected = false;
        }
        throw new Error(`No se pudo listar la base de datos local (${msg}).`);
      }

      const data = await resp.json();
      connected = Boolean(data?.connected !== false);
      if (data?.providerName) providerName = String(data.providerName);

      lastPageMeta = {
        totalRecords: Number(data?.totalRecords) || 0,
        totalMatches: Number(data?.totalMatches) || 0,
        offset: Number(data?.offset) || 0,
        limit: Number(data?.limit) || limit,
        group: String(data?.group || group),
        role: String(data?.role || role),
        query: String(data?.query ?? q),
        groups: Array.isArray(data?.groups) ? data.groups : lastPageMeta.groups
      };

      return Array.isArray(data?.records) ? data.records : [];
    },

    async getRecordingById(recordId) {
      if (staticMode && staticCatalog) {
        return staticById.get(String(recordId)) || null;
      }
      const qs = new URLSearchParams({ id: String(recordId), meta: '1' });
      const resp = await fetch(`${apiPrefix}/api/db/recording?${qs.toString()}`, {
        method: 'GET',
        cache: 'no-store'
      });
      if (resp.status === 404) return null;
      if (!resp.ok) {
        throw new Error(`Error al consultar metadatos de "${recordId}" (HTTP ${resp.status}).`);
      }
      return await resp.json();
    },

    async getAudioBinary(recordId) {
      if (staticMode && staticCatalog) {
        const rec = staticById.get(String(recordId));
        if (!rec || !rec.audioUrl) return null;
        const resp = await fetch(`${staticPrefix}${rec.audioUrl}`, {
          method: 'GET',
          cache: 'force-cache'
        });
        if (!resp.ok) {
          throw new Error(`Error al descargar audio demo "${recordId}" (HTTP ${resp.status}).`);
        }
        const arrayBuffer = await resp.arrayBuffer();
        return {
          arrayBuffer,
          mimeType: rec.mimeType || 'audio/wav',
          fileName: rec.fileName || String(recordId).split('/').pop()
        };
      }
      const qs = new URLSearchParams({ id: String(recordId) });
      const resp = await fetch(`${apiPrefix}/api/db/recording?${qs.toString()}`, {
        method: 'GET',
        cache: 'no-store'
      });
      if (resp.status === 404) return null;
      if (!resp.ok) {
        throw new Error(`Error al descargar audio "${recordId}" (HTTP ${resp.status}).`);
      }
      const arrayBuffer = await resp.arrayBuffer();
      const mimeType = resp.headers.get('content-type') || 'audio/wav';
      const parts = String(recordId).split('/');
      const rawName = parts[parts.length - 1] || String(recordId);
      const fileName = rawName === '.wav' ? `carpeta_${parts[0] || '0'}_sin_nombre.wav` : rawName;

      return {
        arrayBuffer,
        mimeType,
        fileName
      };
    },

    async resolveBasalPair(recordId) {
      if (staticMode && staticCatalog) {
        return staticCatalog.pairsById?.[String(recordId)] || null;
      }
      const qs = new URLSearchParams({ id: String(recordId) });
      const resp = await fetch(`${apiPrefix}/api/db/pair?${qs.toString()}`, {
        method: 'GET',
        cache: 'no-store'
      });
      if (resp.status === 404) return null;
      if (!resp.ok) {
        throw new Error(`Error al resolver par BASAL/POST de "${recordId}" (HTTP ${resp.status}).`);
      }
      return await resp.json();
    }
  };
}

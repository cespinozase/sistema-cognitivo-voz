/**
 * Vista UI de Adquisición Universal de Audio (Archivo local, Base de Datos y
 * barra contextual de procedencia, segmento > 12 s y política de canales > 1 ch).
 *
 * Cumple ADR-002, ADR-004, ADR-005 y ADR-007 del proyecto SISTEMA_COGNITIVO_VOZ:
 * - Cero `innerHTML` inseguro (construcción 100 % DOM API pura).
 * - Guardas nulas en todos los nodos opcionales del contrato DOM.
 * - Cero datos ficticios en el panel de Base de Datos cuando no hay proveedor configurado.
 *
 * Agente 6 — Interfaz y Experiencia de Usuario.
 */
import {
  AUDIO_CONFIG,
  AUDIO_FORMATS,
  CHANNEL_POLICIES,
  FSM_STATES,
  SOURCE_TYPES
} from '../config/constants.js';
import { summarizeProvenanceShort } from '../audio/audioMetadata.js';
import {
  describeRecordingClinicalTarget,
  isInterSubjectReferenceScope
} from '../audio/basalPostLinker.js';

const SOURCE_BADGE_MAP = Object.freeze({
  [SOURCE_TYPES.MICROPHONE]: Object.freeze({ text: '[MIC]', cls: 'source-badge--mic' }),
  [SOURCE_TYPES.FILE]: Object.freeze({ text: '[ARCHIVO]', cls: 'source-badge--file' }),
  [SOURCE_TYPES.DATABASE]: Object.freeze({ text: '[BD]', cls: 'source-badge--db' })
});

const DB_FORMAT_LABELS = Object.freeze({
  [AUDIO_FORMATS.WAV_PCM]: 'WAV PCM',
  [AUDIO_FORMATS.WAV_FLOAT]: 'WAV Float',
  [AUDIO_FORMATS.AIFF]: 'AIFF',
  [AUDIO_FORMATS.FLAC]: 'FLAC',
  [AUDIO_FORMATS.MP3]: 'MP3',
  [AUDIO_FORMATS.M4A_AAC]: 'M4A/AAC',
  [AUDIO_FORMATS.OGG_VORBIS]: 'OGG/Vorbis',
  [AUDIO_FORMATS.OGG_OPUS]: 'OGG/Opus',
  [AUDIO_FORMATS.WEBM_OPUS]: 'WebM/Opus',
  [AUDIO_FORMATS.PCM_LIVE]: 'PCM',
  [AUDIO_FORMATS.UNKNOWN]: 'Audio'
});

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

function formatDbFormat(rawFmt) {
  if (!rawFmt || typeof rawFmt !== 'string') return '--';
  const key = rawFmt.trim().toLowerCase();
  if (!key) return '--';
  return DB_FORMAT_LABELS[key] || key.toUpperCase();
}

function formatDbSampleRate(fs) {
  if (!Number.isFinite(fs) || fs <= 0) return '--';
  return `${(fs / 1000).toFixed(1)} kHz`;
}

function formatDbChannels(ch) {
  if (!Number.isFinite(ch) || ch <= 0) return '--';
  return `${Math.round(ch)} ch`;
}

function formatDbDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '--';
  return `${sec.toFixed(1)} s`;
}

function formatDbDate(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return '--';
  const d = new Date(isoStr);
  if (!Number.isFinite(d.getTime())) return isoStr.slice(0, 16);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

function stripLeadingBadge(summaryText) {
  return String(summaryText || '').replace(/^\[(?:MIC|ARCHIVO|BD|AUDIO)\]\s*/i, '').trim();
}

function buildQualityPillInfo(canonicalAudio) {
  if (!canonicalAudio || typeof canonicalAudio !== 'object') {
    return { show: false, text: '', title: '', severity: 'ok' };
  }

  const quality = canonicalAudio.quality || {};
  const isLossy = Boolean(canonicalAudio.isLossy);
  const grade = quality.grade || 'OK';
  const warnings = Array.isArray(canonicalAudio.warnings) ? canonicalAudio.warnings : [];

  const tokens = [];
  const details = [];
  let severity = 'ok';

  const pushIssue = (token, sev, detailMsg) => {
    if (token && !tokens.includes(token)) tokens.push(token);
    if (sev === 'error') severity = 'error';
    else if (sev === 'warn' && severity === 'ok') severity = 'warn';
    if (detailMsg && !details.includes(detailMsg)) details.push(detailMsg);
  };

  if (quality.isSilent) {
    pushIssue(
      'SILENCIO',
      'error',
      `Señal silenciosa (RMS ${Number.isFinite(quality.rmsDb) ? quality.rmsDb.toFixed(1) : '--'} dBFS).`
    );
  }

  if (quality.hasSaturation) {
    pushIssue(
      'CLIPPING',
      'error',
      `Saturación severa (${quality.clippingSamples || 0} muestras >= 0.99).`
    );
  } else if (quality.hasClipping) {
    pushIssue(
      'CLIPPING',
      'warn',
      `Clipping detectado (${quality.clippingSamples || 0} muestras >= 0.99).`
    );
  }

  if (quality.phaseInversionRisk) {
    const rStr = Number.isFinite(quality.channelCorrelation)
      ? quality.channelCorrelation.toFixed(2)
      : 'negativa';
    pushIssue(
      'FASE INV.',
      'warn',
      `Riesgo de inversión de fase entre canales (r_LR = ${rStr}). No se recomienda mezclar a mono.`
    );
  }

  if (isLossy) {
    pushIssue(
      'CON PÉRDIDA',
      'warn',
      'Formato con compresión lossy: puede sesgar HNR, Shimmer, CPPS y alta frecuencia (2–4 kHz).'
    );
  }

  if (quality.unsupportedLowSampleRate) {
    pushIssue(
      'Fs BAJA',
      'warn',
      `Frecuencia de muestreo inferior al mínimo científico (${AUDIO_CONFIG.MIN_SUPPORTED_FS} Hz).`
    );
  }

  if (quality.hasNanOrInf) {
    pushIssue(
      'NaN SANIT.',
      grade === 'INVALID' ? 'error' : 'warn',
      `Se sanitizaron ${quality.nonFiniteSamples || 0} muestras NaN/Infinity solo en la copia de trabajo.`
    );
  }

  if (Number.isFinite(quality.dcOffset) && Math.abs(quality.dcOffset) > 0.05) {
    pushIssue(
      'DC ALTO',
      'warn',
      `Desplazamiento DC elevado (${quality.dcOffset.toFixed(4)}).`
    );
  }

  const hasExtMismatch = warnings.some((w) => w && w.code === 'EXTENSION_MISMATCH');
  if (hasExtMismatch) {
    pushIssue(
      'EXT. DISTINTA',
      'warn',
      'La extensión del archivo no coincide con su firma binaria real.'
    );
  }

  // Agregar mensajes descriptivos provenientes de warnings estructurados
  for (let i = 0; i < warnings.length; i++) {
    const w = warnings[i];
    if (w && typeof w.message === 'string' && w.message.trim()) {
      if (!details.includes(w.message.trim())) {
        details.push(w.message.trim());
      }
    }
  }

  if (grade === 'OK' && !isLossy && tokens.length === 0) {
    return { show: false, text: '', title: '', severity: 'ok' };
  }

  if (tokens.length === 0) {
    pushIssue(
      grade === 'INVALID' ? 'INVÁLIDA' : 'REVISAR',
      grade === 'INVALID' ? 'error' : 'warn',
      `Calidad de audio reportada: ${grade}.`
    );
  }

  const label = tokens.length > 1 ? `${tokens[0]} +${tokens.length - 1}` : tokens[0];
  return {
    show: true,
    text: label,
    title: details.join(' | ') || label,
    severity: severity === 'ok' ? 'warn' : severity
  };
}

function buildSegmentLabel(startSec, totalDurSec) {
  const winSpan = AUDIO_CONFIG.DURATION_SEC;
  const total = Number.isFinite(totalDurSec) && totalDurSec > 0 ? totalDurSec : 0;
  const maxStart = Math.max(0, total - winSpan);
  const start = Math.max(0, Math.min(maxStart, Number.isFinite(startSec) ? startSec : 0));
  const end = Math.min(total, start + winSpan);
  return `Ventana ${start.toFixed(1)}–${end.toFixed(1)} s / ${total.toFixed(1)} s`;
}

function matchesSearchFilter(record, queryLower) {
  if (!queryLower) return true;
  const fields = [
    record?.recordId,
    record?.id,
    record?.audioId,
    record?.name,
    record?.subjectId,
    record?.fileName,
    record?.format,
    Array.isArray(record?.tags) ? record.tags.join(' ') : ''
  ];
  for (let i = 0; i < fields.length; i++) {
    const val = fields[i];
    if (typeof val === 'string' && val.toLowerCase().includes(queryLower)) {
      return true;
    }
  }
  return false;
}

/**
 * Crea el controlador UI para adquisición universal (archivo local, base de datos,
 * selección de segmento > 12 s y política de canal > 1 ch).
 *
 * @param {ReturnType<import('../state/store.js').createStore>} store
 * @param {{
 *   onImportFile?: (file: File) => void,
 *   onSelectDbRecord?: (recordId: string) => void,
 *   onRefreshDb?: () => void,
 *   onSegmentChange?: (startSec: number) => void,
 *   onChannelPolicyChange?: (policy: string) => void
 * }} [callbacks={}]
 */
export function createUniversalSourceView(store, callbacks = {}) {
  const cb = callbacks && typeof callbacks === 'object' ? callbacks : {};

  let dom = null;
  let initialized = false;
  let drawerOpen = false;
  let importErrorMsg = null;
  let lastSeenCanonicalAudio = null;
  let lastChannelSig = '';
  let lastDbRenderSig = '';
  let lastDbGroupsSig = '';
  let dbSearchTimer = null;
  let isDraggingSegment = false;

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
    return {
      btnImportFile: byId('btn-import-file'),
      inputAudioFile: byId('input-audio-file'),
      btnOpenDb: byId('btn-open-db'),
      dbDrawer: byId('db-drawer'),
      btnDbClose: byId('btn-db-close'),
      btnDbRefresh: byId('btn-db-refresh'),
      dbStatusBadge: byId('db-status-badge'),
      dbGroupSelect: byId('db-group-select'),
      dbRoleSelect: byId('db-role-select'),
      dbSearchInput: byId('db-search-input'),
      dbListBody: byId('db-list-body'),
      dbEmptyMsg: byId('db-empty-msg'),
      dbPagination: byId('db-pagination'),
      dbPageInfo: byId('db-page-info'),
      btnDbPrev: byId('btn-db-prev'),
      btnDbNext: byId('btn-db-next'),
      sourceContextBar: byId('source-context-bar'),
      sourceBadge: byId('source-badge'),
      sourceMetaSummary: byId('source-meta-summary'),
      sourceQualityPill: byId('source-quality-pill'),
      segmentControlGroup: byId('segment-control-group'),
      segmentStartRange: byId('segment-start-range'),
      segmentStartLabel: byId('segment-start-label'),
      channelControlGroup: byId('channel-control-group'),
      channelSelect: byId('channel-select')
    };
  }

  function renderDbUnconfiguredMessage(container, providerName, dbError) {
    container.replaceChildren();

    const titleEl = document.createElement('div');
    titleEl.className = 'db-empty-msg__title';
    titleEl.textContent =
      providerName && providerName !== 'No configurado'
        ? `Proveedor "${providerName}" desconectado`
        : 'Proveedor de base de datos no configurado';
    container.appendChild(titleEl);

    const hintEl = document.createElement('div');
    hintEl.className = 'db-empty-msg__hint';
    hintEl.appendChild(
      document.createTextNode('Conecte un proveedor real implementando DatabaseProvider mediante ')
    );
    const codeEl = document.createElement('code');
    codeEl.className = 'db-code';
    codeEl.textContent = 'window.__VOICE_APP__.setDatabaseProvider(provider)';
    hintEl.appendChild(codeEl);
    hintEl.appendChild(document.createTextNode('.'));
    container.appendChild(hintEl);

    if (dbError) {
      const errEl = document.createElement('div');
      errEl.className = 'db-empty-msg__error';
      errEl.textContent = `Detalle: ${typeof dbError === 'string' ? dbError : dbError.message || String(dbError)}`;
      container.appendChild(errEl);
    }
  }

  function renderDbSimpleMessage(container, text, isError = false) {
    container.replaceChildren();
    const msgEl = document.createElement('div');
    msgEl.className = isError ? 'db-empty-msg__error' : 'db-empty-msg__hint';
    msgEl.textContent = text;
    container.appendChild(msgEl);
  }

  function formatCountEs(n) {
    if (!Number.isFinite(n)) return '0';
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  function syncDbDrawer() {
    if (!dom) return;
    const source = store.state.source || {};
    const connected = Boolean(source.dbConnected);
    const providerName = source.dbProviderName || 'No configurado';
    const catalog = Array.isArray(source.dbCatalog) ? source.dbCatalog : [];
    const dbError = source.dbError || null;
    const serverPaginated = Boolean(source.dbServerPaginated);
    const totalRecords = Number(source.dbTotalRecords) || catalog.length;
    const totalMatches = serverPaginated ? (Number(source.dbTotalMatches) || 0) : catalog.length;
    const offset = Number(source.dbOffset) || 0;
    const limit = Number(source.dbLimit) || 50;
    const activeGroup = String(source.dbGroup || 'all');
    const activeRole = String(source.dbRole || 'all');
    const dbGroups = Array.isArray(source.dbGroups) ? source.dbGroups : [];
    const dbLoading = Boolean(source.dbLoading);
    const searchRaw = dom.dbSearchInput ? dom.dbSearchInput.value : '';
    const searchLower = searchRaw.trim().toLowerCase();
    const activeRecordId =
      source.canonicalAudio?.recordId ||
      source.canonicalAudio?.metadata?.recordId ||
      source.canonicalAudio?.metadata?.dbMetadata?.recordId ||
      null;

    // Estado visible del cajón flotante
    if (dom.dbDrawer) {
      dom.dbDrawer.hidden = !drawerOpen;
      dom.dbDrawer.classList.toggle('db-drawer--open', drawerOpen);
    }

    if (dom.btnOpenDb) {
      dom.btnOpenDb.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false');
      const isDbSourceActive =
        source.sourceType === SOURCE_TYPES.DATABASE && Boolean(source.canonicalAudio);
      dom.btnOpenDb.classList.toggle('sci-btn--active-violet', drawerOpen || isDbSourceActive);
    }

    if (dom.dbStatusBadge) {
      const countSuffix = connected && totalRecords > 0 ? ` · ${formatCountEs(totalRecords)}` : '';
      const badgeText = connected ? `CONECTADO · ${providerName}${countSuffix}` : 'NO CONFIGURADO';
      setTextIfChanged(dom.dbStatusBadge, badgeText);
      dom.dbStatusBadge.classList.toggle('db-status-badge--connected', connected);
      dom.dbStatusBadge.classList.toggle('db-status-badge--unconfigured', !connected);
      dom.dbStatusBadge.classList.toggle('db-status-badge--error', Boolean(dbError));
    }

    if (dom.dbSearchInput) {
      dom.dbSearchInput.disabled = !connected;
      if (!connected && dom.dbSearchInput.value !== '') {
        dom.dbSearchInput.value = '';
      }
    }

    // Selector de subcarpeta/grupo (cuando la BD soporta grupos del servidor)
    if (dom.dbGroupSelect) {
      const showGroups = connected && serverPaginated && dbGroups.length > 0;
      setVisible(dom.dbGroupSelect, showGroups);
      if (showGroups) {
        const gSig = `${totalRecords}|${dbGroups.map((g) => `${g.id}:${g.count}`).join(',')}`;
        if (gSig !== lastDbGroupsSig) {
          lastDbGroupsSig = gSig;
          dom.dbGroupSelect.replaceChildren();
          const optAll = document.createElement('option');
          optAll.value = 'all';
          optAll.textContent = `Todas (${formatCountEs(totalRecords)})`;
          dom.dbGroupSelect.appendChild(optAll);
          for (let i = 0; i < dbGroups.length; i++) {
            const g = dbGroups[i];
            const opt = document.createElement('option');
            opt.value = String(g.id);
            opt.textContent = `${g.label || g.id} (${formatCountEs(g.count)})`;
            dom.dbGroupSelect.appendChild(opt);
          }
        }
        if (dom.dbGroupSelect.value !== activeGroup) {
          dom.dbGroupSelect.value = activeGroup;
        }
        dom.dbGroupSelect.disabled = dbLoading;
      }
    }

    if (dom.dbRoleSelect) {
      const showRole = connected && serverPaginated;
      setVisible(dom.dbRoleSelect, showRole);
      if (showRole) {
        if (dom.dbRoleSelect.value !== activeRole) {
          dom.dbRoleSelect.value = activeRole;
        }
        dom.dbRoleSelect.disabled = dbLoading;
      }
    }

    // Barra de paginación inferior del cajón
    if (dom.dbPagination) {
      const showPager = connected && serverPaginated;
      setVisible(dom.dbPagination, showPager);
      if (showPager) {
        const fromIdx = totalMatches > 0 ? offset + 1 : 0;
        const toIdx = Math.min(totalMatches, offset + catalog.length);
        const pageNum = Math.floor(offset / limit) + 1;
        const totalPages = Math.max(1, Math.ceil(totalMatches / limit));
        const infoText = dbLoading
          ? 'Consultando base de datos...'
          : `Mostrando ${formatCountEs(fromIdx)}–${formatCountEs(toIdx)} de ${formatCountEs(totalMatches)} · Pág. ${formatCountEs(pageNum)}/${formatCountEs(totalPages)}`;
        setTextIfChanged(dom.dbPageInfo, infoText);
        if (dom.btnDbPrev) dom.btnDbPrev.disabled = dbLoading || offset <= 0;
        if (dom.btnDbNext) dom.btnDbNext.disabled = dbLoading || offset + limit >= totalMatches;
      }
    }

    if (dom.btnDbRefresh) {
      dom.btnDbRefresh.disabled = !connected || dbLoading;
    }

    // Evitar reconstruir la tabla si no cambió ningún dato relevante
    const errorKey = dbError ? (typeof dbError === 'string' ? dbError : dbError.message || 'err') : '';
    const renderSig = [
      connected ? '1' : '0',
      serverPaginated ? 'S' : 'C',
      dbLoading ? 'L' : 'R',
      providerName,
      errorKey,
      String(totalMatches),
      String(offset),
      activeGroup,
      activeRole,
      String(catalog.length),
      catalog.map((r) => r?.recordId || r?.id || '').join(','),
      serverPaginated ? '' : searchLower,
      String(activeRecordId || '')
    ].join('|');

    if (renderSig === lastDbRenderSig) return;
    lastDbRenderSig = renderSig;

    if (!connected) {
      if (dom.dbListBody) dom.dbListBody.replaceChildren();
      if (dom.dbEmptyMsg) {
        renderDbUnconfiguredMessage(dom.dbEmptyMsg, providerName, dbError);
        setVisible(dom.dbEmptyMsg, true);
      }
      return;
    }

    const filtered = serverPaginated
      ? catalog
      : catalog.filter((rec) => matchesSearchFilter(rec, searchLower));

    if (dom.dbListBody) {
      dom.dbListBody.replaceChildren();
      if (filtered.length > 0) {
        const frag = document.createDocumentFragment();
        for (let i = 0; i < filtered.length; i++) {
          const rec = filtered[i] || {};
          const recId = String(rec.recordId ?? rec.id ?? '');
          const tr = document.createElement('tr');
          if (activeRecordId && recId === activeRecordId) {
            tr.className = 'db-row--active';
          }

          // 1. ID
          const tdId = document.createElement('td');
          tdId.className = 'db-cell-id';
          tdId.textContent = recId || '--';
          if (rec.audioId) {
            tdId.title = `ID: ${recId} · AudioID: ${rec.audioId}`;
          }
          tr.appendChild(tdId);

          // 2. Nombre (+ sujeto si existe)
          const tdName = document.createElement('td');
          tdName.className = 'db-cell-name';
          const nameSpan = document.createElement('span');
          nameSpan.textContent = rec.name || rec.fileName || '--';
          tdName.appendChild(nameSpan);
          if (rec.subjectId) {
            const subjSpan = document.createElement('span');
            subjSpan.className = 'db-subject-tag';
            subjSpan.textContent = rec.subjectId;
            tdName.appendChild(subjSpan);
          }
          if (rec.alterationLabel && rec.alterationType !== 'UNSPECIFIED') {
            const altSpan = document.createElement('span');
            altSpan.className = 'db-subject-tag';
            altSpan.textContent = rec.alterationLabel;
            tdName.appendChild(altSpan);
          }
          if (rec.targetUnitLabel && rec.unitKind) {
            const unitSpan = document.createElement('span');
            unitSpan.className = 'db-subject-tag';
            unitSpan.textContent = rec.targetUnitLabel;
            tdName.appendChild(unitSpan);
          }
          if (rec.hasBasalMatch && rec.pairedBasalId) {
            const pairSpan = document.createElement('span');
            pairSpan.className = 'db-pair-badge db-pair-badge--post';
            const isCrossRef = isInterSubjectReferenceScope(rec.comparisonScope);
            pairSpan.textContent = isCrossRef
              ? `${rec.sessionLabel || 'ALT.'} ↔ REF. SANA`.trim()
              : `POST ${rec.sessionLabel || ''} ↔ BASAL`.trim();
            pairSpan.title = isCrossRef
              ? `Vinculación automática con control sano equivalente: ${rec.pairedBasalId}`
              : `Vinculación automática con BASAL real: ${rec.pairedBasalId}`;
            tdName.appendChild(pairSpan);
          } else if (rec.pairRole === 'basal') {
            const pairSpan = document.createElement('span');
            pairSpan.className = 'db-pair-badge db-pair-badge--basal';
            pairSpan.textContent = `BASAL ${rec.sessionLabel || ''}`.trim();
            pairSpan.title = 'Toma de referencia inicial (BASAL)';
            tdName.appendChild(pairSpan);
          } else if (rec.pairStatus === 'NO_BASAL_MATCH' || rec.pairRole === 'unpaired') {
            const pairSpan = document.createElement('span');
            pairSpan.className = 'db-pair-badge db-pair-badge--unpaired';
            pairSpan.textContent = 'SIN PAR';
            pairSpan.title = 'Sin registro BASAL correlativo en la biblioteca';
            tdName.appendChild(pairSpan);
          }
          tdName.title = [
            rec.name || rec.fileName || '',
            rec.alterationLabel ? `Condición: ${rec.alterationLabel}` : '',
            rec.targetUnitLabel ? `Unidad: ${rec.targetUnitLabel}` : '',
            rec.subjectId ? `Sujeto: ${rec.subjectId}` : '',
            rec.stimulusId ? `Estímulo: ${rec.stimulusId}` : '',
            rec.pairedBasalId ? `BASAL auto: ${rec.pairedBasalId}` : '',
            Array.isArray(rec.tags) && rec.tags.length > 0 ? `Tags: ${rec.tags.join(', ')}` : ''
          ]
            .filter(Boolean)
            .join(' · ');
          tr.appendChild(tdName);

          // 3. Formato
          const tdFmt = document.createElement('td');
          tdFmt.className = 'db-cell-fmt';
          tdFmt.textContent = formatDbFormat(rec.format);
          tr.appendChild(tdFmt);

          // 4. Fs
          const tdFs = document.createElement('td');
          tdFs.className = 'num';
          tdFs.textContent = formatDbSampleRate(rec.sampleRate);
          tr.appendChild(tdFs);

          // 5. Canales
          const tdCh = document.createElement('td');
          tdCh.className = 'num';
          tdCh.textContent = formatDbChannels(rec.channelCount);
          tr.appendChild(tdCh);

          // 6. Duración
          const tdDur = document.createElement('td');
          tdDur.className = 'num';
          tdDur.textContent = formatDbDuration(rec.durationSeconds);
          tr.appendChild(tdDur);

          // 7. Fecha
          const tdDate = document.createElement('td');
          tdDate.className = 'db-cell-date';
          tdDate.textContent = formatDbDate(rec.recordedAt);
          if (rec.recordedAt) tdDate.title = String(rec.recordedAt);
          tr.appendChild(tdDate);

          // 8. Acción: botón Cargar
          const tdAct = document.createElement('td');
          tdAct.className = 'db-cell-action';
          const loadBtn = document.createElement('button');
          loadBtn.type = 'button';
          loadBtn.className = 'sci-btn db-load-btn';
          loadBtn.textContent = 'Cargar';
          loadBtn.dataset.recordId = recId;
          loadBtn.disabled = !recId;
          tdAct.appendChild(loadBtn);
          tr.appendChild(tdAct);

          frag.appendChild(tr);
        }
        dom.dbListBody.appendChild(frag);
      }
    }

    if (dom.dbEmptyMsg) {
      if (dbError) {
        const errText = typeof dbError === 'string' ? dbError : dbError.message || String(dbError);
        renderDbSimpleMessage(dom.dbEmptyMsg, `Error de base de datos: ${errText}`, true);
        setVisible(dom.dbEmptyMsg, true);
      } else if (dbLoading && catalog.length === 0) {
        renderDbSimpleMessage(dom.dbEmptyMsg, 'Indexando y consultando grabaciones...', false);
        setVisible(dom.dbEmptyMsg, true);
      } else if (serverPaginated && filtered.length === 0) {
        const msg = searchRaw.trim()
          ? `Sin resultados en la base de datos para "${searchRaw.trim()}".`
          : 'No hay grabaciones en esta carpeta.';
        renderDbSimpleMessage(dom.dbEmptyMsg, msg, false);
        setVisible(dom.dbEmptyMsg, true);
      } else if (catalog.length === 0) {
        renderDbSimpleMessage(
          dom.dbEmptyMsg,
          'El proveedor está conectado pero no devolvió grabaciones.',
          false
        );
        setVisible(dom.dbEmptyMsg, true);
      } else if (filtered.length === 0) {
        renderDbSimpleMessage(
          dom.dbEmptyMsg,
          `Sin resultados para "${searchRaw.trim()}".`,
          false
        );
        setVisible(dom.dbEmptyMsg, true);
      } else {
        setVisible(dom.dbEmptyMsg, false);
      }
    }
  }

  function syncChannelSelect(canonicalAudio, isBusy) {
    if (!dom) return;
    const chCount = Number.isFinite(canonicalAudio?.channelCount) ? canonicalAudio.channelCount : 1;
    const showChannelSelect = Boolean(canonicalAudio && chCount > 1);

    setVisible(dom.channelControlGroup, showChannelSelect);
    setVisible(dom.channelSelect, showChannelSelect);

    if (!showChannelSelect || !dom.channelSelect) {
      lastChannelSig = '';
      return;
    }

    const phaseRisk = Boolean(canonicalAudio.quality?.phaseInversionRisk);
    const corr = canonicalAudio.quality?.channelCorrelation;
    const chSig = `${chCount}|${phaseRisk ? '1' : '0'}`;

    if (chSig !== lastChannelSig) {
      lastChannelSig = chSig;
      dom.channelSelect.replaceChildren();

      const options = [
        { value: CHANNEL_POLICIES.BEST_ACTIVE, label: 'Auto (mejor canal)', disabled: false },
        { value: CHANNEL_POLICIES.CHANNEL_0, label: 'Canal 1 (L)', disabled: false },
        { value: CHANNEL_POLICIES.CHANNEL_1, label: 'Canal 2 (R)', disabled: false }
      ];

      for (let c = 2; c < chCount; c++) {
        options.push({
          value: `channel-${c}`,
          label: `Canal ${c + 1}`,
          disabled: false
        });
      }

      options.push({
        value: CHANNEL_POLICIES.MONO_MIX_PHASE_CHECKED,
        label: phaseRisk ? 'Mezcla (bloqueada · fase inv.)' : 'Mezcla (verif. fase)',
        disabled: phaseRisk
      });

      const frag = document.createDocumentFragment();
      for (let i = 0; i < options.length; i++) {
        const def = options[i];
        const opt = document.createElement('option');
        opt.value = def.value;
        opt.textContent = def.label;
        opt.disabled = def.disabled;
        frag.appendChild(opt);
      }
      dom.channelSelect.appendChild(frag);
    }

    const activePolicy =
      canonicalAudio.samples?.channelPolicy ||
      store.state.source?.channelPolicy ||
      CHANNEL_POLICIES.BEST_ACTIVE;

    const matchingOpt = Array.from(dom.channelSelect.options).find(
      (opt) => opt.value === activePolicy && !opt.disabled
    );
    if (matchingOpt && dom.channelSelect.value !== activePolicy) {
      dom.channelSelect.value = activePolicy;
    }

    dom.channelSelect.disabled = Boolean(isBusy);
    dom.channelSelect.classList.toggle('source-select--warn', phaseRisk);

    const corrTxt = Number.isFinite(corr) ? `r_LR = ${corr.toFixed(2)}` : 'correlación no disponible';
    const tip = phaseRisk
      ? `Riesgo de inversión de fase (${corrTxt}). Mezcla a mono deshabilitada; seleccione canal individual.`
      : `Selección no destructiva de canal (${chCount} ch · ${corrTxt}). El original permanece intacto.`;
    setTitleIfChanged(dom.channelSelect, tip);
  }

  function syncSegmentControls(canonicalAudio, isBusy) {
    if (!dom) return;
    const totalDur = Number.isFinite(canonicalAudio?.durationSeconds)
      ? canonicalAudio.durationSeconds
      : 0;
    const showSegment = Boolean(canonicalAudio && totalDur > AUDIO_CONFIG.DURATION_SEC);

    setVisible(dom.segmentControlGroup, showSegment);
    if (!showSegment) return;

    const maxStart = Math.max(0, totalDur - AUDIO_CONFIG.DURATION_SEC);
    const activeStart = Math.max(
      0,
      Math.min(maxStart, Number(store.state.source?.activeSegmentStartSec) || 0)
    );

    if (dom.segmentStartRange) {
      const maxStr = maxStart.toFixed(2);
      if (dom.segmentStartRange.min !== '0') dom.segmentStartRange.min = '0';
      if (dom.segmentStartRange.max !== maxStr) dom.segmentStartRange.max = maxStr;
      if (dom.segmentStartRange.step !== '0.1') dom.segmentStartRange.step = '0.1';
      if (!isDraggingSegment) {
        const valStr = activeStart.toFixed(1);
        if (Math.abs(Number(dom.segmentStartRange.value) - activeStart) > 0.05) {
          dom.segmentStartRange.value = valStr;
        }
      }
      dom.segmentStartRange.disabled = Boolean(isBusy);
    }

    if (dom.segmentStartLabel && !isDraggingSegment) {
      setTextIfChanged(dom.segmentStartLabel, buildSegmentLabel(activeStart, totalDur));
    }
  }

  function syncContextBar() {
    if (!dom) return;
    const source = store.state.source || {};
    const status = store.state.system?.status;
    const isBusy = status === FSM_STATES.ANALYZING || status === FSM_STATES.ACQUIRING;
    const canonicalAudio = source.canonicalAudio || null;

    if (canonicalAudio && canonicalAudio !== lastSeenCanonicalAudio) {
      lastSeenCanonicalAudio = canonicalAudio;
      importErrorMsg = null;
    }

    // Estado del botón ARCHIVO en la barra inferior
    if (dom.btnImportFile) {
      const isFileSource = source.sourceType === SOURCE_TYPES.FILE && Boolean(canonicalAudio);
      dom.btnImportFile.classList.toggle('sci-btn--active-cyan', isFileSource);
      dom.btnImportFile.disabled = status === FSM_STATES.ANALYZING;
    }

    // Si hay error de importación activo, mostrarlo en la barra contextual
    if (importErrorMsg) {
      setVisible(dom.sourceContextBar, true);
      dom.sourceContextBar?.classList.add('source-context-bar--error');

      if (dom.sourceBadge) {
        setTextIfChanged(dom.sourceBadge, '[ERROR]');
        dom.sourceBadge.classList.remove('source-badge--mic', 'source-badge--file', 'source-badge--db');
        dom.sourceBadge.classList.add('source-badge--error');
      }

      if (dom.sourceMetaSummary) {
        setTextIfChanged(dom.sourceMetaSummary, importErrorMsg);
        setTitleIfChanged(dom.sourceMetaSummary, importErrorMsg);
      }

      if (dom.sourceQualityPill) {
        setTextIfChanged(dom.sourceQualityPill, 'IMPORTACIÓN');
        setTitleIfChanged(dom.sourceQualityPill, importErrorMsg);
        dom.sourceQualityPill.classList.remove('quality-pill--warn');
        dom.sourceQualityPill.classList.add('quality-pill--error');
        setVisible(dom.sourceQualityPill, true);
      }

      syncSegmentControls(null, isBusy);
      syncChannelSelect(null, isBusy);
      return;
    }

    dom.sourceContextBar?.classList.remove('source-context-bar--error');

    if (!canonicalAudio) {
      setVisible(dom.sourceContextBar, false);
      syncSegmentControls(null, isBusy);
      syncChannelSelect(null, isBusy);
      return;
    }

    setVisible(dom.sourceContextBar, true);

    // 1. Etiqueta de origen (#source-badge)
    const srcType = canonicalAudio.sourceType || source.sourceType || SOURCE_TYPES.MICROPHONE;
    const badgeSpec = SOURCE_BADGE_MAP[srcType] || SOURCE_BADGE_MAP[SOURCE_TYPES.MICROPHONE];
    if (dom.sourceBadge) {
      setTextIfChanged(dom.sourceBadge, badgeSpec.text);
      dom.sourceBadge.classList.remove(
        'source-badge--mic',
        'source-badge--file',
        'source-badge--db',
        'source-badge--error'
      );
      dom.sourceBadge.classList.add(badgeSpec.cls);
    }

    // 2. Resumen de metadatos (#source-meta-summary) usando summarizeProvenanceShort + target clínico
    if (dom.sourceMetaSummary) {
      const fullShort = summarizeProvenanceShort(canonicalAudio);
      const body = stripLeadingBadge(fullShort);
      const meta = canonicalAudio.metadata || {};
      const estVowel =
        store?.state?.acoustic?.formants?.vowelEstimate ||
        store?.state?.acoustic?.formants?.estimatedVowel ||
        null;
      const clinical = describeRecordingClinicalTarget(
        meta.recordId || canonicalAudio.fileName || '',
        meta.fileName || canonicalAudio.fileName || '',
        {
          estimatedVowel: estVowel,
          group: meta.group || null,
          pathology: meta.pathology || null,
          vowel: meta.vowel || null,
          corpus: meta.corpus || null
        }
      );
      const clinicalPrefix =
        clinical.alterationType !== 'UNSPECIFIED' || clinical.unitKind
          ? `${clinical.compactBadge} · `
          : clinical.acousticUnitLabel
            ? `${clinical.acousticUnitLabel} · `
            : '';
      const dur = Number.isFinite(canonicalAudio.durationSeconds)
        ? canonicalAudio.durationSeconds
        : null;
      const summaryDisplay =
        dur !== null && dur > 0
          ? `${clinicalPrefix}${body} · ${dur.toFixed(1)} s`
          : `${clinicalPrefix}${body}`;
      const fullTitle = [
        clinical.alterationType !== 'UNSPECIFIED' ? `Alteración/Condición: ${clinical.alterationLabel}` : '',
        clinical.unitKind || clinical.acousticUnitLabel ? `Unidad evaluada: ${clinical.displayUnit}` : '',
        fullShort,
        dur !== null ? `Duración: ${dur.toFixed(2)} s` : '',
        canonicalAudio.codec ? `Códec: ${canonicalAudio.codec}` : '',
        canonicalAudio.samples?.channelPolicy ? `Canal: ${canonicalAudio.samples.channelPolicy}` : '',
        canonicalAudio.checksum ? `Checksum: ${canonicalAudio.checksum}` : ''
      ]
        .filter(Boolean)
        .join(' · ');
      setTextIfChanged(dom.sourceMetaSummary, summaryDisplay);
      setTitleIfChanged(dom.sourceMetaSummary, fullTitle);
    }

    // 3. Píldora de calidad (#source-quality-pill)
    if (dom.sourceQualityPill) {
      const pill = buildQualityPillInfo(canonicalAudio);
      setVisible(dom.sourceQualityPill, pill.show);
      if (pill.show) {
        setTextIfChanged(dom.sourceQualityPill, pill.text);
        setTitleIfChanged(dom.sourceQualityPill, pill.title);
        dom.sourceQualityPill.classList.toggle('quality-pill--error', pill.severity === 'error');
        dom.sourceQualityPill.classList.toggle('quality-pill--warn', pill.severity !== 'error');
      }
    }

    // 4. Control de ventana temporal (> 12.0 s) y selector de canal (> 1 ch)
    syncSegmentControls(canonicalAudio, isBusy);
    syncChannelSelect(canonicalAudio, isBusy);
  }

  function sync() {
    if (!initialized || !dom) return;
    syncContextBar();
    syncDbDrawer();
  }

  function openDbDrawer() {
    if (!initialized) return;
    const wasClosed = !drawerOpen;
    drawerOpen = true;
    syncDbDrawer();
    if (wasClosed && store.state.source?.dbConnected) {
      const hasLoadedPage = Array.isArray(store.state.source?.dbCatalog) && store.state.source.dbCatalog.length > 0;
      if (!store.state.source.dbServerPaginated || !hasLoadedPage) {
        if (typeof cb.onRefreshDb === 'function') {
          cb.onRefreshDb();
        }
      }
    }
    if (dom?.dbSearchInput && !dom.dbSearchInput.disabled) {
      dom.dbSearchInput.focus();
    }
  }

  function closeDbDrawer() {
    if (!initialized) return;
    if (!drawerOpen && dom?.dbDrawer?.hidden) return;
    drawerOpen = false;
    syncDbDrawer();
  }

  function toggleDbDrawer() {
    if (drawerOpen) {
      closeDbDrawer();
    } else {
      openDbDrawer();
    }
  }

  function showImportError(msg) {
    importErrorMsg = msg ? String(msg).trim() : null;
    if (initialized) {
      sync();
    }
  }

  function bindEvents() {
    if (!dom) return;

    // 1. Botón e input oculto de archivo local
    addListener(dom.btnImportFile, 'click', () => {
      if (dom.inputAudioFile) {
        dom.inputAudioFile.click();
      }
    });

    addListener(dom.inputAudioFile, 'change', () => {
      if (!dom.inputAudioFile) return;
      const files = dom.inputAudioFile.files;
      const file = files && files.length > 0 ? files[0] : null;
      // Limpiar siempre para permitir re-importar exactamente el mismo archivo
      dom.inputAudioFile.value = '';
      if (!file) return;
      importErrorMsg = null;
      if (typeof cb.onImportFile === 'function') {
        cb.onImportFile(file);
      }
    });

    // 2. Cajón flotante de Base de Datos
    addListener(dom.btnOpenDb, 'click', (e) => {
      e.stopPropagation();
      toggleDbDrawer();
    });

    addListener(dom.btnDbClose, 'click', () => {
      closeDbDrawer();
    });

    addListener(dom.btnDbRefresh, 'click', () => {
      if (store.state.source?.dbConnected && typeof cb.onRefreshDb === 'function') {
        cb.onRefreshDb();
      }
    });

    addListener(dom.dbSearchInput, 'input', () => {
      const source = store.state.source || {};
      if (source.dbServerPaginated && typeof cb.onQueryDb === 'function') {
        clearTimeout(dbSearchTimer);
        const searchVal = dom.dbSearchInput ? dom.dbSearchInput.value.trim() : '';
        const groupVal = dom.dbGroupSelect ? dom.dbGroupSelect.value : source.dbGroup || 'all';
        const roleVal = dom.dbRoleSelect ? dom.dbRoleSelect.value : source.dbRole || 'all';
        dbSearchTimer = setTimeout(() => {
          cb.onQueryDb({
            group: groupVal,
            role: roleVal,
            search: searchVal,
            offset: 0,
            limit: source.dbLimit || 50
          });
        }, 220);
        return;
      }
      syncDbDrawer();
    });

    addListener(dom.dbGroupSelect, 'change', () => {
      const source = store.state.source || {};
      if (!source.dbServerPaginated || typeof cb.onQueryDb !== 'function') return;
      const groupVal = dom.dbGroupSelect ? dom.dbGroupSelect.value : 'all';
      const roleVal = dom.dbRoleSelect ? dom.dbRoleSelect.value : source.dbRole || 'all';
      const searchVal = dom.dbSearchInput ? dom.dbSearchInput.value.trim() : '';
      cb.onQueryDb({
        group: groupVal,
        role: roleVal,
        search: searchVal,
        offset: 0,
        limit: source.dbLimit || 50
      });
    });

    addListener(dom.dbRoleSelect, 'change', () => {
      const source = store.state.source || {};
      if (!source.dbServerPaginated || typeof cb.onQueryDb !== 'function') return;
      const groupVal = dom.dbGroupSelect ? dom.dbGroupSelect.value : source.dbGroup || 'all';
      const roleVal = dom.dbRoleSelect ? dom.dbRoleSelect.value : 'all';
      const searchVal = dom.dbSearchInput ? dom.dbSearchInput.value.trim() : '';
      cb.onQueryDb({
        group: groupVal,
        role: roleVal,
        search: searchVal,
        offset: 0,
        limit: source.dbLimit || 50
      });
    });

    addListener(dom.btnDbPrev, 'click', () => {
      const source = store.state.source || {};
      if (!source.dbServerPaginated || typeof cb.onQueryDb !== 'function') return;
      const limit = source.dbLimit || 50;
      const nextOffset = Math.max(0, (source.dbOffset || 0) - limit);
      cb.onQueryDb({
        group: source.dbGroup || 'all',
        role: source.dbRole || 'all',
        search: source.dbQuery || '',
        offset: nextOffset,
        limit
      });
    });

    addListener(dom.btnDbNext, 'click', () => {
      const source = store.state.source || {};
      if (!source.dbServerPaginated || typeof cb.onQueryDb !== 'function') return;
      const limit = source.dbLimit || 50;
      const nextOffset = (source.dbOffset || 0) + limit;
      if (nextOffset >= (source.dbTotalMatches || 0)) return;
      cb.onQueryDb({
        group: source.dbGroup || 'all',
        role: source.dbRole || 'all',
        search: source.dbQuery || '',
        offset: nextOffset,
        limit
      });
    });

    // Delegación segura de clic sobre botones "Cargar" de la tabla BD
    addListener(dom.dbListBody, 'click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      const btn = target.closest('.db-load-btn');
      if (!btn || btn.disabled) return;
      const recordId = btn.dataset.recordId;
      if (!recordId) return;
      importErrorMsg = null;
      closeDbDrawer();
      if (typeof cb.onSelectDbRecord === 'function') {
        cb.onSelectDbRecord(recordId);
      }
    });

    // Cerrar #db-drawer con Escape o clic fuera
    if (typeof document !== 'undefined') {
      addListener(document, 'keydown', (e) => {
        if (drawerOpen && e.key === 'Escape') {
          e.preventDefault();
          closeDbDrawer();
          dom?.btnOpenDb?.focus();
        }
      });

      addListener(document, 'click', (e) => {
        if (!drawerOpen) return;
        const target = e.target;
        if (!target) return;
        if (dom?.dbDrawer?.contains(target)) return;
        if (dom?.btnOpenDb?.contains(target)) return;
        closeDbDrawer();
      });
    }

    // 3. Control de segmento temporal (> 12.0 s)
    addListener(dom.segmentStartRange, 'pointerdown', () => {
      isDraggingSegment = true;
    });

    const stopDragging = () => {
      isDraggingSegment = false;
    };
    addListener(dom.segmentStartRange, 'pointerup', stopDragging);
    addListener(dom.segmentStartRange, 'pointercancel', stopDragging);
    addListener(dom.segmentStartRange, 'blur', stopDragging);

    addListener(dom.segmentStartRange, 'input', () => {
      if (!dom?.segmentStartRange) return;
      const totalDur = store.state.source?.canonicalAudio?.durationSeconds || 0;
      const val = Number(dom.segmentStartRange.value);
      if (dom.segmentStartLabel && Number.isFinite(val)) {
        setTextIfChanged(dom.segmentStartLabel, buildSegmentLabel(val, totalDur));
      }
    });

    addListener(dom.segmentStartRange, 'change', () => {
      isDraggingSegment = false;
      if (!dom?.segmentStartRange) return;
      const totalDur = store.state.source?.canonicalAudio?.durationSeconds || 0;
      const maxStart = Math.max(0, totalDur - AUDIO_CONFIG.DURATION_SEC);
      const rawVal = Number(dom.segmentStartRange.value);
      const clamped = Number.isFinite(rawVal) ? Math.max(0, Math.min(maxStart, rawVal)) : 0;
      if (dom.segmentStartLabel) {
        setTextIfChanged(dom.segmentStartLabel, buildSegmentLabel(clamped, totalDur));
      }
      if (typeof cb.onSegmentChange === 'function') {
        cb.onSegmentChange(clamped);
      }
    });

    // 4. Selector de política de canal (> 1 ch)
    addListener(dom.channelSelect, 'change', () => {
      if (!dom?.channelSelect) return;
      const policy = dom.channelSelect.value;
      if (policy && typeof cb.onChannelPolicyChange === 'function') {
        cb.onChannelPolicyChange(policy);
      }
    });
  }

  function init() {
    if (initialized) {
      sync();
      return;
    }
    dom = queryDom();
    initialized = true;
    lastSeenCanonicalAudio = store.state.source?.canonicalAudio || null;
    bindEvents();

    if (typeof store?.on === 'function') {
      unsubscribers.push(store.on('source:updated', () => sync()));
      unsubscribers.push(store.on('db:updated', () => sync()));
      unsubscribers.push(store.on('state:changed', () => sync()));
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

    clearTimeout(dbSearchTimer);
    dbSearchTimer = null;
    drawerOpen = false;
    importErrorMsg = null;
    lastSeenCanonicalAudio = null;
    lastChannelSig = '';
    lastDbRenderSig = '';
    lastDbGroupsSig = '';
    isDraggingSegment = false;
    dom = null;
    initialized = false;
  }

  return {
    init,
    sync,
    openDbDrawer,
    closeDbDrawer,
    toggleDbDrawer,
    showImportError,
    destroy
  };
}

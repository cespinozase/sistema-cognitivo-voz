/**
 * Motor puro y determinista de escalas temporales dinámicas para espectrogramas
 * y forma de onda (sin dependencias de DOM ni generadores aleatorios).
 *
 * Adapta automáticamente el eje temporal [0, totalDurationSec] a la duración real
 * completa de cada grabación (1.8 s, 3 s, 5 s, 12 s, 30 s, etc.) sin techos fijos,
 * con soporte para zoom anclado, paneo, ajuste a selección y generación de ticks limpios.
 */

export const MIN_ZOOM_SPAN_SEC = 0.15;

const NICE_TIME_STEPS = Object.freeze([
  0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60
]);

const AUTO_SNAP_EPS = 1e-4;
const EPS = 1e-9;

function clamp(val, min, max) {
  if (!Number.isFinite(val)) return min;
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

/**
 * Crea un estado inicial de escala temporal adaptado automáticamente a `totalDurationSec`.
 * Sin límites arbitrarios de 2, 5, 10 ni 12 s.
 */
export function createTimeScale(totalDurationSec = 0, options = {}) {
  const dur = Number.isFinite(totalDurationSec) && totalDurationSec > 0 ? totalDurationSec : 0;
  const rawSegStart = options && Number.isFinite(options.segmentStartSec) ? options.segmentStartSec : 0;
  const segStart = clamp(rawSegStart, 0, dur);
  const rawSegEnd = options && Number.isFinite(options.segmentEndSec) ? options.segmentEndSec : dur;
  const segEnd = clamp(rawSegEnd, segStart, dur);

  return {
    totalDurationSec: dur,
    viewStartSec: 0,
    viewEndSec: dur,
    mode: 'auto',
    segmentStartSec: segStart,
    segmentEndSec: segEnd
  };
}

/**
 * Garantiza invariantes: 0 <= viewStartSec < viewEndSec <= totalDurationSec
 * (o 0..0 si totalDurationSec <= 0). Función pura (no muta el argumento).
 */
export function clampTimeScale(ts) {
  const dur =
    ts && Number.isFinite(ts.totalDurationSec) && ts.totalDurationSec > 0
      ? ts.totalDurationSec
      : 0;

  if (dur <= 0) {
    return {
      totalDurationSec: 0,
      viewStartSec: 0,
      viewEndSec: 0,
      mode: 'auto',
      segmentStartSec: 0,
      segmentEndSec: 0
    };
  }

  let start = Number.isFinite(ts.viewStartSec) ? ts.viewStartSec : 0;
  let end = Number.isFinite(ts.viewEndSec) ? ts.viewEndSec : dur;

  if (end < start) {
    const tmp = start;
    start = end;
    end = tmp;
  }

  start = clamp(start, 0, dur);
  end = clamp(end, 0, dur);

  const minSpan = Math.min(dur, MIN_ZOOM_SPAN_SEC);
  if (end - start <= 1e-6) {
    const center = clamp(0.5 * (start + end), 0, dur);
    start = center - 0.5 * minSpan;
    end = center + 0.5 * minSpan;
    if (start < 0) {
      start = 0;
      end = Math.min(dur, minSpan);
    }
    if (end > dur) {
      end = dur;
      start = Math.max(0, dur - minSpan);
    }
  }

  const segStart = clamp(
    Number.isFinite(ts.segmentStartSec) ? ts.segmentStartSec : 0,
    0,
    dur
  );
  const segEnd = clamp(
    Number.isFinite(ts.segmentEndSec) ? ts.segmentEndSec : dur,
    segStart,
    dur
  );

  const mode =
    ts.mode === 'manual' || ts.mode === 'selection' || ts.mode === 'auto'
      ? ts.mode
      : 'auto';

  return {
    totalDurationSec: dur,
    viewStartSec: start,
    viewEndSec: end,
    mode,
    segmentStartSec: segStart,
    segmentEndSec: segEnd
  };
}

/**
 * Ajusta la vista al rango completo [0, totalDurationSec] en modo 'auto'.
 */
export function fitAutoTimeScale(ts) {
  const base = clampTimeScale(ts);
  return {
    ...base,
    viewStartSec: 0,
    viewEndSec: base.totalDurationSec,
    mode: 'auto'
  };
}

/**
 * Restaura la escala temporal completa (equivalente a fitAutoTimeScale).
 */
export function restoreTimeScale(ts) {
  return fitAutoTimeScale(ts);
}

/**
 * Aplica zoom temporal multiplicativo (`factor < 1` acerca / ZOOM +, `factor > 1` aleja / ZOOM -)
 * manteniendo la posición relativa de `anchorSec` (o el centro de la vista si es null/fuera de rango).
 */
export function zoomTimeScale(ts, factor, anchorSec = null) {
  const base = clampTimeScale(ts);
  const dur = base.totalDurationSec;
  if (dur <= 0 || !Number.isFinite(factor) || factor <= 0) {
    return base;
  }

  const curSpan = base.viewEndSec - base.viewStartSec;
  const minSpan = Math.min(dur, MIN_ZOOM_SPAN_SEC);
  const maxSpan = dur;
  const newSpan = clamp(curSpan * factor, minSpan, maxSpan);

  const hasValidAnchor =
    anchorSec !== null &&
    Number.isFinite(anchorSec) &&
    anchorSec >= base.viewStartSec - EPS &&
    anchorSec <= base.viewEndSec + EPS;

  const anchor = hasValidAnchor
    ? clamp(anchorSec, base.viewStartSec, base.viewEndSec)
    : 0.5 * (base.viewStartSec + base.viewEndSec);

  const rel = curSpan > EPS ? (anchor - base.viewStartSec) / curSpan : 0.5;

  if (newSpan >= dur - AUTO_SNAP_EPS) {
    return {
      ...base,
      viewStartSec: 0,
      viewEndSec: dur,
      mode: 'auto'
    };
  }

  let newStart = anchor - rel * newSpan;
  let newEnd = newStart + newSpan;

  if (newStart < 0) {
    newStart = 0;
    newEnd = Math.min(dur, newSpan);
  }
  if (newEnd > dur) {
    newEnd = dur;
    newStart = Math.max(0, dur - newSpan);
  }

  return {
    ...base,
    viewStartSec: newStart,
    viewEndSec: newEnd,
    mode: 'manual'
  };
}

/**
 * Desplaza la ventana visible por `deltaSec` conservando el ancho (`span`),
 * acotada estrictamente a [0, totalDurationSec].
 */
export function panTimeScaleByDelta(ts, deltaSec) {
  const base = clampTimeScale(ts);
  const dur = base.totalDurationSec;
  if (dur <= 0 || !Number.isFinite(deltaSec) || deltaSec === 0) {
    return base;
  }

  const span = base.viewEndSec - base.viewStartSec;
  if (span >= dur - AUTO_SNAP_EPS) {
    return {
      ...base,
      viewStartSec: 0,
      viewEndSec: dur,
      mode: 'auto'
    };
  }

  const maxStart = Math.max(0, dur - span);
  const newStart = clamp(base.viewStartSec + deltaSec, 0, maxStart);
  const newEnd = Math.min(dur, newStart + span);

  return {
    ...base,
    viewStartSec: newStart,
    viewEndSec: newEnd,
    mode: 'manual'
  };
}

/**
 * Posiciona el inicio de la ventana en `clamp(ratio01, 0, 1) * (totalDurationSec - span)`
 * conservando el ancho (`span`).
 */
export function panTimeScaleToRatio(ts, ratio01) {
  const base = clampTimeScale(ts);
  const dur = base.totalDurationSec;
  if (dur <= 0) {
    return base;
  }

  const span = base.viewEndSec - base.viewStartSec;
  if (span >= dur - AUTO_SNAP_EPS) {
    return {
      ...base,
      viewStartSec: 0,
      viewEndSec: dur,
      mode: 'auto'
    };
  }

  const r = clamp(ratio01, 0, 1);
  const maxStart = Math.max(0, dur - span);
  const newStart = r * maxStart;
  const newEnd = Math.min(dur, newStart + span);

  return {
    ...base,
    viewStartSec: newStart,
    viewEndSec: newEnd,
    mode: 'manual'
  };
}

/**
 * Retorna la posición normalizada del paneo en [0, 1], o 0 si totalDurationSec <= span.
 */
export function getPanRatio(ts) {
  const base = clampTimeScale(ts);
  const dur = base.totalDurationSec;
  const span = base.viewEndSec - base.viewStartSec;
  const maxStart = dur - span;
  if (dur <= 0 || maxStart <= EPS) {
    return 0;
  }
  return clamp(base.viewStartSec / maxStart, 0, 1);
}

/**
 * Ajusta la vista al segmento seleccionado `[selStartSec, selEndSec]` con margen suave
 * `padFrac` dentro de `[0, totalDurationSec]` y fija `mode: 'selection'`.
 * Si no hay selección válida, cae a `[ts.segmentStartSec, ts.segmentEndSec]` o `fitAutoTimeScale(ts)`.
 */
export function fitSelectionTimeScale(ts, selStartSec = null, selEndSec = null, padFrac = 0.08) {
  const base = clampTimeScale(ts);
  const dur = base.totalDurationSec;
  if (dur <= 0) {
    return fitAutoTimeScale(base);
  }

  let s =
    selStartSec !== null && Number.isFinite(selStartSec)
      ? clamp(selStartSec, 0, dur)
      : null;
  let e =
    selEndSec !== null && Number.isFinite(selEndSec)
      ? clamp(selEndSec, 0, dur)
      : null;

  if (s === null || e === null || e - s <= 1e-6) {
    s = base.segmentStartSec;
    e = base.segmentEndSec;
  }

  if (e - s <= 1e-6) {
    return fitAutoTimeScale(base);
  }

  const frac = Number.isFinite(padFrac) && padFrac >= 0 ? padFrac : 0.08;
  const pad = (e - s) * frac;
  let viewStart = Math.max(0, s - pad);
  let viewEnd = Math.min(dur, e + pad);

  const minSpan = Math.min(dur, MIN_ZOOM_SPAN_SEC);
  if (viewEnd - viewStart < minSpan) {
    const center = 0.5 * (s + e);
    viewStart = center - 0.5 * minSpan;
    viewEnd = center + 0.5 * minSpan;
    if (viewStart < 0) {
      viewStart = 0;
      viewEnd = Math.min(dur, minSpan);
    }
    if (viewEnd > dur) {
      viewEnd = dur;
      viewStart = Math.max(0, dur - minSpan);
    }
  }

  return {
    ...base,
    viewStartSec: viewStart,
    viewEndSec: viewEnd,
    mode: 'selection'
  };
}

function decimalsForStep(stepSec) {
  if (stepSec >= 1 && Math.abs(stepSec - Math.round(stepSec)) < 1e-9) {
    return 0;
  }
  if (Math.abs(stepSec * 10 - Math.round(stepSec * 10)) < 1e-6) {
    return 1;
  }
  return 2;
}

/**
 * Calcula ticks temporales limpios y legibles para el intervalo `[startSec, endSec]`
 * utilizando pasos agradables (0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60 s).
 */
export function computeNiceTimeTicks(startSec, endSec, maxTicks = 7) {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
    const t0 = Number.isFinite(startSec) ? startSec : 0;
    return { ticks: [t0 === 0 ? 0 : t0], stepSec: 1, decimals: 0 };
  }

  const span = endSec - startSec;
  const targetMax = Math.max(2, Math.floor(Number.isFinite(maxTicks) ? maxTicks : 7));

  let stepSec = NICE_TIME_STEPS[NICE_TIME_STEPS.length - 1];
  let matched = false;
  for (let i = 0; i < NICE_TIME_STEPS.length; i++) {
    const candidate = NICE_TIME_STEPS[i];
    if (Math.floor(span / candidate + 1e-9) + 1 <= targetMax) {
      stepSec = candidate;
      matched = true;
      break;
    }
  }

  if (!matched) {
    const mult = Math.ceil(span / (60 * (targetMax - 1)));
    stepSec = Math.max(60, mult * 60);
  }

  const firstIdx = Math.ceil((startSec - 1e-9) / stepSec);
  const lastIdx = Math.floor((endSec + 1e-9) / stepSec);
  const ticks = [];

  for (let i = firstIdx; i <= lastIdx; i++) {
    const raw = Number((i * stepSec).toFixed(6));
    if (raw >= startSec - 1e-9 && raw <= endSec + 1e-9) {
      ticks.push(raw === 0 ? 0 : raw);
    }
  }

  if (ticks.length === 0) {
    ticks.push(Number(startSec.toFixed(2)), Number(endSec.toFixed(2)));
  }

  return {
    ticks,
    stepSec,
    decimals: decimalsForStep(stepSec)
  };
}

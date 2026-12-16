/**
 * Contrato global de constantes acústicas, configuración DSP, umbrales de validez
 * y parámetros del Índice Acústico de Fatiga (IAF - heurístico exploratorio).
 * Plan Maestro v1.4 — Agente 1 (Arquitectura).
 */

export const FSM_STATES = Object.freeze({
  IDLE: 'IDLE',
  ACQUIRING: 'ACQUIRING',
  FROZEN: 'FROZEN',
  ANALYZING: 'ANALYZING',
  ERROR: 'ERROR'
});

export const AUDIO_CONFIG = Object.freeze({
  DURATION_SEC: 12.0,
  WINDOW_SPAN_SEC: 5.0,
  WAVEFORM_BINS: 2400, // 5.0 ms/bin sobre 12.0 s
  WORKLET_BLOCK_SIZE: 512,
  FALLBACK_BLOCK_SIZE: 1024,
  HPF_DC_CUTOFF_HZ: 55.0,
  HPF_DC_Q: Math.SQRT1_2,
  CLIP_THRESHOLD: 0.99,
  CLIP_SUSTAINED_CONSECUTIVE: 3,
  CLIP_INVALID_CONSECUTIVE: 10,
  MIN_SUPPORTED_FS: 11000,
  VERIFIED_SAMPLE_RATES: Object.freeze([16000, 22050, 32000, 44100, 48000, 88200, 96000])
});

export const SPECTRAL_CONFIG = Object.freeze({
  F_MIN: 100,
  F_MAX: 4000,
  DB_MIN: -80,
  DB_MAX: 0, // v1.4 C2: cuantización y eje visual [-80, 0] dBFS
  DB_TICKS: Object.freeze([-80, -60, -40, -20, 0]),
  FREQ_TICKS: Object.freeze([500, 1000, 1500, 2000, 2500, 3000, 3500, 4000]),
  ENVELOPE_POINTS: 196,
  SNAPSHOT_FFT_BINS: 256, // Rejilla fija [100, 4000] Hz invariante a Fs
  MAX_HARMONICS: 7,
  MAX_DISPLAY_HARMONICS: 11,
  HARMONIC_OPTIONS: Object.freeze([3, 4, 5, 6, 7, 8, 9, 11]),
  DEFAULT_VISIBLE_HARMONICS: 4,
  WORKER_BATCH_FRAMES: 3 // I4: agrupación Worker -> Main cada 2-3 frames
});

export const PITCH_CONFIG = Object.freeze({
  F0_MIN: 65,
  F0_MAX: 1100,
  YIN_THRESHOLD: 0.15,
  YIN_FALLBACK_THRESHOLD: 0.20,
  MIN_RMS_VOICED_DB: -55,
  SNR_VOICED_MARGIN_DB: 10,
  MAX_ZCR_VOICED: 0.30,
  MEDIAN_FILTER_LEN: 3,
  NOTE_NAMES: Object.freeze(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'])
});

export const FORMANT_CONFIG = Object.freeze({
  PRE_EMPHASIS_ALPHA: 0.97,
  FRAME_MS: 38,
  HOP_STRIDE: 2, // Cada 2 hops en vivo (~47 Hz a 48 kHz)
  KAISER_BETA: 5.65,
  KAISER_CONST_60DB: 3.625, // (60 - 7.95) / 14.36
  F1_RANGE: Object.freeze([200, 1050]),
  F2_RANGE: Object.freeze([600, 2650]),
  F3_RANGE: Object.freeze([1700, 3800]),
  MIN_F2_F1_GAP: 180,
  MIN_F3_F2_GAP: 250,
  MAX_BANDWIDTH_HZ: 500,
  EMA_LAMBDA: 0.28,
  MEDIAN_WINDOW: 5,
  VOWEL_CHART_F1: Object.freeze([200, 1000]),
  VOWEL_CHART_F2: Object.freeze([400, 2500]),
  VOWEL_REFS: Object.freeze([
    Object.freeze({ sym: 'i', f1: 280, f2: 2250 }),
    Object.freeze({ sym: 'e', f1: 400, f2: 2050 }),
    Object.freeze({ sym: 'ε', f1: 550, f2: 1800 }),
    Object.freeze({ sym: 'a', f1: 780, f2: 1250 }),
    Object.freeze({ sym: 'ɔ', f1: 600, f2: 920 }),
    Object.freeze({ sym: 'o', f1: 450, f2: 800 }),
    Object.freeze({ sym: 'u', f1: 310, f2: 720 })
  ]),
  SCHWA_REF: Object.freeze({ f1: 500, f2: 1500, scaleF1: 100, scaleF2: 300 })
});

export const CPPS_CONFIG = Object.freeze({
  TARGET_FS: 10000,
  NYQUIST_HZ: 5000,
  STAGE2_FC_HZ: 4500,
  STAGE2_BETA: 6.0,
  STAGE2_ROUT: 20,
  WIN_SAMPLES: 410, // 41.0 ms @ 10 kHz
  HOP_SAMPLES: 20, // 2.0 ms @ 10 kHz
  FFT_SIZE: 1024, // Δf = 9.765625 Hz, Δq = 0.10 ms
  SMOOTH_TIME_FRAMES: 5, // 10 ms
  SMOOTH_QUEF_BINS: 11, // 1.0 ms
  OLS_QUEF_MIN_BIN: 10, // 1.0 ms
  OLS_QUEF_MAX_BIN: 200, // 20.0 ms
  PITCH_MIN_HZ: 60,
  PITCH_MAX_STANDARD_HZ: 330,
  EXTEND_TRIGGER_HZ: 280,
  PITCH_MAX_EXTENDED_HZ: 1000
});

/**
 * Tabla Única Autoritativa de Condiciones de Validez (Plan Maestro v1.4, Sección 4.4.1).
 */
export const VALIDITY_THRESHOLDS = Object.freeze({
  MIN_RECORDING_SEC: 0.80,
  MIN_CORE_VOICED_SEC: 0.35,
  HIGH_CONF_VOICED_SEC: 0.80,
  TARGET_SEGMENT_SEC: 1.00,
  MAX_SEGMENT_SEC: 2.00,
  SEGMENT_PADDING_SEC: 0.25,
  MIN_TRIM_EDGE_SEC: 0.15,
  MAX_RMS_SLOPE_DB_PER_SEC: 15.0,
  MAX_F0_SLOPE_CENTS_PER_SEC: 150.0,

  MIN_HNR_SEC: 0.25,
  MIN_HNR_FRAMES: 15,
  MIN_CPPS_SEC: 0.25,
  MIN_CPPS_FRAMES: 100,

  MIN_CYCLES_VALID: 20,
  HIGH_CONF_CYCLES: 40,

  MIN_RMS_PERTURB_DB: -42.0,
  MIN_RMS_CPPS_DB: -45.0,

  SNR_INVALID_DB: 12.0,
  SNR_CPPS_INVALID_DB: 10.0,
  SNR_WARN_DB: 20.0,
  SNR_CPPS_WARN_DB: 18.0,
  SNR_OPTIMAL_DB: 30.0,

  CLIP_WARN_RATIO: 0.001, // 0.1 %
  CLIP_INVALID_RATIO: 0.005, // 0.5 %
  CLIP_CPPS_INVALID_RATIO: 0.01, // 1.0 %
  CLIP_INVALID_CONSECUTIVE: 10,

  MIN_VOICED_RATIO_PERTURB: 0.85,
  MIN_VOICED_RATIO_HNR: 0.80,
  MIN_VOICED_RATIO_CPPS: 0.50,

  MAX_CV_F0_PERTURB: 0.08, // 8 %
  MAX_CV_F0_HNR: 0.12, // 12 %

  MAX_PERIOD_FACTOR: 1.30,
  MAX_AMPLITUDE_FACTOR: 1.60,
  MAX_REJECTED_PAIR_RATIO: 0.20,
  MIN_CYCLE_CORR: 0.55,

  HNR_MIN_RMAX: 0.35,
  HNR_MAX_RMAX_CLAMP: 0.9999, // +40.0 dB techo seguro

  VOWEL_MISMATCH_F1_HZ: 180,
  VOWEL_MISMATCH_F2_HZ: 420,
  LEVEL_MISMATCH_DB: 6.0,
  UNSTABLE_SD_SEMITONES: 3.5
});

export const NORMATIVE_RANGES = Object.freeze({
  JITTER_LOCAL_PCT: Object.freeze({ optimalMax: 0.75, borderMax: 1.04, severeMin: 2.00 }),
  SHIMMER_LOCAL_PCT: Object.freeze({ optimalMax: 2.80, borderMax: 3.81, severeMin: 6.00 }),
  HNR_DB: Object.freeze({ optimalMin: 20.0, borderMin: 15.0, severeMax: 10.0 }),
  CPPS_VOWEL_DB: Object.freeze({ optimalMin: 14.0, borderMin: 11.5, severeMax: 8.5 }),
  CPPS_SPEECH_DB: Object.freeze({ optimalMin: 9.3, borderMin: 7.5, severeMax: 5.5 })
});

/**
 * Pesos del Índice Acústico de Fatiga (IAF: 0–100) — Indicador heurístico exploratorio, NO diagnóstico.
 */
export const IAF_CONFIG = Object.freeze({
  WEIGHTS: Object.freeze({
    CPPS: 20.0,
    HNR: 15.0,
    JITTER: 12.5,
    SHIMMER: 12.5,
    H1_H2: 10.0,
    HIGH_ENERGY: 10.0,
    DELTA_F0: 8.0,
    DELTA_SD_F0: 7.0,
    VOWEL_CENT: 5.0
  }),
  RAMPS: Object.freeze({
    // [zona muerta s=0, saturación s=1]
    CPPS_DROP_DB: Object.freeze([0.6, 2.8]),
    HNR_DROP_DB: Object.freeze([1.0, 4.5]),
    JITTER_INC_PP: Object.freeze([0.15, 0.50]),
    JITTER_MIN_RATIO: 1.15,
    SHIMMER_INC_PP: Object.freeze([0.60, 2.00]),
    SHIMMER_MIN_RATIO: 1.15,
    H1_H2_POS_DB: Object.freeze([1.5, 4.5]),
    H1_H2_NEG_DB: Object.freeze([1.5, 4.0]),
    HIGH_ENERGY_DROP_DB: Object.freeze([1.5, 5.5]),
    DELTA_F0_ST: Object.freeze([0.7, 2.5]),
    DELTA_SD_F0_ST: Object.freeze([0.10, 0.40]),
    VOWEL_CENT_PCT: Object.freeze([10.0, 28.0])
  }),
  CLASSIFICATION: Object.freeze({
    MILD_MIN_SCORE: 25,
    MOD_HIGH_MIN_SCORE: 55,
    MILD_METRIC_FLOOR: 0.35,
    MOD_HIGH_METRIC_FLOOR: 0.40,
    STRONG_PRIMARY_FLOOR: 0.75
  }),
  DISCLAIMER_SHORT: 'Heurístico exploratorio, no diagnóstico.',
  DISCLAIMER_BAR: 'USO EXPLORATORIO · NO DIAGNÓSTICO'
});

export const UI_CONFIG = Object.freeze({
  READOUT_THROTTLE_MS: 80, // ~12.5 Hz durante adquisición en vivo
  LONG_PRESS_COMPARE_MS: 650,
  PULSE_DURATION_MS: 320,
  FLASH_DURATION_MS: 280,
  MAX_CONTROL_NOTE_CHARS: 95,
  MAX_COG_STATUS_CHARS: 27,
  MAX_COG_MSG_CHARS: 118
});

export const SOURCE_TYPES = Object.freeze({
  MICROPHONE: 'microphone',
  FILE: 'file',
  DATABASE: 'database'
});

export const CHANNEL_POLICIES = Object.freeze({
  MONO_NATIVE: 'mono-native',
  CHANNEL_0: 'channel-0',
  CHANNEL_1: 'channel-1',
  BEST_ACTIVE: 'best-active',
  MONO_MIX_PHASE_CHECKED: 'mono-mix-phase-checked'
});

export const AUDIO_FORMATS = Object.freeze({
  WAV_PCM: 'wav-pcm',
  WAV_FLOAT: 'wav-float',
  AIFF: 'aiff',
  FLAC: 'flac',
  MP3: 'mp3',
  M4A_AAC: 'm4a-aac',
  OGG_VORBIS: 'ogg-vorbis',
  OGG_OPUS: 'ogg-opus',
  WEBM_OPUS: 'webm-opus',
  PCM_LIVE: 'pcm-live',
  UNKNOWN: 'unknown'
});

export const LOSSY_FORMATS = Object.freeze([
  AUDIO_FORMATS.MP3,
  AUDIO_FORMATS.M4A_AAC,
  AUDIO_FORMATS.OGG_VORBIS,
  AUDIO_FORMATS.OGG_OPUS,
  AUDIO_FORMATS.WEBM_OPUS
]);

export const UNIVERSAL_AUDIO_CONFIG = Object.freeze({
  MAX_FILE_SIZE_BYTES: 200 * 1024 * 1024, // 200 MB
  SILENCE_RMS_THRESHOLD_DB: -60.0,
  DEAD_CHANNEL_DIFF_DB: 12.0,
  PHASE_INVERSION_CORR_THRESHOLD: -0.20,
  SATURATION_RATIO_WARN: 0.001,
  SATURATION_RATIO_HIGH: 0.005,
  SEGMENT_WINDOW_SEC: AUDIO_CONFIG.DURATION_SEC, // 12.0 s viewport
  MIN_DURATION_SEC: 0.05
});

export const ALGORITHM_VERSIONS = Object.freeze({
  planVersion: 'v1.4+universal-1.0',
  fft: 'radix2-hann-dbfs-1.0',
  pitch: 'yin-fft-parabolic-1.0',
  formants: 'lpc-levinson-durbin-kaiser-v1.4',
  perturbation: 'cc-sub-sample-praat-boersma-1.0',
  cpps: 'kaiser-2stage-10khz-ols-v1.4',
  cognitive: 'iaf-heuristic-exploratory-1.1'
});

export function oddGe(n) {
  const i = Math.ceil(n);
  return i % 2 === 1 ? i : i + 1;
}

/**
 * Regla adaptativa de FFT y hopSize (Plan Maestro v1.4, Sección 4.3, soporta hasta 96 kHz).
 */
export function getFFTConfigForSampleRate(fs) {
  let fftSize = 4096;
  let hopSize = 512;
  if (fs <= 24000) {
    fftSize = 2048;
    hopSize = 256;
  } else if (fs > 64000) {
    fftSize = 8192;
    hopSize = 1024;
  }
  const hopSec = hopSize / fs;
  const maxFrames = Math.ceil((AUDIO_CONFIG.DURATION_SEC * fs) / hopSize) + 2;
  const freqStep = fs / fftSize;
  const binMin = Math.max(1, Math.floor(SPECTRAL_CONFIG.F_MIN / freqStep));
  const binMax = Math.min((fftSize >> 1) - 1, Math.ceil(SPECTRAL_CONFIG.F_MAX / freqStep));
  const numDisplayBins = Math.max(1, binMax - binMin + 1);
  return { fftSize, hopSize, hopSec, maxFrames, freqStep, binMin, binMax, numDisplayBins };
}

/**
 * Regla entera adaptativa de decimación (v1.4): M = max(1, floor(Fs / 11000)).
 */
export function getDecimationFactor(fs) {
  return Math.max(1, Math.floor(fs / 11000));
}

/**
 * Especificación exacta del FIR Kaiser Etapa 1 (Plan Maestro v1.4, Sección 4.3).
 */
export function getKaiserStage1Spec(fs) {
  const unsupportedLowFs = fs < AUDIO_CONFIG.MIN_SUPPORTED_FS;
  const nonStandardSampleRate = !AUDIO_CONFIG.VERIFIED_SAMPLE_RATES.includes(Math.round(fs));
  const M = getDecimationFactor(fs);
  const fsDec = fs / M;
  const nyqDec = fsDec / 2;
  const lpcOrder = Math.min(24, Math.max(12, Math.round(fsDec / 1000) + 2));
  if (M <= 1 || unsupportedLowFs || nyqDec <= SPECTRAL_CONFIG.F_MAX + 50) {
    return {
      M,
      fsDec,
      nyqDec,
      bypass: true,
      fc: 0,
      L: 0,
      beta: FORMANT_CONFIG.KAISER_BETA,
      lpcOrder,
      unsupportedLowFs,
      nonStandardSampleRate
    };
  }
  const fc = (SPECTRAL_CONFIG.F_MAX + nyqDec) / 2;
  const df = nyqDec - SPECTRAL_CONFIG.F_MAX;
  const L = oddGe(Math.ceil((FORMANT_CONFIG.KAISER_CONST_60DB * fs) / df) + 1);
  return {
    M,
    fsDec,
    nyqDec,
    bypass: false,
    fc,
    L,
    beta: FORMANT_CONFIG.KAISER_BETA,
    lpcOrder,
    unsupportedLowFs,
    nonStandardSampleRate
  };
}

/**
 * Especificación exacta del interpolador Kaiser Etapa 2 para CPPS (Plan Maestro v1.4, Sección 4.4).
 */
export function getCPPSStage2Spec(fsDec) {
  const rIn = Math.ceil((CPPS_CONFIG.STAGE2_ROUT * fsDec) / CPPS_CONFIG.TARGET_FS);
  const L2 = 2 * rIn + 1;
  return {
    targetFs: CPPS_CONFIG.TARGET_FS,
    fc: CPPS_CONFIG.STAGE2_FC_HZ,
    beta: CPPS_CONFIG.STAGE2_BETA,
    rOut: CPPS_CONFIG.STAGE2_ROUT,
    rIn,
    L2
  };
}

/**
 * Cuantización lineal de dBFS [-80, 0] -> Uint8 [0, 255] y decodificación inversa.
 */
export function dbToU8(db) {
  const norm = (db - SPECTRAL_CONFIG.DB_MIN) / (SPECTRAL_CONFIG.DB_MAX - SPECTRAL_CONFIG.DB_MIN);
  if (norm <= 0) return 0;
  if (norm >= 1) return 255;
  return Math.round(norm * 255);
}

export function u8ToDb(u8) {
  return SPECTRAL_CONFIG.DB_MIN + (u8 / 255) * (SPECTRAL_CONFIG.DB_MAX - SPECTRAL_CONFIG.DB_MIN);
}

/**
 * Biblioteca Estadística de Referencias Acústicas Saludables para Habla Continua / Palabras
 * (Etapa 4 — SISTEMA_COGNITIVO_VOZ).
 *
 * - Calculada determinísticamente a partir de grabaciones reales sanas de:
 *   UA-Speech (Mujeres/Hombres, 16 kHz), TORGO (Mujeres/Hombres, 16 kHz),
 *   OpenSLR SLR73 Perú (48 kHz) y Sharvard UPV/EHU (48 kHz) usando el motor DSP v1.4 del proyecto.
 * - Mantiene aislamiento estricto respecto a los perfiles de vocales sostenidas/breves.
 * - Jitter, Shimmer y HNR se marcan explícitamente como REQUIRES_SUSTAINED_VOWEL (available: false).
 * - Uso estrictamente descriptivo y exploratorio; no diagnóstico clínico.
 */

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val !== null && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

const RAW_SPEECH_PROFILES_BY_ID = {
  "EN_UASPEECH_SPEECH_F_16K": {
    "profileId": "EN_UASPEECH_SPEECH_F_16K",
    "label": "Inglés (UA-Speech Sanas · Mujeres · 16 kHz) — Habla / Palabras",
    "vowel": null,
    "corpus": "UA-Speech",
    "language": "en",
    "protocol": "connected_speech",
    "sampleRateHz": 16000,
    "durationSecMedian": 1.827,
    "totalScanned": 48,
    "validRecordingsCount": 47,
    "demographics": {
      "sex": "F",
      "ageRange": null,
      "available": true,
      "note": "Cohorte sana estratificada por sexo (Mujeres) a partir de muestra determinista de UA-Speech."
    },
    "parameters": {
      "jitter": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "shimmer": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "hnr": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "dB",
        "n": 0
      },
      "cpp": {
        "available": false,
        "reason": "INSUFFICIENT_SAMPLES",
        "unit": "dB",
        "n": 1
      },
      "f0": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 47,
        "mean": 169.12,
        "median": 176.87,
        "sd": 27.47,
        "iqr": 27.56,
        "mad": 10.86,
        "min": 101.18,
        "max": 212.21,
        "percentiles": {
          "p5": 120.62,
          "p10": 122.39,
          "p25": 158.95,
          "p50": 176.87,
          "p75": 186.51,
          "p90": 195.13,
          "p95": 202.73
        },
        "referenceInterval": {
          "low": 122.39,
          "high": 195.13,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 16.24
      },
      "f1": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 42,
        "mean": 585.4,
        "median": 599.9,
        "sd": 113.2,
        "iqr": 144.8,
        "mad": 68.6,
        "min": 315,
        "max": 834.5,
        "percentiles": {
          "p5": 369.7,
          "p10": 422.1,
          "p25": 518.6,
          "p50": 599.9,
          "p75": 663.4,
          "p90": 723.1,
          "p95": 733.3
        },
        "referenceInterval": {
          "low": 422.1,
          "high": 723.1,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 19.34
      },
      "f2": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 42,
        "mean": 1865.7,
        "median": 1728.8,
        "sd": 348.2,
        "iqr": 578.9,
        "mad": 203.1,
        "min": 1371.4,
        "max": 2517.9,
        "percentiles": {
          "p5": 1439.6,
          "p10": 1496.8,
          "p25": 1602.6,
          "p50": 1728.8,
          "p75": 2181.5,
          "p90": 2373.5,
          "p95": 2478.7
        },
        "referenceInterval": {
          "low": 1496.8,
          "high": 2373.5,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 18.67
      }
    },
    "contributingRecords": [
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_CW11_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_CW4_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_CW89_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_LT_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_UW42_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_UW80_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_CW11_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_CW4_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_CW89_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_LT_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_UW42_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF03/CF03_B1_UW80_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_CW11_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_CW4_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_CW89_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_LT_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_UW42_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF04/CF04_B1_UW80_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_CW11_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_CW4_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_CW89_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_LT_M7.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_UW42_M3.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Mujeres/CF05/CF05_B1_UW80_M7.wav"
    ],
    "limitations": [
      "Perfil calculado empíricamente sobre 47 grabaciones reales de habla sana (UA-Speech, 16000 Hz).",
      "Jitter, Shimmer y HNR se mantienen marcados como N/A (REQUIRES_SUSTAINED_VOWEL) en habla continua/palabras; la escala de desviación evalúa CPP (CPPS), F0, F1 y F2.",
      "Escala acústica descriptiva-exploratoria; no constituye diagnóstico clínico."
    ]
  },
  "EN_UASPEECH_SPEECH_M_16K": {
    "profileId": "EN_UASPEECH_SPEECH_M_16K",
    "label": "Inglés (UA-Speech Sanos · Hombres · 16 kHz) — Habla / Palabras",
    "vowel": null,
    "corpus": "UA-Speech",
    "language": "en",
    "protocol": "connected_speech",
    "sampleRateHz": 16000,
    "durationSecMedian": 1.659,
    "totalScanned": 54,
    "validRecordingsCount": 54,
    "demographics": {
      "sex": "M",
      "ageRange": null,
      "available": true,
      "note": "Cohorte sana estratificada por sexo (Hombres) a partir de muestra determinista de UA-Speech."
    },
    "parameters": {
      "jitter": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "shimmer": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "hnr": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "dB",
        "n": 0
      },
      "cpp": {
        "available": false,
        "reason": "INSUFFICIENT_SAMPLES",
        "unit": "dB",
        "n": 0
      },
      "f0": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 54,
        "mean": 114.49,
        "median": 116.27,
        "sd": 11.94,
        "iqr": 12.57,
        "mad": 6.36,
        "min": 89.69,
        "max": 146.67,
        "percentiles": {
          "p5": 93.74,
          "p10": 100.77,
          "p25": 107.93,
          "p50": 116.27,
          "p75": 120.5,
          "p90": 126.23,
          "p95": 133.26
        },
        "referenceInterval": {
          "low": 100.77,
          "high": 126.23,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 10.43
      },
      "f1": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 53,
        "mean": 479.3,
        "median": 464.1,
        "sd": 112.6,
        "iqr": 161.6,
        "mad": 71.6,
        "min": 233.2,
        "max": 771.6,
        "percentiles": {
          "p5": 314.7,
          "p10": 361.4,
          "p25": 408,
          "p50": 464.1,
          "p75": 569.6,
          "p90": 619.2,
          "p95": 677.5
        },
        "referenceInterval": {
          "low": 361.4,
          "high": 619.2,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 23.49
      },
      "f2": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 53,
        "mean": 1668.8,
        "median": 1576.2,
        "sd": 404.1,
        "iqr": 674.9,
        "mad": 337.7,
        "min": 1108.1,
        "max": 2607.4,
        "percentiles": {
          "p5": 1125.7,
          "p10": 1204.6,
          "p25": 1311.1,
          "p50": 1576.2,
          "p75": 1986,
          "p90": 2146.4,
          "p95": 2220.1
        },
        "referenceInterval": {
          "low": 1204.6,
          "high": 2146.4,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 24.22
      }
    },
    "contributingRecords": [
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM01/CM01_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM01/CM01_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM01/CM01_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM01/CM01_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM01/CM01_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM01/CM01_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM04/CM04_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM04/CM04_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM04/CM04_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM04/CM04_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM04/CM04_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM04/CM04_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM05/CM05_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM05/CM05_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM05/CM05_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM05/CM05_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM05/CM05_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM05/CM05_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM06/CM06_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM06/CM06_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM06/CM06_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM06/CM06_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM06/CM06_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM06/CM06_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM08/CM08_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM08/CM08_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM08/CM08_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM08/CM08_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM08/CM08_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM08/CM08_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM09/CM09_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM09/CM09_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM09/CM09_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM09/CM09_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM09/CM09_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM09/CM09_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM10/CM10_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM10/CM10_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM10/CM10_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM10/CM10_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM10/CM10_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM10/CM10_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM12/CM12_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM12/CM12_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM12/CM12_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM12/CM12_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM12/CM12_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM12/CM12_B1_UW61_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM13/CM13_B1_C10_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM13/CM13_B1_CW30_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM13/CM13_B1_CW6_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM13/CM13_B1_D8_M5.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM13/CM13_B1_UW23_M2.wav",
      "01_Hablantes_Sanos/UA-Speech/Hombres/CM13/CM13_B1_UW61_M5.wav"
    ],
    "limitations": [
      "Perfil calculado empíricamente sobre 54 grabaciones reales de habla sana (UA-Speech, 16000 Hz).",
      "Jitter, Shimmer y HNR se mantienen marcados como N/A (REQUIRES_SUSTAINED_VOWEL) en habla continua/palabras; la escala de desviación evalúa CPP (CPPS), F0, F1 y F2.",
      "Escala acústica descriptiva-exploratoria; no constituye diagnóstico clínico."
    ]
  },
  "EN_TORGO_SPEECH_F_16K": {
    "profileId": "EN_TORGO_SPEECH_F_16K",
    "label": "Inglés (TORGO Sanas · Mujeres · 16 kHz) — Habla continua",
    "vowel": null,
    "corpus": "TORGO",
    "language": "en",
    "protocol": "connected_speech",
    "sampleRateHz": 16000,
    "durationSecMedian": 3,
    "totalScanned": 48,
    "validRecordingsCount": 43,
    "demographics": {
      "sex": "F",
      "ageRange": null,
      "available": true,
      "note": "Cohorte sana estratificada por sexo (Mujeres) a partir de muestra determinista de TORGO."
    },
    "parameters": {
      "jitter": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "shimmer": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "hnr": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "dB",
        "n": 0
      },
      "cpp": {
        "available": false,
        "reason": "INSUFFICIENT_SAMPLES",
        "unit": "dB",
        "n": 1
      },
      "f0": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 43,
        "mean": 198.43,
        "median": 192.57,
        "sd": 19.31,
        "iqr": 34.99,
        "mad": 14.48,
        "min": 170.71,
        "max": 241.86,
        "percentiles": {
          "p5": 174.2,
          "p10": 175.77,
          "p25": 183.59,
          "p50": 192.57,
          "p75": 218.57,
          "p90": 223.58,
          "p95": 227
        },
        "referenceInterval": {
          "low": 175.77,
          "high": 223.58,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 9.73
      },
      "f1": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 41,
        "mean": 532.9,
        "median": 508.5,
        "sd": 113.5,
        "iqr": 89.9,
        "mad": 45,
        "min": 357.7,
        "max": 852.2,
        "percentiles": {
          "p5": 400,
          "p10": 416.6,
          "p25": 463.6,
          "p50": 508.5,
          "p75": 553.5,
          "p90": 718.8,
          "p95": 794.9
        },
        "referenceInterval": {
          "low": 416.6,
          "high": 718.8,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 21.3
      },
      "f2": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 41,
        "mean": 1659.9,
        "median": 1796.5,
        "sd": 498.4,
        "iqr": 719.2,
        "mad": 414.7,
        "min": 736.6,
        "max": 2499.2,
        "percentiles": {
          "p5": 887.8,
          "p10": 979,
          "p25": 1296.4,
          "p50": 1796.5,
          "p75": 2015.5,
          "p90": 2325.2,
          "p95": 2476
        },
        "referenceInterval": {
          "low": 979,
          "high": 2325.2,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 30.03
      }
    },
    "contributingRecords": [
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_arrayMic_FC01S01_0001.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_arrayMic_FC01S01_0027.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_arrayMic_FC01S01_0053.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_arrayMic_FC01S01_0079.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_arrayMic_FC01S01_0106.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_arrayMic_FC01S01_0132.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_arrayMic_FC01S01_0158.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_arrayMic_FC01S01_0211.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_arrayMic_FC01S01_0237.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_headMic_FC01S01_0033.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_headMic_FC01S01_0060.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_headMic_FC01S01_0086.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC01/wav_headMic_FC01S01_0138.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_arrayMic_FC02S02_0001.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_arrayMic_FC02S02_0142.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_arrayMic_FC02S03_0014.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_arrayMic_FC02S03_0156.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_arrayMic_FC02S03_0300.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_arrayMic_FC02S03_0442.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_arrayMic_FC02S03_0584.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_arrayMic_FC02S03_0728.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_arrayMic_FC02S03_0870.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S03_0011.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S03_0153.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S03_0294.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S03_0435.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S03_0577.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S03_0718.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S03_0859.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_arrayMic_FC03S01_0001.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_arrayMic_FC03S01_0126.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_arrayMic_FC03S01_0379.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_arrayMic_FC03S02_0101.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_arrayMic_FC03S02_0225.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_arrayMic_FC03S02_0352.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_arrayMic_FC03S03_0088.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_headMic_FC03S01_0005.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_headMic_FC03S01_0129.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_headMic_FC03S01_0379.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_headMic_FC03S02_0099.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_headMic_FC03S02_0223.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_headMic_FC03S02_0348.wav",
      "01_Hablantes_Sanos/TORGO/Mujeres/FC03/wav_headMic_FC03S03_0083.wav"
    ],
    "limitations": [
      "Perfil calculado empíricamente sobre 43 grabaciones reales de habla sana (TORGO, 16000 Hz).",
      "Jitter, Shimmer y HNR se mantienen marcados como N/A (REQUIRES_SUSTAINED_VOWEL) en habla continua/palabras; la escala de desviación evalúa CPP (CPPS), F0, F1 y F2.",
      "Escala acústica descriptiva-exploratoria; no constituye diagnóstico clínico."
    ]
  },
  "EN_TORGO_SPEECH_M_16K": {
    "profileId": "EN_TORGO_SPEECH_M_16K",
    "label": "Inglés (TORGO Sanos · Hombres · 16 kHz) — Habla continua",
    "vowel": null,
    "corpus": "TORGO",
    "language": "en",
    "protocol": "connected_speech",
    "sampleRateHz": 16000,
    "durationSecMedian": 2.723,
    "totalScanned": 48,
    "validRecordingsCount": 34,
    "demographics": {
      "sex": "M",
      "ageRange": null,
      "available": true,
      "note": "Cohorte sana estratificada por sexo (Hombres) a partir de muestra determinista de TORGO."
    },
    "parameters": {
      "jitter": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "shimmer": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "hnr": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "dB",
        "n": 0
      },
      "cpp": {
        "available": false,
        "reason": "INSUFFICIENT_SAMPLES",
        "unit": "dB",
        "n": 0
      },
      "f0": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 34,
        "mean": 124.33,
        "median": 117.46,
        "sd": 23.43,
        "iqr": 42.58,
        "mad": 16.28,
        "min": 85.85,
        "max": 164.46,
        "percentiles": {
          "p5": 89.98,
          "p10": 97.94,
          "p25": 108.07,
          "p50": 117.46,
          "p75": 150.65,
          "p90": 154.59,
          "p95": 159.6
        },
        "referenceInterval": {
          "low": 97.94,
          "high": 154.59,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 18.85
      },
      "f1": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 34,
        "mean": 450.2,
        "median": 434.5,
        "sd": 159.4,
        "iqr": 170,
        "mad": 101.1,
        "min": 263,
        "max": 947.4,
        "percentiles": {
          "p5": 272.2,
          "p10": 281.8,
          "p25": 333.4,
          "p50": 434.5,
          "p75": 503.5,
          "p90": 687.8,
          "p95": 730.1
        },
        "referenceInterval": {
          "low": 281.8,
          "high": 687.8,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 35.42
      },
      "f2": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 34,
        "mean": 1708,
        "median": 1553.7,
        "sd": 420.2,
        "iqr": 709,
        "mad": 275.1,
        "min": 959,
        "max": 2611.7,
        "percentiles": {
          "p5": 1221.2,
          "p10": 1270.2,
          "p25": 1395.1,
          "p50": 1553.7,
          "p75": 2104.1,
          "p90": 2223.5,
          "p95": 2334.8
        },
        "referenceInterval": {
          "low": 1270.2,
          "high": 2223.5,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 24.6
      }
    },
    "contributingRecords": [
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_arrayMic_MC01S01_0001.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_arrayMic_MC01S01_0185.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_arrayMic_MC01S02_0228.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_arrayMic_MC01S03_0050.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_arrayMic_MC01S03_0235.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_headMic_MC01S01_0001.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_headMic_MC01S01_0185.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_headMic_MC01S02_0042.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_headMic_MC01S02_0228.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_headMic_MC01S03_0050.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_headMic_MC01S03_0235.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC02/wav_arrayMic_MC02S01_0001.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC02/wav_arrayMic_MC02S01_0097.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC02/wav_arrayMic_MC02S02_0198.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC02/wav_headMic_MC02S01_0078.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC02/wav_headMic_MC02S01_0175.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC02/wav_headMic_MC02S01_0271.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC02/wav_headMic_MC02S01_0368.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC03/wav_arrayMic_MC03S01_0289.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC03/wav_headMic_MC03S01_0109.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC03/wav_headMic_MC03S01_0253.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC03/wav_headMic_MC03S02_0085.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_arrayMic_MC04S01_0001.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_arrayMic_MC04S01_0140.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_arrayMic_MC04S01_0283.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_arrayMic_MC04S01_0424.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_arrayMic_MC04S01_0565.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_arrayMic_MC04S02_0704.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_arrayMic_MC04S02_0844.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_arrayMic_MC04S02_0984.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_headMic_MC04S01_0096.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_headMic_MC04S01_0236.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_headMic_MC04S01_0375.wav",
      "01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_headMic_MC04S01_0515.wav"
    ],
    "limitations": [
      "Perfil calculado empíricamente sobre 34 grabaciones reales de habla sana (TORGO, 16000 Hz).",
      "Jitter, Shimmer y HNR se mantienen marcados como N/A (REQUIRES_SUSTAINED_VOWEL) en habla continua/palabras; la escala de desviación evalúa CPP (CPPS), F0, F1 y F2.",
      "Escala acústica descriptiva-exploratoria; no constituye diagnóstico clínico."
    ]
  },
  "ES_PE_OPENSLR_SPEECH": {
    "profileId": "ES_PE_OPENSLR_SPEECH",
    "label": "Español Perú (OpenSLR SLR73 · Sanos) — Habla continua",
    "vowel": null,
    "corpus": "OpenSLR_SLR73_Peru",
    "language": "es",
    "protocol": "connected_speech",
    "sampleRateHz": 48000,
    "durationSecMedian": 6.016,
    "totalScanned": 48,
    "validRecordingsCount": 48,
    "demographics": {
      "sex": null,
      "ageRange": null,
      "available": false,
      "note": "Cohorte sana mixta de habla continua (OpenSLR_SLR73_Peru) sin estratificación por sexo/edad."
    },
    "parameters": {
      "jitter": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "shimmer": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "hnr": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "dB",
        "n": 0
      },
      "cpp": {
        "available": false,
        "reason": "INSUFFICIENT_SAMPLES",
        "unit": "dB",
        "n": 2
      },
      "f0": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 48,
        "mean": 206.98,
        "median": 206.24,
        "sd": 24.32,
        "iqr": 23.6,
        "mad": 12.88,
        "min": 158.53,
        "max": 265.5,
        "percentiles": {
          "p5": 170.86,
          "p10": 178.96,
          "p25": 192.65,
          "p50": 206.24,
          "p75": 216.25,
          "p90": 237.72,
          "p95": 256.49
        },
        "referenceInterval": {
          "low": 178.96,
          "high": 237.72,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 11.75
      },
      "f1": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 48,
        "mean": 474,
        "median": 478.6,
        "sd": 51.1,
        "iqr": 47.3,
        "mad": 25.4,
        "min": 328.2,
        "max": 581.8,
        "percentiles": {
          "p5": 378.9,
          "p10": 426.2,
          "p25": 453.2,
          "p50": 478.6,
          "p75": 500.5,
          "p90": 523.9,
          "p95": 554.5
        },
        "referenceInterval": {
          "low": 426.2,
          "high": 523.9,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 10.79
      },
      "f2": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 48,
        "mean": 1792.8,
        "median": 1787.9,
        "sd": 135.4,
        "iqr": 162.7,
        "mad": 85.7,
        "min": 1474.3,
        "max": 2163.3,
        "percentiles": {
          "p5": 1581.1,
          "p10": 1623.2,
          "p25": 1714.8,
          "p50": 1787.9,
          "p75": 1877.6,
          "p90": 1941.4,
          "p95": 2003.7
        },
        "referenceInterval": {
          "low": 1623.2,
          "high": 1941.4,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 7.56
      }
    },
    "contributingRecords": [
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_00610_00009675047.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_00610_00855933129.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_00610_01605431847.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_01208_00101656773.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_01208_00894272958.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_01208_01568048020.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_01523_00286548022.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_01523_01009437982.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_01523_01736102434.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_02121_00365210030.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_02121_01145457109.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_02121_01908663556.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_02436_00615960133.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_02436_01242455609.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_02436_02057106727.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_02484_00676018780.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_02484_01451122216.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_03034_00213845011.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_03034_00850166419.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_03034_01692571692.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_03349_00321014196.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_03349_01324579872.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_03349_01997236060.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_03397_00489709642.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_03397_01256816594.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_03397_01903846226.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_04310_00663737325.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_04310_01560597519.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_05223_00194368245.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_05223_00885950147.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_05223_01817648126.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_06136_00325252725.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_06136_01138689232.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_06136_01817982879.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_07049_00453116662.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_07049_01193221200.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_07049_01952271429.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_07508_00644332717.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_07508_01530556636.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_07508_02094380258.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_08784_00225140065.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_08784_01042012484.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_08784_01752361637.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_09334_00335661743.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_09334_01114764127.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_09334_01971605104.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_09697_00705677523.wav",
      "01_VOCES_SANAS/ESPANOL_PERU/OpenSLR_SLR73_Peru/es_pe_female/pef_09697_01389542766.wav"
    ],
    "limitations": [
      "Perfil calculado empíricamente sobre 48 grabaciones reales de habla sana (OpenSLR_SLR73_Peru, 48000 Hz).",
      "Jitter, Shimmer y HNR se mantienen marcados como N/A (REQUIRES_SUSTAINED_VOWEL) en habla continua/palabras; la escala de desviación evalúa CPP (CPPS), F0, F1 y F2.",
      "Escala acústica descriptiva-exploratoria; no constituye diagnóstico clínico."
    ]
  },
  "ES_SHARVARD_SPEECH": {
    "profileId": "ES_SHARVARD_SPEECH",
    "label": "Español Peninsular (Sharvard UPV/EHU · Sanos) — Habla continua",
    "vowel": null,
    "corpus": "Sharvard_Corpus_UPV_EHU",
    "language": "es",
    "protocol": "connected_speech",
    "sampleRateHz": 48000,
    "durationSecMedian": 2.397,
    "totalScanned": 48,
    "validRecordingsCount": 48,
    "demographics": {
      "sex": null,
      "ageRange": null,
      "available": false,
      "note": "Cohorte sana mixta de habla continua (Sharvard_Corpus_UPV_EHU) sin estratificación por sexo/edad."
    },
    "parameters": {
      "jitter": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "shimmer": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "%",
        "n": 0
      },
      "hnr": {
        "available": false,
        "reason": "REQUIRES_SUSTAINED_VOWEL",
        "unit": "dB",
        "n": 0
      },
      "cpp": {
        "available": true,
        "reason": null,
        "unit": "dB",
        "n": 46,
        "mean": 5.856,
        "median": 5.935,
        "sd": 0.715,
        "iqr": 0.913,
        "mad": 0.494,
        "min": 4.371,
        "max": 7.318,
        "percentiles": {
          "p5": 4.749,
          "p10": 4.987,
          "p25": 5.334,
          "p50": 5.935,
          "p75": 6.247,
          "p90": 6.989,
          "p95": 7.076
        },
        "referenceInterval": {
          "low": 4.987,
          "high": 7.076,
          "method": "empirical_p10_p90_unilateral_low"
        },
        "interParticipantCvPct": 12.22
      },
      "f0": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 48,
        "mean": 206.61,
        "median": 205.92,
        "sd": 12.17,
        "iqr": 14.49,
        "mad": 7.77,
        "min": 180.75,
        "max": 234.44,
        "percentiles": {
          "p5": 188.32,
          "p10": 190.62,
          "p25": 199.8,
          "p50": 205.92,
          "p75": 214.29,
          "p90": 222.71,
          "p95": 227.13
        },
        "referenceInterval": {
          "low": 190.62,
          "high": 222.71,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 5.89
      },
      "f1": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 48,
        "mean": 480.7,
        "median": 479.6,
        "sd": 36.5,
        "iqr": 37.2,
        "mad": 19.5,
        "min": 368.7,
        "max": 586.4,
        "percentiles": {
          "p5": 423.9,
          "p10": 429.9,
          "p25": 463.1,
          "p50": 479.6,
          "p75": 500.3,
          "p90": 522.2,
          "p95": 524.1
        },
        "referenceInterval": {
          "low": 429.9,
          "high": 522.2,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 7.6
      },
      "f2": {
        "available": true,
        "reason": null,
        "unit": "Hz",
        "n": 48,
        "mean": 1671,
        "median": 1674,
        "sd": 116.3,
        "iqr": 153.7,
        "mad": 76.2,
        "min": 1359.9,
        "max": 1963,
        "percentiles": {
          "p5": 1465.2,
          "p10": 1535.3,
          "p25": 1592.9,
          "p50": 1674,
          "p75": 1746.6,
          "p90": 1804.1,
          "p95": 1826.6
        },
        "referenceInterval": {
          "low": 1535.3,
          "high": 1804.1,
          "method": "empirical_p10_p90_bilateral"
        },
        "interParticipantCvPct": 6.96
      }
    },
    "contributingRecords": [
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd001.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd015.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd030.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd044.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd059.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd073.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd088.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd103.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd117.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd132.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd146.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd161.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd176.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd190.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd205.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd219.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd234.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd248.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd263.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd278.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd292.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd307.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd321.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd336.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd351.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd365.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd380.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd394.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd409.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd423.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd438.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd453.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd467.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd482.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd496.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd511.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd526.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd540.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd555.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd569.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd584.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd598.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd613.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd628.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd642.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd657.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd671.wav",
      "01_VOCES_SANAS/ESPANOL_PENINSULAR/Sharvard_Corpus_UPV_EHU/No registrado/shd686.wav"
    ],
    "limitations": [
      "Perfil calculado empíricamente sobre 48 grabaciones reales de habla sana (Sharvard_Corpus_UPV_EHU, 48000 Hz).",
      "Jitter, Shimmer y HNR se mantienen marcados como N/A (REQUIRES_SUSTAINED_VOWEL) en habla continua/palabras; la escala de desviación evalúa CPP (CPPS), F0, F1 y F2.",
      "Escala acústica descriptiva-exploratoria; no constituye diagnóstico clínico."
    ]
  }
};

export const HEALTHY_SPEECH_REFERENCE_LIBRARY = deepFreeze({
  version: '1.0.0',
  generatedAt: "2026-12-13T03:49:53.554Z",
  profilesById: RAW_SPEECH_PROFILES_BY_ID
});

/**
 * Lista los perfiles saludables de habla continua/palabras, opcionalmente filtrados por corpus y sexo ('F'|'M').
 *
 * @param {string|null} [corpus=null]
 * @param {string|null} [sex=null]
 * @returns {Array<object>}
 */
export function listHealthySpeechProfiles(corpus = null, sex = null) {
  const all = Object.values(HEALTHY_SPEECH_REFERENCE_LIBRARY.profilesById);
  return all.filter((p) => {
    if (corpus && String(p.corpus || '').toLowerCase() !== String(corpus).trim().toLowerCase()) {
      return false;
    }
    if (sex) {
      const s = String(sex).trim().toUpperCase();
      if (String(p.demographics?.sex || '').toUpperCase() !== s) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Obtiene un perfil saludable de habla exacto por su `profileId`.
 *
 * @param {string} profileId
 * @returns {object|null}
 */
export function getHealthySpeechProfile(profileId) {
  if (typeof profileId !== 'string') return null;
  return HEALTHY_SPEECH_REFERENCE_LIBRARY.profilesById[profileId.trim()] || null;
}

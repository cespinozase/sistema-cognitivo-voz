# REGISTRO DE DECISIONES ARQUITECTÓNICAS (ADR)
## Ampliación: Adquisición Universal de Audio — `SISTEMA_COGNITIVO_VOZ`

- **Documento base:** `PLAN_MAESTRO_IMPLEMENTACION.md` (`v1.4`)
- **Coordinador:** Agente 0 (Director de Arquitectura e Integración)
- **Fecha:** 2026-12-06
- **Estado:** Activo y vinculante para Agentes 0–7

---

## ADR-001 — Convergencia Única al Contrato PCM Canónico (`CanonicalAudio`)
- **Contexto:** Se incorporan adquisición desde Base de Datos y desde Archivos locales junto a la captura existente de Micrófono (`micCapture.js` + `pcmWorklet.js`).
- **Decisión:** Todas las fuentes convergen obligatoriamente en una sola tubería:
  `Fuente (databaseAdapter / audioImporter+audioDecoder / micCapture) → audioNormalizer.js → audioMetadata.js → CanonicalAudio → universalDspBridge.js → VoiceAudioBuffer + dspWorker.js (motor DSP único v1.4) → fatigueRules.js / interpreter.js → ui/*`.
- **Justificación:** Elimina duplicación del motor DSP y garantiza resultados acústicos idénticos para la misma señal independientemente de su procedencia.

## ADR-002 — Inmutabilidad de la Grabación Original y No-Normalización Destructiva
- **Contexto:** Las métricas vocales (Jitter, Shimmer, HNR, CPPS, H1–H2, pendiente espectral) son sensibles a ganancia artificial, remuestreo innecesario, mezcla de canales con desfase y compresión con pérdida.
- **Decisión:**
  1. `CanonicalAudio.samples.originalChannels` conserva los canales decodificados intactos (`originalPreserved: true`) y `samples.workingMono` es siempre una copia independiente de trabajo con ganancia `1.0` (sin normalización automática de amplitud ni reducción de ruido).
  2. Se conserva siempre `originalSampleRate` intacta; el remuestreo ocurre únicamente donde lo exige el algoritmo validado v1.4 (`formants.js` FIR Kaiser `M = floor(Fs/11000)` y `cpps.js` 2 etapas a `10 000 Hz`).
  3. En señales multicanal (`channelCount > 1`), se calcula la correlación entre canales `r_LR`. Nunca se mezclan canales automáticamente sin comprobar inversión de fase (`r_LR < -0.2` → alerta `PHASE_INVERSION_RISK`, selección de canal individual). Por defecto se selecciona el canal activo óptimo (`channel-0` o canal con mayor energía si uno está mudo `> 12 dB` abajo), permitiendo al usuario elegir explícitamente canal o mezcla verificada en fase.

## ADR-003 — Detección Binaria Real de Formatos y Estrategia Honesta de Decodificación
- **Contexto:** Las extensiones de archivo pueden ser falsas o estar ausentes; los navegadores difieren en soporte nativo de códecs.
- **Decisión:**
  1. `audioDecoder.js` identifica formatos por **firma binaria (magic bytes y cabeceras de contenedor)**, nunca solo por extensión (reportando `EXTENSION_MISMATCH` si discrepan).
  2. Decodificadores nativos en JavaScript puro (0 dependencias, 100 % verificables en Node y navegador):
     - **WAV PCM** (8/16/24/32-bit int, incluyendo `WAVE_FORMAT_EXTENSIBLE`).
     - **WAV IEEE Float** (32-bit y 64-bit float).
     - **AIFF / AIFC** (PCM big-endian 8/16/24/32-bit, `sowt` little-endian, `fl32`/`fl64`, lector IEEE 80-bit extended para `sampleRate`).
     - **FLAC** (`fLaC` + `STREAMINFO` + decodificador JS puro para subframes `CONSTANT`, `VERBATIM`, `FIXED` y `LPC` con codificación Rice, con delegación a `AudioContext.decodeAudioData` si aparece un perfil no cubierto).
  3. Formatos comprimidos de contenedor/códec (**MP3, M4A/AAC, OGG/Vorbis, OGG/Opus, WebM/Opus**): identificación real de contenedor y parámetros de cabecera (`sampleRate`, canales, tasa/códec) + decodificación mediante `AudioContext.decodeAudioData` del navegador (con evaluación previa de capacidades y mensaje explícito `CODEC_UNSUPPORTED_IN_RUNTIME` si el entorno no dispone de decodificador nativo).
  4. **Regla de honestidad QA:** Solo se declaran "probados y verificados" los formatos que pasan una prueba real de decodificación de extremo a extremo.

## ADR-004 — Adaptador de Base de Datos Desacoplado sin Proveedor Inventado
- **Contexto:** Aún no se ha especificado el motor/API real de base de datos (REST, IndexedDB, Supabase, Firebase, SQL, etc.).
- **Decisión:** `databaseAdapter.js` define un contrato formal de proveedor (`DatabaseProvider`: `id`, `name`, `isConnected()`, `listRecordings(query)`, `getRecordingById(id)`, `getAudioBinary(id)`).
  - En producción arranca en modo **`unconfigured`** (0 credenciales inventadas, 0 datos ficticios inyectados en la interfaz).
  - Exporta `createMockDatabaseProvider()` **exclusivamente para pruebas automatizadas** (Agente 1 y Agente 7).
  - Expone `window.__VOICE_APP__.setDatabaseProvider(provider)` para conectar el proveedor real sin tocar la arquitectura ni la UI.

## ADR-005 — Soporte de Grabaciones Largas (`> 12.0 s`) sin Alterar la Ventana de Análisis de `12.0 s`
- **Contexto:** `VoiceAudioBuffer` y la gráfica temporal operan sobre `12.0 s`, pero archivos y registros de BD pueden durar minutos.
- **Decisión:** `CanonicalAudio` conserva la grabación completa (`durationSeconds` arbitraria) intacta en `store.state.source.canonicalAudio`. `universalDspBridge.js` proyecta una ventana seleccionable `[segmentStartSec, segmentStartSec + min(12.0, duration)]` hacia el buffer de `12.0 s` y `dspWorker.js`, registrando el desplazamiento `segmentStartSec` en `audioMetadata.js` y `VoiceSnapshot` para trazabilidad exacta.

## ADR-006 — Trazabilidad y Advertencias de Comparabilidad Cruzada Basal / Post-Tarea
- **Contexto:** Basal y Post-Tarea pueden provenir de fuentes distintas (`database` vs `microphone`, `file` vs `database`, etc.).
- **Decisión:** `audioMetadata.js` registra `audioId`, `sourceType`, `originalFormat`, `codec`, `isLossy`, `originalSampleRate`, `channelCount`, `channelPolicy`, `durationSeconds`, `segment`, `checksum` y `algorithmVersions`. `fatigueRules.js` amplía `evaluatePairCompatibility` con banderas informativas/de cautela no bloqueantes (salvo `VOWEL_MISMATCH`/`INVALID`):
  - `SOURCE_TYPE_MISMATCH` (`database` vs `microphone`, etc.)
  - `SAMPLE_RATE_MISMATCH` (`Fs` distinta entre Basal y Post)
  - `CHANNEL_POLICY_MISMATCH`
  - `FORMAT_MISMATCH` / `LOSSY_COMPRESSION_PRESENT` (advierte sesgo potencial en HNR, Shimmer, CPPS y alta frecuencia `2–4 kHz`)
  - `SEGMENT_OFFSET_DIFF`

## ADR-007 — Integración UI No Destructiva sobre `1366×768`
- **Contexto:** El layout de 6 filas (`1366×768` sin scroll) está aprobado y no puede rediseñarse ni perder elementos.
- **Decisión:** Se añaden 2 botones compactos (`ARCHIVO`, `BD`) a `.control-bar` junto a los 5 originales, un panel flotante colapsable (`#db-drawer`) para la base de datos (0 px de impacto en el grid), y una barra contextual compacta dentro de `.waveform-panel` para selección de segmento (`> 12 s`) y canal (`> 1 ch`), manteniendo `0` scrollbars en `1366×768`.

## ADR-008 — Propiedad Exclusiva de Archivos por Agente
- **Agente 0:** `ADR_ADQUISICION_UNIVERSAL.md`, `js/config/constants.js`, `js/state/store.js`, `js/main.js`, `index.html`.
- **Agente 1:** `js/audio/databaseAdapter.js`.
- **Agente 2:** `js/audio/audioDecoder.js`, `js/audio/audioImporter.js`.
- **Agente 3:** `js/audio/audioNormalizer.js`.
- **Agente 4:** `js/dsp/universalDspBridge.js`.
- **Agente 5:** `js/audio/audioMetadata.js`, actualizaciones de procedencia cruzada en `js/cognitive/fatigueRules.js` y `js/cognitive/interpreter.js`.
- **Agente 6:** `js/ui/universalSourceView.js`, actualizaciones de procedencia/formato en `js/ui/readoutsView.js`.
- **Agente 7:** `tests/audioFixtureEncoders.js`, `tests/universalAudio.test.mjs`.
- **Intocables:** `index_original_backup.html`, `AUDITORIA_TECNICA.md`, algoritmos DSP validados v1.4 (`fft.js`, `pitch.js`, `formants.js`, `perturbation.js`, `cpps.js`, `micCapture.js`, `pcmWorklet.js`).

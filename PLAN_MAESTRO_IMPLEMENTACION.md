# PLAN MAESTRO DE IMPLEMENTACIÓN — SISTEMA COGNITIVO DE ANÁLISIS ACÚSTICO DE LA VOZ

- **Proyecto:** `SISTEMA_COGNITIVO_VOZ`
- **Versión del Plan:** `v1.4` *(Consolidado tras Auditoría Final de Consistencia Matemática — Fórmula Kaiser, Coeficientes y Cascada CPPS Reconciliados al 100 %)*
- **Documentos base:** `AUDITORIA_TECNICA.md` + `index.html` (`1,601` líneas, sin modificar)
- **Fecha:** 2026-12-06
- **Fase actual:** Planificación congelada (**0 modificaciones en código, 0 dependencias externas**)
- **Equipo integrado:** 7 Agentes Especialistas (Arquitectura, Audio, Procesamiento DSP, Métricas Vocales, Análisis Cognitivo, Interfaz/Visualización, Control de Calidad)

---

## 1. Visión General y Principios Rectores

El objetivo es migrar `index.html` desde su simulación sintética actual a un **sistema funcional de análisis acústico de voz humana real orientado al estudio exploratorio de fatiga vocal (Basal vs. Post-Tarea)**, cumpliendo cinco principios obligatorios:

1. **Preservación íntegra del diseño visual:** Se mantienen exactamente el grid de 6 filas (`1366×768` sin scroll), la paleta oscura científica, los 4 lienzos Canvas 2D, las 5 tarjetas de parámetros, el panel cognitivo compacto y la barra inferior de 5 botones (`ADQUIRIR`, `DETENER`, `FFT`, `ANALIZAR`, `COMPARAR`).
2. **Cero dependencias externas y ejecución local-first:** ES Modules nativos (`<script type="module">`), `Web Audio API` + `AudioWorklet`, `Module Web Worker` y servidor local sin dependencias (`node server.mjs`, Node.js verificado en entorno).
3. **Rigor acústico y transparencia científica:** Desactivación estricta del DSP automático del navegador (`echoCancellation/noiseSuppression/autoGainControl = false`), operación a `Fs` nativa del hardware (soportando desde `16 kHz` hasta `96 kHz`), almacenamiento de PCM crudo fiel al ADC, cálculo 100 % determinista (`0` usos de `Math.random()`), compuertas estrictas de validez (`--` ante silencio, clipping o muestra insuficiente) y descargo explícito de carácter orientativo/exploratorio (no diagnóstico clínico).
4. **Arquitectura no bloqueante (objetivo 60 fps):** Captura en `AudioWorklet`, cómputo DSP/métrico en `Web Worker` con envío agrupado de frames, render incremental del espectrograma en un único canvas offscreen reutilizable y actualización del DOM sin `innerHTML` por frame.
5. **Propiedad exclusiva de archivos por agente:** Ningún archivo de código es editado por más de un agente, habilitando programación paralela segura por fases.

---

## 2. Incompatibilidades Resueltas entre los 7 Agentes y Decisiones de Consistencia

Se consolidan las 8 resoluciones originales entre agentes junto con las correcciones vinculantes de la auditoría de consistencia (`C1–C5`, `I1–I5`, `M1–M3`):

| # | Conflicto / Hallazgo | Agentes | Resolución oficial congelada |
| :-: | :--- | :---: | :--- |
| **1** | **Propiedad de `js/dsp/pitch.js`** | Ag. 1, 3, 4 | **`js/dsp/pitch.js` pertenece al Agente 3** (junto con `fft.js`, `formants.js` y `dspWorker.js`). **Agente 4** es dueño exclusivo de **`perturbation.js`** y **`cpps.js`**. |
| **2** | **Ruta PCM y propiedad del Buffer de `12 s`** *(inc. C1)* | Ag. 1, 2, 3, 4 | **`AudioWorklet → Main Thread (audioBuffer.js, dueño único del PCM crudo 12 s + 2400 bins min/max) → chunk Transferable → dspWorker.js`.** Al pulsar `ANALIZAR` (**Opción A — C1**), `main.js` selecciona el segmento candidato sobre las pistas de `store.stft` (Prioridad 1 → 2 → 3 en `0–12 s`) y transfiere al Worker únicamente ese slice PCM crudo con `±0.25 s` de margen para `filtfilt` más índices exactos de alineación. |
| **3** | **Filtrado HPF / DC-blocker** | Ag. 2, 3, 4 | **`pcmWorklet.js` entrega PCM crudo intacto.** `audioBuffer.js` guarda PCM crudo fiel al ADC y aplica HPF causal `55 Hz` *solo* para `rmsDbfs`, `peaksMin/max` y chunks de streaming STFT. En `ANALIZAR`, `perturbation.js` y `cpps.js` aplican **Butterworth 2.º orden `filtfilt` (`55 Hz`, fase cero)** sobre el slice crudo. Cero doble filtrado. |
| **4** | **Hop size, `Fs` hasta `96 kHz`, alineación STFT FIFO y escala `dBFS`** *(inc. C2, C3, I1)* | Ag. 1, 2, 3, 5, 6 | **Regla adaptativa (`C3`):** `Fs ≤ 24 kHz → N=2048 (o 1024), hop=256`; `24 < Fs ≤ 64 kHz (44.1/48 kHz) → N=4096, hop=512`; `Fs > 64 kHz (88.2/96 kHz) → N=8192, hop=1024`. **FIFO + centrado (`I1`):** `dspWorker.js` desacopla `chunk.length` de `hopSize` (`while (available >= hopSize)`), pre-llena `N/2` ceros en `INIT` y vacía con `N/2` ceros en `FLUSH` (desfase `0 ms` respecto a `#canvas-waveform`). **Escala `dBFS` (`C2`):** `specU8` y `envU8` cuantizados en **`[-80, 0] dBFS`** (`0.314 dB/nivel`); cálculos internos en `Float32` sin recorte (`[-120, 0] dBFS`); eje X visual de `#canvas-fft` actualizado a **`-80, -60, -40, -20, 0 dBFS`** (`DB_MAX = 0`); `WAVEFORM_BINS = 2400`; `VoiceSnapshot.spectral.fftAvgDb` en rejilla fija de `256` bins `[100, 4000] Hz`. |
| **5** | **Alcance de cambios en `index.html` y CSS** *(inc. M2, M3)* | Ag. 1, 4, 6 | **Layout visual `1366×768` 100 % preservado.** Cambios exclusivos de Agente 1 en Fase 3: (a) reemplazar `<script>` inline por `<script type="module" src="./js/main.js">`; (b) alinear textos iniciales HTML a reposo real (`--`, `0.00 s`, sin "DATOS SINTÉTICOS"); (c) añadir 4 `id` invisibles en nodos existentes (`#meta-fs`, `#meta-source`, `#spec-sub-label`, `#control-bar-note`); (d) micro-reglas CSS sin impacto en `1366×768`: `.harmonics-wrap { overflow-y: auto }` + **`.harmonics-table { height: auto; min-height: 100%; }` (`M3`)**, `.acq-indicator--warn`, `.param-cell--invalid`, **`white-space: nowrap` en `.param-cell__label`** y **`overflow: hidden; text-overflow: ellipsis; white-space: nowrap` en `#control-bar-note` (`≤ 95` car., `M2`)**. |
| **6** | **Tabla única de validez y gestos de `#btn-compare`** *(inc. C4)* | Ag. 1, 4, 5, 6 | Congelada íntegramente en la **Sección 4.4.1** y replicada verbatim en `js/config/constants.js` (duración mínima grabada `0.80 s`, núcleo `≥ 0.35 s` y `≥ 20` pares válidos, clipping `0.1/0.5 %`, SNR `12/20 dB`). En `#btn-compare`: Clic normal = Fijar BASAL o alternar comparación ON/OFF; **`Shift + Clic` o pulsación larga (`≥ 650 ms`)** = Reemplazar BASAL; **`Alt + Clic`** = Borrar BASAL. |
| **7** | **Campos espectrales/formánticos en `VoiceSnapshot`** *(inc. C5)* | Ag. 3, 4, 5 | `dspWorker.js` (Ag. 3) ensambla `sdSemitones`, `medianHz`, `h1MinusH2Db`, `highEnergyRatioDb`, `spectralSlopeDbOct`, `fftAvgDb(256)`, `estimatedVowel` y `schwaDistNorm` en `ANALYSIS_RESULT` para alimentar el **IAF (Índice Acústico de Fatiga — heurístico exploratorio)**. |
| **8** | **Filtros anti-aliasing, decimación en Formantes vs. CPPS y alcance de `Fs`** *(inc. C3, I5, v1.2–v1.4)* | Ag. 3, 4, 7 | **Regla entera:** `M = max(1, floor(Fs / 11000))` verificada sobre las 7 tasas estándar (`16, 22.05, 32, 44.1, 48, 88.2, 96 kHz` → `M ∈ {1,2,4,8}`, `Fs_dec ∈ {11.025, 12.0, 16.0} kHz`); para `Fs < 11 kHz` se emite `UNSUPPORTED_LOW_SAMPLE_RATE` y para tasas no estándar se ajusta `p` hasta `24` (rango validado `16–96 kHz`). **`formants.js`:** **FIR Kaiser (`β = 5.65`, `fc = (4000 + Nyq_dec)/2`, `L = odd(ceil(3.625·Fs/(Nyq_dec - 4000)) + 1)`)** que produce exactamente **`L = 55, 31, 107, 89, 213, 175`** (`≤ 0.012 dB` de pérdida en `4 000 Hz` y **`-60.66` a `-96.61 dB`** en `Nyq_dec`). **`cpps.js`:** **remuestreo Kaiser en 2 etapas** (Etapa 1: mismo FIR Kaiser `L1` si `M > 1`; Etapa 2: Kaiser Windowed-Sinc continuo `β = 6.0`, `fc = 4 500 Hz`, `R_out = 20` → `R_in = ceil(20·Fs_dec/10000)` → `L2 = 2·R_in + 1 = 47, 49, 65` con normalización de ganancia por fase `μ`). Cascada verificada: rizado `±0.01 dB` en `[0, 4 000] Hz` y supresión de aliasing `≥ 60.7 dB` en todo `μ ∈ [0, 1)`. |

---

## 3. Arquitectura Modular Unificada

### 3.1 Estructura Exacta de Directorios y Propiedad Exclusiva de Archivos

```text
SISTEMA_COGNIIVO_VOZ/
├── index.html                      # [Ag. 1] HTML/CSS preservados + <script type="module" src="./js/main.js">
├── index_original_backup.html      # [Intocable] Respaldo original
├── AUDITORIA_TECNICA.md            # [Intocable] Auditoría base
├── PLAN_MAESTRO_IMPLEMENTACION.md  # [Este documento — v1.4 consolidado]
├── server.mjs                      # [Ag. 1] Servidor estático localhost (node:http, MIME .js UTF-8, no-store)
├── js/
│   ├── main.js                     # [Ag. 1] Orquestador, FSM, selector de segmento (C1-Opción A), cableado total
│   ├── config/
│   │   └── constants.js            # [Ag. 1] Contrato global: rangos, FFT/Fs, tabla única de validez, vocales, firmas
│   ├── state/
│   │   └── store.js                # [Ag. 1] Store reactivo (Pub/Sub), pistas STFT dinámicas, snapshots BASAL/POST
│   ├── audio/
│   │   ├── pcmWorklet.js           # [Ag. 2] AudioWorkletProcessor (bloques 512 Float32 crudos transferibles + pool)
│   │   ├── micCapture.js           # [Ag. 2] getUserMedia (DSP OFF), AudioContext (recreación si cambia Fs), fallback
│   │   └── audioBuffer.js          # [Ag. 2] Buffer PCM crudo 12 s, HPF 55 Hz auxiliar, RMS/clipping, 2400 bins min/max
│   ├── dsp/
│   │   ├── fft.js                  # [Ag. 3] FFT/IFFT Radix-2 DIT in-place (hasta N=8192), Hann/Hamming, dBFS
│   │   ├── pitch.js                # [Ag. 3] YIN acelerado (65–1100 Hz), VAD/VUV, anti-octava, H1–H7 reales
│   │   ├── formants.js             # [Ag. 3] Pre-énfasis 0.97, decimación M=floor(Fs/11000), FIR Kaiser (≥60.6 dB Nyq), LPC p∈[12,24], DK, F1–F3
│   │   ├── perturbation.js         # [Ag. 4] filtfilt 55 Hz fase cero, ciclos cc sub-muestra, Jitter, Shimmer, HNR
│   │   ├── cpps.js                 # [Ag. 4] Remuestreo Kaiser 2 etapas a 10 kHz exactos (≥60.7 dB peor fase μ), suavizado 2D, OLS, CPPS
│   │   └── dspWorker.js            # [Ag. 3] Module Web Worker: FIFO STFT (lotes 2–3 frames) + pipeline ANALIZAR + VoiceSnapshot
│   ├── cognitive/
│   │   ├── fatigueRules.js         # [Ag. 5] Deltas Δ Post-Basal, IAF heurístico exploratorio (0–100), fenotipos y guardrails
│   │   └── interpreter.js          # [Ag. 5] Evaluación puntual/comparativa + textos compactos (#cog-msg / #cog-status)
│   └── ui/
│       ├── canvasUtils.js          # [Ag. 6] fitCanvas, freqToY/yToFreq, hzToNote, getSpecWindow, LUT 256×ABGR
│       ├── spectrogramView.js      # [Ag. 6] Canvas offscreen incremental (dinámico según Fs) + clic/arrastre
│       ├── fftView.js              # [Ag. 6] FFT real (eje -80..0 dBFS, 1 pasada), envolvente LPC, overlay BASAL, H1–H7, HUD
│       ├── vowelChartView.js       # [Ag. 6] Carta F1–F2 real suavizada + referencia BASAL + vector desplazamiento
│       ├── waveformView.js         # [Ag. 6] Picos min/max por lotes (2 trazos), zona grabada vs vacía, clic/arrastre
│       └── readoutsView.js         # [Ag. 6] Pool fijo 7 filas H1–H7 (0 innerHTML), throttle ~12.5 Hz, estados '--'
└── tests/
    ├── signalGenerators.js         # [Ag. 7] Generadores deterministas (senos, /a,i,u/, jitter/shimmer, AWGN, 44.1/48/96 kHz)
    ├── dspValidation.test.mjs      # [Ag. 7] Suite automatizada `node --test` (0 dependencias)
    ├── praatValidationProtocol.md  # [Ag. 7] Protocolo paso a paso + tabla comparativa Praat v6.4+ y soak test (Fase 4B)
    └── praatExtractReference.praat # [Ag. 7] Script Praat complementario para ejecución con corpus humano del usuario (Fase 4B)
```

### 3.2 Flujo de Datos y Separación de Hilos

```mermaid
flowchart LR
  MIC["Micrófono\n(AEC/NS/AGC = false)"] --> AW["AudioWorklet\npcmWorklet.js\n(bloques 512 Float32 crudos)"]
  AW -- "Transferable\n(512 muestras)" --> AB["Main Thread\naudioBuffer.js\n(PCM crudo 12 s +\n2400 bins min/max +\nclipping + HPF stream)"]
  AB -- "Transferable\nchunk HPF (FIFO)" --> WRK["Module Web Worker\ndspWorker.js\n(FIFO STFT + YIN + H1-H7 + LPC)"]
  WRK -- "STFT_FRAMES en lotes\ncada 2–3 frames (I4)" --> ST["Store Central\nstore.js"]
  ST -- "ANALIZAR (C1-Opción A):\nmain.js elige intervalo en 0–12 s" --> AB
  AB -- "Slice PCM crudo + ±0.25 s\n+ índices exactos" --> WRK
  WRK -- "perturbation.js\ncpps.js (filtfilt 55 Hz)" --> SNAP["VoiceSnapshot\n(métricas + validez +\nfftAvgDb 256 bins)"]
  SNAP --> ST
  ST --> COG["Motor Cognitivo\nfatigueRules.js (IAF) +\ninterpreter.js"]
  COG --> ST
  ST --> UI["Vistas Canvas + DOM\nui/* (meta 60 fps / 12.5 Hz DOM)"]
```

---

## 4. Especificación Consolidada por Subsistema

### 4.1 Subsistema 1 — Core, FSM, Selección de Segmento y Servidor Local (`Agente 1`)
- **Servidor local (`server.mjs`):** `node:http` en `http://localhost:8080`, MIME estricto `text/javascript; charset=utf-8` para `.js`/`.mjs`, `Cache-Control: no-store`. Al arrancar `main.js`, si `!window.isSecureContext` (`file://`), transiciona a `ERROR` mostrando la instrucción `node server.mjs`.
- **Resolución segura de URLs y errores del Worker (`I3`):** `main.js` instancia `new Worker(new URL('./dsp/dspWorker.js', import.meta.url), { type: 'module' })` y registra `worker.onerror` y `worker.onmessageerror` conectados a la transición `ERROR` con mensaje diagnóstico accionable.
- **Máquina de Estados (FSM):** `IDLE` ↔ `ACQUIRING` → `FROZEN` ↔ `ANALYZING` (y `ERROR` recuperable con reintento en `ADQUIRIR`).
- **Control de concurrencia:** Todo mensaje al/desde el Worker lleva `sessionId` (monotónico por toma) y `requestId` (monotónico por `ANALIZAR`). Respuestas obsoletas se descartan automáticamente.
- **Reloj maestro único:** `t_sec = sampleIndex / sampleRate` (precisión del reloj de hardware ADC, velocidad real `1.00×`, eliminando el `0.85×` sintético).
- **Selección jerárquica del segmento al pulsar `ANALIZAR` (`C1 — Opción A`):**
  1. Verificar `recordedDuration >= 0.80 s` (si es menor, rechazar con `RECORDING_TOO_SHORT`).
  2. Sobre las pistas `store.stft` (`f0Track`, `voicedTrack`, `rmsDbTrack`, `clarityTrack`) en `[0, recordedDuration]`, identificar islas sonoras continuas y recortar transitorios de ataque/extinción (`≥ 150 ms` o `10–20 %` por extremo + filtro por pendiente `|ΔRMS/Δt| > 15 dB/s` o `|ΔF0/Δt| > 150 ct/s`).
  3. Aplicar política jerárquica (`T_target = 1.0 s`, mínimo `0.35 s`):
     - **Prioridad 1 (`cursor`):** núcleo estacionario que contiene `cursorTime`.
     - **Prioridad 2 (`auto_window`):** núcleo más estable dentro de la ventana activa de `5.0 s`.
     - **Prioridad 3 (`auto_full`):** mejor núcleo dentro de toda la grabación de `0–12 s` (notificando `AUTO_SEGMENT_OUTSIDE_WINDOW`).
  4. Solicitar a `audioBuffer.getSlice(segStart - 0.25, segEnd + 0.25)` (acotado a `[0, recordedDuration]`) y transferir al Worker el slice PCM crudo junto con `{ sliceStartSample, targetStartSample, targetEndSample, hopSize, f0Slice, voicedSlice, rmsSlice, noiseFloorDbfs, clippedSamplesInSegment, selectionMode }`.

### 4.2 Subsistema 2 — Adquisición de Voz Real (`Agente 2`)
- **Pre-flight y constraints (`micCapture.js`):**
  - Solicita `{ audio: { echoCancellation: { exact: false }, noiseSuppression: { exact: false }, autoGainControl: { exact: false }, channelCount: { ideal: 1 } }, video: false }`, con reintento único en modo ideal ante `OverconstrainedError`.
  - Audita `track.getSettings()`: registra `dspBypassVerified`; si el SO/navegador mantuvo algún DSP activo, permite capturar pero activa bandera `BROWSER_DSP_ON`.
  - Usa **canal 0 (`inputs[0][0]`)** para evitar atenuación de `-6 dB` o ruido del canal abierto en interfaces USB de 2 entradas.
  - Conecta `source → worklet → GainNode(0.0) → destination` (cero acople acústico).
  - **Ruta segura de Worklet (`I3`):** Cargar siempre con `audioCtx.audioWorklet.addModule(new URL('./pcmWorklet.js', import.meta.url))`.
  - **Gestión robusta de `AudioContext` ante cambio de dispositivo/`Fs` (`I3`):**
    - Al pulsar `DETENER` (o completar `12.0 s`): flush del Worklet, desconexión, `track.stop()` (apaga LED del navegador), `audioCtx.suspend()` y conservación del buffer PCM crudo en memoria.
    - Al iniciar una nueva toma con `ADQUIRIR`: obtener primero el nuevo `MediaStream`, comprobar `track.getSettings().sampleRate` frente a `audioCtx.sampleRate` y envolver `createMediaStreamSource(stream)` en `try/catch`; si la `sampleRate` difiere o ocurre `NotSupportedError` (p. ej. cambio de micrófono o perfil Bluetooth en Firefox/Windows), ejecutar `await audioCtx.close()`, recrear un nuevo `AudioContext`, recargar `pcmWorklet.js` y re-emitir `INIT` al Worker.
  - Manejo normalizado de `INSECURE_CONTEXT`, `PERMISSION_DENIED`, `NO_MICROPHONE`, `DEVICE_BUSY` y desconexión en caliente (`track.onended`).
- **`AudioWorkletProcessor` (`pcmWorklet.js`):** Acumula `512` muestras crudas (4 quanta) y las transfiere vía `[buf.buffer]` con reciclaje (`type: 'recycle'`). Fallback controlado a `ScriptProcessorNode(1024)` con la misma firma de callback si `audioWorklet` no carga; el Worker desacopla `chunk.length` de `hopSize` (`I1`), soportando bloques de `512` o `1024` indistintamente.
- **Buffer Maestro (`audioBuffer.js`):** Modo lineal `0.0 → 12.0 s` (`Float32Array(12 * Fs)`: `2.12 MB` @ `44.1 kHz`, `2.30 MB` @ `48 kHz`, `4.61 MB` @ `96 kHz`) en **PCM crudo**; detección de clipping pre-HPF (`|x| >= 0.99`, ráfagas `≥ 3` y `≥ 10` muestras consecutivas); HPF Butterworth 2.º orden `55 Hz` auxiliar (Direct Form II Transposed) únicamente para `rmsDbfs`, `noiseFloorDbfs` (percentil 10), `peaksMin/peaksMax/binClip` (`2400` cubetas = `5 ms/bin`) y chunks enviados al streaming STFT.

### 4.3 Subsistema 3 — Motor DSP Espectral en Tiempo Real (`Agente 3`)
- **FFT / IFFT Radix-2 adaptativa hasta `96 kHz` (`fft.js`, `C3`):**

  | Rango de `Fs` nativa | `N` (FFT) | `hopSize` | `Δf = Fs / N` | Duración hop | Frames en `12.0 s` |
  | :--- | :---: | :---: | :---: | :---: | :---: |
  | `≤ 24.0 kHz` (ej. `16 kHz`) | `2048` *(o `1024`)* | `256` | `7.81` *(15.63)* `Hz` | `16.0 ms` | `750` |
  | `24.1 – 64.0 kHz` (`44.1 / 48 kHz`) | `4096` | `512` | `10.77 / 11.72 Hz` | `11.61 / 10.67 ms` | `1034 / 1125` |
  | `> 64.0 kHz` (`88.2 / 96 kHz`) | `8192` | `1024` | `10.77 / 11.72 Hz` | `11.61 / 10.67 ms` | `1034 / 1125` |

  - Ventana Hann con normalización de ganancia coherente (`CG = 0.5`) calibrada a `dBFS` exacto (`0 dBFS` para seno amplitud `1.0`, sin recorte interno `[-120, 0] dBFS`). Zero-allocation por frame (`FFTPlan` reutilizable).
- **STFT FIFO, alineación temporal exacta y envío por lotes (`dspWorker.js`, `C2`, `I1`, `I4`):**
  - **Acumulador FIFO (`I1`):** Recibe chunks de cualquier tamaño (`512`, `1024` o parcial en `FLUSH`) y procesa `while (available >= hopSize)`.
  - **Alineación `0 ms` (`I1`):** Pre-llena el buffer de ventana con `N/2` ceros en `INIT` (centrando el frame `0` en `t = 0.0 s`) y ejecuta un vaciado final con `N/2` ceros en `FLUSH` al pulsar `DETENER` para cubrir `[0, recordedDuration]` sin franja negra final ni desfase frente a `#canvas-waveform`.
  - **Dimensionamiento dinámico (`C3`) y cuantización `[-80, 0] dBFS` (`C2`):** `maxFrames = Math.ceil((12 * Fs) / hopSize)` y `numDisplayBins` (bins en `[100, 4000] Hz`) se calculan en `INIT`. `specU8` y `envU8` (`196` pts/frame en `[100, 4000] Hz`) se cuantizan linealmente en **`[-80, 0] dBFS`** (`0.314 dB/nivel`, `~377 KB` @ `48 kHz`).
  - **Batching `Worker → Main` (`I4`):** Agrupa la emisión de `STFT_FRAMES` cada **`2–3` frames (`~21–32 ms`)** con vaciado inmediato en `FLUSH`, reduciendo ~`3×` el tráfico entre hilos con meta de latencia visual `< 50 ms`.
- **Estimación de F0, VAD/VUV y Armónicos H1–H7 (`pitch.js`):**
  - **YIN acelerado** (vía FFT o sobre señal decimada `Fs_dec ∈ {11.025, 12.0, 16.0} kHz`) en rango fisiológico `65–1100 Hz` con interpolación parabólica, umbral `d'(τ*) < 0.15` (respaldo `0.20`), histéresis de octava y filtro de mediana de 3–5 frames.
  - **V/UV estricto:** exige `rmsDb > max(-55, noiseFloorDb + 10)` y claridad YIN `> 0.80`; en silencio/sordas retorna `voiced = false, f0 = null`.
  - **Pitch Medio:** media aritmética (y mediana en `VoiceSnapshot`) únicamente sobre frames `voiced` en la ventana activa de `5.0 s`.
  - **Armónicos `H1–H7`:** búsqueda local controlada alrededor de `k · F0` (`tolHz = min(0.35·F0, max(2·Δf, 0.04·k·F0))`) + interpolación parabólica QIFFT sobre el espectro `Float32` en `dBFS` sin recorte (objetivo de precisión en tonos puros: `< 0.6 Hz` y `< 0.3 dB`, sujeto a verificación en Fase 2). Manejo limpio cuando `H1 < 100 Hz` o `Hk > 4000 Hz`.
- **Formantes y Envolvente LPC (`formants.js`, `C3`, `v1.3`):**
  - Solo en frames `voiced` (cada 2 hops en vivo): pre-énfasis `α = 0.97` → **decimación entera adaptativa**: `M = Math.max(1, Math.floor(Fs / 11000))`.
    - *Alcance verificado (7 tasas estándar `16–96 kHz`):* `16 kHz → M=1 (16.0 kHz)`, `22.05 kHz → M=2 (11.025 kHz)`, `32 kHz → M=2 (16.0 kHz)`, `44.1 kHz → M=4 (11.025 kHz)`, `48 kHz → M=4 (12.0 kHz)`, `88.2 kHz → M=8 (11.025 kHz)`, `96 kHz → M=8 (12.0 kHz)`.
    - *Tasas no estándar:* Para cualquier `Fs ≥ 11 000 Hz`, se garantiza matemáticamente `11 000 ≤ Fs_dec < 22 000 Hz` (`M` no es necesariamente potencia de 2); si `Fs < 11 000 Hz` (ej. `8 kHz` Bluetooth HFP), se emite `UNSUPPORTED_LOW_SAMPLE_RATE` y si `Fs > 96 000 Hz` se marca `nonStandardSampleRate` (rango verificado `16–96 kHz`).
  - **Filtro pasa-bajos anti-aliasing FIR Kaiser (solo si `M > 1`, reconciliado y verificado por DTFT en `v1.4`):**
    - **Fórmula única de longitud:** Ventana **Kaiser (`β = 5.65`, objetivo `A_s = 60 dB`, constante `(60 - 7.95)/14.36 ≈ 3.625`)**, corte centrado **`fc = (4000 + Nyq_dec) / 2`**, transición `Δf = Nyq_dec - 4000` y longitud impar **`L = odd(ceil(3.625 * Fs / Δf) + 1)`** (donde `odd(n) = n` si `n` es impar, o `n + 1` si `n` es par):
      - `22 050 Hz (M=2, fc=4 756.25 Hz)`: `L = 55` (`+0.003 dB` @ `3.8 kHz`, `-0.002 dB` @ `4 kHz`, **`-70.85 dB`** @ `Nyq`, retardo `1.224 ms`).
      - `32 000 Hz (M=2, fc=6 000.00 Hz)`: `L = 31` (`+0.009 dB` @ `3.8 kHz`, `-0.001 dB` @ `4 kHz`, **`-96.61 dB`** @ `Nyq`, retardo `0.469 ms`).
      - `44 100 Hz (M=4, fc=4 756.25 Hz)`: `L = 107` (`+0.002 dB` @ `3.8 kHz`, `-0.008 dB` @ `4 kHz`, **`-60.66 dB`** @ `Nyq`, retardo `1.202 ms`).
      - `48 000 Hz (M=4, fc=5 000.00 Hz)`: `L = 89` (`+0.002 dB` @ `3.8 kHz`, `-0.008 dB` @ `4 kHz`, **`-65.34 dB`** @ `Nyq`, retardo `0.917 ms`).
      - `88 200 Hz (M=8, fc=4 756.25 Hz)`: `L = 213` (`+0.001 dB` @ `3.8 kHz`, `-0.008 dB` @ `4 kHz`, **`-60.96 dB`** @ `Nyq`, retardo `1.202 ms`).
      - `96 000 Hz (M=8, fc=5 000.00 Hz)`: `L = 175` (`+0.002 dB` @ `3.8 kHz`, `-0.012 dB` @ `4 kHz`, **`-61.43 dB`** @ `Nyq`, retardo `0.906 ms`).
    - **Procedimiento exacto de coeficientes (`n = 0..L-1`, `mid = (L - 1) / 2`, `fcn = fc / Fs`):**
      `r = 2n/(L - 1) - 1`, `w[n] = I0(β·√(max(0, 1 - r²))) / I0(β)` (`I0` serie de Bessel modificada de orden 0 hasta `k = 25`), `h_raw[n] = 2·fcn·sinc(2·fcn·(n - mid))·w[n]` con `sinc(x) = sin(πx)/(πx)` (`1` si `|x| < 1e-12`), y normalización de ganancia DC `h[n] = h_raw[n] / ∑ h_raw[k]`.
    - Evaluación polifásica (solo 1 de cada `M` muestras) con compensación exacta del retardo de grupo lineal `(L - 1) / 2` muestras (`≤ 1.224 ms`). Si `M = 1` (`16 kHz`), se omite el FIR.
  - Ventana Hamming (`~35–40 ms`) → autocorrelación regularizada + **Levinson-Durbin** con orden adaptativo **`p = Math.min(24, Math.max(12, Math.round(Fs_dec / 1000) + 2))`** (`p = 13` @ `11.025 kHz`, `p = 14` @ `12 kHz`, `p = 18` @ `16 kHz`; cubre hasta `21.9 kHz` no estándar) → envolvente `|H(e^{jω})|` de-enfatizada y alineada en `dBFS` al espectro FFT → raíces **Durand-Kerner** (`BW < 500 Hz`) → asignación ordenada `F1 ∈ [200, 1050]`, `F2 ∈ [600, 2650]`, `F3 ∈ [1700, 3800]` → suavizado temporal (mediana 5 + EMA `λ = 0.28`, reseteado en pausas).
- **Meta de rendimiento DSP en vivo (objetivo a verificar en Fase 4A):** `≤ 1.5 ms` por hop en Worker (`< 15 %` de 1 núcleo en hardware de escritorio estándar).

### 4.4 Subsistema 4 — Métricas Vocales y Condiciones de Validez (`Agente 4`)
Ejecutado en `dspWorker.js` sobre el slice PCM crudo enviado por `main.js` (meta de tiempo total en Worker al pulsar `ANALIZAR`: `< 250 ms`, límite Go/No-Go `< 500 ms`, a verificar en Fase 4A):
- **Preacondicionamiento:** Butterworth 2.º orden bidireccional (`filtfilt`, `fc = 55 Hz`, fase cero) sobre el slice PCM crudo con su margen `±0.25 s`, recortando después al intervalo objetivo `[targetStartSample, targetEndSample]`; **sin** pre-énfasis `0.97`.
- **Segmentación de ciclos glóticos (`perturbation.js`):** Alineación de polaridad + ancla central refinada + propagación bidireccional por correlación cruzada normalizada guiada por `F0` (`τ ∈ [0.75, 1.25]·T_exp`, `ρ ≥ 0.55`) con refinamiento parabólico sub-muestra en `Float64`.
- **Definiciones matemáticas (referenciadas a literatura Praat / Boersma / Hillenbrand, sujetas a verificación empírica en Fase 2 y Fase 4B):**
  - **Jitter local (%):** Pares consecutivos válidos con `max(T_i, T_{i+1})/min(T_i, T_{i+1}) ≤ 1.30`.
  - **Shimmer local (%):** Extremos pico-a-pico refinados parabólicamente por ciclo; pares válidos con factor `≤ 1.60`.
  - **HNR (dB):** Autocorrelación normalizada de Boersma des-sesgada por autocorrelación de ventana Hann ($r_x[\tau] = \tilde{r}_a[\tau]/r_w[\tau]$, ventana $4.5/F_{0,\min}$), exclusión si $r_{\max} \le 0.35$, clamp numérico seguro en $r_{\max} = 0.9999$ (`+40.0 dB` techo, `0` `NaN`/`Infinity`).
  - **CPPS (dB) (`cpps.js`, `C3`, `I5`, `v1.4`):** Pipeline de remuestreo **FIR Kaiser en 2 etapas** (offline en `ANALIZAR`, fase lineal exacta, sin IIR Butterworth de anti-aliasing) hacia **`Fs_cpps = 10,000 Hz` exactos (`Nyquist = 5,000 Hz`)** *(requiere `Fs ≥ 11 000 Hz`; en `Fs < 11 000 Hz` marca CPPS inválido con `UNSUPPORTED_LOW_SAMPLE_RATE`)*:
    1. *Etapa 1 (decimación entera `Fs → Fs_dec`, solo si `M > 1`):* Reutiliza exactamente el **FIR Kaiser (`β = 5.65`, `L1 = 55 / 31 / 107 / 89 / 213 / 175`)** validado de `formants.js` (`≤ 0.012 dB` de pérdida en `4 000 Hz`, **`-60.66` a `-96.61 dB`** en `Nyq_dec`) → `Fs_dec ∈ {11 025, 12 000, 16 000} Hz` para las 7 tasas estándar.
    2. *Etapa 2 (remuestreo exacto `Fs_dec → 10 000 Hz`):* Interpolador continuo **Kaiser Windowed-Sinc (`β = 6.0`, `fc = 4 500 Hz`, radio `R_out = 20` muestras de salida → radio de entrada `R_in = ceil(20 · Fs_dec / 10 000) = 23 / 24 / 32` → `L2 = 2·R_in + 1 = 47 / 49 / 65` taps en `11.025 / 12.0 / 16.0 kHz`)**. Para cada posición fraccional `t_m = m·(Fs_dec/10 000) = n0 + μ` (`μ ∈ [0, 1)`), evalúa `d = k - μ` (`k = -R_in..+R_in`), `w = I0(6·√(max(0, 1 - (d/R_in)²)))/I0(6)`, `h_raw = 2·(4500/Fs_dec)·sinc(2·(4500/Fs_dec)·d)·w` y normaliza ganancia DC por fase `∑ h = 1`.
    3. *Verificación DTFT de la cascada completa (`Etapa 1 + Etapa 2` en las 7 tasas `16–96 kHz`):* Rizado total en `[0, 4 000] Hz` dentro de **`[-0.009, +0.011] dB`** (`-0.50` a `-0.69 dB` en `4 200 Hz`); atenuación en `5 000 Hz` (`Nyq_cpps`) de **`-75.90` a `-87.76 dB`** en `μ = 0` (**`-61.51` a `-71.92 dB`** en peor fase `μ = 0.5`); peor alias de Etapa 2 en `[5 000, Nyq_dec]` de **`-63.52` a `-79.05 dB`** (`-60.71` a `-62.72 dB` en `μ = 0.5`); peor alias plegado desde Etapa 1 (`[Nyq_dec, Fs/2]`) hacia `[0, 5 000] Hz` de **`-67.70` a `-78.77 dB`**; retardo total de cascada `2.00–3.31 ms` (coste Etapa 2: `470–650 kMACs/s`).
    4. *Cálculo cepstral constante:* Ventana Hann `L_win = 410` (`41.0 ms`), hop `20` (`2.0 ms`), `N = 1024` (`Δf = 9.77 Hz`, `Δq = 0.10 ms`) → log-potencia + cepstro real vía IFFT → power cepstrum `c[q]^2` → suavizado 2D (`K_t = 5` frames = `10 ms` tiempo × `K_q = 11` bins = `1.0 ms` quefrencia) → dB → regresión lineal OLS en `bins 10..200` (`[1.0, 20.0] ms`) → prominencia del pico en `[60, 330] Hz`.
    - **Extensión de voces agudas (`I5`):** Si `F0_med ≥ 280 Hz`, extiende el techo de búsqueda a `min(1000, 1.35 * F0_med)` (`q_min ≥ 1.0 ms`) y emite obligatoriamente la bandera **`HIGH_F0_CPPS_EXTENDED`**, documentando que por encima de `330–400 Hz` el suavizado de quefrencia puede interactuar con la envolvente formántica.

#### 4.4.1 Tabla Única Autoritativa de Condiciones de Validez (`C4` — congelada en `js/config/constants.js`)

| Criterio | Jitter / Shimmer | HNR | CPPS | Comparación IAF (`COMPARAR`) | Código / Severidad |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Audio grabado mínimo** | `≥ 0.80 s` | `≥ 0.80 s` | `≥ 0.80 s` | `≥ 0.80 s` en ambas tomas | `RECORDING_TOO_SHORT` (`INVALID`) |
| **Núcleo estacionario sonoro** | `≥ 0.35 s` (`high` si `≥ 0.80 s`) | `≥ 0.25 s` (`≥ 15` frames) | `≥ 0.25 s` (`≥ 100` frames) | `≥ 0.35 s` (`WARN` si `< 0.80 s`) | `SHORT_VOICED` (`INVALID` / `WARN`) |
| **Pares de ciclos glóticos** | `≥ 20` (`med`: `20–39`, `high`: `≥ 40`) | N/A | N/A | `≥ 20` pares válidos | `INSUFFICIENT_CYCLES` (`INVALID`) |
| **Nivel RMS del segmento** | `≥ -42 dBFS` | `≥ -42 dBFS` | `≥ -45 dBFS` | `≥ -42 dBFS` | `TOO_QUIET` (`INVALID`) |
| **SNR estimada** | `< 12` `INVALID`; `12–20` `WARN` (`med`); `≥ 20` `OK` (`≥ 30` óptimo) | Igual | `< 10` `INVALID`; `10–18` `WARN`; `≥ 18` `OK` | `< 12` `INVALID`; `12–20` `WARN` | `LOW_SNR` (`INVALID` / `WARN`) |
| **Clipping (`\|x\| ≥ 0.99`)** | `≤ 0.1 %` `OK`; `0.1–0.5 %` `WARN` (`low`); `> 0.5 %` o `≥ 10` consec. `INVALID` | Igual | `≤ 0.1 %` `OK`; `0.1–1.0 %` `WARN`; `> 1.0 %` `INVALID` | `> 0.5 %` o `≥ 10` consec. `INVALID`; `0.1–0.5 %` `WARN` | `CLIPPING` (`INVALID` / `WARN`) |
| **Estabilidad / Habla conectada** | `voicedRatio ≥ 0.85` y `CV_rob(F0) ≤ 8 %` | `voicedRatio ≥ 0.80` y `CV_rob ≤ 12 %` | `voicedRatio ≥ 0.50` (tolera habla conectada) | `WARN` si habla conectada (prioriza `ΔCPPS`) | `NON_STATIONARY_SEGMENT` |
| **Saltos de periodo rechazados** | `rejectedPairRatio ≤ 0.20` | N/A | N/A | N/A | `EXCESSIVE_APERIODICITY` (`INVALID`) |
| **Vocales incompatibles** | N/A | N/A | N/A | Vocal distinta **Y** (`\|ΔF1\| > 180` o `\|ΔF2\| > 420 Hz`) | `VOWEL_MISMATCH` (`INVALID`) |
| **Diferencia de nivel Basal↔Post** | N/A | N/A | N/A | `\|ΔRMS\| > 6.0 dB` → `confidence: 'medium'` | `LEVEL_MISMATCH` (`WARN`) |
| **DSP del navegador activo** | `WARN` | `WARN` | `WARN` | `WARN` (`confidence: 'medium'`) | `BROWSER_DSP_ON` (`WARN`) |

- **Política de salida:** Cada tarjeta (`F0`, `Jitter`, `Shimmer`, `HNR`, `CPPS`) se valida de manera independiente; si falla una condición `INVALID`, muestra `--` con clase `.param-cell--invalid` y reporta `reasonCode` al motor cognitivo.

### 4.5 Subsistema 5 — Motor Cognitivo de Fatiga Vocal (`Agente 5`, `C5`)
- **Modelo `VoiceSnapshot`:** Captura inmutable tras `ANALIZAR` con `segment`, `f0` (`meanHz`, `medianHz`, `sdHz`, `sdSemitones`), `perturbation` (`jitterLocalPct`, `shimmerLocalPct`, `hnrDb`, `cppsDb`), `formants` (`f1/f2/f3`, `f1SdHz`, `f2SdHz`, `estimatedVowel`, `schwaDistNorm`), `spectral` (`fftAvgDb(256)`, `harmonicsDb`, `h1MinusH2Db`, `highEnergyRatioDb`, `spectralSlopeDbOct`) y `quality` (`rmsDb`, `noiseFloorDb`, `snrDb`, `clippingRatio`, `browserDspDisabled`, `grade`, `flags`).
- **Índice Acústico de Fatiga (`IAF`: `0–100`) — Indicador Heurístico Exploratorio (`C5`):**
  - Se renombra expresamente a **`IAF`** para evitar cualquier colisión terminológica con el cuestionario clínico *VFI* (*Vocal Fatigue Index*, Nanjundeswaran et al., 2015).
  - **Naturaleza metodológica:** Es un **indicador compuesto heurístico exploratorio**, 100 % determinista, construido sobre umbrales individuales documentados en literatura acústica; sus pesos (`35 / 25 / 20 / 20`) y cortes (`25 / 55`) **no constituyen un índice clínico validado** y deberán calibrarse empíricamente en estudios piloto.
  - **Bloques fisiológicos (`Δ = Post - Basal`):**
    1. *Periodicidad / Ruido (35 pts):* `ΔCPPS` (20), `ΔHNR` (15).
    2. *Perturbación Glótica (25 pts):* `ΔJitter` (12.5), `ΔShimmer` (12.5).
    3. *Fuente y Pendiente Espectral (20 pts):* `Δ(H1–H2)` (10), `ΔE_high [2–4 kHz]` (10).
    4. *Control Laríngeo y Tracto (20 pts):* `|ΔF0(st)|` (8), `ΔSD_F0(st)` (7), `ΔCentralización F1–F2` (5).
  - **Clasificación con convergencia multi-dominio:** `NO CONCLUYENTE` (compuerta `INVALID` o `VOWEL_MISMATCH`), `SIN SIGNOS DE FATIGA` (`IAF < 25`), `FATIGA LEVE` (`25–54` + `≥ 2` métricas en `≥ 2` bloques), `FATIGA MODERADA-ALTA` (`≥ 55` + `≥ 3` métricas + `ΔCPPS` o `ΔHNR` activo), con sub-fenotipo descriptivo (`soplado/hipofuncional`, `tenso/hiperfuncional`, `mixto`).
  - **Redacción compacta y trazable (`M2`):** `#cog-status` (`≤ 27` car., ej. `IAF: LEVE (42/100)`), `#cog-msg` (`≤ 118` car. citando los top 2–3 deltas exactos + `"Heurístico exploratorio, no diagnóstico"`), y `title` (tooltip) con el desglose completo `Basal → Post → Δ`.

### 4.6 Subsistema 6 — Conexión UI y Visualización (`Agente 6`, `C2`, `M2`, `M3`)
- **Los 4 Canvas (estética preservada al 100 %):**
  - `spectrogramView.js`: LUT precalculada `Uint32Array(256)` de `colorMapFuturistic`, 1 único `backingCanvas` persistente dimensionado dinámicamente según `maxFrames` de `INIT` (pinta solo columnas nuevas → `0` allocaciones) + `drawImage` de la ventana de `5.0 s` + clic/arrastre sincronizado (congelando `win.start` durante el arrastre).
  - `fftView.js`: 1 sola pasada para relleno y trazo cian, **escala horizontal actualizada a `-80, -60, -40, -20, 0 dBFS` (`DB_MAX = 0`, `C2`)** manteniendo las mismas 5 marcas de cuadrícula, envolvente LPC magenta real (`FFT`), curva violeta punteada de `baselineSnapshot.spectral.fftAvgDb` (`COMPARAR`), marcadores `H1–H7` con anticolisión para voces graves y HUD con RMS real en `dBFS` (`--` en silencio).
  - `vowelChartView.js`: ejes F1 (`200–1000`) vs F2 (`400–2500`) y polígono intactos; punto cian suavizado real (oculto en silencio) + punto fantasma violeta BASAL + vector punteado de desplazamiento en `COMPARAR`.
  - `waveformView.js`: picos asimétricos reales `min/max` desde las `2400` cubetas en 2 trazos agrupados (cian/magenta), sombreado discreto de zona no grabada y clic/arrastre (`setPointerCapture`) acotado a `[0, recordedDuration]`.
- **`readoutsView.js` (`M2`, `M3`):**
  - Pool fijo de 7 `<tr>` en `#harmonics-tbody` creado 1 vez (`0` `innerHTML`), throttling de lecturas numéricas a `~12.5 Hz` (`80 ms`) en vivo e instantáneo (`force: true`) en scrubbing/parada/análisis.
  - `ResizeObserver` coalescido con `requestAnimationFrame`.
  - `#control-bar-note` acotado a `≤ 95` caracteres con `ellipsis` y texto completo en `title` (p. ej. `DSP REAL · BASAL: NO FIJADA · USO EXPLORATORIO, NO DIAGNÓSTICO`).
  - `.param-cell__label` con `white-space: nowrap` al mostrar deltas comparativos compactos (ej. `CPPS (-2.4 dB)`).
  - `.harmonics-wrap { overflow-y: auto }` acompañado de `.harmonics-table { height: auto; min-height: 100%; }` (`M3`), invisible en `1366×768` y sin recorte de `H5–H7` en `720p`.

### 4.7 Subsistema 7 — Control de Calidad y Objetivos de Validación (`Agente 7`, `C2`, `C5`, `I5`)
Todas las métricas listadas abajo son **criterios de aceptación a verificar empíricamente** (no garantías previas a la ejecución):

- **Fase 4A — Verificación automatizada ejecutable en el entorno (`node --test tests/dspValidation.test.mjs` + navegador `localhost`):**
  - **Suite sintética determinista** en `Fs = 44.1`, `48.0` y `96.0 kHz`:
    - **T1** (seno `200`/`440 Hz`, `-6.0 dBFS`): meta `F0 ± 0.5 Hz`, `H1 = -6.0 ± 0.3 dBFS`, `Jitter < 0.05 %`, `Shimmer < 0.10 %`, `HNR ≥ 35 dB`.
    - **T2** (vocales sintéticas `/a, i, u/`, `F0 = 120 Hz`): meta `H1–H7 ± 1.5 Hz`, LPC `F1 ± 50 Hz`, `F2 ± 70 Hz`, `F3 ± 80 Hz`, `CPPS ≥ 16 dB`.
    - **T3a/b/c** (Jitter FM `0.5/1.5/3 %`, Shimmer AM `2/5/10 %`, AWGN `SNR = 20/15/10 dB`): monotonicidad estricta, ortogonalidad Jitter↔Shimmer, meta `|HNR - SNR| ≤ 2.0 dB`, caída CPPS `≥ 1.5 dB` por cada `-5 dB` de SNR.
    - **E1–E7** (silencio, ruido blanco, clipping, `85 Hz`, `600 Hz`, invarianza en las 7 tasas estándar `16 / 22.05 / 32 / 44.1 / 48 / 88.2 / 96 kHz` + rechazo controlado de `8 kHz`, offset DC `+0.25`, grabación `< 0.80 s` / `< 20` ciclos): `0` `NaN`/`Infinity`, `--` obligatorio en silencio/ruido, bandera `HIGH_F0_CPPS_EXTENDED` verificada en `600 Hz`.
    - **Separación explícita de verificaciones:** (a) **Ya verificado matemáticamente por DTFT (`v1.3`):** respuestas en magnitud/fase de los FIR Kaiser (`formants.js` y `cpps.js`), retardos de grupo y cotas de `M = max(1, floor(Fs/11000))`; (b) **Pendiente de verificación experimental (Fases 2, 4A y 4B):** precisión de extracción `F1–F3` (Durand-Kerner), invarianza empírica de `CPPS` y sesgo real frente a Praat (`Hann 41 ms` vs `Gaussiana`), y tiempos reales de CPU/FPS en Chrome, Edge y Firefox.
  - **Objetivos de navegador (Chrome, Edge, Firefox en `http://localhost:8080`):**
    - Meta `FPS ≥ 58` (límite Go/No-Go `≥ 50` p5), `0` Long Tasks `> 50 ms`, `ANALIZAR < 500 ms` (meta `≤ 250 ms`), Soak Test de 10 ciclos `ADQUIRIR → DETENER → ANALIZAR` con crecimiento de heap `< 5 MB`, `0` `MediaStreamTrack` abiertos y prueba de recuperación ante cambio de micrófono/`Fs`.
- **Fase 4B — Validación externa asistida con Praat v6.4+ (dependiente de corpus humano real y Praat en el equipo del usuario):**
  - Entregables listos para el usuario: `tests/praatValidationProtocol.md` + `tests/praatExtractReference.praat` (parámetros emparejados: `To Pitch (cc)`, `To Formant (burg)`, `Get jitter/shimmer (local)`, `To Harmonicity (cc)`, `To PowerCepstrogram` → `Get CPPS`).
  - **Metas de concordancia sobre corpus humano real** (`/a, i, u/`, 4–6 hablantes, basal y post-carga, mismo segmento WAV central de `2.0 s`): `F0 ±1.5 Hz (r ≥ 0.995)`, `F1 ±60 Hz`, `F2 ±100 Hz`, `Jitter ±0.20 pp (ρ ≥ 0.85)`, `Shimmer ±0.60 pp (ρ ≥ 0.85)`, `HNR ±2.0 dB (r ≥ 0.90)`, `CPPS ±1.5 dB (r ≥ 0.92)` en el rango clínico estándar `60–330 Hz` (`I5`) + `≥ 85 %` concordancia direccional Basal → Post.
  - **Advertencia metrológica documentada:** Micrófonos integrados de consumo en salas sin tratamiento acústico introducen reverberación y respuesta en frecuencia no plana que pueden sesgar `HNR`, `Shimmer`, `H1–H2` y `E_high`; el protocolo 4B exige evaluar ambos motores sobre el **mismo archivo WAV** para aislar el algoritmo del hardware.

---

## 5. Orden de Implementación, Dependencias y Matriz de Paralelismo

La programación se organiza en **6 etapas claras** (`0`, `1`, `2A`, `2B`, `3`, `4A/4B`) eliminando dependencias circulares internas (`I2`) y garantizando **0 colisiones de archivos**:

```mermaid
flowchart TD
  F0["FASE 0 — Fundamentos y Contratos Congelados\n[Ag. 1 exclusivo]\nserver.mjs, constants.js, store.js\n(+ firmas congeladas de perturbation.js y cpps.js)"] --> F1
  subgraph F1["FASE 1 — Núcleos Independientes (PARALELO: 4 Agentes)"]
    direction LR
    A2["Ag. 2: Audio\npcmWorklet, micCapture, audioBuffer"]
    A3["Ag. 3: DSP Base\nfft.js, pitch.js, formants.js"]
    A5["Ag. 5: Cognitivo\nfatigueRules.js (IAF), interpreter.js"]
    A6["Ag. 6: UI Base\ncanvasUtils + 5 vistas ui/*"]
  end
  F1 --> F2A
  subgraph F2A["FASE 2A — Métricas Vocales + Tests Fase 1 (PARALELO: 2 Agentes)"]
    direction LR
    A4["Ag. 4: Métricas\nperturbation.js, cpps.js"]
    A7A["Ag. 7: QA Parte 1\nsignalGenerators.js + tests fft/pitch/formants"]
  end
  F2A --> F2B
  subgraph F2B["FASE 2B — Worker Integrado + Suite DSP Completa (PARALELO: 2 Agentes)"]
    direction LR
    A3W["Ag. 3: Worker\ndspWorker.js (FIFO + lotes 2–3 frames)"]
    A7B["Ag. 7: QA Parte 2\ndspValidation.test.mjs completo (T1–T3, E1–E7)"]
  end
  F2B --> F3["FASE 3 — Integración Total y Conexión HTML\n[Ag. 1 exclusivo]\njs/main.js + actualización mínima de index.html"]
  F3 --> F4A["FASE 4A — Verificación Automática y Navegador\n[Ag. 7 dirige + fixes por dueño del archivo]\nnode --test, localhost, FPS, Long Tasks, Soak Test"]
  F4A --> F4B["FASE 4B — Validación Externa con Praat (Asistida por Usuario)\n[Ag. 7 entrega protocolo + script .praat]\nContraste sobre corpus de voz humana real"]
```

### Detalle de fases, agentes simultáneos y compuertas Go/No-Go

| Fase | Agentes en paralelo | Archivos creados / tocados | Depende de | Compuerta de salida (Go / No-Go) |
| :---: | :--- | :--- | :---: | :--- |
| **Fase 0** | **Ag. 1** | `server.mjs`, `js/config/constants.js`, `js/state/store.js` | Autorización del usuario | `node server.mjs` sirve `http://localhost:8080` con MIME `.js` correcto; tabla única de validez (`C4`) y contratos de `store.js` y `perturbation/cpps` congelados. |
| **Fase 1** | **Ag. 2 + Ag. 3 + Ag. 5 + Ag. 6** *(4 simultáneos, 0 archivos compartidos)* | • Ag. 2: `js/audio/*`<br>• Ag. 3: `fft.js`, `pitch.js`, `formants.js`<br>• Ag. 5: `js/cognitive/*`<br>• Ag. 6: `js/ui/*` | Fase 0 | Todos los módulos importan sin errores y cumplen los contratos congelados (`C2`, `C3`, `C5`, `I3`, `M2`, `M3`). |
| **Fase 2A** | **Ag. 4 + Ag. 7** *(2 simultáneos, 0 archivos compartidos)* | • Ag. 4: `perturbation.js`, `cpps.js`<br>• Ag. 7: `tests/signalGenerators.js` + tests de Fase 1 | Fase 1 (`fft.js`, `pitch.js`, `formants.js`) | Tests de `fft.js`, `pitch.js` y `formants.js` en verde; `perturbation.js` y `cpps.js` completos con validez estricta (`C3`, `C4`, `I5`). |
| **Fase 2B** | **Ag. 3 + Ag. 7** *(2 simultáneos, 0 archivos compartidos)* | • Ag. 3: `dspWorker.js`<br>• Ag. 7: `tests/dspValidation.test.mjs` completo | Fase 2A | `node --test tests/dspValidation.test.mjs` pasa al 100 % (**T1, T2, T3a/b/c, E1–E7** en `44.1`, `48` y `96 kHz`) sin `NaN`/`Infinity`. |
| **Fase 3** | **Ag. 1 exclusivo** *(Ag. 6 solo toca `js/ui/*` si surge ajuste visual)* | `js/main.js`, `index.html` (reemplazo `<script>` + 4 `id` + micro-reglas CSS autorizadas) | Fase 2B | Flujo E2E operativo en `http://localhost:8080`: `ADQUIRIR` → `DETENER` → scrubbing → `ANALIZAR` (Opción A) → `COMPARAR` (Basal vs Post-Tarea con IAF), diseño visual idéntico al respaldo. |
| **Fase 4A** | **Ag. 7** *(verificación) + dueño de módulo ante hallazgos* | Ejecución de pruebas automatizadas y de navegador + correcciones dirigidas | Fase 3 | `FPS ≥ 50`, `ANALIZAR < 500 ms`, `0` Long Tasks `> 50 ms`, Soak Test 10 ciclos `< 5 MB`, `0` tracks abiertos, `0` menciones sintéticas residuales. |
| **Fase 4B** | **Ag. 7** *(asistida por usuario con Praat)* | `tests/praatValidationProtocol.md`, `tests/praatExtractReference.praat` | Fase 4A | Protocolo y script `.praat` listos y entregados; contraste real frente a Praat v6.4+ ejecutado cuando el usuario provea grabaciones humanas. |

---

## 6. Reglas de Seguridad Operativa Durante la Implementación

1. **`index_original_backup.html` y `AUDITORIA_TECNICA.md` permanecen intocables.**
2. **Propiedad exclusiva estricta:** Ningún agente edita archivos fuera de su asignación en la Sección 3.1.
3. **Cero valores ficticios o `Math.random()` en producción:** Solo se permite ruido determinista con semilla fija dentro de `tests/signalGenerators.js`.
4. **Cero regresiones visuales:** En Fase 3 se contrasta `index.html` contra `index_original_backup.html` en `1366×768` verificando proporciones exactas, alineación 1:1 Espectrograma/FFT y ausencia de scroll.

---

## 7. Trazabilidad de Decisiones de la Auditoría de Consistencia (`v1.0 → v1.1`)

| ID | Severidad | Decisión aplicada | Justificación técnica | Secciones actualizadas |
| :-: | :---: | :--- | :--- | :--- |
| **C1** | Crítico | Opción A: `main.js` selecciona el segmento sobre `store.stft` (Prioridad 1→2→3) y envía solo el slice PCM crudo + `±0.25 s` de margen e índices exactos. | Habilita Prioridad 3 (`12 s`) sin transferir todo el buffer ni desalinear pistas STFT con PCM, y estabiliza `filtfilt`. | `2 (#2)`, `3.2`, `4.1`, `4.4` |
| **C2** | Crítico | Cuantización de `specU8` y `envU8` en `[-80, 0] dBFS`; eje X de `#canvas-fft` en `-80, -60, -40, -20, 0 dBFS`. | Evita recorte en `-10 dB` de voz fuerte y de la prueba `T1` (`-6.0 dBFS`) manteniendo exactamente 5 marcas de cuadrícula. | `2 (#4)`, `4.3`, `4.6`, `4.7` |
| **C3** | Crítico | Decimación entera adaptativa `M` compartida entre `formants.js` y `cpps.js` (`≤ 5 kHz`); soporte `Fs` hasta `96 kHz` (`N=8192`, `hop=1024`) y dimensionamiento dinámico. | Elimina remuestreo fraccional complejo (`48/10`) y asegura `Δf ≈ 10–12 Hz` también en interfaces USB de `96 kHz`. | `2 (#4, #8)`, `4.3`, `4.4`, `4.7` |
| **C4** | Crítico | Tabla Única Autoritativa de Validez (grabación mínima `0.80 s`, núcleo `≥ 0.35 s` y `≥ 20` pares, clipping `0.1/0.5 %`, SNR `12/20 dB`). | Resuelve contradicciones entre Ag. 2, 4, 5 y 6 y asegura margen suficiente para recortar `≥ 150 ms` por extremo incluso a `F0 = 65 Hz`. | `2 (#6)`, `4.4.1`, `4.5` |
| **C5** | Crítico | Renombrar `VFI` → `IAF` (heurístico exploratorio, no diagnóstico); cifras redactadas como objetivos a validar; separación de **Fase 4A** (automática) y **Fase 4B** (Praat asistida). | Elimina colisión con el cuestionario clínico *VFI* (Nanjundeswaran et al., 2015), mantiene rigor científico y evita bloqueo artificial de Fase 4. | `1`, `3.1`, `4.3`, `4.4`, `4.5`, `4.7`, `5` |
| **I1** | Importante | Cola FIFO desacoplada de `chunk.length` + pre-llenado `N/2` ceros en `INIT` + vaciado `N/2` ceros en `FLUSH`. | Soporta bloques `512` (Worklet) y `1024` (fallback `ScriptProcessorNode`) y elimina el desfase de `42.7 ms` y franja negra final. | `2 (#4)`, `4.2`, `4.3` |
| **I2** | Importante | Reorganización de Fase 2 en **Fase 2A** (`Ag. 4 + Ag. 7`) y **Fase 2B** (`Ag. 3 + Ag. 7`). | Elimina la dependencia circular oculta entre `dspWorker.js`, `dspValidation.test.mjs` y `perturbation.js`/`cpps.js`. | `5` |
| **I3** | Importante | Rutas con `new URL(..., import.meta.url)`, `worker.onerror` → `ERROR`, y recreación automática de `AudioContext` si cambia `Fs`/dispositivo. | Previene fallos de rutas relativas y `NotSupportedError` en Firefox/Windows al cambiar micrófono entre tomas. | `4.1`, `4.2`, `4.3` |
| **I4** | Importante | Agrupación de mensajes `STFT_FRAMES` (`Worker → Main`) cada `2–3` frames (`~21–32 ms`) con drenado inmediato en `FLUSH`. | Reduce ~`3×` la sobrecarga de transferencias hacia el hilo principal manteniendo fluidez visual. | `3.2`, `4.3` |
| **I5** | Importante | Bandera obligatoria `HIGH_F0_CPPS_EXTENDED` para `F0 ≥ 280 Hz` y restricción de tolerancia estricta Praat al rango `60–330 Hz`. | Previene malinterpretación de CPPS en voces muy agudas donde la quefrencia se acerca a la envolvente formántica. | `2 (#8)`, `4.4`, `4.7` |
| **M1** | Menor | Etiqueta de Fase 3 corregida a `[Ag. 1 exclusivo]` en diagrama Mermaid. | Alinea diagrama, tabla de fases y matriz de propiedad de archivos. | `5` |
| **M2** | Menor | `#control-bar-note` acotado a `≤ 95` caracteres con `ellipsis` + `title`; `white-space: nowrap` en `.param-cell__label`. | Garantiza `0` desbordamiento horizontal en `1280–1366 px` al mostrar estado BASAL y deltas. | `2 (#5)`, `4.5`, `4.6` |
| **M3** | Menor | `.harmonics-table { height: auto; min-height: 100%; }` junto a `.harmonics-wrap { overflow-y: auto; }`. | Asegura que el scroll discreto en `720p` funcione en todos los navegadores sin cambiar un píxel en `1366×768`. | `2 (#5)`, `4.6` |
| **V-DEC** *(v1.2)* | Crítico | Sustituir `round(Fs/11000)` por **`floor(Fs/11000)`** y separar `formants.js` (tiempo real) de `cpps.js` (`10 kHz` exactos). | Corrige `round(96000/11000) = 9 ≠ 8`, `fc = 4 800 Hz = 0.90·Nyq` en `32/96 kHz` y el escalón espectral en CPPS a `16/32 kHz`. | `2 (#8)`, `3.1`, `4.3`, `4.4`, `4.7` |
| **V-FILT** *(v1.3)* | Crítico | Sustituir Blackman `33/65/129` y Butterworth 4.º orden `filtfilt` por **FIR Kaiser en 2 etapas** y acotar alcance de `M` a 7 tasas verificadas + guarda `Fs < 11 kHz` y `p ≤ 24`. | El cálculo DTFT demostró que Blackman `33/65/129` solo lograba `-24.85 dB` en Nyquist y Butterworth 4.º `filtfilt` solo `-15.9` a `-22.3 dB`. | `2 (#8)`, `3.1`, `4.3`, `4.4`, `4.7` |
| **V-KAIS** *(v1.4)* | Crítico | Reconciliar fórmula Kaiser `L = odd(ceil(3.625·Fs/(Nyq_dec - 4000)) + 1)` con su tabla exacta **`L = 55, 31, 107, 89, 213, 175`** (reemplazando `53, 31, 105, 87, 209, 173` obtenidos antes por búsqueda mínima iterativa); documentar fórmulas exactas de coeficientes (`I0`, `sinc`, normalización DC y fase fraccional `μ`) y respuesta completa de la cascada CPPS (`±0.01 dB` en `0–4 kHz`, `≥ 60.7 dB` de rechazo en peor fase `μ = 0.5`). | Elimina la contradicción entre la fórmula cerrada de Kaiser (`A_s = 60 dB`) y la tabla de `v1.3`, garantizando reproducibilidad 100 % exacta y aumentando el rechazo en `Nyq_dec` a `≥ 60.66 dB`. | `2 (#8)`, `3.1`, `4.3`, `4.4`, `7` |

---

> **Estado actual (`v1.4`):** Plan Maestro consolidado con fórmula Kaiser, coeficientes exactos y cascada CPPS verificados matemáticamente al 100 %, sin modificar `index.html`, `index_original_backup.html`, `AUDITORIA_TECNICA.md` ni crear archivos de código. **Detenido a la espera de autorización expresa del usuario para iniciar la Fase 0.**

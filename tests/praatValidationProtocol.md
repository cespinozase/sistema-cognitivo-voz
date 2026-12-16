# Protocolo de Validación Externa frente a Praat v6.4+ y Control de Calidad de Navegador

- **Sistema:** `SISTEMA_COGNITIVO_VOZ`
- **Fase:** Fase 4B — Validación externa asistida con Praat v6.4+ y checklist de calidad en navegador
- **Documento base:** `PLAN_MAESTRO_IMPLEMENTACION.md` (`v1.4`, Secciones `4.4`, `4.4.1` y `4.7`)
- **Script complementario:** `tests/praatExtractReference.praat`
- **Responsable:** Agente 7 — Control de Calidad
- **Naturaleza del sistema:** Herramienta **orientativa / exploratoria** para estudio acústico de la voz y fatiga vocal (**no es un dispositivo médico ni diagnóstico clínico**).

---

## 1. Resumen de Verificación Automatizada Ya Completada (Fase 2B)

Antes de ejecutar la validación externa con corpus humano real en Praat v6.4+, el núcleo matemático y DSP del sistema ha superado **al 100 %** la suite determinista automatizada (`0` dependencias externas, `0` usos de `Math.random()`):

```powershell
node --test tests/dspValidation.test.mjs
```

- **Resultado verificado:** **`42/42` pruebas aprobadas** (`9/9` suites, `0` fallos, `0` saltadas, duración ~`9.05 s`).

| Suite | Módulo(s) cubiertos | Verificaciones clave confirmadas | Estado |
| :---: | :--- | :--- | :---: |
| **1** | `tests/signalGenerators.js` | Determinismo Mulberry32, calibración exacta de ruido blanco (`-12 dBFS`) y SNR (`15 dB`), ortogonalidad FM/AM en generadores de Jitter y Shimmer. | `3/3` ✔ |
| **2** | `js/dsp/fft.js` | Reconstrucción `fft → ifft` y Parseval (`N = 512..8192`), ventana Hann `CG = 0.5`, calibración `0.0 dBFS` y `-6.0 ± 0.3 dBFS`, cuantización `[-80, 0] dBFS`, `parabolicPeak`, `sinc`, `besselI0`, `designKaiserFIR`. | `4/4` ✔ |
| **3** | `js/dsp/pitch.js` | **T1** (`200/440 Hz @ 44.1/48/96 kHz`: `F0 ± 0.5 Hz`, `H1 = -6.0 ± 0.3 dBFS`), **T2** (`/a, i, u/` `120 Hz`: `H1–H7 ± 1.5 Hz`), **E1** silencio, **E2** ruido (`≥ 98 %` sordo), **E4** (`85 Hz`), **E5** (`600 Hz`, `H7 outOfBand`), supresión de saltos de octava. | `7/7` ✔ |
| **4** | `js/dsp/formants.js` | **FIR Kaiser Etapa 1** en las **7 tasas estándar** (`16 / 22.05 / 32 / 44.1 / 48 / 88.2 / 96 kHz` → `L = 0, 55, 31, 107, 89, 213, 175`, `≤ 0.02 dB @ 4 kHz`, `≥ 60 dB @ Nyq_dec`), guarda `8 kHz`, precisión LPC `/a, i, u/` (`F1 ± 50`, `F2 ± 70`, `F3 ± 80 Hz`) e invarianza `44.1 / 48 / 96 kHz`. | `4/4` ✔ |
| **5** | `js/audio/audioBuffer.js` | PCM crudo bit-a-bit intacto, remoción de offset DC `+0.25` en HPF auxiliar `55 Hz`, detección de clipping **pre-HPF** (`≥ 3` y `≥ 10` consecutivas), proyección exacta de `2400` cubetas `min/max/clip` y `reset()`. | `3/3` ✔ |
| **6** | `js/cognitive/*` | Determinismo 100 % del **IAF**, escenarios `SIN_SIGNOS` / `FATIGA_LEVE` / `FATIGA_MODERADA_ALTA` (fenotipos soplado y tenso), bloqueos `VOWEL_MISMATCH` y `CLIPPING`, límites de longitud UI (`≤ 27` / `≤ 118` car.) y ausencia total de la sigla clínica `VFI`. | `6/6` ✔ |
| **7** | `js/dsp/cpps.js` *(Filtros Kaiser)* | **Etapa 2** verificada por DTFT en **8 fases fraccionales `μ ∈ {0.0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9} ⊂ [0, 1)`** (`Fs_dec = 11.025 / 12.0 / 16.0 kHz`, `L2 = 47 / 49 / 65`): `\|∑w - 1\| < 1e-12`, `±0.05 dB @ 4 kHz`, `≤ -60 dB` en `[5 000, Nyq_dec]`. **Cascada completa (Etapa 1 + Etapa 2)** en las 7 tasas: rizado `±0.05 dB` en `[0, 4 kHz]`, `≤ -70 dB @ 5 kHz (μ=0)`, `≤ -60 dB (μ=0.5)`, alias plegado `≤ -65 dB`, y prueba temporal real con tonos fuera de banda (`5600 / 7000 / 8500 Hz @ 48 kHz` y `5600 Hz @ 16 kHz`) confirmando **supresión de aliasing `≥ 60 dB`** RMS respecto a `1000 Hz`. | `3/3` ✔ |
| **8** | `perturbation.js` & `cpps.js` | **T1** (`Jitter < 0.05 %`, `Shimmer < 0.10 %`, `HNR ≥ 35 dB`), **T2** (`/a/` `120/150 Hz`: `CPPS ≥ 15 dB`), **T3a** Jitter FM `0.5/1.5/3.0 %` (ortogonal), **T3b** Shimmer AM `2/5/10 %` (ortogonal), **T3c** AWGN (`SNR = ∞, 20, 15, 10 dB`: `\|HNR - SNR\| ≤ 2.0 dB`, caída monotónica CPPS). | `5/5` ✔ |
| **9** | Integración `E1–E7` y selector | **E1/E2** (`TOO_QUIET` / inválido, `0 NaN`), **E3** (`CLIPPING`), **E5** (`600 Hz` con bandera **`HIGH_F0_CPPS_EXTENDED`**), **E6** invarianza en las 7 tasas (`16–96 kHz`) + rechazo `UNSUPPORTED_LOW_SAMPLE_RATE` en `8 kHz`, **E7** remoción DC `+0.25` (`\|ΔShimmer\| < 0.1 pp`) + `< 0.80 s` (`RECORDING_TOO_SHORT`) + `< 20` ciclos (`INSUFFICIENT_CYCLES`), selector jerárquico Prioridades `1 → 2 → 3` y determinismo bit-a-bit. | `7/7` ✔ |

### Separación explícita del alcance de verificación
- **Ya verificado automáticamente (Fase 2B):** Exactitud matemática DTFT y temporal de los filtros FIR Kaiser (Etapa 1, Etapa 2 en 8 fases `μ` y cascada completa en 7 tasas), calibración sobre señales sintéticas deterministas (`T1–T3`, `E1–E7`), compuertas de validez (`Tabla 4.4.1`) y determinismo bit-a-bit.
- **Objeto de esta Fase 4B (requiere corpus humano real + Praat v6.4+):** Concordancia empírica frente a Praat sobre fonación humana real (donde influyen micro-variaciones glóticas naturales, radiación labial, sesgo real entre ventana Hann `41 ms` sin pre-énfasis vs. ventana Gaussiana con pre-énfasis `50 Hz` en CPPS, y concordancia direccional Basal → Post-Carga).

---

## 2. Advertencia Metrológica: Micrófonos de Consumo y Salas No Tratadas

> [!WARNING]
> **Aislamiento obligatorio entre algoritmo y hardware acústico.**
> Los micrófonos integrados de laptop, webcams y auriculares Bluetooth en salas domésticas o de oficina sin tratamiento acústico introducen perturbaciones físicas que **no son atribuibles al motor DSP**:
> - **Reverberación de sala (`RT60 > 0.3 s`):** suaviza valles temporales y suma energía difusa entre armónicos, sesgando **`HNR`** (a la baja), **`Shimmer`** (al alza o a la baja según fase de reflexiones) y **`CPPS`**.
> - **Respuesta en frecuencia no plana y efecto proximidad:** micrófonos MEMS de consumo presentan caídas pronunciadas bajo `120 Hz` o resonancias en `2–4 kHz`, alterando **`H1–H2`**, la pendiente espectral y **`E_high [2–4 kHz]`**.
> - **Ruido estacionario ambiental (`50/60 Hz`, ventiladores, HVAC) y DSP del sistema operativo:** degradan la SNR real; además, si Windows/macOS o el navegador mantienen activo AGC/NS/AEC, la app activa la advertencia `BROWSER_DSP_ON` y los valores de perturbación pierden trazabilidad.
> - **Perfiles Bluetooth manos libres (HFP a `8 kHz`):** están por debajo del mínimo soportado (`11 kHz`) y el sistema los rechaza con `UNSUPPORTED_LOW_SAMPLE_RATE`.

**Regla metrológica obligatoria de Fase 4B:**
1. Para validar la **concordancia algorítmica** frente a Praat v6.4+, ambos motores (`SISTEMA_COGNITIVO_VOZ` y `tests/praatExtractReference.praat`) **DEBEN evaluar exactamente el mismo archivo WAV** (mismo canal 1 / índice 0, misma frecuencia de muestreo nativa y mismo intervalo temporal central de `2.0 s`), inyectándolo en el navegador mediante `window.__VOICE_APP__.injectOfflineAudio(...)` (Sección 5).
2. Para capturar el corpus humano real, usar preferiblemente un micrófono cardioide o de diadema con interfaz USB (o grabadora PCM dedicada) en habitación silenciosa (`SNR ≥ 25–30 dB`), manteniendo distancia boca-micrófono constante (`15–20 cm`, eje fuera de `~30–45°` para evitar oclusivas/soplo directo) entre las tomas **BASAL** y **POST-CARGA** (`|ΔRMS| ≤ 6.0 dB` para evitar la advertencia `LEVEL_MISMATCH`).

---

## 3. Diseño del Corpus Humano Real y Protocolo de Grabación

### 3.1 Composición mínima del corpus
- **Participantes:** `4 a 6` hablantes adultos (`≥ 18` años), preferiblemente balanceados en tesitura:
  - `2–3` voces graves/medias masculinas (`F0` habitual `85–155 Hz`).
  - `2–3` voces medias/agudas femeninas (`F0` habitual `165–265 Hz`).
  - *(Opcional recomendado)* `1` toma adicional en voz aguda sostenida (`F0 ≥ 280 Hz`, ej. canto ligero o falsete estable `300–450 Hz`) para contrastar el comportamiento bajo la bandera **`HIGH_F0_CPPS_EXTENDED`**.
- **Estímulos vocálicos:** Vocales sostenidas **`/a/`**, **`/i/`** y **`/u/`** en tono e intensidad cómodos y estables, con duración mínima de **`3.5 a 4.5 s`** por emisión (garantizando un núcleo estacionario limpio de `2.0 s` tras descartar `≥ 0.75 s` de ataque y extinción).
- **Condiciones pareadas (Basal vs. Post-Carga):**
  - **BASAL (`basal`):** Tras reposo vocal relativo (`≥ 30 min` sin hablar intensamente ni cantar).
  - **POST-CARGA (`post`):** Inmediatamente después de una tarea de carga vocal controlada (p. ej. `20–30 min` de lectura continua en voz proyectada a `~70–75 dB SPL` a `30 cm` o sesión docente continua, manteniendo misma postura, micrófono, ganancia de entrada y distancia).
- **Tamaño total del corpus:** `4–6 hablantes × 3 vocales × 2 condiciones = 24 a 36` archivos `.wav`.

### 3.2 Formato y nomenclatura estandarizada de archivos WAV
- **Formato:** WAV PCM lineal sin compresión (`16-bit` o `24-bit` entero, o `32-bit float`), **mono** (o estéreo usando estrictamente el Canal 1), frecuencia de muestreo fija de **`44 100 Hz` o `48 000 Hz`** (sin compresión MP3/AAC/Opus, sin normalización dinámica ni filtros externos).
- **Nivel objetivo:** Picos entre `-12 dBFS` y `-3 dBFS` (`0` muestras con clipping `|x| ≥ 0.99`), RMS estacionario `≥ -30 dBFS`, `SNR ≥ 20 dB` (óptimo `≥ 30 dB`).
- **Convención de nombres** (todos en una misma carpeta, p. ej. `C:\SISTEMA_COGNIIVO_VOZ\corpus_wav\`):
  - `S01_a_basal.wav`, `S01_i_basal.wav`, `S01_u_basal.wav`
  - `S01_a_post.wav`,  `S01_i_post.wav`,  `S01_u_post.wav`
  - … hasta `S06_u_post.wav`.

---

## 4. Tabla de Parámetros Exactos Emparejados (Praat v6.4+ vs. `SISTEMA_COGNITIVO_VOZ`)

El script `tests/praatExtractReference.praat` implementa exactamente los comandos de la tabla siguiente para maximizar la equivalencia metodológica con `js/dsp/*` y `js/config/constants.js`:

| Métrica | Comando en **Praat v6.4+** (`praatExtractReference.praat`) | Parámetros exactos en Praat | Equivalente en **`SISTEMA_COGNITIVO_VOZ`** | Diferencias conocidas documentadas |
| :--- | :--- | :--- | :--- | :--- |
| **Preacondicionamiento** | `Extract one channel: 1` → `Filter (pass Hann band)` *(opcional ON)* | Canal `1`; pasa-altos fase cero `55 Hz`, `toFreq = 0`, `smoothing = 10 Hz` con margen `±0.25 s` antes de recortar | `inputs[0][0]` (`micCapture.js`) → Butterworth 2.º orden `filtfilt` (`fc = 55 Hz`, fase cero) con padding `±0.25 s` (`perturbation.js`) | Transición Hann en frecuencia (Praat) vs. biquad `filtfilt` 4.º orden efectivo (App); ambas fase cero y planas `> 80 Hz`. |
| **F0** (`mean`, `median`, `sd`) | `To Pitch (cc)` → `Get mean`, `Get quantile (0.50)`, `Get standard deviation` | `timeStep = 0.0` (auto), `pitchFloor = 65 Hz`, `maxCandidates = 15`, `veryAccurate = "yes"`, `silence = 0.03`, `voicing = 0.45`, `octaveCost = 0.01`, `octaveJump = 0.35`, `vuvCost = 0.14`, `pitchCeiling = 600 Hz` | YIN acelerado (`pitch.js`, rango `65–1100 Hz`, `d'(τ*) < 0.15`, histéresis de octava, mediana 3 frames) + refinamiento sub-muestra en `perturbation.js` | YIN vs. correlación cruzada de Boersma; en vocales sostenidas con `SNR ≥ 20 dB` la diferencia esperada es `< 1.0 Hz`. |
| **Formantes (`F1, F2, F3`)** | `To Formant (burg)` → `Get quantile (1/2/3, 0, 0, "Hertz", 0.50)` | `timeStep = 0.01 s`, `maxNumFormants = 5.0`, `maxFormant = 5000 Hz` (masc.) / `5500 Hz` (fem.), `windowLength = 0.025 s` (Gauss), `preEmphasisFrom = 50 Hz` | Pre-énfasis `α = 0.97` (equiv. `~50 Hz` @ `11–12 kHz`) → FIR Kaiser Etapa 1 (`Fs_dec ∈ {11.025, 12, 16} kHz`) → Hamming `38 ms` → LPC Levinson-Durbin (`p = round(Fs_dec/1000)+2`) → raíces Durand-Kerner (`BW < 500 Hz`, `formants.js`) | Burg (Gauss `25 ms` efectiva / `50 ms` física) vs. autocorrelación Levinson-Durbin (Hamming `38 ms`); ligera diferencia en F3 para voces muy agudas. |
| **Ciclos glóticos** | `To PointProcess (periodic, cc)` | `minimumPitch = 65 Hz`, `maximumPitch = 600 Hz` | Alineación de polaridad + ancla central + propagación bidireccional por correlación cruzada normalizada (`τ ∈ [0.75, 1.25]·T_exp`, `ρ ≥ 0.55`, refinamiento parabólico `Float64`, `perturbation.js`) | Misma familia temporal guiada por `F0` con umbral de validez `≥ 20` pares (`INSUFFICIENT_CYCLES`). |
| **Jitter local (%)** | `Get jitter (local)` × `100` | `from = 0`, `to = 0`, `shortestPeriod = 0.0001 s`, `longestPeriod = 0.02 s`, `maxPeriodFactor = 1.3` | `computeJitterAndShimmer()` (`perturbation.js`): media de `\|T_i - T_{i+1}\|` / periodo medio × `100`, `MAX_PERIOD_FACTOR = 1.30`, `rejectedPairRatio ≤ 0.20` | Definición matemática idéntica; micro-diferencias derivan únicamente de la ubicación sub-muestra de pulsos. |
| **Shimmer local (%)** | `Get shimmer (local)` × `100` *(sobre `Sound` + `PointProcess`)* | `from = 0`, `to = 0`, `shortestPeriod = 0.0001 s`, `longestPeriod = 0.02 s`, `maxPeriodFactor = 1.3`, `maxAmplitudeFactor = 1.6` | `computeJitterAndShimmer()` (`perturbation.js`): picos pico-a-pico refinados parabólicamente por ciclo, `MAX_AMPLITUDE_FACTOR = 1.60` | Definición matemática idéntica; sensible a diferencias de fase si no se usa exactamente el mismo recorte WAV. |
| **HNR (dB)** | `To Harmonicity (cc)` → `Get mean (0, 0)` | `timeStep = 0.01 s`, `minimumPitch = 65 Hz`, `silenceThreshold = 0.1`, `periodsPerWindow = 1.0` | `computeHNRBoersma()` (`perturbation.js`): autocorrelación normalizada de Boersma des-sesgada por ventana Hann (`4.5 / F0_min`), exclusión `r_max ≤ 0.35`, techo seguro `+40.0 dB` (`r_max = 0.9999`) | Praat `cc` (`1.0` periodo/ventana) vs. Boersma `ac` des-sesgada (`4.5/F0_min`); en vocales estables concuerdan dentro de `±2.0 dB` (`r ≥ 0.90`). |
| **CPPS (dB)** | `To PowerCepstrogram` → `Get CPPS` | **Cepstrograma:** `pitchFloor = 60 Hz`, `timeStep = 0.002 s`, `maxFreq = 5000 Hz`, `preEmphasis = 50 Hz`.<br>**Get CPPS:** `subtractTilt = "no"`, `timeAvg = 0.01 s`, `quefAvg = 0.001 s`, `pitchRange = [60, 330] Hz` *(o `[60, min(1000, 1.35·F0)]` si `F0 ≥ 280 Hz`)*, `tol = 0.05`, `interp = "Parabolic"`, `trendRange = [0.001, 0.02] s`, `trendType = "Straight"`, `fitMethod = "Least squares"` *(opcional `"Robust"`)* | `computeCPPS()` (`cpps.js`): remuestreo FIR Kaiser 2 etapas a `10 000 Hz` (`Nyq = 5 000 Hz`) → Hann `41.0 ms` (`410` muestras), hop `2.0 ms`, `FFT 1024` → suavizado 2D (`5 frames = 10 ms × 11 bins = 1.0 ms`) → dB → OLS `[1.0, 20.0] ms` → pico parabólico `[60, 330] Hz` (+ **`HIGH_F0_CPPS_EXTENDED`** si `F0 ≥ 280 Hz`) | Ventana Hann `41 ms` sin pre-énfasis (App) vs. Gaussiana con pre-énfasis `50 Hz` (Praat) puede introducir un pequeño sesgo constante (`~0.5–1.2 dB`), observable vía Bland-Altman y sin afectar la alta correlación (`r ≥ 0.92`) ni los deltas `ΔCPPS`. |

---

## 5. Procedimiento Paso a Paso de Ejecución Reproducible

### Paso 1 — Preparación del entorno local y verificación previa
1. Abrir terminal en `c:\SISTEMA_COGNIIVO_VOZ` y verificar que la suite DSP esté en verde:
   ```powershell
   node --test tests/dspValidation.test.mjs
   ```
   Confirmar `pass 42`, `fail 0`.
2. Iniciar el servidor local seguro:
   ```powershell
   node server.mjs
   ```
   Verificar que responda en `http://localhost:8080`.

### Paso 2 — Extracción de referencia en Praat v6.4+
1. Abrir **Praat v6.4+** (`Help → About Praat` para confirmar versión `≥ 6.4.00`).
2. Ir a `Praat → Open Praat script...` y seleccionar `c:\SISTEMA_COGNIIVO_VOZ\tests\praatExtractReference.praat`.
3. Pulsar `Run → Run` (`Ctrl+R`) y configurar el formulario:
   - `Input_mode`: **`Folder of WAV files`** (o `Selected Sound object` para archivos individuales).
   - `Input_folder`: carpeta del corpus (ej. `C:\SISTEMA_COGNIIVO_VOZ\corpus_wav`).
   - `Output_csv`: `C:\SISTEMA_COGNIIVO_VOZ\corpus_wav\praat_reference.csv`.
   - `Target_segment_duration_s`: **`2.0`** (extrae automáticamente el segmento central `[mid - 1.0, mid + 1.0] s`).
   - `Manual_start_time_s` / `Manual_end_time_s`: `-1.0` (automático), **o** los timestamps exactos `[startSec, endSec]` si se empareja manualmente un segmento específico.
   - `Pitch_floor_Hz`: `65.0` | `Pitch_ceiling_Hz`: `600.0`.
   - `Max_formant_Hz`: `5000.0` para subconjunto masculino / `5500.0` para subconjunto femenino (registrar el valor usado por hablante).
   - `Apply_55Hz_highpass_matching_app`: `1` (activado).
   - `Cpps_trend_fit_method`: `Least squares` (emparejado 1:1 con OLS de `cpps.js`; opcionalmente repetir con `Robust` para análisis de sensibilidad).
4. Verificar el archivo `praat_reference.csv` generado con las 12 columnas exactas:
   `filename,duration_s,f0_mean_hz,f0_median_hz,f0_sd_hz,f1_median_hz,f2_median_hz,f3_median_hz,jitter_local_pct,shimmer_local_pct,hnr_cc_db,cpps_db`.

### Paso 3 — Inyección del mismo segmento WAV en `SISTEMA_COGNITIVO_VOZ` (`window.__VOICE_APP__.injectOfflineAudio`)

> [!IMPORTANT]
> **Sincronización temporal exacta del segmento central de `2.0 s`:**
> - En `js/main.js`, `window.__VOICE_APP__.injectOfflineAudio(samplesFloat32, sampleRate, label)` inyecta el `Float32Array` crudo en `VoiceAudioBuffer` y `dspWorker.js`, sitúa el cursor en el punto medio (`recordedDuration * 0.5`) y deja la aplicación en `FROZEN` lista para pulsar `ANALIZAR`.
> - Al pulsar `ANALIZAR`, `selectAnalysisSegment` selecciona el núcleo alrededor del cursor (`TARGET_SEGMENT_SEC = 1.00 s`, con recorte de transitorios de bordes `≥ 150 ms`) y envía el slice crudo con `±0.25 s` de margen para `filtfilt`.
> - **Dos modos de comparación exacta (elegir A para emparejamiento 100 % bit-a-bit de ventana `2.0 s` o B para flujo completo E2E de la UI):**
>   - **Modo A (recomendado — mismo segmento central `2.0 s` en ambos motores):** Usar el snippet de consola de abajo para leer el WAV PCM nativo **sin remuestreo del SO** (leyendo el encabezado RIFF/WAV directamente en JavaScript), extraer el segmento central de `2.0 s` (con `±0.25 s` de margen si el WAV dura `≥ 2.5 s`, total `2.5 s`), inyectarlo vía `window.__VOICE_APP__.injectOfflineAudio(...)`, pulsar `ANALIZAR`, registrar `snap.segment.startSec` y `snap.segment.endSec` (que quedarán centrados en el mismo núcleo) y —si se desea igualdad al milisegundo sobre los `2.0 s` completos— ejecutar también la comprobación directa sobre los `2.0 s` exactos mediante `analyzePerturbationSegment` / `computeCPPS` o ajustar `Manual_start_time_s` / `Manual_end_time_s` en `praatExtractReference.praat` al intervalo exacto `snap.segment`.
>   - **Modo B (flujo E2E completo de la app):** Inyectar el archivo WAV completo (`≤ 12.0 s`), pulsar `ANALIZAR` y luego volver a correr `praatExtractReference.praat` con `Manual_start_time_s = snap.segment.startSec` y `Manual_end_time_s = snap.segment.endSec`.

#### Snippet reproducible de consola DevTools (Chrome / Edge / Firefox en `http://localhost:8080`)

Abrir `http://localhost:8080`, presionar `F12` → pestaña **Console** y pegar la siguiente utilidad (no modifica ningún archivo del proyecto y evita el remuestreo implícito de `AudioContext.decodeAudioData`):

```javascript
// Utilidad QA Fase 4B: parsea WAV PCM (16/24/32-bit, canal 0 nativo sin remuestreo),
// inyecta el segmento central (2.0 s + 0.25 s de margen por lado) en window.__VOICE_APP__,
// dispara ANALIZAR y exporta una tabla CSV con el mismo esquema que praatExtractReference.praat.
window.__QA_PRAAT_BENCH__ = async function runWavBatch({ targetCoreSec = 2.0, padSec = 0.25 } = {}) {
  function parseWavPcmChannel0(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const str = (o, n) => String.fromCharCode(...new Uint8Array(arrayBuffer, o, n));
    if (str(0, 4) !== 'RIFF' || str(8, 4) !== 'WAVE') throw new Error('Archivo no es WAV RIFF válido');
    let offset = 12, fmt = null, dataOff = -1, dataLen = 0;
    while (offset + 8 <= view.byteLength) {
      const id = str(offset, 4);
      const size = view.getUint32(offset + 4, true);
      if (id === 'fmt ') {
        fmt = {
          audioFormat: view.getUint16(offset + 8, true),
          numChannels: view.getUint16(offset + 10, true),
          sampleRate: view.getUint32(offset + 12, true),
          bitsPerSample: view.getUint16(offset + 22, true)
        };
      } else if (id === 'data') {
        dataOff = offset + 8;
        dataLen = size;
        break;
      }
      offset += 8 + size + (size & 1);
    }
    if (!fmt || dataOff < 0) throw new Error('Chunks fmt/data no encontrados');
    const bytesPerSample = fmt.bitsPerSample / 8;
    const frameStride = bytesPerSample * fmt.numChannels;
    const numFrames = Math.floor(dataLen / frameStride);
    const out = new Float32Array(numFrames);
    for (let i = 0; i < numFrames; i++) {
      const p = dataOff + i * frameStride; // Canal 0 (equiv. Canal 1 Praat)
      if (fmt.audioFormat === 3 && fmt.bitsPerSample === 32) {
        out[i] = view.getFloat32(p, true);
      } else if (fmt.audioFormat === 1 && fmt.bitsPerSample === 16) {
        out[i] = view.getInt16(p, true) / 32768;
      } else if (fmt.audioFormat === 1 && fmt.bitsPerSample === 24) {
        let v = view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getUint8(p + 2) << 16);
        if (v & 0x800000) v |= 0xff000000;
        out[i] = v / 8388608;
      } else {
        throw new Error(`Formato WAV no soportado: fmt=${fmt.audioFormat}, bits=${fmt.bitsPerSample}`);
      }
    }
    return { samples: out, sampleRate: fmt.sampleRate };
  }

  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.wav,audio/wav';
  input.multiple = true;
  const files = await new Promise((resolve) => {
    input.onchange = () => resolve(Array.from(input.files || []));
    input.click();
  });
  if (!files.length) return console.warn('Sin archivos seleccionados.');

  const rows = [
    'filename,duration_s,f0_mean_hz,f0_median_hz,f0_sd_hz,f1_median_hz,f2_median_hz,f3_median_hz,jitter_local_pct,shimmer_local_pct,hnr_cc_db,cpps_db,seg_start_s,seg_end_s,grade,flags'
  ];

  for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
    const ab = await file.arrayBuffer();
    const { samples, sampleRate } = parseWavPcmChannel0(ab);
    const totalSec = samples.length / sampleRate;
    const spanSec = Math.min(totalSec, targetCoreSec + 2 * padSec);
    const startIdx = Math.max(0, Math.floor(((totalSec - spanSec) / 2) * sampleRate));
    const endIdx = Math.min(samples.length, startIdx + Math.round(spanSec * sampleRate));
    const slice = samples.subarray(startIdx, endIdx);

    const prevSessionId = window.__VOICE_APP__.getState().capture.sessionId;
    window.__VOICE_APP__.injectOfflineAudio(slice, sampleRate, file.name);

    // Esperar a que el Worker complete FLUSH del STFT
    await new Promise((r) => setTimeout(r, 250));
    const prevReqId = window.__VOICE_APP__.getState().capture.activeRequestId;
    document.getElementById('btn-analyze').click();

    // Esperar transición ANALYZING -> FROZEN
    const t0 = performance.now();
    await new Promise((resolve, reject) => {
      const iv = setInterval(() => {
        const st = window.__VOICE_APP__.getState();
        if (
          st.capture.sessionId !== prevSessionId &&
          st.capture.activeRequestId > prevReqId &&
          st.system.status === 'FROZEN' &&
          st.session.currentSnapshot
        ) {
          clearInterval(iv);
          resolve();
        } else if (performance.now() - t0 > 5000) {
          clearInterval(iv);
          reject(new Error(`Timeout analizando ${file.name}`));
        }
      }, 25);
    });

    const snap = window.__VOICE_APP__.getState().session.currentSnapshot;
    const fmt = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : 'NA');
    rows.push([
      file.name,
      fmt(snap.segment?.durationSec, 4),
      fmt(snap.f0?.meanHz, 3),
      fmt(snap.f0?.medianHz, 3),
      fmt(snap.f0?.sdHz, 3),
      fmt(snap.formants?.f1, 2),
      fmt(snap.formants?.f2, 2),
      fmt(snap.formants?.f3, 2),
      fmt(snap.perturbation?.jitterLocalPct, 4),
      fmt(snap.perturbation?.shimmerLocalPct, 4),
      fmt(snap.perturbation?.hnrDb, 3),
      fmt(snap.perturbation?.cppsDb, 3),
      fmt((startIdx / sampleRate) + (snap.segment?.startSec ?? 0), 4),
      fmt((startIdx / sampleRate) + (snap.segment?.endSec ?? 0), 4),
      snap.quality?.grade ?? 'NA',
      (snap.quality?.flags || []).join('|')
    ].join(','));
  }

  const csv = rows.join('\n');
  console.log(csv);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'sistema_cognitivo_voz_results.csv';
  a.click();
  return csv;
};
// Ejecutar:
// await window.__QA_PRAAT_BENCH__({ targetCoreSec: 2.0, padSec: 0.25 });
```

### Paso 4 — Emparejamiento y cálculo de concordancia
1. Alinear fila a fila `praat_reference.csv` y `sistema_cognitivo_voz_results.csv` por `filename`.
2. Excluir del cálculo paramétrico únicamente pares marcados `INVALID` por una compuerta de calidad real (`CLIPPING`, `TOO_QUIET`, `LOW_SNR < 12 dB`), reportando explícitamente cuántos y cuáles se excluyeron.
3. Calcular para cada métrica:
   - **Error Absoluto Medio (MAE):** $\text{MAE} = \frac{1}{n}\sum_{i=1}^{n} |x_{\text{app},i} - x_{\text{praat},i}|$
   - **Sesgo medio y límites de concordancia (Bland-Altman):** $\bar{d} \pm 1.96\,s_d$ donde $d_i = x_{\text{app},i} - x_{\text{praat},i}$
   - **Correlación lineal de Pearson ($r$)** para `F0`, `HNR` y `CPPS`
   - **Correlación de rangos de Spearman ($\rho$)** para `Jitter` y `Shimmer` (distribuciones asimétricas positivas)
   - **Concordancia direccional Basal → Post:** porcentaje de pares `(hablante, vocal)` donde $\operatorname{sign}(\Delta_{\text{app}}) = \operatorname{sign}(\Delta_{\text{praat}})$ cuando $|\Delta_{\text{praat}}|$ supera la zona muerta instrumental (ver `IAF_CONFIG.RAMPS`).

---

## 6. Metas de Concordancia y Tolerancias de Aceptación (Fase 4B)

Los siguientes umbrales constituyen los **criterios de aceptación empírica** definidos en `PLAN_MAESTRO_IMPLEMENTACION.md` (Secciones `4.4` y `4.7`):

| Parámetro | Tolerancia absoluta (MAE / dif. media) | Correlación mínima | Alcance y condiciones específicas |
| :--- | :---: | :---: | :--- |
| **`F0` (mediana / media)** | **`± 1.5 Hz`** | **`r ≥ 0.995`** (Pearson) | Vocales sostenidas `/a, i, u/` con `SNR ≥ 20 dB`, sin saltos de octava. |
| **`F1` (mediana)** | **`± 60 Hz`** | — *(informativo)* | Emparejando `Max_formant_Hz` (`5000` masc. / `5500` fem.). |
| **`F2` (mediana)** | **`± 100 Hz`** | — *(informativo)* | Emparejando `Max_formant_Hz` (`5000` masc. / `5500` fem.). |
| **`F3` (mediana)** | *Referencia orientativa (`± 150 Hz`)* | — | Evaluar tendencia sin criterio bloqueante si `F0 > 250 Hz`. |
| **`Jitter local (%)`** | **`± 0.20 pp`** | **`ρ ≥ 0.85`** (Spearman) | Núcleo estacionario `≥ 0.35 s` (`≥ 20` pares válidos), `CV_rob(F0) ≤ 8 %`. |
| **`Shimmer local (%)`** | **`± 0.60 pp`** | **`ρ ≥ 0.85`** (Spearman) | Mismo segmento y HPF `55 Hz` para evitar sesgo por deriva DC. |
| **`HNR (dB)`** | **`± 2.0 dB`** | **`r ≥ 0.90`** (Pearson) | Comparando `computeHNRBoersma` vs. `To Harmonicity (cc)` en vocales sostenidas. |
| **`CPPS (dB)` — Rango estándar** | **`± 1.5 dB`** *(tras verificar sesgo de ventana)* | **`r ≥ 0.92`** (Pearson) | **Rango clínico estándar `60–330 Hz`**. Reportar sesgo sistemático por ventana `Hann 41 ms` vs. `Gaussiana` + pre-énfasis `50 Hz`. |
| **`CPPS (dB)` — Voces agudas** | *Reportar por separado* | *Reportar por separado* | Si `F0_med ≥ 280 Hz`, verificar emisión obligatoria de la bandera **`HIGH_F0_CPPS_EXTENDED`** (techo extendido `min(1000, 1.35·F0_med)`, `q_min ≥ 1.0 ms`). Documentar que por encima de `330–400 Hz` el suavizado de quefrencia (`1.0 ms`) puede interactuar con la envolvente formántica. |
| **Concordancia direccional `Basal → Post`** | **`≥ 85 %` de acuerdo en signo `Δ`** | — | Evaluado sobre `ΔCPPS`, `ΔHNR`, `ΔJitter`, `ΔShimmer` y `ΔF0` en todos los pares válidos `(hablante, vocal)`. |

### Plantilla de registro de resultados (completar tras ejecutar el corpus)

| Métrica | `N` pares válidos | MAE | Sesgo medio (`App − Praat`) | SD dif. | `r` / `ρ` | Meta | Resultado (`PASS`/`FAIL`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- | :---: |
| `F0 (Hz)` | | | | | | `±1.5 Hz`, `r ≥ 0.995` | |
| `F1 (Hz)` | | | | | | `±60 Hz` | |
| `F2 (Hz)` | | | | | | `±100 Hz` | |
| `Jitter (pp)` | | | | | | `±0.20 pp`, `ρ ≥ 0.85` | |
| `Shimmer (pp)` | | | | | | `±0.60 pp`, `ρ ≥ 0.85` | |
| `HNR (dB)` | | | | | | `±2.0 dB`, `r ≥ 0.90` | |
| `CPPS [60–330 Hz] (dB)` | | | | | | `±1.5 dB`, `r ≥ 0.92` | |
| `CPPS [HIGH_F0_CPPS_EXTENDED]` | | | | | | Bandera emitida + nota | |
| `Dirección Basal → Post (%)` | | — | — | — | — | `≥ 85 %` | |

---

## 7. Checklist de Pruebas de Navegador (`http://localhost:8080`)

Ejecutar en **Google Chrome**, **Microsoft Edge** y **Mozilla Firefox** (versiones estables actuales) con `node server.mjs` activo en `http://localhost:8080` y viewport objetivo **`1366×768`** (y verificación auxiliar en `1280×720`):

| # | Prueba funcional / rendimiento | Criterio Go / No-Go | Chrome | Edge | Firefox |
| :-: | :--- | :--- | :---: | :---: | :---: |
| **B1** | **Contexto seguro (`localhost` vs. `file://`)** | `http://localhost:8080` inicia en `IDLE` sin errores de consola; abrir `index.html` vía `file://` entra en `ERROR` (`INSECURE_CONTEXT`) mostrando instrucción `node server.mjs`. | `[ ]` | `[ ]` | `[ ]` |
| **B2** | **Fidelidad visual `1366×768` y cero residuos sintéticos** | Grid de 6 filas intacto, `0` scroll vertical/horizontal, 4 Canvas nítidos (`DPR`), eje FFT `-80..-20, 0 dBFS`, estado inicial `--` / `0.00 s`, `0` menciones a `"DATOS SINTÉTICOS"` o `"VFI"`. | `[ ]` | `[ ]` | `[ ]` |
| **B3** | **Captura real (`ADQUIRIR`) y bypass DSP** | Solicita micrófono con `AEC/NS/AGC = false`; si el SO los desactiva muestra bypass verificado; si los fuerza mantiene captura y activa `BROWSER_DSP_ON`. Reloj avanza a `1.00×` real (`0.00 → 12.00 s`). | `[ ]` | `[ ]` | `[ ]` |
| **B4** | **Fluidez en vivo (FPS y Long Tasks)** | Durante `12 s` de captura continua con voz real: **FPS medio `≥ 58`** (límite Go/No-Go **`≥ 50` p5**), **`0` Long Tasks `> 50 ms`** en Performance/DevTools, `0` errores de Worker. | `[ ]` | `[ ]` | `[ ]` |
| **B5** | **Parada limpia (`DETENER`) y LED de micrófono** | Al pulsar `DETENER` (o al completar `12.0 s`), el estado pasa a `FROZEN`, el Worker hace `FLUSH` sin banda negra final, y el indicador/LED de micrófono del navegador **se apaga** (`0` `MediaStreamTrack` en `'live'`). | `[ ]` | `[ ]` | `[ ]` |
| **B6** | **Scrubbing y sincronía visual** | Clic/arrastre en `#canvas-spectrogram` y `#canvas-waveform` mueve el cursor dentro de `[0, recordedDuration]`, actualiza FFT, armónicos `H1–H7` y carta vocálica instantáneamente sin desfase temporal. | `[ ]` | `[ ]` | `[ ]` |
| **B7** | **Botón `FFT` (envolvente LPC)** | Alterna la envolvente LPC magenta sobre el espectro FFT real sin provocar parpadeos ni bloqueos. | `[ ]` | `[ ]` | `[ ]` |
| **B8** | **Latencia de `ANALIZAR` y compuertas de validez** | Tiempo total `ANALIZAR` **`< 500 ms`** (meta **`≤ 250 ms`**). En silencio, ruido o `< 0.80 s` las tarjetas inválidas muestran `--` (`.param-cell--invalid`) y razón clara en el panel cognitivo. En voz estable `/a/` valida las 5 tarjetas. | `[ ]` | `[ ]` | `[ ]` |
| **B9** | **Flujo `COMPARAR` e `IAF` (gestos)** | Clic normal fija `BASAL` y activa overlay violeta + vector F1–F2; segunda toma calcula **IAF** con disclaimer `"Heurístico exploratorio, no diagnóstico."`; `Shift+Clic` o pulsación larga (`≥ 650 ms`) reemplaza `BASAL`; `Alt+Clic` borra `BASAL`; vocal distinta (`/a/` vs `/i/`) dispara `VOWEL_MISMATCH` (`NO CONCLUYENTE`). | `[ ]` | `[ ]` | `[ ]` |
| **B10** | **Cambio de micrófono/`Fs` y desconexión en caliente** | Cambiar micrófono predeterminado del SO (con distinta `Fs`) entre tomas recrea `AudioContext` y recarga `pcmWorklet.js` limpiamente; desconectar micrófono en vivo congela la toma sin colgar la UI (`DEVICE_LOST`). | `[ ]` | `[ ]` | `[ ]` |

---

## 8. Protocolo Soak Test de 10 Ciclos (Estabilidad de Memoria y Recursos)

Objetivo: descartar fugas de memoria (`Float32Array`, `ImageData`, `backingCanvas`, mensajes del Worker) y fugas de hardware (`MediaStreamTrack` / `AudioContext`) tras uso repetido.

### Procedimiento paso a paso
1. Abrir `http://localhost:8080` en **Chrome** (o **Edge**; opcionalmente abrir con `--enable-precise-memory-info` para lecturas exactas de `performance.memory`).
2. Abrir DevTools → **Console** y **Memory** (o Performance Monitor) y registrar la línea base antes del Ciclo 1:
   - Ejecutar recolección de basura manual (ícono papelera en pestaña **Memory**).
   - Anotar `heap_0 = performance.memory.usedJSHeapSize / 1048576` (en `MB`).
3. Ejecutar **10 ciclos completos consecutivos**:
   - En cada ciclo `k = 1..10`:
     1. Pulsar **`ADQUIRIR`** y sostener una vocal `/a/` durante `3.0–5.0 s` (o dejar completar `12.0 s` en los ciclos `5` y `10` para probar el buffer completo).
     2. Pulsar **`DETENER`**. Verificar inmediatamente que el ícono/LED de micrófono en la pestaña del navegador desaparezca.
     3. Pulsar **`ANALIZAR`** y medir el tiempo de respuesta (`ms`) y validez de las métricas.
     4. En los ciclos pares (`2, 4, 6, 8, 10`), alternar **`COMPARAR`** ON/OFF y realizar un arrastre (scrubbing) sobre el espectrograma y la forma de onda.
4. Al finalizar el Ciclo 10:
   - Ejecutar GC manual en la pestaña **Memory**.
   - Anotar `heap_10 = performance.memory.usedJSHeapSize / 1048576` (en `MB`).
   - Verificar `ΔHeap = heap_10 - heap_0`.

### Snippet auxiliar de monitoreo de FPS, Long Tasks y memoria durante el Soak Test

```javascript
// Pegar en Console antes de iniciar el Ciclo 1 del Soak Test:
(() => {
  const fpsSamples = [];
  let lastT = performance.now();
  let frames = 0;
  const longTasks = [];
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.duration > 50) longTasks.push({ start: Math.round(e.startTime), durationMs: Number(e.duration.toFixed(1)) });
        }
      }).observe({ entryTypes: ['longtask'] });
    } catch {}
  }
  function tick(now) {
    frames++;
    if (now - lastT >= 1000) {
      fpsSamples.push(frames);
      frames = 0;
      lastT = now;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  window.__SOAK_REPORT__ = () => {
    const sorted = [...fpsSamples].sort((a, b) => a - b);
    const p5 = sorted.length ? sorted[Math.floor(sorted.length * 0.05)] : null;
    const avg = sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : null;
    const heapMb = performance.memory ? Number((performance.memory.usedJSHeapSize / 1048576).toFixed(2)) : 'N/A (usar Chrome/Edge)';
    return { secondsObserved: fpsSamples.length, fpsAvg: avg?.toFixed(1), fpsP5: p5, longTasksOver50ms: longTasks.length, longTasks, heapMb };
  };
  console.log('Monitor Soak Test activo. Llame window.__SOAK_REPORT__() tras el Ciclo 1 y tras el Ciclo 10.');
})();
```

### Criterios Go / No-Go del Soak Test (10 ciclos)
- **Crecimiento neto de heap (`heap_10 - heap_0` tras GC):** **`< 5.0 MB`**.
- **Tracks de micrófono activos tras `DETENER`:** **`0`** (LED apagado en los 10/10 ciclos).
- **FPS sostenido durante adquisición:** meta **`≥ 58`**, mínimo aceptable **`≥ 50` (p5)**.
- **Long Tasks `> 50 ms` en hilo principal:** **`0`**.
- **Tiempo de `ANALIZAR`:** **`< 500 ms`** en todos los ciclos (meta **`≤ 250 ms`**), sin errores en consola ni reinicios del Worker.

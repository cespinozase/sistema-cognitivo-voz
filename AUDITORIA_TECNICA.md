# AUDITORÍA TÉCNICA — SISTEMA COGNITIVO DE ANÁLISIS ACÚSTICO DE LA VOZ

- **Archivo auditado:** `index.html` (`1,601` líneas, `56,540` bytes)
- **Respaldo detectado en el workspace:** `index_original_backup.html` (`56,540` bytes, idéntico en tamaño)
- **Fecha de auditoría:** 2026-12-06
- **Estado actual del sistema:** Prototipo visual autocontenido con **simulación acústica 100 % sintética** (sin captura de micrófono, sin Web Audio API y sin procesamiento digital de señales real).

---

## Resumen Ejecutivo: Qué funciona vs. Qué está simulado

| Componente | Estado | Lo que SÍ funciona realmente | Lo que está SIMULADO / Falso |
| :--- | :---: | :--- | :--- |
| **Layout y UI (`app-shell`)** | Funcional | Grid de 6 filas sin scroll (`100vw × 100vh`), estética de laboratorio, alineación vertical 1:1 entre Espectrograma y FFT. | Metadatos de cabecera (`Fs: 16.0 kHz · 16-bit`) son texto estático; no reflejan audio real. |
| **Motor de render Canvas 2D** | Funcional | Escalado HiDPI (`fitCanvas`), ejes, cuadrículas, cursor sincronizado, ventana activa de 5.0 s y redibujo por `ResizeObserver`. | Toda la señal dibujada proviene de funciones matemáticas preprogramadas, no de muestras PCM ni STFT real. |
| **Conversión Hz → Nota Musical** | Funcional | `hzToNote(freq)` implementa cálculo MIDI estándar (`A4 = 440 Hz`) con desviación en cents. | Recibe frecuencias sintéticas de `getSyntheticF0(t)` y `getSyntheticFormants(t)`. |
| **Espectrograma (H1–H7)** | Simulado | Renderizado de imagen offscreen + mapa de color (`colorMapFuturistic`) + cursor verde sincronizado. | Energía pixel a pixel calculada con 7 gaussianas analíticas + ruido determinista (`Math.sin`), sin STFT real. |
| **Espectro FFT Vertical** | Simulado | Traza principal, envolvente conmutable (`FFT`), superposición (`COMPARAR`), etiquetas `H1–H7` y caja HUD. | Curva generada por `getFFTMagnitudeDb()` y `getSpectralEnvelopeDb()`; sin Transformada de Fourier real. |
| **Carta Vocálica (F1 vs F2)** | Simulado | Plano cartesiano F1–F2, polígono de 7 vocales de referencia (`i, e, ε, a, ɔ, o, u`), retícula y lecturas `fR1/fR2`. | F1, F2 y F3 oscilan con senos/cosenos arbitrarios (`getSyntheticFormants(t)`), sin LPC ni análisis de formantes. |
| **Forma de onda (0–12 s)** | Simulado | Ventana morada sincronizada, cursor verde e interacción por clic para mover `state.cursorTime`. | Dibuja barras simétricas a partir de `getVoiceActivity(t)` modulada por `sin*cos`, no amplitudes PCM reales. |
| **Tabla de Armónicos y Stats** | Parcial | Actualiza posición temporal, pitch, nota y filas `H1–H7` al mover el cursor o avanzar el barrido. | `Pitch Medio` usa una fórmula ficticia (`428.4 + sin(t*0.4)*3.2`); `H1–H7` son múltiplos exactos `k * f0` sintéticos. |
| **Parámetros (F0, Jitter, Shimmer, HNR, CPPS)** | Simulado | Renderizado de 5 tarjetas y animación visual de pulso (`.param-cell--pulse`) al pulsar `ANALIZAR`. | Valores iniciales hardcodeados en HTML; `ANALIZAR` genera Jitter, Shimmer, HNR y CPPS con `Math.random()`. |
| **Panel Cognitivo** | Simulado | Muestra estado operativo y mensajes contextuales al pulsar botones. | Cadenas de texto preescritas por evento de botón; no existe motor de inferencia ni reglas acústicas. |
| **Adquisición (`ADQUIRIR`/`DETENER`)** | Simulado | Bucle `requestAnimationFrame` (`tick`), LED parpadeante y congelamiento del cursor. | No solicita micrófono; solo incrementa `state.cursorTime` a velocidad `0.85×` en bucle módulo `12.0 s`. |

---

## 1. Estructura HTML y Diseño Visual

Ubicación: líneas `1–6`, `556–731` y `1600–1601` de `index.html`.

### Estructura jerárquica actual
El documento utiliza un contenedor raíz `.app-shell` dividido en 6 franjas verticales fijas diseñadas para `1366×768` sin scroll:
1. **Barra superior (`.top-bar`, `32px`)** — líneas `559–570`:
   - Título del sistema, metadatos fijos (`Fs: 16.0 kHz · 16-bit · RANGO: 12.0 s · DATOS SINTÉTICOS`) e indicador de estado `#acq-indicator` / `#acq-indicator-text`.
2. **Zona principal superior (`.main-grid`, `1fr`)** — líneas `573–653`:
   - **Columna izquierda (`68%`, `.spectral-pair`)**: acopla `#canvas-spectrogram` (`62%`) y `#canvas-fft` (`38%`) compartiendo altura vertical exacta.
   - **Columna derecha (`1fr`, `.analytics-col`)**: dividida verticalmente en Carta Vocálica (`46%`, `#canvas-vowel` + pie `#read-fr1`, `#read-fr2`) y panel de Estadísticas y Armónicos (`1fr`, `#stat-time`, `#stat-pitch`, `#stat-mean-pitch` + tabla `#harmonics-tbody`).
3. **Señal temporal de rango largo (`.waveform-panel`, `104px`)** — líneas `656–666`:
   - `#canvas-waveform` representando `0.0 – 12.0 s`.
4. **Franja de parámetros acústicos (`.params-bar`, `48px`)** — líneas `669–692`:
   - 5 celdas iguales: `#cell-f0` (`#val-f0`), `#cell-jitter` (`#val-jitter`), `#cell-shimmer` (`#val-shimmer`), `#cell-hnr` (`#val-hnr`), `#cell-cpps` (`#val-cpps`).
5. **Panel cognitivo compacto (`.cognitive-panel`, `42px`)** — líneas `695–703`:
   - Etiqueta fija, mensaje principal `#cog-msg` y etiqueta de estado `#cog-status`.
6. **Barra de controles inferior (`.control-bar`, `36px`)** — líneas `706–730`:
   - 5 botones con íconos SVG inline: `#btn-acquire`, `#btn-stop`, `#btn-fft`, `#btn-analyze`, `#btn-compare`, más la nota `SIMULACIÓN VISUAL SINTÉTICA · SIN PROCESAMIENTO REAL`.

### Hallazgos y problemas en HTML
- **Inconsistencia inicial HTML vs. JS:** El HTML declara valores iniciales fijos (`4.25 s`, `440.0 Hz · A4`, `418.6 Hz`, `520 Hz (C5)`), mientras el JS arranca con `state.cursorTime = 4.35` (`F0 ≈ 493.88 Hz`). Al dispararse `window.load`, se sobrescriben tiempo, pitch, tabla y formantes, pero `Jitter (0.38%)`, `Shimmer (1.94%)`, `HNR (23.4 dB)` y `CPPS (15.6 dB)` permanecen con sus valores hardcodeados del HTML hasta que el usuario pulsa `ANALIZAR`.
- **Etiquetas de cabecera sin `id`:** `.top-bar__meta`, el subtítulo `100–4000 Hz · STFT sintético` y `.control-bar__note` no tienen `id`, lo que impide actualizarlos dinámicamente con la frecuencia de muestreo real del micrófono (ej. `44.1 kHz` o `48.0 kHz`) o con el estado real del procesamiento sin añadir selectores o atributos.
- **Accesibilidad limitada:** Los `<canvas>` carecen de `aria-label` o `role="img"`, las lecturas numéricas y `#cog-msg` carecen de `aria-live`, y no hay atajos de teclado.

---

## 2. Estilos CSS

Ubicación: bloque `<style>` inline, líneas `7–554` (~548 líneas).

### Aspectos positivos
- Paleta técnica coherente mediante variables CSS en `:root` (líneas `11–33`): fondos oscuros (`#060812`, `#0b0f1e`, `#04060d`) y acentos semánticos (`--cyan`, `--magenta`, `--violet`, `--green`).
- Geometría de paneles consistente con `min-height: 0` en contenedores flex/grid para prevenir desbordamientos en CSS Grid.
- Estados activos diferenciados por color para cada botón (`.sci-btn--active-green`, `--active-cyan`, `--active-magenta`, `--active-violet`).

### Hallazgos y problemas en CSS
1. **Regla CSS sin uso (código muerto):** `.panel--flash` (líneas `166–168`) está definida pero nunca se asigna desde HTML ni JavaScript.
2. **Rigidez ante resoluciones menores a `1366×768`:**
   - `html, body` imponen `overflow: hidden` (línea `44`).
   - `.harmonics-wrap` tiene `overflow: hidden` (línea `311`): en pantallas con altura reducida (por ejemplo `720p` con barra de marcadores o ventanas divididas), las filas `H5–H7` de la tabla de armónicos pueden recortarse sin scroll interno.
   - Sin `@media` queries para pantallas estrechas, `.top-bar` y `.control-bar` con `white-space: nowrap` pueden colisionar o recortarse.
3. **Selección de texto bloqueada:** `user-select: none` en `html, body` (línea `51`) impide copiar métricas acústicas o textos del panel cognitivo.
4. **Faltan estilos para estados de audio real:** No existen clases para estado `:disabled`, error de permisos de micrófono, alerta de saturación/clipping ni indicador de silencio/señal no sonora (unvoiced).

---

## 3. Funciones JavaScript

Ubicación: bloque `<script>` inline envuelto en IIFE `'use strict'`, líneas `733–1599` (~867 líneas).

### Inventario exacto de funciones existentes

| Función | Líneas | Tipo | Propósito real en el código |
| :--- | :---: | :---: | :--- |
| `fitCanvas(canvas)` | `801–811` | Real (UI) | Ajusta resolución interna del canvas al contenedor multiplicado por `Math.min(devicePixelRatio \|\| 1, 2)`. |
| `hzToNote(freq)` | `813–825` | Real (Cálculo) | Convierte frecuencia en Hz a nota musical MIDI (`label` como `A4` y `full` como `A4+12ct`). |
| `freqToY(freq, padT, plotH)` | `828–831` | Real (UI) | Mapea linealmente `[100, 4000] Hz` a coordenada Y compartida. |
| `yToFreq(y, padT, plotH)` | `833–836` | Real (UI) | Inversa lineal de `freqToY`. |
| `getVoiceActivity(t)` | `839–855` | **Simulada** | Envolvente fija con 3 tramos de voz (`0.35–2.65 s`, `3.10–8.65 s`, `9.20–11.45 s`). |
| `getSyntheticF0(t)` | `858–872` | **Simulada** | Escalera fija de notas (`370–523.25 Hz`) + vibrato `5.6 Hz` + deriva `0.35 Hz`. |
| `getSyntheticFormants(t)` | `875–884` | **Simulada** | Oscilaciones sinusoidales para `f1` (`260–920 Hz`), `f2` (`680–2320 Hz`) y `f3` (`~2780 Hz`). |
| `getSpectralEnvelopeDb(f, formants)` | `887–893` | **Simulada** | Suma de 3 campanas gaussianas en `f1, f2, f3` + pendiente espectral lineal fija. |
| `getFFTMagnitudeDb(f, t, isRef)` | `895–915` | **Simulada** | Máximo de 8 picos gaussianos armónicos (`k=1..8`) + ruido determinista `Math.sin`. Si `isRef=true`, desplaza tiempo `+1.35 s` y escala `f0 * 0.94`. |
| `getSpecWindow()` | `918–923` | Real (UI) | Calcula ventana deslizante de `5.0 s` centrada en `state.cursorTime`, acotada a `[0, 12.0]`. |
| `colorMapFuturistic(val)` | `929–954` | Real (UI) | Gradiente RGB de 4 tramos (`negro → azul → violeta → cian → magenta/blanco`). |
| `drawSpectrogram()` | `959–1083` | Mixta | Infraestructura Canvas real; matriz de píxeles 100 % sintética. |
| `drawVerticalFFT()` | `1088–1243` | Mixta | Infraestructura Canvas real; curva FFT, envolvente y referencia 100 % sintéticas. |
| `drawVowelChart()` | `1248–1361` | Mixta | Plano vocálico y referencias reales; punto dinámico `(f1, f2)` 100 % sintético. |
| `drawLongWaveform()` | `1366–1450` | Mixta | Ejes, ventana y cursor reales; amplitud dibujada 100 % sintética. |
| `updateAnalyticsReadouts()` | `1455–1481` | Mixta | Actualización DOM real; todos los números calculados son sintéticos. |
| `renderAll()` | `1486–1492` | Real (Orq.) | Invoca las 4 funciones `draw*` + `updateAnalyticsReadouts()`. |
| `tick(ts)` | `1494–1503` | **Simulada** | Bucle `rAF` que avanza `state.cursorTime` a `0.85×` tiempo real y reinicia en `12.0 s`. |
| `setAcquiring(active)` | `1508–1528` | Mixta | Gestiona estado visual de botones/LED/mensajes y arranca/detiene `tick()`. |

### Problemas técnicos detectados en el JavaScript
1. **Cuello de botella de CPU y memoria en `drawSpectrogram()` (líneas `974–1027`):**
   - La clave de caché incluye `win.start.toFixed(2)`. Mientras `cursorTime` recorre el rango `2.5 s – 9.5 s` durante `tick()`, `win.start` cambia casi en cada fotograma (`60 fps`).
   - Cada invalidación crea un nuevo elemento `<canvas>` en memoria (`document.createElement('canvas')`) y recalcula `280 × 180 = 50,400` píxeles en el hilo principal, con 7 armónicos + 3 formantes (`Math.exp`) por píxel (~500,000 llamadas exponenciales por frame).
2. **Cálculo redundante en `drawVerticalFFT()` (líneas `1149–1171`):**
   - `getFFTMagnitudeDb(freq, t, false)` se ejecuta **dos veces** por cada paso vertical (`steps`), primero para el relleno y luego para el trazo, en lugar de cachear los puntos en un arreglo por frame.
3. **Thrashing del DOM en `updateAnalyticsReadouts()` (línea `1479`):**
   - `harmTbody.innerHTML = rowsHtml` destruye y recrea las 7 filas (`<tr>`) y 28 celdas (`<td>`) hasta 60 veces por segundo durante la adquisición, generando presión innecesaria de layout y garbage collection.
4. **Velocidad temporal distorsionada (línea `1499`):**
   - `state.cursorTime = (state.cursorTime + dt * 0.85) % DURATION` avanza un 15 % más lento que el tiempo real.
5. **Acoplamiento total:** Estado, modelo sintético, lógica de renderizado y manipulación del DOM conviven dentro de un único IIFE monolítico de 867 líneas sin separación de capas ni interfaces de datos.

---

## 4. Gráficas y Visualizaciones

El sistema cuenta con **4 visualizaciones Canvas 2D** acopladas al mismo `state.cursorTime`:

1. **Espectrograma (`#canvas-spectrogram`, líneas `959–1083`)**:
   - **Alineación:** Comparte `padT = 8`, `padB = 22` y rango `[100, 4000] Hz` (escala lineal) con el espectro FFT vertical.
   - **Inconsistencias detectadas:**
     - Calcula energía en escala adimensional `[0, 1]` con 7 armónicos (`k = 1..7`), mientras que el FFT vertical usa dB `[-80, -10]` y 8 armónicos (`k = 1..8`).
     - No usa STFT real ni acumula frames históricos; sintetiza toda la ventana visible `5.0 s` de nuevo al desplazarse.
2. **Espectro FFT Vertical (`#canvas-fft`, líneas `1088–1243`)**:
   - Eje Y: Frecuencia `100–4000 Hz` (lineal). Eje X: Intensidad `-80` a `-10 dB`.
   - Capas: cuadrícula, referencia opcional en violeta punteado (`COMPARAR`), relleno + traza cian, envolvente magenta (`FFT`), puntos verdes + etiquetas `H1–H7`, recuadro HUD (`Pitch`, `Nota`, `Nivel`).
   - **Inconsistencia detectada:** El recuadro HUD calcula `Nivel` solo en `f0` (`H1`), no el nivel RMS global ni el pico máximo espectral.
3. **Carta Vocálica (`#canvas-vowel`, líneas `1248–1361`)**:
   - Plano cartesiano: Eje X = `F1` (`200–1000 Hz`, creciente a la derecha), Eje Y = `F2` (`400–2500 Hz`, creciente hacia arriba).
   - Polígono de 7 vocales cardinales de referencia (`i, e, ε, a, ɔ, o, u`) con punto cian + retícula magenta.
   - **Nota acústica:** En fonética clásica (IPA/Praat) los ejes suelen invertirse (`F1` hacia abajo, `F2` hacia la izquierda), aunque el plano cartesiano directo (`F1` derecha, `F2` arriba) es estándar en herramientas de pedagogía vocal como VoceVista. Debe preservarse tal cual para respetar la interfaz actual.
4. **Forma de Onda de Rango Largo (`#canvas-waveform`, líneas `1366–1450`)**:
   - Rango `0.0 – 12.0 s`, eje Y etiquetado `+1.0 / 0.0 / -1.0`.
   - Resalta la ventana activa de `5.0 s` en violeta y cambia el color de la onda dentro de esa ventana de cian a magenta.
   - **Limitación para voz real:** Dibuja una sola línea simétrica (`midY - amp` a `midY + amp`) por píxel. Para audio PCM real deberá dibujar picos reales `min/max` (y opcionalmente RMS) de las muestras comprendidas en cada columna de píxeles.

---

## 5. Botones e Interacciones

Ubicación: líneas `706–730` (HTML) y `1508–1597` (JS).

| Control / Elemento | Evento | Comportamiento actual | Brecha frente a voz real |
| :--- | :--- | :--- | :--- |
| `#btn-acquire` (`ADQUIRIR`) | `click` | Activa `state.isAcquiring = true`, LED verde parpadeante y bucle `tick()` sintético. | Debe solicitar/abrir micrófono (`getUserMedia` + `AudioContext` + `AudioWorklet`), reiniciar/llenar buffer PCM real y procesar frames en vivo. |
| `#btn-stop` (`DETENER`) | `click` | Detiene `rAF`, congela cursor y redibuja estado actual. | Debe pausar/detener la captura del micrófono manteniendo en memoria los últimos `12.0 s` reales para inspección interactiva. |
| `#btn-fft` (`FFT`) | `click` | Alterna `state.showEnvelope` (envolvente magenta ON/OFF) y redibuja `#canvas-fft`. | Funcional como conmutador visual; deberá mostrar/ocultar la envolvente espectral **LPC / cepstral real**. |
| `#btn-analyze` (`ANALIZAR`) | `click` | Rellena `Jitter`, `Shimmer`, `HNR`, `CPPS` con `Math.random()`, lee `F0` sintética y pulsa las 5 tarjetas. | Debe ejecutar análisis acústico real (en Web Worker) sobre el segmento sonoro activo/capturado y actualizar los 5 parámetros + interpretación cognitiva real. |
| `#btn-compare` (`COMPARAR`) | `click` | Alterna `state.compareMode` y superpone en `#canvas-fft` la curva de `t + 1.35 s` con `f0 * 0.94`. | Debe permitir comparar contra una **toma/instantánea espectral real guardada** (ej. espectro promedio o frame de referencia capturado previamente). |
| `#canvas-waveform` | `click` | Calcula `cursorTime` proporcional al clic horizontal y ejecuta `renderAll()`. | Funcional; conviene añadir soporte de arrastre (`pointerdown`/`pointermove`) y restringir al rango realmente grabado. |
| `#canvas-spectrogram` | **Sin listener** | Ninguna interacción. | **Discrepancia en código:** el comentario de línea `1506` anuncia *"CLIC EN ONDA/ESPECTROGRAMA"*, pero solo `cWave` tiene listener. Añadir clic en espectrograma permitirá inspección fina dentro de la ventana de `5.0 s`. |
| `ResizeObserver` | resize | Observa los 4 contenedores padre de canvas y llama `renderAll()`. | Funcional; conviene agrupar con `requestAnimationFrame` para evitar múltiples redibujos en el mismo frame. |

---

## 6. Parámetros Acústicos Implementados

| Parámetro | Unidad | Ubicación DOM | Implementación actual | Validez científica actual |
| :--- | :---: | :---: | :--- | :--- |
| **F0** | `Hz` | `#val-f0`, `#stat-pitch`, HUD FFT | `getSyntheticF0(t)` (pasos `370–523.25 Hz` + vibrato `5.6 Hz`). | **Nula** (generada por fórmula fija; además no detecta silencios ni segmentos sordos). |
| **Pitch Medio** | `Hz` | `#stat-mean-pitch` | `(428.4 + Math.sin(t * 0.4) * 3.2).toFixed(1)` (línea `1462`). | **Nula** (ni siquiera es la media real de `getSyntheticF0`). |
| **Armónicos H1–H7** | `Hz`, `Nota`, `dB` | `#harmonics-tbody` | `fk = k * f0` exacto; dB desde `getFFTMagnitudeDb(fk, t, false)`. | **Nula** (múltiplos exactos sin detección de picos reales en espectro FFT). |
| **Formantes fR1, fR2 (y F3)** | `Hz`, `Nota` | `#read-fr1`, `#read-fr2`, `#canvas-vowel` | `getSyntheticFormants(t)` con senos/cosenos acotados. | **Nula** (no hay análisis LPC ni estimación de resonancias del tracto vocal). |
| **Jitter** | `%` | `#val-jitter` | Inicial `0.38`; en `ANALIZAR`: `(0.26 + Math.random() * 0.28).toFixed(2)`. | **Nula** (número aleatorio en rango sano `[0.26, 0.54] %`). |
| **Shimmer** | `%` | `#val-shimmer` | Inicial `1.94`; en `ANALIZAR`: `(1.55 + Math.random() * 0.95).toFixed(2)`. | **Nula** (número aleatorio en rango sano `[1.55, 2.50] %`). |
| **HNR** | `dB` | `#val-hnr` | Inicial `23.4`; en `ANALIZAR`: `(20.8 + Math.random() * 4.2).toFixed(1)`. | **Nula** (número aleatorio en `[20.8, 25.0] dB`). |
| **CPPS** | `dB` | `#val-cpps` | Inicial `15.6`; en `ANALIZAR`: `(13.8 + Math.random() * 3.0).toFixed(1)`. | **Nula** (número aleatorio en `[13.8, 16.8] dB`). |

---

## 7. Datos Sintéticos y Valores Aleatorios

Todos los puntos donde se inyectan datos ficticios o aleatorios en `index.html`:

### A. Valores aleatorios (`Math.random()`)
- **Línea `1551`:** `jitter = (0.26 + Math.random() * 0.28).toFixed(2)`
- **Línea `1552`:** `shimmer = (1.55 + Math.random() * 0.95).toFixed(2)`
- **Línea `1553`:** `hnr = (20.8 + Math.random() * 4.2).toFixed(1)`
- **Línea `1554`:** `cpps = (13.8 + Math.random() * 3.0).toFixed(1)`
- *Efecto observable:* Pulsar `ANALIZAR` repetidamente en el mismo instante `t` sin mover el cursor devuelve métricas distintas cada vez.

### B. Datos deterministas sintéticos (fórmulas hardcodeadas)
- **Actividad vocal (`getVoiceActivity`, líneas `839–855`):** 3 segmentos fijos (`0.35–2.65 s`, `3.10–8.65 s`, `9.20–11.45 s`). Además, en `getFFTMagnitudeDb` (línea `897`) se fuerza `Math.max(0.15, getVoiceActivity(ts))`, por lo que nunca existe silencio acústico real en el espectro.
- **Trayectoria de F0 (`getSyntheticF0`, líneas `858–872`):** Frecuencias fijas entre `370.0 Hz` y `523.25 Hz` (registro agudo/soprano) con vibrato artificial de `±9.5 Hz` a `5.6 Hz`.
- **Formantes (`getSyntheticFormants`, líneas `875–884`):** Trayectoria periódica artificial en el plano vocálico.
- **Envolvente y FFT (`getSpectralEnvelopeDb` / `getFFTMagnitudeDb`, líneas `887–915`):** Suma de gaussianas + ruido pseudoaleatorio `Math.sin(f * 0.17 + ts * 19.3) * 1.4`.
- **Traza de comparación (`isRef = true`, líneas `896, 898`):** Desfase temporal de `+1.35 s` y `f0 * 0.94`.
- **Grano visual del espectrograma (línea `1012`):** `((Math.sin(x * 12.9 + y * 78.2) * 43758.5) % 1) * 0.06`.
- **Forma de onda (líneas `1405–1408`):** `act * (0.55 + 0.45 * |sin(21.3t)*cos(7.7t)|)`.
- **Pitch medio (línea `1462`):** `428.4 + Math.sin(t * 0.4) * 3.2`.
- **Valores estáticos iniciales en DOM:** Líneas `563`, `580`, `611–612`, `625`, `629`, `633`, `673`, `677`, `681`, `685`, `689`, `699`, `729`.

---

## 8. Dependencias Actuales y Requisitos de Entorno para Voz Real

### Dependencias actuales
- **Librerías externas:** Ninguna (`0` dependencias npm/CDN).
- **APIs web usadas:** DOM, Canvas 2D, `ResizeObserver`, `requestAnimationFrame`, `devicePixelRatio`.

### Dependencias y restricciones técnicas críticas para voz real
1. **Contexto Seguro obligatorio (`HTTPS` o `http://localhost`):**
   - `navigator.mediaDevices.getUserMedia()` y `AudioWorklet` **están bloqueados o restringidos al abrir `index.html` directamente vía `file://`**.
   - El proyecto requerirá ejecutarse desde un servidor local simple (p. ej. servidor estático local en `localhost`) o HTTPS.
2. **Desactivación obligatoria del procesamiento automático del navegador:**
   - Al solicitar el micrófono, se deben desactivar explícitamente:
     - `echoCancellation: false`
     - `noiseSuppression: false`
     - `autoGainControl: false`
   - Si quedan activos, el navegador altera la envolvente de amplitud, la relación señal/ruido y la estructura armónica, invalidando mediciones de **Shimmer**, **HNR**, **CPPS** y pendiente espectral.
3. **Frecuencia de muestreo nativa del hardware:**
   - La mayoría de tarjetas de audio operan a `44.1 kHz` o `48.0 kHz` (no a `16.0 kHz`). El motor DSP deberá consultar `audioContext.sampleRate` dinámicamente y adaptar tamaño de FFT, bins de frecuencia y submuestreo para LPC.

---

## 9. Funciones que Faltan para Capturar y Procesar Voz Humana Real

Para sustituir la simulación por análisis acústico real sin dependencias pesadas externas, se requieren los siguientes bloques funcionales:

### 1. Captura de Audio y Gestión de Buffers
- Solicitud de permisos de micrófono, manejo de errores (`NotAllowedError`, `NotFoundError`, contexto inseguro) y liberación limpia de tracks (`MediaStreamTrack.stop()`).
- Creación y reanudación de `AudioContext` bajo gesto de usuario (`ADQUIRIR`).
- **`AudioWorkletProcessor`** para recibir bloques PCM `Float32` de baja latencia sin depender del deprecado `ScriptProcessorNode`.
- **Buffer PCM de 12.0 s** (`Float32Array` de `12 * Fs` muestras, ≈ `2.3 MB` a `48 kHz`), con registro de tiempo grabado válido (`recordedDuration`), remoción de offset DC (filtro pasa-altos ~50 Hz), detección de saturación (`clipping`) y cálculo de picos `min/max` para la gráfica de forma de onda.

### 2. Motor STFT y Espectro FFT Real
- Ventanas de análisis (**Hann** para espectro/espectrograma estrecho que resuelva `H1–H7`, **Hamming** para LPC).
- **FFT / IFFT Radix-2** en `Float32Array`/`Float64Array` (por ejemplo `N = 2048` o `4096` según `Fs`, obteniendo resolución espectral `Δf ≈ 11.7–23.4 Hz`, indispensable para separar armónicos de voz masculina desde ~80 Hz).
- **Caché de espectrograma STFT real:** almacenar frames espectrales reales (ej. salto de `10–20 ms` → `600–1200` frames en `12 s`) en escala `dBFS` compartida con el FFT vertical, permitiendo render incremental en tiempo real y recorrido fluido en modo congelado sin recalcular todo el espectrograma.

### 3. Detección de Actividad Vocal (VAD), Sonoridad (Voiced/Unvoiced) y F0 Real
- **Detección de silencio / VAD** basada en energía RMS (dBFS) y umbral de periodicidad: en silencio o consonantes sordas (`s, f, t, k`), el sistema debe reportar `F0 = --`, ocultar marcadores armónicos falsos y evitar contaminar el cálculo de `Pitch Medio`, `Jitter`, `Shimmer`, `HNR` y `CPPS`.
- **Estimación de F0 (Pitch Tracking):** Algoritmo **YIN** o **autocorrelación normalizada (método Boersma/Praat)** con interpolación parabólica del pico de retardo en rango fisiológico humano (`65–1100 Hz`), reduciendo errores de octava.
- **Pitch Medio real:** Media (o mediana robusta) de `F0` únicamente sobre frames sonoros (voiced) dentro de la ventana activa o del segmento analizado.
- **Extracción real de armónicos H1–H7:** Búsqueda de pico local espectral alrededor de `k * F0` (con tolerancia estrecha e interpolación parabólica en frecuencia y magnitud dB) para poblar la tabla `H1–H7` y los marcadores del FFT vertical.

### 4. Estimación Real de Formantes (F1, F2, F3) y Envolvente Espectral
- Cadena clásica de análisis de tracto vocal sobre frames sonoros:
  1. Filtro de **pre-énfasis** (`y[n] = x[n] - 0.97 * x[n-1]`).
  2. **Submuestreo (decimación con filtro anti-aliasing)** hacia `10–12 kHz` (Nyquist `5–6 kHz`), evitando que los polos LPC se desperdicien en altas frecuencias sin formantes vocales.
  3. **Autocorrelación + Recursión de Levinson-Durbin** (orden LPC `p ≈ 12–14`).
  4. Evaluación de la respuesta en magnitud del filtro todo-polos `|H(e^{jω})|` en dB → alimenta la **curva envolvente magenta real** del FFT vertical.
  5. Extracción de **F1, F2, F3** mediante búsqueda de raíces del polinomio LPC (p. ej. Durand-Kerner) filtrando por ancho de banda (`BW < 450–500 Hz`) o detección de picos en la envolvente LPC + suavizado temporal (mediana/EMA) para estabilidad visual en la Carta Vocálica.

### 5. Cálculo Real de Parámetros Clínicos de Calidad Vocal (`ANALIZAR`)
Calculados sobre la porción sonora (voiced) válida alrededor del cursor o de la ventana activa (con aviso si no hay suficientes ciclos glóticos estables, p. ej. `< 20` ciclos):
- **Jitter local (%):** Detección de ciclos glóticos consecutivos `T_i` (mediante correlación cruzada de forma de onda guiada por `F0` o picos/cruces refinados) y variación relativa media ciclo a ciclo:
  $$\text{Jitter}_{\text{local}} = \frac{\frac{1}{N-1}\sum_{i=1}^{N-1} |T_i - T_{i+1}|}{\frac{1}{N}\sum_{i=1}^{N} T_i} \times 100\%$$
- **Shimmer local (%):** Amplitud pico a pico `A_i` de cada ciclo glótico y variación relativa media ciclo a ciclo:
  $$\text{Shimmer}_{\text{local}} = \frac{\frac{1}{N-1}\sum_{i=1}^{N-1} |A_i - A_{i+1}|}{\frac{1}{N}\sum_{i=1}^{N} A_i} \times 100\%$$
- **HNR (dB):** Relación armónico-ruido mediante autocorrelación normalizada máxima `r_max` en el retardo fundamental `T_0` (método de Boersma):
  $$\text{HNR} = 10 \log_{10}\left(\frac{r_{\max}}{1 - r_{\max}}\right)$$
- **CPPS (dB):** *Cepstral Peak Prominence Smoothed* (pipeline Hillenbrand / Fraile / Praat):
  1. Espectro de potencia logarítmico por frames cortos solapados.
  2. Cepstro real (`IFFT` del log-espectro).
  3. Suavizado bidimensional (promedio móvil en tiempo y en quefrencia).
  4. Regresión lineal sobre el rango de quefrencia correspondiente al pitch humano (p. ej. `60–330 Hz` o rango extendido según `F0`).
  5. Diferencia en dB entre el pico cepstral dominante y la recta de regresión en esa quefrencia.

### 6. Comparación Espectral Real y Motor Cognitivo Basado en Reglas
- **Instantánea de referencia (`COMPARAR`):** Guardar en memoria el espectro FFT (y opcionalmente formantes/métricas) de una toma real previa para superponerlo en violeta sobre la señal actual.
- **Motor Cognitivo real:** Evaluador determinista basado en umbrales acústicos documentados (p. ej. estabilidad de `F0`, rangos de referencia de `Jitter`, `Shimmer`, `HNR`, `CPPS`, proximidad a vocal cardinal en el plano `F1–F2`, y diagnósticos técnicos de calidad de captura como bajo nivel de entrada o clipping).

---

## 10. Propuesta de Arquitectura Modular (Para Fase de Implementación)

Se propone migrar de forma progresiva el monolito actual a una arquitectura **ES Modules nativa (`<script type="module">`) + `AudioWorklet` + `Web Worker`**, sin frameworks externos y **conservando intacto el diseño visual y los IDs de `index.html`**.

```text
SISTEMA_COGNIIVO_VOZ/
├── index.html                  # Estructura HTML y CSS preservados (cargará js/main.js como módulo)
├── AUDITORIA_TECNICA.md        # Este informe
└── js/
    ├── main.js                 # Punto de entrada: enlaza UI, captura de audio, worker DSP y render
    ├── config/
    │   └── constants.js        # Rangos (100–4000 Hz, 12 s, 5 s), FFT, vocales de referencia y umbrales
    ├── state/
    │   └── store.js            # Estado centralizado (modo, buffer PCM, STFT, cursor, métricas, referencia)
    ├── audio/
    │   ├── micCapture.js       # getUserMedia (DSP navegador OFF), AudioContext, manejo de permisos/errores
    │   ├── pcmWorklet.js       # AudioWorkletProcessor para captura PCM Float32 sin bloqueos
    │   └── audioBuffer.js      # Buffer de 12 s, remoción DC, RMS/clipping y pirámide min/max para onda
    ├── dsp/
    │   ├── fft.js              # FFT/IFFT Radix-2 en TypedArrays, ventanas Hann/Hamming, magnitud dBFS
    │   ├── pitch.js            # Estimador F0 (YIN / autocorrelación normalizada), VAD/VUV y picos H1–H7
    │   ├── formants.js         # Pre-énfasis, decimación, Levinson-Durbin LPC, envolvente y F1/F2/F3
    │   ├── perturbation.js     # Segmentación de ciclos glóticos, Jitter local (%), Shimmer local (%), HNR (dB)
    │   ├── cpps.js             # Cepstro real, suavizado 2D tiempo-quefrencia, regresión y CPPS (dB)
    │   └── dspWorker.js        # Web Worker para análisis pesado (ANALIZAR y bloques STFT) fuera del hilo UI
    ├── cognitive/
    │   └── interpreter.js      # Motor de interpretación acústica por reglas y validación de calidad de señal
    └── ui/
        ├── canvasUtils.js      # fitCanvas, freqToY/yToFreq, hzToNote y LUT precalculada de colorMapFuturistic
        ├── spectrogramView.js  # Renderizado incremental del espectrograma STFT real + clic en espectrograma
        ├── fftView.js          # FFT vertical real + envolvente LPC + comparación real + marcadores H1–H7
        ├── vowelChartView.js   # Carta vocálica F1 vs F2 con formantes reales suavizados
        ├── waveformView.js     # Onda temporal real (picos min/max) + clic/arrastre + ventana 5 s
        └── readoutsView.js     # Actualización optimizada del DOM (sin innerHTML por frame, con throttling)
```

### Flujo de datos propuesto

```mermaid
flowchart LR
  MIC["Micrófono (getUserMedia, DSP navegador OFF)"] --> AW["AudioWorklet (pcmWorklet.js)"]
  AW --> BUF["Buffer PCM 12 s (audioBuffer.js)"]
  BUF --> WORKER["Web Worker DSP (dspWorker.js)"]
  WORKER --> STFT["STFT / FFT real"]
  WORKER --> PITCH["YIN F0 + V/UV + H1–H7"]
  WORKER --> LPC["LPC Envolvente + F1/F2/F3"]
  WORKER --> METRICS["Jitter / Shimmer / HNR / CPPS"]
  STFT --> STORE["Estado Central (store.js)"]
  PITCH --> STORE
  LPC --> STORE
  METRICS --> STORE
  STORE --> COG["Motor Cognitivo (interpreter.js)"]
  STORE --> UI["Vistas Canvas + DOM (ui/*)"]
  COG --> UI
```

### Plan de implementación sugerido por fases (pendiente de autorización)
1. **Fase 1 — Infraestructura de audio real y forma de onda:** Modularizar utilidades base, implementar `micCapture.js` + `pcmWorklet.js` + `audioBuffer.js` y conectar `ADQUIRIR`/`DETENER` y `#canvas-waveform` a audio real de micrófono.
2. **Fase 2 — Motor espectral STFT/FFT real:** Implementar `fft.js`, cálculo STFT con caché en dBFS, render incremental de `#canvas-spectrogram` y traza real en `#canvas-fft` (incluyendo comparación contra instantánea real).
3. **Fase 3 — Extracción de F0, armónicos y formantes:** Implementar `pitch.js` (YIN + V/UV + H1–H7 + Pitch Medio real) y `formants.js` (LPC + envolvente magenta real + Carta Vocálica F1/F2).
4. **Fase 4 — Parámetros clínicos (`ANALIZAR`) y Motor Cognitivo:** Implementar `perturbation.js` (Jitter, Shimmer, HNR) y `cpps.js` dentro de `dspWorker.js`, más `interpreter.js` para interpretaciones acústicas reales.
5. **Fase 5 — Validación acústica y optimización:** Pruebas con tonos puros sintéticos de calibración (ej. `200 Hz`, `440 Hz`), vocales humanas sostenidas (`/a/, /i/, /u/`), silencio y verificación de rendimiento a 60 fps.

---

> **Nota de cumplimiento:** Durante esta auditoría no se ha modificado `index.html`, no se ha eliminado código, no se ha rediseñado la interfaz ni se han creado módulos de código fuente.

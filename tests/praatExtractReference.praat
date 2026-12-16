# ==============================================================================
# praatExtractReference.praat
# Extractor de referencia acústica para contraste con SISTEMA_COGNITIVO_VOZ
# Compatible con: Praat v6.4+ (sintaxis moderna Praat 6.x)
# Fase 4B — Agente 7 (Control de Calidad) — Plan Maestro v1.4
# ==============================================================================
# Uso:
#   1. Abrir Praat v6.4+ -> Praat -> Open Praat script... -> seleccionar este archivo.
#   2. Ejecutar (Run -> Run o Ctrl+R).
#   3. Elegir modo:
#        - "Folder of WAV files": procesa todos los archivos *.wav de una carpeta.
#        - "Selected Sound object": procesa el objeto Sound actualmente seleccionado.
#   4. Exporta un CSV limpio con columnas exactas:
#        filename,duration_s,f0_mean_hz,f0_median_hz,f0_sd_hz,
#        f1_median_hz,f2_median_hz,f3_median_hz,
#        jitter_local_pct,shimmer_local_pct,hnr_cc_db,cpps_db
#
# Notas de emparejamiento con SISTEMA_COGNITIVO_VOZ:
#   - Si el audio es estéreo, extrae el Canal 1 (equivalente a inputs[0][0]).
#   - Extrae el segmento central de 2.0 s (o el rango [Manual_start, Manual_end]).
#   - Opcionalmente aplica pasa-altos fase cero Hann a 55 Hz (empareja filtfilt 55 Hz).
#   - CPPS usa ventana de 10 ms x 1.0 ms, rango estándar [60, 330] Hz,
#     interpolación parabólica y regresión lineal OLS en [1.0, 20.0] ms;
#     si F0 mediana >= 280 Hz, extiende el techo a min(1000, 1.35 * F0_med)
#     replicando la bandera HIGH_F0_CPPS_EXTENDED de js/dsp/cpps.js.
# ==============================================================================

form Referencia Praat v6.4+ para SISTEMA_COGNITIVO_VOZ
    comment === Modo de entrada ===
    choice Input_mode: 1
        button Folder of WAV files
        button Selected Sound object
    sentence Input_folder C:\SISTEMA_COGNIIVO_VOZ\corpus_wav
    sentence Output_csv C:\SISTEMA_COGNIIVO_VOZ\corpus_wav\praat_reference.csv
    comment === Segmento de análisis (central 2.0 s por defecto; manual si >= 0) ===
    real Target_segment_duration_s 2.0
    real Manual_start_time_s -1.0
    real Manual_end_time_s -1.0
    comment === Parámetros acústicos emparejados ===
    positive Pitch_floor_Hz 65.0
    positive Pitch_ceiling_Hz 600.0
    positive Max_formant_Hz 5500.0
    comment (Sugerido: 5000 Hz voces masculinas adultas / 5500 Hz voces femeninas adultas)
    boolean Apply_55Hz_highpass_matching_app 1
    choice Cpps_trend_fit_method: 1
        button Least squares
        button Robust
endform

clearinfo
appendInfoLine: "======================================================================"
appendInfoLine: " praatExtractReference.praat — Praat v", praatVersion$
appendInfoLine: " Contraste de referencia para SISTEMA_COGNITIVO_VOZ (Fase 4B)"
appendInfoLine: "======================================================================"

if cpps_trend_fit_method = 1
    cppsFitMethod$ = "Least squares"
else
    cppsFitMethod$ = "Robust"
endif

# Encabezado CSV estricto
csvHeader$ = "filename,duration_s,f0_mean_hz,f0_median_hz,f0_sd_hz,f1_median_hz,f2_median_hz,f3_median_hz,jitter_local_pct,shimmer_local_pct,hnr_cc_db,cpps_db"
writeFileLine: output_csv$, csvHeader$

processedCount = 0

if input_mode = 1
    # ------------------------------------------------------------------
    # MODO 1: Carpeta completa de archivos *.wav
    # ------------------------------------------------------------------
    folderPath$ = input_folder$
    if right$ (folderPath$, 1) <> "/" and right$ (folderPath$, 1) <> "\"
        folderPath$ = folderPath$ + "/"
    endif

    listId = Create Strings as file list: "wavFileList", folderPath$ + "*.wav"
    nFiles = Get number of strings

    if nFiles = 0
        removeObject: listId
        exitScript: "No se encontraron archivos .wav en: " + folderPath$
    endif

    appendInfoLine: "Carpeta: ", folderPath$, " (", nFiles, " archivo(s) .wav)"
    appendInfoLine: "Salida CSV: ", output_csv$
    appendInfoLine: "HPF 55 Hz: ", apply_55Hz_highpass_matching_app, " | Max Formant: ", fixed$ (max_formant_Hz, 0), " Hz | CPPS Fit: ", cppsFitMethod$
    appendInfoLine: "----------------------------------------------------------------------"

    for iFile from 1 to nFiles
        selectObject: listId
        fileName$ = Get string: iFile
        fullPath$ = folderPath$ + fileName$
        rawSoundId = Read from file: fullPath$

        @processSoundObject: rawSoundId, fileName$

        removeObject: rawSoundId
        processedCount += 1
    endfor

    removeObject: listId
else
    # ------------------------------------------------------------------
    # MODO 2: Objeto Sound seleccionado actualmente en la lista Objects
    # ------------------------------------------------------------------
    nSel = numberOfSelected ("Sound")
    if nSel < 1
        exitScript: "Seleccione al menos un objeto Sound en la lista Objects antes de ejecutar en modo 'Selected Sound object'."
    endif

    for iSel from 1 to nSel
        selIds [iSel] = selected ("Sound", iSel)
    endfor

    appendInfoLine: "Modo: ", nSel, " objeto(s) Sound seleccionado(s)"
    appendInfoLine: "Salida CSV: ", output_csv$
    appendInfoLine: "HPF 55 Hz: ", apply_55Hz_highpass_matching_app, " | Max Formant: ", fixed$ (max_formant_Hz, 0), " Hz | CPPS Fit: ", cppsFitMethod$
    appendInfoLine: "----------------------------------------------------------------------"

    for iSel from 1 to nSel
        curSoundId = selIds [iSel]
        selectObject: curSoundId
        soundName$ = selected$ ("Sound")
        @processSoundObject: curSoundId, soundName$ + ".wav"
        processedCount += 1
    endfor

    # Restaurar selección original del usuario
    selectObject: selIds [1]
    for iSel from 2 to nSel
        plusObject: selIds [iSel]
    endfor
endif

appendInfoLine: "----------------------------------------------------------------------"
appendInfoLine: "Completado: ", processedCount, " archivo(s) exportado(s) en ", output_csv$

# ==============================================================================
# Procedimiento principal de extracción por objeto Sound
# ==============================================================================
procedure processSoundObject: .srcId, .label$
    selectObject: .srcId
    .fs = Get sampling frequency
    .nCh = Get number of channels

    # 1. Canal 1 (equivalente a inputs[0][0] en Web Audio API)
    if .nCh > 1
        .monoId = Extract one channel: 1
    else
        .monoId = Copy: "tmp_mono"
    endif

    # 2. Selección del segmento central estable de 2.0 s (o rango manual)
    selectObject: .monoId
    .tMin = Get start time
    .tMax = Get end time
    .totalDur = Get total duration

    if manual_start_time_s >= 0 and manual_end_time_s > manual_start_time_s
        .segStart = max (.tMin, manual_start_time_s)
        .segEnd = min (.tMax, manual_end_time_s)
    elsif target_segment_duration_s > 0 and .totalDur > target_segment_duration_s
        .segMid = .tMin + .totalDur / 2.0
        .segStart = .segMid - target_segment_duration_s / 2.0
        .segEnd = .segMid + target_segment_duration_s / 2.0
    else
        .segStart = .tMin
        .segEnd = .tMax
    endif

    .segDur = .segEnd - .segStart

    # Extraer con margen auxiliar de 0.25 s cuando existe para evitar artefactos de borde en HPF
    if apply_55Hz_highpass_matching_app = 1
        .padStart = max (.tMin, .segStart - 0.25)
        .padEnd = min (.tMax, .segEnd + 0.25)
        selectObject: .monoId
        .paddedId = Extract part: .padStart, .padEnd, "rectangular", 1.0, "yes"
        .filtId = Filter (pass Hann band): 55.0, 0.0, 10.0
        selectObject: .filtId
        .fMin = Get start time
        .fMax = Get end time
        .cStart = max (.fMin, .segStart)
        .cEnd = min (.fMax, .segEnd)
        .workId = Extract part: .cStart, .cEnd, "rectangular", 1.0, "no"
        removeObject: .paddedId, .filtId
    else
        selectObject: .monoId
        .workId = Extract part: .segStart, .segEnd, "rectangular", 1.0, "no"
    endif

    # 3. F0 mediante correlación cruzada: To Pitch (cc)
    selectObject: .workId
    .pitchId = To Pitch (cc): 0.0, pitch_floor_Hz, 15, "yes", 0.03, 0.45, 0.01, 0.35, 0.14, pitch_ceiling_Hz
    .f0Mean = Get mean: 0.0, 0.0, "Hertz"
    .f0Median = Get quantile: 0.0, 0.0, 0.50, "Hertz"
    .f0Sd = Get standard deviation: 0.0, 0.0, "Hertz"

    # 4. Formantes F1, F2, F3 (mediana) mediante LPC Burg: To Formant (burg)
    selectObject: .workId
    .formantId = To Formant (burg): 0.01, 5.0, max_formant_Hz, 0.025, 50.0
    .f1Med = Get quantile: 1, 0.0, 0.0, "Hertz", 0.50
    .f2Med = Get quantile: 2, 0.0, 0.0, "Hertz", 0.50
    .f3Med = Get quantile: 3, 0.0, 0.0, "Hertz", 0.50

    # 5. Ciclos glóticos, Jitter local (%) y Shimmer local (%)
    selectObject: .workId
    .ppId = To PointProcess (periodic, cc): pitch_floor_Hz, pitch_ceiling_Hz

    selectObject: .ppId
    .jitterFrac = Get jitter (local): 0.0, 0.0, 0.0001, 0.02, 1.3
    if .jitterFrac <> undefined
        .jitterPct = .jitterFrac * 100.0
    else
        .jitterPct = undefined
    endif

    selectObject: .workId, .ppId
    .shimmerFrac = Get shimmer (local): 0.0, 0.0, 0.0001, 0.02, 1.3, 1.6
    if .shimmerFrac <> undefined
        .shimmerPct = .shimmerFrac * 100.0
    else
        .shimmerPct = undefined
    endif

    # 6. HNR (dB) mediante correlación cruzada: To Harmonicity (cc)
    selectObject: .workId
    .harmId = To Harmonicity (cc): 0.01, pitch_floor_Hz, 0.1, 1.0
    .hnrDb = Get mean: 0.0, 0.0

    # 7. CPPS (dB): To PowerCepstrogram -> Get CPPS
    #    Rango clínico estándar [60, 330] Hz; extensión controlada si F0 >= 280 Hz
    #    (emparejado con bandera HIGH_F0_CPPS_EXTENDED en js/dsp/cpps.js)
    .cppsCeilingHz = 330.0
    .cppsFlag$ = "STD[60-330]"
    if .f0Median <> undefined and .f0Median >= 280.0
        .cppsCeilingHz = min (1000.0, 1.35 * .f0Median)
        .cppsFlag$ = "HIGH_F0_CPPS_EXTENDED[60-" + fixed$ (.cppsCeilingHz, 0) + "]"
    endif

    selectObject: .workId
    .cepsId = To PowerCepstrogram: 60.0, 0.002, 5000.0, 50.0
    .cppsDb = Get CPPS: "no", 0.01, 0.001, 60.0, .cppsCeilingHz, 0.05, "Parabolic", 0.001, 0.02, "Straight", cppsFitMethod$

    # 8. Formateo seguro para CSV (NA en valores undefined)
    @formatCsvNum: .segDur, 4
    .sDur$ = formatCsvNum.out$
    @formatCsvNum: .f0Mean, 3
    .sF0Mean$ = formatCsvNum.out$
    @formatCsvNum: .f0Median, 3
    .sF0Med$ = formatCsvNum.out$
    @formatCsvNum: .f0Sd, 3
    .sF0Sd$ = formatCsvNum.out$
    @formatCsvNum: .f1Med, 2
    .sF1$ = formatCsvNum.out$
    @formatCsvNum: .f2Med, 2
    .sF2$ = formatCsvNum.out$
    @formatCsvNum: .f3Med, 2
    .sF3$ = formatCsvNum.out$
    @formatCsvNum: .jitterPct, 4
    .sJit$ = formatCsvNum.out$
    @formatCsvNum: .shimmerPct, 4
    .sShim$ = formatCsvNum.out$
    @formatCsvNum: .hnrDb, 3
    .sHnr$ = formatCsvNum.out$
    @formatCsvNum: .cppsDb, 3
    .sCpps$ = formatCsvNum.out$

    # Escapar comillas dobles si el nombre de archivo las contuviera
    .safeName$ = replace$ (.label$, """", """""", 0)
    if index (.safeName$, ",") > 0 or index (.safeName$, """") > 0
        .csvName$ = """" + .safeName$ + """"
    else
        .csvName$ = .safeName$
    endif

    .row$ = .csvName$ + "," + .sDur$ + "," + .sF0Mean$ + "," + .sF0Med$ + "," + .sF0Sd$ + "," + .sF1$ + "," + .sF2$ + "," + .sF3$ + "," + .sJit$ + "," + .sShim$ + "," + .sHnr$ + "," + .sCpps$
    appendFileLine: output_csv$, .row$

    appendInfoLine: .label$, " | Fs=", fixed$ (.fs, 0), " Hz | seg=[", fixed$ (.segStart, 3), ", ", fixed$ (.segEnd, 3), "] s (", .sDur$, " s) | F0_med=", .sF0Med$, " Hz | F1/F2=", .sF1$, "/", .sF2$, " Hz | Jit=", .sJit$, "% | Shim=", .sShim$, "% | HNR=", .sHnr$, " dB | CPPS=", .sCpps$, " dB [", .cppsFlag$, "]"

    # 9. Liberar todos los objetos temporales de este archivo
    removeObject: .monoId, .workId, .pitchId, .formantId, .ppId, .harmId, .cepsId
endproc

procedure formatCsvNum: .val, .dec
    if .val = undefined
        .out$ = "NA"
    else
        .out$ = fixed$ (.val, .dec)
    endif
endproc

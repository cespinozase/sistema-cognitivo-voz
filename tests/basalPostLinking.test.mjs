/**
 * Suite de pruebas automatizadas — Vinculación Automática BASAL/POST y Validación Científica.
 * - Suite 1: Parser y reglas deterministas de par (UA-Speech, TORGO, explícito, anti-autocomparación, sin par).
 * - Suite 2: Verificación sobre el catálogo real en disco (`data base/`), múltiples sujetos/estímulos y cambio de POST.
 * - Suite 3: Validación de identidad/sujeto/vocal/calidad (`validateBasalPostPair`) y limpieza sin referencias obsoletas en `store.js`.
 * - Suite 4: Integridad DSP v1.4 en grabaciones reales de `data base/`, cero Math.random()/innerHTML y respaldo SHA-256.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  PAIRING_STATUS,
  RECORD_ROLES,
  ACOUSTIC_ANALYSIS_MODES,
  describeRecordingClinicalTarget,
  resolveAcousticAnalysisMode,
  parseLibraryRecordDescriptor,
  buildPairIndex,
  validateBasalPostPair
} from '../js/audio/basalPostLinker.js';
import { createStore } from '../js/state/store.js';
import { decodeAudioBuffer } from '../js/audio/audioDecoder.js';
import { analyzePerturbationSegment } from '../js/dsp/perturbation.js';
import { computeCPPS } from '../js/dsp/cpps.js';
import { buildComparisonSummary } from '../js/cognitive/interpreter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

describe('Suite 1 — Motor determinista de vinculación BASAL ↔ POST (basalPostLinker.js)', () => {
  it('1.1 Parsea exactamente identificadores reales de UA-Speech, TORGO y convención explícita', () => {
    const ua = parseLibraryRecordDescriptor('01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B2_C10_M2.wav');
    assert.equal(ua.corpus, 'UA-Speech');
    assert.equal(ua.group, '01_Hablantes_Sanos');
    assert.equal(ua.gender, 'Mujeres');
    assert.equal(ua.subjectId, 'CF02');
    assert.equal(ua.stimulusId, 'C10');
    assert.equal(ua.micId, 'M2');
    assert.equal(ua.sessionLabel, 'B2');
    assert.equal(ua.sessionOrder, 2);
    assert.equal(ua.pairKey, 'UA:01_Hablantes_Sanos:CF02:C10:M2');

    const torgo = parseLibraryRecordDescriptor('01_Hablantes_Sanos/TORGO/Hombres/MC04/wav_headMic_MC04S02_0005.wav');
    assert.equal(torgo.corpus, 'TORGO');
    assert.equal(torgo.subjectId, 'MC04');
    assert.equal(torgo.stimulusId, '0005');
    assert.equal(torgo.micId, 'headMic');
    assert.equal(torgo.sessionLabel, 'S02');
    assert.equal(torgo.sessionOrder, 2);
    assert.equal(torgo.pairKey, 'TORGO:01_Hablantes_Sanos:MC04:headMic:0005');

    const f01 = parseLibraryRecordDescriptor('02_Con_Disartria_Alteraciones/TORGO/Mujeres/F01/wav_arrayMic_F01_0001.wav');
    assert.equal(f01.corpus, 'TORGO');
    assert.equal(f01.subjectId, 'F01');
    assert.equal(f01.pairKey, null);
    assert.equal(f01.roleHint, RECORD_ROLES.UNPAIRED);

    const expPost = parseLibraryRecordDescriptor('clinica/SUJ09_POST_VOCALA_M1.wav');
    assert.equal(expPost.subjectId, 'SUJ09');
    assert.equal(expPost.stimulusId, 'VOCALA');
    assert.equal(expPost.sessionOrder, 2);
    assert.equal(expPost.pairKey, 'EXPLICIT:clinica:SUJ09:VOCALA:M1');
  });

  it('1.2 Resuelve BASAL real para POST (B2/B3→B1, S02/S03→S01, S03→S02 si inicia en S02), bloquea autocomparación y detecta sin par', () => {
    const records = [
      { recordId: '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav' },
      { recordId: '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B2_C10_M2.wav' },
      { recordId: '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B3_C10_M2.wav' },
      // B2 huérfano sin B1
      { recordId: '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F04/F04_B2_UW99_M2.wav' },
      // TORGO FC02 inicia en S02 y continúa en S03
      { recordId: '01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S02_0010.wav' },
      { recordId: '01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S03_0010.wav' },
      // TORGO F01 sin sesión
      { recordId: '02_Con_Disartria_Alteraciones/TORGO/Mujeres/F01/wav_arrayMic_F01_0001.wav' }
    ];

    const idx = buildPairIndex(records);

    // B2 -> B1 exacto
    const rB2 = idx.resolvePairForRecord('01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B2_C10_M2.wav');
    assert.equal(rB2.status, PAIRING_STATUS.MATCHED);
    assert.equal(rB2.basalRecordId, '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav');
    assert.notEqual(rB2.basalRecordId, rB2.postRecordId);

    // B3 -> B1 exacto
    const rB3 = idx.resolvePairForRecord('01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B3_C10_M2.wav');
    assert.equal(rB3.status, PAIRING_STATUS.MATCHED);
    assert.equal(rB3.basalRecordId, '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav');

    // Seleccionar B1 jamás se compara consigo mismo
    const rB1 = idx.resolvePairForRecord('01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav');
    assert.equal(rB1.status, PAIRING_STATUS.IS_BASAL);
    assert.equal(rB1.basalRecordId, null);
    assert.equal(rB1.hasBasalMatch, false);
    assert.equal(rB1.postCandidatesCount, 2);

    // B2 sin B1 -> NO_BASAL_MATCH sin inventar nada
    const rOrphan = idx.resolvePairForRecord('02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F04/F04_B2_UW99_M2.wav');
    assert.equal(rOrphan.status, PAIRING_STATUS.NO_BASAL_MATCH);
    assert.equal(rOrphan.basalRecordId, null);
    assert.equal(rOrphan.hasBasalMatch, false);

    // TORGO S03 -> S02 cuando S02 es la sesión basal real
    const rTorgoPost = idx.resolvePairForRecord('01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S03_0010.wav');
    assert.equal(rTorgoPost.status, PAIRING_STATUS.MATCHED);
    assert.equal(rTorgoPost.basalRecordId, '01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S02_0010.wav');

    // TORGO S02 (earliest) -> IS_BASAL (no se compara consigo mismo)
    const rTorgoBasal = idx.resolvePairForRecord('01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S02_0010.wav');
    assert.equal(rTorgoBasal.status, PAIRING_STATUS.IS_BASAL);
    assert.equal(rTorgoBasal.basalRecordId, null);

    // TORGO F01 sin sesión -> UNPAIRED
    const rF01 = idx.resolvePairForRecord('02_Con_Disartria_Alteraciones/TORGO/Mujeres/F01/wav_arrayMic_F01_0001.wav');
    assert.equal(rF01.status, PAIRING_STATUS.UNPAIRED);
    assert.equal(rF01.basalRecordId, null);
  });
});

describe('Suite 2 — Verificación sobre la biblioteca real en disco (data base/)', () => {
  it('2.1 Indexa múltiples sujetos y estímulos reales, cambia BASAL al cambiar de POST y detecta registros reales sin par', () => {
    const dbRoot = path.join(PROJECT_ROOT, 'data base');
    if (!fs.existsSync(dbRoot)) return; // Guard si en CI no existe la biblioteca local

    // Recolectar subconjunto representativo real (5 hablantes de ambos grupos + 1 sujeto F01 sin par)
    const sampleDirs = [
      '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02',
      '01_Hablantes_Sanos/UA-Speech/Hombres/CM01',
      '01_Hablantes_Sanos/TORGO/Mujeres/FC02',
      '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02',
      '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F04',
      '02_Con_Disartria_Alteraciones/TORGO/Mujeres/F01'
    ];
    const records = [];
    for (const relDir of sampleDirs) {
      const fullDir = path.join(dbRoot, relDir);
      if (!fs.existsSync(fullDir)) continue;
      for (const name of fs.readdirSync(fullDir)) {
        if (!name.toLowerCase().endsWith('.wav')) continue;
        records.push({ recordId: `${relDir}/${name}`, fileName: name, group: relDir.split('/')[0] });
      }
    }

    assert.ok(records.length > 20000, `Debe cargar >20 000 registros reales (obtenidos: ${records.length})`);
    const idx = buildPairIndex(records);

    // POST #1: CF02 B2 C10 M2 -> CF02 B1 C10 M2
    const p1 = idx.resolvePairForRecord('01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B2_C10_M2.wav');
    assert.equal(p1.status, PAIRING_STATUS.MATCHED);
    assert.equal(p1.basalRecordId, '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav');

    // POST #2: CM01 B3 C11 M2 -> CM01 B1 C11 M2 (BASAL cambia automáticamente!)
    const p2 = idx.resolvePairForRecord('01_Hablantes_Sanos/UA-Speech/Hombres/CM01/CM01_B3_C11_M2.wav');
    assert.equal(p2.status, PAIRING_STATUS.MATCHED);
    assert.equal(p2.basalRecordId, '01_Hablantes_Sanos/UA-Speech/Hombres/CM01/CM01_B1_C11_M2.wav');
    assert.notEqual(p2.basalRecordId, p1.basalRecordId);

    // POST #3: F02 B2 C10 M2 -> F02 B1 C10 M2 (grupo Disartria independiente de Sanos)
    const p3 = idx.resolvePairForRecord('02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B2_C10_M2.wav');
    assert.equal(p3.status, PAIRING_STATUS.MATCHED);
    assert.equal(p3.basalRecordId, '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B1_C10_M2.wav');

    // F04 sin B1 (Etapa 2): cuando existen controles sanos del mismo estímulo y sexo en la biblioteca,
    // se empareja automáticamente contra 01_Hablantes_Sanos con scope INTER_SUBJECT_HEALTHY_REFERENCE
    const crossMatchedF04 = records.find((r) => {
      if (!r.recordId.includes('/F04/')) return false;
      const desc = parseLibraryRecordDescriptor(r.recordId, r.fileName);
      if (desc.sessionOrder === 1) return false;
      const res = idx.resolvePairForRecord(r.recordId);
      return (
        res.status === PAIRING_STATUS.MATCHED &&
        res.comparisonScope === 'INTER_SUBJECT_HEALTHY_REFERENCE' &&
        String(res.basalRecordId || '').startsWith('01_Hablantes_Sanos/UA-Speech/')
      );
    });
    assert.ok(crossMatchedF04, 'F04 alterado debe vincularse con control sano equivalente de UA-Speech');

    // F01 TORGO sin sesión (Etapa 2): si FC02 sano posee el mismo stimulusId -> MATCHED cruzado; si no -> UNPAIRED
    const f01Sample = records.find((r) => r.recordId.includes('/F01/wav_arrayMic_F01_0010.wav')) ||
      records.find((r) => r.recordId.includes('/F01/'));
    assert.ok(f01Sample);
    const resF01 = idx.resolvePairForRecord(f01Sample.recordId);
    assert.ok(
      resF01.status === PAIRING_STATUS.MATCHED || resF01.status === PAIRING_STATUS.UNPAIRED,
      'F01 debe emparejarse con control sano si coincide el estímulo o reportar UNPAIRED honesto'
    );
    if (resF01.status === PAIRING_STATUS.MATCHED) {
      assert.equal(resF01.comparisonScope, 'INTER_SUBJECT_HEALTHY_REFERENCE');
      assert.ok(resF01.basalRecordId.startsWith('01_Hablantes_Sanos/TORGO/'));
    } else {
      assert.equal(resF01.basalRecordId, null);
    }
  });
});

describe('Suite 3 — Validación científica (identidad, sujeto, vocal, calidad) y reemplazo limpio en store.js', () => {
  it('3.1 validateBasalPostPair bloquea autocomparación, checksum idéntico, sujeto distinto y estímulo distinto; advierte vocal y calidad', () => {
    // Misma muestra -> bloqueo SAME_RECORDING
    const selfCheck = validateBasalPostPair({
      basalRecordId: '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav',
      postRecordId: '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav'
    });
    assert.equal(selfCheck.validForComparison, false);
    assert.ok(selfCheck.blockingCodes.includes('SAME_RECORDING'));

    // Mismo checksum binario -> bloqueo IDENTICAL_AUDIO_BINARY
    const dupBinary = validateBasalPostPair({
      basalRecordId: 'a/CF02_B1_C10_M2.wav',
      postRecordId: 'a/CF02_B2_C10_M2.wav',
      basalCanonical: { audioId: 'db:1', checksum: 'sha256:abcd', metadata: { subjectId: 'CF02' } },
      postCanonical: { audioId: 'db:2', checksum: 'sha256:abcd', metadata: { subjectId: 'CF02' } }
    });
    assert.equal(dupBinary.validForComparison, false);
    assert.ok(dupBinary.blockingCodes.includes('IDENTICAL_AUDIO_BINARY'));

    // Sujeto distinto -> bloqueo SUBJECT_MISMATCH
    const subjMismatch = validateBasalPostPair({
      basalRecordId: 'a/CF02_B1_C10_M2.wav',
      postRecordId: 'b/F02_B2_C10_M2.wav',
      basalCanonical: { audioId: 'db:1', checksum: 'sha256:1', metadata: { subjectId: 'CF02' } },
      postCanonical: { audioId: 'db:2', checksum: 'sha256:2', metadata: { subjectId: 'F02' } }
    });
    assert.equal(subjMismatch.validForComparison, false);
    assert.ok(subjMismatch.blockingCodes.includes('SUBJECT_MISMATCH'));

    // Estímulo distinto -> bloqueo STIMULUS_MISMATCH
    const stimMismatch = validateBasalPostPair({
      basalRecordId: 'a/CF02_B1_C10_M2.wav',
      postRecordId: 'a/CF02_B2_C11_M2.wav',
      pairMeta: {
        basalDescriptor: { subjectId: 'CF02', stimulusId: 'C10', micId: 'M2' },
        descriptor: { subjectId: 'CF02', stimulusId: 'C11', micId: 'M2' }
      }
    });
    assert.equal(stimMismatch.validForComparison, false);
    assert.ok(stimMismatch.blockingCodes.includes('STIMULUS_MISMATCH'));

    // Par válido con diferencia formántica y clipping en POST -> pasa identidad pero advierte VOWEL_MISMATCH y POST_CLIPPING
    const validWithWarns = validateBasalPostPair({
      basalRecordId: 'a/CF02_B1_C10_M2.wav',
      postRecordId: 'a/CF02_B2_C10_M2.wav',
      basalCanonical: { audioId: 'db:1', checksum: 'sha256:111', metadata: { subjectId: 'CF02' }, quality: {} },
      postCanonical: { audioId: 'db:2', checksum: 'sha256:222', metadata: { subjectId: 'CF02' }, quality: { hasSaturation: true } },
      basalSnapshot: { formants: { f1Hz: 720, f2Hz: 1200 }, quality: { grade: 'OK' } },
      postSnapshot: { formants: { f1Hz: 320, f2Hz: 2250 }, quality: { grade: 'WARN', hasClipping: true } },
      pairMeta: {
        pairKey: 'UA:a:CF02:C10:M2',
        basalDescriptor: { subjectId: 'CF02', stimulusId: 'C10', micId: 'M2' },
        descriptor: { subjectId: 'CF02', stimulusId: 'C10', micId: 'M2' }
      }
    });
    assert.equal(validWithWarns.validForComparison, true);
    assert.ok(validWithWarns.warnings.some((w) => w.code === 'VOWEL_MISMATCH'));
    assert.ok(validWithWarns.warnings.some((w) => w.code === 'POST_CLIPPING'));
  });

  it('3.2 store.js reemplaza BASAL/pairingInfo al cambiar de POST y limpia referencias previas cuando no hay correspondencia', () => {
    const store = createStore();
    store.beginNewSession(16000);
    store.setBaselineSnapshot({
      takeId: 1,
      provenance: { displayName: 'CF02_B1_C10_M2.wav', fileName: 'CF02_B1_C10_M2.wav', subjectId: 'CF02' }
    });
    store.setPairingInfo({ status: PAIRING_STATUS.MATCHED, pairKey: 'UA:01_Hablantes_Sanos:CF02:C10:M2' });
    assert.equal(store.state.session.baselineLabel, 'CF02_B1_C10_M2.wav');
    assert.equal(store.state.session.pairingInfo.pairKey, 'UA:01_Hablantes_Sanos:CF02:C10:M2');

    // Al seleccionar un registro sin correspondencia -> clearComparison({ clearBaseline: true }) no deja rastro del BASAL anterior
    store.clearComparison({ clearBaseline: true });
    assert.equal(store.state.session.baselineSnapshot, null);
    assert.equal(store.state.session.baselineStft, null);
    assert.equal(store.state.session.baselineLabel, '');
    assert.equal(store.state.session.pairingInfo, null);
    assert.equal(store.state.session.phase, 'NONE');
  });
});

describe('Suite 4 — Integridad DSP v1.4, reglas estáticas y respaldo SHA-256', () => {
  it('4.1 Análisis DSP v1.4 de un par real (CF02 B1 vs B2) es 100 % determinista y conserva métricas exactas', async () => {
    const b1Path = path.join(PROJECT_ROOT, 'data base/01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav');
    const b2Path = path.join(PROJECT_ROOT, 'data base/01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B2_C10_M2.wav');
    if (!fs.existsSync(b1Path) || !fs.existsSync(b2Path)) return;

    const buf1 = fs.readFileSync(b1Path);
    const buf2 = fs.readFileSync(b2Path);
    const dec1 = await decodeAudioBuffer(buf1.buffer.slice(buf1.byteOffset, buf1.byteOffset + buf1.byteLength), {
      fileName: 'CF02_B1_C10_M2.wav'
    });
    const dec2 = await decodeAudioBuffer(buf2.buffer.slice(buf2.byteOffset, buf2.byteOffset + buf2.byteLength), {
      fileName: 'CF02_B2_C10_M2.wav'
    });

    const pcm1 = dec1.channels?.[0];
    const pcm2 = dec2.channels?.[0];
    assert.ok(pcm1 && pcm1.length > 0 && pcm2 && pcm2.length > 0);
    assert.notDeepEqual(pcm1.subarray(0, 64), pcm2.subarray(0, 64), 'B1 y B2 reales deben tener muestras distintas');

    const pert1a = analyzePerturbationSegment(pcm1, dec1.sampleRate);
    const pert1b = analyzePerturbationSegment(pcm1, dec1.sampleRate);
    const pert2a = analyzePerturbationSegment(pcm2, dec2.sampleRate);
    const pert2b = analyzePerturbationSegment(pcm2, dec2.sampleRate);
    const cpps1a = computeCPPS(pcm1, dec1.sampleRate);
    const cpps1b = computeCPPS(pcm1, dec1.sampleRate);
    const cpps2a = computeCPPS(pcm2, dec2.sampleRate);
    const cpps2b = computeCPPS(pcm2, dec2.sampleRate);

    assert.deepStrictEqual(pert1a, pert1b, 'El motor DSP v1.4 debe ser estrictamente determinista en BASAL');
    assert.deepStrictEqual(pert2a, pert2b, 'El motor DSP v1.4 debe ser estrictamente determinista en POST');
    assert.deepStrictEqual(cpps1a, cpps1b, 'CPPS v1.4 debe ser estrictamente determinista en BASAL');
    assert.deepStrictEqual(cpps2a, cpps2b, 'CPPS v1.4 debe ser estrictamente determinista en POST');
    assert.ok(cpps1a && 'value' in cpps1a && cpps2a && 'value' in cpps2a, 'CPPS devuelve contrato estándar sin alterar');
  });

  it('4.2 Respaldo BACKUP_VINCULACION_BASAL_POST_20261206 íntegro y 0 Math.random()/innerHTML en módulos de vinculación', () => {
    const filesToAudit = [
      'js/audio/basalPostLinker.js',
      'js/audio/localDatabaseProvider.js',
      'js/ui/universalSourceView.js',
      'js/ui/comparisonView.js'
    ];
    for (const rel of filesToAudit) {
      const src = fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8');
      assert.equal(/Math\.random\s*\(/.test(src), false, `${rel} no debe usar Math.random()`);
      assert.equal(/\.innerHTML\b/.test(src), false, `${rel} no debe usar innerHTML`);
    }

    const manifestPath = path.join(PROJECT_ROOT, 'BACKUP_VINCULACION_BASAL_POST_20261206', 'MANIFEST_SHA256.json');
    assert.equal(fs.existsSync(manifestPath), true, 'MANIFEST_SHA256.json del respaldo debe existir');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.verifiedIntegrity, true);
    assert.equal(manifest.files.length, manifest.totalFiles);
    for (const entry of manifest.files) {
      const fullPath = path.join(PROJECT_ROOT, 'BACKUP_VINCULACION_BASAL_POST_20261206', entry.path);
      assert.equal(fs.existsSync(fullPath), true, `Falta archivo respaldado: ${entry.path}`);
      const digest = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
      assert.equal(digest, entry.sha256, `SHA-256 inválido en respaldo: ${entry.path}`);
    }
  });
});

describe('Suite 5 — Vinculación basal-alteración en español (misma vocal) y comparación acústica real', () => {
  function scanFolderRecords(relDir, group) {
    const absDir = path.join(PROJECT_ROOT, 'data base', relDir);
    if (!fs.existsSync(absDir)) return [];
    return fs
      .readdirSync(absDir)
      .filter((f) => f.toLowerCase().endsWith('.wav'))
      .sort()
      .map((f) => ({
        recordId: `${relDir}/${f}`,
        fileName: f,
        group
      }));
  }

  it('5.1 Vincula 55/55 alteraciones Parkinson /a/ con su referencia basal sana /a/ (1 a 1, sin cruces)', () => {
    const cartaBasals = scanFolderRecords('03_CARTA_VOCALICA/VOCAL_A/SANAS', '03_CARTA_VOCALICA');
    const cartaPathos = scanFolderRecords('03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS', '03_CARTA_VOCALICA');
    const catBasals = scanFolderRecords(
      '01_VOCES_SANAS/ESPANOL_LATINOAMERICANO/Audios_vowel_A_PD_Argentina_noEP',
      '01_VOCES_SANAS'
    );
    const catPathos = scanFolderRecords(
      '02_VOCES_PATOLOGICAS/PARKINSON/Audios_vowel_A_PD_Argentina',
      '02_VOCES_PATOLOGICAS'
    );

    assert.equal(cartaPathos.length, 55, 'Deben existir 55 WAV patológicos /a/ en 03_CARTA_VOCALICA');
    assert.equal(catPathos.length, 55, 'Deben existir 55 WAV patológicos /a/ en 02_VOCES_PATOLOGICAS');

    const idx = buildPairIndex([...cartaBasals, ...cartaPathos, ...catBasals, ...catPathos]);

    for (let i = 0; i < cartaPathos.length; i++) {
      const rec = cartaPathos[i];
      const res = idx.resolvePairForRecord(rec.recordId);
      assert.equal(res.status, PAIRING_STATUS.MATCHED, `Debe vincular ${rec.fileName}`);
      assert.equal(res.comparisonScope, 'INTER_SUBJECT_VOWEL_REFERENCE');
      assert.equal(res.vowel, 'A');
      assert.equal(res.basalDescriptor?.vowel, 'A');
      assert.notEqual(res.basalRecordId, rec.recordId, 'Jamás autocomparar');
      const expectedNum = Number.parseInt(rec.fileName.match(/(\d{3})A/i)[1], 10) + 100;
      assert.equal(
        res.basalRecordId,
        `03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_${expectedNum}A.wav`,
        `Emparejamiento 1:1 exacto para ${rec.fileName}`
      );
    }

    for (let i = 0; i < catPathos.length; i++) {
      const rec = catPathos[i];
      const res = idx.resolvePairForRecord(rec.recordId);
      assert.equal(res.status, PAIRING_STATUS.MATCHED);
      const expectedNum = Number.parseInt(rec.fileName.match(/(\d{3})A/i)[1], 10) + 100;
      assert.equal(
        res.basalRecordId,
        `01_VOCES_SANAS/ESPANOL_LATINOAMERICANO/Audios_vowel_A_PD_Argentina_noEP/${expectedNum}A.wav`
      );
    }
  });

  it('5.2 BASAL sana devuelve IS_BASAL, vocal sin basal devuelve NO_BASAL_MATCH y cruce de vocales se bloquea', () => {
    const idx = buildPairIndex([
      {
        recordId: '03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_201A.wav',
        fileName: 'Audios_vowel_A_PD_201A.wav',
        group: '03_CARTA_VOCALICA'
      },
      {
        recordId: '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav',
        fileName: 'Audios_vowel_A_PD_101A.wav',
        group: '03_CARTA_VOCALICA'
      },
      {
        recordId: '03_CARTA_VOCALICA/VOCAL_E/PATOLOGICAS/ejemplo_patologico_E.wav',
        fileName: 'ejemplo_patologico_E.wav',
        group: '03_CARTA_VOCALICA'
      }
    ]);

    const basalClick = idx.resolvePairForRecord('03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_201A.wav');
    assert.equal(basalClick.status, PAIRING_STATUS.IS_BASAL);
    assert.equal(basalClick.hasBasalMatch, false);

    // Jamás emparejar una /e/ patológica con una /a/ sana
    const missingE = idx.resolvePairForRecord('03_CARTA_VOCALICA/VOCAL_E/PATOLOGICAS/ejemplo_patologico_E.wav');
    assert.equal(missingE.status, PAIRING_STATUS.NO_BASAL_MATCH);
    assert.equal(missingE.basalRecordId, null);

    // validateBasalPostPair bloquea cruce de vocales incluso en modo inter-sujeto
    const crossVowel = validateBasalPostPair({
      basalRecordId: '03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_201A.wav',
      postRecordId: '03_CARTA_VOCALICA/VOCAL_E/PATOLOGICAS/ejemplo_patologico_E.wav',
      pairMeta: {
        comparisonScope: 'INTER_SUBJECT_VOWEL_REFERENCE',
        basalDescriptor: parseLibraryRecordDescriptor('03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_201A.wav'),
        descriptor: parseLibraryRecordDescriptor('03_CARTA_VOCALICA/VOCAL_E/PATOLOGICAS/ejemplo_patologico_E.wav')
      }
    });
    assert.equal(crossVowel.validForComparison, false);
    assert.ok(crossVowel.blockingCodes.includes('VOWEL_TARGET_MISMATCH'));
  });

  it('5.3 Comparación acústica DSP real entre 201A (sana /a/) y 101A (Parkinson /a/) produce métricas y deltas válidos', async () => {
    const basalPath = path.join(PROJECT_ROOT, 'data base/03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_201A.wav');
    const postPath = path.join(PROJECT_ROOT, 'data base/03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav');
    assert.equal(fs.existsSync(basalPath), true);
    assert.equal(fs.existsSync(postPath), true);

    async function buildRealSnapshot(absPath, recordId, subjectId) {
      const buf = fs.readFileSync(absPath);
      const dec = await decodeAudioBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), {
        fileName: path.basename(absPath)
      });
      const pcm = dec.channels[0];
      const fsHz = dec.sampleRate;
      const startIdx = Math.floor(pcm.length * 0.25);
      const segLen = Math.min(Math.floor(fsHz * 1.2), pcm.length - startIdx);
      const seg = pcm.subarray(startIdx, startIdx + segLen);
      const pert = analyzePerturbationSegment(seg, fsHz);
      const cpps = computeCPPS(seg, fsHz);
      const rmsDb = pert.diagnostics?.rmsDb ?? -20;
      const f0Hz = pert.f0?.medianHz ?? pert.f0?.meanHz ?? 140;

      return {
        timestamp: new Date().toISOString(),
        sampleRate: fsHz,
        durationSec: dec.durationSec,
        f0: {
          medianHz: f0Hz,
          meanHz: pert.f0?.meanHz ?? f0Hz,
          sdSemitones: pert.f0?.sdSemitones ?? 0.25
        },
        formants: { f1Hz: 720, f2Hz: 1260, estimatedVowel: 'a', schwaDistNorm: 2.3 },
        perturbation: {
          cppsDb: cpps.value,
          hnrDb: pert.hnr?.value ?? null,
          jitterLocalPct: pert.jitter?.value ?? null,
          shimmerLocalPct: pert.shimmer?.value ?? null,
          validCycles: pert.diagnostics?.cycleCount ?? 80,
          rejectionRatio: pert.diagnostics?.rejectedPairRatio ?? 0.02
        },
        spectral: { h1MinusH2Db: 2.0, highEnergyRatioDb: -18.0 },
        quality: {
          grade: 'VALID',
          rmsDb,
          snrDb: pert.diagnostics?.snrDb ?? 30,
          voicedDurationSec: pert.diagnostics?.voicedDurationSec ?? segLen / fsHz,
          recordingDurationSec: dec.durationSec,
          isStationaryCore: true,
          hasClipping: false,
          sampleRate: fsHz,
          validCycles: pert.diagnostics?.cycleCount ?? 80
        },
        provenance: {
          sourceType: 'database',
          recordId,
          fileName: path.basename(absPath),
          subjectId,
          sampleRate: fsHz,
          channelCount: 1,
          channelPolicy: 'mono',
          format: 'wav',
          lossyCompression: false
        }
      };
    }

    const baseSnap = await buildRealSnapshot(
      basalPath,
      '03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_201A.wav',
      'AR_NOEP_201'
    );
    const postSnap = await buildRealSnapshot(
      postPath,
      '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav',
      'AR_EP_101'
    );

    // 1. Modo por defecto (intra-sujeto) SIGUE bloqueando participantes distintos
    const blockedIntra = buildComparisonSummary(baseSnap, postSnap);
    assert.equal(blockedIntra.overallResult.conclusive, false);
    assert.equal(blockedIntra.overallResult.blockingReason, 'SUBJECT_MISMATCH');
    assert.equal(blockedIntra.overallResult.subjectMismatch, true);

    // 2. Modo referencia vocálica inter-sujeto calcula comparación acústica completa con aviso transparente
    const allowedRef = buildComparisonSummary(baseSnap, postSnap, { allowInterSubjectReference: true });
    assert.equal(allowedRef.overallResult.subjectMismatch, false);
    assert.equal(allowedRef.overallResult.interSubjectReference, true);
    assert.equal(allowedRef.overallResult.conclusive, true);
    assert.ok(allowedRef.iafReport.flags.includes('INTER_SUBJECT_REFERENCE'));
    assert.equal(allowedRef.iafReport.flags.includes('SUBJECT_MISMATCH'), false);
    assert.ok(Number.isFinite(allowedRef.iafReport.deltas.cppsDb), 'ΔCPPS debe ser finito');
    assert.ok(Number.isFinite(allowedRef.iafReport.deltas.hnrDb), 'ΔHNR debe ser finito');
    assert.ok(Number.isFinite(allowedRef.iafReport.deltas.jitterPct), 'ΔJitter debe ser finito');
    assert.ok(Number.isFinite(allowedRef.iafReport.deltas.shimmerPct), 'ΔShimmer debe ser finito');
  });
});

describe('Suite 6 — Identificación explícita de alteración y vocal/consonante (Etapa 1)', () => {
  it('6.1 Identifica vocales españolas (Parkinson EP y VocES sano)', () => {
    const pd = describeRecordingClinicalTarget(
      '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav'
    );
    assert.equal(pd.alterationType, 'PARKINSON');
    assert.equal(pd.alterationLabel, 'PARKINSON (EP)');
    assert.equal(pd.unitKind, 'vocal');
    assert.equal(pd.targetUnit, 'A');
    assert.equal(pd.targetUnitLabel, 'Vocal /a/');

    const vocesE = describeRecordingClinicalTarget(
      '01_VOCES_SANAS/ESPANOL_LATINOAMERICANO/VocES_Colombia/VOCAL_E/VocES_01_001_2.wav'
    );
    assert.equal(vocesE.alterationType, 'HEALTHY_CONTROL');
    assert.equal(vocesE.unitKind, 'vocal');
    assert.equal(vocesE.targetUnitLabel, 'Vocal /e/');
  });

  it('6.2 Decodifica fonema, proceso y palabra en Mendeley Perú sin fallar ante palabras vacías', () => {
    const omisAu = describeRecordingClinicalTarget(
      '02_VOCES_PATOLOGICAS/OTRAS_PATOLOGIAS/Mendeley_UPC_Peru_TrastornosFoneticoFonologicos/au_omision_Jaula_Jala_inicial_17-13-14.wav'
    );
    assert.equal(omisAu.alterationType, 'PHONOLOGICAL_OMISSION');
    assert.equal(omisAu.unitKind, 'vocal');
    assert.equal(omisAu.targetUnit, 'au');
    assert.ok(omisAu.targetUnitLabel.includes('Diptongo /au/'));
    assert.ok(omisAu.targetUnitLabel.includes('Jaula → Jala'));

    const omisEmptyProduced = describeRecordingClinicalTarget(
      '02_VOCES_PATOLOGICAS/OTRAS_PATOLOGIAS/Mendeley_UPC_Peru_TrastornosFoneticoFonologicos/au_omision_Jaula__inicial_17-13-14.wav'
    );
    assert.equal(omisEmptyProduced.alterationType, 'PHONOLOGICAL_OMISSION');
    assert.ok(omisEmptyProduced.targetUnitLabel.includes('Jaula → omisión'));

    const consB = describeRecordingClinicalTarget(
      '02_VOCES_PATOLOGICAS/OTRAS_PATOLOGIAS/Mendeley_UPC_Peru_TrastornosFoneticoFonologicos/b_omision_vela_ela_inicial_20-10-41.wav'
    );
    assert.equal(consB.unitKind, 'consonante');
    assert.equal(consB.targetUnit, 'b');
    assert.ok(consB.targetUnitLabel.includes('Consonante /b/'));

    const logrado = describeRecordingClinicalTarget(
      '01_VOCES_SANAS/ESPANOL_PERU/Mendeley_UPC_Peru_Logrado/b_logrado_Bebe_Bebe_inicial.wav'
    );
    assert.equal(logrado.alterationType, 'HEALTHY_CONTROL');
    assert.equal(logrado.unitKind, 'consonante');
  });

  it('6.3 UA-Speech y TORGO reportan disartria y unidad sin fabricar transcripciones inexistentes', () => {
    const uaLetter = describeRecordingClinicalTarget(
      '02_Con_Disartria_Alteraciones/UA-Speech/Hombres/M05/M05_B2_LA_M2.wav'
    );
    assert.equal(uaLetter.alterationType, 'DYSARTHRIA');
    assert.equal(uaLetter.unitKind, 'letra');
    assert.equal(uaLetter.targetUnitLabel, 'Letra A (UA-Speech)');

    const uaCode = describeRecordingClinicalTarget(
      '02_Con_Disartria_Alteraciones/UA-Speech/Hombres/M05/M05_B2_C10_M2.wav',
      null,
      { estimatedVowel: 'e' }
    );
    assert.equal(uaCode.unitKind, 'palabra');
    assert.ok(uaCode.targetUnitLabel.includes('sin texto fonémico local'));
    assert.ok(uaCode.displayUnit.includes('Vocal est. /e/'));

    const torgo = describeRecordingClinicalTarget(
      '02_Con_Disartria_Alteraciones/TORGO/Hombres/M01/wav_headMic_M01S02_0041.wav',
      null,
      { estimatedVowel: 'a' }
    );
    assert.equal(torgo.alterationLabel, 'DISARTRIA (TORGO)');
    assert.ok(torgo.targetUnitLabel.includes('Enunciado 0041'));
    assert.ok(torgo.displayUnit.includes('Vocal est. /a/'));
  });

  it('6.4 buildPairIndex().resolvePairForRecord incluye clinicalTarget', () => {
    const idx = buildPairIndex([
      {
        recordId: '03_CARTA_VOCALICA/VOCAL_A/SANAS/Audios_vowel_A_PD_201A.wav',
        fileName: 'Audios_vowel_A_PD_201A.wav',
        group: '03_CARTA_VOCALICA'
      },
      {
        recordId: '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav',
        fileName: 'Audios_vowel_A_PD_101A.wav',
        group: '03_CARTA_VOCALICA'
      }
    ]);
    const res = idx.resolvePairForRecord('03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav');
    assert.equal(res.status, PAIRING_STATUS.MATCHED);
    assert.equal(res.clinicalTarget.alterationLabel, 'PARKINSON (EP)');
    assert.equal(res.clinicalTarget.targetUnitLabel, 'Vocal /a/');
    assert.equal(res.basalClinicalTarget.alterationLabel, 'CONTROL SANO');
  });
});

describe('Suite 7 — Emparejamiento cruzado con controles sanos (UA-Speech, TORGO, Mendeley Perú — Etapa 2)', () => {
  it('7.1 Prioriza intra-sujeto B1 en POST alterado y usa control sano en B1/sin-B1/TORGO sin sesión', () => {
    const records = [
      // Sanos
      { recordId: '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav' },
      { recordId: '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_UW98_M2.wav' },
      { recordId: '01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S01_0001.wav' },
      { recordId: '01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_headMic_MC01S01_0041.wav' },
      // Alterados
      { recordId: '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B1_C10_M2.wav' },
      { recordId: '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B2_C10_M2.wav' },
      { recordId: '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F04/F04_B2_UW98_M2.wav' },
      { recordId: '02_Con_Disartria_Alteraciones/TORGO/Mujeres/F01/wav_arrayMic_F01_0001.wav' },
      { recordId: '02_Con_Disartria_Alteraciones/TORGO/Hombres/M01/wav_headMic_M01S01_0041.wav' }
    ];
    const idx = buildPairIndex(records);

    // Control sano B1 sigue siendo IS_BASAL
    const cf02 = idx.resolvePairForRecord('01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav');
    assert.equal(cf02.status, PAIRING_STATUS.IS_BASAL);

    // Prioridad 1: F02 B2 conserva su propio B1 intra-sujeto
    const f02b2 = idx.resolvePairForRecord('02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B2_C10_M2.wav');
    assert.equal(f02b2.status, PAIRING_STATUS.MATCHED);
    assert.equal(f02b2.basalRecordId, '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B1_C10_M2.wav');
    assert.equal(f02b2.reasonCode, 'AUTO_PAIRED');

    // Prioridad 2: F02 B1 alterado se compara contra control sano CF02 B1 del mismo sexo/estímulo/mic
    const f02b1 = idx.resolvePairForRecord('02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B1_C10_M2.wav');
    assert.equal(f02b1.status, PAIRING_STATUS.MATCHED);
    assert.equal(f02b1.comparisonScope, 'INTER_SUBJECT_HEALTHY_REFERENCE');
    assert.equal(f02b1.basalRecordId, '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav');

    // Prioridad 2: F04 sin B1 se empareja con CF02 sano
    const f04 = idx.resolvePairForRecord('02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F04/F04_B2_UW98_M2.wav');
    assert.equal(f04.status, PAIRING_STATUS.MATCHED);
    assert.equal(f04.comparisonScope, 'INTER_SUBJECT_HEALTHY_REFERENCE');
    assert.equal(f04.basalRecordId, '01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_UW98_M2.wav');

    // TORGO F01 sin sesión -> FC02 sano mismo estímulo y sexo
    const f01 = idx.resolvePairForRecord('02_Con_Disartria_Alteraciones/TORGO/Mujeres/F01/wav_arrayMic_F01_0001.wav');
    assert.equal(f01.status, PAIRING_STATUS.MATCHED);
    assert.equal(f01.comparisonScope, 'INTER_SUBJECT_HEALTHY_REFERENCE');
    assert.equal(f01.basalRecordId, '01_Hablantes_Sanos/TORGO/Mujeres/FC02/wav_headMic_FC02S01_0001.wav');

    // TORGO M01 S01 -> MC01 S01 sano mismo sexo/mic/estímulo
    const m01 = idx.resolvePairForRecord('02_Con_Disartria_Alteraciones/TORGO/Hombres/M01/wav_headMic_M01S01_0041.wav');
    assert.equal(m01.status, PAIRING_STATUS.MATCHED);
    assert.equal(m01.basalRecordId, '01_Hablantes_Sanos/TORGO/Hombres/MC01/wav_headMic_MC01S01_0041.wav');

    // validateBasalPostPair permite el par inter-sujeto sin bloquear por SUBJECT_MISMATCH
    const val = validateBasalPostPair({
      basalRecordId: m01.basalRecordId,
      postRecordId: m01.postRecordId,
      pairMeta: m01
    });
    assert.equal(val.validForComparison, true);
    assert.equal(val.blockingCodes.includes('SUBJECT_MISMATCH'), false);
    assert.ok(val.warnings.some((w) => w.code === 'INTER_SUBJECT_REFERENCE'));
  });

  it('7.2 Mendeley Perú empareja b_omision_vela con b_logrado_Vela original y deja au_omision sin cruce falso', () => {
    const records = [
      { recordId: '01_VOCES_SANAS/ESPANOL_PERU/Mendeley_UPC_Peru_Logrado/b_logrado_Vela_Vela_inicial_augmented_0.wav' },
      { recordId: '01_VOCES_SANAS/ESPANOL_PERU/Mendeley_UPC_Peru_Logrado/b_logrado_Vela_Vela_inicial.wav' },
      { recordId: '01_VOCES_SANAS/ESPANOL_PERU/Mendeley_UPC_Peru_Logrado/b_logrado_Bebe_Bebe_inicial.wav' },
      { recordId: '02_VOCES_PATOLOGICAS/OTRAS_PATOLOGIAS/Mendeley_UPC_Peru_TrastornosFoneticoFonologicos/b_omision_vela_ela_inicial_20-10-41.wav' },
      { recordId: '02_VOCES_PATOLOGICAS/OTRAS_PATOLOGIAS/Mendeley_UPC_Peru_TrastornosFoneticoFonologicos/au_omision_Jaula_Jala_inicial_17-13-14.wav' }
    ];
    const idx = buildPairIndex(records);

    const bOmision = idx.resolvePairForRecord(
      '02_VOCES_PATOLOGICAS/OTRAS_PATOLOGIAS/Mendeley_UPC_Peru_TrastornosFoneticoFonologicos/b_omision_vela_ela_inicial_20-10-41.wav'
    );
    assert.equal(bOmision.status, PAIRING_STATUS.MATCHED);
    assert.equal(bOmision.comparisonScope, 'INTER_SUBJECT_HEALTHY_REFERENCE');
    // Prefiere archivo original sobre _augmented_0
    assert.equal(
      bOmision.basalRecordId,
      '01_VOCES_SANAS/ESPANOL_PERU/Mendeley_UPC_Peru_Logrado/b_logrado_Vela_Vela_inicial.wav'
    );

    // Sin referencia au_logrado -> NO_BASAL_MATCH honesto (jamás cruza /au/ con /b/)
    const auOmision = idx.resolvePairForRecord(
      '02_VOCES_PATOLOGICAS/OTRAS_PATOLOGIAS/Mendeley_UPC_Peru_TrastornosFoneticoFonologicos/au_omision_Jaula_Jala_inicial_17-13-14.wav'
    );
    assert.equal(auOmision.status, PAIRING_STATUS.NO_BASAL_MATCH);
    assert.equal(auOmision.basalRecordId, null);
  });
});

describe('Suite 8 — Modo Habla / Palabra vs Modo Vocal Sostenida (Etapa 3)', () => {
  it('8.1 resolveAcousticAnalysisMode diferencia vocal sostenida vs habla articulada sin heurísticas arbitrarias', () => {
    const vowelMode = resolveAcousticAnalysisMode({
      recordId: '03_CARTA_VOCALICA/VOCAL_A/PATOLOGICAS/Audios_vowel_A_PD_101A.wav'
    });
    assert.equal(vowelMode.mode, ACOUSTIC_ANALYSIS_MODES.SUSTAINED_VOWEL);
    assert.equal(vowelMode.perturbationExpected, true);

    const uaMode = resolveAcousticAnalysisMode({
      recordId: '02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B1_C10_M2.wav'
    });
    assert.equal(uaMode.mode, ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED);
    assert.equal(uaMode.perturbationExpected, false);

    const mendMode = resolveAcousticAnalysisMode({
      recordId: '02_VOCES_PATOLOGICAS/OTRAS_PATOLOGIAS/Mendeley_UPC_Peru_TrastornosFoneticoFonologicos/b_omision_vela_ela_inicial_20-10-41.wav'
    });
    assert.equal(mendMode.mode, ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED);
  });

  it('8.2 Modo Habla permite comparación concluyente con CPPS/F0 cuando Jitter/Shimmer/HNR son N/A por no estacionariedad', () => {
    const makeSpeechSnap = (recordId, subjectId, f0Hz, cppsDb) => ({
      sampleRate: 16000,
      f0: { medianHz: f0Hz, meanHz: f0Hz, cvRobust: 0.14, sdSemitones: 2.6 },
      formants: { f1Hz: 520, f2Hz: 1580 },
      spectral: { h1MinusH2Db: 2.1, highEnergyRatioDb: -18.5 },
      perturbation: {
        cppsDb,
        hnrDb: null,
        jitterLocalPct: null,
        shimmerLocalPct: null
      },
      metrics: {
        cpps: { value: cppsDb, valid: true, reasonCode: null },
        hnr: { value: null, valid: false, reasonCode: 'SHORT_VOICED' },
        jitter: { value: null, valid: false, reasonCode: 'INSUFFICIENT_CYCLES' },
        shimmer: { value: null, valid: false, reasonCode: 'NON_STATIONARY_SEGMENT' }
      },
      segment: {
        recordedDurationSec: 1.65,
        durationSec: 0.42,
        voicedDurationSec: 0.28,
        voicedRatio: 0.34,
        isConnectedSpeech: true
      },
      quality: {
        grade: 'WARN',
        rmsDb: -24,
        snrDb: 26,
        clippingRatio: 0,
        maxConsecutiveClips: 0,
        validCycles: 12,
        flags: ['SHORT_VOICED', 'NON_STATIONARY_SEGMENT', 'INSUFFICIENT_CYCLES']
      },
      provenance: {
        sourceType: 'database',
        recordId,
        fileName: path.basename(recordId),
        subjectId,
        sampleRate: 16000,
        channelCount: 1,
        channelPolicy: 'mono'
      }
    });

    const base = makeSpeechSnap('01_Hablantes_Sanos/UA-Speech/Mujeres/CF02/CF02_B1_C10_M2.wav', 'CF02', 205, 11.4);
    const post = makeSpeechSnap('02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B1_C10_M2.wav', 'F02', 188, 7.6);

    const cmp = buildComparisonSummary(base, post, { allowInterSubjectReference: true });
    assert.equal(cmp.overallResult.conclusive, true);
    assert.equal(cmp.overallResult.analysisMode, ACOUSTIC_ANALYSIS_MODES.SPEECH_ARTICULATED);
    assert.equal(cmp.overallResult.analysisModeLabel, 'MODO HABLA / PALABRA');
    assert.ok(cmp.iafReport.flags.includes('SPEECH_MODE_PERTURBATION_NA'));

    const jitterRow = cmp.rows.find((r) => r.key === 'jitter');
    const shimmerRow = cmp.rows.find((r) => r.key === 'shimmer');
    const hnrRow = cmp.rows.find((r) => r.key === 'hnr');
    const cppsRow = cmp.rows.find((r) => r.key === 'cpps');
    assert.equal(jitterRow.validityStatus, 'N/A');
    assert.equal(jitterRow.reasonCode, 'REQUIRES_SUSTAINED_VOWEL');
    assert.equal(shimmerRow.validityStatus, 'N/A');
    assert.equal(hnrRow.validityStatus, 'N/A');
    assert.equal(cppsRow.validityStatus, 'VALIDA');
    assert.equal(cppsRow.delta.valid, true);

    // En falla dura real de señal (CLIPPING), sigue bloqueando incluso en Modo Habla
    const clippedPost = makeSpeechSnap('02_Con_Disartria_Alteraciones/UA-Speech/Mujeres/F02/F02_B1_C10_M2.wav', 'F02', 188, 7.6);
    clippedPost.quality.clippingRatio = 0.03;
    const blocked = buildComparisonSummary(base, clippedPost, { allowInterSubjectReference: true });
    assert.equal(blocked.overallResult.conclusive, false);
    assert.equal(blocked.overallResult.blockingReason, 'CLIPPING');
  });
});

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = 'https://eruoicmutbnabcdnlnih.supabase.co';
const SUPABASE_KEY = 'sb_publishable__gVpaJqIenNHnQkLl9awIA_fi-vQZ5k';
const BUCKET = 'voice-recordings';
const STORAGE_KEY = 'voiceParticipantSession';
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
});

const $ = (id) => document.getElementById(id);
const screen = $('participant-screen');
const form = $('participant-form');
const message = $('participant-message');
const submit = $('participant-submit');
let participant = null;
let activeRecordingPromise = null;
let latestAnalyzedRecordingId = null;

export function beginVoiceCaptureSession() {
  activeRecordingPromise = null;
  latestAnalyzedRecordingId = null;
  $('participant-send-report')?.classList.remove('visible');
}

function showMessage(text, error = false) {
  if (message) {
    message.textContent = text;
    message.style.color = error ? '#ff6ba9' : '#00ff9d';
  }
  const sendStatus = $('participant-send-status');
  if (sendStatus) {
    sendStatus.textContent = text;
    sendStatus.style.color = error ? '#ff6ba9' : '#00ff9d';
    sendStatus.style.display = text ? 'block' : 'none';
  }
}
function setReady(value) {
  document.body.classList.toggle('participant-ready', Boolean(value));
  if (screen) screen.hidden = Boolean(value);
  const bar = $('participant-session-bar');
  if (bar) bar.hidden = !value;
}
function restoreParticipant() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (saved?.id && saved?.full_name) participant = saved;
  } catch { sessionStorage.removeItem(STORAGE_KEY); }
  if (participant) {
    $('participant-session-label').textContent = participant.full_name.toUpperCase();
    setReady(true);
  } else setReady(false);
}
function encodeWav(samples, sampleRate) {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeText = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeText(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true);
  writeText(8, 'WAVE'); writeText(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true); view.setUint16(34, 16, true);
  writeText(36, 'data'); view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const sample = Math.max(-1, Math.min(1, Number(samples[i]) || 0));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

async function registerParticipant(data) {
  const { data: result, error } = await supabase.rpc('register_voice_participant', {
    p_full_name: data.full_name,
    p_age: data.age,
    p_sex: data.sex,
    p_email: data.email || null,
    p_email_consent: data.email_consent,
    p_audio_storage_consent: true
  });
  if (error) throw error;
  const id = typeof result === 'string' ? result : (result?.id || result?.participant_id || result?.[0]?.id);
  if (!id) throw new Error('El servidor no devolvió el identificador del participante.');
  participant = { id, full_name: data.full_name, age: data.age, sex: data.sex, email: data.email || null, email_consent: data.email_consent };
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(participant));
  $('participant-session-label').textContent = participant.full_name.toUpperCase();
  setReady(true);
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  const age = Number($('participant-age').value);
  if (!Number.isInteger(age) || age < 18 || age > 120) {
    showMessage('El registro está habilitado para mayores de edad (18 años o más).', true);
    return;
  }
  const emailConsent = $('participant-email-consent')?.checked === true;
  const email = $('participant-email').value.trim();
  if (emailConsent && !email) {
    showMessage('Para recibir resultados por correo, ingresa primero una dirección válida.', true);
    $('participant-email').focus();
    return;
  }
  if (!$('participant-consent').checked) {
    showMessage('Debes aceptar el consentimiento para continuar.', true);
    return;
  }
  const data = {
    full_name: $('participant-name').value.trim(),
    age,
    sex: $('participant-sex').value,
    email,
    email_consent: emailConsent
  };
  if (data.full_name.length < 3) { showMessage('Ingresa tu nombre y apellidos.', true); return; }
  submit.disabled = true;
  showMessage('Registrando participante…');
  try {
    await registerParticipant(data);
    showMessage('');
  } catch (error) {
    showMessage(error?.message || 'No fue posible registrar al participante.', true);
  } finally { submit.disabled = false; }
});

$('participant-change')?.addEventListener('click', () => {
  if (!confirm('¿Deseas cerrar esta sesión de participante? Las grabaciones ya guardadas permanecerán almacenadas.')) return;
  participant = null;
  activeRecordingPromise = null;
  latestAnalyzedRecordingId = null;
  sessionStorage.removeItem(STORAGE_KEY);
  location.reload();
});

export async function persistMicrophoneRecording(audioBuffer, durationSeconds) {
  if (!participant?.id || !audioBuffer || !audioBuffer.recordedSamples) return null;
  if (activeRecordingPromise) return activeRecordingPromise;
  activeRecordingPromise = (async () => {
    const slice = audioBuffer.getRawSlice(0, durationSeconds);
    const wav = encodeWav(slice.samples, audioBuffer.sampleRate);
    const recordingId = crypto.randomUUID();
    const path = `${participant.id}/${recordingId}/original.wav`;
    const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, wav, {
      contentType: 'audio/wav', upsert: false
    });
    if (uploadError) throw uploadError;
    const { data: saved, error: saveError } = await supabase.rpc('save_voice_recording', {
      p_participant_id: participant.id,
      p_audio_path: path,
      p_audio_mime_type: 'audio/wav',
      p_audio_size_bytes: wav.size,
      p_duration_seconds: durationSeconds,
      p_sample_rate: audioBuffer.sampleRate,
      p_channels: 1,
      p_analysis: {}
    });
    if (saveError) {
      await supabase.storage.from(BUCKET).remove([path]);
      throw saveError;
    }
    const id = typeof saved === 'string' ? saved : (saved?.id || saved?.recording_id || saved?.[0]?.id);
    if (!id) throw new Error('El audio se subió, pero no se recibió el identificador de grabación.');
    return { id, path, durationSeconds, sampleRate: audioBuffer.sampleRate };
  })();
  try { return await activeRecordingPromise; }
  catch (error) { activeRecordingPromise = null; throw error; }
}

export async function persistRecordingAnalysis(analysis) {
  if (!participant?.id || !analysis) return null;
  const recording = await activeRecordingPromise;
  if (!recording?.id) return null;
  const safeAnalysis = JSON.parse(JSON.stringify(analysis));
  const { error } = await supabase.rpc('update_voice_recording_analysis', {
    p_recording_id: recording.id,
    p_analysis: safeAnalysis,
    p_duration_seconds: recording.durationSeconds,
    p_sample_rate: recording.sampleRate,
    p_channels: 1
  });
  if (error) throw error;
  latestAnalyzedRecordingId = recording.id;
  const sendButton = $('participant-send-report');
  if (sendButton && participant.email && participant.email_consent) sendButton.classList.add('visible');
  return recording.id;
}

$('participant-send-report')?.addEventListener('click', async () => {
  const button = $('participant-send-report');
  if (!participant?.email || !participant?.email_consent || !latestAnalyzedRecordingId) {
    showMessage('No hay resultados listos o no autorizaste el envío por correo.', true);
    return;
  }
  button.disabled = true;
  button.textContent = 'ENVIANDO…';
  showMessage('Enviando tus resultados al correo registrado…');
  try {
    const { data, error } = await supabase.functions.invoke('send-voice-report', {
      body: { action: 'send_report', recording_id: latestAnalyzedRecordingId }
    });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.message || 'No se pudo confirmar el envío.');
    showMessage(`Resultados enviados a ${participant.email}. Tu evaluación permanece almacenada.`, false);
    button.textContent = 'RESULTADOS ENVIADOS';
    button.classList.remove('visible');
  } catch (error) {
    console.error('[Correo] Error de envío:', error);
    let userMessage = 'No se pudo enviar el correo. Tus datos siguen guardados.';
    try {
      const response = error?.context;
      if (response && typeof response.clone === 'function') {
        const payload = await response.clone().json();
        if (payload?.message) userMessage = payload.message;
      } else if (error?.message) {
        userMessage = error.message;
      }
    } catch {
      if (error?.message) userMessage = error.message;
    }
    showMessage(userMessage, true);
    button.textContent = 'REINTENTAR ENVÍO';
    button.disabled = false;
  }
});

restoreParticipant();

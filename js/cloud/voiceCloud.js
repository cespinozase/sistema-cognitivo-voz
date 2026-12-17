import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, CLOUD_CONFIGURED } from './config.js';

const BUCKET = 'voice-recordings';

function toPlain(value) {
  return JSON.parse(JSON.stringify(value ?? null, (_key, item) =>
    ArrayBuffer.isView(item) ? Array.from(item) : item
  ));
}

function makeWav(samples, sampleRate) {
  const pcm = samples instanceof Float32Array ? samples : Float32Array.from(samples || []);
  if (!pcm.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error('No hay audio PCM válido para almacenar.');
  }
  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  const write = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  write(0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true);
  write(8, 'WAVE'); write(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const sample = Math.max(-1, Math.min(1, Number(pcm[i]) || 0));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export function createVoiceCloud() {
  if (!CLOUD_CONFIGURED) {
    return {
      configured: false, client: null,
      getUser: async () => null,
      onAuthChange: () => () => {},
      signUp: async () => { throw new Error('Falta configurar Supabase.'); },
      signIn: async () => { throw new Error('Falta configurar Supabase.'); },
      signOut: async () => {},
      saveRecording: async () => { throw new Error('Falta configurar Supabase.'); },
      listRecordings: async () => []
    };
  }

  const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
  });

  return {
    configured: true, client,
    async getUser() {
      const { data, error } = await client.auth.getUser();
      if (error) throw error;
      return data.user || null;
    },
    onAuthChange(callback) {
      const { data } = client.auth.onAuthStateChange((_event, session) => callback(session?.user || null));
      return () => data.subscription.unsubscribe();
    },
    async signUp(email, password, displayName) {
      const { data, error } = await client.auth.signUp({
        email, password, options: { data: { display_name: displayName || '' } }
      });
      if (error) throw error;
      return data;
    },
    async signIn(email, password) {
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      return data;
    },
    async signOut() {
      const { error } = await client.auth.signOut();
      if (error) throw error;
    },
    async saveRecording({ canonicalAudio, snapshot, durationSeconds, sourceType }) {
      const user = await this.getUser();
      if (!user) return { saved: false, reason: 'NO_AUTH' };
      const samples = canonicalAudio?.samples?.workingMono;
      const sampleRate = Number(canonicalAudio?.sampleRate || canonicalAudio?.originalSampleRate);
      if (!samples || !sampleRate) throw new Error('No se encontró el audio PCM canónico.');
      const wav = makeWav(samples, sampleRate);
      const id = crypto.randomUUID();
      const storagePath = user.id + '/' + id + '.wav';
      const { error: uploadError } = await client.storage.from(BUCKET).upload(storagePath, wav, {
        contentType: 'audio/wav', upsert: false
      });
      if (uploadError) throw uploadError;

      // Persistir solo los resultados interpretables; excluir buffers FFT/STFT y arrays de alta densidad.
      const safeSnapshot = {
        metrics: toPlain(snapshot?.metrics || {}),
        perturbation: toPlain(snapshot?.perturbation || {}),
        formants: toPlain(snapshot?.formants || {}),
        quality: toPlain(snapshot?.quality || {}),
        provenance: toPlain(snapshot?.provenance || {}),
        sampleRate: Number(snapshot?.sampleRate) || sampleRate,
        analyzedAt: snapshot?.analyzedAt || new Date().toISOString()
      };
      const row = {
        id, user_id: user.id, storage_path: storagePath,
        recorded_at: canonicalAudio?.metadata?.recordedAt || new Date().toISOString(),
        duration_seconds: Number(durationSeconds) || Number(canonicalAudio?.durationSeconds) || 0,
        sample_rate: sampleRate,
        source_type: String(sourceType || canonicalAudio?.sourceType || 'unknown'),
        metrics: safeSnapshot?.metrics || {},
        snapshot: safeSnapshot
      };
      const { data, error } = await client.from('voice_records').insert(row).select('id').single();
      if (error) {
        await client.storage.from(BUCKET).remove([storagePath]);
        throw error;
      }
      return { saved: true, id: data.id };
    },
    async listRecordings(days = 30) {
      const user = await this.getUser();
      if (!user) return [];
      const since = new Date(Date.now() - Math.max(1, Number(days) || 30) * 86400000).toISOString();
      const { data, error } = await client.from('voice_records')
        .select('id, recorded_at, duration_seconds, sample_rate, source_type, metrics, snapshot')
        .gte('recorded_at', since).order('recorded_at', { ascending: true }).limit(500);
      if (error) throw error;
      return data || [];
    }
  };
}

export function mountVoiceAccount(cloud) {
  const host = document.querySelector('.top-bar__right');
  if (!host) return { refresh: () => {}, notifySaved: () => {} };
  const button = document.createElement('button');
  button.type = 'button'; button.id = 'voice-account-open';
  button.textContent = 'MI CUENTA';
  button.style.cssText = 'border:1px solid #00f0ff66;background:#08121a;color:#00f0ff;padding:6px 10px;border-radius:3px;font:600 10px Consolas,monospace;cursor:pointer;white-space:nowrap';
  host.append(button);

  const overlay = document.createElement('div');
  overlay.id = 'voice-account-modal';
  overlay.hidden = true;
  overlay.innerHTML = `
    <div class="vc-card" role="dialog" aria-modal="true" aria-labelledby="vc-title">
      <button class="vc-close" type="button" aria-label="Cerrar">×</button>
      <div class="vc-kicker">SISTEMA COGNITIVO · PERFIL PERSONAL</div>
      <h2 id="vc-title">MI CUENTA</h2>
      <div class="vc-auth" id="vc-auth">
        <div class="vc-tabs"><button type="button" data-mode="login" class="active">INICIAR SESIÓN</button><button type="button" data-mode="signup">CREAR CUENTA</button></div>
        <label id="vc-name-wrap" hidden>Nombre<input id="vc-name" autocomplete="name" maxlength="80"></label>
        <label>Correo electrónico<input id="vc-email" type="email" autocomplete="email" required></label>
        <label>Contraseña<input id="vc-password" type="password" autocomplete="current-password" minlength="8" required></label>
        <button class="vc-primary" id="vc-submit" type="button">ENTRAR</button>
        <label class="vc-consent"><input id="vc-consent-auth" type="checkbox"> Autorizo guardar mis grabaciones de voz y resultados acústicos en mi cuenta privada para consultar mi progresión. Puedo retirar mi consentimiento.</label><p class="vc-note" id="vc-auth-note">El almacenamiento en la nube solo se activa con esta autorización.</p>
      </div>
      <div id="vc-user" hidden>
        <div class="vc-userline"><span id="vc-user-email"></span><button id="vc-logout" type="button">CERRAR SESIÓN</button></div>
        <label class="vc-consent"><input id="vc-consent-user" type="checkbox"> Autorizo guardar mis grabaciones y resultados para el seguimiento personal.</label><h3>MI PROGRESIÓN</h3>
        <div class="vc-periods"><button data-days="7">7 DÍAS</button><button data-days="14">14 DÍAS</button><button data-days="30" class="active">1 MES</button><button data-days="90">3 MESES</button></div>
        <div class="vc-summary" id="vc-summary">Cargando historial…</div>
        <div class="vc-chart-wrap"><canvas id="vc-chart" width="720" height="220"></canvas></div>
        <div class="vc-records" id="vc-records"></div>
        <p class="vc-note">La gráfica muestra la evolución de los parámetros disponibles en tus análisis. No constituye un diagnóstico médico.</p>
      </div>
      <div class="vc-status" id="vc-status" role="status"></div>
    </div>`;
  document.body.append(overlay);

  const style = document.createElement('style');
  style.textContent = `
    #voice-account-modal{position:fixed;inset:0;z-index:9999;background:#02040ddd;display:grid;place-items:center;padding:16px;font:12px "Segoe UI",sans-serif;color:#e2ecf8}
    #voice-account-modal[hidden]{display:none}.vc-card{position:relative;width:min(620px,96vw);max-height:90vh;overflow:auto;background:#0b0f1e;border:1px solid #00f0ff66;box-shadow:0 20px 80px #000;padding:22px}
    .vc-close{position:absolute;right:14px;top:10px;background:none;border:0;color:#00f0ff;font-size:25px;cursor:pointer}.vc-kicker{color:#00f0ff;font:10px Consolas,monospace;letter-spacing:2px}
    .vc-card h2{color:#00f0ff;margin:9px 0 18px;font-size:19px}.vc-card h3{color:#00f0ff;margin:22px 0 12px;font:700 12px Consolas,monospace}
    .vc-card label{display:block;color:#9aabc3;margin:12px 0}.vc-card input{display:block;width:100%;margin-top:6px;padding:10px;background:#050914;border:1px solid #26364e;color:#fff;outline-color:#00f0ff}
    .vc-tabs,.vc-periods{display:flex;gap:6px;margin:12px 0}.vc-tabs button,.vc-periods button,.vc-userline button{background:#101a2c;border:1px solid #30425d;color:#9aabc3;padding:8px;cursor:pointer}
    .vc-tabs button.active,.vc-periods button.active{border-color:#00f0ff;color:#00f0ff}.vc-primary{width:100%;padding:11px;background:#06303a;border:1px solid #00f0ff;color:#00f0ff;font-weight:700;cursor:pointer}
    .vc-consent{display:flex!important;align-items:flex-start;gap:8px;color:#aebed2!important;font-size:11px!important;line-height:1.5}.vc-consent input{width:auto!important;margin:2px 0 0!important;accent-color:#00f0ff}.vc-note{color:#75869e;font-size:11px;line-height:1.5;margin-top:12px}.vc-status{min-height:18px;color:#00ff9d;margin-top:10px}.vc-userline{display:flex;justify-content:space-between;gap:8px;align-items:center;color:#b7c8dc;overflow-wrap:anywhere}
    .vc-summary{color:#b9c9dc;padding:10px;background:#070c18;border:1px solid #20304a}.vc-chart-wrap{height:190px;background:#060a14;margin-top:10px;border:1px solid #1b2b42}.vc-chart-wrap canvas{width:100%;height:100%}
    .vc-records{max-height:190px;overflow:auto;margin-top:10px}.vc-record{display:flex;justify-content:space-between;padding:8px;border-bottom:1px solid #1d2a40;color:#b7c8dc}.vc-record small{color:#7487a2}
  `;
  document.head.append(style);

  const $ = (id) => overlay.querySelector('#' + id);
  let mode = 'login', currentDays = 30, records = [];
  const consentSaved = localStorage.getItem('voice-cloud-consent') === 'accepted';
  $('vc-consent-auth').checked = consentSaved;
  $('vc-consent-user').checked = consentSaved;
  function syncConsent(checked) {
    localStorage.setItem('voice-cloud-consent', checked ? 'accepted' : 'declined');
    $('vc-consent-auth').checked = checked;
    $('vc-consent-user').checked = checked;
  }
  $('vc-consent-auth').addEventListener('change', e => syncConsent(e.target.checked));
  $('vc-consent-user').addEventListener('change', e => syncConsent(e.target.checked));
  const status = (message, bad = false) => { $('vc-status').textContent = message || ''; $('vc-status').style.color = bad ? '#ff6b9d' : '#00ff9d'; };
  const signedIn = (user) => {
    $('vc-auth').hidden = Boolean(user);
    $('vc-user').hidden = !user;
    $('vc-user-email').textContent = user?.email || '';
    button.textContent = user ? 'MI PROGRESIÓN' : 'INICIAR SESIÓN';
  };
  function drawChart() {
    const canvas = $('vc-chart'), ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#24344d'; ctx.lineWidth = 1;
    for (let y=30;y<210;y+=45) { ctx.beginPath();ctx.moveTo(35,y);ctx.lineTo(700,y);ctx.stroke(); }
    const points = records.map((r) => Number(r.metrics?.cppsDb ?? r.snapshot?.perturbation?.cppsDb)).filter(Number.isFinite);
    if (!points.length) { ctx.fillStyle='#8b9bb4';ctx.font='14px sans-serif';ctx.fillText('Aún no hay mediciones CPPS suficientes',45,110);return; }
    const min=Math.min(...points), max=Math.max(...points), span=max-min || 1;
    ctx.strokeStyle='#00f0ff';ctx.fillStyle='#00f0ff';ctx.lineWidth=2;ctx.beginPath();
    points.forEach((v,i)=>{const x=45+(i/Math.max(1,points.length-1))*640;const y=185-((v-min)/span)*145;i?ctx.lineTo(x,y):ctx.moveTo(x,y);});
    ctx.stroke();points.forEach((v,i)=>{const x=45+(i/Math.max(1,points.length-1))*640;const y=185-((v-min)/span)*145;ctx.beginPath();ctx.arc(x,y,4,0,Math.PI*2);ctx.fill();});
  }
  async function loadHistory() {
    try {
      records = await cloud.listRecordings(currentDays);
      $('vc-summary').textContent = records.length + ' registros en los últimos ' + currentDays + ' días. La línea representa CPPS cuando está disponible.';
      $('vc-records').innerHTML = records.slice().reverse().map(r => `<div class="vc-record"><span>${new Date(r.recorded_at).toLocaleString('es-PE')}</span><small>${Number(r.duration_seconds).toFixed(1)} s · ${r.source_type}</small></div>`).join('') || '<div class="vc-record">Todavía no tienes grabaciones guardadas.</div>';
      drawChart();
    } catch (error) { status(error.message || 'No se pudo cargar el historial.', true); }
  }
  button.addEventListener('click', async () => {
    overlay.hidden = false; status('');
    try { const user = await cloud.getUser(); signedIn(user); if (user) await loadHistory(); }
    catch (error) { status(error.message, true); }
  });
  overlay.querySelector('.vc-close').addEventListener('click', () => { overlay.hidden = true; });
  overlay.addEventListener('click', (event) => { if (event.target === overlay) overlay.hidden = true; });
  overlay.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => {
    mode=b.dataset.mode; overlay.querySelectorAll('[data-mode]').forEach(x=>x.classList.toggle('active',x===b));
    $('vc-name-wrap').hidden=mode!=='signup'; $('vc-submit').textContent=mode==='signup'?'CREAR CUENTA':'ENTRAR';
    $('vc-password').autocomplete=mode==='signup'?'new-password':'current-password';
  }));
  $('vc-submit').addEventListener('click', async () => {
    const email=$('vc-email').value.trim(), password=$('vc-password').value;
    if (!email || password.length<8) { status('Ingresa un correo válido y una contraseña de al menos 8 caracteres.',true);return; }
    $('vc-submit').disabled=true;status('Conectando…');
    try {
      if (mode==='signup') {
        const data=await cloud.signUp(email,password,$('vc-name').value.trim());
        if (!data.session) { status('Cuenta creada. Revisa tu correo para confirmar y luego inicia sesión.');return; }
      } else await cloud.signIn(email,password);
      signedIn(await cloud.getUser()); await loadHistory(); status('Sesión iniciada correctamente.');
    } catch(error) { status(error.message || 'No se pudo iniciar sesión.',true); }
    finally { $('vc-submit').disabled=false; }
  });
  $('vc-logout').addEventListener('click', async()=>{try{await cloud.signOut();signedIn(null);status('Sesión cerrada.');}catch(e){status(e.message,true);}});
  overlay.querySelectorAll('[data-days]').forEach(b=>b.addEventListener('click',async()=>{currentDays=Number(b.dataset.days);overlay.querySelectorAll('[data-days]').forEach(x=>x.classList.toggle('active',x===b));await loadHistory();}));
  cloud.onAuthChange(user => { signedIn(user); if (user && !overlay.hidden) loadHistory(); });
  return {
    refresh: async () => { try { signedIn(await cloud.getUser()); } catch {} },
    notifySaved: async () => { if (!overlay.hidden && !$('vc-user').hidden) await loadHistory(); }
  };
}

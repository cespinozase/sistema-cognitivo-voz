import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const SUPABASE_URL='https://eruoicmutbnabcdnlnih.supabase.co';
const KEY='sb_publishable__gVpaJqIenNHnQkLl9awIA_fi-vQZ5k';
const supabase=createClient(SUPABASE_URL,KEY);
const $=id=>document.getElementById(id);
function message(text,error=false){$('message').textContent=text;$('message').style.color=error?'#ff6ba9':'#00ff9d';}
function date(v){return v?new Date(v).toLocaleString('es-PE'):'—';}
function downloadJson(data,name){const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=window.URL.createObjectURL(blob);a.download=name;a.click();window.URL.revokeObjectURL(a.href);}
async function loadDashboard(){
 const {data:{session}}=await supabase.auth.getSession();
 if(!session){$('login').hidden=false;$('dashboard').hidden=true;return;}
 $('login').hidden=true;$('dashboard').hidden=false;$('who').textContent=session.user.email;
 $('summary').textContent='Consultando registros privados…';
 const {data,error}=await supabase.functions.invoke('send-voice-report',{body:{action:'admin_data'}});
 if(error||!data?.success){$('summary').textContent=data?.message||error?.message||'No se pudo cargar el panel.';return;}
 const gmailInfo=data.gmail||null;
 const gmailStatusEl=$('gmail-status'), gmailBtn=$('gmail-auth-btn');
 if(gmailStatusEl&&gmailInfo){
  gmailStatusEl.textContent=gmailInfo.authorized?`· Gmail autorizado (${gmailInfo.sender_email})`:(gmailInfo.configured?`· Gmail pendiente (${gmailInfo.sender_email}) · Resend respaldo`:'· Correo vía Resend');
  gmailStatusEl.style.color=gmailInfo.authorized?'#00ff9d':'#ffd666';
 }
 if(gmailBtn&&gmailInfo){
  gmailBtn.hidden=!gmailInfo.configured;
  gmailBtn.textContent=gmailInfo.authorized?'REAUTORIZAR GMAIL':'AUTORIZAR GMAIL';
 }
 const participants=data.participants||[], recordings=data.recordings||[];
 $('summary').textContent=participants.length+' participantes · '+recordings.length+' grabaciones almacenadas';
 const byId=new Map(participants.map(p=>[p.id,p]));
 $('participants').replaceChildren();
 for(const p of participants){const tr=document.createElement('tr');[p.full_name,p.age,p.sex,p.email||'—',date(p.created_at)].forEach(v=>{const td=document.createElement('td');td.textContent=String(v??'—');tr.append(td);});$('participants').append(tr);}
 $('recordings').replaceChildren();
 for(const r of recordings){
  const p=byId.get(r.participant_id)||{};const tr=document.createElement('tr');
  const name=document.createElement('td');name.textContent=p.full_name||'Participante';tr.append(name);
  const d=document.createElement('td');d.textContent=date(r.recorded_at);tr.append(d);
  const dur=document.createElement('td');dur.textContent=Number(r.duration_seconds||0).toFixed(2)+' s';tr.append(dur);
  const audio=document.createElement('td');if(r.audio_url){const a=document.createElement('a');a.href=r.audio_url;a.target='_blank';a.rel='noopener';a.textContent='Escuchar / abrir';audio.append(a);}else audio.textContent='No disponible';tr.append(audio);
  const result=document.createElement('td');const pre=document.createElement('pre');pre.textContent=JSON.stringify(r.analysis||{},null,2);result.append(pre);const dl=document.createElement('button');dl.textContent='DESCARGAR JSON';dl.addEventListener('click',()=>downloadJson({participant:p,recording:r},'evaluacion-'+r.id+'.json'));result.append(dl);tr.append(result);
  const sent=document.createElement('td');const prov=r.report_delivery_provider?` (${r.report_delivery_provider})`:'';sent.textContent=r.report_sent_at?'Enviado '+date(r.report_sent_at)+prov:'No enviado';tr.append(sent);
  $('recordings').append(tr);
 }
}
$('login-btn').addEventListener('click',async()=>{const email=$('email').value.trim().toLowerCase();if(email!=='cespinozase@gmail.com'){message('Este panel solo admite el correo autorizado.',true);return;}$('login-btn').disabled=true;message('Solicitando enlace de acceso…');try{const {error}=await supabase.auth.signInWithOtp({email,options:{emailRedirectTo:location.href,shouldCreateUser:true}});if(error)throw error;message('Enlace enviado. Revisa tu correo y abre el enlace desde este mismo navegador.');}catch(e){message(e.message||'No se pudo enviar el enlace.',true);}finally{$('login-btn').disabled=false;}});
$('gmail-auth-btn')?.addEventListener('click',async()=>{const btn=$('gmail-auth-btn');btn.disabled=true;$('summary').textContent='Generando enlace oficial de autorización de Google…';try{const {data,error}=await supabase.functions.invoke('send-voice-report',{body:{action:'gmail_oauth_start'}});if(error||!data?.success||!data?.auth_url)throw new Error(data?.message||error?.message||'No se pudo iniciar la autorización de Gmail.');window.open(data.auth_url,'_blank','noopener');$('summary').textContent='Se abrió la pantalla oficial de Google. Tras aprobar cespinozase@gmail.com, pulsa ACTUALIZAR.';}catch(e){$('summary').textContent=e.message||'Error al iniciar autorización de Gmail.';}finally{btn.disabled=false;}});
$('refresh').addEventListener('click',loadDashboard);
$('logout').addEventListener('click',async()=>{await supabase.auth.signOut();location.reload();});
supabase.auth.onAuthStateChange((_event,session)=>{if(session)loadDashboard();});
loadDashboard();

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const SUPABASE_URL = 'https://eruoicmutbnabcdnlnih.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable__gVpaJqIenNHnQkLl9awIA_fi-vQZ5k';
const APP_URL = 'https://cespinozase.github.io/sistema-cognitivo-voz/';
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
const $ = (id) => document.getElementById(id);
const form = $('auth-form'), recoveryForm = $('auth-recovery-form'), message = $('auth-message');
const loginButton = $('auth-login'), registerButton = $('auth-register'), resetButton = $('auth-reset'), screen = $('auth-screen');
let recoveryPending = new URLSearchParams(location.hash.slice(1)).get('type') === 'recovery';
function showMessage(text, isError = false) { message.textContent = text; message.style.color = isError ? '#ff6ba9' : '#00ff9d'; }
function setBusy(busy) { loginButton.disabled = registerButton.disabled = resetButton.disabled = $('auth-update-password').disabled = busy; }
function showRecoveryForm() { recoveryPending = true; form.hidden = true; recoveryForm.hidden = false; screen.hidden = false; document.body.classList.remove('auth-ready'); showMessage('Enlace válido. Define tu nueva contraseña.'); }
function showAuthenticated(session) {
  const authenticated = Boolean(session) && !recoveryPending;
  document.body.classList.toggle('auth-ready', authenticated); screen.hidden = authenticated;
  $('auth-user-label').textContent = session?.user?.email || '';
  if (authenticated) showMessage('');
}
form.addEventListener('submit', async (event) => {
  event.preventDefault(); setBusy(true); showMessage('Verificando credenciales…');
  try { const { error } = await supabase.auth.signInWithPassword({ email: $('auth-email').value.trim(), password: $('auth-password').value }); if (error) throw error; }
  catch (error) { showMessage(error.message || 'No fue posible iniciar sesión.', true); } finally { setBusy(false); }
});
registerButton.addEventListener('click', async () => {
  const email = $('auth-email').value.trim(), password = $('auth-password').value;
  if (!email || password.length < 6) { showMessage('Ingresa un correo válido y una contraseña de al menos 6 caracteres.', true); return; }
  setBusy(true); showMessage('Creando cuenta…');
  try { const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: APP_URL } }); if (error) throw error; showMessage(data.session ? 'Cuenta creada. Sesión iniciada.' : 'Cuenta creada. Revisa tu correo para confirmar el registro.'); }
  catch (error) { showMessage(error.message || 'No se pudo crear la cuenta.', true); } finally { setBusy(false); }
});
resetButton.addEventListener('click', async () => {
  const email = $('auth-email').value.trim(); if (!email) { showMessage('Escribe primero tu correo electrónico.', true); return; }
  setBusy(true); showMessage('Solicitando recuperación…');
  try { const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: APP_URL }); if (error) throw error; showMessage('Solicitud enviada. Abre el correo y continúa desde este sitio.'); }
  catch (error) { showMessage(error.message || 'No se pudo solicitar la recuperación.', true); } finally { setBusy(false); }
});
recoveryForm.addEventListener('submit', async (event) => {
  event.preventDefault(); const password = $('auth-new-password').value, confirm = $('auth-confirm-password').value;
  if (password.length < 8) { showMessage('La contraseña debe tener al menos 8 caracteres.', true); return; }
  if (password !== confirm) { showMessage('Las contraseñas no coinciden.', true); return; }
  setBusy(true); showMessage('Actualizando contraseña…');
  try {
    const { error } = await supabase.auth.updateUser({ password }); if (error) throw error;
    recoveryPending = false; await supabase.auth.signOut(); recoveryForm.hidden = true; form.hidden = false; $('auth-password').value = '';
    history.replaceState(null, document.title, APP_URL); showMessage('Contraseña actualizada. Ya puedes iniciar sesión.');
  } catch (error) { showMessage(error.message || 'No se pudo actualizar la contraseña. Solicita un nuevo enlace.', true); }
  finally { setBusy(false); }
});
$('auth-signout').addEventListener('click', async () => { const { error } = await supabase.auth.signOut(); if (error) showMessage(error.message, true); });
supabase.auth.onAuthStateChange((event, session) => { if (event === 'PASSWORD_RECOVERY') showRecoveryForm(); else showAuthenticated(session); });
const { data: { session } } = await supabase.auth.getSession();
if (recoveryPending && session) showRecoveryForm(); else showAuthenticated(session);
window.supabaseAuth = supabase;

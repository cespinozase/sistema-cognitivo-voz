import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = 'https://eruoicmutbnabcdnlnih.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable__gVpaJqIenNHnQkLl9awIA_fi-vQZ5k';
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

const $ = (id) => document.getElementById(id);
const form = $('auth-form');
const message = $('auth-message');
const loginButton = $('auth-login');
const registerButton = $('auth-register');
const resetButton = $('auth-reset');
const screen = $('auth-screen');

function showMessage(text, isError = false) {
  message.textContent = text;
  message.style.color = isError ? '#ff6ba9' : '#00ff9d';
}
function setBusy(busy) {
  loginButton.disabled = busy;
  registerButton.disabled = busy;
  resetButton.disabled = busy;
}
function showAuthenticated(session) {
  document.body.classList.toggle('auth-ready', Boolean(session));
  screen.hidden = Boolean(session);
  $('auth-user-label').textContent = session?.user?.email || '';
  if (session) showMessage('');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  setBusy(true);
  showMessage('Verificando credenciales…');
  try {
    const { error } = await supabase.auth.signInWithPassword({
      email: $('auth-email').value.trim(),
      password: $('auth-password').value
    });
    if (error) throw error;
  } catch (error) {
    showMessage(error.message || 'No fue posible iniciar sesión.', true);
  } finally { setBusy(false); }
});

registerButton.addEventListener('click', async () => {
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  if (!email || password.length < 6) {
    showMessage('Ingresa un correo válido y una contraseña de al menos 6 caracteres.', true);
    return;
  }
  setBusy(true); showMessage('Creando cuenta…');
  try {
    const { data, error } = await supabase.auth.signUp({
      email, password,
      options: { emailRedirectTo: window.location.href.split('#')[0] }
    });
    if (error) throw error;
    showMessage(data.session
      ? 'Cuenta creada. Sesión iniciada.'
      : 'Cuenta creada. Revisa tu correo para confirmar el registro.');
  } catch (error) { showMessage(error.message || 'No se pudo crear la cuenta.', true); }
  finally { setBusy(false); }
});

resetButton.addEventListener('click', async () => {
  const email = $('auth-email').value.trim();
  if (!email) { showMessage('Escribe primero tu correo electrónico.', true); return; }
  setBusy(true); showMessage('Solicitando recuperación…');
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.href.split('#')[0]
    });
    if (error) throw error;
    showMessage('Si el correo está registrado, recibirás instrucciones para restablecer la contraseña.');
  } catch (error) { showMessage(error.message || 'No se pudo solicitar la recuperación.', true); }
  finally { setBusy(false); }
});

$('auth-signout').addEventListener('click', async () => {
  const { error } = await supabase.auth.signOut();
  if (error) showMessage(error.message, true);
});

supabase.auth.onAuthStateChange((_event, session) => showAuthenticated(session));
const { data: { session } } = await supabase.auth.getSession();
showAuthenticated(session);

// Permite que otros módulos de la aplicación consulten el cliente autenticado.
window.supabaseAuth = supabase;

/**
 * Configuración pública de Supabase para el cliente web.
 * Sustituir los valores después de crear el proyecto Supabase.
 * La publishable/anon key puede exponerse en el navegador SOLO con RLS correcto.
 * NUNCA colocar aquí una secret key ni service_role.
 */
export const SUPABASE_URL = 'https://TU-PROYECTO.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'TU_PUBLISHABLE_KEY';
export const CLOUD_CONFIGURED =
  !SUPABASE_URL.includes('TU-PROYECTO') &&
  !SUPABASE_PUBLISHABLE_KEY.includes('TU_PUBLISHABLE_KEY');

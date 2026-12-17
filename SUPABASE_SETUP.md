# Activación de cuentas e historial de voz (Supabase)

La integración se prepara en la rama `feature/cuentas-historial-progresion`.
No se publica a `main` hasta configurar y probar Supabase.

## 1. Crear el proyecto
Crea un proyecto en Supabase y copia Project URL y la Publishable key (o la anon key heredada).

## 2. Crear tablas y almacenamiento
En Supabase → SQL Editor, ejecuta el contenido de `supabase/schema.sql`.
El bucket `voice-recordings` queda privado. RLS limita filas y archivos a su propietario.
En Authentication → URL Configuration, agrega el dominio de GitHub Pages como Site URL y Redirect URL.

## 3. Configurar el cliente
Edita `js/cloud/config.js`:
- SUPABASE_URL: URL del proyecto.
- SUPABASE_PUBLISHABLE_KEY: publishable/anon key.

Estas claves públicas solo son seguras con las políticas RLS del SQL aplicadas. Nunca uses service_role ni una secret key en JavaScript del navegador.

## 4. Funcionamiento
- El botón MI CUENTA permite crear cuenta e iniciar/cerrar sesión.
- Se requiere marcar el consentimiento explícito antes de almacenar voz y análisis en la nube.
- Después de un análisis, se sube el audio PCM canónico convertido a WAV y el snapshot acústico.
- MI PROGRESIÓN permite consultar 7, 14, 30 y 90 días.
- Cada usuario consulta únicamente sus propios registros gracias a RLS y las políticas del bucket.
- Si falla la red, el análisis sigue disponible en la sesión local; se informa del fallo, pero no se afirma que quedó sincronizado.

## 5. Privacidad y límites
La voz y sus derivados pueden ser datos personales sensibles. Antes de abrir el servicio a terceros, publica aviso de privacidad, finalidad, plazo de conservación, procedimiento de eliminación y canal de contacto. Solicita consentimiento informado y permite retirarlo. No usar este seguimiento como diagnóstico clínico.

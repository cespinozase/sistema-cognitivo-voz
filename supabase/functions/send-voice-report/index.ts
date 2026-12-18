import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const htmlPage = (title: string, message: string, ok = true, status = 200) =>
  new Response(
    `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>${escapeHtml(title)}</title></head>` +
      `<body style="font-family:Arial,sans-serif;background:#0b0f1e;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px">` +
      `<div style="max-width:520px;background:#11182c;border:1px solid ${ok ? "#00ff9d" : "#ff6ba9"};border-radius:10px;padding:24px">` +
      `<h2 style="margin-top:0;color:${ok ? "#00ff9d" : "#ff6ba9"}">${escapeHtml(title)}</h2>` +
      `<p style="line-height:1.5">${escapeHtml(message)}</p>` +
      `<p style="font-size:13px;color:#94a3b8;margin-bottom:0">Puedes cerrar esta pestaña y regresar al panel del analista.</p>` +
      `</div></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) =>
    ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[char] ?? char)
  );

function getServiceKey(): string | undefined {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return (
      (Object.values(keys).find((value) => typeof value === "string" && value.startsWith("sb_secret_")) as
        | string
        | undefined) ??
      (Object.values(keys).find((value) => typeof value === "string") as string | undefined)
    );
  } catch {
    return undefined;
  }
}

function getPublishableKey(): string | undefined {
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}");
    const found = Object.values(keys).find((value) => typeof value === "string") as string | undefined;
    if (found) return found;
  } catch {
    // fallback below
  }
  return Deno.env.get("SUPABASE_ANON_KEY");
}

function toBase64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function toBase64UrlUtf8(input: string): string {
  return toBase64Utf8(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function buildMimeMessage(fromEmail: string, toEmail: string, subject: string, htmlBody: string): string {
  const encodedSubject = `=?UTF-8?B?${toBase64Utf8(subject)}?=`;
  const encodedBody = toBase64Utf8(htmlBody).replace(/(.{76})/g, "$1\r\n");
  const lines = [
    `From: Sistema Cognitivo de Voz <${fromEmail}>`,
    `To: ${toEmail}`,
    `Subject: ${encodedSubject}`,
    "MIME-Version: 1.0",
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    encodedBody,
  ];
  return lines.join("\r\n");
}

function getGmailConfig() {
  const clientId = (Deno.env.get("GMAIL_CLIENT_ID") ?? "").trim();
  const clientSecret = (Deno.env.get("GMAIL_CLIENT_SECRET") ?? "").trim();
  const senderEmail = (Deno.env.get("GMAIL_SENDER_EMAIL") ?? "cespinozase@gmail.com").trim().toLowerCase();
  const redirectUri = (
    Deno.env.get("GMAIL_OAUTH_REDIRECT_URI") ??
    `${(Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "")}/functions/v1/send-voice-report`
  ).trim();
  const envRefreshToken = (Deno.env.get("GMAIL_REFRESH_TOKEN") ?? "").trim();
  return { clientId, clientSecret, senderEmail, redirectUri, envRefreshToken };
}

async function verifyAnalystSession(
  req: Request,
  url: string,
  admin: ReturnType<typeof createClient>,
): Promise<{ ok: true; email: string } | { ok: false; response: Response }> {
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  if (!token) return { ok: false, response: json({ success: false, message: "Debes iniciar sesión." }, 401) };

  const publishableKey = getPublishableKey();
  if (!publishableKey) {
    return { ok: false, response: json({ success: false, message: "No está disponible la clave pública de verificación." }, 503) };
  }

  const authClient = createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !authData.user?.email) {
    return { ok: false, response: json({ success: false, message: "Sesión no válida." }, 401) };
  }

  const emailLower = authData.user.email.toLowerCase();
  const { data: allowed } = await admin
    .from("voice_analyst_allowlist")
    .select("email")
    .eq("email", emailLower)
    .maybeSingle();
  if (!allowed) {
    return { ok: false, response: json({ success: false, message: "Esta cuenta no está autorizada como analista." }, 403) };
  }
  return { ok: true, email: emailLower };
}

async function getValidGmailAccessToken(
  admin: ReturnType<typeof createClient>,
  cfg: ReturnType<typeof getGmailConfig>,
): Promise<{ accessToken: string; senderEmail: string } | null> {
  if (!cfg.clientId || !cfg.clientSecret) return null;

  let stored: {
    refresh_token: string;
    access_token: string | null;
    access_token_expires_at: string | null;
  } | null = null;

  try {
    const { data } = await admin
      .from("gmail_oauth_tokens")
      .select("refresh_token,access_token,access_token_expires_at")
      .eq("sender_email", cfg.senderEmail)
      .maybeSingle();
    if (data?.refresh_token) stored = data;
  } catch {
    // Si la tabla no existe aún, continuar con GMAIL_REFRESH_TOKEN si está configurado
  }

  const refreshToken = stored?.refresh_token || cfg.envRefreshToken;
  if (!refreshToken) return null;

  const nowMs = Date.now();
  const expMs = stored?.access_token_expires_at ? Date.parse(stored.access_token_expires_at) : 0;
  if (stored?.access_token && expMs > nowMs + 60_000) {
    return { accessToken: stored.access_token, senderEmail: cfg.senderEmail };
  }

  // Renovar access_token mediante flujo oficial OAuth 2.0 refresh_token
  const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const tokenJson = await tokenResp.json();
  if (!tokenResp.ok || !tokenJson?.access_token) {
    throw new Error(
      `Error al renovar token de Gmail (${tokenJson?.error ?? tokenResp.status}): ${tokenJson?.error_description ?? "requiere nueva autorización OAuth."}`,
    );
  }

  const expiresInSec = Number(tokenJson.expires_in ?? 3500);
  const expiresAtIso = new Date(Date.now() + Math.max(60, expiresInSec - 30) * 1000).toISOString();
  const nextRefresh = typeof tokenJson.refresh_token === "string" && tokenJson.refresh_token.trim()
    ? tokenJson.refresh_token.trim()
    : refreshToken;

  try {
    await admin.from("gmail_oauth_tokens").upsert({
      sender_email: cfg.senderEmail,
      refresh_token: nextRefresh,
      access_token: tokenJson.access_token,
      access_token_expires_at: expiresAtIso,
      scope: typeof tokenJson.scope === "string" ? tokenJson.scope : undefined,
      updated_at: new Date().toISOString(),
    });
  } catch {
    // No bloquear el envío si la tabla no está creada
  }

  return { accessToken: tokenJson.access_token, senderEmail: cfg.senderEmail };
}

async function sendViaGmailApi(
  admin: ReturnType<typeof createClient>,
  cfg: ReturnType<typeof getGmailConfig>,
  toEmail: string,
  subject: string,
  htmlBody: string,
): Promise<{ id: string | null; provider: "gmail" } | null> {
  const auth = await getValidGmailAccessToken(admin, cfg);
  if (!auth) return null;

  const raw = toBase64UrlUtf8(buildMimeMessage(auth.senderEmail, toEmail, subject, htmlBody));
  const sendResp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ raw }),
  });
  const sendJson = await sendResp.json();
  if (!sendResp.ok) {
    const apiMsg = sendJson?.error?.message ?? `HTTP ${sendResp.status}`;
    throw new Error(`Gmail API rechazó el envío: ${apiMsg}`);
  }
  return { id: sendJson?.id ?? null, provider: "gmail" };
}

async function sendViaResend(
  resendKey: string,
  fromEmail: string,
  toEmail: string,
  subject: string,
  htmlBody: string,
): Promise<{ id: string | null; provider: "resend" }> {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: fromEmail, to: [toEmail], subject, html: htmlBody }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result?.message ?? "Resend rechazó el envío.");
  return { id: result?.id ?? null, provider: "resend" };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const serviceKey = getServiceKey();
  if (!serviceKey) return json({ success: false, message: "Falta la clave privada del servidor de Supabase." }, 503);
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const gmailCfg = getGmailConfig();

  // =========================================================================
  // CALLBACK OFICIAL GOOGLE OAUTH 2.0 (GET ?code=...&state=...)
  // =========================================================================
  if (req.method === "GET") {
    const reqUrl = new URL(req.url);
    const oauthError = reqUrl.searchParams.get("error");
    if (oauthError) {
      return htmlPage(
        "Autorización de Gmail cancelada",
        `Google devolvió: ${oauthError}. No se guardaron credenciales.`,
        false,
        400,
      );
    }

    const code = reqUrl.searchParams.get("code") ?? "";
    const state = reqUrl.searchParams.get("state") ?? "";
    if (!code || !state) {
      return htmlPage("Solicitud incompleta", "Faltan parámetros OAuth (code/state).", false, 400);
    }
    if (!gmailCfg.clientId || !gmailCfg.clientSecret) {
      return htmlPage("Falta configuración", "GMAIL_CLIENT_ID o GMAIL_CLIENT_SECRET no configurados en Supabase.", false, 503);
    }

    // Validar y consumir el nonce CSRF de un solo uso
    const { data: stateRow, error: stateErr } = await admin
      .from("gmail_oauth_states")
      .select("state,initiated_by,expires_at")
      .eq("state", state)
      .maybeSingle();
    if (stateErr || !stateRow) {
      return htmlPage("Estado OAuth inválido", "El enlace de autorización no es válido o ya fue utilizado.", false, 400);
    }
    await admin.from("gmail_oauth_states").delete().eq("state", state);
    if (Date.parse(stateRow.expires_at) < Date.now()) {
      return htmlPage("Enlace expirado", "El enlace de autorización expiró. Inicia nuevamente desde el panel del analista.", false, 400);
    }

    // Intercambiar authorization code por tokens en el servidor
    const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: gmailCfg.clientId,
        client_secret: gmailCfg.clientSecret,
        redirect_uri: gmailCfg.redirectUri,
        grant_type: "authorization_code",
      }),
    });
    const tokenJson = await tokenResp.json();
    if (!tokenResp.ok || !tokenJson?.access_token) {
      return htmlPage(
        "Error al obtener token de Google",
        `No se pudo completar el intercambio OAuth (${tokenJson?.error ?? tokenResp.status}).`,
        false,
        502,
      );
    }

    // Verificar identidad de la cuenta Gmail autorizada
    const userInfoResp = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    const userInfo = await userInfoResp.json();
    const authorizedEmail = String(userInfo?.email ?? "").trim().toLowerCase();
    if (!authorizedEmail || authorizedEmail !== gmailCfg.senderEmail) {
      return htmlPage(
        "Cuenta Gmail no coincide",
        `Debes autorizar exactamente la cuenta ${gmailCfg.senderEmail} (se recibió ${authorizedEmail || "desconocida"}).`,
        false,
        403,
      );
    }

    const { data: existingToken } = await admin
      .from("gmail_oauth_tokens")
      .select("refresh_token")
      .eq("sender_email", gmailCfg.senderEmail)
      .maybeSingle();
    const refreshToken = (typeof tokenJson.refresh_token === "string" && tokenJson.refresh_token.trim())
      ? tokenJson.refresh_token.trim()
      : existingToken?.refresh_token ?? "";
    if (!refreshToken) {
      return htmlPage(
        "Falta refresh token",
        "Google no devolvió refresh_token. Revoca el acceso previo en myaccount.google.com/permissions y vuelve a autorizar.",
        false,
        400,
      );
    }

    const expiresInSec = Number(tokenJson.expires_in ?? 3500);
    const expiresAtIso = new Date(Date.now() + Math.max(60, expiresInSec - 30) * 1000).toISOString();
    const { error: saveErr } = await admin.from("gmail_oauth_tokens").upsert({
      sender_email: gmailCfg.senderEmail,
      refresh_token: refreshToken,
      access_token: tokenJson.access_token,
      access_token_expires_at: expiresAtIso,
      scope: typeof tokenJson.scope === "string" ? tokenJson.scope : "https://www.googleapis.com/auth/gmail.send",
      authorized_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    if (saveErr) {
      return htmlPage("Error al guardar autorización", "No se pudo persistir la autorización en el servidor.", false, 500);
    }

    return htmlPage(
      "Gmail autorizado correctamente",
      `La cuenta ${gmailCfg.senderEmail} quedó autorizada de forma segura en el servidor para enviar los informes del Sistema Cognitivo de Análisis Acústico de la Voz.`,
      true,
      200,
    );
  }

  if (req.method !== "POST") return json({ success: false, message: "Método no permitido." }, 405);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ success: false, message: "Solicitud no válida." }, 400);
  }

  // =========================================================================
  // ACCIONES PRIVADAS DEL PANEL DEL ANALISTA (JWT + voice_analyst_allowlist)
  // =========================================================================
  if (body.action === "admin_data") {
    const authCheck = await verifyAnalystSession(req, url, admin);
    if (!authCheck.ok) return authCheck.response;

    const [{ data: participants, error: participantsError }, { data: recordings, error: recordingsError }] =
      await Promise.all([
        admin.from("voice_participants").select("id,full_name,age,sex,email,created_at").order("created_at", { ascending: false }),
        admin
          .from("voice_recordings")
          .select("id,participant_id,recorded_at,duration_seconds,sample_rate,channels,analysis,report_sent_at,report_delivery_id,report_delivery_provider,report_delivery_status,audio_path")
          .order("recorded_at", { ascending: false }),
      ]);
    if (participantsError || recordingsError) {
      return json({ success: false, message: "No se pudieron consultar los registros." }, 500);
    }

    let gmailAuthorized = false;
    try {
      const { data: tok } = await admin
        .from("gmail_oauth_tokens")
        .select("sender_email,updated_at")
        .eq("sender_email", gmailCfg.senderEmail)
        .maybeSingle();
      gmailAuthorized = Boolean(tok?.sender_email || gmailCfg.envRefreshToken);
    } catch {
      gmailAuthorized = Boolean(gmailCfg.envRefreshToken);
    }

    const withAudio = await Promise.all(
      (recordings ?? []).map(async (recording) => {
        const { data: signed } = await admin.storage.from("voice-recordings").createSignedUrl(recording.audio_path, 3600);
        const { audio_path: _audioPath, ...safeRecording } = recording;
        return { ...safeRecording, audio_url: signed?.signedUrl ?? null };
      }),
    );
    return json({
      success: true,
      email: authCheck.email,
      gmail: {
        configured: Boolean(gmailCfg.clientId && gmailCfg.clientSecret),
        authorized: gmailAuthorized,
        sender_email: gmailCfg.senderEmail,
      },
      participants: participants ?? [],
      recordings: withAudio,
    });
  }

  if (body.action === "gmail_oauth_start") {
    const authCheck = await verifyAnalystSession(req, url, admin);
    if (!authCheck.ok) return authCheck.response;
    if (!gmailCfg.clientId || !gmailCfg.clientSecret) {
      return json(
        { success: false, message: "Falta configurar GMAIL_CLIENT_ID y GMAIL_CLIENT_SECRET en Supabase." },
        503,
      );
    }
    const stateBytes = new Uint8Array(24);
    crypto.getRandomValues(stateBytes);
    const state = Array.from(stateBytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const { error: stateErr } = await admin.from("gmail_oauth_states").insert({
      state,
      initiated_by: authCheck.email,
      expires_at: expiresAt,
    });
    if (stateErr) {
      return json({ success: false, message: "No se pudo iniciar el estado OAuth en el servidor." }, 500);
    }

    const params = new URLSearchParams({
      client_id: gmailCfg.clientId,
      redirect_uri: gmailCfg.redirectUri,
      response_type: "code",
      scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email",
      access_type: "offline",
      prompt: "consent",
      login_hint: gmailCfg.senderEmail,
      state,
    });
    return json({
      success: true,
      auth_url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      sender_email: gmailCfg.senderEmail,
    });
  }

  // =========================================================================
  // ENVÍO DE INFORME AL PARTICIPANTE (Gmail API primario + Resend respaldo)
  // =========================================================================
  if (body.action !== "send_report") return json({ success: false, message: "Acción no reconocida." }, 400);

  const resendKey = Deno.env.get("RESEND_API_KEY");
  const resendFrom = Deno.env.get("RESEND_FROM_EMAIL");
  const gmailConfigured = Boolean(gmailCfg.clientId && gmailCfg.clientSecret);
  const resendConfigured = Boolean(resendKey && resendFrom);

  if (!gmailConfigured && !resendConfigured) {
    return json(
      {
        success: false,
        code: "EMAIL_PROVIDER_NOT_CONFIGURED",
        message: "No hay ningún proveedor de correo configurado en los secretos de Supabase.",
      },
      503,
    );
  }

  const recordingId = String(body.recording_id ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(recordingId)) {
    return json({ success: false, message: "Identificador de evaluación no válido." }, 400);
  }

  const { data: recording, error: readError } = await admin
    .from("voice_recordings")
    .select("id,participant_id,recorded_at,duration_seconds,sample_rate,channels,analysis,report_sent_at")
    .eq("id", recordingId)
    .maybeSingle();
  if (readError || !recording) return json({ success: false, message: "No se encontró la evaluación." }, 404);

  const { data: participant, error: participantError } = await admin
    .from("voice_participants")
    .select("full_name,email,email_consent")
    .eq("id", recording.participant_id)
    .maybeSingle();
  if (participantError || !participant) return json({ success: false, message: "No se encontró al participante." }, 404);
  if (!participant.email || !participant.email_consent) {
    return json({ success: false, message: "El participante no registró correo o no autorizó el envío." }, 403);
  }
  if (recording.report_sent_at) {
    return json({ success: false, message: "Los resultados de esta evaluación ya fueron enviados." }, 409);
  }

  // Reserva atómica anti-duplicados
  const reservedAt = new Date().toISOString();
  const { data: reserved, error: reserveError } = await admin
    .from("voice_recordings")
    .update({ report_sent_at: reservedAt, report_delivery_status: "pending", report_delivery_error: null })
    .eq("id", recordingId)
    .is("report_sent_at", null)
    .select("id")
    .maybeSingle();
  if (reserveError || !reserved) {
    return json({ success: false, message: "El envío ya está en proceso o ya se realizó." }, 409);
  }

  const safeName = escapeHtml(participant.full_name);
  const safeDate = escapeHtml(new Date(recording.recorded_at).toLocaleString("es-PE", { timeZone: "America/Lima" }));
  const safeAnalysis = escapeHtml(JSON.stringify(recording.analysis ?? {}, null, 2).slice(0, 45000));
  const subject = "Tus resultados del análisis acústico de voz";
  const html = `<div style="font-family:Arial,sans-serif;color:#172033;max-width:720px;margin:auto">
    <h2 style="color:#075985">Resultados del análisis acústico de voz</h2>
    <p>Hola, <strong>${safeName}</strong>.</p>
    <p>Se adjunta el resumen de datos registrados por el Sistema Cognitivo de Análisis Acústico de la Voz.</p>
    <p><b>Fecha:</b> ${safeDate}<br><b>Duración:</b> ${Number(recording.duration_seconds ?? 0).toFixed(2)} s<br><b>Frecuencia:</b> ${Number(recording.sample_rate ?? 0)} Hz</p>
    <h3>Datos del análisis</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f6fa;padding:14px;border-radius:6px">${safeAnalysis}</pre>
    <p style="font-size:12px;color:#64748b">Informe informativo del análisis acústico; no constituye por sí solo un diagnóstico médico.</p>
  </div>`;

  let deliveryResult: { id: string | null; provider: "gmail" | "resend" } | null = null;
  let gmailErrorMsg: string | null = null;

  // 1. Intentar envío principal vía Gmail API (cespinozase@gmail.com)
  if (gmailConfigured) {
    try {
      deliveryResult = await sendViaGmailApi(admin, gmailCfg, participant.email, subject, html);
    } catch (err) {
      gmailErrorMsg = err instanceof Error ? err.message : String(err);
      console.error("send-voice-report [gmail]:", gmailErrorMsg);
    }
  }

  // 2. Respaldo automático con Resend si Gmail no está autorizado o falló
  if (!deliveryResult && resendConfigured) {
    try {
      deliveryResult = await sendViaResend(resendKey!, resendFrom!, participant.email, subject, html);
    } catch (resendErr) {
      const resendMsg = resendErr instanceof Error ? resendErr.message : String(resendErr);
      const combinedError = gmailErrorMsg
        ? `Gmail: ${gmailErrorMsg} | Resend: ${resendMsg}`
        : `Resend: ${resendMsg}`;
      await admin
        .from("voice_recordings")
        .update({
          report_sent_at: null,
          report_delivery_id: null,
          report_delivery_provider: null,
          report_delivery_status: "failed",
          report_delivery_error: combinedError.slice(0, 500),
        })
        .eq("id", recordingId)
        .eq("report_sent_at", reservedAt);
      console.error("send-voice-report [fallback failed]:", combinedError);
      return json(
        {
          success: false,
          message: `No se pudo enviar el correo (${combinedError.slice(0, 220)}). La evaluación permanece almacenada.`,
        },
        502,
      );
    }
  }

  if (!deliveryResult) {
    const errText = gmailErrorMsg || "Gmail aún no está autorizado y no hay respaldo Resend disponible.";
    await admin
      .from("voice_recordings")
      .update({
        report_sent_at: null,
        report_delivery_id: null,
        report_delivery_provider: null,
        report_delivery_status: "failed",
        report_delivery_error: errText.slice(0, 500),
      })
      .eq("id", recordingId)
      .eq("report_sent_at", reservedAt);
    return json(
      { success: false, message: `No se pudo enviar el correo: ${errText}` },
      502,
    );
  }

  await admin
    .from("voice_recordings")
    .update({
      report_delivery_id: deliveryResult.id ?? null,
      report_delivery_provider: deliveryResult.provider,
      report_delivery_status: "sent",
      report_delivery_error: null,
    })
    .eq("id", recordingId);

  return json({
    success: true,
    message: "Resultados enviados.",
    provider: deliveryResult.provider,
    delivery_id: deliveryResult.id ?? null,
  });
});

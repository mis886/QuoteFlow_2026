// gmail edge function — deployed to Supabase as "gmail" (verify_jwt on). Plain JS like fms/index.js; this file is exactly what is deployed. Security fix Round 1,
// 2026-12-04. Sends the app's emails through the Gmail API so the Google client SECRET and
// the saved Gmail permissions (team_roster.gmail_refresh_token) never reach the browser.
// Do not run 'wrangler' for this; it is a Supabase function, not part of the Cloudflare site.
//
// Secrets (Supabase → Edge Functions → Secrets): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
// Built in: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
//
// One operation, POST { op: 'send', raw, code? } :
//   raw  — the finished email (base64url RFC 2822), built in the browser exactly as before.
//   code — only after a "needs_connect" answer: the one-time code from the Google popup.
// The mailbox is ALWAYS the caller's own signed-in email (the rule the app has always had:
// you send from your own login's mailbox). It is never taken from the request.
// Answers (HTTP 200): { ok: true } | { ok: false, code, message }
//   code = 'needs_connect' → the browser shows the Google popup, then calls again with `code`.

import { createClient } from "npm:@supabase/supabase-js@2";

const DOMAIN = "@himalayaterpene.com";
const MAX_RAW_CHARS = 34 * 1024 * 1024; // Gmail's own limit is 35 MB per message

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (code, message, status = 200) => json({ ok: false, code, message }, status);

async function callerEmail(req) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const sb = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data.user?.email) return null;
  return data.user.email.toLowerCase();
}

// Service-role client: the only place the saved Gmail permissions are read or written.
const admin = () =>
  createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false },
  });

class GoogleError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function googleToken(params) {
  const clientId = Deno.env.get("GOOGLE_CLIENT_ID");
  const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret) {
    throw new GoogleError("not_configured", "Email sending is not set up on the server yet (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET secrets are missing). Please tell MIS.");
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new GoogleError(data.error ?? `http_${res.status}`, data.error_description ?? data.error ?? `Google token request failed (${res.status})`);
  return data;
}

// The Google account picked in the popup, from the id_token Google just returned to us
// over TLS (scope 'openid email'). Used to refuse saving another mailbox's permission.
function idTokenEmail(idToken) {
  if (typeof idToken !== "string") return null;
  try {
    const part = idToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4)));
    return typeof payload.email === "string" ? payload.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

async function savedRefreshToken(mailbox) {
  const { data, error } = await admin().from("team_roster").select("gmail_refresh_token").eq("email", mailbox);
  if (error) throw new Error(`Could not read the saved Gmail permission: ${error.message}`);
  return (data ?? []).find((r) => r.gmail_refresh_token)?.gmail_refresh_token ?? null;
}

async function saveRefreshToken(mailbox, token) {
  // A shared mailbox (sales@) has several roster rows; they all carry the same permission.
  const { error } = await admin().from("team_roster").update({ gmail_refresh_token: token }).eq("email", mailbox);
  if (error) console.error("[gmail] save token failed", mailbox, error.message);
}

async function gmailSend(accessToken, raw) {
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message ?? `Gmail API error ${res.status}`);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail("bad_request", "POST only", 405);

  const mailbox = await callerEmail(req);
  if (!mailbox) return fail("unauthorized", "Please sign in again.", 401);
  if (!mailbox.endsWith(DOMAIN)) return fail("forbidden", `Only ${DOMAIN} accounts can send email.`, 403);

  let body;
  try { body = await req.json(); } catch { return fail("bad_request", "Invalid request.", 400); }
  if (body?.op !== "send") return fail("bad_request", "Unknown operation.", 400);
  const raw = typeof body.raw === "string" ? body.raw : "";
  if (!raw || !/^[A-Za-z0-9_-]+$/.test(raw)) return fail("bad_request", "The email could not be prepared.", 400);
  if (raw.length > MAX_RAW_CHARS) return fail("too_large", "This email is too large for Gmail (35 MB limit). Remove or shrink an attachment.");
  // The browser may say which mailbox it expects; it must be the caller's own.
  if (typeof body.mailbox === "string" && body.mailbox.trim() && body.mailbox.trim().toLowerCase() !== mailbox) {
    return fail("forbidden", `You can only send from your own mailbox (${mailbox}).`, 403);
  }

  try {
    let accessToken = null;

    if (typeof body.code === "string" && body.code) {
      // Gmail connect: exchange the popup's one-time code here, where the secret lives.
      const t = await googleToken({ code: body.code, redirect_uri: "postmessage", grant_type: "authorization_code" });
      const picked = idTokenEmail(t.id_token);
      if (picked && picked !== mailbox) {
        return fail("wrong_account", `You chose the Google account ${picked}. Please choose ${mailbox} in the Google window.`);
      }
      if (t.refresh_token) await saveRefreshToken(mailbox, t.refresh_token);
      accessToken = t.access_token;
      console.log("[gmail] connected", mailbox, t.refresh_token ? "(saved)" : "(no refresh token returned)");
    } else {
      const refresh = await savedRefreshToken(mailbox);
      if (!refresh) return fail("needs_connect", "Gmail is not connected for this mailbox yet.");
      try {
        accessToken = (await googleToken({ refresh_token: refresh, grant_type: "refresh_token" })).access_token;
      } catch (e) {
        if (e instanceof GoogleError && e.code === "invalid_grant") {
          // Permission revoked or expired: forget it and ask the user to connect again.
          await saveRefreshToken(mailbox, null);
          return fail("needs_connect", "Gmail permission has expired for this mailbox.");
        }
        throw e;
      }
    }

    await gmailSend(accessToken, raw);
    console.log("[gmail] sent", mailbox, `${Math.round(raw.length / 1024)} KB`);
    return json({ ok: true });
  } catch (e) {
    const code = e instanceof GoogleError ? e.code : "send_failed";
    const message = e instanceof Error ? e.message : String(e);
    console.error("[gmail] error", mailbox, code, message);
    return fail(code, message);
  }
});

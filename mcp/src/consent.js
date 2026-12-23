// Consent page and the rules for who may connect.
import { countAttempt } from "../../src/lib/attempts.js";

// Only the AI apps Samuel uses may receive an authorization code; loopback
// covers local tools on his own machine (Claude Code, the verify script).
export const ALLOWED_REDIRECT_HOSTS = ["claude.ai", "chatgpt.com", "grok.com", "www.grok.com", "cursor.com", "www.cursor.com"];
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const GROK_BOT_SCHEME = "cursor://anysphere.cursor-mcp/oauth/callback";

// Google sends every linked service through this one host, so only the path it
// gives a person's own Gemini connector is accepted.
const isGemini = (url) => url.origin === "https://oauth-redirect.googleusercontent.com" && url.pathname.startsWith("/r/user_bound_custom-mcp-");

// Gemini registers six callbacks: its real one, and the same path on Google's
// undocumented test hosts and under /a/. Only the real one is kept, because
// one refused address refuses the whole registration.
export function dropGeminiTwins(uris) {
  const kept = uris.filter((uri) => URL.canParse(uri) && isGemini(new URL(uri)));
  const twins = new Set(kept.flatMap((uri) => ["", "-test", "-sandbox"].flatMap((host) => ["r", "a"].map((path) =>
    uri.replace("https://oauth-redirect.googleusercontent.com/r/", `https://oauth-redirect${host}.googleusercontent.com/${path}/`)))));
  return uris.filter((uri) => kept.includes(uri) || !twins.has(uri));
}

export async function trimRegistration(request) {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/oauth/register") return request;
  if (Number(request.headers.get("content-length")) > 65536) return request;
  const text = await request.text();
  let body = text;
  try {
    const data = JSON.parse(text);
    if (Array.isArray(data?.redirect_uris)) body = JSON.stringify({ ...data, redirect_uris: dropGeminiTwins(data.redirect_uris) });
  } catch { /* the provider answers malformed requests */ }
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request.url, { method: "POST", headers, body });
}

export function redirectAllowed(uri) {
  if (uri === GROK_BOT_SCHEME) return true;
  let url;
  try { url = new URL(uri); } catch { return false; }
  if (url.protocol === "https:") return ALLOWED_REDIRECT_HOSTS.includes(url.hostname) || isGemini(url);
  return url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);
}

export function redirectHost(uri) {
  try { return new URL(uri).host; } catch { return ""; }
}

// Anyone can reach the code form and register a client. The code is counted
// before it is read; each registration is a KV write from a daily allowance
// shared with every other site, so the total stays far under it.
export const CODE_LIMIT = { name: "mcp-code ", limit: 5, totalLimit: 50, windowMs: 10 * 60 * 1000 };
export const REGISTER_LIMIT = { name: "mcp-register ", limit: 5, totalLimit: 10, windowMs: 60 * 60 * 1000 };

// Dynamic registration: refuse any client whose redirect leaves the allow-list.
export async function checkRegistration({ clientMetadata, request }, db) {
  const uris = Array.isArray(clientMetadata?.redirect_uris) ? clientMetadata.redirect_uris : [];
  if (!uris.length || !uris.every(redirectAllowed)) {
    return { code: "invalid_redirect_uri", description: "This connector only accepts Claude, ChatGPT, Gemini, and Grok Bot.", status: 403 };
  }
  if (await countAttempt(db, request, REGISTER_LIMIT)) {
    return { code: "temporarily_unavailable", description: "Too many registrations. Try again in an hour.", status: 429 };
  }
}

// Browsers apply form-action to the redirect after the form too, so the
// assistant's own callback has to be listed or the sign-in never finishes.
export function consentHeaders(redirectUri) {
  // Gemini's callback forwards to a google.com page, and form-action covers every hop.
  const target = redirectUri === GROK_BOT_SCHEME ? "cursor:"
    : isGemini(new URL(redirectUri)) ? "https://oauth-redirect.googleusercontent.com https://*.google.com"
    : new URL(redirectUri).origin;
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${target}; base-uri 'none'; frame-ancestors 'none'`,
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  };
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;",
  })[char]);
}

export function authorizePage(action, csrf, { clientName, redirectHost: host }, message = "") {
  const who = clientName ? `${escapeHtml(clientName)} (${escapeHtml(host)})` : escapeHtml(host);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect SamuelOS</title><style>body{margin:0;background:#10151b;color:#eef3f8;font:16px system-ui,sans-serif}.box{max-width:28rem;margin:12vh auto;padding:2rem;border:1px solid #33414f;border-radius:1rem;background:#171f28}h1{margin-top:0;font-size:1.4rem}.who{padding:.7rem;border:1px solid #536475;border-radius:.5rem;overflow-wrap:anywhere}label,input,button{display:block;width:100%;box-sizing:border-box}input{margin:.55rem 0 1rem;padding:.7rem;border:1px solid #536475;border-radius:.5rem;background:#0e141b;color:inherit}button{padding:.7rem;border:0;border-radius:.5rem;background:#d8ecff;color:#0e141b;font-weight:700}.error{color:#ffb4ab;min-height:1.2em}</style><main class="box"><h1>Connect SamuelOS</h1><p class="who">${who}</p><p>Grant read and edit access to Mail, Tasks, Reminders, Habits, Gym, Bodyweight, Wishlist, and Temp Mail. Notes stay private. This connector cannot check off habits, tasks, reminders, or Wishlist items. Sending email still requires the SamuelOS Settings switch and your explicit confirmation. Deletion also requires a separate preview and confirmation.</p><form method="post" action="${escapeHtml(action)}"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><label for="access-code">Connector access code</label><input id="access-code" name="accessCode" type="password" autocomplete="one-time-code" required autofocus><p class="error">${escapeHtml(message)}</p><button type="submit">Allow SamuelOS access</button></form></main></html>`;
}

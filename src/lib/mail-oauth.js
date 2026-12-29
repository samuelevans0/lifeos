const enc = new TextEncoder();

export class MailTokenError extends Error {
  constructor(code, status) {
    super("mail provider sign-in failed");
    this.name = "MailTokenError";
    this.code = code;
    this.status = status;
  }
}

const PROVIDERS = {
  gmail: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scopes: "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send",
    clientId: "GOOGLE_CLIENT_ID",
    clientSecret: "GOOGLE_CLIENT_SECRET",
  },
  outlook: {
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: "openid email offline_access User.Read Mail.ReadWrite Mail.Send",
    clientId: "MICROSOFT_CLIENT_ID",
    clientSecret: "MICROSOFT_CLIENT_SECRET",
  },
};

export function providerConfig(provider, env) {
  const config = PROVIDERS[provider];
  if (!config) throw new Error("unsupported mail provider");
  const clientId = env[config.clientId];
  const clientSecret = env[config.clientSecret];
  if (!clientId || !clientSecret || !env.MAIL_OAUTH_ENC_KEY) {
    throw new Error(`${provider} connection is not configured`);
  }
  return { ...config, clientId, clientSecret };
}

export function randomUrlToken(bytes = 32) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return toBase64Url(data);
}

export function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export async function sha256Url(value) {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))));
}

async function tokenKey(secret) {
  const raw = fromBase64Url(secret);
  if (raw.byteLength !== 32) throw new Error("MAIL_OAUTH_ENC_KEY must be a 32-byte base64url key");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function sealToken(secret, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, await tokenKey(secret), enc.encode(token),
  ));
  const bytes = new Uint8Array(iv.length + ciphertext.length);
  bytes.set(iv);
  bytes.set(ciphertext, iv.length);
  return `v1.${toBase64Url(bytes)}`;
}

export async function openToken(secret, sealed) {
  if (!sealed?.startsWith("v1.")) throw new Error("invalid stored mail token");
  const bytes = fromBase64Url(sealed.slice(3));
  if (bytes.length < 29) throw new Error("invalid stored mail token");
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, 12) }, await tokenKey(secret), bytes.slice(12),
  );
  return new TextDecoder().decode(plaintext);
}

export function callbackUrl(env) {
  const origin = new URL(env.PUBLIC_ORIGIN || "").origin;
  if (!origin.startsWith("https://")) throw new Error("PUBLIC_ORIGIN must be HTTPS for mail account sign-in");
  return `${origin}/api/mail/accounts/callback`;
}

export function authorizationUrl(provider, env, state, challenge) {
  const cfg = providerConfig(provider, env);
  const url = new URL(cfg.authorize);
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("redirect_uri", callbackUrl(env));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", cfg.scopes);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (provider === "gmail") {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent select_account");
  } else {
    url.searchParams.set("prompt", "select_account");
  }
  return url.toString();
}

export async function exchangeCode(provider, env, code, verifier, fetchImpl = fetch) {
  const cfg = providerConfig(provider, env);
  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    code_verifier: verifier,
    redirect_uri: callbackUrl(env),
    grant_type: "authorization_code",
  });
  if (provider === "outlook") body.set("scope", cfg.scopes);
  return tokenRequest(cfg.token, body, fetchImpl);
}

export async function refreshAccessToken(provider, env, refreshToken, fetchImpl = fetch) {
  const cfg = providerConfig(provider, env);
  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  if (provider === "outlook") body.set("scope", cfg.scopes);
  return tokenRequest(cfg.token, body, fetchImpl);
}

async function tokenRequest(endpoint, body, fetchImpl) {
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    // Keep the provider's arbitrary error text out of logs and responses.
    const code = ["invalid_grant", "invalid_client", "interaction_required"].includes(data.error)
      ? data.error : "provider_error";
    throw new MailTokenError(code, response.status);
  }
  return data;
}

export async function fetchIdentity(provider, accessToken, fetchImpl = fetch) {
  const endpoint = provider === "gmail"
    ? "https://gmail.googleapis.com/gmail/v1/users/me/profile"
    : "https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName";
  const response = await fetchImpl(endpoint, { headers: { authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new Error("mail provider identity check failed");
  const data = await response.json();
  const email = provider === "gmail" ? data.emailAddress : (data.mail || data.userPrincipalName);
  const id = provider === "gmail" ? data.emailAddress : data.id;
  if (!email || !id) throw new Error("mail provider did not return an account identity");
  const normalizedEmail = String(email).trim().toLowerCase();
  const normalizedId = provider === "gmail" ? normalizedEmail : String(id);
  return { id: normalizedId, email: normalizedEmail };
}

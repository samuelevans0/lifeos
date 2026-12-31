import { json, readJson, HttpError } from "../lib/http.js";
import {
  authorizationUrl, exchangeCode, fetchIdentity, openToken, providerConfig,
  randomUrlToken, refreshAccessToken, sealToken, sha256Url, MailTokenError,
} from "../lib/mail-oauth.js";
import {
  consumeOAuthState, findConnectedAccount, getConnectedAccount, listConnectedAccounts,
  markConnectedAccountNeedsLogin, saveConnectedAccount, saveOAuthState, updateConnectedTokens,
} from "../db/mail-accounts.js";
import { providerFolders, changeProviderThread, getProviderAttachment, getProviderThread, listProviderInbox, sendProviderMail, summarizeThread } from "../lib/connected-mail.js";
import { mailBodyResponse, preparedBody } from "../lib/email-frame.js";
import { revealImages } from "../lib/reveal-images.js";
import { isEmail } from "../lib/validate.js";
import { readCookie } from "../lib/session.js";

const STATE_TTL_SEC = 10 * 60;
const REAUTH_MESSAGE = "sign in to this mail account again";

export async function handleListConnectedAccounts(request, env) {
  return json({
    accounts: await listConnectedAccounts(env.DB),
    available: {
      gmail: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.MAIL_OAUTH_ENC_KEY),
      outlook: !!(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET && env.MAIL_OAUTH_ENC_KEY),
    },
  });
}

export async function handleStartMailConnection(request, env, provider) {
  const sessionToken = readCookie(request);
  if (!sessionToken) throw new HttpError(401, "unauthorized");
  const state = randomUrlToken();
  const verifier = randomUrlToken(48);
  let url;
  try {
    providerConfig(provider, env);
    url = authorizationUrl(provider, env, state, await sha256Url(verifier));
  } catch {
    throw new HttpError(503, `${provider} connection is not configured yet`);
  }
  await saveOAuthState(env.DB, {
    stateHash: await sha256Url(state), provider,
    verifier: `${verifier}|${await sha256Url(sessionToken)}`,
    expiresAt: Math.floor(Date.now() / 1000) + STATE_TTL_SEC,
  });
  return json({ url });
}

export async function handleMailConnectionCallback(request, env, url, fetchImpl = fetch) {
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const oauthError = url.searchParams.get("error");
  if (!state || state.length > 200) {
    throw new HttpError(400, "mail sign-in was canceled or invalid");
  }
  if (oauthError) {
    throw new HttpError(400, oauthError === "access_denied"
      ? "mail sign-in was canceled" : "mail sign-in failed; start again");
  }
  if (!code || code.length > 4000) {
    throw new HttpError(400, "mail sign-in was canceled or invalid");
  }
  const row = await consumeOAuthState(env.DB, await sha256Url(state), Math.floor(Date.now() / 1000));
  if (!row) throw new HttpError(400, "mail sign-in expired; start again");
  const [verifier, sessionHash] = row.code_verifier.split("|");
  const sessionToken = readCookie(request);
  if (!verifier || !sessionToken || sessionHash !== await sha256Url(sessionToken)) {
    throw new HttpError(400, "mail sign-in must finish in the same SamuelOS session");
  }
  let tokens;
  try {
    tokens = await exchangeCode(row.provider, env, code, verifier, fetchImpl);
  } catch (err) {
    if (err instanceof MailTokenError
      && ["invalid_grant", "interaction_required", "invalid_client"].includes(err.code)) {
      throw new HttpError(400, "mail sign-in expired or was rejected; start again");
    }
    throw new HttpError(502, "mail provider is temporarily unavailable");
  }
  let identity;
  try {
    identity = await fetchIdentity(row.provider, tokens.access_token, fetchImpl);
  } catch {
    throw new HttpError(502, "could not verify that mail account; try again");
  }
  const existing = await findConnectedAccount(env.DB, row.provider, identity.id, identity.email);
  const refreshToken = tokens.refresh_token
    ? await sealToken(env.MAIL_OAUTH_ENC_KEY, tokens.refresh_token)
    : existing?.refresh_token;
  if (!refreshToken) throw new HttpError(400, "provider did not grant offline mail access; try connecting again");
  const now = Math.floor(Date.now() / 1000);
  await saveConnectedAccount(env.DB, {
    provider: row.provider, providerUserId: identity.id, email: identity.email,
    refreshToken, accessToken: await sealToken(env.MAIL_OAUTH_ENC_KEY, tokens.access_token),
    accessExpiresAt: now + Math.max(60, Number(tokens.expires_in) || 3600), now,
  });
  return new Response(null, {
    status: 303,
    headers: { location: `${new URL(env.PUBLIC_ORIGIN).origin}/?mail_connect=success#/mail` },
  });
}

export async function connectedAccessToken(env, account, fetchImpl = fetch) {
  if (account.status === "reauthorize") throw new HttpError(409, REAUTH_MESSAGE);
  const now = Math.floor(Date.now() / 1000);
  if (account.access_token && Number(account.access_expires_at) > now + 60) {
    try {
      return await openToken(env.MAIL_OAUTH_ENC_KEY, account.access_token);
    } catch {
      // A damaged access token can still be replaced by a valid refresh token.
    }
  }
  let refreshToken;
  try {
    refreshToken = await openToken(env.MAIL_OAUTH_ENC_KEY, account.refresh_token);
  } catch {
    await markConnectedAccountNeedsLogin(env.DB, account.id, { expectedRefreshToken: account.refresh_token });
    throw new HttpError(409, REAUTH_MESSAGE);
  }
  let refreshed;
  try {
    refreshed = await refreshAccessToken(account.provider, env, refreshToken, fetchImpl);
  } catch (err) {
    if (err instanceof MailTokenError && ["invalid_grant", "interaction_required"].includes(err.code)) {
      // Microsoft may rotate a refresh token, so a request that raced another
      // refresh can fail with the old token after the winner already stored a
      // fresh access token. Use that result instead of forcing a sign-in.
      const latest = await getConnectedAccount(env.DB, account.id);
      const latestToken = await validStoredAccessToken(env, latest, now);
      if (latestToken) return latestToken;
      const marked = await markConnectedAccountNeedsLogin(env.DB, account.id, {
        expectedRefreshToken: account.refresh_token,
      });
      if (!marked) {
        const updated = await getConnectedAccount(env.DB, account.id);
        const updatedToken = await validStoredAccessToken(env, updated, now);
        if (updatedToken) return updatedToken;
      }
      throw new HttpError(409, REAUTH_MESSAGE);
    }
    throw new HttpError(502, "mail provider is temporarily unavailable");
  }
  const nextRefreshToken = refreshed.refresh_token
    ? await sealToken(env.MAIL_OAUTH_ENC_KEY, refreshed.refresh_token)
    : account.refresh_token;
  const nextAccessToken = await sealToken(env.MAIL_OAUTH_ENC_KEY, refreshed.access_token);
  const accessExpiresAt = now + Math.max(60, Number(refreshed.expires_in) || 3600);
  const updated = await updateConnectedTokens(env.DB, account.id, {
    refreshToken: nextRefreshToken, accessToken: nextAccessToken, accessExpiresAt,
  }, account.refresh_token);
  if (!updated) {
    const latest = await getConnectedAccount(env.DB, account.id);
    const latestToken = await validStoredAccessToken(env, latest, now);
    if (latestToken) return latestToken;
    await updateConnectedTokens(env.DB, account.id, {
      refreshToken: nextRefreshToken, accessToken: nextAccessToken, accessExpiresAt,
    });
  }
  return refreshed.access_token;
}

async function validStoredAccessToken(env, account, now) {
  if (account?.status !== "connected" || !account.access_token
    || Number(account.access_expires_at) <= now + 60) return null;
  try { return await openToken(env.MAIL_OAUTH_ENC_KEY, account.access_token); }
  catch { return null; }
}

export async function requireConnectedAccount(env, id) {
  const account = await getConnectedAccount(env.DB, id);
  if (!account) throw new HttpError(404, "mail account not found");
  return account;
}

export async function withConnectedAccount(env, accountId, fn, fetchImpl = fetch) {
  const account = await requireConnectedAccount(env, accountId);
  const token = await connectedAccessToken(env, account, fetchImpl);
  try {
    return await fn(account, token);
  } catch (err) {
    if (err instanceof HttpError && err.status === 409 && err.message === REAUTH_MESSAGE) {
      try { await markConnectedAccountNeedsLogin(env.DB, account.id); }
      catch { /* keep the original sign-in error */ }
    }
    throw err;
  }
}

export async function handleDisconnectMailAccount(request, env, accountId) {
  await requireConnectedAccount(env, accountId);
  await env.DB.prepare("DELETE FROM mail_connected_accounts WHERE id = ?").bind(accountId).run();
  return json({ ok: true });
}

export async function handleConnectedInbox(request, env, url, accountId) {
  const folder = url.searchParams.get("folder") || "inbox";
  if (folder !== "inbox" && folder !== "sent" && !/^provider:[A-Za-z0-9_+=/-]{1,1024}$/.test(folder)) {
    throw new HttpError(400, "invalid mail folder");
  }
  const cursor = url.searchParams.get("cursor");
  if (cursor && cursor.length > 4000) throw new HttpError(400, "invalid cursor");
  return withConnectedAccount(env, accountId, (account, token) =>
    listProviderInbox(account, token, { folder, cursor }).then(json));
}

export async function handleConnectedThread(request, env, url, accountId, ctx) {
  const id = url.searchParams.get("id");
  if (!id || id.length > 1000) throw new HttpError(400, "thread id is required");
  return withConnectedAccount(env, accountId, async (account, token) => {
    const messages = await getProviderThread(account, token, id);
    if (!messages.length) throw new HttpError(404, "thread not found");
    const preview = url.searchParams.get("preview") === "1";
    if (!preview && messages.some((message) => !message.read && message.direction === "in")) {
      const read = changeProviderThread(account, token, id, "read").catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(read);
      else await read;
    }
    // Raw email HTML never leaves here. A preview carries the framed message,
    // which the app only ever writes into the sandboxed mail frame.
    const last = messages.at(-1);
    const body = preview && last.htmlBody ? await preparedBody(last.id, last.htmlBody) : undefined;
    const safeMessages = messages.map(({ htmlBody, ...message }) => ({
      ...message, hasHtml: !!htmlBody, hasBlockedImages: !!htmlBody?.includes("data-mail-src"),
    }));
    return json({ thread: summarizeThread(account, id, messages), messages: safeMessages, body });
  });
}

export async function handleConnectedMessageBody(request, env, url, accountId) {
  const threadId = url.searchParams.get("thread");
  const messageId = url.searchParams.get("message");
  if (!threadId || !messageId) throw new HttpError(400, "thread and message are required");
  return withConnectedAccount(env, accountId, async (account, token) => {
    const messages = await getProviderThread(account, token, threadId);
    const message = messages.find((row) => row.id === messageId);
    if (!message?.htmlBody) throw new HttpError(404, "message body not found");
    const showImages = url.searchParams.get("images") === "1";
    const html = showImages ? revealImages(message.htmlBody) : message.htmlBody;
    return mailBodyResponse(html, showImages);
  });
}

export async function handleConnectedAttachment(request, env, url, accountId) {
  const threadId = url.searchParams.get("thread");
  const messageId = url.searchParams.get("message");
  const attachmentId = url.searchParams.get("attachment");
  if (!threadId || !messageId || !attachmentId) throw new HttpError(400, "attachment details are required");
  return withConnectedAccount(env, accountId, async (account, token) => {
    const messages = await getProviderThread(account, token, threadId);
    const attachment = messages.find((message) => message.id === messageId)?.attachments
      ?.find((item) => item.id === attachmentId);
    if (!attachment) throw new HttpError(404, "attachment not found");
    const bytes = await getProviderAttachment(account, token, messageId, attachmentId);
    const filename = attachment.filename.replace(/[\r\n"\\]/g, "_").slice(0, 120);
    return new Response(bytes, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${filename}"`,
        "content-length": String(bytes.byteLength),
      },
    });
  });
}

export async function handleConnectedFolders(request, env, accountId) {
  return withConnectedAccount(env, accountId, (account, token) =>
    providerFolders(account, token, fetch, new URL(request.url).searchParams.has("browse"), true).then((folders) => json({ folders })));
}

export async function handleConnectedThreadAction(request, env, accountId) {
  const body = await readJson(request);
  if (!body.threadId || typeof body.threadId !== "string" || body.threadId.length > 1000) {
    throw new HttpError(400, "thread id is required");
  }
  if (!["read", "unread", "archive", "trash", "move"].includes(body.action)) {
    throw new HttpError(400, "unsupported mail action");
  }
  return withConnectedAccount(env, accountId, async (account, token) => {
    if (body.action === "move" && !(await providerFolders(account, token)).some(f => f.id === body.folderId)) {
      throw new HttpError(400, "Choose an available folder");
    }
    await changeProviderThread(account, token, body.threadId, body.action, fetch, body.folderId);
    return json({ ok: true });
  });
}

export async function handleConnectedSend(request, env, accountId) {
  const body = await readJson(request);
  const to = Array.isArray(body.to) ? body.to.map((v) => String(v).trim().toLowerCase()).filter(Boolean) : [];
  const cc = Array.isArray(body.cc) ? body.cc.map((v) => String(v).trim().toLowerCase()).filter(Boolean) : [];
  const bcc = Array.isArray(body.bcc) ? body.bcc.map((v) => String(v).trim().toLowerCase()).filter(Boolean) : [];
  if (!to.length || to.length + cc.length + bcc.length > 20 || [...to, ...cc, ...bcc].some((v) => !isEmail(v))) {
    throw new HttpError(400, "choose 1 to 20 valid recipients");
  }
  const text = typeof body.text === "string" ? body.text.slice(0, 50000) : "";
  if (!text.trim()) throw new HttpError(400, "message text is required");
  if (body.attachments?.length) throw new HttpError(400, "connected-account attachments are not available yet");
  return withConnectedAccount(env, accountId, async (account, token) => {
    await sendProviderMail(account, token, {
      to, cc, bcc, text, subject: String(body.subject || "").slice(0, 200),
      replyThreadId: typeof body.replyThreadId === "string" ? body.replyThreadId : null,
      replyMessageId: typeof body.replyMessageId === "string" ? body.replyMessageId : null,
    });
    return json({ ok: true, status: "submitted" });
  });
}

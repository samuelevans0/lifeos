// The Temp Mail REST API. No checkOrigin/requireSession calls here on
// purpose -- src/index.js gates the whole /api/* namespace centrally, the
// same pattern src/api/calendar.js documents and follows.
import { json, readJson, HttpError } from "../lib/http.js";
import { isLocalPart } from "../lib/validate.js";
import { revealImages } from "../lib/reveal-images.js";
import { frameEmailHtml } from "../lib/email-frame.js";
import {
  listAddresses, createAddress, updateAddress, deleteAddress, findAddressByLocalPart, findAddressById,
  listInbox, getMessage, markRead, markUnread, deleteMessage,
  getTmSettings, setDefaultExpiryHours,
} from "../db/tempmail.js";

const PAGE_SIZE = 50;
const EXPIRY_HOURS_MAX = 720;

function addressJson(row, domain) {
  return { ...row, email: `${row.localPart}@${domain}` };
}

function text(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) || null : null;
}

function randomLocalPart() {
  return `mail-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

function expiryFromBody(body, now, fallbackHours) {
  if (body.expiresAt === null || body.burnMode === "manual") return { expiresAt: null };
  if (body.expiresAt !== undefined) {
    const expiresAt = Number(body.expiresAt);
    if (!Number.isInteger(expiresAt) || expiresAt <= now) return { error: "burn date must be in the future" };
    return { expiresAt };
  }
  const value = body.expiryHours === undefined ? fallbackHours : body.expiryHours;
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours <= 0 || hours > EXPIRY_HOURS_MAX) {
    return { error: `hours must be greater than 0 and no more than ${EXPIRY_HOURS_MAX}` };
  }
  return { expiresAt: now + Math.round(hours * 3600) };
}

export async function handleListAddresses(request, env) {
  const domain = (env.MAIL_DOMAIN || "").toLowerCase();
  const rows = await listAddresses(env.DB);
  return json({ addresses: rows.map((r) => addressJson(r, domain)) });
}

export async function handleCreateAddress(request, env) {
  const domain = (env.MAIL_DOMAIN || "").toLowerCase();
  const body = await readJson(request);
  let local = typeof body.localPart === "string" ? body.localPart.trim().toLowerCase() : "";
  if (!local) {
    // A blank name is intentionally useful: it means "make me a private,
    // random address" instead of making the person think up a throwaway one.
    do { local = randomLocalPart(); } while (await findAddressByLocalPart(env.DB, local));
  }
  if (!isLocalPart(local)) return json({ error: "invalid address name" }, 400);
  const label = text(body.title ?? body.label, 80);
  const description = text(body.description, 500);
  if (await findAddressByLocalPart(env.DB, local)) return json({ error: "address already exists" }, 409);

  const now = Math.floor(Date.now() / 1000);
  const fallbackHours = (await getTmSettings(env.DB)).defaultExpiryHours;
  const { expiresAt, error } = expiryFromBody(body, now, fallbackHours);
  if (error) return json({ error }, 400);

  const id = crypto.randomUUID();
  await createAddress(env.DB, { id, localPart: local, label, description, createdAt: now, expiresAt });
  return json({ id, localPart: local, email: `${local}@${domain}`, label, title: label, description, expiresAt });
}

export async function handleRelabelAddress(request, env, url) {
  const id = url.pathname.split("/").pop();
  const body = await readJson(request);

  // Validate everything before writing anything -- a request with a valid
  // label and an invalid expiresAt used to write the label first and only
  // THEN 400 on expiresAt, silently persisting half the request.
  const existing = await findAddressById(env.DB, id);
  if (!existing) throw new HttpError(404, "not found");
  const now = Math.floor(Date.now() / 1000);
  const changingExpiry = body.expiresAt !== undefined || body.expiryHours !== undefined || body.burnMode === "manual";
  const schedule = changingExpiry ? expiryFromBody(body, now, null) : { expiresAt: existing.expiresAt };
  if (schedule.error) return json({ error: schedule.error }, 400);
  const label = body.title !== undefined || body.label !== undefined ? text(body.title ?? body.label, 80) : existing.label;
  const description = body.description !== undefined ? text(body.description, 500) : existing.description;
  await updateAddress(env.DB, id, { label, description, expiresAt: schedule.expiresAt });
  return json({ ok: true, address: addressJson({ ...existing, label, title: label, description, expiresAt: schedule.expiresAt }, (env.MAIL_DOMAIN || "").toLowerCase()) });
}

export async function handleDeleteAddress(request, env, url) {
  const id = url.pathname.split("/").pop();
  await deleteAddress(env.DB, id);
  return json({ ok: true });
}

export async function handleInbox(request, env, url) {
  const addressId = url.searchParams.get("address_id");
  const cursor = url.searchParams.get("cursor");
  const page = await listInbox(env.DB, { addressId, cursor, pageSize: PAGE_SIZE });
  return json({ messages: page.messages, next_cursor: page.nextCursor });
}

export async function handleGetMessage(request, env, url) {
  const id = url.pathname.split("/").pop();
  const row = await getMessage(env.DB, id);
  if (!row) throw new HttpError(404, "not found");
  if (row.readAt == null) await markRead(env.DB, id, Math.floor(Date.now() / 1000));
  const fresh = await getMessage(env.DB, id);
  return json({ message: { ...fresh, read: true }, attachments: fresh.attachments });
}

// Same CSP-scoping fix as src/api/mail.js's handleMessageBody -- see that
// file's comment. Not shared code: this queries tm_messages, Mail's queries
// mail_messages, and the two schemas are unrelated enough that a shared
// helper would need to take the row shape as a parameter anyway, buying
// nothing over two short functions.
export async function handleMessageBody(request, env, url) {
  const segments = url.pathname.split("/"); // /api/tempmail/messages/:id/body
  const id = segments[segments.length - 2];
  const row = await getMessage(env.DB, id);
  if (!row || !row.htmlBody) return new Response("", { status: 404 });
  const showImages = url.searchParams.get("images") === "1";
  const html = showImages ? revealImages(row.htmlBody) : row.htmlBody;
  return new Response(frameEmailHtml(html), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src * data:; script-src 'none';",
    },
  });
}

export async function handleDeleteMessage(request, env, url) {
  // /api/tempmail/messages/:id -- the id is the last segment.
  const id = url.pathname.split("/").pop();
  const existing = await getMessage(env.DB, id);
  if (!existing) throw new HttpError(404, "not found");
  await deleteMessage(env.DB, id);
  return json({ ok: true });
}

export async function handleMarkUnread(request, env, url) {
  // /api/tempmail/messages/:id/unread -- the id is the second-to-last
  // segment (the last is the literal "unread").
  const segments = url.pathname.split("/");
  const id = segments[segments.length - 2];
  await markUnread(env.DB, id);
  return json({ ok: true });
}

export async function handleGetTempmailSettings(request, env) {
  const { defaultExpiryHours } = await getTmSettings(env.DB);
  return json({ defaultExpiryHours });
}

export async function handleSetTempmailSettings(request, env) {
  const body = await readJson(request);
  const hours = Number(body.defaultExpiryHours);
  if (!Number.isInteger(hours) || hours < 1 || hours > EXPIRY_HOURS_MAX) {
    return json({ error: `default expiry must be between 1 and ${EXPIRY_HOURS_MAX} hours` }, 400);
  }
  await setDefaultExpiryHours(env.DB, hours);
  return json({ defaultExpiryHours: hours });
}

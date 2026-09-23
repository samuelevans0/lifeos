import { isLocalPart } from "../../src/lib/validate.js";
import {
  createAddress, findAddressById, findAddressByLocalPart, getMessage, getTmSettings,
  listAddresses, listInbox, markRead, markUnread, updateAddress,
} from "../../src/db/tempmail.js";

function domain(env) { return (env.MAIL_DOMAIN || "").toLowerCase(); }

function displayAddress(row, mailDomain) {
  return { ...row, email: mailDomain ? `${row.localPart}@${mailDomain}` : null };
}

function expiry(input, now, fallbackHours) {
  if (input.expiresAt === null) return null;
  if (input.expiresAt !== undefined) {
    if (!Number.isInteger(input.expiresAt) || input.expiresAt <= now) throw new Error("The burn date must be in the future.");
    return input.expiresAt;
  }
  const hours = input.expiryHours ?? fallbackHours;
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) throw new Error("Expiry must be 1 to 720 hours.");
  return now + hours * 3600;
}

export async function listTempmailAddresses(env) {
  return { addresses: (await listAddresses(env.DB)).map((row) => displayAddress(row, domain(env))) };
}

export async function saveTempmailAddress(env, input) {
  if (input.expiryHours !== undefined && input.expiresAt !== undefined) {
    throw new Error("Choose expiryHours or expiresAt, not both.");
  }
  const now = Math.floor(Date.now() / 1000);
  const mailDomain = domain(env);
  if (!mailDomain) throw new Error("The Temp Mail domain is not configured for this connector.");
  if (input.id) {
    const existing = await findAddressById(env.DB, input.id);
    if (!existing) throw new Error("That Temp Mail address does not exist.");
    const label = input.title === undefined ? existing.label : String(input.title || "").trim().slice(0, 80) || null;
    const description = input.description === undefined ? existing.description : String(input.description || "").trim().slice(0, 500) || null;
    const expiresAt = input.expiresAt === undefined && input.expiryHours === undefined
      ? existing.expiresAt : expiry(input, now, (await getTmSettings(env.DB)).defaultExpiryHours);
    await updateAddress(env.DB, input.id, { label, description, expiresAt });
    return { address: displayAddress({ ...existing, label, title: label, description, expiresAt }, mailDomain) };
  }
  let localPart = String(input.localPart || "").trim().toLowerCase();
  if (!localPart) {
    do { localPart = `mail-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`; }
    while (await findAddressByLocalPart(env.DB, localPart));
  }
  if (!isLocalPart(localPart)) throw new Error("Invalid Temp Mail address name.");
  if (await findAddressByLocalPart(env.DB, localPart)) throw new Error("That Temp Mail address already exists.");
  const label = String(input.title || "").trim().slice(0, 80) || null;
  const description = String(input.description || "").trim().slice(0, 500) || null;
  const expiresAt = expiry(input, now, (await getTmSettings(env.DB)).defaultExpiryHours);
  const id = crypto.randomUUID();
  await createAddress(env.DB, { id, localPart, label, description, createdAt: now, expiresAt });
  return { address: displayAddress({ id, localPart, label, title: label, description, createdAt: now, expiresAt }, mailDomain) };
}

export async function listTempmailMessages(env, { addressId, cursor, limit = 20 } = {}) {
  if (addressId && !await findAddressById(env.DB, addressId)) throw new Error("That Temp Mail address does not exist.");
  const page = await listInbox(env.DB, { addressId, cursor, pageSize: limit });
  return { messages: page.messages, nextCursor: page.nextCursor };
}

export async function readTempmailMessage(env, id) {
  const message = await getMessage(env.DB, id);
  if (!message) throw new Error("That Temp Mail message does not exist.");
  const text = message.textBody || "";
  return {
    message: {
      id: message.id, addressId: message.addressId,
      from: { name: message.fromName, address: message.fromAddr },
      to: message.toAddr, subject: message.subject,
      text: text.length > 20_000 ? `${text.slice(0, 20_000)}\n\n[Message truncated by SamuelOS MCP.]` : text,
      attachments: message.attachments.map((att) => ({ filename: att.filename, mime: att.mime, size: att.size })),
      read: message.read, createdAt: message.createdAt,
    },
  };
}

export async function setTempmailRead(env, id, read) {
  if (!await getMessage(env.DB, id)) throw new Error("That Temp Mail message does not exist.");
  if (read) await markRead(env.DB, id, Math.floor(Date.now() / 1000));
  else await markUnread(env.DB, id);
  return { id, read };
}

import { farmLabel } from "./farm-mail.js";
import { json, readJson, HttpError } from "../lib/http.js";
import {
  listFolders, createFolder, renameFolder, deleteFolder, listAddresses,
  listThreads, getThread, markThreadRead, markThreadUnread, moveThread,
  getMessageBody, searchMail, getThreadFolder, deleteThread,
} from "../db/mail.js";
import { getMailSettings, setMailSettings } from "../db/mail-push.js";
import { revealImages } from "../lib/reveal-images.js";
import { mailBodyResponse, preparedBody } from "../lib/email-frame.js";

const PAGE_SIZE = 50;

export async function handleListFolders(request, env) {
  const [folders, { badgeEnabled }] = await Promise.all([listFolders(env.DB), getMailSettings(env.DB)]);
  return json({ folders, badgeEnabled });
}

export async function handleListMailAddresses(request, env) {
  const domain = env.PERSONAL_MAIL_DOMAIN || "";
  const addresses = (await listAddresses(env.DB)).map((address) => ({
    ...address,
    email: domain ? `${address.localPart}@${domain}` : address.localPart,
  }));
  return json({ addresses });
}

export async function handleCreateFolder(request, env) {
  const body = await readJson(request);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return json({ error: "name is required" }, 400);
  const id = crypto.randomUUID();
  const parentId = body.parentId ?? null;
  if (parentId !== null && typeof parentId !== "string") return json({ error: "Invalid parent folder" }, 400);
  const created = await createFolder(env.DB, { id, name, parentId, sortOrder: 100, createdAt: Math.floor(Date.now() / 1000) });
  if (!created) return json({ error: "Parent folder no longer exists" }, 409);
  return json({ id, name, parentId });
}

export async function handleRenameFolder(request, env, url) {
  const id = url.pathname.split("/").pop();
  const body = await readJson(request);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return json({ error: "name is required" }, 400);
  try { await renameFolder(env.DB, id, name); }
  catch (err) { return json({ error: err.message }, 400); }
  return json({ ok: true });
}

export async function handleDeleteFolder(request, env, url) {
  const id = url.pathname.split("/").pop();
  try { await deleteFolder(env.DB, id); }
  catch (err) { return json({ error: err.message }, 400); }
  return json({ ok: true });
}

export async function handleListThreads(request, env, url) {
  const folderId = url.searchParams.get("folder_id");
  const cursor = url.searchParams.get("cursor");
  const page = await listThreads(env.DB, { folderId, cursor, pageSize: PAGE_SIZE });
  return json({ threads: page.threads, next_cursor: page.nextCursor });
}

export async function handleGetThread(request, env, url) {
  const id = url.pathname.split("/").pop();
  const row = await getThread(env.DB, id);
  if (!row) throw new HttpError(404, "not found");
  // Fetched ahead of a tap: ready to show, but not opened, so still unread.
  if (url.searchParams.get("preview") === "1") {
    const last = row.messages.at(-1);
    if (last?.hasHtml) row.body = await preparedBody(last.id, (await getMessageBody(env.DB, last.id)).htmlBody);
    return json(row);
  }
  await markThreadRead(env.DB, id, Math.floor(Date.now() / 1000));
  // Preserve which messages were unread when opened so the view expands them.
  // The persisted thread is already marked read for badges and future requests.
  row.thread.unreadCount = 0;
  return json(row);
}

export async function handlePatchThread(request, env, url) {
  const id = url.pathname.split("/").pop();
  const body = await readJson(request);
  if (body.folderId) await moveThread(env.DB, id, body.folderId);
  if (body.unread === true) await markThreadUnread(env.DB, id);
  return json({ ok: true });
}

// Delete means different things depending on where the thread already is --
// the same convention Gmail uses. From anywhere else, it's a soft delete
// (move to Trash, recoverable). From Trash itself, there is nowhere further
// to move it, so this is the one place a thread is actually destroyed:
// messages, attachments, search rows and their R2 objects, all gone.
export async function handleDeleteThread(request, env, url) {
  const id = url.pathname.split("/").pop();
  const folderId = await getThreadFolder(env.DB, id);
  if (folderId === "trash") {
    const r2Keys = await deleteThread(env.DB, id);
    if (r2Keys.length) {
      await Promise.all(r2Keys.map((key) => env.MAIL_STORE.delete(key).catch(() => {})));
    }
    return json({ ok: true, deleted: true });
  }
  await moveThread(env.DB, id, "trash");
  return json({ ok: true, trashed: true });
}

// Served with its OWN Content-Security-Policy header, distinct from the app
// shell's -- this is what lets the thread view point its sandboxed iframe's
// `src` here instead of assigning `srcdoc`, so THIS response's CSP governs
// rendering instead of public/index.html's meta tag. See the design doc Â§7.4
// and [[A srcdoc iframe inherits the page CSP, so sanitised email HTML
// renders unstyled]].
export async function handleMessageBody(request, env, url) {
  const segments = url.pathname.split("/"); // /api/mail/messages/:id/body
  const id = segments[segments.length - 2];
  const row = await getMessageBody(env.DB, id);
  if (!row || !row.htmlBody) return new Response("", { status: 404 });
  const showImages = url.searchParams.get("images") === "1";
  const html = showImages ? revealImages(row.htmlBody) : row.htmlBody;
  return mailBodyResponse(html, showImages);
}

export async function handleDownloadAttachment(request, env, url) {
  const segments = url.pathname.split("/"); // /api/mail/attachments/:id/download
  const id = segments[segments.length - 2];
  const row = await env.DB.prepare("SELECT * FROM mail_attachments WHERE id = ?").bind(id).first();
  if (!row) throw new HttpError(404, "not found");
  const obj = await env.MAIL_STORE.get(row.r2_key);
  if (!obj) throw new HttpError(404, "not found");
  return new Response(obj.body, {
    headers: {
      "content-type": row.mime,
      "content-disposition": `attachment; filename="${row.filename.replace(/"/g, "")}"`,
      "content-length": String(row.size),
    },
  });
}

export async function handleSearchMail(request, env, url) {
  const q = url.searchParams.get("q") || "";
  const cursor = url.searchParams.get("cursor");
  if (!q.trim()) return json({ threads: [], next_cursor: null });
  const page = await searchMail(env.DB, { q, cursor, pageSize: PAGE_SIZE });
  return json({ threads: page.threads, next_cursor: page.nextCursor });
}

export async function handleGetMailSettings(request, env) {
  const settings = await getMailSettings(env.DB);
  const label = farmLabel(env);
  if (label) settings.farmLabel = label;
  else if (env.FARM_MAIL_LABEL?.trim()) settings.farmPending = env.FARM_MAIL_LABEL.trim();
  return json(settings, 200, { "Cache-Control": "private, no-store" });
}

export async function handleSetMailSettings(request, env) {
  const body = await readJson(request);
  for (const key of ["badgeEnabled", "reminderEnabled"]) {
    if (body[key] !== undefined && typeof body[key] !== "boolean") return json({ error: key + " must be boolean" }, 400);
  }
  if (body.pushEnabled !== undefined && typeof body.pushEnabled !== "boolean") return json({ error: "pushEnabled must be boolean" }, 400);
  if (body.aiSendEnabled !== undefined && typeof body.aiSendEnabled !== "boolean") return json({ error: "aiSendEnabled must be boolean" }, 400);
  return json(await setMailSettings(env.DB, body));
}

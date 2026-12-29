import { HttpError } from "../lib/http.js";
import { connectedAccessToken } from "./mail-accounts.js";
import { notifyNewMail } from "./mail-push.js";
import { gmailHistoryBaseline, gmailInboxChanges, gmailNotificationMessage } from "../lib/connected-mail.js";
import { markConnectedAccountNeedsLogin } from "../db/mail-accounts.js";

async function saveCursor(db, id, historyId, now) {
  await db.prepare("UPDATE mail_connected_accounts SET last_history_id = ?, last_synced_at = ? WHERE id = ?")
    .bind(historyId, now, id).run();
}

export async function pollConnectedGmail(env, now = Math.floor(Date.now() / 1000), fetchImpl = fetch) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM mail_connected_accounts WHERE provider = 'gmail' AND status = 'connected'",
  ).all();
  for (const account of results || []) {
    if (account.last_synced_at && now - account.last_synced_at < 55) continue;
    try {
      const token = await connectedAccessToken(env, account, fetchImpl);
      if (!account.last_history_id) {
        await saveCursor(env.DB, account.id, await gmailHistoryBaseline(token, fetchImpl), now);
        continue;
      }
      let changes;
      try {
        changes = await gmailInboxChanges(token, account.last_history_id, fetchImpl);
      } catch (err) {
        if (err.status !== 404) throw err;
        // Gmail expires old cursors. Rebaseline without notifying historical mail.
        await saveCursor(env.DB, account.id, await gmailHistoryBaseline(token, fetchImpl), now);
        continue;
      }
      const messages = (await Promise.all(changes.messageIds.map(async (id) => {
        try { return await gmailNotificationMessage(token, id, fetchImpl); }
        catch (err) { if (err.status === 404) return null; throw err; }
      }))).filter(Boolean);
      if (messages.length) {
        const last = messages[messages.length - 1];
        await notifyNewMail(env, {
          id: last.id, threadId: last.threadId, fromAddr: last.fromAddr, fromName: last.fromName,
          subject: last.subject, accountEmail: account.email, count: messages.length,
        });
      }
      await saveCursor(env.DB, account.id, changes.historyId, now);
    } catch (err) {
      if (err instanceof HttpError && err.status === 409) {
        try { await markConnectedAccountNeedsLogin(env.DB, account.id); }
        catch { /* the poll failure below is still reported */ }
      }
      console.error("Gmail notification poll failed", account.id, err?.message || String(err));
    }
  }
}

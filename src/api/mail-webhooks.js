import { json } from "../lib/http.js";
import { verifyResendWebhook } from "../lib/resend.js";
import { updateOutboundStatus } from "../db/mail.js";

const RANK = { sending: 0, sent: 1, delivered: 2, bounced: 3, complained: 3 };
const EVENT_STATUS = {
  "email.sent": "sent",
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "complained",
};

export async function handleResendWebhook(request, env) {
  const body = await request.text();
  if (!(await verifyResendWebhook(request, env.RESEND_WEBHOOK_SECRET || "", body))) {
    return json({ error: "unauthorized" }, 401);
  }
  let event = null;
  try { event = JSON.parse(body); } catch { return json({ error: "bad json" }, 400); }
  const status = EVENT_STATUS[event?.type];
  const emailId = event?.data?.email_id;
  if (!status || !emailId) return json({ ok: true });
  const row = await env.DB.prepare("SELECT id, status FROM mail_messages WHERE resend_id = ?").bind(emailId).first();
  if (!row) return json({ ok: true });
  // Resend assigns the ID recipients actually quote. Even a same-status
  // email.sent event can be the first time we learn it.
  const raw = event.data.message_id;
  if (typeof raw === "string" && /^(?:<[^<>\s]+>|[^<>\s]+)$/.test(raw) && raw.length <= 998) {
    const header = raw.startsWith("<") ? raw : `<${raw}>`;
    await env.DB.prepare("UPDATE mail_messages SET message_id_hdr = ? WHERE id = ? AND direction = 'out'")
      .bind(header, row.id).run();
  }
  if ((RANK[status] ?? -1) > (RANK[row.status] ?? 99)) {
    await updateOutboundStatus(env.DB, row.id, { status });
  }
  return json({ ok: true });
}

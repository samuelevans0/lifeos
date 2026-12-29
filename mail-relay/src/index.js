// Inbound mail relay for LifeOS. Picks the ingest endpoint and its secret from
// the recipient's domain, signs the raw message and posts it. The signature
// scheme must match src/lib/tempmail-hmac.js and src/lib/mail-hmac.js. Each
// endpoint keeps its own secret, so one cannot forge mail into the other.
const MAX_BYTES = 10 * 1024 * 1024;
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function routeFor(to, env) {
  if (to.lastIndexOf("@") < 1) return null;
  const domain = to.slice(to.lastIndexOf("@") + 1).trim().toLowerCase();
  if (domain === env.TEMP_MAIL_DOMAIN) return { path: "/ingest", secret: env.INGEST_SECRET };
  if (domain === env.PERSONAL_MAIL_DOMAIN) return { path: "/ingest/mail", secret: env.MAIL_INGEST_SECRET };
  return null;
}

async function sign(secret, ts, raw) {
  const bodyHash = hex(await crypto.subtle.digest("SHA-256", raw));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${bodyHash}`)));
}

export default {
  async email(message, env) {
    const route = routeFor(message.to, env);
    if (!route) {
      message.setReject("550 5.1.1 no such mailbox");
      return;
    }
    if (!route.secret) throw new Error(`no secret set for ${route.path}`);
    if (message.rawSize > MAX_BYTES) {
      message.setReject("552 message too large");
      return;
    }

    const raw = await new Response(message.raw).arrayBuffer();
    const ts = Math.floor(Date.now() / 1000).toString();
    const signature = await sign(route.secret, ts, raw);

    const delivery = crypto.randomUUID();
    let res = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 250));
      try {
        res = await fetch(env.APP_ORIGIN + route.path, {
          method: "POST",
          headers: {
            "content-type": "message/rfc822",
            "x-mail-timestamp": ts,
            "x-mail-signature": signature,
            "x-mail-delivery": delivery,
            "x-mail-from": message.from,
            "x-mail-to": message.to,
          },
          body: raw,
        });
        if (res.ok) break;
      } catch {
        res = null;
      }
    }
    if (!res || !res.ok) throw new Error("ingest unavailable, retry later");

    const data = await res.json();
    if (data.action !== "accept" && data.action !== "reject") throw new Error("invalid ingest response");
    if (data.action === "reject") message.setReject(data.reason || "550 no such mailbox");
  },
};

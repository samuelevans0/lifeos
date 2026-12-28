import { HttpError, json, readJson } from "../lib/http.js";

function endpoint(env) {
  if (!env.FARM_MAIL_TOKEN?.trim() || !URL.canParse(env.FARM_MAIL_URL)) return null;
  const url = new URL(env.FARM_MAIL_URL);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      url.pathname !== "/api/admin/mail") return null;
  return url;
}

export function farmLabel(env) {
  return endpoint(env) ? env.FARM_MAIL_LABEL?.trim() || "Farm" : null;
}

function outgoing({ id, to, subject, body, key }) {
  const valid = value => typeof value === "string" && value.trim() && !/[\r\n]/.test(value);
  if (typeof body !== "string" || !body.trim() || typeof key !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
    throw new HttpError(400, "Invalid message");
  }
  if (valid(id) && to === undefined && subject === undefined) return { id, body, key };
  if (id === undefined && valid(to) && valid(subject)) return { to, subject, body, key };
  throw new HttpError(400, "Invalid recipient or subject");
}

function summary({ id, from, subject, date }) {
  if (![id, from, subject].every(field => typeof field === "string")) throw new Error("Invalid message");
  return { id, from, subject, date };
}

export async function handleFarmMail(request, env, url, send = fetch) {
  const target = endpoint(env);
  if (!target) throw new HttpError(503, "Inbox unavailable");
  const init = {
    method: request.method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + env.FARM_MAIL_TOKEN },
  };
  const id = url.searchParams.get("id");
  const after = url.searchParams.get("after");
  if (request.method === "POST") {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(outgoing(await readJson(request, 128 * 1024)));
  } else if (request.method === "GET") {
    if (id) target.searchParams.set("id", id);
    else if (after) target.searchParams.set("after", after);
  } else throw new HttpError(405, "Method not allowed");

  const headers = { "Cache-Control": "private, no-store" };
  try {
    const res = await send(target.href, init);
    if (!res.ok) {
      const status = [400, 404, 409, 413, 429].includes(res.status) ? res.status : 502;
      return json({ error: "Mail request failed" }, status, headers);
    }
    const data = await res.json();
    if (request.method === "POST") {
      if (data.sent === true) return json({ sent: true }, 200, headers);
    } else if (id) {
      if (data.id === id && typeof data.text === "string") return json({ ...summary(data), text: data.text }, 200, headers);
    } else {
      return json({ messages: data.messages.map(summary), next: data.next || null }, 200, headers);
    }
  } catch {
    // Provider failures can include sensitive request details.
  }
  return json({ error: "Inbox unavailable" }, 502, headers);
}

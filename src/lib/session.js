import { HttpError } from "./http.js";
import { verifySession } from "../db/sessions.js";

const COOKIE = "sos_session";
export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export function sessionCookie(token, maxAgeSec = SESSION_TTL_MS / 1000) {
  return `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;
}

export function clearCookie() {
  return `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

export function readCookie(request) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=");
  }
  return null;
}

export async function requireSession(request, env) {
  const token = readCookie(request);
  if (!token) throw new HttpError(401, "unauthorized");
  const session = await verifySession(env.DB, token);
  if (!session) throw new HttpError(401, "unauthorized");
  return session;
}

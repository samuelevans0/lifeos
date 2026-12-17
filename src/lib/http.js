export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers });
}

// The body as text, refused from its declared length or at the first byte past
// the limit, so an oversized one is never held in memory.
export async function readText(request, maxBytes) {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new HttpError(413, "payload too large");
  if (!request.body) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new HttpError(413, "payload too large");
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

export async function readJson(request, maxBytes = 1024 * 1024) {
  const text = await readText(request, maxBytes);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid json");
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new HttpError(400, "invalid json");
  }
  return data;
}

export function checkOrigin(request) {
  const origin = request.headers.get("origin");
  return !!origin && origin === new URL(request.url).origin;
}

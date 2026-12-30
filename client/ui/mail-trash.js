import { dropCachedThreads } from "./mail-cache.js";

// Trashing is instant on screen: rows go at once and the move finishes behind
// them. This remembers what is on its way, so a list that was requested before
// the move finished can't bring the mail back.
const moved = new Map();
// Gmail's inbox listing can trail its own trash action by a moment.
const PROVIDER_LAG_MS = 10_000;
const RETRY_DELAYS_MS = [1000, 3000];

export const threadKey = (thread) => `${thread.native ? "native" : thread.accountId}:${thread.id}`;

// `requestedAt` is when the list holding these threads was asked for.
export function withoutTrashed(threads, requestedAt) {
  return threads.filter((thread) => !(requestedAt <= moved.get(threadKey(thread))));
}

async function moveOne(fetchImpl, thread) {
  // Never DELETE here: the server treats that on a thread already in Trash as
  // "delete forever", so a retry could destroy it. These two are repeatable.
  const [path, method, body] = thread.native
    ? [`/api/mail/threads/${encodeURIComponent(thread.id)}`, "PATCH", { folderId: "trash" }]
    : [`/api/mail/accounts/${encodeURIComponent(thread.accountId)}/action`, "POST", { threadId: thread.id, action: "trash" }];
  for (let attempt = 0; ; attempt++) {
    // keepalive lets the move finish if the app is closed straight after.
    const response = await fetchImpl(path, {
      method, keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).catch(() => null);
    if (response?.ok) return;
    const temporary = !response || response.status === 429 || response.status >= 500;
    if (!temporary || attempt === RETRY_DELAYS_MS.length) throw new Error("move to trash failed");
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

// Resolves with the threads that could not be moved.
export async function trashThreads(fetchImpl, threads) {
  for (const thread of threads) moved.set(threadKey(thread), Infinity);
  dropCachedThreads(threads);
  const failed = [];
  await Promise.all(threads.map(async (thread) => {
    try {
      await moveOne(fetchImpl, thread);
      moved.set(threadKey(thread), Date.now() + (thread.native ? 0 : PROVIDER_LAG_MS));
    } catch (err) {
      console.error("trash failed:", err);
      moved.delete(threadKey(thread));
      failed.push(thread);
    }
  }));
  return failed;
}

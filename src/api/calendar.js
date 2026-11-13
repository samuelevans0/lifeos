// The subscribed-feed endpoints.
//
// The load-bearing decision here is that /refresh takes NO url argument.
// An endpoint that fetches a caller-supplied URL is server-side request
// forgery, and a session gate in front of it is a mitigation, not a fix.
// The URL is REGISTERED by POST /api/calendar-feed, validated once at that
// moment, and stored; every fetch afterwards can only reach a host a
// previously authenticated request deliberately chose.
//
// No checkOrigin/requireSession here on purpose -- src/index.js gates the
// whole /api/* namespace centrally (Task 15B). Re-adding either would
// reintroduce the per-handler belief that produced the /api/setup hole.

import { json, readJson, HttpError } from "../lib/http.js";
import { todayCivil, addDays } from "../../shared/civil.js";
import { parseIcs } from "../lib/ics.js";
import { getDebriefState } from "../db/debrief.js";
import {
  getFeed, saveFeed, deleteFeed, recordAttempt, recordSuccess, recordNotModified,
} from "../db/calendar.js";

const MAX_BYTES = 5 * 1024 * 1024;
const RATE_LIMIT_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10000;
const WINDOW_DAYS = 365;

// Each of these is a distinct way to point a URL at something that is not a
// public calendar server.
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const IPV6 = /^\[.*\]$/;
const ALL_DIGITS = /^\d+$/;

export function normaliseFeedUrl(raw) {
  // webcal:// is not a real protocol -- it means "this is a calendar, fetch
  // it over https". Rewritten as a string before parsing, because the URL API
  // refuses to reassign .protocol between a non-special and a special scheme.
  const text = String(raw || "").trim().replace(/^webcal:\/\//i, "https://");
  if (!text) throw new HttpError(400, "that is not a URL");

  let url;
  try {
    url = new URL(text);
  } catch {
    throw new HttpError(400, "that is not a URL");
  }

  if (url.protocol !== "https:") throw new HttpError(400, "the calendar URL has to be https");
  if (url.username || url.password) {
    throw new HttpError(400, "take the username and password out of that URL");
  }

  const host = url.hostname.toLowerCase();
  if (IPV4.test(host) || IPV6.test(host) || ALL_DIGITS.test(host)) {
    throw new HttpError(400, "that has to be a hostname, not an IP address");
  }
  if (host === "localhost" || host.endsWith(".localhost")
    || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new HttpError(400, "that host is not reachable from the server");
  }

  return url.toString();
}

// Reads the body with a hard ceiling. A `content-length` header cannot be
// trusted (a hostile or broken server may omit it), so the cap is enforced on
// the bytes actually received.
async function readCapped(response, maxBytes) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("the calendar feed is too large");
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(merged);
}

export async function refreshFeed(env, {
  force = false, now = Date.now, fetchImpl = fetch, maxBytes = MAX_BYTES,
} = {}) {
  const feed = await getFeed(env.DB);
  if (!feed) return { status: "none", feed: null };

  const at = now();
  if (!force && feed.lastAttemptAt && at - feed.lastAttemptAt < RATE_LIMIT_MS) {
    return { status: "fresh", feed };
  }

  // Stamped before the fetch, so a request that dies mid-flight still leaves
  // evidence that it was tried.
  await recordAttempt(env.DB, { id: feed.id, atMs: at });

  try {
    const headers = {};
    if (feed.etag) headers["If-None-Match"] = feed.etag;
    if (feed.lastModified) headers["If-Modified-Since"] = feed.lastModified;

    const init = { headers, redirect: "follow" };
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      init.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    }

    const response = await fetchImpl(feed.url, init);

    if (response.status === 304) {
      await recordNotModified(env.DB, { id: feed.id, atMs: at });
      return { status: "notmodified", feed: await getFeed(env.DB) };
    }

    if (!response.ok) {
      throw new Error(`the calendar server answered ${response.status}`);
    }

    const text = await readCapped(response, maxBytes);
    const { timezone } = await getDebriefState(env.DB);
    const today = todayCivil(at, timezone);
    const from = addDays(today, -WINDOW_DAYS);
    const to = addDays(today, WINDOW_DAYS);

    const parsed = parseIcs(text, { timezone, from, to });

    await recordSuccess(env.DB, {
      id: feed.id,
      atMs: at,
      etag: response.headers.get("etag"),
      lastModified: response.headers.get("last-modified"),
      eventsJson: JSON.stringify(parsed.events),
      unsupportedJson: JSON.stringify(parsed.unsupported),
      eventCount: parsed.events.length,
      skipped: parsed.skipped,
      expandedFrom: from,
      expandedTo: to,
    });

    return { status: "updated", feed: await getFeed(env.DB) };
  } catch (err) {
    // Recorded, never swallowed, and never rethrown into the caller: a broken
    // feed must not blank the calendar or 500 the app. The message is what
    // Settings shows him, so it has to survive.
    await recordAttempt(env.DB, {
      id: feed.id,
      atMs: at,
      error: String(err && err.message ? err.message : err).slice(0, 300),
    });
    return { status: "error", feed: await getFeed(env.DB) };
  }
}

export async function handleCalendarFeedGet(request, env) {
  return json({ feed: await getFeed(env.DB) });
}

export async function handleCalendarFeedPost(request, env, deps = {}) {
  const body = await readJson(request);
  const url = normaliseFeedUrl(body.url);
  const label = String(body.label || "").trim().slice(0, 60) || "Subscribed";

  await saveFeed(env.DB, { id: crypto.randomUUID(), url, label, createdAt: Date.now() });

  // Refresh immediately, so saving either proves itself or says why not. A
  // save that reports success and leaves an empty calendar behind is the
  // failure this avoids.
  const result = await refreshFeed(env, { ...deps, force: true });
  return json({ status: result.status, feed: result.feed });
}

export async function handleCalendarFeedDelete(request, env) {
  await deleteFeed(env.DB);
  return json({ ok: true });
}

export async function handleCalendarFeedRefresh(request, env, deps = {}) {
  // Deliberately reads nothing from the request body. See this file's header.
  const result = await refreshFeed(env, { ...deps, force: true });
  return json({ status: result.status, feed: result.feed });
}

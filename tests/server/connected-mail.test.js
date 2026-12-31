import { expect, it } from "vitest";
import {
  changeProviderThread, providerFolders, getProviderAttachment, getProviderThread, listProviderInbox,
  normalizeGmailMessage, normalizeOutlookMessage, sendProviderMail,
} from "../../src/lib/connected-mail.js";
import { toBase64Url } from "../../src/lib/mail-oauth.js";

const gmail = { id: "g1", provider: "gmail", email: "sam@gmail.com" };
const outlook = { id: "o1", provider: "outlook", email: "sam@outlook.com" };
const asData = (value) => toBase64Url(new TextEncoder().encode(value));

it("normalizes and sanitizes Gmail and Outlook message bodies", async () => {
  const g = await normalizeGmailMessage({
    id: "m1", threadId: "t1", internalDate: "1000000", labelIds: ["INBOX", "UNREAD"],
    payload: { headers: [{ name: "From", value: "Friend <friend@test.com>" }, { name: "Subject", value: "Hi" }],
      parts: [{ mimeType: "text/plain", body: { data: asData("Hello") } },
        { mimeType: "text/html", body: { data: asData('<p onclick="evil()">Hello</p>') } }] },
  });
  expect(g.fromAddr).toBe("friend@test.com");
  expect(g.textBody).toBe("Hello");
  expect(g.htmlBody).not.toContain("onclick");
  expect(g.read).toBe(false);

  const encoded = await normalizeGmailMessage({
    id: "m-entities", payload: { headers: [], mimeType: "text/plain" },
    snippet: "Don&#39;t miss &amp; save &#x2014; today",
  });
  expect(encoded.snippet).toBe("Don't miss & save — today");

  const o = await normalizeOutlookMessage({
    id: "m2", conversationId: "c2", subject: "News", isRead: true,
    from: { emailAddress: { name: "Friend", address: "friend@test.com" } },
    body: { contentType: "HTML", content: '<script>evil()</script><p>News</p>' },
    receivedDateTime: "2026-09-23T12:00:00Z",
  });
  expect(o.htmlBody).not.toContain("script");
  expect(o.threadId).toBe("c2");
  expect(o.read).toBe(true);
  expect((await normalizeOutlookMessage({ from: { emailAddress: { address: "sam@outlook.com" } } }, outlook.email)).direction)
    .toBe("out");
});

it("lists recent Gmail conversations and gets all their messages", async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.includes("/threads?") || url.endsWith("/threads")) return Response.json({ threads: [{ id: "t1" }] });
    return Response.json({ messages: [{
      id: "m1", threadId: "t1", internalDate: "1000000", labelIds: ["INBOX"],
      payload: { headers: [{ name: "Subject", value: "A conversation" }, { name: "From", value: "a@test.com" }] },
    }] });
  };
  const list = await listProviderInbox(gmail, "access", { fetchImpl: fakeFetch });
  expect(list.threads).toMatchObject([{ id: "t1", accountId: "g1", subject: "A conversation" }]);
  expect(calls[0]).toContain("after%3A");
  expect((await getProviderThread(gmail, "access", "t1", fakeFetch))).toHaveLength(1);
});

it("limits Gmail inbox reads, retries a temporary failure, and keeps the other conversations visible", async () => {
  let active = 0;
  let highestActive = 0;
  const attempts = new Map();
  const fakeFetch = async (url) => {
    if (url.includes("/threads?")) {
      return Response.json({ threads: Array.from({ length: 9 }, (_, n) => ({ id: `t${n}` })) });
    }
    const id = url.match(/\/threads\/(t\d+)/)?.[1];
    expect(url).toContain("format=metadata");
    active++;
    highestActive = Math.max(highestActive, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active--;
    attempts.set(id, (attempts.get(id) || 0) + 1);
    if (id === "t0" && attempts.get(id) === 1) return new Response(null, { status: 503 });
    if (id === "t1") return new Response(null, { status: 502 });
    return Response.json({ messages: [{
      id: `m${id}`, threadId: id, internalDate: "1000000", labelIds: ["INBOX"],
      payload: { headers: [{ name: "Subject", value: id }, { name: "From", value: "a@test.com" }] },
    }] });
  };
  const list = await listProviderInbox(gmail, "access", { fetchImpl: fakeFetch });
  expect(highestActive).toBeLessThanOrEqual(8);
  expect(attempts.get("t0")).toBe(2);
  expect(attempts.get("t1")).toBe(3);
  expect(list.threads).toHaveLength(8);
  expect(list.partial).toBe(true);
});

it("does not hide a revoked Gmail connection behind partial inbox results", async () => {
  const fakeFetch = async (url) => url.includes("/threads?")
    ? Response.json({ threads: [{ id: "t0" }, { id: "t1" }] })
    : url.includes("/t0?") ? new Response(null, { status: 401 })
      : Response.json({ messages: [{ id: "m1", threadId: "t1", payload: { headers: [] } }] });
  await expect(listProviderInbox(gmail, "access", { fetchImpl: fakeFetch }))
    .rejects.toThrow("sign in to this mail account again");
});

it("uses immutable Outlook IDs and refuses a foreign page cursor", async () => {
  let header;
  const fakeFetch = async (_url, init) => {
    header = init.headers.Prefer;
    return Response.json({ value: [{
      id: "m1", conversationId: "c1", subject: "Hello", receivedDateTime: "2026-09-23T12:00:00Z",
      from: { emailAddress: { address: "person@test.com" } },
    }] });
  };
  const list = await listProviderInbox(outlook, "access", { fetchImpl: fakeFetch });
  expect(header).toBe('IdType="ImmutableId"');
  expect(list.threads[0].id).toBe("c1");
  await listProviderInbox(outlook, "access", { folder: "sent", fetchImpl: async (url, init) => {
    expect(url).toContain("sentDateTime");
    return fakeFetch(url, init);
  } });
  await expect(listProviderInbox(outlook, "access", { cursor: "https://evil.test/a", fetchImpl: fakeFetch }))
    .rejects.toThrow("invalid mail page cursor");
});

it("sends through the selected provider and never through SamuelOS Resend", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return url.includes("gmail") ? Response.json({ id: "sent-id" }) : new Response(null, { status: 202 });
  };
  await sendProviderMail(gmail, "access", {
    to: ["friend@test.com"], cc: [], subject: "Hi\r\nBcc: bad@test.com", text: "Hello",
  }, fakeFetch);
  const gmailPayload = JSON.parse(calls[0].init.body);
  const mime = new TextDecoder().decode(
    Uint8Array.from(atob(gmailPayload.raw.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)),
  );
  expect(mime).not.toContain("\r\nBcc:");
  expect(calls[0].url).toContain("gmail.googleapis.com");

  await sendProviderMail(outlook, "access", {
    to: ["friend@test.com"], cc: [], subject: "Hi", text: "Hello",
  }, fakeFetch);
  expect(calls[1].url).toBe("https://graph.microsoft.com/v1.0/me/sendMail");
  expect(JSON.parse(calls[1].init.body).message.body.content).toBe("Hello");
});

it("never retries a failed provider send", async () => {
  let attempts = 0;
  const fakeFetch = async () => {
    attempts++;
    return new Response(null, { status: 503 });
  };
  await expect(sendProviderMail(gmail, "access", {
    to: ["friend@test.com"], cc: [], subject: "Hi", text: "Hello",
  }, fakeFetch)).rejects.toThrow("mail provider request failed (503)");
  expect(attempts).toBe(1);
});

it("moves a Gmail thread to Trash instead of permanently deleting it", async () => {
  const calls = [];
  const fakeFetch = async (url) => { calls.push(url); return Response.json({}); };
  await changeProviderThread(gmail, "access", "t1", "trash", fakeFetch);
  expect(calls).toEqual(["https://gmail.googleapis.com/gmail/v1/users/me/threads/t1/trash"]);
});

it("downloads a Gmail attachment without exposing provider tokens to the client", async () => {
  const data = asData("file bytes");
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, authorization: init.headers.authorization });
    return Response.json({ data });
  };
  const bytes = await getProviderAttachment(gmail, "access-secret", "m1", "a1", fakeFetch);
  expect(new TextDecoder().decode(bytes)).toBe("file bytes");
  expect(calls[0].url).toContain("/messages/m1/attachments/a1");
  expect(calls[0].authorization).toBe("Bearer access-secret");
});

it("moves Gmail mail by applying the chosen label and clearing Inbox together", async () => {
  let sent;
  await changeProviderThread(gmail, "access", "t1", "move", async (_, init) => {
    sent = JSON.parse(init.body);
    return Response.json({});
  }, "Label_7");
  expect(sent).toEqual({ addLabelIds: ["Label_7"], removeLabelIds: ["INBOX"] });
});

it("moves only inbox copies of an Outlook conversation to the chosen folder", async () => {
  const moves = [];
  await changeProviderThread({ provider: "outlook" }, "access", "t1", "move", async (url, init) => {
    if (url.includes("/mailFolders/inbox/messages?")) return Response.json({ value: [{ id: "inbound" }] });
    moves.push([url, JSON.parse(init.body)]);
    return Response.json({});
  }, "work");
  expect(moves).toEqual([["https://graph.microsoft.com/v1.0/me/messages/inbound/move", { destinationId: "work" }]]);
});

it("sends Bcc through Gmail, Outlook and Outlook replies", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return Response.json({ id: "draft-id" });
  };
  const input = { to: ["friend@test.com"], cc: [], bcc: ["hidden@test.com"], subject: "Hi", text: "Hello" };
  const hidden = [{ emailAddress: { address: "hidden@test.com" } }];

  await sendProviderMail(gmail, "access", input, fakeFetch);
  const raw = JSON.parse(calls[0].init.body).raw.replace(/-/g, "+").replace(/_/g, "/");
  expect(atob(raw)).toContain("\r\nBcc: hidden@test.com\r\n");

  await sendProviderMail(outlook, "access", input, fakeFetch);
  expect(JSON.parse(calls[1].init.body).message.bccRecipients).toEqual(hidden);

  await sendProviderMail(outlook, "access", { ...input, replyMessageId: "m1" }, fakeFetch);
  const [patch] = calls.filter((c) => c.init.method === "PATCH");
  expect(JSON.parse(patch.init.body).bccRecipients).toEqual(hidden);
});

it("keeps Bcc when reading sent Gmail and Outlook mail", async () => {
  const g = await normalizeGmailMessage({
    id: "m", labelIds: ["SENT"], payload: { headers: [{ name: "Bcc", value: "hidden@test.com" }], mimeType: "text/plain" },
  });
  expect(g.bcc).toBe("hidden@test.com");
  const o = await normalizeOutlookMessage({ bccRecipients: [{ emailAddress: { address: "hidden@test.com" } }] });
  expect(o.bcc).toBe("hidden@test.com");
});

it("allows paging past 30 days in both connected Sent folders", async () => {
  for (const account of [gmail, outlook]) {
    const requests = [];
    await listProviderInbox(account, "token", { folder: "sent", fetchImpl: async url => {
      requests.push(new URL(url));
      return Response.json({ threads: [], value: [] });
    } });
    const [url] = requests;
    if (account === gmail) expect(url.searchParams.get("labelIds")).toBe("SENT");
    else expect(url.pathname).toContain("/sentitems/");
    expect(url.searchParams.has("q")).toBe(false);
    expect(url.searchParams.has("$filter")).toBe(false);
  }
});

it("treats Outlook/Hotmail sent-folder messages as outgoing even when sent from another alias", async () => {
  const hotmail = { id: "o-hotmail", provider: "outlook", email: "sam@outlook.com" };
  let requested;
  const list = await listProviderInbox(hotmail, "token", {
    folder: "sent",
    fetchImpl: async (url) => {
      requested = new URL(url);
      return Response.json({ value: [{
        id: "m-sent", conversationId: "c-sent", subject: "Sent from Hotmail",
        from: { emailAddress: { name: "Sam", address: "sam@hotmail.com" } },
        toRecipients: [{ emailAddress: { address: "friend@test.com" } }],
        sentDateTime: "2026-09-23T12:00:00Z",
      }] });
    },
  });
  expect(requested.pathname).toContain("/mailFolders/sentitems/messages");
  expect(list.threads).toMatchObject([{
    id: "c-sent", sender: "friend@test.com", accountEmail: "sam@outlook.com",
  }]);
  expect((await normalizeOutlookMessage({
    from: { emailAddress: { address: "sam@hotmail.com" } },
  }, hotmail.email, { sent: true })).direction).toBe("out");
});

it("turns provider network failures into a 502 instead of an internal error", async () => {
  await expect(sendProviderMail(gmail, "access", {
    to: ["friend@test.com"], cc: [], subject: "Hi", text: "Hello",
  }, async () => { throw new TypeError("network down"); }))
    .rejects.toMatchObject({ status: 502, message: "mail provider is temporarily unavailable" });
});

it("opens the chosen Gmail label or Outlook folder without the inbox date cutoff", async () => {
  for (const account of [gmail, outlook]) {
    let url;
    await listProviderInbox(account, "token", { folder: "provider:Label_7", fetchImpl: async path => {
      url = new URL(path);
      return Response.json({ threads: [], value: [] });
    } });
    if (account === gmail) expect(url.searchParams.get("labelIds")).toBe("Label_7");
    else expect(url.pathname).toContain("/mailFolders/Label_7/messages");
    expect(url.searchParams.has("q")).toBe(false);
    expect(url.searchParams.has("$filter")).toBe(false);
  }
});

it("includes Outlook subfolders and Gmail system folders for browsing", async () => {
  const folders = await providerFolders(outlook, "token", async path => Response.json({ value:
    path.includes("/parent/childFolders") ? [{ id: "child", displayName: "Bills" }]
      : [{ id: "parent", displayName: "Work", childFolderCount: 1 }] }), true);
  expect(folders[1]).toEqual({ id: "child", name: "Work / Bills" });
  const labels = async () => Response.json({ labels: [{ id: "TRASH", type: "system" }] });
  expect(await providerFolders(gmail, "token", labels, true)).toEqual([{ id: "TRASH", name: "Trash" }]);
  expect(await providerFolders(gmail, "token", labels)).toEqual([]);
});

import { afterEach, expect, it, vi } from "vitest";
import { mountAllInboxes, mountConnectedInbox, mountConnectedThread, mountNativeInbox } from "../../client/ui/mail-connected.js";
import { clearCachedInboxes } from "../../client/ui/mail-cache.js";
import { mountFolderSidebar } from "../../client/ui/mail-folders.js";
import { mountThreadView } from "../../client/ui/mail-thread.js";

function node() {
  const children = [];
  const listeners = new Map();
  const classes = new Set();
  let value = "";
  return {
    remove() {},
    contains(item) { return children.includes(item); },
    dispatch(type, event) { listeners.get(type)?.(event); },
    children, dataset: {}, hidden: false, disabled: false,
    get textContent() { return value; },
    set textContent(next) { value = next; if (next === "") children.length = 0; },
    get childElementCount() { return children.length; },
    append(...items) { children.push(...items); },
    replaceChildren(...items) { children.length = 0; children.push(...items); },
    insertBefore(item, before) { children.splice(children.indexOf(before), 0, item); },
    setAttribute() {},
    addEventListener(type, listener) { listeners.set(type, listener); },
    click() { listeners.get("click")?.(); },
    change() { listeners.get("change")?.(); },
    classList: { contains(name) { return classes.has(name); }, add(name) { classes.add(name); }, remove(name) { classes.delete(name); }, toggle(name, force) { if (force) classes.add(name); else classes.delete(name); } },
  };
}

afterEach(() => { clearCachedInboxes(); vi.unstubAllGlobals(); });

it("shows a retry after a temporary inbox error and loads conversations on retry", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  let attempts = 0;
  const fetchImpl = vi.fn(async () => {
    attempts++;
    return attempts === 1
      ? new Response("{}", { status: 502 })
      : Response.json({ threads: [{ id: "t1", sender: "Alex", subject: "Plans", snippet: "See you then", lastMessageAt: 1000 }], nextCursor: null });
  });
  const root = node();
  const handle = mountConnectedInbox(root, {
    fetchImpl, account: { id: "g1", email: "demo@example.test" }, onOpenThread: () => {},
  });
  await vi.waitFor(() => expect(root.children[3].textContent).toContain("temporarily unavailable"));
  const retry = root.children[4];
  expect(retry.hidden).toBe(false);
  retry.click();
  await vi.waitFor(() => expect(root.children[5].childElementCount).toBe(1));
  expect(retry.hidden).toBe(true);
  expect(root.children[5].children[0].children[2].children[1].textContent).toBe("Plans");
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  handle.destroy();
});

it("shows the previous Gmail inbox immediately while revalidating it", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  const account = { id: "cached-gmail", email: "cached@example.test" };
  const firstRoot = node();
  const first = mountConnectedInbox(firstRoot, {
    fetchImpl: async () => Response.json({ threads: [{ id: "old", sender: "Alex", subject: "Earlier", lastMessageAt: 1000 }] }),
    account, onOpenThread: () => {},
  });
  await vi.waitFor(() => expect(firstRoot.children[5].childElementCount).toBe(1));
  first.destroy();

  let finish;
  const secondRoot = node();
  const second = mountConnectedInbox(secondRoot, {
    fetchImpl: () => new Promise((resolve) => { finish = resolve; }), account, onOpenThread: () => {},
  });
  expect(secondRoot.children[5].childElementCount).toBe(1);
  expect(secondRoot.children[5].children[0].children[2].children[1].textContent).toBe("Earlier");
  finish(Response.json({ threads: [{ id: "new", sender: "Morgan", subject: "Updated", lastMessageAt: 2000 }] }));
  await vi.waitFor(() => expect(secondRoot.children[5].children[0].children[2].children[1].textContent).toBe("Updated"));
  second.destroy();
});

it("paints a saved unified inbox before account discovery or Gmail responds", () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  const stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  });
  savePreview();
  const pending = () => new Promise(() => {});
  const selected = [];
  const sidebar = mountFolderSidebar(node(), {
    fetchImpl: pending, onSelectAccount: (account) => selected.push(account),
    onSelect: () => {}, onSearch: () => {},
  });
  expect(selected).toEqual(["all"]);
  const root = node();
  const handle = mountAllInboxes(root, {
    fetchImpl: pending, onOpenNative: () => {}, onOpenConnected: () => {},
  });
  expect(root.children[4].childElementCount).toBe(1);
  expect(root.children[4].children[0].children[2].children[1].textContent).toBe("Already here");
  handle.destroy();
  sidebar.destroy();

  function savePreview() {
    stored.set("samuelos-mail-inboxes-v1", JSON.stringify({ all: {
      savedAt: Date.now(), rows: [{ id: "saved", accountId: "g1", sender: "Alex",
        subject: "Already here", lastMessageAt: 1000 }],
    } }));
  }
});

it("shows the SamuelOS address in the same selectable inbox UI and archives selected mail", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  const calls = [];
  const fetchImpl = vi.fn(async (path, init) => {
    calls.push([path, init]);
    if (init?.method === "PATCH") return Response.json({ ok: true });
    return Response.json({ threads: [{ id: "n1", sender: "Ava", subject: "Hello", lastMessageAt: 1000 }], next_cursor: null });
  });
  const root = node();
  const open = vi.fn();
  const handle = mountNativeInbox(root, {
    fetchImpl, account: { id: "samuelos", email: "samuel@samuelevans.me" }, onOpenThread: open,
  });
  await vi.waitFor(() => expect(root.children[5].childElementCount).toBe(1));
  expect(root.children[0].textContent).toBe("samuel@samuelevans.me");
  const [checkbox, avatar, copy] = root.children[5].children[0].children;
  expect(avatar.textContent).toBe("A");
  vi.useFakeTimers();
  try {
    const touch = { pointerType: "touch", isPrimary: true, clientX: 20, clientY: 20 };
    copy.dispatch("pointerdown", touch);
    copy.dispatch("pointermove", { ...touch, clientY: 40 });
    vi.advanceTimersByTime(500);
    expect(checkbox.checked).toBe(false);
    copy.dispatch("pointerdown", touch);
    vi.advanceTimersByTime(500);
    expect(checkbox.checked).toBe(true);
    copy.dispatch("pointerup", touch);
    copy.click();
    expect(checkbox.checked).toBe(true);
    expect(open).not.toHaveBeenCalled();
    copy.click();
    expect(checkbox.checked).toBe(false);
    copy.click();
    expect(open).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
  checkbox.checked = true;
  checkbox.change();
  expect(root.children[1].children[1].hidden).toBe(false);
  root.children[1].children[1].children[2].click();
  await vi.waitFor(() => expect(calls.some(([path, init]) => path === "/api/mail/threads/n1"
    && JSON.parse(init.body).folderId === "archive")).toBe(true));
  handle.destroy();
});

it("combines native and Gmail conversations with the same avatar and checkbox rows", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  const actions = [];
  const fetchImpl = vi.fn(async (path, init) => {
    if (init?.method) { actions.push([path, init]); return Response.json({ ok: true }); }
    if (path === "/api/mail/accounts") return Response.json({ accounts: [{ id: "g1", email: "g@example.test" }] });
    if (path === "/api/mail/addresses") return Response.json({ addresses: [{ email: "samuel@samuelevans.me" }] });
    if (path === "/api/mail/threads?folder_id=inbox") return Response.json({ threads: [{ id: "n1", sender: "Native", lastMessageAt: 1000 }] });
    return Response.json({ threads: [{ id: "g1t", accountId: "g1", sender: "Gmail", lastMessageAt: 2000 }] });
  });
  const root = node();
  const handle = mountAllInboxes(root, { fetchImpl, onOpenNative: () => {}, onOpenConnected: () => {} });
  await vi.waitFor(() => expect(root.children[4].childElementCount).toBe(2));
  expect(root.children[4].children[0].children).toHaveLength(3);
  expect(root.children[4].children[1].children[2].children[2].textContent).toContain("samuel@samuelevans.me");
  root.children[1].children[0].checked = true;
  root.children[1].children[0].change();
  root.children[1].children[1].children[2].click();
  await vi.waitFor(() => expect(actions).toHaveLength(2));
  expect(actions.map(([path]) => path).sort()).toEqual([
    "/api/mail/accounts/g1/action", "/api/mail/threads/n1",
  ]);
  handle.destroy();
});

it("keeps the native inbox visible when connected account listing fails", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  const fetchImpl = vi.fn(async (path) => {
    if (path === "/api/mail/accounts") return new Response("{}", { status: 502 });
    if (path === "/api/mail/addresses") return Response.json({ addresses: [{ email: "samuel@samuelevans.me" }] });
    return Response.json({ threads: [{ id: "n1", sender: "Native", lastMessageAt: 1000 }] });
  });
  const root = node();
  const handle = mountAllInboxes(root, { fetchImpl, onOpenNative: () => {}, onOpenConnected: () => {} });
  await vi.waitFor(() => expect(root.children[4].childElementCount).toBe(1));
  expect(root.children[2].textContent).toContain("could not be loaded");
  expect(root.children[3].hidden).toBe(false);
  handle.destroy();
});

it("keeps saved conversations visible while a background account refresh fails", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  const store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  });
  store.set("samuelos-mail-inboxes-v1", JSON.stringify({ all: { savedAt: Date.now(), rows: [
    { id: "saved", accountId: "g1", sender: "Alex", subject: "Saved conversation", lastMessageAt: 1000 },
  ] } }));
  const fetchImpl = async (path) => path === "/api/mail/accounts"
    ? new Response("{}", { status: 502 })
    : Response.json(path === "/api/mail/addresses" ? { addresses: [] } : { threads: [] });
  const root = node();
  const handle = mountAllInboxes(root, { fetchImpl, onOpenNative: () => {}, onOpenConnected: () => {} });
  await vi.waitFor(() => expect(root.children[2].textContent).toContain("could not be loaded"));
  expect(root.children[4].childElementCount).toBe(1);
  expect(root.children[4].children[0].children[2].children[1].textContent).toBe("Saved conversation");
  handle.destroy();
});

it("recovers a conversation view after its first load fails", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  let attempts = 0;
  const fetchImpl = vi.fn(async () => {
    attempts++;
    return attempts === 1
      ? new Response("{}", { status: 503 })
      : Response.json({ thread: { subject: "Recovered thread", folderId: "inbox" }, messages: [] });
  });
  const root = node();
  const unmount = mountThreadView(root, {
    fetchImpl, threadId: "t1", onBack: () => {}, onDeleted: () => {}, onReply: () => {},
  });
  await vi.waitFor(() => expect(root.children[2].textContent).toContain("Couldn't load"));
  expect(root.children[3].hidden).toBe(false);
  root.children[3].click();
  await vi.waitFor(() => expect(root.children[1].textContent).toBe("Recovered thread"));
  expect(root.children[3].hidden).toBe(true);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  unmount();
});

it("retries a failed connected-account conversation without leaving Mail", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  let attempts = 0;
  const fetchImpl = vi.fn(async () => {
    attempts++;
    return attempts === 1
      ? new Response("{}", { status: 502 })
      : Response.json({ thread: { subject: "Gmail conversation" }, messages: [] });
  });
  const root = node();
  const unmount = mountConnectedThread(root, {
    fetchImpl, accountId: "g1", threadId: "t1", onBack: () => {}, onReply: () => {},
  });
  await vi.waitFor(() => expect(root.children[2].textContent).toContain("temporarily unavailable"));
  expect(root.children[3].hidden).toBe(false);
  root.children[3].click();
  await vi.waitFor(() => expect(root.children[1].textContent).toBe("Gmail conversation"));
  expect(root.children[3].hidden).toBe(true);
  unmount();
});

it("keeps All inboxes on received mail without folder tabs", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: node });
  const root = node();
  const fetchImpl = vi.fn(async path => {
    if (path === "/api/mail/accounts") return Response.json({ accounts: [{ id: "g1" }] });
    return Response.json({ threads: [] });
  });
  const handle = mountAllInboxes(root, { fetchImpl });
  await vi.waitFor(() => expect(fetchImpl.mock.calls.map(([path]) => path)).toContain("/api/mail/accounts/g1/inbox"));
  expect(root.children.some(el => el.className === "ml-connected-tabs")).toBe(false);
  expect(fetchImpl.mock.calls.map(([path]) => path)).toContain("/api/mail/threads?folder_id=inbox");
  handle.destroy();
});

it("keeps cached mail for a failing Hotmail inbox while showing fresh Gmail results", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  const stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  });
  stored.set("samuelos-mail-inboxes-v1", JSON.stringify({ all: { savedAt: Date.now(), rows: [
    { id: "old-g1", accountId: "g1", accountEmail: "one@gmail.com", sender: "Old", subject: "Old Gmail", lastMessageAt: 3000 },
    { id: "cached-h1", accountId: "h1", accountEmail: "sam@hotmail.com", sender: "Hotmail", subject: "Cached Hotmail", lastMessageAt: 2000 },
  ] } }));
  const fetchImpl = vi.fn(async (path) => {
    if (path === "/api/mail/accounts") return Response.json({ accounts: [
      { id: "g1", provider: "gmail", email: "one@gmail.com", status: "connected" },
      { id: "h1", provider: "outlook", email: "sam@hotmail.com", status: "reauthorize" },
    ] });
    if (path === "/api/mail/addresses") return Response.json({ addresses: [] });
    if (path === "/api/mail/threads?folder_id=inbox") return Response.json({ threads: [] });
    if (path === "/api/mail/accounts/g1/inbox") return Response.json({ threads: [
      { id: "new-g1", accountId: "g1", accountEmail: "one@gmail.com", sender: "New", subject: "New Gmail", lastMessageAt: 4000 },
    ] });
    if (path === "/api/mail/accounts/h1/inbox") {
      return Response.json({ error: "sign in to this mail account again" }, { status: 409 });
    }
    return Response.json({});
  });
  const root = node();
  const handle = mountAllInboxes(root, { fetchImpl, onOpenNative: () => {}, onOpenConnected: () => {} });
  const subjects = () => root.children[4].children.map(row => row.children[2].children[1].textContent);
  await vi.waitFor(() => expect(subjects()).toEqual(["New Gmail", "Cached Hotmail"]));
  expect(root.children[2].textContent).toContain("could not be loaded");
  expect(root.children[2].textContent).toContain("sam@hotmail.com needs sign-in again");
  expect(root.children[3].hidden).toBe(false);
  handle.destroy();
});

it("tells the reader to sign in again when a single connected inbox is reauthorized", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  const fetchImpl = async () => Response.json({ error: "sign in to this mail account again" }, { status: 409 });
  const root = node();
  const handle = mountConnectedInbox(root, {
    fetchImpl, account: { id: "h1", provider: "outlook", email: "sam@hotmail.com" }, onOpenThread: () => {},
  });
  await vi.waitFor(() => expect(root.children[3].textContent)
    .toBe("Couldn't load Inbox. Sign in again from Settings."));
  expect(root.children[4].hidden).toBe(false);
  handle.destroy();
});

it("shows a visible sign-in-again label for a connected account in the sidebar", async () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: (_ns, tag) => node(tag) });
  const stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  });
  const fetchImpl = async (path) => {
    if (path === "/api/mail/addresses") return Response.json({ addresses: [{ email: "sam@samuelevans.me" }] });
    if (path === "/api/mail/accounts") return Response.json({ accounts: [
      { id: "g1", provider: "gmail", email: "one@gmail.com", status: "connected" },
      { id: "h1", provider: "outlook", email: "sam@hotmail.com", status: "reauthorize" },
    ] });
    if (path === "/api/mail/folders") return Response.json({ folders: [{ id: "work", name: "Work" }] });
    if (path.includes("/g1/folders")) return Response.json({ folders: [{ id: "Label_7", name: "Bills" }] });
    if (path === "/api/tempmail/addresses") return Response.json({ addresses: [] });
    return Response.json({});
  };
  const root = node();
  const onSelectAccount = vi.fn(), onSelect = vi.fn();
  const sidebar = mountFolderSidebar(root, {
    fetchImpl, onSelect, onSearch: () => {}, onSelectAccount,
  });
  const accountsList = root.children[1];
  await vi.waitFor(() => {
    expect(accountsList.children.some((line) =>
      line.children[0]?.children.some((cell) => cell.textContent === "sam@hotmail.com"))).toBe(true);
  });
  const hotmail = accountsList.children.map(line => line.children[0]).find((row) =>
    row?.children.some((cell) => cell.textContent === "sam@hotmail.com"));
  expect(accountsList.children[2].children[0].children[0].textContent).toBe("Personal");
  accountsList.children[2].children[0].click();
  expect(onSelectAccount).toHaveBeenLastCalledWith(expect.objectContaining({ id: "samuelos" }));
  expect(accountsList.children[3].className).toBe("ml-account-line");
  accountsList.children[2].children[1].click();
  const personal = accountsList.children[3];
  personal.children[1].click();
  expect(onSelectAccount).toHaveBeenLastCalledWith(expect.objectContaining({ id: "samuelos" }), { id: "sent", name: "Sent" });
  personal.children[2].children[0].children[0].click();
  expect(onSelect).toHaveBeenCalledWith("work");
  accountsList.children[4].children[1].click();
  await vi.waitFor(() => expect(accountsList.children[5].children[2].children[0]?.textContent).toBe("Bills"));
  accountsList.children[5].children[2].click();
  expect(onSelectAccount).toHaveBeenLastCalledWith(expect.objectContaining({ id: "g1" }), { id: "provider:Label_7", name: "Bills" });
  accountsList.children[2].children[1].click();
  expect(accountsList.children[3].children[0].children[0].textContent).toBe("Gmail");
  expect(hotmail.classList.contains("ml-account-row-reauthorize")).toBe(true);
  expect(hotmail.children[2].textContent).toBe("Sign in again from Settings");
  sidebar.destroy();
});

it("keeps inbox snippets out of the open conversation while waiting for mail", () => {
  vi.stubGlobal("document", { createElement: node, createElementNS: () => node() });
  for (const mount of [mountConnectedThread, mountThreadView]) {
    const root = node();
    const close = mount(root, { threadId: "t", accountId: "g", fetchImpl: () => new Promise(() => {}), preview: { snippet: "Brief preview" } });
    expect(root.children.map(child => child.textContent)).not.toContain("Brief preview");
    close();
  }
});

import { afterEach, expect, it, vi } from "vitest";
import { mountConnectedInbox, mountConnectedThread } from "../../client/ui/mail-connected.js";
import { mountThreadView } from "../../client/ui/mail-thread.js";

function node() {
  const children = [];
  const listeners = new Map();
  const classes = new Set();
  let value = "";
  return {
    children, hidden: false, disabled: false,
    get textContent() { return value; },
    set textContent(next) { value = next; if (next === "") children.length = 0; },
    get childElementCount() { return children.length; },
    append(...items) { children.push(...items); },
    insertBefore(item, before) { children.splice(children.indexOf(before), 0, item); },
    setAttribute() {},
    addEventListener(type, listener) { listeners.set(type, listener); },
    click() { listeners.get("click")?.(); },
    classList: { add(name) { classes.add(name); }, remove(name) { classes.delete(name); } },
  };
}

afterEach(() => vi.unstubAllGlobals());

it("shows a retry after a temporary inbox error and loads conversations on retry", async () => {
  vi.stubGlobal("document", { createElement: node });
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
  await vi.waitFor(() => expect(root.children[2].textContent).toContain("temporarily unavailable"));
  const retry = root.children[3];
  expect(retry.hidden).toBe(false);
  retry.click();
  await vi.waitFor(() => expect(root.children[4].childElementCount).toBe(1));
  expect(retry.hidden).toBe(true);
  expect(root.children[4].children[0].children[1].children[1].textContent).toBe("Plans");
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  handle.destroy();
});

it("recovers a conversation view after its first load fails", async () => {
  vi.stubGlobal("document", { createElement: node });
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
  vi.stubGlobal("document", { createElement: node });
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

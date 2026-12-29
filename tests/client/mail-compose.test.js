import { afterEach, expect, it, vi } from "vitest";
import { mountCompose } from "../../client/ui/mail-compose.js";

function node(tag = "div") {
  const children = [];
  const listeners = new Map();
  const classes = new Set();
  let valueText = "";
  let contentText = "";
  const el = {
    tagName: String(tag).toUpperCase(),
    children, hidden: false, disabled: false,
    className: "", id: "", name: "", type: "", placeholder: "", title: "",
    required: false, rows: 0, style: {}, dataset: {}, files: [],
    get value() { return valueText; },
    set value(next) { valueText = String(next ?? ""); },
    get textContent() { return contentText; },
    set textContent(next) {
      contentText = next;
      if (next === "") children.length = 0;
    },
    get childElementCount() { return children.length; },
    append(...items) { children.push(...items); },
    replaceChildren(...items) { children.length = 0; children.push(...items); },
    insertBefore(item, before) { children.splice(children.indexOf(before), 0, item); },
    setAttribute() {},
    addEventListener(type, listener) { listeners.set(type, listener); },
    dispatch(type, event) { listeners.get(type)?.(event); },
    click() { listeners.get("click")?.({ preventDefault() {} }); },
    change() { listeners.get("change")?.({ preventDefault() {} }); },
    classList: {
      contains(name) { return classes.has(name); },
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      toggle(name, force) { if (force) classes.add(name); else classes.delete(name); },
    },
    get elements() {
      const all = [];
      const visit = (item) => {
        if (["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(item.tagName)) all.push(item);
        for (const child of item.children || []) visit(child);
      };
      for (const child of children) visit(child);
      return all;
    },
  };
  return el;
}

function find(root, predicate) {
  if (predicate(root)) return root;
  for (const child of root.children) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}

afterEach(() => { vi.unstubAllGlobals(); });

it("still offers connected senders when LifeOS addresses fail and blocks a reauthorized sender", async () => {
  vi.stubGlobal("document", { createElement: (tag) => node(tag) });
  const fetchImpl = vi.fn(async (path) => {
    if (path === "/api/mail/addresses") return Response.json({ error: "failed" }, { status: 502 });
    if (path === "/api/mail/accounts") return Response.json({ accounts: [
      { id: "g1", provider: "gmail", email: "one@gmail.com", status: "connected" },
      { id: "h1", provider: "outlook", email: "sam@hotmail.com", status: "reauthorize" },
    ] });
    return Response.json({});
  });
  const root = node();
  mountCompose(root, { fetchImpl, onCancel: () => {}, onSent: () => {} });
  const fromSelect = find(root, (el) => el.tagName === "SELECT");
  const send = find(root, (el) => el.tagName === "BUTTON" && el.textContent === "Send");
  const error = find(root, (el) => el.tagName === "P" && el.className === "ml-note ml-note-bad");
  await vi.waitFor(() => expect(fromSelect.children).toHaveLength(2));
  expect(fromSelect.children.map((option) => option.value)).toEqual(["connected:g1", "connected:h1"]);
  expect(fromSelect.children[1].disabled).toBe(true);
  expect(fromSelect.children[1].textContent).toContain("sign in again");

  fromSelect.value = "connected:g1";
  fromSelect.change();
  expect(send.disabled).toBe(false);

  fromSelect.value = "connected:h1";
  fromSelect.change();
  expect(send.disabled).toBe(true);
  expect(error.textContent).toContain("Sign in again from Settings");
});

it("keeps a reply on its reauthorized account instead of switching to another sender", async () => {
  vi.stubGlobal("document", { createElement: (tag) => node(tag) });
  const fetchImpl = async (path) => {
    if (path === "/api/mail/addresses") return Response.json({ addresses: [
      { id: "a1", localPart: "sam", label: "LifeOS" },
    ] });
    if (path === "/api/mail/accounts") return Response.json({ accounts: [
      { id: "h1", provider: "outlook", email: "sam@hotmail.com", status: "reauthorize" },
    ] });
    return Response.json({});
  };
  const root = node();
  mountCompose(root, {
    fetchImpl, prefill: { connectedAccountId: "h1", subject: "Hello" }, onCancel: () => {}, onSent: () => {},
  });
  const fromSelect = find(root, (el) => el.tagName === "SELECT");
  const send = find(root, (el) => el.tagName === "BUTTON" && el.textContent === "Send");
  const error = find(root, (el) => el.tagName === "P" && el.className === "ml-note ml-note-bad");
  await vi.waitFor(() => expect(fromSelect.children.length).toBeGreaterThan(1));
  expect(fromSelect.value).toBe("connected:h1");
  expect(send.disabled).toBe(true);
  expect(error.textContent).toContain("Sign in again from Settings");
});

it("keeps native sending available when the connected account list fails", async () => {
  vi.stubGlobal("document", { createElement: (tag) => node(tag) });
  const fetchImpl = async (path) => {
    if (path === "/api/mail/addresses") return Response.json({ addresses: [
      { id: "a1", localPart: "sam", label: "LifeOS" },
    ] });
    if (path === "/api/mail/accounts") return Response.json({ error: "failed" }, { status: 502 });
    return Response.json({});
  };
  const root = node();
  mountCompose(root, { fetchImpl, onCancel: () => {}, onSent: () => {} });
  const fromSelect = find(root, (el) => el.tagName === "SELECT");
  const send = find(root, (el) => el.tagName === "BUTTON" && el.textContent === "Send");
  const error = find(root, (el) => el.tagName === "P" && el.className === "ml-note ml-note-bad");
  await vi.waitFor(() => expect(error.textContent).toContain("Connected accounts couldn't load"));
  expect(fromSelect.children.map((option) => option.value)).toEqual(["native:a1"]);
  fromSelect.value = "native:a1";
  fromSelect.change();
  expect(send.disabled).toBe(false);
});

it("disables send and asks for sign-in again when the send endpoint returns a reauth error", async () => {
  vi.stubGlobal("document", { createElement: (tag) => node(tag) });
  const calls = [];
  const fetchImpl = async (path, init) => {
    calls.push([path, init]);
    if (path === "/api/mail/addresses") return Response.json({ addresses: [] });
    if (path === "/api/mail/accounts") return Response.json({ accounts: [
      { id: "g1", provider: "gmail", email: "one@gmail.com", status: "connected" },
    ] });
    if (path === "/api/mail/accounts/g1/send") {
      return Response.json({ error: "sign in to this mail account again" }, { status: 409 });
    }
    return Response.json({});
  };
  const root = node();
  mountCompose(root, { fetchImpl, onCancel: () => {}, onSent: () => {} });
  const form = find(root, (el) => el.tagName === "FORM");
  const fromSelect = find(root, (el) => el.tagName === "SELECT");
  const to = find(root, (el) => el.tagName === "INPUT" && el.name === "to");
  const message = find(root, (el) => el.tagName === "TEXTAREA");
  const send = find(root, (el) => el.tagName === "BUTTON" && el.textContent === "Send");
  const error = find(root, (el) => el.tagName === "P" && el.className === "ml-note ml-note-bad");
  await vi.waitFor(() => expect(fromSelect.children).toHaveLength(1));
  fromSelect.value = "connected:g1";
  fromSelect.change();
  to.value = "friend@test.com";
  message.value = "Hello";
  expect(send.disabled).toBe(false);
  form.dispatch("submit", { preventDefault() {} });
  await vi.waitFor(() => expect(error.textContent).toContain("Sign in again from Settings"));
  expect(send.disabled).toBe(true);
  expect(fromSelect.children[0].disabled).toBe(true);
  expect(calls.some(([path]) => path === "/api/mail/accounts/g1/send")).toBe(true);
});

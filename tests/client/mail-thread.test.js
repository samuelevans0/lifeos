import { afterEach, expect, it, vi } from "vitest";
import { renderMessage } from "../../client/ui/mail-thread.js";

function element() {
  const attributes = new Map();
  const listeners = new Map();
  return {
    children: [],
    className: "",
    hidden: false,
    append(...nodes) { this.children.push(...nodes); },
    setAttribute(name, value) { attributes.set(name, value); },
    getAttribute(name) { return attributes.get(name); },
    addEventListener(name, callback) { listeners.set(name, callback); },
    click() { listeners.get("click")?.(); },
    classList: null,
  };
}

function fakeDocument() {
  return {
    createElement() {
      const node = element();
      node.classList = {
        contains(name) { return node.className.split(" ").includes(name); },
        toggle(name, force) {
          const names = new Set(node.className.split(" ").filter(Boolean));
          if (force) names.add(name);
          else names.delete(name);
          node.className = [...names].join(" ");
        },
      };
      return node;
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

it("opens an older message and reveals its body, then collapses and reopens it", () => {
  vi.stubGlobal("document", fakeDocument());
  const message = {
    id: "older", direction: "in", fromName: "Alex", createdAt: 100,
    textBody: "Earlier reply", hasHtml: false, attachments: [],
  };
  const wrap = renderMessage(message, false);
  const [head, content] = wrap.children;

  expect(content.hidden).toBe(true);
  expect(content.children).toHaveLength(0);
  expect(head.getAttribute("aria-expanded")).toBe("false");

  head.click();
  expect(content.hidden).toBe(false);
  expect(wrap.className).toContain("ml-message-open");
  expect(content.children[0].children[0].textContent).toBe("Earlier reply");
  expect(head.getAttribute("aria-expanded")).toBe("true");

  head.click();
  expect(content.hidden).toBe(true);
  head.click();
  expect(content.hidden).toBe(false);
  expect(content.children).toHaveLength(1);
});

it("loads an older HTML message only when opened", () => {
  vi.stubGlobal("document", fakeDocument());
  const wrap = renderMessage({
    id: "html", direction: "in", fromAddr: "alex@example.test", createdAt: 100,
    hasHtml: true, attachments: [],
  }, false);
  const [head, content] = wrap.children;
  expect(content.children).toHaveLength(0);
  head.click();
  expect(content.children[0].children[0].src).toBe("/api/mail/messages/html/body?images=1");
});

it("shows Cc and Bcc on an opened message, for LifeOS and connected mail alike", () => {
  vi.stubGlobal("document", fakeDocument());
  const stored = renderMessage({
    id: "sent", direction: "out", createdAt: 100, textBody: "Hi", attachments: [],
    toAddrs: '["to@example.test"]', ccAddrs: '["a@example.test","b@example.test"]', bccAddrs: '["hidden@example.test"]',
  }, true);
  expect(stored.children[0].children[1].children[1].textContent).toBe("to@example.test");
  expect(stored.children[1].children.map((row) => row.textContent).slice(0, 2))
    .toEqual(["Cc: a@example.test, b@example.test", "Bcc: hidden@example.test"]);

  const connected = renderMessage({
    id: "g", direction: "out", createdAt: 100, textBody: "Hi", attachments: [],
    to: "Pat <to@example.test>", cc: "", bcc: "hidden@example.test",
  }, true);
  expect(connected.children[0].children[1].children[1].textContent).toBe("Pat <to@example.test>");
  expect(connected.children[1].children).toHaveLength(2);
  expect(connected.children[1].children[0].textContent).toBe("Bcc: hidden@example.test");
});

it("does not flash the text alternative while formatted mail loads", () => {
  vi.stubGlobal("document", fakeDocument());
  const wrap = renderMessage({ id: "a", hasHtml: true, textBody: "Alternative", createdAt: 1 }, true);
  const body = wrap.children[1].children[0];
  expect(body.children.some(child => child.textContent === "Alternative")).toBe(false);
  expect(body.children[0].className).toContain("ml-message-pending");
});

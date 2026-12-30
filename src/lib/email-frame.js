import { BUILD_ID } from "../build-id.js";
import { revealImages } from "./reveal-images.js";

// Plain mail follows the SamuelOS dark palette inside the opaque iframe. Mail
// its sender laid out keeps its own colours on white, as in Apple Mail.
const DESIGNED = /<table\b|\bbgcolor\s*=|\bbackground(?:-color|-image)?\s*:(?!\s*(?:#fff(?:fff)?\b|white\b|transparent\b|none\b|inherit\b|initial\b|unset\b|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)))/i;
// Outlook and Gmail replies often contain layout tables from an earlier
// message or a signature. Those should not turn the reply into a newsletter.
const REPLY = /\b(?:id|class)\s*=\s*["']?(?:x_)*(?:divRplyFwdMsg|gmail_quote|gmail_signature|Signature)\b|\bFrom:[\s\S]{0,900}?\bSent:/i;
export const isDesigned = (html) => DESIGNED.test(html) && !REPLY.test(html);

const DESIGNED_STYLE = `<style data-samuelos-email-base="designed">
html { height: auto !important; min-height: 0 !important; margin: 0; background: #fff; color: #000; }
body { height: auto !important; min-height: 0 !important; margin: 0; font-family: Arial, Helvetica, sans-serif; overflow-wrap: break-word; -webkit-text-size-adjust: 100%; }
img[data-mail-src]:not([src]) { display: none !important; }
</style>`;

const PLAIN_STYLE = `<style data-samuelos-email-base>
html { height: auto !important; min-height: 0 !important; background: #060609 !important; color-scheme: dark !important; }
body { box-sizing: border-box; height: auto !important; min-height: 0 !important; margin: 0; padding: 1.1rem; background: #060609 !important; color: #d6dbd2 !important; font-family: Arial, Helvetica, sans-serif; font-size: 0.9375rem; line-height: 1.55; overflow-wrap: break-word; -webkit-text-size-adjust: 100%; }
body :not(svg):not(svg *) { background-color: transparent !important; color: #d6dbd2 !important; -webkit-text-fill-color: currentColor !important; border-color: #3b443e !important; }
body a, body a * { color: #7fd4c1 !important; }
img { max-width: 100%; height: auto; }
img[data-mail-src]:not([src]) { display: none !important; }
</style>`;

export function frameEmailHtml(html) {
  const BASE_STYLE = isDesigned(html) ? DESIGNED_STYLE : PLAIN_STYLE;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (head) => `${head}${BASE_STYLE}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (root) => `${root}<head>${BASE_STYLE}</head>`);
  }
  if (/<body\b[^>]*>/i.test(html)) {
    return html.replace(/<body\b[^>]*>/i, (body) => `${body}${BASE_STYLE}`);
  }
  return `${BASE_STYLE}${html}`;
}

// Only this trusted script can run inside the opaque-origin Mail frame. It
// reports dimensions, never message content, so the parent can size the frame
// without giving email HTML access to the app's document or session.
const REPORT = `
  var report = function () {
    if (!document.body) return;
    var height = document.documentElement.getBoundingClientRect().height;
    parent.postMessage({ type: "samuelos:mail-body-height", height: Math.ceil(height) }, "*");
  };
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(report).observe(document.documentElement);
  addEventListener("load", report);
  report();`;

// Mail built at a fixed width wider than the phone is scaled down to fit.
const DESIGNED_SCRIPT = `addEventListener("DOMContentLoaded", function () {
  var body = document.body, root = document.documentElement, width = 0;
  for (var element of [root, body]) {
    element.style.setProperty("height", "auto", "important");
    element.style.setProperty("min-height", "0", "important");
  }
  var fit = function () {
    width = innerWidth;
    if (!width) return;
    body.style.zoom = "";
    var wide = Math.max(root.scrollWidth, body.scrollWidth);
    if (wide > width + 1) body.style.zoom = String(Math.max(0.3, width / wide));
  };
  addEventListener("resize", function () { if (innerWidth !== width) fit(); });
  addEventListener("load", fit);
  fit();${REPORT}
});`;

const PLAIN_SCRIPT = `addEventListener("DOMContentLoaded", function () {
  var darken = function (element) {
    if (!element || (element.closest && element.closest("svg"))) return;
    var link = element.closest && element.closest("a");
    element.style.setProperty("background", "transparent", "important");
    element.style.setProperty("background-color", "transparent", "important");
    element.style.setProperty("color", link ? "#7fd4c1" : "#d6dbd2", "important");
    element.style.setProperty("-webkit-text-fill-color", "currentColor", "important");
    element.style.setProperty("border-color", "#3b443e", "important");
  };
  document.documentElement.style.setProperty("background", "#060609", "important");
  document.documentElement.style.setProperty("color-scheme", "dark", "important");
  document.documentElement.style.setProperty("height", "auto", "important");
  darken(document.body);
  document.body.querySelectorAll("*").forEach(darken);
  document.body.style.setProperty("background", "#060609", "important");
  document.body.style.setProperty("height", "auto", "important");
  document.body.style.setProperty("min-height", "0", "important");
  document.body.style.setProperty("overflow", "visible", "important");${REPORT}
});`;

// The caller decides whether remote images and fonts load. This policy is what
// refuses them when it says no.
export const mailPolicy = (showImages, script = "'none'") =>
  `default-src 'none'; style-src 'unsafe-inline'; img-src ${showImages ? "https: http: data:" : "data:"}; font-src ${showImages ? "https: data:" : "data:"}; script-src ${script}; base-uri 'none'; form-action 'none'`;

// The script comes before the message. After it, a message ending in an
// unfinished tag would take the script's nonce as its own attribute.
export function mailBodyResponse(html, showImages) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = btoa(String.fromCharCode(...bytes));
  const script = `<script nonce="${nonce}">${isDesigned(html) ? DESIGNED_SCRIPT : PLAIN_SCRIPT}</script>`;
  // Mail often has no doctype. In quirks mode the body is at least as tall as
  // the iframe viewport, creating a resize feedback loop.
  const response = new Response(`<!doctype html>${script}${frameEmailHtml(html)}`, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store, no-transform",
      "content-security-policy": mailPolicy(showImages, `'nonce-${nonce}'`),
    },
  });
  return restoreAddresses(response, html);
}

// A sandboxed frame can't be handed a ready message through its URL, and one
// built with srcdoc would inherit the app's CSP. So the app fetches the message
// before the tap, then writes it into this small cached page, which has the
// same policy as a message served directly. Only these exact scripts can run.
const SHELL_SCRIPT = `addEventListener("message", function (event) {
  if (event.source !== parent || !event.data || typeof event.data.mailHtml !== "string") return;
  document.open();
  document.write(event.data.mailHtml);
  document.close();
});
addEventListener("load", function () { parent.postMessage({ type: "samuelos:mail-frame-ready" }, "*"); });`;

export async function mailFrameShell() {
  const hashes = await Promise.all([SHELL_SCRIPT, DESIGNED_SCRIPT, PLAIN_SCRIPT].map(async (script) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
    return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
  }));
  return new Response(`<!doctype html><script>${SHELL_SCRIPT}</script>`, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // The URL carries the build id, so a new build is a new address.
      "cache-control": "private, max-age=604800, immutable, no-transform",
      "content-security-policy": mailPolicy(true, hashes.join(" ")),
    },
  });
}

// The newest message of a conversation, ready to show. Fetched as data, so no
// remote image loads and no sender learns anything until it is opened.
export async function preparedBody(id, html) {
  return { id, html: await mailBodyResponse(revealImages(html), true).text(), frame: `/api/mail/frame?v=${BUILD_ID}` };
}

// Older messages sometimes arrived with masked addresses already in the HTML.
// Decode only the address text, never executable markup or a sender-supplied URL.
export function restoreAddresses(response, html) {
  if (!html.includes("data-cfemail")) return response;
  return new HTMLRewriter().on("span[data-cfemail], a[data-cfemail]", {
    element(el) {
      const hex = el.getAttribute("data-cfemail");
      if (!/^(?:[a-f0-9]{2}){4,321}$/i.test(hex)) return;
      const bytes = Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
      const address = new TextDecoder().decode(bytes.slice(1).map(byte => byte ^ bytes[0]));
      if (/^[^<>@\s]+@[^<>@\s]+$/.test(address)) el.replace(address, { html: false });
    },
  }).transform(response);
}

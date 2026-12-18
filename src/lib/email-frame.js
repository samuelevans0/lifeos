// Received mail keeps its formatting, but its reading surface follows the
// SamuelOS dark palette inside the opaque iframe.
const BASE_STYLE = `<style data-samuelos-email-base>
html { height: auto !important; min-height: 0 !important; background: #060609 !important; color-scheme: dark !important; }
body { box-sizing: border-box; height: auto !important; min-height: 0 !important; margin: 0; padding: 1.1rem; background: #060609 !important; color: #d6dbd2 !important; font-family: Arial, Helvetica, sans-serif; font-size: 0.9375rem; line-height: 1.55; overflow-wrap: break-word; -webkit-text-size-adjust: 100%; }
body :not(svg):not(svg *) { background-color: transparent !important; color: #d6dbd2 !important; -webkit-text-fill-color: currentColor !important; border-color: #3b443e !important; }
body a, body a * { color: #7fd4c1 !important; }
img { max-width: 100%; height: auto; }
img[data-mail-src]:not([src]) { display: none !important; }
</style>`;

export function frameEmailHtml(html) {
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
const SIZE_SCRIPT = `addEventListener("DOMContentLoaded", function () {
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
  document.body.style.setProperty("overflow", "visible", "important");
  var report = function () {
    if (!document.body) return;
    var height = document.body.getBoundingClientRect().height;
    parent.postMessage({ type: "samuelos:mail-body-height", height: Math.ceil(height) }, "*");
  };
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(report).observe(document.body);
  addEventListener("load", report);
  report();
});`;

// Remote images load only once asked for: the sanitizer takes the links out,
// and this policy refuses any it missed.
export const mailPolicy = (showImages, script = "'none'") =>
  `default-src 'none'; style-src 'unsafe-inline'; img-src ${showImages ? "https: http: data:" : "data:"}; script-src ${script}; base-uri 'none'; form-action 'none'`;

// The script comes before the message. After it, a message ending in an
// unfinished tag would take the script's nonce as its own attribute.
export function mailBodyResponse(html, showImages) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = btoa(String.fromCharCode(...bytes));
  const script = `<script nonce="${nonce}">${SIZE_SCRIPT}</script>`;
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

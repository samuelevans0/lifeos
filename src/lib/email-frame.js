// Email is usually authored for a light reading surface. Keep this inside
// the opaque iframe so its styles never affect SamuelOS itself.
const BASE_STYLE = `<style data-samuelos-email-base>
html { height: auto !important; min-height: 0 !important; background: #fff; color-scheme: light; }
body { box-sizing: border-box; height: auto !important; min-height: 0 !important; margin: 0; padding: 1.1rem; background: #fff; color: #202124; font-family: Arial, Helvetica, sans-serif; font-size: 0.9375rem; line-height: 1.55; overflow-wrap: break-word; -webkit-text-size-adjust: 100%; }
img { max-width: 100%; height: auto; }
img[data-mail-src]:not([src]) { display: none !important; }
a { color: #1155cc; }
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
const SIZE_SCRIPT = `(function () {
  var report = function () {
    if (!document.body) return;
    var height = document.body.getBoundingClientRect().height;
    parent.postMessage({ type: "samuelos:mail-body-height", height: Math.ceil(height) }, "*");
  };
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(report).observe(document.body);
  addEventListener("load", report);
  report();
}());`;

export function mailBodyResponse(html) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = btoa(String.fromCharCode(...bytes));
  const script = `<script nonce="${nonce}">${SIZE_SCRIPT}</script>`;
  const framed = frameEmailHtml(html);
  // Bare Gmail snippets have no doctype. In quirks mode the body is at least
  // as tall as the iframe viewport, creating a resize feedback loop.
  const standard = /^\s*<!doctype\b/i.test(framed) ? framed : `<!doctype html>${framed}`;
  const body = /<\/body\s*>/i.test(standard)
    ? standard.replace(/<\/body\s*>/i, `${script}</body>`)
    : `${standard}${script}`;
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; img-src * data:; script-src 'nonce-${nonce}';`,
    },
  });
}

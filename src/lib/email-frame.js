// Email is usually authored for a light reading surface. Keep this inside
// the opaque iframe so its styles never affect SamuelOS itself.
const BASE_STYLE = `<style data-samuelos-email-base>
html { min-height: 100%; background: #fff; color-scheme: light; }
body { min-height: 100%; box-sizing: border-box; margin: 0; padding: 1.1rem; background: #fff; color: #202124; font-family: Arial, Helvetica, sans-serif; font-size: 0.9375rem; line-height: 1.55; overflow-wrap: break-word; -webkit-text-size-adjust: 100%; }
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

// Safe email HTML is rendered in an opaque iframe, separate from the app's
// stylesheet. Give unstyled messages a readable SamuelOS baseline without
// taking control away from messages that provide their own layout.
const BASE_STYLE = `<style data-samuelos-email-base>
html { min-height: 100%; background: #101312; color-scheme: dark; }
body { min-height: 100%; margin: 0; padding: 1.1rem; background: #101312; color: #d6dbd2; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 1rem; line-height: 1.55; -webkit-text-size-adjust: 100%; }
a { color: #7fd4c1; }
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

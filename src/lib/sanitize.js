// Strict allowlist-flavored HTML sanitizer for received email, built on
// HTMLRewriter (Workers-native, no dependency). Rendering additionally
// happens inside a sandboxed iframe on the client; this is the first of two
// layers.

const REMOVE_TAGS = ["script", "iframe", "object", "embed", "form", "link", "base", "meta"];

function stripCss(css) {
  return css
    .replace(/@import[^;]*(;|$)/gi, "")
    .replace(/url\s*\(\s*[^)]*\)/gi, "url()")
    .replace(/<\/style/gi, "");
}

class StyleTextHandler {
  constructor() { this.buffer = ""; }
  text(chunk) {
    this.buffer += chunk.text;
    if (chunk.lastInTextNode) {
      chunk.replace(stripCss(this.buffer), { html: true });
      this.buffer = "";
    } else {
      chunk.remove();
    }
  }
}

const globalElementHandler = {
  element(el) {
    const doomed = [];
    for (const [name] of el.attributes) {
      if (name.toLowerCase().startsWith("on")) doomed.push(name);
    }
    for (const name of doomed) el.removeAttribute(name);
    el.removeAttribute("background");
    const style = el.getAttribute("style");
    if (style && /url\s*\(|@import/i.test(style)) el.setAttribute("style", stripCss(style));
  },
};

const anchorHandler = {
  element(el) {
    const href = el.getAttribute("href") || "";
    if (/^\s*(javascript|vbscript|data):/i.test(href)) el.removeAttribute("href");
    el.setAttribute("target", "_blank");
    el.setAttribute("rel", "noopener noreferrer");
  },
};

const imgHandler = {
  element(el) {
    const src = el.getAttribute("src");
    if (src) {
      el.setAttribute("data-mail-src", src);
      el.removeAttribute("src");
    }
    el.removeAttribute("srcset");
  },
};

export async function sanitizeHtml(html) {
  let rewriter = new HTMLRewriter();
  for (const tag of REMOVE_TAGS) rewriter = rewriter.on(tag, { element(el) { el.remove(); } });
  rewriter = rewriter
    .on("*", globalElementHandler)
    .on("a", anchorHandler)
    .on("img", imgHandler)
    .on("style", new StyleTextHandler());

  const res = rewriter.transform(
    new Response(html, { headers: { "content-type": "text/html;charset=utf-8" } })
  );
  return res.text();
}

// Strict allowlist-flavored HTML sanitizer for received email, built on
// HTMLRewriter (Workers-native, no dependency). Rendering additionally
// happens inside a sandboxed iframe on the client; this is the first of two
// layers.

const REMOVE_TAGS = ["script", "iframe", "object", "embed", "form", "link", "base", "meta"];

// Besides <img src>, attributes that could fetch from the sender's server.
const REMOTE_ATTRIBUTES = ["srcset", "poster"];

// Web addresses in CSS and `background` are kept: they draw a message's cards
// and artwork, and mailPolicy() in email-frame.js refuses to fetch them unless
// images are on. Every other kind of address goes.
const WEB_URL = /^\s*(?:"|'|&quot;|&#39;)?\s*https?:\/\//i;

function stripCss(css) {
  // Escapes first: "\\75rl(" is url( to a browser. No "<" belongs in CSS, and
  // one could close the style block.
  return css
    .replace(/\\[0-9a-f]{1,6}\s?|[\\<]/gi, "")
    .replace(/@import[^;]*(;|$)/gi, "")
    .replace(/(url|image-set|image|cross-fade)\s*\(([^)]*)\)?/gi, (_, name, value) =>
      name.toLowerCase() === "url" && WEB_URL.test(value) ? `url(${value})` : `${name}()`);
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
    for (const name of REMOTE_ATTRIBUTES) el.removeAttribute(name);
    if (!WEB_URL.test(el.getAttribute("background") || "")) el.removeAttribute("background");
    if (!["img", "a", "area"].includes(el.tagName)) {
      for (const name of ["src", "href", "xlink:href"]) {
        if (!(el.getAttribute(name) || "#").trim().startsWith("#")) el.removeAttribute(name);
      }
    }
    const style = el.getAttribute("style");
    if (style) el.setAttribute("style", stripCss(style));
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

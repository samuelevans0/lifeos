// Promotes a sanitized message's deferred remote images (src/lib/sanitize.js
// moved <img src> to data-mail-src) back to a real src, for the /body
// endpoints' ?images=1. The client never rewrites HTML strings itself.
//
// One-pixel images exist only to report that a message was opened, so they
// stay deferred. So do addresses a browser cannot load, such as cid:.
const IMG = /<img\b(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi;
const LOADABLE = /data-mail-src="(\s*(?:https?:|data:image\/|\/\/)[^"]*)"/i;
const tiny = (tag, side) =>
  new RegExp(`\\s${side}\\s*=\\s*["']?\\s*[01](?:px)?\\s*(?:["'\\s/>])|[\\s"';]${side}\\s*:\\s*[01](?:px)?\\s*(?:[;"'!])`, "i").test(tag);

export function revealImages(html) {
  return html.replace(IMG, (tag) => tiny(tag, "width") && tiny(tag, "height")
    ? tag
    : tag.replace(LOADABLE, 'src="$1" data-mail-src="$1"'));
}

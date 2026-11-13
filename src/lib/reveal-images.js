// Promotes a sanitized message's deferred remote images (src/lib/sanitize.js
// moved <img src> to data-mail-src so nothing loads automatically) back to a
// real src, for the "Load remote images" control. Server-side now (used by
// the /body endpoints in src/api/mail.js and src/api/tempmail.js) rather
// than client-side: the client just changes which URL its iframe points at
// (?images=1), it never rewrites HTML strings itself.
export function revealImages(html) {
  return html.replace(/data-mail-src="([^"]*)"/g, 'src="$1" data-mail-src="$1"');
}

// Provider previews sometimes contain HTML character references even though
// they are sent as plain text. Decode only references, never interpret markup.
const NAMED = {
  amp: "&", apos: "'", quot: '"', lt: "<", gt: ">", nbsp: " ",
  // Decodes what a sender wrote, not app copy. source-scan: ok
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…", // source-scan: ok
};

export function decodeMailText(value) {
  return String(value || "").replace(/&(#(?:x[0-9a-f]+|[0-9]+)|[a-z]+);/gi, (match, entity) => {
    if (entity[0] !== "#") return NAMED[entity.toLowerCase()] ?? match;
    const hexadecimal = entity[1]?.toLowerCase() === "x";
    const codepoint = Number.parseInt(entity.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    return codepoint > 0 && codepoint <= 0x10ffff && !(codepoint >= 0xd800 && codepoint <= 0xdfff)
      ? String.fromCodePoint(codepoint) : "�";
  });
}

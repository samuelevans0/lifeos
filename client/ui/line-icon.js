// Small thin-stroke icons built as DOM nodes, for the places that used to show
// emoji-like glyphs (a check mark, a menu, a back arrow). Same look as the
// mail toolbar icons in mail-threads.js; built with createElementNS so no
// markup string is involved. `currentColor` takes the surrounding text colour.
const SVG_NS = "http://www.w3.org/2000/svg";

const PATHS = {
  check: ["m5 12.5 4.5 4.5L19 7.5"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  back: ["M11 5 4 12l7 7", "M4 12h16"],
  sent: ["M7 17 17 7", "M8 7h9v9"],
  updown: ["m8 9 4-4 4 4", "m8 15 4 4 4-4"],
};

export function lineIcon(name, size = 16) {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [key, value] of Object.entries({
    viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor",
    "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true",
  })) svg.setAttribute(key, String(value));
  for (const d of PATHS[name]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

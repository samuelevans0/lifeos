// Small thin-stroke icons built as DOM nodes, for the places that used to show
// emoji-like glyphs (a check mark, a menu, a back arrow). Same look as the
// mail toolbar icons in mail-threads.js; built with createElementNS so no
// markup string is involved. `currentColor` takes the surrounding text colour.
const SVG_NS = "http://www.w3.org/2000/svg";

const PATHS = {
  learn: ["M2 9 12 4l10 5-10 5zM6 11v6q6 5 12 0v-6M22 9v7"],
  trophy: ["M6 3h12v6a6 6 0 0 1-12 0zM6 5H2q0 7 5 7m11-7h4q0 7-5 7M12 15v5m-5 1h10"],
  star: ["m12 2 3 6.4 7 1-5 5 1.2 7-6.2-3.3-6.2 3.3L7 14.4l-5-5 7-1z"],
  lab: ["M9 3h6M10 3v7L4 20h16l-6-10V3M8 14h8"],
  lock: ["M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3"],
  play: ["M6 3v18l14-9z"],
  habits: ["M21 12a9 9 0 1 1-9-9", "M17 12a5 5 0 1 1-5-5", "M12 12 21 3", "M17 3v4h4"],
  todo: ["M4 6l1.5 1.5L8 4.5M11 6h9M4 12l1.5 1.5L8 10.5M11 12h9M4 18l1.5 1.5L8 16.5M11 18h9"],
  check: ["m5 12.5 4.5 4.5L19 7.5"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  back: ["M11 5 4 12l7 7", "M4 12h16"],
  sent: ["M7 17 17 7", "M8 7h9v9"],
  home: ["M4 11 12 4l8 7", "M6 9.5V20h12V9.5", "M10 20v-5.5h4V20"],
  mail: ["M5 5.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z", "m3.5 7.5 8.5 6 8.5-6"],
  tempmail: ["M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Z", "M12 7.5V12l3 2"],
  gym: ["M8 12h8", "M8 6.5v11", "M16 6.5v11", "M4.5 9v6", "M19.5 9v6"],
  wishlist: ["M12 20s-8-4.8-8-10.6A4.4 4.4 0 0 1 12 6.8A4.4 4.4 0 0 1 20 9.4C20 15.2 12 20 12 20Z"],
  archive: ["M3 4h18v4H3z", "M5 8v12h14V8", "M10 13h4"],
  folder: ["M3 6h7l2 2h9v12H3z"],
  trash: ["M4.5 7h15", "M9.5 7V5.5h5V7", "M6.6 7l.8 12h9.2l.8-12", "M10 11v5", "M14 11v5"],
  pen: ["M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1Z", "m14.5 6.5 3 3"],
  refresh: ["M20 12a8 8 0 1 1-2.4-5.7", "M20 4v4.5h-4.5"],
  plus: ["M12 5.5v13", "M5.5 12h13"],
  finances: ["M4 20h16", "M7 20v-6", "M12 20V5", "M17 20v-9"],
  settings: ["M10 3h4l.6 2.3 2 .9 2.2-1.1 2 3.5-1.8 1.6v3.6l1.8 1.6-2 3.5-2.2-1.1-2 .9L14 21h-4l-.6-2.3-2-.9-2.2 1.1-2-3.5L5 13.8v-3.6L3.2 8.6l2-3.5 2.2 1.1 2-.9Z", "M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0"],
  more: ["M5.5 12h.01", "M12 12h.01", "M18.5 12h.01"],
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

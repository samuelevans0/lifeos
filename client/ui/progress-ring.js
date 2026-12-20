// The day's progress as a ring: an empty track, the earned part over it, and
// "2/4" in the middle. Colours and motion live in public/app.css.
const SVG_NS = "http://www.w3.org/2000/svg";
const RADIUS = 30;
const LENGTH = 2 * Math.PI * RADIUS;

function svg(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

export function progressRing(fillId = "habits-ring-fill") {
  const el = document.createElement("div");
  el.className = "habits-ring";

  const picture = svg("svg", { viewBox: "0 0 72 72", "aria-hidden": "true" });
  const defs = svg("defs", {});
  const fill = svg("linearGradient", { id: fillId, x1: "0", y1: "0", x2: "1", y2: "1" });
  fill.append(svg("stop", { offset: "0", "stop-color": "#427aff" }), svg("stop", { offset: "1", "stop-color": "#62dbff" }));
  defs.append(fill);
  const circle = { cx: 36, cy: 36, r: RADIUS };
  const bar = svg("circle", { ...circle, class: "habits-ring-bar", "stroke-dasharray": LENGTH, "stroke-dashoffset": LENGTH });
  bar.style.stroke = `url(#${fillId})`;
  picture.append(defs, svg("circle", { ...circle, class: "habits-ring-track" }), bar);

  const text = document.createElement("span");
  text.className = "habits-ring-text";
  el.append(picture, text);

  return {
    el,
    set(done, total) {
      text.textContent = `${done}/${total}`;
      // A round cap still draws a dot at zero length.
      bar.toggleAttribute("hidden", done === 0);
      bar.setAttribute("stroke-dashoffset", String(LENGTH * (1 - (total ? done / total : 0))));
    },
  };
}

// A ribbon of cross-sections. Only two groups move, never individual paths.
const NS = "http://www.w3.org/2000/svg";
function svg(tag, attributes) {
  const node = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

export function horizon(header) {
  const art = svg("svg", { viewBox: "0 0 600 136", preserveAspectRatio: "none",
    class: "horizon", "aria-hidden": "true", focusable: "false" });
  for (const back of [true, false]) {
    const layer = svg("g", { fill: "none", "stroke-width": back ? 0.65 : 1 });
    for (let i = 0; i < 32; i++) {
      const t = i / 31;
      const d = back
        ? `M0 99 C150 ${135-t*110} 170 ${-45+t*70} 310 ${60+t*33} S470 ${160-t*95} 620 22`
        : `M-20 90 C140 ${155-t*122} 172 ${12+t*142} 315 ${65+t*26} S445 ${-48+t*147} 625 ${93-t*69}`;
      layer.append(svg("path", { d, stroke: back ? "#517bff" : `hsl(${194+35*t} 100% 67%)`,
        opacity: back ? .28 : .84-.66*t }));
    }
    art.append(layer);
  }
  header.append(art);
  const motion = matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
  header.addEventListener("pointermove", event => {
    if (!motion.matches) return;
    const rect = header.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - .5;
    const y = (event.clientY - rect.top) / rect.height - .5;
    art.style.transform = `perspective(680px) rotateY(${-12*x}deg) rotateX(${14*y}deg) translate3d(${10*x}px,${6*y}px,0)`;
  });
  header.addEventListener("pointerleave", () => art.style.removeProperty("transform"));
}

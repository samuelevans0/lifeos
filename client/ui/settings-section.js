// One row of the Settings list. Shared by settings.js and backup.js.
export function section(heading) {
  // Closed until tapped, so Settings opens as one short list.
  const wrap = document.createElement("details");
  wrap.className = "settings-section";
  const summary = document.createElement("summary");
  const h = document.createElement("h2");
  h.className = "settings-section-heading";
  h.textContent = heading;
  summary.append(h);
  wrap.append(summary);
  return wrap;
}

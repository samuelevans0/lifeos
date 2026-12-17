import { lineIcon } from "./line-icon.js";

export function appLink(route, icon, label, visible = false) {
  const link = document.createElement("a");
  link.href = "#/" + route;
  link.className = "app-link";
  link.setAttribute("aria-label", label);
  link.title = label;
  link.append(lineIcon(icon, 22));
  if (visible) link.append(label);
  return link;
}

// Quiet grey rows that hold the place of mail still on its way, so a list is
// never blank and never says "Loading". No text, and hidden from screen readers.
export function waitingRows() {
  const el = document.createElement("div");
  el.className = "ml-waiting";
  el.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 12; i++) el.append(document.createElement("span"));
  return el;
}

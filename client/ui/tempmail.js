// Stub -- replaced in full by Task 10. Exists now so client/main.js's
// import resolves and the dock tile/hash routing can be verified before
// the real address/inbox/message panes are built.
export function mountTempmail(el, { fetchImpl = fetch } = {}) {
  el.textContent = "";
  const p = document.createElement("p");
  p.textContent = "Temp Mail (under construction)";
  el.append(p);
  return () => {};
}

const stored = globalThis.localStorage?.getItem("life.account");
export const account = /^[a-z][a-z0-9_-]{2,29}$/.test(stored || "") ? stored : "samuel";
export const owner = account === "samuel";
export const key = name => owner ? name : "life." + account + "." + name;
export const visible = id => (owner || id !== "mail") && globalThis.localStorage?.getItem(key("feature." + id)) !== "off";

export function selectAccount(id) {
  localStorage.setItem("life.account", id);
  location.replace("/");
  if (location.pathname === "/" && !location.hash) location.reload();
}

// Capture the account once per document. A switch in another tab must never
// send this tab's pending writes to another vault.
export function bindAccount() {
  if (owner) return;
  const send = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const url = new URL(input.url || input, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return send(input, init);
    const headers = new Headers(init.headers || input.headers);
    headers.set("x-life-account", account);
    const claim = localStorage.getItem(key("claim"));
    if (claim && url.pathname === "/api/setup") headers.set("x-life-claim", claim);
    return send(input, { ...init, headers });
  };
}

export async function life(path, data) {
  const result = await fetch("/api/life/" + path, data ? {
    method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(data),
  } : {});
  if (!result.ok) throw new Error(result.status === 409 ? "Username unavailable." : result.status === 404 ? "Invite unavailable." : "Couldn’t update. Try again.");
  return result.json();
}

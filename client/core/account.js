const stored = globalThis.localStorage?.getItem("life.account");
export const account = /^[a-z][a-z0-9_-]{2,29}$/.test(stored || "") ? stored : "samuel";
export const owner = account === "samuel";
export const key = name => owner ? name : "life." + account + "." + name;
export const visible = id => (owner || id !== "mail") && globalThis.localStorage?.getItem(key("feature." + id)) !== "off";

export function selectAccount(id) {
  localStorage.setItem("life.account", id);
  history.replaceState(null, "", "/");
  location.reload();
}

// Capture the account once per document. A switch in another tab must never
// send this tab's pending writes to another vault.
const send = globalThis.fetch?.bind(globalThis);

export function accountFetch(id) {
  return (path, init = {}) => {
    const headers = new Headers(init.headers);
    if (id !== "samuel") headers.set("x-life-account", id);
    const claim = localStorage.getItem("life." + id + ".claim");
    if (claim && path === "/api/setup") headers.set("x-life-claim", claim);
    return send(path, { ...init, headers });
  };
}

export function bindAccount() {
  if (owner) return;
  window.fetch = (input, init = {}) => {
    const url = new URL(input.url || input, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return send(input, init);
    const headers = new Headers(init.headers || input.headers);
    headers.set("x-life-account", account);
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

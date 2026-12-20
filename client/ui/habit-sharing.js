import { ownerName } from "../core/account.js";

const host = "/api/habit-share";
const guest = location.origin + "/habit-share/guest";
const hostFlag = "habits.multiplayer";
const guestKey = "habits.multiplayer.key";
const pendingKey = "habits.multiplayer.pending";

async function call(path, method = "GET", payload) {
  const res = await fetch(path, {
    method, credentials: path === guest ? "omit" : "same-origin",
    redirect: "error", cache: "no-store",
    ...(payload ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw Object.assign(new Error("Sharing request failed"), { status: res.status });
  return res.json();
}
function code() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

export function sharingSettings(isHost, section) {
  const wrap = section("Habit sharing");
  const state = element("p");
  state.setAttribute("role", "status");
  const controls = element("div");
  wrap.append(controls, state);
  const run = (fn) => async (event) => {
    event.preventDefault();
    const button = event.currentTarget;
    button.disabled = true;
    state.textContent = "";
    try { await fn(); }
    catch (error) { state.textContent = error.status === 404 ? "Invite expired or already used." : "Couldn’t update sharing. Try again."; }
    finally { button.disabled = false; }
  };
  function button(text, fn, into = controls) {
    const node = element("button", text);
    node.type = "button";
    node.className = "settings-action";
    node.addEventListener("click", run(fn));
    into.append(node);
  }
  const notify = () => window.dispatchEvent(new Event("habit-sharing-change"));
  async function render() {
    controls.replaceChildren();
    if (isHost) {
      if (localStorage.getItem(hostFlag) !== "on") {
        button("Turn on", async () => { localStorage.setItem(hostFlag, "on"); await render(); notify(); });
        return;
      }
      button("Turn off", async () => {
        await call(host, "DELETE", { all: true });
        localStorage.removeItem(hostFlag);
        await render(); notify();
      });
      const name = element("input");
      name.maxLength = 40;
      name.placeholder = "Name";
      name.setAttribute("aria-label", "Friend’s name");
      controls.append(name);
      button("Create invite", async () => {
        const { code: invite } = await call(host, "POST", { action: "invite", name: name.value });
        await render();
        const field = element("input");
        field.readOnly = true;
        field.value = invite;
        field.setAttribute("aria-label", "Invite code");
        controls.append(field);
        button("Copy invite code", async () => { await navigator.clipboard.writeText(invite); state.textContent = "Invite copied."; });
        field.select();
      });
      const rows = await call(host);
      for (const row of rows) {
        const item = element("div", row.name + (row.connected ? "" : " · Invite pending"));
        controls.append(item);
        button("Remove", async () => {
          await call(host, "DELETE", { id: row.id });
          await render(); notify();
        }, item);
      }
    } else {
      const key = localStorage.getItem(guestKey);
      if (key) {
        controls.append(element("p", "Sharing with " + ownerName));
        button("Turn off", async () => {
          await call(guest, "POST", { action: "leave", key });
          localStorage.removeItem(guestKey);
          await render(); notify();
        });
      } else {
        const invite = element("input");
        invite.placeholder = "Invite code";
        invite.setAttribute("aria-label", "Invite code");
        controls.append(invite);
        button("Join and share", async () => {
          const key = localStorage.getItem(pendingKey) || code();
          localStorage.setItem(pendingKey, key);
          await call(guest, "POST", { action: "join", key, code: invite.value.trim() });
          localStorage.setItem(guestKey, key);
          localStorage.removeItem(pendingKey);
          await render(); notify();
        });
      }
    }
  }
  render().catch(() => { state.textContent = "Couldn’t load sharing."; });
  return wrap;
}

export function progressSharing(node, isHost) {
  let snapshot;
  let last = "";
  let running = false;
  let pending = false;
  async function exchange() {
    if (!node.isConnected || !snapshot) return;
    if (running) { pending = true; return; }
    const key = localStorage.getItem(guestKey);
    if (isHost ? localStorage.getItem(hostFlag) !== "on" : !key) {
      node.replaceChildren();
      node.hidden = true;
      last = "";
      return;
    }
    running = true;
    try {
      const value = JSON.stringify(snapshot);
      let rows;
      if (isHost) {
        rows = await call(host);
        const roster = rows.filter((row) => row.connected).map((row) => row.id).join(",");
        const published = roster + value;
        if (roster && last !== published) {
          await call(host, "POST", { action: "progress", summary: JSON.parse(value) });
        }
        // A newly accepted invite needs an initial summary even when the counts are unchanged.
        last = roster ? published : "";
      } else {
        const data = await call(guest, "POST", { action: "exchange", key, summary: last === value ? null : JSON.parse(value) });
        if (data.saved) last = value;
        rows = [{ name: ownerName, connected: true, ...data }];
      }
      const lines = rows.filter((row) => row.connected).map(({ name, summary }) => {
        if (!summary) return element("div", name + " · Waiting for progress");
        const when = summary.day === snapshot.day ? " today" : " · " + summary.day;
        return element("div", name + ": " + summary.done + "/" + summary.total + when + " · " + summary.streak + " day streak");
      });
      node.replaceChildren(...lines);
      node.hidden = !lines.length;
    } catch (error) {
      last = "";
      if (!isHost && error.status === 404) localStorage.removeItem(guestKey);
      node.replaceChildren();
      node.hidden = true;
    } finally {
      running = false;
      if (pending) { pending = false; void exchange(); }
    }
  }
  const timer = setInterval(() => {
    if (!node.isConnected) {
      clearInterval(timer);
      window.removeEventListener("habit-sharing-change", exchange);
    } else if (!document.hidden) void exchange();
  }, 60000);
  window.addEventListener("habit-sharing-change", exchange);
  return (next) => { snapshot = next; void exchange(); };
}

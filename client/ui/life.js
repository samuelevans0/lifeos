import { progressRing } from "./progress-ring.js";
import { key, life, owner, selectAccount, visible } from "../core/account.js";

function node(tag, style, text = "") {
  const el = document.createElement(tag);
  el.className = style;
  el.textContent = text;
  return el;
}
function action(title, run, status) {
  const el = node("button","settings-action",title);
  el.type = "button";
  el.onclick = async () => {
    el.disabled = true;
    status.textContent = "";
    try { await run(); }
    catch (e) { status.textContent = e.message; }
    finally { el.disabled = false; }
  };
  return el;
}
function field(label) {
  const input = node("input","settings-input");
  input.placeholder = label;
  input.setAttribute("aria-label",label);
  return input;
}
export function accountPicker(panel) {
  const box = node("details","life-picker");
  const status = node("p","settings-error");
  const id = field("Username");
  id.autocomplete = "username";
  id.autocapitalize = "none";
  const name = field("Display name");
  name.maxLength = 40;
  function read() {
    const value = id.value.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{2,29}$/.test(value)) throw new Error("Use 3–30 letters or numbers, starting with a letter.");
    return value;
  }
  box.append(node("summary","","Switch or request an account"),id,action("Use account",()=>selectAccount(read()),status),name,
    action("Request approval",async()=>{
      const value = read();
      if (!name.value.trim()) throw new Error("Enter a display name.");
      const claim = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll("+","-").replaceAll("/","_").slice(0,43);
      await life("request",{account:value,name:name.value,claim});
      localStorage.setItem("life."+value+".claim",claim);
      status.textContent = "Requested. After approval, choose Use account in this browser.";
    },status),status);
  panel.append(box);
}
export function accountSettings(section) {
  const box = section("Features");
  for (const [id,title] of [["habits","Habits"],["todo","To-do"],["gym","Workouts"],["finances","Finances"],["wishlist","Wishlist"],["mail","Mail"]]) {
    if (!owner && id === "mail") continue;
    const label = node("label","settings-toggle-row");
    const toggle = node("input","settings-checkbox");
    toggle.type = "checkbox";
    toggle.checked = visible(id);
    toggle.onchange = () => {
      localStorage.setItem(key("feature."+id),toggle.checked ? "on":"off");
      location.reload();
    };
    label.append(toggle,title);
    box.append(label);
  }
  if (!owner) return box;
  const requests = section("Account requests");
  const status = node("p","settings-error");
  const list = node("div","settings-list");
  async function load(data) {
    const rows = await life("requests",data);
    list.replaceChildren();
    if (!rows.length) list.append(node("p","settings-row-meta","No pending requests"));
    for (const row of rows) {
      const line = node("div","settings-row",row.name+" · @"+row.id);
      for (const approve of [true,false]) line.append(action(approve?"Approve":"Decline",()=>load({account:row.id,created:row.created,approve}),status));
      list.append(line);
    }
  }
  requests.append(list,status);
  requests.ontoggle = () => { if (requests.open) load().catch(e=>status.textContent=e.message); };
  const group = document.createDocumentFragment();
  group.append(box,requests);
  return group;
}
export function sharingSettings(section) {
  const box = section("Habit sharing");
  const controls = node("div","settings-form");
  const status = node("p","settings-error");
  box.append(controls,status);
  async function load(data) {
    const profile = await life("friends",data);
    controls.replaceChildren();
    const invite = field("Invite code");
    const toggle = action(profile.enabled ? "Disable invite":"Enable invite",()=>load({action:"invite",enabled:!profile.enabled}),status);
    controls.append(toggle);
    if (profile.code) controls.append(action("Copy invite code",async()=>{
      await navigator.clipboard.writeText(profile.code);
      status.textContent = "Copied";
    },status));
    controls.append(invite,action("Connect",()=>load({action:"join",code:invite.value.trim()}),status));
    for (const friend of profile.friends) {
      const row = node("div","settings-row",friend.name);
      row.append(action("Remove",()=>load({action:"leave",friend:friend.id}),status));
      controls.append(row);
    }
    if (data) window.dispatchEvent(new Event("habit-sharing-change"));
  }
  box.ontoggle = () => { if (box.open) load().catch(e=>status.textContent=e.message); };
  return box;
}

function friendProgress() {
  const dialog = node("dialog", "friend-progress");
  const close = node("button", "settings-action", "Close");
  close.type = "button";
  close.onclick = () => dialog.close();
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  };
  const header = node("div", "habits-head");
  const ring = progressRing("friend-ring-fill");
  const words = node("div", "friend-heading");
  const title = node("h2", "habits-left");
  const caption = node("p", "habits-caption");
  words.append(title, caption);
  header.append(ring.el, words, close);
  const list = node("ul", "habits-list");
  dialog.append(header, list);
  function render({id, name, summary}, today) {
    dialog.dataset.friend = id;
    dialog.setAttribute("aria-label", name + "’s habits");
    title.textContent = name;
    ring.el.hidden = !summary;
    list.replaceChildren();
    if (!summary) {
      caption.textContent = "Waiting for progress";
      return;
    }
    ring.set(summary.done, summary.total);
    caption.textContent = (summary.day === today ? "" : summary.day + " · ") + summary.streak + " day streak";
    for (const habit of summary.habits) {
      const tile = node("li", "habit-row");
      tile.classList.toggle("habit-row-done", habit.done);
      const check = node("input", "check");
      check.type = "checkbox";
      check.disabled = true;
      check.checked = habit.done;
      check.setAttribute("aria-label", habit.name);
      const info = node("div", "habit-info");
      info.append(node("span", "habit-name", habit.name),
        node("span", "habit-streak", habit.streak + " day streak"));
      tile.append(check, info);
      if (habit.frozen) tile.append(node("span", "habit-badge", "Frozen"));
      list.append(tile);
    }
  }
  return {dialog, render};
}

export function progressSharing(container) {
  let snapshot, sent, running = false, pending = false;
  const rows = node("div", "friend-rows");
  const {dialog, render} = friendProgress();
  container.append(rows, dialog);
  dialog.onclose = () => {
    for (const row of rows.children) {
      if (row.dataset.friend === dialog.dataset.friend) row.focus({preventScroll:true});
    }
  };
  async function refresh() {
    if (!snapshot || !container.isConnected || document.querySelector("[data-offline]")) return;
    if (running) { pending = true; return; }
    running = true;
    try {
      const {friends} = await life("friends");
      if (friends.length && sent !== JSON.stringify(snapshot)) {
        const summary = snapshot;
        await life("friends",{action:"progress",summary});
        sent = JSON.stringify(summary);
      }
      const previous = new Map([...rows.children].map(row => [row.dataset.friend, row]));
      for (const friend of friends) {
        const {id, name, summary} = friend;
        const row = previous.get(id) || node("button", "life-friend");
        previous.delete(id);
        row.type = "button";
        row.dataset.friend = id;
        row.setAttribute("aria-haspopup", "dialog");
        row.textContent = name + ": " + (summary
          ? summary.done + "/" + summary.total + " done - " + summary.streak + " day streak"
          : "Waiting for progress");
        row.onclick = () => {
          render(friend, snapshot.day);
          dialog.showModal();
        };
        if (!row.isConnected) rows.append(row);
        if (dialog.open && dialog.dataset.friend === id) render(friend, snapshot.day);
      }
      if (previous.has(dialog.dataset.friend)) dialog.close();
      for (const row of previous.values()) row.remove();
      container.hidden = !friends.length;
    } catch {
      dialog.close();
      container.hidden = true;
    }
    finally { running=false; if (pending) { pending=false; void refresh(); } }
  }
  const timer = setInterval(()=>{
    if (!container.isConnected) {
      clearInterval(timer);
      window.removeEventListener("habit-sharing-change", refresh);
    } else if (!document.hidden) void refresh();
  },60000);
  window.addEventListener("habit-sharing-change",refresh);
  return next => { snapshot=next; void refresh(); };
}

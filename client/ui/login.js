import { account, accountFetch, life, ownerAccount, ownerName, selectAccount } from "../core/account.js";
import { setupVault, login } from "../core/auth.js";

function element(tag, className, text = "") {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function formField(form, id, title, autocomplete) {
  const label = element("label", "auth-label", title);
  const input = element("input", "auth-input");
  label.htmlFor = input.id = "auth-" + id;
  input.autocomplete = autocomplete;
  input.required = true;
  form.append(label, input);
  return input;
}

export function mountLogin(el, { onAuthenticated }) {
  const wrap = element("div", "auth");
  const panel = element("div", "auth-panel");
  const heading = element("h1", "auth-heading", "LifeOS");
  const form = element("form", "auth-form");
  const username = formField(form, "username", "Username", "username");
  username.value = account;
  username.autocapitalize = "none";
  username.spellcheck = false;
  const password = formField(form, "password", "Password", "current-password");
  password.type = "password";
  const submit = element("button", "auth-submit", "Sign in");
  const error = element("p", "auth-error");
  error.setAttribute("role", "alert");
  const back = element("button", "settings-action", "Back to sign in");
  back.type = "button";
  back.hidden = true;
  const status = element("p", "auth-status");
  status.setAttribute("role", "status");
  form.append(submit, error);
  panel.append(heading, form, status, back);
  wrap.append(panel);
  el.replaceChildren(wrap);
  let name, timer, waiting = false;

  function reset() {
    clearTimeout(timer);
    sessionStorage.removeItem("life.waiting");
    waiting = false;
    form.hidden = false;
    username.readOnly = password.readOnly = false;
    submit.disabled = false;
    submit.textContent = "Sign in";
    if (name) {
      name.previousElementSibling.remove();
      name.remove();
      name = null;
    }
    back.hidden = true;
    status.textContent = error.textContent = password.value = "";
    username.select();
  }
  back.onclick = reset;

  async function unlock(id, setup, kdf) {
    const db = id === ownerAccount
      ? (ownerAccount === "samuel" ? "samuelos" : "life." + id)
      : "life." + id + ".samuelos";
    if (setup) await setupVault(password.value, accountFetch(id), db);
    else await login(password.value, accountFetch(id), db, kdf);
    sessionStorage.removeItem("life.waiting");
    password.value = "";
    localStorage.removeItem("life." + id + ".claim");
    if (id !== account) selectAccount(id);
    else onAuthenticated();
  }

  function waitForApproval(id, claim) {
    waiting = true;
    sessionStorage.setItem("life.waiting", id);
    form.hidden = true;
    back.hidden = false;
    const message = `Waiting for ${ownerName}’s approval. This page will update automatically.`;
    status.textContent = message;
    async function check() {
      if (!waiting || !wrap.isConnected) return;
      try {
        const result = await life("status", { account: id, claim });
        if (!waiting || !wrap.isConnected) return;
        if (result === "closed") {
          localStorage.removeItem("life." + id + ".claim");
          reset();
          error.textContent = "This request was declined or expired.";
          return;
        }
        if (result === "approved") {
          if (!password.value) {
            reset();
            status.textContent = "Approved. Enter your password to sign in.";
            password.focus();
            return;
          }
          back.hidden = true;
          status.textContent = "Approved. Signing in…";
          try { await unlock(id, true); }
          catch {
            reset();
            error.textContent = "Approved. Sign in again to finish.";
          }
          return;
        }
        status.textContent = message;
      } catch {
        if (!waiting) return;
        status.textContent = "Connection lost. Checking again shortly…";
      }
      timer = setTimeout(check, document.hidden ? 30000 : 5000);
    }
    void check();
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const id = username.value.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{2,29}$/.test(id)) {
      error.textContent = "Use 3–30 letters, numbers, underscores or hyphens. Start with a letter.";
      return;
    }
    error.textContent = "";
    submit.disabled = true;
    username.readOnly = password.readOnly = true;
    back.disabled = true;
    try {
      const claimKey = "life." + id + ".claim";
      let claim = localStorage.getItem(claimKey);
      if (name) {
        if (!name.value.trim()) throw new Error("name");
        claim = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
          .replaceAll("+","-").replaceAll("/","_").slice(0,43);
        localStorage.setItem(claimKey, claim);
        await life("request", { account: id, name: name.value.trim(), claim });
        waitForApproval(id, claim);
        return;
      }
      const response = await accountFetch(id)("/api/kdf");
      if (response.status === 401 && id !== ownerAccount) {
        if (claim) return waitForApproval(id, claim);
        if (password.value.length < 12) throw new Error("short");
        name = formField(form, "name", "Your name", "name");
        name.maxLength = 40;
        form.append(submit, error);
        submit.textContent = "Request approval";
        back.hidden = false;
        name.focus();
        return;
      }
      if (!response.ok) throw new Error("offline");
      const kdf = await response.json();
      if (!kdf.setup && id !== ownerAccount && !claim) throw new Error("original");
      if (!kdf.setup && password.value.length < 12) throw new Error("short");
      await unlock(id, !kdf.setup, kdf);
    } catch (e) {
      error.textContent = ({
        "wrong-password": "Wrong password.",
        "too-many-attempts": "Too many attempts. Try again in 15 minutes.",
        short: "New accounts need a password of at least 12 characters.",
        original: "Finish setup in the browser where you requested access.",
        name: "Enter your name.",
        "Username unavailable.": "This username is already requested. Try another.",
      })[e.message] || "Could not reach the server. Try again.";
    } finally {
      back.disabled = submit.disabled = false;
      if (!name && !waiting) username.readOnly = password.readOnly = false;
    }
  };
  const pending = sessionStorage.getItem("life.waiting");
  const claim = pending && localStorage.getItem("life." + pending + ".claim");
  if (claim) {
    username.value = pending;
    waitForApproval(pending, claim);
  } else username.select();
}

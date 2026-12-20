import { accountPicker } from "./life.js";
import { account } from "../core/account.js";
// The screen standing between a stranger with the URL and the owner's data.
// No PBKDF2/derivation details here -- client/core/auth.js owns talking to
// the server; this file only renders a form and reacts to the two outcomes
// (authenticated, or not). Styling is entirely via classes in app.css:
// the CSP (`style-src 'self'`, no `unsafe-inline`) rules out `style="..."`
// attributes, and every handler is wired with addEventListener rather than
// an inline `on*` attribute.
import { checkSetup, setupVault, login } from "../core/auth.js";

const MIN_PASSWORD_LENGTH = 12;

function buildPanel(mode) {
  const wrap = document.createElement("div");
  wrap.className = "auth";

  const panel = document.createElement("div");
  panel.className = "auth-panel";

  const heading = document.createElement("h1");
  heading.className = "auth-heading";
  heading.textContent = mode === "setup" ? "First run" : "LifeOS";

  panel.append(heading);
  const accountName = document.createElement("p");
  accountName.textContent = "@"+account;
  panel.append(accountName);
  if (mode === "setup") {
    const rule = document.createElement("p");
    rule.className = "auth-hint";
    rule.textContent = `Minimum ${MIN_PASSWORD_LENGTH} characters.`;
    panel.append(rule);
  }
  wrap.append(panel);
  return { wrap, panel };
}

function buildField(id, labelText, autocomplete) {
  const label = document.createElement("label");
  label.className = "auth-label";
  label.htmlFor = id;
  label.textContent = labelText;

  const input = document.createElement("input");
  input.className = "auth-input";
  input.id = id;
  input.type = "password";
  input.autocomplete = autocomplete;
  input.required = true;

  return { label, input };
}

function renderForm(el, mode, { onAuthenticated, fetchImpl }) {
  const { wrap, panel } = buildPanel(mode);

  const form = document.createElement("form");
  form.className = "auth-form";
  form.noValidate = true;

  const password = buildField(
    "auth-password",
    "Password",
    mode === "setup" ? "new-password" : "current-password",
  );
  form.append(password.label, password.input);

  let confirm = null;
  if (mode === "setup") {
    confirm = buildField("auth-confirm", "Confirm password", "new-password");
    form.append(confirm.label, confirm.input);
  }

  const submit = document.createElement("button");
  submit.className = "auth-submit";
  submit.type = "submit";
  submit.textContent = mode === "setup" ? "Create vault" : "Unlock";

  const error = document.createElement("p");
  error.className = "auth-error";
  error.setAttribute("role", "alert");

  form.append(submit, error);
  panel.append(form);
  accountPicker(panel);
  el.append(wrap);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    error.textContent = "";

    const pw = password.input.value;

    if (mode === "setup") {
      if (pw.length < MIN_PASSWORD_LENGTH) {
        error.textContent = `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
        return;
      }
      if (pw !== confirm.input.value) {
        error.textContent = "Passwords do not match.";
        return;
      }
    }

    submit.disabled = true;
    const attempt = mode === "setup" ? setupVault(pw, fetchImpl) : login(pw, fetchImpl);
    attempt
      .then(() => onAuthenticated())
      .catch((err) => {
        submit.disabled = false;
        error.textContent =
          err.message === "wrong-password" ? "Wrong password."
          : err.message === "too-many-attempts" ? "Too many wrong passwords. Try again in 15 minutes."
          : "Could not reach the server. Try again.";
      });
  });

  password.input.focus();
}

function renderUnreachable(el) {
  const { wrap, panel } = buildPanel("login");
  const message = document.createElement("p");
  message.className = "auth-error";
  message.textContent = "Check your connection or account approval, then reload.";
  panel.append(message);
  accountPicker(panel);
  el.append(wrap);
}

export async function mountLogin(el, { onAuthenticated, fetchImpl = fetch } = {}) {
  el.textContent = "";
  let kdf;
  try {
    kdf = await checkSetup(fetchImpl);
  } catch {
    renderUnreachable(el);
    return;
  }
  renderForm(el, kdf.setup ? "login" : "setup", { onAuthenticated, fetchImpl });
}

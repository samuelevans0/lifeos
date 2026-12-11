import { beforeEach, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { prepareMailSend, confirmMailSend } from "../../mcp/src/actions.js";

class MemoryKv {
  values = new Map();
  async get(key, type) {
    const value = this.values.get(key) ?? null;
    return value && type === "json" ? JSON.parse(value) : value;
  }
  async put(key, value) { this.values.set(key, value); }
  async delete(key) { this.values.delete(key); }
}

let state;

beforeEach(async () => {
  state = new MemoryKv();
  await env.DB.prepare("DELETE FROM mail_settings").run();
  await env.DB.prepare("DELETE FROM mail_addresses").run();
  await env.DB.prepare("INSERT INTO mail_addresses (id, local_part, active, created_at) VALUES ('from-id', 'samuel', 1, 1)").run();
});

function mailEnv() {
  return { ...env, OAUTH_KV: state, PERSONAL_MAIL_DOMAIN: "374585.xyz", RESEND_API_KEY: "test-key" };
}

it("blocks every AI send preview until Samuel enables the Settings gate", async () => {
  await expect(prepareMailSend(mailEnv(), {
    kind: "compose", fromAddressId: "from-id", to: ["friend@example.com"], text: "Hello",
  })).rejects.toThrow("AI email sending is off");
  expect(state.values.size).toBe(0);
});

it("creates a short-lived exact send preview only after the Settings gate is enabled", async () => {
  await env.DB.prepare("INSERT INTO mail_settings (id, push_enabled, ai_send_enabled) VALUES (1, 1, 1)").run();
  const prepared = await prepareMailSend(mailEnv(), {
    kind: "compose", fromAddressId: "from-id", to: ["friend@example.com"], subject: "Hi", text: "Hello",
  });
  expect(prepared.preview).toMatchObject({ from: "samuel@374585.xyz", to: ["friend@example.com"], subject: "Hi", text: "Hello" });
  expect(prepared.confirmationId).toMatch(/^[0-9a-f-]{36}$/);
  expect(state.values.size).toBe(1);
});

it("an approved AI send is refused once the daily cap is reached, and nothing is delivered", async () => {
  await env.DB.prepare("INSERT INTO mail_settings (id, push_enabled, ai_send_enabled) VALUES (1, 1, 1)").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  const old = Math.floor(Date.now() / 1000) - 3600;
  await env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, updated_at) VALUES ('t-cap','s','sent','k-cap',?,?)").bind(old, old).run();
  await env.DB.batch(Array.from({ length: 200 }, (_, i) =>
    env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, created_at) VALUES (?, 't-cap', 'out', ?)").bind(`cap-${i}`, old)));
  const { confirmationId } = await prepareMailSend(mailEnv(), {
    kind: "compose", fromAddressId: "from-id", to: ["friend@example.com"], subject: "Hi", text: "Hello",
  });
  await expect(confirmMailSend(mailEnv(), confirmationId, true)).rejects.toThrow("200 emails in the last 24 hours");
  const sent = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_messages WHERE id NOT LIKE 'cap-%'").first();
  expect(sent.n).toBe(0);
});

import { beforeEach, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { prepareMailSend } from "../../mcp/src/actions.js";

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

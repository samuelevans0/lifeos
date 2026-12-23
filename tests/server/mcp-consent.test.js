import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CONSENT_HEADERS, authorizePage, checkRegistration, redirectAllowed, redirectHost } from "../../mcp/src/consent.js";

describe("MCP connector consent", () => {
  it("accepts only Claude, ChatGPT, Grok Bot and loopback redirects", () => {
    expect(redirectAllowed("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(redirectAllowed("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
    expect(redirectAllowed("https://www.cursor.com/agents/mcp/oauth/callback")).toBe(true);
    expect(redirectAllowed("https://grok.com/connectors-oauth-exchange-code/")).toBe(true);
    expect(redirectAllowed("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(redirectAllowed("http://127.0.0.1:8790/callback")).toBe(true);
    expect(redirectAllowed("http://localhost:33418/callback")).toBe(true);
    expect(redirectAllowed("https://evil.example/callback")).toBe(false);
    expect(redirectAllowed("cursor://evil.example/callback")).toBe(false);
    expect(redirectAllowed("https://claude.ai.evil.example/cb")).toBe(false);
    expect(redirectAllowed("http://claude.ai/api/mcp/auth_callback")).toBe(false);
    expect(redirectAllowed("javascript:alert(1)")).toBe(false);
    expect(redirectAllowed("not a url")).toBe(false);
  });

  it("refuses registration when any redirect leaves the allow-list", async () => {
    const request = new Request("https://os.test/register", { headers: { "CF-Connecting-IP": "192.0.2.12" } });
    const check = (clientMetadata) => checkRegistration({ request, clientMetadata }, env.DB);
    await expect(check({ redirect_uris: ["https://claude.ai/cb", "https://evil.example/cb"] })).resolves.toMatchObject({ status: 403 });
    await expect(check({ redirect_uris: [] })).resolves.toMatchObject({ status: 403 });
    await expect(check({})).resolves.toMatchObject({ status: 403 });
    for (let i = 0; i < 5; i++) {
      await expect(check({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] })).resolves.toBeUndefined();
    }
    await expect(check({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] })).resolves.toMatchObject({ status: 429 });
  });

  it("names the client and where the code goes, escaped", () => {
    const html = authorizePage("/authorize?x=1", "csrf", { clientName: "<b>Claude</b>", redirectHost: redirectHost("https://claude.ai/api/mcp/auth_callback") });
    expect(html).toContain("&lt;b&gt;Claude&lt;/b&gt; (claude.ai)");
    expect(html).not.toContain("<b>Claude</b>");
  });

  it("cannot be framed", () => {
    expect(CONSENT_HEADERS["x-frame-options"]).toBe("DENY");
    expect(CONSENT_HEADERS["content-security-policy"]).toContain("frame-ancestors 'none'");
  });
});

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { authorizePage, checkRegistration, consentHeaders, redirectAllowed, redirectHost, trimRegistration } from "../../mcp/src/consent.js";

describe("MCP connector consent", () => {
  it("keeps only Gemini's real callback out of the six it registers", async () => {
    const six = ["", "-test", "-sandbox"].flatMap((host) => ["r", "a"].map((path) => `https://oauth-redirect${host}.googleusercontent.com/${path}/user_bound_custom-mcp-123-hub`));
    const trim = async (body) => (await trimRegistration(new Request("https://mcp.test/oauth/register", { method: "POST", body }))).text();
    const uris = async (list) => JSON.parse(await trim(JSON.stringify({ client_name: "Google", redirect_uris: list }))).redirect_uris;
    expect(await uris(six)).toEqual([six[0]]);
    expect(await uris([...six, "https://evil.example/cb"])).toEqual([six[0], "https://evil.example/cb"]);
    expect(await uris(six.slice(1))).toEqual(six.slice(1));
    expect(await trim("not json")).toBe("not json");
  });

  it("accepts only Claude, ChatGPT, Gemini, Grok Bot and loopback redirects", () => {
    expect(redirectAllowed("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(redirectAllowed("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
    expect(redirectAllowed("https://www.cursor.com/agents/mcp/oauth/callback")).toBe(true);
    expect(redirectAllowed("https://grok.com/connectors-oauth-exchange-code/")).toBe(true);
    expect(redirectAllowed("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(redirectAllowed("http://127.0.0.1:8790/callback")).toBe(true);
    expect(redirectAllowed("http://localhost:33418/callback")).toBe(true);
    expect(redirectAllowed("https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-123-samuelos")).toBe(true);
    expect(redirectAllowed("https://oauth-redirect.googleusercontent.com/r/someone-elses-project")).toBe(false);
    expect(redirectAllowed("https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-/../other")).toBe(false);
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
    const headers = consentHeaders("https://claude.ai/api/mcp/auth_callback");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  });

  it("lets the browser return to the app that asked, and nowhere else", () => {
    const formAction = (uri) => consentHeaders(uri)["content-security-policy"].match(/form-action ([^;]+)/)[1];
    expect(formAction("https://chatgpt.com/connector/oauth/abc")).toBe("'self' https://chatgpt.com");
    expect(formAction("https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-123-samuelos")).toBe("'self' https://oauth-redirect.googleusercontent.com https://*.google.com");
    expect(formAction("cursor://anysphere.cursor-mcp/oauth/callback")).toBe("'self' cursor:");
  });
});

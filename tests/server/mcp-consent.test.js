import { describe, expect, it } from "vitest";
import { CONSENT_HEADERS, authorizePage, checkRegistration, redirectAllowed, redirectHost } from "../../mcp/src/consent.js";

describe("MCP connector consent", () => {
  it("accepts only Claude, ChatGPT and loopback redirects", () => {
    expect(redirectAllowed("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(redirectAllowed("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
    expect(redirectAllowed("http://127.0.0.1:8790/callback")).toBe(true);
    expect(redirectAllowed("http://localhost:33418/callback")).toBe(true);
    expect(redirectAllowed("https://evil.example/callback")).toBe(false);
    expect(redirectAllowed("https://claude.ai.evil.example/cb")).toBe(false);
    expect(redirectAllowed("http://claude.ai/api/mcp/auth_callback")).toBe(false);
    expect(redirectAllowed("javascript:alert(1)")).toBe(false);
    expect(redirectAllowed("not a url")).toBe(false);
  });

  it("refuses registration when any redirect leaves the allow-list", () => {
    expect(checkRegistration({ clientMetadata: { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] } })).toBeUndefined();
    expect(checkRegistration({ clientMetadata: { redirect_uris: ["https://claude.ai/cb", "https://evil.example/cb"] } })).toMatchObject({ status: 403 });
    expect(checkRegistration({ clientMetadata: { redirect_uris: [] } })).toMatchObject({ status: 403 });
    expect(checkRegistration({ clientMetadata: {} })).toMatchObject({ status: 403 });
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

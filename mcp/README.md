# SamuelOS Mail MCP

Remote, OAuth-protected, read-only access to the SamuelOS personal mailbox.

Tools:

- `mail_list_threads`
- `mail_search`
- `mail_read_thread`

It intentionally has no R2 binding, no Resend secret, and no create, send,
draft, move, delete, attachment, raw-message, or settings tool.

## Configure and deploy

1. Copy `.dev.vars.example` to `.dev.vars` for local testing and choose a new
   high-entropy connector access code. This is a separate credential; do not
   reuse the SamuelOS password.
2. Run `npm run dev -- --port 8788`, then in another terminal run `npm run verify`.
3. Run `npm run deploy`.
4. Set that same production-only code without putting it in a file:
   `npx wrangler secret put MCP_ACCESS_CODE`
5. Add the deployed `https://...workers.dev/mcp` URL as a custom remote
   connector in Claude or a custom MCP app in ChatGPT, then complete the
   authorization form.

The access code is used only to establish OAuth. MCP clients receive rotating,
revocable OAuth tokens stored in `OAUTH_KV`; they do not receive the access
code or the SamuelOS password.

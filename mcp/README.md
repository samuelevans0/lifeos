# SamuelOS Mail MCP

Remote, OAuth-protected SamuelOS Mail access for Claude and ChatGPT.

Tools:

- `mail_list_threads`
- `mail_search`
- `mail_read_thread`
- `mail_list_folders`
- thread/label organization and recoverable Trash
- saved drafts, compose/reply/forward previews, and confirmed sending

It returns attachment metadata only. It intentionally has no R2 binding, so it
cannot download, upload, or inspect attachment content, and it never exposes
raw-message or HTML-email source.

## Sending safety

`Allow AI to send email` in SamuelOS Settings is **off by default**. When it is
off, an MCP client can search, read, organize Mail, and save drafts, but cannot
prepare or send an email. Turning it on permits the send path, but every send
still requires the separate `mail_prepare_send` -> `mail_confirm_send` flow:
the second call accepts only the exact ten-minute preview after the user has
explicitly approved it.

## Configure and deploy

1. Copy `.dev.vars.example` to `.dev.vars` for local testing and choose a new
   high-entropy connector access code. This is a separate credential; do not
   reuse the SamuelOS password.
2. Run `npm run dev -- --port 8788`, then in another terminal run `npm run verify`.
3. Run `npm run deploy`.
4. Set that same production-only code without putting it in a file:
   `npx wrangler secret put MCP_ACCESS_CODE`
5. For actual sending, add the existing Mail delivery secrets to this Worker
   in the Cloudflare dashboard: `RESEND_API_KEY` and `PERSONAL_MAIL_DOMAIN`.
   Do not put either in git or a local `.dev.vars` file.
6. Add the deployed `https://...workers.dev/mcp` URL as a custom remote
   connector in Claude or a custom MCP app in ChatGPT, then complete the
   authorization form.

The access code is used only to establish OAuth. MCP clients receive rotating,
revocable OAuth tokens stored in `OAUTH_KV`; they do not receive the access
code, Mail delivery secrets, or the SamuelOS password. Reconnect an existing
client after this capability upgrade so it receives the `mail.write` grant.

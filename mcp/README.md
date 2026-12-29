# SamuelOS MCP

Remote, OAuth-protected SamuelOS access for Claude, ChatGPT, Gemini, and Grok Bot. The existing
`samuelos-mail-mcp` Worker name and `/mcp` URL remain unchanged, so existing
Mail connections can reconnect to request the expanded scopes.

## Apps and boundaries

- Mail: search and read full threads, organize folders/labels, save drafts,
  and preview/confirm sends.
- Tasks and projects: read, create, rename, and edit task text and project
  assignment. New subtasks are supported.
- Reminders: read, create, and edit dates, text, recurrence, and alerts.
- Habits: read current state, streaks, and history; create and rename habits.
- Gym and Bodyweight: read exercises and workout sets, create/edit exercises,
  and log sets.
- Wishlist: read, create, and edit item details.
- Temp Mail: list/create/edit receive-only addresses, read plain-text messages,
  and change message read state.

Notes, settings, backup, credentials, and arbitrary record access are not
exposed. There are **no tools to check off or reopen habits, tasks, reminders,
or Wishlist items**. The record adapter also rejects completion-state writes,
including habit-entry writes. Existing habit goals cannot be changed through
the connector because that might silently change completion.

Item deletion is a separate `samuelos_prepare_delete` →
`samuelos_confirm_delete` flow. The assistant must show the exact preview and
get explicit approval. A confirmation expires in ten minutes, cannot be
reused, and is refused if the target changes between preview and deletion.

OAuth scopes are `mail.read`, `mail.write`, `os.read`, `os.write`,
`tempmail.read`, and `tempmail.write`. A client only receives scopes it asks
for. Existing Mail-only connections must reconnect for the new apps.

Mail and Temp Mail return attachment metadata only. There is no R2 binding,
so the connector cannot download, upload, or inspect attachment content, and
it never exposes raw-message or HTML-email source.

## Sending safety

`Allow AI to send email` in SamuelOS Settings is **off by default**. When it is
off, an MCP client can search, read, organize Mail, and save drafts, but cannot
prepare or send an email. Turning it on permits the send path, but every send
still requires the separate `mail_prepare_send` → `mail_confirm_send` flow:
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
5. Set `PERSONAL_MAIL_DOMAIN` to the same domain as SamuelOS. Set
   `SAMUELOS_ORIGIN` to the HTTPS app origin. Both workers must use the same
   D1 database with the mail approvals migration applied. Only SamuelOS needs
   the Resend key. It verifies the exact one-use request and checks permission
   again before delivery.
6. Add the deployed `https://samuelos-mail-mcp.samuellevans.workers.dev/mcp`
   URL as a custom remote connector in Claude, a custom MCP app in ChatGPT,
   a custom app in Gemini, or a custom connector in Grok Bot, then complete the authorization form.

In Gemini, add it on a computer at gemini.google.com (Settings, Connected Apps, Custom apps). Only
the callback path Google gives a personal custom app is accepted, not the whole redirect host.

The access code is used only to establish OAuth. MCP clients receive rotating,
revocable OAuth tokens stored in `OAUTH_KV`; they do not receive the access
code, Mail delivery secrets, or the SamuelOS password. Reconnect an existing
client after this capability upgrade so it receives the new app grants.

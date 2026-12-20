# LifeOS

A local-first personal OS that runs on your own Cloudflare account: habits,
to-dos, a gym log, wishlist, personal finances, optional mail and a daily
morning summary. One owner account, plus private vaults for friends you
approve.

This is the source of [os.374585.xyz](https://os.374585.xyz). Fork it and
deploy your own.

## What it does

- **Habits** with streaks, freeze days, partial-day scoring and a
  multi-day calendar.
- **To-do** with recurring tasks, drag ordering and notes.
- **Gym** with weights and bodyweight tracking.
- **Finances** with accounts, net worth, CDs, loans, stocks, crypto and
  metals (prices refresh from public APIs; no brokerage connection).
- **Wishlist** for things you are saving toward.
- **Mail** (optional) with connected Gmail and Outlook accounts and
  LifeOS `@your-domain` addresses, attachments, search and push.
- **Push notifications** (optional) including a morning brief.
- **Accounts** for friends you approve, with optional habit progress
  sharing and friend invite codes.
- **Installable PWA**, works offline, data syncs through your own
  Cloudflare database. No third-party tracker and no hosted backend.

## Stack

- Cloudflare Pages (advanced mode) serving the app, its Worker API and
  static assets
- Cloudflare D1 for the owner vault and account list
- A Cloudflare Worker with SQLite Durable Objects for each friend's vault
- No runtime framework: plain ES modules bundled with esbuild, tested with
  Vitest in the Workers pool

## Maintainer releases

Run `ship` from the repository root for the existing deployment. It checks
the preview before production and rolls back a failed launch. The setup
below is for a new account only.

## Deploy your own

You need a Cloudflare account and Node 22 or newer.

1. Fork this repository (or clone it) and install dependencies:

   ```sh
   npm install
   npx wrangler login
   ```

2. Create the database and load the schema. Keep the database id printed
   by the first command:

   ```sh
   npx wrangler d1 create lifeos-db
   npx wrangler d1 execute <database-id> --remote --file=schema.sql -y
   ```

3. Deploy the vault worker that gives each friend their own Durable Object:

   ```sh
   npm run deploy:vault
   ```

4. Create the Pages project and deploy:

   ```sh
   npx wrangler pages project create lifeos --production-branch main
   npm run deploy:pages
   ```

5. In the Cloudflare dashboard open **Workers & Pages → lifeos → Settings**:

   - **Bindings**:
     - D1 database `DB` → `lifeos-db`
     - Durable Object namespace `LIFE` → worker `andrewos-sync`, class
       `AndrewVault`
   - **Variables and Secrets**:
     - `OWNER_ACCOUNT` — your username (3–30 lowercase letters, digits,
       underscores or hyphens, starting with a letter). Defaults to
       `samuel` if unset, so set this on a fresh database.
     - `OWNER_NAME` — the name shown in the app and in the morning brief.
     - `PUBLIC_ORIGIN` — your site origin, e.g. `https://lifeos.pages.dev`
       or your custom domain.

   Bindings and variables apply to the next deployment, so deploy again
   once they are saved:

   ```sh
   npm run deploy:pages
   ```

6. Open your site. Sign in with your `OWNER_ACCOUNT` username and a
   password of at least 12 characters; the first sign-in creates your
   vault. Friends request an account from the sign-in screen and you
   approve them under **Settings → Account requests**.

### Optional: push notifications and the morning brief

Generate a VAPID key pair with `npm run vapid`, then add
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` and `TICK_SECRET`
as Pages secrets. The reminder tick and the morning brief are driven by
the separate Worker in `cron-pinger/`, which needs `TICK_SECRET` and the
URL of your app; see `cron-pinger/` for its configuration.

### Optional: mail

Mail is the largest optional piece. It needs an R2 bucket bound as
`MAIL_STORE`, a sending domain verified with Resend, ingest secrets, and
optionally Google and Microsoft OAuth apps for connected accounts. The
environment variables are listed in `.dev.vars.example` and
`docs/DEPLOY.md`. The app works without any of it.

## Local development

```sh
npm install
cp .dev.vars.example .dev.vars   # fill in values; .dev.vars is gitignored
npm run build
npm run dev
```

Set `OWNER_ACCOUNT` and `OWNER_NAME` under `[vars]` in `wrangler.toml` (or
in `.dev.vars`) to run locally as yourself.

### Tests

```sh
npm test
```

Runs the 900+ tests across client and server in the Cloudflare Workers
test pool.

## Forking

- **Branding**: the visible name lives in `public/index.html`,
  `public/manifest.webmanifest`, `client/ui/login.js`, `client/sw.js` and
  a handful of UI strings. Internal identifiers such as the backup format
  (`samuelos-backup`), storage names and the mail provider id
  (`samuelos`) are data keys, not branding; leave them alone or write a
  migration.
- **Your own instance**: the owner account and display name are settings,
  not code. See `OWNER_ACCOUNT` and `OWNER_NAME` above.
- **Remove what you do not use**: mail, notifications and the cron worker
  are independent of the core app.

## License

MIT. See [LICENSE](LICENSE).

# Cloudflare app starter

A copyable starting point for a small logged-in app: hosting, a database and
login on Cloudflare, built to stay inside the free plan.

- **One Worker** answers `/api/*`. The Vite + React front end is served as
  static files without running the Worker.
- **D1** is the database. Migrations live in `migrations/`.
- **Better Auth** handles login, with the D1 binding passed straight in.
- **Login is Google sign-in plus an emailed link. There are no passwords.**
  Password hashing is reported to go over the 10 ms of compute the free plan
  allows per request, so this starter does not offer it.

Everything here is sample content on `example.com`. The sample feature is a
list of notes, one list per user.

## What is in the box

| Path | What it does |
|---|---|
| `src/worker/index.ts` | Routes `/api/auth/*` to Better Auth and requires a session for every other `/api/*` path |
| `src/worker/auth.ts` | Better Auth setup: Google, emailed link, the sign-up rule |
| `src/worker/email.ts` | The one function that sends mail. With no mail binding it writes the link to the log |
| `src/worker/notes.ts` | Sample data. Every query is scoped to the signed-in user |
| `src/client/` | The React app: sign-in screen and the notes list |
| `migrations/` | `0001_auth.sql` (Better Auth tables) and `0002_notes.sql` (sample table) |
| `wrangler.jsonc` | Worker, static files, D1 binding, settings. Placeholder values only |
| `.dev.vars.example` | The local settings to copy into `.dev.vars` |
| `test/` | Tests that run in the Workers runtime against a local D1 database |

## Setup, in order

All of this runs on your machine. Nothing is deployed and no account is needed.

1. Copy `templates/cloudflare-app` into the new project and rename it in
   `package.json` and `wrangler.jsonc` (`name` and `database_name`).
2. Install: `pnpm install`
3. Create the local settings file: `cp .dev.vars.example .dev.vars`. Put your
   own address in `ALLOWED_EMAILS`. `.dev.vars` is ignored by git.
4. Create the local database: `pnpm db:migrate:local`
5. Start it: `pnpm dev`, then open `http://localhost:5173`.
6. Sign in with the emailed link: enter your address, then open the link that
   appears in the terminal as `[sign-in link] you@example.com http://...`.
   Google sign-in needs real keys (see the next section), so it will not
   complete locally with the placeholders.
7. Check your work: `pnpm test`, `pnpm typecheck`, `pnpm build`, and
   `pnpm exec wrangler deploy --dry-run` (builds the upload and stops, nothing
   is deployed).

### Who can sign up

Sign-up is closed by default. `OPEN_SIGNUP` is `"false"`, and only addresses in
`ALLOWED_EMAILS` (comma-separated) can create an account, by either sign-in
method. Anyone else gets no link and no account. Someone who already has an
account can keep signing in after leaving the list; delete their row in `user`
to remove them.

Set `OPEN_SIGNUP` to `"true"` to let anyone sign up. On the free plan that only
makes sense with Google sign-in, because emailed links cannot reach strangers
(see the limits below).

### Changing the database

Add a numbered `.sql` file to `migrations/` and run `pnpm db:migrate:local`.
If you change the Better Auth setup (a new plugin, a new field), a test compares
the migrations with what Better Auth expects and fails until they match.

## Steps only Ryan can do

These need the Cloudflare and Google accounts, so they are not done here and no
script in this starter does them.

1. **Google sign-in keys.** In Google Cloud Console, create an OAuth client
   (type: web application). Add the redirect address
   `https://<your-domain>/api/auth/callback/google`, and
   `http://localhost:5173/api/auth/callback/google` for local use.
2. **Create the live database.** `pnpm exec wrangler d1 create <name>`, paste
   the printed id over the placeholder `database_id` in `wrangler.jsonc`, then
   apply the migrations with `pnpm exec wrangler d1 migrations apply DB --remote`.
3. **Secrets.** Set each one with `pnpm exec wrangler secret put <NAME>`:
   `BETTER_AUTH_URL` (the live address, for example `https://app.example.com`),
   `BETTER_AUTH_SECRET` (a long random value, `openssl rand -base64 32`),
   `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. A deploy fails while one is
   missing. Set `ALLOWED_EMAILS` under `vars` in `wrangler.jsonc`.
4. **Emailed links (optional).** Set up a sending domain in Cloudflare Email
   Service, verify each recipient address on the free plan, set `EMAIL_FROM`,
   and uncomment the `send_email` binding in `wrangler.jsonc`. Until then the
   link is only written to the Worker log.
5. **Deploy.** `pnpm build && pnpm exec wrangler deploy`.
6. **Measure compute on the deployed Worker.** See "Not proven yet".

## Free plan limits

Checked against the linked Cloudflare pages on 2027-01-01. Confirm them again
before relying on them; Cloudflare changes these.

| What | Free limit | Over the limit | Source |
|---|---|---|---|
| Worker requests | 100,000 a day, resets at midnight UTC | Requests fail with Error 1027 until the reset | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Compute per request | 10 ms of CPU time. Waiting on the database or the network does not count | The request is stopped | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Static files (the React app) | Free and unlimited requests. Up to 20,000 files, 25 MiB each | Not billed | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Calls out per request | 50 subrequests (Google, mail) | The call fails | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| D1 rows read | 5 million a day | Queries return errors until 00:00 UTC. No bill | [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) |
| D1 rows written | 100,000 a day | Queries return errors until 00:00 UTC. No bill | [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) |
| D1 storage | 5 GB in total, 500 MB per database, 10 databases | Writes are refused until data is removed | [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) |
| Emailed links | Free, but only to addresses verified in the account | Sending to anyone else needs the paid Workers plan | [Email Service pricing](https://developers.cloudflare.com/email-service/platform/pricing/) |

What this means for the starter:

- Pages, scripts and styles never touch the request or compute limits. Only
  `/api/*` does.
- Each signed-in `/api/*` request reads the session from D1 before doing its
  own work, so budget at least two D1 queries per request.
- Google sign-in is the default for open sign-up. Emailed links suit private
  tools where every user's address can be verified in the account.

## Not proven yet

**The 10 ms compute limit has not been measured.** Local runs (`pnpm dev`,
`pnpm test`, `wrangler deploy --dry-run`) do not enforce it, so passing tests
say nothing about it. It has to be measured on a deployed Worker on the free
plan before this starter is trusted for real use. After the first deploy, watch
CPU time per request in the Cloudflare dashboard (Workers, the Worker, Metrics)
or with `pnpm exec wrangler tail`, and look for "exceeded CPU" errors on:

- the first request after a deploy or an idle period, when the Worker starts
  up and Better Auth is set up,
- requesting and opening an emailed link,
- the Google callback, which verifies Google's reply,
- an ordinary signed-in `/api/notes` request.

Cloudflare's own limits page says workloads that handle authentication
typically use more than the average Worker. If any path is over the limit, the
options are to trim that path or move the project to the paid Workers plan.

Also not proven here:

- **A complete Google sign-in.** The test checks that the Google route
  redirects to Google with the placeholder client id and the right callback
  address. Finishing the round trip needs real keys.
- **Real email delivery.** Tests and local runs use the log. The Email Service
  call in `src/worker/email.ts` has not been run against Cloudflare.
- **Rate limiting under load.** Better Auth's built-in limiter counts in
  memory, per Worker instance, so on Cloudflare it is a soft limit at best.

## Out of scope

Password login, payments, file storage, user roles and admin screens.

# Connector live testing

Everything in [connector-standards.md §8](./connector-standards.md#8-testing-a-connector)
tiers 1–3 runs in CI against provider fakes. This document is tier 4: the accounts,
apps, and runs that prove the fakes match the real services. It is the last mile —
an adapter that passes against a fake but meets a different API shape in the wild
fails here, and the fix is usually to the fake as much as the adapter.

## Without an account: the connectors lane

Some real services need no account, and the `connectors` lane of
[live-smoke.yml](../.github/workflows/live-smoke.yml) runs against them on a schedule
(set the repository variable `GEZEL_ENABLE_CONNECTOR_SMOKE=1`, or dispatch the workflow
with lane `connectors`):

- **Mail.** GreenMail 2.1.15 (IMAPS and SMTPS) and Dovecot 2.4.4 (IMAPS), each pinned
  by image digest, started in the job.
  [live-local.integration.test.ts](../packages/service/src/connectors/testing/live-local.integration.test.ts)
  seeds a fresh folder over IMAP, backfills it through the production IMAP provider,
  checks a second pass is quiet and a late message is picked up, and on GreenMail sends
  through SMTP and finds the message delivered. A failure here fails the job.
- **Public feeds.** [live-public.integration.test.ts](../packages/service/src/connectors/testing/live-public.integration.test.ts)
  syncs a few long-lived feeds (RSS 2.0 and Atom) through the production RSS adapter. A
  feed that answers but yields nothing valid fails the job; one that cannot be reached
  after three tries is degraded, a warning, until the third degraded run in a row.

Run either locally by pointing it at servers of your own:

```bash
GEZEL_CONNECTOR_LIVE_LOCAL=1 GEZEL_LIVE_MAIL='[{"name":"local","address":"alice@example.test","user":"alice","pass":"…","imap":{"host":"127.0.0.1","port":3993,"secure":true}}]' \
  pnpm --filter @bendyline/gezel-service exec vitest run src/connectors/testing/live-local.integration.test.ts
GEZEL_CONNECTOR_LIVE_PUBLIC=1 pnpm --filter @bendyline/gezel-service exec vitest run src/connectors/testing/live-public.integration.test.ts
```

Not in the lane yet: a local AT Protocol server for Bluesky publishing, a public GitHub
fixture repository (wiki, releases, a pull request over 500 files), and YouTube with a
free API key.

## The accounts to create

Use dedicated test accounts, never a personal mailbox: the live check writes a full
corpus to disk, and the write-back checks put real drafts in the account.

| Provider | Account | Why this one | Cost |
|---|---|---|---|
| Google | A dedicated Gmail account (e.g. `gezel.connectors.test@gmail.com`) | Gmail, Calendar, Drive, YouTube all from one account and one OAuth app | Free |
| Google Workspace | Optional: a Business Starter seat on a test domain | Only needed for shared drives and admin-consent behavior | Trial, then ~$7/user/month |
| Microsoft work/school | A Microsoft 365 Business Basic tenant with one user | Mail, Calendar, OneDrive for Business, SharePoint, admin consent for `Sites.Read.All` | ~$6/user/month; trial available |
| Microsoft personal | A dedicated Outlook.com account | The `consumers` tenant: Outlook.com mail, calendar, personal OneDrive | Free |
| IMAP | Fastmail (trial) or iCloud Mail with an app-specific password | A standards IMAP server that is not Gmail or Exchange | Free/trial |
| X | A developer app at console.x.com with a few dollars of credits | Reads are pay-per-use; the free tier closed to new developers in Feb 2026 | Pay-per-use |
| Bluesky | A free account plus an app password | | Free |
| Instagram | A Business or Creator account, added as a tester on a Meta app using Instagram Login | Testers need no app review | Free |
| LinkedIn | A developer app tied to a test Company Page with "Share on LinkedIn" and "Sign in with LinkedIn using OpenID Connect" | Both products are self-serve; reading posts needs partner approval, so LinkedIn is publish-only | Free |
| RSS | None | Public feeds | Free |

The Microsoft 365 E5 developer sandbox is no longer a dependable option: since 2024 it
is eligibility-gated (usually a Visual Studio Professional/Enterprise subscription or a
partner program), and new sign-ups are often refused. A one-seat Business Basic tenant
is the reliable route.

## Registering the apps

Gezel ships no OAuth client, so the test install registers its own — the same
bring-your-own path a person uses, which is part of what this run tests. Each manifest's
`secretShape.clientSetup.steps` is the click path; the essentials:

- **Google Cloud project** (one serves every Google type): enable the Gmail, Google
  Calendar, Google Drive, and YouTube Data v3 APIs. OAuth consent screen External, add
  the test account as a test user, then set publishing status to **In production** —
  Testing mode expires refresh tokens after 7 days, which would make the live run fail
  weekly for a reason that is not a bug. Create an OAuth client of type **Desktop app**.
  Create a separate **API key** restricted to the YouTube Data API v3 for
  `youtube-videos`. `https://mail.google.com/` and `drive.readonly` are restricted
  scopes: fine for an unverified app used by its owner.
- **Microsoft Entra app registration** (one serves every Microsoft type): supported
  account types "any organizational directory and personal Microsoft accounts"; add the
  Mobile and desktop platform with the loopback redirect; public client, no secret.
  Delegated permissions: `offline_access`, `Mail.ReadWrite`, `Mail.Send`,
  `Calendars.Read`, `Files.Read`, `Sites.Read.All`. Grant admin consent for
  `Sites.Read.All` in the Business Basic tenant.
- **X**: OAuth 2.0 Native app with PKCE, callback `http://127.0.0.1:6241/callback`.
- **Instagram**: Meta app with Instagram Login, callback `http://127.0.0.1:6242/callback`,
  the test account added as an Instagram tester.
- **LinkedIn**: callback `http://127.0.0.1:6243/callback`.

Register the client IDs in the app (the setup panel under Tools → Connections) or set the
`GEZEL_*_CLIENT_ID` / `_SECRET` env vars the manifests name.

## Seeding the accounts

The fakes' seed data (top of [world.ts](../packages/service/src/connectors/testing/world.ts))
is the shape to reproduce, because each item exercises a code path:

- **Mail**: a thread with replies on different days; an HTML-only newsletter; a message
  with an attachment; a non-UTF-8 message; a message with a prompt-injection body (it
  must land as a quarantined stub); a message later moved to another folder; enough
  older mail (a few hundred) to make the first sync page.
- **Calendar**: a recurring weekly meeting; a meeting rescheduled into the next month
  (moves directories); an all-day event; a cancelled meeting; an event on a second
  calendar; an event with a Meet/Teams link and attendees.
- **Files**: a folder tree three deep with a Google Doc, Sheet, and Slides deck, a
  Markdown file, a PDF, a file over 25 MB; then rename one file, move one between
  folders, and trash one.
- **Feeds**: one RSS 2.0 feed, one Atom feed, a YouTube channel feed URL.

## Running the live acceptance check

1. Start Gezel against a test home (`pnpm app` uses `~/.gezel-dev`).
2. In one project, link every account from Tools → Connections. Linking is part of the
   test: each OAuth flow, the bring-your-own setup panel, and the first sync run the way
   a person sees them.
3. Run the check against that daemon:

   ```powershell
   $env:GEZEL_CONNECTOR_LIVE = '1'
   $env:GEZEL_LIVE_HOME = "$HOME\.gezel-dev"
   $env:GEZEL_LIVE_PROJECT = '<project id>'
   $env:GEZEL_LIVE_REPORT = "$HOME\connector-live-report.json"
   Set-Location packages\service
   & ..\..\node_modules\.bin\vitest.CMD run src/connectors/testing/live-acceptance.test.ts
   ```

   Per binding it syncs until the first backfill settles, asserts the corpus invariants
   and the family's expected frontmatter keys, checks `_meta.json`, and confirms a second
   sync is quiet. `GEZEL_LIVE_ONLY` narrows the run to some bindings or types.
4. Exercise write-back by hand once per family: ask a gezel to "draft a reply to the
   latest email and save it to my drafts" (`save_email_draft`), check the draft appears
   in Gmail/Outlook/the IMAP Drafts folder, and that nothing was sent.
5. Mutate the seed (reschedule, move, trash, edit) and re-run: the tombstone and
   moved-record paths only prove themselves against real change feeds.

## Handing a connection to CI

The nightly checks reuse connections you made by hand, so each provider's sign-in happens
once, in the app. Export one into a GitHub environment secret (create the `connector-live`
environment first, limited to the `main` branch, with no required reviewers so scheduled
runs are not held):

```bash
cd packages/service
pnpm --silent run connectors:export-credential -- --home ~/.gezel-dev --project <project> \
  [--binding <connection id>] | gh secret set GEZEL_LIVE_GMAIL --env connector-live
```

The bundle is one line of JSON: the connection's type, version, settings and saved
credential (for OAuth, the refresh token and the client it was issued to). It is written
only to a pipe or, with `--out`, to a file only you can read; it never reaches a terminal.
The export reads the home's secret store without changing it or refreshing the token.
Export only test accounts, and read the line it prints: it names the account the sign-in
reached. A browser already signed in to your own account used to connect that one in place
of the test account; Gezel now refuses that at sign-in, but a connection made before the
check records no account, so reconnect it before exporting. Google keeps about 100
refresh tokens per account per app and drops the oldest without warning, and revokes them
all when the password changes, so give CI a connection you do not reconnect while working
locally.

## The nightly check against real accounts

[connector-accounts.yml](../.github/workflows/connector-accounts.yml) runs every night at
09:23 UTC once the repository variable `GEZEL_ENABLE_CONNECTOR_ACCOUNTS=1` is set, and
whenever it is dispatched by hand. Its job uses the `connector-live` environment, which
holds:

| Secret | What it is |
|---|---|
| `GEZEL_LIVE_GMAIL` | The Gmail test connection, exported as above |
| `GEZEL_LIVE_OUTLOOK` | The Outlook.com test connection, exported as above |
| `GEZEL_SECRETS_WRITER` | A token that may rewrite this environment's secrets (below) |

[live-accounts.integration.test.ts](../packages/service/src/connectors/testing/live-accounts.integration.test.ts)
starts a daemon in a fresh home, binds each exported connection over the HTTP API, and
runs the same checks as the live acceptance run
([acceptance.ts](../packages/service/src/connectors/testing/acceptance.ts)): the backfill
settles with no error, the corpus keeps its invariants, records carry their family's
frontmatter, and a second sync is quiet. An account that synced nothing fails, so keep a
few messages in each test mailbox. A secret that is not set is skipped with a notice. A
sign-in the provider no longer accepts is a warning naming the secret to export again,
not a failure, since only a person can sign in.

**Renewed sign-ins.** Microsoft issues a new refresh token every time one is used, and
each lasts about 90 days. When a run's refresh changed the token, the job saves the
renewed connection back into its secret, so the Outlook.com secret stays alive as long as
the job runs. Google's refresh token does not change and is never rewritten. Saving needs
`GEZEL_SECRETS_WRITER`; without it the job warns and keeps the old secret, which then has
to be exported again within 90 days of its export.

To create it: a fine-grained personal access token, resource owner **bendyline**,
repository access **Only select repositories** → `bendyline/gezel`, repository
permission **Environments: Read and write** and nothing else. Give it an expiry and a
reminder, and store it in the `connector-live` environment (never as a repository
secret, so only this job sees it). An organization that requires approval for
fine-grained tokens has to approve it first.

The logs are public, so the job prints only each secret's name, type, status and record
count. The renewed tokens are masked before anything else runs, and failure details that
name record files (whose names carry subjects and senders) are cut to their first line.
To see them, run the check locally with the same bundles:

```bash
cd packages/service
GEZEL_LIVE_GMAIL="$(pnpm --silent run connectors:export-credential -- --home ~/.gezel-dev \
  --project <project> --binding <gmail connection id>)" \
GEZEL_CONNECTOR_LIVE_ACCOUNTS=1 GEZEL_LIVE_ACCOUNTS=GEZEL_LIVE_GMAIL \
  ../../node_modules/.bin/vitest run src/connectors/testing/live-accounts.integration.test.ts
```

A local run refreshes the token like a nightly one. Microsoft keeps the token it replaced
valid until its own expiry, so this does not break the secret.

## What only a live run can confirm

The workstreams that built the adapters recorded what they could not verify against the
real APIs. Each is a specific thing to look for in the live report or the corpus:

- **Gmail**: whether `history.list` with `labelId` reports UNREAD label changes for
  messages in that label (read state in the corpus).
- **Graph mail**: that `$select=webLink` is honored in a message delta (records carry a
  `url`); that a page size of 100 is honored; whether Exchange keeps a `Bcc` header in a
  MIME draft and a MIME `sendMail`.
- **Google Calendar**: that deleting a whole recurring series under `singleEvents=true`
  reports every instance as cancelled; whether sync tokens stay bound to the original
  `timeMin`/`timeMax` window (the adapter clips either way).
- **Microsoft calendar**: that `/me/calendars/{id}/calendarView/delta` works on v1.0
  for a non-default calendar (the v1.0 reference shows only `/me/calendarView/delta`);
  how all-day events come back; that a ~455-day calendarView range is accepted; the
  exact 410 body.
- **Google Drive**: how a permanently deleted folder's children appear in `changes.list`;
  that an unrecognized page token answers 400; that `alt=media` serves bytes directly.
- **OneDrive/SharePoint**: that `$select` survives into later delta links; whether
  consumer OneDrive reports each child of a deleted folder or only the folder.
- **YouTube**: that the Data API accepts the key in the `X-Goog-Api-Key` header, as
  Google's API-key docs recommend; that an unmatched `forHandle` returns 200 with no
  items; the exact `API_KEY_INVALID` / `accessNotConfigured` bodies.
- **X**: the 402 "credits depleted" body; `tweet.fields` versus the newer `post.fields`.
- **Instagram**: throttle code 80002.
- **LinkedIn**: publishing with `LinkedIn-Version: 202610` (the previous pin, 202508,
  was retired and broke every publish).

When a live run disagrees with a fake, fix the fake first so the disagreement becomes a
failing CI test, then fix the adapter.

## Keeping it honest over time

- **Nightly live run.** Store the test accounts' refresh tokens as CI secrets and run the
  live check on a schedule against a daemon seeded from them. Provider APIs drift (the
  LinkedIn version retirement above was invisible until this pass); a nightly run turns
  drift into a red build instead of a user's `lastError`.
- **Record and scrub fixtures.** When a live run finds a new payload shape, capture the
  raw response, scrub personal data, and add it to the adapter's golden test so the fake
  learns it permanently.
- **The simulator for everything else.** E2E specs and eval scenarios should bind with
  `GEZEL_CONNECTOR_SIMULATOR=1` and placeholder credentials rather than real accounts: it
  is deterministic, free, and exercises the same managers and writer.

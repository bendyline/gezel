# Connectors

A **connector** binds a project to an external source of the user's own data — a
mailbox, a calendar, a Drive folder, a git repo, a Slack export — and mirrors that source
into a normalized, inspectable on-disk **corpus** in the project's artifacts tree.
The user configures and authorizes the connector; the connector does the auth, the fetch,
and the normalization; the AI only ever sees the resulting files. Reading is bulk, offline,
and low-stakes. Writing back (send an email, create a calendar event) is a separate,
narrow, deny-by-default, consent-gated action surface — the kind of thing that accumulates
on the night shift and gets committed in a morning review.

**Architectural thesis: a connector is the mail pipeline's shape, generalized — not a new
subsystem.** Everything a connector needs already exists and is proven in production by
[packages/service/src/mail/](../packages/service/src/mail/): a provider-agnostic adapter
contract, cursor-resumed incremental sync, normalized files carrying trust frontmatter, an
injection scanner that quarantines outside the artifact corpus, credentials in the SecretStore,
and a deny-by-default outbox with night-shift deferral. [git/manager.ts](../packages/service/src/git/manager.ts)
is a second instance of the same pattern built independently. Codifying **one** contract
lets the next source (calendar, Drive, Slack, RSS, a watched filesystem folder) reuse the
sync engine, the safety rails, the secret store, artifact access, and the consent model instead
of re-deriving each one. No new code-execution surface is added.

And most connector types are **configuration over a generic driver — an MCP server or a
script — not bespoke code.** Gezel supplies the connect UX, the sync host, credential
management, normalization, and the fault-tolerance envelope; the manifest names what to call.
Native adapters like mail are the exception, reserved for cornerstone corpora that resist
declarative expression. See [Drivers](#drivers-most-connector-types-are-configuration-not-code).

> This document is the architectural intent. For the normative rules an adapter, a driver, or
> a gilde manifest must satisfy — above all **where a connector puts the data it retrieves** —
> read [connector-standards.md](./connector-standards.md), whose conformance table records
> the per-rule implementation state (all met since the August 2026 overhaul, with the
> residual gaps named there).
>
> Connectors have **two** output shapes. This document and connector-standards.md describe the
> **document** shape — one markdown file per record, read as files. High-volume tabular sources
> (Azure Monitor, CDN logs, exports) use the **observation** shape instead: rows mirrored as
> partitioned Parquet and read back with SQL, so a gezel never handles a row. Its contract is
> [observation-corpora.md](./observation-corpora.md); the decision is
> [ADR 0009](./decisions/0009-observation-corpora.md).

## Vocabulary

The word "connector" is overloaded; pin it down:

- A **connector** (this feature) is gezel's **download-and-normalize** primitive. Its
  defining property is **isolation**: credentials and the network fetch live on one side of
  a boundary, the AI and the normalized corpus on the other.
- This is deliberately **not** the same thing as an **MCP server** — which claude.ai's UI
  also calls a "connector" (see the Gmail / Google Calendar / Drive entries in the MCP
  connector list). Those give the model **live, per-call tool access** to a remote API.
  Gezel connectors give it a **static local corpus**. Both are valid; they are different
  postures (see [Relationship to MCP servers](#relationship-to-mcp-servers)). In gezel prose
  and code, "connector" means the download-and-normalize primitive, never an MCP server.
- Not to be confused with the supervisor's daemon **connection** (`gezel:current-connection`),
  which is unrelated.

Terms used below: a **connector type** is the reusable, versioned adapter (`mail-gmail`,
`calendar-google`, …); a **binding** (or **account**) is one configured instance of a type
on a project; the **corpus** is the normalized output; an **action** is a declared writeable
capability of a type.

## The proven pattern (mail is the reference implementation)

Mail already did, end to end, exactly what a connector must do — and the generalization is
now complete: the "mail today" column below is **historical** (the standalone mail stack it
describes was retired once mail became ordinary `mail-*` connector bindings), kept because
it documents where each concern in the connector core came from. Each row generalized:

| Concern | Mail today | Generalized connector |
|---|---|---|
| Adapter contract | `MailProvider` in [mail/types.ts](../packages/service/src/mail/types.ts) — `ensureAuth` / `listChangesSince(cursor)` / `fetchMessage` / `send` / `close` | `ConnectorAdapter` (below) |
| Type registry | `createMailProvider` in [mail/registry.ts](../packages/service/src/mail/registry.ts) dispatches imap/gmail/graph | Catalog-seeded type registry |
| Config binding | `ProjectMailAccount` on `project.json` ([schemas/project.ts](../packages/core/src/schemas/project.ts)) — binding + cursor, **credential never here** | `ProjectConnectorBinding` |
| Incremental cursor | opaque per-provider (`imap` UID / `gmailHistoryId` / `graphDeltaLink`) | opaque `cursor` blob, persisted on the binding |
| Sync engine | `MailSyncManager` (retired) — idle-gated, posture-gated, one project/tick, modeled on `IndexEnrichmentManager` | `ConnectorSyncManager` (one engine, all types) |
| Normalized output | immutable per-message markdown with trust frontmatter, in [mail/storage.ts](../packages/service/src/mail/storage.ts) | per-record normalized files, same writer discipline |
| Safety | `contentScanner.scan` → quarantine to `.gezel/quarantine/` (unindexed), path-safety via `resolveInside` | identical, in the shared writer |
| Secrets | SecretStore keyed `{toolset: mail-<provider>, field: accountId}`, OAuth re-persist on refresh | SecretStore keyed by connector type + binding |
| Write-back | `_drafts/` → `_outbox/` → `_sent/` with a deny-by-default allowlist (mail's outbox, since folded into the consent registry) | connector **outbox** contract |
| AI read path | **none** — the AI reads synced markdown as ordinary files | unchanged: read = files |
| AI write path | `draft_email` / `queue_email` / `send_email` MCP tools → `/api/projects/:id/mail/*` ([mcp/server.ts](../packages/mcp/src/session-server.ts)) | type-declared actions, same 3-step stage/gate |
| Posture gate | autonomous sync rides `resolveSecurityPolicy(cfg).allowMail` | `allowExternalServices` per source |

The point of the table: **codifying connectors is mostly a refactor of a shape we've already
shipped and hardened**, not new invention. The risk is concentrated in the two genuinely hard
parts every type re-encounters — auth/token lifecycle and normalization schema — which the
contract below is designed to isolate.

## The adapter contract

The generalization of `MailProvider`. An adapter speaks only normalized types, never a
provider SDK above this line. It is single-use per sync pass (connect on first call, `close`
when done), exactly like the mail adapters.

```ts
interface ConnectorAdapter<Record, Cursor> {
  readonly typeId: string;                          // 'mail-gmail', 'calendar-google', …
  ensureAuth(): Promise<void>;                      // establish/refresh; throw on hard auth failure
  listScopes(): Promise<string[]>;                  // partitions (folders, calendars); [''] for one
  listChangesSince(scope: string, cursor: Cursor | undefined, opts?: { limit?: number }): Promise<{
    records: RecordRef[];                           // lightweight handles (cf. MailEnvelope)
    cursor: Cursor;                                 // advanced cursor to persist (per scope)
    partial?: boolean;                              // more remain; cursor covers this batch exactly
    enumeratedAll?: boolean;                        // this batch IS the full scope (mirror prune gate)
    rateLimited?: boolean;                          // back off; engine stops the pass
  }>;
  fetchRecord(scope: string, ref: RecordRef): Promise<Record>;  // fetch + NORMALIZE (raw → canonical)
  runAction?(action: string, input: unknown): Promise<unknown>; // write-back, commit-time only
  close(): Promise<void>;
}
```

`Record` is the type's canonical shape (a `MailMessage` for mail, an event for calendar).
Normalization — the raw-to-canonical mapping — lives **inside** `fetchRecord` and is never
exposed to the AI. This is the schema-design work that recurs per type; keeping it behind the
adapter boundary is the reason the sync engine and writer never learn a provider's
quirks.

## Drivers: most connector types are configuration, not code

The contract has three implementations, and only one is bespoke code per source. A connector
type declares a **driver**; the first two are generic adapters that *interpret the type
manifest*, so a new source is a JSON file, not a compile. The registry dispatches on `driver`
— the generalization of `createMailProvider`.

- **`mcp` — drive an MCP server as an ingest source.** Gezel already speaks MCP for agent
  tool-calls: [mcp-bridge.ts](../packages/service/src/providers/mcp-bridge.ts)'s `McpBridgePool`
  dispatches stdio / HTTP / SSE via `isHttpSpec()`. The `mcp` driver reuses that bridge in a
  **non-agent** context — the sync host, not the model, connects the server and calls declared
  tools deterministically on a schedule. The manifest names the list/search tool (and how the
  cursor maps to its args), the fetch tool, and the write tool for actions. This repurposes MCP
  slightly — it was built for live agents — but the payoff is the standardized, fast-growing
  MCP ecosystem (Linear, Notion, Sentry, databases, …) as ingest sources for near-zero
  per-source code.
- **`script` — drive a CLI or SDK script.** The manifest points at a sandboxed SDK script
  ([scripts/runner.ts](../packages/service/src/scripts/runner.ts) / [sandbox/runner.ts](../packages/service/src/sandbox/runner.ts))
  or a CLI invocation. Gezel injects the credential from the SecretStore as env/args, runs the
  fetch on the schedule, and applies the same normalization + safety pipeline. This is the
  project-type "script-tool" primitive pointed at ingest instead of the model.
- **`spectral` — host a Prismatic component.** Run one of Prismatic's published, Apache-2.0
  [components](#seeding-from-an-external-library-prismatic-components) on our pinned
  `@prismatic-io/spectral` SDK (MIT), in a sandboxed child. The manifest pins the npm package by
  version and hash; it is downloaded when a connection is made. A polling trigger's position
  becomes the cursor, or an action is listed whole every pass, and **our** normalize runs over
  the raw output. A specialization of `script` (external code, our schedule), broken out because
  the library is big enough to be a strategy of its own — see the section below.
- **`native` — bespoke code.** The escape hatch, for **cornerstone corpora** the user lives in
  that resist declarative expression. Email is the exemplar (MIME, threading, quote-stripping,
  HTML→markdown, high-fidelity IMAP/Gmail/Graph cursors — none of which an MCP tool hands you
  clean); Google Calendar is the second. GitHub Releases is native because its uploaded assets
  can be multi-gigabyte binaries that must stream through a digest-verifying, file-backed
  attachment path rather than a JSON/prose driver. Decision rule: **own the sources users live
  in; rent the long tail** through `mcp` / `spectral` / `script`.

  > **The Git substrate is NOT a connector.** Git's value is its *structure* — the commit DAG, diffs,
  > branches, and an AI-*editable* working copy — which is the inverse of the connector shape
  > (mirror an external source into a read-first normalized corpus). Git stays a **core concept**
  > of gezel (native in `git/manager.ts` + `ProjectGitHubView`); the connector framework never
  > touches the git substrate. GitHub's *non-git content* (issues, PR discussions) is a different
  > thing — that content is legitimately connector-eligible data (the `github-issues-cli` `script`
  > exemplar), but the git substrate itself is not. GitHub wikis are connector-eligible page
  > content too: the native wiki adapter uses the separate `.wiki.git` repository only as a
  > read-only transport and exposes normalized pages, never its history or an editable working copy.
  > GitHub releases are connector-eligible as well: the release record is read-first metadata and
  > its uploaded assets are immutable-ish inbound files, not an editable working tree. The native
  > releases adapter mirrors both and can reuse the user's existing GitHub sign-in to see drafts.

All four implement one `ConnectorAdapter`. A fifth driver, `device`, is not a pass at all:
local hardware such as a webcam runs continuously under its own host, never enters the sync
loop, and writes only event records into its corpus — see
[device-connectors.md](./device-connectors.md). What gezel provides across all of them is the
part users never want to rebuild per source: the connect UX, credential management, the sync
host, normalization, and the **fault-tolerance envelope** — retry/backoff (mail's `rateLimited`
handling), per-binding `lastError` surfacing, timeouts, quarantine of malformed/hostile
output, and health/circuit-breaking. Writing that reliability once is the strongest argument
for the generic-driver approach.

### Normalization is a spectrum, not free

The manifest makes **connect, fetch, and schedule** genuinely declarative — exactly the
auth-lifecycle pain the contract exists to isolate. It does **not** make normalization free.
MCP tools and CLIs return arbitrary JSON or prose; turning that into canonical, frontmattered,
uniform inspectable records is per-source work. So a type's `normalize` step is one of:

- a **field mapping** (declarative: source fields → frontmatter + body) — enough for tidy,
  structured tool output;
- a **transform script** (a sandboxed SDK script: raw output → canonical records) — for messy
  or prose-heavy sources;
- **native** normalization, for the cornerstone types.

"A connector type is just a JSON file" holds for the connect/sync half and is optimistic for
the normalize half — budget a small transform script for most real `mcp` / `script` sources.

### Two postures of one server — the isolation rule

The same MCP server can be used two ways, and a connector install must be explicit about which:

- **Model-exposed** (the claude.ai posture): the server's tools sit on the model's session
  surface; the model calls them live.
- **Ingest-bound** (the connector posture): the server is bound to the **sync host only** and
  never appears on the model's tool surface. The model sees the resulting corpus, not the tool.

Load-bearing rule: **an `mcp` / `script` connector's write action is invoked at commit time by
the outbox, never exposed to the model directly.** If the live write tool were on the model's
surface, the draft→queue→commit gate and the deny-by-default allowlist would be moot — a
prompt-injected turn could just call it. Ingest-bound is what preserves the isolation the whole
feature rests on.

### Seeding from an external library (Prismatic components)

Prismatic publishes every one of its ~175 SaaS components to npm as
`@prismatic-io/components-<key>` (**Apache-2.0**, no dependencies, peer `@prismatic-io/spectral`
**MIT**), each exporting a *callable component*: its actions, triggers, connections and data
sources, runnable inside the SDK's context. 110 of them have polling triggers whose position is a
plain object the host keeps. Gezel runs them as published rather than vendoring source slices
([ADR 0033](decisions/0033-spectral-published-components.md)):

- **The manifest pins the component** (`source.package`): name, exact version, tarball and entry
  SHA-256, the SDK range it was published for, license, publish date. Only the bundled catalog may
  ask for one, because it asks Gezel to download and run code.
- **Downloaded when a connection is made** into `~/.gezel/connector-components/`, by the component
  store ([spectral/component-store.ts](../packages/service/src/connectors/spectral/component-store.ts)).
  The tarball and entry must match their pins, the package must have no dependencies (so nothing
  is installed and no install script runs), and the runner's pinned SDK must satisfy its range.
  Store builds refuse (they may not download code), as does a security level that keeps
  connectors off the network; the connect form says which. An install no connection uses is
  removed a day after its last use.
- **Run by runner v2** ([run.ts](../packages/connectors-spectral/src/run.ts)) in the sandbox, with
  the network on and the corpus out of reach. A resolve hook serves the component's SDK imports
  from the runner's own pinned copy and refuses any other package and the built-ins that open
  sockets or processes; the entry's hash is checked again before it loads. An HTTP guard keeps
  requests to the origins the manifest declares (on the SDK's axios, on `node:http(s)` per
  redirect hop, and on `fetch`) and names a failure (throttled with its `Retry-After`, auth,
  forbidden, …). The credential arrives over stdin and is scrubbed from everything that leaves.
  This guard is defense in depth: the OS grants the child the network as a whole.
- **Two modes.** `trigger` drains a polling trigger: its polling state is the cursor, and a drain
  larger than one run continues from where the run stopped. `action` lists an action to the end
  every pass, a full listing, so a mirror removes what the source no longer returns. Either way
  the records are staged in the binding's private folder and handed to the engine a page at a
  time; the cursor moves to the run's new position only after the last page is taken.
- **Authoring** goes through `pnpm --filter @bendyline/gezel-service run connectors:draft-spectral
  -- <key> <version> --action|--trigger <k>`: it refuses a version under 7 days old, checks the
  registry's integrity, installs through the store, reads the component's shape in the sandbox
  with the network denied, and drafts the manifest (pin, connection, settings form, candidate
  origins). A person prunes the origins and writes the normalize mapping.
- **Contracts** run each type's recorded exchanges through the real component with the network
  denied ([catalog-contract.spectral.integration.test.ts](../packages/service/src/connectors/catalog-contract.spectral.integration.test.ts)).

Honest caveats: most components are unit-tested only against mocks, and Airtable not at all;
their evidence is production use on Prismatic's platform. Prismatic accepts no outside PRs and
makes no statement supporting off-platform use. OAuth token refresh for Spectral connections is
not built yet.

The vendored Airtable slice (`packages/connectors-spectral/vendor/`, `run-action.ts`) serves the
`airtable-records` 1.0.x bindings until the 2.0.0 type, built on the published component, ships
in gilde; then it goes.

Preference rule for the long tail: **`mcp` first when a decent server exists** (cleaner
boundary, the server owns its own auth), **`spectral` / Prismatic when it doesn't.** Components
are curated one type at a time, each with a contract, never folded in wholesale.

## On-disk layout and normalization

Generalizes [mail/storage.ts](../packages/service/src/mail/storage.ts) into a shared
connector writer. Records land under the project's managed artifacts tree, not in the
workspace or the user's repository:

```
<artifacts>/data/<corpusName>/<scope>/…normalized records…
```

The naming, the scope level, the `_`-prefixed mutable surface, and the record-file shape are
specified in [connector-standards.md §1](./connector-standards.md#1-the-data-placement-contract).

Non-negotiable writer discipline, inherited verbatim from mail:

- **Trust frontmatter on every record.** `trust: untrusted-external`, `direction: inbound`,
  `account`/binding id, source ids, and the `scan_action` verdict. Downstream prompt
  assembly and the safety layer key off `trust`.
- **Injection scan + quarantine.** Every record body runs through `contentScanner.scan`
  ([safety/index.ts](../packages/service/src/safety/)); a quarantine verdict diverts the raw
  bytes to the workspace's `.gezel/quarantine/` (outside artifacts) and writes only a stub. External
  data is hostile-by-default; the corpus is where injection lands.
- **Path safety.** Every path component derived from source data is slugged and funneled
  through `resolveInside` / `safeJoin` — a hostile subject, filename, or record id cannot
  escape the artifacts root.
- **Idempotent, refresh-in-place.** Records are content-hashed: re-sync is a no-op on
  unchanged records, replaces a changed record's file in place (stable ordinal), and — for
  mirror-completeness sources, after a clean full enumeration — prunes records the source no
  longer returns. Only connector code mutates the corpus. Mutable state (read/seen flags,
  content hashes) goes in an unindexed sidecar.

**Corpus writability — decided and enforced.** A connector corpus is *inbound
source-of-truth*; the AI reasons over it and writes its analysis elsewhere in `artifacts/`, never
mutating the corpus. The corpus is **read-only to the AI**, with `_`-prefixed entries
(`_drafts/`, `_outbox/`, `_flags.json`) as the only writable surfaces — see
[connector-standards.md §1.5–1.7](./connector-standards.md#15-the-_-rule-underscore-means-mutable).
Enforced for gezel-initiated artifact writes at the daemon artifact boundary (with the MCP
tool rejecting the same paths early), because a deleted record is never re-fetched — the
cursor has already advanced past it. Script-dispatch artifact mutations remain the
documented residual gap.

**Corpus records are searchable.** A per-project artifacts index
([index-store/artifacts-indexer.ts](../packages/service/src/index-store/artifacts-indexer.ts))
walks `artifacts/data/**` after each sync that wrote or pruned records — `.md` records only,
skipping the `_`-prefixed mutable surface and `attachments/` — and feeds a docs-FTS collection
in the account-private sidecar (`<home>/projects/<id>/index/artifacts.db`, never inside the
artifacts tree). The unified titlebar search surfaces those hits alongside workspace content
with `source: 'artifacts'`; the workspace content index still never walks the corpus.

## The isolation boundary — what it buys, and its one caveat

Precisely what is isolated: the **credentials and the network fetch**. The connector process
holds the OAuth token and talks to Gmail; the AI holds files. Enforced three ways, all of
which mail already does:

1. The adapter runs inside a service-owned manager, never in the MCP bridge.
2. Credentials live in the SecretStore and are **never** injected into the MCP subprocess
   env (which gets only `GEZEL_BASE_URL` / `GEZEL_TOKEN` / ids).
3. The AI's view of the source is the normalized corpus, read as ordinary files. There is no
   "the AI calls the connector to fetch" path — that would dissolve the boundary.

The honest caveat: the AI still has `run_nodejs_script` / `run_playwright_script` /
`npm_install`, which can reach the network. So the guarantee is **"the AI is never handed the
credentials or the fetch code,"** not a physical airgap. Elevating to the stronger claim is a
sandbox-network-policy conversation and belongs in [sandbox/runner.ts](../packages/service/src/sandbox/runner.ts),
not the connector layer.

## Sync engine

One `ConnectorSyncManager` ([connectors/sync-manager.ts](../packages/service/src/connectors/sync-manager.ts),
generalized from mail's original loop) serves every type. Its discipline is the reason autonomous sync is safe to leave running:

- **Idle-gated.** Never fights a live chat turn; respects OS idle and the night-shift flag.
- **Posture-gated.** Read-only types (no write-back actions declared: websites, feeds,
  wikis) sync in the background whenever `allowConnectorData` is on, so at Lockdown too;
  types that can send or post keep `allowExternalServices`. Super-lockdown stops the loop.
  `ConnectorManager.backgroundBindings` decides per binding, and the loop lists only
  eligible bindings so a held-back one never makes its project look due. A manual,
  user-initiated sync is a separate route, refused at the sink when `allowConnectorData`
  is off.
- **One unit per tick, staleness-ordered.** Bounded work; the least-recently-synced due
  binding goes first.
- **Two things run while the person is at the keyboard.** A connection whose last pass
  could not reach its service (`waiting`), and one a lookout that is on follows
  (`watched`: today a `github-pulls` connection with a pull request lookout). Neither
  runs during a chat turn. A watched connection has to make an unchanged pass cheap:
  `github-pulls` lists with the last ETag (an unchanged list is a 304 that costs nothing
  against the rate limit) and asks nothing more about a pull request whose `updatedAt`
  matches its cursor.
- **Cursor-resumed.** Resume from the persisted cursor; never re-walk the whole source.

## Secrets and auth

Reuse the SecretStore keying mail established: a credential blob per binding, keyed by
connector type + binding id, with an OAuth-refresh callback that re-persists the rotated
token (`persistOAuth` in [mail/registry.ts](../packages/service/src/mail/registry.ts)). Auth
configuration is a **human-in-the-loop step** — the Meester or a settings flow, never a tool
call — and its UX (OAuth consent screens, IMAP passwords, revocation, error surfacing via the
binding's `lastError`) is the genuinely expensive 80% of every new type. The contract keeps
that cost inside the adapter; it does not remove it.

### Sign-in apps: Gezel's own, or the person's

Google and Microsoft types that only read connect through **Gezel's own sign-in apps**, both
named "Gezel (read-only)" and recorded in [assets/app-registrations/](../assets/app-registrations/).
Every other provider (X, Meta, LinkedIn, whose API quotas bill the app owner), any type that
asks for more than reading, and anyone who prefers it, uses a developer app of the person's
own. Resolution ladder (`resolveOAuthClient` in
[connectors/oauth.ts](../packages/service/src/connectors/oauth.ts)), first match wins:

1. **Env override**: the env vars named by the type's `secretShape.clientIdEnv` /
   `clientSecretEnv` (operator/dev path).
2. **Settings-registered app**: the client ID lives in `config.oauthClients[<clientIdEnv>]`
   (config.json; client IDs are public identifiers) and the client secret in the
   SecretStore under the `oauth-client` toolset namespace, keyed by the same name. Managed
   through `/api/oauth-clients` (listings never reflect the secret back, only `hasSecret`)
   and registered in-product by the bind flow's setup panel under the project's Tools → Connections.
3. **Gezel's own app**
   ([connectors/builtin-oauth-clients.ts](../packages/service/src/connectors/builtin-oauth-clients.ts)),
   only for a bundled type and only when it may ask for **every** scope the type declares.
   Each app's scope list lives in that file, never in the catalog, so a gilde entry cannot
   widen what a verified app requests: asking Google's verified app for an unverified scope
   would put it behind the "unverified app" warning for everyone. When the app exists but is
   too narrow (Microsoft mail asks to send), the not-configured error says so.

The two apps reach the code differently. Microsoft's is a public client with no secret, so
its ID is in the source. Google's token endpoint refuses a desktop client without its secret,
and Google forbids committing client credentials to a public repository. So
`packages/service/tsup.config.ts` writes `dist/builtin-oauth-clients.json` only from
`GEZEL_BUILD_GOOGLE_OAUTH_CLIENT_ID` / `_SECRET`, which only the desktop release workflows set
(from the `GEZEL_GOOGLE_OAUTH_CLIENT_ID` / `_SECRET` repository secrets). A build without them
removes the file, `scripts/publish-npm-release.mjs` refuses to publish a package that has it, and
an npm or source build connects Google through the person's own app. The secret is still
extractable from a desktop build, as it is from every desktop app that signs in to Google
(Google's own `gcloud` names its copy `CLOUDSDK_CLIENT_NOTSOSECRET`). What protects people is
PKCE, a redirect that can only reach 127.0.0.1, and read-only scopes; the cost of a leak is
someone spending the project's quota.

The bind form asks `GET /api/projects/:id/connectors/oauth-app?type=` whether Gezel's app can
connect a type, and says which app Connect will use. A saved app shows with Edit and, when
Gezel's app could serve the type, "Use Gezel's app", which forgets the saved one.

`GET /api/oauth-clients` lists both, marking each `source: 'settings' | 'environment'`; an
environment client replaces a saved one with the same key, as it does at connect time. The
setup panel then names the variable rather than offering a form whose entry would be ignored.
It finds environment clients by the `GEZEL_<PROVIDER>_CLIENT_ID` / `_CLIENT_SECRET` pair every
catalog manifest uses (`listEnvOAuthClients`).

The bind flow can cancel a sign-in while it waits on the browser (`mail:oauth-cancel` in the
desktop shell). A provider that refuses before its consent screen, such as a Google app in
Testing that does not list the account, shows an error page and never redirects back.

Keying by the manifest's `clientIdEnv` *name* means one registered provider app serves every
type that names the same pair — `mail-gmail` and `calendar-google` share one Google app.

Manifests describe that panel through an optional `secretShape.clientSetup` block:
`providerLabel`, `docsUrl` (the provider's developer console), `appTypeNote` (what kind of
app to create), `secretRequired` (leave false for PKCE public clients — the secret input
reads as optional), and — only for providers that match redirect URIs **exactly** (X, Meta)
— a `redirectPort`. With a `redirectPort` declared, the desktop shell pins its loopback
listener to that fixed port and the panel shows the literal
`http://127.0.0.1:<port>/callback` to register, with `redirectNote` carrying provider
quirks. Without one, the listener keeps its ephemeral port — RFC 8252 providers (Google,
Microsoft) accept any loopback port, so there is nothing exact to register.

### The account a sign-in reaches

Google and Microsoft hand over whichever account the browser is already signed in to. A
connection made for a test mailbox once copied the person's own mailbox that way: nothing
compared the account that signed in with the address typed into the form, and the first
sync started on its own. For these two providers (known by their sign-in host,
[connectors/oauth-account.ts](../packages/service/src/connectors/oauth-account.ts)) the link
flow now:

- **Names the account.** The connection's `address` setting (or a re-link's existing
  account) goes to the provider as `login_hint`. With nothing to name, the provider's
  account picker is forced (`prompt=select_account`; Google takes it beside the `consent`
  its types already ask for).
- **Checks who signed in.** The link also asks for `openid` and `email` (Microsoft:
  `profile` too), and `completeOAuth` reads the account from the ID token the token
  endpoint returns, checking its audience. A sign-in that reached another account is
  refused (`AccountMismatchError`) before anything is stored, and its link state is spent.
  Gmail addresses compare the way Gmail delivers them (dots, `+tags` and googlemail.com
  ignored); every other address compares exactly, so an alias needs the primary address.
- **Records it.** The binding keeps `account`, the Connections row shows "Signed in as …",
  and `connectors:export-credential` names it.

A provider that returns no ID token is logged and connected on the hint alone.

### Cloud models and a connection's data

A Google connection's data stays on models on this computer until the person
turns on **Let cloud AI read this** for it, when connecting or on its row
(`allowCloudModels` on `POST …/connectors/bind`, `…/oauth/start` and
`PATCH …/connectors/:bindingId`, read only from the person's own app). The status
payload carries `allowCloudModels` for types that ask, and only those. What that
covers, and what it does not, is in [kept-local-data.md](kept-local-data.md).

### Removing a connection

Remove deletes the binding, its saved sign-in and its private state. What it downloaded
stays unless the person ticks **Also delete what it downloaded**
(`DELETE …/connectors/:bindingId?deleteData=1`): for mail the originals are still at the
provider, but for a feed or a social account the copy may be the only one left. Deleting
takes the corpus folder (records, attachments, tables, pending actions) and the records it
held in quarantine. Quarantine is shared by every connection of a type, so when another
remains only the records this corpus lists in its `_flags.json` sidecars go
([connectors/remove-data.ts](../packages/service/src/connectors/remove-data.ts)). A folder
another connection saves into is refused before anything is removed. The artifacts index is
refreshed straight away: it otherwise forgets records only after a sync that writes
something. The dialog reads the size from `GET …/connectors/:bindingId/stored`. Both routes
are closed to session tokens.

### Offline is a state, not an error

A laptop on a plane, out of range, or with its cable pulled cannot reach any service, and
every connection fails at once with Node's bare "fetch failed". None of them is broken.
`unreachableFrom` ([connectors/unreachable.ts](../packages/service/src/connectors/unreachable.ts))
reads the cause chain for a request that never got an answer (DNS, refused, reset, timed
out; an HTTP status of any kind is the service speaking and stays an error) and says
whether this computer has a usable network at all, from its own interfaces
([system/network-presence.ts](../packages/service/src/system/network-presence.ts):
loopback, link-local and virtual adapters do not count). A pass whose only failures were
the network returns `unreachable`, and the manager:

- records `binding.unreachable` (`since`, `offline`, `host`) instead of `lastError`; the
  Connections section shows "Offline since 10:45 AM" in gray, and one line above the list
  while any connection is offline: everything already downloaded is here, and they catch
  up on their own;
- retries on a short ladder (1, 2, then every 5 minutes) instead of the failure ladder;
  an offline request fails at once and costs nothing;
- lets a waiting connection sync while the person is at the keyboard (never during a chat
  turn), since one that fell behind because of the network is what someone back online
  expects to see move;
- retries every waiting connection a few seconds after a usable network appears or the
  host wakes (`watchNetworkPresence` → `retryWaiting` → `tickSoon`).

The first pass that gets through clears the state. Records that failed mid-pass because
the network dropped never count toward giving up on them.

### What a connection holds

Each row under Tools → Connections says how many records its connection holds, in the
family's word ("1,204 emails", "38 events", "items" for a type not named in
[connector-items.ts](../packages/ui/src/components/connector-items.ts)), and **Open** shows
its folder in the Artifacts tab. A pass that changes a document corpus recounts its record
files ([record-count.ts](../packages/service/src/connectors/record-count.ts): files in the
writer's `RECORD_FILE_RE` grammar, outside `attachments/` and `_`-folders) and stores the
total as `records` in `_meta.json`; a quiet pass keeps the count it started from. While a
pass runs, the status adds the new records it has written so far to that starting count,
so the number climbs, and `syncing` stays set through the follow-up passes a manual sync
schedules; the tab re-reads the status every second while anything syncs. Observation
corpora report rows through `tables` instead.

## Write-back and the morning briefing

Generalized from mail's outbox (now [connectors/consent.ts](../packages/service/src/connectors/consent.ts) +
[connectors/actions.ts](../packages/service/src/connectors/actions.ts)). A type may declare
**actions** (mail declares "send"). Actions never execute inline:

1. The AI calls a **draft** action → a draft file is written to `_drafts/`. **The draft file
   is the human review surface.**
2. A **queue** step stages it to `_outbox/`.
3. A **commit** step transmits and records a receipt to `_sent/`.

Two hard gates, both already enforced for mail and both load-bearing against a prompt-injected
agent:

- **Deny-by-default allowlist.** Sending is permitted only to addresses/domains the user
  explicitly allowlisted on the project. No allowlist → nothing transmits. The generalized
  form: every action declares a consent scope, and the daemon — not the model — enforces it.
- **An unattended commit holds.** A commit transmits only when the person asked for it just
  now: they pressed Approve, or the gezel committing is running a turn the person started
  (`isUserDirectedTurn`). Anything else (a scheduled task by day, the night shift, a nudge,
  another gezel's request) stages to `_outbox/` and answers `held-for-approval`. This **is** the
  morning-briefing model: unattended work drafts and queues, the user reviews the outbox and
  commits. It used to key on the night shift alone, so a daytime scheduled task published at
  once; a lookout's own recipients and mailbox drafts are the only exceptions. The
  [HistoryManager](../packages/service/src/history/manager.ts) audit log and the keurmeester
  intervention layer are the substrate for that review view.

Ship connectors **read-only first.** Actions are phase 2. Read value (reports, cross-corpus
analysis) is real on its own and carries none of the send-a-thing-to-the-world risk.

### Publishing a finished task

The counterpart of launch prep ([task-prep.ts](../packages/service/src/connectors/task-prep.ts)):
prep pulls a corpus down before the first step, publish sends a result out after the last.
A craftbook declares it on a connector need, `publish: { action, file }`, usually with
`optional: true`. When the task completes, `runConnectorTaskPublish`
([task-publish.ts](../packages/service/src/connectors/task-publish.ts)) reads that artifact, which
the task's gates already judged, asks the type's registered publisher what to send, then drafts
and commits the action through the path above: the consent scope runs and the commit holds unless
the publisher reports a **standing approval** (`commit({ standingApproval })`), which waives only
the hold. A standing approval counts only where gezels may post at all (`allowModelGit`). No model
retypes the result or chooses where it goes, and every outcome, sent, held, skipped or failed, is a
note on the task; a held one also gets the approval card (in the daytime).

The first type is `github-review`
([natives/github-review.ts](../packages/service/src/connectors/natives/github-review.ts)), which
posts Pull Request Review's report (from 1.9.21) to the pull request in the task's `number`: one
comment marked so a later review replaces it (only one this account posted), never an approval.
Its findings also go on the lines they cite, as one review in comment mode (`postCommentReview`,
`event: 'COMMENT'` and nothing else), each with the report's suggested change as a GitHub
suggestion when it has one. The runtime reads them from the gated report
([core checks/pr-review-report.ts](../packages/core/src/checks/pr-review-report.ts): the findings
table and an optional `## Suggested changes` section) and places a finding only where every line it
covers is in the pull request's diff, because GitHub refuses the whole review over one line outside
it (`placeFindings`); the rest stay in the summary, which carries every finding anyway. Line comments
are anchored to the commit the review read, and only when the pull request has not moved since; a
finding this account already posted (matched by a hash of its file and wording) is not posted again.
When GitHub refuses the line comments, the summary stands and the task note says so.
It is a separate, write-only type because declaring an action on `github-pulls` would stop that
connection syncing at Lockdown. Two person-only settings (`personOnlyKeys`): `postWithoutApproval`
(off: every review waits for the person) and `postOnOutsidePullRequests` (off: a pull request from
a fork by someone without write access waits even when the first is on, because its author wrote
everything the review read). The consent check refuses a review carrying a secret-shaped string
or an address the egress tripwire names, whoever approves it. Its scope is runtime-only
(`registerRuntimeOnlyScope` in [consent.ts](../packages/service/src/connectors/consent.ts)): a gezel
can neither draft a `post` nor commit a held one, because `_actions/` is the corpus's writable
surface and an edited held draft committed in the person's turn would post the gezel's text. Reviews are posted as whatever
account the computer is signed in to GitHub as, so a computer set aside for reviews signs in as an
account made for it.

## Catalog modeling and relationship to project types

Connector **types** are a catalog kind, using the standard gilde item layout already used by
`gezel-templates/`, `craftbook-templates/`, and `project-types/`:

```
data/connector-types/{shard}/{id}/
├── manifest.json          identity: schemaVersion, id, name, description, tags, maintainer, kind: 'connector-type'
└── versions/{semver}/
    ├── manifest.json       driver + source + normalize + configSchema + actions (below)
    └── normalize.ts?       optional transform script (script/mcp drivers with messy output)
```

The version manifest is where "a connector type is a JSON file that configures (a) or (b)"
becomes concrete:

```jsonc
{
  "driver": "mcp",                       // 'mcp' | 'script' | 'native'
  "configSchema": { /* binding form: which folders / labels / repos / projects */ },
  "secretShape": { /* what credential the binding stores in the SecretStore */ },
  "source": {                            // driver-specific
    // mcp:    { server: { command|url, args, envFromSecret },
    //           list: { tool, cursorArg }, fetch: { tool }, actions: { send: { tool } } }
    // script: { fetch: "fetch.ts", envFromSecret: ["TOKEN"] }
    // native: { adapterId: "mail-gmail" }
  },
  "normalize": { "kind": "mapping", "map": { /* source field → frontmatter/body */ } },
                                         // or { "kind": "script", "script": "normalize.ts" } | "native"
  "actions": [{ "name": "send", "consentScope": "recipient-allowlist" }]
}
```

Sources compose **local → bundled → community** like every other kind. First-party adapters
(the mail providers, github) are bundled and map to native service code; the manifest is the
discoverable, versioned face over them — the same "wrap native code in a bundled manifest for
gallery unity" move [project-types.md](./project-types.md) makes for the mail pipeline.

A type's identity manifest may carry `"logo": "logo.webp"`, a cut-paper mark from the same
family as craftbook artwork. Gezel draws it on a ground chosen by what the type brings in
(`connectorTypeGround`), in the Connections gallery, the composer and under a sent message.

A connector can also be offered from the words of a draft: a web address in a message is
saved by the website connector when the person sends it, and a future rule can offer a
GitHub connection for a `github.com` link. That path (rules, resolvers, the composer strip,
what the turn is given) is specified in [prompt-connectors.md](./prompt-connectors.md).

Connectors are the **missing input primitive** for [custom project types](./project-types.md).
A project type is a composition manifest; today it composes gezels, craftbooks, scripts,
toolsets, pages, and schedules. Add `connectors` to that list and an "Inbox Triage" or
"Weekly Ops Digest" type can declare the gmail + calendar bindings it needs, the craftbooks
that reason over the corpus, and the night-shift schedule that runs them — one installable
kit. The connector fills the corpus; the project type's craftbooks turn it into reports.

## Relationship to MCP servers

Not download-*versus*-MCP: a connector can **be** an MCP server (the `mcp` driver). The
distinction that matters is **posture**, not technology (see [the isolation rule](#two-postures-of-one-server--the-isolation-rule)):

- **Ingest-bound** (connector): the server is driven by the sync host, its output normalized
  into an inspectable corpus the model reads as artifact files. Reproducible, diffable,
  injection-scanned. Weak at bulk/historical (below).
- **Model-exposed** (live tool): the server's tools sit on the model's session; up-to-the-second,
  natural for "do X now," but the model holds a live handle to the API and its auth, and there
  is no corpus to browse or diff.

Same server, two postures; some installs want both (ingest Notion into the corpus for analysis
*and* expose a Notion "create page" tool live). Recommended stance: **corpus for reasoning and
analysis, model-exposed MCP for real-time action** — with a connector's gated *write* actions
as the controlled bridge back to "do X now." The product needs one sentence a user understands
for when each applies.

### What MCP-as-ingest can't do well

MCP tools were built for agents, not bulk sync. Many expose "search" or "get recent," not
"everything since cursor X" with a stable, resumable cursor. So `mcp` connectors are often
**rolling-window mirrors** (recent activity), not complete historical corpora. Sources where a
full, faithful backfill matters — email again — are exactly the ones that justify a `native`
adapter. State per connector whether the user is getting a **mirror** or a **window**.

## Security posture

Connectors extend the existing `SecurityPolicy` ladder ([schemas/api.ts](../packages/core/src/schemas/api.ts)),
they do not add a parallel one:

- Autonomous sync of a read-only type is gated by `allowConnectorData`, of a type with
  write-back actions by `allowExternalServices`; super-lockdown stops the loop.
- **User-initiated data movement is gated by `allowConnectorData` (derived from
  `allowAppNetwork`), not by `allowExternalServices`.** That flag governs *agency* — what the
  model may reach for on its own — and a connector is the opposite arrangement: the runtime
  holds the credential and does the fetch, and no model-callable fetch tool exists. Binding
  and manual sync were already exempt for this reason; a **task launch** joins them, because
  the human picked the craftbook and pressed the button. The ladder therefore reads:
  `super-lockdown` moves no data (nothing leaves the machine, so a craftbook that *requires* a
  corpus is hidden from the launcher entirely); `lockdown` moves data when the user asks;
  `free` also syncs autonomously. An `optional` connector never blocks or hides — the launch
  degrades without it.
- **A launch may also check code out.** A craftbook's connector need can say `checkout: true`
  (`CraftbookConnectorNeedSchema`). For `github-pulls` the launch prep then fetches the pull
  request's head into the repository's shared clone and checks it out for that task alone
  (`Task.checkout`, [git/pull-checkouts.ts](../packages/service/src/git/pull-checkouts.ts)),
  under the same rule as the sync beside it: runtime-initiated, never a tool a model calls. The
  task's workspace reads land in that tree and its workspace writes are refused
  ([http/workspace-read-root.ts](../packages/service/src/http/workspace-read-root.ts)). A launch
  that cannot check out fails, typed, instead of starting a review that would read the wrong
  branch. The pull request's code is someone else's: symlinks become plain files, LFS stays as
  pointers, and nothing runs there.
- The corpus is `trust: untrusted-external` and injection-scanned; quarantine keeps hostile
  raw content out of the artifact tree while leaving a safe stub. This is the single largest
  new attack surface — all inbound.
- Write actions are deny-by-default and daemon-enforced; the model cannot widen its own
  allowlist. Note the consent is **channel-level, not per-write**: once a recipient domain is
  allowlisted or `allowPublish` is on, `send_email` / `publish_post` transmit without a further
  human click during a turn the person started, and hold for approval otherwise. Copy must say
  so: a manifest that promises consent for each post describes a check that does not exist.
  That is real outbound agency, so those tools stay in `EXTERNAL_SERVICE_TOOLS`
  and remain stripped below `free` — connectors being permitted at `lockdown` does not put
  them back.
- **Autonomous third-party execution.** An `mcp` / `script` connector means gezel runs
  third-party code **on a schedule, unattended** — a larger surface than a tool the user
  invokes through an agent. The project-type sharing rules apply harder: catalog-referenced
  with sha pins, declared capabilities shown at install, the sandbox caveats acknowledged
  (weakest on Windows/Linux — see [project-types.md](./project-types.md)), and autonomous sync
  gated by `allowExternalServices` so lockdown halts it.
- **Corpus-at-rest** is a new decision the mail feature did not force at scale: a full mailbox
  in plaintext files is sensitive. Options — leave as plaintext (local-first, on the user's
  disk), or encrypt-at-rest with a key from the secrets backend. Flagged for [secrets-security.md](./secrets-security.md)
  to rule on.

## Connector types today

Every type below is a `native` adapter in
[connectors/natives/](../packages/service/src/connectors/natives/) (mail in
[mail/](../packages/service/src/mail/)), has a provider fake in
[connectors/testing/](../packages/service/src/connectors/testing/), and passes the
conformance suite ([connector-standards.md §8](./connector-standards.md#8-testing-a-connector)).
Types sharing a family normalize to one record shape, so a craftbook reasoning over "my
mail" or "my calendar" never needs to know the provider.

| Family | Type ids | Auth | Completeness | Write-back |
|---|---|---|---|---|
| Mail | `mail-gmail`, `mail-microsoft365`, `mail-outlook`, `mail-imap` | Google / Microsoft OAuth; IMAP app password | window (`backfillDays`, then every new message) | `save-draft` into the account's own Drafts (`mailbox-draft`); `send` (`recipient-allowlist`) |
| Calendar | `calendar-google`, `calendar-microsoft` | Google / Microsoft OAuth | window (`pastDays` / `futureDays`) | — |
| Files | `files-google-drive`, `files-onedrive`, `files-sharepoint` | Google / Microsoft OAuth | mirror of the configured folder or library | — |
| Feeds | `rss-feed` (RSS 2.0, RSS 1.0/RDF, Atom, JSON Feed) | none | window | — |
| Video | `youtube-videos` | Google Cloud API key | window | — |
| Social | `x-posts`, `bluesky-posts`, `instagram-media`, `linkedin-posts` | OAuth; Bluesky app password | window | `publish` (`social-publish`) |
| Code | `github-pulls`, `github-releases`, `github-wiki`; `github-issues` (script) | optional token | window / mirror | — (a pull request lookout acts when one opens or gains commits; see [lookouts.md](./lookouts.md)) |
| Code reviews | `github-review` (write-only: mirrors nothing) | the GitHub sign-in | — | `post` (`github-review`): a finished review, published by the runtime (see "Publishing a finished task") |
| Data | `azure-monitor-logs`, `airtable-records` (spectral), `http-json-rows`, `linear-issues` | API keys | observation / window | — |
| Cameras | `camera-local` (`device` driver) | none (local hardware) | window: one event record per episode; raw frames stay in a private folder | — (lookouts act on what it sees; see [lookouts.md](./lookouts.md)) |

One Google Cloud OAuth client serves every Google type and one Entra app registration
every Microsoft type (the manifests name the same `clientIdEnv`), so a person registers
each provider once.

## Deliberate exclusions (v1)

- **No write actions in v1.** Read-only corpora first; the outbox generalization is phase 2.
- **No entity resolution across connectors** (same person in mail + calendar + Slack). Real
  value, real rabbit hole; defer. Records carry their native identifiers; joining is later.
- **No new *interpreter*.** The `mcp` and `script` drivers reuse the existing MCP bridge and
  sandbox; no new code-execution engine is added. Bundles never carry adapter code — `mcp`
  servers and scripts are catalog-referenced with sha pins (same rule as project-type sharing).
  What *is* new is running them autonomously; that risk is handled in the posture section.
- **Breadth is not a v1 goal.** The generic drivers are *how* breadth becomes cheap later; v1
  proves the mechanism with one type per driver plus the two `native` cornerstones (mail,
  github), not a gallery. The long tail rides the sdk/catalog after the contract is proven.

## Proposed rollout phases

Coarse on purpose — the detailed implementation plan is the next artifact.

1. **Extract the contract.** Lift `ConnectorAdapter`, the shared writer (trust frontmatter +
   scan + quarantine + path safety), `ConnectorSyncManager`, and the SecretStore keying out of
   `mail/` as a `connectors/` core, with **mail re-expressed as the first adapter over it** —
   a pure refactor, its existing tests the safety net.
2. **Schema + catalog kind.** `ProjectConnectorBinding` on `project.json`, `connector-type`
   catalog kind carrying `driver` / `source` / `normalize`, bundled manifests wrapping mail +
   github as `native`. Binding config form from the type's `configSchema`.
3. **Generic drivers — the leverage phase.** `McpConnectorAdapter` over the existing bridge and
   `ScriptConnectorAdapter` over the sandbox, each with the normalization spectrum (mapping +
   transform-script). Ship one manifest-only type per driver (e.g. a Notion/Linear-style `mcp`
   source; a CLI `script` source) with a small `normalize.ts`. This is what proves the contract
   generalized to **config, not code** — and it retires the risk that we merely re-described
   mail.
4. **`spectral` driver + auth-catalog harvest.** `SpectralConnectorAdapter` hosting a pinned
   `@prismatic-io/spectral`; a build-time importer transpiling Prismatic `connections.ts` into
   our auth catalog (feeds every driver). Prove one Prismatic component end to end — pick a
   source with no good MCP server — with our normalize over its raw output.
5. **`connectors` in project types.** Let a project type declare bindings; ship one exemplar
   kit end to end (e.g. "Weekly Ops Digest" over a cornerstone `native` source + a long-tail
   `mcp` / `spectral` source).
6. **Write actions + morning briefing.** Generalize the outbox to the action contract (with the
   ingest-bound write rule enforced), build the outbox-review UI over History, wire night-shift
   draft/queue → daytime commit.
7. **Later.** **Evaluate folding the Prismatic library wholesale** (all ~170 components + a
   pinned spectral, vendored into gezel) versus curating components on demand — a maintenance /
   footprint / trust tradeoff to decide once the `spectral` driver is real. Plus entity
   resolution, corpus-at-rest encryption, community connector types via the sdk, an
   enrichment-budget policy for large corpora, and mirror-vs-window UX per binding.

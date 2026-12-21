# Connector standards and practices

[connectors.md](./connectors.md) is the *why* — the architectural thesis, the driver
strategy, the security posture. This document is the *how*: the normative contract every
connector must satisfy, in particular **where a connector puts the data it retrieves**.

It is written for anyone adding a connector type (a gilde manifest), writing a `native`
adapter, or changing the sync engine, the writer, or the action surface.

The connector overhaul (August 2026) brought the implementation into conformance with this
document; the [conformance table](#conformance-current-state) at the end records the state
per rule, including the deliberate residual gaps.

## Vocabulary

| Term | Meaning |
|---|---|
| **connector type** | The reusable, versioned adapter definition. A gilde catalog item (`mail-gmail`, `linear-issues`). |
| **binding** | One configured instance of a type on one project. Carries config, cursor, sync state. Credential lives in the SecretStore, never on the binding. |
| **scope** | A partition *within* one binding: a mailbox folder, a calendar, a saved query, a table. Produced by `listScopes()`. |
| **record** | One retrieved item, normalized to a `NormalizedRecord` and written as one immutable markdown file. |
| **corpus** | Everything one binding has written to disk. |
| **action** | A declared write-back capability of a type. Drafted by a gezel, committed by a human. |

## 1. The data-placement contract

This is the part that most needs a standard, because a connector's whole value is that its
output is findable — by a gezel through artifact tools and by the user in the artifacts
browser — without adding generated external data to the project workspace.

### 1.1 One corpus root per binding, under `artifacts/data/`

```
<project artifacts>/
└── data/
    └── <corpusName>/                 the binding's corpus root
```

`<corpusName>` is a slug, resolved **once at bind time** and persisted on the binding as
`corpusDir`. Rules:

1. Prefer the user's `displayName` — `data/work-gmail/`, `data/support-inbox/`.
2. Fall back to the connector type id — `data/linear-issues/`.
3. On collision with an existing binding's `corpusDir`, append `-2`, `-3`, …
4. Once written, **it never changes.** Renaming a binding does not move files on disk; the
   corpus is the stable thing, the label is not.

Rationale for pinning at bind time rather than deriving per sync: a derived path silently
strands the old corpus the first time a user edits a display name and leaves both copies
visible.

Implementation: `corpusDir` on `ProjectConnectorBindingSchema`, resolved by
`resolveCorpusDir` in [manager.ts](../packages/service/src/connectors/manager.ts) at bind
time (lazily backfilled for older bindings on their next sync) and shared with the action
manager through `corpusDirFor`. `corpusDir` is artifact-relative; the physical root is the
project's managed artifacts directory. Mail writes here too — the separate `mail/` tree died
with the `project.mail` stack. On the first sync after upgrading, `storage.ts` moves an
existing workspace corpus into artifacts before the advanced cursor can strand it.

### 1.2 Scope is a directory level, and the engine owns it

If a binding retrieves more than one thing — two inboxes, two calendars, two saved queries —
each lands in its own subdirectory:

```
data/<corpusName>/<scope>/…
```

`<scope>` is `slug()` of the string the adapter returned from `listScopes()`. The **sync
engine** prepends it; an adapter must not re-derive it inside `dirSegments`. When a binding
has exactly one scope and that scope is the empty string, the level is omitted entirely — no
`records/` filler directory.

Below the scope, an adapter may add its own partitioning through `NormalizedRecord.dirSegments`
— a month bucket, a thread folder, a team name. That is optional and adapter-owned. Scope is
not.

```
data/work-gmail/inbox/2026-08-04--quarterly-review--6b1f0a92/001--….md
data/work-gmail/sent/…
data/team-calendars/mike-bendyline-com/2026-08/2026-08-04--standup.md
data/linear-issues/platform-team/001--flaky-ci-on-windows--0af31c22.md
```

Implementation: `syncWithAdapter` joins `slug(scope)` between the corpus root and the
record's `dirSegments` (`scopeAsDir`, on by default); mail and calendar dropped their
hand-rolled scope segments, and an ungrouped mapping record lands at the scope root — the
old `records/` filler directory is gone.

### 1.3 Scopes versus separate bindings

Both partition data; pick by what the user is authorizing, not by what is convenient:

- **One binding, many scopes** — one credential, one authorization, one sync schedule, one
  error surface. Two folders in the same mailbox. Two calendars in the same Google account.
  Two tables in the same Airtable base.
- **Separate bindings** — different credentials, different accounts, or a user who wants to
  disable/unbind one without touching the other. Work Gmail and personal Gmail.

A type that can retrieve multiple things from one credential **should** expose them as scopes
via `configSchema` (`syncFolders`, `calendars`, `queries`, `tables`) rather than making the
user bind the same account twice.

### 1.4 The record file

Owned entirely by [writer.ts](../packages/service/src/connectors/writer.ts). Adapters supply
the pieces; they never build a path.

```
<NNN>--<fileStem>--<recordHash8>.md      NNN = ordinal within its directory, padded to 3 digits
attachments/<NNN>/<safe-filename>        original bytes, filename sanitized to one segment
```

- `recordHash8` is `sha256(record.recordId).slice(0,8)` — the record's **identity**. A
  separate **content hash** (key-sorted domain frontmatter + body + ordered attachment
  filename/size/SHA-256 identities, stored in the `_flags.json` sidecar) decides idempotency.
- The corpus tracks the **current state of upstream** (refresh-in-place). A re-synced
  record whose content hash matches is skipped; one whose content changed **replaces its
  file in place** — same ordinal (so the attachment dir stays stable), new stem/hash in the
  sidecar. Mirror-completeness sources may additionally **prune** records the source no
  longer returns, but only after a clean, single-batch, full enumeration of the scope
  (`ChangeBatch.enumeratedAll`; window types never prune). Ordinals go sparse after a prune
  by design — the writer allocates from the max, never the count.
- Only connector code performs these mutations. Gezels are read-only on the corpus (§1.7).
- Every path component that came from the source — record id, title, filename, scope name,
  group — is `slug()`ed by whoever produces it and joined through `resolveInside`. Both, not
  either.
- Small attachments may arrive as in-memory bytes. Large binaries use the file-backed
  attachment variant: the adapter streams to a private temporary file, calculates SHA-256
  (and checks provider-supplied size/digest metadata), then the writer atomically copies it
  into the record's attachment directory. The adapter retains the staging directory until
  `close()`, so multi-gigabyte release assets never need to exist as one heap allocation.
- Consequence for adapters: pick a `recordId` that is **stable across edits** (the GitHub
  wiki adapter uses the page path, not `path:blobSha`) and keep repo-global volatile fields
  (HEAD commit sha/date) out of the frontmatter, or every upstream commit churns every
  record's content hash.

### 1.5 The `_` rule: underscore means mutable

Everything inside a corpus root is connector-owned inbound data **except** entries whose
name starts with an underscore — the designated mutable surface. That is the one rule a gezel, a reviewer, and a future writer all need:

```
data/<corpusName>/
├── _meta.json                      binding provenance + what this corpus is
├── _actions/
│   ├── _drafts/<id>.md             drafted by a gezel — the human review surface
│   ├── _outbox/<id>.md             staged, awaiting the person's approval
│   ├── _sending/<id>.md            being sent, or a send that may have gone out
│   └── _sent/<id>.md               committed receipt
└── <scope>/
    ├── _flags.json                 read/seen/content-hash sidecar, not a record
    ├── _listing.json               a full listing in progress across batches
    └── …record files (connector-managed)…
```

Gezels may write only `_actions/_drafts/`. `_outbox/`, `_sending/`, `_sent/`,
`_meta.json`, `_flags.json` and `_listing.json` belong to the engine
(`ENGINE_OWNED_CORPUS_ENTRIES` in the artifact store).

`_meta.json` is the discoverability surface — binding id, type id and version, display name,
scopes, completeness (`mirror` | `window`), and `lastSyncedAt` — so that listing
`artifacts/data/` tells a gezel what each directory is.

Implementation: the sync manager writes `_meta.json` after every pass; `_actions/` lives
under the binding's corpus root.

### 1.6 Quarantine stays outside the corpus

A `quarantine` verdict from `contentScanner.scan` diverts the raw body to
`<workspace>/.gezel/quarantine/<namespace>/<hash8>.md` — outside the artifacts tree — and
writes only a stub into the corpus. The stub keeps the record's frontmatter, so the record
count and the trust metadata stay honest. This is non-negotiable and already correct.

`quarantineNamespace` should be the **connector type id**, so quarantined content is
attributable (`mail`, `calendar`, `github-wiki`, `linear-issues`).

### 1.7 Who may write to a corpus

The corpus is inbound source-of-truth. A gezel reasons over it and writes its conclusions to
another artifact path. A gezel must not mutate or delete records.

Enforced at the artifact write boundary: gezel-initiated writes under `artifacts/data/**`
are denied unless a path segment below `data/` starts with `_`; user-initiated artifact
edits stay exempt. Why it matters: a deleted record is never re-fetched — the cursor has
already advanced past it — so a gezel write here would be silent permanent loss. Known
residual gap: script-dispatch artifact mutations bypass the model-facing artifact write
route; closing that fully is a sandbox/fs-policy conversation, not a connector one. A gezel
can also technically write into `_sent/` (receipt spoofing) — receipts are informational;
the commit itself is server-side. Binary writes and deletes from a gezel follow the same
rule (a camera's keyframes are a corpus too).

### 1.8 Device connectors keep raw samples out of the corpus

A `device` connector ([device-connectors.md](./device-connectors.md)) produces samples far
faster than one record per sample can carry: a camera at one frame a second would overrun
the 3-digit ordinal, rewrite `_flags.json` on every frame, and swamp the artifacts index.
So raw samples (saved camera frames) go to the project's private sidecar
(`projectCapturesDir`), never under `artifacts/`, and only what *happened* becomes a record:
one document per episode under `<corpus>/events/YYYY-MM-DD/HH/`, through the ordinary
writer, with a handful of attachments. Hourly folders keep ordinals small; a per-hour cap
and a retention sweep keep the index walk bounded. A camera's pictures stay on the
computer: sessions on a cloud model receive a local description of a keyframe, not its
pixels, unless the person allowed cloud AI for that camera.

## 2. The adapter contract

`ConnectorAdapter` in [types.ts](../packages/service/src/connectors/types.ts). One instance
per sync pass: connect on first call, `close()` when done, always.

```ts
readonly typeId: string;
ensureAuth(): Promise<void>;
listScopes(): Promise<string[]>;
listChangesSince(scope, cursor): Promise<ChangeBatch<Cur>>;
fetchRecord(scope, ref): Promise<NormalizedRecord>;
runAction?(action, input): Promise<unknown>;
close(): Promise<void>;
```

Standing rules:

1. **No provider SDK types above this line.** Everything a source knows stops at the adapter.
2. **`fetchRecord` normalizes.** Raw → `NormalizedRecord`, inside the adapter. The engine, the
   writer never learns a source's quirks.
3. **`close()` releases everything** — sockets, MCP subprocesses, temp checkouts — and is
   called on the error path too.
4. **`ensureAuth` throws on hard auth failure**, with a message a user can act on. It lands in
   the binding's `lastError` and is the only auth diagnostic the UI has.
5. **Rotated OAuth tokens are re-persisted** through the binding's secret key before the pass
   continues (`persistOAuthTo` in [registry.ts](../packages/service/src/connectors/registry.ts)).
6. **`runAction` is never on the model's tool surface.** It is invoked at commit time by the
   outbox and by nothing else. See [§5](#5-write-back).

### 2.1 Cursors are per scope

A cursor is opaque to the engine and adapter-shaped. The one thing the engine guarantees is
that **the cursor an adapter sees for scope A is the cursor it last returned for scope A.**

Implementation: the persisted cursor is a per-scope envelope
(`{ v: 2, scopes: { [scope]: cur } }`; `asScopedCursor` in
[manager.ts](../packages/service/src/connectors/manager.ts)). Anything that isn't a v2
envelope is discarded — the writer's idempotency makes the re-backfill safe. This fixed a
live bug: the old engine threaded one cursor across scopes, and `calendar-google` (bare
`nextSyncToken` per calendar, all calendars by default) could not sync a multi-calendar
binding past its first pass. A clean scope also now advances even when a later scope fails.

### 2.2 Advance the cursor only on a clean batch

Already correct, and worth stating so nobody "simplifies" it: a scope's cursor advances only
when every record in the batch fetched and wrote without error. On any failure the prior
cursor is kept and the batch retries next pass — safe because the writer is content-hash
idempotent, so the already-written records dedupe rather than the failed one being skipped
forever.

### 2.3 Bounded work per pass

Each scope takes the newest `backfillLimit` refs; overflow is counted in `skipped`.

Two obligations that follow:

- **Sort key.** Newest-first ordering uses `RecordRef.ordinalKey`. The generic drivers derive
  it from the record timestamp (`ordinalKeyFromTs`); an adapter that sets neither gets a
  stable no-op sort, which is only safe for sources that order results themselves.
- **Overflow is windowing, never silent.** The engine passes `limit` to `listChangesSince`;
  an adapter that can page returns at most that many records with `partial: true` and a
  cursor covering exactly the batch — the engine then loops the scope (bounded rounds per
  pass, remainder next tick), so nothing is lost. An adapter that over-returns gets the
  newest-`limit` slice and its cursor still advances, so the oldest records are lost for
  good: the overflow is counted in `skipped`, listed in `BindingSyncResult.truncated`, and
  reported in the binding's `lastError` and in `_meta.json` (`truncatedLastPass`). Treat
  that report as a bug in the adapter; page instead.
- **Ordinals grow past 999.** The record grammar is `writer.ts`'s `RECORD_FILE_RE`; import
  it, never copy it. A three-digit-only copy once hid every record after the 999th in a
  directory from refresh, prune and sweep. Directories damaged that way heal as their
  records are written again.

### 2.4 Backpressure

`ChangeBatch.rateLimited` means "the source asked us to back off; resume next tick."

Implementation: providers throw `HttpStatusError`; adapters convert 429/503 on the list
call into a `rateLimited` batch (records kept, cursor persisted). The engine stops the whole
pass, and `ConnectorManager` backs the binding off in memory (jittered 1m → 5m → 15m → 30m
ladder via core's `net-retry`, reset on a clean pass, surfaced as `backoffUntil` in status).
Autonomous sync skips a backed-off binding; a user-initiated sync overrides. Per-record
fetches additionally get three `retryTransient` attempts, so a socket blip is not a scope
error. The `mcp` / `script` / `spectral` drivers have no reliable throttle signal and do not
set `rateLimited` — documented limitation.

An adapter whose scopes are separate services sets `throttlesPerScope` (RSS: each feed is
its own publisher). A throttle then holds back only that scope; the pass goes on with the
others, and the binding is still backed off. Without it, one feed answering 429 on every
pass kept every feed listed after it from ever syncing.

The background loop orders projects by when it last *tried* them, lists only bindings that
are not paused and not backing off, and syncs only the bindings that are due. Ordering by
last success let one project whose binding kept failing be picked on every tick, so no
other project synced. A binding is due on its type's `syncIntervalMinutes` when the
manifest sets one, otherwise on the loop's interval.

### 2.5 Reconciling what is gone

A mirror learns of deletions three ways: a tombstone (`ChangeBatch.removed`), a single
batch that is the whole scope (`enumeratedAll`), or a full listing spread over batches
and passes (`fullListing: { first, last }`). The engine keeps what such a listing has
returned in the scope's `_listing.json` and, once its last batch lands with nothing
overflowed or given up, removes what it did not return. An expired cursor (Drive, Graph,
Gmail) re-lists this way, so a deletion made while the cursor was expired still leaves.

A `window` type is never pruned, with one exception: a listing that names the dates it
covers (`fullListing.within: { start, end }`) proves absence inside them. Calendars
re-list their window this way after a sync token expires, so an event cancelled during the
gap leaves, and history that aged out of the window stays.

When a binding's settings change, its cursor is marked `reconcileScopes`. The next pass
drops the cursor of every scope the adapter no longer lists, and for a mirror its records
too (a window type keeps them; that history cannot be fetched again). Only then: a scope
listing that comes back short once must never empty a scope.

### 2.6 Type versions move forward

A binding records the type version it was bound with. On each pass it moves to the newest
version in the same major of the same catalog source, when that version keeps the driver
and accepts the binding's settings; the move is logged in History
(`project.connector.updated`). The cursor is kept, so a minor or patch version must read
its predecessor's cursor; a version that cannot bumps its major, which is never crossed
automatically.

## 3. Choosing a driver

| Driver | Use when | Cost |
|---|---|---|
| `mcp` | A decent MCP server exists for the source. | Server owns its own auth; often a rolling window, not a mirror. |
| `script` | No server, but a REST API or CLI you can drive from a sandboxed SDK script. | You write and maintain the fetch loop and its pagination. |
| `spectral` | No server, and a Prismatic component covers the source. | A pinned third-party SDK in the sync host. |
| `native` | A cornerstone corpus the user lives in, whose fidelity resists declarative expression. | Bespoke service code, forever. |
| `device` | Local hardware (a webcam) that must run continuously rather than sync. | A live adapter under the device host; never enters the sync loop. See [device-connectors.md](./device-connectors.md). |

The decision rule from [connectors.md](./connectors.md) stands: **own the sources users live
in, rent the long tail.** Reach for `native` when a source needs real parsing (MIME,
threading, quote-stripping) or a high-fidelity resumable cursor — not because a mapping felt
fiddly.

Whatever the driver, a connector must declare `completeness`:

- **`mirror`** — a faithful copy; absence from the corpus means absence upstream.
- **`window`** — recent activity only; older items were never fetched.

This is a promise to the user and to any craftbook reasoning over the corpus. State it, and
carry it into `_meta.json` so a gezel reading the corpus can see it too.

Implementation: `status()` resolves each binding's manifest and reports `completeness`
per binding; the sync manager writes it into `_meta.json` on every pass.

## 4. Authoring a connector type

Item layout in [bendyline/gilde](https://github.com/bendyline/gilde):

```
data/connector-types/{shard}/{id}/
├── manifest.json                  identity: id, name, description, tags, maintainer, kind
└── versions/{semver}/
    └── manifest.json              driver + source + normalize + configSchema + secretShape
                                   + actions + completeness + allowedOrigins
                                   + syncIntervalMinutes + notes
```

Checklist:

- **`configSchema`** is the binding form the user fills in, and the place scopes are chosen
  (`syncFolders`, `calendars`, `tables`). Keep required fields to what the fetch genuinely
  cannot proceed without.
- **`secretShape`** declares the credential: `oauth2` (with authorize/token URLs, scopes, and
  the env vars naming the install's client), `apikey` (with `field` and a human `label`), or
  `imap`. Mark `required: false` for sources that work anonymously — `github-issues` and
  `github-wiki` both do.
- **`secretShape.clientSetup`** (oauth2 types) drives the bind flow's bring-your-own-app
  panel: `providerLabel`, `docsUrl` (the provider's developer console), `appTypeNote` (what
  kind of app to create), and `secretRequired` (leave false for PKCE public clients — the
  secret input reads as optional). Declare `redirectPort` + `redirectNote` **only** when the
  provider matches redirect URIs exactly (X 6241, Instagram/Meta 6242, LinkedIn 6243 — pick
  a fresh port per provider): the desktop shell then pins its loopback listener to that
  port and the panel shows the literal `http://127.0.0.1:<port>/callback` to register. Omit
  it for RFC 8252 providers (Google, Microsoft), which accept any loopback port. Ship a
  `steps` array (≤8 short imperative strings) with the click path — where in the provider's
  console the app is created, which product/platform to add, where the ID and secret live,
  and any expiry trap (Google's 7-day Testing-mode token expiry is the canonical example);
  the panel renders it as a numbered list. Absent `clientSetup` entirely, the panel still
  renders with the type name and generic copy.
- **`normalize`** is `mapping` for tidy JSON, `script` for messy or prose-heavy output,
  `native` when the adapter already built the record. Set `title` and `timestamp` whenever the
  source has them: they become the filename stem and the `date` frontmatter, and a corpus
  without them is a wall of ids.
- **`notes`** carries the honest caveats — what is not mirrored, what is not pruned, what the
  first sync covers versus later ones. `airtable-records` and `github-issues` are the models
  to copy.
- **OAuth types must come from the bundled catalog.** `startOAuth` refuses any other source,
  because an OAuth manifest chooses where authorization codes and client secrets are sent.

Implementation: `bind()` validates config against `configSchema` through a small
JSON-Schema-subset validator ([config-validate.ts](../packages/service/src/connectors/config-validate.ts):
type/properties/required/const/enum/items, permissive on unknown keywords) and rejects with
a field-level 400 instead of a sync-time `lastError` days later.

## 5. Write-back

Retrieval is bulk, offline, low-stakes. Writing is none of those, so it is a separate,
narrow, deny-by-default surface with a fixed shape:

1. A gezel **drafts** an action → `_actions/_drafts/<id>.md`. Only actions the type
   declares may be drafted. The draft file is the human review surface. No network.
2. A **queue** step stages it to `_actions/_outbox/`.
3. A **commit** step transmits and records a receipt to `_actions/_sent/`. Committing must
   clear the action's **consent scope** through the daemon-enforced registry
   ([consent.ts](../packages/service/src/connectors/consent.ts)) — no declared scope, no
   registered enforcer, or a failing enforcer all deny. Generic actions have no enforcer an
   agent can satisfy, so their commit is user-only in practice; mail's `send_email` commits
   through the `recipient-allowlist` enforcer (deny-by-default, allowlist on the binding
   config), which preserves the historical mail semantics.

Two gates, both load-bearing against a prompt-injected turn:

- **Consent scope.** Every action declares one; the daemon enforces it at commit. The model
  cannot widen it. Mail's recipient allowlist is the reference implementation. A scope is a
  standing permission on the connection (`social-publish` is the `allowPublish` switch), never
  a question asked per write, and a manifest must not promise otherwise.
- **An unattended commit holds.** A commit transmits only when the person pressed Approve or
  the committing gezel is running a turn the person started; any other commit (a scheduled
  task, the night shift, a nudge, another gezel's request) stages to `_outbox/` and answers
  `held-for-approval`. This is the morning-briefing model. A held commit also gets a
  `connector-action-approval` card ([action-cards.ts](../packages/service/src/connectors/action-cards.ts)),
  one per draft: at once in the daytime, and for everything still held when the night
  shift ends. Only the person's app answers it; "Send it" commits as the person's own
  click through the same consent check, and the card is withdrawn when the action is sent
  or discarded elsewhere.

**Mailbox drafts are the low-risk write.** Mail types also declare `save-draft`, scoped
`mailbox-draft`: the message is saved into the account's own Drafts folder (Gmail drafts,
Graph `POST /me/messages`, IMAP `APPEND` to `\Drafts`) and nothing is sent. The person is
the approval step — they review and press Send in their mail app — so the `save_email_draft`
tool drafts and commits in one call, and `mailbox-draft` is exempt from the unattended hold
(`NON_TRANSMITTING_SCOPES` in [actions.ts](../packages/service/src/connectors/actions.ts)):
an overnight "draft my replies" run should leave the Drafts folder full by morning. Prefer
this shape for any future write whose effect stays inside the person's own account.

Draft/queue/commit and discard are serialized per project through the same
`ProjectLocks` instance the sync engine uses, so a commit can't race a sync or a concurrent
discard.

Three more rules hold every commit:

- **The send is journaled first.** The commit moves the draft to `_actions/_sending/`
  before it transmits. A send that fails, times out, or is interrupted stays there as
  "may have been sent" and is never transmitted again without a person.
- **The input has a shape.** An action may declare `inputSchema` (the `configSchema`
  subset). A draft that does not fit is refused at draft time, naming each problem, and the
  queued copy is checked again at commit, since a person may have edited it.
- **Posture is checked at commit.** A commit a gezel asks for, of an action that sends or
  posts, needs `allowExternalServices` at that moment, not only when the tool was offered.

## 6. Discoverability

A corpus nothing knows about is a corpus nothing reads. Four surfaces have to agree:

- **Artifact tools and browser** list/read the corpus without mixing it into workspace code
  search or the user's repository.
- **The system prompt** names the project's corpora: `buildInstructions` renders a terse
  "Connected data" block (one line per binding — label, type, corpus path, last sync —
  capped at eight) plus the read-only rule. Absent entirely when no bindings exist, so
  no-connector prompts stay byte-identical for prefix caching.
- **`_meta.json`** answers "what is this directory?" for a gezel already reading files.
- **The artifacts index** makes records findable without knowing they exist: a sync that
  wrote or pruned anything triggers a debounced walk of `data/**` (`.md` records only; the
  `_` surface and `attachments/` skipped) into a per-project FTS collection stored in the
  account-private sidecar, never in the corpus itself. Unified search returns those hits
  with `source: 'artifacts'`, ranked like workspace document content.

The model's connector tool surface is deliberately small: `draft_connector_action`, plus
the mail-specific `draft_email` / `queue_email` / `send_email` (thin wrappers over the same
action routes, with send gated by the consent registry). Reading a connector is reading its
files. Do not add a "fetch from the connector" tool — that dissolves the isolation the whole
feature rests on.

One deliberate exception: acting on a signed-in website
([ADR 0037](./decisions/0037-website-acting.md)). A gezel drives a page there, but only on
a connection the person switched on, only on that connection's sites, and every request
that could change something waits for the person's answer in the runtime, not in the
model's judgment. It is not a model for other connectors.

## 7. Safety invariants

Never traded away, for any driver:

1. **`trust: untrusted-external` on every record**, plus the `scan_action` verdict. Prompt
   assembly and the safety layer key off it.
2. **Every body through `contentScanner.scan`**, quarantine outside the artifacts root.
3. **Path safety twice** — `slug()` at the adapter, `resolveInside` at the writer.
4. **Credentials never leave the daemon.** Not into the MCP subprocess env, not into a
   sandboxed script (a `script` connector reaches its credential parent-side through
   `gezel.http.authed` by *name*), not into the model's context.
5. **Ingest-bound MCP servers stay off the model's tool surface.**
6. **Autonomous sync of a read-only type rides `allowConnectorData`; a type that declares
   write-back actions rides `allowExternalServices`.** Super-lockdown stops the loop. A
   user-initiated sync is a separate route, refused at the sink when `allowConnectorData` is
   off. The website connector ([website-connector.md](./website-connector.md)) is the one
   type with model-reachable request paths: it fetches only addresses the crawler
   already found on a site the person follows, and acting (where the person switched it
   on) reaches only the connection's own sites and sends nothing that could change them
   without the person's click. Device connectors are not
   synced: a local device runs at any security level, a network device needs
   `allowConnectorData`, and only the person binds, pauses, or edits one.

## 8. Testing a connector

Connector testing has four tiers. The first three run in CI with no network and no
accounts; the fourth is the last-mile check against real services.

1. **Provider fakes + the conformance suite** (every adapter). The kit lives in
   [connectors/testing/](../packages/service/src/connectors/testing/):
   - `FakeHttp` ([fake-http.ts](../packages/service/src/connectors/testing/fake-http.ts)) is
     a route-table `fetch`. Every native adapter takes its transport from
     `AdapterDeps.fetch` (the REST adapters through `transport(deps)` in
     [oauth-session.ts](../packages/service/src/connectors/natives/oauth-session.ts)), so a
     test hands it a stateful fake of the provider: a mailbox that gains messages, a delta
     token that expires, a token endpoint that rotates or revokes refresh tokens
     (`FakeTokenEndpoint`). Unrouted requests throw, so an adapter calling an endpoint its
     fake does not model fails the test instead of syncing nothing. `failNext` queues
     429/503/401/410 faults.
   - `describeConnectorConformance`
     ([conformance.ts](../packages/service/src/connectors/testing/conformance.ts)) runs the
     contract against any adapter + fake through real `syncWithAdapter` passes and the real
     writer: first pass writes every seeded record inside the corpus with trust
     frontmatter; an unchanged source makes a quiet second pass; a new record is the only
     write; an edit refreshes in place; a deletion leaves the corpus; a move leaves no stale
     copy; an expired cursor recovers; a throttle reports `rateLimited` and keeps the
     cursor; a revoked grant fails with an actionable message; hostile names stay inside the
     corpus and an injection body is quarantined. A source supplies only the hooks it can
     model; the rest skip visibly.
   - `assertCorpusInvariants` ([harness.ts](../packages/service/src/connectors/testing/harness.ts))
     checks the §1/§7 rules on any written corpus, and `createConnectorTestEnv` gives a temp
     artifacts tree, an in-memory SecretStore, and a fake Store.
   - `buildMime` ([mime.ts](../packages/service/src/connectors/testing/mime.ts)) builds real
     RFC 822 so mail fakes exercise the production MIME parser.

   A fake must model the real API's shapes faithfully (field names, paging tokens, where
   the sync token appears, error bodies). That is the whole bet: an adapter that passes
   against the fake behaves the same against the service. Tier 4 is how the bet is checked.
2. **Golden normalize tests** pin a realistic raw payload to its `NormalizedRecord` —
   `normalize-github.golden.test.ts`, `normalize-airtable.golden.test.ts`, and the social
   and calendar goldens. Every `mapping` type and every native normalizer should have one;
   a source that changes a field name under you is otherwise invisible.
3. **Engine, route, and catalog tests.** `syncWithAdapter` has injectable `write`, `prune`,
   and `sweep` seams ([manager.test.ts](../packages/service/src/connectors/manager.test.ts),
   [kit.test.ts](../packages/service/src/connectors/testing/kit.test.ts)).
   [routes/connectors.test.ts](../packages/service/src/http/routes/connectors.test.ts)
   drives the HTTP surface on a real daemon (bind validation, credential custody, sync,
   partial-failure surfacing, draft → queue → commit through consent, unbind, the OAuth
   source-trust refusal). [catalog-agreement.test.ts](../packages/service/src/connectors/catalog-agreement.test.ts)
   fails CI when the pinned gilde catalog names a native adapter this build does not
   register, or ships an OAuth type a person could not link.
   The **simulated world** ([world.ts](../packages/service/src/connectors/testing/world.ts))
   puts every provider fake behind one `fetch`, with shared Google and Microsoft token
   endpoints and a seeded week of mail, calendars, files, a blog feed, and a channel.
   [simulated-world.test.ts](../packages/service/src/connectors/simulated-world.test.ts)
   drives the real `ConnectorManager` and `ConnectorActionManager` through it: OAuth link
   (PKCE, code exchange, credential custody), sync, consent-gated write-back including
   night shift, token refresh and Microsoft refresh-token rotation, and a check that Google
   and Microsoft calendars produce the same frontmatter. A daemon started with
   `GEZEL_CONNECTOR_SIMULATOR=1` routes all native connector traffic to the same world
   (the connector counterpart of `GEZEL_MOCK_PROVIDER`): bind any type with a placeholder
   credential and it syncs simulated data, which is what E2E and eval runs should use —
   [routes/connectors-simulator.test.ts](../packages/service/src/http/routes/connectors-simulator.test.ts)
   covers it. The binding configs that reach the seeded data are listed at the top of
   world.ts.
4. **Live acceptance** ([live-acceptance.test.ts](../packages/service/src/connectors/testing/live-acceptance.test.ts),
   skipped unless `GEZEL_CONNECTOR_LIVE=1`). Link real test accounts in a running app's
   Tools → Connections, then point the check at that daemon and project: every binding syncs,
   its corpus passes `assertCorpusInvariants`, `_meta.json` is right, the type's expected
   frontmatter is present, and a second sync is quiet. The file header has the commands;
   [connector-live-testing.md](./connector-live-testing.md) lists the test accounts and
   apps to set up, what to seed, and the API assumptions only a live run can confirm.

The engine guarantees an adapter can lean on, each covered by kit.test.ts:
`ChangeBatch.removed` tombstones are swept from the scope; an adapter that sets
`recordsMayMove` gets the stale copy of a moved record removed; `RecordGoneError` from
`fetchRecord` (deleted between list and fetch) counts as skipped rather than holding the
cursor; a scope whose listing throws fails alone — the other scopes sync and the binding's
`lastError` names the one that failed (a throttle anywhere in the pass is still
backpressure); a scope longer than 48 slug characters gets a hashed directory name so
similar long scopes never share a folder; and a record that fails in
`POISON_RECORD_PASSES` separate passes while the rest of its batch lands is given up on, so one unparseable message cannot freeze a scope's cursor
forever. Given-up records are listed in `_meta.json` as `skippedRecords`, and a pass that
lands most of its records but not all writes a `lastError` naming how many failed.

## Conformance: current state

| # | Standard | Status | Where |
|---|---|---|---|
| 1 | Corpus under `artifacts/data/<corpusName>/`, pinned at bind time | Met — `corpusDir` on the binding, resolved at bind, lazily backfilled; legacy workspace corpora migrate before sync | manager.ts, storage.ts |
| 2 | Scope is a path level, engine-owned | Met — engine joins `slug(scope)`; adapter scope segments removed | manager.ts |
| 3 | Per-scope cursors | Met — `{v:2, scopes}` envelope; clean scopes advance independently | manager.ts |
| 4 | Refresh-in-place, content-hashed, idempotent records + mirror prune | Met — sidecar content hash; triple-gated prune | writer.ts, manager.ts |
| 5 | Trust frontmatter + scan + quarantine + path safety | Met | writer.ts |
| 6 | Corpus read-only to gezels | Met at the artifact write boundary; script-dispatch artifact mutations remain a documented gap | fs/project-artifacts-store.ts, mcp/server.ts |
| 7 | `_`-prefix marks the mutable surface | Met — stated here, enforced by the artifact corpus gate | fs/project-artifacts-store.ts |
| 8 | `_meta.json` provenance | Met — written after every sync pass | manager.ts |
| 9 | Cursor advances only on a clean batch | Met — "clean" excludes records gone upstream (`RecordGoneError`) and records given up after `POISON_RECORD_PASSES` (§8) | manager.ts |
| 10 | Bounded pass without silent loss | Partly met — `limit` + `partial` paging; over-return windowing reported in `lastError` and `_meta.json`; `github-pulls` pages; the mcp/script/spectral drivers still over-return | manager.ts, drivers/ |
| 11 | Backpressure on `rateLimited` | Met for native HTTP adapters — pass stops, binding backs off (jittered ladder), status shows `backoffUntil`; mcp/script/spectral have no throttle signal | manager.ts, mail/adapter.ts |
| 12 | `completeness` surfaced per binding | Met — status + `_meta.json` | manager.ts |
| 13 | `configSchema` validated at bind | Met — subset validator, field-level 400 | config-validate.ts |
| 14 | Actions declared, consent enforced at commit | Met — undeclared drafts rejected; consent registry, unknown scope = deny; `recipient-allowlist` shipped | actions.ts, consent.ts |
| 15 | Night-shift deferral | Met | actions.ts |
| 16 | Credentials never leave the daemon | Met | registry.ts, drivers/ |
| 17 | Autonomous sync posture-gated | Met | sync-manager.ts |
| 18 | Corpora named in the system prompt | Met — "Connected data" block, absent when no bindings (cache-stable) | chat/instructions.ts |
| 19 | Source deletions and moves reach the corpus | Met — `ChangeBatch.removed` tombstones swept per scope; the stale copy of a moved record is removed for adapters that set `recordsMayMove` | manager.ts, writer.ts |
| 20 | One bad record cannot freeze a scope | Met — `RecordGoneError` skips; poison records given up after 3 passes and listed in `_meta.json` `skippedRecords`; partial passes surface in `lastError` | manager.ts |
| 21 | The catalog and the adapter registry agree | Met — CI fails when a pinned native manifest names an unregistered adapter or an OAuth type lacks a usable `clientSetup` | catalog-agreement.test.ts |

**Mail now runs on one stack.** `project.mail` is gone: a mailbox is an ordinary
`mail-*` connector binding (identity in the binding config, credential in the SecretStore,
corpus under `artifacts/data/<corpusName>/<folder>/…` with the address — not an opaque id — as the
`account` frontmatter). The mail routes, `MailManager`, and its outbox were deleted; linking
goes through the generic bind/OAuth routes (with `loginHint`), and `draft_email` /
`queue_email` / `send_email` are wrappers over the connector action surface, with the
recipient allowlist enforced by the consent registry from the binding's
`allowedRecipients` / `allowedDomains` config. Pre-convergence corpora (`mail/`,
`connectors/<slug>/`) and `mail-<provider>` secrets are stranded by design (beta) — users
re-link mailboxes and re-sync.

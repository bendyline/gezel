# Connections and lookouts

Websites, connector suggestions in the composer, cameras, lookouts, pull request reviews and kept-local data.

## Websites: saved web pages

The **website** connector (`native`, `adapterId: website`) keeps an offline copy of the pages a
person follows: main text as markdown, screenshots as attachments, a per-site overview and a
monthly change log, refreshed on a schedule. Gezels read the copies and never reach the web
through it. Pages render in the managed Chrome inside a child process
([page-capture/](../../packages/service/src/page-capture/)) with Chromium's sandbox on, behind a
daemon-owned filter proxy that resolves and pins every address; UDP is closed by a seeded
profile preference, and only full Chrome qualifies (the headless shell leaked UDP when
measured). The capturer never sends input. A gezel's `request_web_page` fetches only an address
that exactly matches a link the crawler already found on a followed site; anything else is the
person's to save. A signed-in site is a window of the same browser the person drives, saved
envelope-encrypted per binding (`session.enc`; the keyring holds only the key), which Open
browser reopens signed in. A window, a pass and an acting session hold one lease per
connection (`PageCaptureService.leaseHolder`), so none rotates the others' cookies. Website
lookouts (`page-changed`, `page-added`, `text-appears`) reuse the lookout engine. Read-only
connector types (no write-back actions) refresh in the background at Lockdown; types that can
send keep `allowExternalServices`. Contract: [docs/website-connector.md](../website-connector.md),
[ADR 0031](../decisions/0031-website-connector.md).

**Acting** ([ADR 0037](../decisions/0037-website-acting.md)) is the one place a gezel drives a
browser below Unrestricted: on a connection whose person-only `allowActing` is set, through
fixed commands in a separate worker ([page-act/](../../packages/service/src/page-act/)), reaching
only the connection's hosts, at Lockdown only in a turn the person started. A request that
could change something while a click settles is held as a `web-request-approval` question
only the person's app answers; the answer route settles it before recording the answer.
Never let a model-supplied script, cookie read or upload into the acting worker
(`no-input.test.ts` pins it), and never let a site rule (a `read` verdict sends without
asking) come from catalog content.

## Connections a draft calls for

A message that names something a connector can bring in (a web address today) gets a row in
the composer saying what Send will do, and Send does it. A **rule**
([core prompt-connectors/](../../packages/core/src/prompt-connectors/index.ts)) finds subjects in the
words; a **resolver** per rule ([service prompt-connectors/](../../packages/service/src/prompt-connectors/))
says which are still open, takes one, and gives a turn what it holds. An `include` rule (the
`web-page` rule: save the page) is taken on Send unless the person pressed ×; a `connect` rule
only offers its form. The daemon's send path never fetches: on a person's turn
`resolveTurnNamedItems` reads the saved copy of each address in the message and opens the turn
with its summary, text and file path, stamped on the message as `inclusions`. A new connector
is a rule plus a resolver; the routes, the strip
([ComposerConnectorStrip](../../packages/ui/src/components/ComposerConnectorStrip.tsx)) and the chat
path do not change. Connector types carry cut-paper marks like craftbooks (`ConnectorMark`,
`connectorTypeGround`). Contract: [docs/prompt-connectors.md](../prompt-connectors.md).

## Device connectors and lookouts

A **device connector** (`driver: 'device'`; `camera-local` first) binds a project to local
hardware. It never enters the connector sync loop: `LiveConnectorHost`
([connectors/live/](../../packages/service/src/connectors/live/)) keeps it running (reconcile on
change, backoff, awake-time watchdog, restart on wake) and the sync loop filters it out. One
ffmpeg per physical camera pipes 160x90 grayscale to a pure-TS motion/presence detector
([core camera/](../../packages/core/src/camera/)) and MJPEG to storage and review. Raw frames go to
the private sidecar (`projectCapturesDir`), never artifacts; what happened becomes one
ordinary connector record per episode with at most three keyframes. The on-device vision
model looks only when an episode is underway, one review at a time across the install. A
camera's pixels reach the person's app and on-device sessions only; cloud sessions get a
local description unless the binding's `allowCloudModels` is on (`cameraPixelsWithheld`).
Gate with `projectAcceptsLiveWork`, never `projectAllowsAmbientWork` (auto-`stable` would make a
camera go deaf). Contract: [docs/device-connectors.md](../device-connectors.md), [ADR 0025](../decisions/0025-device-connectors.md).

A **lookout** is the person's standing instruction: "when the Mud room camera sees X, then
Y". The engine ([lookouts/manager.ts](../../packages/service/src/lookouts/manager.ts), pure rules in
[core lookouts/](../../packages/core/src/lookouts/)) never calls a model: the camera's structured
review answers each lookout's yes/no question, and actions fire on those answers, never on
vision prose (camera text is untrusted: sanitized, quoted, never a recipient, parameter, or
instruction). Once per episode, cooldown, daily limit, install-wide ceilings on disk; every
action gated and recorded with a plain reason. Gezels only **propose** (stored disabled);
session tokens cannot create, edit, test, or approve. Contract: [docs/lookouts.md](../lookouts.md),
[ADR 0026](../decisions/0026-lookouts.md).

A **pull request lookout** (`source.kind: 'repo'`) follows a `github-pulls` connection: a
pull request opening or gaining commits. It works from state, not events
([core lookouts/repo.ts](../../packages/core/src/lookouts/repo.ts)): the adapter reports the open
pull requests as each pass ends, and each lookout remembers the commit it last acted on per
pull request. So whatever a limit holds back (a run still going, the day's count) is still
owed on the next pass, a pull request pushed during a review is reviewed once more at its
newest commit, and a restart replays nothing. Only the number, read from the API, reaches a
craftbook (as `number`); the title is untrusted text like a camera's line. The install-wide
daily ceilings are the person's to change (`config.lookouts.dailyCeilings`), read only
through `resolveLookoutCeilings`; never compare against `LOOKOUT_DAILY_CEILINGS` directly.

A book whose connector need says `checkout: true` (Pull Request Review from 1.9.21) gets the
pull request's head checked out at launch and stamped as `Task.checkout`. The daemon then
re-roots that task's workspace reads (list, read, stat, `read-files`, `search-files`,
`find-files`) at the checkout for every session of it, shards and teammates included, and
refuses its workspace writes ([http/workspace-read-root.ts](../../packages/service/src/http/workspace-read-root.ts));
an agent CLI runs in the checkout in its read-only mode. A missing checkout refuses reads rather
than falling back: a review reading the person's branch cites lines that are not in the pull
request. A new workspace reader route takes its base from `workspaceReadRoot`, never from
`projectWorkspaceDir` alone.

A connector need may also `publish: { action, file }` a finished task's result
([connectors/task-publish.ts](../../packages/service/src/connectors/task-publish.ts)): on completion the
runtime reads the gated artifact, the type's publisher builds the action input, and it is drafted
and committed through the ordinary write-back path, held for approval unless the publisher reports
a standing approval (`commit({ standingApproval })`, which waives the hold and nothing else, and
counts only where `allowModelGit`). `github-review` (write-only, so `github-pulls` stays read-only)
posts Pull Request Review's report as one marked comment, replaced on re-review, and its findings
on their lines with suggested changes as one review in comment mode, never an approval or a request
for changes. Placement reads the gated report ([core checks/pr-review-report.ts](../../packages/core/src/checks/pr-review-report.ts))
and puts a finding on its lines only where the diff shows every one, since GitHub refuses a whole
review over one line outside it. Gezel never pushes to someone else's branch. Its `postWithoutApproval` and `postOnOutsidePullRequests` are `personOnlyKeys`; a fork by
someone without write access holds unless the second is on. Never let a model hand over the text
that gets posted: its scope is `registerRuntimeOnlyScope`, so a gezel can neither draft a review
post nor commit a held one (which it could have edited in the writable `_actions/` outbox).

## Data kept on this computer

A Google connection's data stays on models that run here until the person turns on "Let cloud AI
read this" for it. `connectionKeepsLocal` and `modelRunsOnThisComputer`
([core connector-cloud.ts](../../packages/core/src/connector-cloud.ts)) are the only two answers. A cloud
gezel still works in the project; it cannot list, read, search, query or script its way to the
records. A route that opens artifacts for a caller asks
[kept-local-gate.ts](../../packages/service/src/http/kept-local-gate.ts), judged on the real file. A local
session that was shown the data is marked (`ChatSession.keptLocal`) before the answer leaves: it
cannot move to a cloud provider, no one-shot quoting it may run on one (pass `ofSessionId`), and what
it writes, remembers, replies and hands on stays too. Workspace files and the shared library are not
tracked. Contract: [docs/kept-local-data.md](../kept-local-data.md),
[ADR 0035](../decisions/0035-kept-local-data.md).

## Rules from past failures

- **A connector's credential serves only its own sync, and only the person moves where it goes.** `http.authed` spends a `connector-*` credential only in that binding's sync run (`assertConnectorCredentialUse`): a step script that declared one had spent the person's GitHub token. A config field that says where the credential is sent (a server, an API base, a host) changes only from the app's own credential: a `script` type's `$config` origins count automatically, and a native adapter must list its field in `destinationKeys` when it registers, or an approved app can point it at itself and receive the sign-in on the next sync. Contract in [docs/security-architecture.md](../security-architecture.md) §8.

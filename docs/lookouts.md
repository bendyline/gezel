# Lookouts

A **lookout** is the person's standing instruction to a project: *keep a
lookout for X, then do Y.* X is judged by a camera
([device-connectors.md](./device-connectors.md)), by a website connection's
changes ([website-connector.md](./website-connector.md): `page-changed`,
`page-added`, `text-appears`, each with an optional path prefix, admitted by
core's model-free `admitWebsiteLookout` once per pass), or by a pull requests
connection (`github-pulls`: a pull request opening or gaining commits, see
"Pull requests" below); mail and feed connectors can be sources later. The
person-facing article is
[Cameras and lookouts](./handboek/conceptual/cameras-and-lookouts.md); the
decision record is [ADR 0026](./decisions/0026-lookouts.md).

"Lookout", not "watch" or "trigger": `watch` already names workspace watchers
and the notification gate's "the person is watching", and craftbooks and the
Keurmeester already have `triggers`.

## The rule that holds it together

**The lookout engine never calls a model.** The camera's vision review asks
every armed lookout's question in its one structured call and returns
yes/no answers. `LookoutManager` admits a yes against the lookout's limits,
records the firing, and runs the actions. Actions fire on structured
answers, never on vision prose: text visible in the scene can steer what the
vision model writes, so camera text is cut to one line, stripped of links,
addresses, numbers and markdown, always quoted and labeled, and never becomes
a recipient, a parameter, a task description, or an instruction
([core lookouts/templates.ts](../packages/core/src/lookouts/templates.ts)).

## Data

| File | Owner | Notes |
|---|---|---|
| `projectPrivateDir/lookouts.json` | the person, through `Store.listLookouts` / `writeLookouts` | Not `project.json`: its `updatedAt` reads as "activity". |
| `projectPrivateDir/lookout-state.json` | `LookoutManager` only | Per-lookout counters (local day, fired, follow-ups, episodes fired, `sure` yes counts, and for a repo lookout the commit it last acted on per pull request) and the last 25 firings. Survives a restart. |
| `~/.gezel/lookouts/daily.json` | `LookoutManager` | Today's install-wide counts against the ceilings below. On disk so a restart loop cannot reset them. |
| `~/.gezel/lookouts/{sounds,speech}/` | `SoundPlayer`, `speak` | Synthesized clips and spoken alerts. Derived, safe to delete. |

**Install-wide ceilings.** 60 firings, 30 outside messages and 10 AI
follow-ups a day, unless the person set their own in
`config.lookouts.dailyCeilings` (`firings` 1–1000, `outbound` and `followUps`
0–1000; 0 turns that kind of action off). `resolveLookoutCeilings`
([core lookouts/gates.ts](../packages/core/src/lookouts/gates.ts)) is the only
reader. Settings → General → Lookouts sets the AI follow-ups; the three save
as one set, so a patch names every value it wants kept. `PUT /api/config` is
owner-only, so neither a lookout nor a gezel can raise them. The defaults suit
a home camera; a computer set aside to review pull requests needs more.

`Lookout` ([schemas/lookout.ts](../packages/core/src/schemas/lookout.ts)):
`source` (`camera`, `website` or `repo`, each with its binding), `condition`
(`motion`; `subject`; `ask` with the person's question and
`strictness: 'normal' | 'sure'`; a website's three; or `pull-request`), `actions`,
`limits` (`cooldownMinutes` 10, `maxPerDay` 12, `followUpsPerDay` 4),
optional `activeHours` (local time, may wrap past midnight), `snoozedUntil`,
`state` (`proposed` | `armed` | `retired`), and `createdBy`.

## Admission

`admitLookout` ([core lookouts/admission.ts](../packages/core/src/lookouts/admission.ts)),
in this order: armed and enabled → not snoozed → inside active hours → the
condition matched (`motion` on episode start; `subject`/`ask` on a review
whose answer is a **confident** yes — a low-confidence match counts as no; a
`sure` lookout needs two yeses in the episode) → not already fired for this
episode → past its cooldown → under its daily limit. A lookout fires at most
once per episode. The manager also requires engagement that allows task work,
`config.lookouts.paused` off, and `projectAcceptsLiveWork`.

## Pull requests

A repo lookout (`source.kind: 'repo'`, bound to a `github-pulls` connection)
has one condition, `pull-request`, with `events` (`opened`, `updated`, or
both) and `includeDrafts`. `opened` includes a draft becoming ready;
`updated` means new commits, never a comment.

It works from **state, not events**
([core lookouts/repo.ts](../packages/core/src/lookouts/repo.ts)). A camera's
episode and a website's pass are over once seen; a pull request is still
there on the next look. So the connection's adapter reports, as each pass
ends, which pull requests are open and at which commit
(`GitHubPullsRuntime.observed` → `LookoutManager.acceptRepo`), and each
lookout remembers the commit it last acted on per pull request
(`LookoutCounter.subjects`). `admitRepoLookout` asks which open pull requests
are ahead of that, oldest activity first, and admits one per call:

- The **first look takes stock**: arming a lookout starts no work on what was
  already open.
- **Nothing held is lost.** A run still going (`busy`), a cooldown, the
  day's limits and the wrong hour leave the pull request for a later pass. A
  lookout that starts AI work also waits here on its own `followUpsPerDay`
  and on the install's follow-up ceiling, before anything is marked, so a
  review the day cannot cover is done the next day, not skipped.
- **Latest wins.** A pull request pushed three times while a review ran is
  reviewed once more, at its newest commit. One run per lookout at a time
  (`liveRunFor`), as for every source.
- **Off and snoozed skip.** That is the person saying "not these", so what
  happened meanwhile is marked as seen. Lookouts held as a whole (paused,
  chat-only engagement) mark nothing and catch up, within their limits, when
  Gezel may act again.
- A restart replays nothing and misses nothing: the memory is on disk and
  the next pass compares against it.

**What a pull request may supply.** Its number and commit, which the runtime
read from the API as structured data, and nothing else. `run-craftbook` gets
`{ number }` merged over the lookout's own params, and only for a parameter
the book declares (`craftbookParamNames`), so Pull Request Review launches on
the right pull request and its task prep mirrors exactly that one. The title
is its author's: it appears only as the one sanitized, quoted line every
source gets, and never in a task's title or description. A listing entry
whose number or commit is not what the API gives is ignored.

**Checking.** The mirror's sync pass is the check. `GitHubPrs.listPullRequests`
asks with the last listing's ETag, and an unchanged list is a 304 that costs
nothing against GitHub's rate limit; a pull request whose `updatedAt` matches
its cursor costs no request of its own. A connection a lookout that is on
follows is `watched` in the sync loop, so its passes also run while the
person is at the keyboard (never during a chat turn).

## Actions and their gates

Each action runs on its own (60 s timeout); a held one never silences the
rest, and every outcome is recorded with a plain-language reason
([core lookouts/gates.ts](../packages/core/src/lookouts/gates.ts)).

| Action | Runs through | Gate |
|---|---|---|
| `notify` | the `lookout_fired` global event; Electron and the in-app toast | always |
| `sound` | `SoundPlayer` — PowerShell `Media.SoundPlayer` / `afplay` / `pw-play`→`paplay`→`aplay`; clips synthesized in code | always |
| `speak` | on-device TTS, falls back to the chime | always |
| `push` | `ChannelManager.send` (ntfy, Slack, …) | `allowAppNetwork`, a channel configured, outbound ceiling |
| `email` | the bound mail connector's `send` (draft → commit) with `standingRecipients` | `allowMail` (Free), the binding's recipient allowlist, only the lookout's own recipients, outbound ceiling |
| `ask-gezel` | `ChatManager.deliverReaction` with a seed that leads with the person's instruction and labels the camera text untrusted; keyframes as image refs | task work allowed; follow-up limits; held for a cloud provider unless the camera allows cloud AI |
| `run-craftbook` | `startCraftbookRun` ([tasks/craftbook-run.ts](../packages/service/src/tasks/craftbook-run.ts)) with origin `{ kind: 'lookout' }` and the episode's attachments folder as the book's first `input` param; a pull request's number as the book's `number` | same as `ask-gezel`; skipped while a run from the same lookout is live (a repo lookout waits instead) |

`commit(…, { standingRecipients })` skips the night-shift deferral only when
every recipient is one the person typed on the lookout — a 3 a.m. alert is no
use at breakfast — and still runs the `recipient-allowlist` enforcer.
Lookout-started tasks are unattended (`tasks/unattended.ts`): they never post
questions.

## Notifications

Lookout alerts are the one earned notification that skips the 4-second
grouping and the daily cap (`EarnedKind 'lookout'`, `admitLookoutAlert`);
each lookout's own limits bound them instead. While a window is focused the
OS notification stays quiet and the in-app toast shows, with **Stop sound**.
Chat events are not replayed, so the desktop app asks
`GET /api/lookouts/recent-alerts` on every (re)connect; the ledger keeps each
firing to one notification.

## Proposals

A gezel can propose (`propose_lookout`, `POST /:id/lookouts/proposals`) a
camera, an optional yes/no question, simple alert actions and an optional
follow-up instruction. The proposal is stored `proposed` and disabled; the
person approves it in the project's Lookouts. A gezel can never arm, edit, or
widen a lookout: session tokens reach only the list and the proposal route,
and at most five proposals may wait per project.

## Routes

`/api/projects/:id/lookouts` — `GET`, `POST`, `PUT /:lid`, `DELETE /:lid`,
`POST /:lid/{approve,test,snooze}`, `POST /firings/:fid/feedback`,
`POST /proposals`; `/api/projects/:id/cameras/look`; `/api/lookouts/stop-sound`
and `/api/lookouts/recent-alerts`. Mutations need an owner caller.

## Not yet

Lookouts on other connectors besides websites and pull requests
(`connector-records` sources evaluated after a sync with keywords or a
one-shot JSON question), lookout presets in project types (`consent: 'ask'`),
a question-card approval flow, email attachments, and the gilde content (a
`wachter` template, `lookout-sighting` and `lookout-patterns` craftbooks, a
`home-watch` project type).

For repositories: a new branch as a condition (it needs a branch listing the
connection does not make), a filter on who opened the pull request, and
fixes larger than a suggestion. Gezel never pushes commits to, or opens a
pull request against, someone else's branch; that is a decision for later
(2026-12-08). (Already done: the review verifies against the pull request's
own code, and a finished review is posted back through a GitHub Pull Request
Reviews connection, its findings on their lines with suggested changes, held
for the person's approval unless they let it post on its own; see
[connectors.md](./connectors.md) "Security posture" and "Publishing a
finished task".)

# Change proposals and night work

Diffpacks, the overnight fix planner, nightly reports, albums, and the one home for Squisq syntax in prompts.

## Diffpack (change proposal)

A bundle of file edits a gezel drafted **without touching the project**. The
gezel edits normally; the runtime collects the result into a reviewable pack in
the artifacts drawer; the user reads it and clicks Apply. Nothing reaches the
workspace until that click — which is what lets a developer gezel work on a
folder gezels hold no write grant for, and what lets the night shift produce
work you review in the morning instead of waking up to a mutated tree.

Three pieces make it work:

- **The sink moves, the tools do not.** A task with `diffpackId` set puts its
  session in drafting mode: `write_file`, `replace_in_file`, `replace_lines`,
  `insert_at_marker`, and `delete_path` keep their names and their arguments
  but land in `artifacts/diffpacks/<packId>/after/`, and `read_file` falls
  through to the real file until the pack has its own copy. Every prompt,
  behavior, and hard-won error string still applies because the transforms
  are literally the same functions ([workspace/edit.ts](../../packages/service/src/workspace/edit.ts)'s
  `computeReplaceInFile` and friends, shared with the workspace path).
  `apply_patch` is withheld from a drafting roster — a hand-authored unified
  hunk is the one edit shape models reliably get wrong, and the runtime derives
  the diff from before/after anyway. The step prompt says plainly that this is
  a proposal, because a gezel that believes it edited the workspace writes
  "fixed" into its task notes and that claim flows into the issue lifecycle
  and the review card.
- **Sealing.** When the drafting task completes, the settle hook diffs every
  drafted file against the workspace *as it stands then*, writes the sidecars,
  and records each file's sha256 as `baseHash`. Identity drafts are dropped;
  a pack that proposed nothing is `failed`, not `ready`.
- **Drift and overlap are computed at read time, never stored.** Both are
  functions of the current workspace and the other live packs, so persisting
  them would need a writer on every external edit — and the edit that matters
  is the one made outside gezel. Same call the Boekwachter issue's `stale` bit
  makes.
- **Moves, copies and new folders are proposed too.** While drafting,
  `rename`, `copy_path` and `make_dir` record an operation in the pack's
  `operations.json` instead of touching the tree ([diffpack/draft-store.ts](../../packages/service/src/diffpack/draft-store.ts)'s
  `proposeOperation`). They seal as `files` rows with `change` of `move`,
  `copy` or `mkdir` and a `from`, carry a `stat:<size>:<mtime>` source
  fingerprint rather than a hash (a photo tidy-up can name thousands of large
  files), apply after every content edit in the order drafted, and never
  replace an existing file whatever `allowDrifted` says. An edit to a path an
  operation lands on is refused: edit the file where it is now.

Applying passes `userInitiated` to `Store.assertWorkspaceWritable`, which
waives **only** the external-consent branch: the gezel never wrote, so the
user's click is the write. That flag must never be passed from an MCP tool or
any other model-reachable surface — [http/routes/diffpacks.ts](../../packages/service/src/http/routes/diffpacks.ts)
is its only caller.

Boekwachter issues follow the proposal, not the task that drafted it
([diffpack/issue-lifecycle.ts](../../packages/service/src/diffpack/issue-lifecycle.ts)):
a drafting task that completes leaves its claimed issues in progress while a
live proposal covers their file and reopens the rest; applying a file resolves
the issues on it; dismissing a proposal reopens what no other live proposal
from the same run covers. The link is the file path, because a pack records
only the first issue that seeded it.

Ids are always the drafting task's `num`, including a fanout shard's — nothing
to mint, and no second numbering scheme beside `BW-n`. A shard addresses its
own pack through the `{{diffpack.dir}}` token, **not** `{{task.num}}`, which
`TaskManager.create` already froze to the host's number when it snapshotted
the spawn template.

Overnight, [diffpack/night-fix-planner.ts](../../packages/service/src/diffpack/night-fix-planner.ts)
runs as each project's index catch-up drains (so it plans against tonight's
findings) and hands each qualifying project's open Boekwachter issues to its
developer. The gate is crew composition, per the `resolveProjectAutonomousGezel`
convention: a **Boekwachter** and a **developer** on the roster, plus
`projectAllowsAmbientWork`, the `nightlyFixesEnabled` opt-out (missing =
on), and a **code folder**: core's `projectHoldsCode`
([project-holds-code.ts](../../packages/core/src/project-holds-code.ts)), the one
answer every code-only behavior reads. That is `gezel.folderKind` of `code`;
else a project type in the `code` category (stamped on the provenance at
adoption); else a detected coding type or a linked GitHub repo. A review of a
Word file is not a fix anyone asked for. It never recruits — conjuring the gezel that unlocks the feature
would make the gate meaningless. Crew is added only when the person adds a
folder: `recruitCrewForFolder` ([projects/recruit-crew.ts](../../packages/service/src/projects/recruit-crew.ts))
runs for a `recruitCrew: true` request from the app's own credential
(`isFirstPartyCaller`; dropped from model, CLI and add-in callers), once per
project, and gives a code folder the Builder, a photo folder the **Curator**
(gilde template `curator`, only where the catalog carries it), and every other
kind a Boekwachter lead ([ADR 0021](../decisions/0021-read-only-folders.md)). The
developer clusters the issues and the runtime fans out one shard, and
therefore one proposal, per cluster. Adding a folder also arms its resident
night work ([suggested-work/arm.ts](../../packages/service/src/suggested-work/arm.ts)):
only report- and proposal-only books on a per-kind allowlist, only where the
sponsor runs on an on-device model (cloud ones come back as `needsOk` for the
person to approve), once per project. The folder's one off-switch is the
`gezel.nightWork` property (`setFolderNightWork`, `POST /api/projects/:id/night-work`,
the Overview's "Work on this folder overnight"): off stands the nightly sweep,
fix planning and the folder's night hosts down, and on resumes only the hosts
the switch paused.

**New night work that can spend asks `NightShiftQuotaGate` first**
([tasks/night-quota-gate.ts](../../packages/service/src/tasks/night-quota-gate.ts)).
Night tasks ask it at admission. The index sweep asks it in `buildEnrichDeps`
(`nightSpendHold`) and again between batches. It used to ask nothing, so a
paid Night Shift model or a Librarian pinned to one read whole folders while
the tasks behind it waited for a spending limit. A held sweep moves to the
daytime target; when that is held too, the deps come back `held` and the AI
tiers leave the files alone, because enriching through a no-op summarizer
marks a file done without a summary. Background one-shots (memory extraction,
summaries) run day and night and do not ask it.

**An OpenAI or Anthropic API key waits for the person's OK**
(`nightShift.allowApiKeys`, rule `needs-permission`). Neither company reports
a quota or a limit Gezel can read, so no reserve could stop a night that runs
away. The setting is off until the person turns it on in Settings → Night
Shift, and only the app's own credential can write it. If the settings can't
be read the gate holds, unlike every other rule here, which allows when it does
not know. `permissionHoldFor` is the part of the verdict that asks no service,
so `NightShiftManager` also asks it by day: a task queued at noon says what it
is missing (`needsKeyPermission`) before the night it was meant for. The
morning card says it once (`api-key-held`), even after a night that ran,
because indexing on this computer turns the shift on by itself. Not covered: a
Claude or Codex CLI signed in with an API key, which Gezel can't tell from a
subscription, pictures a night task makes through the OpenAI image service, and
model servers the person added.

**The night shift keeps itself out of a new person's way.** For
`QUIET_NIGHT_GRACE_MS` (three days) after `firstUseAt`, a morning card needs a
finished task, a report other than the Meester's own review, or a proposal
([night-review-card.ts](../../packages/service/src/tasks/night-review-card.ts));
the night is still recorded in History. That rule covered only cards, so the
Meester's status line went around it: on a first evening it announced "your
night-shift oversight review is ready" and drafted a task about it. It had read the
review's own creation event. `collectProjectContexts`
([collect.ts](../../packages/service/src/meester/collect.ts)) now leaves the
runtime's night work out of everything the model sees, at any age: tasks, the
events about them (`TaskManager` writes `details.ref`, everything else
`details.taskRef`), and their chats. An install with nothing of the person's in it
gets no automatic status line. Anything else that shows night activity to the
person has to apply both rules.

Each project's drained night work also writes a **model-free report** by kind,
read from the index so it runs on any machine and costs nothing: a photo
folder gets `reports/photos-<date>.md` (recent outings, on this day, byte-for-byte
duplicates; never a location), a documents or mixed folder
`reports/documents-<date>.md` (what changed, each with its Boekwachter summary),
a code folder `reports/codebase-<date>.md` (hotspots by churn × findings ×
dependents, load-bearing files, open issues by severity). One per day, nothing
written when there is nothing to say, never for the shared library; the
morning review finds them under `reports/`. A code folder also keeps one
undated `reports/codebase-map.md` ([index-store/codebase-map.ts](../../packages/service/src/index-store/codebase-map.ts)):
every folder's purpose and key files, the most-imported files and the test
commands, rewritten only when it changes and served as JSON at
`GET /api/projects/:id/index/codebase-map`, which the project Views tab's
**Guide** view reads ([project-views/guide/](../../packages/ui/src/views/project-views/guide/)). It is assembled from the
area pass ([area-pass.ts](../../packages/service/src/index-store/area-pass.ts)),
which maps any folder over 30 summarized files through its subfolders and
summarizes each parent from its children, so every folder on the way up has a
purpose. Tests, fixtures, samples, translations and vendored code are never
split: on Brackets they were half of the areas.

**Albums are Squisq slideshows.** The `photo-library-nightly` book writes
`artifacts/albums/<date>-<slug>.md`: frontmatter (`title`, `squisq-theme`,
`album-from`/`album-to`), the `#` title and story as the cover, then one slide
per moment (`{[imageWithCaption]}` or `{[photoGrid]}` with `ambientMotion` and
`transition`). The person plays it, edits it and exports it to video in the
ordinary document editor, which reads images only from the document's
companion folder — so the gezel links photos by their workspace path and
[index-store/photo-albums.ts](../../packages/service/src/index-store/photo-albums.ts)'s
`storeAlbumPhotos` replaces each link with a 2048px copy in `<stem>_files/`
(`makePhotoRendition`: upright, re-encoded, no EXIF and so no location — `sips`
alone keeps GPS) and records the copy's original under the
`gezel-photo-originals` frontmatter key. It runs after a gezel writes an album
(the artifact write route), when a listing finds one still linking the
workspace, before the UI opens one (`POST /albums/prepare`), and in the
night's drained work. "Copy to a folder…" copies the full-size *originals*
into the workspace — a `userInitiated` write the scope guard closes to session
tokens, which never replaces a file.

**Squisq syntax is taught from one place.** A craftbook step that writes a
Squisq document declares `authoring: 'squisq'` or `'squisq-slideshow'`, and
the task prompt appends the matching note from
[core transform/squisq-dialect.ts](../../packages/core/src/transform/squisq-dialect.ts)
(`squisqAuthoringNote`) after the step's procedure, ending with a line that
the procedure decides heading levels and slide breaks (a deck splits slides on
`#`, a report uses `##` sections, and an example in the note must never
override that). Books declare the format instead of copying syntax:
`photo-library-nightly`, `narrated-slideshow`, `powerpoint-deck`, `report-pdf`
and `research-to-document` do. A Squisq change is one edit here; verify any new
syntax against squisq's `docs/SquigglySquare.md` and template registry first.

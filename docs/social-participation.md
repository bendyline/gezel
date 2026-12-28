# Social Participation implementation log

## Ownership and permissions

A participation project belongs to one local user. Store owns its versioned `participation.json` in the project private directory, separate from workspace files, artifacts, indexes, script runs and chat. The first-party page requests typed operations through the manifest's page-only tool. The server derives project and connection identity from the current project. Visitors, machine-shared projects, scripts and model sessions cannot invoke these actions. Keep raw archives and search results out of history, prompts and errors. Only an explicit coach request sends a limited selection to a local model. A profile, chosen people, manual references and deliberate decisions belong to the user. Imported records can be removed by category. Discovery evidence is temporary and disposable. No automatic social actions.

The first slice uses synthetic discussions and manual HTTPS references. A sign-in is separate from search consent. Only an existing connection can supply credentials. Search has to be explicitly enabled, and paid searches additionally need native settings and a persistent reservation. No provider needs a cloud model. Treat all external data as untrusted. The original Social Feed stays separate.

## Baseline

- Gezel at D:\gh\gezel, bendymike-ux12.22, 8dfe47c55ed4a2f48ec456b0c7df8128f0c61d0c
- Gilde at D:\gh\gilde, main, 980ed7d34c02100531cc25f4b6b3d2ee3c13deab
- Clean trees at preflight. Node 24.22.1, pnpm 11.15.1, npm 11.19.1. Use installed tools only. The Gilde check script calls npm ci, so run its constituent checks directly.

## Try it locally

The standalone preview is synthetic. From the Gilde checkout run
`npm run export-page-demo -- social-participation --out ../gezel/artifacts/new-participation-demo`
with a new destination. Open `pages/index.html` there. No accounts are needed.

For a local host, build the indexes with `npm run build` in Gilde. In a new
PowerShell window in Gezel, use a fresh home for the duration of the process.

```powershell
$env:GILDE_DIR = (Resolve-Path ../gilde).Path
$env:GEZEL_GILDE_DATA_DIR = Join-Path $env:GILDE_DIR data
$env:GEZEL_HOME = Join-Path $env:TEMP ("participation-" + [guid]::NewGuid())
$env:GEZEL_EMBEDDED = "1"
pnpm app
```

Create a new **Social Participation** project. Set up the profile, then add a
discussion with a public HTTPS address and your own notes. Use **View original**
to copy the address into a browser. Only confirm a contribution you made.
Choose **Ask coach** to review one record on a configured native model
(llama.cpp, MLX or ds4). This separate, tool-free request includes mission,
experience, voice and boundaries. A discussion sends its selected notes and
angle. An imported row sends only its category and date. Normal chat uses your
chosen chat provider and has no automatic access to this store.

## Sources and limits

| Source | What can arrive | Controls |
| --- | --- | --- |
| Bluesky | Authenticated latest post search through the existing session | In Tools → Connections use your handle and app password, sync and verify the DID in Sources. Set a query and enable it explicitly. |
| X | Recent search through the existing OAuth binding | Review pricing, scopes, purpose and a developer spending limit first. Use your own app ID and exact callback shown in Connections. Keep publishing off. Enable paid search there and set a separate rule in Sources. A fresh stats read must verify the account. |
| RSS, GitHub pull requests, YouTube | Manual HTTPS references from newly written, non-quarantined records | Opt in separately per binding. No titles, metrics or scores. Up to 25 links per sync, retained for up to 24 hours on access. |
| LinkedIn | Selected categories of a user-provided archive | Settings & Privacy → Data privacy → Get a copy of your data. Preview a named UTF-8 CSV or standard ZIP in Sources. Choose categories and confirm. Unknown files are skipped. |
| Other communities, including Reddit | User-supplied links only | Visit personally and respect the community's rules. |

Keep private or token-bearing URLs out of this app. The normal connection's
own corpus, account syncs, costs and permissions are separate. No search rule
is required for those pre-existing features. Searches run on eligible syncs
in active projects. The first pass is quiet. Add a notification in project
Lookouts for later matches. Alerts carry counts only. The current filter
requires a literal topic, a question and a profile with experience.

One search page reserves 10–25 reads before requesting it. The local ledger
in discovery-budget.json has UTC day and month counters keyed by hashes of
provider/account, project and rule. Account ceilings are 100 and 3,000.
Project and rule ceilings can be lower. Reservations include failed attempts
and unmatched results. They survive restart and deletion. These are upper
estimates for discovery in one Gezel home. They cannot enforce an external
developer account spending limit across machines. X search estimates assume
$0.005 per post as reviewed on 2026-12-26. Verify [pricing](https://docs.x.com/x-api/getting-started/pricing)
and [recent search access](https://docs.x.com/x-api/posts/search-recent-posts)
before considering a live test.

LinkedIn mapping v1 accepts Connections, Saved Items, Member Follows,
Comments, Shares and Reactions. It retains a URL, a date if recognized,
and a name for people categories. The upload limit is 3 MiB, with up to
100 entries, 8 MiB expanded total and 10,000 rows. CSV files must contain
a recognized link column. Each confirmed batch is one atomic project update.
Removing a category preserves separately saved people and notes.

## Milestones and source map

| Milestone | Result | Implementation |
| --- | --- | --- |
| M0 • Preflight | Passed | Branches, dependencies, ownership and source constraints recorded above. |
| M1 • Project | Passed in the local host | Gilde `data/project-types/so/social-participation` and `data/gezel-templates/pa/participation-coach` v1.0.0. Gezel `packages/core/src/schemas/participation.ts`, service `fs/store.ts`, `http/page-io.ts`, `project-type/apply.ts` and `participation/page.ts`. |
| M2 • Discovery and setup | Partial | Service `connectors/manager.ts`, `connectors/types.ts`, native X and Bluesky adapters and `participation/discovery.ts`. Gilde X connector v1.0.3. Sources uses existing Connections for account setup. |
| M3 • Personal history | Partial | Service `participation/linkedin.ts`, shared `project-types/page-components.ts`, SDK `page.ts`, `docs/output-pane-api.md` and generated Gilde `authoring/page-demo-bootstrap.js`. Synthetic CSV and ZIP coverage only. |
| M4 • Review and alerts | Partial | Core lookout schema, exports, templates and `lookouts/social.ts`. Service `product-service.ts` and `lookouts/manager.ts`. UI `ProjectsView.tsx`, `ProjectLookoutsSection.tsx` and `LookoutSentenceBuilder.tsx`. Gilde project page handles review, feedback and follow-ups. |
| M5 • Local trials | Partial | Tests in `participation/participation.test.ts`, lookout manager and sentence builder suites, and both `packages/app/e2e-web/catalog-app-*.spec.ts` files. No live trial or release. |

## Verification

The Gezel commands below used the repository dependency read lease where applicable.
Core passed 40 tests, the UI passed 11, and the focused service run passed
160 with 5 skipped. Both Playwright tests passed. Together with the Gilde
tooling suite, that gives 315 passing tests and 5 skipped. These were focused
checks. The full Gezel monorepo suite was not run.
The browser run used the two Gilde environment variables shown above and the
test harness's temporary home. The standalone demo and actual host both passed.
The host test created a profile, saved a discussion, confirmed a contribution,
added a person, imported a synthetic CSV, reapplied with preserve, reloaded,
and verified a blocked save retained the draft. Provider sync tests ran separately.
The Windows sandbox denied temporary hard links during adoption. The affected
tests passed on rerun outside that sandbox.

```powershell
pnpm --filter @bendyline/gezel run build
pnpm --filter @bendyline/gezel-ui run build
pnpm --filter @bendyline/gezel-service run build
pnpm --filter @bendyline/gezel-service run typecheck
pnpm --filter @bendyline/gezel-ui run typecheck
pnpm --filter @bendyline/gezel-sdk run typecheck
pnpm --filter @bendyline/gezel exec vitest run src/lookouts src/schemas/lookout src/project-types/page --maxWorkers=2
pnpm --filter @bendyline/gezel-ui exec vitest run src/components/lookouts --maxWorkers=1
pnpm --filter @bendyline/gezel-service exec vitest run src/participation src/connectors/natives/x-posts src/connectors/natives/bluesky-posts src/lookouts src/project-type/apply.test.ts --maxWorkers=2
pnpm test:e2e:catalog-apps --grep social-participation --retries=0 --workers=1
```

Gilde checks used installed dependencies. Validation covered 91,654 files
with no warnings or errors. Formatting found no differences in 89,783 JSON
files. The tooling suite passed 102 tests and 44 page demos passed their checks.

```powershell
npm run build
node tools/validate.mjs
npm run format:check
npm run check-authoring
npm run lint-models
npm run format:authoring:check
npm run test-tools
npm run check-page-demos
```

## Before a live trial

Start with separate, empty projects. The optional local file
`artifacts/participation-profiles.json` contains editable examples for Qualla,
Bendyline and Career. Copy only the fields you want. Nothing imports them
automatically. For each trial, explicitly choose the account, approved query
and time window or the archive files and categories. Sign in directly in
Connections. Keep passwords and tokens out of the page, chat and source tree.
For X, confirm the developer account spending cap and acceptable read budget
before either account sync or search. For a model trial, select a native model
on this machine and start with one synthetic record. Review relevance, stale
links, follow-ups and actual provider charges before expanding the trial.

## Remaining work

- Discovery uses one search per connection. Watched lists, cross-device accounting, live price lookup and paid previews are absent. Provider edit IDs deduplicate, but search does not actively recheck deleted posts. Expired references are pruned on access or sync. The durable event history keeps user actions and notes.
- Topic filtering and local coaching are separate. Automatic model triage, structured confidence scoring, reminder delivery, one-click external navigation and periodic coaching summaries remain open. Follow-ups are visible in Activity.
- Verify real archive variants, access restrictions, retention rules, model quality and account costs before opting into real data. No user account, export, paid search or live inference is required for the fixture tests.
- Release separately. Coordinate a minimum compatible Gezel build for the new project before publishing Gilde. These changes do not upgrade installed projects or change the pinned catalog.

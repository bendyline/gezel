# Tasks and craftbooks

How a request becomes a task, who runs it, and how its strategy is chosen. Gates, fanout and step sessions are in [task-gates.md](task-gates.md).

## Launching a craftbook from chat

Two surfaces turn a person's words into a craftbook task, and they share one
owner for the parts that must agree. The chat composer's **attached task**
(`POST /api/sessions/:id/launch-task`, [routes/sessions.ts](../../packages/service/src/http/routes/sessions.ts))
creates the task deterministically — no coordinator model turn — with the
message as the description and a synthetic `craftbook-launch` receipt in the
thread; the MCP `invoke_craftbook` tool is the model's path. Both call
[core/craftbook-launch.ts](../../packages/core/src/craftbook-launch.ts)'s
`composeCraftbookLaunch` (verbatim message first, padded only below the
create minimum; `topic` filled from the message when the book declares one and
no source form was given) and go through
[tasks/launcher.ts](../../packages/service/src/tasks/launcher.ts)'s `TaskLauncher`
(invocation-key dedupe, in-flight coalescing, entry dispatch). The launch is
parked on the prompt draft as `taskLaunch` ([schemas/task-launch.ts](../../packages/core/src/schemas/task-launch.ts))
so it survives a restart; a send carrying `turnIntent: 'off'` tells the daemon
the person dismissed the suggested task for that text, and the turn-intent
prelude and `invoke_craftbook` clamp stand down for that one turn.

Suggestions come in two tiers, both from `ChatManager.previewTurnIntent`.
The exact-format routes (pptx/docx/pdf/slideshow) are high confidence and
still drive the prelude for model-routed sends. The catalog tier
([chat/craftbook-trigger-route.ts](../../packages/service/src/chat/craftbook-trigger-route.ts))
matches a book's declared `triggers` on word boundaries against the text,
proposes only books the message alone can start, and is advisory: no
prelude, no clamp, just the strip. Which parameter carries the message is
the `fromMessage: true` annotation on a paramSchema property, read only by
`mainContentParamKey`; a book without one falls back to a property named
`topic`. Adding the annotation to a gilde book needs no schema regeneration —
`paramSchema` is an open record.

Launch forms ask a person only for what a person can answer. A param whose
default is a runtime template (`{{task.dir}}`, `powerpoint/task-{{task.num}}`)
is never shown, because the daemon resolves it at create. `askUser: false`
hides a param another screen or the task description fills (the Review
panel's `reviewId`, the night-fix planner's `issueRefs`), and `askUser: true`
forces one back. Every form reads this through `withoutUnaskedParams` /
`launchFormParamSchema` in [core/craftbook-launch.ts](../../packages/core/src/craftbook-launch.ts),
so a book with nothing left to ask opens no form at all; the terminal still
accepts every param. Never ask a person for an artifacts-drawer path — default
it, derive it, or give it an `input` picker.

`workPath` is the conventional name for the task's artifacts folder. A book
that uses `{{workPath}}` without declaring it, or launches it blank, gets the
task folder (`withDefaultWorkPath` in
[core/craftbook-params.ts](../../packages/core/src/craftbook-params.ts), and the
launch context in the task manager), the same default task-owned paths assume.
It is interpolation context, not a persisted param. Left unresolved, the literal
token reached a gate that can never pass and that no one inside the task can
fix.

A book launched with a subject gets a **reference list**: `TaskLauncher`
searches knowledge catalogs and the shared library for it before dispatch.
The subject is the main content param, else the opening of the task
description (`craftbookReferenceSubject`) — except for code-shelf books, whose
descriptions only find namesakes there
([tasks/references.ts](../../packages/service/src/tasks/references.ts)), keeps at
most five subject-grounded citations as the service-stamped
`Task.references`, and every step's task block renders them as untrusted
evidence. Never write retrieved text into the task's `about.md` — it is the
person's request, rendered unlabeled beside the authoritative parameters.
Contract in [docs/project-retrieval.md](../project-retrieval.md).

## One request, one tracker

A person's message and all the work it causes read as one tracker
(`RequestTracker`), one Activity row and one title-bar phrase. Every task
carries `Task.requestRef` (`{ sessionId, at, messageId? }`), stamped by the
service at create through `deriveTaskRequestRef` ([core request-track/identity.ts](../../packages/core/src/request-track/identity.ts):
fanout host, launching session, a step session's task, a delegated session's
parent, a gezel's message back to its sender) and copied to fanout shards;
callers never set it. `resolveRequestTracks` / `assembleRequestTracks`
([resolve.ts](../../packages/core/src/request-track/resolve.ts)) turn tasks, threads,
live turns and questions into four fixed stops from each step's `stage`
(else `stepStage`), a plain line from `personLabel` (else `stepPersonLabel`),
and an estimate from this install's own medians (`stepDurationEstimates`).
Both hosts serve `/api/requests`; Activity folds a request into one
`request:<key>` row. The lead speaks for the crew in presentation only:
never feed `leadGezelId` to nudges or tool filters, and `makerGezelId` stays
the real maker. Outside debug mode the tracker stands for its tasks' cards,
joined-crew intros, queued receipts and rail cards. Contract in
[docs/ux.md](../ux.md) ("One request, one tracker").

## Generalist mode

One switch — `config.generalistMode: 'auto' | 'on' | 'off'` (Settings → Artificial Intelligence → "Run in generalist mode") — decides how much orchestration wraps a piece of work. Resolvers live in [core/src/generalist-mode.ts](../../packages/core/src/generalist-mode.ts); the full contract is in [docs/generalist-mode.md](../generalist-mode.md).

- **Task execution.** A task runs `generalist` (one owner gezel pinned on every step, one continuous session across steps, the union of every step's tools, the whole outline in the prompt, every step gate still enforced, no per-step model routing) or `stepwise` (a specialist per `suggestedRole`, a fresh session per gezel change, a per-step kit). `auto` is generalist for hosted frontier providers (copilot, anthropic, anthropic-cli, openai, codex-cli) and stepwise for every on-device model until the eval says otherwise. Resolved **once** at create (or draft activation) by `TaskManager.applyExecutionMode` through the closure `product-service.ts` wires, stamped as `Task.executionMode`, inherited by fanout children, never re-evaluated. An explicit assignee stays the owner; only role resolution is overridden, and `assignee.kind === 'user'` steps are never re-pinned. An auto-assigned generalist task gets the **Generalist** gezel (gilde template `generalist`, canonical role `generalist`, one per install, reused by template id). The solo-project persona stays the **Builder**.
- **New project shape.** A project nobody chose a shape for (the Meester's `start_project`, the app's New project via `autoMode`) is a crew under a crew lead when the install's default model prefers `stepwise`, and one multirole gezel working alone (usually the Builder) for `generalist` or `outcome`: `resolveNewProjectMode` in [core/src/task-strategy.ts](../../packages/core/src/task-strategy.ts), read through `ChatManager.newProjectMode`. It is stamped on `project.mode` at create and never re-read. The MCP child reads `GEZEL_GENERALIST_KICKOFF=on|off` (`on` = solo). The main gezel is reused, not minted: `ensureMainGezel` in the MCP server, `ensureProjectBuilder` / `ensureProjectVoorman` in the service. Other `POST /api/projects` callers that name no `mode` still get a crew. `resolveGeneralistKickoff` (frontier plus local `medium`) is deprecated and only the phone still reads it.
- **Continuity rules** (`ChatManager.startHandoffSession`): a generalist task continues its one transcript even with a queued send (the re-pin waits for the queue to drain) and whatever the handoff was labelled; a provider/model change opens a fresh session with a `generalist continuity broken` warning; a retry whose transcript ended in a context overflow or compaction-loop halt starts fresh instead of replaying the failure. The runner passes no `capabilityFloor` for generalist tasks.
- **Migration.** `executionDensity` (`flat` ≙ `on`, `scaffold` ≙ `off`) is migrated once by `Store.ensureLayout`; the schema still declares it (a non-strict object would otherwise strip it before the migration saw it). Evals: `--generalist auto|on|off` replaces `--render-mode`.
- **Log marker.** `[tasks] <ref> generalist-mode resolved=<mode> setting=<s> provider=<p> tier=<t>` at create — the eval harness reads it; keep the shape.

## Efficiency mode

A gezel set to Default runs on the person's Default model: that is **Full power**, the default (`config.modelRouting` unset or `off`). **Efficiency** (`'efficiency'`, Settings → Artificial intelligence → "Model use", behind the work-in-progress switch until its eval gate passes) keeps the Default model as the power model and moves only work **marked light** to a lighter model of the same provider. Rules in [core/src/model-efficiency.ts](../../packages/core/src/model-efficiency.ts); contract in [docs/model-fitness.md](../model-fitness.md). `GEZEL_MODEL_ROUTING=off|efficiency` overrides the setting; eval trials pin `off` unless run with `--efficiency on`.

- **Light means marked.** `modelNeed: 'light'` on a craftbook step or book (`'full'` opts a step out), or `modelNeed: 'light'` on a background `oneShotCompletion` (memory extraction, summaries, compaction, lessons, growth proposals, the Meester status, the ambient dashboard). Floors are minimums that bound the pick, never a reason to move: routing on floors put a Builder's game on a 4B beside an idle 26B (2026-11-28). A gezel's own model, a Night Shift override and `consult_<role>` teammates are never moved.
- **The unit that moves owns a conversation.** A stepwise task's light step at dispatch; a one-owner task only when every step is light, decided at create and stamped as `Task.modelRoute` so `auto` reads the strategy for the lighter model; a fanout child inherits or gets its own. Never change a live session's model.
- **The pick.** On this computer, `config.efficientModel[provider]` or the lightest installed model lighter than the Default one and at least `small`, and only one already loaded or fitting beside it with nothing unloaded (chores: loaded only). On Claude and ChatGPT, one step down within a generation among the listed models (Opus to Sonnet, Sonnet to Haiku, Sol to Luna); effort clamped to the lighter model.
- **One try.** A non-converging gate rejection, a failed turn, or a person's Try again hands the work back to the Default model in a fresh session (`modelRoute.releasedAt`, history `task.route.released`). Never feed a route to tier collapse.

## Task strategies and book contracts

`Task.strategy` is `stepwise`, `generalist` or `outcome`, resolved once at create from `CreateTaskRequest.strategy` → `executionMode` → `config.taskStrategy` → an explicit `generalistMode` → the owner's model's measured strategy (catalog or gezel `tuning.taskStrategy`, or `HOSTED_MODEL_TASK_STRATEGIES` for a hosted model, keyed by provider and model; read for the model that will actually run the task) → the provider default ([core/src/task-strategy.ts](../../packages/core/src/task-strategy.ts)). `auto` picks outcome for a model measured on it and, without the recipe, for any unmeasured model on device or on a hosted frontier provider (since 2026-11-10, after Sonnet 5.5 and GPT-6.1 Sol); a book that cannot render as an outcome falls back to `generalistMode`'s task rule. **Outcome is generalist execution plus an outcome render** (`craftbook.renderedAs: 'outcome'`): one terminal step gated only by the book's `contract`, the recipe shown as advice, the original steps kept in `sourceSteps` for the tool surface (read through `taskSurfaceSteps`), and synchronous `consult_<role>` teammates. So `executionMode` stays two-valued; branch on `isOutcomeTask` only where outcome must differ. Teammates go through `POST /api/projects/:id/tasks/:num/teammates`, never the coordinator routes, and run as consultations stamped `subagentFor`: credited to the task's evidence, never a task session, refused any task move. A book's **`contract`** (goal, deliverables, criteria, grounding; [schemas/craftbook-contract.ts](../../packages/core/src/schemas/craftbook-contract.ts)) is the same bar under every strategy: a `### Task contract` prompt block for all, the outcome gate, and the terminal step's completion gate for stepwise/generalist (`withTerminalContractGate`, looping back to the producing step). Contract checks read evidence task-wide (`window: 'task'`), and a grounded contract turns factual writing on for whoever holds the work. **A contract judges the result, never the process** (`contractLintProblems`). `claimsGrounded` checks that every number, date and quote in a cited sentence appears in its cited source. An outcome task gets one review after its contract checks pass only when `resolveOutcomeReview` finds all four: `config.taskReview` not `off`, the outcome strategy, a book whose work suits one (`contractSuitsReview`: reports, documents and specs, not code or data), and an owner model measured to gain from it (`tuning.taskStrategy.review`). A `fresh` review is the owner itself in a new read-only session (`ChatSession.reviewFocus`, `askFreshEyes`): told only not to edit, a fresh reviewer changed the project in every bug-fix trial. A review never turns passing work into a paused task: when the revision fails its checks with the gate about to pause, `finishOnPreReviewWork` restores the copy from before the review and finishes on it if it still passes. Contract in [docs/task-strategies.md](../task-strategies.md).

## Plans made from other plans, and from tasks

**A new plan never takes the place of one already there.** Its id comes from its name, so a name used twice wrote over the first plan, and every name without a Latin letter gave the same id. Creating, copying and exporting all save through `saveNewPlan` ([craftbook/new-plan.ts](../../packages/service/src/craftbook/new-plan.ts)), which adds `-2` and up and counts the catalog's ids as taken, because a person's plan hides the catalog plan it shares an id with. Only `POST /api/craftbooks` with an `id` of the caller's choosing refuses instead (409). A document's own `id` is a starting point: when a plan has it, the answer carries `existingId`, so whoever meant to change that plan hears that this made another one.

**A copy** is made by the service from the saved plan (`POST /api/craftbooks/:id/copy`), never rebuilt from a list of fields. Both screens that offered a copy listed the fields they knew of, so 285 of the 301 catalog plans lost the inputs they ask for, and a copy of `careful-mode` lost the hook that does the guarding. A copy leaves out only the plan's `command`, which one plan alone can answer to, and its samples, whose files stay in the catalog. A new field on `CraftbookSchema` also needs a place in [craftbook-store.ts](../../packages/service/src/fs/craftbook-store.ts); [store.craftbook-roundtrip.test.ts](../../packages/service/src/fs/store.craftbook-roundtrip.test.ts) fails until you say whether it is stored.

**A plan exported from a task** is the task's own copy with the launch undone ([tasks/export-craftbook.ts](../../packages/service/src/tasks/export-craftbook.ts)). A launch writes the person's answers, the task's folder and the contract's checks into the steps, folds the plan into one step for an outcome run, and a run writes in the gezels it picked. Text nobody edited since gets its `{{tokens}}` back from the plan the task was launched from; everything else is carried over whole. An input that only an edited step used is left out and reported. Anything new that a launch stamps on a step has to be undone there too. A whole-plan rewrite of a task goes through `snapshotCraftbookForTask`, the launch's own field list: a second list in `replaceCraftbook` had dropped the contract, inputs and fan-out from a task whenever one step was rewritten.

**A gezel never pre-approves tools.** `autoAllow` is read live from the running task, so a gezel that could write it would approve its own next call. Gezels may not copy a plan; an export of theirs loses its `autoAllow` marks; and `addedPreApprovalErrors` ([craftbook/auto-allow.ts](../../packages/service/src/craftbook/auto-allow.ts)) refuses a document that adds one, on a saved plan, on a running task and in the Inspector's rewrite. One the person already gave may stay.

**A plan in the project folder pre-approves nothing until the person confirms it.** `<workspace>/.gezel/craftbooks/` is a folder gezels write to with their ordinary file tools, and one can arrive with somebody else's repository, so the checks above never see such a plan. [craftbook/plan-approvals.ts](../../packages/service/src/craftbook/plan-approvals.ts) owns the rule: `makeCraftbookResolver` and the copy route drop every unconfirmed `autoAllow`, so take a project plan for a launch through the resolver, never through `Store.getProjectCraftbook`. A launch files one `plan-tools-approval` card and does not wait. The answer is bound to the project, the plan's id and the exact toolsets listed (a changed source or version asks again), and is kept in `plan-approvals.json` in the project's private folder. The running task picks it up through `preApprovedToolsets`, and so does its fan-out. Later edits to the plan's steps do not ask again, as with a plan of the person's own.

**A pre-approval is matched by server and tool, never by tool name alone.** Claude Code asks about `mcp__<server>__<tool>`. The check compared that with the bare names in the toolset's manifest, so no pre-approval had ever taken effect there and every call was asked about. Dropping the prefix instead would let any server through that offers a tool of the same name. `preApprovesServerTool` ([craftbook/auto-allow.ts](../../packages/service/src/craftbook/auto-allow.ts)) uses the ids the live session was built with, because a toolset runs as `<id>-2` when another server has its name. A test for this needs a real session with the toolset installed; a session record written to disk has no servers.

**A few tools are never pre-approved.** A plan pre-approves a toolset whole, so Pull request review, which only needs to read, would have let Claude Code merge, push files and create repositories unasked. `NEVER_PRE_APPROVED` in [craftbook/auto-allow.ts](../../packages/service/src/craftbook/auto-allow.ts) leaves such tools out by toolset. When a toolset in the catalog gains one, add it there; for `github`, a test that reads the shipped catalog fails until you decide.

## Craftbooks on the phone

The phone runs a craftbook when it has every tool, script and gate check the
book uses. That verdict has one owner, `craftbookHostGap`
([core runtime/craftbook-host-gap.ts](../../packages/core/src/runtime/craftbook-host-gap.ts)):
the phone build bundles runnable books whole and the rest as summaries with a
plain `unavailableReason`, which every launcher shows on a disabled card
rather than hiding the book. The parts both hosts must agree on live once in
core: the step's turn steering (`stepTurnSteering` — the step the loop's
correctives name, an exact-action step's terminal tool and request shape),
the mid-turn deliverable check (`completionGateWorkspaceFiles`), the chat
launch's dedupe key (`chatLaunchInvocationKeyAsync`, pinned equal to the
desktop's by `chat-launch-key.test.ts`), and the start card
(`craftbookStartCardForTask`). Fanout, `branches`, `requireChange` and
desktop-only gates are still gaps there, reported by the same function.

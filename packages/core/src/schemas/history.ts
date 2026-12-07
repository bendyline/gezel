import { z } from 'zod';
import { ProviderNameSchema } from './gezel.js';

/**
 * The audit log. Explicit events (gezel + project + tool + document) are
 * append-logged as they happen. Session entries are derived at query time
 * from the existing ChatSession records on disk — no duplicate storage.
 */

const HistoryEventKinds = [
  'gezel.created',
  'gezel.deleted',
  'gezel.renamed',
  'gezel.settings.updated',
  'gezel.about.generated',
  'icon.generated',
  'icon.reverted',
  /** The gezel's poppetje was generated, replaced, or rerolled. */
  'poppetje.generated',
  'poppetje.updated',
  'poppetje.rerolled',
  'project.created',
  /**
   * A project was created (or adopted) for a folder gezel inferred from a
   * document path or a first-run pick. `details` carries
   * `{ matchedBy, root, source, created, wellKnownKind? }`.
   */
  'project.inferred',
  'project.deleted',
  'project.updated',
  /**
   * The project moved to another version of its app (project type), on its
   * own or with the person's OK. `details` carries
   * `{ typeId, typeName, fromVersion, toVersion, automatic }`.
   */
  'project.type.updated',
  'project.about.updated',
  'project.mission.updated',
  'project.voorman.changed',
  /**
   * A gezel was added to a project's roster — either explicitly via
   * `add_gezel_to_project` / the HTTP roster endpoint, or implicitly
   * the first time the gezel was set as voorman, started a session
   * scoped to the project, was pinged via `message_gezel`/`ask_gezel`,
   * or was assigned to a task in the project. `details.source` carries
   * which path triggered the join.
   */
  'project.gezel.joined',
  /**
   * A gezel was removed from a project's roster. Manual only —
   * removing via tool/UI doesn't tear down their existing sessions
   * or task assignments, just drops them from the membership list.
   */
  'project.gezel.left',
  /**
   * A suggested-work item (role- or project-type-recommended recurring
   * craftbook) was enabled/disabled via the toggle surface. `details`
   * carries `{ key, craftbookId, runMode, taskRef }`.
   */
  'project.suggested-work.enabled',
  'project.suggested-work.disabled',
  /** A project property changed. `details` carries `{ id, value }` per entry. */
  'project.properties.updated',
  /**
   * A report's embedded action request was fired (task created / edit
   * pack applied) or dismissed by the user. `details` carries
   * `{ reportPath, actionId, kind, state?, taskRef?, targetProjectId? }`.
   */
  'report.action.fired',
  'report.action.dismissed',
  'project.status.changed',
  'project.nudge.sent',
  'project.github.linked',
  'project.github.unlinked',
  'project.github.synced',
  'project.review.requested',
  'project.review.settled',
  'project.diffpack.sealed',
  'project.diffpack.applied',
  'project.diffpack.dismissed',
  'project.connector.bound',
  'project.connector.unbound',
  'project.connector.synced',
  /** A binding moved to a newer compatible version of its connector type. */
  'project.connector.updated',
  /** The person let cloud models read a connection's data, or stopped it. */
  'project.connector.cloud.allowed',
  'project.connector.cloud.stopped',
  /** A device connector (camera) was paused, resumed, or stopped by emergency stop. */
  'project.connector.paused',
  'project.connector.resumed',
  /**
   * A gezel opened a signed-in site to act on it, and a request a page sent
   * while it acted was allowed or declined by the person (ADR 0037).
   * `{ bindingId, host, method?, url?, sessionId }`.
   */
  'project.connector.acting.opened',
  'project.connector.acting.allowed',
  'project.connector.acting.declined',
  /**
   * A lookout matched and its actions ran (`fired`), or matched but every
   * action was held by a gate (`held`). `details` carries
   * `{ lookoutId, firingId, bindingId, episodeId, outcomes }`.
   */
  'lookout.fired',
  'lookout.held',
  /** A lookout was created, proposed, approved, edited, paused, or removed. */
  'lookout.changed',
  'document.created',
  'document.folder.created',
  'document.updated',
  'document.renamed',
  'document.deleted',
  'workspace.write',
  'workspace.delete',
  'workspace.mkdir',
  'workspace.move',
  'workspace.copy',
  'workspace.npm.installed',
  'workspace.npm.declined',
  'workspace.script.run',
  'workspace.script.declined',
  'workspace.npx.run',
  'workspace.npx.declined',
  /**
   * The user typed a command into the in-chat terminal and it ran. Distinct
   * from `workspace.script.run` / `workspace.npx.run`, which fire when a
   * gezel invokes those tools via MCP — `terminal.command.run` always
   * carries `details.source: 'user-terminal'` so the audit log
   * distinguishes "user typed this" from "gezel called this".
   */
  'terminal.command.run',
  'workspace.allow-writes.changed',
  'tool.called',
  /**
   * A project-type page invoked one of its declared `pages.tools` through
   * the first-party page-invoke route. `details` carries `{ tool, script,
   * runId, status }`.
   */
  'page.tool.invoked',
  /**
   * A page-invoked tool's declared reaction summoned a gezel turn.
   * `details` carries `{ tool, gezelId, sessionId, runId }`.
   */
  'page.reaction.sent',
  /**
   * A craftbook PreToolUse / PostToolUse hook returned a decision. The
   * `details` payload carries `{ phase, tool, decision, message?,
   * craftbookId, hookLabel? }`. Always written; the bridge emits one
   * event per hook that fired (so a deny from hook A is auditable
   * even if hook B would have allowed).
   */
  'tool.gated',
  /**
   * Accounts that sign in on network-facing surfaces (ADR 0029). `details`
   * carries `{ accountId, name }`; never a password or a session token.
   * `account.sign-in.failed` is rate-limited and carries the attempted name
   * and the address it came from.
   */
  'account.created',
  'account.updated',
  'account.disabled',
  'account.enabled',
  'account.removed',
  'account.password.changed',
  'account.signed-in',
  'account.signed-out',
  'account.sign-in.failed',
  'meester.changed',
  'klerk.changed',
  'boekwachter.changed',
  'keurmeester.changed',
  /**
   * A newer gilde content release was activated by the live-update
   * mechanism (opt-in). `details` carries
   * `{ previousVersion, version, trigger }` — `previousVersion` is the
   * bundled pin when this is the first live activation.
   */
  'gilde.updated',
  /**
   * An AI App (.gezapp) was installed or upgraded through the global
   * management surface. `details` carries
   * `{ appId, version, previousVersion?, alreadyPresent }`.
   */
  'ai-app.installed',
  /** `details` carries `{ appId, version, removedVersions, keptVersions }`. */
  'ai-app.removed',
  'ai-app.enabled',
  'ai-app.disabled',
  /**
   * A model server was added, changed or removed (Settings → Model servers).
   * `details` carries `{ serverId, changed?: string[] }`; a change to
   * "Restrict personal or cloud data" names `restrictPersonalData` in
   * `changed` and states the new choice in the summary. Never the key.
   */
  'model-server.added',
  'model-server.changed',
  'model-server.removed',
  /**
   * An installed AI App was applied to a project. `details` carries
   * `{ appId, version }`; the project association rides `projectId`.
   */
  'ai-app.applied',
  /**
   * An app-serve site started/stopped serving a project's AI App as a
   * shareable mini-site. `details` carries `{ siteId, typeId?, port?, chat? }`.
   */
  'app-serve.started',
  'app-serve.stopped',
  /**
   * A third-party app completed a chat turn through the public
   * OpenAI-compatible surface (`/v1/responses`, `/v1/chat/completions`), an
   * app turn (`/v1/turns`, `surface: 'turns'`, with its `finishReason`), or
   * the Ollama facade/emulation. `details` carries `{ appId, surface, model,
   * provider, inputTokens?, outputTokens? }` — `appId` is
   * `'unauthenticated'` for the no-auth Ollama emulation listener.
   */
  'v1.chat.completion',
  /**
   * Gezel refused a tool call before it ran because it named a cloud
   * metadata service, a link-local address, a data-drop or tunnel host, or a
   * Linux namespace tool (core `security/egress-indicators.ts`). `details`
   * carries `{ tool, surface, indicators: [{ kind, match }], sessionId?,
   * appId? }`; `surface` is where the call was stopped: `gezel-tool`,
   * `mcp-toolset`, `openai`, `responses`, or `ollama`.
   */
  'security.tool-call-blocked',
  /**
   * A Keurmeester consult produced a verdict. `details` carries
   * `{ caseId, trigger, failureClass, action, applied, taskRef?, stepId? }`
   * — the full case record (prompt sizes, signals, debug payloads)
   * lives in `~/.gezel/keurmeester/cases/`, keyed by the same caseId.
   */
  'keurmeester.intervention',
  'keurmeester.digest.generated',
  /**
   * A Night Shift window closed. `details` carries `{ windowKey, ran,
   * reason?, startedAt?, endedAt?, tasksCompleted, reports, proposals }`;
   * `reason` says why a window that produced nothing produced nothing.
   */
  'night-shift.window-settled',
  'task.created',
  'task.activated',
  'task.updated',
  'task.status.changed',
  'task.assignee.changed',
  'task.step.added',
  'task.step.activated',
  'task.step.completed',
  // Idle step supervisor: re-poked a silently-stalled assignee, or paused
  // the task after the re-drive budget ran out. See TaskScheduler.sweepStuckSteps.
  'task.step.redriven',
  'task.step.stalled',
  // A step gate evaluated a deliverable — approve or reject. Carries the
  // craftbook join key (details.bookCatalogId) so per-book held/approve
  // rates (never-fires vs always-holds) are aggregable, plus the failing
  // check kinds for calibration. Emitted once per real evaluation; damped
  // byte-identical replays do not emit.
  'task.step.gated',
  // Efficiency mode ran a light step on a lighter model than the Default
  // one (core model-efficiency.ts). Details carry `{ ref, stepId, gezelId,
  // provider, model, tier?, capabilityFloor?, reason, defaultModel? }`.
  // A whole task moved at create says so on `task.created` instead.
  'task.step.routed',
  // Light work went back to the Default model after its one try: a failed
  // check or a person's Retry. Details carry `{ ref, stepId?, provider,
  // model, reason }`; no `stepId` means the whole task's route.
  'task.route.released',
  // The single-channel kickoff: a task's entry step was enqueued for
  // handoff dispatch right after create (dispatchEntry flag or the
  // command launcher). Details carry `{ ref, stepId, gezelId }`. This
  // replaced the old separate chat-notify — the kickoff story the
  // `gezel.messaged` event used to tell.
  'task.entry.dispatched',
  // The tier-collapse pass rendered a task's embedded craftbook for a
  // small executor tier at handoff dispatch (D3): steps merged to a
  // ≤3-step linear chain, gates carried verbatim. Details:
  // `{ ref, fromSteps, toSteps, tier }`.
  'task.craftbook.tier-collapsed',
  'task.tick',
  'task.canceled',
  'task.instance.spawned',
  'task.fanout.materialized',
  'tasknote.appended',
  'tasknote.updated',
  'tasknote.deleted',
  'task.about.updated',
  'task.step.updated',
  'task.step.removed',
  'task.craftbook.reordered',
  'task.craftbook.updated',
  'craftbook.created',
  'craftbook.updated',
  'craftbook.deleted',
  'toolset.config.updated',
  'config.credential.updated',
  'config.engagementMode.changed',
  'memory.auto-recalled',
  /** Per-turn indexed context injected on the user-message channel. */
  'retrieval.context-injected',
  /**
   * A session's system prompt, sized by section, logged once per distinct
   * prompt. Sizes only; the text itself is kept only in debug mode.
   */
  'prompt.compiled',
  'memory.auto-summarized',
  /**
   * A conversation read into memory that saved something, or failed to be
   * read; details carry `{ sessionId, trigger, outcome, saved, duplicates }`.
   * A read that found nothing worth keeping only stamps the session.
   */
  'memory.extracted',
  'memory.compacted',
  'memory.lessons-updated',
  'project.digest.generated',
  /**
   * The boekwachter review sweep DRAINED for a project — every eligible file
   * is reviewed under the current content/rubrics. Emitted once per content
   * wave (on the pending→0 transition), never per file; details carry
   * `{ files, issues, model }`.
   */
  'project.index.reviewed',
  /**
   * Verdicts on BW issues (fixed, not a bug, confirmed, …) from the person, a
   * gezel or an outside app. One event per call, never per issue; details
   * carry `{ by, refs, counts, applied, refused }`.
   */
  'project.issue.verdicts',
  'meester.status.generated',
  'meester.dashboard.generated',
  'gezel.level.up',
  'gezel.trait.adopted',
  'gezel.trait.removed',
  'gezel.tuning.adjusted',
  'chat.compacted',
  'gezel.messaged',
  /**
   * The target gezel's turn for a `messageGezel` (or scheduler-driven
   * ambient nudge) completed without throwing — the message reached the
   * target and produced a response. Pair with `gezel.messaged` to
   * audit which Meester pings actually got the voorman talking.
   */
  'gezel.message.delivered',
  /**
   * The target gezel's turn for a `messageGezel` rejected — the queue
   * stayed busy past the retry window, the provider errored, etc. The
   * message was logged via `gezel.messaged` but never produced a turn
   * the user can read.
   */
  'gezel.message.delivery_failed',
  'gezel.reply.dropped',
  'chat.mention.fanout',
  'render.generated',
  'user.question.asked',
  'user.question.answered',
  'debug.bridge.failed',
  'channel.configured',
  'channel.message.sent',
  'channel.message.failed',
  /**
   * Sandbox mode denied a Copilot SDK built-in tool call (bash, web_fetch,
   * file edit, etc.). Recovers the audit trail for tools the Copilot CLI
   * normally runs inside its subprocess and hides from us.
   */
  'copilot.builtin.denied',
  /**
   * A named credential (e.g. `github.token`) was resolved by the
   * CredentialRegistry for a script run or MCP tool invocation. Emit
   * enough detail for "what has this token been used for?" audits —
   * the credential name, the project that requested it, and the
   * triggering script/session. Never the value.
   */
  'credential.used',
  /**
   * An eval trial was kicked off via the in-app Benchmarks panel (or
   * via the /api/eval/run endpoint directly). `details` carries
   * scenarioId, modelId, and optional imageModelId. Always paired with
   * a later `eval.trial.completed` for the same trialId; orphans here
   * indicate the service died mid-trial.
   */
  'eval.trial.started',
  /**
   * An eval trial finished — pass or fail. `details` carries the full
   * `TrialOutcome` (trialId, durationMs, success, failureMode, etc.).
   * Used by the Benchmarks history view + future regression detector.
   */
  'eval.trial.completed',
  /**
   * Knowledge catalogs (.gezk) in THIS user's registry. `details` carries
   * `{ publisherId, catalogId, version, source, storageScope }` (plus
   * `previousVersion` on an update and `error` on a failure).
   */
  'knowledge.catalog.installed',
  'knowledge.catalog.updated',
  'knowledge.catalog.enabled',
  'knowledge.catalog.disabled',
  'knowledge.catalog.removed',
  'knowledge.catalog.install_failed',
] as const;
/**
 * Named so the declarations that embed a history kind (every history event,
 * craftbook test expectation and response that carries one) print this name
 * rather than every kind again. They held nine copies, against the package's
 * size budget.
 */
export interface HistoryEventKindZodSchema
  extends z.ZodEnum<z.core.util.ToEnum<(typeof HistoryEventKinds)[number]>> {}
export const HistoryEventKindSchema: HistoryEventKindZodSchema = z.enum(HistoryEventKinds);
export type HistoryEventKind = z.infer<typeof HistoryEventKindSchema>;

export const HistoryEventSchema = z.object({
  id: z.string(),
  at: z.string(),
  kind: HistoryEventKindSchema,
  projectId: z.string().optional(),
  gezelId: z.string().optional(),
  summary: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
  /**
   * The signed-in account whose request caused this event (ADR 0029). Absent
   * for the owner's own app, the CLI, gezels and background work.
   */
  by: z.object({ accountId: z.string(), name: z.string() }).optional(),
});
export type HistoryEvent = z.infer<typeof HistoryEventSchema>;

export const HistorySessionEntrySchema = z.object({
  entryType: z.literal('session'),
  id: z.string(),
  gezelId: z.string(),
  projectId: z.string(),
  title: z.string(),
  createdAt: z.string(),
  lastActivityAt: z.string(),
  messageCount: z.number(),
  durationMs: z.number(),
  providerName: ProviderNameSchema,
  model: z.string().optional(),
  archived: z.boolean().optional(),
});
export type HistorySessionEntry = z.infer<typeof HistorySessionEntrySchema>;

export const HistoryEventEntrySchema = HistoryEventSchema.extend({
  entryType: z.literal('event'),
});

export const HistoryEntrySchema = z.discriminatedUnion('entryType', [
  HistoryEventEntrySchema,
  HistorySessionEntrySchema,
]);
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

/**
 * Events a person would recognize as something that happened to their work:
 * a project or document changing, a task starting or settling, a question,
 * a proposal or report ready. Everything else (tool calls, prompts, workspace
 * writes, crew messages, routing) is the machine room — still logged, shown
 * in debug mode and through an explicit kind filter.
 *
 * Level-ups stay out: with social mode off nothing may show growth, and the
 * log has no way to know which register the viewer is in.
 */
export const PERSON_FACING_HISTORY_KINDS: ReadonlySet<HistoryEventKind> = new Set<HistoryEventKind>(
  [
    'gezel.created',
    'gezel.deleted',
    'gezel.renamed',
    'gezel.settings.updated',
    'project.created',
    'project.inferred',
    'project.deleted',
    'project.updated',
    'project.type.updated',
    'project.about.updated',
    'project.mission.updated',
    'project.voorman.changed',
    'project.suggested-work.enabled',
    'project.suggested-work.disabled',
    'project.status.changed',
    'project.github.linked',
    'project.github.unlinked',
    'project.review.requested',
    'project.review.settled',
    'project.diffpack.sealed',
    'project.diffpack.applied',
    'project.diffpack.dismissed',
    'project.connector.bound',
    'project.connector.unbound',
    'project.connector.updated',
    'project.connector.cloud.allowed',
    'project.connector.cloud.stopped',
    'project.connector.paused',
    'project.connector.resumed',
    'project.connector.acting.opened',
    'project.connector.acting.allowed',
    'project.connector.acting.declined',
    'project.digest.generated',
    'report.action.fired',
    'report.action.dismissed',
    'lookout.fired',
    'lookout.changed',
    'document.created',
    'document.folder.created',
    'document.updated',
    'document.renamed',
    'document.deleted',
    'account.created',
    'account.disabled',
    'account.enabled',
    'account.removed',
    'account.password.changed',
    'meester.changed',
    'ai-app.installed',
    'ai-app.removed',
    'ai-app.applied',
    'model-server.added',
    'model-server.changed',
    'model-server.removed',
    'app-serve.started',
    'app-serve.stopped',
    'night-shift.window-settled',
    'task.created',
    'task.status.changed',
    'task.canceled',
    'render.generated',
    'user.question.asked',
    'user.question.answered',
    'knowledge.catalog.installed',
    'knowledge.catalog.removed',
    'knowledge.catalog.enabled',
    'knowledge.catalog.disabled',
  ],
);

export const HistoryFilterSchema = z.object({
  projectId: z.string().optional(),
  gezelId: z.string().optional(),
  kinds: z.array(HistoryEventKindSchema).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  q: z.string().optional(),
  limit: z.number().int().positive().optional(),
  include: z.enum(['events', 'entries']).optional(),
  /**
   * `person` keeps only `PERSON_FACING_HISTORY_KINDS` and the threads a
   * person had, not the step sessions a task's crew worked in. Unlike
   * `kinds`, it keeps session entries.
   */
  audience: z.enum(['person']).optional(),
});
export type HistoryFilter = z.infer<typeof HistoryFilterSchema>;

export const ListHistoryResponseSchema = z.object({
  entries: z.array(HistoryEntrySchema),
});
export type ListHistoryResponse = z.infer<typeof ListHistoryResponseSchema>;

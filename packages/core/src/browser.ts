/** Shared product exports with no Node host dependencies. */
export * from './schemas/index.js';
export * from './recording/distill.js';
export * from './filemap/index.js';
export * from './filegraph/index.js';
export * from './code-intel/compose.js';
export * from './scripts/source-split.js';
export * from './chat-model-aliases.js';
export * from './project-local-id.js';
export * from './markdown/index.js';
export * from './fonts.js';
export * from './engagement.js';
export * from './chat-context.js';
export * from './context-notices.js';
export * from './context-policy.js';
export * from './activity.js';
export * from './backup-policy.js';
export * from './entity-id.js';
export * from './path-rules.js';
export * from './night-shift.js';
export * from './first-use.js';
export * from './first-projects.js';
export * from './interests/index.js';
export * from './phrase-index.js';
export * from './scheduled-run.js';
export * from './session-scope.js';
export * from './tool-cards.js';
export * from './project-properties.js';
export * from './project-icons.js';
export * from './search-ranking.js';
export * from './media-label.js';
export * from './shared-project.js';
export * from './file-type.js';
export * from './folder-kind.js';
export * from './project-views.js';
export * from './issue-triage/verdicts.js';
export * from './issue-triage/handoff.js';
export * from './summary-lead.js';
export { forbiddenFolderPlainName } from './project-inference/forbidden-names.js';
export * from './inferred-project.js';
export * from './growth-cosmetics.js';
export * from './growth/index.js';
export * from './security/policy.js';
export * from './app-endpoints.js';
export * from './security/package-scripts.js';
export * from './security/egress-indicators.js';
export * from './gezel-display.js';
export * from './task-handoff-note.js';
export * from './external-gezel-model.js';
export * from './github-urls.js';
export * from './github-pr-selection.js';
export * from './log.js';
export * from './error-report.js';
export * from './turn-cancel.js';
export * from './process-errors.js';
export * from './keyed-lock.js';
export * from './redact.js';
export * from './ollama-models.js';
export * from './model-fit.js';
export * from './model-import/index.js';
export {
  LLAMA_CPP_ARCHITECTURES,
  LLAMA_CPP_GGUF_SUPPORT_COMMIT,
  LLAMA_CPP_GGUF_SUPPORT_TAG,
  LLAMA_CPP_REMOVED_TENSOR_TYPES,
  LLAMA_CPP_TENSOR_TYPES,
} from './native/llama-cpp-gguf-support.js';
export {
  MLX_MODEL_TYPES,
  MLX_MODEL_TYPE_ALIASES,
  MLX_VLM_SUPPORT_VERSION,
  OMLX_MODEL_TYPES,
  OMLX_SUPPORT_VERSION,
} from './native/mlx-model-support.js';
export * from './llama-cpp-launch.js';
export * from './llama-cpp-backend-exclusion.js';
export * from './llama-cpp-spec.js';
export * from './tuning-apply.js';
export * from './tuning-resolve.js';
export * from './model-attribution.js';
export * from './model-quantization.js';
export * from './fitness-badge.js';
export * from './recommendation.js';
export * from './media-memory.js';
export * from './media-memory-coefficients.js';
export * from './video-geometry.js';
export * from './video-size.js';
export * from './format-usd.js';
export * from './image-size.js';
export * from './image-model-choice.js';
export * from './video-model-choice.js';
export * from './image-lora-choice.js';
export * from './image-prompting.js';
export * from './image-cues.js';
export * from './prompt-assist.js';
export * from './retrieval-budget.js';
export * from './tool-names.js';
export * from './file-refs.js';
export * from './names.js';
export * from './voices.js';
export * from './poppetje/index.js';
export * from './project-types/taxonomy.js';
export * from './project-holds-code.js';
export * from './project-types/composition.js';
export * from './project-types/upgrade.js';
export * from './app-subject.js';
export * from './project-types/brief-route.js';
export * from './project-types/script-tool-args.js';
export * from './project-types/page-api-shim.js';
export * from './project-types/page-components.js';
export * from './json-schema/validate.js';
export * from './roles/index.js';
export * from './accounts/index.js';
export * from './deliverable.js';
export * from './task-owned-paths.js';
export * from './task-deliverable.js';
export * from './task-person-name.js';
export * from './save-copy-name.js';
export * from './request-track/identity.js';
export * from './request-track/stage.js';
export * from './request-track/eta.js';
export * from './trajectory/atif.js';
export * from './request-track/duration-seeds.js';
export * from './request-track/resolve.js';
export * from './request-track/title.js';
export * from './binary-document.js';
export * from './molen-document.js';
export * from './yaml-valid.js';
export * from './scorecard/index.js';
export * from './device-safety.js';
export * from './toolset-trust.js';
export * from './craftbook-categories.js';
export * from './catalog-ground.js';
export * from './craftbook-collapse.js';
export * from './craftbook-checkup.js';
export * from './craftbook-contract-lint.js';
export * from './craftbook-doc.js';
export * from './craftbook-focus.js';
export * from './skills/index.js';
export * from './generalist-mode.js';
export * from './task-strategy.js';
export * from './model-efficiency.js';
export * from './craftbook-outcome.js';
export * from './work-routing/index.js';
export * from './plan/plan-document.js';
export * from './mentions.js';
export * from './pnpm-invocation.js';
export * from './net-retry.js';
export * from './suspend-clock.js';
export * from './gezel-version.js';
export * from './outside-in-paths.js';
export * from './prompt-drafts.js';
export * from './prompt/provider-capabilities.js';
export * from './prompt-clock.js';
export * from './shadow-paths.js';
export * from './thread-title.js';
export * from './catalog-work-in-progress.js';
export * from './distribution/profile.js';

/**
 * The package version is embedded into health responses and logs so clients
 * can surface it in the UI.
 *
 * Typed `string` rather than the literal: a release build stamps this and
 * `GEZEL_CONTENT_COMPAT` into the compiled output only
 * (scripts/core-version-stamp.mjs), so the declarations must not promise '0.0.0'.
 */
export const GEZEL_VERSION: string = '0.0.0';

export * from './api-compat.js';

/**
 * The date-based line this build sits on, for content compatibility only.
 *
 * `minGezelVersion` floors in gilde are authored as `1.YYDDD` — "any build of
 * that day or later" — so satisfying one is a question about *recency*, not
 * about which release this is. Those happen to be the same thing for the
 * Electron scheme (`1.YYDDD.RUN`) and are entirely different for npm, whose
 * versions are semver and carry no date at all.
 *
 * Comparing floors against `GEZEL_VERSION` therefore broke the npm channel in
 * both directions: `0.1.0` and `1.0.0` sit below every floor ever authored (so
 * floored content silently vanished), while a future `2.0.0` sits above every
 * floor (so content needing a newer build would be served to one that cannot
 * run it — the failure the floor exists to prevent, inverted).
 *
 * Both release paths stamp this from `scripts/calver.mjs`; an unstamped
 * checkout stays `0.0.0`, which `satisfiesMinGezelVersion` treats as a dev
 * build and never gates. Keep it out of anything user-facing —
 * `GEZEL_VERSION` is what `gezel --version` and `/api/health` report.
 */
export const GEZEL_CONTENT_COMPAT: string = '0.0.0';

export { nowIso } from './now-iso.js';

export * from './schemas/runtime-capabilities.js';

export * from './scripts/output.js';
export * from './scripts/errors.js';
export * from './scripts/redact.js';
export * from './scripts/runs.js';
export * from './character/index.js';
export * from './notifications/index.js';
export * from './memory-extraction.js';
export * from './memory-notes.js';
export * from './scripts/memory.js';
export * from './scripts/policy.js';

export * from './preview/modules.js';
export * from './tools/builtin-groups.js';
export * from './tools/coerce.js';
export * from './tools/descriptions.js';
export * from './tools/gezel-tool-descriptions.js';
export * from './tools/harness-profile.js';
export * from './tools/harness-prompts.js';
export * from './tools/receipt.js';
export * from './tools/tool-call-fixtures.js';
export * from './tools/tool-names.js';
export * from './tools/advance-note.js';
export * from './tools/results.js';
export * from './tools/calculation.js';
export * from './tasks/gate-fixtures.js';
export * from './tasks/gate-handoff.js';
export * from './tasks/gate-checks.js';
export * from './grounding/citations.js';
export * from './recognition/digest.js';
export * from './recognition/prompts.js';
export * from './grounding/factual-writing.js';
export * from './tasks/gate-accounting.js';
export * from './tasks/gate-scripts.js';
export * from './tasks/gate-workspace-files.js';
export * from './tasks/prompt-context.js';
export * from './tasks/outcome-review.js';
export * from './tasks/artifact-deliverables.js';
export * from './tasks/inferred-step-inputs.js';
export * from './tasks/status-lead.js';
export * from './tasks/paused-card.js';
export * from './tasks/gate-script-fault.js';
export * from './tasks/step-activation.js';
export * from './tasks/work-time.js';
export * from './tasks/step-turn-steering.js';
export * from './tasks/step-dispatch-seed.js';
export * from './tasks/step-routing.js';
export * from './tasks/schedule-next-run.js';
export * from './tools/access.js';
export * from './tools/assignee-arg.js';
export * from './tools/envelope.js';
export * from './storage-tiers.js';
export { parseXmlFunctionCall, parseXmlFunctionParams } from './tools/xml-function-call.js';
export * from './tools/native-tools.js';
export * from './tools/project-ref.js';
export * from './prompt-footprint.js';
export * from './tools/inputs.js';

export * from './craftbook-output-media.js';
export * from './tools/step-policy.js';

export * from './craftbook-params.js';
export * from './craftbook-inputs.js';
export * from './craftbook-launch.js';
export * from './deep-links.js';
export * from './event-type-filter.js';
export * from './starter-craftbooks.js';
export * from './craftbook-setup.js';
export * from './craftbook-invocation-key.js';
export * from './craftbook-samples.js';
export * from './sync-junk.js';

export * from './question-format.js';
export * from './project-routing.js';
export * from './question-policy.js';

export * from './scripts/predicates.js';
export * from './scripts/task-step.js';
export * from './scripts/provenance.js';

export {
  MATCH_THRESHOLD,
  ROLE_ALIASES as GEZEL_ROLE_MATCH_ALIASES,
  rankCandidates,
  roleTokens,
  scoreCandidate,
} from './gezels/match.js';
export type { MatchCandidate, MatchScore } from './gezels/match.js';
export * from './gezels/templates.js';

export * from './deliverable-paths.js';

export * from './transform/index.js';

export * from './gate-config.js';
export * from './handoff-limits.js';

export * from './workspace-edits.js';
export * from './workspace-edit-error.js';
export * from './task-execution.js';
export * from './run-when.js';
export * from './tools/step-kit.js';

export * from './project-types/page-demo.js';
export * from './project-types/page-demo-stub.js';

export * from './camera/index.js';
export * from './lookouts/index.js';
export * from './web-pages/index.js';
export * from './prompt-connectors/index.js';
export * from './connector-cloud.js';
export * from './model-servers.js';
export * from './connector-corpus.js';

export { documentExportTypes, documentExportMime } from './document-export-types.js';
export * from './result-report.js';
export * from './review-input.js';

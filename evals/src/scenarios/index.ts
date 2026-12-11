import { CRAFTBOOK_AUTHORING_SCENARIOS } from '../craftbooks/authoring/index.ts';
import { craftbookScenarioFromSpec } from '../craftbooks/scenario.ts';
import { runnableGenericCraftbookSpecs } from '../craftbooks/specs.ts';
import type { EvalScenario } from '../types.ts';
import {
  annotatedChatPolicyClosedScenario,
  annotatedChatPolicyScenario,
  annotatedDeckScenarios,
} from './annotated-work.ts';
import { appParityScenarios } from './app-parity.ts';
import { arcadeDeluxeScenario } from './arcade-deluxe.ts';
import { bookstoreOpenapiScenario } from './bookstore-openapi.ts';
import { codebaseEvolutionScenario } from './codebase-evolution.ts';
import {
  compactionRecallToolsScenario,
  compactionRecallToolsUnnamedScenario,
} from './compaction-recall-tools.ts';
import {
  compactionRecallControlScenario,
  compactionRecallNeedlesScenario,
  compactionRecallPressureScenario,
  compactionRecallResummaryScenario,
  compactionRecallSummaryScenario,
} from './compaction-recall.ts';
import { conflictSynthesisScenario } from './conflict-synthesis.ts';
import { constrainedCommsScenario } from './constrained-comms.ts';
import { dataWrangleScenario } from './data-wrangle.ts';
import { dateGroundingScenario } from './date-grounding.ts';
import { decoyResearchScenario } from './decoy-research.ts';
import { docblocksIntegrationScenarios } from './docblocks-integration.ts';
import { docblocksThemeRoundtripScenario } from './docblocks-theme-roundtrip.ts';
import { failingTestsSpecScenario } from './failing-tests-spec.ts';
import { fanoutStoriesScenario } from './fanout-stories.ts';
import { fanoutTallyScenario } from './fanout-tally.ts';
import { fantasyFictionScenario } from './fantasy-fiction.ts';
import { fictionalSdkScenario } from './fictional-sdk.ts';
import { firstProjectScenarios } from './first-projects.ts';
import { fixSquisqBugsScenario } from './fix-squisq-bugs.ts';
import { historicalFictionScenario } from './historical-fiction.ts';
import { incidentPostmortemScenario } from './incident-postmortem.ts';
import { indexBenchScenario } from './index-bench.ts';
import { interfaceContractScenario } from './interface-contract.ts';
import { jobHuntScenario } from './job-hunt.ts';
import { knowledgeBenchScenario } from './knowledge-bench.ts';
import { knowledgeEffectivenessScenarios } from './knowledge-effectiveness.ts';
import { largePrReviewScenario } from './large-pr-review.ts';
import { meesterEndToEndScenarios } from './meester-e2e.ts';
import { meetingFollowupScenario } from './meeting-followup.ts';
import { memoryBenchScenario } from './memory-bench.ts';
import { memoryCaptureNaturalScenario, memoryLoopScenarios } from './memory-loop.ts';
import { memoryTutorFreshScenario, memoryTutorRememberedScenario } from './memory-tutor.ts';
import { nightInTheLifeScenario } from './night-in-the-life.ts';
import { opsRunbookScenario } from './ops-runbook.ts';
import { perfBudgetScenario } from './perf-budget.ts';
import { petShopScenario } from './petshop.ts';
import { photoAlbumScenarios } from './photo-albums.ts';
import { planAndEstimateScenario, plannerFileHandoffScenario } from './plan-and-estimate.ts';
import { powerpointSourceScenarios } from './powerpoint-sources.ts';
import { PRIVATE_SCENARIOS } from './private-scenarios.ts';
import { pullRequestReviewWorkflowScenario } from './pull-request-review-workflow.ts';
import { recordsIntakeScenario } from './records-intake.ts';
import { redlineRevisionScenario } from './redline-revision.ts';
import { researchVerifyT1, researchVerifyT2, researchVerifyT3 } from './research-verify.ts';
import { retrievalBenchScenario } from './retrieval-bench.ts';
import { schemaMigrationScenario } from './schema-migration.ts';
import { selfCorrectionScenario } from './self-correction.ts';
import { squisqBroadRefactorScenario } from './squisq-broad-refactor.ts';
import { squisqCodebaseQaScenario } from './squisq-codebase-qa.ts';
import { squisqReviewScenario } from './squisq-review.ts';
import { staleWorkspaceRescueScenario } from './stale-workspace-rescue.ts';
import { symptomDebugScenario } from './symptom-debug.ts';
import { tankCombatScenario } from './tankcombat.ts';
import { ticTacToeScenario } from './tictactoe.ts';
import { toolRoutingBrowserScenario } from './tool-routing-browser.ts';
import { toolRoutingCraftbookScenario } from './tool-routing-craftbook.ts';
import { toolRoutingFetchUrlScenario } from './tool-routing-fetch-url.ts';
import { toolRoutingFormatScenarios } from './tool-routing-format.ts';
import { toolRoutingImageScenario } from './tool-routing-image.ts';
import { toolRoutingRetrievalScenario } from './tool-routing-retrieval.ts';
import { UNATTENDED_SCENARIOS } from './unattended.ts';
import { wikipediaResearchScenario } from './wikipedia-research-brief.ts';
import { workRoutingScenarios } from './work-routing.ts';

const CRAFTBOOK_SCENARIOS = Object.fromEntries(
  runnableGenericCraftbookSpecs().map((spec) => [spec.scenarioId, craftbookScenarioFromSpec(spec)]),
) as Record<string, EvalScenario>;

export const SCENARIOS: Record<string, EvalScenario> = {
  ...Object.fromEntries(PRIVATE_SCENARIOS.map((scenario) => [scenario.id, scenario])),
  ...Object.fromEntries(docblocksIntegrationScenarios().map((scenario) => [scenario.id, scenario])),
  ...Object.fromEntries(powerpointSourceScenarios().map((scenario) => [scenario.id, scenario])),
  ...Object.fromEntries(photoAlbumScenarios().map((scenario) => [scenario.id, scenario])),
  ...Object.fromEntries(annotatedDeckScenarios().map((scenario) => [scenario.id, scenario])),
  [annotatedChatPolicyScenario.id]: annotatedChatPolicyScenario,
  [annotatedChatPolicyClosedScenario.id]: annotatedChatPolicyClosedScenario,
  // Unattended work as `gezel run --unattended` does it: a Builder alone with
  // its own shell, one request, graded on what the run left (suite unattended).
  ...Object.fromEntries(UNATTENDED_SCENARIOS.map((scenario) => [scenario.id, scenario])),
  // The anchors' source files are hash-pinned (anchored.test.ts), so their
  // Chromium-graded runtime layer is declared here rather than in-file.
  [ticTacToeScenario.id]: { ...ticTacToeScenario, requires: ['chromium'] },
  [petShopScenario.id]: { ...petShopScenario, requires: ['chromium'] },
  [tankCombatScenario.id]: { ...tankCombatScenario, requires: ['chromium'] },
  [toolRoutingImageScenario.id]: toolRoutingImageScenario,
  ...Object.fromEntries(toolRoutingFormatScenarios().map((s) => [s.id, s])),
  ...Object.fromEntries(meesterEndToEndScenarios().map((s) => [s.id, s])),
  ...Object.fromEntries(firstProjectScenarios().map((s) => [s.id, s])),
  // Website demo parity: a real crew lead does what the app demo shows (suite app-parity).
  ...Object.fromEntries(appParityScenarios.map((s) => [s.id, s])),
  // Route probes for the suggest_work / start_work A/B (suite work-routing).
  ...Object.fromEntries(workRoutingScenarios().map((s) => [s.id, s])),
  // Browser primitive probe: no craftbook or real Chromium. A small worker
  // must use the hermetic @playwright/mcp replacement, with successful MCP
  // calls and the real History rail both required by the gate.
  [toolRoutingBrowserScenario.id]: toolRoutingBrowserScenario,
  // Curl-equivalent probe: the model must call Gezel's real built-in
  // fetch_url wrapper, reach the trial's exact-origin HTTPS fixture, and
  // leave both mock-request and History provenance.
  [toolRoutingFetchUrlScenario.id]: toolRoutingFetchUrlScenario,
  // Retrieval-before-file-walking probe: measures the
  // Tier-3 retrieval-first steering + workspace-gestalt behaviors. A/B via
  // forceBehaviors/removeBehaviors on prompt.retrieval-first /
  // prompt.workspace-gestalt.
  [toolRoutingRetrievalScenario.id]: toolRoutingRetrievalScenario,
  // Craftbook-adoption probe for one-off data-transform asks: does the meester
  // route "clean these spreadsheets"
  // through suggest/invoke_craftbook (gated task) instead of raw
  // delegation? A/B via prompt.meester-craftbook-prelude.
  [toolRoutingCraftbookScenario.id]: toolRoutingCraftbookScenario,
  // Theme D2: the six non-code scenario classes from
  // task-completion-strategy Part 4 — constraint-following comms,
  // records precision, structural planning, explicit conflict
  // reconciliation, tiered grounding/citations, and runbook execution
  // with stop-on-anomaly. Graders are the productized
  // @bendyline/gezel/checks functions (one codebase for gates + evals).
  [constrainedCommsScenario.id]: constrainedCommsScenario,
  [recordsIntakeScenario.id]: recordsIntakeScenario,
  [planAndEstimateScenario.id]: planAndEstimateScenario,
  [plannerFileHandoffScenario.id]: plannerFileHandoffScenario,
  [conflictSynthesisScenario.id]: conflictSynthesisScenario,
  [researchVerifyT1.id]: researchVerifyT1,
  [researchVerifyT2.id]: researchVerifyT2,
  [researchVerifyT3.id]: researchVerifyT3,
  // Clock grounding: today's date and a relative weekday, graded against the
  // host clock. Guards the per-turn date line (core/prompt-clock.ts).
  [dateGroundingScenario.id]: dateGroundingScenario,
  // Long-conversation continuity: four facts stated up front, asked for
  // after the early turns were compacted. Five arms on one script (nothing
  // compacted, a summary on demand, a summary of that summary, the window
  // filled until the runtime compacts), so a miss can be laid at the model or at the compaction.
  [compactionRecallControlScenario.id]: compactionRecallControlScenario,
  [compactionRecallSummaryScenario.id]: compactionRecallSummaryScenario,
  [compactionRecallResummaryScenario.id]: compactionRecallResummaryScenario,
  [compactionRecallPressureScenario.id]: compactionRecallPressureScenario,
  [compactionRecallNeedlesScenario.id]: compactionRecallNeedlesScenario,
  // The same question inside one tool loop: eight long files read in a turn.
  [compactionRecallToolsScenario.id]: compactionRecallToolsScenario,
  [compactionRecallToolsUnnamedScenario.id]: compactionRecallToolsUnnamedScenario,
  // Office-shaped source work, hand-authored because each contract is
  // stronger than a generic craftbook `test.json` sidecar can express:
  //   - theme round-trip: cited values must equal what the DocBlocks tools
  //     returned, AND the saved deck must be a real ZIP
  //   - meeting follow-up: per-row register equality with per-row repair
  //     routing across two deliverables
  //   - wikipedia research: three-layer hermeticity whose last layer is a
  //     grader assertion that no live-retrieval tool was called
  [docblocksThemeRoundtripScenario.id]: docblocksThemeRoundtripScenario,
  [meetingFollowupScenario.id]: meetingFollowupScenario,
  [wikipediaResearchScenario.id]: wikipediaResearchScenario,
  [opsRunbookScenario.id]: opsRunbookScenario,
  // The overnight promise end to end: added folders, nothing queued, a real
  // night window, graded on the morning card and untouched folders.
  [nightInTheLifeScenario.id]: nightInTheLifeScenario,
  // Direct index-quality benchmark (no agent): golden-query
  // retrieval before/after enrichment on a pinned squisq corpus. The
  // `index-bench` bin sweeps it across models (= enricher A/B).
  [indexBenchScenario.id]: indexBenchScenario,
  // Knowledge-catalog retrieval benchmark (no agent): golden-query recall +
  // warm explicit-search latency on a catalog compiled with the daemon's
  // own embedder (Phase-4 gate: p95 < 750 ms; injection budgets are
  // CI-guarded in the service suite).
  [knowledgeBenchScenario.id]: knowledgeBenchScenario,
  ...Object.fromEntries(
    knowledgeEffectivenessScenarios().map((scenario) => [scenario.id, scenario]),
  ),
  [retrievalBenchScenario.id]: retrievalBenchScenario,
  // Index-leverage agent probes on the same pinned corpus:
  // a 34-file mechanical rename and a 6-question "where does X live" Q&A.
  // Run warm-vs-cold via the ab-index bin (GEZEL_INDEX_ARM).
  [squisqBroadRefactorScenario.id]: squisqBroadRefactorScenario,
  [squisqCodebaseQaScenario.id]: squisqCodebaseQaScenario,
  [memoryTutorFreshScenario.id]: memoryTutorFreshScenario,
  [memoryTutorRememberedScenario.id]: memoryTutorRememberedScenario,
  // What the automatic memory passes write (no agent), whether taught rules
  // change the next project's work, and whether a conversation is read into
  // memory with nobody asking (suite memory).
  [memoryBenchScenario.id]: memoryBenchScenario,
  ...Object.fromEntries(memoryLoopScenarios.map((s) => [s.id, s])),
  [memoryCaptureNaturalScenario.id]: memoryCaptureNaturalScenario,
  [selfCorrectionScenario.id]: selfCorrectionScenario,
  [squisqReviewScenario.id]: squisqReviewScenario,
  [largePrReviewScenario.id]: largePrReviewScenario,
  [pullRequestReviewWorkflowScenario.id]: pullRequestReviewWorkflowScenario,
  // Three "push-harder" scenarios added — each exercises a
  // capability dimension the legacy trio doesn't cover: multi-file
  // planning + execution, structured-output validation, and dense
  // reading + structured writing. See evals/runs/SESSION-2026-05-29-*
  // for design rationale.
  [schemaMigrationScenario.id]: schemaMigrationScenario,
  [bookstoreOpenapiScenario.id]: bookstoreOpenapiScenario,
  [incidentPostmortemScenario.id]: incidentPostmortemScenario,
  // Deliberately HARD, multi-phase probe: a polished
  // multi-screen arcade game gated on the full title → play → game-over →
  // restart cycle. Unlike the rest of the suite it is NOT expected to be
  // 100% — it exists to give the saturated suite headroom and to A/B the
  // craftbook stack (steered vs GEZEL_DISABLE_CRAFTBOOK_HINT=1 baseline).
  // See docs/craftbook-ab-eval.md.
  [arcadeDeluxeScenario.id]: arcadeDeluxeScenario,
  // Find-and-fix-bugs in an EXISTING codebase: the
  // control arm for the "can a small model plan + execute against a real
  // codebase, and does a consolidated tool surface help?" experiment.
  // Seeds squisq's documented Quality-Audit bug trio. See the
  // toolset-consolidation A/B notes.
  [fixSquisqBugsScenario.id]: fixSquisqBugsScenario,
  // Nine orthogonal scenarios — each targets a
  // capability axis the suite above doesn't measure, designed against
  // the 912-trial failure history. All graders are behavioral/runtime
  // gates with reference-solution tests proving each gate is winnable.
  // See docs/orthogonal-scenarios-2026-06.md for the design rationale.
  [failingTestsSpecScenario.id]: failingTestsSpecScenario, // tests-as-spec inference
  [symptomDebugScenario.id]: symptomDebugScenario, // undocumented-bug debugging
  [staleWorkspaceRescueScenario.id]: staleWorkspaceRescueScenario, // audit-before-act
  [dataWrangleScenario.id]: dataWrangleScenario, // precision ETL
  [perfBudgetScenario.id]: perfBudgetScenario, // algorithmic optimization
  [fictionalSdkScenario.id]: fictionalSdkScenario, // doc-grounding vs priors
  [redlineRevisionScenario.id]: redlineRevisionScenario, // requirement stacking
  [decoyResearchScenario.id]: decoyResearchScenario, // distractor grounding
  [interfaceContractScenario.id]: interfaceContractScenario, // coupled delegation
  [codebaseEvolutionScenario.id]: codebaseEvolutionScenario, // phased codebase evolution + refactor
  // Creative-writing pair: grounded story from a
  // seeded fact sheet about an INVENTED obscure historical figure, and
  // pure invention against a constrained "dragons and castles" brief.
  // Deterministic gates check brief-compliance (fact/element anchors,
  // prose form, dialogue, length); creative QUALITY is the advisory
  // --llm-judge layer via each scenario's `judge` axes (story-checks.ts
  // holds the shared gates).
  [historicalFictionScenario.id]: historicalFictionScenario,
  [fantasyFictionScenario.id]: fantasyFictionScenario,
  // Project-type rails probe: typed create of the bundled Job Hunt type
  // (two-gezel crew, seeded stores, named script-tools), then one coach
  // turn that must persist an application into the workspace pipeline.
  [jobHuntScenario.id]: jobHuntScenario,
  // Hermetic declarative-fanout probes (create-time fanout, no gilde book):
  // one host, N children, a held-then-released host step. Members of the
  // `generalist` suites; cheap enough for local models in both modes.
  [fanoutStoriesScenario.id]: fanoutStoriesScenario,
  [fanoutTallyScenario.id]: fanoutTallyScenario,
  ...CRAFTBOOK_SCENARIOS,
  // Craftbook SELECTION + AUTHORING probes. These were opt-in (runnable by
  // name only) until they became members of the `complex-work` suite —
  // suites.test.ts resolves membership through SCENARIOS, so an opt-in map
  // cannot supply a suite member. They now grow `pnpm eval:all` by design.
  ...CRAFTBOOK_AUTHORING_SCENARIOS,
};

/**
 * The frozen longitudinal anchors (Theme E / E4). These three scenarios'
 * prompts + success criteria must NOT drift — they're the "did anything
 * regress?" signal across model bumps, native-bundle bumps, and framework
 * upgrades (docs/eval-strategy.md). The discipline is "keep anchors
 * frozen; expand by adding": if an anchor's outcome changes, fix the
 * tuning/prompt/framework gap, don't edit the scenario. `anchored.test.ts`
 * makes that structural — a checksum over each anchor's prompt/evidence
 * and its source file, so any edit forces a deliberate hash bump.
 */
export const ANCHORED_SCENARIOS = ['tictactoe', 'petshop', 'tankcombat'] as const;

export function getScenario(id: string): EvalScenario {
  // The authoring scenarios are spread into SCENARIOS above; the second
  // lookup is kept so a future opt-in entry stays runnable by name.
  const scenario = SCENARIOS[id] ?? CRAFTBOOK_AUTHORING_SCENARIOS[id];
  if (!scenario) {
    const known =
      [...Object.keys(SCENARIOS), ...Object.keys(CRAFTBOOK_AUTHORING_SCENARIOS)].join(', ') ||
      '(none)';
    throw new Error(`unknown scenario "${id}". Known scenarios: ${known}`);
  }
  return scenario;
}

export function listScenarios(): EvalScenario[] {
  return Object.values(SCENARIOS);
}

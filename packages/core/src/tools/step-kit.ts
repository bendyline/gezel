/**
 * Step-scoped tool kits (D4): the active step's deliverable class +
 * gate checks determine the tool surface — a "write the report" step
 * needs ~10 tools, not the full ~140-tool bridge. Authored the same
 * deterministic-literal way as `gateChecksFloor`/`gateScriptsForKind`
 * in core/deliverable.ts. Desktop and portable hosts share these pure
 * tool-name sets; host capability and authorization ceilings apply afterwards.
 *
 * The kit narrows the MIDDLE of the surface only — the always-keep
 * floors (step-completion, load-bearing, self-check) are unioned back
 * by the caller (`resolveSessionToolSurface`), so a kit can never
 * strand a step without its completion tools.
 */

import { outputMediaForStep } from '../craftbook-output-media.js';
import type { DeliverableKind } from '../deliverable.js';
import { deliverableKindForStep, isProseDocPath, stepDeliverablePath } from '../deliverable.js';
import type { CraftbookStep } from '../schemas/craftbook.js';
import { normalizeStepGate } from '../schemas/gate.js';
import { normalizeScriptRefs } from '../schemas/script.js';

/**
 * Source-acquisition tools that must survive a Markdown deliverable kit for
 * research work. A research step still writes an ordinary notes/report file,
 * but collapsing it to FILE_CORE turns "research" into model-memory prose.
 *
 * `search` + `read_document` are here because research is not only external.
 * `search` is the one tool covering the shared document library, project and
 * gezel memories, artifacts, and installed knowledge catalogs — the user's
 * own material. Without it a research step would go straight to the open web
 * past whatever notes, briefs, or policies the user already wrote, and the
 * craftbooks that drive these steps ask for "resolvable URL **or exact file
 * path**" citations, so they already expect internal sources to be citable.
 * `read_document` rides along because `search` tells the model to open a
 * shared hit with it; wiring the finder without the opener surfaces
 * documents the step cannot actually read.
 *
 * Note these are the tools a research step may USE. What COUNTS as evidence
 * is the separate per-craftbook `researchEvidence.tools` list, which stays
 * scoped to external acquisition on purpose.
 */
export const RESEARCH_STEP_TOOLS: readonly string[] = [
  'search',
  'knowledge_nearby',
  'knowledge_fields',
  'read_document',
  'web_search',
  'wikipedia_search',
  'wikimedia_image_search',
  'wikipedia_read',
  'fetch_url',
  'browser_find_page_element',
  'run_playwright_script',
];

/**
 * Read/inspect — valid regardless of which drawer receives the result.
 *
 * `read_doc_as_markdown` belongs here beside `read_file` because they are one
 * capability split by file format, not two features. A roster that can open
 * `brief.md` but not `brief.docx` is arbitrary from the model's side, and the
 * craftbooks say so out loud — powerpoint-deck's research step instructs "use
 * `read_doc_as_markdown` for DOCX/PPTX/PDF/XLSX and `read_file` for text or
 * Markdown".
 *
 * Wild-caught on the first binary-source PowerPoint trial: the researcher was
 * handed a .docx `sourcePath`, had no converter on its step roster, fell back
 * to `read_file`, and the whole run unravelled from there — a source packet
 * with no real facts, a deck of invented filler that failed value grounding,
 * and finally a reviewer with nothing real to cite writing the prompt's own
 * `(source: …)` placeholder until the gate plateaued and paused the task.
 * Every downstream symptom had this one missing tool underneath it.
 */
const WORKSPACE_READ_CORE: readonly string[] = [
  'read_file',
  'read_files',
  'read_doc_as_markdown',
  'list_dir',
  'stat',
  'validate',
];

/**
 * Mutate the shipped workspace (or its diffpack overlay).
 *
 * `copy_artifact_to_workspace` is the only NON-TEXT writer here, and that is
 * exactly why it belongs: a binary deliverable — a .pptx, .docx, .pdf, an
 * image — cannot be produced by any of the four text writers, and the books
 * say so ("Never send PowerPoint bytes through text-write tools"). Without it
 * a step whose deliverable is a binary at a workspace path has no tool that
 * can deliver it.
 *
 * Wild-caught on the powerpoint-deck publish step, which converts, previews,
 * and saves the deck into the artifacts drawer correctly and then cannot copy
 * it to the requested workspace `outputPath`. The book even anticipates the
 * absence — "If that tool is missing, record the retained path and exact
 * blocker" — which is what made it invisible: `promptMandatedTools` reads
 * that sentence as an availability fallback and stops treating the tool as
 * mandated, so the runtime drops it and the book's contingency becomes
 * self-fulfilling.
 */
const WORKSPACE_WRITE_CORE: readonly string[] = [
  'write_file',
  'append_to_file',
  'replace_in_file',
  'replace_lines',
  'copy_artifact_to_workspace',
];

const KIND_ADDITIONS: Partial<Record<DeliverableKind, readonly string[]>> = {
  'html-page': ['insert_at_marker'],
  'html-marketing-site': ['insert_at_marker'],
  'html-game': ['insert_at_marker'],
  'html-multiscreen-game': ['insert_at_marker'],
  'data-file': ['derive_file', 'run_nodejs_script', 'make_dir'],
  json: ['derive_file', 'run_nodejs_script'],
  'code-module': ['run_nodejs_script', 'apply_patch', 'make_dir', 'rename'],
  'code-with-tests': ['run_nodejs_script', 'apply_patch', 'make_dir', 'rename'],
  // `render_image` covers deterministic diagrams/charts; `generate_image`
  // covers configured diffusion/image-model output. A fixed-function image
  // generator declares the latter, so dropping it here makes a task-scoped
  // image turn exit successfully without ever invoking its only tool.
  'image-set': ['render_image', 'generate_image', 'make_dir'],
  'audio-file': ['run_nodejs_script'],
};

/**
 * Gate-check-driven additions: what the VALIDATOR demands shapes what
 * the worker must be able to do. `nodeRuns` executes the deliverable →
 * the worker needs the sandbox; grounding checks resolve
 * citations/values against the corpus → the worker needs search.
 */
function gateDrivenAdditions(step: Pick<CraftbookStep, 'gate'>, path: string | null): string[] {
  if (!step.gate) return [];
  const gate = normalizeStepGate(step.gate);
  const proseTarget = path !== null && isProseDocPath(path);
  const out = new Set<string>();
  for (const check of gate.checks ?? []) {
    switch (check.kind) {
      case 'nodeRuns':
        out.add('run_nodejs_script');
        break;
      case 'citationsResolve':
      case 'valueGrounding':
      case 'unsupportedClaims':
        out.add('grep_files');
        out.add('find_files');
        break;
      case 'researchEvidence':
        for (const tool of RESEARCH_STEP_TOOLS) out.add(tool);
        break;
      case 'imageEvidence':
        out.add('read_image_as_base64');
        break;
      // The gate counts only these runners' receipts. The code books name the
      // runner solely in "if it is not among your tools", which reads as a
      // fallback, so without this a repair step could never pass on a local
      // model and told the person to turn on a setting that was already on.
      // The security policy still withholds the runner when package scripts
      // are off: the kit only narrows the roster.
      case 'commandEvidence':
        if (check.script) out.add('run_package_script');
        if (check.bin) out.add('run_npx');
        break;
      case 'corpusCoverage':
        out.add('search');
        out.add('list_artifacts');
        out.add('read_artifact');
        out.add('grep_artifact');
        out.add('grep_files');
        out.add('find_symbol');
        out.add('search_code');
        break;
      case 'corpusBatches':
        out.add('list_artifacts');
        out.add('read_artifact');
        break;
      case 'csvShape':
      case 'recordSchema':
      case 'tableShape':
        // A Markdown table inside a prose report is written, not derived —
        // handing that step the transform kit points it at the wrong verb.
        if (!proseTarget) {
          out.add('derive_file');
          out.add('run_nodejs_script');
        }
        break;
      default:
        break;
    }
  }
  return [...out];
}

/**
 * Tools the step's completion gate needs the worker to have: the tool an
 * evidence check counts (`imageEvidence` → `read_image_as_base64`), and what
 * a validator demands. A narrowed surface must keep them, or the gate can
 * never pass: the repair clamp dropped `read_image_as_base64` from a media
 * review whose gate requires it, and the reviewer refused to finish without
 * seeing the image until the task paused (2026-11-13).
 */
export function gateRequiredTools(
  step: Pick<CraftbookStep, 'gate'>,
  path: string | null = null,
): string[] {
  return gateDrivenAdditions(step, path);
}

export interface StepKit {
  kind: DeliverableKind;
  path: string | null;
  tools: ReadonlySet<string>;
}

/**
 * Artifact reads remain available to workspace-output steps because their
 * declared inputs and research corpus may live there. The WRITE verb is
 * separate: exposing both write channels is exactly what made models put a
 * gated workspace file in the drawer (or an artifact in the workspace).
 * `applyStepToolPolicy` holds the same floor against a group-level
 * `artifacts` denial.
 */
export const ARTIFACT_READ_TOOLS: readonly string[] = [
  'list_artifacts',
  'read_artifact',
  'read_artifacts',
  'grep_artifact',
];
export const ARTIFACT_WRITE_TOOLS: readonly string[] = ['write_artifact', 'replace_in_artifact'];

/** Deliverables made of pixels or sound, where there is nothing to add up. */
const MEDIA_KINDS: ReadonlySet<DeliverableKind> = new Set(['image-set', 'audio-file']);

/**
 * Tools that work something out and save nothing. A step that writes figures
 * gets `calculate` whatever drawer it writes to: without it, month-close added
 * its totals up in prose and got two of them wrong first, and a state machine
 * step left three scratch scripts in the person's project because running code
 * meant saving a file and nothing on its roster could delete one (2026-12-22).
 */
function calculationTools(
  kind: DeliverableKind | null,
  path: string | null,
  consumes: ReadonlyArray<{ file: string }> = [],
): string[] {
  if (kind && MEDIA_KINDS.has(kind)) return [];
  const usesSql = [path ?? '', ...consumes.map((input) => input.file)].some((file) =>
    /\.sql$/i.test(file),
  );
  return usesSql ? ['calculate', 'run_sql'] : ['calculate'];
}

/**
 * The kit for a persisted step, or null when the step targets no file
 * (pure-routing / user steps) — null means "no kit narrowing". The
 * The kit carries exactly one deliverable write channel. Artifact reads may
 * still ride along as inputs, but a workspace step cannot silently fall back
 * to `write_artifact`, and an artifact step cannot mutate the workspace.
 */
export function stepToolKit(
  step: Pick<
    CraftbookStep,
    'advanceWhen' | 'gate' | 'onEnter' | 'onExit' | 'toolPolicy' | 'consumes'
  >,
): StepKit | null {
  const kind = deliverableKindForStep(step);
  // A task-note step is still a concrete output step even though it has no
  // file path. Treating it as pure routing leaves reviewer/evaluator turns on
  // the role's full tool surface (54 tools in the Gemma 4 craftbook sweep),
  // spending most of a medium model's prompt budget on tools it cannot use.
  // The task-progression floor restores write_task_note/advance_task_step;
  // this kit supplies only the read side needed to inspect the work.
  if (!kind && step.toolPolicy?.outputMedium === 'task-note') {
    return {
      kind: 'markdown-doc',
      path: null,
      tools: new Set([
        ...WORKSPACE_READ_CORE,
        ...ARTIFACT_READ_TOOLS,
        ...calculationTools(null, null, step.consumes),
      ]),
    };
  }
  if (!kind) return null;
  const path = stepDeliverablePath(step);
  const media = outputMediaForStep(step);
  const tools = new Set<string>(WORKSPACE_READ_CORE);
  for (const t of ARTIFACT_READ_TOOLS) tools.add(t);
  for (const t of calculationTools(kind, path, step.consumes)) tools.add(t);
  if (media.has('artifact')) {
    for (const t of ARTIFACT_WRITE_TOOLS) tools.add(t);
  }
  if (media.has('workspace')) {
    for (const t of WORKSPACE_WRITE_CORE) tools.add(t);
  }
  for (const t of KIND_ADDITIONS[kind] ?? []) tools.add(t);
  for (const t of gateDrivenAdditions(step, path)) tools.add(t);
  if (normalizeScriptRefs(step.onExit).length > 0) tools.add('run_installed_script');
  if (!media.has('workspace')) {
    // Kind additions describe how workspace files are produced. Keep the
    // computational tools, but not their workspace mutation side effects.
    for (const t of ['apply_patch', 'make_dir', 'rename', 'derive_file']) tools.delete(t);
  }
  return { kind, path: stepDeliverablePath(step), tools };
}

/**
 * The repair surface for a gate-rejected step. Extends the scenario
 * repair set with the execution channel for data kinds — without
 * `derive_file`/`run_nodejs_script`, a data-repair turn is stranded
 * hand-typing rows (the exact failure transform-by-execution exists
 * to prevent).
 */
export function gateRepairToolsForKind(
  kind: DeliverableKind | null,
  media: ReadonlySet<'workspace' | 'artifact' | 'task-note' | 'none'> | null = null,
): ReadonlySet<string> {
  const base = new Set<string>(WORKSPACE_READ_CORE);
  for (const t of ARTIFACT_READ_TOOLS) base.add(t);
  // Both, because the repaired path is not known here: the clamp only keeps
  // what the session already had.
  if (!kind || !MEDIA_KINDS.has(kind)) {
    base.add('calculate');
    base.add('run_sql');
  }
  if (media?.has('artifact')) {
    for (const t of ARTIFACT_WRITE_TOOLS) base.add(t);
  }
  if (media?.has('workspace')) {
    for (const t of WORKSPACE_WRITE_CORE) base.add(t);
  }
  // Null is the ad-hoc/legacy repair case: preserve both write channels.
  if (media === null) {
    for (const t of WORKSPACE_WRITE_CORE) base.add(t);
    for (const t of ARTIFACT_WRITE_TOOLS) base.add(t);
  }
  if (kind === 'data-file' || kind === 'json') {
    if (media === null || media.has('workspace')) base.add('derive_file');
    base.add('run_nodejs_script');
    if (media === null || media.has('workspace')) base.add('make_dir');
  }
  if (kind === 'code-module' || kind === 'code-with-tests') {
    base.add('run_nodejs_script');
    if (media === null || media.has('workspace')) base.add('apply_patch');
  }
  return base;
}

/**
 * Deliverable-aware prefix for the tiny-tier cap priority: the tools
 * this step's class actually produces with, ranked first so the cap
 * never trims them in favor of generic breadth.
 */
export function capPriorityPrefixForKind(kind: DeliverableKind | null): readonly string[] {
  if (!kind) return [];
  if (kind === 'data-file' || kind === 'json') {
    return [
      'derive_file',
      'run_nodejs_script',
      'read_file',
      'read_files',
      'write_file',
      'validate',
    ];
  }
  if (kind === 'code-module' || kind === 'code-with-tests') {
    return [
      'read_file',
      'read_files',
      'write_file',
      'replace_in_file',
      'run_nodejs_script',
      'validate',
    ];
  }
  if (kind === 'image-set') {
    return ['generate_image', 'render_image', 'list_dir', 'write_file'];
  }
  return [
    'write_file',
    'write_artifact',
    'read_file',
    'read_files',
    'append_to_file',
    'replace_in_file',
    'replace_in_artifact',
    'calculate',
    'validate',
  ];
}

/**
 * Is this session mid-REPAIR — a gate rejected its deliverable and the
 * validator has not approved since? Derived from persisted gate state
 * (no new session field), so the clamp survives across turns whose
 * messages carry no repair marker — the exact widen-back gap:
 *
 * - Craftbook step: active, not completed, and carrying any gate
 *   bookkeeping. `gateAttemptHistory` is load-bearing — the
 *   `onReject: <self>` re-activation deliberately clears
 *   `gateAttempts`/`lastGateReject`, and the history is the only
 *   cross-activation plateau memory.
 * - Ad-hoc deliverable: `session.deliverableGatePlateau` present
 *   (set on reject, cleared on approve by the chat-side gate).
 *
 * Expiry is structural: gate approve clears the fields / completes the
 * step; a step change re-derives against the new step.
 */
export function stepGateRepairActive(
  step:
    | {
        completedAt?: string;
        gateAttempts?: number;
        lastGateReject?: unknown;
        gateAttemptHistory?: readonly unknown[];
      }
    | undefined,
  session: { deliverableGatePlateau?: unknown },
): boolean {
  if (session.deliverableGatePlateau) return true;
  if (!step || step.completedAt) return false;
  return (
    (step.gateAttempts ?? 0) > 0 ||
    step.lastGateReject !== undefined ||
    (step.gateAttemptHistory?.length ?? 0) > 0
  );
}

/**
 * The kit for a generalist run: the active step's kit widened by every
 * other step's. `kind`/`path` stay the ACTIVE step's so the tier cap's
 * priority prefix still ranks the current deliverable's producers first.
 * Null only when no step in the run targets a file.
 */
export function unionStepKit(
  activeStep: Parameters<typeof stepToolKit>[0],
  steps: ReadonlyArray<Parameters<typeof stepToolKit>[0]>,
): StepKit | null {
  const active = stepToolKit(activeStep);
  if (steps.length <= 1) return active;
  const tools = new Set<string>(active?.tools ?? []);
  let kind = active?.kind;
  let path = active?.path;
  let anyKit = active !== null;
  for (const step of steps) {
    const kit = stepToolKit(step);
    if (!kit) continue;
    anyKit = true;
    for (const tool of kit.tools) tools.add(tool);
    kind ??= kit.kind;
    path ??= kit.path;
  }
  if (!anyKit || kind === undefined) return null;
  return { kind, path, tools } as StepKit;
}

import { join } from 'node:path';
import {
  type SessionTelemetryListResponse,
  type Task,
  completionGate,
  composeCraftbookTaskDescription,
} from '@bendyline/gezel';
import { type GezelClient, createTrustingFetch } from '@bendyline/gezel-client/node';
import { isBinaryDocumentDeliverablePath } from '../handoff.ts';
import {
  evaluateMockExpectations,
  mockMcpToolsetId,
  mockMcpUsesSystemSeed,
} from '../mock/mock-server.ts';
import { turnLastToolCallAgoMs } from '../progress-fingerprint.ts';
import { harnessCoaches } from '../repair-policy.ts';
import {
  type MissingDeliverableNearMiss,
  gezelTurnInflight,
  postMissingDeliverableFeedback,
  postSniffFeedback,
} from '../sniff-feedback.ts';
import { startOpenCodeRun } from '../strategy/opencode-harness.ts';
import {
  EXTERNAL_HARNESS_STATE_KEY,
  type NativeCloudModel,
  type PiRun,
  piModelFromDaemon,
  startPiRun,
} from '../strategy/pi-harness.ts';
import {
  type TaskStepRoute,
  resolveTaskStepDelivery,
  taskStepRouteFor,
} from '../task-step-routing.ts';
import { bareToolName } from '../tool-names.ts';
import type { EvalContext, EvalScenario, SuccessCheckResult } from '../types.ts';
import { type CraftbookEvalWorkspace, evaluateCraftbookGateChecks } from './gates.ts';
import {
  findProjectIdByName as findProjectId,
  stepActivations,
  taskProgressFingerprint,
  workspaceFromClient,
} from './shared.ts';
import type {
  CraftbookEvalDeliverable,
  CraftbookEvalGateCheck,
  CraftbookEvalSpec,
} from './types.ts';

/**
 * Installing ANY per-gezel builtin group replaces the worker's role kit
 * wholesale (see {@link directWorkerNeedsArtifactToolset}), so this list is
 * not "extras on top of Researcher" — it IS the worker's entire roster. Every
 * capability the book's steps name has to appear here or the step cannot run.
 *
 * `doc-intel` is here because a source document is a source document: a book
 * whose `sourcePath` is a .docx/.pdf/.pptx/.xlsx tells its assignee to open it
 * with `read_doc_as_markdown`, and without the group that tool does not exist
 * for the worker. Wild-caught on the first binary-source PowerPoint trial —
 * the researcher fell back to `read_file`, wrote "Research Status: Skipped
 * (Initial attempt at step 1 failed)" into its own source packet, and every
 * downstream step built on a packet with no facts in it. The role kit it
 * would otherwise have inherited (`researcher` in core's role registry)
 * carries `doc-intel`; the override is what took it away.
 */
const WORKSPACE_EVAL_TOOLSET_IDS = [
  'builtin.workspace-fs-read',
  'builtin.workspace-fs-write',
  'builtin.doc-intel',
  // Source acquisition, the other half of the same hole. A research step's
  // gate carries `researchEvidence`, and the runtime answers that by adding
  // RESEARCH_STEP_TOOLS (`search`, `read_document`, `web_search`,
  // `wikipedia_*`, `fetch_url`) to the step's keep-set — but a keep-set only
  // SUBTRACTS, so a tool absent from the worker's roster can never be kept.
  // Without these the topic-only branch has no first action at all: the step
  // says "FIRST call `search`" and `search` does not exist for the worker.
  //
  // Safe to add for every book: these installs are a per-gezel override,
  // and the step kits narrow the worker's roster beneath it whenever the
  // worker holds several steps (a generalist or outcome owner), so a book
  // that needs no web tools does not carry them. A worker running ONE
  // step keeps the override whole: that is the product's rule for an
  // explicit install, and the stepwise arm's specialists have no override.
  'builtin.memory',
  'builtin.documents',
  'builtin.web',
  // Suite-verifying books (codemod-sweep, refactor-module, bug-fix-tdd) tell
  // the assignee to run the tests with `run_package_script`, and their
  // `commandEvidence` gates accept nothing but that runner's receipts. The
  // stepwise arm hid this hole: a recruited developer brings the group in
  // its own role kit. A generalist arm pins the worker on every step, so the
  // worker's roster IS the surface — without the group the verify step is
  // unpassable by construction (Opus, 2026-09-19). The same group carries
  // `run_script`, which a cli-shim mock is used through; it used to be
  // installed only for specs that declare such a mock (wild-caught: four
  // ship-pilot attempts where no prompt or feedback could ever work).
  'builtin.code-execution',
  // Every role that writes has this in its own kit. Left out, month-close did
  // its sums in prose while the same gezel in the app had `calculate`
  // (2026-12-22).
  'builtin.calculation',
] as const;

const CRAFTBOOK_TASK_EVAL_TOOLSET_IDS = ['builtin.artifacts', 'builtin.tasks'] as const;

function workspaceFixturePaths(spec: CraftbookEvalSpec): string[] {
  return (spec.setup?.files ?? [])
    .filter((file) => file.surface === undefined || file.surface === 'workspace')
    .map((file) => file.path);
}

/**
 * Harness-only fixtures still get seeded and remain available to browsers or
 * graders, but never appear in project context, kickoff reads, or source-read
 * enforcement. Executable grader scripts are implicitly harness-only; other
 * black-box fixtures opt out explicitly with `modelInput: false`.
 */
function sourceWorkspaceFixturePaths(spec: CraftbookEvalSpec): string[] {
  const checks: CraftbookEvalGateCheck[] = [
    ...(spec.success.checks ?? []),
    ...(spec.success.deliverables ?? []).flatMap((deliverable) => deliverable.checks ?? []),
    ...(spec.success.taskNotes?.checks ?? []),
    ...(spec.success.taskGraph?.checks ?? []),
  ];
  const graderScripts = new Set(
    checks.filter((check) => check.kind === 'nodeScriptPasses').map((check) => check.script),
  );
  return (spec.setup?.files ?? [])
    .filter(
      (file) =>
        (file.surface === undefined || file.surface === 'workspace') &&
        file.modelInput !== false &&
        !graderScripts.has(file.path),
    )
    .map((file) => file.path);
}

function workspaceDeliverablePaths(spec: CraftbookEvalSpec): string[] {
  return (spec.success.deliverables ?? [])
    .filter((deliverable) => !deliverable.artifact)
    .map((deliverable) => deliverable.path);
}

function artifactDeliverablePaths(spec: CraftbookEvalSpec): string[] {
  return (spec.success.deliverables ?? [])
    .filter((deliverable) => deliverable.artifact)
    .map((deliverable) => deliverable.path);
}

/**
 * The spec whose deliverables the setup text asks for. The about, mission and
 * kickoff are written before the task exists. On device a book with a contract
 * renders as an outcome task, which is shown the contract and never the recipe
 * and is graded on the contract alone (`contractScopedSpec`), so naming the
 * recipe's working files (`sites.md`, `review.md`) there asked for files that
 * neither the task nor the grader wants. A stepwise run's step prompts and
 * gates name each working file when its step is active. A book with a contract
 * therefore asks only for what the contract declares and what the test's
 * prompt names.
 */
function withSetupDeliverables(spec: CraftbookEvalSpec): CraftbookEvalSpec {
  const contractPaths = spec.contractDeliverablePaths;
  // Only a workflow run is sure to start the book, and grading scopes to the
  // contract only once a task rendered as an outcome exists. An artifact-task
  // run may never invoke the book, so its graded recipe files stay named.
  if (spec.mode !== 'workflow' || !contractPaths || !spec.success.deliverables) return spec;
  const declared = contractDeclaresPath(contractPaths);
  const prompt = spec.prompt ?? '';
  return {
    ...spec,
    success: {
      ...spec.success,
      deliverables: spec.success.deliverables.filter(
        (deliverable) => declared(deliverable.path) || promptNamesPath(prompt, deliverable.path),
      ),
    },
  };
}

/** Whether the prompt names this file, not a longer path or file name that ends in it. */
function promptNamesPath(prompt: string, path: string): boolean {
  const named = path.replace(/^\{\{\s*task\.dir\s*\}\}\//, '').replace(/^\.?\/+/, '');
  if (!named) return false;
  const literal = named.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w./-])${literal}(?![\\w/-]|\\.\\w)`, 'i').test(prompt);
}

async function readDeliverable(
  workspace: CraftbookEvalWorkspace,
  deliverable: CraftbookEvalDeliverable,
): Promise<string | null> {
  if (deliverable.artifact) return workspace.readArtifact?.(deliverable.path) ?? null;
  return workspace.read(deliverable.path);
}

function splitDeliverablePaths(spec: CraftbookEvalSpec): {
  workspace: { text: string[]; binary: string[] };
  artifacts: { text: string[]; binary: string[] };
} {
  const split = (paths: string[]) => ({
    text: paths.filter((path) => !isBinaryDocumentDeliverablePath(path)),
    binary: paths.filter(isBinaryDocumentDeliverablePath),
  });
  return {
    workspace: split(workspaceDeliverablePaths(spec)),
    artifacts: split(artifactDeliverablePaths(spec)),
  };
}

function binaryProductionInstruction(paths: readonly string[]): string | null {
  if (paths.length === 0) return null;
  return `Produce the real binary deliverable${paths.length === 1 ? '' : 's'} through the active craftbook production workflow: ${paths.map((path) => `\`${path}\``).join(', ')}. Author and review the text source first, then use DocBlocks \`convert_document\`, \`preview_document\`, and \`save_artifact\`; finally use \`copy_artifact_to_workspace\` to copy the saved binary bytes to each exact workspace path. Never call \`write_file\` with prose, base64, or hand-built OOXML for these binary paths, and do not replace the craftbook with an ad-hoc Developer handoff.`;
}

/**
 * Mission objectives are written into the project BEFORE any task exists, so
 * a `{{task.dir}}` deliverable path cannot be resolved here — and this text is
 * injected verbatim into every session's system prompt. Emitting the raw token
 * taught the model to write `{{task.dir}}/sources.md` into its own deliverable,
 * where it then failed the citation gate as an unresolvable path. Name the file
 * and let the craftbook step prompt, which IS interpolated against the live
 * task, supply the folder.
 */
function describeArtifactPath(path: string): string {
  const m = path.match(/^\{\{\s*task\.dir\s*\}\}\/(.+)$/);
  return m ? `\`${m[1]}\` in this task's own artifacts working folder` : `\`${path}\``;
}

function artifactBinaryProductionInstruction(paths: readonly string[]): string | null {
  if (paths.length === 0) return null;
  return `Produce the real binary artifact${paths.length === 1 ? '' : 's'} through the active craftbook workflow: ${paths.map(describeArtifactPath).join(', ')}. Author and review the source, then use DocBlocks \`convert_document\`, \`preview_document\`, and \`save_artifact\` so the exact binary path remains in the artifacts drawer. Do not copy it into the workspace and do not substitute prose, base64, or hand-built OOXML.`;
}

function directWorkerNeedsWorkspaceToolsets(spec: CraftbookEvalSpec): boolean {
  return workspaceFixturePaths(spec).length > 0 || workspaceDeliverablePaths(spec).length > 0;
}

const RASTER_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp']);
const RASTER_IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;

/** Name the reader and storage surface the model will actually have to use. */
function inputReadCalls(spec: CraftbookEvalSpec): string[] {
  const workspace = new Set(sourceWorkspaceFixturePaths(spec));
  return (spec.setup?.files ?? []).flatMap((file) => {
    const artifact = file.surface === 'artifact';
    if (
      file.modelInput === false ||
      file.surface === 'harness' ||
      (!artifact && !workspace.has(file.path))
    ) {
      return [];
    }
    let reader = artifact ? 'read_artifact' : 'read_file';
    if (
      artifact &&
      file.contentBase64 &&
      /\.(?:mp3|m4a|wav|flac|ogg|aac|webm)$/i.test(file.path) &&
      spec.requiredMediaToolsets?.includes('builtin.audio')
    ) {
      return [`\`transcribe_audio({ audio: { artifactPath: ${JSON.stringify(file.path)} } })\``];
    }
    if (RASTER_IMAGE_EXT_RE.test(file.path)) reader = 'read_image_as_base64';
    else if (isBinaryDocumentDeliverablePath(file.path) && !/\.(?:gif|mp4)$/i.test(file.path))
      reader = 'read_doc_as_markdown';
    else if (file.contentBase64) {
      return [
        `the appropriate file viewer for \`${file.path}\` in ${artifact ? 'the artifacts drawer' : 'the workspace'}`,
      ];
    }
    const surface = artifact && reader !== 'read_artifact' ? ', artifact: true' : '';
    return [`\`${reader}({ path: ${JSON.stringify(file.path)}${surface} })\``];
  });
}

/**
 * A book whose deterministic success needs raster image files can only pass
 * when the worker can call `render_image` / `generate_image`. The workspace
 * toolset install above becomes a per-gezel override that REPLACES the
 * worker's role kit, so without an explicit install the `images` group is
 * absent from the session surface entirely — wild-caught in the
 * cbmx-20260720 sweep: character-sheet / character-turnaround /
 * tileset-batch workers wrote .json stubs because `render_image` never
 * reached the model's function schema. Same precedent as the
 * `code-execution` entry in the workspace set above.
 */
function needsRasterOutput(spec: CraftbookEvalSpec): boolean {
  const checks: CraftbookEvalGateCheck[] = [
    ...(spec.success.checks ?? []),
    ...(spec.success.deliverables ?? []).flatMap((deliverable) => deliverable.checks ?? []),
  ];
  const fileCountNeedsRaster = checks.some(
    (check) =>
      check.kind === 'fileCount' &&
      check.ext.some((ext) => RASTER_IMAGE_EXTS.has(ext.toLowerCase())),
  );
  const deliverableIsRaster = (spec.success.deliverables ?? []).some((deliverable) =>
    RASTER_IMAGE_EXT_RE.test(deliverable.path),
  );
  return fileCountNeedsRaster || deliverableIsRaster;
}

function directWorkerNeedsImageToolset(spec: CraftbookEvalSpec): boolean {
  return (
    needsRasterOutput(spec) ||
    (spec.setup?.files ?? []).some(
      (file) =>
        file.modelInput !== false &&
        file.surface !== 'harness' &&
        RASTER_IMAGE_EXT_RE.test(file.path),
    )
  );
}

/**
 * A spec that GRADES an artifact-drawer file can only pass when the worker can
 * call `write_artifact` / `read_artifact`.
 *
 * This is the third instance of the same trap the `images` install and the
 * `code-execution` roster entry above already document: installing any per-gezel
 * builtin group creates an override that REPLACES the worker's role kit, so a
 * worker outfitted with workspace tools silently loses `artifacts`. It stayed
 * latent only because artifact-task specs almost never graded an artifact —
 * they graded a workspace path even when the book itself writes to the drawer
 * and forbids workspace writes. Repointing those specs at the drawer (which is
 * what makes them measure the craftbook at all) makes this reachable, so the
 * install has to stop being conditional on `mode === 'workflow'`.
 */
function directWorkerNeedsArtifactToolset(spec: CraftbookEvalSpec): boolean {
  if ((spec.success.deliverables ?? []).some((deliverable) => deliverable.artifact)) return true;
  const checks: CraftbookEvalGateCheck[] = [
    ...(spec.success.checks ?? []),
    ...(spec.success.deliverables ?? []).flatMap((deliverable) => deliverable.checks ?? []),
  ];
  return checks.some((check) => (check as { artifact?: boolean }).artifact === true);
}

interface ToolCallLike {
  name?: string;
  success?: boolean;
  path?: string;
  argsFull?: string;
  argsSummary?: string;
}

interface ChatMessageLike {
  toolCalls?: ToolCallLike[];
}

interface ChatSessionLike {
  id: string;
  messages?: ChatMessageLike[];
}

export function craftbookEvalProjectAbout(spec: CraftbookEvalSpec): string {
  const reads = inputReadCalls(spec);
  const asked = withSetupDeliverables(spec);
  const workspaceOutputs = workspaceDeliverablePaths(asked);
  const artifactOutputs = artifactDeliverablePaths(asked);
  const lines = [
    '### Project notes',
    'Source paths are project workspace paths; artifact outputs live in the project artifacts drawer.',
    reads.length > 0 ? `Open the supplied project inputs with ${reads.join(', ')}.` : null,
    workspaceOutputs.length > 0
      ? `Required workspace deliverable${workspaceOutputs.length === 1 ? '' : 's'}: ${workspaceOutputs.map((path) => `\`${path}\``).join(', ')}. Chat summaries, artifacts, plans, and task notes do not satisfy workspace file deliverables.`
      : null,
    artifactOutputs.length > 0
      ? `Required artifact deliverable${artifactOutputs.length === 1 ? '' : 's'}: ${artifactOutputs.map(describeArtifactPath).join(', ')}. Write and re-read these with \`write_artifact\` / \`read_artifact\`; workspace copies and task notes do not satisfy them.`
      : null,
  ].filter((line): line is string => !!line);
  return [spec.setup?.about?.trim(), lines.join('\n\n')].filter(Boolean).join('\n\n');
}

/**
 * The project description an outside tool gets: the person's own description
 * and the same eval facts Gezel's sessions read (seeded inputs, required
 * deliverables), without Gezel's tool names or its artifacts drawer. Handed
 * the Gezel wording, outside tools hunted the machine for the drawer, and on
 * codemod-sweep wrote the drawer's notes into the repo, where the sweep
 * verifier found the old name in them (2026-11-09). A drawer file the contract
 * grades is asked for at the same path in the folder, where
 * `deliverDrawerDeliverables` picks it up; one it does not grade is a recipe
 * record kept outside the folder in Gezel, and is left out.
 */
export function outsideToolProjectAbout(
  spec: CraftbookEvalSpec,
  gradedDrawerPaths: readonly string[],
): string {
  const seededPaths = sourceWorkspaceFixturePaths(spec);
  const outputs = [...new Set([...workspaceDeliverablePaths(spec), ...gradedDrawerPaths])];
  const quoted = (paths: readonly string[]) => paths.map((path) => `\`${path}\``).join(', ');
  const lines = [
    '### Project files',
    'Every path here is relative to the project folder.',
    seededPaths.length > 0 ? `Inputs: ${quoted(seededPaths)}.` : null,
    outputs.length > 0
      ? `Required deliverable${outputs.length === 1 ? '' : 's'}: ${quoted(outputs)}. A summary in your reply does not count; the file has to exist at that path.`
      : null,
  ].filter((line): line is string => !!line);
  return [spec.setup?.about?.trim(), lines.join('\n\n')].filter(Boolean).join('\n\n');
}

/**
 * The project's own mission objectives, which Gezel injects into every session
 * here, without the harness lines about invoking craftbooks and creating tasks
 * (the deliverable paths are already in `outsideToolProjectAbout`).
 */
function outsideToolMissionObjectives(spec: CraftbookEvalSpec): { missionObjectives?: string } {
  const text = spec.setup?.missionObjectives?.trim();
  return text ? { missionObjectives: text } : {};
}

/** Drawer paths the task's contract grades: where an outside tool's copies are delivered. */
function contractDrawerPaths(task: Task): string[] {
  return (task.craftbook.contract?.deliverables ?? []).flatMap((d) => [
    ...(d.artifact ? [d.path] : []),
    ...(d.textSource?.artifact ? [d.textSource.path] : []),
  ]);
}

/**
 * The test grades a draft task graph the model authors, not the work. Only a
 * draft expectation says so: nearly every workflow test carries `taskGraph`
 * to require a finished craftbook task, and keying the authoring wording on
 * it told codemod-sweep, bug-fix-tdd and powerpoint-deck runs not to build
 * the deliverable they were graded on.
 */
function gradesDraftTaskGraph(spec: CraftbookEvalSpec): boolean {
  const graph = spec.success.taskGraph;
  return graph?.requireDraftRef === true || graph?.draft !== undefined;
}

export function craftbookEvalMissionObjectives(spec: CraftbookEvalSpec): string {
  const splitOutputs = splitDeliverablePaths(withSetupDeliverables(spec));
  const harnessMission = gradesDraftTaskGraph(spec)
    ? [
        'Use the requested craftbook/template when available, then produce the required structured task graph in this project.',
        'The eval output is the draft task graph itself, not a workspace artifact. Do not activate the draft or build the planned deliverable unless the prompt explicitly asks for execution.',
        'If invoking the craftbook creates an authoring task, keep working on that authoring task until the draft has the required outcomes, gated build steps, and verification step.',
      ]
    : [
        'Use the requested craftbook/template when available, then execute the work in this project until the deterministic eval outputs exist.',
        splitOutputs.workspace.text.length + splitOutputs.workspace.binary.length > 0
          ? `Land the final workspace file${splitOutputs.workspace.text.length + splitOutputs.workspace.binary.length === 1 ? '' : 's'} at the exact workspace-root-relative path${splitOutputs.workspace.text.length + splitOutputs.workspace.binary.length === 1 ? '' : 's'}: ${[...splitOutputs.workspace.text, ...splitOutputs.workspace.binary].map((path) => `\`${path}\``).join(', ')}.`
          : null,
        splitOutputs.artifacts.text.length + splitOutputs.artifacts.binary.length > 0
          ? `Land the final artifact${splitOutputs.artifacts.text.length + splitOutputs.artifacts.binary.length === 1 ? '' : 's'} at the exact artifacts-drawer path${splitOutputs.artifacts.text.length + splitOutputs.artifacts.binary.length === 1 ? '' : 's'}: ${[...splitOutputs.artifacts.text, ...splitOutputs.artifacts.binary].map(describeArtifactPath).join(', ')}.`
          : null,
        binaryProductionInstruction(splitOutputs.workspace.binary),
        artifactBinaryProductionInstruction(splitOutputs.artifacts.binary),
        splitOutputs.workspace.binary.length + splitOutputs.artifacts.binary.length > 0
          ? 'If invoking the craftbook creates a task, keep carrying out its active production step; do not convert the binary output into an ad-hoc expected-file handoff.'
          : 'If invoking the craftbook creates a task, do not stop after creating or assigning it; carry out the active step or hand it to an appropriate gezel with an explicit expected file deliverable.',
      ];
  return [spec.setup?.missionObjectives?.trim(), ...harnessMission].filter(Boolean).join('\n');
}

function craftbookEvalKickoffPrompt(spec: CraftbookEvalSpec): string {
  const splitOutputs = splitDeliverablePaths(withSetupDeliverables(spec));
  const readCalls = inputReadCalls(spec);
  const harnessLines = [
    '[craftbook eval harness]',
    'This project is self-contained. Use workspace file tools for workspace paths and drawer tools for artifact paths.',
    readCalls.length > 0
      ? `Before writing the deliverable, open the supplied inputs with ${readCalls.join(', ')}.`
      : 'Use workspace file tools for any project files you need to inspect.',
    splitOutputs.workspace.text.length > 0
      ? `Write the text workspace deliverable${splitOutputs.workspace.text.length === 1 ? '' : 's'} with \`write_file\` at the exact path${splitOutputs.workspace.text.length === 1 ? '' : 's'}: ${splitOutputs.workspace.text.map((path) => `\`${path}\``).join(', ')} (not \`workspace/<path>\`).`
      : null,
    splitOutputs.artifacts.text.length > 0
      ? `Write the text artifact deliverable${splitOutputs.artifacts.text.length === 1 ? '' : 's'} with \`write_artifact\` at the exact artifacts-drawer path${splitOutputs.artifacts.text.length === 1 ? '' : 's'}: ${splitOutputs.artifacts.text.map(describeArtifactPath).join(', ')}. Re-read it with \`read_artifact\`; do not create a workspace copy.`
      : null,
    binaryProductionInstruction(splitOutputs.workspace.binary),
    artifactBinaryProductionInstruction(splitOutputs.artifacts.binary),
    gradesDraftTaskGraph(spec)
      ? 'Use the requested craftbook/template by invoking it when needed, but keep the work task-native: create and complete the authoring flow for the draft task graph. Do not activate the draft and do not build the planned workspace artifact.'
      : 'Use the requested craftbook/template as guidance or by invoking it, but do not stop after creating a task. Execute the active craftbook step(s) now until the required output exists.',
    '',
    spec.prompt,
  ].filter((line): line is string => !!line);
  return harnessLines.join('\n');
}

/**
 * Split a directive's deliverable paths into the ones the repair should
 * name as WORK (currently failing a check, or never mentioned by any
 * failure because they are missing entirely) and the ones it must fence
 * off as DONE.
 *
 * The blanket form of this message named every deliverable path as a
 * "must be written with ..." instruction. Wild-caught on the first
 * post-citation-fix powerpoint-deck e2e run (gemma4-12b-q4, 2026-08-25):
 * the reviewer gezel received the kick mid-publish, read the tool-routing
 * reminder as a work order, and rewrote the completed `sources.md` /
 * `outline.md` artifacts as 146/165-byte stubs — regressing four passed
 * checks and killing the trial in the stale-no-write detector. A repair
 * message may only prescribe writes for paths that are actually failing,
 * and must explicitly fence the rest.
 */
function partitionRepairPaths(
  paths: readonly string[],
  failures: readonly string[],
): { failing: string[]; passing: string[] } {
  if (failures.length === 0) return { failing: [...paths], passing: [] };
  const failing: string[] = [];
  const passing: string[] = [];
  for (const path of paths) {
    (failures.some((failure) => failureReferencesPath(failure, path)) ? failing : passing).push(
      path,
    );
  }
  return { failing, passing };
}

/**
 * Pass the RESOLVED spec. Failure text names resolved paths
 * (`tasks/1/repro.md`), so a raw `{{task.dir}}/repro.md` matched none of them
 * and every artifact deliverable was fenced off as "Already passing — do NOT
 * re-create" while bug-fix-tdd's repro.md did not exist (2026-09-30).
 */
export function craftbookMissingDeliverableRepairDirective(
  spec: CraftbookEvalSpec,
  failures: readonly string[] = [],
): string {
  const reads = inputReadCalls(spec);
  const outputs = splitDeliverablePaths(spec);
  const workspaceText = partitionRepairPaths(outputs.workspace.text, failures);
  const artifactsText = partitionRepairPaths(outputs.artifacts.text, failures);
  const passingText = [...workspaceText.passing, ...artifactsText.passing];
  const lines = [
    '[craftbook eval repair]',
    reads.length > 0
      ? `If you need to revisit the original project files, use ${reads.join(', ')}.`
      : null,
    passingText.length > 0
      ? `Already passing — do NOT rewrite, shorten, or re-create: ${passingText.map((path) => `\`${path}\``).join(', ')}. Those files are complete; touching them regresses checks that already pass.`
      : null,
    workspaceText.failing.length > 0
      ? `Text workspace deliverables must be written with \`write_file\`: ${workspaceText.failing.map((path) => `\`${path}\``).join(', ')}. Do not substitute \`write_artifact\` or \`write_document\` for those workspace files.`
      : null,
    artifactsText.failing.length > 0 ? artifactWriteDirective(artifactsText.failing) : null,
    binaryProductionInstruction(outputs.workspace.binary),
    artifactBinaryProductionInstruction(outputs.artifacts.binary),
    outputs.workspace.binary.length + outputs.artifacts.binary.length > 0
      ? 'If you invoked a craftbook task, do not wait for another assignee and do not make an ad-hoc binary file handoff. Continue its production step through DocBlocks and copy the saved binary artifact to the required workspace path.'
      : 'If you invoked a craftbook task, do not wait for another assignee before producing the eval deliverable. Execute the active step yourself or make an explicit file-deliverable handoff, then write the required file.',
  ].filter((line): line is string => !!line);
  return lines.join('\n');
}

function artifactWriteDirective(paths: readonly string[]): string {
  const only = paths.length === 1 ? paths[0]! : null;
  const call =
    only && !/\{\{/.test(only)
      ? `write_artifact({ path: "${only}", content: <the full deliverable contents> })`
      : 'write_artifact({ path, content })';
  return `Text artifact deliverables go in the artifacts drawer — write each with \`${call}\`: ${paths.map(describeArtifactPath).join(', ')}. Re-read them with \`read_artifact\` and do not substitute workspace files.`;
}

async function craftbookExistingDeliverableRepairDirective(
  client: GezelClient,
  projectId: string,
  filePath: string,
): Promise<string | undefined> {
  if (!isBinaryDocumentDeliverablePath(filePath)) return undefined;
  // State-aware: when the converted file ALREADY sits in the artifacts
  // drawer, re-prescribing the whole five-step route reads as "start
  // over" to a mid-tier model — the 2026-08-25 gemma4-12b e2e re-ran
  // convert/preview/save four times and hand-wrote text at the workspace
  // path six times while a real 2.9 KB PPTX sat in the drawer the entire
  // time. Name the one remaining call instead.
  const staged = await artifactNearMiss(client, projectId, filePath);
  if (staged?.bytes !== undefined && staged.bytes >= 1000) {
    return [
      `BINARY_COPY_REQUIRED: the converted file already exists in the artifacts drawer at \`${filePath}\` (${staged.bytes} bytes). Do not convert, save, or write it again.`,
      `Make exactly one call: \`copy_artifact_to_workspace({ source: "${filePath}", dest: "${filePath}" })\` so the real saved bytes land at the workspace path.`,
      'Never use `write_file` on this path — text bytes produce a corrupt file.',
    ].join(' ');
  }
  return [
    'BINARY_PRODUCTION_REQUIRED: do not repair this path with `write_file`, prose, base64, HTML, or hand-built OOXML.',
    'Return to the active craftbook workflow: use the approved Markdown source, call DocBlocks `convert_document`, inspect it with `preview_document`, persist it with `save_artifact`, then call `copy_artifact_to_workspace` so the real saved bytes land at the exact requested workspace path.',
  ].join(' ');
}

function craftbookSourceReadRepairDirective(missingPaths: readonly string[]): string {
  const files = missingPaths.map((path) => `\`${path}\``).join(', ');
  const plural = missingPaths.length === 1 ? '' : 's';
  // Names the FILES, not a tool. Which read tool exists depends on the
  // provider — `read_file` is excluded outright on the Claude CLI, which
  // has its own `Read` — and a directive that prescribes an absent tool is
  // the cap-truncation-steer failure class: it forbids the one call the
  // session can make and demands one it cannot.
  return [
    'SOURCE_READ_REQUIRED: the output is being repaired before the seeded input files have been opened.',
    `Your next tool call${plural} MUST open the missing source file${plural} with whichever file-reading tool you have: ${files}.`,
    'Do not write or patch the deliverable again until those source files have been read in this project workspace.',
    'After reading them, rewrite the deliverable using only facts present in those files and the locked schema.',
  ].join(' ');
}

function toolCallReferencesPath(call: ToolCallLike, path: string): boolean {
  const matches = (candidate: string) => {
    const normalized = candidate.replaceAll('\\', '/');
    return (
      normalized === path ||
      (/^(?:\/|[A-Za-z]:\/)/.test(normalized) && normalized.endsWith(`/${path}`))
    );
  };
  if (call.path && matches(call.path)) return true;
  for (const args of [call.argsFull, call.argsSummary]) {
    if (!args) continue;
    // MCP renders scalar arguments on their own line; a batch or a JSON
    // argument quotes each path. Compare complete values, including CLI
    // absolute paths. A read of "statement.csv.bak" cannot prove "statement.csv".
    for (const quoted of args.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
      try {
        if (matches(JSON.parse(quoted[0]))) return true;
      } catch {
        if (matches(quoted[0].slice(1, -1))) return true;
      }
    }
    for (const line of args.split(/\r?\n/)) {
      if (matches(line.trim().replace(/^(?:path|file_path):\s*/i, ''))) return true;
    }
  }
  return false;
}

/**
 * Tool names that count as opening a seeded source file.
 *
 * Not just `read_file`. Two providers reach the same bytes by other names,
 * and matching only gezel-mcp's tool made every scenario with seeded source
 * fixtures UNWINNABLE on them — the model read the files, the check could
 * not see it, and the trial booked as a `model` failure, which is the worst
 * possible outcome for a scorecard:
 *
 *   - CLI providers namespace gezel-mcp tools as `mcp__gezel__read_file`.
 *   - The Claude CLI provider has `read_file` DELIBERATELY excluded
 *     (`CLAUDE_CLI_EXCLUDED_MCP_TOOLS`) so the model uses its built-in
 *     `Read` rather than flip-flopping between two equivalent surfaces.
 *     That exclusion is correct product behaviour; this set is what makes
 *     the grader agree with it.
 *
 * Wild-caught on the first frontier ceiling run of the `developer` suite:
 * claude-sonnet-4-6 read all four seeded files with `Read`, produced a
 * flawless review, and sat at 9/11 on "seeded workspace input(s) have not
 * been read yet".
 *
 *   - `read_doc_as_markdown` is the ONLY correct opener for a seeded DOCX,
 *     PDF, PPTX or XLSX source. The product mandates it — powerpoint-deck's
 *     research step says "use `read_doc_as_markdown` for DOCX/PPTX/PDF/XLSX
 *     and `read_file` for text or Markdown" — so a model that obeys used to
 *     be graded as never having opened the file at all. Latent until a
 *     scenario seeded a binary source; the first one that did failed on it
 *     immediately.
 *
 * Deliberately NOT included: `Grep`/`Glob` (they prove a file was matched,
 * not that its contents were taken in) and shell `cat` (a shell tool's
 * argument text is unbounded — matching a path inside it would count a
 * write, a move, or a mention as a read).
 */
const SEEDED_READ_TOOL_NAMES = new Set([
  'read_file',
  'read_files',
  'read_doc_as_markdown',
  'read_image_as_base64',
  'read',
  'view',
  // The artifact readers fall through to the workspace file when the path
  // is not an artifact (the cross-drawer reroute), and on the Claude CLI,
  // where `read_file` is hidden, that is how a model that goes looking for
  // a workspace reader ends up opening the sources: Opus read all five
  // seeded refactor-module inputs through one `read_artifacts` call, shipped
  // a passing refactor, and was failed for never having read them
  // (2026-09-19). Path matching below keeps a genuine artifact read from
  // counting: an artifact path never equals a seeded workspace path.
  'read_artifact',
  'read_artifacts',
]);

function isSeededReadTool(name: string | undefined): boolean {
  return !!name && SEEDED_READ_TOOL_NAMES.has(bareToolName(name));
}

/**
 * Tools whose only input is the project's `package.json`: the sandbox runner
 * opens the manifest to resolve the script or binary before it runs anything.
 * A seeded `package.json` exists so `npm run test` can run, not as a source
 * the model must quote, and a book that says "run the suite with
 * `run_package_script`" never asks anyone to open it. Requiring a literal
 * read of it failed an otherwise complete codemod-sweep in both arms (Opus,
 * 2026-09-19), so a successful call to one of these counts as reading it.
 */
const PACKAGE_MANIFEST_TOOL_NAMES = new Set([
  'run_package_script',
  'list_package_scripts',
  'run_npx',
  'npm_install',
  'list_packages',
]);

function consumesPackageManifest(name: string | undefined): boolean {
  return !!name && PACKAGE_MANIFEST_TOOL_NAMES.has(bareToolName(name));
}

function sessionReadPaths(
  session: Pick<ChatSessionLike, 'messages'>,
  seededPaths: readonly string[],
): Set<string> {
  const read = new Set<string>();
  for (const message of session.messages ?? []) {
    for (const call of message.toolCalls ?? []) {
      if (call.success === false) continue;
      if (consumesPackageManifest(call.name) && seededPaths.includes('package.json')) {
        read.add('package.json');
      }
      if (!isSeededReadTool(call.name)) continue;
      for (const path of seededPaths) {
        if (toolCallReferencesPath(call, path)) read.add(path);
      }
    }
  }
  return read;
}

/**
 * Seeded paths a successful read reached, from `tool.called` history events.
 *
 * A session's messages persist only when its turn ends, so a read made inside
 * a long in-flight turn was invisible to the session scan: deepseek-v4 read
 * all three seeded code-review inputs at 09:40:21 inside a turn that was still
 * running at 09:54, the check kept reporting them unread, and the plateau
 * detector failed the trial (2026-10-01). History records each call as it
 * finishes.
 */
export function historyReadPaths(
  entries: ReadonlyArray<{ entryType?: string; kind?: string; details?: unknown }>,
  seededPaths: readonly string[],
): Set<string> {
  const read = new Set<string>();
  for (const entry of entries) {
    if (entry.entryType !== 'event' || entry.kind !== 'tool.called') continue;
    const details = (entry.details ?? {}) as Record<string, unknown>;
    if (details.success === false) continue;
    const name = typeof details.name === 'string' ? details.name : undefined;
    if (!isSeededReadTool(name)) continue;
    const touched = new Set<string>();
    for (const key of ['path', 'requestedPath'] as const) {
      if (typeof details[key] === 'string') touched.add(details[key] as string);
    }
    if (Array.isArray(details.paths)) {
      for (const p of details.paths) if (typeof p === 'string') touched.add(p);
    }
    for (const path of seededPaths) if (touched.has(path)) read.add(path);
  }
  return read;
}

async function missingSeededReads(
  client: GezelClient,
  projectId: string,
  spec: CraftbookEvalSpec,
): Promise<string[]> {
  const seededPaths = sourceWorkspaceFixturePaths(spec);
  if (seededPaths.length === 0) return [];
  const maybeClient = client as unknown as {
    listChatSessions?: (filter?: { projectId?: string }) => Promise<{
      sessions: ChatSessionLike[];
    }>;
    getChatSession?: (sessionId: string) => Promise<ChatSessionLike>;
  };
  const read = new Set<string>();
  const listedSessions = await maybeClient.listChatSessions?.({ projectId }).catch(() => undefined);
  for (const listed of listedSessions?.sessions ?? []) {
    const session = listed.messages
      ? listed
      : await maybeClient.getChatSession?.(listed.id).catch(() => undefined);
    if (session) for (const path of sessionReadPaths(session, seededPaths)) read.add(path);
  }
  if (seededPaths.some((path) => !read.has(path)) && typeof client.listHistory === 'function') {
    // History can still prove a read after a failed session fetch. A transport
    // failure on either evidence source must never create a successful read.
    const entries = await client
      .listHistory({ projectId, kind: 'tool.called', limit: 1_000 })
      .then((res) => res.entries)
      .catch(() => []);
    for (const path of historyReadPaths(entries, seededPaths)) read.add(path);
  }
  return seededPaths.filter((path) => !read.has(path));
}

async function ensureProject(ctx: EvalContext, spec: CraftbookEvalSpec): Promise<string | null> {
  if (!spec.setup) return null;
  const existing = await findProjectId(ctx.client, spec.setup.projectName);
  if (existing) {
    if (spec.setup.projectType) {
      const project = await ctx.client.getProject(existing);
      if (project.projectTypeId !== spec.setup.projectType.typeId) {
        throw new Error(
          `Expected ${spec.setup.projectName} to use ${spec.setup.projectType.typeId}, found ${project.projectTypeId ?? 'an untyped project'}`,
        );
      }
    }
    return existing;
  }
  if (spec.setup.projectType) {
    const { project } = await ctx.client.createTypedProject({
      name: spec.setup.projectName,
      projectType: spec.setup.projectType,
    });
    const { about, missionObjectives } = spec.setup;
    if (about || missionObjectives) {
      await ctx.client.updateProject(project.id, {
        ...(about && { about: [project.about, about].filter(Boolean).join('\n\n') }),
        ...(missionObjectives && {
          missionObjectives: [project.missionObjectives, missionObjectives]
            .filter(Boolean)
            .join('\n\n'),
        }),
      });
    }
    ctx.log(
      `[craftbook:${spec.craftbookId}] applied ${spec.setup.projectType.typeId} to ${project.id}`,
    );
    return project.id;
  }
  const created = await ctx.client.createProject({
    name: spec.setup.projectName,
    about: craftbookEvalProjectAbout(spec),
    missionObjectives: craftbookEvalMissionObjectives(spec),
  });
  ctx.log(`[craftbook:${spec.craftbookId}] created project ${created.id}`);
  return created.id;
}

async function writeFixtureFiles(
  ctx: EvalContext,
  projectId: string,
  spec: CraftbookEvalSpec,
): Promise<void> {
  for (const file of spec.setup?.files ?? []) {
    // Fixture text may reference {{mock:*}} placeholders (ports are
    // per-trial); substitute when the live runtime is present.
    const content = ctx.mocks ? ctx.mocks.substitute(file.content) : file.content;
    if (file.surface === 'harness') {
      continue;
    }
    // A binary source document is seeded through the raw byte route. Text
    // substitution is deliberately not applied to it: a mock placeholder
    // inside a PDF's xref or a ZIP's central directory would corrupt the
    // container, and a source document has no reason to carry a live port.
    if (file.contentBase64 !== undefined) {
      const bytes = Buffer.from(file.contentBase64, 'base64');
      const mimeType = file.mimeType ?? 'application/octet-stream';
      if (file.surface === 'artifact') {
        await ctx.client.writeProjectArtifactBinary(projectId, file.path, bytes, mimeType);
      } else {
        await ctx.client.writeProjectWorkspaceBinary(projectId, file.path, bytes, mimeType);
      }
      continue;
    }
    if (file.surface === 'artifact') {
      await ctx.client.writeProjectArtifact(projectId, file.path, content);
    } else {
      await ctx.client.writeProjectWorkspaceFile(projectId, { path: file.path, content });
    }
  }
}

async function applyProjectWritePolicy(
  ctx: EvalContext,
  projectId: string,
  spec: CraftbookEvalSpec,
): Promise<void> {
  const managedWorkspaceWritePolicy = spec.setup?.managedWorkspaceWritePolicy;
  if (!managedWorkspaceWritePolicy) return;
  await ctx.client.updateProject(projectId, { managedWorkspaceWritePolicy });
  ctx.log(
    `[craftbook:${spec.craftbookId}] set managed workspace writes to ${managedWorkspaceWritePolicy} on ${projectId}`,
  );
}

/**
 * Live mock-service setup for a mock-enabled trial project: grant the
 * `mock.<id>` credentials with each service's exact loopback origin,
 * seed the `mocks/services.md|json` discovery docs (live truth replacing
 * the old documentation-only simulator fixtures), and install each `cli`
 * shim as a provenance-trusted project script (`@gezel-craftbook-test`
 * header + catalog-shipped bytes — the byte-match is what lets the
 * sandbox child start on platforms with no OS network boundary).
 */
async function setupMockServices(
  ctx: EvalContext,
  projectId: string,
  spec: CraftbookEvalSpec,
): Promise<void> {
  const mocks = ctx.mocks;
  if (!mocks) return;
  mocks.bindProject(projectId);
  const grants = mocks.projectGrants();
  if (grants.grantedCredentials.length > 0) {
    await ctx.client.updateProject(projectId, grants);
    ctx.log(
      `[craftbook:${spec.craftbookId}] granted ${grants.grantedCredentials.join(', ')} on ${projectId}`,
    );
  }
  await ctx.client.writeProjectWorkspaceFile(projectId, {
    path: 'mocks/services.md',
    content: mocks.servicesMarkdown(),
  });
  await ctx.client.writeProjectWorkspaceFile(projectId, {
    path: 'mocks/services.json',
    content: mocks.servicesJson(),
  });
  for (const mock of spec.mocks ?? []) {
    if (mock.kind !== 'cli') continue;
    const name = mock.shim.path.replace(/^scripts\//, '').replace(/\.(ts|mjs|js)$/, '');
    const header = `// @gezel-craftbook-test: ${spec.craftbookId}@${spec.testSpecVersion ?? '1.0.0'}`;
    await ctx.client.saveProjectScriptSource(projectId, {
      name,
      source: `${header}\n${mock.shim.content}`,
    });
    ctx.log(`[craftbook:${spec.craftbookId}] installed provenance-trusted shim script "${name}"`);
  }
}

/**
 * Install the local-catalog MCP toolset for every `mcp` mock at project
 * scope. The runner already wrote the
 * manifests into the trial home's local catalog root before the daemon
 * spawned, so this rides the ordinary catalog-install rail. Project scope is
 * load-bearing for multi-role craftbooks: Planner, Copywriter, Designer, and
 * Reviewer sessions must all see the same fake dependency.
 */
async function installMockMcpToolsets(
  ctx: EvalContext,
  spec: CraftbookEvalSpec,
  projectId: string,
): Promise<void> {
  for (const mock of spec.mocks ?? []) {
    if (mock.kind !== 'mcp') continue;
    const toolsetId = mockMcpToolsetId(mock.id, mock.toolsetId);
    if (mockMcpUsesSystemSeed(mock.id, mock.toolsetId)) {
      ctx.log(
        `[craftbook:${spec.craftbookId}] using pre-seeded system mock ${toolsetId} for ${projectId}`,
      );
      continue;
    }
    await ctx.client.installToolset(toolsetId, {
      scope: { kind: 'project', projectId },
    });
    ctx.log(`[craftbook:${spec.craftbookId}] installed ${toolsetId} toolset for ${projectId}`);
  }
}

async function ensureWorker(ctx: EvalContext, spec: CraftbookEvalSpec): Promise<string | null> {
  const worker =
    spec.setup?.worker ??
    (spec.mode === 'workflow'
      ? {
          name: 'Craftbook Runner',
          role: 'Workflow Operator',
          description: 'Executes the assigned craftbook task end to end.',
          about:
            'Follow the assigned craftbook task through its real steps and gates. Use task notes for phase handoffs, advance only after satisfying the active gate, and continue until the task is complete, including the work and gate of its terminal step.',
        }
      : undefined);
  if (!worker) return null;

  try {
    const created = await ctx.client.createGezel({
      name: worker.name,
      role: worker.role,
      ...(worker.description ? { description: worker.description } : {}),
      ...(worker.about ? { about: worker.about } : {}),
    });
    ctx.log(`[craftbook:${spec.craftbookId}] created worker "${worker.name}" id=${created.id}`);
    return created.id;
  } catch (err) {
    const { gezels } = await ctx.client.listGezels();
    const existing = gezels.find((gezel) => gezel.name === worker.name);
    if (!existing) throw err;
    ctx.log(`[craftbook:${spec.craftbookId}] reusing worker "${worker.name}" id=${existing.id}`);
    return existing.id;
  }
}

/**
 * `createTask` requires a description of at least 40 chars.
 *
 * The task description reaches the model's prompt, so it says what a launch
 * from chat says: the person's request. The harness wording added the book's
 * objective, which for some books is the answer key (api-contract-review's
 * named the three breaks and the removal date), and "until the deterministic
 * eval deliverables exist", which tells the model it is being graded.
 * `launchDescription: 'harness'` keeps that wording for comparison runs only.
 */
function craftbookTaskDescription(spec: CraftbookEvalSpec): string {
  if (spec.launchDescription !== 'harness') {
    return composeCraftbookTaskDescription({
      ...(spec.prompt ? { message: spec.prompt } : {}),
      craftbookName: spec.title,
    });
  }
  const base = (spec.objective ?? '').trim() || spec.title;
  const request = spec.prompt?.trim();
  return `${base} Run this craftbook end to end in this project until the deterministic eval deliverables exist.${request ? ` User request: ${request}` : ''}`;
}

/**
 * Run workflow mode as a real craftbook task: create it from the catalog
 * craftbook and dispatch its entry step so the runtime, rather than a freehand
 * kickoff prompt, drives the step/gate chain and any declarative fanout.
 */
async function dispatchCraftbookTask(
  ctx: EvalContext,
  spec: CraftbookEvalSpec,
  projectId: string,
  workerId: string,
): Promise<void> {
  const craftbookParams: Record<string, string> = {
    ...(spec.setup?.craftbookParams ?? {}),
  };
  if (spec.success.deliverables?.[0]?.path && craftbookParams.outputPath === undefined) {
    craftbookParams.outputPath = spec.success.deliverables[0].path;
  }
  // A strategy arm states the request the way the product does: the harness
  // wording ("run this craftbook end to end") would tell an outcome owner to
  // walk the recipe it is meant to be free of.
  const strategy = ctx.taskStrategy;
  // An outside tool does the work, so the task is only the record its
  // contract is graded from: assigned to the person, never dispatched.
  const external = strategy?.harness;
  const task = await ctx.client.createTask(projectId, {
    title: spec.title,
    description: craftbookTaskDescription(
      strategy ? { ...spec, launchDescription: 'product' } : spec,
    ),
    craftbookId: spec.craftbookId,
    ...(Object.keys(craftbookParams).length > 0 ? { craftbookParams } : {}),
    assignee: external ? { kind: 'user' } : { kind: 'gezel', gezelId: workerId },
    dispatchEntry: !external,
    ...(strategy
      ? {
          strategy: strategy.strategy,
          ...(strategy.options ? { strategyOptions: strategy.options } : {}),
        }
      : {}),
  });
  ctx.log(
    `[craftbook:${spec.craftbookId}] created ${external ? `(not dispatched; ${external} works it)` : '+ dispatched'} workflow craftbook task ${task.ref} in project ${projectId}`,
  );
  if (external === 'pi') await startPiForTask(ctx, spec, projectId, task);
  if (external === 'opencode') await startOpenCodeForTask(ctx, spec, projectId, task);
}

/** Start pi on the task's own request in the project's folder (strategy/pi-harness.ts). */
async function startPiForTask(
  ctx: EvalContext,
  spec: CraftbookEvalSpec,
  projectId: string,
  task: Task,
): Promise<void> {
  const daemon = ctx.daemon;
  if (!daemon || !ctx.state) throw new Error('the pi arm needs the trial daemon and state');
  const project = await ctx.client.getProject(projectId);
  const workspace = project.workingDir ?? join(daemon.home, 'projects', projectId, 'workspace');
  const model = await piModelFromDaemon(
    daemon.baseUrl,
    daemon.token,
    `${daemon.provider}:${daemon.modelId}`,
    daemon.cert ? createTrustingFetch({ cert: daemon.cert }) : fetch,
  );
  const cloud = nativeCloudModelFor(daemon);
  const run = await startPiRun({
    baseUrl: daemon.baseUrl,
    token: daemon.token,
    model,
    ...(cloud ? { cloud } : {}),
    workspace,
    stateDir: join(daemon.runDir, 'pi'),
    request: task.description ?? '',
    about: outsideToolProjectAbout(spec, contractDrawerPaths(task)),
    ...outsideToolMissionObjectives(spec),
    ...externalBookFor(ctx, task),
    onExit: () => deliverDrawerDeliverables(ctx, projectId, task, 'pi'),
    log: ctx.log,
  });
  ctx.state.set(EXTERNAL_HARNESS_STATE_KEY, run);
}

/**
 * Start OpenCode the way Settings sets it up: the trial daemon's own OpenCode
 * setup writes the managed config and starts its bridge, and OpenCode runs on
 * that config (strategy/opencode-harness.ts).
 */
async function startOpenCodeForTask(
  ctx: EvalContext,
  spec: CraftbookEvalSpec,
  projectId: string,
  task: Task,
): Promise<void> {
  const daemon = ctx.daemon;
  if (!daemon || !ctx.state) throw new Error('the opencode arm needs the trial daemon and state');
  const project = await ctx.client.getProject(projectId);
  const workspace = project.workingDir ?? join(daemon.home, 'projects', projectId, 'workspace');
  const cloud = nativeCloudModelFor(daemon);
  const target = `${daemon.provider}:${daemon.modelId}`;
  const setup = cloud ? null : await ctx.client.configureOpenCode({ model: target });
  if (setup && setup.state !== 'configured') {
    throw new Error(`OpenCode setup is ${setup.state}: ${setup.message ?? 'no message'}`);
  }
  const run = await startOpenCodeRun({
    ...(setup
      ? { configPath: setup.configPath, model: `${setup.providerId}/${target}` }
      : { cloud: cloud!, model: `${cloud!.provider}/${cloud!.model}` }),
    workspace,
    stateDir: join(daemon.runDir, 'opencode'),
    request: task.description ?? '',
    about: outsideToolProjectAbout(spec, contractDrawerPaths(task)),
    ...outsideToolMissionObjectives(spec),
    ...externalBookFor(ctx, task),
    onExit: () => deliverDrawerDeliverables(ctx, projectId, task, 'opencode'),
    log: ctx.log,
  });
  ctx.state.set(EXTERNAL_HARNESS_STATE_KEY, run);
}

/**
 * A hosted model runs on the outside tool's own provider, as a person using
 * that tool would run it; Gezel's OpenCode setup and bridge serve local
 * models only. The key comes from the harness's environment.
 */
function nativeCloudModelFor(daemon: {
  provider: string;
  modelId: string;
}): NativeCloudModel | null {
  if (daemon.provider !== 'anthropic') return null;
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) throw new Error('an outside tool on an Anthropic model needs ANTHROPIC_API_KEY');
  return { provider: 'anthropic', model: daemon.modelId, apiKey };
}

function externalBookFor(
  ctx: EvalContext,
  task: Task,
): { book?: { name: string; description: string } } {
  return ctx.taskStrategy?.bookDescription && task.craftbook.description
    ? { book: { name: task.craftbook.name, description: task.craftbook.description } }
    : {};
}

/**
 * An outside tool has no artifacts drawer, so a deliverable the contract keeps
 * there (cohort-analysis's tasks/eval/readout.md) is written into the folder
 * at the same path; deliver it where the person would find it.
 */
async function deliverDrawerDeliverables(
  ctx: EvalContext,
  projectId: string,
  task: Task,
  label: string,
): Promise<void> {
  for (const path of contractDrawerPaths(task)) {
    const text = await ctx.client
      .fetchProjectWorkspaceBlob(projectId, path)
      .then((blob) => blob.text())
      .catch(() => null);
    if (text === null) continue;
    await ctx.client.writeProjectArtifact(projectId, path, text);
    ctx.log(`[${label}] delivered ${path} from the folder to the artifacts drawer`);
  }
}

async function ensureWorkspaceToolsetsForWorker(
  client: GezelClient,
  workerId: string,
): Promise<void> {
  for (const id of WORKSPACE_EVAL_TOOLSET_IDS) {
    await client.installToolset(id, {
      scope: { kind: 'gezel', gezelId: workerId },
    });
  }
}

async function ensureCraftbookTaskToolsetsForWorker(
  client: GezelClient,
  workerId: string,
): Promise<void> {
  for (const id of CRAFTBOOK_TASK_EVAL_TOOLSET_IDS) {
    await client.installToolset(id, {
      scope: { kind: 'gezel', gezelId: workerId },
    });
  }
}

const TASK_NOTES_WORKSPACE_PATHS = [
  'task-notes.md',
  'task_notes.md',
  'notes/task-notes.md',
  'notes/task_notes.md',
] as const;

async function workspaceTaskNotesText(client: GezelClient, projectId: string): Promise<string[]> {
  const notes: string[] = [];
  for (const path of TASK_NOTES_WORKSPACE_PATHS) {
    try {
      const blob = await client.fetchProjectWorkspaceBlob(projectId, path);
      const text = await blob.text();
      if (text.trim().length > 0) notes.push(text);
    } catch {
      // Missing note aliases are expected while the model is still working.
    }
  }
  return notes;
}

async function artifactNearMiss(
  client: GezelClient,
  projectId: string,
  filePath: string,
): Promise<MissingDeliverableNearMiss | undefined> {
  try {
    const artifact = await client.readProjectArtifact(projectId, filePath);
    if (!artifact.content) return undefined;
    return {
      path: filePath,
      location: `artifacts/${artifact.path || filePath}`,
      bytes: artifact.content.length,
    };
  } catch {
    return undefined;
  }
}

async function documentNearMiss(
  client: GezelClient,
  filePath: string,
): Promise<MissingDeliverableNearMiss | undefined> {
  try {
    const document = await client.readDocument(filePath);
    if (!document.content) return undefined;
    const location =
      document.kind === 'artifact' && document.resolvedFrom
        ? `artifacts/${document.resolvedFrom.relativePath}`
        : document.kind === 'project-document'
          ? `project-documents/${document.path || filePath}`
          : `documents/${document.path || filePath}`;
    return {
      path: filePath,
      location,
      bytes: document.content.length,
    };
  } catch {
    return undefined;
  }
}

async function wrongSurfaceNearMiss(
  client: GezelClient,
  projectId: string,
  filePath: string,
): Promise<MissingDeliverableNearMiss | undefined> {
  return (
    (await documentNearMiss(client, filePath)) ??
    (await artifactNearMiss(client, projectId, filePath)) ??
    (await workspaceNearMiss(client, projectId, filePath))
  );
}

/**
 * The mirror of {@link artifactNearMiss}: an ARTIFACT deliverable the model
 * wrote to the workspace instead.
 *
 * Its absence was the asymmetry that made three trials unrecoverable on the
 * 2026-09-02 sweep. `codemod-sweep` declares all four deliverables
 * `artifact: true` at `{{task.dir}}`; both models placed the earlier ones in
 * the drawer and wrote `review.md` to the workspace, and the harness answered
 * with "tasks/1/review.md is 0 bytes" and "not found" while the file sat on
 * disk at 1856 B one surface over. Feedback a model can check and find false
 * is worse than none: it teaches it to distrust the channel, and it cannot
 * suggest the one-token fix (`write_artifact`, not `write_file`).
 *
 * Cheap because it only runs once the deliverable has already been read as
 * missing on its declared surface.
 */
async function workspaceNearMiss(
  client: GezelClient,
  projectId: string,
  filePath: string,
): Promise<MissingDeliverableNearMiss | undefined> {
  try {
    const blob = await client.fetchProjectWorkspaceBlob(projectId, filePath);
    const text = await blob.text();
    if (!text) return undefined;
    return { path: filePath, location: `workspace/${filePath}`, bytes: text.length };
  } catch {
    return undefined;
  }
}

async function taskNotesTextForSpec(
  client: GezelClient,
  projectId: string,
  spec: CraftbookEvalSpec,
): Promise<{ text: string; taskCount: number; matchingCraftbookTaskCount: number }> {
  const listed = await client.listProjectTasks(projectId);
  const taskNotes: string[] = [];
  let matchingCraftbookTaskCount = 0;
  for (const task of listed.tasks) {
    const craftbookMatches = taskMatchesCraftbook(task, spec);
    if (craftbookMatches) matchingCraftbookTaskCount++;
    if (spec.success.taskNotes?.requireCraftbookTask && !craftbookMatches) continue;
    const { notes } = await client.listTaskNotes(task.projectId, task.num);
    for (const note of notes) {
      taskNotes.push(note.text);
    }
  }
  taskNotes.push(...(await workspaceTaskNotesText(client, projectId)));
  return {
    text: taskNotes.join('\n\n'),
    taskCount: listed.tasks.length,
    matchingCraftbookTaskCount,
  };
}

function normalizedPath(path: string): string {
  return path
    .trim()
    .replace(/^\.?\/+/, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/**
 * Whether a path is one of a contract's declared deliverable paths or lies
 * inside one (a declared folder such as `invoices`). `./`, the project
 * itself, declares no file.
 */
export function contractDeclaresPath(declaredPaths: readonly string[]): (path: string) => boolean {
  const declared = declaredPaths.map(normalizedPath).filter(Boolean);
  return (path) => {
    const p = normalizedPath(path);
    return declared.some((d) => p === d || p.startsWith(`${d}/`));
  };
}

/**
 * A strategy arm is judged on results, not on the files its recipe writes
 * along the way: an outcome run that never writes `repro.md` has not failed.
 * Process files are the files the book's own steps write or gate on
 * (`advanceWhen`, gate checks) that its contract does not declare as
 * deliverables. The test's deliverables and checks that read one are
 * dropped, with the other ways a test grades the recipe being followed: the
 * task-notes requirement, History evidence, and required tool calls (a
 * deck's `preview_document`). The seeded-read requirement is the scenario's
 * to report. Everything else stays, including request-log assertions,
 * oracle checks on source files, and hidden tests.
 */
export function contractScopedSpec(
  spec: CraftbookEvalSpec,
  task: Pick<Task, 'craftbook' | 'num' | 'artifactDir'>,
): { spec: CraftbookEvalSpec; dropped: string[] } {
  const contract = task.craftbook.contract;
  if (!contract) return { spec, dropped: [] };
  // The task's steps are interpolated; the test's paths may still say
  // `{{task.dir}}/repro.md`. Compared raw they never matched, and outcome
  // runs were failed for skipping process files (pilot, 2026-10-23).
  const tokens = {
    'task.dir': task.artifactDir ?? `tasks/${task.num}`,
    'task.num': String(task.num),
  };
  const resolved = (path: string) => interpolateTaskTokens(path, tokens);
  const isDeclared = contractDeclaresPath(
    contract.deliverables
      .flatMap((d) => [d.path, d.textSource?.path])
      .filter((p): p is string => typeof p === 'string'),
  );
  // The fields a check names a produced file by. Inputs (`sourceFiles`,
  // `sourcePath`) are left out: a recipe gate that cites the brief must not
  // make the brief a process file.
  const filesOf = (check: object): string[] => {
    const c = check as Record<string, unknown>;
    return [
      ...['file', 'outlineFile', 'batchesFile'].flatMap((key) =>
        typeof c[key] === 'string' ? [c[key] as string] : [],
      ),
      ...(Array.isArray(c.files) ? c.files.filter((f): f is string => typeof f === 'string') : []),
    ];
  };
  const recipe = task.craftbook.sourceSteps?.length
    ? task.craftbook.sourceSteps
    : task.craftbook.steps;
  const processFiles = new Set<string>();
  for (const step of recipe) {
    const written = [
      ...(step.advanceWhen?.file ? [step.advanceWhen.file] : []),
      ...(step.gate && 'checks' in step.gate ? (step.gate.checks ?? []).flatMap(filesOf) : []),
    ];
    for (const file of written) if (!isDeclared(file)) processFiles.add(normalizedPath(file));
  }
  // A step can also write a working file that only its prompt names, such as
  // album-curate's caption evidence. In the drawer, a graded file that neither
  // the contract nor the request asks for is one of those.
  for (const { path, artifact } of spec.success.deliverables ?? []) {
    if (artifact && !isDeclared(resolved(path)) && !promptNamesPath(spec.prompt ?? '', path)) {
      processFiles.add(normalizedPath(resolved(path)));
    }
  }
  const isProcess = (path: string) => processFiles.has(normalizedPath(resolved(path)));
  const readsProcess = (check: object) => filesOf(check).some(isProcess);
  const dropped: string[] = [];
  const deliverables = (spec.success.deliverables ?? []).flatMap((d) => {
    if (isProcess(d.path)) {
      dropped.push(d.path);
      return [];
    }
    if (!d.checks?.some(readsProcess)) return [d];
    dropped.push(...d.checks.flatMap((check) => filesOf(check).filter(isProcess)));
    return [{ ...d, checks: d.checks.filter((check) => !readsProcess(check)) }];
  });
  const checks = spec.success.checks?.filter((check) => {
    if (!readsProcess(check)) return true;
    dropped.push(...filesOf(check).filter(isProcess));
    return false;
  });
  const requiredTools = (spec.success.mocks ?? []).flatMap((m) => m.requiredTools ?? []);
  if (requiredTools.length > 0) dropped.push(`required tool calls (${requiredTools.join(', ')})`);
  const mocks = spec.success.mocks?.map(({ requiredTools: _process, ...rest }) => rest);
  if (spec.success.history?.length) {
    dropped.push(`History evidence (${spec.success.history.map((h) => h.kind).join(', ')})`);
  }
  if (spec.success.taskNotes) dropped.push('task notes');
  const { taskNotes: _notes, history: _history, ...success } = spec.success;
  return {
    spec: {
      ...spec,
      success: {
        ...success,
        ...(spec.success.deliverables ? { deliverables } : {}),
        ...(checks ? { checks } : {}),
        ...(mocks ? { mocks } : {}),
      },
    },
    dropped: [...new Set(dropped)],
  };
}

function taskMatchesCraftbook(task: Task, spec: CraftbookEvalSpec): boolean {
  const sourceIds = task.sourceCraftbookIds?.map((source) => source.catalogId) ?? [];
  return task.craftbook.id === spec.craftbookId || sourceIds.includes(spec.craftbookId);
}

function taskSummary(task: Task): string {
  const steps = task.craftbook.steps
    .map((step) => {
      const gate = step.gate ? ' gate' : '';
      const advance = step.advanceWhen ? ` advanceWhen=${step.advanceWhen.file}` : '';
      const terminal = step.terminal ? ' terminal' : '';
      return `- ${step.id}: ${step.name}${gate}${advance}${terminal}`;
    })
    .join('\n');
  const outcomes = (task.outcomes ?? [])
    .map((outcome, index) => `${index + 1}. ${outcome.text}`)
    .join('\n');
  return [
    `Task ${task.ref}: ${task.title}`,
    `status: ${task.status}`,
    `description: ${task.description ?? ''}`,
    `outcomes:\n${outcomes || '(none)'}`,
    `steps:\n${steps || '(none)'}`,
    `craftbookParams: ${JSON.stringify(task.craftbookParams ?? {})}`,
  ].join('\n');
}

/**
 * Where harness feedback about this spec's craftbook task must land: the
 * active step of the first matching task a step session can act on (active
 * before paused). `undefined` when no such task exists yet, or it finished —
 * the caller then keeps ordinary routing.
 */
async function craftbookTaskStepRoute(
  client: GezelClient,
  projectId: string,
  spec: CraftbookEvalSpec,
): Promise<TaskStepRoute | undefined> {
  try {
    const listed = await client.listProjectTasks(projectId);
    const matching = listed.tasks
      .filter((task) => taskMatchesCraftbook(task, spec))
      .sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active'));
    for (const task of matching) {
      const route = taskStepRouteFor(task, projectId, listed.waiting ?? []);
      if (route) return route;
    }
  } catch {
    // Routing is advisory: with no task listing the ordinary path applies.
  }
  return undefined;
}

function taskAssigneeGezelId(task: Task): string | undefined {
  const assignee = task.assignee as { kind?: string; gezelId?: string } | undefined;
  return assignee?.kind === 'gezel' ? assignee.gezelId : undefined;
}

/**
 * Activations of one step that still count as progress. A loop that keeps
 * re-entering the same steps stops earning milestones here, so an unbounded
 * `evaluate → build` cycle holds the plateau key and the retry loop can still
 * judge it.
 */
export const CRAFTBOOK_STEP_MILESTONE_CAP = 3;

/**
 * How far the craftbook task has walked, as a number the retry-loop plateau
 * key can carry (`TrialFinalSniff.milestones`): Σ min(activations, cap) over
 * every step, plus one per completed task.
 *
 * Without it the plateau key held through real step transitions. On
 * craftbook-spreadsheet-model (2026-09-30) the task went scope → build →
 * evaluate → build while the check score sat at 5/6, because the one failing
 * check was "has not reached a terminal step" — a condition the whole walk
 * leaves unchanged — and the retry loop charged the entire walk to one
 * plateau.
 *
 * Counts ACTIVATIONS (`attemptCount`) only. Gate rejections
 * (`gateAttempts`) hold a step active without re-activating it, so a model
 * resubmitting the same failing deliverable does not move this.
 */
export function craftbookStepMilestones(
  tasks: ReadonlyArray<{ status?: string; craftbook: { steps: readonly object[] } }>,
): number {
  let total = 0;
  for (const task of tasks) {
    for (const step of task.craftbook.steps) {
      total += Math.min(stepActivations(step), CRAFTBOOK_STEP_MILESTONE_CAP);
    }
    if (task.status === 'complete') total += 1;
  }
  return total;
}

async function taskGraphTextForSpec(
  client: GezelClient,
  projectId: string,
  spec: CraftbookEvalSpec,
  opts: { requireFinished?: boolean } = {},
): Promise<{
  text: string;
  progress: string;
  failures: string[];
  authoringGezelId?: string;
  workflowRunning: boolean;
  /** Set for workflow / terminal-step specs; see `craftbookStepMilestones`. */
  stepMilestones?: number;
  /** The book's task status, when it has stopped short of finishing. */
  stoppedAs?: 'paused' | 'canceled';
}> {
  const listed = await client.listProjectTasks(projectId);
  const matching = listed.tasks.filter((task) => taskMatchesCraftbook(task, spec));
  const failures: string[] = [];
  const requireCraftbookTask =
    spec.mode === 'workflow' || spec.success.taskGraph?.requireCraftbookTask === true;
  const requireTerminalStep =
    spec.mode === 'workflow' || spec.success.taskGraph?.requireTerminalStep === true;
  if (requireCraftbookTask && matching.length === 0) {
    failures.push(
      `no task sourced from craftbook ${spec.craftbookId}; saw ${listed.tasks.length} task(s)`,
    );
  }
  // Workflow and strategy runs finish when the task does: its own gates have accepted
  // the result. "The terminal step is active" is not that for an outcome
  // task, whose only step is terminal from the start, so judging on it
  // stopped outcome runs before their contract gate ever ran.
  if ((opts.requireFinished || spec.mode === 'workflow') && matching.length > 0) {
    if (!matching.some((task) => task.status === 'complete')) {
      failures.push(
        `task sourced from craftbook ${spec.craftbookId} has not finished: its gates have not accepted the result yet`,
      );
    }
  } else if (requireTerminalStep && matching.length > 0) {
    const reachedTerminal = matching.some((task) => {
      if (task.status === 'complete') return true;
      const active = task.craftbook.steps.find((step) => step.id === task.activeStepId);
      return active?.terminal === true;
    });
    if (!reachedTerminal) {
      failures.push(
        `task sourced from craftbook ${spec.craftbookId} has not reached a terminal step`,
      );
    }
  }
  const stopped = matching.find((task) => task.status === 'paused' || task.status === 'canceled');

  const authoringTask = matching[0];
  let draftTask: Task | null = null;
  const draftRef = authoringTask?.craftbookParams?.draftRef;
  if (spec.success.taskGraph?.requireDraftRef && !draftRef) {
    failures.push(`no draftRef found on task sourced from craftbook ${spec.craftbookId}`);
  }
  if (draftRef) {
    try {
      draftTask = await client.getTaskByRef(draftRef);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`could not read draft task ${draftRef}: ${msg}`);
    }
  }

  const draftChecks = spec.success.taskGraph?.draft;
  if (draftChecks) {
    if (!draftTask) {
      failures.push('no draft task available for taskGraph.draft checks');
    } else {
      if (draftChecks.status && draftTask.status !== draftChecks.status) {
        failures.push(
          `draft ${draftTask.ref} status ${draftTask.status}; expected ${draftChecks.status}`,
        );
      }
      if (
        draftChecks.minDescriptionBytes !== undefined &&
        (draftTask.description ?? '').length < draftChecks.minDescriptionBytes
      ) {
        failures.push(
          `draft ${draftTask.ref} description is ${(draftTask.description ?? '').length} bytes; expected at least ${draftChecks.minDescriptionBytes}`,
        );
      }
      if (
        draftChecks.minOutcomes !== undefined &&
        (draftTask.outcomes ?? []).length < draftChecks.minOutcomes
      ) {
        failures.push(
          `draft ${draftTask.ref} has ${(draftTask.outcomes ?? []).length} outcomes; expected at least ${draftChecks.minOutcomes}`,
        );
      }
      if (
        draftChecks.minSteps !== undefined &&
        draftTask.craftbook.steps.length < draftChecks.minSteps
      ) {
        failures.push(
          `draft ${draftTask.ref} has ${draftTask.craftbook.steps.length} steps; expected at least ${draftChecks.minSteps}`,
        );
      }
      if (draftChecks.requireTerminalVerification) {
        const hasVerification = draftTask.craftbook.steps.some((step) => {
          if (!step.terminal) return false;
          const text = JSON.stringify(step).toLowerCase();
          return text.includes('verify') || text.includes('outcome') || text.includes('evidence');
        });
        if (!hasVerification) {
          failures.push(`draft ${draftTask.ref} has no terminal verification/outcomes step`);
        }
      }
      if (draftChecks.requireGatedBuildSteps) {
        const buildSteps = draftTask.craftbook.steps.filter((step) => !step.terminal);
        const ungated = buildSteps.filter((step) => !step.gate && !step.advanceWhen);
        if (buildSteps.length === 0) {
          failures.push(`draft ${draftTask.ref} has no non-terminal build steps`);
        } else if (ungated.length > 0) {
          failures.push(
            `draft ${draftTask.ref} has ungated build steps: ${ungated.map((step) => step.id).join(', ')}`,
          );
        }
      }
    }
  }

  return {
    text: [
      `Project tasks: ${listed.tasks.length}`,
      `Matching craftbook tasks: ${matching.length}`,
      authoringTask ? `Authoring task:\n${taskSummary(authoringTask)}` : 'Authoring task: (none)',
      draftTask ? `Draft task:\n${taskSummary(draftTask)}` : 'Draft task: (none)',
    ].join('\n\n'),
    progress: taskProgressFingerprint([
      ...matching,
      ...(draftTask && !matching.includes(draftTask) ? [draftTask] : []),
    ]),
    failures,
    ...(stopped ? { stoppedAs: stopped.status as 'paused' | 'canceled' } : {}),
    // An ACTIVE task is a running workflow, full stop — terminal-ness of the
    // active step says where the workflow is, not whether it is still working.
    //
    // This used to also require a non-terminal active step, which was harmless
    // only while terminal steps did no work. Tier-collapse breaks that
    // assumption: it folds the terminal tail INTO the last working step, so a
    // tiny-tier run's final step is both terminal and the one that writes the
    // deck and converts it. The trial was then declared over the instant that
    // step activated — every tiny run died with zero tool calls on it,
    // independent of the model. Stalls are the soft/hard progress timeouts'
    // job; they are the mechanism that can actually tell "stopped" from
    // "still going", which a structural guess cannot.
    workflowRunning: matching.some((task) => task.status === 'active'),
    ...(authoringTask ? { authoringGezelId: taskAssigneeGezelId(authoringTask) } : {}),
    ...(requireTerminalStep ? { stepMilestones: craftbookStepMilestones(matching) } : {}),
  };
}

/**
 * The path tokens this run handed its workers: every craftbook param value
 * plus the step prompts' own backticked path examples, interpolated with
 * those params. Mirrors the runtime's `taskSuppliedCitationPaths` — the
 * grader must forgive exactly what production forgives, or it judges honest
 * work more harshly than the product ever would.
 */
/**
 * Resolve `{{task.dir}}` / `{{task.num}}` against the craftbook task this run
 * actually created, so a sidecar can grade the SHIPPED default working folder
 * (`artifacts/tasks/<num>/`) instead of pinning a shared `tasks/eval`.
 *
 * The pin existed because the kickoff prompt is sent before any task exists,
 * so a stable name was the only thing the grader could refer to. That is only
 * true up front: by grading time the task is on disk with its own `num`, so
 * the grader can resolve the real folder. Returns null when no craftbook task
 * matched — callers then leave tokens untouched and the check fails loudly on
 * a literal `{{task.dir}}` rather than silently grading the wrong tree.
 */
async function resolveTaskTokens(
  client: GezelClient,
  projectId: string,
  spec: CraftbookEvalSpec,
): Promise<Record<string, string> | null> {
  try {
    const listed = await client.listProjectTasks(projectId);
    const matching = listed.tasks.filter((task) => taskMatchesCraftbook(task, spec));
    const task = matching[0] ?? listed.tasks[0];
    if (!task) return null;
    return { 'task.dir': `tasks/${task.num}`, 'task.num': String(task.num) };
  } catch {
    return null;
  }
}

/** Rewrite `{{task.*}}` tokens in every path-bearing field of a check set. */
export function interpolateTaskTokens<T>(value: T, tokens: Record<string, string>): T {
  const sub = (raw: string): string =>
    raw.replace(/\{\{\s*(task\.(?:dir|num))\s*\}\}/g, (whole, key: string) => tokens[key] ?? whole);
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return sub(node);
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
    }
    return node;
  };
  return walk(value) as T;
}

export function knownCitationPathsForSpec(spec: CraftbookEvalSpec): string[] {
  // `workPath` is deliberately NOT pinned by sidecars any more — the book's
  // own `{{task.dir}}` default drives it. Substitute that default here so the
  // book's forward references (`{{workPath}}/outline.md`) still reduce to a
  // task token the grader can resolve once the run has a task.
  const params: Record<string, string> = {
    workPath: '{{task.dir}}',
    ...(spec.setup?.craftbookParams ?? {}),
  };
  const interpolate = (raw: string): string =>
    raw.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (whole, key: string) => params[key] ?? whole);
  const out = new Set<string>();
  for (const value of Object.values(params)) {
    const v = String(value).trim();
    if (v) out.add(v);
  }
  for (const token of spec.stepPathTokens ?? []) {
    const t = interpolate(token).trim().replace(/^"|"$/g, '');
    // A surviving `{{task.*}}` is NOT unresolvable — the grader substitutes it
    // against the real task once the run has one. Dropping it here discarded
    // the book's own forward references (`{{workPath}}/outline.md`, which now
    // interpolates to `{{task.dir}}/outline.md`), so a packet naming the file
    // it is about to write read as a fabricated citation.
    if (!t) continue;
    if (t.includes('{{') && !/\{\{\s*task\.(?:dir|num)\s*\}\}/.test(t)) continue;
    out.add(t);
  }
  return [...out];
}

export function successChecksForSpec(spec: CraftbookEvalSpec) {
  const checks = [...(spec.success.checks ?? [])];
  for (const deliverable of spec.success.deliverables ?? []) {
    const gate = completionGate(
      {
        path: deliverable.path,
        kind: deliverable.kind,
        ...(deliverable.minBytes !== undefined ? { minBytes: deliverable.minBytes } : {}),
      },
      'eval',
      1,
    );
    for (const check of [...(gate.checks ?? []), ...(deliverable.checks ?? [])]) {
      // The verifier script lives in the harness workspace. File checks default
      // to the deliverable's surface and can explicitly select the other one.
      if (
        deliverable.artifact &&
        check.kind !== 'nodeScriptPasses' &&
        check.kind !== 'nodeRuns' &&
        !('artifact' in check)
      ) {
        checks.push({ ...check, artifact: true } as CraftbookEvalGateCheck);
      } else {
        checks.push(check);
      }
    }
  }
  if (spec.success.taskNotes) {
    checks.push({
      kind: 'minBytes',
      file: 'task-notes.md',
      bytes: spec.success.taskNotes.minBytes ?? 120,
    });
    checks.push(...(spec.success.taskNotes.checks ?? []));
  }
  if (spec.success.taskGraph) {
    checks.push({
      kind: 'minBytes',
      file: 'task-graph.md',
      bytes: 120,
    });
    checks.push(...(spec.success.taskGraph.checks ?? []));
  }
  return checks;
}

export async function evaluateHistoryExpectations(
  client: GezelClient,
  projectId: string,
  expectations: NonNullable<CraftbookEvalSpec['success']['history']>,
): Promise<string[]> {
  const failures: string[] = [];
  for (const expectation of expectations) {
    const { entries } = await client.listHistory({
      projectId,
      kind: expectation.kind,
      limit: 1_000,
    });
    const matching = entries.filter((entry) => {
      if (entry.entryType !== 'event' || entry.kind !== expectation.kind) return false;
      if (expectation.summaryPattern) {
        let pattern: RegExp;
        try {
          pattern = new RegExp(expectation.summaryPattern, expectation.flags);
        } catch {
          return false;
        }
        if (!pattern.test(entry.summary)) return false;
      }
      return Object.entries(expectation.details ?? {}).every(
        ([key, value]) => entry.details?.[key] === value,
      );
    });
    const required = expectation.minEntries ?? 1;
    if (matching.length < required) {
      const detailText = Object.entries(expectation.details ?? {})
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(', ');
      failures.push(
        `history ${expectation.kind} matched ${matching.length}/${required}${detailText ? ` (${detailText})` : ''}`,
      );
    }
    if (expectation.maxEntries !== undefined && matching.length > expectation.maxEntries) {
      failures.push(
        `history ${expectation.kind} matched ${matching.length}; expected at most ${expectation.maxEntries}`,
      );
    }
  }
  return failures;
}

export async function evaluateUnchangedFixtures(
  workspace: CraftbookEvalWorkspace,
  spec: CraftbookEvalSpec,
  substitute: (value: string) => string,
): Promise<string[]> {
  const failures: string[] = [];
  for (const [surface, paths] of [
    ['workspace', spec.success.unchangedFixtures],
    ['artifact', spec.success.unchangedArtifacts],
  ] as const) {
    if (!paths?.length) continue;
    const fixtures = new Map(
      (spec.setup?.files ?? [])
        .filter((file) => (file.surface ?? 'workspace') === surface)
        .map((file) => [file.path, file]),
    );
    for (const path of paths) {
      const label = `unchanged ${surface === 'workspace' ? 'fixture' : 'artifact'} ${path}`;
      const fixture = fixtures.get(path);
      if (!fixture) {
        failures.push(`${label} is not defined in setup.files`);
        continue;
      }
      let actual: Uint8Array | string | null | undefined;
      let matches: boolean;
      if (fixture.contentBase64 !== undefined) {
        actual =
          surface === 'artifact'
            ? await workspace.readArtifactBytes?.(path)
            : await workspace.readBytes?.(path);
        matches = actual != null && Buffer.from(fixture.contentBase64, 'base64').equals(actual);
      } else {
        actual =
          surface === 'artifact'
            ? await workspace.readArtifact?.(path)
            : await workspace.read(path);
        matches = actual === substitute(fixture.content);
      }
      if (actual == null)
        failures.push(
          `${label} was deleted or could not be read — restore it byte-for-byte. This workflow must preserve the original file.`,
        );
      else if (!matches)
        failures.push(
          `${label} differs from its seeded content — revert it byte-for-byte. This workflow must preserve the original file.`,
        );
    }
  }
  return failures;
}

function failureMentionsPath(failure: string, path: string): boolean {
  return (
    failure === path ||
    failure.startsWith(`${path} `) ||
    failure.startsWith(`${path}:`) ||
    failure.startsWith(`${path} is`) ||
    failure.startsWith(`${path} contains`) ||
    failure.startsWith(`${path} should`)
  );
}

function failureReferencesPath(failure: string, path: string): boolean {
  return failureMentionsPath(failure, path) || failure.includes(path);
}

/**
 * Is this repair target actually the subject of an outstanding failure?
 *
 * `repairDeliverableForFailures` ends in `?? deliverables[0]`, so when no
 * failure names any deliverable — the remaining gate is a directory glob,
 * a count, or an executable check — the repair target silently becomes the
 * FIRST deliverable, which by then is usually one that already passes.
 * Feeding that to the stale-no-write watchdog inverts its meaning: a
 * finished file is supposed to stop changing.
 *
 * Wild-caught on craftbook-invoice-run. It reached 7/8 with report.md
 * complete and one gate left — "found 0 html file(s) in invoices/, need
 * >= 3", which names a directory and no deliverable. Five minutes later
 * the trial was failed for report.md "having unchanged content", 24
 * minutes inside its ceiling, while the model was working on the invoices
 * the gate had asked for.
 */
export function staleNoWriteTargetIsFailing(
  failures: readonly string[],
  deliverablePath: string,
): boolean {
  return failures.some((failure) => failureReferencesPath(failure, deliverablePath));
}

/**
 * Pick the deliverable the current failures are about, or nothing.
 *
 * This used to end in `?? deliverables[0]`, which is wrong whenever the
 * remaining gate is about something that is not a deliverable at all — an
 * unchanged-fixture check, a directory glob, a count, an executable
 * assertion. The blind fallback then named a file that was very often
 * PASSING, and two consumers acted on it:
 *
 *   - the repair feedback told the model to edit that file in place and
 *     "do NOT recreate" it;
 *   - the stale-no-write watchdog waited for that file to change and
 *     failed the trial when it did not.
 *
 * Both wild-caught in one sweep. craftbook-code-review modified
 * `src/payment.js` — a fixture a REVIEW must not touch, so a real and
 * well-caught failure — and then spent eleven minutes being told to fix
 * `reviews/rev-eval-1/report.md`, which was passing, before being killed
 * for stubbornly rewriting it. craftbook-invoice-run reached 7/8 with one
 * directory-glob gate outstanding and was failed for `report.md` "having
 * unchanged content", which is what a finished file is supposed to do.
 *
 * With no deliverable named, the honest answer is that there is no
 * deliverable repair target. The feedback still carries the real failure
 * text; it just stops attributing it to the wrong file.
 */
export function repairDeliverableForFailures(
  spec: CraftbookEvalSpec,
  failures: readonly string[],
): CraftbookEvalDeliverable | undefined {
  const deliverables = spec.success.deliverables ?? [];
  return (
    deliverables.find((deliverable) =>
      failures.some((failure) => failureMentionsPath(failure, deliverable.path)),
    ) ??
    // Looser second pass: `failureReferencesPath` also accepts a bare
    // substring, which catches a checker that prints the path without the
    // surrounding grammar `failureMentionsPath` looks for.
    deliverables.find((deliverable) =>
      failures.some((failure) => failureReferencesPath(failure, deliverable.path)),
    )
  );
}

function repairFailuresForDeliverable(
  failures: readonly string[],
  deliverable: CraftbookEvalDeliverable | undefined,
): string[] {
  if (!deliverable) return prioritizeRepairFailures(failures);
  const local = failures.filter((failure) => failureReferencesPath(failure, deliverable.path));
  return prioritizeRepairFailures(local.length > 0 ? local : failures);
}

function repairTargetForFailures(
  spec: CraftbookEvalSpec,
  failures: readonly string[],
): {
  deliverable: CraftbookEvalDeliverable | undefined;
  failures: string[];
} {
  const deliverables = spec.success.deliverables ?? [];
  const prioritized = prioritizeRepairFailuresForTarget(deliverables, failures);
  const executableSemanticDependency = executableSemanticDependencyDeliverable(
    deliverables,
    failures,
  );
  if (executableSemanticDependency) {
    return {
      deliverable: executableSemanticDependency,
      failures: repairFailuresForDeliverable(failures, executableSemanticDependency),
    };
  }
  const executableAssertionDependency = executableAssertionDependencyDeliverable(
    deliverables,
    failures,
  );
  if (executableAssertionDependency) {
    return {
      deliverable: executableAssertionDependency,
      failures: repairFailuresForDeliverable(failures, executableAssertionDependency),
    };
  }
  const executableDependency = prioritized
    .map((failure) => executableFailureDependencyDeliverable(deliverables, failure))
    .find((deliverable): deliverable is CraftbookEvalDeliverable => deliverable !== undefined);
  if (executableDependency) {
    return {
      deliverable: executableDependency,
      failures: repairFailuresForDeliverable(failures, executableDependency),
    };
  }
  const firstPath = prioritized.find((failure) =>
    deliverables.some((deliverable) => failureMentionsPath(failure, deliverable.path)),
  );
  const deliverableFromPriority = firstPath
    ? deliverables.find((deliverable) => failureMentionsPath(firstPath, deliverable.path))
    : undefined;
  const deliverable = deliverableFromPriority ?? repairDeliverableForFailures(spec, failures);
  return {
    deliverable,
    failures: repairFailuresForDeliverable(failures, deliverable),
  };
}

function executableSemanticDependencyDeliverable(
  deliverables: readonly CraftbookEvalDeliverable[],
  failures: readonly string[],
): CraftbookEvalDeliverable | undefined {
  const executableFailure = failures.find(isExecutableFailure);
  if (!executableFailure) return undefined;
  const directDeliverable = deliverables.find((deliverable) =>
    failureMentionsPath(executableFailure, deliverable.path),
  );
  if (!directDeliverable || directDeliverable.kind !== 'code-with-tests') return undefined;
  if (
    failures.some(
      (failure) =>
        isSevereMinBytesFailure(failure) && failureMentionsPath(failure, directDeliverable.path),
    )
  ) {
    return undefined;
  }
  return deliverables.find(
    (deliverable) =>
      deliverable.path !== directDeliverable.path &&
      deliverable.kind === 'code-module' &&
      failures.some(
        (failure) =>
          failureMentionsPath(failure, deliverable.path) &&
          !isMinBytesFailure(failure) &&
          !isExecutableFailure(failure),
      ),
  );
}

function executableAssertionDependencyDeliverable(
  deliverables: readonly CraftbookEvalDeliverable[],
  failures: readonly string[],
): CraftbookEvalDeliverable | undefined {
  const executableFailure = failures.find(isExecutableFailure);
  if (!executableFailure) return undefined;
  if (
    /SyntaxError|ERR_MODULE_NOT_FOUND|Identifier .+ already been declared/i.test(executableFailure)
  ) {
    return undefined;
  }
  if (
    !/AssertionError|mismatch|Expected .* got|FAIL:\s*(GET|POST|PUT|PATCH|DELETE)\s+\//i.test(
      executableFailure,
    )
  ) {
    return undefined;
  }
  const directDeliverable = deliverables.find((deliverable) =>
    failureMentionsPath(executableFailure, deliverable.path),
  );
  if (!directDeliverable || directDeliverable.kind !== 'code-with-tests') return undefined;
  if (
    failures.some(
      (failure) =>
        isSevereMinBytesFailure(failure) && failureMentionsPath(failure, directDeliverable.path),
    )
  ) {
    return undefined;
  }
  return deliverables.find(
    (deliverable) =>
      deliverable.path !== directDeliverable.path && deliverable.kind === 'code-module',
  );
}

function prioritizeRepairFailuresForTarget(
  deliverables: readonly CraftbookEvalDeliverable[],
  failures: readonly string[],
): string[] {
  const prioritized = prioritizeRepairFailures(failures);
  const severeMinBytesPaths = new Set(
    failures
      .filter(isSevereMinBytesFailure)
      .map((failure) => deliverablePathForFailure(deliverables, failure))
      .filter((path): path is string => path !== undefined),
  );
  if (severeMinBytesPaths.size === 0) return prioritized;
  if (failures.some(isEmptyMinBytesFailure)) return prioritized;

  const crossDeliverableSemanticFailures = failures.filter((failure) => {
    if (isMinBytesFailure(failure) || isExecutableFailure(failure)) return false;
    const path = deliverablePathForFailure(deliverables, failure);
    return path !== undefined && !severeMinBytesPaths.has(path);
  });
  if (crossDeliverableSemanticFailures.length === 0) return prioritized;

  const semanticSet = new Set(crossDeliverableSemanticFailures);
  return [
    ...crossDeliverableSemanticFailures,
    ...prioritized.filter((failure) => !semanticSet.has(failure)),
  ];
}

function deliverablePathForFailure(
  deliverables: readonly CraftbookEvalDeliverable[],
  failure: string,
): string | undefined {
  return deliverables.find((deliverable) => failureMentionsPath(failure, deliverable.path))?.path;
}

function executableFailureDependencyDeliverable(
  deliverables: readonly CraftbookEvalDeliverable[],
  failure: string,
): CraftbookEvalDeliverable | undefined {
  if (!isExecutableFailure(failure)) return undefined;
  const directDeliverable = deliverables.find((deliverable) =>
    failureMentionsPath(failure, deliverable.path),
  );
  return deliverables.find(
    (deliverable) =>
      deliverable.path !== directDeliverable?.path &&
      failureReferencesPath(failure, deliverable.path),
  );
}

/**
 * Polls the virtual repair target may hold the channel at an unchanged sniff
 * score before the deliverable branch gets a turn.
 *
 * Deliberately small. The virtual target's message ("drive the task to a
 * terminal step") is the right FIRST instruction and usually the right one for
 * a while — this only fires once it has demonstrably stopped moving the score,
 * at which point a deliverable with a concrete error is the better use of the
 * channel. Both are still reported in `failures`; this only decides which one
 * the repair nudge is addressed to.
 */
const VIRTUAL_TARGET_PLATEAU_LIMIT = 12;

/**
 * Polls a RUNNING workflow gets to itself before the virtual target may tell
 * its owner it has not finished. About two minutes at the 5s cadence — the
 * same reading grace `postMissingDeliverableFeedback` gives a missing file.
 *
 * The generalist A/B dry run (2026-09-18) sent "has not reached a terminal
 * step" to the task owner 20 ms after the task was created, in a plain
 * session that raced the task's own first turn for the engine. The 27B read
 * the task ref as a file path ten times, then edited the ledger fixture back
 * and forth under the real session's feet. A workflow that has just started
 * has, by definition, not reached a terminal step; the message can only be
 * useful once the runtime has demonstrably stopped, which is also why the
 * nudge is held for as long as the owner is mid-turn.
 */
export const RUNNING_WORKFLOW_GRACE_POLLS = 24;

/** Per-trial scenario state keys (`ctx.state`); the scenario object outlives a trial. */
const POLLS_SEEN = 'craftbook-polls-seen';
/** The worker a direct (non-task) kickoff briefed; missing-file feedback goes to it. */
const SETUP_WORKER_ID = 'craftbook-setup-worker-id';
const HARNESS_TASK_GRAPH_LOGGED = 'craftbook-harness-task-graph-logged';
const RESULT_SCOPE = 'craftbook-result-scope';

/** The spec one trial is judged on, settled once the trial's task shows how it runs. */
interface ResultScope {
  spec: CraftbookEvalSpec;
  /** Whether the seeded inputs were read is reported, not judged: a result check reads the result. */
  seededReadsReportOnly: boolean;
}

/**
 * A strategy arm is judged on results. So is a task the product's own `auto`
 * strategy rendered as an outcome: its owner is shown the contract and never
 * the recipe (`procedure: 'none'`), so the recipe's headings, verdict lines and
 * `## Slide N` outline it was graded on were instructions it never read
 * (scorecard 2026-12-04: powerpoint-deck and the developer books, every model).
 */
function resultScopeForTask(
  bookSpec: CraftbookEvalSpec,
  task: Task,
  strategyArm: boolean,
): { scope: ResultScope; note?: string } {
  const outcome = task.craftbook.renderedAs === 'outcome';
  const unscoped = { spec: bookSpec, seededReadsReportOnly: false };
  if (!strategyArm && !outcome) return { scope: unscoped };
  const label = strategyArm ? '[strategy]' : `[outcome] ${task.ref} rendered as an outcome;`;
  if (!task.craftbook.contract) {
    return {
      scope: unscoped,
      note: `${label} ${task.ref} carries no contract; judging the test unchanged`,
    };
  }
  const scoped = contractScopedSpec(bookSpec, task);
  return {
    scope: { spec: scoped.spec, seededReadsReportOnly: true },
    note:
      scoped.dropped.length > 0
        ? `${label} not judging the recipe's process files: ${scoped.dropped.join(', ')}`
        : `${label} the test judges results only; nothing dropped`,
  };
}

function repairVirtualTargetForFailures(
  spec: CraftbookEvalSpec,
  failures: readonly string[],
): { path: 'task-notes.md' | 'task-graph.md'; failures: string[] } | undefined {
  const prioritized = prioritizeRepairFailures(failures);
  if (spec.success.taskNotes) {
    const taskNoteFailures = prioritized.filter((failure) =>
      failureMentionsPath(failure, 'task-notes.md'),
    );
    if (taskNoteFailures.length > 0) {
      return { path: 'task-notes.md', failures: taskNoteFailures };
    }
  }
  if (spec.mode !== 'workflow' && !spec.success.taskGraph) return undefined;
  const taskGraphFailures = prioritized.filter(
    (failure) =>
      failureMentionsPath(failure, 'task-graph.md') ||
      failure.startsWith('no task sourced from craftbook') ||
      failure.startsWith('task sourced from craftbook') ||
      failure.startsWith('no draftRef') ||
      failure.startsWith('no draft task') ||
      failure.startsWith('draft ') ||
      failure.startsWith('could not read draft task'),
  );
  return taskGraphFailures.length > 0
    ? { path: 'task-graph.md', failures: taskGraphFailures }
    : undefined;
}

function taskGraphRepairDirective(
  spec: CraftbookEvalSpec,
  taskGraph: { text: string } | undefined,
): string {
  const authoringRef = taskGraph?.text.match(/Authoring task:\s*Task\s+([^:\n]+):/)?.[1];
  if (spec.mode === 'workflow' && spec.success.taskGraph?.draft === undefined) {
    return [
      'TASK_GRAPH_REPAIR: `task-graph.md` is a virtual grader view of the task graph; do not write, patch, or create a file named `task-graph.md`.',
      authoringRef
        ? `Continue the real craftbook task \`${authoringRef}\` through its active steps and gates.`
        : 'Create or resume the requested craftbook task; an unrelated task does not satisfy this workflow eval.',
      'Use the task tools to inspect the active step, satisfy its real gate, and call `advance_task_step` until a terminal step is active or the task is complete.',
      'Do not replace the craftbook workflow with an ad-hoc file task or a prose-only answer.',
    ].join(' ');
  }
  const draftRef = taskGraph?.text.match(/Draft task:\s*Task\s+([^:\n]+):/)?.[1];
  const draftArg = draftRef ? JSON.stringify(draftRef) : '"<draftRef>"';
  return [
    'TASK_GRAPH_REPAIR: `task-graph.md` is a virtual grader view of the task graph; do not write, patch, or create a file named `task-graph.md`.',
    'Fix the actual draft task with task/craftbook tools, then stop.',
    draftRef
      ? `Target draft task: \`${draftRef}\`.`
      : 'If no draft task exists yet, invoke/start the requested craftbook flow to create the draft task first.',
    'For an ungated-step failure, your next assistant action MUST be a `set_step_deliverable` tool call for one of the named step ids; do not answer in prose and do not write task-graph.md.',
    `For every ungated build step named in the failure, call \`set_step_deliverable({ task: ${draftArg}, stepId: "<stepId>", path: "index.html", kind: "html-page" })\`; this attaches the gate the eval is checking.`,
    `If there are fewer than three steps, add concrete build steps to ${draftArg}, then immediately attach a deliverable with \`set_step_deliverable\`.`,
    `If verification is missing, call \`add_verification_step({ task: ${draftArg} })\`.`,
    'Do not use `update_task` prose/plan text as a substitute for step deliverables; the grader checks the structured task graph.',
  ].join(' ');
}

function isMinBytesFailure(failure: string): boolean {
  return /\bis \d+ bytes, need ≥ \d+/.test(failure);
}

function minBytesRatio(failure: string): number | null {
  const match = failure.match(/\bis (\d+) bytes, need ≥ (\d+)/);
  if (!match) return null;
  const actual = Number(match[1]);
  const required = Number(match[2]);
  if (!Number.isFinite(actual) || !Number.isFinite(required) || required <= 0) return null;
  return actual / required;
}

function isSevereMinBytesFailure(failure: string): boolean {
  const ratio = minBytesRatio(failure);
  return ratio !== null && ratio < 0.5;
}

function isEmptyMinBytesFailure(failure: string): boolean {
  return /\bis 0 bytes, need ≥ \d+/.test(failure);
}

function isExecutableFailure(failure: string): boolean {
  return /\bdid not pass when run with node\b/.test(failure);
}

/**
 * Within the semantic bucket, structural TOTALS (record-count floors,
 * value-conservation counts, file-count floors) outrank per-record field
 * misses. Per-record failures are a treadmill: each nudge headlines a
 * different record ("record 4 is missing caption" → record 5 → record 6)
 * and the model chases them one at a time while the binding gap — two
 * whole records were dropped — never leads. Wild-caught: album-curate
 * (gemma4-e4b, 2026-07-25 matrix) grew the file 4 polls in a row adding
 * captions while the count stayed 8/10 to trial death.
 */
function isStructuralTotalFailure(failure: string): boolean {
  return (
    /\b\d+ record\(s\), need ≥ \d+/.test(failure) ||
    /output carries \d+ value\(s\)/.test(failure) ||
    /value\(s\) in the output appear in no source/.test(failure) ||
    /\bfound \d+ [^,]* file\(s\)/.test(failure)
  );
}

function isPerRecordFieldFailure(failure: string): boolean {
  return /\brecord \d+ (?:is missing|has unexpected)/.test(failure);
}

function orderSemanticFailures(semantic: readonly string[]): string[] {
  const structural = semantic.filter(isStructuralTotalFailure);
  const perRecord = semantic.filter(
    (failure) => !isStructuralTotalFailure(failure) && isPerRecordFieldFailure(failure),
  );
  const rest = semantic.filter(
    (failure) => !isStructuralTotalFailure(failure) && !isPerRecordFieldFailure(failure),
  );
  return [...structural, ...rest, ...perRecord];
}

export function prioritizeRepairFailures(failures: readonly string[]): string[] {
  if (failures.length <= 1) return [...failures];
  const severeMinBytesFailures = failures.filter(isSevereMinBytesFailure);
  const executableFailures = failures.filter(isExecutableFailure);
  const semanticFailures = orderSemanticFailures(
    failures.filter((failure) => !isMinBytesFailure(failure) && !isExecutableFailure(failure)),
  );
  const otherMinBytesFailures = failures.filter(
    (failure) => isMinBytesFailure(failure) && !isSevereMinBytesFailure(failure),
  );
  if (severeMinBytesFailures.length > 0) {
    return [
      ...severeMinBytesFailures,
      ...executableFailures,
      ...semanticFailures,
      ...otherMinBytesFailures,
    ];
  }
  if (executableFailures.length > 0) {
    return [...executableFailures, ...semanticFailures, ...otherMinBytesFailures];
  }
  if (semanticFailures.length === 0) return [...failures];
  return [...semanticFailures, ...otherMinBytesFailures];
}

interface NoWriteRepairState {
  key: string;
  firstSeenAt: number;
  polls: number;
  baselineActivityMs: number;
  lastTextDigest: string;
  rewriteCount: number;
  /** The repair feedback for this key has reached the model; the clock runs from then. */
  feedbackSent: boolean;
}

const NO_WRITE_REPAIR_MIN_POLLS = 3;
const NO_WRITE_REPAIR_MIN_AGE_MS = 60_000;
const NO_WRITE_REPAIR_INFLIGHT_DEFER_MS = 4 * 60_000;

function stableDigest(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

function noWriteRepairKey(args: {
  projectId: string;
  filePath: string;
  failures: readonly string[];
  passed: number;
  total: number;
}): string {
  const failureDigest = stableDigest(args.failures.slice(0, 4).join('\n'));
  return [args.projectId, args.filePath, `${args.passed}/${args.total}`, failureDigest].join(':');
}

async function maxProjectSessionActivityMs(
  client: GezelClient,
  projectId: string,
): Promise<number | null> {
  try {
    const { sessions } = await client.listChatSessions({ projectId });
    let max = 0;
    for (const session of sessions ?? []) {
      const ts = session.lastActivityAt ? Date.parse(session.lastActivityAt) : 0;
      if (Number.isFinite(ts) && ts > max) max = ts;
    }
    return max;
  } catch {
    return null;
  }
}

/**
 * A turn in the project is still working: young, or older and still calling
 * tools. The age alone stopped a repair turn 242 s in, 30 s after its last
 * tool call, while it re-read evidence after two writes the daemon had
 * refused (deep-security-review, qwen3.8-flash-next, 2026-12-08).
 */
async function hasWorkingProjectInflightTurn(
  client: GezelClient,
  projectId: string,
): Promise<boolean> {
  const maybeClient = client as unknown as {
    listInflightTurns?: (opts?: { projectId?: string }) => Promise<{
      inflight?: Array<{ sessionId?: string; projectId?: string; elapsedMs?: number }>;
    }>;
    listSessionTelemetry?: () => Promise<SessionTelemetryListResponse>;
  };
  if (typeof maybeClient.listInflightTurns !== 'function') return false;
  try {
    const { inflight = [] } = await maybeClient.listInflightTurns({ projectId });
    const turns = inflight.filter((turn) => !turn.projectId || turn.projectId === projectId);
    if (turns.some((turn) => (turn.elapsedMs ?? 0) < NO_WRITE_REPAIR_INFLIGHT_DEFER_MS)) {
      return true;
    }
    if (turns.length === 0 || typeof maybeClient.listSessionTelemetry !== 'function') return false;
    const telemetry = await maybeClient.listSessionTelemetry().catch(() => null);
    if (!telemetry) return false;
    return turns.some((turn) => {
      const ago = turn.sessionId ? turnLastToolCallAgoMs(telemetry, turn.sessionId) : undefined;
      return ago !== undefined && ago < NO_WRITE_REPAIR_INFLIGHT_DEFER_MS;
    });
  } catch {
    return false;
  }
}

/**
 * Approve pending command-approval questions through the REAL answer route —
 * in a trial the harness plays the user who clicks Approve. Without this,
 * any book whose gates carry `commandEvidence` stalls at its first
 * `run_package_script`: first-use command consent has no human to answer it,
 * so no run receipt can ever exist and the gate rejects forever. Approving
 * (never declining) is the eval policy — fixtures are trusted by
 * construction, and the decline path is unit-tested service-side.
 */
async function approvePendingCommandQuestions(
  ctx: EvalContext,
  projectId: string,
  spec: CraftbookEvalSpec,
): Promise<void> {
  // Qualification owns all user interaction, including permissions. Leave
  // disabled/scripted/heuristic answers to that single declared policy.
  // Undefined preserves the historical craftbook-eval auto-approval behavior.
  if (ctx.userSimulation !== undefined) return;
  let res: Awaited<ReturnType<typeof ctx.client.listQuestions>> | null = null;
  try {
    res = await ctx.client.listQuestions({ projectId, pending: true });
  } catch {
    // Question polling is opportunistic: old clients, transient route
    // failures, and focused unit-test doubles must not break grading.
    return;
  }
  for (const question of res?.questions ?? []) {
    if (question.intent?.kind !== 'command-approval') continue;
    const answered = await ctx.client
      .answerQuestion(question.id, { selectedChoices: [0] })
      .then(() => true)
      .catch(() => false);
    if (answered) {
      ctx.log(
        `[craftbook:${spec.craftbookId}] approved first-use command ${question.intent.scope}:${question.intent.name}`,
      );
    }
  }
}

export function craftbookScenarioFromSpec(bookSpec: CraftbookEvalSpec): EvalScenario {
  // Set at the start of every poll from the trial's result scope, so the
  // narrowing reaches every closure below (deliverable reads, repair routing).
  let spec = bookSpec;
  if (!spec.prompt) {
    throw new Error(`craftbook eval ${spec.scenarioId} needs a prompt`);
  }
  const prompt = craftbookEvalKickoffPrompt(spec);
  const verifiesNarration = [
    ...(spec.success.checks ?? []),
    ...(spec.success.deliverables ?? []).flatMap((d) => d.checks ?? []),
  ].some((c) => c.kind === 'narratedSources');
  const transcripts = new Map<string, string>();
  const suppliedMedia = (spec.setup?.files ?? []).filter(
    (file) => file.surface !== 'harness' && file.modelInput !== false && file.contentBase64,
  );
  let noWriteRepairState: NoWriteRepairState | null = null;
  /**
   * How many consecutive polls the virtual repair target has held the channel
   * with the sniff score unmoved. See {@link VIRTUAL_TARGET_PLATEAU_LIMIT}.
   */
  let virtualTargetPlateau = { score: -1, polls: 0 };
  let pollsWithoutState = 0;
  // Unit tests poll without per-trial state; the scenario object stands in.
  const untrackedTrialState = new Map<string, unknown>();
  // Advisory judge wiring from the book's test.json rubric: --llm-judge
  // scores these axes against the primary artifact. Never affects
  // pass/fail — deterministic checks alone decide that.
  const companionDirs = (spec.success.checks ?? []).flatMap((check) =>
    check.kind === 'fileCount' && check.dir
      ? [{ dir: check.dir, ...(check.ext ? { ext: [check.ext].flat() } : {}) }]
      : [],
  );
  const judge = spec.rubric
    ? {
        artifactBasename: spec.rubric.artifact.path.split('/').pop() ?? spec.rubric.artifact.path,
        artifactKind: spec.rubric.artifact.kind,
        axes: spec.rubric.axes,
        ...(spec.rubric.contextNote ? { contextNote: spec.rubric.contextNote } : {}),
        ...(companionDirs.length > 0 ? { companionDirs } : {}),
      }
    : undefined;
  return {
    id: spec.scenarioId,
    description: `${spec.title}: ${spec.objective}`,
    prompt,
    suggestedTrials: 1,
    repairPolicy: spec.repairPolicy,
    ...(spec.requiresDocblocks ? { requiresDocblocks: true } : {}),
    ...(verifiesNarration ||
    (spec.requiredMediaToolsets?.includes('builtin.audio') &&
      suppliedMedia.some((file) => file.mimeType?.startsWith('audio/')))
      ? { requiresSpeechRecognition: true }
      : {}),
    ...(verifiesNarration ? { requiresSpeechSynthesis: true } : {}),
    ...(spec.requiredMediaToolsets?.includes('builtin.images') &&
    suppliedMedia.some((file) => file.surface === 'artifact' && file.mimeType?.startsWith('image/'))
      ? { usesImageRecognition: true }
      : {}),
    ...(spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {}),
    ...(spec.progressTimeoutMs !== undefined ? { progressTimeoutMs: spec.progressTimeoutMs } : {}),
    ...(judge ? { judge } : {}),
    ...(spec.mocks && spec.mocks.length > 0 ? { mockServices: spec.mocks } : {}),
    ...(spec.needsPackageScripts ? { packageScripts: true } : {}),
    // Books whose deterministic success needs raster files must declare an
    // image model, exactly like petshop/tool-routing-image. This is what
    // arms the runner's whole image path — resolve/require sd-server, warm
    // or link local weights, configure the trial daemon. Without it the
    // harness installs the images TOOLSET but never provisions the ENGINE,
    // and the trial runs unwinnable-by-design while the failure books as
    // "model" (wild-caught: page-spread, tileset-batch, 2026-07-24 matrix).
    // A book with an image-generator step needs the engine even when its
    // checks accept SVGs: logo-set passed on hand-drawn marks after its only
    // render failed with "sd-server unreachable" (2026-10-19).
    ...(needsRasterOutput(spec) || spec.needsImageEngine
      ? { defaultImageModelId: 'sdxl-lightning-4step' }
      : {}),
    skipInitialPrompt: !!spec.setup?.worker || spec.mode === 'workflow',
    async setup(ctx) {
      // The previous trial's result scope must not reach this one's kickoff.
      spec = bookSpec;
      const projectId = await ensureProject(ctx, spec);
      if (projectId) await writeFixtureFiles(ctx, projectId, spec);
      if (projectId && ctx.mocks) await setupMockServices(ctx, projectId, spec);
      if (projectId && ctx.mocks) await installMockMcpToolsets(ctx, spec, projectId);
      if (projectId && spec.mode === 'workflow') {
        for (const id of spec.requiredMediaToolsets ?? []) {
          await ctx.client.installToolset(id, { scope: { kind: 'project', projectId } });
          ctx.log(
            `[craftbook:${spec.craftbookId}] installed required ${id} for project ${projectId}`,
          );
        }
      }
      if (projectId) await applyProjectWritePolicy(ctx, projectId, spec);
      if (projectId && spec.setup?.projectType && spec.mode === 'workflow' && !spec.setup.worker) {
        const leadId = (await ctx.client.getProject(projectId)).voormanGezelId;
        if (!leadId) throw new Error(`${spec.setup.projectType.typeId} has no installed crew lead`);
        await dispatchCraftbookTask(ctx, spec, projectId, leadId);
        return;
      }
      if (projectId && (spec.setup?.worker || spec.mode === 'workflow')) {
        const workerId = await ensureWorker(ctx, spec);
        if (!workerId) return;
        if (directWorkerNeedsWorkspaceToolsets(spec)) {
          await ensureWorkspaceToolsetsForWorker(ctx.client, workerId);
          ctx.log(
            `[craftbook:${spec.craftbookId}] installed workspace eval toolsets for ${workerId}`,
          );
        }
        // Installing any per-gezel builtin group creates an explicit group
        // override, so a worker outfitted with workspace tools no longer
        // inherits its role's tasks/artifacts groups. A real craftbook task
        // needs both surfaces: task notes/advancement plus intermediate
        // artifact handoffs between specialist phases.
        if (spec.mode === 'workflow') {
          await ensureCraftbookTaskToolsetsForWorker(ctx.client, workerId);
          ctx.log(
            `[craftbook:${spec.craftbookId}] installed task + artifact eval toolsets for ${workerId}`,
          );
        } else if (directWorkerNeedsArtifactToolset(spec)) {
          await ctx.client.installToolset('builtin.artifacts', {
            scope: { kind: 'gezel', gezelId: workerId },
          });
          ctx.log(
            `[craftbook:${spec.craftbookId}] installed artifacts eval toolset for ${workerId} (graded artifact deliverable)`,
          );
        }
        if (directWorkerNeedsImageToolset(spec)) {
          await ctx.client.installToolset('builtin.images', {
            scope: { kind: 'gezel', gezelId: workerId },
          });
          ctx.log(
            `[craftbook:${spec.craftbookId}] installed images toolset for ${workerId} (raster deliverables)`,
          );
        }
        await ctx.client.addGezelToProject(projectId, workerId);
        ctx.log(
          `[craftbook:${spec.craftbookId}] joined worker ${workerId} to project ${projectId}`,
        );
        // Workflow mode runs a real craftbook task so the runtime drives the
        // steps, gates, and declarative fanout. Artifact-task mode keeps the
        // bounded direct-worker kickoff and makes no workflow claim.
        if (spec.mode === 'workflow') {
          await dispatchCraftbookTask(ctx, spec, projectId, workerId);
        } else {
          // `expectedDeliverable` is a WORKSPACE contract by definition
          // (`ExpectedDeliverableSchema.filePath` is workspace-root-relative),
          // and the MCP server acts on it: `write_artifact` to that exact path
          // is redirected into the workspace with "use write_file next time".
          // Declaring it for a deliverable graded in the ARTIFACTS drawer
          // therefore makes the eval unwinnable — the model calls
          // `write_artifact`, is told it succeeded, and the drawer stays
          // empty. Wild-caught on craftbook-a11y-audit, whose book forbids
          // workspace writes outright.
          // Take the first WORKSPACE deliverable rather than deliverables[0]:
          // a book like doc-rewrite grades an artifact audit note first and the
          // rewritten workspace file second, and that file still wants the
          // contract.
          const workspaceContractPath = (spec.success.deliverables ?? []).find(
            (deliverable) => !deliverable.artifact,
          )?.path;
          ctx.state?.set(SETUP_WORKER_ID, workerId);
          await ctx.client.sendChatMessage(workerId, {
            message: ctx.mocks ? ctx.mocks.substitute(prompt) : prompt,
            projectId,
            ...(workspaceContractPath
              ? {
                  expectedDeliverable: {
                    kind: 'file' as const,
                    filePath: workspaceContractPath,
                  },
                }
              : {}),
          });
          ctx.log(
            `[craftbook:${spec.craftbookId}] sent kickoff to ${spec.setup?.worker?.name ?? 'Craftbook Runner'} in project ${projectId}`,
          );
        }
      }
    },
    // A workflow trial is judged on its task alone, so only its sessions'
    // overflows end it. Fanout shards count as the task's own.
    ...(spec.mode === 'workflow'
      ? {
          async ownTasks(ctx: EvalContext) {
            const projectName = spec.setup?.projectName;
            const projectId = projectName ? await findProjectId(ctx.client, projectName) : null;
            if (!projectId) return null;
            const { tasks } = await ctx.client.listProjectTasks(projectId);
            const own = new Set(
              tasks.filter((task) => taskMatchesCraftbook(task, spec)).map((task) => task.ref),
            );
            for (const task of tasks) {
              if (task.parentTaskRef && own.has(task.parentTaskRef)) own.add(task.ref);
            }
            return { projectId, taskRefs: [...own] };
          },
        }
      : {}),
    async successCheck(ctx): Promise<SuccessCheckResult> {
      // Per trial: this scenario object is reused for every trial of the book.
      const pollsSeen = ctx.state
        ? ((ctx.state.get(POLLS_SEEN) as number | undefined) ?? 0) + 1
        : ++pollsWithoutState;
      ctx.state?.set(POLLS_SEEN, pollsSeen);
      const projectName = spec.setup?.projectName;
      if (!projectName) return { done: false };
      const projectId = await findProjectId(ctx.client, projectName);
      if (!projectId) return { done: false };
      await approvePendingCommandQuestions(ctx, projectId, spec);
      // Per trial: one scenario object serves every model and arm of a book,
      // and whether a task renders as an outcome depends on the model.
      const trialState = ctx.state ?? untrackedTrialState;
      let scope = trialState.get(RESULT_SCOPE) as ResultScope | undefined;
      if (!scope) {
        const listed = await Promise.resolve()
          .then(() => ctx.client.listProjectTasks(projectId))
          .catch(() => null);
        const task = listed?.tasks.find(
          (t) => taskMatchesCraftbook(t, bookSpec) && !t.parentTaskRef,
        );
        // A draft renders when it is activated; a strategy arm scopes on the
        // contract alone, which the draft already carries.
        if (task && (ctx.taskStrategy || task.status !== 'draft')) {
          const decided = resultScopeForTask(bookSpec, task, Boolean(ctx.taskStrategy));
          scope = decided.scope;
          trialState.set(RESULT_SCOPE, scope);
          if (decided.note) ctx.log(decided.note);
        }
      }
      spec = scope?.spec ?? bookSpec;
      // Under the runtime and review policies no harness turn can send the
      // model back to an unread input, so judging the read ended whole trials
      // on a process detail the result checks already cover.
      const runtimeRepair = !harnessCoaches(ctx.repairPolicy ?? spec.repairPolicy);
      const seededReadsReportOnly = (scope?.seededReadsReportOnly ?? false) || runtimeRepair;

      // The task graph is Gezel's record of its own task, which an outside
      // tool never touches (pi-compare 2026-11-08 judged 16 of its 28 pi
      // trials on it).
      const judgedSpec: CraftbookEvalSpec =
        ctx.taskStrategy?.harness && spec.success.taskGraph
          ? { ...spec, success: { ...spec.success, taskGraph: undefined } }
          : spec;
      if (judgedSpec !== spec && !ctx.state?.has(HARNESS_TASK_GRAPH_LOGGED)) {
        ctx.state?.set(HARNESS_TASK_GRAPH_LOGGED, true);
        ctx.log(`[strategy] ${ctx.taskStrategy?.harness}: not judging Gezel's task graph`);
      }
      const taskTokens = await resolveTaskTokens(ctx.client, projectId, spec);
      const rawChecks = successChecksForSpec(judgedSpec);
      const checks = taskTokens ? interpolateTaskTokens(rawChecks, taskTokens) : rawChecks;
      /**
       * The GATE checks were interpolated above; the DELIVERABLES were not, and
       * every consumer of a deliverable path downstream is a real read or a real
       * instruction to the model. Left raw, a book whose deliverable is
       * `{{task.dir}}/audit.md` (the whole fix-review family — the most
       * carefully built books in the library) reads a path that cannot exist,
       * so `bytes` stays 0 for the entire run while the interpolated checks
       * pass, the repair router never matches a failure to its deliverable,
       * and the nudge tells the model to `read_file({ path:
       * "{{task.dir}}/audit.md" })` — a path with braces in it.
       * Wild-caught on craftbook-accessibility-retrofit: `bytes=0 checks=20/27`.
       */
      const resolvedSpec: CraftbookEvalSpec = taskTokens
        ? { ...spec, success: interpolateTaskTokens(spec.success, taskTokens) }
        : spec;
      const workspace = workspaceFromClient(ctx.client, projectId, transcripts);
      const primaryDeliverable = resolvedSpec.success.deliverables?.[0];
      const primaryText = primaryDeliverable
        ? await readDeliverable(workspace, primaryDeliverable)
        : null;
      let taskNotes:
        | { text: string; taskCount: number; matchingCraftbookTaskCount: number }
        | undefined;
      let taskGraph:
        | {
            text: string;
            progress: string;
            failures: string[];
            authoringGezelId?: string;
            workflowRunning: boolean;
            stepMilestones?: number;
            stoppedAs?: 'paused' | 'canceled';
          }
        | undefined;
      let gateWorkspace = workspace;
      const virtualFiles = new Map<string, string>(
        (spec.setup?.files ?? [])
          .filter((file) => file.surface === 'harness')
          .map((file) => [
            file.path,
            ctx.mocks ? ctx.mocks.substitute(file.content) : file.content,
          ]),
      );
      if (spec.success.taskNotes) {
        taskNotes = await taskNotesTextForSpec(ctx.client, projectId, spec);
        virtualFiles.set('task-notes.md', taskNotes.text);
      }
      // An outside tool's run is over when the tool exits; the task it never
      // touched would read as unfinished forever.
      const external = ctx.taskStrategy?.harness
        ? (ctx.state?.get(EXTERNAL_HARNESS_STATE_KEY) as PiRun | undefined)
        : undefined;
      // Read once, before the files: a tool that exits mid-check must not be
      // listed as unfinished and then judged over in the same pass (one Sonnet
      // pi trial on 2026-11-09 failed that way with complete work).
      const externalRunning = !external || external.state.running;
      if (!ctx.taskStrategy?.harness && (spec.mode === 'workflow' || spec.success.taskGraph)) {
        taskGraph = await taskGraphTextForSpec(ctx.client, projectId, spec, {
          requireFinished: Boolean(ctx.taskStrategy),
        });
        virtualFiles.set('task-graph.md', taskGraph.text);
        // A strategy arm's task that paused for help or failed has stopped:
        // nobody will press Try again, so polling on only burns the clock.
        if (ctx.taskStrategy && taskGraph.stoppedAs) {
          ctx.requestTerminalFailure?.({
            reason: `the ${spec.craftbookId} task ${taskGraph.stoppedAs === 'paused' ? 'paused for help' : 'was canceled'} before finishing`,
            failureMode: 'model-stuck',
          });
        }
      }
      if (virtualFiles.size > 0) {
        gateWorkspace = {
          ...workspace,
          async read(file: string): Promise<string | null> {
            if (virtualFiles.has(file)) return virtualFiles.get(file) ?? '';
            return workspace.read(file);
          },
          async list(): Promise<string[]> {
            return [...(await workspace.list()), ...virtualFiles.keys()];
          },
        };
      }
      // Forgive the run's OWN metadata the same way production does. The
      // grader previously injected no deps at all, so a citation naming a
      // craftbook param (`tasks/eval`) or one of the step prompt's own
      // boundary examples (`notes/outline.md`) read as a fabricated source
      // and failed honest work that the runtime gate would have passed.
      const rawKnown = knownCitationPathsForSpec(spec);
      const result = await evaluateCraftbookGateChecks(checks, gateWorkspace, {
        knownCitationPaths: taskTokens ? interpolateTaskTokens(rawKnown, taskTokens) : rawKnown,
      });
      const failures = [...result.failures];
      if (
        spec.success.taskNotes?.requireCraftbookTask &&
        taskNotes?.matchingCraftbookTaskCount === 0
      ) {
        failures.unshift(
          `no task sourced from craftbook ${spec.craftbookId}; saw ${taskNotes.taskCount} task(s)`,
        );
      }
      if (taskGraph) failures.unshift(...taskGraph.failures);
      if (ctx.taskStrategy?.harness && externalRunning) {
        failures.unshift(`${ctx.taskStrategy.harness} has not finished`);
      }
      if (spec.success.mocks && spec.success.mocks.length > 0 && ctx.mocks) {
        failures.push(...evaluateMockExpectations(spec.success.mocks, ctx.mocks));
      }
      if (spec.success.history && spec.success.history.length > 0) {
        failures.push(
          ...(await evaluateHistoryExpectations(ctx.client, projectId, spec.success.history)),
        );
      }
      failures.push(
        ...(await evaluateUnchangedFixtures(
          workspace,
          spec,
          ctx.mocks ? (value) => ctx.mocks!.substitute(value) : (value) => value,
        )),
      );
      const unreadSeededPaths = await missingSeededReads(ctx.client, projectId, spec);
      if (unreadSeededPaths.length > 0 && seededReadsReportOnly) {
        ctx.logChanged(
          `craftbook:${spec.scenarioId}:seeded-reads`,
          `[${scope?.seededReadsReportOnly ? 'strategy' : 'runtime-repair'}] process: seeded input(s) not read: ${unreadSeededPaths.join(', ')}`,
        );
      } else if (unreadSeededPaths.length > 0) {
        failures.unshift(
          `seeded workspace input(s) have not been read yet: ${unreadSeededPaths.join(', ')}`,
        );
      }
      const repairFailures = prioritizeRepairFailures(failures);
      const taskGraphRequirementCount = taskGraph
        ? Number(
            spec.mode === 'workflow' || spec.success.taskGraph?.requireCraftbookTask === true,
          ) +
          Number(spec.mode === 'workflow' || spec.success.taskGraph?.requireTerminalStep === true) +
          Number(spec.success.taskGraph?.requireDraftRef === true) +
          Object.values(spec.success.taskGraph?.draft ?? {}).filter((value) => value !== undefined)
            .length
        : 0;
      const checkCount =
        checks.length +
        (spec.success.history?.length ?? 0) +
        (spec.success.unchangedFixtures?.length ?? 0) +
        (spec.success.unchangedArtifacts?.length ?? 0) +
        Number(spec.success.taskNotes?.requireCraftbookTask === true) +
        taskGraphRequirementCount;
      const passed = Math.max(0, checkCount - failures.length);
      const sniffBytes =
        primaryDeliverable !== undefined
          ? (primaryText?.length ?? 0)
          : (taskNotes?.text.length ?? taskGraph?.text.length ?? 0);
      // Step progress rides the plateau key so a real step transition restarts
      // the retry-loop clock. EVERY recordSniff below must carry the same
      // value, or the key flips between polls and the plateau never ages.
      const stepMilestones = external
        ? { milestones: external.state.turns }
        : taskGraph?.stepMilestones !== undefined
          ? { milestones: taskGraph.stepMilestones }
          : {};
      ctx.recordSniff?.({
        key: spec.scenarioId,
        score: passed,
        bytes: sniffBytes,
        failReason: repairFailures[0],
        ...stepMilestones,
      });
      if (taskGraph?.stepMilestones !== undefined) {
        ctx.logChanged(
          `craftbook:${spec.scenarioId}:steps`,
          `[craftbook:${spec.craftbookId}] step milestones=${taskGraph.stepMilestones} (${taskGraph.progress.replace(/\n/g, ' ; ') || 'no task yet'})`,
        );
      }
      ctx.logChanged(
        `craftbook:${spec.scenarioId}`,
        `[scenario] ${spec.scenarioId} bytes=${sniffBytes} checks=${passed}/${checkCount} failures=${failures.join(' | ') || 'none'}`,
      );

      if (failures.length === 0) {
        noWriteRepairState = null;
        return {
          done: true,
          success: true,
          reason: `${spec.scenarioId} passed ${checkCount} deterministic craftbook checks`,
        };
      }

      // Final artifacts are expected to be absent during research and planning.
      // Full production-workflow probes let the craftbook's own gates route
      // repairs; injected file-writing turns can bypass roles and stage order.
      if (runtimeRepair) {
        const running = ctx.taskStrategy?.harness ? externalRunning : taskGraph?.workflowRunning;
        return running
          ? { done: false }
          : { done: true, success: false, reason: repairFailures.join(' | ') };
      }

      // Once this craftbook's task is live, every nudge below concerns its
      // work: it goes INTO the active step's own session or waits. A
      // free-standing message opens a task-less chat that cannot see the
      // step and whose writes into the task folder the MCP server refuses.
      const taskStep = await craftbookTaskStepRoute(ctx.client, projectId, spec);
      const taskStepOpts = taskStep ? { taskStep } : {};

      const hasConcreteDeliverableFailures = failures.some(
        (failure) =>
          !failure.startsWith('seeded workspace input') &&
          (resolvedSpec.success.deliverables ?? []).some((deliverable) =>
            failureReferencesPath(failure, deliverable.path),
          ),
      );
      if (unreadSeededPaths.length > 0 && !hasConcreteDeliverableFailures) {
        noWriteRepairState = null;
        const feedbackPath = primaryDeliverable?.path ?? unreadSeededPaths[0] ?? spec.scenarioId;
        await postSniffFeedback(
          ctx,
          feedbackPath,
          {
            ok: false,
            signals: [],
            score: passed,
            failReason: repairFailures[0],
            missingRequiredSignals: repairFailures.slice(0, 4),
          },
          {
            projectId,
            ...taskStepOpts,
            expectedDeliverable: null,
            repairDirective: craftbookSourceReadRepairDirective(unreadSeededPaths),
          },
        );
        return { done: false };
      }

      // The virtual target keeps the repair channel only while it is EARNING
      // it. `repairVirtualTargetForFailures` matches `task sourced from
      // craftbook …`, which is the "has not reached a terminal step" failure —
      // a condition that holds for nearly a whole trial. Returning early on it
      // unconditionally meant one message owned the channel start to finish
      // and every deliverable went unrepaired.
      //
      // Wild-caught on the 2026-09-04 smoke run, in BOTH of its failures:
      // codemod-sweep's `review.md` sat in the workspace, absent from the
      // artifacts drawer it is graded on, and invoice-run's `report.md` was
      // 685 bytes against an 800-byte floor with a named-client check unmet.
      // Each had a concrete, correctable error. Each received ZERO repair
      // nudges; codemod-sweep then exhausted all four attempts on
      // task-graph.md and died "missing signals stayed unchanged".
      //
      // So: hold the channel while the score moves, and hand it to the
      // deliverable once it demonstrably is not.
      const virtualRepairTarget = repairVirtualTargetForFailures(resolvedSpec, failures);
      if (virtualTargetPlateau.score !== passed) {
        virtualTargetPlateau = { score: passed, polls: 0 };
      }
      const virtualTargetStarving =
        virtualRepairTarget !== undefined &&
        virtualTargetPlateau.polls >= VIRTUAL_TARGET_PLATEAU_LIMIT;
      if (virtualRepairTarget && !virtualTargetStarving) {
        const runningWorkflowOnly =
          virtualRepairTarget.path === 'task-graph.md' &&
          taskGraph?.workflowRunning === true &&
          virtualRepairTarget.failures.every((failure) =>
            failure.startsWith('task sourced from craftbook'),
          );
        if (runningWorkflowOnly) {
          if (pollsSeen <= RUNNING_WORKFLOW_GRACE_POLLS) {
            noWriteRepairState = null;
            ctx.logChanged(
              `${spec.scenarioId}:virtual-hold`,
              `[sniff-feedback] holding the task-graph.md nudge: workflow running, start-up grace poll ${pollsSeen}/${RUNNING_WORKFLOW_GRACE_POLLS}`,
            );
            return { done: false };
          }
          // The owner of the WORK is the active step's session, not the
          // task's assignee: those differ whenever a step suggests another
          // role (codemod-sweep's `enumerate` ran as a codebase analyst
          // while the hold watched the runner).
          const stepDelivery = taskStep
            ? await resolveTaskStepDelivery(ctx.client, taskStep)
            : undefined;
          const owner =
            stepDelivery?.kind === 'deliver' ? stepDelivery.gezelId : taskGraph?.authoringGezelId;
          const ownerTurn = owner ? await gezelTurnInflight(ctx, owner, projectId) : null;
          if (ownerTurn) {
            noWriteRepairState = null;
            ctx.logChanged(
              `${spec.scenarioId}:virtual-hold`,
              `[sniff-feedback] holding the task-graph.md nudge: owner ${owner} is mid-turn (${Math.round(ownerTurn.elapsedMs / 1000)}s)`,
            );
            return { done: false };
          }
        }
        virtualTargetPlateau.polls += 1;
        noWriteRepairState = null;
        await postSniffFeedback(
          ctx,
          virtualRepairTarget.path,
          {
            ok: false,
            signals: [],
            score: passed,
            failReason: virtualRepairTarget.failures[0] ?? repairFailures[0],
            missingRequiredSignals: virtualRepairTarget.failures.slice(0, 4),
          },
          {
            projectId,
            ...taskStepOpts,
            targetGezelId:
              virtualRepairTarget.path === 'task-graph.md'
                ? taskGraph?.authoringGezelId
                : undefined,
            repairDirective:
              virtualRepairTarget.path === 'task-graph.md'
                ? taskGraphRepairDirective(spec, taskGraph)
                : undefined,
            // The rendered task graph IS the progress signal for this virtual
            // target: it carries the active step and each step's attempt count,
            // so it moves whenever the craftbook advances. Without it the
            // ladder charges the model's real step work as failed repairs of a
            // view it never wrote — see `progressSourceText`.
            ...(virtualRepairTarget.path === 'task-graph.md' && taskGraph
              ? { progressSourceText: taskGraph.progress }
              : {}),
            expectedDeliverable:
              virtualRepairTarget.path === 'task-notes.md'
                ? { kind: 'file', filePath: 'task-notes.md' }
                : null,
          },
        );
        return { done: false };
      }

      const repairTarget = repairTargetForFailures(resolvedSpec, failures);
      const repairDeliverable = repairTarget.deliverable;
      const repairFeedbackFailures = repairTarget.failures;
      const repairDeliverablePath = repairDeliverable?.path ?? 'workspace output';
      const repairText =
        repairDeliverable && repairDeliverable.path === primaryDeliverable?.path
          ? primaryText
          : repairDeliverable
            ? await readDeliverable(workspace, repairDeliverable)
            : null;
      // Refine the sniff now that the repair target has been read. Only
      // `deliverableMissing` and `repairArtifactPath` are added, deliberately:
      // both are absent from `retryLoopSniffKey`, so this cannot churn the
      // plateau the way a late-arriving `repairFilePath` would. The drawer
      // path lets the runner's kicks name `write_artifact` for it.
      if (repairDeliverable) {
        ctx.recordSniff?.({
          key: spec.scenarioId,
          score: passed,
          bytes: sniffBytes,
          failReason: repairFailures[0],
          deliverableMissing: repairText === null || repairText.length === 0,
          ...(repairDeliverable.artifact && !/\{\{/.test(repairDeliverable.path)
            ? { repairArtifactPath: repairDeliverable.path }
            : {}),
          ...stepMilestones,
        });
      }
      if (repairDeliverable) {
        if (repairText === null) {
          noWriteRepairState = null;
          const nearMiss = await wrongSurfaceNearMiss(
            ctx.client,
            projectId,
            repairDeliverable.path,
          );
          // The gezel who was briefed owns the missing file. Left to the role
          // picker, a Reviewer scored too low for a `.json` path, and after
          // two minutes the fallback recruited a Developer and handed it the
          // work while the Reviewer was still mid-turn writing it (Muse and
          // Mistral on craftbook-deep-security-review, 2026-12-30).
          const repairTargetGezelId =
            taskGraph?.authoringGezelId ?? (ctx.state?.get(SETUP_WORKER_ID) as string | undefined);
          await postMissingDeliverableFeedback(ctx, repairDeliverable.path, {
            projectId,
            ...taskStepOpts,
            ...(repairTargetGezelId ? { targetGezelId: repairTargetGezelId } : {}),
            nearMiss,
            expectedSurface: repairDeliverable.artifact ? 'artifact' : 'workspace',
            repairDirective: craftbookMissingDeliverableRepairDirective(resolvedSpec, failures),
          });
          return { done: false };
        }
      }
      const repairFeedback = await postSniffFeedback(
        ctx,
        resolvedSpec.success.taskNotes && !resolvedSpec.success.deliverables?.[0]
          ? 'task-notes.md'
          : repairDeliverablePath,
        {
          ok: false,
          signals: [],
          score: passed,
          failReason: repairFeedbackFailures[0] ?? repairFailures[0],
          missingRequiredSignals: repairFeedbackFailures.slice(0, 4),
        },
        {
          projectId,
          ...taskStepOpts,
          ...(repairDeliverable?.artifact ? { surface: 'artifacts' as const } : {}),
          repairDirective: repairDeliverable
            ? await craftbookExistingDeliverableRepairDirective(
                ctx.client,
                projectId,
                repairDeliverable.path,
              )
            : undefined,
          // Same workspace-only contract as the kickoff: naming an artifact
          // path here would redirect the repair write out of the drawer.
          expectedDeliverable:
            repairDeliverable && !repairDeliverable.artifact
              ? { kind: 'file', filePath: repairDeliverable.path }
              : null,
        },
      );
      // While the craftbook task is active its own steps and gates own the
      // repair, and the no-progress watchdog catches a genuine hang. Armed
      // here, this stopped spec-authoring 62s into its `repair` step, while
      // the new step session was still rewriting a 28 KB spec (2026-10-12).
      if (
        repairDeliverable &&
        repairText !== null &&
        taskGraph?.workflowRunning !== true &&
        staleNoWriteTargetIsFailing(failures, repairDeliverable.path)
      ) {
        // The task's walk position is part of the key: a file an earlier step
        // owns stays unchanged while later steps work, and that is progress,
        // not a stuck repair. Without it design-system-consultation was
        // stopped mid-`evaluate`, and spec-authoring seconds after its gate
        // approved (2026-10-10 coverage run).
        const key = `${noWriteRepairKey({
          projectId,
          filePath: repairDeliverable.path,
          failures: repairFeedbackFailures,
          passed,
          total: checks.length,
        })}|${taskGraph?.progress ?? ''}`;
        const textDigest = stableDigest(repairText);
        const now = Date.now();
        const feedbackSent = repairFeedback.status === 'sent';
        // A state first seen while its feedback was still held restarts once
        // that feedback goes out: the window measures the model's answer.
        const restartAtFeedback =
          noWriteRepairState?.key === key && !noWriteRepairState.feedbackSent && feedbackSent;
        if (!noWriteRepairState || noWriteRepairState.key !== key || restartAtFeedback) {
          noWriteRepairState = {
            key,
            firstSeenAt: now,
            polls: 1,
            baselineActivityMs: (await maxProjectSessionActivityMs(ctx.client, projectId)) ?? 0,
            lastTextDigest: textDigest,
            rewriteCount: 0,
            feedbackSent,
          };
        } else {
          noWriteRepairState.polls += 1;
          if (noWriteRepairState.lastTextDigest !== textDigest) {
            noWriteRepairState.lastTextDigest = textDigest;
            noWriteRepairState.rewriteCount += 1;
          }
          const ageMs = now - noWriteRepairState.firstSeenAt;
          const currentActivityMs = await maxProjectSessionActivityMs(ctx.client, projectId);
          const activityAdvanced =
            currentActivityMs !== null && currentActivityMs > noWriteRepairState.baselineActivityMs;
          if (
            noWriteRepairState.polls >= NO_WRITE_REPAIR_MIN_POLLS &&
            ageMs >= NO_WRITE_REPAIR_MIN_AGE_MS &&
            activityAdvanced &&
            !(await hasWorkingProjectInflightTurn(ctx.client, projectId))
          ) {
            const ageSeconds = Math.round(ageMs / 1000);
            const stabilityDetail =
              noWriteRepairState.rewriteCount > 0
                ? `was rewritten ${noWriteRepairState.rewriteCount} time(s) but kept failing the same gate for ${ageSeconds}s`
                : // NOT "no write happened": this branch only knows the DIGEST never
                  // moved. A model that re-emits byte-identical content lands here too,
                  // and "stayed unchanged" reads as an idle team — sending triage to ask
                  // why it stopped writing instead of why its rewrite changes nothing.
                  // Wild-caught on codemod-sweep, where sites.md was rewritten at 3036
                  // bytes inside the window the message called unchanged.
                  `had unchanged content (${repairText.length} bytes) for ${ageSeconds}s — a re-emission of identical bytes counts as unchanged here`;
            return {
              done: true,
              success: false,
              failureMode: 'model-stuck',
              reason:
                `${spec.scenarioId} stale no-write repair loop: ${repairDeliverable.path} ` +
                `${stabilityDetail} after repair feedback ` +
                // `passed` is derived from checkCount (gate checks PLUS history,
                // unchangedFixtures and the taskNotes/taskGraph requirements), so
                // pairing it with the raw `checks.length` prints impossible scores
                // — a real trial reported "still failing 22/12". A failure reason
                // is the first thing a triager reads; it may not lie about arithmetic.
                `and newer chat activity; still failing ${passed}/${checkCount}: ${repairFeedbackFailures[0] ?? repairFailures[0]}`,
            };
          }
        }
      } else {
        noWriteRepairState = null;
      }
      return { done: false };
    },
  };
}

/** Exposed for seeded-reads.test.ts — the provider-name matching is easy to regress silently. */
export const __testing = { sessionReadPaths, isSeededReadTool, bareToolName };

import {
  APP_ITEM_FOCUS_BUILTIN_TOOLS,
  ARTIFACT_WRITE_TOOLS,
  CRAFTBOOK_FOCUS_BUILTIN_TOOLS,
  type ChatSession,
  type GezelConfig,
  LEAN_PROFILE_BUILTIN_TOOLS,
  OUTCOME_TEAMMATE_TOOLS,
  type PromptTaskContext,
  type ProviderName,
  REVIEW_FOCUS_BUILTIN_TOOLS,
  type ResolvedSecurityPolicy,
  type TaskCraftbookStep,
  type TaskInputRecord,
  WORKSPACE_SOURCE_READERS,
  applyStepToolPolicy,
  createLogger,
  deliverableKindForStep,
  factualLookupTools,
  gateRequiredTools,
  isLocalProvider,
  normalizeScriptRefs,
  outcomeTaskHasSubagents,
  resolveRoleId,
  roleForMatching,
  taskInputReadTools,
  taskSurfaceSteps,
  withInferredConsumes,
} from '@bendyline/gezel';
import { BUILTIN_TOOLSETS } from '@bendyline/gezel-catalog';
import type { LocalModelTier } from '@bendyline/gezel-inference/internal/chat/local-model-tier';
import { TOOL_REGISTRY, unavailableToolsForPlatform } from '@bendyline/gezel-mcp';
import { outputMediaForStep } from '../craftbook/step-toolsets.js';
import { windowsMxcState } from '../sandbox/windows-mxc.js';
import {
  sessionHasCoordinatorScope,
  withoutCoordinatorOnlyTools,
} from './coordinator-only-tools.js';
import {
  promptConditionallyReferencedTools,
  promptInstructedTools,
  promptMandatedTools,
} from './prompt-tool-contract.js';
import {
  AGENT_SHELL_TOOLS,
  EXTERNAL_SERVICE_TOOLS,
  UNATTENDED_WITHHELD_TOOLS,
  WORK_ROUTING_TOOLS,
  type WebSearchBackendName,
  computeToolAllowlist,
  constrainAllowlistForDirectFileWork,
  constrainAllowlistForExistingSourceEdit,
  constrainAllowlistForImmediateFileWrite,
  constrainAllowlistForImmediateNamedTool,
  constrainAllowlistForProjectRetrievalFirst,
  constrainAllowlistForScenarioFileRepair,
  expandToolsetGroups,
  isRoleDelegationTool,
  shouldConstrainToImmediateFileWrite,
} from './role-tool-filter.js';
import {
  RESEARCH_STEP_TOOLS,
  capPriorityPrefixForKind,
  gateRepairToolsForKind,
  repairClampDisabled,
  stepGateRepairActive,
  stepToolKitDisabled,
  unionStepKit,
} from './step-tool-kit.js';

/** A factual session's lookups plus the readers for sources already in the project. */
function factualSourceTools(allowlist: Iterable<string>): string[] {
  const available = new Set(allowlist);
  return [
    ...factualLookupTools(available),
    ...WORKSPACE_SOURCE_READERS.filter((t) => available.has(t)),
  ];
}
import type { AvailableToolInfo } from './tools-block.js';
import { shouldConstrainToExactCraftbookInvocation } from './turn-intent-plan.js';

const log = createLogger('chat');

/**
 * Procedure-text scanning is lexical and re-runs on every turn of a
 * long-lived step, so cache it by prompt text. Bounded because a daemon
 * accumulates steps across tasks over a long uptime.
 */
const MANDATED_TOOL_CACHE = new Map<string, ReadonlySet<string>>();
const MANDATED_TOOL_CACHE_MAX = 256;

function stepMandatedTools(step: { prompt?: string } | undefined): ReadonlySet<string> {
  const prompt = step?.prompt;
  if (!prompt) return new Set<string>();
  const cached = MANDATED_TOOL_CACHE.get(prompt);
  if (cached) return cached;
  const resolved = promptMandatedTools(prompt);
  if (MANDATED_TOOL_CACHE.size >= MANDATED_TOOL_CACHE_MAX) {
    const oldest = MANDATED_TOOL_CACHE.keys().next();
    if (!oldest.done) MANDATED_TOOL_CACHE.delete(oldest.value);
  }
  MANDATED_TOOL_CACHE.set(prompt, resolved);
  return resolved;
}

/**
 * Conditional built-ins whose registration is authorized by the active task
 * step itself. Keep this derivation shared by the resolver and prompt-roster
 * predictor so a tool cannot be callable yet omitted from the advertised
 * surface (or advertised without the matching exact-step grant).
 */
export function taskStepContextualBuiltinTools(
  session: Pick<ChatSession, 'taskRef'>,
  step: { prompt?: string } | undefined,
): string[] {
  if (!session.taskRef) return [];
  const mandated = stepMandatedTools(step);
  return mandated.has('craftbook_update_step') ? ['craftbook_update_step'] : [];
}

export type SessionToolSurface = 'prompt' | 'bridge';
export type SessionToolClampKind =
  | 'app-item-focus'
  | 'shell-focus'
  | 'craftbook-focus'
  | 'review-focus'
  | 'project-orchestration'
  | 'exact-craftbook-invocation'
  | 'project-retrieval-first'
  | 'immediate-named-tool'
  | 'immediate-file-write'
  | 'direct-file-work'
  | 'scenario-file-repair'
  | 'existing-source-edit'
  | 'gate-repair'
  | 'step-policy';

export interface ResolveSessionToolSurfaceOptions {
  surface: SessionToolSurface;
  session: ChatSession;
  role: string | undefined;
  mode: GezelConfig['toolFilterMode'];
  provider: ProviderName;
  modelId?: string;
  parameterSize?: string;
  toolsetsGroupOverride: readonly string[];
  projectMode?: 'crew' | 'solo';
  /**
   * Lean-agent profile (a game / chat-room project type). When true, the
   * builtin surface collapses to {@link LEAN_PROFILE_BUILTIN_TOOLS} — the
   * gezel's own script tools (make_move, get_board) still pass the bridge
   * filter because they aren't builtins, so the model sees only its game
   * tools plus `ask_user_question`, not the 60-tool developer workbench.
   */
  leanProfile?: boolean;
  /**
   * The session's thread is about one item an app's chat has open (the Word
   * document beside the Office pane). The built-in surface becomes
   * {@link APP_ITEM_FOCUS_BUILTIN_TOOLS}, whatever the role; the app's own
   * tools ride the bridge beside it.
   */
  appItemFocus?: boolean;
  /**
   * `tools.shell-focus` (an experiment, off by default): an unattended run
   * with a shell and no task gets {@link SHELL_FOCUS_BUILTIN_TOOLS} in place
   * of its role kit. The chat manager decides; set only where all of that holds.
   * The same roster applies without it when `effectiveContextWindow` cannot
   * hold the full roster ({@link windowHoldsFullToolRoster}).
   */
  shellFocus?: boolean;
  consultationMode?: boolean;
  rolesAsTools?: boolean;
  /** `tools.work-routing`: a Meester routes through suggest_work / start_work. */
  workRouting?: boolean;
  /**
   * A task launched from this session is still active or paused in its
   * project. The kickoff clamp then keeps the task tools, so the thread can
   * still see and steer the work it started.
   */
  liveLaunchedTask?: boolean;
  /** Current gezel owns this project (`project.voormanGezelId === gezelId`). */
  isProjectVoorman?: boolean;
  webSearchProvider?: WebSearchBackendName;
  /** Factual writing keeps the Wikipedia lookups on cloud models too. */
  factualWriting?: boolean;
  /**
   * The session may run shell commands as the person (ADR 0039): the chat
   * manager's one decision, which also registers `run_command` in the
   * session's MCP server. Absent, the tool is left out of every surface, so
   * a caller that never considered the shell offers none.
   */
  agentShell?: boolean;
  /**
   * Nobody will answer this session (`ChatSession.unattended`): the tools
   * that wait for the person are left out of every surface, and no
   * first-move clamp narrows the run to the action its message opens with.
   */
  unattended?: boolean;
  githubLinked: boolean;
  isGitRepo: boolean;
  securityPolicy?: ResolvedSecurityPolicy;
  /**
   * Effective managed workspace writability (`projectManagedWorkspaceWritable`
   * in core). `false` strips the `workspace-fs-write` group — the
   * per-project replacement for the old global `allowFileEdits` ceiling.
   */
  workspaceWritable?: boolean;
  tier: LocalModelTier | undefined;
  /**
   * Override the env-gated coordinator tool diet. Omit in production to use
   * `GEZEL_MEESTER_TOOL_DIET`; the static prompt matrix sets this explicitly
   * so it can exercise both medium/large surfaces deterministically.
   */
  coordinatorToolDiet?: boolean;
  /** Env-gated built-ins actually enabled for this session/project. */
  contextualBuiltinTools?: readonly string[];
  /**
   * The per-turn window the provider gives the session (after admission
   * clamps; Ollama's num_ctx; a model server's reported or assumed window).
   * Below {@link FULL_TOOL_ROSTER_MIN_WINDOW} every role is capped at its
   * curated list, so the standing prompt and schemas leave room to work.
   */
  effectiveContextWindow?: number;
  latestUserMessage: string | undefined;
  /**
   * False when the send opted out of the turn-intent route (the person
   * dismissed the suggested task the composer showed for this text): the
   * exact-craftbook clamp must not force the model into the launch they
   * declined. Default true.
   */
  exactCraftbookRouting?: boolean;
  /**
   * How the coordinator routing clamps (project orchestration, exact
   * craftbook) apply. `narrow` (default) removes every other tool from the
   * surface. `callable` leaves the surface whole and reports the clamped
   * set as `callableAllowlist`, for providers that confine calls at decode
   * time: the rendered prompt then stays identical whether or not the clamp
   * fires, so a local engine's prompt cache survives it flipping. A routing
   * clamp rewrites the tool block AND the prose that describes it, which an
   * untrimmable cache (Gemma's sliding window) can only answer with a full
   * re-prefill — twice, since the next ordinary message flips it back.
   */
  routingClamps?: 'narrow' | 'callable';
  /** Internal: compute the surface with neither routing clamp applied. */
  skipRoutingClamps?: boolean;
  /**
   * The persisted active craftbook step for a step-scoped session
   * (taskRef + stepId). Drives the deliverable-kind tool KIT (the
   * surface narrows to what this step's class + gate checks need) and
   * the gate-repair clamp derivation. Absent → no kit narrowing.
   */
  activeStep?: Partial<
    Pick<
      TaskCraftbookStep,
      | 'name'
      | 'description'
      | 'advanceWhen'
      | 'gate'
      | 'onEnter'
      | 'onExit'
      | 'completedAt'
      | 'gateAttempts'
      | 'lastGateReject'
      | 'gateAttemptHistory'
      | 'suggestedRole'
      | 'prompt'
      | 'consumes'
      | 'toolPolicy'
    >
  >;
  /**
   * Deterministic tool invoked by a fixed-function session. Keep it through
   * role/step narrowing when it remains inside the mode=`never` hard ceiling
   * (security, repository, and configured-service gates still apply).
   */
  requiredTool?: string;
  /**
   * Generalist mode: every persisted step of the session's task. The
   * deliverable kit, the mandated / conditionally-referenced tool sets, the
   * contextual built-in grants and the research-intent flag become UNIONS
   * over these steps, so the surface is the same on every step of the run
   * and a later step never lacks a tool the union already admitted. The
   * authored `toolPolicy` of `activeStep` still applies afterwards as the
   * per-step ceiling (fixed-action steps depend on it). Absent → the
   * ordinary single-step surface.
   */
  generalistSteps?: ReadonlyArray<NonNullable<ResolveSessionToolSurfaceOptions['activeStep']>>;
  /**
   * `consult_<role>` tools of an outcome task's owner. They reach teammates
   * through the task's own route rather than the coordinator ones, so they
   * are granted here after the coordinator-only subtraction and kept
   * through the tier cap.
   */
  taskTeammateTools?: readonly string[];
  /**
   * The task's craftbook inputs. Their read tools count as mandated by the
   * active step, so they survive the kit and every clamp; the book's own
   * step `toolPolicy` still has the last word.
   */
  taskInputs?: ReadonlyArray<Pick<TaskInputRecord, 'drawer' | 'kind' | 'hasOfficeDocuments'>>;
  forceDirectFileWork?: boolean;
  existingSubstantialFileForImmediate?: () => Promise<boolean>;
  onCapTrim?: (event: { before: number; after: number; dropped: string[] }) => void;
  onClamp?: (kind: SessionToolClampKind) => void;
}

type StepSurfaceInput = NonNullable<ResolveSessionToolSurfaceOptions['activeStep']>;

/**
 * The task-step options of a session's tool surface. The prompt and bridge
 * surfaces both take them from here, so the tools the prompt lists are the
 * tools the bridge wires.
 */
export function taskStepSurfaceOptions(
  taskContext: PromptTaskContext | undefined,
): Pick<
  ResolveSessionToolSurfaceOptions,
  'activeStep' | 'generalistSteps' | 'taskTeammateTools' | 'taskInputs'
> {
  if (!taskContext) return {};
  const { task, step } = taskContext;
  return {
    ...(step ? { activeStep: withInferredConsumes(task, step) } : {}),
    ...(step && task.executionMode === 'generalist'
      ? { generalistSteps: taskSurfaceSteps(task.craftbook) }
      : {}),
    ...(step && outcomeTaskHasSubagents(task) ? { taskTeammateTools: OUTCOME_TEAMMATE_TOOLS } : {}),
    ...(task.inputs ? { taskInputs: Object.values(task.inputs) } : {}),
  };
}

export interface ResolvedSessionToolSurface {
  allowlist: Set<string> | null;
  /**
   * Set only under `routingClamps: 'callable'` when a routing clamp fired:
   * exactly what `narrow` mode would have returned as `allowlist`, while
   * `allowlist` keeps the unclamped surface the prompt renders.
   */
  callableAllowlist?: Set<string>;
  projectOrchestrationConstrained: boolean;
  exactCraftbookConstrained: boolean;
}

/** An exact built-in-only step cannot use any separately installed MCP server. */
export function stepAllowsOnlyBuiltinTools(
  step: Pick<TaskCraftbookStep, 'toolPolicy'> | undefined,
): boolean {
  const names = step?.toolPolicy?.allowTools;
  return !!names?.length && names.every((name) => Object.hasOwn(TOOL_REGISTRY, name));
}

/** Materialize the primary built-in roster when an unrestricted surface must be subtracted. */
function allModelFacingBuiltinTools(): Set<string> {
  const out = new Set<string>();
  for (const [name, entry] of Object.entries(TOOL_REGISTRY)) {
    if (entry.modelFacing) out.add(name);
  }
  return out;
}

export function applyActiveStepToolPolicy(
  allowlist: Set<string> | null,
  step: ResolveSessionToolSurfaceOptions['activeStep'],
): Set<string> | null {
  return applyStepToolPolicy(allowlist, step, allModelFacingBuiltinTools);
}

/**
 * Keyed by `networkAllowed` and whether the Windows container is active: the
 * platform probe runs once, the policy and the container switch vary. Reads
 * the container state the service already resolved, the same snapshot the
 * session's gezel-mcp child is told, so the prompt never lists a tool the
 * child withholds — and never probes synchronously here.
 */
const platformUnavailableToolNames = new Map<string, ReadonlySet<string>>();

function unavailableBuiltinNamesOnThisPlatform(networkAllowed: boolean): ReadonlySet<string> {
  const windowsMxcAvailable = windowsMxcState().state === 'active';
  const key = `${networkAllowed}|${windowsMxcAvailable}`;
  let names = platformUnavailableToolNames.get(key);
  if (!names) {
    names = new Set(
      unavailableToolsForPlatform(process.platform, { networkAllowed, windowsMxcAvailable }),
    );
    platformUnavailableToolNames.set(key, names);
  }
  return names;
}

/**
 * Materialize the built-in portion of a resolved allowlist exactly as the
 * cold-session prompt predictor does. Shared with the prompt-contract matrix
 * so CI exercises the production inventory and first-group-wins dedupe rules.
 * `networkAllowed` must match what the session's gezel-mcp child was told
 * (the External services switch), or the prompt lists tools it lacks.
 */
export function availableBuiltinToolsForAllowlist(
  allowlist: ReadonlySet<string> | null,
  contextualBuiltinTools: readonly string[] = [],
  registeredToolNames?: ReadonlySet<string>,
  options: { networkAllowed?: boolean } = {},
): AvailableToolInfo[] {
  const predicted: AvailableToolInfo[] = [];
  const seenNames = new Set<string>();
  const platformUnavailable = unavailableBuiltinNamesOnThisPlatform(
    options.networkAllowed ?? false,
  );
  for (const group of BUILTIN_TOOLSETS) {
    for (const toolName of group.tools) {
      if (allowlist && !allowlist.has(toolName)) continue;
      if (platformUnavailable.has(toolName)) continue;
      if (registeredToolNames && !registeredToolNames.has(toolName)) continue;
      if (seenNames.has(toolName)) continue;
      seenNames.add(toolName);
      predicted.push({ name: toolName, description: '' });
    }
  }
  for (const toolName of contextualBuiltinTools) {
    if (seenNames.has(toolName)) continue;
    if (platformUnavailable.has(toolName)) continue;
    if (registeredToolNames && !registeredToolNames.has(toolName)) continue;
    const entry = TOOL_REGISTRY[toolName as keyof typeof TOOL_REGISTRY];
    if (!entry || entry.registration !== 'conditional' || !entry.modelFacing) continue;
    if (allowlist && !allowlist.has(toolName)) continue;
    seenNames.add(toolName);
    predicted.push({ name: toolName, description: '' });
  }
  return predicted;
}

/**
 * The only builtin tools a lean-profile gezel keeps. Its project-type
 * script tools (checkers' `make_move` / `get_board`) are NOT builtins, so
 * they pass the bridge's allowlist filter regardless and don't need listing
 * here — this is purely the essential builtin escape hatch.
 */
export { LEAN_PROFILE_BUILTIN_TOOLS };

/**
 * The roster `tools.shell-focus` gives an unattended run with a shell: run
 * commands, read and search files, edit them, look at a picture. The
 * incremental writers stay because a reply cut off at its cap recovers
 * through them. Whatever the session may not have (the shell below
 * Unrestricted, the picture reader for a model that cannot see) is still
 * taken out after.
 */
export const SHELL_FOCUS_BUILTIN_TOOLS: readonly string[] = [
  'run_command',
  'read_command_output',
  'stop_command',
  'read_file',
  'read_files',
  'list_dir',
  'grep_files',
  'find_files',
  'write_file',
  'append_to_file',
  'replace_in_file',
  'replace_lines',
  'read_image_as_base64',
];

export async function resolveSessionToolSurface(
  opts: ResolveSessionToolSurfaceOptions,
): Promise<ResolvedSessionToolSurface> {
  const surface = await resolveSurfaceBeforeShell(opts);
  const withShell = opts.agentShell ? surface : withoutTools(surface, AGENT_SHELL_TOOLS);
  return opts.unattended ? withoutTools(withShell, UNATTENDED_WITHHELD_TOOLS) : withShell;
}

/**
 * The surface with some tools taken out after every grant. A role kit lists
 * `run_command` in `code-execution`, and a step prompt can name it, so the
 * shell is removed last: the prompt then never names a shell the session's
 * MCP server did not register. An unattended session loses
 * `ask_user_question` and `save_memory` the same way. An unfiltered surface (`null`) stays
 * unfiltered: the session's MCP server registers neither tool there
 * (`GEZEL_AGENT_SHELL`, `GEZEL_SESSION_UNATTENDED`).
 */
function withoutTools(
  surface: ResolvedSessionToolSurface,
  tools: ReadonlySet<string>,
): ResolvedSessionToolSurface {
  const strip = (set: Set<string>): Set<string> => {
    if (![...tools].some((name) => set.has(name))) return set;
    const next = new Set(set);
    for (const name of tools) next.delete(name);
    return next;
  };
  return {
    ...surface,
    allowlist: surface.allowlist ? strip(surface.allowlist) : null,
    ...(surface.callableAllowlist ? { callableAllowlist: strip(surface.callableAllowlist) } : {}),
  };
}

async function resolveSurfaceBeforeShell(
  opts: ResolveSessionToolSurfaceOptions,
): Promise<ResolvedSessionToolSurface> {
  if (opts.routingClamps === 'callable') {
    const routed = await resolveSessionToolSurface({ ...opts, routingClamps: 'narrow' });
    const routedAllowlist = routed.allowlist;
    if (
      !routedAllowlist ||
      (!routed.projectOrchestrationConstrained && !routed.exactCraftbookConstrained)
    ) {
      return routed;
    }
    // Same inputs with the routing clamps off is the surface the prompt
    // would render without them. Quiet: telemetry already fired above.
    const { onClamp: _onClamp, onCapTrim: _onCapTrim, ...quiet } = opts;
    const unrouted = await resolveSessionToolSurface({
      ...quiet,
      routingClamps: 'narrow',
      skipRoutingClamps: true,
    });
    return { ...routed, allowlist: unrouted.allowlist, callableAllowlist: routedAllowlist };
  }
  const hasToolsetOverride = opts.toolsetsGroupOverride.length > 0;
  // A worker's MCP token is refused every coordinator route, so a tool that
  // needs one is a guaranteed 403 however it got granted (role kit, toolset
  // override, step mandate). See coordinator-only-tools.ts.
  const coordinatorScope = sessionHasCoordinatorScope(opts.role, opts.projectMode);
  // The steps whose procedures shape this surface: just the active step,
  // or every step of a generalist run.
  const surfaceSteps: ReadonlyArray<StepSurfaceInput> = opts.generalistSteps?.length
    ? opts.generalistSteps
    : opts.activeStep
      ? [opts.activeStep]
      : [];
  const mandatedStepTools = new Set<string>();
  const conditionallyReferencedStepTools = new Set<string>();
  for (const step of surfaceSteps) {
    for (const name of stepMandatedTools(step)) mandatedStepTools.add(name);
    for (const name of promptConditionallyReferencedTools(step.prompt ?? '')) {
      conditionallyReferencedStepTools.add(name);
    }
  }
  // A review can return either a workspace file or a drawer artifact and
  // record its location in task notes. Its secondary writer must survive the
  // primary task-note kit even when the prompt leaves the filename to the user.
  if (opts.session.taskRef && opts.session.stepId && !hasToolsetOverride) {
    const secondary = opts.activeStep?.toolPolicy?.additionalOutputMedia ?? [];
    if (secondary.includes('artifact')) {
      for (const name of ARTIFACT_WRITE_TOOLS) mandatedStepTools.add(name);
    }
    if (secondary.includes('workspace')) mandatedStepTools.add('write_file');
  }
  if (surfaceSteps.length > 0) {
    for (const input of opts.taskInputs ?? []) {
      for (const name of taskInputReadTools(input)) mandatedStepTools.add(name);
    }
  }
  let rawAllowlist = computeToolAllowlist({
    role: opts.role,
    mode: opts.mode,
    provider: opts.provider,
    ...(opts.modelId !== undefined ? { modelId: opts.modelId } : {}),
    ...(opts.parameterSize !== undefined ? { parameterSize: opts.parameterSize } : {}),
    ...(hasToolsetOverride ? { toolsetsGroupOverride: opts.toolsetsGroupOverride } : {}),
    ...(opts.projectMode ? { projectMode: opts.projectMode } : {}),
    ...(opts.consultationMode ? { consultationMode: true } : {}),
    ...(opts.rolesAsTools ? { rolesAsTools: true } : {}),
    ...(opts.workRouting ? { workRouting: true } : {}),
    ...(opts.isProjectVoorman ? { isProjectVoorman: true } : {}),
    ...(opts.webSearchProvider ? { webSearchProvider: opts.webSearchProvider } : {}),
    ...(opts.factualWriting ? { factualWriting: true } : {}),
    githubLinked: opts.githubLinked,
    isGitRepo: opts.isGitRepo,
    ...(opts.securityPolicy ? { securityPolicy: opts.securityPolicy } : {}),
    ...(opts.workspaceWritable !== undefined ? { workspaceWritable: opts.workspaceWritable } : {}),
  });
  // Env-gated built-ins are absent from ordinary role kits. Grant only the
  // conditionals that the session/project actually enabled; the final cap and
  // clamps below still apply to them. The security posture stays a hard
  // ceiling: a grant never re-adds an external-service tool the policy
  // stripped inside computeToolAllowlist.
  const contextualBuiltinTools = new Set(opts.contextualBuiltinTools ?? []);
  // A task-scoped plan step may surgically edit its embedded craftbook. The
  // MCP process pre-registers this one large schema for task sessions, while
  // this exact procedure mention is what admits it to the current turn.
  for (const step of surfaceSteps) {
    for (const name of taskStepContextualBuiltinTools(opts.session, step)) {
      contextualBuiltinTools.add(name);
    }
  }
  if (rawAllowlist && contextualBuiltinTools.size > 0) {
    rawAllowlist = new Set(rawAllowlist);
    const stripExternalServices = opts.securityPolicy?.allowExternalServices === false;
    for (const name of contextualBuiltinTools) {
      if (
        opts.activeStep &&
        !mandatedStepTools.has(name) &&
        !conditionallyReferencedStepTools.has(name)
      ) {
        continue;
      }
      if (stripExternalServices && EXTERNAL_SERVICE_TOOLS.has(name)) continue;
      const entry = TOOL_REGISTRY[name as keyof typeof TOOL_REGISTRY];
      if (entry?.registration === 'conditional' && entry.modelFacing) rawAllowlist.add(name);
    }
  }
  // A thread pinned to one craftbook: improving that book is the whole job,
  // whatever the role. The editing family is granted outright: the session
  // pin is what admits it (the surgical step-patch schema is in no ordinary
  // role kit, and the Meester's roster strips step surgery). The reference
  // tools still pass the hard ceiling and, for a worker, the coordinator-only
  // subtraction, so nothing offered here is a guaranteed 403. It returns
  // before the message-shaped clamps, which would read "add a step that
  // writes a deck" as a deck to make.
  if (opts.session.craftbookRef) {
    const ceiling = computeToolAllowlist({
      role: opts.role,
      mode: 'never',
      provider: opts.provider,
      ...(opts.modelId !== undefined ? { modelId: opts.modelId } : {}),
      ...(opts.parameterSize !== undefined ? { parameterSize: opts.parameterSize } : {}),
      githubLinked: opts.githubLinked,
      isGitRepo: opts.isGitRepo,
      ...(opts.securityPolicy ? { securityPolicy: opts.securityPolicy } : {}),
      ...(opts.workspaceWritable !== undefined
        ? { workspaceWritable: opts.workspaceWritable }
        : {}),
    });
    const editing = (name: string) =>
      name.startsWith('craftbook_') || name === 'set_step_deliverable';
    let allowlist = new Set(
      CRAFTBOOK_FOCUS_BUILTIN_TOOLS.filter(
        (name) => editing(name) || ceiling === null || ceiling.has(name),
      ),
    );
    if (!coordinatorScope) allowlist = withoutCoordinatorOnlyTools(allowlist, () => allowlist);
    opts.onClamp?.('craftbook-focus');
    return {
      allowlist,
      projectOrchestrationConstrained: false,
      exactCraftbookConstrained: false,
    };
  }
  // A fresh-eyes review reads the work and changes nothing, whoever reviews.
  // The read-only core is granted through the hard ceiling, not the role kit:
  // a Reviewer's kit writes (its other books file reports), and a kit is
  // widened by toolset overrides. It returns before the message-shaped
  // clamps, which read the quoted request ("write alert-rules.yaml") as a
  // file to create.
  if (opts.session.reviewFocus) {
    const ceiling = computeToolAllowlist({
      role: opts.role,
      mode: 'never',
      provider: opts.provider,
      ...(opts.modelId !== undefined ? { modelId: opts.modelId } : {}),
      ...(opts.parameterSize !== undefined ? { parameterSize: opts.parameterSize } : {}),
      ...(opts.webSearchProvider ? { webSearchProvider: opts.webSearchProvider } : {}),
      factualWriting: true,
      githubLinked: opts.githubLinked,
      isGitRepo: opts.isGitRepo,
      ...(opts.securityPolicy ? { securityPolicy: opts.securityPolicy } : {}),
      ...(opts.workspaceWritable !== undefined
        ? { workspaceWritable: opts.workspaceWritable }
        : {}),
    });
    opts.onClamp?.('review-focus');
    return {
      allowlist: new Set(
        REVIEW_FOCUS_BUILTIN_TOOLS.filter((name) => ceiling === null || ceiling.has(name)),
      ),
      projectOrchestrationConstrained: false,
      exactCraftbookConstrained: false,
    };
  }
  // Lean-profile hard override: collapse the builtin surface to the minimal
  // essential set. Applied right after the role compute — a game session has
  // no task/step, so none of the step-completion / kit augmentation below
  // re-broadens it. The script tools ride through the bridge separately.
  if (opts.leanProfile) {
    rawAllowlist = new Set(LEAN_PROFILE_BUILTIN_TOOLS);
  }
  // A thread about one open document. The core is granted through the hard
  // ceiling, not the role kit: the document is the job whoever was picked to
  // talk about it, so a Boekwachter gets the same lookups a Copywriter does,
  // while security, platform and workspace limits still apply. It returns
  // before the message-shaped clamps, which read "write" or "add" as a file
  // to create and would rebuild the very file surface this replaces.
  if (opts.appItemFocus) {
    const ceiling = computeToolAllowlist({
      role: opts.role,
      mode: 'never',
      provider: opts.provider,
      ...(opts.modelId !== undefined ? { modelId: opts.modelId } : {}),
      ...(opts.parameterSize !== undefined ? { parameterSize: opts.parameterSize } : {}),
      ...(opts.webSearchProvider ? { webSearchProvider: opts.webSearchProvider } : {}),
      factualWriting: true,
      githubLinked: opts.githubLinked,
      isGitRepo: opts.isGitRepo,
      ...(opts.securityPolicy ? { securityPolicy: opts.securityPolicy } : {}),
      ...(opts.workspaceWritable !== undefined
        ? { workspaceWritable: opts.workspaceWritable }
        : {}),
    });
    opts.onClamp?.('app-item-focus');
    return {
      allowlist: new Set(
        APP_ITEM_FOCUS_BUILTIN_TOOLS.filter((name) => ceiling === null || ceiling.has(name)),
      ),
      projectOrchestrationConstrained: false,
      exactCraftbookConstrained: false,
    };
  }
  // An unattended run with a shell, trimmed to what a coding agent works
  // with: under `tools.shell-focus`, and always when the window cannot hold
  // the full roster (26 fixes in a 32K window passed with this roster in 85
  // calls and failed with the full one after 534). Granted through the hard
  // ceiling, like the focus modes above, and returned before the
  // message-shaped clamps. Task sessions never get here: their gates read
  // receipts that only the package-script runners write.
  const shellFocus =
    opts.shellFocus === true ||
    (opts.unattended === true &&
      opts.agentShell === true &&
      !windowHoldsFullToolRoster(opts.effectiveContextWindow));
  if (shellFocus && !opts.session.taskRef) {
    const ceiling = computeToolAllowlist({
      role: opts.role,
      mode: 'never',
      provider: opts.provider,
      ...(opts.modelId !== undefined ? { modelId: opts.modelId } : {}),
      ...(opts.parameterSize !== undefined ? { parameterSize: opts.parameterSize } : {}),
      githubLinked: opts.githubLinked,
      isGitRepo: opts.isGitRepo,
      ...(opts.securityPolicy ? { securityPolicy: opts.securityPolicy } : {}),
      ...(opts.workspaceWritable !== undefined
        ? { workspaceWritable: opts.workspaceWritable }
        : {}),
    });
    opts.onClamp?.('shell-focus');
    return {
      allowlist: new Set(
        SHELL_FOCUS_BUILTIN_TOOLS.filter((name) => ceiling === null || ceiling.has(name)),
      ),
      projectOrchestrationConstrained: false,
      exactCraftbookConstrained: false,
    };
  }
  const requiredToolHardAllowed = opts.requiredTool
    ? (() => {
        const ceiling = computeToolAllowlist({
          role: opts.role,
          mode: 'never',
          provider: opts.provider,
          ...(opts.modelId !== undefined ? { modelId: opts.modelId } : {}),
          ...(opts.parameterSize !== undefined ? { parameterSize: opts.parameterSize } : {}),
          ...(opts.webSearchProvider ? { webSearchProvider: opts.webSearchProvider } : {}),
          ...(opts.factualWriting ? { factualWriting: true } : {}),
          githubLinked: opts.githubLinked,
          isGitRepo: opts.isGitRepo,
          ...(opts.securityPolicy ? { securityPolicy: opts.securityPolicy } : {}),
          ...(opts.workspaceWritable !== undefined
            ? { workspaceWritable: opts.workspaceWritable }
            : {}),
        });
        return ceiling === null || ceiling.has(opts.requiredTool!);
      })()
    : false;

  // A session actively executing a craftbook step must be able to finish
  // and hand it off — grant the task-progression tools even when the role's
  // default kit is read-only (a coordinator assigned a step). Applied
  // before the cap so the load-bearing floor protects them, and before the
  // narrowing constraints. Message-driven clamps may narrow the working
  // surface, but the completion tools are restored below so a seed that
  // mentions `write_file` can never hide the `write_task_note` action its
  // craftbook procedure requires first. Only augments a real filtered set;
  // a null allowlist already sees everything.
  if (rawAllowlist && opts.session.taskRef && opts.session.stepId) {
    const withStep = new Set(rawAllowlist);
    for (const name of STEP_COMPLETION_TOOLS) withStep.add(name);
    rawAllowlist = withStep;
  }

  // D4 step-scoped kit: the active step's deliverable class + gate
  // checks determine the working set; everything outside `kit ∪ floors`
  // drops. Narrows the MIDDLE only — the floors always survive — and
  // never fights `mode: 'never'`. A single step never fights an explicit
  // toolset override either. An owner holding several steps does narrow
  // to the union of their kits, with the override as the ceiling. Without
  // that, a generalist or outcome owner with its own installs carried its
  // whole roster: 86 tools and a 32K-token first request on powerpoint-deck,
  // which overflowed a 32K window before the first turn (qwen3.5-9b, 2026-11-02).
  const ownerHoldsSeveralSteps = (opts.generalistSteps?.length ?? 0) > 1;
  const kit =
    rawAllowlist &&
    opts.activeStep &&
    opts.session.taskRef &&
    opts.session.stepId &&
    opts.mode !== 'never' &&
    (!hasToolsetOverride || ownerHoldsSeveralSteps) &&
    !stepToolKitDisabled()
      ? unionStepKit(opts.activeStep, surfaceSteps)
      : null;
  const researchIntent =
    resolveRoleId(opts.role) === 'researcher' ||
    surfaceSteps.some((step) => resolveRoleId(step.suggestedRole) === 'researcher');
  // A persisted step assignment is authority to execute THAT step, even when
  // the assignee's ordinary role kit is narrower. Grant only the deterministic
  // deliverable kit plus canonical tools the procedure positively mandates,
  // and only through the mode=`never` hard ceiling (security, platform,
  // repository, and workspace-write restrictions still win). The authored
  // step policy runs immediately afterward and remains the final subtractive
  // ceiling, so this makes assignments completable without broadening them
  // beyond their exact procedure.
  if (
    rawAllowlist &&
    opts.activeStep &&
    opts.session.taskRef &&
    opts.session.stepId &&
    opts.mode !== 'never' &&
    !hasToolsetOverride
  ) {
    const hardCeiling = computeToolAllowlist({
      role: opts.role,
      mode: 'never',
      provider: opts.provider,
      ...(opts.modelId !== undefined ? { modelId: opts.modelId } : {}),
      ...(opts.parameterSize !== undefined ? { parameterSize: opts.parameterSize } : {}),
      ...(opts.webSearchProvider ? { webSearchProvider: opts.webSearchProvider } : {}),
      ...(opts.factualWriting ? { factualWriting: true } : {}),
      githubLinked: opts.githubLinked,
      isGitRepo: opts.isGitRepo,
      ...(opts.securityPolicy ? { securityPolicy: opts.securityPolicy } : {}),
      ...(opts.workspaceWritable !== undefined
        ? { workspaceWritable: opts.workspaceWritable }
        : {}),
    });
    const withExactStepGrant = new Set(rawAllowlist);
    for (const name of [...(kit?.tools ?? []), ...mandatedStepTools]) {
      if (hardCeiling === null || hardCeiling.has(name)) withExactStepGrant.add(name);
    }
    rawAllowlist = withExactStepGrant;
  }
  if (rawAllowlist && kit) {
    const keep = new Set<string>([
      ...kit.tools,
      ...STEP_COMPLETION_TOOLS,
      ...LOAD_BEARING_TOOL_CAP_ALWAYS_KEEP,
      ...SELF_CHECK_TOOL_CAP_ALWAYS_KEEP,
      ...(researchIntent ? RESEARCH_STEP_TOOLS : []),
      // The kit is authored around a deliverable CLASS, so it cannot know
      // that a PR-review step must first call `github_pr_diff` or that a
      // deploy step needs `run_git`. Whatever the step's own procedure
      // positively instructs stays callable. Widening is safe here by
      // construction: the exact grant above first passed these names through
      // the hard security/repository/workspace ceiling, and contextual tools
      // were admitted only by an active session gate.
      ...mandatedStepTools,
      ...conditionallyReferencedStepTools,
      'ask_user_question',
    ]);
    rawAllowlist = new Set([...rawAllowlist].filter((name) => keep.has(name)));
  }

  // Before the cap, so a refused tool never holds a slot a usable one needed,
  // and before the clamps, which test for tools like `invoke_craftbook`.
  // `rawAllowlist` is also the ceiling the step-floor restore reads below.
  if (!coordinatorScope && rawAllowlist) {
    rawAllowlist = withoutCoordinatorOnlyTools(rawAllowlist, allModelFacingBuiltinTools);
  }
  const teammateTools = opts.taskTeammateTools ?? [];
  if (teammateTools.length > 0 && rawAllowlist) {
    rawAllowlist = new Set([...rawAllowlist, ...teammateTools]);
  }

  const allowlistBeforeStepPolicy = rawAllowlist;
  rawAllowlist = applyActiveStepToolPolicy(rawAllowlist, opts.activeStep);
  if (rawAllowlist !== allowlistBeforeStepPolicy) opts.onClamp?.('step-policy');

  let allowlist = capToolAllowlistForTier({
    allowlist: rawAllowlist,
    tier: opts.tier,
    role: opts.role,
    mode: opts.mode,
    ...(kit ? { deliverableKind: kit.kind } : {}),
    ...(researchIntent ? { researchIntent: true } : {}),
    stepMandatedTools: new Set([
      ...mandatedStepTools,
      ...conditionallyReferencedStepTools,
      ...teammateTools,
      ...(opts.factualWriting && rawAllowlist ? factualSourceTools(rawAllowlist) : []),
    ]),
    ...(opts.rolesAsTools ? { rolesAsTools: true } : {}),
    ...(opts.coordinatorToolDiet !== undefined
      ? { coordinatorToolDiet: opts.coordinatorToolDiet }
      : {}),
    ...(opts.effectiveContextWindow !== undefined
      ? { effectiveContextWindow: opts.effectiveContextWindow }
      : {}),
    ...(opts.onCapTrim ? { onTrim: opts.onCapTrim } : {}),
  });

  // Every message-shaped clamp below returns its input untouched when it does
  // not fire, so a different reference afterwards means one of them narrowed.
  const cappedAllowlist = allowlist;
  // The first-move clamps narrow a turn to the action its message calls for,
  // and the person's next message brings the full kit back. An unattended run
  // is one turn that has to finish the work and check it, so they do not
  // apply there: the direct-file-work clamp left a Terminal-Bench run with no
  // shell to run the script it wrote, and the immediate-write one would leave
  // `write_file` and nothing to read the result back with (2026-12-08). The
  // local loops still put the write first, one request at a time.
  const firstMoveClamps = !opts.unattended;
  const allowlistBeforeRetrievalFirst = allowlist;
  if (firstMoveClamps && isLocalProvider(opts.provider)) {
    const retrievalFirst = constrainAllowlistForProjectRetrievalFirst(allowlist, {
      role: opts.role,
      latestUserMessage: opts.latestUserMessage,
      hasToolsetOverride,
      currentProjectId: opts.session.projectId,
    });
    // This clamp draws from the full inventory, and its handoff variant is
    // nothing but coordinator tools; for a worker that variant would leave
    // an empty surface, so it does not apply.
    const workerRetrievalFirst =
      coordinatorScope || retrievalFirst === allowlistBeforeRetrievalFirst
        ? retrievalFirst
        : withoutCoordinatorOnlyTools(retrievalFirst, allModelFacingBuiltinTools);
    allowlist =
      workerRetrievalFirst && workerRetrievalFirst.size === 0
        ? allowlistBeforeRetrievalFirst
        : workerRetrievalFirst;
  }
  if (allowlist !== allowlistBeforeRetrievalFirst) opts.onClamp?.('project-retrieval-first');

  // The orchestration clamp answers "the user asked a coordinator to BUILD
  // something — route it instead". A coordinator executing a craftbook step
  // that declares a deliverable was already routed: the step assigned the
  // work to them, and the kit above is the surface that step needs. Clamping
  // there replaces the assignee's only write channel with the kickoff
  // macros, and `message_gezel` is the one survivor — so the model tries to
  // delegate a step it was itself assigned.
  //
  // Wild-caught on the bundled night-shift oversight step (ornith-9b-q4,
  // Meester assignee): the runtime's own handoff seed — "…make the first
  // tool call they name this turn…" — trips `asksForBuild` on "make" and
  // `namesDeliverable` on "tool", so a system-generated string that contains
  // no user request at all clamped the roster from 10 tools to 5, stripping
  // `write_artifact` while the step demanded `artifacts/night-shift-report.md`.
  // The Meester then invented a `writer` gezel to delegate to, 400'd twice,
  // and advanced the step on a report that was never written. Same principle
  // as the step-completion restore below: a message-shaped clamp is
  // subordinate to the persisted craftbook procedure.
  //
  // Read the step's own deliverable class rather than reusing `kit`: kit is
  // a narrowing decision, gated on the toolset override and the D4 kill
  // switch, and neither has any bearing on whether this session was routed.
  const executingStepWithDeliverable = Boolean(
    opts.session.taskRef &&
      opts.session.stepId &&
      opts.activeStep &&
      deliverableKindForStep(opts.activeStep),
  );
  const projectOrchestrationConstrained =
    !opts.skipRoutingClamps &&
    !executingStepWithDeliverable &&
    projectOrchestrationConstraintActive({
      record: opts.session,
      role: opts.role,
      provider: opts.provider,
      latestUserMessage: opts.latestUserMessage,
    });
  if (projectOrchestrationConstrained) {
    allowlist = constrainAllowlistForProjectOrchestration(allowlist, {
      ...(opts.rolesAsTools ? { rolesAsTools: true } : {}),
      ...(opts.liveLaunchedTask ? { keepTaskOversight: true } : {}),
      suppressRoleDelegation: sessionContainsRemoteRepoIntakeRequest(
        opts.session,
        opts.latestUserMessage,
      ),
    });
    opts.onClamp?.('project-orchestration');
  }

  // A high-confidence exact-output turn already has its procedure selected.
  // Tiny coordinators do materially better with one required action than a
  // shortlist tool plus an invocation tool (the E2B PowerPoint failure was a
  // direct-capability denial while both routing concepts competed for its
  // small context). This is subtractive only: never grant invoke_craftbook if
  // the role/security ceiling did not already admit it.
  const exactCraftbookConstrained =
    !opts.skipRoutingClamps &&
    opts.exactCraftbookRouting !== false &&
    shouldConstrainToExactCraftbookInvocation({
      role: opts.role,
      latestUserMessage: opts.latestUserMessage,
    }) &&
    Boolean(allowlist?.has('invoke_craftbook') || allowlist?.has('start_work'));
  if (exactCraftbookConstrained) {
    // Under `tools.work-routing` the one action is start_work("craftbook:<id>").
    allowlist = new Set([allowlist?.has('start_work') ? 'start_work' : 'invoke_craftbook']);
    opts.onClamp?.('exact-craftbook-invocation');
  }

  const allowlistBeforeNamedTool = allowlist;
  if (firstMoveClamps) {
    allowlist = constrainAllowlistForImmediateNamedTool(allowlist, opts.latestUserMessage);
  }
  if (allowlist !== allowlistBeforeNamedTool) opts.onClamp?.('immediate-named-tool');

  const immediateOpts = {
    role: opts.role,
    latestUserMessage: opts.latestUserMessage,
    hasToolsetOverride,
  };
  const allowlistBeforeImmediate = allowlist;
  if (firstMoveClamps) {
    const immediateModify =
      shouldConstrainToImmediateFileWrite(immediateOpts) &&
      (await (opts.existingSubstantialFileForImmediate?.() ?? false));
    allowlist = constrainAllowlistForImmediateFileWrite(allowlist, {
      ...immediateOpts,
      existingSubstantialFile: immediateModify,
    });
  }
  if (allowlist !== allowlistBeforeImmediate) opts.onClamp?.('immediate-file-write');

  const allowlistBeforeDirectFileWork = allowlist;
  if (firstMoveClamps) {
    allowlist = constrainAllowlistForDirectFileWork(allowlist, {
      role: opts.role,
      latestUserMessage: opts.latestUserMessage,
      hasToolsetOverride,
      force: opts.forceDirectFileWork,
    });
  }
  if (allowlist !== allowlistBeforeDirectFileWork) opts.onClamp?.('direct-file-work');

  const allowlistBeforeRepair = allowlist;
  if (firstMoveClamps) {
    allowlist = constrainAllowlistForScenarioFileRepair(allowlist, {
      role: opts.role,
      latestUserMessage: opts.latestUserMessage,
      hasToolsetOverride,
    });
  }
  if (allowlist !== allowlistBeforeRepair) opts.onClamp?.('scenario-file-repair');

  const allowlistBeforeSourceEdit = allowlist;
  if (firstMoveClamps) {
    allowlist = constrainAllowlistForExistingSourceEdit(allowlist, {
      role: opts.role,
      latestUserMessage: opts.latestUserMessage,
      hasToolsetOverride,
    });
  }
  if (allowlist !== allowlistBeforeSourceEdit) opts.onClamp?.('existing-source-edit');

  // A factual session's lookups survive every message-shaped clamp. "Write a
  // paragraph about Martha Washington's children" reads as an immediate file
  // write, and the clamp left a Writer holding `write_file` alone: it saved
  // four wrong dates from memory and, with nothing to research with, told the
  // person it had no sources (gemma4-31b, 2026-10-02). The workspace readers
  // survive with them: a synthesis whose sources are project memos was left
  // with `write_file, read_document, search`, and `read_document` cannot open
  // a workspace file (qwen3.8-27b conflict-synthesis, 2026-10-06).
  if (opts.factualWriting && allowlist && cappedAllowlist && allowlist !== cappedAllowlist) {
    const withLookups = new Set(allowlist);
    for (const name of factualSourceTools(cappedAllowlist)) withLookups.add(name);
    allowlist = withLookups;
  }

  // A message-shaped clamp is subordinate to the persisted craftbook
  // procedure. File handoffs commonly contain `write_file` wording even when
  // the active step explicitly requires `write_task_note` first. Restoring
  // the step-completion floor after every message-driven clamp keeps the
  // advertised schema consistent with that procedure while retaining the
  // clamp's useful reduction of unrelated tools. Only restore tools that
  // survived the role/security/step-kit ceiling in `rawAllowlist`.
  if (allowlist && rawAllowlist && opts.session.taskRef && opts.session.stepId) {
    const withStepCompletion = new Set(allowlist);
    for (const name of STEP_COMPLETION_TOOLS) {
      if (rawAllowlist.has(name)) withStepCompletion.add(name);
    }
    // A step's declared inputs are its working memory, so the tool that opens
    // them survives every message-shaped clamp. The immediate-file-write
    // clamp left a powerpoint-deck copywriter holding `write_file` alone: it
    // wrote eight invented slide titles without ever seeing the outline it
    // was told to follow, and the heading gate paused the task (gemma4-12b,
    // 2026-09-23).
    for (const input of opts.activeStep?.consumes ?? []) {
      const reader = input.artifact ? 'read_artifact' : 'read_file';
      if (rawAllowlist.has(reader)) withStepCompletion.add(reader);
    }
    for (const input of opts.taskInputs ?? []) {
      for (const name of taskInputReadTools(input)) {
        if (rawAllowlist.has(name)) withStepCompletion.add(name);
      }
    }
    if (
      opts.activeStep &&
      normalizeScriptRefs(opts.activeStep.onExit).length > 0 &&
      rawAllowlist.has('run_installed_script')
    ) {
      withStepCompletion.add('run_installed_script');
    }
    // The clamps' tool lists are WORKSPACE writers, and an artifact-medium
    // step already lost `workspace-fs-write` to its policy, so clamp ∩ roster
    // left readers only. A bug-fix-tdd `reproduce` session fell from 18 tools
    // to 8 after a harness "[scenario check]" message — no `write_artifact`
    // for its repro.md, no `run_package_script` its procedure requires — and
    // an api-contract-review `review` session fell to 9 after a "write_file"
    // kick. Both paused themselves as blocked, and since the scope guard
    // stops a session resuming its own task, both stayed locked (2026-09-30).
    // A step keeps the writer for its own output drawer and every tool its
    // procedure names, through any clamp.
    if (allowlist !== cappedAllowlist) {
      const restored: string[] = [];
      for (const name of new Set([...stepOutputWriters(surfaceSteps), ...mandatedStepTools])) {
        if (!rawAllowlist.has(name) || withStepCompletion.has(name)) continue;
        withStepCompletion.add(name);
        restored.push(name);
      }
      if (restored.length > 0) logStepFloorRestore(opts.session.id, opts.session.stepId, restored);
    }
    allowlist = withStepCompletion;
  }

  // D4 clamp lifetime: a gate rejected this session's deliverable and
  // the validator has not approved since — force the repair clamp
  // REGARDLESS of the current message's markers (the five clamps above
  // are marker-driven and the first rejections carry no marker, which
  // is the widen-back bug). Persisted gate state drives it; approve /
  // step completion clears it structurally.
  if (
    allowlist &&
    !hasToolsetOverride &&
    opts.mode !== 'never' &&
    !repairClampDisabled() &&
    stepGateRepairActive(opts.activeStep, opts.session)
  ) {
    const repairKeep = new Set<string>([
      ...gateRepairToolsForKind(kit?.kind ?? null, outputMediaForStep(opts.activeStep)),
      ...STEP_COMPLETION_TOOLS,
      ...LOAD_BEARING_TOOL_CAP_ALWAYS_KEEP,
      ...SELF_CHECK_TOOL_CAP_ALWAYS_KEEP,
      ...(researchIntent ? RESEARCH_STEP_TOOLS : []),
      ...mandatedStepTools,
      ...conditionallyReferencedStepTools,
      // What the gate counts and every tool the procedure works "with": a
      // repair that cannot gather the gate's evidence can never pass it.
      ...(opts.activeStep ? gateRequiredTools(opts.activeStep) : []),
      ...promptInstructedTools(opts.activeStep?.prompt ?? ''),
      'ask_user_question',
      ...(opts.activeStep && normalizeScriptRefs(opts.activeStep.onExit).length > 0
        ? ['run_installed_script']
        : []),
    ]);
    const clamped = new Set([...allowlist].filter((name) => repairKeep.has(name)));
    // Starvation guard: only apply when the clamped surface still
    // carries a mutation tool — a role whose kit has no write access
    // (mis-assignment) is fixed by reassignment, not by starving.
    // `write_artifact` counts only when the drawer is where the repair
    // must land: an artifact-flagged deliverable, or a writes-off
    // project where the drawer is the one remaining write channel. A
    // read-only-workspace role facing a workspace deliverable still
    // skips — drawer access can't fix that file.
    const MUTATION_TOOLS = [
      'write_file',
      'append_to_file',
      'replace_in_file',
      'replace_lines',
      'apply_patch',
      'derive_file',
    ];
    const drawerIsRepairChannel =
      opts.activeStep?.advanceWhen?.artifact === true || opts.workspaceWritable === false;
    if (
      MUTATION_TOOLS.some((name) => clamped.has(name)) ||
      (drawerIsRepairChannel && clamped.has('write_artifact'))
    ) {
      // Fire even when the kit already narrowed to the same set — the
      // clamp being IN EFFECT is the telemetry signal, not the delta.
      allowlist = clamped;
      opts.onClamp?.('gate-repair');
    }
  }

  if (allowlist && opts.requiredTool && requiredToolHardAllowed) {
    allowlist = new Set(allowlist);
    allowlist.add(opts.requiredTool);
  }

  // Fixed-function grants and future post-cap floors must remain subordinate
  // to the authored step ceiling.
  allowlist = applyActiveStepToolPolicy(allowlist, opts.activeStep);
  // Final ceiling for what the early pass cannot see: the required-tool grant,
  // and an unfiltered (`null`) surface, which the step policy and the
  // orchestration clamp expand to the whole inventory.
  if (!coordinatorScope) {
    const teammatesKept = teammateTools.filter((name) => allowlist?.has(name));
    allowlist = withoutCoordinatorOnlyTools(allowlist, allModelFacingBuiltinTools);
    if (teammatesKept.length > 0) allowlist = new Set([...allowlist, ...teammatesKept]);
  }

  return { allowlist, projectOrchestrationConstrained, exactCraftbookConstrained };
}

const MEESTER_PROJECT_ORCHESTRATION_TOOLS = [
  // The work-routing pair replaces start_project and the craftbook pair
  // under `tools.work-routing`; absent from the allowlist otherwise.
  'suggest_work',
  'start_work',
  'start_project',
  'fetch_repo',
  'fetch_diff',
  'list_projects',
  'list_gezels',
  'ensure_gezel',
  'message_gezel',
  // Exact-format production should enter its bundled procedure instead of
  // falling back to ad-hoc task creation or markdown. These two are the
  // compact front door; the invoked task carries the rest of the workflow.
  'suggest_craftbook',
  'invoke_craftbook',
  'search',
  'search_memory',
  'save_memory',
  'search_history',
  'search_sessions',
] as const;

// What the clamp keeps while a task this thread launched is still running.
// The clamp predates the Meester running craftbooks in Default, where it is
// the only overseer: on 2026-12-04 a gezel's report-back turned the clamp on
// and took every task tool away, so the Meester could only ask the person
// about a step it could no longer even read.
const TASK_OVERSIGHT_TOOLS = [
  'list_tasks',
  'get_task',
  'read_task_notes',
  'manage_task',
  'assign_task',
  'write_task_note',
] as const;

// Self-check tools exempt from the per-tier tool-cap, kept for every role and
// tier. `validate` is a pure read-only "check my file before I declare done"
// gate (parses HTML/JS/TS/JSON, image magic-bytes, etc.); it lives in the
// always-registered MCP inventory. Without this it can fall below a tier cut
// for meester/voorman, so a model that tries to self-verify gets
// back "unknown tool validate" and loops. Wild-caught
// (qwen3.5-2b on bookstore-openapi). Self-verify-before-done helps any
// iterate-to-correct task, so exempting it is not scenario-specific. Extend
// only with tools that are similarly read-only and broadly useful.
export const SELF_CHECK_TOOL_CAP_ALWAYS_KEEP = new Set<string>(['validate']);

// Load-bearing tools that survive a tier count-cap unconditionally
// when present on the surface — the "make progress on your assigned step"
// set. A session must never be trimmed below the ability to read its step
// context, record a note, mark status, and hand off; nor below writing the
// deliverable when it can. Same exemption mechanism as
// SELF_CHECK_TOOL_CAP_ALWAYS_KEEP. Kept as an explicit floor so a future cap
// change can't silently reintroduce the evict-the-load-bearing-tool failure
// class (the imara office-hours kickoff loop,, where
// `read_task_notes` was ranked below the cut and `list_projects` above it).
const LOAD_BEARING_TOOL_CAP_ALWAYS_KEEP: ReadonlySet<string> = new Set([
  'read_task_notes',
  'write_task_note',
  'advance_task_step',
  'set_task_status',
  'write_file',
  // Delegation-role task procedures and role templates use this as the
  // name-addressed handoff escape hatch. Tiny-tier caps previously evicted
  // it from Planner while the active step still said "use message_gezel".
  'message_gezel',
  // Universal prompt contract: every role is told to use the structured
  // question card for a genuine human decision. A tier cap must not evict
  // the tool while leaving that standing directive behind.
  'ask_user_question',
]);

// Task-progression tools granted to any session actively executing a
// craftbook step (`taskRef` + `stepId` set), regardless of role. The
// assignee of a step must be able to record progress and hand off — even a
// coordinator whose default kit is read-only. "Mutation lives with the
// assignee," and a step-scoped session IS the assignee. Wild-caught (imara
// office-hours kickoff): a Meester was handed the `kickoff` step
// of an office-hours craftbook, but the meester role kit is `tasks-readonly`
// (no `write_task_note` / `advance_task_step`). The nudge told her to write
// the deliverable and advance; neither tool was on her surface, so she
// stalled. `write_file` is deliberately absent from this generic grant. The
// narrow Planner + Markdown exception is derived from the active step kit
// above; source-file misassignment still requires reassignment.
const STEP_COMPLETION_TOOLS: readonly string[] = [
  'read_task_notes',
  'write_task_note',
  'advance_task_step',
  'set_task_status',
];

/**
 * The tool that lands a step's result in each drawer it writes. `write_file`
 * alone for the workspace: it can always do the job, and the clamps that keep
 * the surgical editors already keep them. Task notes ride the completion floor.
 */
function stepOutputWriters(steps: ReadonlyArray<StepSurfaceInput>): string[] {
  const out = new Set<string>();
  for (const step of steps) {
    const media = outputMediaForStep(step);
    if (media.has('artifact')) out.add('write_artifact');
    if (media.has('workspace')) out.add('write_file');
  }
  return [...out];
}

/**
 * The surface resolves on every turn and on both surfaces, so log a restore
 * only when what it restored changes for that session. Bounded because a
 * daemon accumulates sessions over a long uptime.
 */
const LOGGED_STEP_FLOOR_RESTORES = new Map<string, string>();
const LOGGED_STEP_FLOOR_RESTORES_MAX = 256;

function logStepFloorRestore(
  sessionId: string,
  stepId: string | undefined,
  restored: readonly string[],
): void {
  const key = `${stepId ?? '-'}:${[...restored].sort().join(',')}`;
  if (LOGGED_STEP_FLOOR_RESTORES.get(sessionId) === key) return;
  if (
    !LOGGED_STEP_FLOOR_RESTORES.has(sessionId) &&
    LOGGED_STEP_FLOOR_RESTORES.size >= LOGGED_STEP_FLOOR_RESTORES_MAX
  ) {
    const oldest = LOGGED_STEP_FLOOR_RESTORES.keys().next();
    if (!oldest.done) LOGGED_STEP_FLOOR_RESTORES.delete(oldest.value);
  }
  LOGGED_STEP_FLOOR_RESTORES.set(sessionId, key);
  log.info(
    `tool-clamp: restored step floor for session ${sessionId.slice(0, 8)} step=${stepId ?? '-'} after a message clamp: ${restored.join(', ')}`,
  );
}

const MEESTER_TOOL_CAP_PRIORITY = [
  // Under `tools.work-routing` these replace start_project and the craftbook
  // launcher, so they hold its place at the head of the tiny-tier cut.
  'suggest_work',
  'start_work',
  'start_project',
  'fetch_repo',
  'fetch_diff',
  'ask_user_question',
  'list_projects',
  'list_gezels',
  'ensure_gezel',
  'message_gezel',
  // The craftbook front door. The meester's V2 duty at task creation is
  // find-or-author: rank the library (suggest), run a match (invoke), or
  // author/edit a book as one document (read/write). These MUST survive
  // the constrained-tier cap — previously they weren't in this
  // list at all, so on medium local models (qwen3.6-27b) the ENTIRE
  // craftbook surface was evicted from the very gezel meant to use it:
  // the model truthfully reported "I don't have craftbook_write" and
  // fell back to delegating ad-hoc file work.
  'suggest_craftbook',
  'invoke_craftbook',
  'craftbook_read',
  'craftbook_write',
  'list_gilde',
  'create_gezel',
  'update_gezel',
  'ask_specialist',
  'ask_gezel',
  'update_project',
  'list_project_gezels',
  'add_gezel_to_project',
  'remove_gezel_from_project',
  'list_tasks',
  'get_task',
  'read_task_notes',
  // Oversight of the craftbook runs it launches — Default has no voorman.
  'manage_task',
  'assign_task',
  'write_task_note',
  'search',
  'search_memory',
  'save_memory',
  'search_history',
  'search_sessions',
  'search_documents',
  'list_artifacts',
  'read_artifact',
  'read_artifacts',
  'write_artifact',
  // Tail of the curated list: reached at small tier (cap == list length),
  // truncated away at tiny. `craftbook_read`'s own argument description
  // reads "Craftbook id from list_craftbooks", so dropping this left the
  // schema pointing at a tool the one craftbook-centric role couldn't see.
  'list_craftbooks',
  // Typed-project front door. "I want to learn Spanish" -> the
  // language-trainer project type is concierge work by definition, and the
  // pair was being trimmed by the very diet meant to protect the
  // coordinator surface, on exactly the medium local models the diet
  // targets. `apply_project_type` retrofits an existing project, which the
  // user asks the Meester for in the same breath.
  'list_project_types',
  'start_project_from_type',
  'apply_project_type',
  // The Handboek lookup: "how do I do X in gezel" is a question the
  // concierge answers rather than routes.
  'how_do_i',
  // Reading surfaces that pair with the curated `search_documents` /
  // `search_memory` / `list_artifacts` above. Cheap schemas, and a router
  // that can find a document but not open it is a dead end.
  'list_documents',
  'read_document',
  'list_memories',
  'grep_artifact',
  //
  // This list is now the WHOLE default Meester roster, which is the point:
  // the diet cap follows the list length, so a default Meester is never
  // trimmed and the "tool cap trimmed this session" warning again means
  // something real — an installed toolset pushed her over. Tools that used
  // to sit below the cut were removed from the roster outright instead
  // (`MEESTER_STRIPPED_TOOLS` in role-tool-filter.ts, plus dropping the
  // `doc-intel` / `entity-intel` groups from the role): registering a schema
  // every turn so the cap can drop it every turn is pure prefill cost.
  // `search_documents` stays curated above — it searches the shared
  // library's content, which nothing else reaches; memory holds what was
  // extracted from conversation, not what a human filed in the library.
  //
  // Order still matters at tiny tier, where the cap is a hard 15 rather
  // than the list length: append new entries at this tail unless they
  // genuinely outrank the kickoff cluster at the top.
] as const;

const VOORMAN_TOOL_CAP_PRIORITY = [
  // Delegation surface: the voorman's primary job.
  'message_gezel',
  'ensure_gezel',
  'ask_specialist',
  'list_gezels',
  // Full task lifecycle: see -> note -> create -> assign -> advance -> CLOSE.
  // `set_task_status` + `advance_task_step` are load-bearing and MUST survive
  // the medium-tier cap: the voorman's system prompt instructs her to advance
  // and close tasks when shipped.
  'list_tasks',
  'get_task',
  'read_task_notes',
  'write_task_note',
  'create_task',
  'assign_task',
  'set_task_status',
  'advance_task_step',
  // Multi-file / multi-phase work runs through a craftbook. These are the
  // voorman's primary tools for that path — including whole-document
  // read/edit of a running task's book (fix a failing step's prompt, add
  // a verification step) via craftbook_read/craftbook_write.
  'suggest_craftbook',
  'invoke_craftbook',
  'craftbook_read',
  'craftbook_write',
  // Verify delegated deliverables actually landed before reporting done.
  'read_file',
  'read_files',
  'list_dir',
  'search',
  // Handoff briefs / scratch.
  'list_artifacts',
  'read_artifact',
  'read_artifacts',
  'write_artifact',
  // The voorman owns the project record: status, about/mission edits, voorman
  // reassignment.
  'update_project',
  // --- below here trimmed at the small-tier cap ---
  'search_sessions',
  'search_documents',
  'list_craftbooks',
  'list_project_gezels',
  'list_projects',
  'stat',
  'validate',
  'grep_files',
  'find_files',
  'diff_files',
  'grep_artifact',
  'add_gezel_to_project',
  'remove_gezel_from_project',
  'add_task_step',
  'update_task',
] as const;

const IMPLEMENTATION_TOOL_CAP_PRIORITY = [
  'write_file',
  'append_to_file',
  'replace_lines',
  'replace_in_file',
  'read_file',
  'read_files',
  'list_dir',
  'stat',
  'search',
  // The index search finds by meaning; these find a name or a string, which
  // is how code is navigated once a small window cuts the uncurated tail.
  'grep_files',
  'find_files',
  'validate',
  // Present only where the session may run commands as the person; there it
  // does what several execution tools below do.
  'run_command',
  'read_command_output',
  'stop_command',
  'run_nodejs_script',
  'derive_file',
  // Checks that leave nothing behind. Without them a check is a saved script,
  // and a developer may not be able to delete it afterwards: a state-machine
  // run left three in the person's folder (2026-12-22).
  'calculate',
  'run_sql',
  'apply_patch',
  'insert_at_marker',
  'make_dir',
  'delete_path',
  'rename',
  'list_package_scripts',
  'run_package_script',
  'run_npx',
  'npm_install',
  'list_tasks',
  'get_task',
  'read_task_notes',
  'write_task_note',
  'set_task_status',
  'advance_task_step',
] as const;

// Generator roles exist to call one tool. Without a curated list they fell to
// GENERIC_TOOL_CAP_FALLBACK, whose twenty read tools fill the tiny cap of 15
// before `generate_image` is reached: a tiny-tier Illustrator on petshop could
// not draw, and the crew escalated for half an hour before a fixed-function
// image gezel did it (Spark-X2.6-4B and LFM3, 2026-11).
const IMAGE_GENERATOR_TOOL_CAP_PRIORITY = [
  'generate_image',
  'render_image',
  'describe_image',
  'read_image_metadata',
  'list_dir',
  'read_file',
  'make_dir',
  'stat',
  'list_artifacts',
  'read_artifact',
  'write_artifact',
  'list_tasks',
  'get_task',
] as const;

const VIDEO_GENERATOR_TOOL_CAP_PRIORITY = [
  'generate_video',
  'list_artifacts',
  'read_artifact',
  'write_artifact',
  'list_tasks',
  'get_task',
] as const;

// Ranking for the slots that remain after a role's curated priority list is
// exhausted — and the entire ranking for a role that has no curated list
// (any custom role at tiny tier). Previously these slots were filled by
// `Set` iteration order, i.e. whichever toolset group happened to insert
// first: the surviving surface silently depended on group ordering rather
// than on any judgement about what a trimmed session needs. A generalist
// read-then-write ladder is the considered answer — inspect, search, then
// the artifact drawer and recall — with the actual mutation tools already
// guaranteed by LOAD_BEARING_TOOL_CAP_ALWAYS_KEEP regardless of rank.
// Anything past this list is filled alphabetically, so the outcome is a
// function of the surface alone, never of iteration order.
const GENERIC_TOOL_CAP_FALLBACK: readonly string[] = [
  'read_file',
  'read_files',
  'list_dir',
  'stat',
  'search',
  'grep_files',
  'find_files',
  'list_artifacts',
  'read_artifact',
  'read_artifacts',
  'write_artifact',
  'replace_in_artifact',
  'calculate',
  'search_memory',
  'save_memory',
  'list_memories',
  'search_documents',
  'list_documents',
  'read_document',
  'list_tasks',
  'get_task',
  'ask_specialist',
];

function isImplementationRole(role: string | undefined): boolean {
  const normalized = roleForMatching(role)?.toLowerCase().trim() ?? '';
  return (
    normalized.includes('builder') ||
    normalized.includes('generalist') ||
    normalized.includes('developer') ||
    normalized.includes('engineer') ||
    normalized.includes('programmer') ||
    normalized.includes('coder')
  );
}

export function toolCapForTierAndRole(
  tier: LocalModelTier | undefined,
  role: string | undefined,
  opts?: { coordinatorToolDiet?: boolean; effectiveContextWindow?: number },
): number | null {
  // Count-capping applies broadly at tiny tier. On tiny local models (sub-5B)
  // the full tool-schema prefill measurably stalls first-token, so a hard
  // ceiling earns its keep there. At larger tiers the schema-size cost is
  // primarily handled by `mcp.compact-tool-schemas` (~15K tokens on a full
  // surface). Historical caps BELOW the complete curated orchestration list
  // repeatedly rendered coordinator gezels inoperable by evicting
  // load-bearing tools while keeping incidental reads. Canonical case (imara
  // office-hours kickoff): a
  // medium 12B Meester capped at 13 looped `list_projects` (priority rank
  // 6) because `read_task_notes` (rank 26) had been trimmed out from under
  // the "resume via read_task_notes" prompt. The old hand-tuned per-role
  // table (meester 13, voorman 22/80, unknown 30/40 across small+medium)
  // was the maintenance treadmill that kept producing these incidents. See
  // docs/prompt-stack.md "Tool-surface budget".
  const tierCap = toolCapForTier(tier, role, opts?.coordinatorToolDiet);
  const windowCap = windowHoldsFullToolRoster(opts?.effectiveContextWindow)
    ? null
    : curatedToolCapLength(role);
  if (tierCap === null) return windowCap;
  return windowCap === null ? tierCap : Math.min(tierCap, windowCap);
}

/**
 * Below this window a session cannot hold its role's whole tool roster and
 * still have room to work. A coordinator's compact schemas measured ~40K
 * tokens on Qwen-family tokenizers; a Builder's ~75 tools took 13.6K of a
 * 32K window before its first step, and on 26 fixes in that window the full
 * roster failed after 534 calls where the shell roster passed in 85
 * (evals/harbor/LEVERS.md, 2026-12-10).
 */
export const FULL_TOOL_ROSTER_MIN_WINDOW = 49_152;

/** A window not reported (cloud providers) holds the full roster. */
export function windowHoldsFullToolRoster(contextWindow: number | undefined): boolean {
  return contextWindow === undefined || contextWindow >= FULL_TOOL_ROSTER_MIN_WINDOW;
}

/**
 * The cap a window too small for the full roster gives a role: the length of
 * its curated priority list, so every curated tool survives and only the
 * uncurated tail goes. A role with no list keeps the generic ladder.
 */
function curatedToolCapLength(role: string | undefined): number {
  const curated = toolCapPriorityForRole(role);
  return curated.length > 0 ? curated.length : GENERIC_TOOL_CAP_FALLBACK.length;
}

function toolCapForTier(
  tier: LocalModelTier | undefined,
  role: string | undefined,
  coordinatorToolDiet: boolean | undefined,
): number | null {
  if (tier === 'tiny') {
    // Implementation roles need a broad workbench even on tiny; keep only a
    // high sanity ceiling for pathological toolset stacks.
    if (isImplementationRole(role)) return 75;
    // Every other role (meester, voorman, custom) shares the tiny ceiling.
    // The load-bearing floor (LOAD_BEARING_TOOL_CAP_ALWAYS_KEEP) guarantees
    // the step-progression tools survive regardless of this count, so the
    // cap can shed schema weight without ever trimming a session below the
    // ability to finish its assigned step.
    return 15;
  }
  // Small-tier coordinators: cap AT the curated orchestration list length
  // by default (meester 34, voorman 38). Wild-caught (petshop,
  // qwen3.5-9b-q4): the uncapped 161-tool surface produced a ~36k-token
  // first prompt on a 9B; the meester streamed 0 visible chars for 9
  // minutes and the llama-cpp mid-stream watchdog aborted the kickoff
  // turn. Capping at the list length keeps EVERY curated tool (the imara
  // incident above came from capping BELOW list length), sheds only the
  // uncurated workspace/execution/browser tail. Implementation roles keep
  // full breadth — their workbench is the job.
  if (tier === 'small') {
    return coordinatorPriorityLength(role);
  }
  // Theme F (perf / do-less-work): the meester + voorman get the FULL
  // ~161-tool surface UNCAPPED at every tier above small today, and tool
  // schemas dominate local prompt mass (~12.8K tok ≈ 3.5× all standing
  // text). At medium/large, cap coordinator sessions to their curated
  // orchestration priority-list length — dropping the ~127 workspace/
  // execution/browser tools while keeping EVERY curated tool, crucially
  // `read_task_notes` (rank ~26), whose trimming under the old cap-of-13
  // broke a 12B meester (the incident above). Capping AT the list length
  // (never below it) is exactly what makes that safe. Medium/large sessions
  // keep the full kit when their window can hold it; a smaller window caps
  // every role the same way (see FULL_TOOL_ROSTER_MIN_WINDOW).
  // GEZEL_MEESTER_TOOL_DIET=1 remains available for explicit prompt-cost
  // experiments at larger windows.
  if (tier === 'medium' || tier === 'large') {
    const diet = coordinatorToolDietCap(role, coordinatorToolDiet);
    if (diet !== null) return diet;
  }
  // cloud / non-coordinator small+medium+large: uncapped — schema cost
  // is handled by `mcp.compact-tool-schemas`.
  return null;
}

/**
 * The coordinator tool-diet cap (Theme F): the length of the role's
 * curated orchestration priority list, or `null` when the diet is off or
 * the role isn't a coordinator. Capping at the list length keeps every
 * curated tool (so the resume/orchestration surface — `read_task_notes`,
 * `list_tasks`, `start_project`… — always survives) and drops only the
 * uncurated tail. The `capToolAllowlist` priority ordering
 * (`MEESTER_TOOL_CAP_PRIORITY`/`VOORMAN_TOOL_CAP_PRIORITY`) plus the
 * always-keep load-bearing floor do the rest.
 */
function coordinatorToolDietCap(
  role: string | undefined,
  enabledOverride?: boolean,
): number | null {
  const enabled = enabledOverride ?? process.env.GEZEL_MEESTER_TOOL_DIET === '1';
  if (!enabled) return null;
  return coordinatorPriorityLength(role);
}

/** Curated orchestration-list length for coordinator roles, else null. */
function coordinatorPriorityLength(role: string | undefined): number | null {
  const normalized = roleForMatching(role)?.toLowerCase().trim() ?? '';
  if (normalized.includes('voorman') || normalized.includes('foreman')) {
    return VOORMAN_TOOL_CAP_PRIORITY.length;
  }
  if (resolveRoleId(role) === 'meester') return MEESTER_TOOL_CAP_PRIORITY.length;
  return null;
}

function toolCapPriorityForRole(
  role: string | undefined,
  deliverableKind?: import('@bendyline/gezel').DeliverableKind,
): readonly string[] {
  const normalized = roleForMatching(role)?.toLowerCase().trim() ?? '';
  const roleId = resolveRoleId(role);
  const base =
    roleId === 'meester'
      ? MEESTER_TOOL_CAP_PRIORITY
      : normalized.includes('voorman') || normalized.includes('foreman')
        ? VOORMAN_TOOL_CAP_PRIORITY
        : isImplementationRole(role)
          ? IMPLEMENTATION_TOOL_CAP_PRIORITY
          : roleId === 'image-generator'
            ? IMAGE_GENERATOR_TOOL_CAP_PRIORITY
            : roleId === 'video-generator'
              ? VIDEO_GENERATOR_TOOL_CAP_PRIORITY
              : [];
  // Deliverable-aware prefix: the active step's producing tools rank
  // first so the tiny cap never trims them in favor of generic breadth
  // (e.g. derive_file ranked 10th would fall below a 15-tool cut on a
  // data step).
  const prefix = capPriorityPrefixForKind(deliverableKind ?? null);
  if (prefix.length === 0) return base;
  const seen = new Set(prefix);
  return [...prefix, ...base.filter((name) => !seen.has(name))];
}

function capToolAllowlistForTier(opts: {
  allowlist: Set<string> | null;
  tier: LocalModelTier | undefined;
  role: string | undefined;
  /**
   * When the `tools.gezels-as-roles` behavior is active, exempt the
   * role-delegation tools from the cap (the cap still trims the rest of
   * the surface identically to control).
   */
  rolesAsTools?: boolean;
  /** Active step's deliverable class — prepends a kit prefix to the priority list. */
  deliverableKind?: import('@bendyline/gezel').DeliverableKind;
  /** Research/source-acquisition tools are load-bearing for this turn. */
  researchIntent?: boolean;
  /**
   * Tools the active step's own procedure positively instructs.
   *
   * The kit-intersection clamp has always honored these; the count cap
   * did not, so whether a step could call the tool its own text named
   * depended on which narrowing happened to bind — the clamp only runs
   * when a deliverable kit resolves, while the cap binds on every capped
   * role. Two narrowings answering the same question differently is the
   * bug; the cap now reads the same signal.
   *
   * Bounded by construction: `promptMandatedTools` yields only canonical,
   * model-facing names under a directive, and the set is applied to an
   * allowlist the role, security, consent, and workspace-write filters
   * already produced, so nothing those layers removed can return.
   */
  stepMandatedTools?: ReadonlySet<string>;
  /** Explicit matrix/test override for the env-gated coordinator diet. */
  coordinatorToolDiet?: boolean;
  /** Post-admission local context window; see ResolveSessionToolSurfaceOptions. */
  effectiveContextWindow?: number;
  /**
   * Active `toolFilterMode`. When `'never'` the user explicitly opted out of
   * role-based reduction, so the count cap is skipped even when gates produce
   * a non-null allowlist.
   */
  mode?: GezelConfig['toolFilterMode'];
  onTrim?: (event: { before: number; after: number; dropped: string[] }) => void;
}): Set<string> | null {
  if (!opts.allowlist) return null;
  if (opts.mode === 'never') return opts.allowlist;
  const cap = toolCapForTierAndRole(opts.tier, opts.role, {
    ...(opts.coordinatorToolDiet !== undefined
      ? { coordinatorToolDiet: opts.coordinatorToolDiet }
      : {}),
    ...(opts.effectiveContextWindow !== undefined
      ? { effectiveContextWindow: opts.effectiveContextWindow }
      : {}),
  });
  if (cap === null) return opts.allowlist;
  const alwaysKeep = (name: string): boolean =>
    SELF_CHECK_TOOL_CAP_ALWAYS_KEEP.has(name) ||
    LOAD_BEARING_TOOL_CAP_ALWAYS_KEEP.has(name) ||
    opts.stepMandatedTools?.has(name) === true ||
    (opts.researchIntent === true && RESEARCH_STEP_TOOLS.includes(name)) ||
    (opts.rolesAsTools === true && isRoleDelegationTool(name));
  const nonExempt = [...opts.allowlist].filter((n) => !alwaysKeep(n)).length;
  if (nonExempt <= cap) return opts.allowlist;
  const trimmed = capToolAllowlist({
    allowlist: opts.allowlist,
    cap,
    role: opts.role,
    ...(opts.deliverableKind ? { deliverableKind: opts.deliverableKind } : {}),
    alwaysKeep,
  });
  const dropped = [...opts.allowlist].filter((name) => !trimmed.has(name));
  opts.onTrim?.({ before: opts.allowlist.size, after: trimmed.size, dropped });
  return trimmed;
}

export function buildToolCapWarning(opts: {
  tier: LocalModelTier | undefined;
  role: string | undefined;
  before: number;
  after: number;
  dropped: readonly string[];
}): string {
  const tier = opts.tier ?? 'unknown';
  const role = opts.role?.trim() || 'chat';
  const visibleDropped = opts.dropped.slice(0, 8);
  const hiddenCount = opts.dropped.length - visibleDropped.length;
  const sample =
    visibleDropped.length > 0
      ? ` Hidden tools include: ${visibleDropped.map((name) => `\`${name}\``).join(', ')}${
          hiddenCount > 0 ? `, and ${hiddenCount} more` : ''
        }.`
      : '';
  return `Tool cap trimmed this ${tier}-tier ${role} session from ${opts.before} to ${opts.after} tools.${sample} If Gezel seems confused or unable to use an expected tool, use a larger model or reduce the installed toolsets.`;
}

function shouldConstrainToProjectOrchestration(opts: {
  role: string | undefined;
  provider: ProviderName;
  latestUserMessage: string | undefined;
}): boolean {
  if (!isLocalProvider(opts.provider)) return false;
  const normalizedRole = roleForMatching(opts.role)?.toLowerCase().trim() ?? '';
  if (resolveRoleId(opts.role) !== 'meester' && !normalizedRole.includes('voorman')) return false;
  const text = opts.latestUserMessage?.toLowerCase() ?? '';
  if (!text.trim()) return false;
  // Procedure/recipe asks have their own Meester prelude and tool surface.
  // Without this precedence, "create a reusable weekly procedure for
  // reviewing project quality" matched create + project here, clamped the
  // roster to kickoff macros, then the craftbook prelude instructed
  // craftbook_read/craftbook_write calls that the clamp had just removed.
  if (
    /\b(?:recipe|craftbook|playbook|runbook|checklist|routine|reusable|repeatable|recurring|weekly|monthly|procedure|workflow)\b/i.test(
      text,
    )
  ) {
    return false;
  }
  const asksForBuild = /\b(?:build|create|make|develop|implement|prototype|ship)\b/i.test(text);
  const namesDeliverable =
    /\b(?:project|game|app|application|website|site|dashboard|tool|prototype|html|browser|powerpoint|presentation|slide\s*deck|slides?|document|report|pdf|docx|pptx|xlsx|spreadsheet)\b/i.test(
      text,
    );
  return asksForBuild && namesDeliverable;
}

function isRemoteRepoIntakeRequest(text: string | undefined): boolean {
  const normalized = text ?? '';
  if (!normalized.trim()) return false;
  const hasRemoteRepo =
    /https?:\/\/(?:github\.com|gitlab\.com|bitbucket\.org)\/[^\s)"'`<>]+/i.test(normalized) ||
    /https?:\/\/[^\s)"'`<>]+\.git(?:\b|[/?#])/i.test(normalized) ||
    /\bfetch_repo\s*\(/i.test(normalized) ||
    /\bfetch_diff\s*\(/i.test(normalized);
  if (!hasRemoteRepo) return false;
  return /\b(?:repo|repository|github|gitlab|bitbucket|clone|fetch_repo|fetch_diff|review|audit|analy[sz]e|analysis|inspect|codebase|source|diff|pull request|pr)\b/i.test(
    normalized,
  );
}

function sessionContainsRemoteRepoIntakeRequest(
  record: ChatSession,
  latestUserMessage: string | undefined,
): boolean {
  const candidates = [
    latestUserMessage,
    record.title,
    ...record.messages
      .filter((message) => message.role === 'user')
      .map((message) => message.content),
  ];
  return candidates.some((text) => isRemoteRepoIntakeRequest(text));
}

function isProjectOrchestrationContinuation(text: string | undefined): boolean {
  const normalized = text?.trim() ?? '';
  if (!normalized) return false;
  return (
    /^\[(?:Message from|Question from|Answer from|Answer to) [^\]]+\]:/i.test(normalized) ||
    /^\[Answer to:/i.test(normalized) ||
    /^\[scenario coordinator copy\]/i.test(normalized) ||
    /\[Deliverable expected as a FILE at `[^`]+`\]/i.test(normalized) ||
    /\b(?:wrote|created|updated|patched|fixed)\s+`?index\.html`?\b/i.test(normalized)
  );
}

function sessionContainsProjectBuildRequest(
  record: ChatSession,
  opts: {
    role: string | undefined;
    provider: ProviderName;
  },
): boolean {
  if (
    shouldConstrainToProjectOrchestration({
      ...opts,
      latestUserMessage: record.title,
    })
  ) {
    return true;
  }
  return record.messages.some((message) => {
    if (message.role !== 'user') return false;
    const text = typeof message.content === 'string' ? message.content : '';
    return shouldConstrainToProjectOrchestration({
      ...opts,
      latestUserMessage: text,
    });
  });
}

export function projectOrchestrationConstraintActive(opts: {
  record: ChatSession;
  role: string | undefined;
  provider: ProviderName;
  latestUserMessage: string | undefined;
}): boolean {
  const normalizedRole = roleForMatching(opts.role)?.toLowerCase().trim() ?? '';
  if (
    resolveRoleId(opts.role) === 'meester' &&
    isLocalProvider(opts.provider) &&
    sessionContainsRemoteRepoIntakeRequest(opts.record, opts.latestUserMessage)
  ) {
    return true;
  }
  if (
    shouldConstrainToProjectOrchestration({
      role: opts.role,
      provider: opts.provider,
      latestUserMessage: opts.latestUserMessage,
    })
  ) {
    return true;
  }
  if (!isProjectOrchestrationContinuation(opts.latestUserMessage)) return false;
  return sessionContainsProjectBuildRequest(opts.record, {
    role: opts.role,
    provider: opts.provider,
  });
}

function constrainAllowlistForProjectOrchestration(
  allowlist: Set<string> | null,
  opts?: { rolesAsTools?: boolean; suppressRoleDelegation?: boolean; keepTaskOversight?: boolean },
): Set<string> {
  const projectTools: readonly string[] = opts?.keepTaskOversight
    ? [...MEESTER_PROJECT_ORCHESTRATION_TOOLS, ...TASK_OVERSIGHT_TOOLS]
    : MEESTER_PROJECT_ORCHESTRATION_TOOLS;
  if (!allowlist) {
    return new Set(projectTools.filter((tool) => !WORK_ROUTING_TOOLS.includes(tool)));
  }
  const constrained = new Set<string>();
  for (const tool of projectTools) {
    if (allowlist.has(tool)) constrained.add(tool);
  }
  // When role tools are active, the meester delegates via delegate_<role>
  // instead of message_gezel/ensure_gezel. Keep them through the constraint
  // unless a remote-repo intake turn needs the fixed repo-fetch surface.
  if (opts?.rolesAsTools && !opts.suppressRoleDelegation) {
    for (const tool of allowlist) {
      if (isRoleDelegationTool(tool)) constrained.add(tool);
    }
  }
  return constrained;
}

function capToolAllowlist(opts: {
  allowlist: Set<string>;
  cap: number;
  role: string | undefined;
  deliverableKind?: import('@bendyline/gezel').DeliverableKind;
  /**
   * Tools to retain unconditionally, exempt from the cap.
   */
  alwaysKeep?: (name: string) => boolean;
}): Set<string> {
  const alwaysKeep = opts.alwaysKeep ?? (() => false);
  const result = new Set<string>();
  for (const name of opts.allowlist) {
    if (alwaysKeep(name)) result.add(name);
  }
  const priority = toolCapPriorityForRole(opts.role, opts.deliverableKind);
  let nonExempt = 0;
  const tryAdd = (name: string): boolean => {
    if (alwaysKeep(name) || result.has(name)) return true;
    if (nonExempt >= opts.cap) return false;
    result.add(name);
    nonExempt++;
    return true;
  };
  for (const name of priority) {
    if (!opts.allowlist.has(name)) continue;
    if (nonExempt >= opts.cap) break;
    tryAdd(name);
  }
  const ranked = new Set(priority);
  const fill = [
    ...GENERIC_TOOL_CAP_FALLBACK.filter((name) => !ranked.has(name)),
    ...[...opts.allowlist]
      .filter((name) => !ranked.has(name) && !GENERIC_TOOL_CAP_FALLBACK.includes(name))
      .sort(),
  ];
  for (const name of fill) {
    if (!opts.allowlist.has(name)) continue;
    if (nonExempt >= opts.cap) break;
    tryAdd(name);
  }
  return result;
}

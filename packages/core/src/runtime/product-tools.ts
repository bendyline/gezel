import { z } from 'zod';
import { isEngagementAllowed } from '../engagement.js';
import { isSafeEntityId } from '../entity-id.js';
import { formatJsonSchemaViolations, validateJsonSchema } from '../json-schema/validate.js';
import {
  normalizeArtifactPath,
  normalizeRelativeToolPath,
  workspaceDrawerPrefix,
} from '../path-rules.js';
import { LEAN_PROFILE_BUILTIN_TOOLS, leanSession } from '../project-types/composition.js';
import { scriptToolArgs } from '../project-types/script-tool-args.js';
import { promptMandatedTools } from '../prompt/prompt-tool-contract.js';
import {
  type AskQuestionRequest,
  AskQuestionRequestSchema,
  UpdateProjectRequestSchema,
} from '../schemas/api.js';
import type { ProjectTypeTool } from '../schemas/catalog.js';
import type { ScriptScope } from '../schemas/script.js';
import type { ChatSession } from '../schemas/session.js';
import { type CreateTaskRequest, CreateTaskRequestSchema, parseTaskRef } from '../schemas/task.js';
import { inferScriptScope } from '../scripts/errors.js';
import { resolveSecurityPolicy } from '../security/policy.js';
import { taskSurfaceSteps } from '../task-strategy.js';
import { roleHasTeamScope, roleToolNames } from '../tools/access.js';
import { describeToolArgumentError } from '../tools/argument-errors.js';
import {
  ASSIGNEE_ARG_DESCRIPTION,
  type AssigneeArg,
  assigneeArg,
  findGezelInRoster,
  gezelNotFoundMessage,
  normalizeAssigneeArg,
} from '../tools/assignee-arg.js';
import { type CalculationEngine, calculationFileReader, runSqlCall } from '../tools/calculation.js';
import { TOOL_DESCRIPTIONS } from '../tools/descriptions.js';
import {
  AddGezelToProjectInputSchema,
  AdvanceTaskStepInputSchema,
  AppendToFileInputSchema,
  AskUserQuestionInputSchema,
  CalculateInputSchema,
  CopyArtifactToWorkspaceInputSchema,
  CreateTaskInputSchema,
  EmptyInputSchema,
  EnsureGezelInputSchema,
  GetScriptRunInputSchema,
  GetTaskInputSchema,
  ListArtifactsInputSchema,
  ListDirectoryInputSchema,
  ListDocumentsInputSchema,
  ListProjectGezelsInputSchema,
  ListScriptsInputSchema,
  ListTasksInputSchema,
  MessageGezelInputSchema,
  ReadDocumentInputSchema,
  ReadFileInputSchema,
  ReadTaskNotesInputSchema,
  ReplaceInArtifactInputSchema,
  ReplaceInFileInputSchema,
  ReplaceLinesInputSchema,
  RunInstalledScriptInputSchema,
  RunSqlInputSchema,
  SaveMemoryInputSchema,
  SearchInputSchema,
  SearchMemoryInputSchema,
  StartProjectInputSchema,
  UpdateProjectInputSchema,
  WriteDocumentInputSchema,
  WriteFileInputSchema,
  WriteTaskNoteInputSchema,
  taskNoteBody,
} from '../tools/inputs.js';
import { findProjectByReference, projectNotFoundMessage } from '../tools/project-ref.js';
import {
  cappedWorkspaceReadRange,
  computedText,
  countLineChanges,
  crewMemberNamedIn,
  nearbyPathMatches,
  sliceWorkspaceText,
  workspaceReadRangeError,
} from '../tools/results.js';
import { stepToolKit, unionStepKit } from '../tools/step-kit.js';
import { applyStepToolPolicy } from '../tools/step-policy.js';
import { WorkspaceEditError } from '../workspace-edit-error.js';
import { computeReplaceInFile, computeReplaceLines } from '../workspace-edits.js';
import { type PortableDocumentTools, documentTools, isDocumentTool } from './document-tools.js';
import {
  type MemoryKind,
  type MemoryScope,
  USER_MEMORY_ID,
  isMemoryScope,
} from './memory-markdown.js';
import type { PortableStore } from './store.js';
import { assertPortableTaskSessionActive } from './task-authority.js';
import { taskActiveAssignee } from './tasks.js';

const definitions = {
  ask_user_question: {
    description: TOOL_DESCRIPTIONS.ask_user_question,
    input: AskUserQuestionInputSchema,
  },
  list_gilde: { description: TOOL_DESCRIPTIONS.list_gilde, input: EmptyInputSchema },
  create_task: {
    description: TOOL_DESCRIPTIONS.create_task,
    // The desktop's argument, so a model names an owner the same way on both.
    input: CreateTaskInputSchema.extend({
      assignee: assigneeArg()
        .optional()
        .describe(
          `${ASSIGNEE_ARG_DESCRIPTION} Naming someone here just pins an owner the per-step roles override anyway.`,
        ),
      dispatch: z
        .boolean()
        .optional()
        .describe(
          'Hand the entry step to its assignee immediately as a task-scoped handoff (single-channel kickoff). Invalid on drafts and cron/fanout hosts.',
        ),
    }),
  },
  advance_task_step: {
    description: TOOL_DESCRIPTIONS.advance_task_step,
    input: AdvanceTaskStepInputSchema,
  },
  list_gezels: { description: TOOL_DESCRIPTIONS.list_gezels, input: EmptyInputSchema },
  ensure_gezel: { description: TOOL_DESCRIPTIONS.ensure_gezel, input: EnsureGezelInputSchema },
  list_projects: { description: TOOL_DESCRIPTIONS.list_projects, input: EmptyInputSchema },
  update_project: {
    description: TOOL_DESCRIPTIONS.update_project,
    input: UpdateProjectInputSchema,
  },
  start_project: { description: TOOL_DESCRIPTIONS.start_project, input: StartProjectInputSchema },
  list_project_gezels: {
    description: TOOL_DESCRIPTIONS.list_project_gezels,
    input: ListProjectGezelsInputSchema,
  },
  add_gezel_to_project: {
    description: TOOL_DESCRIPTIONS.add_gezel_to_project,
    input: AddGezelToProjectInputSchema,
  },
  message_gezel: { description: TOOL_DESCRIPTIONS.message_gezel, input: MessageGezelInputSchema },
  list_dir: { description: TOOL_DESCRIPTIONS.list_dir, input: ListDirectoryInputSchema },
  read_file: { description: TOOL_DESCRIPTIONS.read_file, input: ReadFileInputSchema },
  write_file: { description: TOOL_DESCRIPTIONS.write_file, input: WriteFileInputSchema },
  append_to_file: { description: TOOL_DESCRIPTIONS.append_to_file, input: AppendToFileInputSchema },
  replace_in_file: {
    description: TOOL_DESCRIPTIONS.replace_in_file,
    input: ReplaceInFileInputSchema,
  },
  replace_lines: { description: TOOL_DESCRIPTIONS.replace_lines, input: ReplaceLinesInputSchema },
  copy_artifact_to_workspace: {
    description: TOOL_DESCRIPTIONS.copy_artifact_to_workspace,
    input: CopyArtifactToWorkspaceInputSchema,
  },
  list_artifacts: {
    description: TOOL_DESCRIPTIONS.list_artifacts,
    input: ListArtifactsInputSchema,
  },
  read_artifact: { description: TOOL_DESCRIPTIONS.read_artifact, input: ReadDocumentInputSchema },
  write_artifact: {
    description: TOOL_DESCRIPTIONS.write_artifact,
    input: WriteDocumentInputSchema,
  },
  replace_in_artifact: {
    description: TOOL_DESCRIPTIONS.replace_in_artifact,
    input: ReplaceInArtifactInputSchema,
  },
  calculate: { description: TOOL_DESCRIPTIONS.calculate, input: CalculateInputSchema },
  run_sql: { description: TOOL_DESCRIPTIONS.run_sql, input: RunSqlInputSchema },
  list_documents: {
    description: TOOL_DESCRIPTIONS.list_documents,
    input: ListDocumentsInputSchema,
  },
  read_document: { description: TOOL_DESCRIPTIONS.read_document, input: ReadDocumentInputSchema },
  write_document: {
    description: TOOL_DESCRIPTIONS.write_document,
    input: WriteDocumentInputSchema,
  },
  search: { description: TOOL_DESCRIPTIONS.search, input: SearchInputSchema },
  search_memory: { description: TOOL_DESCRIPTIONS.search_memory, input: SearchMemoryInputSchema },
  save_memory: { description: TOOL_DESCRIPTIONS.save_memory, input: SaveMemoryInputSchema },
  read_task_notes: {
    description: TOOL_DESCRIPTIONS.read_task_notes,
    input: ReadTaskNotesInputSchema,
  },
  write_task_note: {
    description: TOOL_DESCRIPTIONS.write_task_note,
    input: WriteTaskNoteInputSchema,
  },
  list_tasks: { description: TOOL_DESCRIPTIONS.list_tasks, input: ListTasksInputSchema },
  get_task: { description: TOOL_DESCRIPTIONS.get_task, input: GetTaskInputSchema },
  list_scripts: { description: TOOL_DESCRIPTIONS.list_scripts, input: ListScriptsInputSchema },
  run_installed_script: {
    description: TOOL_DESCRIPTIONS.run_installed_script,
    input: RunInstalledScriptInputSchema,
  },
  get_script_run: { description: TOOL_DESCRIPTIONS.get_script_run, input: GetScriptRunInputSchema },
} as const;
export type PortableToolName = keyof typeof definitions;
export function portableToolNames(documents = false): ReadonlySet<string> {
  return new Set([...Object.keys(definitions), ...(documents ? Object.keys(documentTools) : [])]);
}
/** The input schema a tool is registered with here, for cross-host contract tests. */
export function portableToolInputSchema(name: string): z.ZodTypeAny | undefined {
  if (isDocumentTool(name)) return documentTools[name].input;
  return Object.hasOwn(definitions, name) ? definitions[name as PortableToolName].input : undefined;
}

/** The host's engines for `calculate` and `run_sql`, and what one call may load. */
export interface PortableCompute extends CalculationEngine {
  maxFileChars: number;
}

export interface PortableToolActions {
  documents?: PortableDocumentTools | undefined;
  compute?: PortableCompute | undefined;
  /** Stops work a tool started when the person stops the turn. */
  signal?: AbortSignal;
  askQuestion?(
    input: Omit<AskQuestionRequest, 'projectId' | 'gezelId' | 'sessionId'>,
  ): Promise<{ questionId: string; deduped?: boolean }>;
  recruit(role: string): Promise<{ id: string; name: string; role?: string }>;
  templates(): unknown;
  /** `dispatch` hands the entry step to its assignee once this turn settles. */
  createTask(
    input: CreateTaskRequest,
    projectId: string,
    options?: { dispatch?: boolean },
  ): Promise<unknown>;
  completeTask(ref: string, next?: string): Promise<unknown>;
  scripts?: {
    list(projectId: string): unknown;
    run(
      name: string,
      inputs: Record<string, unknown>,
      session: ChatSession,
      scope: ScriptScope,
    ): Promise<unknown>;
  };
  /**
   * Refuse a handoff before anything is written. The limit used to be checked
   * inside the handoff itself, after the project or roster change had already
   * committed, so a model that retried on the refusal created the work twice.
   */
  assertHandoffAllowed(gezelId?: string): void;
  /** The session project's type tools, run as project scripts (see `portableProjectScriptTools`). */
  projectTools?: readonly ProjectTypeTool[];
  /**
   * Whether the person started this turn: typed it or answered a question.
   * Notes about the person are saved only then. When the host does not say,
   * the turn's own message decides ({@link personDirectedSession}).
   */
  userDirectedTurn?: boolean;
  message(gezelId: string, projectId: string, message: string): Promise<unknown>;
  startProject(input: {
    name: string;
    about?: string;
    missionObjectives?: string;
    taskDescription?: string;
    taskTitle?: string;
    kickoffMessage?: string;
  }): Promise<unknown>;
}

/** Role grants are shared with desktop. Host capabilities only narrow them. */
export async function portableToolSurface(
  store: PortableStore,
  session: Pick<ChatSession, 'gezelId' | 'projectId' | 'taskRef' | 'stepId'>,
  scripts = false,
  /** The project type's model tools; they run as scripts, so they need the executor. */
  projectTools: readonly ProjectTypeTool[] = [],
  documents = false,
  compute = false,
) {
  const { gezel, project } = await store.getProjectContext(session.projectId, session.gezelId);
  const task = session.taskRef ? await store.getTask(session.taskRef) : null;
  const step = task?.craftbook.steps.find((item) => item.id === session.stepId);
  // A task session never sheds its persisted step ceiling when the task moves on.
  // Missing/deleted context fails closed instead of restoring the whole role.
  if (session.taskRef && (!task || task.projectId !== session.projectId || !step)) return [];
  const roleGrants = roleToolNames(gezel.role, project.mode);
  if (task && step) {
    // A step works from its deliverable's kit, as on the desktop; generalist
    // continuity carries the union of every step's. Role grants and the
    // step's own policy remain ceilings, and whatever the procedure itself
    // tells the model to call stays callable.
    const kit =
      task.executionMode === 'generalist'
        ? unionStepKit(step, taskSurfaceSteps(task.craftbook))
        : stepToolKit(step);
    if (kit) {
      const keep = new Set([
        ...kit.tools,
        ...(step.toolPolicy?.allowTools ?? []),
        ...promptMandatedTools(step.prompt ?? ''),
        'advance_task_step',
        'ask_user_question',
        'get_task',
        'list_tasks',
        'read_task_notes',
        'write_task_note',
        'list_scripts',
        'run_installed_script',
        'get_script_run',
        'search',
        'read_document',
        'search_memory',
        'save_memory',
      ]);
      for (const name of roleGrants) if (!keep.has(name)) roleGrants.delete(name);
    }
  }
  const grants = applyStepToolPolicy(roleGrants, step)!;
  if (!compute) {
    grants.delete('calculate');
    grants.delete('run_sql');
  } else if (!resolveSecurityPolicy(await store.readConfig()).allowScriptExecution) {
    // Code a model wrote needs the same permission here as on the desktop.
    grants.delete('calculate');
  }
  // A lean type (a game, the chat room) keeps only its own tools and a way
  // to ask the person, as on the desktop.
  const lean = leanSession(project, session) ? new Set(LEAN_PROFILE_BUILTIN_TOOLS) : null;

  const builtins = (
    Object.entries(definitions) as Array<[PortableToolName, (typeof definitions)[PortableToolName]]>
  )
    .filter(
      ([name]) =>
        grants.has(name) &&
        (!lean || lean.has(name)) &&
        (scripts || !['list_scripts', 'run_installed_script', 'get_script_run'].includes(name)),
    )
    .map(([name, spec]) => ({
      name,
      description: spec.description,
      parameters: z.toJSONSchema(spec.input, { target: 'openapi-3.0' }) as unknown,
    }));
  const policy = step?.toolPolicy;
  const documentSpecs =
    documents && !lean
      ? Object.entries(documentTools)
          .filter(
            ([name]) =>
              (name === 'read_doc_as_markdown' ||
                !policy?.disallowToolsets?.includes('docblocks')) &&
              (!policy?.allowTools || policy.allowTools.includes(name)) &&
              !policy?.disallowTools?.includes(name) &&
              (name !== 'read_doc_as_markdown' || grants.has(name)) &&
              (name !== 'save_artifact' ||
                (project.status !== 'readonly' && grants.has('write_artifact'))),
          )
          .map(([name, spec]) => ({
            name,
            description: spec.description,
            parameters: z.toJSONSchema(spec.input, { target: 'openapi-3.0' }) as unknown,
          }))
      : [];
  const named = portableToolNames(documents);
  return [
    ...builtins,
    ...documentSpecs,
    ...(scripts ? projectTools : [])
      .filter((tool) => !named.has(tool.name))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: (tool.inputs ?? { type: 'object', properties: {} }) as unknown,
        core: true,
      })),
  ];
}

/** Tools whose `path` is relative to the artifacts drawer. */
const ARTIFACT_PATH_TOOLS: ReadonlySet<string> = new Set([
  'list_artifacts',
  'read_artifact',
  'write_artifact',
  'replace_in_artifact',
]);

/**
 * A call whose arguments the tool's schema rejected. `issues` are the schema's
 * own findings, which the desktop-loop host turns into the MCP server's
 * validation error so both hosts explain the mistake in the same words.
 */
export class PortableToolArgumentError extends Error {
  constructor(
    readonly toolName: string,
    readonly issues: readonly unknown[],
    message: string,
  ) {
    super(message);
    this.name = 'PortableToolArgumentError';
  }
}

/**
 * The refusal a model reads for a note about the person outside the person's
 * own turn — the same words the desktop's scope guard answers with. It names
 * the move that works, because a refusal that only says no is retried.
 */
export const PERSON_MEMORY_NEEDS_USER_TURN_HINT =
  'notes about the person can be saved only while they are talking with you. Save this to your own memory instead (scope "gezel"), and do not retry with scope "user".';

/**
 * Whether a session's current turn reads as the person's own conversation,
 * for a host that does not report the turn's origin. Never a task step, a
 * consultation, a visitor, or a conversation mirrored from another app; and
 * its latest message is neither another gezel's, the runtime's, nor hidden.
 * Every gezel reads person memory in every project, so what one read at work
 * must not land there.
 */
export function personDirectedSession(
  session: Pick<
    ChatSession,
    'messages' | 'taskRef' | 'consultationMode' | 'visitorAccess' | 'source'
  >,
): boolean {
  if (session.taskRef || session.consultationMode || session.visitorAccess || session.source)
    return false;
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const message = session.messages[i]!;
    if (message.role !== 'user') continue;
    return !message.from && !message.hidden && message.origin !== 'system';
  }
  return false;
}

/** Called only after durable call admission. All mutable grants are checked again. */
export async function executePortableTool(
  store: PortableStore,
  session: ChatSession,
  name: string,
  raw: Record<string, unknown>,
  actions: PortableToolActions,
): Promise<unknown> {
  if (!isEngagementAllowed(await store.readConfig())) throw new Error('AI engagement is off');
  const context = await store.getProjectContext(session.projectId, session.gezelId);
  if (context.project.status === 'inactive') throw new Error('This project is inactive');
  await assertPortableTaskSessionActive(store, session);
  const grants = new Set(
    (
      await portableToolSurface(
        store,
        session,
        !!actions.scripts,
        actions.projectTools,
        !!actions.documents,
        !!actions.compute,
      )
    ).map((tool) => tool.name),
  );
  if (!grants.has(name)) throw new Error(`Tool ${name} is unavailable to this gezel`);
  if (isDocumentTool(name) && actions.documents) {
    const args = documentTools[name].input.parse(raw);
    return actions.documents.run(name, args, session, grants);
  }
  const projectTool = Object.hasOwn(definitions, name)
    ? undefined
    : actions.projectTools?.find((tool) => tool.name === name);
  if (projectTool) {
    // The desktop's dispatch: the declared script, the model's arguments
    // checked against the tool's schema, the manifest's `bind` merged last.
    const args = scriptToolArgs(raw, projectTool.inputs);
    if (projectTool.inputs) {
      const violations = validateJsonSchema(args, projectTool.inputs);
      if (violations.length)
        throw new Error(
          `${name}: arguments do not match the tool's schema: ${formatJsonSchemaViolations(violations)}`,
        );
    }
    return actions.scripts!.run(
      projectTool.script,
      { ...args, ...(projectTool.bind ?? {}) },
      session,
      'project',
    );
  }
  const schema = definitions[name as PortableToolName].input;
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    throw new PortableToolArgumentError(
      name,
      parsed.error.issues,
      describeToolArgumentError(name, parsed.error, schema),
    );
  const args = parsed.data as Record<string, unknown>;
  if (typeof args.path === 'string')
    args.path = normalizeRelativeToolPath(
      ARTIFACT_PATH_TOOLS.has(name) ? normalizeArtifactPath(args.path) : args.path,
    );
  const team = roleHasTeamScope(context.gezel.role, context.project.mode);
  // As on the desktop: a project-confined gezel's project argument always
  // means its own project, and a team gezel's names one by id or name.
  let target = session.projectId;
  if (team && typeof args.project === 'string' && args.project !== session.projectId) {
    const projects = await store.listProjects();
    const match = findProjectByReference(projects, args.project);
    if (!match) throw new Error(projectNotFoundMessage(args.project, projects));
    target = match.id;
  }
  // As on the desktop: models reach for the project's display name in a task
  // ref (`Eval crew-project-handoff/1`), which no id check can accept.
  if (typeof args.ref === 'string') {
    const parsed = parseTaskRef(args.ref);
    if (parsed && !isSafeEntityId(parsed.projectId)) {
      const project = findProjectByReference(await store.listProjects(), parsed.projectId);
      if (project) args.ref = `${project.id}/${parsed.num}`;
    }
  }
  if (
    typeof args.path === 'string' &&
    !ARTIFACT_PATH_TOOLS.has(name) &&
    !name.endsWith('document') &&
    name !== 'list_documents'
  ) {
    const prefixed = workspaceDrawerPrefix(args.path);
    if (prefixed && !(await store.statFile('workspace', target, prefixed.folder)))
      args.path = prefixed.rest;
  }
  const readOnly = context.project.status === 'readonly';
  if (
    readOnly &&
    name !== 'run_sql' &&
    /^(write_|append_|replace_|save_|ensure_|update_|start_|add_|message_|run_|create_|advance_)/.test(
      name,
    )
  )
    throw new Error('This project is read-only');
  if (['update_project', 'add_gezel_to_project', 'message_gezel'].includes(name)) {
    const targetId = name === 'update_project' ? String(args.id) : target;
    const destination = await store.getProject(targetId);
    if (!destination) throw new Error('Project not found');
    if (destination.status === 'readonly' || destination.status === 'inactive')
      throw new Error('The destination project does not accept changes');
  }
  if (name === 'ask_user_question') {
    if (args.permissionRequest) {
      throw new Error(
        'Permission changes require the desktop app; a plain answer does not grant access.',
      );
    }
    if (!actions.askQuestion) throw new Error('Questions are unavailable on this host');
    const { question, prompt, description, ...rest } = args;
    const text = [question, prompt, description].find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0,
    );
    // As on the desktop: a nudge to retry with the question, not a failure.
    if (!text) return { emptyQuestion: true };
    const asked = await actions.askQuestion({ ...rest, prompt: text });
    const colleague = grants.has('message_gezel')
      ? crewMemberNamedIn(text, context.crew, session.gezelId)
      : undefined;
    return colleague ? { ...asked, colleague } : asked;
  }
  assertPortableTextBudget(args);
  if (
    name === 'append_to_file' ||
    name === 'replace_in_file' ||
    name === 'replace_in_artifact' ||
    name === 'replace_lines'
  ) {
    const file = String(args.path);
    let prior = '';
    let next = '';
    const inArtifacts = name === 'replace_in_artifact';
    const area = inArtifacts ? 'artifacts' : 'workspace';
    const edited = await store.editFile(area, session.projectId, file, (before) => {
      if (before === null && !(name === 'append_to_file' && args.create === true))
        throw new WorkspaceEditError(
          `Cannot edit ${file}: file does not exist. Use ${inArtifacts ? 'write_artifact' : 'write_file'} to create it first.`,
          'file-not-found',
        );
      prior = before ?? '';
      next =
        name === 'append_to_file'
          ? prior + String(args.content)
          : name === 'replace_in_file' || name === 'replace_in_artifact'
            ? computeReplaceInFile(prior, {
                tool: name,
                path: file,
                find: String(args.find),
                replace: String(args.replace),
                occurrence: args.occurrence as number | 'all' | undefined,
              })
            : computeReplaceLines(prior, {
                path: file,
                startLine: Number(args.startLine),
                endLine: Number(args.endLine),
                content: String(args.content),
              });
      return next;
    });
    // What the desktop's edit result reports: the line counts of the change
    // and, for a line edit, the file as it now reads.
    return { ...edited, ...countLineChanges(prior, next), totalChars: next.length, content: next };
  }
  if ((name === 'calculate' || name === 'run_sql') && actions.compute) {
    const { compute, signal } = actions;
    const task = session.taskRef ? await store.getTask(session.taskRef) : null;
    const taskFolder = task ? (task.artifactDir ?? `tasks/${task.num}`) : null;
    const stored = async (area: 'workspace' | 'artifacts', path: string) => {
      const text = await store.readFile(area, session.projectId, path);
      if (text === null) throw new Error('File not found');
      return text;
    };
    const options = {
      readFile: calculationFileReader({
        async readWorkspace(raw) {
          const path = normalizeRelativeToolPath(raw);
          const prefixed = workspaceDrawerPrefix(path);
          const inFolder =
            prefixed && (await store.statFile('workspace', session.projectId, prefixed.folder));
          return stored('workspace', prefixed && !inFolder ? prefixed.rest : path);
        },
        readArtifact: async (raw) =>
          stored('artifacts', normalizeRelativeToolPath(normalizeArtifactPath(raw))),
        isTaskArtifactPath: (path) =>
          taskFolder !== null && normalizeArtifactPath(path).startsWith(`${taskFolder}/`),
        toolIsAuthorized: (tool) => grants.has(tool),
      }),
      ...(signal ? { signal } : {}),
    };
    const result =
      name === 'calculate'
        ? await compute.calculate(String(args.code), options)
        : await runSqlCall(compute, args as Parameters<typeof runSqlCall>[1], {
            ...options,
            maxFileChars: compute.maxFileChars,
          });
    if (!result.ok) throw new Error(computedText(name, result));
    return result;
  }
  if (name === 'list_gezels') return { items: await store.listGezels() };
  if (name === 'list_projects') return { items: await store.listProjects() };
  if (name === 'list_project_gezels')
    return { items: await store.getProjectGezels(target), projectId: target };
  if (name === 'add_gezel_to_project') {
    // An id or a display name, as the desktop resolves it.
    const roster = await store.listGezels();
    const member = findGezelInRoster(roster, String(args.gezel));
    if (!member) throw new Error(gezelNotFoundMessage(String(args.gezel), roster));
    const before = await store.getProject(target);
    const added = !before?.gezelIds?.includes(member.id);
    await store.addGezelToProject(target, member.id);
    return { projectId: target, gezelId: member.id, added };
  }
  if (name === 'ensure_gezel') {
    const role = String(args.jobTitle).trim();
    const member = await actions.recruit(role);
    return { gezelId: member.id, name: member.name, role: member.role };
  }
  if (name === 'list_gilde') return actions.templates();
  if (name === 'create_task') {
    // No craftbook catalogue on this host: a task needs its steps spelled out.
    if (!Array.isArray(args.steps) || args.steps.length === 0)
      throw new Error(
        'create_task needs `steps`: a list with a `name` and a `prompt` for each step. This device has no craftbook catalog to fill them in.',
      );
    if (args.steps.length > PORTABLE_MAX_TASK_STEPS)
      throw new Error(`This host runs tasks of at most ${PORTABLE_MAX_TASK_STEPS} steps`);
    const destination = await store.getProject(target);
    if (!destination) throw new Error('Project not found');
    if (destination.status === 'readonly' || destination.status === 'inactive')
      throw new Error('The destination project does not accept changes');
    const { project: _project, assignee: rawAssignee, dispatch, ...request } = args;
    const named = normalizeAssigneeArg(rawAssignee as AssigneeArg | undefined);
    let assignee: CreateTaskRequest['assignee'];
    if (named?.kind === 'user') assignee = named;
    else if (named) {
      const roster = await store.listGezels();
      const member = findGezelInRoster(roster, named.ref);
      if (!member) throw new Error(gezelNotFoundMessage(named.ref, roster));
      assignee = { kind: 'gezel', gezelId: member.id };
    }
    return actions.createTask(
      CreateTaskRequestSchema.parse({ ...request, ...(assignee ? { assignee } : {}) }),
      destination.id,
      { dispatch: dispatch === true },
    );
  }
  if (name === 'advance_task_step') {
    const task = await store.getTask(String(args.ref));
    if (!task || task.projectId !== session.projectId)
      throw new Error('Task is outside this project');
    if (session.taskRef && (session.taskRef !== task.ref || session.stepId !== task.activeStepId))
      throw new Error('Only the current task step can be advanced from this conversation');
    if (args.stepId && args.stepId !== task.activeStepId)
      throw new Error('Only the active task step can be advanced');
    const assignee = taskActiveAssignee(task);
    if (assignee.kind === 'user') throw new Error('This step awaits the user');
    if (assignee.gezelId !== session.gezelId && context.project.voormanGezelId !== session.gezelId)
      throw new Error('Only the active step assignee or project lead can advance this task');
    const completed = await actions.completeTask(task.ref, args.next as string | undefined);
    return completed && typeof completed === 'object'
      ? { ...(completed as object), completedStepId: task.activeStepId }
      : completed;
  }

  if (name === 'update_project') {
    const { id, ...patch } = args;
    if (!team && id !== session.projectId) throw new Error('Project is out of scope');
    return store.updateProject(String(id), UpdateProjectRequestSchema.parse(patch));
  }
  if (name === 'start_project') {
    // The lead is recruited inside startProject, so this checks the depth and
    // count limits only; the handoff re-checks once the identity exists.
    actions.assertHandoffAllowed();
    return actions.startProject(args as Parameters<PortableToolActions['startProject']>[0]);
  }
  if (name === 'message_gezel') {
    const gezels = await store.listGezels();
    const wanted = typeof args.gezel === 'string' ? args.gezel : args.gezelId;
    if (typeof wanted !== 'string' || !wanted.trim()) throw new Error('Name the gezel to message');
    const member =
      gezels.find((g) => g.id === wanted) ??
      gezels.find((g) => g.name.toLowerCase() === wanted.toLowerCase());
    if (!member || member.id === session.gezelId) throw new Error('Choose another available gezel');
    // Check before the roster write, not after: a refusal must leave nothing behind.
    actions.assertHandoffAllowed(member.id);
    await store.addGezelToProject(target, member.id);
    const sent = await actions.message(member.id, target, String(args.message));
    return sent && typeof sent === 'object'
      ? { ...(sent as object), toGezelName: member.name }
      : sent;
  }
  if (name === 'copy_artifact_to_workspace') {
    if (!grants.has('read_artifact')) throw new Error('This step cannot read project artifacts.');
    const source = normalizeRelativeToolPath(normalizeArtifactPath(String(args.source)));
    const dest = normalizeRelativeToolPath(String(args.dest));
    const bytes = await store.readFileBytes('artifacts', session.projectId, source);
    if (!bytes) throw new Error('The source artifact could not be found.');
    await store.writeFileBytes('workspace', session.projectId, dest, bytes, { createOnly: true });
    return { source, dest, bytes: bytes.length };
  }
  if (name === 'read_task_notes' || name === 'write_task_note') {
    const task = await store.getTask(String(args.ref));
    if (!task || task.projectId !== session.projectId)
      throw new Error('Task is outside this project');
    if (name === 'read_task_notes') {
      const stepId = typeof args.stepId === 'string' ? args.stepId.trim() : undefined;
      const notes = (await store.listTaskNotes(task.ref))
        .filter((note) => !stepId || note.stepId === stepId)
        .reverse();
      return { operation: 'read_notes', ref: task.ref, count: notes.length, details: { notes } };
    }
    if (session.taskRef && session.taskRef !== task.ref)
      throw new Error('Write notes to the current task');
    const body = taskNoteBody(args);
    if (!body) throw new Error('Provide the note body as text, note, or content');
    const stepId = (args.stepId as string | undefined) ?? session.stepId;
    if (session.stepId && stepId !== session.stepId)
      throw new Error('Write notes to the current step');
    const note = await store.appendTaskNote(task.ref, body, stepId, session.gezelId);
    return { operation: 'write_note', ref: task.ref, ...(stepId ? { stepId } : {}), note };
  }
  if (name === 'list_tasks') {
    const tasks = (await store.listTasks({ projectId: target })).filter(
      (task) =>
        (!args.status || task.status === args.status) &&
        (!args.assignee ||
          (task.assignee.kind === 'gezel' && task.assignee.gezelId === args.assignee)),
    );
    return { tasks };
  }
  if (name === 'get_task') {
    const task = await store.getTask(String(args.ref));
    if (!task || (task.projectId !== session.projectId && !team))
      throw new Error('Task is not available in this project');
    return task;
  }
  if (name === 'list_scripts') return actions.scripts!.list(target);
  if (name === 'get_script_run') {
    const run = await store.getScriptRun(target, String(args.runId));
    if (!run) throw new Error('Script run not found in this project');
    return run;
  }
  if (name === 'run_installed_script') {
    const destination = await store.getProject(target);
    if (!destination || destination.status === 'readonly' || destination.status === 'inactive')
      throw new Error('The destination project does not accept changes');
    const explicit = args.scope as ScriptScope | undefined;
    const scope = explicit
      ? explicit
      : inferScriptScope(
          String(args.name),
          undefined,
          ((await actions.scripts!.list(target)) as { items?: { name: string; scope: string }[] })
            .items ?? [],
        );
    return actions.scripts!.run(
      String(args.name),
      (args.input ?? {}) as Record<string, unknown>,
      { ...session, projectId: target },
      scope,
    );
  }
  if (name === 'search')
    return store.searchProject(session.projectId, {
      query: String(args.query),
      // The contract allows up to 100; this host can afford 20.
      maxResults: Math.min(20, (args.maxResults as number | undefined) ?? 20),
    });
  if (name === 'save_memory' || name === 'search_memory') {
    const scope = isMemoryScope(args.scope as string) ? (args.scope as MemoryScope) : 'gezel';
    const id =
      scope === 'project' ? session.projectId : scope === 'user' ? USER_MEMORY_ID : session.gezelId;
    if (
      name === 'save_memory' &&
      scope === 'user' &&
      !(actions.userDirectedTurn ?? personDirectedSession(session))
    )
      throw new Error(PERSON_MEMORY_NEEDS_USER_TURN_HINT);
    if (name === 'save_memory')
      return store.saveMemory({
        scope,
        id,
        text: String(args.text),
        ...(typeof args.kind === 'string' ? { kind: args.kind as MemoryKind } : {}),
        source: { project: session.projectId, gezel: session.gezelId },
      });
    return store.searchMemories({
      gezelId: session.gezelId,
      projectId: session.projectId,
      query: String(args.query),
      ...(typeof args.topK === 'number' ? { topK: Math.min(50, args.topK) } : {}),
    });
  }
  const area =
    name.endsWith('document') || name === 'list_documents'
      ? 'documents'
      : name.endsWith('artifact') || name === 'list_artifacts'
        ? 'artifacts'
        : 'workspace';
  const projectId = area === 'documents' ? undefined : session.projectId;
  if (name === 'list_dir' && args.path && args.path !== '.') {
    const path = String(args.path);
    const stat = await store.statFile(area, projectId, path);
    if (!stat || !stat.isDirectory) {
      const slash = path.lastIndexOf('/');
      const parent = slash >= 0 ? path.slice(0, slash) : '';
      const siblings = stat
        ? []
        : await store
            .listFiles(area, projectId, parent, false)
            .then((listing) => listing.entries)
            .catch(() => []);
      return {
        entries: [],
        truncated: false,
        notFolder: stat ? 'file' : 'missing',
        nearby: nearbyPathMatches(path, siblings),
      };
    }
  }
  if (name.startsWith('list_'))
    return store.listFiles(
      area,
      projectId,
      args.path === '.' ? '' : String(args.path ?? ''),
      // The artifacts drawer walks its subtree by default; the others list one level.
      typeof args.recursive === 'boolean' ? args.recursive : name === 'list_artifacts',
    );
  if (name === 'read_file') {
    const path = String(args.path);
    const content = await store.readFile(area, projectId, path);
    if (content === null) throw new Error(`read_file "${path}": File not found`);
    const ranged = args.startLine !== undefined || args.endLine !== undefined;
    // The desktop's contract: an unranged read is the whole file, a range is
    // at most 400 lines with a header saying where it sits.
    if (!ranged) return { path, content, ranged };
    if (args.raw === true)
      throw new Error(
        '`raw: true` cannot be combined with a line range; omit `raw` for a numbered range',
      );
    const range = cappedWorkspaceReadRange({
      ...(typeof args.startLine === 'number' ? { startLine: args.startLine } : {}),
      ...(typeof args.endLine === 'number' ? { endLine: args.endLine } : {}),
    });
    const invalid = workspaceReadRangeError(range);
    if (invalid) throw new Error(`read_file "${path}": ${invalid}`);
    const result = sliceWorkspaceText(path, content, range);
    if (result.status === 'error')
      throw new Error(`read_file "${path}": [${result.code}] ${result.error}`);
    return { ...result, ranged };
  }
  if (name.startsWith('read_')) {
    const content = await store.readFile(area, projectId, String(args.path));
    if (content === null) throw new Error('File not found');
    const lines = content.split('\n');
    // The same range contract as the desktop: 1-based, inclusive, whole file by default.
    const startLine = typeof args.startLine === 'number' ? args.startLine : 1;
    const endLine = typeof args.endLine === 'number' ? args.endLine : lines.length;
    return {
      path: args.path,
      content: lines.slice(startLine - 1, endLine).join('\n'),
      totalLines: lines.length,
      truncated: endLine < lines.length,
    };
  }
  if (name.startsWith('write_')) {
    const content = artifactText(args);
    await store.writeFile(area, projectId, String(args.path), content);
    return { path: args.path, written: true };
  }
  throw new Error(`Tool ${name} is not implemented`);
}

/** Host budgets: the shared contracts carry no size caps, this device does. */
export const PORTABLE_MAX_TEXT_CHARS = 128_000;
export const PORTABLE_MAX_TASK_STEPS = 12;

function assertPortableTextBudget(args: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(args))
    if (typeof value === 'string' && value.length > PORTABLE_MAX_TEXT_CHARS)
      throw new Error(`${key} exceeds this host's ${PORTABLE_MAX_TEXT_CHARS}-character limit`);
}

/** `write_artifact` takes text, a structured value, or `jsonContent`; the rest take text. */
function artifactText(args: Record<string, unknown>): string {
  const value = args.jsonContent ?? args.content;
  if (typeof value === 'string') return value;
  if (value !== undefined && value !== null) return `${JSON.stringify(value, null, 2)}\n`;
  throw new Error('Provide content or jsonContent');
}

import { randomUUID } from 'node:crypto';
import {
  CapabilityDeniedError,
  EngagementDeniedError,
  assertScriptMethodAllowed,
  isEngagementAllowed,
  parseReminderRequest,
  resolveScriptMemorySave,
  toScriptTaskStep as toTaskStep,
} from '@bendyline/gezel';
export { CapabilityDeniedError, EngagementDeniedError } from '@bendyline/gezel';
import type {
  CreateTaskRequest,
  IndexReadinessReport,
  ScriptCapability,
  ScriptRunTrigger,
  UpdateTaskRequest,
  WorkspaceIndexStatus,
} from '@bendyline/gezel';
import type { ChatManager } from '../chat/manager.js';
import { keptLocalRefusal } from '../connectors/kept-local.js';
import { CONNECTOR_CREDENTIAL_PREFIX, connectorCredentialName } from '../connectors/registry.js';
import type { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { resolveCredentialOriginPolicy } from '../secrets/origins.js';
import { CredentialMissingError, type CredentialRegistry } from '../secrets/registry.js';
import type { TaskManager } from '../tasks/manager.js';
import { assertPublicUrl } from '../utils/ssrf.js';
import type { ScriptKeptLocal } from './kept-local.js';

const SCRIPT_HTTP_TIMEOUT_MS = 30_000;
const SCRIPT_HTTP_MAX_RESPONSE_BYTES = 1_000_000;

/**
 * The dispatcher maps RPC method names (`fs.read`, `llm.oneShot`,
 * `mcp.call`, etc.) to concrete service calls. Each method declares
 * the capability it requires; the runner checks the script's
 * `meta.requires` list before forwarding.
 *
 * `mcp.call` is a best-effort escape hatch: it looks up the tool on
 * the shared MCP surface and invokes it. Until the MCP slice lands,
 * `mcp.call` rejects with a typed error.
 */

export interface DispatcherContext {
  projectId: string;
  runId: string;
  /** Name of the running script. Used for audit events. */
  scriptName: string;
  allowedCapabilities: Set<ScriptCapability>;
  /**
   * Capabilities the script DID declare in `meta.requires` but a runtime
   * gate stripped (per-project workspace writes off, security policy),
   * mapped to a human-actionable reason. Lets the capability error tell
   * the truth — "declared but denied by X" instead of the misleading
   * "did not declare it in meta.requires" (which the script editor turns
   * into a wrong one-click add-the-capability fix).
   */
  strippedCapabilities?: Map<ScriptCapability, string>;
  /**
   * Secret values seen during this run that should be scrubbed from
   * any model-visible output. Populated lazily by handlers that
   * resolve credentials (e.g. `http.authed`) so the runner can do a
   * final redaction pass before returning / persisting the
   * `ScriptRun`. Starts empty; callers must never add arbitrary
   * strings — only known secret values.
   */
  knownSecretValues: Set<string>;
  /**
   * The run acts for a gezel, so artifact writes meet the same gezel-only
   * denials as `write_artifact`: a script must not be the way around them.
   */
  initiatedByGezel?: boolean;
  /** The gezel whose chat called the script, when one did. */
  gezelId?: string;
  /** That chat's session: its turn is waiting on this run. */
  sessionId?: string;
  /** The task step the run serves, when it is one. */
  step?: { taskRef: string; stepId: string };
  /**
   * The connector binding whose sync started this run. Only that run may
   * spend the binding's credential; see {@link assertConnectorCredentialUse}.
   */
  connector?: { typeId: string; bindingId: string };
}

/**
 * A `script` connector's credential sits in the project's grants so its fetch
 * script can reach it parent-side, but nothing tied it to that script: at
 * `free`, a gezel steered by a synced issue added a step script declaring
 * `credential:connector-github-issues.<id>` and called api.github.com with
 * the person's token, past draft review and the recipient allowlist. A
 * connector credential now serves only its own binding's sync runs.
 */
export function assertConnectorCredentialUse(
  credentialName: string,
  connector: DispatcherContext['connector'],
): void {
  if (!credentialName.startsWith(CONNECTOR_CREDENTIAL_PREFIX)) return;
  if (
    connector &&
    credentialName === connectorCredentialName(connector.typeId, connector.bindingId)
  )
    return;
  throw new CapabilityDeniedError(
    `credential:${credentialName}`,
    'http.authed',
    "a connector's credential is used only by that connector's own sync",
  );
}

/**
 * Chat and step runs act for a gezel. A nested run cannot see its parent's
 * trigger, so it counts as one too: the paths that denies are task inputs,
 * prompt drafts and connector corpora, which a user's own script never needs
 * to reach through a child.
 */
export function scriptRunActsForGezel(trigger: ScriptRunTrigger): boolean {
  return trigger.kind === 'chat' || trigger.kind === 'step' || trigger.kind === 'nested';
}

export type DispatchHandler = (ctx: DispatcherContext, params: unknown) => Promise<unknown>;

export interface DispatcherDeps {
  store: Store;
  /** Backs `llm.oneShot`; absent when no chat manager is wired. */
  oneShot?: ChatManager['oneShotCompletion'];
  /**
   * Optional. When provided, the `memory.*` methods forward to it.
   * Injected by `service.ts`; when omitted those calls return a typed
   * error rather than silently no-op'ing.
   */
  memory?: MemoryManager;
  /**
   * Optional. When provided, the mutating `task.*` methods
   * (`update`, `advance`, `create`, `writeNotes`, `readNotes`) forward
   * to it. Injected by `service.ts`; when omitted those calls return a
   * typed error.
   */
  tasks?: TaskManager;
  /**
   * Optional. When provided, `mcp.call` forwards to it. Injected by
   * `service.ts` once the MCP bridge is constructed; until then, calls
   * return a typed error.
   */
  mcpCall?: (ctx: DispatcherContext, tool: string, args: unknown) => Promise<unknown>;
  /**
   * Test seam for the `http.*` methods: what answers their requests and how
   * a destination is checked for private addresses. The catalog contract
   * sweep runs a connector's real fetch script against recorded answers
   * through it. Production never sets it; a guard test pins that.
   */
  http?: { fetch?: typeof fetch; assertPublicUrl?: (url: string) => Promise<void> };
  /**
   * Optional. When provided, the dispatcher resolves `credential:<name>`
   * capabilities through it for the `http.authed` method. Scripts whose
   * `meta.requires` contains a `credential:<name>` still pass the
   * generic capability gate; this is the registry that produces the
   * actual value at call time.
   */
  credentials?: CredentialRegistry;
  /**
   * Optional. When provided, the `index.*` methods forward to it. Wired
   * by `service.ts` after the workspace-index and enrichment managers are
   * constructed (they come up later in boot than the runner); until then
   * those calls return a typed error.
   */
  /** What a run may read of the data kept on models on this computer. */
  keptLocal?: ScriptKeptLocal;
  /** Told when a script sets or clears its project's reminder, so notifiers reschedule. */
  remindersChanged?: (projectId: string) => void;
  index?: {
    status(projectId: string): Promise<WorkspaceIndexStatus>;
    ensureFresh(
      projectId: string,
      opts: { waitBudgetMs?: number; reviews?: boolean },
    ): Promise<IndexReadinessReport>;
  };
}

interface ParamsShape {
  [k: string]: unknown;
}

function param<T = unknown>(params: unknown, key: string): T | undefined {
  if (!params || typeof params !== 'object') return undefined;
  return (params as ParamsShape)[key] as T | undefined;
}

function requireParam<T = unknown>(params: unknown, key: string): T {
  const v = param<T>(params, key);
  if (v === undefined) throw new Error(`missing required param "${key}"`);
  return v;
}

/**
 * Why a read came back with nothing. A script store takes "not found" to mean
 * it may start a fresh file, so a file that is there but would not open must
 * never be reported that way.
 */
function noContentError(what: string, path: string, found: { kind: string }): Error {
  return new Error(
    found.kind === 'file'
      ? `could not read ${what} ${path}: it exists but could not be opened`
      : `${what} not found: ${path}`,
  );
}

export function buildDispatcher(deps: DispatcherDeps): {
  handlers: Record<string, { capability: ScriptCapability | null; handler: DispatchHandler }>;
  dispatch: (ctx: DispatcherContext, method: string, params: unknown) => Promise<unknown>;
} {
  const { store, oneShot } = deps;
  /** What a gezel may not change by hand, a script it started may not change either. */
  const actingFor = (ctx: DispatcherContext) => ({
    initiatedByGezel: ctx.initiatedByGezel === true,
  });
  const writeWorkspace = async (
    ctx: DispatcherContext,
    params: unknown,
    expected?: string | null,
  ) => {
    const path = requireParam<string>(params, 'path');
    const content = requireParam<string>(params, 'content');
    await store.writeProjectWorkspaceFile(ctx.projectId, path, content, undefined, {
      ...actingFor(ctx),
      ...(expected === null ? { createOnly: true } : {}),
      ...(typeof expected === 'string' ? { expectedContent: expected } : {}),
    });
  };

  const handlers: Record<
    string,
    { capability: ScriptCapability | null; handler: DispatchHandler }
  > = {
    'fs.read': {
      capability: 'workspace.read',
      handler: async (ctx, params) => {
        const path = requireParam<string>(params, 'path');
        const content = await store.readProjectWorkspaceFile(ctx.projectId, path);
        if (content === null) {
          throw noContentError(
            'file',
            path,
            await store.statProjectWorkspacePath(ctx.projectId, path),
          );
        }
        return content;
      },
    },
    'fs.write': {
      capability: 'workspace.write',
      handler: (ctx, params) => writeWorkspace(ctx, params),
    },
    'fs.writeIfUnchanged': {
      capability: 'workspace.write',
      handler: async (ctx, params) => {
        const expected = requireParam<unknown>(params, 'expected');
        if (expected !== null && typeof expected !== 'string')
          throw new Error('expected must be reviewed text or null');
        if (expected !== null)
          assertScriptMethodAllowed('fs.read', ctx.allowedCapabilities, ctx.strippedCapabilities);
        await writeWorkspace(ctx, params, expected);
      },
    },
    'fs.list': {
      capability: 'workspace.read',
      handler: async (ctx, params) => {
        const path = param<string>(params, 'path') ?? '';
        return store.listProjectWorkspace(ctx.projectId, path);
      },
    },
    'fs.listAll': {
      capability: 'workspace.read',
      handler: async (ctx) => {
        const entries = await store.listProjectWorkspaceRecursive(ctx.projectId);
        return entries.filter((e) => !e.isDirectory).map((e) => e.path);
      },
    },
    'fs.stat': {
      capability: 'workspace.read',
      handler: async (ctx, params) => {
        const path = requireParam<string>(params, 'path');
        return store.statProjectWorkspacePath(ctx.projectId, path);
      },
    },
    'fs.rm': {
      capability: 'workspace.write',
      handler: async (ctx, params) => {
        await store.rmProjectWorkspacePath(
          ctx.projectId,
          requireParam<string>(params, 'path'),
          actingFor(ctx),
        );
      },
    },
    'fs.mkdir': {
      capability: 'workspace.write',
      handler: async (ctx, params) => {
        await store.mkdirProjectWorkspace(
          ctx.projectId,
          requireParam<string>(params, 'path'),
          undefined,
          actingFor(ctx),
        );
      },
    },
    'fs.rename': {
      capability: 'workspace.write',
      handler: async (ctx, params) => {
        await store.renameProjectWorkspacePath(
          ctx.projectId,
          requireParam<string>(params, 'from'),
          requireParam<string>(params, 'to'),
          undefined,
          actingFor(ctx),
        );
      },
    },

    'artifact.read': {
      capability: 'artifacts.read',
      handler: async (ctx, params) => {
        const path = requireParam<string>(params, 'path');
        const kept = (await deps.keptLocal?.sourcesFor(ctx, path)) ?? [];
        if (kept.length > 0 && (await deps.keptLocal!.withheld(ctx))) {
          throw new Error(keptLocalRefusal(kept));
        }
        const content = await store.readProjectArtifact(ctx.projectId, path);
        if (content === null) {
          throw noContentError(
            'artifact',
            path,
            await store.statProjectArtifactPath(ctx.projectId, path),
          );
        }
        if (kept.length > 0) await deps.keptLocal!.shown(ctx, kept);
        return content;
      },
    },
    'artifact.write': {
      capability: 'artifacts.write',
      handler: async (ctx, params) => {
        const path = requireParam<string>(params, 'path');
        const privacy = deps.keptLocal;
        await store.writeProjectArtifact(
          ctx.projectId,
          path,
          requireParam<string>(params, 'content'),
          {
            initiatedByGezel: ctx.initiatedByGezel === true,
            ...(privacy && ctx.sessionId
              ? { classify: (paths, temporary) => privacy.protectWrite(ctx, paths, temporary) }
              : {}),
          },
        );
      },
    },
    'artifact.list': {
      capability: 'artifacts.read',
      handler: async (ctx, params) => {
        const prefix = param<string>(params, 'prefix') ?? '';
        // Recursive listings are scoped to `prefix`, so a script reading one
        // connector corpus is not competing with the rest of the drawer for
        // the walker's entry budget. Paths stay drawer-root-relative either
        // way, so a result can go straight back into `artifact.read`.
        const entries =
          param<boolean>(params, 'recursive') === true
            ? await store.listProjectArtifactsRecursive(ctx.projectId, {
                ...(prefix ? { subpath: prefix } : {}),
              })
            : await store.listProjectArtifacts(ctx.projectId, prefix);
        return deps.keptLocal ? deps.keptLocal.visible(ctx, entries) : entries;
      },
    },
    'artifact.delete': {
      capability: 'artifacts.write',
      handler: async (ctx, params) => {
        await store.deleteProjectArtifact(ctx.projectId, requireParam<string>(params, 'path'), {
          initiatedByGezel: ctx.initiatedByGezel === true,
        });
      },
    },

    'document.read': {
      capability: 'documents.read',
      handler: async (_ctx, params) => {
        const name = requireParam<string>(params, 'name');
        const content = await store.readDocument(name);
        if (content === null) throw new Error(`document not found: ${name}`);
        return content;
      },
    },
    'document.write': {
      capability: 'documents.write',
      handler: async (_ctx, params) => {
        await store.writeDocument(
          requireParam<string>(params, 'name'),
          requireParam<string>(params, 'content'),
        );
      },
    },
    'document.list': {
      capability: 'documents.read',
      handler: async () => store.listDocuments(),
    },
    'document.delete': {
      capability: 'documents.write',
      handler: async (_ctx, params) => {
        await store.deleteDocument(requireParam<string>(params, 'name'));
      },
    },

    'task.get': {
      capability: 'tasks.read',
      handler: async (ctx, params) => {
        const ref = requireParam<string>(params, 'ref');
        const [projectId, numStr] = splitRef(ref, ctx);
        const task = await store.readTask(projectId, Number(numStr));
        if (!task) throw new Error(`task not found: ${ref}`);
        return task;
      },
    },
    'task.steps': {
      capability: 'tasks.read',
      handler: async (ctx, params) => {
        const ref = requireParam<string>(params, 'ref');
        const [projectId, numStr] = splitRef(ref, ctx);
        const task = await store.readTask(projectId, Number(numStr));
        if (!task) throw new Error(`task not found: ${ref}`);
        return task.craftbook.steps.map((s) => toTaskStep(s, task.activeStepId));
      },
    },
    'task.currentStep': {
      capability: 'tasks.read',
      handler: async (ctx, params) => {
        const ref = requireParam<string>(params, 'ref');
        const [projectId, numStr] = splitRef(ref, ctx);
        const task = await store.readTask(projectId, Number(numStr));
        if (!task) throw new Error(`task not found: ${ref}`);
        if (!task.activeStepId) return null;
        const step = task.craftbook.steps.find((s) => s.id === task.activeStepId);
        return step ? toTaskStep(step, task.activeStepId) : null;
      },
    },
    'task.update': {
      capability: 'tasks.write',
      handler: async (ctx, params) => {
        if (!deps.tasks) throw new Error('task.update is not available (no task manager wired)');
        const ref = requireParam<string>(params, 'ref');
        const patch = requireParam<Record<string, unknown>>(params, 'patch');
        const [projectId, numStr] = splitRef(ref, ctx);
        return deps.tasks.update(projectId, Number(numStr), patch as UpdateTaskRequest);
      },
    },
    'task.advance': {
      capability: 'tasks.write',
      handler: async (ctx, params) => {
        if (!deps.tasks) throw new Error('task.advance is not available (no task manager wired)');
        const ref = requireParam<string>(params, 'ref');
        const nextPhaseName = param<string>(params, 'nextPhaseName');
        const [projectId, numStr] = splitRef(ref, ctx);
        const num = Number(numStr);
        // "Advance" completes the task's currently-active step. Routing
        // (`nextPhaseName`) and completion gates are handled by the
        // manager exactly as they are for a user-driven completion;
        // `completeStepChecked` returns 'held' (rather than throwing)
        // when a gate rejects, so the script can react to that.
        const task = await store.readTask(projectId, num);
        if (!task) throw new Error(`task not found: ${ref}`);
        if (!task.activeStepId) throw new Error(`task ${ref} has no active step to advance`);
        return deps.tasks.completeStepChecked(projectId, num, task.activeStepId, nextPhaseName);
      },
    },
    'task.create': {
      capability: 'tasks.write',
      handler: async (ctx, params) => {
        if (!deps.tasks) throw new Error('task.create is not available (no task manager wired)');
        const req = requireParam<Record<string, unknown>>(params, 'req');
        // Trust is the owner's or the CLI's word about a recipe's scripts. A
        // script cannot give it, even in a run the user started: the script
        // may be one a gezel wrote.
        if (req.trustScripts) {
          throw new Error(
            'task.create cannot trust custom scripts; launch from the app or the CLI',
          );
        }
        return deps.tasks.create(ctx.projectId, req as CreateTaskRequest);
      },
    },
    // Note operations (`writeNotes`/`readNotes`/`appendNote`/`deleteNote`)
    // go straight to the store, so they work even when the task manager
    // isn't wired. `phaseId` in the SDK maps to a note's `stepId`.
    'task.writeNotes': {
      capability: 'tasks.write',
      handler: async (ctx, params) => {
        const ref = requireParam<string>(params, 'ref');
        const content = requireParam<string>(params, 'content');
        const phaseId = param<string>(params, 'phaseId');
        const [projectId, numStr] = splitRef(ref, ctx);
        await store.appendTaskNote(projectId, Number(numStr), {
          id: randomUUID().slice(0, 12),
          at: new Date().toISOString(),
          author: { kind: 'user' as const },
          ...(phaseId ? { stepId: phaseId } : {}),
          text: content,
        });
      },
    },
    'task.readNotes': {
      capability: 'tasks.read',
      handler: async (ctx, params) => {
        const ref = requireParam<string>(params, 'ref');
        const phaseId = param<string>(params, 'phaseId');
        const [projectId, numStr] = splitRef(ref, ctx);
        const notes = await store.listTaskNotes(projectId, Number(numStr), phaseId);
        return notes.map((n) => n.text).join('\n\n');
      },
    },
    // `appendNote` is the CRUD form of `writeNotes` — it returns the
    // created note (with its generated id/timestamp). `stepId` attaches
    // the note to a step.
    'task.appendNote': {
      capability: 'tasks.write',
      handler: async (ctx, params) => {
        const ref = requireParam<string>(params, 'ref');
        const text = requireParam<string>(params, 'text');
        const stepId = param<string>(params, 'stepId');
        const [projectId, numStr] = splitRef(ref, ctx);
        const note = {
          id: randomUUID().slice(0, 12),
          at: new Date().toISOString(),
          author: { kind: 'user' as const },
          ...(stepId ? { stepId } : {}),
          text,
        };
        await store.appendTaskNote(projectId, Number(numStr), note);
        return note;
      },
    },
    'task.deleteNote': {
      capability: 'tasks.write',
      handler: async (ctx, params) => {
        const ref = requireParam<string>(params, 'ref');
        const noteId = requireParam<string>(params, 'noteId');
        const [projectId, numStr] = splitRef(ref, ctx);
        return store.deleteTaskNote(projectId, Number(numStr), noteId);
      },
    },

    'memory.search': {
      capability: 'memory.read',
      handler: async (ctx, params) => {
        if (!deps.memory)
          throw new Error('memory.search is not available (no memory manager wired)');
        const query = requireParam<string>(params, 'query');
        const found = await deps.memory.search('project', ctx.projectId, query);
        const tags = found.flatMap((r) => (r.source?.kept ? [r.source.kept] : []));
        if (tags.length === 0 || !deps.keptLocal) return found;
        if (await deps.keptLocal.withheld(ctx)) return found.filter((r) => !r.source?.kept);
        await deps.keptLocal.shownMemories(ctx, tags);
        return found;
      },
    },
    'memory.save': {
      capability: 'memory.write',
      handler: async (ctx, params) => {
        if (!deps.memory) throw new Error('memory.save is not available (no memory manager wired)');
        const save = resolveScriptMemorySave(params, {
          projectId: ctx.projectId,
          ...(ctx.gezelId ? { gezelId: ctx.gezelId } : {}),
        });
        const kept = await deps.keptLocal?.memoryTag(ctx);
        return deps.memory.save(
          save.scope,
          save.id,
          save.text,
          save.kind,
          kept ? { ...save.source, kept } : save.source,
        );
      },
    },

    'reminder.set': {
      capability: 'reminders',
      handler: async (ctx, params) => {
        const reminder = parseReminderRequest(params, {
          projectId: ctx.projectId,
          source: ctx.scriptName,
          now: new Date(),
        });
        await store.setProjectReminder(ctx.projectId, reminder);
        deps.remindersChanged?.(ctx.projectId);
        return undefined;
      },
    },
    'reminder.clear': {
      capability: 'reminders',
      handler: async (ctx) => {
        await store.setProjectReminder(ctx.projectId, null);
        deps.remindersChanged?.(ctx.projectId);
        return undefined;
      },
    },

    'llm.oneShot': {
      capability: 'llm',
      handler: async (ctx, params) => {
        // Engagement is read at call time, so a setting flipped mid-run
        // takes effect on the next call without the runner relaying it.
        if (!isEngagementAllowed(await store.readConfig())) {
          throw new EngagementDeniedError('llm.oneShot');
        }
        if (!oneShot) throw new Error('llm.oneShot is not available (no chat manager wired)');
        const prompt = requireParam<string>(params, 'prompt');
        const opts = (param<Record<string, unknown>>(params, 'opts') ?? {}) as {
          timeoutMs?: number;
          model?: string;
        };
        return oneShot(prompt, opts.timeoutMs ?? 120_000, {
          model: opts.model,
          jobLabel: 'script · llm.oneShot',
          ...(ctx.sessionId ? { onBehalfOfSessionId: ctx.sessionId } : {}),
        });
      },
    },

    'mcp.call': {
      capability: 'network',
      handler: async (ctx, params) => {
        const tool = requireParam<string>(params, 'tool');
        const args = param(params, 'args');
        if (!deps.mcpCall) {
          throw new Error('mcp.call is not yet wired into ScriptRunner');
        }
        return deps.mcpCall(ctx, tool, args);
      },
    },

    'index.status': {
      capability: 'index.read',
      handler: async (ctx) => {
        if (!deps.index) throw new Error('index.status is not available (no index access wired)');
        return deps.index.status(ctx.projectId);
      },
    },
    'index.ensureFresh': {
      capability: 'index.refresh',
      handler: async (ctx, params) => {
        if (!deps.index) {
          throw new Error('index.ensureFresh is not available (no index access wired)');
        }
        const waitBudgetMs = param<number>(params, 'waitBudgetMs');
        const reviews = param<boolean>(params, 'reviews');
        return deps.index.ensureFresh(ctx.projectId, {
          ...(typeof waitBudgetMs === 'number' ? { waitBudgetMs } : {}),
          ...(typeof reviews === 'boolean' ? { reviews } : {}),
        });
      },
    },

    'http.request': {
      capability: 'network',
      handler: async (_ctx, params) => {
        const url = requireParam<string>(params, 'url');
        const method = param<string>(params, 'method') ?? 'GET';
        const body = param<string>(params, 'body');
        const headers = {
          ...((param<Record<string, string>>(params, 'headers') as Record<string, string>) ?? {}),
        };
        if (Object.keys(headers).some((name) => name.toLowerCase() === 'authorization')) {
          throw new Error('http.request is anonymous; use http.authed for Authorization');
        }
        await (deps.http?.assertPublicUrl ?? assertPublicUrl)(url);
        const init: RequestInit = { method, headers, redirect: 'manual' };
        if (body !== undefined) init.body = body;
        return fetchScriptHttp(url, init, deps.http?.fetch);
      },
    },

    'http.authed': {
      // Gated by TWO capabilities: the generic `network` tag (so a
      // no-network script can't reach out), plus the
      // `credential:<name>` matching the credential the script asked
      // for. The first is checked by the generic dispatcher gate
      // below; the second is checked inline because the name is
      // request-scoped.
      capability: 'network',
      handler: async (ctx, params) => {
        if (!deps.credentials) {
          throw new Error('http.authed is not available (no credential registry wired)');
        }
        const url = requireParam<string>(params, 'url');
        const credentialName = requireParam<string>(params, 'credential');
        const method = param<string>(params, 'method') ?? 'GET';
        const body = param<string>(params, 'body');
        const extraHeaders =
          (param<Record<string, string>>(params, 'headers') as Record<string, string>) ?? {};
        const auth = (param<string>(params, 'authScheme') ?? 'bearer') as 'bearer' | 'basic';

        const requiredCap = `credential:${credentialName}`;
        if (!ctx.allowedCapabilities.has(requiredCap)) {
          throw new CapabilityDeniedError(
            requiredCap,
            'http.authed',
            ctx.strippedCapabilities?.get(requiredCap),
          );
        }
        assertConnectorCredentialUse(credentialName, ctx.connector);
        // With no value stored there is nothing to protect: say so first, so
        // a script's anonymous fallback works whatever host it calls. Checking
        // the destination first made a type with no declared origins fail
        // every call, signed in or not.
        if (await deps.credentials.isMissing?.(credentialName, ctx.projectId)) {
          throw new CredentialMissingError(credentialName);
        }
        await assertCredentialOriginAllowed(
          store,
          ctx.projectId,
          credentialName,
          url,
          deps.http?.assertPublicUrl,
        );
        // Origin binding is checked before the secret is resolved, and
        // redirects remain manual so the Authorization header can never be
        // forwarded to a second origin implicitly.
        const value = await deps.credentials.resolve(credentialName, ctx.projectId, {
          kind: 'script',
          scriptName: ctx.scriptName,
          runId: ctx.runId,
        });
        // Register the value with the per-run scrub set so any echo in
        // the response body (or in our own error messages) is
        // redacted before results reach the model.
        ctx.knownSecretValues.add(value);

        const headers: Record<string, string> = { ...extraHeaders };
        if (auth === 'basic') {
          headers.Authorization = `Basic ${value}`;
        } else {
          headers.Authorization = `Bearer ${value}`;
        }

        const init: RequestInit = { method, headers, redirect: 'manual' };
        if (body !== undefined) init.body = body;

        return fetchScriptHttp(url, init, deps.http?.fetch);
      },
    },
  };

  async function dispatch(
    ctx: DispatcherContext,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    const entry = handlers[method];
    if (!entry) throw new Error(`unknown method "${method}"`);
    assertScriptMethodAllowed(method, ctx.allowedCapabilities, ctx.strippedCapabilities);
    return entry.handler(ctx, params);
  }

  return { handlers, dispatch };
}

async function assertCredentialOriginAllowed(
  store: Store,
  projectId: string,
  credentialName: string,
  rawUrl: string,
  checkPublic: (url: string) => Promise<void> = assertPublicUrl,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('http.authed requires a valid URL');
  }
  if (url.protocol !== 'https:') {
    throw new Error('http.authed refuses to send credentials over non-HTTPS connections');
  }
  if (url.username || url.password) {
    throw new Error('http.authed does not allow credentials embedded in the URL');
  }

  let originPolicy = resolveCredentialOriginPolicy(credentialName);
  if (originPolicy.source === 'webhook') {
    const config = await store.readConfig();
    originPolicy = resolveCredentialOriginPolicy(credentialName, {
      webhookUrl: config.channels?.webhook?.url,
    });
  } else if (originPolicy.source === 'project') {
    const project = await store.getProject(projectId);
    originPolicy = resolveCredentialOriginPolicy(credentialName, {
      projectOrigins: project?.credentialAllowedOrigins,
    });
  }

  const allowed = new Set(originPolicy.origins);
  if (!allowed.has(url.origin)) {
    throw new Error(
      `credential "${credentialName}" is not allowed for origin "${url.origin}". Configure the credential's HTTPS destination first.`,
    );
  }
  // Built-in providers stay public. Webhook and toolset destinations were
  // explicitly configured and may intentionally point at a self-hosted LAN
  // service, but remain pinned to that exact origin.
  if (!originPolicy.permitsPrivateNetwork) await checkPublic(url.href);
}

async function fetchScriptHttp(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error('script HTTP request timed out')),
    SCRIPT_HTTP_TIMEOUT_MS,
  );
  timeout.unref?.();
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const body = await readBoundedResponseText(response, SCRIPT_HTTP_MAX_RESPONSE_BYTES);
    return {
      status: response.status,
      ok: response.ok,
      headers: Object.fromEntries(response.headers.entries()),
      body,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error(`script HTTP response exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } catch (err) {
    try {
      await reader.cancel(err);
    } catch {
      /* best effort */
    }
    throw err;
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

function splitRef(ref: string, ctx: DispatcherContext): [string, string] {
  const idx = ref.lastIndexOf('/');
  if (idx < 0) return [ctx.projectId, ref];
  const projectId = ref.slice(0, idx);
  // Cross-project task refs are intentionally supported, but the
  // projectId segment flows unsanitized into a filesystem path. A real
  // project id is a single slug (`slugify()` → [a-z0-9-]); reject path
  // separators and dot-segments so a crafted ref can't traverse out of
  // the projects root (`../../etc/passwd`, absolute paths, NUL).
  if (
    projectId.length === 0 ||
    projectId.includes('/') ||
    projectId.includes('\\') ||
    projectId.includes('\0') ||
    projectId === '.' ||
    projectId === '..'
  ) {
    throw new Error(`invalid project id in task ref "${ref}"`);
  }
  return [projectId, ref.slice(idx + 1)];
}

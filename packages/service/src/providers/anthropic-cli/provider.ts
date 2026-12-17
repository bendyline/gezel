import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from '@bendyline/gezel';
import { ProviderQueue } from '@bendyline/gezel-inference/internal/providers/queue';
import {
  ExternalToolsUnsupportedError,
  SessionResumeError,
} from '@bendyline/gezel-inference/internal/providers/types';
import type {
  LLMProvider,
  LLMSession,
  ModelInfo,
  ProviderName,
  SessionOpts,
} from '@bendyline/gezel-inference/internal/providers/types';
import { HOSTED_PROVIDER_DEFAULT_MODELS } from '../hosted-default-models.js';
import { type ClaudeBinary, claudeAcceptsJsonSchema, resolveClaudeBinary } from './binary.js';
import { type ClaudeReasoningEffort, isClaudeReasoningEffort } from './reasoning.js';
import { AnthropicCliSession, type SessionDeps } from './session.js';
import { ClaudeWorkerPool } from './worker-pool.js';
import { MAX_INLINE_JSON_SCHEMA_CHARS } from './worker.js';

/** Every built-in a one-shot (an icon, an about, a summary) could reach for. */
const ONE_SHOT_DISALLOWED_BUILTINS = [
  'Bash',
  'PowerShell',
  'Read',
  'Write',
  'Edit',
  'NotebookEdit',
  'Grep',
  'Glob',
  'WebFetch',
  'WebSearch',
  'Task',
] as const;

const DEFAULT_MODEL = HOSTED_PROVIDER_DEFAULT_MODELS['anthropic-cli'];

const log = createLogger('anthropic-cli');

/**
 * Claude Code's stable `--model` aliases. Aliases keep working across
 * CLI/model upgrades, while users who need another provider-specific or
 * pinned id can add it through `config.anthropicCli.extraModels`.
 *
 * `opusplan` is the CLI-specific hybrid: Opus for `/plan` mode, Sonnet for
 * execution. Useful for review-style gezels that we don't expose as a
 * separate provider but is worth surfacing here.
 *
 * Alias display names intentionally describe the family rather than today's
 * version. Alias resolution depends on the user's account/provider and moves
 * independently of Gezel, so embedding version numbers there creates cosmetic
 * drift even though the actual model selection remains current.
 *
 * Effort ranges and defaults describe what the aliases resolve to on the
 * Anthropic API (Fable 5.1, Opus 5.5, Sonnet 5.5, Haiku 5.5). The default is
 * only the picker's "Model default" label — Gezel passes no `--effort` when
 * the user leaves it unset — so it must match Claude Code's own default.
 * `default` resolves per plan, so it states no default of its own.
 *
 * The `sonnet[1m]` / `opus[1m]` variants are not listed: every model those
 * aliases resolve to now has a 1M window natively, so they offered nothing
 * the plain alias does not. Claude Code still accepts them, so a gezel or
 * setting that saved one keeps working.
 *
 * Listed in picker order: the aliases that choose for the account first,
 * then the families from fastest to most capable.
 */
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const ACCOUNT_GROUP = 'Chosen for your account';
const MODELS_GROUP = 'Models';

const HARDCODED_MODELS: ModelInfo[] = [
  {
    id: 'default',
    name: 'Recommended for your account',
    description: "Claude Code's pick for your plan",
    group: ACCOUNT_GROUP,
    supportsReasoning: true,
    reasoningEfforts: CLAUDE_EFFORTS,
  },
  {
    id: 'best',
    name: 'Best available',
    description: 'Claude Fable when your account has it, otherwise Claude Opus',
    group: ACCOUNT_GROUP,
    supportsReasoning: true,
    reasoningEfforts: CLAUDE_EFFORTS,
    defaultReasoningEffort: 'high',
  },
  {
    id: 'haiku',
    name: 'Claude Haiku',
    description: 'Fastest, for simple tasks',
    group: MODELS_GROUP,
    supportsReasoning: true,
    reasoningEfforts: CLAUDE_EFFORTS,
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'sonnet',
    name: 'Claude Sonnet',
    description: 'Balanced speed and capability for daily work',
    group: MODELS_GROUP,
    supportsReasoning: true,
    reasoningEfforts: CLAUDE_EFFORTS,
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'opus',
    name: 'Claude Opus',
    description: 'Deep reasoning for complex work',
    group: MODELS_GROUP,
    supportsReasoning: true,
    reasoningEfforts: CLAUDE_EFFORTS,
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'fable',
    name: 'Claude Fable',
    description: 'Highest capability for demanding, long-running work',
    group: MODELS_GROUP,
    supportsReasoning: true,
    reasoningEfforts: CLAUDE_EFFORTS,
    defaultReasoningEffort: 'high',
    contextWindow: 1_000_000,
  },
  {
    id: 'opusplan',
    name: 'Plan with Opus, build with Sonnet',
    description: 'For complex implementation work',
    group: MODELS_GROUP,
    supportsReasoning: true,
    reasoningEfforts: CLAUDE_EFFORTS,
    defaultReasoningEffort: 'medium',
  },
];

/** Shared core contract, re-exported here for provider consumers. */
export type ClaudePermissionMode = import('@bendyline/gezel').ClaudePermissionMode;

/**
 * Default worker-pool cap (= default queue concurrency). Workers spawn on
 * demand and idle-reap after `workerIdleSec`, so this caps burst width, not
 * resident cost. Shared with the pill snapshot in ChatManager so the
 * displayed "N of M warm" default can't drift from the provider's.
 */
export const DEFAULT_CLAUDE_POOL_SIZE = 10;

export interface AnthropicCliProviderOptions {
  /** Explicit override for the `claude` binary path. Defaults to PATH lookup. */
  binaryPath?: string;
  /** Default model when neither the gezel nor session opts pin one. */
  defaultModel?: string;
  /** Default effort when the session does not provide a recognized value. */
  defaultReasoningEffort?: ClaudeReasoningEffort;
  /** User-supplied additions to the hardcoded model list. */
  extraModels?: ModelInfo[];
  /** Per-install permission mode default. Falls back to `acceptEdits`. */
  defaultPermissionMode?: ClaudePermissionMode;
  /** Concurrency cap for parallel `claude` invocations. Default 2. */
  concurrency?: number;
  /** Affinity scoring on/off. Default whatever the queue picks. */
  affinity?: boolean;
  /**
   * Root directory for per-session runtime files —
   * `~/.gezel/runtime/anthropic-cli/`. The session writes its `.mcp.json`
   * to `<runtimeDir>/<projectId>/<sessionId>.mcp.json`.
   */
  runtimeDir: string;
  /** Default true — set to false to skip the runtime `.mcp.json` write. */
  manageRuntimeFiles?: boolean;
  /**
   * Maximum number of long-lived `claude` subprocesses to keep warm at
   * once. Default 4. Each worker is pinned to a single chat session;
   * when N+1 sessions need slots, the LRU non-busy worker is evicted.
   */
  poolSize?: number;
  /**
   * Idle timeout (seconds) before a warm worker shuts itself down to free
   * memory. Default 600 (10 min). Mirrors `NativeEngineSupervisor`.
   */
  workerIdleSec?: number;
}

/**
 * Drives Anthropic's `claude` CLI as an in-app gezel provider.
 *
 * Each chat session is pinned to a long-lived `claude` subprocess managed
 * by the provider's `ClaudeWorkerPool`. The first turn of a session pays
 * the cold-start cost (process fork, bundle parse, auth probe, MCP server
 * spawn, tools/list discovery — typically ~1–2 s); subsequent turns are
 * routed to the same warm worker over a stream-json stdin pipe and
 * complete with no subprocess overhead. Five concurrent gezel-to-gezel
 * sessions with a default pool size of 4 means one cold spawn (the
 * eviction-replacement) and four warm. The pool evicts the LRU non-busy
 * worker when at capacity.
 *
 * MCP wiring is external to the subprocess: the worker writes a
 * per-session `.mcp.json` (consumed via `--mcp-config <path>`) once on
 * spawn. Claude's native MCP layer launches gezel-mcp itself. Tools that
 * overlap with Claude's built-ins are filtered out via the existing
 * `GEZEL_MCP_EXCLUDE` env var (see `excluded-mcp-tools.ts`) which
 * ChatManager sets before `SessionOpts.mcpServer` reaches us.
 *
 * Session continuity uses `claude --resume <id>` ON SPAWN. The CLI emits
 * a `system.init` event at process start carrying the session id; we
 * capture it via the worker. Within a single live process, subsequent
 * turns don't need `--resume` — the CLI tracks history in-memory.
 * On worker eviction or crash, the next turn for that session re-spawns
 * with `--resume <captured-id>`. Stale-resume failures surface as
 * `SessionResumeError` (mapped from the CLI's stderr signal), which
 * ChatManager already handles.
 */
export class AnthropicCliProvider implements LLMProvider {
  readonly name: ProviderName = 'anthropic-cli';
  /**
   * External tool calling (`SessionOpts.externalTools`) is NOT supported
   * here. The Claude CLI is a black box that runs its own tool loop
   * internally via MCP. Even though tool_use events surface via the
   * stream-json parser, the CLI has already decided to execute the
   * tool inside its own loop; there's no mechanism to halt and hand
   * control back to the route. Surfacing tools through an ephemeral
   * MCP server that captured-instead-of-executing would deadlock the
   * CLI's inner loop. `/v1/chat/completions` returns
   * `400 tools_not_supported_for_provider` for tool-bearing requests
   * routed to this provider.
   */
  readonly queue: ProviderQueue;
  readonly pool: ClaudeWorkerPool;

  private resolved: ClaudeBinary | null = null;
  private readonly binaryPathOverride?: string;
  private readonly defaultModel: string;
  private readonly defaultReasoningEffort?: ClaudeReasoningEffort;
  private readonly extraModels: ModelInfo[];
  private readonly defaultPermissionMode: ClaudePermissionMode;
  private readonly runtimeDir: string;
  private readonly manageRuntimeFiles: boolean;

  constructor(opts: AnthropicCliProviderOptions) {
    if (opts.binaryPath !== undefined) this.binaryPathOverride = opts.binaryPath;
    this.defaultModel = opts.defaultModel ?? DEFAULT_MODEL;
    if (opts.defaultReasoningEffort) {
      this.defaultReasoningEffort = opts.defaultReasoningEffort;
    }
    this.extraModels = opts.extraModels ?? [];
    this.defaultPermissionMode = opts.defaultPermissionMode ?? 'acceptEdits';
    this.runtimeDir = opts.runtimeDir;
    this.manageRuntimeFiles = opts.manageRuntimeFiles ?? true;
    // Default `concurrency` matches `poolSize` so warm slots aren't
    // wasted: pool size 10 + concurrency 2 would keep ten
    // subprocesses warm but only ever exercise two of them in
    // parallel. Each `claude` subprocess is heavy (memory + MCP
    // children + Claude bundle), so keeping subprocesses around just
    // to gate parallelism would be paying for capacity we never use.
    // The pool's "concurrency > poolSize" warning at construction
    // catches the inverse misconfiguration loudly. Workers spawn on
    // demand and idle-reap, so the default caps burst width (full
    // index drives, parallel gezel work) without idle cost.
    const poolSize = opts.poolSize ?? DEFAULT_CLAUDE_POOL_SIZE;
    const concurrency = opts.concurrency ?? poolSize;
    this.queue = new ProviderQueue({
      concurrency,
      ...(opts.affinity !== undefined ? { affinity: opts.affinity } : {}),
    });
    this.pool = new ClaudeWorkerPool({
      poolSize,
      workerIdleMs: (opts.workerIdleSec ?? 600) * 1000,
      providerConcurrency: concurrency,
    });
  }

  async initialize(): Promise<void> {
    if (this.resolved) return;
    this.resolved = await resolveClaudeBinary({
      ...(this.binaryPathOverride !== undefined ? { override: this.binaryPathOverride } : {}),
    });
    log.info(`[anthropic-cli] resolved ${this.resolved.path} (${this.resolved.version})`);
  }

  async shutdown(): Promise<void> {
    await this.pool.shutdown();
    this.resolved = null;
  }

  async createSession(opts: SessionOpts): Promise<LLMSession> {
    // See the class docstring: the CLI's inner tool loop can't halt and
    // hand control back, so caller-supplied tools must be refused, not
    // silently dropped. Guarded before initialize() so the rejection
    // doesn't depend on a resolvable binary.
    if (opts.externalTools && opts.externalTools.length > 0) {
      throw new ExternalToolsUnsupportedError(this.name);
    }
    await this.initialize();
    if (!this.resolved) throw new Error('[anthropic-cli] binary not resolved');
    // ChatManager always populates `claudeCliContext` for normal session
    // builds. One-shot completions (icon/about generation, summarization)
    // call `createSession` without it; we synthesize a transient context so
    // those still work — runtime files land under a `oneshot/` bucket and
    // get garbage-collected by the runtime-dir-wide cleanup the next time
    // the manager prunes.
    // A one-shot only writes text, often about untrusted content, so it gets
    // an empty folder of its own, read-only `plan` mode and none of Claude's
    // built-in tools — never the daemon's own working directory.
    const ctx: NonNullable<SessionOpts['claudeCliContext']> =
      opts.claudeCliContext ?? (await this.oneShotContext());
    const reasoningEffort = pickReasoningEffort(opts.reasoningEffort, this.defaultReasoningEffort);
    const jsonSchema = await this.structuredOutput(opts);
    const deps: SessionDeps = {
      binaryPath: this.resolved.path,
      binaryVersion: this.resolved.version,
      model: opts.model ?? this.defaultModel,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      permissionMode: ctx.permissionModeOverride ?? this.defaultPermissionMode,
      systemMessage: opts.systemMessage,
      context: ctx,
      runtimeDir: this.runtimeDir,
      manageRuntimeFiles: this.manageRuntimeFiles,
      queue: this.queue,
      pool: this.pool,
      ...(opts.mcpServer ? { mcpServer: opts.mcpServer } : {}),
      ...(opts.toolAllowlist ? { toolAllowlist: opts.toolAllowlist } : {}),
      ...(opts.extraMcpServers ? { extraMcpServers: opts.extraMcpServers } : {}),
      ...(opts.onToolCall ? { onToolCall: opts.onToolCall } : {}),
      ...(opts.knownSecretValues ? { knownSecretValues: opts.knownSecretValues } : {}),
      ...(jsonSchema ? { jsonSchema } : {}),
      ...(opts.claudeCliSessionId ? { initialResumeId: opts.claudeCliSessionId } : {}),
    };
    return new AnthropicCliSession(deps);
  }

  /**
   * The JSON Schema a caller pinned the answer to (`tuning.output.jsonSchema`,
   * as workflow completions send it), for `claude --json-schema`. Without it
   * the CLI answers in prose that a JSON parse rejects, so a schema this CLI
   * cannot take is refused rather than dropped: one too long for its command
   * line, or a Claude Code without the flag.
   */
  private async structuredOutput(opts: SessionOpts): Promise<Record<string, unknown> | undefined> {
    const schema = opts.tuning?.output?.jsonSchema;
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return undefined;
    const length = JSON.stringify(schema).length;
    if (length > MAX_INLINE_JSON_SCHEMA_CHARS) {
      throw new Error(
        `[anthropic-cli] a ${length}-character JSON schema exceeds the ${MAX_INLINE_JSON_SCHEMA_CHARS} the claude command line takes`,
      );
    }
    if (!this.resolved || !(await claudeAcceptsJsonSchema(this.resolved.path))) {
      throw new Error(
        `[anthropic-cli] Claude Code ${this.resolved?.version ?? ''} has no --json-schema, so it cannot answer in a required JSON shape; update Claude Code`,
      );
    }
    return schema as Record<string, unknown>;
  }

  private async oneShotContext(): Promise<NonNullable<SessionOpts['claudeCliContext']>> {
    const cwd = join(this.runtimeDir, 'oneshot-cwd');
    await mkdir(cwd, { recursive: true });
    return {
      sessionId: `oneshot-${Math.random().toString(36).slice(2, 10)}`,
      gezelId: 'oneshot',
      projectId: 'oneshot',
      cwd,
      permissionModeOverride: 'plan',
      disallowedBuiltinTools: [...ONE_SHOT_DISALLOWED_BUILTINS],
    };
  }

  async resumeSession(sessionId: string, opts: SessionOpts): Promise<LLMSession> {
    if (!sessionId) {
      throw new SessionResumeError('[anthropic-cli] empty session id passed to resumeSession');
    }
    return this.createSession({ ...opts, claudeCliSessionId: sessionId });
  }

  async listModels(): Promise<ModelInfo[]> {
    const merged = new Map<string, ModelInfo>();
    for (const m of HARDCODED_MODELS) merged.set(m.id, m);
    // An override keeps the built-in's place and heading; a new id joins
    // the models after the built-ins.
    for (const m of this.extraModels) {
      merged.set(m.id, { group: merged.get(m.id)?.group ?? MODELS_GROUP, ...m });
    }
    return [...merged.values()];
  }
}

function pickReasoningEffort(
  sessionValue: string | undefined,
  providerDefault: ClaudeReasoningEffort | undefined,
): ClaudeReasoningEffort | undefined {
  return isClaudeReasoningEffort(sessionValue) ? sessionValue : providerDefault;
}

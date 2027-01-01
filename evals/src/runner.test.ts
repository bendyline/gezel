import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GATE_DEFAULT_MAX_ATTEMPTS } from '@bendyline/gezel';
import type { GezelClient } from '@bendyline/gezel-client/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { craftbookStepMilestones } from './craftbooks/scenario.ts';
import { repoRoot } from './native-bin.ts';
import { resolveEvalRunsDir } from './run-paths.ts';
import {
  EVAL_UV_CACHE_ENV,
  PoisonedSessionRecoveryTracker,
  activeRuntimeGate,
  attachableDeliverable,
  behaviorEnvForTrial,
  buildPoisonedSessionRecoveryMessage,
  buildReEngageNudge,
  canDispatchPoisonedSessionRecovery,
  captureFinalState,
  chooseReEngageSession,
  completedRepairActionSnapshot,
  defaultSoftProgressTimeoutMsForModel,
  deliverRecoveryNudge,
  describeSendFailure,
  ds4EvalCapacityBudgetGb,
  ds4EvalLaunchOverridesForModel,
  ds4EvalPayloadFromModelDir,
  ds4EvalShouldUseSsdStreaming,
  envHardProgressFloorMs,
  evalDaemonEnvForTrial,
  hardStallShape,
  incompleteTranscripts,
  inflightDeferMsForEngine,
  isHarnessInterventionSettling,
  largeModelKvFallback,
  latestSessionProjectId,
  linkUvTreeIntoTrial,
  llamaCppEvalLaunchOverridesForModel,
  llamaCppReasoningEffortEvalConfig,
  llamaCppReasoningEvalLaunchOverrides,
  localEvalDeviceSafetyConfig,
  makeTrialId,
  modelWarmFailure,
  pickPoisonedSessionsForRecovery,
  poisonedRecoveryFailureFingerprint,
  pollUntilDone,
  reEngageActiveSteps,
  readCapacityDenialFromLog,
  readContextOverflowEventsFromLog,
  readContextOverflowFromLog,
  recoveryFilePathForSniff,
  recoveryNudgeNote,
  repeatedPoisonedSessionFailure,
  retryLoopChatterTripped,
  retryLoopFastPathTripped,
  retryLoopSniffKey,
  runawaySessionFailure,
  selectSilentRecoveries,
  shouldDeferHardWatchdogForReEngage,
  shouldDeferRetryLoopForInflight,
  shouldDeferRetryLoopForRecentEscalation,
  shouldDeferRetryLoopNudgeForInflight,
  shouldDeferSoftWatchdog,
  slugifyForDirName,
  sniffArtifactHasScored,
  sniffKeyToWorkspaceFilePath,
  sniffReportsMissingTarget,
  summarizeInflightTurnsForLog,
  summarizeSilentRecoveries,
  taskGraphPoisonedSessionRecoveryLine,
  throughputScale,
  throughputScaledMaxDurationMs,
  trialContextOverflow,
  trialHardProgressTimeoutMs,
  trialMaxDurationMs,
  turnLastToolCallAgoMs,
  usesDeliverableAnchoredCeiling,
  workspacePathSignature,
} from './runner.ts';
import type { EvalContext, EvalScenario } from './types.ts';

/** Physical memory the runner sees; undefined reads the real machine. */
const hostRam = vi.hoisted(() => ({ bytes: undefined as number | undefined }));
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, totalmem: () => hostRam.bytes ?? os.totalmem() };
});

function terminalHandoffTestClient(): GezelClient {
  return {
    listProjects: vi.fn().mockResolvedValue({ projects: [] }),
    listChatSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    listSessionTelemetry: vi.fn().mockResolvedValue({ sessions: [] }),
  } as unknown as GezelClient;
}

it('captures generated files from an external eval workspace, including hidden asset folders', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gezel-eval-external-capture-'));
  try {
    const external = join(root, 'external');
    await mkdir(join(external, '.artifacts'), { recursive: true });
    await writeFile(join(external, '.artifacts', 'model.glb'), Buffer.from([1, 2, 3, 4]));
    const client = {
      ...terminalHandoffTestClient(),
      listProjects: async () => ({ projects: [{ id: 'asset-project', workingDir: external }] }),
      listGezels: async () => ({ gezels: [] }),
      listTasks: async () => ({ tasks: [] }),
      getConfig: async () => ({}),
    } as unknown as GezelClient;
    await captureFinalState({
      client,
      trialHome: join(root, 'home'),
      runDir: join(root, 'run'),
      log: () => {},
    });
    expect(
      await readFile(join(root, 'run', 'workspace', 'asset-project', '.artifacts', 'model.glb')),
    ).toEqual(Buffer.from([1, 2, 3, 4]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe('eval run directory resolution', () => {
  it('anchors relative paths to the repository instead of the eval package cwd', () => {
    expect(resolveEvalRunsDir('evals/runs/treatment')).toBe(
      join(repoRoot(), 'evals/runs/treatment'),
    );
  });

  it('leaves absolute paths unchanged', () => {
    const absolute = join(tmpdir(), 'gezel-eval-treatment');
    expect(resolveEvalRunsDir(absolute)).toBe(absolute);
  });
});

describe('model warm failure classification', () => {
  it('records an aborted warm-up as an operator interruption', () => {
    const controller = new AbortController();
    controller.abort();

    expect(modelWarmFailure(new Error('The operation was aborted'), controller.signal)).toEqual({
      reason: 'interrupted (SIGINT/SIGTERM); cleanup ran',
      failureMode: 'interrupted',
    });
  });

  it('keeps genuine warm-up failures classified as spawn errors', () => {
    expect(modelWarmFailure(new Error('checksum mismatch'))).toEqual({
      reason: 'model warm failed: checksum mismatch',
      failureMode: 'spawn-error',
    });
  });
});

describe('hard-ceiling progress anchoring', () => {
  it('lets bounded artifact scenarios reject activity-only extensions', () => {
    expect(usesDeliverableAnchoredCeiling({ hardCeilingProgress: 'deliverable' })).toBe(true);
    expect(usesDeliverableAnchoredCeiling({ hardCeilingProgress: 'activity' })).toBe(false);
  });

  it('retains deliverable anchoring for runtime-repair scenarios', () => {
    expect(usesDeliverableAnchoredCeiling({ repairPolicy: 'runtime' })).toBe(true);
  });
});

describe('completed repair-action snapshots', () => {
  it('counts committed successful file-mutation turns, not calls, failures, or reads', () => {
    const snapshot = completedRepairActionSnapshot(
      {
        messages: [
          { role: 'user', toolCalls: [{ name: 'write_file', success: true }] },
          { role: 'assistant', toolCalls: [{ name: 'read_file', success: true }] },
          { role: 'assistant', toolCalls: [{ name: 'replace_in_file', success: false }] },
          {
            role: 'assistant',
            toolCalls: [
              { name: 'replace_lines', success: false },
              { name: 'write_file', success: true },
            ],
          },
          { role: 'assistant', toolCalls: [{ name: 'apply_patch', success: true }] },
        ],
      },
      false,
    );

    expect(snapshot).toEqual({ completedMutationTurns: 2, completedTurns: 4, inflight: false });
  });

  // INCIDENT: this counter is the SECOND arm of `advanceEscalationState` —
  // the one that recognizes a repair whose resulting bytes are identical.
  // It matched bare gezel-mcp names only, so it read zero for the whole of
  // every anthropic-cli trial, where the same tools arrive as
  // `mcp__gezel__append_to_file` and the model also edits with its own
  // built-in `Write`/`Edit`. With the failure text frozen too, the ladder
  // could never leave attempt 1: craftbook-author-fanout x
  // claude-sonnet-4-6 got ONE repair message at 19:28:06, worked for
  // 17 more minutes (9 namespaced appends, 5 `Write`s), was never nudged
  // again, and died reporting "(retry-loop nudge was sent and ignored)".
  it('sees mutations however the provider spells them', () => {
    expect(
      completedRepairActionSnapshot({
        messages: [
          { role: 'assistant', toolCalls: [{ name: 'mcp__gezel__append_to_file', success: true }] },
          { role: 'assistant', toolCalls: [{ name: 'Write', success: true }] },
          { role: 'assistant', toolCalls: [{ name: 'Edit', success: true }] },
          { role: 'assistant', toolCalls: [{ name: 'Read', success: true }] },
          { role: 'assistant', toolCalls: [{ name: 'mcp__gezel__read_file', success: true }] },
        ],
      }),
    ).toEqual({ completedMutationTurns: 3, completedTurns: 5, inflight: false });
  });

  it('carries the live in-flight bit separately from committed action count', () => {
    expect(
      completedRepairActionSnapshot(
        {
          messages: [{ role: 'assistant', toolCalls: [{ name: 'append_to_file', success: true }] }],
        },
        true,
      ),
    ).toEqual({ completedMutationTurns: 1, completedTurns: 1, inflight: true });
  });
});

describe('runaway session safety cap', () => {
  it('fails an unbounded active-session fanout instead of counting it as progress forever', () => {
    expect(runawaySessionFailure(63)).toBeNull();
    expect(runawaySessionFailure(64)).toMatchObject({
      failureMode: 'model-stuck',
      reason: expect.stringContaining('64 active chat sessions'),
    });
  });
});

describe('scenario terminal failure handoff', () => {
  it('preserves the explicit user simulation policy after a controlled restart', async () => {
    const seen: Array<EvalContext['userSimulation']> = [];
    await pollUntilDone(
      {
        id: 'qualification-restart',
        description: 'test',
        prompt: 'test',
        restartWhen: async (ctx) => {
          seen.push(ctx.userSimulation);
          return true;
        },
        successCheck: async (ctx) => {
          seen.push(ctx.userSimulation);
          return { done: true, success: true, reason: 'observed' };
        },
      },
      {
        client: terminalHandoffTestClient(),
        meesterId: 'meester',
        userSimulation: 'scripted',
        restartDaemon: async () => terminalHandoffTestClient(),
        log: vi.fn(),
        pollIntervalMs: 10,
        maxDurationMs: 60000,
        hardProgressTimeoutMs: 60000,
        softProgressTimeoutMs: 60000,
      },
    );
    expect(seen).toEqual(['scripted', 'scripted']);
  });
  it('reconnects the stable eval context after the one-shot daemon restart predicate matches', async () => {
    const firstClient = terminalHandoffTestClient();
    const restartedClient = terminalHandoffTestClient();
    const restartDaemon = vi.fn(async () => restartedClient);
    const clientsSeen: GezelClient[] = [];
    const scenario: EvalScenario = {
      id: 'restart-exercise-test',
      description: 'test',
      prompt: 'test',
      restartWhen: async (ctx) => {
        clientsSeen.push(ctx.client);
        return true;
      },
      successCheck: async (ctx) => {
        clientsSeen.push(ctx.client);
        return { done: true, success: true, reason: 'resumed after restart' };
      },
    };

    const verdict = await pollUntilDone(scenario, {
      client: firstClient,
      meesterId: 'meester',
      log: vi.fn(),
      pollIntervalMs: 10,
      maxDurationMs: 60_000,
      hardProgressTimeoutMs: 60_000,
      softProgressTimeoutMs: 60_000,
      restartDaemon,
    });

    expect(restartDaemon).toHaveBeenCalledOnce();
    expect(clientsSeen).toEqual([firstClient, restartedClient]);
    expect(verdict).toMatchObject({ success: true, reason: 'resumed after restart' });
  });

  it('leaves aborted-session repair to the runtime while preserving the hard watchdog', async () => {
    const client = terminalHandoffTestClient();
    vi.mocked(client.listChatSessions).mockResolvedValue({
      sessions: [
        {
          id: 'worker-session',
          gezelId: 'worker',
          projectId: 'project',
          lastTurnError: 'The prior turn aborted',
        },
      ],
    } as Awaited<ReturnType<GezelClient['listChatSessions']>>);
    client.listInflightTurns = vi.fn().mockResolvedValue({ inflight: [] });
    client.sendChatMessage = vi.fn();
    client.messageGezel = vi.fn();
    const verdict = await pollUntilDone(
      {
        id: 'runtime-repair-test',
        description: 'Observe a real workflow',
        prompt: 'Create a document',
        repairPolicy: 'runtime',
        successCheck: async () => ({ done: false }),
      },
      {
        client,
        meesterId: 'meester',
        log: vi.fn(),
        pollIntervalMs: 10,
        maxDurationMs: 60_000,
        hardProgressTimeoutMs: 1,
        softProgressTimeoutMs: 60_000,
      },
    );
    expect(verdict.failureMode).toBe('model-stuck');
    expect(client.sendChatMessage).not.toHaveBeenCalled();
    expect(client.messageGezel).not.toHaveBeenCalled();
  });

  it('ends immediately with the latest sniff when a bounded helper exhausts', async () => {
    const logs: string[] = [];
    let checks = 0;
    const scenario: EvalScenario = {
      id: 'terminal-handoff-test',
      description: 'test',
      prompt: 'test',
      successCheck: async (ctx) => {
        checks += 1;
        ctx.recordSniff?.({
          key: 'source-check',
          score: 2,
          bytes: 3023,
          failReason: 'same assertion failure',
          repairFilePath: 'src/machine.ts',
        });
        ctx.requestTerminalFailure?.({
          reason: 'repair-exhausted: four checked revisions missed the same assertion',
          failureMode: 'model-stuck',
        });
        return { done: false };
      },
    };

    const verdict = await pollUntilDone(scenario, {
      client: terminalHandoffTestClient(),
      meesterId: 'meester',
      log: (line) => logs.push(line),
      pollIntervalMs: 5_000,
      maxDurationMs: 60_000,
      hardProgressTimeoutMs: 60_000,
      softProgressTimeoutMs: 60_000,
    });

    expect(checks).toBe(1);
    expect(verdict).toEqual({
      success: false,
      reason: 'repair-exhausted: four checked revisions missed the same assertion',
      failureMode: 'model-stuck',
      finalSniff: {
        key: 'source-check',
        score: 2,
        bytes: 3023,
        failReason: 'same assertion failure',
        repairFilePath: 'src/machine.ts',
      },
    });
    expect(logs.join('\n')).toContain('terminal (scenario handoff)');
  });

  it('carries the stall shape into the hard-watchdog reason, not a hard-coded phrase', async () => {
    // Proves the wiring, not just the helper: a hard kill with a live soft
    // clock must still read "busy". The idle branch needs 60s of wall-clock
    // to reach through the loop, so its wording is covered by hardStallShape.
    const logs: string[] = [];
    const scenario: EvalScenario = {
      id: 'hard-stall-shape-test',
      description: 'test',
      prompt: 'test',
      successCheck: async () => ({ done: false }),
    };

    const verdict = await pollUntilDone(scenario, {
      client: terminalHandoffTestClient(),
      meesterId: 'meester',
      log: (line) => logs.push(line),
      pollIntervalMs: 10,
      maxDurationMs: 60_000,
      hardProgressTimeoutMs: 1,
      softProgressTimeoutMs: 60_000,
    });

    expect(verdict.failureMode).toBe('model-stuck');
    expect(verdict.reason).toContain('model busy but not delivering');
    // No recovery was dispatched, so the reason must not accuse one.
    expect(verdict.reason).not.toContain('poisoned-session repair');
    expect(logs.join('\n')).toContain('no-progress (hard)');
  });

  it('lets a same-poll scenario success win over an earlier helper request', async () => {
    const scenario: EvalScenario = {
      id: 'terminal-handoff-success-test',
      description: 'test',
      prompt: 'test',
      successCheck: async (ctx) => {
        ctx.requestTerminalFailure?.({
          reason: 'stale repair exhaustion',
          failureMode: 'model-stuck',
        });
        return { done: true, success: true, reason: 'gate closed on final check' };
      },
    };

    await expect(
      pollUntilDone(scenario, {
        client: terminalHandoffTestClient(),
        meesterId: 'meester',
        log: vi.fn(),
        pollIntervalMs: 5_000,
        maxDurationMs: 60_000,
        hardProgressTimeoutMs: 60_000,
        softProgressTimeoutMs: 60_000,
      }),
    ).resolves.toEqual({
      success: true,
      reason: 'gate closed on final check',
      failureMode: undefined,
    });
  });

  it('gives a same-poll context overflow precedence over model exhaustion', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-terminal-handoff-'));
    const daemonLogPath = join(dir, 'daemon.log');
    await writeFile(
      daemonLogPath,
      'request (9,999 tokens) exceeds the available context size (8,192 tokens)\n',
    );
    const scenario: EvalScenario = {
      id: 'terminal-handoff-infra-test',
      description: 'test',
      prompt: 'test',
      successCheck: async (ctx) => {
        ctx.requestTerminalFailure?.({
          reason: 'repair exhausted',
          failureMode: 'model-stuck',
        });
        return { done: false };
      },
    };

    try {
      const verdict = await pollUntilDone(scenario, {
        client: terminalHandoffTestClient(),
        meesterId: 'meester',
        log: vi.fn(),
        pollIntervalMs: 5_000,
        maxDurationMs: 60_000,
        hardProgressTimeoutMs: 60_000,
        softProgressTimeoutMs: 60_000,
        daemonLogPath,
      });
      expect(verdict).toMatchObject({
        success: false,
        failureMode: 'context-overflow',
        reason: 'context overflow: 9,999 tokens needed but only 8,192 available',
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('behaviorEnvForTrial', () => {
  it('is empty when no overrides are set', () => {
    expect(behaviorEnvForTrial({})).toEqual({});
  });

  it('maps forceBehaviors to GEZEL_FORCE_BEHAVIORS (comma-joined)', () => {
    expect(behaviorEnvForTrial({ forceBehaviors: ['tools.gezels-as-roles'] })).toEqual({
      GEZEL_FORCE_BEHAVIORS: 'tools.gezels-as-roles',
    });
    expect(behaviorEnvForTrial({ forceBehaviors: ['a', 'b'] }).GEZEL_FORCE_BEHAVIORS).toBe('a,b');
  });

  it('maps removeBehaviors to GEZEL_REMOVE_BEHAVIORS', () => {
    expect(behaviorEnvForTrial({ removeBehaviors: ['x'] })).toEqual({
      GEZEL_REMOVE_BEHAVIORS: 'x',
    });
  });
});

describe('evalDaemonEnvForTrial', () => {
  it('disables post-turn memory extraction AND capability-floor routing for eval daemons', () => {
    // Routing is pinned off even when the operator's shell turned it on: a
    // trial home links several models (chat + image + enrich), so routing
    // would swap craftbook worker steps off the model under evaluation.
    expect(evalDaemonEnvForTrial({})).toEqual({
      GEZEL_DISABLE_MEMORY_EXTRACTION: '1',
      GEZEL_DISABLE_EMBEDDINGS: '1',
      GEZEL_MODEL_ROUTING: 'off',
      GEZEL_EVAL_REUSE_PREPARED_CONNECTOR_CORPORA: '1',
    });
  });

  it('leaves memory extraction on only for a scenario that measures it', () => {
    expect(evalDaemonEnvForTrial({ memoryExtraction: true })).not.toHaveProperty(
      'GEZEL_DISABLE_MEMORY_EXTRACTION',
    );
  });

  it('enables embeddings only for a dedicated retrieval scenario', () => {
    const env = evalDaemonEnvForTrial({ enableEmbeddings: true });
    expect(env).not.toHaveProperty('GEZEL_DISABLE_EMBEDDINGS');
    expect(env).toHaveProperty('GEZEL_KNOWLEDGE_PREWARM_TIMEOUT_MS', '30000');
  });

  it('enableModelRouting opts in (a dedicated routing eval)', () => {
    expect(evalDaemonEnvForTrial({ enableModelRouting: true })).toHaveProperty(
      'GEZEL_MODEL_ROUTING',
      'efficiency',
    );
  });

  it('an Efficiency-mode arm lifts the routing pin; every other trial stays off', () => {
    // The env outranks config.modelRouting both ways, so a pin left at `off`
    // would silently run the `--efficiency on` arm at Full power.
    expect(evalDaemonEnvForTrial({ efficiency: 'on' })).toHaveProperty(
      'GEZEL_MODEL_ROUTING',
      'efficiency',
    );
    expect(evalDaemonEnvForTrial({ efficiency: 'off' })).toHaveProperty(
      'GEZEL_MODEL_ROUTING',
      'off',
    );
    expect(evalDaemonEnvForTrial({})).toHaveProperty('GEZEL_MODEL_ROUTING', 'off');
  });

  it('locks only local-engine trials to the provider under test', () => {
    expect(evalDaemonEnvForTrial({ providerLock: 'ds4' })).toHaveProperty(
      'GEZEL_EVAL_PROVIDER_LOCK',
      'ds4',
    );
    expect(evalDaemonEnvForTrial({ providerLock: 'llama-cpp' })).toHaveProperty(
      'GEZEL_EVAL_PROVIDER_LOCK',
      'llama-cpp',
    );
    expect(evalDaemonEnvForTrial({ providerLock: 'copilot' })).not.toHaveProperty(
      'GEZEL_EVAL_PROVIDER_LOCK',
    );
  });

  it('merges launch and behavior overrides', () => {
    expect(
      evalDaemonEnvForTrial({
        launch: { extraEnv: { GEZEL_LLAMA_NUM_CTX: '24576' } },
        forceBehaviors: ['a'],
        removeBehaviors: ['b'],
      }),
    ).toMatchObject({
      GEZEL_DISABLE_MEMORY_EXTRACTION: '1',
      GEZEL_LLAMA_NUM_CTX: '24576',
      GEZEL_FORCE_BEHAVIORS: 'a',
      GEZEL_REMOVE_BEHAVIORS: 'b',
    });
  });

  it('maps craftbookDocFormat to GEZEL_CRAFTBOOK_DOC_FORMAT (the format A/B lever)', () => {
    expect(evalDaemonEnvForTrial({ craftbookDocFormat: 'json' })).toEqual({
      GEZEL_DISABLE_MEMORY_EXTRACTION: '1',
      GEZEL_DISABLE_EMBEDDINGS: '1',
      GEZEL_MODEL_ROUTING: 'off',
      GEZEL_EVAL_REUSE_PREPARED_CONNECTOR_CORPORA: '1',
      GEZEL_CRAFTBOOK_DOC_FORMAT: 'json',
    });
    expect(evalDaemonEnvForTrial({ craftbookDocFormat: 'md' }).GEZEL_CRAFTBOOK_DOC_FORMAT).toBe(
      'md',
    );
    // Unset ⇒ absent, so the daemon falls back to its own default codec.
    expect(evalDaemonEnvForTrial({})).not.toHaveProperty('GEZEL_CRAFTBOOK_DOC_FORMAT');
  });
});

describe('slugifyForDirName', () => {
  it('passes through already-clean ids', () => {
    expect(slugifyForDirName('gemma4-e4b-q4')).toBe('gemma4-e4b-q4');
    expect(slugifyForDirName('gpt-5')).toBe('gpt-5');
  });

  it('collapses dots in version tags', () => {
    // `gpt-5.5` would land as a literal `.` in the path which is
    // legal on every platform but confuses any tooling that splits
    // on `.` to find the trial dir's file extension.
    expect(slugifyForDirName('gpt-5.5')).toBe('gpt-5-5');
    expect(slugifyForDirName('claude-sonnet-4.6')).toBe('claude-sonnet-4-6');
  });

  it('replaces slashes in HF-style ids (org/repo)', () => {
    // Path-safety: `/` would split the trial id into two directory
    // segments — we want a flat dir name.
    expect(slugifyForDirName('meta-llama/Llama-3.1-8B-Instruct')).toBe(
      'meta-llama-llama-3-1-8b-instruct',
    );
  });

  it('lowercases for case-insensitive filesystem stability', () => {
    // Windows is case-insensitive; mixing cases would cause `LS`
    // patterns to merge runs that meant to stay distinct.
    expect(slugifyForDirName('Claude-Opus-4-7')).toBe('claude-opus-4-7');
  });

  it('truncates long ids at 40 chars to stay clear of Windows MAX_PATH', () => {
    const long = 'a-very-long-vendor-prefix-meta-llama-3-1-405b-instruct-fp16';
    const slug = slugifyForDirName(long);
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.startsWith('a-very-long-vendor-prefix')).toBe(true);
  });

  it('replaces internal whitespace and punctuation with single dashes', () => {
    expect(slugifyForDirName('gpt 5.5 turbo')).toBe('gpt-5-5-turbo');
    expect(slugifyForDirName('model@v1:experimental')).toBe('model-v1-experimental');
  });

  it('returns "unknown" rather than an empty slug', () => {
    // Otherwise the trial dir would end up as
    // `tictactoe-openai--2026-...` (double dash, ambiguous to parse).
    expect(slugifyForDirName('')).toBe('unknown');
    expect(slugifyForDirName('/// ')).toBe('unknown');
  });
});

describe('makeTrialId', () => {
  it('omits the provider segment for llama-cpp (back-compat with existing scripts)', () => {
    // The historical run-dir shape was `<scenario>-<ts>-<rand>`. The
    // new format extends that with `-<provider>-<modelSlug>` BUT
    // keeps the old shape for `llama-cpp` so ad-hoc shell scripts
    // grepping `tictactoe-2026-...` keep matching when nothing
    // changed about how they're running trials.
    const id = makeTrialId('tictactoe', 'llama-cpp', 'gemma4-e4b-q4');
    expect(id.startsWith('tictactoe-gemma4-e4b-')).toBe(true);
    expect(id).not.toContain('-llama-cpp-');
  });

  it('encodes the provider for non-default providers', () => {
    const id = makeTrialId('tictactoe', 'openai', 'gpt-5.5');
    expect(id.startsWith('tictactoe-openai-gpt-5-5-')).toBe(true);
  });

  it('encodes provider + model for codex-cli (the canonical new-provider case)', () => {
    const id = makeTrialId('petshop', 'codex-cli', 'gpt-5.5');
    expect(id.startsWith('petshop-codex-cli-gpt-5-5-')).toBe(true);
  });

  it('ends with the ISO timestamp + random suffix so consecutive trials never collide', () => {
    const id = makeTrialId('tictactoe', 'openai', 'gpt-5');
    // Anything after `<scenario>-<provider>-<modelSlug>-` should be
    // the timestamp (digits + dashes) followed by a 4-char random.
    expect(id).toMatch(/-\d{4}-\d{2}-\d{2}t\d{2}-\d{2}-\d{2}-\d+z-[a-z0-9]{4}$/i);
  });

  it('produces distinct ids for back-to-back same-(scenario,provider,model) calls', () => {
    const a = makeTrialId('tictactoe', 'openai', 'gpt-5');
    const b = makeTrialId('tictactoe', 'openai', 'gpt-5');
    // The random suffix guarantees uniqueness even when wall clock
    // resolution loses (rare in Node but possible in tight loops).
    expect(a).not.toBe(b);
  });
});

describe('soft watchdog inflight handling', () => {
  it('does not defer when no turns are inflight', () => {
    expect(shouldDeferSoftWatchdog([])).toBe(false);
    expect(summarizeInflightTurnsForLog([])).toBe('no turns');
  });

  it('defers while any turn is inflight and summarizes the oldest visible turn', () => {
    const inflight = [
      { sessionId: 'bbbbbbbb-2222', gezelId: 'builder', projectId: 'game', elapsedMs: 25_000 },
      { sessionId: 'aaaaaaaa-1111', gezelId: 'voorman', projectId: 'game', elapsedMs: 125_000 },
    ];

    expect(shouldDeferSoftWatchdog(inflight)).toBe(true);
    expect(summarizeInflightTurnsForLog(inflight)).toBe(
      'voorman/aaaaaaaa in game for 125s (+1 more)',
    );
  });

  it('does not defer for only stale inflight turns', () => {
    expect(
      shouldDeferSoftWatchdog([
        { sessionId: 'aaaaaaaa-1111', gezelId: 'voorman', projectId: 'game', elapsedMs: 241_000 },
      ]),
    ).toBe(false);
  });

  it('MLX gets a larger in-flight defer cap than the CUDA/llama-cpp default', () => {
    expect(inflightDeferMsForEngine('mlx')).toBe(20 * 60 * 1000);
    expect(inflightDeferMsForEngine('llama-cpp')).toBe(4 * 60 * 1000);
    expect(inflightDeferMsForEngine(undefined)).toBe(4 * 60 * 1000);
  });

  it('the STALL retry-loop path defers while a slow turn is still streaming', () => {
    // incident-postmortem / qwen3.6-27b-q8, 2026-08-01: failed as "stalled 18m
    // ... 0 re-writes" at 04:23:17 while the engine was 2,275 tokens into a
    // turn at 4.62 t/s that released 1.6s later. One repair turn on a 27B at
    // ~5 t/s legitimately runs 8-11 min, past the 4-min llama-cpp cap.
    const midTurn = [
      {
        sessionId: 'dddddddd-4444',
        gezelId: 'jordan',
        projectId: 'checkout',
        elapsedMs: 8 * 60_000,
      },
    ];
    const base = {
      fastPathTripped: false,
      longPathTripped: false,
      chatterPathTripped: false,
      inflightTurns: midTurn,
      inflightDeferMs: inflightDeferMsForEngine('llama-cpp'),
    };
    expect(shouldDeferRetryLoopForInflight({ ...base, stallPathTripped: true })).toBe(true);
    // The same 8-min turn under the LONG path keeps the old 4-min budget.
    expect(
      shouldDeferRetryLoopForInflight({
        ...base,
        stallPathTripped: false,
        longPathTripped: true,
      }),
    ).toBe(false);
  });

  it('the STALL path keeps waiting on a turn past its budget while it still calls tools', () => {
    // craftbook-author-gate-script / qwen3.8-27b, 2026-10-31: a 100k-token
    // authoring chat and the review step shared one slot, each swap re-read
    // the long context for minutes, and the trial was failed at 17 minutes
    // into a turn whose last tool call was 97s old.
    const longTurn = {
      sessionId: 'cdcdcdcd-8888',
      gezelId: 'narges',
      projectId: 'inventory-health-check',
      elapsedMs: 17 * 60_000,
    };
    const stall = {
      fastPathTripped: false,
      longPathTripped: false,
      stallPathTripped: true,
      chatterPathTripped: false,
      inflightDeferMs: inflightDeferMsForEngine('llama-cpp'),
    };
    expect(
      shouldDeferRetryLoopForInflight({
        ...stall,
        inflightTurns: [{ ...longTurn, lastToolCallAgoMs: 97_000 }],
      }),
    ).toBe(true);
    // No tool call this turn, or none for the whole budget: stalled.
    expect(shouldDeferRetryLoopForInflight({ ...stall, inflightTurns: [longTurn] })).toBe(false);
    expect(
      shouldDeferRetryLoopForInflight({
        ...stall,
        inflightTurns: [{ ...longTurn, lastToolCallAgoMs: 16 * 60_000 }],
      }),
    ).toBe(false);
    // The count-based fast path still fails a looping turn, tool calls or not.
    expect(
      shouldDeferRetryLoopForInflight({
        ...stall,
        fastPathTripped: true,
        inflightTurns: [{ ...longTurn, lastToolCallAgoMs: 5_000 }],
      }),
    ).toBe(false);
    expect(summarizeInflightTurnsForLog([{ ...longTurn, lastToolCallAgoMs: 97_000 }])).toBe(
      'narges/cdcdcdcd in inventory-health-check for 1020s, last tool call 97s ago',
    );
  });

  it('counts only tool calls the running turn made', () => {
    const telemetry = (row: Record<string, unknown>) => ({
      capturedAt: 1_000_000,
      sessions: [{ sessionId: 's1', ...row }] as never,
    });
    const turn = { startedAt: 900_000, toolCalls: 2 };
    expect(
      turnLastToolCallAgoMs(telemetry({ currentTurn: turn, lastToolActivityAt: 940_000 }), 's1'),
    ).toBe(60_000);
    // A call from an earlier turn, no call yet, no turn, another session.
    expect(
      turnLastToolCallAgoMs(telemetry({ currentTurn: turn, lastToolActivityAt: 800_000 }), 's1'),
    ).toBeUndefined();
    expect(
      turnLastToolCallAgoMs(
        telemetry({ currentTurn: { ...turn, toolCalls: 0 }, lastToolActivityAt: 940_000 }),
        's1',
      ),
    ).toBeUndefined();
    expect(
      turnLastToolCallAgoMs(telemetry({ currentTurn: null, lastToolActivityAt: 940_000 }), 's1'),
    ).toBeUndefined();
    expect(
      turnLastToolCallAgoMs(telemetry({ currentTurn: turn, lastToolActivityAt: 940_000 }), 's2'),
    ).toBeUndefined();
  });

  it('never queues a pre-trigger retry-loop nudge behind an active turn', () => {
    expect(shouldDeferRetryLoopNudgeForInflight([])).toBe(false);
    expect(
      shouldDeferRetryLoopNudgeForInflight([
        {
          sessionId: 'aaaaaaaa-1111',
          gezelId: 'researcher',
          projectId: 'knowledge-study',
          elapsedMs: 20 * 60_000,
        },
      ]),
    ).toBe(true);
  });

  it('count-based retry-loop paths never defer for an in-flight turn', () => {
    // FAST and CHATTER carry a count component, so they are throughput-
    // invariant: a model that re-wrote N times without moving the sniff is
    // looping at any decode speed. Deferring them would let a real loop ride.
    const freshTurn = [
      { sessionId: 'eeeeeeee-5555', gezelId: 'priya', projectId: 'orders', elapsedMs: 10_000 },
    ];
    const base = {
      longPathTripped: false,
      stallPathTripped: false,
      inflightTurns: freshTurn,
      inflightDeferMs: inflightDeferMsForEngine('llama-cpp'),
    };
    expect(
      shouldDeferRetryLoopForInflight({
        ...base,
        fastPathTripped: true,
        chatterPathTripped: false,
      }),
    ).toBe(false);
    expect(
      shouldDeferRetryLoopForInflight({
        ...base,
        fastPathTripped: false,
        chatterPathTripped: true,
      }),
    ).toBe(false);
    // A stall that co-trips with a count-based path still fails fast.
    expect(
      shouldDeferRetryLoopForInflight({
        ...base,
        stallPathTripped: true,
        fastPathTripped: true,
        chatterPathTripped: false,
      }),
    ).toBe(false);
  });

  it('the fast path waits on an in-flight turn only while a declared unit is underway', () => {
    const storeRun = [
      { sessionId: 'abababab-7777', gezelId: 'zara', projectId: 'stores', elapsedMs: 9 * 60_000 },
    ];
    const fast = {
      fastPathTripped: true,
      longPathTripped: false,
      stallPathTripped: false,
      chatterPathTripped: false,
      inflightTurns: storeRun,
      inflightDeferMs: inflightDeferMsForEngine('llama-cpp'),
    };
    expect(shouldDeferRetryLoopForInflight({ ...fast, unitsUnderway: true })).toBe(true);
    expect(shouldDeferRetryLoopForInflight(fast)).toBe(false);
    // Bounded by the stall budget, like the stall path.
    expect(
      shouldDeferRetryLoopForInflight({
        ...fast,
        unitsUnderway: true,
        inflightTurns: [{ ...storeRun[0]!, elapsedMs: 20 * 60_000 }],
      }),
    ).toBe(false);
    // Chatter never waits, unit or not.
    expect(
      shouldDeferRetryLoopForInflight({ ...fast, chatterPathTripped: true, unitsUnderway: true }),
    ).toBe(false);
  });

  it('a genuinely wedged turn past the stall budget still fails the trial', () => {
    // The deferral is not unbounded — a turn stuck 20 min is past the 15-min
    // stall budget and the HARD progress watchdog stays the real backstop.
    const wedged = [
      {
        sessionId: 'ffffffff-6666',
        gezelId: 'jordan',
        projectId: 'checkout',
        elapsedMs: 20 * 60_000,
      },
    ];
    expect(
      shouldDeferRetryLoopForInflight({
        fastPathTripped: false,
        longPathTripped: false,
        stallPathTripped: true,
        chatterPathTripped: false,
        inflightTurns: wedged,
        inflightDeferMs: inflightDeferMsForEngine('llama-cpp'),
      }),
    ).toBe(false);
  });

  it('a 10-min MLX prefill still defers under the MLX cap but not the default', () => {
    // gemma4-31b on tool-routing-retrieval: a 45K-token prefill sat mid-turn
    // ~10 min before the first token and was false-killed under the 4-min cap.
    const prefilling = [
      {
        sessionId: 'cccccccc-3333',
        gezelId: 'developer',
        projectId: 'winkelwagen',
        elapsedMs: 602_000,
      },
    ];
    expect(shouldDeferSoftWatchdog(prefilling)).toBe(false); // 4-min default → false-kill
    expect(shouldDeferSoftWatchdog(prefilling, inflightDeferMsForEngine('mlx'))).toBe(true); // 20-min cap → survives
  });
});

describe('poisoned-session recovery', () => {
  it('skips a poisoned session pinned to a task step the task has left', () => {
    const sessions = [
      {
        id: 'finished-sources',
        gezelId: 'chinelo',
        projectId: 'default',
        taskRef: 'default/2',
        stepId: 'sources',
        lastTurnError: 'ramble abort',
        lastActivityAt: '2026-09-24T15:40:00.000Z',
      },
      {
        id: 'active-write',
        gezelId: 'sunil',
        projectId: 'default',
        taskRef: 'default/2',
        stepId: 'write',
        lastTurnError: 'abort',
        lastActivityAt: '2026-09-24T15:39:00.000Z',
      },
      {
        id: 'unlisted-task',
        gezelId: 'rex',
        projectId: 'other',
        taskRef: 'other/1',
        stepId: 'scope',
        lastTurnError: 'abort',
        lastActivityAt: '2026-09-24T15:38:00.000Z',
      },
    ];
    const picked = pickPoisonedSessionsForRecovery(
      sessions,
      'meester',
      new Map([['default/2', 'write']]),
    );
    expect(picked.map((s) => s.sessionId)).toEqual(['active-write', 'unlisted-task']);
    expect(
      pickPoisonedSessionsForRecovery(sessions, 'meester', new Map([['default/2', null]])).map(
        (s) => s.sessionId,
      ),
    ).toEqual(['unlisted-task']);
  });

  it('picks recent non-meester sessions with a last turn error', () => {
    const picked = pickPoisonedSessionsForRecovery(
      [
        {
          id: 'meester-session',
          gezelId: 'meester',
          projectId: 'default',
          lastTurnError: 'abort',
          lastActivityAt: '2026-06-28T10:00:00.000Z',
        },
        {
          id: 'old-builder',
          gezelId: 'builder',
          projectId: 'game',
          lastTurnError: '  old abort  ',
          lastActivityAt: '2026-06-28T10:01:00.000Z',
        },
        {
          id: 'new-builder',
          gezelId: 'builder',
          projectId: 'game',
          lastTurnError: 'new abort',
          lastActivityAt: '2026-06-28T10:03:00.000Z',
        },
        {
          id: 'archived-builder',
          gezelId: 'builder',
          projectId: 'game',
          archived: true,
          lastTurnError: 'archived abort',
          lastActivityAt: '2026-06-28T10:04:00.000Z',
        },
      ],
      'meester',
    );

    expect(picked.map((session) => session.sessionId)).toEqual(['new-builder', 'old-builder']);
    expect(picked[1]?.lastTurnError).toBe('old abort');
  });

  it('prefers the guard teaching text over the user-facing toast', () => {
    // The toast tells a human to "try sending your message again" — advice
    // that re-drives the model into the identical loop. The guard's own
    // warning names the mechanism and the required next action.
    const message = buildPoisonedSessionRecoveryMessage({
      lastTurnError:
        'The model got stuck repeating the same action without making progress, so the turn was stopped. Try sending your message again, or rephrase your request.',
      abortTeaching:
        '[Mac AI] aborting — `replace_lines` was called with these exact arguments 5 times this turn without making progress. Your next message MUST start with a single action-tool call.',
      filePath: 'runlog.md',
      sniff: { key: 'runlog.md', score: 3, bytes: 900, failReason: 'step 2 heading missing' },
    });
    expect(message).toContain('Why the turn was stopped:');
    expect(message).toContain('MUST start with a single action-tool call');
    expect(message).not.toContain('Try sending your message again');
    // Teaching text names replace_lines failing → strategy switches to write_file.
    expect(message).toContain('use `write_file`');
  });

  it('builds a direct edit recovery prompt for line-edit aborts', () => {
    const message = buildPoisonedSessionRecoveryMessage({
      lastTurnError: '`replace_lines` failed 5 times in a row',
      filePath: 'server.mjs',
      sniff: {
        key: 'server.mjs',
        score: 6,
        bytes: 16887,
        failReason: 'contract-test-passes: GET /books pagination.limit is not a number',
      },
    });

    expect(message).toContain('[eval recovery]');
    expect(message).toContain('replace_lines');
    expect(message).toContain('score 6');
    expect(message).toContain('pagination.limit');
    expect(message).toContain('repair `server.mjs`');
    expect(message).toContain('use `write_file`');
    expect(message).toContain('Do not answer only in prose');
  });

  it('prefers a targeted patch when an existing checked file exposes a new validator failure', () => {
    const message = buildPoisonedSessionRecoveryMessage({
      lastTurnError:
        'source edit turn ended without a successful workspace mutation after corrective nudges',
      filePath: 'src/machine.ts',
      sniff: {
        key: 'source-repair',
        score: 2,
        bytes: 3194,
        failReason: "expected 'draft' to be 'pending'",
      },
    });

    expect(message).toContain('smallest targeted repair');
    expect(message).toContain('`replace_in_file` or `replace_lines`');
    expect(message).toContain(
      "Preserve the file's existing public exports, signatures, state shape",
    );
    expect(message).toContain('Do not replace the complete file');
    expect(message).not.toContain('`write_file`');
  });

  it('asks for a rebuild, not a record patch, when the checked file is derived data', () => {
    const message = buildPoisonedSessionRecoveryMessage({
      lastTurnError: '`run_installed_script` failed 5 times in a row',
      filePath: 'out/customers.json',
      sniff: {
        key: 'out/customers.json',
        score: 4,
        bytes: 5105,
        failReason: 'email "zoe.quill@example.com" appears more than once — dedup is missing',
      },
    });

    expect(message).toContain('rebuild `out/customers.json` from its source files');
    expect(message).toContain('Do not hand-patch individual records');
    expect(message).not.toContain('smallest targeted repair');
    expect(message).not.toContain('Do not replace the complete file');
    expect(message).not.toContain('targeted workspace edit');
  });

  it('uses a complete write when the named target is missing despite healthy scenario bytes', () => {
    // `bytes` is the SCENARIO's total, not this file's. schema-migration had
    // bytes=3088 from deliverables it HAD written while `tests/migrate.test.ts`
    // did not exist; the patch branch then sent every repair turn at a file
    // that could not be read or patched into being.
    const message = buildPoisonedSessionRecoveryMessage({
      lastTurnError: '`read_file` failed 5 times in a row',
      filePath: 'tests/migrate.test.ts',
      sniff: {
        key: 'source-repair',
        score: 4,
        bytes: 3088,
        failReason: 'tests/migrate.test.ts not present yet',
      },
    });

    expect(message).toContain('use `write_file` to write a complete corrected version');
    expect(message).not.toContain('smallest targeted repair');
    expect(message).not.toContain('Do not replace the complete file');
  });

  it('still prefers a targeted patch when the failure is about content, not absence', () => {
    expect(sniffReportsMissingTarget('src/machine.ts', "expected 'draft' to be 'pending'")).toBe(
      false,
    );
    // A gate-id list names gates, not files — inferring a path would guess.
    expect(sniffReportsMissingTarget('src/machine.ts', 'missing=[tests-present, tsc-clean]')).toBe(
      false,
    );
  });

  it('uses a complete write when the checked file is missing', () => {
    const message = buildPoisonedSessionRecoveryMessage({
      lastTurnError: 'deliverable file was not found',
      filePath: 'src/new-module.ts',
      sniff: { key: 'source-repair', score: 0, bytes: 0, failReason: 'missing deliverable' },
    });

    expect(message).toContain('use `write_file` to write a complete corrected version');
    expect(message).not.toContain('smallest targeted repair');
  });

  it('builds a task-graph recovery prompt for ungated plan steps', () => {
    const failReason =
      'draft plan-eval/1 has ungated build steps: implement, design-ui-ux-and-wireframe';
    const line = taskGraphPoisonedSessionRecoveryLine(failReason);
    const message = buildPoisonedSessionRecoveryMessage({
      lastTurnError: 'The model failed tool calls 5 times in a row',
      sniff: {
        key: 'task-graph.md',
        score: 4,
        bytes: 1770,
        failReason,
      },
    });

    expect(line).toContain('task-graph repair');
    expect(line).toContain(
      'set_step_deliverable({ task: "plan-eval/1", stepId: "implement", path: "index.html", kind: "html-page" })',
    );
    expect(line).toContain(
      'set_step_deliverable({ task: "plan-eval/1", stepId: "design-ui-ux-and-wireframe", path: "index.html", kind: "html-page" })',
    );
    expect(message).toContain('Do not call `set_task_status`');
    expect(message).not.toContain('workspace deliverable');
    expect(message).not.toContain('write_file` for recovery');
  });

  it('infers a concrete recovery file from generic scenario fail reasons', () => {
    expect(recoveryFilePathForSniff({ key: 'constrained-comms' })).toBe('customer-notice.md');
    expect(recoveryFilePathForSniff({ key: 'data-wrangle' })).toBe('out/customers.json');
    expect(
      recoveryFilePathForSniff({
        key: 'bookstore',
        failReason: 'contract-test-passes: contract-test.mjs builds fetch URLs with an empty port',
      }),
    ).toBe('contract-test.mjs');
    expect(
      recoveryFilePathForSniff({
        key: 'bookstore',
        failReason: 'contract-test-passes: evaluator smoke failed: GET /books?limit=2 got 5',
      }),
    ).toBe('server.mjs');
    expect(
      recoveryFilePathForSniff({
        key: 'bookstore',
        failReason: 'auth-on-mutations: bearerAuth missing on POST /books',
      }),
    ).toBe('openapi.yaml');
  });

  it('prefers an explicit directory-qualified repair file over scenario and reason inference', () => {
    expect(
      recoveryFilePathForSniff({
        key: 'bookstore',
        failReason: 'auth-on-mutations: bearerAuth is missing from openapi.yaml',
        repairFilePath: 'src/store.ts',
      }),
    ).toBe('src/store.ts');
  });

  it('rejects an unsafe explicit repair file before using the existing safe fallback', () => {
    expect(
      recoveryFilePathForSniff({
        key: 'symptom-debug',
        repairFilePath: '../outside.ts',
      }),
    ).toBe('lib/paginate.mjs');
  });

  it('distinguishes a stale first poison from an abort after recovery', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const first = {
      sessionId: 'builder-session',
      gezelId: 'builder',
      projectId: 'game',
      lastTurnError: 'direct file-work turn ended without a mutation',
    };

    tracker.markAttempted(first);
    expect(tracker.observe([first])).toEqual([]); // stale error immediately after dispatch
    expect(tracker.observe([])).toEqual([]); // recovery turn cleared the poison

    const second = { ...first, lastTurnError: 'source edit turn aborted after repair' };
    expect(tracker.observe([second])).toEqual([second]);
  });

  it('detects a changed second abort even when it happens between polling intervals', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const first = {
      sessionId: 'builder-session',
      gezelId: 'builder',
      projectId: 'game',
      lastTurnError: 'first abort',
    };
    tracker.markAttempted(first);

    expect(tracker.observe([{ ...first, lastTurnError: 'second abort' }])).toHaveLength(1);
  });

  it('detects an identical symptom-repair abort from newer session activity', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const first = {
      sessionId: 'builder-session',
      gezelId: 'builder',
      projectId: 'game',
      lastTurnError: 'source edit turn ended without a mutation',
      lastActivityAt: '2026-07-10T15:45:14.000Z',
    };
    const checkpoint = { score: 1, bytes: 1193 };
    tracker.markAttempted(first, checkpoint);

    // The HTTP dispatch accepts immediately and the recovery can fail with
    // exactly the same stable provider message. The later session timestamp
    // distinguishes that new turn from the stale poison; the poller's
    // in-flight snapshot decides whether it is safe to terminate yet.
    expect(
      tracker.observe([{ ...first, lastActivityAt: '2026-07-10T15:45:33.860Z' }], checkpoint),
    ).toHaveLength(1);
  });

  it('re-arms schema-style phased repair after strictly higher checked progress', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const first = {
      sessionId: 'builder-session',
      gezelId: 'builder',
      projectId: 'migration',
      lastTurnError: 'source edit turn ended without a mutation',
    };

    const typesCheckpoint = {
      score: 1,
      bytes: 2746,
      failReason: 'types contract still uses the legacy shape',
    };
    const storeCheckpoint = {
      score: 2,
      bytes: 2564,
      failReason: 'store contract still uses the legacy shape',
    };
    tracker.markAttempted(first, typesCheckpoint);
    expect(tracker.observe([first], typesCheckpoint)).toEqual([]); // stale first poison

    // The recovery landed a validated gate and moved the task to its next
    // phase. Even an identical provider error now gets one recovery at the
    // new checkpoint rather than terminating the whole multi-file task.
    expect(tracker.observe([{ ...first }], storeCheckpoint)).toEqual([]);
    expect(tracker.hasAttempted(first.sessionId)).toBe(false);

    tracker.markAttempted(first, storeCheckpoint);
    expect(tracker.observe([], storeCheckpoint)).toEqual([]); // second recovery cleared it
    expect(tracker.observe([first], storeCheckpoint)).toEqual([first]); // bounded without progress
  });

  it('re-arms after symptom-style checked progress rises despite a larger failing rewrite', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const first = {
      sessionId: 'debugger-session',
      gezelId: 'debugger',
      projectId: 'pagination',
      lastTurnError: 'source edit turn ended without a mutation',
    };
    const boundaryFailure = {
      score: 1,
      bytes: 1193,
      failReason: 'acceptance CASE 3 expected a4 got a5',
    };
    tracker.markAttempted(first, boundaryFailure);

    expect(
      tracker.observe([first], {
        score: 2,
        bytes: 2416,
        failReason: 'acceptance script now crashes in the exported function',
      }),
    ).toEqual([]);
    expect(tracker.hasAttempted(first.sessionId)).toBe(false);
  });

  it('re-arms once for same-score semantic progress, then caps the checkpoint', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const first = {
      sessionId: 'builder-session',
      gezelId: 'builder',
      projectId: 'state-machine',
      lastTurnError: 'source edit turn ended without a mutation',
    };
    const firstFailure = {
      score: 2,
      bytes: 3194,
      failReason: "expected 'draft' to be 'pending' 3ms",
    };
    const nextFailure = {
      score: 2,
      bytes: 2074,
      failReason: 'm.send is not a function 2ms',
    };

    tracker.markAttempted(first, firstFailure);
    expect(tracker.observe([], firstFailure)).toEqual([]);
    expect(tracker.observe([first], nextFailure)).toEqual([]);
    expect(tracker.hasAttempted(first.sessionId)).toBe(false);

    tracker.markAttempted(first, nextFailure); // second and final recovery at score 2
    expect(tracker.observe([], nextFailure)).toEqual([]);
    expect(
      tracker.observe([first], {
        score: 2,
        bytes: 2300,
        failReason: 'history entries have the wrong shape',
      }),
    ).toEqual([first]);
    expect(tracker.hasAttempted(first.sessionId)).toBe(true);
  });

  it('names a flat soft clock as an idle engine, not a busy model', () => {
    // The wild-caught case: conflict-synthesis / qwen3.6-27b-q8 idled 722s
    // after an unanswered repair turn and was reported as "model busy".
    expect(hardStallShape(722_000)).toBe('engine idle — no token stream or slot update for 722s');
    expect(hardStallShape(60_000)).toMatch(/^engine idle/);
  });

  it('still names a moving soft clock as a busy model', () => {
    expect(hardStallShape(0)).toBe('model busy but not delivering');
    expect(hardStallShape(59_999)).toBe('model busy but not delivering');
  });

  it('never calls a recovery silent while its turn is in flight, however slow', () => {
    const pending = [{ sessionId: 'researcher-session', gezelId: 'tamsin', ageMs: 600_000 }];
    // A 27B model at ~5 t/s legitimately holds the slot for minutes. Age
    // alone must not convict it — only the absence of an in-flight turn.
    expect(
      selectSilentRecoveries(pending, [
        { sessionId: 'researcher-session', elapsedMs: 600_000 } as never,
      ]),
    ).toEqual([]);
    expect(
      selectSilentRecoveries(pending, [{ sessionId: 'other-session', elapsedMs: 10 } as never]),
    ).toEqual(pending);
  });

  it('summarizes silent recoveries for the log and the failure reason', () => {
    expect(summarizeSilentRecoveries([])).toBeNull();
    expect(
      summarizeSilentRecoveries([
        { sessionId: '32be03fd-aaaa-bbbb', gezelId: 'tamsin', ageMs: 890_000 },
        { sessionId: 'deadbeef-cccc', gezelId: 'nils', ageMs: 130_500 },
      ]),
    ).toBe('tamsin/32be03fd (890s ago), nils/deadbeef (131s ago)');
  });

  it('reports a dispatched recovery that never drew a response, after the grace period', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const session = {
      sessionId: 'researcher-session',
      gezelId: 'tamsin',
      projectId: 'skylark-launch-synthesis',
      lastTurnError: 'turn aborted',
    };
    const dispatchedAt = 1_000_000;
    tracker.markAttempted(session, undefined, dispatchedAt);

    // Inside the grace window a silent session is not yet suspicious.
    expect(tracker.unconfirmedRecoveries(dispatchedAt + 60_000)).toEqual([]);

    const unconfirmed = tracker.unconfirmedRecoveries(dispatchedAt + 180_000);
    expect(unconfirmed).toHaveLength(1);
    expect(unconfirmed[0]).toMatchObject({
      sessionId: 'researcher-session',
      gezelId: 'tamsin',
      ageMs: 180_000,
    });
  });

  it('stops reporting a recovery once real progress confirms it landed', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const session = {
      sessionId: 'researcher-session',
      gezelId: 'tamsin',
      projectId: 'skylark-launch-synthesis',
      lastTurnError: 'turn aborted',
    };
    const dispatchedAt = 1_000_000;
    tracker.markAttempted(session, undefined, dispatchedAt);
    tracker.confirmResponded();

    expect(tracker.unconfirmedRecoveries(dispatchedAt + 600_000)).toEqual([]);
  });

  it('does not re-arm same-score recovery for byte-only churn', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const first = {
      sessionId: 'builder-session',
      gezelId: 'builder',
      projectId: 'service',
      lastTurnError: 'first abort',
    };
    const checkpoint = { score: 2, bytes: 2000, failReason: 'same validator failure' };
    tracker.markAttempted(first, checkpoint);
    expect(tracker.observe([], checkpoint)).toEqual([]);
    expect(tracker.observe([first], { ...checkpoint, bytes: 2400 })).toEqual([first]);
  });

  it('does not re-arm same-score recovery for failure-only or timing-only churn', () => {
    const first = {
      sessionId: 'builder-session',
      gezelId: 'builder',
      projectId: 'service',
      lastTurnError: 'first abort',
    };

    const failureOnly = new PoisonedSessionRecoveryTracker();
    const checkpoint = { score: 2, bytes: 2000, failReason: 'first concrete failure 3ms' };
    failureOnly.markAttempted(first, checkpoint);
    expect(failureOnly.observe([], checkpoint)).toEqual([]);
    expect(
      failureOnly.observe([first], { ...checkpoint, failReason: 'different concrete failure 2ms' }),
    ).toEqual([first]);

    const timingOnly = new PoisonedSessionRecoveryTracker();
    timingOnly.markAttempted(first, checkpoint);
    expect(timingOnly.observe([], checkpoint)).toEqual([]);
    expect(
      timingOnly.observe([first], {
        ...checkpoint,
        bytes: 2100,
        failReason: 'first concrete failure 9ms',
      }),
    ).toEqual([first]);
    expect(poisonedRecoveryFailureFingerprint('first concrete failure 3ms')).toBe(
      poisonedRecoveryFailureFingerprint('first concrete failure 9ms'),
    );
  });

  it('does not re-arm after score regression even when bytes and failure change', () => {
    const tracker = new PoisonedSessionRecoveryTracker();
    const first = {
      sessionId: 'builder-session',
      gezelId: 'builder',
      projectId: 'service',
      lastTurnError: 'first abort',
    };
    const checkpoint = { score: 2, bytes: 2000, failReason: 'first failure' };
    tracker.markAttempted(first, checkpoint);
    expect(tracker.observe([], checkpoint)).toEqual([]);
    expect(
      tracker.observe([first], { score: 1, bytes: 2500, failReason: 'regressed failure' }),
    ).toEqual([first]);
  });

  it('dispatches poison recovery only with a reliable idle-session snapshot', () => {
    expect(canDispatchPoisonedSessionRecovery(null, 'builder-session')).toBe(false);
    expect(
      canDispatchPoisonedSessionRecovery(
        [
          {
            sessionId: 'builder-session',
            gezelId: 'builder',
            projectId: 'game',
            elapsedMs: 10 * 60_000,
          },
        ],
        'builder-session',
      ),
    ).toBe(false);
    expect(
      canDispatchPoisonedSessionRecovery(
        [
          {
            sessionId: 'other-session',
            gezelId: 'reviewer',
            projectId: 'game',
            elapsedMs: 500,
          },
        ],
        'builder-session',
      ),
    ).toBe(true);
  });

  it('classifies a repeated recovery abort as a clear model-stuck failure', () => {
    const failure = repeatedPoisonedSessionFailure({
      sessionId: 'bbbbbbbb-2222',
      gezelId: 'theo',
      projectId: 'pagination-service',
      lastTurnError: 'source edit turn ended without a successful workspace mutation',
    });

    expect(failure.failureMode).toBe('model-stuck');
    expect(failure.reason).toContain('repair-aborted: theo/bbbbbbbb');
    expect(failure.reason).toContain(
      'exhausted its bounded automatic recovery allowance at the current checked progress',
    );
  });
});

describe('re-engage nudge state', () => {
  it('holds generic interventions for one response window after a repair lands', () => {
    const deliveredAt = 10_000;
    expect(isHarnessInterventionSettling(deliveredAt, deliveredAt + 60_000)).toBe(true);
    expect(isHarnessInterventionSettling(deliveredAt, deliveredAt + 120_000)).toBe(false);
    expect(isHarnessInterventionSettling(null, deliveredAt)).toBe(false);
  });

  it('gives the harness-dispatched target one bounded hard-watchdog completion window', () => {
    const deliveredAt = 1_000;
    const inflight = [
      {
        sessionId: 'repair-session',
        gezelId: 'jordan',
        projectId: 'checkout',
        elapsedMs: 9 * 60_000,
      },
    ];

    expect(
      shouldDeferHardWatchdogForReEngage({
        deliveredAt,
        targetGezelId: 'jordan',
        inflightTurns: inflight,
        now: deliveredAt + 9 * 60_000,
      }),
    ).toBe(true);
    expect(
      shouldDeferHardWatchdogForReEngage({
        deliveredAt,
        targetGezelId: 'someone-else',
        inflightTurns: inflight,
        now: deliveredAt + 9 * 60_000,
      }),
    ).toBe(false);
    expect(
      shouldDeferHardWatchdogForReEngage({
        deliveredAt,
        targetGezelId: 'jordan',
        inflightTurns: inflight,
        now: deliveredAt + 15 * 60_000,
      }),
    ).toBe(false);
  });

  it('requests a targeted repair when a checked file already exists', () => {
    const nudge = buildReEngageNudge({
      downstream: true,
      sniff: {
        key: 'symptom-debug',
        score: 1,
        bytes: 1193,
        failReason: 'node accept.mjs still failing: CASE 3 expected a4 got a5',
      },
    });

    expect(nudge.filePath).toBe('lib/paginate.mjs');
    expect(nudge.text).toContain('existing checked workspace file');
    expect(nudge.text).toContain('1193 bytes');
    expect(nudge.text).toContain('CASE 3 expected a4 got a5');
    expect(nudge.text).toContain('replace_in_file');
    expect(nudge.text).toContain('Do NOT recreate');
    expect(nudge.text).not.toContain("deliverable hasn't landed");
    expect(nudge.text).not.toContain('creating the actual deliverable');
  });

  it('reserves the create-file directive for a missing or zero-byte deliverable', () => {
    const nudge = buildReEngageNudge({
      downstream: true,
      sniff: { key: 'review.md', score: 0, bytes: 0 },
    });

    expect(nudge.text).toContain("deliverable hasn't landed");
    expect(nudge.text).toContain('write_file');
    expect(nudge.text).toContain('creating the actual deliverable');
  });

  it('never claims a file EXISTS when the driver reported it missing', () => {
    // The bytes belong to a SIBLING deliverable. Reading them as this
    // file's size produced the worst nudge in the harness: it told
    // craftbook-route-multi its out/press-release.md "EXISTS" and to
    // "NOT recreate the file", ten minutes before the trial was failed
    // for never writing out/press-release.md. An instruction the gate
    // makes unsatisfiable — the McKinley Park shape from ADR 0001.
    const nudge = buildReEngageNudge({
      downstream: true,
      sniff: {
        key: 'craftbook-route-multi',
        score: 9,
        bytes: 2005,
        deliverableMissing: true,
        failReason: 'out/press-release.md is 0 bytes, need >= 600',
      },
    });

    expect(nudge.text).not.toContain('Do NOT recreate');
    expect(nudge.text).not.toContain('existing checked workspace file');
    expect(nudge.text).toContain("deliverable hasn't landed");
  });

  it('never fabricates a quoted path when the sniff names no file', () => {
    // The daemon's read-pacing guard lifts the target from a quoted
    // `write_file({ path: "..." })`, so a quoted placeholder became the
    // expected file of a real turn: codemod-sweep's Codebase Analyst was
    // aborted six reads into `enumerate` for not writing
    // `<workspace-relative-file>` (2026-09-18).
    const nudge = buildReEngageNudge({
      downstream: true,
      sniff: { key: 'craftbook-codemod-sweep', score: 11, bytes: 0, deliverableMissing: true },
    });

    expect(nudge.filePath).toBeNull();
    expect(nudge.text).toContain('write_file');
    expect(nudge.text).not.toMatch(/path:\s*["'`]</);
    expect(nudge.text).not.toContain('<workspace-relative-file>');
  });
});

// INCIDENT (craftbook-spreadsheet-model x qwen3.8-flash-next, 2026-09-30):
// with `evaluate` active, the retry-loop nudge chose the builder and went into
// its FIRST `build` session. The edit it prompted was refused
// `stale_task_step`, and the evaluator whose turn it was never heard it.
describe('re-engage target selection', () => {
  const roles = new Map<string, string | null>([
    ['malai', 'Developer'],
    ['maxime', 'Reviewer'],
    ['thalia', 'Analyst'],
  ]);
  const spreadsheetSessions = [
    {
      id: 'thalia-scope',
      gezelId: 'thalia',
      projectId: 'p1',
      taskRef: 'p1/1',
      stepId: 'scope',
      lastActivityAt: '2026-09-30T20:16:56Z',
    },
    {
      id: 'malai-build-1',
      gezelId: 'malai',
      projectId: 'p1',
      taskRef: 'p1/1',
      stepId: 'build',
      lastActivityAt: '2026-09-30T20:33:40Z',
    },
    {
      id: 'maxime-evaluate',
      gezelId: 'maxime',
      projectId: 'p1',
      taskRef: 'p1/1',
      stepId: 'evaluate',
      lastActivityAt: '2026-09-30T20:30:54Z',
    },
  ];
  const evaluateActive = reEngageActiveSteps([
    {
      ref: 'p1/1',
      status: 'active',
      activeStepId: 'evaluate',
      craftbook: {
        steps: [
          { id: 'scope', lastActivatedAt: '2026-09-30T20:13:57Z' },
          { id: 'build', lastActivatedAt: '2026-09-30T20:16:57Z' },
          { id: 'evaluate', lastActivatedAt: '2026-09-30T20:27:47Z' },
        ],
      },
    },
  ]);

  it('prefers the active step session over a more recent developer on a finished step', () => {
    const chosen = chooseReEngageSession(spreadsheetSessions, 'meester', roles, {
      preferWritableRole: true,
      activeSteps: evaluateActive,
    });
    expect(chosen?.id).toBe('maxime-evaluate');
  });

  it('never picks a session bound to a step the task has left', () => {
    const withoutEvaluate = spreadsheetSessions.filter((s) => s.id !== 'maxime-evaluate');
    const unbound = {
      id: 'malai-chat',
      gezelId: 'malai',
      projectId: 'p1',
      lastActivityAt: '2026-09-30T20:00:00Z',
    };
    expect(
      chooseReEngageSession(withoutEvaluate, 'meester', roles, {
        preferWritableRole: true,
        activeSteps: evaluateActive,
      }),
    ).toBeNull();
    // What remains is the older fallback order, never the stale step session.
    expect(
      chooseReEngageSession([...withoutEvaluate, unbound], 'meester', roles, {
        activeSteps: evaluateActive,
      })?.id,
    ).toBe('malai-chat');
  });

  it('skips the previous pass of a re-activated step', () => {
    const buildAgain = reEngageActiveSteps([
      {
        ref: 'p1/1',
        status: 'active',
        activeStepId: 'build',
        craftbook: { steps: [{ id: 'build', lastActivatedAt: '2026-09-30T20:41:38Z' }] },
      },
    ]);
    // The loop-back re-activated `build`; the first pass's session predates it.
    expect(
      chooseReEngageSession(spreadsheetSessions, 'meester', roles, { activeSteps: buildAgain }),
    ).toBeNull();
    const secondPass = {
      id: 'malai-build-2',
      gezelId: 'malai',
      projectId: 'p1',
      taskRef: 'p1/1',
      stepId: 'build',
      lastActivityAt: '2026-09-30T20:42:42Z',
    };
    expect(
      chooseReEngageSession([...spreadsheetSessions, secondPass], 'meester', roles, {
        activeSteps: buildAgain,
      })?.id,
    ).toBe('malai-build-2');
  });

  it('treats every session of a finished task as history', () => {
    const done = reEngageActiveSteps([
      { ref: 'p1/1', status: 'complete', activeStepId: 'evaluate', craftbook: { steps: [] } },
    ]);
    expect(done.get('p1/1')).toBeNull();
    expect(
      chooseReEngageSession(spreadsheetSessions, 'meester', roles, { activeSteps: done }),
    ).toBeNull();
  });

  it('keeps the task-bound, builder-first order when no task listing is available', () => {
    expect(
      chooseReEngageSession(spreadsheetSessions, 'meester', roles, { preferWritableRole: true })
        ?.id,
    ).toBe('malai-build-1');
  });
});

describe('recovery nudge wording', () => {
  const stepTarget = {
    gezelId: 'malai',
    projectId: 'p1',
    role: 'Developer',
    sessionId: '7b9b1d8e-a6cb',
    taskRef: 'p1/1',
  };
  const opts = (log: (m: string) => void) => ({
    meesterId: 'meester',
    fallbackGezelId: 'malai',
    log,
  });

  it('says a send into a mid-turn session was queued, not delivered', async () => {
    const log = vi.fn();
    const client = {
      listInflightTurns: vi.fn().mockResolvedValue({
        inflight: [
          { sessionId: '7b9b1d8e-a6cb', gezelId: 'malai', projectId: 'p1', elapsedMs: 42_000 },
        ],
      }),
      sendToChatSession: vi.fn().mockResolvedValue({ accepted: true, sessionId: '7b9b1d8e-a6cb' }),
    };
    const delivery = await deliverRecoveryNudge(
      client as unknown as GezelClient,
      'nudge',
      stepTarget,
      opts(log),
    );
    expect(delivery).toEqual({ kind: 'queued', sessionId: '7b9b1d8e-a6cb', gezelId: 'malai' });
    expect(client.sendToChatSession).toHaveBeenCalledWith('7b9b1d8e-a6cb', {
      message: 'nudge',
      nudge: true,
    });
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).toContain('queued behind an in-flight turn (42s)');
    expect(line).not.toContain('delivered');
  });

  it('says delivered when the session is idle', async () => {
    const log = vi.fn();
    const client = {
      listInflightTurns: vi.fn().mockResolvedValue({ inflight: [] }),
      sendToChatSession: vi.fn().mockResolvedValue({ accepted: true, sessionId: '7b9b1d8e-a6cb' }),
    };
    await expect(
      deliverRecoveryNudge(client as unknown as GezelClient, 'nudge', stepTarget, opts(log)),
    ).resolves.toEqual({ kind: 'delivered' });
    expect(String(log.mock.calls[0]?.[0])).toContain('recovery nudge delivered into p1/1');
  });

  it("sends a meester fallback nudge into the project of the meester's latest chat", async () => {
    const client = {
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          { gezelId: 'meester', projectId: 'default', lastActivityAt: '2026-12-25T12:00:00Z' },
          { gezelId: 'meester', projectId: 'launch-comms', lastActivityAt: '2026-12-25T12:37:04Z' },
          { gezelId: 'malai', projectId: 'other', lastActivityAt: '2026-12-25T12:40:00Z' },
        ],
      }),
      sendChatMessage: vi.fn().mockResolvedValue({}),
    };
    await deliverRecoveryNudge(client as unknown as GezelClient, 'nudge', null, {
      meesterId: 'meester',
      fallbackGezelId: 'meester',
      log: vi.fn(),
    });
    expect(client.sendChatMessage).toHaveBeenCalledWith('meester', {
      message: 'nudge',
      projectId: 'launch-comms',
    });
  });

  it('falls back to Default when the gezel has no chat, or the listing fails', () => {
    expect(latestSessionProjectId([], 'meester')).toBe('default');
    expect(
      latestSessionProjectId(
        [
          {
            gezelId: 'meester',
            projectId: 'p1',
            lastActivityAt: '2026-12-25T12:00:00Z',
            archived: true,
          },
        ],
        'meester',
      ),
    ).toBe('default');
  });

  it('reports a nudge queued behind an in-flight turn as queued, not ignored', () => {
    const note = recoveryNudgeNote('retry-loop', {
      attempted: true,
      delivery: { kind: 'queued', sessionId: '7b9b1d8e-a6cb', gezelId: 'malai' },
    });
    expect(note).toContain('queued behind an in-flight turn in malai/7b9b1d8e');
    expect(note).not.toContain('ignored');
  });

  it('keeps the delivered and undeliverable wording', () => {
    expect(
      recoveryNudgeNote('re-engage', { attempted: true, delivery: { kind: 'delivered' } }),
    ).toBe(' (re-engage nudge was sent and ignored)');
    expect(recoveryNudgeNote('retry-loop', { attempted: true, delivery: null })).toContain(
      'could not be delivered',
    );
    expect(recoveryNudgeNote('retry-loop', { attempted: false, delivery: null })).toBe('');
  });
});

describe('llamaCppEvalLaunchOverridesForModel', () => {
  it('applies an explicit slot cap without changing small-model tuning or context', () => {
    expect(
      llamaCppEvalLaunchOverridesForModel('qwen3.8-27b-q2', { GEZEL_EVAL_LLAMA_SLOTS: '1' }),
    ).toEqual({
      config: { providerConcurrency: { 'llama-cpp': 1 } },
      summary: 'llama-cpp eval override: concurrency=1, tuning=catalog',
    });
  });

  it.each(['0', '-1', '1.5', '17', 'bad'])('rejects invalid slot cap %s', (value) => {
    expect(() =>
      llamaCppEvalLaunchOverridesForModel('qwen3.8-27b-q2', { GEZEL_EVAL_LLAMA_SLOTS: value }),
    ).toThrow('GEZEL_EVAL_LLAMA_SLOTS');
  });

  it('does not override ordinary runnable local models', () => {
    expect(llamaCppEvalLaunchOverridesForModel('qwen3.6-35b-a3b-q4')).toBeUndefined();
    expect(llamaCppEvalLaunchOverridesForModel('imaginary-119b-q4')).toBeUndefined();
  });

  it('uses catalog size metadata for frontier models not named by the old size allowlist', () => {
    expect(llamaCppEvalLaunchOverridesForModel('qwen3.5-122b-a10b-q4')).toBeDefined();
  });

  it('caps context and concurrency for 120B+ local eval models', () => {
    const actual = llamaCppEvalLaunchOverridesForModel('mistral-medium-3.5-128b-q4');

    expect(actual?.extraEnv).toMatchObject({
      GEZEL_LLAMA_NUM_CTX: '65536',
      GEZEL_LLAMA_STARTUP_TIMEOUT_MS: '900000',
      GEZEL_LLAMA_PRE_FIRST_BYTE_TIMEOUT_MS: '900000',
      GEZEL_CAPACITY_BUDGET_GB: '110',
    });
    expect(actual?.config).toMatchObject({ providerConcurrency: { 'llama-cpp': 1 } });
    // KV precision is decided against the daemon's plan, not pinned by size.
    expect(actual?.config).not.toHaveProperty('llamaCppKvCacheType');
    expect(actual?.fallbackKvCacheType).toBe('q4_0');
    expect(actual?.config).not.toHaveProperty('modelTuning');
    expect(actual?.minTrialTimeoutMs).toBe(60 * 60_000);
    expect(actual?.hardProgressTimeoutMs).toBe(45 * 60_000);
    expect(actual?.summary).toContain('tuning=catalog');
    expect(actual?.summary).toContain('numCtx=65536');
    expect(actual?.summary).toContain('hardProgressTimeout=45m');
    expect(actual?.summary).toContain('minTrialTimeout=60m');
  });
});

describe('activeRuntimeGate', () => {
  const plateauStart = Date.parse('2026-10-17T05:15:48Z');
  const polishTask = (step: Record<string, unknown>, status = 'active') => ({
    ref: 'quarterly-brief/1',
    status,
    activeStepId: 'polish',
    craftbook: {
      id: 'quarterly-brief-assembly',
      name: 'Quarterly Brief Assembly',
      entryStepId: 'draft',
      steps: [{ id: 'polish', name: 'Polish and close', gate: { maxAttempts: 8 }, ...step }],
    },
  });

  it('defers to a gate that rejected inside the plateau with attempts left', () => {
    // nemotron3.5-bolt, 2026-10-17: first polish rejection at 05:21:40.
    const task = polishTask({
      gateAttempts: 1,
      lastGateReject: { at: '2026-10-17T05:21:40Z', messageFingerprint: 'f', message: 'm' },
    });
    expect(activeRuntimeGate([task] as never, plateauStart)).toMatchObject({
      ref: 'quarterly-brief/1',
      stepId: 'polish',
      attempts: 1,
      maxAttempts: 8,
    });
  });

  it('does not defer once the gate budget is spent, the task paused, or the rejection is stale', () => {
    const reject = { messageFingerprint: 'f', message: 'm' };
    const spent = polishTask({
      gateAttempts: 8,
      lastGateReject: { ...reject, at: '2026-10-17T05:21:40Z' },
    });
    const paused = polishTask(
      { gateAttempts: 2, lastGateReject: { ...reject, at: '2026-10-17T05:21:40Z' } },
      'paused',
    );
    const stale = polishTask({
      gateAttempts: 2,
      lastGateReject: { ...reject, at: '2026-10-17T05:10:00Z' },
    });
    expect(activeRuntimeGate([spent, paused, stale] as never, plateauStart)).toBeUndefined();
  });

  it('uses the runtime default budget when the gate sets none', () => {
    const task = polishTask({
      gate: {},
      gateAttempts: GATE_DEFAULT_MAX_ATTEMPTS,
      lastGateReject: { at: '2026-10-17T05:21:40Z', messageFingerprint: 'f', message: 'm' },
    });
    expect(activeRuntimeGate([task] as never, plateauStart)).toBeUndefined();
  });
});

describe('largeModelKvFallback', () => {
  const launch = llamaCppEvalLaunchOverridesForModel('nemotron3.5-super-vl-120b-nvfp4');

  it('leaves KV to the product when its plan admits the full launch window', () => {
    // Nemotron-H attends in 8 of 88 layers: f16 at 65K is 0.5 GiB.
    const models = [{ id: 'nemotron3.5-super-vl-120b-nvfp4', effectiveContextWindow: 65536 }];
    expect(
      largeModelKvFallback({ launch, modelId: 'nemotron3.5-super-vl-120b-nvfp4', models }),
    ).toBeUndefined();
  });

  it('pins q4_0 when the plan clamps the window or cannot admit it at all', () => {
    // Dense attention in all 88 layers: f16 at 65K is 22 GiB.
    const modelId = 'mistral-medium-3.5-128b-q4';
    const largeLaunch = llamaCppEvalLaunchOverridesForModel(modelId);
    expect(
      largeModelKvFallback({
        launch: largeLaunch,
        modelId,
        models: [{ id: modelId, effectiveContextWindow: 32768 }],
      }),
    ).toBe('q4_0');
    expect(
      largeModelKvFallback({
        launch: largeLaunch,
        modelId,
        models: [{ id: modelId, contextSizingStatus: 'insufficient-memory' }],
      }),
    ).toBe('q4_0');
  });

  it('keeps the fallback when the daemon cannot price the model', () => {
    expect(
      largeModelKvFallback({ launch, modelId: 'nemotron3.5-super-vl-120b-nvfp4', models: [] }),
    ).toBe('q4_0');
  });

  it('does nothing for a launch without a fallback', () => {
    expect(
      largeModelKvFallback({ launch: undefined, modelId: 'qwen3.6-35b-a3b-q4', models: [] }),
    ).toBeUndefined();
  });
});

describe('llama.cpp reasoning experiment launch overrides', () => {
  it('authors both factorial levers explicitly in the daemon env', () => {
    expect(
      llamaCppReasoningEvalLaunchOverrides(
        {
          llamaCppReasoningPreserve: false,
          llamaCppReasoningBudgetTokens: 4096,
        },
        'llama-cpp',
      ),
    ).toMatchObject({
      extraEnv: {
        GEZEL_LLAMA_REASONING_PRESERVE: '0',
        GEZEL_LLAMA_REASONING_BUDGET_TOKENS: '4096',
      },
      summary: expect.stringContaining('preserve=false budget=4096'),
    });
  });

  it('refuses invalid budgets and non-llama engines', () => {
    expect(() =>
      llamaCppReasoningEvalLaunchOverrides({ llamaCppReasoningBudgetTokens: 0 }, 'llama-cpp'),
    ).toThrow(/positive safe integer/);
    expect(() =>
      llamaCppReasoningEvalLaunchOverrides({ llamaCppReasoningPreserve: true }, 'mlx'),
    ).toThrow(/engine=llama-cpp/);
  });
});

describe('llama.cpp reasoning effort experiment override', () => {
  it('authors only the per-model reasoning template kwarg', () => {
    expect(
      llamaCppReasoningEffortEvalConfig(
        { modelId: 'qwen3.8-27b-q4', llamaCppReasoningEffort: 'medium' },
        'llama-cpp',
      ),
    ).toEqual({
      modelTuning: {
        'qwen3.8-27b-q4': {
          reasoning: { templateKwargs: { reasoning_effort: 'medium' } },
        },
      },
    });
  });

  it('refuses malformed values and non-llama engines', () => {
    expect(() =>
      llamaCppReasoningEffortEvalConfig(
        { modelId: 'qwen', llamaCppReasoningEffort: 'xhigh please' },
        'llama-cpp',
      ),
    ).toThrow(/non-empty template token/);
    expect(() =>
      llamaCppReasoningEffortEvalConfig(
        { modelId: 'qwen', llamaCppReasoningEffort: 'medium' },
        'mlx',
      ),
    ).toThrow(/engine=llama-cpp/);
  });
});

describe('ds4 eval residency policy', () => {
  const GB = 1024 ** 3;

  afterEach(() => {
    hostRam.bytes = undefined;
  });

  it('keeps capability tuning in the catalog manifest', () => {
    const actual = ds4EvalLaunchOverridesForModel('deepseek-v4-flash-284b-q2');

    expect(actual?.config).toMatchObject({
      providerConcurrency: { ds4: 1 },
      ds4NumCtx: 131072,
    });
    expect(actual?.config).not.toHaveProperty('modelTuning');
    expect(actual?.summary).toContain('tuning=catalog');
    expect(actual?.summary).toMatch(/capacityBudget=(?:56|72|104)GB/);
    expect(actual?.summary).not.toContain('maxTokens=4096');
    expect(actual?.summary).not.toContain('thinking=off');
  });

  it('selects capacity budgets deterministically across host RAM tiers', () => {
    expect(ds4EvalCapacityBudgetGb(16 * GB)).toBe(56);
    expect(ds4EvalCapacityBudgetGb(96 * GB)).toBe(72);
    expect(ds4EvalCapacityBudgetGb(128 * GB)).toBe(104);
  });

  it('loads Q2-sized weights fully on 128 GB-class unified-memory eval hosts', () => {
    expect(
      ds4EvalShouldUseSsdStreaming({
        totalRamBytes: 128 * GB,
        modelSizeBytes: 81 * GB,
        platform: 'linux',
        arch: 'arm64',
      }),
    ).toBe(false);
  });

  it('loads GLM 5.3 Q2 with its vision encoder fully on a 121.6 GiB DGX Spark', () => {
    expect(
      ds4EvalShouldUseSsdStreaming({
        totalRamBytes: Math.round(121.63 * GB),
        modelSizeBytes: Math.round(89.88 * GB),
        companionBytes: Math.round(1.53 * GB),
        platform: 'linux',
        arch: 'arm64',
      }),
    ).toBe(false);
  });

  it('never asks an architecture without expert streaming support to stream', () => {
    expect(
      ds4EvalShouldUseSsdStreaming({
        totalRamBytes: 64 * GB,
        modelSizeBytes: 48 * GB,
        ssdStreamingSupported: false,
        platform: 'darwin',
        arch: 'arm64',
      }),
    ).toBe(false);
  });

  it('uses Qwen resident-weight hints instead of its disk-only n-gram file size', () => {
    hostRam.bytes = 128 * GB;
    const actual = ds4EvalLaunchOverridesForModel('qwen3.8-flash-next-q2');

    expect(actual?.config).toMatchObject({
      ds4SsdStreaming: false,
      ds4NumCtx: 131072,
    });
    expect(actual?.summary).toContain('prefillChunk=1024');
    expect(actual?.summary).toContain('residency=full');
  });

  it('retains streaming for Q4-sized weights, smaller hosts, unknown sizes, and discrete GPUs', () => {
    expect(
      ds4EvalShouldUseSsdStreaming({
        totalRamBytes: 128 * GB,
        modelSizeBytes: 153 * GB,
        platform: 'darwin',
        arch: 'arm64',
      }),
    ).toBe(true);
    expect(
      ds4EvalShouldUseSsdStreaming({
        totalRamBytes: 128 * GB,
        modelSizeBytes: 103 * GB,
        companionBytes: 2 * GB,
        platform: 'darwin',
        arch: 'arm64',
      }),
    ).toBe(true);
    expect(
      ds4EvalShouldUseSsdStreaming({
        totalRamBytes: 96 * GB,
        modelSizeBytes: 81 * GB,
        platform: 'linux',
        arch: 'arm64',
      }),
    ).toBe(true);
    expect(
      ds4EvalShouldUseSsdStreaming({
        totalRamBytes: 256 * GB,
        modelSizeBytes: 81 * GB,
        platform: 'linux',
        arch: 'x64',
      }),
    ).toBe(true);
    expect(
      ds4EvalShouldUseSsdStreaming({
        totalRamBytes: 256 * GB,
        platform: 'darwin',
        arch: 'arm64',
      }),
    ).toBe(true);
  });

  it('resolves a product install by manifest instead of mistaking its vision encoder for weights', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-ds4-eval-payload-'));
    try {
      await writeFile(join(dir, 'weights.gguf'), 'weights');
      await writeFile(join(dir, 'encoder.gguf'), 'encoder');
      await writeFile(
        join(dir, 'manifest.json'),
        JSON.stringify({
          weightsFilename: 'weights.gguf',
          visionEncoderFilename: 'encoder.gguf',
        }),
      );

      expect(ds4EvalPayloadFromModelDir(dir)).toEqual({
        modelPath: join(dir, 'weights.gguf'),
        visionEncoderPath: join(dir, 'encoder.gguf'),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails closed for an ambiguous legacy ds4 install without a manifest', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-ds4-eval-legacy-'));
    try {
      await writeFile(join(dir, 'one.gguf'), 'one');
      await writeFile(join(dir, 'two.gguf'), 'two');
      await writeFile(join(dir, 'Vision-Encoder.gguf'), 'encoder');

      expect(ds4EvalPayloadFromModelDir(dir)).toEqual({});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('localEvalDeviceSafetyConfig', () => {
  it('defaults unattended local evals to guarded single-slot llama.cpp', () => {
    expect(localEvalDeviceSafetyConfig('llama-cpp', {})).toEqual({
      deviceSafety: { mode: 'guard', onTelemetryFailure: 'allow' },
      providerConcurrency: { 'llama-cpp': 1 },
      llamaCppUbatchSize: 512,
    });
  });

  it('keeps an explicit llama.cpp slot count under the guard', () => {
    expect(localEvalDeviceSafetyConfig('llama-cpp', { GEZEL_EVAL_LLAMA_SLOTS: '4' })).toEqual({
      deviceSafety: { mode: 'guard', onTelemetryFailure: 'allow' },
      llamaCppUbatchSize: 512,
    });
    // The slot override is llama.cpp's; it says nothing about MLX's width.
    expect(
      localEvalDeviceSafetyConfig('mlx', { GEZEL_EVAL_LLAMA_SLOTS: '4' }).providerConcurrency,
    ).toEqual({ mlx: 1 });
  });

  it('caps the ubatch instead of raising a model that asks for less', () => {
    expect(localEvalDeviceSafetyConfig('llama-cpp', {}, 128).llamaCppUbatchSize).toBe(128);
    expect(localEvalDeviceSafetyConfig('llama-cpp', {}, 2048).llamaCppUbatchSize).toBe(512);
  });

  it('supports an explicit observe/off escape hatch without workload overrides', () => {
    expect(
      localEvalDeviceSafetyConfig('llama-cpp', { GEZEL_EVAL_DEVICE_SAFETY: 'observe' }),
    ).toEqual({ deviceSafety: { mode: 'observe', onTelemetryFailure: 'allow' } });
    expect(localEvalDeviceSafetyConfig('openai', {})).toEqual({});
  });

  it('can fail closed when an unattended host requires telemetry', () => {
    expect(
      localEvalDeviceSafetyConfig('mlx', {
        GEZEL_EVAL_DEVICE_SAFETY: 'guard',
        GEZEL_EVAL_DEVICE_SAFETY_TELEMETRY_FAILURE: 'block',
      }),
    ).toEqual({
      deviceSafety: { mode: 'guard', onTelemetryFailure: 'block' },
      providerConcurrency: { mlx: 1 },
    });
  });
});

describe('envHardProgressFloorMs', () => {
  const KEY = 'GEZEL_EVAL_HARD_PROGRESS_TIMEOUT_MS';
  const original = process.env[KEY];

  afterEach(() => {
    if (original === undefined) delete process.env[KEY];
    else process.env[KEY] = original;
  });

  it('contributes nothing when unset, so authored windows stand', () => {
    delete process.env[KEY];
    expect(envHardProgressFloorMs()).toBe(0);
  });

  it('reads a positive millisecond floor', () => {
    process.env[KEY] = String(45 * 60 * 1000);
    expect(envHardProgressFloorMs()).toBe(45 * 60 * 1000);
  });

  // A malformed or non-positive value must not silently disable the watchdog;
  // falling back to 0 leaves the scenario's own window in force.
  it('ignores unparseable and non-positive values', () => {
    for (const bad of ['', 'soon', '0', '-1']) {
      process.env[KEY] = bad;
      expect(envHardProgressFloorMs()).toBe(0);
    }
  });
});

describe('defaultSoftProgressTimeoutMsForModel', () => {
  it('keeps ordinary models on the default five-minute soft watchdog', () => {
    expect(defaultSoftProgressTimeoutMsForModel('gemma4-31b-q4')).toBe(5 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('qwen3.6-35b-a3b-q4')).toBe(5 * 60 * 1000);
  });

  it('allows longer cold-start silence for very large local models', () => {
    expect(defaultSoftProgressTimeoutMsForModel('nemotron3-super-120b-q4')).toBe(12 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('qwen3.5-122b-a10b-q4')).toBe(12 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('mistral-medium-3.5-128b-q4')).toBe(12 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('deepseek-v4-flash-284b-q2')).toBe(12 * 60 * 1000);
  });

  it('uses an intermediate window for 70B-class models', () => {
    expect(defaultSoftProgressTimeoutMsForModel('llama-3.3-70b-q4')).toBe(8 * 60 * 1000);
  });

  it('doubles the window for MLX (slower Apple-Silicon first-turn decode)', () => {
    // The throughput artifact this guards against: qwen3.6-27b-q4 /
    // gemma4-31b-q4 first-turn landed at ~459s on bookstore-openapi, past the
    // 5-min default but inside the doubled 10-min MLX window.
    expect(defaultSoftProgressTimeoutMsForModel('qwen3.6-27b-q4', 'mlx')).toBe(10 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('gemma4-31b-q4', 'mlx')).toBe(10 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('llama-3.3-70b-q4', 'mlx')).toBe(16 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('nemotron3-super-120b-q4', 'mlx')).toBe(
      24 * 60 * 1000,
    );
  });

  it('leaves llama-cpp / unspecified engine on the tuned defaults', () => {
    expect(defaultSoftProgressTimeoutMsForModel('qwen3.6-27b-q4', 'llama-cpp')).toBe(5 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('qwen3.6-27b-q4')).toBe(5 * 60 * 1000);
  });

  it('lifts the silence floor to 20m for self-orchestrating providers (silence ≠ hang)', () => {
    // codex-cli tankcombat false-failed at the 5m default mid-invocation;
    // these providers run a whole agent loop per gezel-turn and go silent.
    expect(defaultSoftProgressTimeoutMsForModel('gpt-5.5', 'codex-cli')).toBe(20 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('claude-sonnet-4.6', 'anthropic-cli')).toBe(
      20 * 60 * 1000,
    );
    expect(defaultSoftProgressTimeoutMsForModel('claude-sonnet-4.6', 'copilot')).toBe(
      20 * 60 * 1000,
    );
  });

  it('keeps the floor as a floor — a larger size-based window still wins', () => {
    // A 120B-class self-orchestrating model: max(12m, 20m) = 20m here, but the
    // floor must never SHRINK an already-larger window.
    expect(defaultSoftProgressTimeoutMsForModel('some-284b-model', 'codex-cli')).toBe(
      20 * 60 * 1000,
    );
  });

  it('does not lift raw cloud providers (gezel drives their loop, one turn per step)', () => {
    expect(defaultSoftProgressTimeoutMsForModel('gpt-5', 'openai')).toBe(5 * 60 * 1000);
    expect(defaultSoftProgressTimeoutMsForModel('claude-sonnet-4-6', 'anthropic')).toBe(
      5 * 60 * 1000,
    );
  });
});

describe('trialMaxDurationMs', () => {
  it('honors an explicit bounded comparison budget on a large-model engine', () => {
    expect(
      trialMaxDurationMs({
        authoredMaxDurationMs: 40 * 60_000,
        timeoutMs: 20 * 60_000,
        minTrialTimeoutMs: 120 * 60_000,
        decodeRateTokensPerSec: 5,
      }),
    ).toBe(20 * 60_000);
  });

  it('retains the engine floor and throughput scaling without an operator override', () => {
    expect(
      trialMaxDurationMs({ authoredMaxDurationMs: 40 * 60_000, minTrialTimeoutMs: 120 * 60_000 }),
    ).toBe(120 * 60_000);
    expect(
      trialMaxDurationMs({
        authoredMaxDurationMs: 40 * 60_000,
        minTrialTimeoutMs: 120 * 60_000,
        decodeRateTokensPerSec: 5,
      }),
    ).toBe(160 * 60_000);
  });
});

describe('trialHardProgressTimeoutMs', () => {
  const MINUTE = 60_000;

  it('scales an authored no-progress window for a slow local decode rate', () => {
    expect(
      trialHardProgressTimeoutMs({
        authoredProgressTimeoutMs: 8 * MINUTE,
        decodeRateTokensPerSec: 4.54,
      }),
    ).toBeGreaterThan(35 * MINUTE);
  });

  it('preserves engine and operator floors', () => {
    expect(
      trialHardProgressTimeoutMs({
        authoredProgressTimeoutMs: 8 * MINUTE,
        decodeRateTokensPerSec: 20,
        minProgressTimeoutMs: 30 * MINUTE,
        envProgressFloorMs: 45 * MINUTE,
      }),
    ).toBe(45 * MINUTE);
  });
});

describe('the STALL path at a slow decode rate', () => {
  it('stretches its in-flight grace with the throughput scale', () => {
    // petshop / deepseek-v4.1 at 8.36 tok/s, 2026-10-21: the image generator
    // had queued 28 minutes for the one engine slot and was 3 minutes into
    // its turn when an unscaled 15-minute grace ended the trial.
    const queued = [
      { sessionId: '908046a9', gezelId: 'niklas', projectId: 'pet-shop', elapsedMs: 31 * 60_000 },
    ];
    const tripped = {
      fastPathTripped: false,
      longPathTripped: false,
      stallPathTripped: true,
      chatterPathTripped: false,
      inflightTurns: queued,
    };
    expect(shouldDeferRetryLoopForInflight(tripped)).toBe(false);
    expect(
      shouldDeferRetryLoopForInflight({ ...tripped, throughputScale: throughputScale(8.36) }),
    ).toBe(true);
  });

  it('scales from the reference rate, never below 1 and never past the cap', () => {
    expect(throughputScale(20)).toBe(1);
    expect(throughputScale(40)).toBe(1);
    expect(throughputScale(10)).toBe(2);
    expect(throughputScale(0.5)).toBe(8);
    expect(throughputScale(undefined)).toBe(1);
  });
});

describe('throughputScaledMaxDurationMs', () => {
  const MINUTE = 60_000;

  it('leaves the authored ceiling alone when no rate was measured', () => {
    expect(throughputScaledMaxDurationMs({ authoredMaxDurationMs: 40 * MINUTE })).toBe(40 * MINUTE);
    expect(
      throughputScaledMaxDurationMs({
        authoredMaxDurationMs: 40 * MINUTE,
        decodeRateTokensPerSec: null,
      }),
    ).toBe(40 * MINUTE);
  });

  it('never tightens the ceiling for a model faster than the reference', () => {
    // The authored value is a runaway safety net, not a performance target,
    // so beating the reference machine must not buy a shorter wall.
    expect(
      throughputScaledMaxDurationMs({
        authoredMaxDurationMs: 40 * MINUTE,
        decodeRateTokensPerSec: 22.5,
      }),
    ).toBe(40 * MINUTE);
    expect(
      throughputScaledMaxDurationMs({
        authoredMaxDurationMs: 40 * MINUTE,
        decodeRateTokensPerSec: 300,
      }),
    ).toBe(40 * MINUTE);
  });

  it('replays the conflict-synthesis false negative', () => {
    // The trial that motivated this: authored 30m, gemma cleared it in 1.8m
    // at 22.5 tok/s, qwen needed 36.8m at 4.8 tok/s and died on the wall
    // while the harness reported "forward progress kept happening".
    const gemma = throughputScaledMaxDurationMs({
      authoredMaxDurationMs: 30 * MINUTE,
      decodeRateTokensPerSec: 22.5,
    });
    const qwen = throughputScaledMaxDurationMs({
      authoredMaxDurationMs: 30 * MINUTE,
      decodeRateTokensPerSec: 4.8,
    });
    expect(gemma).toBe(30 * MINUTE);
    expect(qwen).toBe(125 * MINUTE);
    expect(qwen).toBeGreaterThan(36.8 * MINUTE);
  });

  it('gives the two tightest observed scenarios room at 4.8 tok/s', () => {
    // incident-postmortem (40m) failed at 78% of ceiling; schema-migration
    // (35m) at 83%. Both need headroom before the next slow-model sweep.
    expect(
      throughputScaledMaxDurationMs({
        authoredMaxDurationMs: 40 * MINUTE,
        decodeRateTokensPerSec: 4.8,
      }),
    ).toBe(166 * MINUTE + 40_000);
    expect(
      throughputScaledMaxDurationMs({
        authoredMaxDurationMs: 35 * MINUTE,
        decodeRateTokensPerSec: 4.8,
      }),
    ).toBe(145 * MINUTE + 50_000);
  });

  it('caps the multiplier so one bad measurement cannot disable the safety net', () => {
    // A mis-parsed rate would otherwise lift every ceiling to the 8h backstop.
    expect(
      throughputScaledMaxDurationMs({
        authoredMaxDurationMs: 20 * MINUTE,
        decodeRateTokensPerSec: 0.01,
      }),
    ).toBe(160 * MINUTE);
  });

  it('never exceeds the 8h runaway backstop', () => {
    expect(
      throughputScaledMaxDurationMs({
        authoredMaxDurationMs: 240 * MINUTE,
        decodeRateTokensPerSec: 4.8,
      }),
    ).toBe(8 * 60 * MINUTE);
  });

  it('ignores nonsense rates rather than scaling by them', () => {
    for (const rate of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        throughputScaledMaxDurationMs({
          authoredMaxDurationMs: 40 * MINUTE,
          decodeRateTokensPerSec: rate,
        }),
      ).toBe(40 * MINUTE);
    }
  });
});

describe('readCapacityDenialFromLog', () => {
  it('extracts capacity broker denials from daemon logs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-runner-test-'));
    const logPath = join(dir, 'daemon.log');
    try {
      await writeFile(
        logPath,
        [
          '2026-06-05T04:04:21.752Z WARN [engine-router] bind failed',
          'capacity broker denied llama-cpp:mistral-medium-3.5-128b-q4:0: budget exhausted: would commit 89876566963 against 78357907046',
        ].join('\n'),
      );
      expect(readCapacityDenialFromLog(logPath)).toBe(
        'capacity broker denied llama-cpp:mistral-medium-3.5-128b-q4:0: budget exhausted: would commit 89876566963 against 78357907046',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('returns null for missing logs and unrelated log text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-runner-test-'));
    const logPath = join(dir, 'daemon.log');
    try {
      expect(readCapacityDenialFromLog(join(dir, 'missing.log'))).toBeNull();
      await writeFile(logPath, 'ordinary startup log\n');
      expect(readCapacityDenialFromLog(logPath)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('readContextOverflowFromLog', () => {
  it('extracts actionable provider context-overflow messages', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-context-overflow-'));
    const logPath = join(dir, 'daemon.log');
    try {
      await writeFile(
        logPath,
        'ERROR [chat] error:\nOn-device model ran out of working memory: 13,426 tokens needed but only 8,192 available. Try asking a narrower question.\n',
      );
      expect(readContextOverflowFromLog(logPath)).toBe(
        'On-device model ran out of working memory: 13,426 tokens needed but only 8,192 available. Try asking a narrower question.',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('falls back to raw llama-server context-overflow lines', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-context-overflow-'));
    const logPath = join(dir, 'daemon.log');
    try {
      await writeFile(
        logPath,
        'send_error: task id = 0, error: request (13426 tokens) exceeds the available context size (8192 tokens), try increasing it\n',
      );
      expect(readContextOverflowFromLog(logPath)).toBe(
        'context overflow: 13426 tokens needed but only 8192 available',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('trialContextOverflow', () => {
  const OVERFLOW =
    'On-device model ran out of working memory: 32,906 tokens needed but only 32,768 available.';
  const log = [
    'DEBUG [chat] runSend#892b8527 ENTRY userTextLen=454',
    'ERROR [chat] error:',
    OVERFLOW,
    `DEBUG [chat] runSend#892b8527 EXIT throw afterMs=37547 ${OVERFLOW}`,
    '',
  ].join('\n');

  async function withLog<T>(text: string, run: (path: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-trial-overflow-'));
    try {
      const path = join(dir, 'daemon.log');
      await writeFile(path, text);
      return await run(path);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  function scenarioOwning(taskRefs: string[] | null) {
    return {
      ownTasks: async () => (taskRefs ? { projectId: 'p', taskRefs } : null),
    } as unknown as EvalScenario;
  }

  function ctxWith(sessions: Array<{ id: string; taskRef?: string }>) {
    return {
      client: { listChatSessions: async () => ({ sessions }) },
    } as unknown as EvalContext;
  }

  it('reads the session each failed turn belonged to', async () => {
    await withLog(log, async (path) => {
      expect(readContextOverflowEventsFromLog(path)).toEqual([
        { sessionPrefix: '892b8527', reason: OVERFLOW },
      ]);
    });
    await withLog(`${OVERFLOW}\n`, async (path) => {
      expect(readContextOverflowEventsFromLog(path)).toBeNull();
    });
  });

  it("ends the trial on an overflow in the task's own session", async () => {
    await withLog(log, async (path) => {
      const ctx = ctxWith([{ id: '892b8527-6945-44cb', taskRef: 'p/1' }]);
      await expect(
        trialContextOverflow(scenarioOwning(['p/1']), ctx, path, new Set(), () => {}),
      ).resolves.toBe(OVERFLOW);
    });
  });

  it('leaves an overflow in a side conversation to the watchdogs, once', async () => {
    await withLog(log, async (path) => {
      const lines: string[] = [];
      const foreign = new Set<string>();
      const ctx = ctxWith([{ id: '892b8527-6945-44cb' }]);
      const scenario = scenarioOwning(['p/1']);
      await expect(
        trialContextOverflow(scenario, ctx, path, foreign, (l) => lines.push(l)),
      ).resolves.toBeNull();
      await expect(
        trialContextOverflow(scenario, ctx, path, foreign, (l) => lines.push(l)),
      ).resolves.toBeNull();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("session 892b8527, which is not the task's");
    });
  });

  it('reads the wording the daemon uses now', async () => {
    const now =
      'The model ran out of working memory: 37,328 tokens needed but only 32,768 available.';
    await withLog(
      `DEBUG [chat] runSend#4aa3db76 EXIT throw afterMs=180640 ${now}\n`,
      async (path) => {
        expect(readContextOverflowEventsFromLog(path)).toEqual([
          { sessionPrefix: '4aa3db76', reason: now },
        ]);
        expect(readContextOverflowFromLog(path)).toBe(now);
      },
    );
  });

  it('never ends a trial on an engine refusal the session recovered from', async () => {
    const recovered = [
      'DEBUG [chat] runSend#4aa3db76 ENTRY userTextLen=220',
      'send_error: task id = 3326, error: request (37328 tokens) exceeds the available context size (32768 tokens), try increasing it',
      'INFO  [llama-cpp] engine refused 37328/32768 tokens — cut 28180 chars from the newest tool result(s) at 2.60 chars/token',
      '',
    ].join('\n');
    await withLog(recovered, async (path) => {
      await expect(
        trialContextOverflow({} as EvalScenario, ctxWith([]), path, new Set(), () => {}),
      ).resolves.toBeNull();
    });
  });

  it('counts any overflow when the scenario names no task', async () => {
    await withLog(log, async (path) => {
      const ctx = ctxWith([]);
      await expect(
        trialContextOverflow(scenarioOwning(null), ctx, path, new Set(), () => {}),
      ).resolves.toBe(OVERFLOW);
      await expect(
        trialContextOverflow({} as EvalScenario, ctx, path, new Set(), () => {}),
      ).resolves.toBe(OVERFLOW);
    });
  });
});

describe('sniffKeyToWorkspaceFilePath', () => {
  it('extracts the workspace file path from plain and suffixed sniff keys', () => {
    expect(sniffKeyToWorkspaceFilePath('review.md')).toBe('review.md');
    expect(sniffKeyToWorkspaceFilePath('review.md:near-miss:workspace')).toBe('review.md');
    expect(sniffKeyToWorkspaceFilePath('index.html:6:4:rp0:rf1')).toBe('index.html');
    expect(sniffKeyToWorkspaceFilePath('workspace/index.html')).toBe('index.html');
    expect(sniffKeyToWorkspaceFilePath('tic-tac-toe-game/workspace/index.html')).toBe('index.html');
    expect(sniffKeyToWorkspaceFilePath('project-a/workspace/public/index.html')).toBe(
      'public/index.html',
    );
  });

  it('maps coarse scenario sniff keys to their expected workspace files', () => {
    expect(sniffKeyToWorkspaceFilePath('constrained-comms')).toBe('customer-notice.md');
    expect(sniffKeyToWorkspaceFilePath('fictional-sdk')).toBe('worker.mjs');
    expect(sniffKeyToWorkspaceFilePath('failing-tests-spec')).toBe('src/machine.ts');
  });

  it('ignores non-file and suspicious sniff keys', () => {
    expect(sniffKeyToWorkspaceFilePath('squisq-repo:fetched')).toBeNull();
    expect(sniffKeyToWorkspaceFilePath('../review.md')).toBeNull();
    expect(sniffKeyToWorkspaceFilePath('/tmp/review.md')).toBeNull();
    expect(sniffKeyToWorkspaceFilePath(null)).toBeNull();
  });
});

describe('retryLoopChatterTripped', () => {
  const base = {
    artifactHasScored: true,
    plateauMs: 11 * 60_000,
    writeCallsInPlateau: 0,
    turnStartsInPlateau: 14,
    windowMs: 10 * 60_000,
    turnThreshold: 12,
  };

  it('still kills a team that scored an artifact and then only talked', () => {
    expect(retryLoopChatterTripped({ ...base, writeCounterHasEverMoved: true })).toBe(true);
  });

  // INCIDENT: the daemon classifies a file mutation by BARE tool name, so a
  // provider that namespaces gezel-mcp (`mcp__gezel__append_to_file`) or
  // edits with its own `Write`/`Edit` reports `fileMutations: 0` for the
  // whole trial — every anthropic-cli trial in the first hard-suite runs
  // did, at 3-273 tool calls apiece. That left "took turns and wrote
  // nothing" permanently armed against the teams that were writing hardest,
  // and made "(0 re-writes)" a phantom the postmortem then chased.
  it('does not fire when the write counter never moved all trial', () => {
    expect(retryLoopChatterTripped({ ...base, writeCounterHasEverMoved: false })).toBe(false);
  });
});

describe('retryLoopSniffKey', () => {
  it('does not advance for same-score byte churn', () => {
    const a = retryLoopSniffKey({ key: 'codebase-evolution', score: 107, bytes: 8003 });
    const b = retryLoopSniffKey({ key: 'codebase-evolution', score: 107, bytes: 8480 });

    expect(a).toBe(b);
  });

  // INCIDENT: craftbook-author-fanout deliberately publishes each COMPLETED
  // per-store fanout run so that "active authoring moves the sniff". It
  // rode `bytes`, which this key excludes on purpose, so three finished
  // runs (sniff 2/1009B -> 2/3509B -> 2/4509B -> 2/6009B) all landed on the
  // identical plateau key `craftbook-author-fanout:2:targetnone:fr1tjwffw:rp0:rf0`
  // and the stall path killed the trial as "stalled 18m". A finished unit of
  // work is progress by the scenario's own definition; byte churn is not.
  it('advances on a completed scenario milestone but still not on byte churn', () => {
    const one = retryLoopSniffKey({
      key: 'craftbook-author-fanout',
      score: 2,
      bytes: 3509,
      milestones: 1,
    });
    const two = retryLoopSniffKey({
      key: 'craftbook-author-fanout',
      score: 2,
      bytes: 4509,
      milestones: 2,
    });
    expect(one).not.toBe(two);

    const churnA = retryLoopSniffKey({
      key: 'craftbook-author-fanout',
      score: 2,
      bytes: 4509,
      milestones: 2,
    });
    const churnB = retryLoopSniffKey({
      key: 'craftbook-author-fanout',
      score: 2,
      bytes: 9001,
      milestones: 2,
    });
    expect(churnA).toBe(churnB);
  });

  // A craftbook's step walk rides `milestones`: a real transition restarts the
  // plateau, while an evaluate → build loop stops earning once it hits the cap.
  it('advances on a craftbook step transition and holds once a loop is capped', () => {
    const sniff = (steps: Array<{ id: string; attemptCount: number }>) =>
      retryLoopSniffKey({
        key: 'craftbook-spreadsheet-model',
        score: 5,
        bytes: 6931,
        failReason: 'task sourced from craftbook spreadsheet-model has not reached a terminal step',
        milestones: craftbookStepMilestones([{ status: 'active', craftbook: { steps } }]),
      });
    const evaluating = sniff([
      { id: 'scope', attemptCount: 1 },
      { id: 'build', attemptCount: 1 },
      { id: 'evaluate', attemptCount: 1 },
    ]);
    const loopedBack = sniff([
      { id: 'scope', attemptCount: 1 },
      { id: 'build', attemptCount: 2 },
      { id: 'evaluate', attemptCount: 1 },
    ]);
    expect(loopedBack).not.toBe(evaluating);

    const capped = sniff([
      { id: 'scope', attemptCount: 1 },
      { id: 'build', attemptCount: 3 },
      { id: 'evaluate', attemptCount: 3 },
    ]);
    const stillLooping = sniff([
      { id: 'scope', attemptCount: 1 },
      { id: 'build', attemptCount: 7 },
      { id: 'evaluate', attemptCount: 6 },
    ]);
    expect(stillLooping).toBe(capped);
  });

  it('keys scenarios that report no milestone exactly as before', () => {
    expect(retryLoopSniffKey({ key: 'petshop', score: 4, bytes: 6000 })).toBe(
      'petshop:4:targetnone:frnone:rp0:rf0',
    );
  });

  it('advances when runtime assertion counters change', () => {
    const a = retryLoopSniffKey({
      key: 'index.html',
      score: 8,
      bytes: 4200,
      runtimeFailed: 1,
    });
    const b = retryLoopSniffKey({
      key: 'index.html',
      score: 8,
      bytes: 4200,
      runtimeFailed: 2,
    });

    expect(a).not.toBe(b);
  });

  it('advances when the failure reason changes', () => {
    const a = retryLoopSniffKey({
      key: 'bookstore',
      score: 6,
      bytes: 11_393,
      failReason: 'contract-test-passes: require is not defined in ES module scope',
    });
    const b = retryLoopSniffKey({
      key: 'bookstore',
      score: 6,
      bytes: 12_084,
      failReason:
        'contract-test-passes: evaluator smoke failed: GET /books expected 5 books, got 2',
    });

    expect(a).not.toBe(b);
  });

  it('does not advance for numeric-only failure reason churn', () => {
    const a = retryLoopSniffKey({
      key: 'index.html',
      score: 8,
      bytes: 3331,
      failReason: 'HTML is 3331 bytes; add at least 2 features',
    });
    const b = retryLoopSniffKey({
      key: 'index.html',
      score: 8,
      bytes: 4041,
      failReason: 'HTML is 4041 bytes; add at least 2 features',
    });

    expect(a).toBe(b);
  });
});

describe('sniffArtifactHasScored', () => {
  it('keeps truly absent score-0/0-byte sniffs exempt from artifact retry paths', () => {
    expect(sniffArtifactHasScored({ key: 'bookstore', score: 0, bytes: 0 }, new Set())).toBe(false);
  });

  it('guards a score-0 near-miss once the checker observed real artifact bytes', () => {
    // Bytes count as a near-miss only when they belong to an identified
    // repair target — that is what makes the model a stubborn REWRITER.
    expect(
      sniffArtifactHasScored(
        { key: 'deck', score: 0, bytes: 2017, repairFilePath: 'deck.md' },
        new Set(),
      ),
    ).toBe(true);
  });

  it("does not treat another deliverable's bytes as the missing artifact", () => {
    // Regression: on a multi-deliverable scenario the sniff reads
    // 0 bytes for the target but non-zero overall, because sibling
    // deliverables exist. Counting those armed the 8-minute stubborn-
    // rewriter path against a file nobody had written yet — six of fifteen
    // powerpoint-deck trials died that way with 14-30 tool calls still
    // landing. No repair target means nothing to be stubborn about.
    expect(
      sniffArtifactHasScored(
        { key: 'craftbook-powerpoint-deck', score: 0, bytes: 2728, repairFilePath: undefined },
        new Set(),
      ),
    ).toBe(false);
  });

  it('treats a score-0 regression as an existing artifact once that sniff key scored', () => {
    expect(sniffArtifactHasScored({ key: 'bookstore', score: 0 }, new Set(['bookstore']))).toBe(
      true,
    );
  });

  it('does not carry scored state across unrelated sniff keys', () => {
    expect(
      sniffArtifactHasScored({ key: 'schema-migration', score: 0 }, new Set(['bookstore'])),
    ).toBe(false);
  });

  it('does not read a craftbook precondition score as a written artifact', () => {
    // Regression, wild-caught on the 2026-08-30 count=1 sweep. On a
    // craftbook scenario `score` is deterministic checks passed, and the
    // early ones are PRECONDITIONS — seeded inputs read, task created from
    // the right recipe — that clear before any deliverable exists.
    // craftbook-refactor-module sat at 7/30 with bytes=0 and no repair
    // target; score>0 armed the 8-minute stubborn-rewriter path and killed
    // it 28 minutes inside its own 45-minute ceiling, while it was still
    // reading its seeded inputs. The reason string then told triage an
    // "Artifact produced but never reached success" — of a file nothing
    // had ever written.
    expect(
      sniffArtifactHasScored(
        { key: 'craftbook-refactor-module', score: 7, bytes: 0, repairFilePath: undefined },
        new Set(),
      ),
    ).toBe(false);
  });

  it('still arms once a craftbook scenario has written something', () => {
    expect(
      sniffArtifactHasScored(
        { key: 'craftbook-bug-fix-tdd', score: 16, bytes: 1578, repairFilePath: undefined },
        new Set(),
      ),
    ).toBe(true);
  });

  it('stands down when the driver reports the repair target missing', () => {
    // craftbook-route-multi: routed to the right recipe, reached 9/11, and
    // the one file still wanted — out/press-release.md — was 0 bytes. The
    // 2005 bytes belonged to the PRIMARY deliverable, a different file.
    // Killed at 14m as a stubborn rewriter of something never written.
    expect(
      sniffArtifactHasScored(
        {
          key: 'craftbook-route-multi',
          score: 9,
          bytes: 2005,
          repairFilePath: 'out/press-release.md',
          deliverableMissing: true,
        },
        new Set(),
      ),
    ).toBe(false);
  });

  it('lets a reported-missing deliverable overrule a sticky earlier score', () => {
    expect(
      sniffArtifactHasScored(
        { key: 'craftbook-route-multi', score: 9, bytes: 2005, deliverableMissing: true },
        new Set(['craftbook-route-multi']),
      ),
    ).toBe(false);
  });

  it('arms on a named repair target even before the file has bytes', () => {
    // The scenario has pointed at a specific file to fix, which is the
    // strongest evidence there is; a 0-byte read of it is the near-miss
    // state the repair ladder exists for.
    expect(
      sniffArtifactHasScored(
        { key: 'craftbook-author-linear', score: 4, bytes: 0, repairFilePath: 'out/report.md' },
        new Set(),
      ),
    ).toBe(true);
  });
});

describe('shouldDeferRetryLoopForRecentEscalation', () => {
  // Intervention-based grace, not clock-based: each delivered ladder rung
  // (stage) buys exactly one plateau reset, so a model that ignores every
  // rung still dies after at most three extra windows.
  it('grants a window for a fresh, ungranted stage', () => {
    expect(
      shouldDeferRetryLoopForRecentEscalation({
        lastNudge: { at: 1_000_000, stage: 1 },
        grantedStages: new Set(),
        now: 1_000_000 + 60_000,
      }),
    ).toBe(true);
  });

  it('never grants the same stage twice', () => {
    expect(
      shouldDeferRetryLoopForRecentEscalation({
        lastNudge: { at: 1_000_000, stage: 1 },
        grantedStages: new Set([1]),
        now: 1_000_000 + 60_000,
      }),
    ).toBe(false);
  });

  it('ignores stale deliveries beyond the grace window', () => {
    expect(
      shouldDeferRetryLoopForRecentEscalation({
        lastNudge: { at: 1_000_000, stage: 2 },
        grantedStages: new Set(),
        now: 1_000_000 + 5 * 60_000,
      }),
    ).toBe(false);
  });

  it('does nothing when no nudge was ever delivered', () => {
    expect(
      shouldDeferRetryLoopForRecentEscalation({
        lastNudge: null,
        grantedStages: new Set(),
        now: 1_000_000,
      }),
    ).toBe(false);
  });
});

describe('nudge deliverability', () => {
  // Regression: both escalation nudge sites addressed the Voorman with an
  // `expectedDeliverable`, which the service refuses (a coordination-only role
  // cannot own a file). Every such nudge 400'd and silently never landed, and
  // the trial then failed asserting the model had ignored it. Wild-caught
  // 2026-08-07 on gemma4-e4b-q8 / data-wrangle, where the harness held the
  // exact diagnosis and never delivered it across three re-writes.
  it('drops the file contract for a coordination-only role', () => {
    const logged: string[] = [];
    expect(attachableDeliverable('out/customers.json', 'voorman', (m) => logged.push(m))).toEqual(
      {},
    );
    expect(logged.join('\n')).toMatch(/coordination-only role "voorman"/);
  });

  it('keeps the file contract for a role that can write', () => {
    expect(attachableDeliverable('out/customers.json', 'developer', () => {})).toEqual({
      expectedDeliverable: { kind: 'file', filePath: 'out/customers.json' },
    });
  });

  it('drops an ad-hoc binary contract while preserving the repair send', () => {
    const logged: string[] = [];
    expect(
      attachableDeliverable('deliverables/d-day.pptx', 'developer', (m) => logged.push(m)),
    ).toEqual({});
    expect(logged.join('\n')).toContain('craftbook owns production routing');
  });

  it('treats every routing role as coordination-only', () => {
    for (const role of [
      'voorman',
      'Voorman',
      'coordinator',
      'planner',
      'planner calendar desk',
      'meester',
    ]) {
      expect(attachableDeliverable('a.md', role, () => {})).toEqual({});
    }
  });

  it('omits the contract when there is no file, without warning', () => {
    const logged: string[] = [];
    expect(attachableDeliverable(null, 'developer', (m) => logged.push(m))).toEqual({});
    expect(logged).toEqual([]);
  });
});

describe('describeSendFailure', () => {
  it('surfaces the service error body alongside the status line', () => {
    const err = Object.assign(new Error('Gezel API error 400 on POST /api/gezels/x/message'), {
      status: 400,
      details: { error: 'gezel "caoimhe" has role "voorman", which cannot write workspace file' },
    });
    expect(describeSendFailure(err)).toMatch(/cannot write workspace file/);
    expect(describeSendFailure(err)).toMatch(/Gezel API error 400/);
  });

  it('falls back to the message when no body is attached', () => {
    expect(describeSendFailure(new Error('boom'))).toBe('boom');
  });

  it('handles non-Error rejections', () => {
    expect(describeSendFailure('nope')).toBe('nope');
  });
});

describe('retryLoopFastPathTripped', () => {
  const base = {
    artifactHasScored: true,
    plateauMs: 9 * 60_000,
    writeCallsInPlateau: 4,
    startingPathSignature: 'p:aaa',
    currentPathSignature: 'p:aaa',
    windowMs: 8 * 60_000,
    writeThreshold: 3,
  };

  it('still kills a stubborn rewriter re-emitting one failing artifact', () => {
    expect(retryLoopFastPathTripped(base)).toBe(true);
  });

  /**
   * craftbook-invoice-run was killed at 8m on "4 re-writes" that were four
   * DISTINCT paths — two invoices produced inside the very window judged as
   * a loop. A moving file SET is a queue being worked.
   */
  it('does not fire while the file set is still moving', () => {
    expect(retryLoopFastPathTripped({ ...base, currentPathSignature: 'p:bbb' })).toBe(false);
  });

  /**
   * The first version of this guard compared a COUNT, which can fall as well
   * as rise — a deleted file or one swallowed listing failure makes the delta
   * negative, and `<= 0` then waved the kill through. craftbook-refactor-module
   * created tasks/eval/baseline.md at 16:28:00 inside a 16:24:43-16:33:04
   * plateau and was killed anyway. A signature has no such direction.
   */
  it('fails safe when the workspace listing degrades', () => {
    expect(retryLoopFastPathTripped({ ...base, currentPathSignature: '' })).toBe(false);
  });

  it.each([
    ['the artifact never scored', { artifactHasScored: false }],
    ['the window has not elapsed', { plateauMs: 3 * 60_000 }],
    ['writes are below the threshold', { writeCallsInPlateau: 2 }],
  ])('does not fire when %s', (_label, over) => {
    expect(retryLoopFastPathTripped({ ...base, ...over })).toBe(false);
  });
});

describe('workspacePathSignature', () => {
  it('changes when a path is added, and not when only content changes', () => {
    const before = workspacePathSignature({ a: { pathsHash: 'h1' } });
    expect(workspacePathSignature({ a: { pathsHash: 'h1' } })).toBe(before);
    expect(workspacePathSignature({ a: { pathsHash: 'h2' } })).not.toBe(before);
  });

  it('is order-independent across projects and tolerates a missing hash', () => {
    expect(workspacePathSignature({ a: { pathsHash: 'x' }, b: { pathsHash: 'y' } })).toBe(
      workspacePathSignature({ b: { pathsHash: 'y' }, a: { pathsHash: 'x' } }),
    );
    expect(workspacePathSignature({ a: { fileCount: 3 } })).toContain('3');
    expect(workspacePathSignature(undefined)).toBe('');
  });
});

describe('incompleteTranscripts', () => {
  /**
   * Triaging the qwen3.8-27b-q4 re-baseline of craftbook-author-linear:
   * telemetry recorded 15 and 7 tool calls across two sessions (3 file
   * mutations; notes/anomalies.md on disk), and BOTH dumped transcripts held
   * exactly one message — the kickoff. Assistant turns commit at turn end, so
   * a mid-turn watchdog kill loses them while the files they wrote survive.
   * Read naively the trial dir says the model did nothing.
   */
  it('flags a session whose transcript lost the turns telemetry counted', () => {
    const gaps = incompleteTranscripts(
      [
        { id: 'a', gezelId: 'reza', toolCallsPersisted: 0 },
        { id: 'b', gezelId: 'taha', toolCallsPersisted: 0 },
      ],
      [
        { sessionId: 'a', toolCalls: 15 },
        { sessionId: 'b', toolCalls: 7 },
      ],
    );
    expect(gaps).toEqual([
      { id: 'a', gezelId: 'reza', persisted: 0, recorded: 15 },
      { id: 'b', gezelId: 'taha', persisted: 0, recorded: 7 },
    ]);
  });

  it('stays silent when the transcript is complete', () => {
    expect(
      incompleteTranscripts(
        [{ id: 'a', toolCallsPersisted: 19 }],
        [{ sessionId: 'a', toolCalls: 19 }],
      ),
    ).toEqual([]);
  });

  // A transcript carrying MORE than telemetry saw is not a gap — telemetry is
  // bounded and evicts, so over-counting there would cry wolf every long run.
  it('does not flag a transcript richer than telemetry', () => {
    expect(
      incompleteTranscripts(
        [{ id: 'a', toolCallsPersisted: 30 }],
        [{ sessionId: 'a', toolCalls: 4 }],
      ),
    ).toEqual([]);
  });

  it('treats an unknown session as having recorded nothing', () => {
    expect(incompleteTranscripts([{ id: 'z', toolCallsPersisted: 0 }], [])).toEqual([]);
  });
});

describe('incomplete-transcript warning scope', () => {
  /**
   * The warning fired on 100% of trials in the first sweep — 2 of 2 within
   * four minutes, both PASSES. Capture runs the instant successCheck returns
   * done, which is mid-turn on a pass as much as a failure, so an
   * unconditional warning is noise that would hide the one case it exists
   * for. Its only job is to stop a triager concluding "the model did
   * nothing" from an empty transcript, and nobody triages a pass.
   *
   * `trialFailed !== false` is deliberate: an undefined verdict (a caller
   * that does not pass one) still warns, because silence is the worse
   * failure mode for a diagnostic.
   */
  const shouldWarn = (trialFailed?: boolean) => trialFailed !== false;

  it('warns on a failed trial', () => {
    expect(shouldWarn(true)).toBe(true);
  });

  it('stays quiet on a pass', () => {
    expect(shouldWarn(false)).toBe(false);
  });

  it('warns when the verdict is unknown, because silence is worse', () => {
    expect(shouldWarn(undefined)).toBe(true);
  });
});

describe('stall-path write-counter wording', () => {
  /**
   * The hunt replaced a phantom "(0 re-writes)" with "(write counter blind
   * for this provider)" whenever the counter never moved. That conflated two
   * different situations, and the second one buries the finding:
   *
   *   - a CLI-wrapper provider, where fileMutations is structurally 0 because
   *     the model uses its own built-in editors — genuinely blind
   *   - a LOCAL engine, where mutations route through gezel-mcp and the
   *     counter works — so zero means the model wrote nothing
   *
   * A qwen3.8-27b-q4 trial of craftbook-author-gate-script made 25 tool calls
   * with 0 file mutations and produced no deliverable. "Blind for this
   * provider" told triage to discount the very number that was the result.
   */
  const wording = (moved: boolean, trustworthy?: boolean) =>
    moved ? 're-writes' : trustworthy ? 'wrote no files at all' : 'blind';

  it('reports a real zero as a real zero on a local engine', () => {
    expect(wording(false, true)).toBe('wrote no files at all');
  });

  it('still says blind where the counter genuinely cannot see writes', () => {
    expect(wording(false, false)).toBe('blind');
  });

  it('defaults to blind when trustworthiness is unknown', () => {
    expect(wording(false, undefined)).toBe('blind');
  });

  it('reports the count when the counter moved', () => {
    expect(wording(true, true)).toBe('re-writes');
  });
});

describe('linkUvTreeIntoTrial', () => {
  const made: string[] = [];
  afterEach(async () => {
    delete process.env[EVAL_UV_CACHE_ENV];
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('shares one persistent venv cache when the source home has none', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gezel-uv-link-'));
    made.push(root);
    const sourceHome = join(root, 'source');
    const trialHome = join(root, 'trial');
    await mkdir(sourceHome, { recursive: true });
    const cache = join(root, 'eval-runs', '.cache', 'uv');
    process.env[EVAL_UV_CACHE_ENV] = cache;
    const lines: string[] = [];
    await linkUvTreeIntoTrial({ mlxSourceHome: sourceHome, trialHome, log: (l) => lines.push(l) });
    // Writes through the trial's link land in the shared cache.
    await writeFile(join(trialHome, 'engines', 'uv', 'marker'), 'x');
    expect(await readFile(join(cache, 'marker'), 'utf8')).toBe('x');
    expect(lines.some((l) => l.includes('sharing the eval cache'))).toBe(true);
  });

  it('prefers the source home’s own venv and leaves the trial alone without either', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gezel-uv-link-'));
    made.push(root);
    const sourceHome = join(root, 'source');
    await mkdir(join(sourceHome, 'engines', 'uv'), { recursive: true });
    await writeFile(join(sourceHome, 'engines', 'uv', 'venv-marker'), 'source');
    await linkUvTreeIntoTrial({
      mlxSourceHome: sourceHome,
      trialHome: join(root, 'trial-a'),
      log: () => {},
    });
    expect(await readFile(join(root, 'trial-a', 'engines', 'uv', 'venv-marker'), 'utf8')).toBe(
      'source',
    );

    await linkUvTreeIntoTrial({
      mlxSourceHome: join(root, 'no-venv'),
      trialHome: join(root, 'trial-b'),
      log: () => {},
    });
    await expect(readFile(join(root, 'trial-b', 'engines', 'uv', 'x'))).rejects.toThrow();
  });
});

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyTrial,
  readTaskStatusesAtEnd,
  readTrialAuthoredTaskRefs,
  summarizeNativeEngineIncidents,
} from './failure-class.ts';

describe('classifyTrial — terminal classes', () => {
  it('success → pass', () => {
    expect(classifyTrial({ success: true }).failureClass).toBe('pass');
  });

  it('operator interrupt via failureMode', () => {
    const c = classifyTrial({ success: false, failureMode: 'interrupted', reason: 'whatever' });
    expect(c).toMatchObject({ failureClass: 'operator', rule: 'operator-interrupt' });
  });

  it('operator interrupt via legacy reason string', () => {
    const c = classifyTrial({
      success: false,
      reason: 'interrupted (SIGINT/SIGTERM); cleanup ran',
    });
    expect(c.failureClass).toBe('operator');
  });

  it('a withheld tool that was wired anyway is the harness, not the model', () => {
    const c = classifyTrial({
      success: false,
      reason: 'closed worker still had lookup tools: search',
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'tool-roster-leak' });
  });

  it('classifies a scenario setup timeout as infrastructure', () => {
    const c = classifyTrial({
      success: false,
      failureMode: 'setup-timeout',
      reason: 'scenario setup timed out after 600000ms',
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'setup-timeout' });
  });

  it('capacity denial in the reason', () => {
    const c = classifyTrial({
      success: false,
      reason:
        'capacity broker denied llama-cpp:nemotron3-super-120b:0: budget exhausted: would commit 103261295501 against 78357907046',
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'capacity-denial' });
  });

  it('capacity denial hidden behind a stall reason but present in the log', () => {
    // The nemotron-super class: turn threw at t+25ms, trial then
    // sat to soft-timeout and was recorded as "engine appears hung".
    const c = classifyTrial({
      success: false,
      failureMode: 'chat-stalled',
      reason: 'chat stalled for 302s — daemon reachable but issuing no model turns',
      daemonLog:
        '2026-05-24T14:17:01Z ERROR capacity broker denied llama-cpp:nemotron3-super-120b:0: budget exhausted: would commit 103261295501 against 78357907046\n',
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'capacity-denial' });
  });

  it('bounded capacity wait wrapped by repair-aborted stays infrastructure', () => {
    const c = classifyTrial({
      success: false,
      failureMode: 'model-stuck',
      reason:
        'repair-aborted: onno/f485f5cf exhausted its bounded automatic recovery allowance; last error: Not enough memory became available for this model. Current engine work is still protected; retry when it finishes.',
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'capacity-denial' });
  });

  it('context overflow', () => {
    const c = classifyTrial({
      success: false,
      reason: 'context overflow: 25,154 tokens needed but only 24,576 available',
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'context-overflow' });
  });

  it('engine-hung failureMode and wedged-render reason', () => {
    expect(
      classifyTrial({ success: false, failureMode: 'engine-hung', reason: 'x' }).failureClass,
    ).toBe('infra');
    expect(
      classifyTrial({
        success: false,
        reason: 'image render wedged: generate_image started but sd-server produced no output',
      }).rule,
    ).toBe('engine-hung');
  });

  it('plain retry-loop failure stays model', () => {
    const c = classifyTrial({
      success: false,
      failureMode: 'model-stuck',
      reason: 'retry loop (fast-path): sniff "tic-tac-toe:4:2" stuck for 8m — 5 re-writes',
    });
    expect(c).toMatchObject({ failureClass: 'model', rule: 'model-default' });
  });

  it('attributes a structured pre-provider stall to infra', () => {
    const c = classifyTrial({
      success: false,
      failureMode: 'chat-stalled',
      reason: 'chat stalled for 302s',
      sessionTelemetry: [
        {
          sessionId: 's1',
          inflight: true,
          currentTurn: { phase: 'recall', providerRequestsStarted: 0 },
        } as never,
      ],
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'pre-provider-stall' });
    expect(c.evidence).toContain('0 provider requests');
  });

  it('does not call a provider-side stall pre-provider', () => {
    const c = classifyTrial({
      success: false,
      failureMode: 'chat-stalled',
      reason: 'chat stalled for 302s',
      sessionTelemetry: [
        {
          sessionId: 's1',
          inflight: true,
          currentTurn: { phase: 'provider', providerRequestsStarted: 1 },
        } as never,
      ],
    });
    expect(c).toMatchObject({ failureClass: 'model', rule: 'model-default' });
  });

  it('preserves runner-recorded pre-provider evidence without a telemetry file', () => {
    const c = classifyTrial({
      success: false,
      failureMode: 'chat-stalled',
      reason: 'pre-provider stall in recall for 302s',
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'pre-provider-stall' });
  });
});

describe('classifyTrial — log-signature rules (stall-gated)', () => {
  const stall = {
    success: false,
    failureMode: 'chat-stalled',
    reason: 'chat stalled for 302s — daemon reachable but issuing no model turns',
  };

  it('unclosed render at kill time → infra render-killed', () => {
    const log = [
      '2026-06-01T03:02:29Z INFO [native] [sd-server] [INFO ] stable-diffusion.cpp:3395 - generate_image 512x512',
      '2026-06-01T03:05:00Z INFO [native] [sd-server]   |====>     | 8/20 - 35.0s/it',
    ].join('\n');
    const c = classifyTrial({ ...stall, daemonLog: log });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'render-killed' });
  });

  it('a completed render does NOT trigger render-killed', () => {
    const log = [
      '... stable-diffusion.cpp:3395 - generate_image 512x512',
      '... stable-diffusion.cpp:3615 - generate_image completed in 220.61s',
    ]
      .map((l) => `2026-06-01T03:02:29Z INFO [native] [sd-server] [INFO ] ${l}`)
      .join('\n');
    const c = classifyTrial({ ...stall, daemonLog: log });
    expect(c.rule).toBe('model-default');
  });

  it('a gate script the sandbox refused to start → infra sandbox-unavailable', () => {
    const log =
      '2026-10-02T03:00:00Z WARN [tasks] gate script failed: [sandbox error] denyNet requires an enforceable OS network boundary. This platform has no supported boundary, so the script was not started.';
    const c = classifyTrial({ ...stall, daemonLog: log });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'sandbox-unavailable' });
  });

  it('an onEnter script that rejected its fixture before any turn → infra onenter-script-failed', () => {
    const log =
      '2026-10-09T20:40:54Z WARN [tasks] step onEnter script failed for pr/1 (publishCorpusBatches): files[0] has no eight-character lowercase recordHash';
    const c = classifyTrial({
      success: false,
      failureMode: 'success-check-false',
      reason: 'attributed craftbook task ended paused at scope',
      daemonLog: log,
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'onenter-script-failed' });
  });

  it('an onEnter script that rejected model-written work is not booked as infra', () => {
    const log =
      '2026-10-13T20:40:54Z ERROR [tasks] step onEnter script failed for pr/1/collect (mergeCorpusCoverage, after completed steps): shard 3 is not valid JSON';
    const c = classifyTrial({
      success: false,
      failureMode: 'success-check-false',
      reason: 'attributed craftbook task ended paused at collect',
      daemonLog: log,
    });
    expect(c.rule).not.toBe('onenter-script-failed');
    expect(c.failureClass).not.toBe('infra');
  });

  it('a gate the runtime could not evaluate → infra gate-unevaluable', () => {
    const log =
      '2026-09-23T03:00:00Z WARN [gate] p/4 step "verify" could not be evaluated — pausing without consuming an attempt: unresolved {{reviewId}}';
    const c = classifyTrial({ ...stall, daemonLog: log });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'gate-unevaluable' });
  });

  it('an unevaluable gate in a recipe the model wrote this trial → model authored-gate-unevaluable', () => {
    const log = [
      '2026-10-30T18:06:48Z ERROR [tasks] [gate] supplier-intake/1 step "scope" could not be evaluated — pausing without consuming an attempt: Gate configuration error: checks[0] minBytes.file ({{workPath}})',
      '2026-10-30T18:08:47Z ERROR [tasks] [gate] supplier-intake/1 step "scope" could not be evaluated — pausing without consuming an attempt: Gate configuration error: checks[0] minBytes.file ({{workPath}})',
    ].join('\n');
    const authored = classifyTrial({
      ...stall,
      daemonLog: log,
      trialAuthoredTaskRefs: new Set(['supplier-intake/1']),
    });
    expect(authored).toMatchObject({ failureClass: 'model', rule: 'authored-gate-unevaluable' });
    // A catalog recipe's gate, or any one gate outside the authored set, stays infra.
    expect(
      classifyTrial({ ...stall, daemonLog: log, trialAuthoredTaskRefs: new Set(['other/1']) }),
    ).toMatchObject({ failureClass: 'infra', rule: 'gate-unevaluable' });
    const mixed = `${log}\n2026-10-30T18:20:00Z ERROR [tasks] [gate] supplier-intake/2 step "scope" could not be evaluated — pausing without consuming an attempt: unresolved {{reviewId}}`;
    expect(
      classifyTrial({
        ...stall,
        daemonLog: mixed,
        trialAuthoredTaskRefs: new Set(['supplier-intake/1']),
      }),
    ).toMatchObject({ failureClass: 'infra', rule: 'gate-unevaluable' });
  });

  it('a pause nothing recovered → model task-paused-unrecovered, not model-default', () => {
    const log =
      '2026-10-06T03:00:00Z INFO [tasks] p/4 paused for help (gate_exhausted) at step "evaluate"';
    const c = classifyTrial({ ...stall, daemonLog: log });
    expect(c).toMatchObject({ failureClass: 'model', rule: 'task-paused-unrecovered' });
  });

  it('a pause the task came back from is not task-paused-unrecovered', () => {
    // crewlog/1 paused on a stalled step and was active again when the
    // refactor-module trial ended (qwen3.8-flash-next, 2026-12-08).
    const log = [
      '2026-12-08T14:40:00Z INFO [tasks] crewlog/1 paused for help (step_stalled)',
      '2026-12-08T14:40:09Z INFO [tasks] crewlog/1 resumed',
    ].join('\n');
    const recovered = classifyTrial({
      ...stall,
      daemonLog: log,
      taskStatusesAtEnd: new Map([['crewlog/1', 'active']]),
    });
    expect(recovered).toMatchObject({ failureClass: 'model', rule: 'model-default' });
    const stillPaused = classifyTrial({
      ...stall,
      daemonLog: `${log}\n2026-12-08T14:50:00Z INFO [tasks] crewlog/2 paused for help (gate_exhausted)`,
      taskStatusesAtEnd: new Map([
        ['crewlog/1', 'active'],
        ['crewlog/2', 'paused'],
      ]),
    });
    expect(stillPaused).toMatchObject({
      rule: 'task-paused-unrecovered',
      evidence: expect.stringContaining('crewlog/2'),
    });
  });

  it('repeated Jinja role-alternation 500s → infra chat-template-500', () => {
    const line =
      'ERROR Jinja Exception: Conversation roles must alternate user/assistant/user/assistant/...';
    const c = classifyTrial({ ...stall, daemonLog: Array(4).fill(line).join('\n') });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'chat-template-500' });
  });

  it('CUDA invalid-argument + llama SIGABRT → infra cuda-engine-crash', () => {
    const c = classifyTrial({
      ...stall,
      daemonLog: [
        '[chat] [llama-server] CUDA error: invalid argument',
        '[chat] [llama-server] current device: 0, in function ggml_cuda_kernel_launch',
        '[chat] [llama-server] exited (code=null signal=SIGABRT)',
      ].join('\n'),
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'cuda-engine-crash' });
  });

  it('structured native incident attributes a stall even if daemon tail rolled over', () => {
    const nativeIncidentLog = JSON.stringify({
      incidentId: 'native-55121-1234',
      expected: false,
      signal: 'SIGABRT',
      panicKind: 'cuda-invalid-argument',
      panicLine: '[llama-server] CUDA error: invalid argument',
    });
    const c = classifyTrial({ ...stall, daemonLog: 'later unrelated output', nativeIncidentLog });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'cuda-engine-crash' });
  });

  it('structured CUDA incident takes precedence over a generic runner crash', () => {
    const c = classifyTrial({
      success: false,
      failureMode: 'crash',
      reason: 'runner crashed: fetch failed',
      nativeIncidentLog: JSON.stringify({
        incidentId: 'native-55121-1234',
        expected: false,
        signal: 'SIGABRT',
        panicKind: 'cuda-invalid-argument',
      }),
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'cuda-engine-crash' });
  });

  it('a generic runner crash without a native signature stays daemon-crash', () => {
    const c = classifyTrial({
      success: false,
      failureMode: 'crash',
      reason: 'runner crashed: service connection closed',
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'daemon-crash' });
  });

  it('an isolated CUDA error without a child abort is not enough to re-blame the trial', () => {
    const c = classifyTrial({
      ...stall,
      daemonLog: '[chat] [llama-server] CUDA error: invalid argument\nengine recovered',
    });
    expect(c).toMatchObject({ failureClass: 'model', rule: 'model-default' });
  });

  it('one Jinja 500 is recoverable — stays model', () => {
    const c = classifyTrial({
      ...stall,
      daemonLog: 'ERROR Jinja Exception: Conversation roles must alternate user/assistant',
    });
    expect(c.failureClass).toBe('model');
  });

  it('voorman-is-meester scheduler deadlock → infra', () => {
    const line =
      '[tasks] [scheduler] tank-combat-arcade: skip meester nudge — voorman is the Meester';
    const c = classifyTrial({ ...stall, daemonLog: Array(56).fill(line).join('\n') });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'scheduler-voorman-deadlock' });
  });

  it('all-drafts-await-activation scheduler deadlock → infra', () => {
    // An unattended trial has nobody to activate a draft, so the scheduler's
    // (correct) refusal to nudge means the run can only go silent.
    const line =
      '[tasks] [scheduler] piano-practice: skip meester nudge — only draft task(s) await activation; not nudging or stabilizing';
    const c = classifyTrial({ ...stall, daemonLog: Array(21).fill(line).join('\n') });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'scheduler-draft-deadlock' });
  });

  it('a couple of draft skips are routine — stays model', () => {
    const line =
      '[tasks] [scheduler] piano-practice: skip meester nudge — only draft task(s) await activation; not nudging or stabilizing';
    const c = classifyTrial({ ...stall, daemonLog: Array(3).fill(line).join('\n') });
    expect(c.failureClass).toBe('model');
  });

  it('log signatures do NOT apply to non-stall failures', () => {
    // A success-check-false trial with an incidental old render-start in
    // the log must not be re-blamed on infra.
    const c = classifyTrial({
      success: false,
      failureMode: 'success-check-false',
      reason: 'deliverable failed the success check',
      daemonLog: '[native] [sd-server] [INFO ] stable-diffusion.cpp:3395 - generate_image 512x512',
    });
    expect(c.failureClass).toBe('model');
  });
});

describe('summarizeNativeEngineIncidents', () => {
  it('retains recovered crash counts and ignores expected exits', () => {
    const summary = summarizeNativeEngineIncidents(
      [
        JSON.stringify({
          incidentId: 'native-1-100',
          expected: false,
          signal: 'SIGABRT',
          panicKind: 'cuda-invalid-argument',
          panicLine: 'CUDA error: invalid argument',
        }),
        JSON.stringify({ incidentId: 'native-2-200', expected: true, signal: 'SIGTERM' }),
        'partial-json',
      ].join('\n'),
    );
    expect(summary).toEqual({
      count: 1,
      kinds: { 'cuda-invalid-argument': 1 },
      incidentIds: ['native-1-100'],
      evidence: ['CUDA error: invalid argument'],
    });
  });
});

describe('classifyTrial — generalist-mode continuity rules', () => {
  const stalled = (daemonLog: string, reason = 'no real progress for 45m') => ({
    success: false,
    reason,
    failureMode: 'no-progress',
    daemonLog,
  });

  it('books a hosted-provider overflow as infra, not model/timeout', () => {
    const c = classifyTrial({
      success: false,
      reason: 'timed out',
      failureMode: 'timeout',
      daemonLog:
        '[anthropic] 400 invalid_request_error: prompt is too long: 214000 tokens > 200000 maximum',
    });
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'cloud-context-overflow' });
  });

  it('a fanout that never fanned out is infra', () => {
    const c = classifyTrial(
      stalled('[service] [fanout] p/1 step "draft": skipping fanout — overFile missing'),
    );
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'fanout-skipped' });
  });

  it('a barrier that could not release is infra', () => {
    const c = classifyTrial(stalled('[service] fanout barrier release failed for p/1: boom'));
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'fanout-barrier-stuck' });
  });

  it('a CLI session that could not be resumed is infra', () => {
    const c = classifyTrial(stalled('[anthropic-cli] SessionResumeError: could not resume 1234'));
    expect(c).toMatchObject({ failureClass: 'infra', rule: 'cli-resume-failed' });
  });

  it('LLM compaction failing twice while force-fit carries the window is infra', () => {
    const log = [
      'pressure#a COMPACT-END afterMs=30 removed=0 nope',
      'pressure#a FORCE-FIT truncated=3 savedChars=1000',
      'pressure#a COMPACT-END afterMs=31 removed=0 nope',
      'pressure#a FORCE-FIT truncated=2 savedChars=800',
    ].join('\n');
    expect(classifyTrial(stalled(log))).toMatchObject({
      failureClass: 'infra',
      rule: 'compaction-degraded',
    });
  });

  it('a compaction loop halt, a hard budget trip and a read-tool abort storm stay model', () => {
    expect(
      classifyTrial(
        stalled('this turn triggered context compaction 2 times without making progress'),
      ),
    ).toMatchObject({ failureClass: 'model', rule: 'compaction-loop' });
    expect(
      classifyTrial(
        stalled(
          '[task-budget] p/1 HARD threshold (turns): 60 turns / 90000 out-tok (tier=medium) — pausing task for help',
        ),
      ),
    ).toMatchObject({ failureClass: 'model', rule: 'task-budget-hard-pause' });
    const aborts = Array.from(
      { length: 3 },
      () =>
        '[mlx] aborting — `read_task_notes` was called 4 times this turn without making progress.',
    ).join('\n');
    expect(classifyTrial(stalled(aborts))).toMatchObject({
      failureClass: 'model',
      rule: 'tool-repeat-abort-storm',
    });
  });

  it('none of the log-signature rules apply to a crisp non-stall failure', () => {
    const c = classifyTrial({
      success: false,
      reason: 'sniff failed: index.html missing',
      failureMode: 'artifact-missing',
      daemonLog: '[service] fanout barrier release failed for p/1: boom',
    });
    expect(c).toMatchObject({ failureClass: 'model', rule: 'model-default' });
  });
});

describe('classifyTrial — ungradable trials', () => {
  it('files a runtime layer that could not start as a grader failure', () => {
    const c = classifyTrial({
      success: false,
      reason:
        'p/workspace/index.html passed sniff but could not be graded: runtime layer unavailable (chromium unavailable: no browser)',
    });
    expect(c).toMatchObject({ failureClass: 'grader', rule: 'grader-unavailable' });
  });

  it('files a missing grader tool as a grader failure', () => {
    const c = classifyTrial({
      success: false,
      reason:
        'grader tool unavailable: the Vitest runner that grades this scenario is not installed',
    });
    expect(c.failureClass).toBe('grader');
  });

  it('never re-files an advisory runtime-layer success', () => {
    const c = classifyTrial({
      success: true,
      reason: 'p/workspace/index.html passed sniff; runtime layer unavailable',
    });
    expect(c.failureClass).toBe('pass');
  });
});

describe('qualification evidence alongside an artifact failure', () => {
  const failedArtifact = {
    success: false,
    failureMode: 'chat-stalled',
    reason: 'chat stalled for 301s',
  };
  it('retains provider incompleteness even when the main failure is a stall', () => {
    expect(
      classifyTrial({
        ...failedArtifact,
        qualificationIssues: [
          'artifact checks did not pass',
          'API provider returned 2 incomplete response(s): max_messages=2',
        ],
      }),
    ).toMatchObject({ failureClass: 'infra', rule: 'api-response-incomplete' });
  });
  it('separates absent telemetry from an incomplete provider response', () => {
    expect(
      classifyTrial({
        ...failedArtifact,
        qualificationIssues: [
          'artifact checks did not pass',
          'API result telemetry is missing for 1 request(s)',
        ],
      }),
    ).toMatchObject({ failureClass: 'grader', rule: 'qualification-evidence' });
  });
  it('does not excuse a task failure just because the policy is assisted', () => {
    expect(
      classifyTrial({
        ...failedArtifact,
        qualificationIssues: [
          'artifact checks did not pass',
          'assisted diagnostic; not independent product qualification',
        ],
      }),
    ).toMatchObject({ failureClass: 'model', rule: 'model-default' });
  });
  it('preserves operator interruption precedence', () => {
    expect(
      classifyTrial({
        ...failedArtifact,
        failureMode: 'interrupted',
        qualificationIssues: ['API provider returned 1 incomplete response(s): max_messages=1'],
      }),
    ).toMatchObject({ failureClass: 'operator' });
  });
});

describe('readTaskStatusesAtEnd', () => {
  it('reads each task status from either state.json task shape', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-eval-statuses-'));
    try {
      const tasks = [
        { ref: 'crewlog/1', status: 'active' },
        { ref: 'crewlog/2', status: 'paused' },
      ];
      await writeFile(join(dir, 'state.json'), JSON.stringify({ tasks: { tasks } }));
      expect(Object.fromEntries(readTaskStatusesAtEnd(dir) ?? [])).toEqual({
        'crewlog/1': 'active',
        'crewlog/2': 'paused',
      });
      await writeFile(join(dir, 'state.json'), JSON.stringify({ tasks }));
      expect(readTaskStatusesAtEnd(dir)?.get('crewlog/2')).toBe('paused');
      expect(readTaskStatusesAtEnd(join(dir, 'missing'))).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('readTrialAuthoredTaskRefs', () => {
  it('names the tasks run from a recipe saved during the trial', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-eval-authored-'));
    try {
      await writeFile(
        join(dir, 'history.jsonl'),
        `${JSON.stringify({
          kind: 'craftbook.created',
          details: { id: 'inventory-health-report', name: 'Inventory Health Report' },
        })}\n${JSON.stringify({ kind: 'gezel.created', details: {} })}\n`,
      );
      await mkdir(join(dir, 'project-history'));
      const task = (ref: string, catalogId: string) =>
        JSON.stringify({
          kind: 'task.created',
          details: { ref, sourceCraftbookIds: [{ role: 'main', catalogId, sourceId: 'local' }] },
        });
      await writeFile(
        join(dir, 'project-history', 'inventory-health-check.jsonl'),
        `${task('inventory-health-check/1', 'inventory-health-report')}\nnot json\n${task('inventory-health-check/2', 'press-release')}\n`,
      );
      expect([...readTrialAuthoredTaskRefs(dir)]).toEqual(['inventory-health-check/1']);
      expect(readTrialAuthoredTaskRefs(join(dir, 'missing')).size).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

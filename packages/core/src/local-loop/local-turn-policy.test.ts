import { describe, expect, it, vi } from 'vitest';
import { salvageImmediateFileWriteArgs } from './immediate-write-salvage.js';
import {
  ConstrainedWriteRecovery,
  FileWriteOutcomes,
  LOCAL_TURN_LIMITS,
  LocalTurnPolicy,
  UNATTENDED_TOOL_ROUNDS,
  compactLocalTurn,
  isMissingRepairTargetOutput,
  isNoProgressTurnMessage,
  planFileTurn,
  toolRoundLimit,
  turnCheckpoint,
} from './local-turn-policy.js';
import { ToolFailureTracker } from './tool-failure-tracker.js';

const tools = ['read_file', 'write_file', 'replace_in_file'].map((name) => ({
  type: 'function' as const,
  function: { name, description: '', parameters: {} },
}));

describe('file intent without harness wording', () => {
  it.each(['src/worker.py', 'notes/release.rst', 'assets/catalog.xml', 'workspace/index.html'])(
    'does not treat a mention of %s as an instruction to overwrite it',
    (path) => {
      expect(planFileTurn(`Explain what ${path} is for. Do not edit it.`, tools).kind).toBe(
        'ordinary',
      );
    },
  );
  it.each(['src/worker.py', 'notes/release.rst', 'views/dashboard.html'])(
    'recognizes ordinary creation and repair requests for %s',
    (path) => {
      expect(
        planFileTurn(`First step: create ${path} from scratch using write_file.`, tools).kind,
      ).toBe('create-file');
      expect(
        planFileTurn(
          `The acceptance checks for \`${path}\` failed. Please correct the existing file.`,
          tools,
        ).kind,
      ).toBe('repair-file');
      expect(
        planFileTurn(
          `Tests are still failing in \`${path}\`; investigate and fix the regression.`,
          tools,
        ).kind,
      ).toBe('repair-file');
    },
  );
  it('gives explicit intent precedence over text and never invents a mutation tool', () => {
    const intent = { kind: 'repair-file' as const, path: 'lib/decoder.rs' };
    expect(planFileTurn('Write the file now.', tools, intent).kind).toBe('repair-file');
    expect(planFileTurn('Write the file now.', [tools[0]!], intent).kind).toBe('ordinary');
  });
});

describe('filename-independent text salvage', () => {
  const html = '<!doctype html><html><body><script>console.log(1)</script></body></html>';
  it('requires an identifiable target instead of defaulting to a homepage', () => {
    expect(salvageImmediateFileWriteArgs(html, 'Finish the file.')).toBeNull();
    expect(salvageImmediateFileWriteArgs(html, 'Create views/mobile.html now.')).toEqual({
      path: 'views/mobile.html',
      content: html,
    });
    expect(salvageImmediateFileWriteArgs(html, 'Finish the file.', 'views/preview.html')).toEqual({
      path: 'views/preview.html',
      content: html,
    });
  });
});

describe('shared recovery budgets', () => {
  it('does not refresh a budget when the malformed call changes', () => {
    const policy = new LocalTurnPolicy();
    expect(policy.retry('malformed', 'one')).toBe(true);
    expect(policy.retry('malformed', 'two')).toBe(true);
    expect(policy.retry('malformed', 'three')).toBe(false);
  });
  it('stops a repeated malformed call and bounds rescue and continuation attempts', () => {
    const policy = new LocalTurnPolicy();
    expect(policy.retry('malformed', 'same')).toBe(true);
    expect(policy.retry('malformed', 'same')).toBe(false);
    expect(policy.requireProgressRetry()).toBe(1);
    expect(policy.requireProgressRetry()).toBe(2);
    expect(() => policy.requireProgressRetry()).toThrow('without a successful workspace mutation');
    for (let i = 0; i < 6; i++) expect(policy.retry('writeContinuations')).toBe(true);
    expect(policy.retry('writeContinuations')).toBe(false);
  });
  it('recognizes its own no-progress error, and the older per-kind wording', () => {
    const policy = new LocalTurnPolicy();
    policy.requireProgressRetry();
    policy.requireProgressRetry();
    let message = '';
    try {
      policy.requireProgressRetry();
    } catch (err) {
      message = (err as Error).message;
    }
    expect(isNoProgressTurnMessage(message)).toBe(true);
    expect(
      isNoProgressTurnMessage(
        '[llama-cpp] direct file-work turn ended without a successful workspace mutation after 2 corrective nudge(s).',
      ),
    ).toBe(true);
    expect(isNoProgressTurnMessage('[llama-cpp] timed out after 180s')).toBe(false);
  });
  it('checks cancellation and the awake-time deadline before allowing rescue', () => {
    const ctrl = new AbortController();
    const expired = vi.fn(() => false);
    const policy = new LocalTurnPolicy(
      turnCheckpoint(ctrl.signal, expired, () => new Error('deadline')),
    );
    expect(policy.retry('noProgress')).toBe(true);
    expired.mockReturnValue(true);
    expect(() => policy.retry('noProgress')).toThrow('deadline');
    ctrl.abort();
    expect(() => policy.retry('noProgress')).toThrow(/cancelled|stopped/i);
  });
});

describe('shared compaction', () => {
  function adapter() {
    return {
      messages: [
        { role: 'system', content: 'stable' },
        { role: 'system', content: 'volatile' },
        { role: 'user', content: 'prior' },
        { role: 'assistant', content: 'reply' },
        { role: 'user', content: 'active' },
        { role: 'tool', content: 'active result' },
      ],
      turnStart: 4,
      estimatedTokens: 900,
      numCtx: 1000,
      request: vi.fn(async () => ({ syntheticContent: 'summary' })),
      replace: vi.fn(),
      warn: vi.fn(),
      completed: vi.fn(),
    };
  }
  it('preserves system bands and active tool exchanges, spending one compaction', async () => {
    const a = adapter();
    const policy = new LocalTurnPolicy();
    expect(await compactLocalTurn(policy, a)).toBe(true);
    expect(a.request).toHaveBeenCalledWith({
      priorMessages: a.messages.slice(2, 4),
      estimatedTokens: 900,
      numCtx: 1000,
      replacedChars: 'prior'.length + 'reply'.length,
    });
    expect(a.replace).toHaveBeenCalledWith(2, 2, 'summary');
    expect(await compactLocalTurn(policy, a, true)).toBe(false);
    expect(a.request).toHaveBeenCalledTimes(1);
  });
  it('counts the tool results it will drop in what a fold replaces', async () => {
    const a = adapter();
    a.messages.splice(4, 0, { role: 'tool', content: 'x'.repeat(500) });
    a.turnStart = 5;
    await compactLocalTurn(new LocalTurnPolicy(), a);
    expect(a.request).toHaveBeenCalledWith(
      expect.objectContaining({
        priorMessages: a.messages.slice(2, 4),
        replacedChars: 'prior'.length + 'reply'.length + 500,
      }),
    );
  });
  it('waits for the shared context limit, and for nothing below it', async () => {
    const below = adapter();
    below.estimatedTokens = 840;
    expect(await compactLocalTurn(new LocalTurnPolicy(), below)).toBe(false);
    expect(below.request).not.toHaveBeenCalled();
    const at = adapter();
    at.estimatedTokens = 850;
    expect(await compactLocalTurn(new LocalTurnPolicy(), at)).toBe(true);
  });
  it('leaves history alone when the host declines the fold', async () => {
    const a = adapter();
    a.request.mockResolvedValue(null as unknown as { syntheticContent: string });
    expect(await compactLocalTurn(new LocalTurnPolicy(), a)).toBe(false);
    expect(a.replace).not.toHaveBeenCalled();
    expect(a.completed).not.toHaveBeenCalled();
  });
  it('does not retry a failing compactor or replace history after cancellation', async () => {
    const a = adapter();
    const policy = new LocalTurnPolicy();
    a.request.mockRejectedValue(new Error('unavailable'));
    expect(await compactLocalTurn(policy, a)).toBe(false);
    expect(await compactLocalTurn(policy, a, true)).toBe(false);
    expect(a.request).toHaveBeenCalledTimes(1);
    const ctrl = new AbortController();
    a.request.mockImplementation(async () => {
      ctrl.abort();
      return { syntheticContent: 'late' };
    });
    const cancelled = new LocalTurnPolicy(
      turnCheckpoint(
        ctrl.signal,
        () => false,
        () => new Error('deadline'),
      ),
    );
    await expect(compactLocalTurn(cancelled, a)).rejects.toThrow(/cancelled|stopped/i);
    expect(a.replace).not.toHaveBeenCalled();
  });
});

describe('missing repair target detection', () => {
  // A read reports absence in whatever wording its transport produced, so the
  // read arm has to be as broad as cross-drawer-read-tools' own sniff.
  it.each([
    'read_file "tests/migrate.test.ts": file not found in workspace: tests/migrate.test.ts',
    'read_file "tests/migrate.test.ts": not found',
    'read_file "tests/migrate.test.ts": ENOENT: no such file or directory',
    'read_file "tests/migrate.test.ts": 404',
  ])('treats a read that answers absence as a missing target: %s', (output) => {
    expect(isMissingRepairTargetOutput('read_file', `ERROR: ${output}`)).toBe(true);
  });

  it('does not take the text of a file for a failed read', () => {
    const file = "12→  if (!user) throw new Error('User not found');\n13→  res.status(404);";
    expect(isMissingRepairTargetOutput('read_file', file)).toBe(false);
    expect(
      isMissingRepairTargetOutput(
        'read_files',
        `Read 1/1 files\nOK src/api.js lines=12-13\n\n--- src/api.js (lines=12-13) ---\n${file}`,
      ),
    ).toBe(false);
  });

  it('sees one missing file in a batch read', () => {
    expect(
      isMissingRepairTargetOutput(
        'read_files',
        'Read 1/2 files\nOK src/api.js lines=1-9 complete\nERROR tests/migrate.test.ts [not_found] file not found in workspace',
      ),
    ).toBe(true);
  });

  it('recognizes the surgical-edit wording', () => {
    expect(
      isMissingRepairTargetOutput(
        'replace_in_file',
        'Cannot edit tests/migrate.test.ts: file does not exist (ENOENT: no such file or directory). Use `write_file` to create it first.',
      ),
    ).toBe(true);
  });

  // The load-bearing negative: the file IS there and only the anchor is
  // missing. Reading this as absence would rewrite a whole file that just
  // needed a better `find` string.
  it('does not treat a missing find-anchor as a missing file', () => {
    expect(
      isMissingRepairTargetOutput(
        'replace_in_file',
        '`find` string was not found in tests/migrate.test.ts',
      ),
    ).toBe(false);
  });

  it('does not fire on ordinary tool failures', () => {
    expect(isMissingRepairTargetOutput('validate', 'tsc: 3 errors')).toBe(false);
    expect(isMissingRepairTargetOutput('read_file', 'ok: 42 lines')).toBe(false);
  });
});

describe('grounding recovery', () => {
  const roster = [
    ...tools,
    { type: 'function' as const, function: { name: 'search', description: '', parameters: {} } },
  ];
  const refusal =
    'Not saved: no source evidence has been collected. Your next tool call must be `search`.';

  it('holds the requested lookup until success, then keeps research open', () => {
    const recovery = new ConstrainedWriteRecovery();
    const tracker = new ToolFailureTracker();
    const record = (name: string, output: string) =>
      recovery.recordResult(name, output, tracker.recordResult(name, output), roster);
    record('read_file', 'Read notes');
    expect(recovery.active).toBe(false);
    record('write_file', refusal);
    expect(recovery).toMatchObject({ active: true, lookupPending: 'search' });
    record('read_file', 'Read notes');
    record('search', 'ERROR: temporarily unavailable');
    expect(recovery.lookupPending).toBe('search');
    record('search', 'Found three sources');
    expect(recovery).toMatchObject({ active: true, lookupPending: null });
    expect(new ConstrainedWriteRecovery().active).toBe(false);
  });

  it('reopens the existing tool roster after a fragmentary rewrite is refused', () => {
    const recovery = new ConstrainedWriteRecovery();
    const output = 'ERROR: Refusing to replace src/widget.js with a much shorter source file.';
    recovery.recordResult(
      'write_file',
      output,
      new ToolFailureTracker().recordResult('write_file', output),
      tools,
    );
    expect(recovery).toMatchObject({ active: true, lookupPending: null });
  });

  it('never introduces a tool absent from the authorized roster', () => {
    const recovery = new ConstrainedWriteRecovery();
    recovery.recordResult(
      'write_file',
      refusal,
      new ToolFailureTracker().recordResult('write_file', refusal),
      tools,
    );
    expect(recovery).toMatchObject({ active: true, lookupPending: null });
  });
});

describe('toolRoundLimit', () => {
  it('keeps the ordinary cap unless a turn asks for its own', () => {
    expect(toolRoundLimit(undefined)).toBe(LOCAL_TURN_LIMITS.iterations);
    expect(toolRoundLimit(Number.NaN)).toBe(LOCAL_TURN_LIMITS.iterations);
    expect(toolRoundLimit(UNATTENDED_TOOL_ROUNDS)).toBe(UNATTENDED_TOOL_ROUNDS);
    expect(toolRoundLimit(12.7)).toBe(12);
  });

  it('never runs a turn unbounded, and never below one round', () => {
    expect(toolRoundLimit(Number.POSITIVE_INFINITY)).toBe(LOCAL_TURN_LIMITS.iterations);
    expect(toolRoundLimit(1_000_000)).toBe(UNATTENDED_TOOL_ROUNDS);
    expect(toolRoundLimit(0)).toBe(1);
  });
});

describe('FileWriteOutcomes', () => {
  it('names what landed, and what never did', () => {
    const writes = new FileWriteOutcomes();
    writes.record('a.ts', true);
    writes.record('b.ts', false);
    writes.record('c.ts', false);
    expect(writes.missing).toEqual(['b.ts', 'c.ts']);
    writes.record('b.ts', true);
    expect(writes.closing()).toBe(
      'I wrote `a.ts`, `b.ts` to the workspace. I could not write `c.ts`.',
    );
  });

  it('does not count a refused rewrite of a file that already landed as missing', () => {
    const writes = new FileWriteOutcomes();
    writes.record('a.ts', true);
    writes.record('a.ts', false);
    expect(writes.missing).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  WORKSPACE_READ_MAX_RANGE_LINES,
  WORKSPACE_READ_MAX_RESULT_BYTES,
  type WorkspaceReadFileSuccess,
} from '../schemas/api.js';
import type { Task, TaskNote } from '../schemas/task.js';
import { MessageGezelInputSchema } from './inputs/team.js';
import {
  REANCHOR_MAX_CHARS,
  advanceGateFailureText,
  advanceTaskStepText,
  artifactCompletionHint,
  askUserQuestionText,
  cappedWorkspaceReadEnd,
  cappedWorkspaceReadRange,
  clipAtWord,
  closingTaskNote,
  computedFrom,
  computedText,
  countLineChanges,
  createTaskText,
  crewMemberNamedIn,
  formatWorkspaceRead,
  gateLoopBackTarget,
  listDirMissingText,
  listGezelsText,
  listScriptsText,
  nearbyPathMatches,
  readArtifactText,
  reanchorText,
  reroutedTool,
  scriptRunText,
  sliceWorkspaceText,
  stepCheckedArtifactPaths,
  stepCompletionMode,
  toolErrorText,
  withLineNumbers,
  workspaceReadRangeError,
} from './results.js';

const lines = (n: number, text = (i: number) => `line ${i}`) =>
  Array.from({ length: n }, (_, i) => text(i + 1)).join('\n');

function ok(result: ReturnType<typeof sliceWorkspaceText>): WorkspaceReadFileSuccess {
  if (result.status !== 'ok') throw new Error(`expected ok, got ${result.code}: ${result.error}`);
  return result;
}

describe('scriptRunText', () => {
  it('names the SDK entry point a failed run imported from wrongly', () => {
    const { text, isError } = scriptRunText({
      runId: 'r1',
      status: 'error',
      error:
        "SyntaxError: The requested module '@bendyline/gezel-sdk/checks' does not provide an export named 'defineScript'",
      callsSummary: [],
    });
    expect(isError).toBe(true);
    expect(text).toContain('`defineScript` is exported from "@bendyline/gezel-sdk"');
  });

  it('leaves other failures as they were', () => {
    const { text } = scriptRunText({
      runId: 'r1',
      status: 'error',
      error: 'ReferenceError: x is not defined',
      callsSummary: [],
    });
    expect(text).toBe('ReferenceError: x is not defined');
  });
});

describe('toolErrorText', () => {
  it('prefixes the code and appends retryability and the next step only when given', () => {
    expect(toolErrorText('boom')).toBe('boom');
    expect(toolErrorText('boom', { code: 'E1', retryable: false, hint: 'read it first' })).toBe(
      '[E1] boom\nRetryable: false\nNext: read it first',
    );
  });
});

describe('advanceGateFailureText', () => {
  it('frames an outcome review as findings to fix, not a failed attempt', () => {
    const text = advanceGateFailureText('p/3', 'outcome', {
      message: 'A reviewer … found these problems:\n\n1. `a.md` — fix it',
      attempt: 1,
      maxAttempts: 1,
      review: 'fresh',
    });
    expect(text).toContain('[outcome_review]');
    expect(text).toContain('the contract checks passed, and a review found problems to fix first');
    expect(text).toContain('1. `a.md` — fix it');
    expect(text).not.toContain('attempt 1/1');
  });

  it('tells a reviewer whose rejection sent the work back to end its turn (choplifter)', () => {
    const text = advanceGateFailureText('p/1', 'evaluate', {
      message: '- tasks/1/verdict.md fails "no criterion is marked FAIL": found "FAIL"',
      attempt: 1,
      maxAttempts: 3,
      paused: false,
      loopedBackTo: { id: 'build', name: 'Build' },
    });
    expect(text).toContain('[gate_looped_back]');
    expect(text).toContain('sent the work back to "Build" (round 1/3)');
    expect(text).toContain('End your turn now');
    expect(text).toContain('Retryable: false');
    expect(text).not.toContain('call `advance_task_step` again');
  });

  it('keeps the retry wording when the step is still the active one', () => {
    const text = advanceGateFailureText('p/1', 'build', {
      message: '- index.html is under 2048 bytes',
      attempt: 1,
      maxAttempts: 4,
      paused: false,
    });
    expect(text).toContain('[gate_rejected]');
    expect(text).toContain('call `advance_task_step` again');
  });

  it('reports a pause, not a loop-back, when the budget ran out', () => {
    const text = advanceGateFailureText('p/1', 'evaluate', {
      message: '- verdict says FAIL',
      attempt: 3,
      maxAttempts: 3,
      paused: true,
      loopedBackTo: { id: 'build', name: 'Build' },
    });
    expect(text).toContain('PAUSED');
    expect(text).not.toContain('gate_looped_back');
  });
});

describe('gateLoopBackTarget', () => {
  const task = (activeStepId: string, status: Task['status'] = 'active') =>
    ({
      status,
      activeStepId,
      craftbook: {
        steps: [
          { id: 'build', name: 'Build' },
          { id: 'evaluate', name: 'Evaluate' },
        ],
      },
    }) as unknown as Task;

  it('names the step a rejection moved the task to', () => {
    expect(gateLoopBackTarget(task('build'), 'evaluate')).toEqual({ id: 'build', name: 'Build' });
  });

  it('is undefined while the task is still on the step, or stopped', () => {
    expect(gateLoopBackTarget(task('evaluate'), 'evaluate')).toBeUndefined();
    expect(gateLoopBackTarget(task('build', 'paused'), 'evaluate')).toBeUndefined();
    expect(gateLoopBackTarget(undefined, 'evaluate')).toBeUndefined();
  });
});

describe('withLineNumbers', () => {
  it('right-aligns numbers to the widest one and keeps a trailing newline unnumbered', () => {
    expect(withLineNumbers('a\nb\n', 9)).toBe(' 9→a\n10→b\n');
    expect(withLineNumbers('only')).toBe('1→only');
    expect(withLineNumbers('')).toBe('');
  });
});

describe('sliceWorkspaceText', () => {
  it('returns a whole small file as complete, keeping its final newline', () => {
    const result = ok(sliceWorkspaceText('a.txt', 'one\ntwo\n', {}));
    expect(result).toMatchObject({
      content: 'one\ntwo\n',
      startLine: 1,
      endLine: 2,
      totalLines: 2,
      completeFile: true,
      eof: true,
      hasMore: false,
      truncated: false,
    });
    expect(result.bytesReturned).toBe(8);
  });

  it('drops a carriage return before each newline', () => {
    expect(ok(sliceWorkspaceText('a.txt', 'one\r\ntwo\r\n', {})).content).toBe('one\ntwo\n');
  });

  it('reports no total and points at the next line when a range ends before the file does', () => {
    const result = ok(sliceWorkspaceText('a.txt', lines(10), { startLine: 2, endLine: 4 }));
    expect(result).toMatchObject({
      content: 'line 2\nline 3\nline 4',
      endLine: 4,
      completeFile: false,
      hasMore: true,
      nextStartLine: 5,
      truncated: false,
    });
    expect(result.totalLines).toBeUndefined();
  });

  it('caps an open-ended read at the range limit and says the line limit stopped it', () => {
    const result = ok(sliceWorkspaceText('big.txt', lines(WORKSPACE_READ_MAX_RANGE_LINES + 5), {}));
    expect(result.linesReturned).toBe(WORKSPACE_READ_MAX_RANGE_LINES);
    expect(result.nextStartLine).toBe(WORKSPACE_READ_MAX_RANGE_LINES + 1);
    expect(result.truncationReason).toBe('line-limit');
  });

  it('stops early at the output budget and refuses a single line larger than it', () => {
    const wide = 'x'.repeat(Math.ceil(WORKSPACE_READ_MAX_RESULT_BYTES / 3));
    const result = ok(
      sliceWorkspaceText(
        'wide.txt',
        lines(6, () => wide),
        {},
      ),
    );
    expect(result.linesReturned).toBeLessThan(6);
    expect(result.truncationReason).toBe('output-limit');
    expect(result.nextStartLine).toBe(result.linesReturned + 1);

    const huge = sliceWorkspaceText(
      'huge.txt',
      'y'.repeat(WORKSPACE_READ_MAX_RESULT_BYTES + 1),
      {},
    );
    expect(huge).toMatchObject({ status: 'error', code: 'line-too-long' });
  });

  it('refuses a start past the end, but reads an empty file from line one', () => {
    expect(sliceWorkspaceText('a.txt', 'one\n', { startLine: 3 })).toMatchObject({
      status: 'error',
      code: 'range-out-of-bounds',
    });
    expect(ok(sliceWorkspaceText('empty.txt', '', {}))).toMatchObject({
      content: '',
      linesReturned: 0,
      completeFile: true,
    });
  });
});

describe('formatWorkspaceRead', () => {
  it('heads a numbered slice with its range and names the exact call for the rest', () => {
    const slice = ok(sliceWorkspaceText('src/a.ts', lines(10), { startLine: 2, endLine: 3 }));
    const text = formatWorkspaceRead(slice, false);
    expect(text.split('\n')[0]).toBe('[read_file path="src/a.ts" lines=2-3 totalLines=?]');
    expect(text).toContain('2→line 2\n3→line 3');
    expect(text).toContain(
      `next: read_file({"path":"src/a.ts","startLine":4,"endLine":${4 + WORKSPACE_READ_MAX_RANGE_LINES - 1}})`,
    );
  });

  it('marks a whole file complete with no hint, and returns raw content unframed', () => {
    const whole = ok(sliceWorkspaceText('a.txt', 'one\n', {}));
    expect(formatWorkspaceRead(whole, false)).toBe(
      '[read_file path="a.txt" lines=1-1 totalLines=1 complete]\n1→one\n',
    );
    expect(formatWorkspaceRead(whole, true)).toBe('one\n');
  });

  it('says when no lines came back and names the truncation reason', () => {
    const empty = ok(sliceWorkspaceText('empty.txt', '', {}));
    expect(formatWorkspaceRead(empty, false)).toContain('lines=none totalLines=0');
    expect(formatWorkspaceRead(empty, false)).toContain('(no lines returned)');
    const capped = ok(sliceWorkspaceText('big.txt', lines(WORKSPACE_READ_MAX_RANGE_LINES + 1), {}));
    expect(formatWorkspaceRead(capped, false)).toContain('truncated=line-limit');
  });
});

describe('cappedWorkspaceReadRange', () => {
  it('caps an oversized range 400 lines after its start and leaves the rest alone', () => {
    expect(cappedWorkspaceReadRange({ path: 'a.ts', startLine: 1, endLine: 1000 })).toEqual({
      path: 'a.ts',
      startLine: 1,
      endLine: WORKSPACE_READ_MAX_RANGE_LINES,
    });
    expect(cappedWorkspaceReadEnd(101, 5000)).toBe(100 + WORKSPACE_READ_MAX_RANGE_LINES);
    expect(cappedWorkspaceReadEnd(undefined, 1000)).toBe(WORKSPACE_READ_MAX_RANGE_LINES);
    const inRange = { path: 'a.ts', startLine: 3, endLine: 9 };
    expect(cappedWorkspaceReadRange(inRange)).toBe(inRange);
    expect(cappedWorkspaceReadEnd(5, undefined)).toBeUndefined();
    // A reversed range stays reversed, so the range check still refuses it.
    expect(
      workspaceReadRangeError(cappedWorkspaceReadRange({ startLine: 5, endLine: 4 })),
    ).toContain('must be greater than or equal');
  });
});

describe('workspaceReadRangeError', () => {
  it('refuses reversed and oversized ranges and allows the rest', () => {
    expect(workspaceReadRangeError({ startLine: 5, endLine: 4 })).toContain(
      'must be greater than or equal to startLine (5)',
    );
    expect(workspaceReadRangeError({ endLine: WORKSPACE_READ_MAX_RANGE_LINES + 1 })).toContain(
      `at most ${WORKSPACE_READ_MAX_RANGE_LINES} lines`,
    );
    expect(workspaceReadRangeError({ startLine: 1, endLine: WORKSPACE_READ_MAX_RANGE_LINES })).toBe(
      null,
    );
    expect(workspaceReadRangeError({})).toBe(null);
  });
});

describe('readArtifactText', () => {
  it('returns a complete read untouched', () => {
    expect(readArtifactText('a.md', 'body')).toBe('body');
    expect(
      readArtifactText('a.md', 'body', { startLine: 1, linesReturned: 3, totalLines: 3 }),
    ).toBe('body');
  });

  it('places a partial slice and names the exact call for the next one', () => {
    const text = readArtifactText('notes.md', 'middle', {
      startLine: 11,
      linesReturned: 10,
      totalLines: 30,
    });
    expect(text).toContain('[lines 11-20 of 30. Earlier lines are not included in this slice.');
    expect(text).toContain('Next: read_artifact({"path":"notes.md","startLine":21,"endLine":30})]');
  });

  it('says a final slice ends the file', () => {
    expect(
      readArtifactText('notes.md', 'tail', { startLine: 21, linesReturned: 10, totalLines: 30 }),
    ).toContain('End of file; no later lines.');
  });
});

describe('countLineChanges', () => {
  it('counts the lines a unified diff would add and remove', () => {
    expect(countLineChanges('a\nb\nc\n', 'a\nB\nc\n')).toEqual({ addedLines: 1, removedLines: 1 });
    expect(countLineChanges('a\nc\n', 'a\nb\nc\n')).toEqual({ addedLines: 1, removedLines: 0 });
    expect(countLineChanges('', 'x\ny\n')).toEqual({ addedLines: 2, removedLines: 0 });
    expect(countLineChanges('same\n', 'same\n')).toEqual({ addedLines: 0, removedLines: 0 });
  });

  it('keeps unchanged lines inside a rewritten middle out of the count', () => {
    expect(countLineChanges('h\n1\nk\n2\nt\n', 'h\nA\nk\nB\nt\n')).toEqual({
      addedLines: 2,
      removedLines: 2,
    });
  });

  it('treats a line with and without its final newline as different', () => {
    expect(countLineChanges('a\nb', 'a\nb\n')).toEqual({ addedLines: 1, removedLines: 1 });
  });
});

describe('reanchorText', () => {
  const content = `${lines(20)}\n`;

  it('reports the shift and re-numbers the edited region with context', () => {
    const text = reanchorText({
      path: 'f.txt',
      startLine: 10,
      addedLines: 2,
      removedLines: 1,
      content,
    });
    expect(text).toContain(
      'Every line after 10 shifted by +1 — line numbers from an earlier read_file are stale past that point.',
    );
    expect(text).toContain('f.txt now reads:\n 6→line 6');
    expect(text).toContain('15→line 15');
    expect(text).not.toContain('16→');
  });

  it('says nothing moved when the edit kept its length, and shows negative shifts', () => {
    expect(
      reanchorText({ path: 'f.txt', startLine: 1, addedLines: 1, removedLines: 1, content }),
    ).toContain('Line numbers elsewhere in the file are unchanged.');
    expect(
      reanchorText({ path: 'f.txt', startLine: 3, addedLines: 0, removedLines: 2, content }),
    ).toContain('shifted by -2');
  });

  it('truncates a window larger than its cap and stays silent with nothing to show', () => {
    const wide = `${lines(12, () => 'w'.repeat(400))}\n`;
    const text = reanchorText({
      path: 'w.txt',
      startLine: 1,
      addedLines: 12,
      removedLines: 0,
      content: wide,
    });
    expect(text).toContain('… (window truncated; re-read for the rest)');
    expect(text.length).toBeLessThan(REANCHOR_MAX_CHARS + 400);
    expect(
      reanchorText({ path: 'f.txt', startLine: 1, addedLines: 0, removedLines: 0, content: '' }),
    ).toBe('');
    expect(
      reanchorText({ path: 'f.txt', startLine: 50, addedLines: 0, removedLines: 3, content }),
    ).toBe('');
  });
});

describe('artifact completion hints', () => {
  it('reads automatic completion from a gated step and manual from an ungated one', () => {
    expect(stepCompletionMode(undefined)).toBe('unknown');
    expect(stepCompletionMode({ advanceWhen: { artifact: 'report.md' } })).toBe('automatic');
    expect(stepCompletionMode({})).toBe('manual');
  });

  it('tells the model whether saving submits the step', () => {
    expect(artifactCompletionHint(undefined)).toBe('');
    expect(artifactCompletionHint('automatic')).toContain(
      'the runtime will run its completion gate',
    );
    expect(artifactCompletionHint('manual')).toContain('call advance_task_step');
    expect(artifactCompletionHint('unknown')).toContain(
      'Follow the active craftbook completion rule',
    );
  });

  it('points at the artifact editor only where it is offered', () => {
    for (const mode of ['automatic', 'manual', 'unknown'] as const) {
      const plain = artifactCompletionHint(mode, { checkedByStep: true });
      expect(plain).not.toContain('replace_in_artifact');
      expect(artifactCompletionHint(mode, { checkedByStep: true, editable: true })).toBe(
        `${plain} To correct part of this file, call \`replace_in_artifact\` with only the text that changes; do not save the whole file again.`,
      );
    }
    expect(artifactCompletionHint(undefined, { editable: true })).toBe('');
  });
});

describe('list_dir on a path that is not a folder', () => {
  it('suggests the same name with an extension or in another case, under the same parent', () => {
    expect(
      nearbyPathMatches('data/repairs', [{ name: 'Repairs.JSON' }, { name: 'repair-log.md' }]),
    ).toEqual(['data/Repairs.JSON']);
    expect(nearbyPathMatches('notes', [{ name: 'notes.md' }, { name: 'notes.txt' }])).toEqual([
      'notes.md',
      'notes.txt',
    ]);
  });

  it('reads plainly with and without a suggestion', () => {
    expect(listDirMissingText('drafts', 'missing')).toBe('No folder or file exists at `drafts`.');
    expect(listDirMissingText('notes', 'missing', ['notes.md', 'notes.txt'])).toBe(
      'No folder or file exists at `notes`. Did you mean `notes.md` or `notes.txt`?',
    );
  });
});

describe('stepCheckedArtifactPaths', () => {
  it('lists the artifact files a step gate and checkpoint read, normalized', () => {
    expect(
      stepCheckedArtifactPaths({
        gate: {
          at: 'completion',
          checks: [
            { kind: 'minBytes', file: 'artifacts/handover.md', artifact: true, bytes: 40 },
            { kind: 'sniff', file: 'handover.md', artifact: true, sniff: 'nonempty' },
            { kind: 'minBytes', file: 'src/app.ts', bytes: 1 },
          ],
        },
        advanceWhen: { file: 'tasks/1/notes.md', artifact: true },
      }),
    ).toEqual(['handover.md', 'tasks/1/notes.md']);
    expect(stepCheckedArtifactPaths(undefined)).toEqual([]);
  });
});

describe('a question card that names a colleague', () => {
  const crew = [
    { id: 'eval-craftsperson', name: 'Eval craftsperson' },
    { id: 'eval-colleague', name: 'Eval colleague' },
    { id: 'ada', name: 'Ada' },
  ];

  it('finds a crew member by id or name, never the asker or a word inside another', () => {
    expect(
      crewMemberNamedIn(
        'I need you to ask eval-colleague to read crew-brief.md',
        crew,
        'eval-craftsperson',
      )?.id,
    ).toBe('eval-colleague');
    expect(crewMemberNamedIn('Should Ada review it?', crew, 'eval-craftsperson')?.id).toBe('ada');
    expect(crewMemberNamedIn('Is the cadastre ready?', crew, 'eval-craftsperson')).toBeUndefined();
    expect(crewMemberNamedIn('Eval craftsperson here', crew, 'eval-craftsperson')).toBeUndefined();
  });

  it('ignores a name that is only a word in the sentence', () => {
    const named = [
      { id: 'max', name: 'Max' },
      { id: 'grace', name: 'Grace' },
    ];
    expect(crewMemberNamedIn('What max length should the title be?', named, 'ada')).toBeUndefined();
    expect(crewMemberNamedIn('Max length: 60 or 80?', named, 'ada')).toBeUndefined();
    expect(crewMemberNamedIn('Keep it short. Max two lines?', named, 'ada')).toBeUndefined();
    expect(crewMemberNamedIn('Options:\n- Grace period of 7 days?', named, 'ada')).toBeUndefined();
    expect(crewMemberNamedIn('Should Max review this first?', named, 'ada')?.id).toBe('max');
    expect(crewMemberNamedIn('Max is busy. Can Grace take it?', named, 'ada')?.id).toBe('grace');
    const second = [{ id: 'max-2', name: 'Max' }];
    expect(crewMemberNamedIn('Is max-2 free?', second, 'ada')?.id).toBe('max-2');
  });

  it('points at message_gezel with its real argument after the card', () => {
    expect(
      askUserQuestionText('q1', false, { id: 'eval-colleague', name: 'Eval colleague' }),
    ).toMatch(
      /\n\nThis card goes to the person using the app, not to Eval colleague\. To give Eval colleague the work, call message_gezel\(\{ gezel: "eval-colleague", message: "<what Eval colleague should do>" \}\) once the answer arrives\.$/,
    );
    const call = askUserQuestionText('q1', false, { id: 'ada', name: 'Ada' }).match(
      /message_gezel\(\{ (.*) \}\)/,
    )?.[1];
    const keys = [...(call ?? '').matchAll(/(?:^|, )(\w+): /g)].map((match) => match[1]);
    expect(keys).toEqual(['gezel', 'message']);
    expect(
      MessageGezelInputSchema.safeParse(Object.fromEntries(keys.map((key) => [key, 'ada'])))
        .success,
    ).toBe(true);
    expect(askUserQuestionText('q1', false)).not.toContain('message_gezel');
  });
});

describe('list_scripts', () => {
  const gate = (name: string) => ({
    name,
    meta: {
      kind: 'gate',
      description: `Gate: ${name} holds.`,
      inputs: { file: { type: 'string', required: true } },
      requires: ['workspace.read'],
    },
  });
  const storeRecords = {
    name: 'storeRecords',
    meta: {
      kind: 'action',
      description: 'Action: CRUD over a workspace record store.',
      inputs: {
        action: {
          type: 'choice',
          required: true,
          options: [{ value: 'create' }, { value: 'update' }],
        },
        root: { type: 'string', required: true },
        mode: { type: 'choice', required: true, options: [{ value: 'single-file' }] },
      },
      requires: ['workspace.read', 'workspace.write'],
    },
  };

  it('leads with actions, spells out choices, and lists gate checks one per line', () => {
    const text = listScriptsText(
      [],
      [gate('checkFileExists'), storeRecords, gate('checkJsonValid')],
    );
    expect(text).toBe(
      [
        'Listed 3 installed scripts.',
        'No project scripts yet.',
        '',
        '## Standard actions (read-only, scope: "standard")',
        '• storeRecords — Action: CRUD over a workspace record store.',
        '    inputs: action: create|update, root: string, mode: single-file',
        '    requires: workspace.read, workspace.write',
        '',
        '## Standard gate checks (read-only, scope: "standard"), for craftbook completion gates',
        '• checkFileExists(file: string) — checkFileExists holds.',
        '• checkJsonValid(file: string) — checkJsonValid holds.',
      ].join('\n'),
    );
  });
});

describe('create_task for a colleague', () => {
  it('leads with the message that starts the colleague when it was not dispatched', () => {
    const created = {
      ref: 'crew/1',
      title: 'Write the crew note',
      assignee: { kind: 'gezel', gezelId: 'eval-colleague' },
      craftbook: { steps: [{ id: 'write' }] },
    } as unknown as Parameters<typeof createTaskText>[0];
    const text = createTaskText(created, { dispatch: false, callerGezelId: 'eval-craftsperson' });
    expect(text.split('\n\n')[1]).toMatch(
      /^Next: call message_gezel\(\{ gezel: "eval-colleague", message: "new task crew\/1 — Write the crew note: <one-line ask>" \}\)\. eval-colleague has not been told about this task and will not start it until you do\./,
    );
    expect(createTaskText(created, { dispatch: true })).not.toContain('Next: call message_gezel');
  });
});

// Local models end a step's turn on `advance_task_step` and show the result's
// first paragraph as the gezel's reply (terminal-tool-policy.ts), so it is
// the one part of the result a person reads.
describe('advanceTaskStepText first paragraph', () => {
  const advanced = (status: string, activeStepId: string | undefined, title = 'Weekly posts') =>
    ({
      projectId: 'shop',
      num: 7,
      ref: 'shop/7',
      title,
      status,
      activeStepId,
      craftbook: {
        id: 'report-pdf',
        name: 'Formatted Report',
        steps: [
          { id: 'draft', name: 'Draft the posts' },
          { id: 'review', name: 'Owner Review', assignee: { kind: 'user' } },
          { id: 'publish', name: 'Publish', assignee: { kind: 'gezel', gezelId: 'esra' } },
        ],
      },
    }) as unknown as Task;

  const firstParagraph = (task: Task) =>
    advanceTaskStepText('shop/7', 'draft', task).split(/\n\s*\n/)[0] ?? '';

  it.each([
    ['active', 'publish'],
    ['active', 'review'],
    ['paused', 'publish'],
    ['complete', undefined],
  ])('names no ref, step id or bookkeeping when the task is %s', (status, active) => {
    const line = firstParagraph(advanced(status, active));
    expect(line).toMatch(/^Finished "Draft the posts"/);
    expect(line).not.toMatch(/shop\/7|"draft"|Active step|esra|report-pdf/);
  });

  it("closes on the person's title, never the craftbook's name", () => {
    expect(firstParagraph(advanced('complete', undefined))).toContain(
      '"Weekly posts" is complete.',
    );
    expect(firstParagraph(advanced('complete', undefined, 'Formatted Report'))).toBe(
      'Finished "Draft the posts". It is complete.',
    );
  });

  // pull-request-review's whole closing reply was "Finished "Deliver the
  // verdict". It is complete." (2026-12-05).
  it('names the verdict and where the result is when the task finishes', () => {
    const review = {
      projectId: 'squisq',
      num: 44,
      ref: 'squisq/44',
      title: 'Pull Request Review',
      status: 'complete',
      craftbook: {
        id: 'pull-request-review',
        name: 'Pull Request Review',
        steps: [
          {
            id: 'collect',
            name: 'Merge the batch ledgers',
            completedAt: '2026-12-05T01:13:52.968Z',
            advanceWhen: { file: 'tasks/44/pr-review-coverage.json', artifact: true },
          },
          {
            id: 'report',
            name: 'Synthesize the review',
            completedAt: '2026-12-05T01:16:12.157Z',
            advanceWhen: { file: 'tasks/44/pr-review.md', artifact: true },
          },
          { id: 'done', name: 'Deliver the verdict', completedAt: '2026-12-05T01:19:26.686Z' },
        ],
      },
    } as unknown as Task;
    const note =
      'PR #145 — Verdict: approve — 0 findings (0 critical, 0 major, 0 minor, 0 nit) — coverage 5/5\n\nThe PR adds a fallback.';

    const line =
      advanceTaskStepText('squisq/44', 'done', review, { closingNote: note }).split(/\n\s*\n/)[0] ??
      '';

    expect(line).toBe(
      'Finished "Deliver the verdict". It is complete. The result is in `tasks/44/pr-review.md` in the artifacts drawer. PR #145 — Verdict: approve — 0 findings (0 critical, 0 major, 0 minor, 0 nit) — coverage 5/5.',
    );
    expect(line.length).toBeLessThanOrEqual(280);
  });

  describe('a finished task with a long note', () => {
    const finished = (title: string) =>
      ({
        projectId: 'home',
        num: 1,
        ref: 'home/1',
        title,
        status: 'complete',
        craftbook: {
          id: 'month-close',
          name: 'Close the Month',
          steps: [
            {
              id: 'outcome',
              name: 'Deliver the outcome',
              completedAt: '2026-12-22T23:50:53.845Z',
              advanceWhen: { file: 'tasks/1/report.md', artifact: true },
            },
          ],
        },
      }) as unknown as Task;
    const where = 'The result is in `tasks/1/report.md` in the artifacts drawer.';
    const closingNote =
      'Final verification pass (both months re-summed from ledger.json, checked two ways: line-by-line and by category): OCT: in 1640+650+1640 = $3,930.00. Out = $2,356.99.';
    const line = (title: string) =>
      advanceTaskStepText('home/1', 'outcome', finished(title), { closingNote }).split('\n\n')[0] ??
      '';

    it('says where the result is, in full, before the note', () => {
      const said = line("Close out November's household spending");
      expect(said).toContain(`"Close out November's household spending" is complete. ${where}`);
      expect(said.length).toBeLessThanOrEqual(280);
      expect(said).toMatch(/ by category\): OCT: in…$/);
    });

    it('keeps the location when the title is a whole request', () => {
      const said = line(
        `Close out November ${'and compare it with every earlier month '.repeat(8)}`,
      );
      expect(said).toContain(where);
      expect(said.length).toBeLessThanOrEqual(280);
    });
  });

  it('clips between words, never inside a figure', () => {
    const text = 'OCT: in 1640+650+1640 = $3,930.00. Out = $2,356.99';
    expect(clipAtWord(text, 28)).toBe('OCT: in 1640+650+1640…');
    expect(clipAtWord(text, 200)).toBe(text);
    expect(clipAtWord('a'.repeat(50), 20)).toBe(`${'a'.repeat(19)}…`);
  });

  describe('the note a finished task closes on', () => {
    const note = (at: string, text: string, gezelId = 'robin'): TaskNote => ({
      id: at,
      at,
      author: { kind: 'gezel', gezelId, name: gezelId },
      text,
    });
    const first = note('2026-12-22T21:15:25.265Z', 'Out $2,996.39.');
    const corrected = note('2026-12-22T21:18:30.958Z', 'Out $3,000.08.');

    it('is the newest one, in whichever order the notes arrive', () => {
      expect(closingTaskNote([corrected, first])).toBe('Out $3,000.08.');
      expect(closingTaskNote([first, corrected])).toBe('Out $3,000.08.');
    });

    it("is the finishing gezel's own", () => {
      const other = note('2026-12-22T21:20:00.000Z', 'Looks good.', 'mira');
      expect(closingTaskNote([other, corrected], { gezelId: 'robin' })).toBe('Out $3,000.08.');
    });

    it('is left out when the deliverable changed after it was written', () => {
      const changed = Date.parse('2026-12-22T21:22:06.000Z');
      expect(closingTaskNote([corrected, first], { deliverableChangedAt: changed })).toBe(
        undefined,
      );
      const after = note('2026-12-22T21:25:00.000Z', 'Out $3,000.08, net $279.92.');
      expect(closingTaskNote([after, corrected], { deliverableChangedAt: changed })).toBe(
        'Out $3,000.08, net $279.92.',
      );
    });
  });

  it('adds nothing to a step that does not finish the task', () => {
    const line = firstParagraph(advanced('active', 'publish'));
    expect(line).toBe('Finished "Draft the posts". Next: "Publish".');
  });
});

describe('list_gezels', () => {
  const crew = [
    { id: 'ida', name: 'Ida', role: 'Meester' },
    { id: 'colm', name: 'Colm', role: 'Researcher' },
  ];

  it('marks the caller so a model does not take itself for a second member', () => {
    const text = listGezelsText(crew, { selfId: 'ida' });
    expect(text).toContain('• Ida (Meester) — id: ida (this is you)');
    expect(text.endsWith('• Colm (Researcher) — id: colm')).toBe(true);
    expect(text.match(/this is you/g)).toHaveLength(1);
  });

  it('marks no one when the caller is not known', () => {
    expect(listGezelsText(crew)).not.toContain('this is you');
    expect(listGezelsText(crew, { selfId: '' })).not.toContain('this is you');
  });
});

describe('a computed answer', () => {
  const result = { ok: true, output: '48200', filesRead: ['a.csv', 'b.csv'], notes: [] };

  it('leads with the value and names the files it came from', () => {
    const text = computedText('calculate', result);
    expect(text.split('\n')[0]).toBe('48200');
    expect(computedFrom(text)).toEqual(['a.csv', 'b.csv']);
    expect(computedFrom(computedText('calculate', { ...result, filesRead: [] }))).toEqual([]);
  });

  it('says what to change when nothing came back, and keeps what printed before a stop', () => {
    const empty = { ...result, output: '', filesRead: [] };
    expect(computedText('calculate', empty)).toContain('End it with the value you need');
    expect(computedText('run_sql', empty)).toBe('The statements ran and returned no rows.');
    const stopped = computedText('calculate', {
      ok: false,
      output: 'first',
      error: 'missing is not defined',
      filesRead: [],
      notes: ['Printing stopped at 20,000 characters.'],
    });
    expect(stopped.split('\n')[0]).toBe('missing is not defined');
    expect(stopped).toContain('Before it stopped:\nfirst');
    expect(stopped).toContain('Note: Printing stopped');
  });
});

describe('reroutedTool', () => {
  it('names the tool that ran in the other drawer, and nothing for a call that ran as asked', () => {
    expect(
      reroutedTool('[Rerouted replace_in_file → replace_in_artifact]\nThat file is an artifact.'),
    ).toBe('replace_in_artifact');
    expect(reroutedTool('Edited src/a.ts (+1 −1).')).toBeNull();
    expect(reroutedTool(undefined)).toBeNull();
  });
});

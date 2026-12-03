import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GateScriptResultSchema } from '@bendyline/gezel';
import type { ScriptExecutionOptions } from '@bendyline/gezel-script-runtime';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatManager } from '../chat/manager.js';
import { Store } from '../fs/store.js';
import { QuickJSWorkerExecutor } from './quickjs-executor.js';
import { ScriptRunner } from './runner.js';

let home: string;
let store: Store;
let runner: ScriptRunner;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-quickjs-worker-test-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.createProject({ name: 'Default' });
  runner = new ScriptRunner({
    store,
    chat: {} as ChatManager,
    executor: new QuickJSWorkerExecutor(),
  });
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const invocation = {
  projectId: 'default',
  scriptName: 'portable',
  trigger: { kind: 'manual', userInitiated: true } as const,
};

function directOptions(
  source: string,
  overrides: Partial<ScriptExecutionOptions> = {},
): ScriptExecutionOptions {
  return {
    source,
    scriptName: 'portable',
    timeoutMs: 5_000,
    init: {
      runId: 'run-test',
      projectId: 'default',
      input: {},
      engagementMode: 'off',
      engagementFlags: { llmAllowed: false },
    },
    provenanceTrusted: false,
    trustedReadOnlyStandard: false,
    onRequest: async () => undefined,
    onNotification: () => {},
    onStdout: () => {},
    onStderr: () => {},
    ...overrides,
  };
}

describe('QuickJS worker through ScriptRunner', () => {
  it('checks the scope against original record values and permits a chapter based on interviews alone', async () => {
    const scopeFile = 'tasks/2/scope.md';
    const sourceFile = 'register.json';
    const check = async (scope: string) => {
      await store.writeProjectArtifact('default', scopeFile, scope);
      const run = await runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'checkRecordExcerpt',
        trigger: { kind: 'step', taskRef: 'default/2', stepId: 'scope', moment: 'gate' },
        inputs: { scopeFile, sourceFile },
      });
      expect(run.status, run.error).toBe('ok');
      return GateScriptResultSchema.parse(run.output).decision;
    };
    expect(await check('Both interviews are available.')).toBe('approve');
    expect(await check('Record excerpt: landed at noon')).toBe('reject');
    await store.writeProjectWorkspaceFile('default', sourceFile, '{"people":[]}');
    expect(await check('The register has no entries yet.')).toBe('approve');
    await store.writeProjectWorkspaceFile(
      'default',
      sourceFile,
      JSON.stringify([{ note: 'She called the boat "Morning Star" on arrival.' }]),
    );
    expect(await check('**Record excerpt:** “the boat "Morning Star" on arrival.” [1]')).toBe(
      'approve',
    );
    expect(await check('The tree confirms the story.')).toBe('reject');
    expect(await check('Record excerpt: arrived in Liverpool')).toBe('reject');
    await store.writeProjectWorkspaceFile(
      'default',
      sourceFile,
      JSON.stringify([
        { name: 'Crossing', year: 1952, note: 'sailed in April' },
        { name: 'Return', year: 1982, note: 'flew in November' },
      ]),
    );
    expect(
      await check(
        '**Record excerpt**: "Crossing", year: 1952, note: "sailed in April" [register.json]',
      ),
    ).toBe('approve');
    expect(
      await check(
        'Record excerpt: "Crossing", year: 1982, note: "sailed in April" [register.json]',
      ),
    ).toBe('reject');
    expect(await check('Record excerpt: "sailed in April" [another-register.json]')).toBe('reject');
  });
  it('publishes only reviewed translations, preserves approved files, and can resume a partially applied batch', async () => {
    const workspace = (file: string, value: string) =>
      store.writeProjectWorkspaceFile('default', file, value);
    const read = (file: string) => store.readProjectWorkspaceFile('default', file);
    const kept = 'La ranura azul.\r\n';
    const existing = '# Aviso\r\nEl viernes.\r\nPie aprobado.\r\n';
    await workspace('notices/open.md', 'Open Tuesday at Hall A.');
    await workspace('notices/pickup.md', 'Pickup Wednesday.');
    await workspace('notices/returns.md', 'Use the blue slot.');
    await workspace('translations/es/notices/pickup.md', existing);
    await workspace('translations/es/notices/returns.md', kept);
    await workspace('translations/fr/notices/open.md', 'Ouvert mardi.');
    await workspace('notices/portrait.png', 'fixture');
    const sourceFile = 'tasks/4/translation-sources.json';
    const prepared = await runner.run({
      ...invocation,
      scriptName: 'prepareTranslationSources',
      scope: 'standard',
      trigger: { kind: 'step', taskRef: 'default/4', stepId: 'translate', moment: 'enter' },
      inputs: { language: 'es', file: sourceFile },
    });
    expect(prepared.status, prepared.error).toBe('ok');
    const inventory = JSON.parse((await store.readProjectArtifact('default', sourceFile))!);
    expect(inventory).toEqual(
      ['open', 'pickup', 'returns'].map((name) => ({
        source: `notices/${name}.md`,
        target: `translations/es/notices/${name}.md`,
        exists: name !== 'open',
      })),
    );
    const files = [
      {
        sourcePath: 'notices/open.md',
        action: 'create',
        sourceQuote: 'Open Tuesday',
        translatedContent: 'Abrimos el martes en Hall A.',
      },
      {
        source: 'notices/pickup.md',
        action: 'update',
        sourceQuote: 'Pickup Wednesday',
        before: '# Aviso\nEl viernes.',
        after: '# Aviso\nEl miércoles.',
      },
      {
        source: 'notices/returns.md',
        action: 'keep',
        sourceQuote: 'blue slot',
        existingQuote: 'ranura azul',
      },
    ];
    const file = 'tasks/4/translation-changes.json';
    const report = 'tasks/4/run-note.md';
    const save = (entries: unknown[]) =>
      store.writeProjectArtifact('default', file, JSON.stringify({ files: entries }));
    const run = (publish = false) =>
      runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: publish ? 'publishTranslationChanges' : 'checkTranslationChanges',
        trigger: {
          kind: 'step',
          taskRef: 'default/4',
          stepId: 'translate',
          moment: publish ? 'exit' : 'gate',
        },
        inputs: {
          file,
          language: 'es',
          protectedTerms: 'Hall A\nOther Place',
          ...(publish ? { report } : {}),
        },
      });
    await save([{ ...files[0], translatedContent: 'Abrimos en sala A.' }, files[1], files[2]]);
    expect((await run()).output).toMatchObject({
      decision: 'reject',
      message: expect.stringContaining('Hall A'),
    });
    expect((await run(true)).status).toBe('error');
    expect(await read('translations/es/notices/open.md')).toBeNull();
    await save([files[0], files[1], { ...files[2], action: 'create', text: 'Otra traducción.' }]);
    expect((await run()).output).toMatchObject({
      decision: 'reject',
      message: expect.stringContaining('already exists'),
    });
    expect((await run(true)).status).toBe('error');
    expect(await read('translations/es/notices/open.md')).toBeNull();
    expect(await read('translations/es/notices/pickup.md')).toBe(existing);
    await save(files);
    expect((await run()).output).toMatchObject({ decision: 'approve' });
    await workspace('translations/es/notices/open.md', 'Abrimos el martes en Hall A.');
    const published = await run(true);
    expect(published.status, published.error).toBe('ok');
    expect(published.calls.filter((call) => call.kind === 'fs.writeIfUnchanged')).toHaveLength(1);
    expect(await read('translations/es/notices/returns.md')).toBe(kept);
    expect(await read('translations/es/notices/pickup.md')).toBe(
      '# Aviso\r\nEl miércoles.\r\nPie aprobado.\r\n',
    );
    expect(await read('notices/pickup.md')).toBe('Pickup Wednesday.');
    expect(await store.readProjectArtifact('default', report)).toContain(
      'Kept unchanged: notices/returns.md',
    );
    const retry = await run(true);
    expect(retry.status, retry.error).toBe('ok');
    expect(retry.calls.filter((call) => call.kind === 'fs.writeIfUnchanged')).toHaveLength(0);
  });

  it('serializes conditional updates and refuses to replace a new file on a stale create', async () => {
    await store.writeProjectWorkspaceFile('default', 'sidecar.txt', 'approved');
    const updates = await Promise.allSettled(
      ['first', 'second'].map((text) =>
        store.writeProjectWorkspaceFile('default', 'sidecar.txt', text, undefined, {
          expectedContent: 'approved',
        }),
      ),
    );
    expect(updates.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(updates.filter((r) => r.status === 'rejected')).toHaveLength(1);
    await expect(
      store.writeProjectWorkspaceFile('default', 'sidecar.txt', 'new', undefined, {
        createOnly: true,
      }),
    ).rejects.toThrow();
  });

  it('returns calculated subscription totals to the crew through a standard gate', async () => {
    const bills = [
      '| Service | Currency | Charge | Bills per year | Decision |',
      '|---|---|---|---|---|',
      '| Membership | USD | 84 | 1 | Cancel |',
    ].join('\n');
    await store.writeProjectArtifact('default', 'bills.md', bills);
    const run = () =>
      runner.run({
        ...invocation,
        scriptName: 'checkSubscriptionTotals',
        scope: 'standard',
        inputs: { analysisFile: 'bills.md', file: 'bills.md' },
      });
    const missing = await run();
    expect(missing.status, missing.error).toBe('ok');
    expect(missing.output).toMatchObject({
      decision: 'reject',
      message: expect.stringContaining('| USD | 7.00 | 84.00 | 7.00 | 84.00 |'),
    });
    const summary = GateScriptResultSchema.parse(missing.output)
      .message!.split('\n')
      .slice(1)
      .join('\n');
    await store.writeProjectArtifact('default', 'bills.md', `${bills}\n\n${summary}`);
    expect((await run()).output).toMatchObject({ decision: 'approve' });
  });

  it('checks a user-sized summary in the drawer before handing it to the reviewer', async () => {
    await store.writeProjectArtifact('default', 'scope.md', '**Target Length:** <= 5 words');
    const run = (file?: string) =>
      runner.run({
        ...invocation,
        scriptName: 'checkScopedWordLimit',
        scope: 'standard',
        inputs: { scopeFile: 'scope.md', ...(file ? { file } : {}) },
      });
    expect((await run()).output).toMatchObject({ decision: 'approve' });
    await store.writeProjectArtifact('default', 'summary.md', 'Meet at the front entrance today.');
    expect((await run('summary.md')).output).toMatchObject({
      decision: 'reject',
      message: expect.stringContaining('6 words'),
    });
    await store.writeProjectArtifact('default', 'summary.md', 'Meet at the front entrance.');
    expect((await run('summary.md')).output).toMatchObject({ decision: 'approve' });
    await store.writeProjectWorkspaceFile(
      'default',
      'summary.md',
      'Six words appear in this document.',
    );
    const published = await runner.run({
      ...invocation,
      scope: 'standard',
      scriptName: 'checkScopedWordLimit',
      inputs: { scopeFile: 'scope.md', workspaceFile: 'summary.md' },
    });
    expect(published.output).toMatchObject({
      decision: 'reject',
      message: expect.stringContaining('6 words'),
    });
    await store.writeProjectArtifact('default', 'scope.md', 'Word limit: none');
    expect((await run('summary.md')).output).toMatchObject({ decision: 'approve' });
    await store.writeProjectArtifact('default', 'scope.md', 'Short and punchy.');
    expect((await run()).output).toMatchObject({ decision: 'reject' });
  });

  it('checks exact receipt locations on both surfaces and distinguishes unknown amounts from zero', async () => {
    const folder = { surface: 'artifact', path: 'attachments/receipts' };
    const first = { ...folder, path: `${folder.path}/first.png` };
    const second = { ...folder, path: `${folder.path}/second.png` };
    const guide = { surface: 'workspace', path: 'guide.md' };
    await store.writeProjectArtifact('default', first.path, 'original scan');
    await store.writeProjectArtifact('default', second.path, 'second scan');
    await store.writeProjectWorkspaceFile(
      'default',
      guide.path,
      'receipts: file, subtotal, tax, total, needs_review; grand_total',
    );
    const inventory = async (sources: (typeof first)[], folders: (typeof folder)[] = []) =>
      store.writeProjectArtifact(
        'default',
        'inventory.json',
        JSON.stringify({ sources, folders, importInstructions: guide }),
      );
    const run = async (file?: string) => {
      const result = await runner.run({
        ...invocation,
        scriptName: 'checkReceiptInventory',
        scope: 'standard',
        inputs: { scopeFile: 'inventory.json', ...(file ? { file } : {}) },
      });
      expect(result.status, result.error).toBe('ok');
      return GateScriptResultSchema.parse(result.output);
    };
    await inventory([{ ...first, path: 'attachments/receipt/first.png' }]);
    expect(await run()).toMatchObject({
      decision: 'reject',
      message: expect.stringContaining(folder.path),
    });
    await inventory([{ ...first, surface: 'workspace' }]);
    expect((await run()).decision).toBe('reject');
    await inventory([first, first]);
    expect((await run()).decision).toBe('reject');
    await inventory([first], [folder]);
    expect((await run()).message).toContain(second.path);
    // The owner may select a single scan from a larger folder.
    await inventory([first]);
    expect((await run()).decision).toBe('approve');
    const check = async (row: object, grand: number | null) => {
      await store.writeProjectWorkspaceFile(
        'default',
        'ledger.json',
        JSON.stringify({ receipts: [row], grand_total: grand }),
      );
      return (await run('ledger.json')).decision;
    };
    const missing = {
      file: 'first.png',
      subtotal: null,
      tax: null,
      total: null,
      needs_review: true,
    };
    expect(await check(missing, null)).toBe('approve');
    expect(await check({ ...missing, total: 0 }, 0)).toBe('reject');
    expect(await check({ ...missing, needs_review: false }, null)).toBe('reject');
    const printed = {
      file: 'first.png',
      vendor: 'Corner Store',
      subtotal: 0,
      tax: 0,
      total: 0,
      needs_review: false,
    };
    expect(await check(printed, 0)).toBe('approve');
    expect(await check({ ...printed, total: 8.6 }, 0)).toBe('reject');
    expect(await check({ ...printed, file: 'other.png' }, 0)).toBe('reject');
    await store.writeProjectWorkspaceFile(
      'default',
      guide.path,
      'My importer reads a flat list of merchant names.',
    );
    await store.writeProjectWorkspaceFile('default', 'ledger.json', '["Corner Store"]');
    expect((await run('ledger.json')).decision).toBe('approve');
  });

  it('files only actual scans from the selected folder before the OCR step', async () => {
    const scopeFile = 'tasks/1/inventory.json';
    const selectedFolder = 'attachments/receipts';
    const original = {
      sources: [{ surface: 'artifact', path: 'attachments/receipt/first.png' }],
      importInstructions: null,
      rules: 'Keep printed totals',
    };
    await store.writeProjectArtifact('default', scopeFile, JSON.stringify(original));
    for (const file of ['first.png', 'second.pdf', 'readme.txt', 'archive/older.png'])
      await store.writeProjectArtifact('default', `${selectedFolder}/${file}`, 'fixture');
    await store.writeProjectWorkspaceFile('default', `${selectedFolder}/workspace.png`, 'fixture');
    const run = (scriptName: string, folder: string, surface = 'artifact') =>
      runner.run({
        ...invocation,
        scriptName,
        scope: 'standard',
        trigger: {
          kind: 'step',
          taskRef: 'default/1',
          stepId: 'scope',
          moment: scriptName === 'checkReceiptInventory' ? 'gate' : 'exit',
        },
        inputs: { scopeFile, selectedFolder: folder, selectedSurface: surface },
      });
    expect((await run('checkReceiptInventory', '')).output).toMatchObject({ decision: 'reject' });
    expect((await run('checkReceiptInventory', selectedFolder)).output).toMatchObject({
      decision: 'approve',
    });
    const first = await run('finalizeReceiptInventory', selectedFolder);
    expect(first.status, first.error).toBe('ok');
    const filed = async () => JSON.parse((await store.readProjectArtifact('default', scopeFile))!);
    expect(await filed()).toEqual({
      rules: original.rules,
      importInstructions: null,
      sources: ['first.png', 'second.pdf'].map((file) => ({
        surface: 'artifact',
        path: `${selectedFolder}/${file}`,
      })),
    });
    expect((await run('finalizeReceiptInventory', 'missing')).status).toBe('error');
    expect((await filed()).sources).toHaveLength(2);
    expect((await run('finalizeReceiptInventory', selectedFolder, 'workspace')).status).toBe('ok');
    expect((await filed()).sources).toEqual([
      { surface: 'workspace', path: `${selectedFolder}/workspace.png` },
    ]);
  });

  it('keeps a plain transcript close to the recognized speech while allowing formatting', async () => {
    const text =
      'Hello Jo. The class is Tuesday at ten. Please meet at the entrance. See you there.';
    await store.writeProjectArtifact(
      'default',
      'speech.json',
      JSON.stringify({
        text,
        segments: [
          { start: 0, end: 3.2 },
          { start: 3.2, end: 7.2 },
        ],
      }),
    );
    const grade = async (body: string) => {
      await store.writeProjectWorkspaceFile('default', 'transcript.md', body);
      const result = await runner.run({
        ...invocation,
        scriptName: 'checkTranscriptWording',
        scope: 'standard',
        inputs: { speechFile: 'speech.json', file: 'transcript.md' },
      });
      expect(result.status, result.error).toBe('ok');
      return GateScriptResultSchema.parse(result.output).decision;
    };
    expect(
      await grade(
        '# Transcript\n\n[00:00] Hello, Jo! The class is Tuesday at ten.\n[00:03] Please meet at the entrance. See you there.',
      ),
    ).toBe('approve');
    expect(await grade('The class is Tuesday at ten.')).toBe('reject');
    expect(await grade(`**Speaker 1 (0:00–3:20)**: ${text}`)).toBe('reject');
    expect(await grade(`[00:07–00:03] ${text}`)).toBe('reject');
    expect(await grade(`[00:00–00:07] ${text}`)).toBe('approve');
    expect(
      await grade(
        `${text} The appointment was rescheduled to increase attendance. Remember to check your calendar immediately.`,
      ),
    ).toBe('reject');
    await store.writeProjectArtifact(
      'default',
      'speech.json',
      JSON.stringify({ text: '明日の朝、北口で会いましょう。' }),
    );
    expect(await grade('# 録音\n明日の朝、北口で会いましょう！')).toBe('approve');
    expect(await grade('[00:10] 明日の朝、北口で会いましょう！')).toBe('reject');
    await store.writeProjectArtifact(
      'default',
      'speech.json',
      JSON.stringify({ transcript: text }),
    );
    expect(await grade(text)).toBe('approve');
    expect(await grade('The class is Tuesday at ten.')).toBe('reject');
    await store.writeProjectArtifact(
      'default',
      'speech.json',
      JSON.stringify({ text, transcript: 'The class was cancelled.' }),
    );
    expect(await grade(text)).toBe('reject');
  });

  it('removes internal source references from public notices without suppressing aggregate results', async () => {
    const scopeFile = 'scope.md';
    const file = 'summary.md';
    await store.writeProjectArtifact('default', scopeFile, 'Internal file: poll/responses.csv');
    const check = async (notice: string) => {
      await store.writeProjectArtifact('default', file, notice);
      const actual = await runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'checkPublicSurveySources',
        inputs: { file, scopeFile, privateFiles: 'data/results.json' },
      });
      expect(actual.status, actual.error).toBe('ok');
      return GateScriptResultSchema.parse(actual.output).decision;
    };
    expect(await check('Seven answered. We’re leaning towards Saturday.')).toBe('approve');
    expect(await check('Source [2]: data/results.json')).toBe('reject');
    expect(await check('[Ballots](poll%2Fresponses.csv)')).toBe('reject');
  });

  it('keeps the spoken inventory aligned with the selected texts and actual recordings', async () => {
    const file = 'audio/manifest.json';
    const scopeFile = 'tasks/1/scope.json';
    const voice = 'af_heart';
    const sources = ['notices/first.txt', 'notices/last.md'];
    for (const path of sources)
      await store.writeProjectWorkspaceFile('default', path, `Sample ${path}`);
    await store.writeProjectArtifact('default', scopeFile, JSON.stringify({ sources, voice }));
    const tracks = sources.map((source, i) => ({
      source,
      voice,
      audio: `audio/track-${i}.wav`,
      durationSeconds: 4,
    }));
    for (const t of tracks)
      await store.writeProjectArtifactBinary('default', t.audio, Buffer.alloc(100));
    const grade = async (entries: typeof tracks) => {
      await store.writeProjectWorkspaceFile('default', file, JSON.stringify({ tracks: entries }));
      const r = await runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'checkNarrationManifest',
        inputs: { file, scopeFile, sourceFolder: 'notices', voice },
      });
      expect(r.status, r.error).toBe('ok');
      return GateScriptResultSchema.parse(r.output).decision;
    };
    expect(await grade(tracks)).toBe('approve');
    expect(await grade(tracks.slice(0, 1))).toBe('reject');
    expect(await grade([...tracks].reverse())).toBe('reject');
    expect(await grade(tracks.map((t) => ({ ...t, audio: tracks[0]!.audio })))).toBe('reject');
    expect(await grade(tracks.map((t) => ({ ...t, audio: 'audio/made-up.wav' })))).toBe('reject');
    expect(await grade(tracks.map((t) => ({ ...t, voice: 'bm_george' })))).toBe('reject');
    await store.writeProjectWorkspaceFile(
      'default',
      'notices/another.txt',
      'One more announcement.',
    );
    expect(await grade(tracks)).toBe('reject');
  });

  it('checks selected sign lettering and lets visual-only selections use their own criteria', async () => {
    const inputs = {
      criteriaFile: 'criteria.md',
      scoresFile: 'scores.json',
      reportFile: 'report.md',
    };
    const check = async (scores: unknown, report: string, criteria = 'Read lettering: yes') => {
      for (const [path, body] of [
        [inputs.criteriaFile, criteria],
        [inputs.scoresFile, JSON.stringify(scores)],
        [inputs.reportFile, report],
      ] as const)
        await store.writeProjectArtifact('default', path, body);
      const r = await runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'checkPhotoLettering',
        inputs,
      });
      expect(r.status, r.error).toBe('ok');
      return GateScriptResultSchema.parse(r.output).decision;
    };
    const row = { file: 'clear.jpg', decision: 'keep', visibleText: 'Cedar Point\nUse east gate' };
    expect(await check([row], 'Cedar Point — Use east gate.')).toBe('approve');
    expect(await check([row], 'Use east gate.')).toBe('reject');
    expect(await check([{ ...row, visibleText: '[illegible]' }], 'Unidentified shot')).toBe(
      'reject',
    );
    expect(
      await check(
        [{ file: 'ducks.jpg', decision: 'keep' }],
        'A pair of ducks',
        'Read lettering: no',
      ),
    ).toBe('approve');
  });

  it('adds quoted interview evidence without replacing prior records or publishing part of an invalid batch', async () => {
    const interview = 'interviews/july.md';
    const evidence = 'tasks/1/evidence.json';
    const register = 'tree.json';
    const person = { id: 'fred', name: 'Fred', born: 1921, note: 'Whereabouts unknown after 1936' };
    const base = { family: 'River', people: [person], unrelated: { event: 'school opening' } };
    await store.writeProjectWorkspaceFile('default', register, JSON.stringify(base));
    const passage = 'He painted the name on his shop in 1952.';
    await store.writeProjectWorkspaceFile(
      'default',
      interview,
      `Teller: ${passage} I do not know which brother went.`,
    );
    const entry = { subject: 'Fred’s shop', quote: passage, status: 'recollection' };
    const file = async (entries: unknown[]) => {
      await store.writeProjectArtifact('default', evidence, JSON.stringify({ entries }));
      return runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'publishInterviewEvidence',
        trigger: { kind: 'step', taskRef: 'default/1', stepId: 'extract', moment: 'exit' },
        inputs: { interview, register, evidence },
      });
    };
    expect((await file([entry, { ...entry, quote: 'He moved to Rotterdam.' }])).status).toBe(
      'error',
    );
    expect(JSON.parse((await store.readProjectWorkspaceFile('default', register))!)).toEqual(base);
    const first = await file([entry]);
    expect(first.status, first.error).toBe('ok');
    const published = await store.readProjectWorkspaceFile('default', register);
    expect(JSON.parse(published!)).toEqual({
      ...base,
      interviewEvidence: [{ ...entry, source: interview }],
    });
    expect((await file([entry])).status).toBe('ok');
    expect((await file([{ ...entry, status: 'conflict' }])).status).toBe('error');
    expect(await store.readProjectWorkspaceFile('default', register)).toBe(published);
  });

  it('counts skipped survey answers separately and keeps choice labels as data', async () => {
    await store.writeProjectWorkspaceFile(
      'default',
      'poll.csv',
      'id,choice\r\n1,"Morning, please"\r\n2,\r\n3,No preference\r\n4,__proto__\r\n5,"Morning, please"\r\n',
    );
    const tallyFile = 'tasks/1/tally.json';
    const tally = (responseFile: string, choiceColumn: string) =>
      runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'tallySurveyChoices',
        trigger: { kind: 'step', taskRef: 'default/1', stepId: 'scope', moment: 'exit' },
        inputs: { responseFile, choiceColumn, tallyFile },
      });
    expect((await tally('', '')).status).toBe('ok');
    expect(await store.readProjectArtifact('default', tallyFile)).toBeNull();
    const actual = await tally('poll.csv', 'choice');
    expect(actual.status, actual.error).toBe('ok');
    expect(JSON.parse((await store.readProjectArtifact('default', tallyFile))!)).toEqual({
      source: 'poll.csv',
      question: 'choice',
      respondents: 5,
      answered: 4,
      unanswered: 1,
      choices: [
        { answer: 'Morning, please', count: 2 },
        { answer: 'No preference', count: 1 },
        { answer: '__proto__', count: 1 },
      ],
    });
    expect((await tally('poll.csv', 'absent')).status).toBe('error');
    const file = 'data/results.json';
    await store.writeProjectWorkspaceFile(
      'default',
      file,
      '{"answered":999,"themes":["quiet opening"]}',
    );
    const publish = (choiceColumn: string) =>
      runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'publishSurveyChoiceCounts',
        trigger: { kind: 'step', taskRef: 'default/1', stepId: 'analyze', moment: 'exit' },
        inputs: { file, responseFile: 'poll.csv', choiceColumn, tallyFile },
      });
    expect((await publish('wrong column')).status).toBe('error');
    const published = await publish('choice');
    expect(published.status, published.error).toBe('ok');
    const results = JSON.parse((await store.readProjectWorkspaceFile('default', file))!);
    expect(results).toMatchObject({
      answered: 4,
      unanswered: 1,
      respondents: 5,
      themes: ['quiet opening'],
    });
    expect(results.choices).toHaveLength(3);
    expect(
      (await publish('choice')).calls.filter((call) => call.kind === 'fs.writeIfUnchanged'),
    ).toHaveLength(0);
  });

  it('keeps protected CSV fields with their original identifiers through deduplication', async () => {
    const sourceFile = 'original.csv';
    const file = 'clean.csv';
    await store.writeProjectWorkspaceFile(
      'default',
      sourceFile,
      'id,code\n008,0000\n018,\n008,0000\n',
    );
    const grade = async (body: string) => {
      await store.writeProjectWorkspaceFile('default', file, body);
      const run = await runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'checkPreservedCsvFields',
        inputs: { sourceFile, file, columns: 'id\ncode' },
      });
      expect(run.status, run.error).toBe('ok');
      return GateScriptResultSchema.parse(run.output).decision;
    };
    expect(await grade('code,id\n,018\n0000,008\n')).toBe('approve');
    expect(await grade('id,code\n008,\n018,0000\n')).toBe('reject');
    expect(await grade('id,code\n008,0000\n')).toBe('reject');
    expect(await grade('id,code\n008,0000\n18,\n')).toBe('reject');
  });

  it('checks sender-provided email links and the approved links in the design', async () => {
    const designFile = 'tasks/1/design.md';
    const file = 'email.html';
    await store.writeProjectArtifact(
      'default',
      designFile,
      'Required link: mailto:office@school.example',
    );
    const grade = async (body: string) => {
      await store.writeProjectWorkspaceFile('default', file, body);
      const run = await runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'checkEmailDestinations',
        inputs: { file, designFile, requiredLinks: 'https://school.example/form?a=1&b=2' },
      });
      expect(run.status, run.error).toBe('ok');
      return GateScriptResultSchema.parse(run.output).decision;
    };
    const good =
      '<a href="https://school.example/form?a=1&amp;b=2">Pick a slot</a><a href="mailto:office@school.example">Reply</a>';
    expect(await grade(good)).toBe('approve');
    expect(await grade(good.replace('href=', 'data-href='))).toBe('reject');
    expect(await grade(good.replace('office@', 'wrong@'))).toBe('reject');
    expect(await grade(`<!--${good}-->`)).toBe('reject');
  });

  it('grounds album picks in the note for that photo when one exists', async () => {
    const albumFile = 'albums/walk.json';
    const evidenceFile = 'tasks/1/captions.json';
    const album = [{ file: 'A.jpg' }, { file: 'photos/B.jpg' }, { file: 'C.jpg' }];
    await store.writeProjectWorkspaceFile('default', albumFile, JSON.stringify(album));
    const check = async () => {
      const result = await runner.run({
        ...invocation,
        scope: 'standard',
        scriptName: 'checkAlbumCaptionSources',
        inputs: { albumFile, evidenceFile },
      });
      expect(result.status, result.error).toBe('ok');
      return GateScriptResultSchema.parse(result.output);
    };
    expect((await check()).decision).toBe('approve');
    await store.writeProjectWorkspaceFile(
      'default',
      'photos/A.txt',
      'CAPTION NOTE (A.jpg)\n\nAda ties a rope on the dock.',
    );
    await store.writeProjectWorkspaceFile('default', 'photos/B.md', 'Packing up the car.');
    await store.writeProjectWorkspaceFile('default', 'photos/C.txt', '   ');
    expect((await check()).message).toContain('photos/A.txt');
    const first = { file: 'A.jpg', source: 'photos/A.txt', quote: 'ties a rope' };
    const second = { file: 'photos/B.jpg', source: 'photos/B.md', quote: 'Packing up' };
    const write = (items: unknown[]) =>
      store.writeProjectArtifact('default', evidenceFile, JSON.stringify(items));
    await write([first, { ...second, quote: first.quote }]);
    expect((await check()).message).toContain('photos/B.md');
    await write([{ ...first, quote: 'CAPTION NOTE (A.jpg)' }, second]);
    expect((await check()).decision).toBe('reject');
    await write([first, second]);
    expect((await check()).decision).toBe('approve');
  });

  it('strips TypeScript and creates/reads a real artifact through the dispatcher', async () => {
    const run = await runner.run({
      ...invocation,
      inlineSource: `
      import { gezel, defineScript } from '@bendyline/gezel-sdk';
      import { gateResult } from '@bendyline/gezel-sdk/checks';
      export const meta = defineScript({
        name: 'portable', description: 'worker artifact test',
        requires: ['artifacts.write', 'artifacts.read'],
        outputs: { body: { type: 'string', description: 'artifact text' } },
      } as const);
      type Message = { text: string };
      const message: Message = { text: 'hello from QuickJS' };
      await gezel.artifacts.write('portable.txt', message.text);
      const body: string = await gezel.artifacts.read('portable.txt');
      if (gateResult(body.length > 0, 'nonempty').decision !== 'approve') throw new Error('empty artifact');
      gezel.output({ body });
    `,
    });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe('ok');
    expect(run.output).toEqual({ body: 'hello from QuickJS' });
    expect(await store.readProjectArtifact('default', 'portable.txt')).toBe('hello from QuickJS');
    expect(run.calls.map((call) => call.kind)).toEqual(['artifact.write', 'artifact.read']);
  });

  it('preserves typed permission denials inside the guest and the shared trace', async () => {
    const run = await runner.run({
      ...invocation,
      inlineSource: `
      import { gezel } from '@bendyline/gezel-sdk';
      export const meta = { name: 'portable', description: 'denied write' };
      try { await gezel.artifacts.write('denied.txt', 'no'); }
      catch (error) { gezel.output({ code: error.code }); }
    `,
    });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe('ok');
    expect(run.output).toEqual({ code: 'CAPABILITY_DENIED' });
    expect(run.calls[0]?.error).toContain('did not declare');
    expect(await store.readProjectArtifact('default', 'denied.txt')).toBeNull();
  });

  it('rejects Node imports and retains output validation', async () => {
    const forbidden = await runner.run({
      ...invocation,
      inlineSource: `
      import fs from 'node:fs';
      export const meta = { name: 'portable', description: 'forbidden import' };
      fs.readFileSync('/etc/passwd');
    `,
    });
    expect(forbidden.status).toBe('error');
    expect(forbidden.error).toContain('node:fs');
    const invalid = await runner.run({
      ...invocation,
      inlineSource: `
      import { gezel } from '@bendyline/gezel-sdk';
      export const meta = { name: 'portable', description: 'invalid output', outputs: { ok: { type: 'boolean', description: 'ok' } } };
      gezel.output({ ok: 'wrong' });
    `,
    });
    expect(invalid.status).toBe('error');
    expect(invalid.error).toContain('must be boolean');
  });

  it('keeps the daemon event loop responsive during runaway guest compute', async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    try {
      const result = await new QuickJSWorkerExecutor().execute(
        directOptions('while (true) {}', { timeoutMs: 500 }),
      );
      expect(result.timedOut).toBe(true);
      expect(result.exitCode).toBe(1);
      expect(ticks).toBeGreaterThan(3);
    } finally {
      clearInterval(timer);
    }
  });

  it('terminates cancelled guest compute and ignores a late host reply', async () => {
    const controller = new AbortController();
    let resolveHost!: (value: unknown) => void;
    let started!: () => void;
    const requestStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const notifications: string[] = [];
    const execution = new QuickJSWorkerExecutor().execute(
      directOptions(
        `
      import { gezel } from '@bendyline/gezel-sdk';
      await gezel.artifacts.read('slow.txt');
      gezel.output({ late: true });
    `,
        {
          signal: controller.signal,
          onRequest: () =>
            new Promise((resolve) => {
              resolveHost = resolve;
              started();
            }),
          onNotification: (method) => {
            notifications.push(method);
          },
        },
      ),
    );
    await requestStarted;
    controller.abort();
    const result = await execution;
    expect(result.stderr).toContain('cancelled');
    expect(result.timedOut).toBe(false);
    resolveHost('late result');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notifications).toEqual([]);
    const loopController = new AbortController();
    let guestStarted = false;
    const loop = new QuickJSWorkerExecutor().execute(
      directOptions(
        `import { gezel } from '@bendyline/gezel-sdk'; gezel.log('started'); while (true) {}`,
        {
          signal: loopController.signal,
          onNotification: () => {
            guestStarted = true;
            setTimeout(() => loopController.abort(), 30);
          },
        },
      ),
    );
    expect((await loop).stderr).toContain('cancelled');
    expect(guestStarted).toBe(true);
  });

  it('reports a script that will not compile as a failed run, not a thrown host error', async () => {
    // The in-worker executor and the Node sandbox both surface this as exit 1.
    // Throwing instead made the runner log the same failure a different way.
    const executor = new QuickJSWorkerExecutor();
    const result = await executor.execute(directOptions('const broken: = 1;'));
    expect(result.exitCode).toBe(1);
    expect(result.timedOut).toBe(false);
    expect(result.stderr).toMatch(/Error:/);
  });
});

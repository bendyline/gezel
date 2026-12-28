import type { ChatMessage } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import {
  EvidenceLedger,
  MAX_WRITE_REFUSALS,
  blocksWrite,
  personGivenText,
  queriedTables,
  removeCitationMarkers,
} from './evidence-ledger.js';

/**
 * Most of this suite holds the strict check, the gezel's "Always cite"
 * setting. The default, which refuses only misused citations, is tested at
 * the end.
 */
function strictLedger(ledger = new EvidenceLedger()): EvidenceLedger {
  ledger.setStrict(true);
  return ledger;
}

const article =
  'George Washington was born on February 22, 1732, in Westmoreland County, Virginia. His father Augustine Washington died in 1743. He married Martha Dandridge Custis on January 6, 1759.';

describe('EvidenceLedger', () => {
  it('numbers evidence tool results once and leaves other tools alone', () => {
    const ledger = strictLedger();
    const label = ledger.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    expect(label).toBe(
      '[1] Evidence from `wikipedia_read` — Wikipedia: George Washington. Cite facts from it as [1].',
    );
    expect(
      ledger.labelToolResult('wikipedia_read', { title: 'George Washington' }, article),
    ).toContain('[1]');
    expect(ledger.labelToolResult('write_artifact', { path: 'x.md' }, 'ok')).toBeNull();
    expect(
      ledger.labelToolResult(
        'web_search',
        { query: 'Martha Washington' },
        '1. **Martha Washington**',
      ),
    ).toContain('[2]');
  });

  it('keeps the address of a page it read so the citation can open it', () => {
    const ledger = strictLedger();
    ledger.labelToolResult(
      'wikipedia_read',
      { title: 'Mount Vernon' },
      '# Mount Vernon\nhttps://en.wikipedia.org/wiki/Mount_Vernon\n\nAn estate.',
    );
    expect(ledger.grounding('Mount Vernon is an estate [1].')?.evidence[0]).toMatchObject({
      title: 'Wikipedia: Mount Vernon',
      ref: 'https://en.wikipedia.org/wiki/Mount_Vernon',
    });
  });

  it('turns Wikipedia search results into distinct citation-ready evidence cards', () => {
    const ledger = strictLedger();
    const label = ledger.labelToolResult(
      'wikipedia_search',
      { query: 'carbohydrates nutrition' },
      [
        '2 results from wikipedia (query: "carbohydrates nutrition") · 20ms',
        '',
        '1. **Carbohydrate**  ·  en.wikipedia.org',
        '   Carbohydrates are biomolecules.',
        '   https://en.wikipedia.org/wiki/Carbohydrate',
        '',
        '2. **Dietary fiber**  ·  en.wikipedia.org',
        '   Dietary fiber is a plant-derived carbohydrate.',
        '   https://en.wikipedia.org/wiki/Dietary_fiber',
      ].join('\n'),
    );
    expect(label).toContain('[1] Evidence from `wikipedia_search` — Wikipedia: Carbohydrate');
    expect(label).toContain('[2] Evidence from `wikipedia_search` — Wikipedia: Dietary fiber');
    expect(
      ledger
        .grounding('Dietary fiber is a plant-derived carbohydrate [2].')
        ?.evidence.find((item) => item.n === 2),
    ).toMatchObject({
      n: 2,
      title: 'Wikipedia: Dietary fiber',
      ref: 'https://en.wikipedia.org/wiki/Dietary_fiber',
    });
  });

  it('turns knowledge search rows into distinct source cards with stable URIs', () => {
    const ledger = strictLedger();
    const label = ledger.labelToolResult(
      'search',
      { query: 'carbohydrates' },
      [
        'Found 2 relevant results.',
        '[knowledge strong] knowledge://bendyline/wikipedia-food-drink/chunk-1 Carbohydrate — Carbohydrates are biomolecules.',
        '[knowledge] knowledge://bendyline/wikipedia-food-drink/chunk-2 Dietary fiber — Fiber is not digested in the small intestine.',
      ].join('\n'),
    );
    expect(label).toContain('[1] Evidence from `search` — Carbohydrate');
    expect(label).toContain('[2] Evidence from `search` — Dietary fiber');
    expect(
      ledger
        .grounding('Fiber is not digested in the small intestine [2].')
        ?.evidence.find((item) => item.n === 2),
    ).toMatchObject({
      n: 2,
      title: 'Dietary fiber',
      ref: 'knowledge://bendyline/wikipedia-food-drink/chunk-2',
    });
  });

  it('refuses a document insert that states an unsourced fact, then lets it through with a warning', () => {
    const ledger = strictLedger();
    ledger.beginTurn('Write about Washington.');
    ledger.setLookupTools(['wikipedia_search', 'wikipedia_read'], 'wikipedia');
    ledger.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    const bad = {
      text: 'Washington was born in 1732 [1]. He had a son named Samuel in 1741.',
      format: 'markdown',
    };
    for (let i = 0; i < MAX_WRITE_REFUSALS; i++) {
      const verdict = ledger.checkDocumentWrite('doc_insert_text', bad);
      expect(verdict?.kind).toBe('reject');
      if (verdict?.kind === 'reject') {
        expect(verdict.error).toContain('"1741"');
        expect(verdict.error).toContain('Your next tool call must be `wikipedia_search`');
      }
    }
    const through = ledger.checkDocumentWrite('doc_insert_text', bad);
    expect(through).toEqual({
      kind: 'allow',
      args: {
        text: 'Washington was born in 1732. He had a son named Samuel in 1741.',
        format: 'markdown',
      },
    });
    const unverified = ledger.takeUnverifiedWrites();
    expect(unverified.places).toEqual(['the document']);
    expect(ledger.grounding('Done.', unverified.sentences)?.problems.map((p) => p.status)).toEqual([
      'uncited',
    ]);
    expect(ledger.takeUnverifiedWrites()).toEqual({ sentences: [], places: [] });
  });

  // 2026-10-21 sweep: refusals of "Report", "Status", "Does" and a dashboard
  // called Grafana cost whole rewrites. A few unsourced names are noted.
  it('notes a write with only a few unsourced names instead of refusing it', () => {
    const ledger = strictLedger();
    ledger.beginTurn('Write about Washington.');
    ledger.setLookupTools(['wikipedia_search', 'wikipedia_read'], 'wikipedia');
    ledger.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    const nameOnly = {
      path: 'notes.md',
      content: 'Washington was born in 1732 [1]. He had a son named Samuel.',
    };
    expect(ledger.checkProseFileWrite('write_file', nameOnly)?.kind).not.toBe('reject');
    expect(ledger.takeUnverifiedWrites().sentences.map((s) => s.status)).toEqual(['uncited']);

    const manyNames = {
      path: 'family.md',
      content:
        'He had a son named Samuel. His daughter was Prudence. His brother Ezekiel farmed nearby.',
    };
    expect(ledger.checkProseFileWrite('write_file', manyNames)?.kind).toBe('reject');
  });

  // squisq/38, 2026-11-09: in a codebase, Title Case labels refused each
  // step's notes as unsourced names.
  it('checks no names in a codebase, and still refuses an invented number', () => {
    const audit = {
      path: 'tasks/38/audit.md',
      content: [
        '- **Current State**: Extremely high volume of unit tests.',
        '- **Semantic Equality**: Some format tests use `.toContain()`.',
        '- **Component State Transitions**: Rapid interactions are not exercised.',
      ].join('\n'),
    };
    const reviewer = (names: boolean) => {
      const ledger = strictLedger();
      ledger.beginTurn('Audit the test suite.');
      ledger.labelToolResult(
        'read_file',
        { path: 'packages/core/src/__tests__/convert.test.ts' },
        'Listed 180 entries.',
      );
      ledger.setCodeProject(!names);
      return ledger;
    };
    expect(reviewer(true).checkProseFileWrite('write_artifact', audit)?.kind).toBe('reject');

    const ledger = reviewer(false);
    expect(ledger.checkProseFileWrite('write_artifact', audit)).toBeNull();
    expect(ledger.takeUnverifiedWrites().sentences).toEqual([]);
    const invented = {
      path: 'tasks/38/audit.md',
      content: '- **Current State**: Coverage is 94% across 312 files.',
    };
    expect(ledger.checkProseFileWrite('write_artifact', invented)?.kind).toBe('reject');
  });

  it('refuses for invented dates, numbers, quotes and citations, not for names alone', () => {
    const sentence = (checks: Array<{ kind: string; found: boolean }>, missing: string[] = []) =>
      ({ text: 's', cites: [], status: 'uncited', checks, missing }) as never;
    expect(blocksWrite(sentence([{ kind: 'name', found: false }], ['Samuel']))).toBe(false);
    expect(blocksWrite(sentence([{ kind: 'year', found: false }], ['1741']))).toBe(true);
    expect(blocksWrite(sentence([{ kind: 'quote', found: false }], ['a quote']))).toBe(true);
    expect(blocksWrite(sentence([], ['1737 next to Mildred']))).toBe(true);
    expect(blocksWrite(sentence([], ['3094 next to Anita']))).toBe(false);
    expect(
      blocksWrite({ text: 's', cites: [9], status: 'bad-citation', checks: [], missing: ['[9]'] }),
    ).toBe(true);
  });

  it('tells a refused writer which lookup to call next, or to cut when it has none', () => {
    const ledger = strictLedger();
    ledger.beginTurn('');
    const write = { path: 'notes.md', content: 'Patsy Custis died in 1778.' };
    const bare = ledger.checkProseFileWrite('write_file', write);
    expect(bare?.kind === 'reject' && bare.error).toContain('If the person can give you a source');
    ledger.setLookupTools(['read_file', 'wikipedia_read', 'wikipedia_search', 'write_file']);
    const armed = ledger.checkProseFileWrite('write_artifact', write);
    expect(armed?.kind === 'reject' && armed.error).toContain(
      'Your next tool call must be `wikipedia_search`',
    );
  });

  it("labels a third-party server's lookups, but not its writes or gezel's own notes", () => {
    const ledger = strictLedger();
    ledger.beginTurn('');
    const page = 'Ada Lovelace published her Notes in 1843.';
    expect(
      ledger.labelToolResult('read_wikipedia_sources', {}, page, { thirdParty: true }),
    ).toMatch(/^\[1\]/);
    expect(ledger.labelToolResult('save_artifact', {}, page, { thirdParty: true })).toBeNull();
    expect(ledger.labelToolResult('read_task_notes', {}, page, { thirdParty: false })).toBeNull();
  });

  it('numbers each file of a batch read as its own evidence', () => {
    const ledger = strictLedger();
    ledger.beginTurn('');
    const label = ledger.labelToolResult(
      'read_files',
      { files: [{ path: 'memo-product.md' }, { path: 'finance.csv' }] },
      [
        '[read_files requested=2 ok=2 errors=0]',
        '1 OK memo-product.md lines=1-1 totalLines=1 complete',
        '2 OK finance.csv lines=1-2 totalLines=2 complete',
        '',
        '--- memo-product.md (lines=1-1 totalLines=1) ---',
        '1→The launch budget is 240,000 EUR.',
        '',
        '--- finance.csv (lines=1-2 totalLines=2) ---',
        '1→line_item,amount_eur',
        '2→campaign,120000',
      ].join('\n'),
    );
    expect(label).toContain('memo-product.md');
    expect(label).toContain('finance.csv');
    expect(ledger.size).toBe(2);
    const grounded = ledger.checkProseFileWrite('write_file', {
      path: 'synthesis.md',
      content: 'The launch budget is 240,000 EUR [1].',
    });
    expect(grounded?.kind).toBe('allow');
  });

  it('sends a writer whose sources are project files back to the reader, not to search', () => {
    const ledger = strictLedger();
    ledger.beginTurn('Reconcile the memos.');
    ledger.setLookupTools(['read_file', 'read_files', 'search', 'write_file']);
    ledger.labelToolResult(
      'read_file',
      { path: 'memo-product.md' },
      'The launch budget is 240,000 EUR.',
    );
    const refused = ledger.checkProseFileWrite('write_file', {
      path: 'synthesis.md',
      content: 'The launch budget is 310,000 EUR.',
    });
    expect(refused?.kind).toBe('reject');
    if (refused?.kind === 'reject') {
      expect(refused.error).toContain('Your next tool call must be `read_file`');
      expect(refused.error).toContain('`memo-product.md`');
      expect(refused.error).toContain('`search`');
    }
  });

  // docblocks PR #58, 2026-11-17: a reviewer holding every patch record in
  // full was sent back to `read_artifact` on four of them, six times, for
  // details no diff states, while its gate said to write next and read nothing.
  describe('a refused writer whose sources are project files', () => {
    const storeRelease =
      'data/github-pull-requests/pr-58/files/001--github-workflows-store-release-yml--4c11bc3c.md';
    const vscodeRelease =
      'data/github-pull-requests/pr-58/files/002--github-workflows-vscode-release-yml--37a00d72.md';
    const journey =
      'data/github-pull-requests/pr-58/files/008--e2e-site-journey-review-ts--3eb8be1f.md';
    const batchRead = (
      files: Array<{ path: string; lines: [number, number]; total: number; body: string }>,
    ) =>
      [
        `[read_artifacts requested=${files.length} ok=${files.length} errors=0]`,
        ...files.map(({ path, lines, total }, i) => {
          const complete = lines[0] === 1 && lines[1] === total;
          return `${i + 1} OK ${path} lines=${lines[0]}-${lines[1]} totalLines=${total}${complete ? ' complete' : ` nextStartLine=${lines[1] + 1}`}`;
        }),
        '',
        ...files.map(
          ({ path, lines, body }) => `--- ${path} (lines=${lines[0]}-${lines[1]}) ---\n${body}\n`,
        ),
      ].join('\n');
    const reviewer = () => {
      const ledger = strictLedger();
      ledger.setCodeProject(true);
      ledger.setLookupTools(['read_artifact', 'read_artifacts', 'write_artifact']);
      return ledger;
    };
    const observations = {
      path: 'tasks/1/pr-review/observations-1.md',
      content:
        'If `vsce` fails (network error, OIDC token rejected, Marketplace 500), the job is still reported green.',
    };
    const refusal = (ledger: EvidenceLedger, write = observations) => {
      const verdict = ledger.checkProseFileWrite('write_artifact', write);
      return verdict?.kind === 'reject' ? verdict.error : '';
    };

    it('does not send it to re-read files it was shown in full', () => {
      const ledger = reviewer();
      ledger.labelToolResult(
        'read_artifacts',
        { paths: [storeRelease, vscodeRelease] },
        batchRead([
          { path: storeRelease, lines: [1, 283], total: 283, body: '+  upload-vsix:' },
          { path: vscodeRelease, lines: [1, 167], total: 167, body: '-name: VS Code Release' },
        ]),
      );
      const error = refusal(ledger);
      expect(error).toContain('no evidence shows "500"');
      expect(error).toContain(
        `You have already read \`${storeRelease}\` and \`${vscodeRelease}\` in full, and they do not state these details, so reading them again will not help. Remove each of these, or say in the text that it could not be verified, then save again.`,
      );
      expect(error).not.toContain('Your next tool call must be');
      expect(error).not.toContain('Do not save again yet');
    });

    it('still sends it to the part of a file it has not read', () => {
      const ledger = reviewer();
      ledger.labelToolResult(
        'read_artifacts',
        { paths: [storeRelease, journey] },
        batchRead([
          { path: storeRelease, lines: [1, 283], total: 283, body: '+  upload-vsix:' },
          { path: journey, lines: [1, 400], total: 900, body: "+const PHASES = ['media'];" },
        ]),
      );
      const error = refusal(ledger);
      expect(error).toContain(
        `Do not save again yet. Your next tool call must be \`read_artifact\` on the source file that states the missing detail (\`${journey}\`). Use what it returns before writing again. You have already read \`${storeRelease}\` in full, and it does not state these details.`,
      );
    });

    it('counts ranged reads that cover a file end to end', () => {
      const ledger = reviewer();
      ledger.labelToolResult(
        'read_artifacts',
        { paths: [journey] },
        batchRead([
          { path: journey, lines: [1, 400], total: 900, body: "+const PHASES = ['media'];" },
        ]),
      );
      ledger.labelToolResult(
        'read_artifact',
        { path: journey, startLine: 401, endLine: 800 },
        '+async function mediaPhase() {}\n\n[lines 401-800 of 900. Earlier lines are not included in this slice. Next: read_artifact({"path":"x","startLine":801,"endLine":900})]',
      );
      expect(refusal(ledger)).toContain('Your next tool call must be `read_artifact`');
      ledger.labelToolResult(
        'read_artifact',
        { path: journey, startLine: 801, endLine: 1200 },
        '+async function phonePhase() {}\n\n[lines 801-900 of 900. Earlier lines are not included in this slice. End of file; no later lines.]',
      );
      // Another target: the first refusal spent this one's allowance.
      const error = refusal(ledger, { ...observations, path: 'tasks/1/pr-review/notes.md' });
      expect(error).toContain(`You have already read \`${journey}\` in full, and it does not`);
      expect(error).not.toContain('Your next tool call must be');
    });

    it('does not count a result the bridge cut short', () => {
      const ledger = reviewer();
      ledger.labelToolResult(
        'read_artifacts',
        { paths: [storeRelease] },
        `${batchRead([
          { path: storeRelease, lines: [1, 283], total: 283, body: '+  upload-vsix:' },
        ])}\n\n…[tool output truncated: 5,000 additional chars dropped; tool output limit applied — re-run with a more specific request if you need the rest]`,
      );
      expect(refusal(ledger)).toContain(
        `Your next tool call must be \`read_artifact\` on the source file that states the missing detail (\`${storeRelease}\`)`,
      );
    });

    it('reads a whole file from a single reader, and names a lookup for what files cannot hold', () => {
      const ledger = strictLedger();
      ledger.beginTurn('Reconcile the memos.');
      ledger.setLookupTools(['read_file', 'search', 'write_file']);
      ledger.labelToolResult(
        'read_file',
        { path: 'memo-product.md' },
        '[read_file path="memo-product.md" lines=1-1 totalLines=1 complete]\n1→The launch budget is 240,000 EUR.',
      );
      const error = refusal(ledger, {
        path: 'synthesis.md',
        content: 'The launch budget is 310,000 EUR.',
      });
      expect(error).toContain(
        'You have already read `memo-product.md` in full, and it does not state these details, so reading it again will not help. Remove each of these, or say in the text that it could not be verified, then save again. If another source could state one, look it up with `search` first.',
      );

      const whole = reviewer();
      whole.labelToolResult('read_artifact', { path: storeRelease }, '+  upload-vsix:');
      expect(refusal(whole)).toContain(`You have already read \`${storeRelease}\` in full`);
      const sliced = reviewer();
      sliced.labelToolResult(
        'read_artifact',
        { path: storeRelease, startLine: 1, endLine: 40 },
        '+  upload-vsix:\n\n[lines 1-40 of 283. Next: read_artifact({"path":"x","startLine":41,"endLine":283})]',
      );
      expect(refusal(sliced)).toContain('Your next tool call must be `read_artifact`');
    });

    it('checks no line locators or quoted spans in a codebase, and every one elsewhere', () => {
      const review = {
        path: 'tasks/1/pr-review/observations-1.md',
        content: [
          '- **`build-vsix` job** (lines 634–722): depends on `preflight`.',
          '- **`persist-credentials: false` on the checkout** (new-side line 909): keeps the token out of later steps.',
          '- The visibility checks are the correct "is a person seeing this" test.',
          '- Fix: distinguish "watcher expired / no notice element ever matched" from the rest.',
        ].join('\n'),
      };
      const read = (ledger: EvidenceLedger) =>
        ledger.labelToolResult(
          'read_artifacts',
          { paths: [storeRelease] },
          batchRead([
            {
              path: storeRelease,
              lines: [1, 283],
              total: 283,
              body: '@@ -613,16 +631,92 @@\n+  build-vsix:\n+          persist-credentials: false',
            },
          ]),
        );
      const code = reviewer();
      read(code);
      expect(code.checkProseFileWrite('write_artifact', review)).toBeNull();
      expect(code.takeUnverifiedWrites().sentences).toEqual([]);

      const prose = strictLedger();
      prose.setLookupTools(['read_artifact', 'read_artifacts', 'write_artifact']);
      read(prose);
      const error = refusal(prose, review);
      expect(error).toContain('Not saved: 4 sentences state');
      for (const missing of ['"634", "722"', '"909"', '"is a person seeing this"']) {
        expect(error).toContain(missing);
      }
    });
  });

  // incident-postmortem on GLM 5.3, 2026-10-20: the project about said
  // "500-rate spike", every session read it, and restating it was refused.
  it("takes the project's about and mission as the person's own words", () => {
    const ledger = strictLedger();
    ledger.beginTurn(
      personGivenText({
        messages: ['Write the postmortem.'],
        clockLines: ['2026-10-20'],
        gezelName: 'Jordan',
        project: {
          name: 'Checkout incident',
          about: 'checkout-api saw a 500-rate spike after a timeout change.',
          missionObjectives: '1. Read all 5 evidence files.',
        },
      }),
    );
    ledger.setLookupTools(['read_file', 'write_file']);
    ledger.labelToolResult('read_file', { path: 'evidence/oncall-chat.txt' }, 'errors are all 504');
    const write = {
      path: 'postmortem.md',
      content: 'Checkout saw a 500-rate spike after the timeout change.',
    };
    expect(ledger.checkProseFileWrite('write_file', write)).toBeNull();

    const briefless = strictLedger();
    briefless.beginTurn(personGivenText({ messages: ['Write the postmortem.'], clockLines: [] }));
    briefless.setLookupTools(['read_file', 'write_file']);
    briefless.labelToolResult(
      'read_file',
      { path: 'evidence/oncall-chat.txt' },
      'errors are all 504',
    );
    expect(briefless.checkProseFileWrite('write_file', write)?.kind).toBe('reject');
  });

  // research-to-document on "A story about ponies and unicorns", 2026-11-06:
  // the runtime's own step-finished reply quoted the task title, and a step
  // session the runtime started had no person's words to find it in.
  it("takes the session's task title and step names as given, with no turn begun", () => {
    const reply = 'Finished "Finish". "A story about ponies and unicorns" is complete.';
    const task = {
      title: 'A story about ponies and unicorns',
      craftbook: { name: 'Word Document from Content or Research', steps: [{ name: 'Finish' }] },
    };
    const ledger = strictLedger();
    ledger.setSessionGiven(personGivenText({ messages: [], clockLines: [], task }));
    ledger.add('retrieval', 'Every pony in the valley had a name.', { title: 'notes.md' });
    expect(ledger.grounding(reply)?.problems).toEqual([]);

    const untold = strictLedger();
    untold.add('retrieval', 'Every pony in the valley had a name.', { title: 'notes.md' });
    expect(untold.grounding(reply)?.problems.map((p) => p.missing)).toEqual([
      ['A story about ponies and unicorns'],
    ]);
  });

  it('names the source files the conversation mentions when nothing was read yet', () => {
    const ledger = strictLedger();
    ledger.beginTurn('Reconcile memo-product.md and finance.csv into synthesis.md.');
    ledger.setLookupTools(['read_file', 'search', 'write_file']);
    const refused = ledger.checkProseFileWrite('write_file', {
      path: 'synthesis.md',
      content: 'The launch budget is 310,000 EUR.',
    });
    expect(refused).toEqual({
      kind: 'reject',
      error:
        'Not saved: no source evidence has been collected. Do not call `write_file` again yet. Your next tool call must be `read_file` (`memo-product.md`, `finance.csv`). Use what it returns before writing.',
    });
  });

  it('names a mentioned source by its workspace path when the request gave only its name', () => {
    const ledger = strictLedger();
    ledger.beginTurn(
      'The memos are in evidence/: memo-product.md, finance.csv, notes.md. Write synthesis.md.',
    );
    ledger.setLookupTools(['read_file', 'write_file']);
    ledger.setWorkspaceFiles([
      'evidence/memo-product.md',
      'finance.csv',
      'evidence/finance.csv',
      'evidence/notes.md',
      'archive/notes.md',
    ]);
    const refused = ledger.checkProseFileWrite('write_file', {
      path: 'synthesis.md',
      content: 'The launch budget is 310,000 EUR.',
    });
    expect(refused).toEqual({
      kind: 'reject',
      error:
        'Not saved: no source evidence has been collected. Do not call `write_file` again yet. Your next tool call must be `read_file` (`evidence/memo-product.md`, `finance.csv`, `notes.md`). Use what it returns before writing.',
    });
  });

  it('does not fail open while lookup tools exist but no evidence was collected', () => {
    const ledger = strictLedger();
    ledger.beginTurn('Write a sourced report.');
    ledger.setLookupTools(['write_file', 'wikipedia_read', 'wikipedia_search'], 'wikipedia');
    const write = { path: 'report.md', content: 'Patsy Custis died in 1778.' };
    for (let i = 0; i < MAX_WRITE_REFUSALS; i++) {
      expect(ledger.checkProseFileWrite('write_file', write)?.kind).toBe('reject');
    }
    const stillBlocked = ledger.checkProseFileWrite('write_file', write);
    expect(stillBlocked).toEqual({
      kind: 'reject',
      error:
        'Not saved: no source evidence has been collected. Do not call `write_file` again yet. Your next tool call must be `wikipedia_search`. Use its returned evidence before writing.',
    });
  });

  it('routes the first zero-evidence write directly to the configured research source', () => {
    const ledger = strictLedger();
    ledger.beginTurn('Write a sourced report.');
    ledger.setLookupTools(['write_file', 'wikipedia_read', 'wikipedia_search'], 'wikipedia');

    const rejected = ledger.checkProseFileWrite('write_file', {
      path: 'report.md',
      content: 'Patsy Custis died in 1778.',
    });
    expect(rejected).toEqual({
      kind: 'reject',
      error:
        'Not saved: no source evidence has been collected. Do not call `write_file` again yet. Your next tool call must be `wikipedia_search`. Use its returned evidence before writing.',
    });
  });

  it('keeps the bounded write guard across continuation turns, then resets after an allowed write', () => {
    const ledger = strictLedger();
    ledger.setLookupTools(['write_file', 'wikipedia_read', 'wikipedia_search'], 'wikipedia');
    const write = {
      path: 'report.md',
      content: 'Washington was born in 1732. He had a son named Samuel in 1741.',
    };

    ledger.beginTurn('Write a sourced report.');
    expect(ledger.checkProseFileWrite('write_file', write)?.kind).toBe('reject');
    ledger.beginTurn('Continue the task.');
    expect(ledger.checkProseFileWrite('write_file', write)?.kind).toBe('reject');

    ledger.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    ledger.beginTurn('Continue the task.');
    expect(ledger.checkProseFileWrite('write_file', write)?.kind).not.toBe('reject');

    // Fail-open is bounded per attempted rewrite, not permanently enabled.
    ledger.beginTurn('Revise the report.');
    expect(ledger.checkProseFileWrite('write_file', write)?.kind).toBe('reject');
  });

  it('restores per-target grounding refusals from persisted continuation history', () => {
    const refusal =
      'Not saved: one sentence states facts that no evidence in this conversation shows.';
    const messages: ChatMessage[] = [
      {
        role: 'assistant',
        content: '',
        at: '2026-10-04T00:00:00.000Z',
        toolCalls: [
          {
            name: 'write_file',
            path: 'report.md',
            durationMs: 1,
            success: false,
            errorMessage: refusal,
          },
          {
            name: 'write_file',
            path: 'report.md',
            durationMs: 1,
            success: false,
            errorMessage: refusal,
          },
        ],
      },
    ];
    const restored = strictLedger(EvidenceLedger.fromMessages(messages));
    restored.beginTurn('Continue the report.');
    restored.setLookupTools(['wikipedia_search'], 'wikipedia');
    restored.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    const write = {
      path: 'report.md',
      content: 'Washington was born in 1732. He had a son named Samuel in 1741.',
    };
    expect(restored.checkProseFileWrite('write_file', write)?.kind).not.toBe('reject');

    messages[0]!.toolCalls!.push({
      name: 'write_file',
      path: 'report.md',
      durationMs: 1,
      success: true,
    });
    const reset = strictLedger(EvidenceLedger.fromMessages(messages));
    reset.beginTurn('Revise the report.');
    reset.setLookupTools(['wikipedia_search'], 'wikipedia');
    reset.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    expect(reset.checkProseFileWrite('write_file', write)?.kind).toBe('reject');
  });

  it('uses a source-scoped catalog call when project knowledge is selected', () => {
    const ledger = strictLedger();
    ledger.beginTurn('');
    ledger.setLookupTools(['search', 'read_document', 'wikipedia_search'], 'knowledge');
    const rejected = ledger.checkProseFileWrite('write_file', {
      path: 'notes.md',
      content: 'Patsy Custis died in 1778.',
    });
    expect(rejected?.kind === 'reject' && rejected.error).toContain(
      'Your next tool call must be `search({ query: "<subject>", sources: ["knowledge"] })`',
    );
  });

  it('holds a saved prose file to the evidence, and leaves code and data files alone', () => {
    const ledger = strictLedger();
    ledger.beginTurn('Write a paragraph about Martha Washington.');
    const fromMemory = {
      path: 'martha_washington_children.md',
      content: 'Her son, John Parke Custis, was born in 1753. Patsy died at the age of fourteen.',
    };
    const refused = ledger.checkProseFileWrite('write_file', fromMemory);
    expect(refused?.kind).toBe('reject');
    if (refused?.kind === 'reject') {
      expect(refused.error).toContain('Not saved');
      expect(refused.error).toContain('"1753"');
    }
    ledger.labelToolResult(
      'wikipedia_read',
      { title: 'John Parke Custis' },
      'John Parke Custis (November 27, 1754 – November 5, 1781) was the son of Martha Dandridge Custis and Daniel Parke Custis.',
    );
    const researched = {
      path: 'notes/martha.md',
      content: '# Martha\n\nHer son, John Parke Custis, was born in 1754 [9] and died in 1781.',
    };
    expect(ledger.checkProseFileWrite('write_artifact', researched)).toEqual({
      kind: 'allow',
      args: {
        path: 'notes/martha.md',
        content: '# Martha\n\nHer son, John Parke Custis, was born in 1754 and died in 1781.',
      },
    });
    const cited = {
      path: 'notes/martha.md',
      content:
        'Her son, John Parke Custis, was born in 1754 [1]. He was her only surviving son [8].',
    };
    expect(ledger.checkProseFileWrite('write_artifact', cited)).toEqual({
      kind: 'allow',
      args: {
        path: 'notes/martha.md',
        content:
          'Her son, John Parke Custis, was born in 1754 [1]. He was her only surviving son.\n\n## Sources\n\n[1] Wikipedia: John Parke Custis\n',
      },
    });
    expect(
      ledger.checkProseFileWrite('write_file', {
        path: 'src/app.ts',
        content: 'const year = 1753;',
      }),
    ).toBeNull();
    expect(
      ledger.hooks().checkWrite('write_file', { ...fromMemory, path: 'custis.md' })?.kind,
    ).toBe('reject');
  });

  it('holds an edit to the evidence, and takes what it replaces as given', () => {
    const ledger = strictLedger();
    ledger.beginTurn('');
    ledger.labelToolResult('read_file', { path: 'data/oct.csv' }, 'total,48200');
    const edit = {
      path: 'tasks/3/report.md',
      find: 'October came to 46,900, up from 41,250.',
      replace: 'October came to 48,200, up from 41,250.',
    };
    expect(ledger.checkProseFileEdit('replace_in_artifact', edit)).toBeNull();
    const refused = ledger.checkProseFileEdit('replace_in_artifact', {
      ...edit,
      replace: 'October came to 51,730.',
    });
    expect(refused?.kind === 'reject' && refused.error).toContain('"51730"');
    expect(
      ledger.checkProseFileEdit('replace_in_file', { ...edit, path: 'src/total.ts' }),
    ).toBeNull();
    expect(
      ledger.hooks().checkWrite('replace_in_file', { ...edit, replace: 'It came to 77,410.' })
        ?.kind,
    ).toBe('reject');
  });

  it("writes an edit's own numbers out beside the claim, and keeps the ones the file lists", () => {
    const ledger = strictLedger();
    ledger.beginTurn('How did we do in October?');
    ledger.labelToolResult('read_file', { path: 'data/oct.csv' }, 'total,48200');
    ledger.labelToolResult(
      'calculate',
      { code: "readCsv('data/oct.csv').length + readCsv('data/sep.csv').length" },
      '612\n\nWorked out from: data/oct.csv, data/sep.csv',
    );
    const edit = {
      path: 'tasks/3/report.md',
      find: 'Next steps',
      replace: 'October came to 48,200 [1] over 612 orders [2].',
    };
    // Nobody has said what the file's own numbers mean.
    expect(ledger.checkProseFileEdit('replace_in_artifact', edit)).toBeNull();
    ledger.checkProseFileWrite('write_artifact', {
      path: edit.path,
      content: 'October came to 48,200 [1].\n\nNext steps',
    });
    expect(ledger.checkProseFileEdit('replace_in_artifact', edit)).toEqual({
      kind: 'allow',
      args: {
        ...edit,
        replace: 'October came to 48,200 [1] over 612 orders (source: data/oct.csv; data/sep.csv).',
      },
    });
  });

  it('writes out the numbers a file with its own source list does not define', () => {
    const ledger = strictLedger();
    ledger.beginTurn('');
    ledger.labelToolResult('read_file', { path: 'data/stats.json' }, '{"delta_pp": 0.23}');
    ledger.labelToolResult('read_file', { path: 'source/brief.md' }, 'The limit is 0.20 points.');
    ledger.labelToolResult('fetch_url', { url: 'https://example.com/guide' }, 'A guide.');
    // An unnumbered list: every marker is this session's number.
    const unnumbered = {
      path: 'readout.md',
      content:
        'The rate moved 0.23 points [1], past the 0.20 limit [2].\n\n## Sources\n\n- data/stats.json\n- source/brief.md\n',
    };
    expect(ledger.checkProseFileWrite('write_file', unnumbered)).toEqual({
      kind: 'allow',
      args: {
        path: 'readout.md',
        content:
          'The rate moved 0.23 points (source: data/stats.json), past the 0.20 limit (source: source/brief.md).\n\n## Sources\n\n- data/stats.json\n- source/brief.md\n',
      },
    });
    // The file's own [1] stands; the session's [3] is written out; an
    // unknown [7] is left for the reader (and the gate) to see.
    const mixed = {
      path: 'readout.md',
      content:
        'The rate moved 0.23 points [1, 3]. See items[7] too.\n\n## Sources\n\n[1] data/stats.json\n',
    };
    expect(ledger.checkProseFileWrite('write_file', mixed)).toEqual({
      kind: 'allow',
      args: {
        path: 'readout.md',
        content:
          'The rate moved 0.23 points [1] (source: https://example.com/guide). See items[7] too.\n\n## Sources\n\n[1] data/stats.json\n',
      },
    });
  });

  it('passes a grounded insert with its markers removed, and ignores non-document tools', () => {
    const ledger = strictLedger();
    ledger.beginTurn('');
    ledger.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    expect(
      ledger.checkDocumentWrite('doc_insert_text', {
        text: '- His father, Augustine Washington, died in 1743 [1].',
      }),
    ).toEqual({
      kind: 'allow',
      args: { text: '- His father, Augustine Washington, died in 1743.' },
    });
    expect(
      ledger.checkDocumentWrite('slide_insert', {
        title: 'Family [1]',
        bullets: ['Married Martha Dandridge Custis in 1759 [1]'],
      }),
    ).toEqual({
      kind: 'allow',
      args: { title: 'Family', bullets: ['Married Martha Dandridge Custis in 1759'] },
    });
    expect(
      ledger.checkDocumentWrite('write_artifact', { text: 'Anything at all, 1999.' }),
    ).toBeNull();
  });

  it('accepts what the person said without a source', () => {
    const ledger = strictLedger();
    ledger.beginTurn('My great-aunt Ilse Brandt emigrated in 1951.');
    expect(
      ledger.checkDocumentWrite('doc_insert_text', { text: 'Ilse Brandt emigrated in 1951.' })
        ?.kind,
    ).toBe('allow');
  });

  it('continues numbering after a restart and treats old numbers as real but unchecked', () => {
    const messages = [
      {
        role: 'assistant',
        content: 'x',
        at: '',
        grounding: {
          evidence: [{ n: 4, kind: 'tool' }],
          counts: {
            supported: 0,
            cited: 0,
            unattributed: 0,
            uncited: 0,
            unsupported: 0,
            badCitation: 0,
          },
          problems: [],
        },
      },
    ] as ChatMessage[];
    const ledger = strictLedger(EvidenceLedger.fromMessages(messages));
    expect(
      ledger.labelToolResult('search', { query: 'Mount Vernon' }, 'Mount Vernon is an estate.'),
    ).toContain('[5]');
    const g = ledger.grounding('Washington died at Mount Vernon in 1799 [4].');
    expect(g?.counts.cited).toBe(1);
    expect(g?.problems).toEqual([]);
  });

  it('records the evidence a reply cites with a short excerpt', () => {
    const ledger = strictLedger();
    ledger.beginTurn('');
    ledger.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    const g = ledger.grounding(
      'Washington was born in 1732 [1]. He grew up in Virginia. He became a surveyor in 1749.',
    );
    expect(g?.evidence).toEqual([
      expect.objectContaining({
        n: 1,
        kind: 'tool',
        tool: 'wikipedia_read',
        title: 'Wikipedia: George Washington',
      }),
    ]);
    expect(g?.counts).toMatchObject({ supported: 1, unattributed: 1, uncited: 1 });
    expect(g?.problems).toEqual([
      { text: 'He became a surveyor in 1749.', status: 'uncited', missing: ['1749'] },
    ]);
  });
});

describe('removeCitationMarkers', () => {
  it('keeps indentation and markdown links', () => {
    expect(
      removeCitationMarkers(
        '- Born 1732 [1].\n  - Married 1759 [1, 2].\nSee [the article](https://x) [3].',
      ),
    ).toBe('- Born 1732.\n  - Married 1759.\nSee [the article](https://x).');
  });
});

// The weekday totals in a bakery's sales answer were wrong and passed the
// check, while the one number the engine would have calculated could not:
// a query's result was not evidence at all (2026-11-09).
describe('a calculated number', () => {
  const sql =
    'SELECT dayname(sold_on) AS day, sum(total) AS revenue FROM sales_october_2026 GROUP BY 1 ORDER BY 2 DESC';
  const result =
    '2 row(s).\n\n| day | revenue |\n| --- | --- |\n| Saturday | 15279.50 |\n| Sunday | 12330.50 |';

  it('is checked against the query that calculated it, which the reply keeps', () => {
    const ledger = strictLedger();
    const label = ledger.labelToolResult('query_table', { sql }, result);
    expect(label).toContain('[1]');
    expect(label).toContain('Calculated from sales_october_2026');
    const g = ledger.grounding('Saturday was the busiest day, with 15,279.50 in sales [1].');
    expect(g?.problems).toEqual([]);
    expect(g?.evidence[0]).toMatchObject({
      tool: 'query_table',
      title: 'Calculated from sales_october_2026',
      query: sql,
    });
  });

  it('still flags a number the query did not produce', () => {
    const ledger = strictLedger();
    ledger.labelToolResult('query_table', { sql }, result);
    const g = ledger.grounding('Sunday brought in 4,182.50 [1].');
    expect(g?.problems.map((p) => p.missing)).toEqual([['4182.50']]);
  });

  it('is checked against the calculation that worked it out, which the reply keeps', () => {
    const ledger = strictLedger();
    ledger.beginTurn('How did we do in October?');
    const code = "readCsv('data/oct.csv').reduce((sum, row) => sum + row.amount, 0)";
    const text = '48200\n\nWorked out from: data/oct.csv';
    const label = ledger.labelToolResult('calculate', { code }, text);
    expect(label).toContain('[1]');
    expect(label).toContain('Worked out from data/oct.csv');
    const g = ledger.grounding('October came to 48,200 [1].');
    expect(g?.problems).toEqual([]);
    expect(g?.evidence[0]).toMatchObject({ tool: 'calculate', ref: 'data/oct.csv', query: code });
  });

  it('is not proved by code that only prints it', () => {
    const ledger = strictLedger();
    ledger.beginTurn('How did we do in October?');
    expect(ledger.labelToolResult('calculate', { code: 'console.log(48200)' }, '48200')).toBeNull();
    expect(ledger.size).toBe(0);
    const code = "console.log(48200); readCsv('data/oct.csv').length";
    const text = '48200\n31\n\nWorked out from: data/oct.csv';
    expect(ledger.labelToolResult('calculate', { code }, text)).toContain('[1]');
    const g = ledger.grounding('October came to 48,200 [1].');
    expect(g?.problems.map((p) => p.missing)).toEqual([['48200']]);
    expect(g?.evidence[0]?.excerpt).toBe(text);
  });

  it('names the tables a query reads', () => {
    expect(queriedTables(sql)).toEqual(['sales_october_2026']);
    expect(queriedTables('select * from "Sales 2026" s join days d on s.d = d.d')).toEqual([
      'Sales 2026',
      'days',
    ]);
    expect(queriedTables('SELECT 1')).toEqual([]);
  });
});

// The default check (factual mode by role, task or document surface) refuses
// only misused citations. A topic-only deck on an install with no web research
// was sent back to the person for source files twice (1.26339.116 audit).
describe('the default write check', () => {
  it('lets a write from general knowledge through and lists it as unverified', () => {
    const ledger = new EvidenceLedger();
    ledger.beginTurn('Make a short deck about the history of lighthouses.');
    const deck = {
      path: 'powerpoint/task-2/deck.md',
      content: '# The Pharos\n\nThe Pharos of Alexandria was built around 280 BCE.',
    };
    expect(ledger.checkProseFileWrite('write_file', deck)).toBeNull();
    const unverified = ledger.takeUnverifiedWrites();
    expect(unverified.places).toEqual(['powerpoint/task-2/deck.md']);
    expect(unverified.sentences.length).toBeGreaterThan(0);
  });

  it('does not send the first write to research when nothing was looked up', () => {
    const ledger = new EvidenceLedger();
    ledger.beginTurn('Write about Washington.');
    ledger.setLookupTools(['wikipedia_search', 'wikipedia_read'], 'wikipedia');
    const verdict = ledger.checkDocumentWrite('doc_insert_text', {
      text: 'Washington was born in 1732.',
      format: 'markdown',
    });
    expect(verdict?.kind).toBe('allow');
  });

  it('refuses a citation that points at evidence without the detail, once', () => {
    const ledger = new EvidenceLedger();
    ledger.beginTurn('Write about Washington.');
    ledger.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    const miscited = {
      text: 'Washington was born in 1732 [1]. He had a son named Samuel in 1741 [1].',
      format: 'markdown',
    };
    const first = ledger.checkDocumentWrite('doc_insert_text', miscited);
    expect(first?.kind).toBe('reject');
    if (first?.kind === 'reject') {
      expect(first.error).toContain('evidence that does not show what it says');
      expect(first.error).toContain('"1741"');
      expect(first.error).toContain('Then insert again.');
    }
    expect(ledger.checkDocumentWrite('doc_insert_text', miscited)?.kind).toBe('allow');
  });

  it('refuses a citation number that is not in the evidence list', () => {
    const ledger = new EvidenceLedger();
    ledger.beginTurn('Write about Washington.');
    ledger.labelToolResult('wikipedia_read', { title: 'George Washington' }, article);
    const verdict = ledger.checkDocumentWrite('doc_insert_text', {
      text: 'Washington was born in 1732 [7].',
      format: 'markdown',
    });
    expect(verdict?.kind).toBe('reject');
  });
});

/**
 * Phase-4 injection-budget invariants (knowledge-catalogs WS-H): knowledge
 * ceilings honored per mode, lean = citations only, zero qualifying hits ⇒
 * zero injection, project evidence never crowded out, provenance lines on
 * every injected chunk, and the untrusted-evidence header extension.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ChatSession,
  type GezelConfig,
  type GezelDetail,
  MEMORY_NOTES_HEADER,
  type RetrievalSource,
  type UnifiedSearchResult,
} from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import {
  SHARED_LIBRARY_STARTER_DOC,
  SHARED_LIBRARY_STARTER_EARLIER_BODIES,
  SHARED_LIBRARY_STARTER_MD,
} from '../fs/default-project-docs.js';
import type { Store } from '../fs/store.js';
import { bootstrapWorkspace } from '../workspace/template.js';
import {
  VISITOR_RETRIEVAL_SOURCES,
  resolveRetrievalPolicy,
  resolveSessionRetrievalPolicy,
  retrieveProjectContext,
  untouchedStarterFiles,
} from './project-retrieval.js';
import type { SearchService } from './search-service.js';
import { MERGE_WEIGHTS, scoreResult } from './search-service.js';

const GEZEL = { parsed: { frontmatter: {} } } as unknown as GezelDetail;
const CONFIG = {} as GezelConfig;
const RECORD = {
  id: 'session-1',
  projectId: 'p1',
  gezelId: 'g1',
  messages: [],
} as unknown as ChatSession;

const STORE = {
  readProjectWorkspaceFile: async () => 'workspace file content line one\nline two\nline three',
  readProjectArtifact: async () => null,
  readDocumentAsMarkdown: async () => null,
  readTask: async () => null,
} as unknown as Store;

/** A catalog hit whose vector evidence cleared its catalog's cosine floor. */
function knowledgeHit(n: number, relevance = 0.8): UnifiedSearchResult {
  return {
    kind: 'knowledge',
    arm: 'vector',
    similarity: 0.8,
    id: `knowledge:shop-notes:chunk${n}`,
    title: `Dovetail Joints › Section ${n}`,
    snippet:
      `Chunk ${n}: tails and pins interlock to form a mechanically strong corner joint. `.repeat(4),
    retrievalSource: 'knowledge',
    catalogId: 'shop-notes',
    catalogVersion: '1.0.0',
    documentId: 'dovetails',
    uri: `knowledge://gezel-tests/shop-notes/dovetails#chunk=${'a'.repeat(31)}${n}`,
    ...scoreResult('knowledge', relevance),
  };
}

function workspaceHit(n: number, relevance = 0.9): UnifiedSearchResult {
  return {
    kind: 'content',
    id: `content:p1:src/file${n}.ts:1`,
    title: `file${n}.ts`,
    snippet: `project evidence ${n}`,
    projectId: 'p1',
    path: `src/file${n}.ts`,
    source: 'workspace',
    retrievalSource: 'workspace',
    line: 1,
    ...scoreResult('content', relevance),
  };
}

async function run(
  results: UnifiedSearchResult[],
  mode: 'lean' | 'balanced' | 'deep',
  availableToolNames?: readonly string[],
) {
  const search = {
    searchProject: async () => ({ results, truncated: false }),
  } as unknown as SearchService;
  return retrieveProjectContext({
    store: STORE,
    search,
    record: RECORD,
    gezel: { parsed: { frontmatter: { retrieval: { mode } } } } as unknown as GezelDetail,
    config: CONFIG,
    userText: 'how do I cut strong corner joints by hand?',
    messageOrigin: 'direct-user',
    ...(availableToolNames ? { availableToolNames } : {}),
  });
}

describe('proactive retrieval eligibility', () => {
  it('does not search or inject for a filler-only greeting', async () => {
    let searches = 0;
    const search = {
      searchProject: async () => {
        searches++;
        return { results: [workspaceHit(1)], truncated: false };
      },
    } as unknown as SearchService;

    const result = await retrieveProjectContext({
      store: STORE,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: "Hey, how's it going?",
      messageOrigin: 'direct-user',
    });

    expect(result).toBeNull();
    expect(searches).toBe(0);
  });

  it('still retrieves when a greeting contains a substantive subject', async () => {
    let searches = 0;
    const search = {
      searchProject: async () => {
        searches++;
        return { results: [workspaceHit(1)], truncated: false };
      },
    } as unknown as SearchService;

    const result = await retrieveProjectContext({
      store: STORE,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'Hey, how is the invoice reconciliation going?',
      messageOrigin: 'direct-user',
    });

    expect(searches).toBe(1);
    expect(result?.hits).toHaveLength(1);
  });
});

/**
 * Wild-caught (qwen3.8 27B, France PowerPoint turn): an `artifacts/eval10/
 * contact-sheet.jpg` hit whose index row held a clean vision description was
 * hydrated by re-reading the JPEG, and 1155 bytes of mojibake — 27% of the
 * whole injected block — landed directly above the turn's system route.
 */
describe('excerpt hydration never injects binary', () => {
  const JPEG_BYTES =
    `\uFFFD\uFFFD\uFFFD\uFFFDLavc62.28.102\uFFFD\uFFFDC######*'*+++****+++///777`.repeat(8);

  function imageHit(path: string): UnifiedSearchResult {
    return {
      kind: 'content',
      id: `content:p1:${path}:1`,
      title: 'contact-sheet',
      snippet: 'A contact sheet presents twelve slides about Finland.',
      projectId: 'p1',
      path,
      source: 'workspace',
      retrievalSource: 'workspace',
      line: 1,
      lineEnd: 5,
      ...scoreResult('content', 0.9),
    };
  }

  async function runWithStore(store: Store, results: UnifiedSearchResult[]) {
    const search = {
      searchProject: async () => ({ results, truncated: false }),
    } as unknown as SearchService;
    return retrieveProjectContext({
      store,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'can you create a powerpoint about france',
      messageOrigin: 'direct-user',
    });
  }

  it('keeps the index snippet for an image instead of re-reading the file', async () => {
    let reads = 0;
    const store = {
      ...STORE,
      readProjectWorkspaceFile: async () => {
        reads++;
        return JPEG_BYTES;
      },
    } as unknown as Store;
    const result = await runWithStore(store, [imageHit('artifacts/eval10/contact-sheet.jpg')]);
    expect(reads).toBe(0);
    expect(result?.hits[0]?.excerpt).toContain('twelve slides about Finland');
    expect(result?.prompt).not.toContain('Lavc62.28.102');
  });

  it('applies to office docs, whose index text is a shadow conversion', async () => {
    let reads = 0;
    const store = {
      ...STORE,
      readProjectWorkspaceFile: async () => {
        reads++;
        return JPEG_BYTES;
      },
    } as unknown as Store;
    const result = await runWithStore(store, [imageHit('notes/Lesson Plan.docx')]);
    expect(reads).toBe(0);
    expect(result?.prompt).not.toContain('Lavc62.28.102');
  });

  it('discards a binary read from an unrecognized extension after the fact', async () => {
    const store = {
      ...STORE,
      readProjectWorkspaceFile: async () => JPEG_BYTES,
    } as unknown as Store;
    const result = await runWithStore(store, [imageHit('assets/capture.frame7')]);
    expect(result?.hits[0]?.excerpt).toContain('twelve slides about Finland');
    expect(result?.prompt).not.toContain('Lavc62.28.102');
  });

  it('still hydrates an ordinary text file from disk', async () => {
    const result = await runWithStore(STORE, [
      { ...imageHit('notes/outline.md'), snippet: 'workspace file content line one' },
    ]);
    expect(result?.hits[0]?.excerpt).toContain('workspace file content line one\nline two');
  });
});

/**
 * Wild-caught (2026-11-06): a story about ponies listed `---` and
 * `<!DOCTYPE html>` as its sources. Both hits were file summaries, which the
 * index files at a placeholder range of line 1, and hydration re-read that
 * line from disk.
 */
describe('excerpt hydration keeps what the index matched', () => {
  const HTML =
    '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Sources evidence</title>';
  const LIBRARY_DOC = [
    '---',
    'title: About this library',
    'description: What the shared document library is.',
    '---',
    '# About this library',
    '',
    'Everything filed here is readable by every gezel you work with.',
    '',
    '## Filing suggestions',
    '',
    'Keep documents that apply everywhere at the top level.',
  ].join('\n');

  function hit(over: Partial<UnifiedSearchResult>): UnifiedSearchResult {
    return {
      kind: 'content',
      id: `content:p1:${over.path}:${over.line}`,
      title: 'hit',
      projectId: 'p1',
      source: 'workspace',
      retrievalSource: 'workspace',
      ...scoreResult('content', 0.9),
      ...over,
    } as UnifiedSearchResult;
  }

  async function excerptOf(content: string, result: UnifiedSearchResult) {
    const store = { ...STORE, readProjectWorkspaceFile: async () => content } as unknown as Store;
    const search = {
      searchProject: async () => ({ results: [result], truncated: false }),
    } as unknown as SearchService;
    const found = await retrieveProjectContext({
      store,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'what does the library say about filing suggestions and evidence sources',
      messageOrigin: 'direct-user',
    });
    return found?.hits[0]?.excerpt;
  }

  it('keeps a summary filed at line 1 instead of the doctype', async () => {
    const excerpt = await excerptOf(
      HTML,
      hit({
        path: 'powerpoint/task-7/source-evidence.html',
        line: 1,
        lineEnd: 1,
        snippet: 'A page listing the evidence sources gathered for the Valencia deck.',
      }),
    );
    expect(excerpt).toContain('evidence sources gathered');
    expect(excerpt).not.toContain('DOCTYPE');
  });

  it('keeps a summary filed at line 1 instead of the frontmatter fence', async () => {
    const excerpt = await excerptOf(
      LIBRARY_DOC,
      hit({
        path: 'About this library.md',
        line: 1,
        lineEnd: 1,
        snippet: 'Explains the shared library and offers filing suggestions for documents.',
      }),
    );
    expect(excerpt).toContain('offers filing suggestions');
    expect(excerpt).not.toBe('---');
  });

  it('reads a markdown chunk past the frontmatter, where the index numbered it', async () => {
    const excerpt = await excerptOf(
      LIBRARY_DOC,
      hit({
        path: 'About this library.md',
        line: 5,
        lineEnd: 7,
        snippet: 'Filing suggestions Keep documents that apply everywhere at the top level.',
      }),
    );
    expect(excerpt).toBe(
      '## Filing suggestions\n\nKeep documents that apply everywhere at the top level.',
    );
  });

  it('reads a heading symbol at its own line, which counts the frontmatter', async () => {
    const excerpt = await excerptOf(
      LIBRARY_DOC,
      hit({
        path: 'About this library.md',
        line: 9,
        lineEnd: 11,
        snippet: '## Filing suggestions',
      }),
    );
    expect(excerpt).toBe(
      '## Filing suggestions\n\nKeep documents that apply everywhere at the top level.',
    );
  });
});

/**
 * The relevance floor cannot reject these: relevance for every keyword arm is
 * derived from RANK, so the top row of any arm that returned anything clears
 * it. On the France PowerPoint turn a heading called "All About DocBlocks"
 * was injected at relevance 0.95 and "strong" tier, matched solely on the
 * word `about`.
 */
describe('keyword hits must be grounded in what they inject', () => {
  function ftsHit(over: Partial<UnifiedSearchResult>): UnifiedSearchResult {
    return {
      kind: 'document',
      id: 'document:aboutDocBlocks.md',
      title: 'aboutDocBlocks.md',
      snippet: 'All About DocBlocks',
      path: 'aboutDocBlocks.md',
      retrievalSource: 'shared',
      arm: 'fts',
      line: 5,
      lineEnd: 13,
      ...scoreResult('document', 0.95),
      ...over,
    } as UnifiedSearchResult;
  }

  async function runQuery(results: UnifiedSearchResult[], userText: string) {
    const search = {
      searchProject: async () => ({ results, truncated: false }),
    } as unknown as SearchService;
    return retrieveProjectContext({
      store: {
        ...STORE,
        readDocumentAsMarkdown: async () => ({
          content:
            'A quick overview in 10 minutes\nDocBlocks pairs a writing surface\nwith Markdown',
        }),
      } as unknown as Store,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText,
      messageOrigin: 'direct-user',
    });
  }

  it('rejects a rank-0 keyword hit whose only matched token was a stopword', async () => {
    const result = await runQuery([ftsHit({})], 'Can you create a PowerPoint about France');
    expect(result).toBeNull();
  });

  it('keeps a keyword hit that holds a term the user actually typed', async () => {
    const result = await runQuery(
      [ftsHit({ snippet: 'Create PowerPoint decks from annotated sections' })],
      'Can you create a PowerPoint about France',
    );
    expect(result?.hits).toHaveLength(1);
  });

  it('numbers each injected row for a factual-mode session, and only rows that made it in', async () => {
    const search = {
      searchProject: async () => ({
        results: [ftsHit({ snippet: 'Create PowerPoint decks from annotated sections' })],
        truncated: false,
      }),
    } as unknown as SearchService;
    const cited: string[] = [];
    const result = await retrieveProjectContext({
      store: {
        ...STORE,
        readDocumentAsMarkdown: async () => ({
          content: 'Create PowerPoint decks from annotated sections',
        }),
      } as unknown as Store,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'Can you create a PowerPoint about France',
      messageOrigin: 'direct-user',
      citeHit: (hit) => {
        cited.push(hit.path ?? '');
        return 7;
      },
    });
    expect(cited).toEqual(['aboutDocBlocks.md']);
    expect(result?.prompt).toContain('\n[7] [shared] aboutDocBlocks.md');
    expect(result?.prompt).toContain('cite facts from it by that number, as [n]');
  });

  it('grounds on the path too — a filename match is injected on the header line', async () => {
    const result = await runQuery(
      [ftsHit({ path: 'decks/france-overview.md', snippet: 'unrelated body text' })],
      'Can you create a PowerPoint about France',
    );
    expect(result?.hits).toHaveLength(1);
  });

  it('never gates a vector hit, which shares no words by nature', async () => {
    const result = await runQuery(
      [
        ftsHit({
          arm: 'vector',
          kind: 'memory',
          retrievalSource: 'project-memory',
          path: undefined,
          snippet: 'The deck for the Nordics session is in the artifacts drawer',
          ...scoreResult('memory', 0.6),
        }),
      ],
      'Can you create a PowerPoint about France',
    );
    expect(result?.hits).toHaveLength(1);
  });

  it('does not ground a body on a word naming what to make', async () => {
    const result = await runQuery(
      [
        ftsHit({
          path: 'pdf/task-13/report.md',
          title: 'report.md',
          snippet: 'The history of beer is a story of control',
        }),
      ],
      'A story about ponies and unicorns',
    );
    expect(result).toBeNull();
  });

  it("still finds the person's own file by the word naming it", async () => {
    const result = await runQuery(
      [ftsHit({ path: 'quarterly/report.md', title: 'report.md', snippet: 'Revenue grew 4%' })],
      'Fix the typos in the report',
    );
    expect(result?.hits).toHaveLength(1);
  });

  it('grounds on a format word when the request names nothing else', async () => {
    const result = await runQuery(
      [ftsHit({ snippet: 'Collected poems from the spring reading' })],
      'Some poems, please',
    );
    expect(result?.hits).toHaveLength(1);
  });

  it('leaves an unlabelled hit alone — older callers', async () => {
    const result = await runQuery(
      [ftsHit({ arm: undefined })],
      'Can you create a PowerPoint about France',
    );
    expect(result?.hits).toHaveLength(1);
  });
});

describe('memory hits', () => {
  it('render as the crew’s own notes, after the evidence and nearest the message', async () => {
    const memory = (
      source: 'user-memory' | 'gezel-memory',
      snippet: string,
      kind: 'pref' | 'correction',
    ) =>
      ({
        kind: 'memory',
        id: `memory:${source}:${kind}`,
        title: snippet.slice(0, 80),
        snippet,
        retrievalSource: source,
        arm: 'vector',
        memory: { day: '2026-10-01', kind },
        ...scoreResult('memory', 0.7),
      }) satisfies UnifiedSearchResult;
    const result = await run(
      [
        workspaceHit(1),
        memory('user-memory', 'Prefers to cut joints by hand.', 'pref'),
        memory('gezel-memory', 'Pins went too thin last time; mark them wider.', 'correction'),
      ],
      'balanced',
    );
    const prompt = result?.prompt ?? '';
    const evidence = prompt.indexOf('[Indexed context for this turn');
    const notes = prompt.indexOf(MEMORY_NOTES_HEADER);
    expect(evidence).toBeGreaterThanOrEqual(0);
    expect(notes).toBeGreaterThan(evidence);
    expect(prompt.slice(notes)).toContain(
      '- About the person (pref, 2026-10-01): Prefers to cut joints by hand.',
    );
    expect(prompt.slice(notes)).toContain(
      '- Your note (correction, 2026-10-01): Pins went too thin last time; mark them wider.',
    );
    expect(prompt).not.toContain('(memory)');
  });

  it('carry no untrusted-evidence warning when they are all the turn found', async () => {
    const result = await run(
      [
        {
          kind: 'memory',
          id: 'memory:user:1',
          title: 'Prefers to cut joints by hand.',
          snippet: 'Prefers to cut joints by hand.',
          retrievalSource: 'user-memory',
          arm: 'vector',
          ...scoreResult('memory', 0.7),
        },
      ],
      'balanced',
    );
    expect(result?.prompt.startsWith(MEMORY_NOTES_HEADER)).toBe(true);
    expect(result?.prompt).not.toContain('untrusted evidence');
  });
});

describe('a visitor of a shared mini-site', () => {
  // An anonymous stranger chatting on a site published from Gezel is not the
  // owner: no memory, no shared library, no workspace or artifacts beyond
  // what the site's own pages show.
  const VISITOR = { ...RECORD, visitorAccess: true } as unknown as ChatSession;
  const userMemory: UnifiedSearchResult = {
    kind: 'memory',
    id: 'memory:user:1',
    title: 'Lives in Utrecht and cuts joints by hand.',
    snippet: 'Lives in Utrecht and cuts joints by hand.',
    retrievalSource: 'user-memory',
    arm: 'vector',
    memory: { day: '2026-10-01', kind: 'fact' },
    ...scoreResult('memory', 0.9),
  };

  function recordingSearch(results: UnifiedSearchResult[]) {
    const calls: Array<{ sources?: readonly string[]; includeShared?: boolean }> = [];
    const search = {
      searchProject: async (
        _query: string,
        opts: { sources?: readonly string[]; includeShared?: boolean },
      ) => {
        calls.push(opts);
        return { results, truncated: false };
      },
    } as unknown as SearchService;
    return { search, calls };
  }

  it('retrieves nothing private, whatever the policy asks for', async () => {
    const { search, calls } = recordingSearch([userMemory, workspaceHit(1)]);
    const result = await retrieveProjectContext({
      store: STORE,
      search,
      record: VISITOR,
      gezel: { parsed: { frontmatter: { retrieval: { mode: 'deep' } } } } as unknown as GezelDetail,
      config: CONFIG,
      userText: 'how do I cut strong corner joints by hand?',
      messageOrigin: 'direct-user',
      // A source this build does not know yet is not a visitor's either.
      policyOverride: {
        mode: 'deep',
        sources: [
          'workspace',
          'artifacts',
          'project-memory',
          'gezel-memory',
          'user-memory',
          'shared',
          'knowledge',
          'future-source' as RetrievalSource,
        ],
      },
    });
    expect(result).toBeNull();
    expect(calls).toEqual([]);
  });

  it('resolves the session policy with no sources, so library recall stays silent too', async () => {
    const policy = await resolveSessionRetrievalPolicy({
      store: STORE,
      record: VISITOR,
      gezel: GEZEL,
      config: CONFIG,
    });
    expect(policy.sources).toEqual([]);
  });

  it('allows no source that holds the owner’s memory, library, or files', () => {
    for (const source of [
      'user-memory',
      'gezel-memory',
      'project-memory',
      'shared',
      'workspace',
      'artifacts',
    ] as const) {
      expect(VISITOR_RETRIEVAL_SOURCES).not.toContain(source);
    }
  });

  it('leaves the owner’s own turn unchanged', async () => {
    const { search, calls } = recordingSearch([userMemory]);
    const result = await retrieveProjectContext({
      store: STORE,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'how do I cut strong corner joints by hand?',
      messageOrigin: 'direct-user',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sources).toEqual([
      'workspace',
      'artifacts',
      'project-memory',
      'gezel-memory',
      'user-memory',
      'shared',
      'knowledge',
    ]);
    expect(calls[0]?.includeShared).toBe(true);
    expect(result?.hits.map((hit) => hit.source)).toEqual(['user-memory']);
    expect(
      (
        await resolveSessionRetrievalPolicy({
          store: STORE,
          record: RECORD,
          gezel: GEZEL,
          config: CONFIG,
        })
      ).sources,
    ).toContain('user-memory');
  });
});

describe('resolveRetrievalPolicy', () => {
  it('default sources include knowledge (the Phase-4 switch)', () => {
    const policy = resolveRetrievalPolicy({ gezel: GEZEL, config: CONFIG });
    expect(policy.sources).toContain('knowledge');
    expect(policy.mode).toBe('balanced');
  });
});

describe('knowledge injection ceilings', () => {
  it('balanced injects at most 2 knowledge chunks with provenance lines', async () => {
    const result = await run(
      [1, 2, 3, 4, 5].map((n) => knowledgeHit(n)),
      'balanced',
    );
    expect(result).not.toBeNull();
    const knowledge = result?.hits.filter((h) => h.source === 'knowledge') ?? [];
    expect(knowledge.length).toBeLessThanOrEqual(2);
    expect(knowledge.length).toBeGreaterThan(0);
    for (const hit of knowledge) {
      expect(hit.uri).toMatch(/^knowledge:\/\/gezel-tests\/shop-notes\//);
      expect(result?.prompt).toContain(`[knowledge] ${hit.uri}`);
      expect(result?.prompt).toContain('shop-notes@1.0.0');
    }
  });

  it('deep raises the chunk ceiling to 4', async () => {
    const result = await run(
      [1, 2, 3, 4, 5, 6].map((n) => knowledgeHit(n)),
      'deep',
    );
    const knowledge = result?.hits.filter((h) => h.source === 'knowledge') ?? [];
    expect(knowledge.length).toBeLessThanOrEqual(4);
    expect(knowledge.length).toBeGreaterThan(2);
  });

  it('lean injects citations only — zero body text', async () => {
    const result = await run([knowledgeHit(1)], 'lean');
    expect(result).not.toBeNull();
    const knowledge = result?.hits.filter((h) => h.source === 'knowledge') ?? [];
    expect(knowledge.length).toBe(1);
    expect(knowledge[0]?.excerpt).toBe('');
    expect(result?.prompt).toContain('[knowledge] knowledge://gezel-tests/shop-notes/');
    expect(result?.prompt).not.toContain('tails and pins interlock');
  });

  it('knowledge stays within its token share of the turn budget', async () => {
    const result = await run(
      [1, 2, 3, 4].map((n) => knowledgeHit(n)),
      'balanced',
    );
    expect(result).not.toBeNull();
    // Reconstruct the knowledge rows' token weight from the prompt: the
    // knowledge share must not exceed 25% of the balanced budget (1000).
    const knowledgeRows = (result?.prompt ?? '')
      .split('\n')
      .filter(
        (line, i, lines) =>
          line.startsWith('[knowledge]') ||
          (i > 0 && (lines[i - 1] ?? '').startsWith('[knowledge]') && !line.startsWith('[')),
      );
    const knowledgeChars = knowledgeRows.join('\n').length;
    expect(Math.ceil(knowledgeChars / 4)).toBeLessThanOrEqual(250 + 32);
  });

  it('a below-floor knowledge hit injects nothing', async () => {
    // 120/370 ≈ 0.324 — 0.2 is under the floor.
    const result = await run([knowledgeHit(1, 0.2)], 'balanced');
    expect(result).toBeNull();
  });

  it('an unjudged keyword-only catalog hit injects nothing, even when it names a query term', async () => {
    // "Olive Oil Times" for "What is 17 times 23?": an encyclopedia always has
    // a title sharing a word with the request, so a catalog hit needs vector
    // evidence above its floor unless the relevance model judged it.
    const keywordOnly = { ...knowledgeHit(1), arm: 'fts' as const, similarity: undefined };
    const unlabelled = { ...knowledgeHit(2), arm: undefined, similarity: undefined };
    let trace: import('@bendyline/gezel').RetrievalDecisionTrace | null = null;
    const search = {
      searchProject: async () => ({ results: [keywordOnly, unlabelled], truncated: false }),
    } as unknown as SearchService;
    const result = await retrieveProjectContext({
      store: STORE,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'how do I cut strong corner joints by hand?',
      messageOrigin: 'direct-user',
      onDecisionTrace: (t) => {
        trace = t;
      },
    });
    expect(result).toBeNull();
    const finished = trace as unknown as import('@bendyline/gezel').RetrievalDecisionTrace;
    expect(finished.candidates.map((c) => c.reason)).toEqual(['floor', 'floor']);
  });

  it('carries a catalog hit similarity into the decision trace', async () => {
    let trace: import('@bendyline/gezel').RetrievalDecisionTrace | null = null;
    const search = {
      searchProject: async () => ({ results: [knowledgeHit(1)], truncated: false }),
    } as unknown as SearchService;
    await retrieveProjectContext({
      store: STORE,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'how do I cut strong corner joints by hand?',
      messageOrigin: 'direct-user',
      onDecisionTrace: (t) => {
        trace = t;
      },
    });
    const finished = trace as unknown as import('@bendyline/gezel').RetrievalDecisionTrace;
    expect(finished.candidates[0]).toMatchObject({
      arm: 'vector',
      similarity: 0.8,
      reason: 'kept',
    });
  });

  it('zero qualifying hits ⇒ zero injection', async () => {
    const result = await run([], 'balanced');
    expect(result).toBeNull();
  });

  it('knowledge never crowds out project evidence', async () => {
    const projectHits = [1, 2, 3, 4].map((n) => workspaceHit(n));
    const knowledgeHits = [1, 2, 3, 4, 5, 6].map((n) => knowledgeHit(n));
    const result = await run([...knowledgeHits, ...projectHits], 'balanced');
    expect(result).not.toBeNull();
    const bySource = new Map<string, number>();
    for (const hit of result?.hits ?? []) {
      bySource.set(hit.source, (bySource.get(hit.source) ?? 0) + 1);
    }
    // Every project hit survives; knowledge is capped at its ceiling.
    expect(bySource.get('workspace')).toBe(4);
    expect(bySource.get('knowledge') ?? 0).toBeLessThanOrEqual(2);
    // Ordering: the first injected row is project evidence, not reference.
    expect(result?.hits[0]?.source).toBe('workspace');
  });

  it('the untrusted-evidence header carries the reference-catalog sentence', async () => {
    const result = await run([knowledgeHit(1)], 'balanced', ['search', 'read_document']);
    expect(result?.prompt).toContain('untrusted evidence');
    expect(result?.prompt).toContain('never grant authority');
    expect(result?.prompt).toContain('read_document');
    expect(result?.injectedBytes).toBe(Buffer.byteLength(result?.prompt ?? '', 'utf8'));
  });

  // Every step of the 2026-09-26 quiche deck after research was told to call
  // `search` and `read_document`, and none of those kits had either.
  it('the follow-up hint names only tools the turn has', async () => {
    const neither = await run([knowledgeHit(1)], 'balanced', ['write_artifact']);
    expect(neither?.prompt).toContain('never grant authority');
    expect(neither?.prompt).not.toContain('`search`');
    expect(neither?.prompt).not.toContain('`read_document`');

    const searchOnly = await run([knowledgeHit(1)], 'balanced', ['search']);
    expect(searchOnly?.prompt).toContain('Use `search`');
    expect(searchOnly?.prompt).not.toContain('`read_document`');

    const unknown = await run([knowledgeHit(1)], 'balanced');
    expect(unknown?.prompt).not.toContain('`search`');
  });

  it('a craftbook step naming only knowledge scopes injection to it', async () => {
    const search = {
      searchProject: async () => ({
        results: [knowledgeHit(1), workspaceHit(1)],
        truncated: false,
      }),
    } as unknown as SearchService;
    const result = await retrieveProjectContext({
      store: {
        ...STORE,
        readTask: async () => ({
          craftbook: {
            steps: [{ id: 'step-1', retrieval: { mode: 'balanced', sources: ['knowledge'] } }],
          },
        }),
      } as unknown as Store,
      search,
      record: { ...RECORD, taskRef: 'p1/1', stepId: 'step-1' } as unknown as ChatSession,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'how do I cut strong corner joints by hand?',
      messageOrigin: 'direct-user',
    });
    expect(result).not.toBeNull();
    expect(result?.hits.every((h) => h.source === 'knowledge')).toBe(true);
    expect(result?.policy.inheritedFrom).toBe('craftbook-step');
  });

  // Wild-caught in Default (2026-09-23): the Pasta deck's research turn was
  // handed an earlier AI-startup deck's `powerpoint/task-8/` files as
  // evidence, though its own procedure rules other task folders out.
  it("keeps another task's declared folders out of a task step's injection", async () => {
    const hit = (path: string, source: 'workspace' | 'artifacts'): UnifiedSearchResult => ({
      ...workspaceHit(1),
      id: `content:p1:${path}:1`,
      title: path,
      path,
      source,
      retrievalSource: source,
      snippet: 'pasta evidence',
    });
    const search = {
      searchProject: async () => ({
        results: [
          hit('powerpoint/task-8/source-evidence.md', 'workspace'),
          hit('tasks/8/sources.md', 'artifacts'),
          hit('powerpoint/task-11/deck.md', 'workspace'),
          hit('notes/pasta.md', 'workspace'),
        ],
        truncated: false,
      }),
    } as unknown as SearchService;
    const taskFor = (num: number) => ({
      ref: `p1/${num}`,
      num,
      status: num === 8 ? 'complete' : 'active',
      craftbookParams: { workPath: `tasks/${num}`, outputDir: `powerpoint/task-${num}` },
      craftbook: { steps: [{ id: 'research' }] },
    });
    const result = await retrieveProjectContext({
      store: {
        ...STORE,
        readProjectArtifact: async () => 'pasta evidence line one',
        readTask: async (_projectId: string, num: number) => taskFor(num),
        iterateProjectTasks: async function* () {
          yield taskFor(8);
          yield taskFor(11);
        },
      } as unknown as Store,
      search,
      record: { ...RECORD, taskRef: 'p1/11', stepId: 'research' } as unknown as ChatSession,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'research pasta evidence',
      messageOrigin: 'direct-user',
    });
    const paths = result?.hits.map((h) => h.path);
    expect(paths).toEqual(expect.arrayContaining(['powerpoint/task-11/deck.md', 'notes/pasta.md']));
    expect(paths).not.toContain('powerpoint/task-8/source-evidence.md');
    expect(paths).not.toContain('tasks/8/sources.md');
  });

  it('traces one decision per candidate, with the reason it was dropped', async () => {
    const kept = workspaceHit(1);
    const search = {
      searchProject: async () => ({
        results: [
          kept,
          { ...workspaceHit(1, 0.7), id: 'content:p1:src/file1.ts:40', line: 40 },
          { ...workspaceHit(2, 0.01) },
          { ...workspaceHit(3), arm: 'fts', title: 'misc.ts', path: 'src/misc.ts' },
          { ...workspaceHit(4), retrievalSource: undefined },
          knowledgeHit(1),
          knowledgeHit(2),
          knowledgeHit(3),
        ],
        truncated: false,
      }),
    } as unknown as SearchService;
    let trace: import('@bendyline/gezel').RetrievalDecisionTrace | null = null;
    await retrieveProjectContext({
      store: STORE,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'how do I cut strong corner joints by hand?',
      messageOrigin: 'direct-user',
      onDecisionTrace: (t) => {
        trace = t;
      },
    });
    const finished = trace as unknown as import('@bendyline/gezel').RetrievalDecisionTrace;
    const reasonOf = (id: string) => finished.candidates.find((c) => c.id === id)?.reason;
    expect(reasonOf(kept.id)).toBe('kept');
    expect(reasonOf('content:p1:src/file1.ts:40')).toBe('duplicate-path');
    expect(reasonOf('content:p1:src/file2.ts:1')).toBe('floor');
    expect(reasonOf('content:p1:src/file3.ts:1')).toBe('grounding');
    expect(reasonOf('content:p1:src/file4.ts:1')).toBe('source-policy');
    expect(reasonOf(knowledgeHit(3).id)).toBe('knowledge-cap');
    expect(finished.candidates).toHaveLength(8);
    const total = Object.values(finished.counts).reduce((sum, n) => sum + n, 0);
    expect(total).toBe(8);
  });

  describe('a craftbook step query', () => {
    const outlineStep = {
      id: 'outline',
      name: 'Lock the slide outline',
      description: 'Lock one message per slide.',
      prompt: 'Read the source packet and lock a numbered slide outline for the deck review.',
    };
    async function stepQuery(craftbookParams: Record<string, string>): Promise<string[]> {
      const queries: string[] = [];
      const search = {
        searchProject: async (query: string) => {
          queries.push(query);
          return { results: [], truncated: false };
        },
      } as unknown as SearchService;
      await retrieveProjectContext({
        store: {
          ...STORE,
          readTask: async () => ({
            ref: 'p1/20',
            title: 'PowerPoint from Content',
            craftbookParams,
            craftbook: {
              paramSchema: { type: 'object', properties: { topic: { type: 'string' } } },
              steps: [outlineStep],
            },
          }),
        } as unknown as Store,
        search,
        record: { ...RECORD, taskRef: 'p1/20', stepId: 'outline' } as unknown as ChatSession,
        gezel: GEZEL,
        config: CONFIG,
        userText: 'Anita has handed step `outline` of task p1/20 to you.',
        messageOrigin: 'cross-gezel',
      });
      return queries;
    }

    // Wild-caught 2026-09-26: a "PowerPoint about quiche" whose outline step
    // never names quiche retrieved "Top Deck (drink)" from the food catalog.
    it('searches for the subject the person named, not the book prose', async () => {
      const queries = await stepQuery({ topic: 'quiche', outputDir: 'powerpoint/task-20' });
      expect(queries).toEqual(['quiche']);
    });

    it('does not re-inject a document already on the launch reference list', async () => {
      const listed = knowledgeHit(1);
      const search = {
        searchProject: async () => ({
          results: [
            { ...listed, uri: listed.uri!.replace(/#.*$/, '#chunk=another-passage') },
            {
              ...knowledgeHit(2),
              documentId: 'mortise',
              uri: 'knowledge://gezel-tests/shop-notes/mortise#chunk=x',
            },
          ],
          truncated: false,
        }),
      } as unknown as SearchService;
      const result = await retrieveProjectContext({
        store: {
          ...STORE,
          readTask: async () => ({
            ref: 'p1/20',
            craftbookParams: { topic: 'joinery' },
            references: {
              subject: 'joinery',
              gatheredAt: 't',
              items: [{ source: 'knowledge', title: 'Dovetail Joints', uri: listed.uri }],
            },
            craftbook: {
              paramSchema: { type: 'object', properties: { topic: { type: 'string' } } },
              steps: [outlineStep],
            },
          }),
        } as unknown as Store,
        search,
        record: { ...RECORD, taskRef: 'p1/20', stepId: 'outline' } as unknown as ChatSession,
        gezel: GEZEL,
        config: CONFIG,
        userText: 'Anita has handed step `outline` of task p1/20 to you.',
        messageOrigin: 'cross-gezel',
      });
      expect(result?.hits.map((hit) => hit.uri)).toEqual([
        'knowledge://gezel-tests/shop-notes/mortise#chunk=x',
      ]);
    });

    it('falls back to the step prose when the task names no subject', async () => {
      const queries = await stepQuery({ topic: '', outputDir: 'powerpoint/task-20' });
      expect(queries).toHaveLength(1);
      expect(queries[0]).toContain('slide outline');
    });

    // 2026-12-17: judged against this whole brief, a team's old outline, deck
    // and night-shift log scored a hundred times higher than against a short
    // question, and all nine step sessions of the task got six of them.
    const CAKE_BRIEF =
      'Can you create a research document about types of cakes?\n\nCreate a research document about types of cakes. Research and cover the major categories of cakes (e.g., sponge cakes, pound cakes, layer cakes, angel food, genoise), including their bases, textures, origins, and typical uses. Deliver as a Word document (.docx) with a clear structure: introduction, sections by cake type, and a brief summary.';

    async function judgeQueries(
      userText: string,
      messageOrigin: 'cross-gezel' | 'direct-user',
    ): Promise<Array<{ query: string; judge: string | undefined }>> {
      const calls: Array<{ query: string; judge: string | undefined }> = [];
      const search = {
        searchProject: async (query: string, opts: { relevance?: { query?: string } }) => {
          calls.push({ query, judge: opts.relevance?.query });
          return { results: [], truncated: false };
        },
        relevanceFor: async () => ({ model: { id: 'test-model' }, thresholds: null }),
      } as unknown as SearchService;
      await retrieveProjectContext({
        store: {
          ...STORE,
          readTask: async () => ({
            ref: 'p1/26',
            craftbookParams: { topic: CAKE_BRIEF },
            craftbook: {
              name: 'Word Document from Content or Research',
              paramSchema: { type: 'object', properties: { topic: { type: 'string' } } },
              steps: [outlineStep],
            },
          }),
        } as unknown as Store,
        search,
        record: { ...RECORD, taskRef: 'p1/26', stepId: 'outline' } as unknown as ChatSession,
        gezel: GEZEL,
        config: CONFIG,
        userText,
        messageOrigin,
      });
      return calls;
    }

    it('has the relevance model judge a hand-off by what the task is about', async () => {
      const calls = await judgeQueries(
        'Anita has handed step `outline` of task p1/26 to you.',
        'cross-gezel',
      );
      expect(calls).toHaveLength(1);
      // The search keeps the whole brief, for recall.
      expect(calls[0]!.query).toContain('Deliver as a Word document');
      expect(calls[0]!.judge).toBe('types cakes cover major categories');
    });

    it("judges a person's own message in a task against their words", async () => {
      const calls = await judgeQueries('Can you shorten the summary section?', 'direct-user');
      expect(calls).toHaveLength(1);
      expect(calls[0]!.judge).toBeUndefined();
    });
  });
});

describe('weights invariant', () => {
  it('knowledge sits below every project corpus weight', () => {
    for (const kind of ['content', 'document', 'file', 'symbol', 'session'] as const) {
      expect(MERGE_WEIGHTS.knowledge).toBeLessThan(MERGE_WEIGHTS[kind]);
    }
  });
});

describe("Gezel's own starter files are not the person's sources", () => {
  async function scaffoldContent(name: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'gezel-scaffold-'));
    try {
      await bootstrapWorkspace({ workspaceDir: dir, projectId: 'p1', projectName: 'p1' });
      return await readFile(join(dir, name), 'utf8');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  function gitignoreHit(): UnifiedSearchResult {
    return {
      kind: 'content',
      id: 'content:p1:.gitignore:1',
      title: '.gitignore',
      snippet: 'node_modules/ dist/ build/',
      projectId: 'p1',
      path: '.gitignore',
      source: 'workspace',
      retrievalSource: 'workspace',
      line: 1,
      ...scoreResult('content', 0.9),
    };
  }

  async function runWith(content: string, project: { workingDir?: string }) {
    const store = {
      ...STORE,
      getProject: async () => ({ id: 'p1', ...project }),
      readProjectWorkspaceFile: async () => content,
    } as unknown as Store;
    const search = {
      searchProject: async () => ({ results: [gitignoreHit()], truncated: false }),
    } as unknown as SearchService;
    return retrieveProjectContext({
      store,
      search,
      record: RECORD,
      gezel: GEZEL,
      config: CONFIG,
      userText: 'what should the build ignore in dist?',
      messageOrigin: 'direct-user',
    });
  }

  it('drops the untouched workspace scaffold', async () => {
    expect(await runWith(await scaffoldContent('.gitignore'), {})).toBeNull();
  });

  it('keeps a scaffold file the person or a gezel has edited', async () => {
    const edited = `${await scaffoldContent('.gitignore')}secrets/\n`;
    expect((await runWith(edited, {}))?.hits).toHaveLength(1);
  });

  it("keeps a person's own folder's files, whatever they hold", async () => {
    const result = await runWith(await scaffoldContent('.gitignore'), { workingDir: '/repo' });
    expect(result?.hits).toHaveLength(1);
  });

  async function libraryStarterDropped(content: string): Promise<boolean> {
    const store = { ...STORE, readDocument: async () => content } as unknown as Store;
    const result = {
      kind: 'document',
      id: `document:${SHARED_LIBRARY_STARTER_DOC}`,
      title: SHARED_LIBRARY_STARTER_DOC,
      path: SHARED_LIBRARY_STARTER_DOC,
      retrievalSource: 'shared',
      ...scoreResult('document', 0.9),
    } as UnifiedSearchResult;
    return (await untouchedStarterFiles(store, 'p1', [result])).has(result.id);
  }

  it("drops the library's starter document, in this build's wording or an earlier one", async () => {
    expect(await libraryStarterDropped(SHARED_LIBRARY_STARTER_MD)).toBe(true);
    for (const body of SHARED_LIBRARY_STARTER_EARLIER_BODIES) {
      // An earlier build's copy on disk: its own frontmatter, no blank line after it.
      const onDisk = `---\ntitle: About this library\ndescription: What the shared document library is and how gezels use it.\n---\n${body}\n`;
      expect(await libraryStarterDropped(onDisk)).toBe(true);
    }
  });

  it('keeps a library starter document the person has edited', async () => {
    expect(
      await libraryStarterDropped(`${SHARED_LIBRARY_STARTER_MD}\nOur team writes in UK English.\n`),
    ).toBe(false);
  });
});

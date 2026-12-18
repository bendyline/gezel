import { describe, expect, it } from 'vitest';
import {
  citationParts,
  citationsToFootnotes,
  noteLink,
  stripCitationMarkers,
} from './citations.js';
import {
  type AiChatKnowledge,
  type AiKnowledgeCatalog,
  WORKSPACE_KNOWLEDGE_CATALOG_ID,
  knowledgeChatEvent,
  mergeAiKnowledge,
  parseAiChatKnowledge,
  parseAiKnowledgeAction,
  parseAiKnowledgeArticleRequest,
  parseAiKnowledgeArticles,
  parseAiKnowledgeQuery,
  parseAiKnowledgeState,
  parseAiWorkspacePassages,
  parseWorkspacePassageUri,
  withWorkspaceCatalogId,
  workspacePassageUri,
} from './knowledge.js';

const CATALOG: AiKnowledgeCatalog = {
  id: 'science',
  name: 'Science',
  description: 'Science reference',
  version: '2',
  installedVersion: '1',
  enabled: true,
  updateAvailable: true,
  downloadBytes: 1_000,
  documents: 20,
  state: 'installed',
  percent: null,
  message: null,
};

describe('knowledge wire', () => {
  it('accepts a catalog state with exactly the port’s keys, and nothing more', () => {
    const state = { catalogs: [CATALOG], improvement: { downloadBytes: 10, downloading: false } };
    expect(parseAiKnowledgeState(state)).toEqual(state);
    expect(parseAiKnowledgeState({ ...state, reranker: {} })).toBeNull();
    expect(parseAiKnowledgeState({ ...state, catalogs: [{ ...CATALOG, extra: 1 }] })).toBeNull();
    expect(parseAiKnowledgeState({ ...state, catalogs: [CATALOG, CATALOG] })).toBeNull();
    expect(
      parseAiKnowledgeState({ ...state, catalogs: [{ ...CATALOG, percent: 101 }] }),
    ).toBeNull();
  });

  it('accepts only the five catalog actions and the model download', () => {
    expect(parseAiKnowledgeAction({ action: 'improve' })).toEqual({ action: 'improve' });
    expect(parseAiKnowledgeAction({ action: 'install', catalogId: 'science' })).toEqual({
      action: 'install',
      catalogId: 'science',
    });
    expect(parseAiKnowledgeAction({ action: 'prepare-reranker' })).toBeNull();
    expect(parseAiKnowledgeAction({ action: 'install' })).toBeNull();
    expect(parseAiKnowledgeAction({ action: 'improve', catalogId: 'x' })).toBeNull();
  });

  it('refuses a blank or oversized search', () => {
    expect(parseAiKnowledgeQuery('roses')).toBe('roses');
    expect(parseAiKnowledgeQuery('   ')).toBeNull();
    expect(parseAiKnowledgeQuery('x'.repeat(8_193))).toBeNull();
  });

  it('keeps articles and pages to catalog references, never the app’s own', () => {
    const article = {
      uri: 'knowledge://bendyline/science/roses',
      catalogId: 'science',
      catalogName: 'Science',
      title: 'Roses',
      description: null,
    };
    expect(parseAiKnowledgeArticles([article])).toEqual([article]);
    expect(
      parseAiKnowledgeArticles([{ ...article, uri: 'knowledge://local/workspace/a.md' }]),
    ).toBeNull();
    expect(parseAiKnowledgeArticles([{ ...article, uri: `${article.uri}#line=1` }])).toBeNull();
    expect(parseAiKnowledgeArticleRequest({ uri: article.uri, maxCharacters: 100 })).toEqual({
      uri: article.uri,
      maxCharacters: 100,
    });
    expect(parseAiKnowledgeArticleRequest({ uri: article.uri, maxCharacters: 24_001 })).toBeNull();
  });

  it('reads a knowledge report and refuses a malformed one', () => {
    const used: AiChatKnowledge = {
      outcome: 'used',
      sources: [{ catalogId: 'science', name: 'Science', titles: ['Roses'] }],
      evidence: [{ title: 'Roses', catalogId: 'science', text: 'Roses are red.' }],
    };
    expect(parseAiChatKnowledge(used)).toEqual(used);
    expect(parseAiChatKnowledge({ outcome: 'none' })).toEqual({ outcome: 'none' });
    expect(parseAiChatKnowledge({ outcome: 'used', sources: [], evidence: [] })).toBeNull();
    expect(parseAiChatKnowledge({ outcome: 'none', sources: [] })).toBeNull();
  });
});

describe('the app’s own passages', () => {
  it('round-trips a document’s lines through the citation grammar', () => {
    const uri = workspacePassageUri('workspace', 'garden/rose bed.md', 3, 9);
    expect(uri).toBe('knowledge://local/workspace/garden/rose%20bed.md#line=3-9');
    expect(parseWorkspacePassageUri(uri as string)).toEqual({
      catalogId: 'workspace',
      path: 'garden/rose bed.md',
      lineStart: 3,
      lineEnd: 9,
    });
    expect(workspacePassageUri('workspace', 'a//b.md', 1, 1)).toBeNull();
    expect(workspacePassageUri('Not A Label', 'a.md', 1, 1)).toBeNull();
  });

  it('bounds the passages a request carries', () => {
    const passage = {
      uri: 'knowledge://local/workspace/a.md#line=1',
      title: 'A',
      text: 'text',
    };
    expect(parseAiWorkspacePassages([passage])).toEqual([passage]);
    expect(parseAiWorkspacePassages(Array(7).fill(passage))).toBeNull();
    expect(parseAiWorkspacePassages([{ ...passage, uri: 'knowledge://bendyline/x/a' }])).toBeNull();
  });

  it('reports the app’s own passages as one source', () => {
    const [passage] = withWorkspaceCatalogId([
      { uri: 'knowledge://local/ws-1/a.md#line=1', catalogId: 'ws-1' },
    ]);
    expect(passage?.catalogId).toBe(WORKSPACE_KNOWLEDGE_CATALOG_ID);
  });
});

describe('knowledge reports', () => {
  it('names each catalog once, its titles in rank order', () => {
    const report = knowledgeChatEvent(
      'used',
      [
        { title: 'Roses', catalogId: 'science', text: 'one' },
        { title: 'Roses', catalogId: 'science', text: 'two' },
        { title: 'Tulips', catalogId: 'history', text: 'three' },
      ],
      new Map([['science', 'Science']]),
      true,
    );
    expect(report).toMatchObject({
      outcome: 'used',
      sources: [
        { catalogId: 'science', name: 'Science', titles: ['Roses'] },
        { catalogId: 'history', name: 'history', titles: ['Tulips'] },
      ],
    });
    expect(knowledgeChatEvent('none', [], undefined, false)).toBeNull();
    expect(knowledgeChatEvent('skipped', [], undefined, true)).toEqual({ outcome: 'skipped' });
  });

  it('lets any citation in a run win over a later search that found nothing', () => {
    const used: AiChatKnowledge = {
      outcome: 'used',
      sources: [{ catalogId: 'science', name: 'Science', titles: ['Roses'] }],
      evidence: [{ title: 'Roses', catalogId: 'science', text: 'one' }],
    };
    expect(mergeAiKnowledge(used, { outcome: 'none' })).toBe(used);
    expect(mergeAiKnowledge({ outcome: 'skipped' }, { outcome: 'none' })).toEqual({
      outcome: 'none',
    });
  });
});

describe('citations', () => {
  const evidence = [
    { title: 'Roses', catalogId: 'science', text: 'one' },
    {
      title: 'Rose bed',
      catalogId: 'workspace',
      text: 'two',
      uri: 'knowledge://local/workspace/garden/rose%20bed.md#line=3-9',
    },
  ];

  it('splits text at its markers, leaving links and indexes alone', () => {
    expect(citationParts('Red [1]. Bed [1, 2].')).toEqual(['Red', [1], '. Bed', [1, 2], '.']);
    expect(citationParts('see [1](x) and list[1]')).toEqual(['see [1](x) and list[1]']);
    expect(stripCitationMarkers('Red [1].\n```\ncode [1]\n```')).toBe('Red.\n```\ncode [1]\n```');
  });

  it('turns markers into footnotes that name each source', () => {
    const text = citationsToFootnotes(
      'Red [1]. Bed [2]. Lost [9].',
      evidence,
      new Map([['science', 'Science']]),
      'Already [^source-1].',
      'garden/notes/today.md',
    );
    expect(text).toBe(
      [
        'Red[^source-2]. Bed[^source-3]. Lost.',
        '',
        '[^source-2]: Roses, from the Science knowledge catalog.',
        '[^source-3]: [Rose bed](../rose%20bed.md), a note in this workspace.',
      ].join('\n'),
    );
    expect(noteLink('A [b]', 'x/y.md', 'x/z.md')).toBe('[A \\[b\\]](y.md)');
  });
});

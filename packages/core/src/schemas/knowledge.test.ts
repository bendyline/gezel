import { describe, expect, it } from 'vitest';
import { AppKnowledgeCountsQuerySchema, AppKnowledgeRetrievalSchema } from './app-knowledge.js';
import {
  KnowledgeCatalogRefSchema,
  KnowledgeCountsRequestSchema,
  KnowledgeInstallRequestSchema,
  KnowledgeVersionSchema,
  TrustedKnowledgeCoordinateSchema,
} from './knowledge.js';
import { ProjectSearchRequestSchema } from './project-search.js';

describe('KnowledgeVersionSchema', () => {
  it.each(['1', '1.0.0', '2026.08-rc.1', 'v2_build+7'])(
    'accepts a portable version identity: %s',
    (version) => expect(KnowledgeVersionSchema.parse(version)).toBe(version),
  );

  it.each([
    '../outside',
    '..\\outside',
    'nested/version',
    'C:escape',
    '.',
    '..',
    '1.0.0.',
    '1.0.0 ',
    'CON',
    'nul.txt',
  ])('rejects a path-capable or non-portable version: %s', (version) => {
    expect(KnowledgeVersionSchema.safeParse(version).success).toBe(false);
    expect(
      KnowledgeCatalogRefSchema.safeParse({
        publisherId: 'publisher',
        catalogId: 'catalog',
        version,
        contentDigest: 'a'.repeat(64),
        storageScope: 'user',
      }).success,
    ).toBe(false);
    expect(
      TrustedKnowledgeCoordinateSchema.safeParse({
        publisherId: 'publisher',
        catalogId: 'catalog',
        version,
        expectedDigest: 'a'.repeat(64),
      }).success,
    ).toBe(false);
  });
});

describe('KnowledgeInstallRequestSchema', () => {
  it('accepts an optional SHA-256 identity for remote catalogs', () => {
    expect(
      KnowledgeInstallRequestSchema.safeParse({
        source: { kind: 'url', url: 'https://example.test/catalog.gezk' },
      }).success,
    ).toBe(true);
    expect(
      KnowledgeInstallRequestSchema.safeParse({
        source: {
          kind: 'url',
          url: 'https://example.test/catalog.gezk',
          expectedSha256: 'a'.repeat(64),
        },
      }).success,
    ).toBe(true);
    expect(
      KnowledgeInstallRequestSchema.safeParse({
        source: {
          kind: 'url',
          url: 'https://example.test/catalog.gezk',
          expectedSha256: 'not-a-digest',
        },
      }).success,
    ).toBe(false);
  });
});

describe('KnowledgeInstallRequestSchema catalog source', () => {
  it('accepts a gilde catalog id with optional version and placement', () => {
    expect(
      KnowledgeInstallRequestSchema.safeParse({
        source: { kind: 'catalog', id: 'wikipedia-physics', placement: 'auto' },
      }).success,
    ).toBe(true);
    expect(
      KnowledgeInstallRequestSchema.safeParse({ source: { kind: 'catalog', id: 'Not_An_Id' } })
        .success,
    ).toBe(false);
  });
});

describe('asking about typed fields', () => {
  const filter = [{ field: 'manuals.product', in: ['k2'] }];

  it('filters only knowledge in a project search, which has nothing else with fields', () => {
    const query = { query: 'lid seal', filter };
    expect(ProjectSearchRequestSchema.safeParse({ ...query, sources: ['knowledge'] }).success).toBe(
      true,
    );
    for (const more of [
      {},
      { sources: ['knowledge', 'workspace'] },
      { sources: ['knowledge'], offset: 10 },
      { sources: ['knowledge'], pathPrefix: 'docs' },
    ]) {
      const refused = ProjectSearchRequestSchema.safeParse({ ...query, ...more });
      expect(refused.error?.issues[0]?.path, JSON.stringify(more)).toEqual(['filter']);
    }
  });

  it('counts under a topic only in the one catalog the topic belongs to', () => {
    const request = { field: 'manuals.product', topicId: 'kilns' };
    expect(KnowledgeCountsRequestSchema.safeParse(request).success).toBe(false);
    expect(
      KnowledgeCountsRequestSchema.safeParse({ ...request, catalogs: ['a', 'b'] }).success,
    ).toBe(false);
    expect(KnowledgeCountsRequestSchema.parse({ ...request, catalogs: ['a'] })).toMatchObject({
      limit: 100,
    });
  });

  it('keeps answers to an app as they were unless a filter was asked for', () => {
    const answer = { reranked: false, passages: [] };
    expect(AppKnowledgeRetrievalSchema.parse(answer)).toEqual(answer);
    const notSearched = [{ catalogId: 'plants', fields: ['manuals.product'] }];
    expect(AppKnowledgeRetrievalSchema.parse({ ...answer, notSearched })).toEqual({
      ...answer,
      notSearched,
    });
    expect(
      AppKnowledgeCountsQuerySchema.safeParse({ field: 'x', limit: 5, topicId: 'a' }).success,
    ).toBe(false);
  });
});

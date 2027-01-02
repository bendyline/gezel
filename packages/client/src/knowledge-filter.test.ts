import { describe, expect, it, vi } from 'vitest';
import { GezelClient } from './client.js';

const filter = [{ field: 'manuals.product', in: ['k2'] }];
const spatial = { latitude: 47.6, longitude: -122.3, radiusMeters: 1000 };

function clientAnswering(body: unknown) {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    Response.json(body),
  );
  const client = new GezelClient({ baseUrl: 'http://test', token: 't', fetch: fetchImpl });
  return { client, url: () => new URL(String(fetchImpl.mock.calls[0]?.[0])) };
}

describe('filtering knowledge by fields', () => {
  // An older daemon strips the unknown key and answers as if nobody filtered.
  it('refuses the answer of a Gezel that ignored the filter', async () => {
    const calls = (client: GezelClient): Array<Promise<unknown>> => [
      client.searchKnowledge({ query: 'kiln', filter }),
      client.nearbyKnowledge({ spatial, filter }),
      client.toolSearch('p', { query: 'kiln', sources: ['knowledge'], filter }),
      client.toolKnowledgeNearby('p', { spatial, filter }),
      client.knowledgeCatalogDocuments('manuals', { filter }),
      client.knowledgeCatalogDocumentInitials('manuals', { filter }),
      client.knowledgeCatalogTopics('manuals', { filter }),
    ];
    for (const call of calls(clientAnswering({ results: [] }).client)) {
      await expect(call).rejects.toThrow('cannot filter knowledge by fields');
    }
    for (const call of calls(clientAnswering({ results: [], notSearched: [] }).client)) {
      await expect(call).resolves.toMatchObject({ notSearched: [] });
    }
  });

  it('asks nothing of the answer when there is no filter', async () => {
    const { client } = clientAnswering({ results: [] });
    await expect(client.searchKnowledge({ query: 'kiln' })).resolves.toEqual({ results: [] });
    await expect(client.searchKnowledge({ query: 'kiln', filter: [] })).resolves.toEqual({
      results: [],
    });
  });

  it('sends what a listing keeps to in the query', async () => {
    const { client, url } = clientAnswering({ documents: [], total: 0, notSearched: [] });
    await client.knowledgeCatalogDocuments('manuals', { topicId: 't', filter, spatial, limit: 5 });
    const sent = url();
    expect(sent.pathname).toBe('/api/knowledge/catalogs/manuals/documents');
    expect(sent.searchParams.get('topic')).toBe('t');
    expect(JSON.parse(sent.searchParams.get('filter') ?? '')).toEqual(filter);
    expect(JSON.parse(sent.searchParams.get('spatial') ?? '')).toEqual(spatial);
  });
});

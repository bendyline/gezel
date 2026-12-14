import type { Project, UnifiedSearchResult } from '@bendyline/gezel';
import { expect, it } from 'vitest';
import { savedResultGroups } from './search-saved.js';

const export2 = {
  project: { id: 'one', name: 'Bakery' } as Project,
  file: { path: 'quotes/order.pdf', kind: 'workspace' as const },
  at: '2026-09-10T00:00:00Z',
  state: 'final' as const,
  title: 'Quote · exported copy 2',
};

it('finds a saved export first and retains its file scope', () => {
  const groups = savedResultGroups('quote', [], [export2], 5);
  expect(groups[0]?.label).toBe('Recent results');
  expect(groups[0]?.items[0]).toMatchObject({
    projectId: 'one',
    source: 'workspace',
    title: 'Quote · exported copy 2',
    subtitle: expect.stringContaining('Bakery · PDF'),
  });
});

it('lists a saved file the search also found only once', () => {
  const found: UnifiedSearchResult = {
    kind: 'file',
    id: 'search:1',
    title: 'order.pdf',
    score: 1,
    projectId: 'one',
    source: 'workspace',
    path: 'quotes/order.pdf',
  };
  const groups = savedResultGroups('quote', [found], [export2], 5);
  const paths = groups.flatMap((group) => group.items).map((item) => item.path);
  expect(paths).toEqual(['quotes/order.pdf']);
});

import type { UnifiedSearchResult } from '@bendyline/gezel';
import type { SavedWork } from '../views/home/RecentWork.js';
import { type SearchGroup, groupResults } from './search-nav.js';

/**
 * Search groups with the person's saved results first, as "Recent results",
 * inside the normal roving selection and keyboard order. A saved file the
 * search also found is listed once, among the saved results.
 */
export function savedResultGroups(
  query: string,
  results: UnifiedSearchResult[],
  saved: SavedWork[],
  cap: number,
): SearchGroup[] {
  const words = query.toLowerCase().trim().split(/\s+/);
  const matches = (s: string) => words.every((w) => s.toLowerCase().includes(w));
  const files: UnifiedSearchResult[] = [];
  if (query.trim().length >= 2) {
    for (const [i, row] of saved.entries()) {
      const title = row.title || row.file.path.split('/').pop() || row.project.name;
      const type =
        row.file.view === 'output-page'
          ? 'Board'
          : row.file.path.split('.').pop()?.toUpperCase() || 'File';
      const version =
        row.state === 'draft' ? 'Draft' : /exported copy \d+/.test(title) ? '' : 'Current';
      const subtitle = [row.project.name, type, new Date(row.at).toLocaleDateString(), version]
        .filter(Boolean)
        .join(' · ');
      if (!matches([title, subtitle, row.file.path].join(' '))) continue;
      files.push({
        kind: 'file',
        id: `saved:${i}`,
        title,
        subtitle,
        score: 1000 - i,
        projectId: row.project.id,
        projectName: row.project.name,
        source: row.file.kind === 'artifact' ? 'artifacts' : 'workspace',
        path: row.file.path,
      });
      if (files.length >= cap) break;
    }
  }
  const rest = results.filter(
    (r) =>
      r.kind !== 'file' ||
      !files.some(
        (f) =>
          f.projectId === r.projectId &&
          f.source === (r.source ?? 'workspace') &&
          f.path === r.path,
      ),
  );
  const prefix: SearchGroup[] = files.length
    ? [{ kind: 'file', label: 'Recent results', items: files }]
    : [];
  return [...prefix, ...groupResults(rest, { perGroupLimit: cap })];
}

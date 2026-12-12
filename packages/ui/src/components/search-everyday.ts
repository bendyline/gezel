import type { InterestAreaId, UnifiedSearchResult } from '@bendyline/gezel';
import type { SavedWork } from '../views/home/RecentWork.js';
import { jobsFor } from './everyday-jobs.js';
import { type SearchGroup, groupResults } from './search-nav.js';

// Keep local matches inside the normal roving selection and keyboard order.
export function everydayGroups(
  query: string,
  results: UnifiedSearchResult[],
  saved: SavedWork[],
  areas: InterestAreaId[],
  cap: number,
): SearchGroup[] {
  const words = query.toLowerCase().trim().split(/\s+/);
  const matches = (s: string) => words.every((w) => s.toLowerCase().includes(w));
  const prefix: SearchGroup[] = [];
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
    if (files.length) prefix.push({ kind: 'file', label: 'Recent results', items: files });
    const tasks = jobsFor(areas, query, 20)
      .filter((j) => matches(j.title))
      .slice(0, 3);
    if (tasks.length)
      prefix.push({
        kind: 'task',
        label: 'Quick tasks',
        items: tasks.map((job) => ({
          kind: 'task',
          id: `brief:${job.title}`,
          title: job.title,
          subtitle: job.question,
          score: 900,
        })),
      });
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
  return [...prefix, ...groupResults(rest, { perGroupLimit: cap })];
}

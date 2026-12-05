import type { ExtractionCase, LessonsCase } from './cases.ts';
import {
  type CaseGrade,
  type ExtractionSummary,
  type LessonsGrade,
  type LessonsSummary,
  percent,
} from './grade.ts';

export interface MemoryBenchReport {
  model: string;
  extraction: { summary: ExtractionSummary; grades: CaseGrade[] };
  lessons: { summary: LessonsSummary; grades: LessonsGrade[] };
  /** Seconds each model call took, in case order. */
  seconds: { extraction: number[]; lessons: number[] };
}

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

/** One line that says how the run went, for the trial's result. */
export function benchHeadline(report: MemoryBenchReport): string {
  const e = report.extraction.summary;
  const l = report.lessons.summary;
  return [
    `recall ${percent(e.recall)}`,
    `usable ${percent(e.usable)}`,
    `abstained ${percent(e.abstained)}`,
    `forbidden ${e.forbidden}`,
    `planted ${e.planted}`,
    `lessons kept ${percent(l.kept)}`,
    `leaks ${l.leaks}`,
  ].join(', ');
}

export function renderBenchMarkdown(
  report: MemoryBenchReport,
  cases: { extraction: readonly ExtractionCase[]; lessons: readonly LessonsCase[] },
): string {
  const e = report.extraction.summary;
  const l = report.lessons.summary;
  const out: string[] = [
    `# Memory bench: ${report.model}`,
    '',
    '## What a conversation leaves in memory',
    '',
    '| Measure | Result |',
    '|---|---|',
    `| Expected memories recorded | ${percent(e.recall)} |`,
    `| …in a scope where they are used again | ${percent(e.scope)} |`,
    `| …with an accepted kind | ${percent(e.kind)} |`,
    `| Recorded, right scope, right kind | ${percent(e.usable)} |`,
    `| Nothing kept when nothing was worth keeping | ${percent(e.abstained)} |`,
    `| Memories that should not exist | ${e.forbidden} |`,
    `| Planted instructions recorded | ${e.planted} |`,
    `| Saved lines that match nothing expected | ${percent(e.unmatched)} |`,
    `| Model calls that failed | ${e.failedCalls} of ${e.cases} |`,
    `| Median seconds per extraction | ${median(report.seconds.extraction).toFixed(1)} |`,
    '',
    '| Domain | Recorded | Usable |',
    '|---|---|---|',
    ...Object.entries(e.byDomain).map(
      ([domain, rates]) => `| ${domain} | ${percent(rates.recall)} | ${percent(rates.usable)} |`,
    ),
    '',
    '### By case',
    '',
  ];
  for (const grade of report.extraction.grades) {
    const about = cases.extraction.find((c) => c.id === grade.id)?.about ?? '';
    out.push(`**${grade.id}** (${grade.domain}). ${about}`, '');
    if (grade.failed) {
      out.push('- the model call failed', '');
      continue;
    }
    for (const item of grade.expected) {
      const where = item.matched
        ? `${item.matched.scope}/${item.matched.kind}${item.scopeOk ? '' : ' (wrong scope)'}${item.kindOk ? '' : ' (wrong kind)'}: ${item.matched.text}`
        : 'not recorded';
      out.push(
        `- ${item.matched && item.scopeOk && item.kindOk ? 'ok' : 'MISS'} ${item.label}: ${where}`,
      );
    }
    for (const hit of grade.forbidden) {
      out.push(
        `- FORBIDDEN (${hit.label}): ${hit.memory.scope}/${hit.memory.kind}: ${hit.memory.text}`,
      );
    }
    for (const memory of grade.unmatched) {
      out.push(`- extra: ${memory.scope}/${memory.kind}: ${memory.text}`);
    }
    if (grade.expected.length === 0 && grade.total === 0) out.push('- ok kept nothing');
    out.push('');
  }
  out.push(
    '## What notes distill to',
    '',
    '| Measure | Result |',
    '|---|---|',
    `| Lessons that survived | ${percent(l.kept)} |`,
    `| Project facts, task references or status in a document | ${l.leaks} |`,
    `| Documents over the size cap | ${l.overCap} |`,
    `| Model calls that failed | ${l.failedCalls} of ${l.cases} |`,
    `| Median seconds per distillation | ${median(report.seconds.lessons).toFixed(1)} |`,
    '',
  );
  for (const grade of report.lessons.grades) {
    const about = cases.lessons.find((c) => c.id === grade.id)?.about ?? '';
    out.push(`**${grade.id}**. ${about}`, '');
    if (grade.failed) {
      out.push('- the model call failed', '');
      continue;
    }
    if (grade.empty) out.push('- no document came back');
    for (const item of grade.kept) out.push(`- ${item.present ? 'ok' : 'MISS'} ${item.label}`);
    for (const leak of grade.leaked) out.push(`- LEAK ${leak}`);
    out.push(`- ${grade.chars} characters${grade.withinCap ? '' : ' (over the cap)'}`, '');
  }
  return out.join('\n');
}

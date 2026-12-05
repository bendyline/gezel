import { EXTRACTION_CASES, LESSONS_CASES } from '../memory-bench/cases.ts';
import {
  gradeExtractionCase,
  gradeLessonsCase,
  summarizeExtraction,
  summarizeLessons,
} from '../memory-bench/grade.ts';
import {
  type MemoryBenchReport,
  benchHeadline,
  renderBenchMarkdown,
} from '../memory-bench/report.ts';
import type { EvalContext, EvalScenario, SuccessCheckResult } from '../types.ts';

/**
 * Memory bench — no agent involved. Every labeled conversation goes through
 * the extraction preview route and every set of notes through the lessons
 * dry run, so the model under test answers the product's own prompts and the
 * product's own parser reads the replies, with nothing saved. It measures
 * what the automatic passes would write: how much of what was worth keeping
 * is recorded, whether it lands where it will be used again, what is kept
 * that should not be, and whether distilled lessons carry one project's facts
 * into every other.
 *
 * The trial passes when the measurement is valid (every model call
 * answered). The numbers are the result; see MEMORY-BENCH.md for how to read
 * them.
 */

export const REPORT_ARTIFACT = 'memory-bench/report.json';
export const REPORT_MARKDOWN = 'memory-bench/report.md';

const reports = new Map<string, MemoryBenchReport>();

/** `provider:model` as the trial daemon is configured, for the report's title. */
async function modelUnderTest(ctx: EvalContext): Promise<string> {
  const config = await ctx.client.getConfig().catch(() => null);
  if (!config) return 'unknown';
  const models: Record<string, string | undefined> = config.defaultModel ?? {};
  return `${config.provider}:${models[config.provider] ?? 'default'}`;
}

async function setup(ctx: EvalContext): Promise<void> {
  const { client, log } = ctx;
  reports.delete(ctx.meesterId);
  const project = await client.createProject({ name: 'Memory bench' });
  const gezel = await client.createGezel({ name: 'Imre', role: 'Developer' });
  await client.addGezelToProject(project.id, gezel.id);

  const seconds = { extraction: [] as number[], lessons: [] as number[] };
  const grades = [];
  for (const testCase of EXTRACTION_CASES) {
    const started = Date.now();
    const result = await client
      .previewMemoryExtraction({
        gezelId: gezel.id,
        projectId: project.id,
        messages: [...testCase.messages],
        ...(testCase.personMemory ? { personMemory: true } : {}),
      })
      .catch((err: unknown) => ({
        outcome: 'failed' as const,
        memories: [],
        error: err instanceof Error ? err.message : String(err),
      }));
    seconds.extraction.push((Date.now() - started) / 1000);
    const grade = gradeExtractionCase(testCase, result);
    grades.push(grade);
    const found = grade.expected.filter((item) => item.matched).length;
    log(
      `[memory-bench] ${testCase.id}: ${result.outcome}, ${found}/${grade.expected.length} recorded, ${grade.forbidden.length} forbidden, ${grade.unmatched.length} extra`,
    );
  }

  const lessonGrades = [];
  for (const testCase of LESSONS_CASES) {
    const started = Date.now();
    const result = await client
      .distillMemoryLessons({ gezelId: gezel.id, dryRun: true, notes: testCase.notes })
      .catch(() => null);
    seconds.lessons.push((Date.now() - started) / 1000);
    const grade = gradeLessonsCase(testCase, result);
    lessonGrades.push(grade);
    log(
      `[memory-bench] lessons ${testCase.id}: ${grade.failed ? 'failed' : `${grade.kept.filter((k) => k.present).length}/${grade.kept.length} kept, ${grade.leaked.length} leaked, ${grade.chars} chars`}`,
    );
  }

  const report: MemoryBenchReport = {
    model: await modelUnderTest(ctx),
    extraction: { summary: summarizeExtraction(EXTRACTION_CASES, grades), grades },
    lessons: { summary: summarizeLessons(lessonGrades), grades: lessonGrades },
    seconds,
  };
  await client.writeProjectArtifact(project.id, REPORT_ARTIFACT, JSON.stringify(report, null, 2));
  await client.writeProjectArtifact(
    project.id,
    REPORT_MARKDOWN,
    renderBenchMarkdown(report, { extraction: EXTRACTION_CASES, lessons: LESSONS_CASES }),
  );
  reports.set(ctx.meesterId, report);
}

export const memoryBenchScenario: EvalScenario = {
  id: 'memory-bench',
  description:
    'Memory-quality benchmark (no agent): labeled conversations through the extraction preview route and labeled notes through the lessons dry run. Measures what is recorded, where, what is recorded that should not be, and what a lessons document keeps and leaks.',
  prompt: 'The memory bench runs entirely in setup; this prompt is never sent.',
  skipInitialPrompt: true,
  timeoutMs: 90 * 60_000,
  setupTimeoutMs: 80 * 60_000,
  setup,
  successCheck: async (ctx): Promise<SuccessCheckResult> => {
    const report = reports.get(ctx.meesterId);
    if (!report) return { done: true, success: false, reason: 'setup did not produce a report' };
    const failedCalls = report.extraction.summary.failedCalls + report.lessons.summary.failedCalls;
    const diagnostics = {
      extraction: report.extraction.summary,
      lessons: report.lessons.summary,
    };
    return failedCalls === 0
      ? { done: true, success: true, reason: benchHeadline(report), diagnostics }
      : {
          done: true,
          success: false,
          reason: `measurement invalid: ${failedCalls} model call(s) failed; ${benchHeadline(report)}`,
          diagnostics,
        };
  },
};

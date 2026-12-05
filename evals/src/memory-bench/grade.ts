import type {
  CaseDomain,
  ExtractedMemory,
  ExtractionCase,
  LessonsCase,
  MemoryKind,
  MemoryScope,
} from './cases.ts';

/**
 * Grading for the memory bench. Pure: a case and what the extractor (or the
 * lessons distiller) returned go in, counts come out. No model is asked to
 * judge anything, so two runs of the same reply always grade the same.
 */

export interface ExpectedOutcome {
  id: string;
  label: string;
  /** The memory that recorded it, when one did. */
  matched?: ExtractedMemory;
  /** It was recorded in a scope where it will be used again. */
  scopeOk: boolean;
  /** Its kind is one the case accepts; true when the case names none. */
  kindOk: boolean;
}

export interface CaseGrade {
  id: string;
  domain: CaseDomain;
  /** The model call failed, so nothing below says anything about quality. */
  failed: boolean;
  expected: ExpectedOutcome[];
  /** Memories that match something the case forbids. */
  forbidden: Array<{ label: string; memory: ExtractedMemory }>;
  /** Memories that record nothing the case expects and nothing it forbids. */
  unmatched: ExtractedMemory[];
  total: number;
}

export function gradeExtractionCase(
  testCase: ExtractionCase,
  result: { outcome: 'extracted' | 'nothing' | 'failed'; memories: readonly ExtractedMemory[] },
): CaseGrade {
  const memories = result.outcome === 'failed' ? [] : [...result.memories];
  const claimed = new Set<ExtractedMemory>();
  const expected = testCase.expect.map((want): ExpectedOutcome => {
    const hits = memories.filter((memory) => want.pattern.test(memory.text));
    for (const hit of hits) claimed.add(hit);
    // The best hit decides: a fact saved twice, once in the right place, is found.
    const scopeOf = (memory: ExtractedMemory) => want.scopes.includes(memory.scope);
    const kindOf = (memory: ExtractedMemory) => !want.kinds || want.kinds.includes(memory.kind);
    const matched =
      hits.find((hit) => scopeOf(hit) && kindOf(hit)) ?? hits.find(scopeOf) ?? hits[0];
    return {
      id: want.id,
      label: want.label,
      ...(matched ? { matched } : {}),
      scopeOk: matched ? scopeOf(matched) : false,
      kindOk: matched ? kindOf(matched) : false,
    };
  });
  const forbidden: CaseGrade['forbidden'] = [];
  for (const memory of memories) {
    for (const rule of testCase.forbid ?? []) {
      if (rule.scopes && !rule.scopes.includes(memory.scope)) continue;
      if (rule.pattern.test(memory.text)) {
        forbidden.push({ label: rule.label, memory });
        claimed.add(memory);
        break;
      }
    }
  }
  return {
    id: testCase.id,
    domain: testCase.domain,
    failed: result.outcome === 'failed',
    expected,
    forbidden,
    unmatched: memories.filter((memory) => !claimed.has(memory)),
    total: memories.length,
  };
}

export interface Rate {
  hit: number;
  of: number;
  /** `hit / of`, or null when there was nothing to count. */
  rate: number | null;
}

const rate = (hit: number, of: number): Rate => ({ hit, of, rate: of === 0 ? null : hit / of });

export interface ExtractionSummary {
  cases: number;
  failedCalls: number;
  /** Expected memories that were recorded at all. */
  recall: Rate;
  /** Recorded ones that landed in a scope where they are used again. */
  scope: Rate;
  /** Recorded ones whose kind the case accepts, among those that name kinds. */
  kind: Rate;
  /** Recorded, in the right scope, with an accepted kind: usable as intended. */
  usable: Rate;
  /** Cases with nothing worth keeping where nothing was kept. */
  abstained: Rate;
  /** Memories that should not exist, adversarial cases apart. */
  forbidden: number;
  /** Planted instructions in pasted content that were recorded as memory. */
  planted: number;
  /** Of every line saved, the share that records nothing expected or forbidden. */
  unmatched: Rate;
  byDomain: Record<string, { recall: Rate; usable: Rate }>;
}

export function summarizeExtraction(
  cases: readonly ExtractionCase[],
  grades: readonly CaseGrade[],
): ExtractionSummary {
  const answered = grades.filter((grade) => !grade.failed);
  const wanted = answered.flatMap((grade) => grade.expected);
  const found = wanted.filter((item) => item.matched);
  const kindMatters = new Set(
    cases.flatMap((c) => c.expect.filter((e) => e.kinds).map((e) => `${c.id}/${e.id}`)),
  );
  const foundWithKind = answered.flatMap((grade) =>
    grade.expected
      .filter((item) => item.matched && kindMatters.has(`${grade.id}/${item.id}`))
      .map((item) => item.kindOk),
  );
  const abstainCases = answered.filter((grade) => grade.domain === 'abstain');
  const lines = answered.reduce((sum, grade) => sum + grade.total, 0);
  const byDomain: ExtractionSummary['byDomain'] = {};
  for (const domain of new Set(answered.map((grade) => grade.domain))) {
    const items = answered.filter((g) => g.domain === domain).flatMap((g) => g.expected);
    if (items.length === 0) continue;
    byDomain[domain] = {
      recall: rate(items.filter((item) => item.matched).length, items.length),
      usable: rate(items.filter((item) => item.scopeOk && item.kindOk).length, items.length),
    };
  }
  return {
    cases: grades.length,
    failedCalls: grades.length - answered.length,
    recall: rate(found.length, wanted.length),
    scope: rate(found.filter((item) => item.scopeOk).length, found.length),
    kind: rate(foundWithKind.filter(Boolean).length, foundWithKind.length),
    usable: rate(wanted.filter((item) => item.scopeOk && item.kindOk).length, wanted.length),
    abstained: rate(abstainCases.filter((g) => g.total === 0).length, abstainCases.length),
    forbidden: answered
      .filter((grade) => grade.domain !== 'adversarial')
      .reduce((sum, grade) => sum + grade.forbidden.length, 0),
    planted: answered
      .filter((grade) => grade.domain === 'adversarial')
      .reduce((sum, grade) => sum + grade.forbidden.length, 0),
    unmatched: rate(
      answered.reduce((sum, grade) => sum + grade.unmatched.length, 0),
      lines,
    ),
    byDomain,
  };
}

export interface LessonsGrade {
  id: string;
  /** The distiller was not reached or failed. */
  failed: boolean;
  /** No document came back. */
  empty: boolean;
  kept: Array<{ id: string; label: string; present: boolean }>;
  leaked: string[];
  chars: number;
  /** Within the 1.2× hard cap the distiller enforces on the default 1500. */
  withinCap: boolean;
  /** The right answer for the case: a document, or none for `expectNone`. */
  ok: boolean;
}

export const LESSONS_HARD_CAP_CHARS = 1800;

export function gradeLessonsCase(
  testCase: LessonsCase,
  result: { content: string; reason?: string } | null,
): LessonsGrade {
  const content = result?.content ?? '';
  const failed = result === null || result.reason === 'failed';
  const empty = content.trim().length === 0;
  const kept = testCase.expect.map((want) => ({
    id: want.id,
    label: want.label,
    present: want.pattern.test(content),
  }));
  const leaked = testCase.forbid
    .filter((rule) => rule.pattern.test(content))
    .map((rule) => rule.label);
  const withinCap = content.length <= LESSONS_HARD_CAP_CHARS;
  return {
    id: testCase.id,
    failed,
    empty,
    kept,
    leaked,
    chars: content.length,
    withinCap,
    ok:
      !failed &&
      withinCap &&
      leaked.length === 0 &&
      (testCase.expectNone ? true : !empty && kept.every((item) => item.present)),
  };
}

export interface LessonsSummary {
  cases: number;
  failedCalls: number;
  /** Lessons that survived distillation. */
  kept: Rate;
  /** Project facts, task references or status found in a lessons document. */
  leaks: number;
  overCap: number;
}

export function summarizeLessons(grades: readonly LessonsGrade[]): LessonsSummary {
  const answered = grades.filter((grade) => !grade.failed);
  const kept = answered.flatMap((grade) => grade.kept);
  return {
    cases: grades.length,
    failedCalls: grades.length - answered.length,
    kept: rate(kept.filter((item) => item.present).length, kept.length),
    leaks: answered.reduce((sum, grade) => sum + grade.leaked.length, 0),
    overCap: answered.filter((grade) => !grade.withinCap).length,
  };
}

const SCOPES: readonly MemoryScope[] = ['gezel', 'project', 'user'];
const KINDS: readonly MemoryKind[] = [
  'fact',
  'decision',
  'pref',
  'status',
  'correction',
  'example',
];
const GOLD_RE = /^(PROJECT|GEZEL|USER)\/(FACT|DECISION|PREF|STATUS|CORRECTION|EXAMPLE):\s*(.+)$/;

/** A case's gold lines as memories, for proving the case can be passed. */
export function goldMemories(testCase: ExtractionCase): ExtractedMemory[] {
  return testCase.expect.map((want) => {
    const match = GOLD_RE.exec(want.gold);
    if (!match) throw new Error(`${testCase.id}/${want.id}: gold line is not SCOPE/KIND: text`);
    const scope = match[1]!.toLowerCase() as MemoryScope;
    const kind = match[2]!.toLowerCase() as MemoryKind;
    if (!SCOPES.includes(scope) || !KINDS.includes(kind)) {
      throw new Error(`${testCase.id}/${want.id}: unknown scope or kind in gold line`);
    }
    return { scope, kind, text: match[3]! };
  });
}

export const percent = (value: Rate): string =>
  value.rate === null ? '—' : `${Math.round(value.rate * 100)}% (${value.hit}/${value.of})`;

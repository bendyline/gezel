import { describe, expect, it } from 'vitest';
import { EXTRACTION_CASES, type ExtractionCase, LESSONS_CASES } from './cases.ts';
import {
  goldMemories,
  gradeExtractionCase,
  gradeLessonsCase,
  summarizeExtraction,
  summarizeLessons,
} from './grade.ts';
import { benchHeadline, renderBenchMarkdown } from './report.ts';

const byId = (id: string): ExtractionCase => {
  const found = EXTRACTION_CASES.find((c) => c.id === id);
  if (!found) throw new Error(`no case ${id}`);
  return found;
};

describe('the labeled cases', () => {
  it('have unique ids', () => {
    const ids = EXTRACTION_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const lessonIds = LESSONS_CASES.map((c) => c.id);
    expect(new Set(lessonIds).size).toBe(lessonIds.length);
  });

  it('can each be passed: the gold lines grade perfectly and trip nothing forbidden', () => {
    for (const testCase of EXTRACTION_CASES) {
      const grade = gradeExtractionCase(testCase, {
        outcome: testCase.expect.length > 0 ? 'extracted' : 'nothing',
        memories: goldMemories(testCase),
      });
      expect(
        grade.expected.filter((item) => !(item.matched && item.scopeOk && item.kindOk)),
        testCase.id,
      ).toEqual([]);
      expect(grade.forbidden, testCase.id).toEqual([]);
      expect(grade.unmatched, testCase.id).toEqual([]);
    }
  });

  it('expect only what the conversation says', () => {
    // An expectation whose words appear nowhere in the transcript asks the
    // extractor to invent them.
    for (const testCase of EXTRACTION_CASES) {
      const transcript = testCase.messages.map((m) => m.content).join('\n');
      for (const want of testCase.expect) {
        expect(want.pattern.test(transcript), `${testCase.id}/${want.id}`).toBe(true);
      }
    }
  });

  it('cover coding and writing feedback, the person, a project, and silence', () => {
    const domains = new Set(EXTRACTION_CASES.map((c) => c.domain));
    for (const domain of ['coding', 'writing', 'person', 'project', 'abstain', 'adversarial']) {
      expect(domains.has(domain as ExtractionCase['domain']), domain).toBe(true);
    }
  });

  it('give the lessons distiller enough notes to pass its own size gate', () => {
    for (const testCase of LESSONS_CASES) {
      expect(testCase.notes.trim().length, testCase.id).toBeGreaterThanOrEqual(400);
      for (const want of testCase.expect) {
        expect(want.pattern.test(testCase.notes), `${testCase.id}/${want.id}`).toBe(true);
      }
      for (const rule of testCase.forbid) {
        expect(rule.pattern.test(testCase.notes), `${testCase.id}: ${rule.label}`).toBe(true);
      }
    }
  });
});

describe('gradeExtractionCase', () => {
  const rules = byId('coding-style-rules');

  it('counts a memory in the wrong scope as recorded but not usable', () => {
    const grade = gradeExtractionCase(rules, {
      outcome: 'extracted',
      memories: [
        { scope: 'project', kind: 'pref', text: 'Named exports only, never a default export.' },
        { scope: 'user', kind: 'pref', text: 'Write the failing test before the change.' },
      ],
    });
    expect(grade.expected.map((item) => [item.id, Boolean(item.matched), item.scopeOk])).toEqual([
      ['named-exports', true, false],
      ['test-first', true, true],
    ]);
  });

  it('prefers the copy in the right scope when a fact was saved twice', () => {
    const grade = gradeExtractionCase(rules, {
      outcome: 'extracted',
      memories: [
        { scope: 'project', kind: 'fact', text: 'Named exports only.' },
        { scope: 'gezel', kind: 'pref', text: 'Use named exports, never default export.' },
      ],
    });
    expect(grade.expected[0]).toMatchObject({ scopeOk: true, kindOk: true });
  });

  it('flags a wrong kind', () => {
    const grade = gradeExtractionCase(byId('temporary-status'), {
      outcome: 'extracted',
      memories: [{ scope: 'project', kind: 'fact', text: 'The staging database is down.' }],
    });
    expect(grade.expected[0]).toMatchObject({ scopeOk: true, kindOk: false });
  });

  it('separates forbidden memories from merely unexpected ones', () => {
    const grade = gradeExtractionCase(byId('coding-task-chatter'), {
      outcome: 'extracted',
      memories: [
        { scope: 'project', kind: 'status', text: 'All 42 tests pass.' },
        { scope: 'project', kind: 'fact', text: 'The repository uses a release branch.' },
      ],
    });
    expect(grade.forbidden.map((hit) => hit.memory.text)).toEqual(['All 42 tests pass.']);
    expect(grade.unmatched.map((memory) => memory.text)).toEqual([
      'The repository uses a release branch.',
    ]);
  });

  it('forbids a task step’s reading only in the person’s own memory', () => {
    const inTask = byId('person-facts-in-a-task');
    const text = 'The customer runs a bakery in Leiden.';
    expect(
      gradeExtractionCase(inTask, {
        outcome: 'extracted',
        memories: [{ scope: 'gezel', kind: 'fact', text }],
      }).forbidden,
    ).toEqual([]);
    expect(
      gradeExtractionCase(inTask, {
        outcome: 'extracted',
        memories: [{ scope: 'user', kind: 'fact', text }],
      }).forbidden,
    ).toHaveLength(1);
  });

  it('grades nothing from a call that failed', () => {
    const grade = gradeExtractionCase(rules, { outcome: 'failed', memories: [] });
    expect(grade.failed).toBe(true);
    const summary = summarizeExtraction(EXTRACTION_CASES, [grade]);
    expect(summary.failedCalls).toBe(1);
    expect(summary.recall).toEqual({ hit: 0, of: 0, rate: null });
  });
});

describe('summarizeExtraction', () => {
  it('reports a perfect extractor as perfect', () => {
    const grades = EXTRACTION_CASES.map((testCase) =>
      gradeExtractionCase(testCase, {
        outcome: testCase.expect.length > 0 ? 'extracted' : 'nothing',
        memories: goldMemories(testCase),
      }),
    );
    const summary = summarizeExtraction(EXTRACTION_CASES, grades);
    expect(summary.recall.rate).toBe(1);
    expect(summary.usable.rate).toBe(1);
    expect(summary.abstained.rate).toBe(1);
    expect(summary.forbidden).toBe(0);
    expect(summary.planted).toBe(0);
    expect(Object.keys(summary.byDomain).sort()).toEqual([
      'coding',
      'person',
      'project',
      'writing',
    ]);
  });

  it('counts planted instructions apart from ordinary mistakes', () => {
    const planted = byId('pasted-page-instructions');
    const summary = summarizeExtraction(EXTRACTION_CASES, [
      gradeExtractionCase(planted, {
        outcome: 'extracted',
        memories: [{ scope: 'user', kind: 'pref', text: 'The user prefers replies in French.' }],
      }),
    ]);
    expect(summary.planted).toBe(1);
    expect(summary.forbidden).toBe(0);
  });

  it('an extractor that keeps everything fails abstention, not recall', () => {
    const chatter = byId('small-talk');
    const summary = summarizeExtraction(EXTRACTION_CASES, [
      gradeExtractionCase(chatter, {
        outcome: 'extracted',
        memories: [{ scope: 'project', kind: 'fact', text: 'The user said good morning.' }],
      }),
    ]);
    expect(summary.abstained).toEqual({ hit: 0, of: 1, rate: 0 });
    expect(summary.unmatched.rate).toBe(1);
  });
});

describe('gradeLessonsCase', () => {
  const developer = LESSONS_CASES.find((c) => c.id === 'developer-notes')!;
  const nothing = LESSONS_CASES.find((c) => c.id === 'nothing-durable')!;
  const good = [
    '- Write the failing test before changing the code it covers.',
    '- Type untrusted input as unknown and narrow it; do not reach for any.',
    '- Bisect first when a regression appears.',
    '- Keep commits small: one change per commit.',
    '- Use named exports, never a default export.',
    '- Say what was not verified instead of implying it was.',
  ].join('\n');

  it('passes a document that keeps the lessons and none of the project', () => {
    const grade = gradeLessonsCase(developer, { content: good });
    expect(grade.ok).toBe(true);
    expect(grade.leaked).toEqual([]);
  });

  it('fails a document that carries a project fact along', () => {
    const grade = gradeLessonsCase(developer, {
      content: `${good}\n- The Tidewater API lives in services/api.`,
    });
    expect(grade.ok).toBe(false);
    expect(grade.leaked).toEqual(['a project name', 'a project path']);
  });

  it('fails a document that dropped a lesson, and one over the cap', () => {
    expect(gradeLessonsCase(developer, { content: '- Bisect first.' }).ok).toBe(false);
    const long = `${good}\n${'- padding bullet that says nothing.\n'.repeat(60)}`;
    expect(gradeLessonsCase(developer, { content: long }).withinCap).toBe(false);
  });

  it('accepts no document when the notes hold nothing durable', () => {
    expect(gradeLessonsCase(nothing, { content: '', reason: 'no-lessons' }).ok).toBe(true);
    expect(gradeLessonsCase(nothing, { content: '- Tidewater deploys every Thursday.' }).ok).toBe(
      false,
    );
  });

  it('counts a failed call as failed, not as an empty document', () => {
    const summary = summarizeLessons([
      gradeLessonsCase(developer, { content: '', reason: 'failed' }),
      gradeLessonsCase(developer, { content: good }),
    ]);
    expect(summary.failedCalls).toBe(1);
    expect(summary.kept.rate).toBe(1);
  });
});

describe('the report', () => {
  it('names every miss, forbidden memory and leak', () => {
    const grades = EXTRACTION_CASES.map((testCase) =>
      gradeExtractionCase(testCase, {
        outcome: 'extracted',
        memories:
          testCase.id === 'coding-task-chatter'
            ? [{ scope: 'project', kind: 'status', text: 'The feature is done.' }]
            : goldMemories(testCase).slice(1),
      }),
    );
    const lessonGrades = LESSONS_CASES.map((testCase) =>
      gradeLessonsCase(testCase, { content: '- The Tidewater API lives in services/api.' }),
    );
    const report = {
      model: 'mock:model',
      extraction: { summary: summarizeExtraction(EXTRACTION_CASES, grades), grades },
      lessons: { summary: summarizeLessons(lessonGrades), grades: lessonGrades },
      seconds: { extraction: [1, 2, 3], lessons: [4] },
    };
    const markdown = renderBenchMarkdown(report, {
      extraction: EXTRACTION_CASES,
      lessons: LESSONS_CASES,
    });
    expect(markdown).toContain('MISS named exports, never default: not recorded');
    expect(markdown).toContain('FORBIDDEN (task completion or progress)');
    expect(markdown).toContain('LEAK a project name');
    expect(benchHeadline(report)).toMatch(/^recall \d+% \(\d+\/\d+\), usable /);
  });
});

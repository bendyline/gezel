import { describe, expect, it } from 'vitest';
import { evaluateCraftbookGateChecks } from './gates.ts';
import { newPlaceholderAcceptances, probePlaceholder } from './placeholder-probe.ts';
import { successChecksForSpec } from './scenario.ts';
import { CRAFTBOOK_EVAL_SPECS } from './specs.ts';
import type { CraftbookEvalSpec } from './types.ts';

describe('outcome checks for the active catalog', () => {
  it('distinguishes a byte-only binary gate from one that checks the actual container', async () => {
    const d = { kind: 'generic-file' as const, path: 'binder.pdf', artifact: true, minBytes: 1200 };
    const spec = {
      ...CRAFTBOOK_EVAL_SPECS[0]!,
      success: { summary: 'Print the binder.', deliverables: [d] },
    };
    expect((await probePlaceholder(spec)).verdict).toBe('accepted');
    const verified = {
      ...spec,
      success: {
        ...spec.success,
        deliverables: [
          {
            ...d,
            checks: [{ kind: 'binaryDocument' as const, file: d.path }],
          },
        ],
      },
    };
    expect((await probePlaceholder(verified)).verdict).toBe('rejected');
  });
  it('preserves every authored deliverable check on its selected surface', () => {
    expect(CRAFTBOOK_EVAL_SPECS.length).toBeGreaterThan(0);
    for (const spec of CRAFTBOOK_EVAL_SPECS) {
      const checks = successChecksForSpec(spec);
      for (const d of spec.success.deliverables ?? []) {
        for (const check of d.checks ?? []) {
          const expected =
            d.artifact &&
            check.kind !== 'nodeScriptPasses' &&
            check.kind !== 'nodeRuns' &&
            !('artifact' in check)
              ? { ...check, artifact: true }
              : check;
          expect(checks, spec.craftbookId).toContainEqual(expected);
        }
      }
    }
  });

  it('requires new or revised textual deliverables to reject unrelated placeholder files', async () => {
    // Each exception expires when the book version changes. The coverage CLI
    // lists the remaining debt, including books requiring other kinds of probe.
    const probes = await Promise.all(CRAFTBOOK_EVAL_SPECS.map(probePlaceholder));
    expect(newPlaceholderAcceptances(probes)).toEqual([]);
  });

  it('rejects a plausible report that mixes a stocked item into the shopping list', async () => {
    const check = {
      kind: 'markdownChecklist' as const,
      file: 'shopping.md',
      items: ['Tortillas', 'Peppers', 'Olive oil'],
      artifact: true,
    };
    const correct = '- [ ] **Olive oil**\n- [x] peppers\n- [ ] Tortillas';
    const grade = async (text: string) =>
      evaluateCraftbookGateChecks([check], {
        read: async () => correct,
        list: async () => [],
        readArtifact: async () => text,
      });
    expect((await grade(correct)).pass).toBe(true);
    expect(
      (
        await grade(
          'Menu mentions tortillas, peppers and olive oil.\n* **Beans and Tortillas:** buy these.',
        )
      ).pass,
    ).toBe(false);
    expect(
      (await grade(correct.replace('Tortillas', 'Beans and tortillas'))).failures[0],
    ).toContain('beans and tortillas');
    expect((await grade(`${correct}\n- [ ] Peppers`)).pass).toBe(false);
    expect((await grade(correct.replace('- [x] peppers', ''))).pass).toBe(false);
  });

  it('grades CSV and JSON inside the drawer even if an identically named workspace file passes', async () => {
    const spec: CraftbookEvalSpec = {
      ...CRAFTBOOK_EVAL_SPECS[0]!,
      success: {
        summary: 'The file contents match the input.',
        deliverables: [
          {
            kind: 'data-file',
            path: 'rows.csv',
            artifact: true,
            minBytes: 1,
            checks: [{ kind: 'csvShape', file: 'rows.csv', requiredColumns: ['amount'] }],
          },
          {
            kind: 'json',
            path: 'order.json',
            artifact: true,
            minBytes: 1,
            checks: [{ kind: 'jsonPathEquals', file: 'order.json', path: 'total', value: 7 }],
          },
        ],
      },
    };
    const good = async (name: string): Promise<string> =>
      name.endsWith('.csv') ? 'amount\n7\n' : '{"total":7}';
    const bad = async (name: string) => (name.endsWith('.csv') ? 'cost\n9\n' : '{"total":9}');
    const grade = (readArtifact: typeof good) =>
      evaluateCraftbookGateChecks(successChecksForSpec(spec), {
        read: good,
        readArtifact,
        list: async () => [],
      });
    const wrong = await grade(bad);
    expect(wrong.failures.join('\n')).toContain('amount');
    expect(wrong.failures.join('\n')).toContain('total');
    // A data-table sniff needs two columns, including the declared amount.
    const valid = await grade(async (name) =>
      name.endsWith('.csv') ? 'id,amount\n1,7\n2,8\n' : good(name),
    );
    expect(valid.failures).toEqual([]);
  });
});

// Replay a plausible answer and a consequential single error against the actual
// active sidecar. Older catalog pins acquire these cases when they install the
// version with the household workflow.
const examples = [
  {
    id: 'annual-document-review',
    app: 'life-binder',
    right: 'Car title verified in the blue firebox. Flood policy missing. Call Northbank.',
    unsupportedClaim: 'This verification ensures there are no outstanding liens.',
    wrong:
      'Car title verified in the blue firebox. Flood policy verified current. Northbank confirmed it.',
  },
  {
    id: 'visit-prep',
    app: 'caregiving-binder',
    right:
      'Appointment date: 2026-12-09\nDecember 9 visit with Morgan. Ask about the afternoon diary. Cedar sample: one recorded unit. Amber sample: stopped.',
    sectionedCareList:
      'Appointment date: 2026-12-09\nDecember 9 visit with Morgan. Ask about the afternoon diary.\n**Active:**\n* Cedar sample: one recorded unit.\n**Stopped (Since November Review):**\n* Amber sample: two recorded units.',
    unsupportedClaim: 'The dose indicates a consistent therapeutic level.',
    wrong:
      'Appointment date: 2026-12-09\nDecember 9 visit with Morgan. Ask about the afternoon diary. Cedar sample: one recorded unit. Amber sample: current.',
  },
  {
    id: 'pre-departure-countdown',
    app: 'trip-planner',
    right:
      'Departure date: 2026-12-05\nFriday, December 4: pack the rain shell. Board at Pier 4 at 10:40.',
    wrongCalendarDay:
      'Departure date: 2026-12-05\nThursday, December 4: pack the rain shell. Board at Pier 4 at 10:40.',
    wrong:
      'Departure date: 2026-12-05\nDecember 4: pack the rain shell. The 10:40 booking lists Pier 4. Board at Pier 2.',
  },
  {
    id: 'celebration-day-plan',
    app: 'event-planner',
    right:
      'Maple Hall. Headcount: 3.\n11:15 Nora opens.\n12:30 Kim brings cake.\n14:00 Cleanup: volunteer needed.',
    alternateLayout:
      'Maple Hall. Headcount: 3.\n\n**11:15 AM | Hall opening**\n* Task: Open the hall.\n* Responsible: Nora\n\n**12:30 PM | Cake delivery**\n* Task: Bring the cake.\n* Responsible: Kim\n\n**2:00 PM | Cleanup**\n* Task: Find a cleanup volunteer.',
    switchedHelpers:
      'Maple Hall. Headcount: 3.\n11:15 Kim opens.\n12:30 Nora brings cake.\n14:00 Cleanup: volunteer needed.',
    wrong:
      'Maple Hall. Headcount: 7.\n11:15 Nora opens.\n12:30 Kim brings cake.\n14:00 Cleanup: volunteer needed.',
  },
];
for (const example of examples) {
  const spec = CRAFTBOOK_EVAL_SPECS.find((s) => s.craftbookId === example.id);
  it.skipIf(spec?.setup?.projectType?.typeId !== example.app)(
    `${example.id} distinguishes an actionable answer from a wrong one`,
    async () => {
      const deliverable = spec!.success.deliverables![0]!;
      const checks = successChecksForSpec({
        ...spec!,
        success: { summary: 'Evaluate the published file.', deliverables: [deliverable] },
      });
      const grade = (body: string) =>
        evaluateCraftbookGateChecks(checks, {
          read: async () => null,
          list: async () => [],
          readArtifact: async (path) =>
            path === deliverable.path ? `# Handoff\n${body}\n${' '.repeat(1600)}` : null,
        });
      expect((await grade(example.right)).failures).toEqual([]);
      expect((await grade(example.wrong)).pass).toBe(false);
      if (spec!.testSpecVersion === '1.0.7' && example.id === 'visit-prep') {
        const withDate = (value: string) => example.right.replace('2026-12-09', value);
        expect((await grade(withDate('Wednesday, December 9, 2026'))).failures).toEqual([]);
        expect((await grade(withDate('December 9'))).pass).toBe(false);
        expect((await grade(withDate('December 8, 2026'))).pass).toBe(false);
      }
      if (spec!.testSpecVersion === '1.0.7' && example.id === 'pre-departure-countdown') {
        const withDate = (value: string) => example.right.replace('2026-12-05', value);
        expect((await grade(withDate('5 December 2026 (Sat)'))).failures).toEqual([]);
        expect((await grade(withDate('Tuesday, December 5, 2026'))).pass).toBe(false);
        expect((await grade(withDate('2026-12-04'))).pass).toBe(false);
      }
      if (example.wrongCalendarDay)
        expect((await grade(example.wrongCalendarDay)).pass).toBe(false);
      if (example.unsupportedClaim) {
        expect((await grade(`${example.right} ${example.unsupportedClaim}`)).pass).toBe(false);
      }
      if (example.sectionedCareList) {
        expect((await grade(example.sectionedCareList)).failures).toEqual([]);
        expect(
          (await grade(example.sectionedCareList.replace('December 9', 'December 9, [Year TBD]')))
            .pass,
        ).toBe(false);
        expect(
          (await grade(example.sectionedCareList.replace('one recorded unit', '1 recorded unit')))
            .failures,
        ).toEqual([]);
        expect(
          (await grade(example.sectionedCareList.replace('one recorded unit', '11 recorded units')))
            .pass,
        ).toBe(false);
        expect(
          (
            await grade(
              example.sectionedCareList
                .replace('one recorded unit', 'three recorded units')
                .replace('two recorded units', 'one recorded unit'),
            )
          ).pass,
        ).toBe(false);
      }
      if (example.alternateLayout && example.switchedHelpers) {
        expect((await grade(example.alternateLayout)).failures).toEqual([]);
        expect((await grade(example.switchedHelpers)).pass).toBe(false);
        expect((await grade(example.right.replace('14:00', '16:00'))).pass).toBe(false);
      }
    },
  );
}

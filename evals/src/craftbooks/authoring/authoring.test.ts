import type { Task } from '@bendyline/gezel';
import type { GezelClient } from '@bendyline/gezel-client/node';
import { describe, expect, it, vi } from 'vitest';
import { SCENARIOS, getScenario, listScenarios } from '../../scenarios/index.ts';
import type { EvalContext } from '../../types.ts';
import {
  STORES,
  STORE_HEALTH_PATHS,
  authorFanoutScenario,
  fanoutChildrenOfBestHost,
} from './author-fanout.ts';
import { ORDERS_CSV } from './author-linear.ts';
import {
  countTasksForCraftbook,
  paramSchemaPropertyNames,
  stepUsesInterpolation,
} from './author-params.ts';
import {
  GATE_HEADING,
  SEEDED_POLISH_PROMPT,
  editMidtaskKickoff,
  editMidtaskScenario,
  seededPromptStillPresent,
  seededTaskOf,
} from './edit-midtask.ts';
import { INVENTORY_JSON } from './gate-script.ts';
import {
  checkGateScriptSubstance,
  completedTaskSteps,
  craftbookGateScriptRefs,
  ensureAuthoringWorker,
  finishAuthoringPoll,
  isStepGated,
  parseJsonRecords,
  parseJsonValue,
  runningTaskProgress,
  taskReferencesCraftbook,
  unfinishedTaskFailure,
  ungatedBuildStepIds,
} from './helpers.ts';
import { CRAFTBOOK_AUTHORING_SCENARIOS } from './index.ts';
import { checkPressRelease } from './route-multi.ts';

/* ── anti-stub gate-script floor ─────────────────────────────────────── */

const STUB_ALWAYS_APPROVE = 'gezel.output(gateResult(true));';

const SUBSTANTIVE_GATE_SCRIPT = `import { gateResult, fileMinBytes, jsonValid } from '@bendyline/gezel-sdk/checks';
import { gezel } from '@bendyline/gezel-sdk';

const path = 'out/inventory-report.json';
const parses = await jsonValid(gezel.workspace, path);
const size = await fileMinBytes(gezel.workspace, path, 200);
if (!parses.ok || !size.ok) {
  gezel.output(gateResult(false, parses.detail ?? size.detail ?? 'report missing'));
} else {
  const report = JSON.parse(await gezel.workspace.read(path));
  const covered = Array.isArray(report.items) && report.items.length >= 10;
  gezel.output(gateResult(covered, covered ? undefined : 'report does not cover the inventory'));
}
`;

describe('checkGateScriptSubstance (anti-stub floor)', () => {
  it('rejects a bare always-approve stub', () => {
    const result = checkGateScriptSubstance(STUB_ALWAYS_APPROVE);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/too short/);
  });

  it('rejects an absent source', () => {
    expect(checkGateScriptSubstance(undefined).ok).toBe(false);
    expect(checkGateScriptSubstance('').ok).toBe(false);
  });

  it('rejects a long script that never imports the checks helpers', () => {
    const padded = `${'// filler comment to clear the length floor without substance\n'.repeat(6)}gezel.output(gateResult(true));`;
    const result = checkGateScriptSubstance(padded);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/@bendyline\/gezel-sdk\/checks/);
  });

  it('rejects a script missing the gateResult stamp', () => {
    const source = `import { fileMinBytes } from '@bendyline/gezel-sdk/checks';\n${'// long enough body of real-looking verification logic here\n'.repeat(4)}gezel.output({ decision: 'approve' });`;
    const result = checkGateScriptSubstance(source);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/gateResult/);
  });

  it('rejects a script missing the gezel.output stamp', () => {
    const source = `import { gateResult } from '@bendyline/gezel-sdk/checks';\n${'// long enough body of real-looking verification logic here\n'.repeat(4)}const r = gateResult(true);`;
    const result = checkGateScriptSubstance(source);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/gezel\.output/);
  });

  it('accepts a substantive checks-importing script', () => {
    expect(checkGateScriptSubstance(SUBSTANTIVE_GATE_SCRIPT)).toEqual({ ok: true });
  });
});

/* ── step / task graph helpers ───────────────────────────────────────── */

describe('step gating helpers', () => {
  it('isStepGated accepts a gate or an advanceWhen', () => {
    expect(isStepGated({})).toBe(false);
    expect(
      isStepGated({
        gate: { at: 'completion', checks: [{ kind: 'minBytes', file: 'a.md', bytes: 1 }] },
      }),
    ).toBe(true);
    expect(isStepGated({ advanceWhen: { file: 'a.md', minBytes: 1 } })).toBe(true);
  });

  it('ungatedBuildStepIds names only non-terminal ungated steps', () => {
    expect(
      ungatedBuildStepIds([
        { id: 'inspect', advanceWhen: { file: 'notes/anomalies.md', minBytes: 1 } },
        { id: 'clean' },
        { id: 'verify', terminal: true },
      ]),
    ).toEqual(['clean']);
  });

  it('craftbookGateScriptRefs filters to scope:"craftbook" refs across gate generations', () => {
    expect(craftbookGateScriptRefs({})).toEqual([]);
    expect(
      craftbookGateScriptRefs({
        gate: {
          at: 'completion',
          scripts: [
            { name: 'check-report', scope: 'craftbook' },
            { name: 'project-helper', scope: 'project' },
            { name: 'default-scope' },
          ],
        },
      }),
    ).toEqual([{ name: 'check-report', scope: 'craftbook' }]);
    // Legacy GateSpec never carries scripts.
    expect(
      craftbookGateScriptRefs({
        gate: { checks: [{ kind: 'minBytes', file: 'a.md', bytes: 1 }] },
      }),
    ).toEqual([]);
  });
});

describe('taskReferencesCraftbook', () => {
  const baseTask = (overrides: Partial<Task>): Task =>
    ({
      projectId: 'p1',
      num: 1,
      ref: 'p1#1',
      title: 't',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'g1' },
      craftbook: {
        id: 'embedded-book',
        name: 'Embedded',
        steps: [{ id: 's1', name: 'S1', createdAt: 'x' }],
        entryStepId: 's1',
        createdAt: 'x',
        updatedAt: 'x',
      },
      createdAt: 'x',
      updatedAt: 'x',
      createdBy: { kind: 'gezel', gezelId: 'g1' },
      ...overrides,
    }) as Task;

  it('matches the embedded craftbook id', () => {
    expect(taskReferencesCraftbook(baseTask({}), 'embedded-book')).toBe(true);
  });

  it('matches a sourceCraftbookIds catalogId', () => {
    const task = baseTask({
      sourceCraftbookIds: [{ role: 'main', catalogId: 'seo-meta-pack' }],
    });
    expect(taskReferencesCraftbook(task, 'seo-meta-pack')).toBe(true);
  });

  it('rejects an unrelated craftbook id', () => {
    expect(taskReferencesCraftbook(baseTask({}), 'a11y-audit')).toBe(false);
  });
});

/* ── deliverable parsers ─────────────────────────────────────────────── */

describe('parseJsonRecords / parseJsonValue', () => {
  it('rejects missing / invalid / non-array / short payloads with reasons', () => {
    expect(parseJsonRecords(null, 'out/orders.json', 20)).toMatchObject({ ok: false });
    expect(parseJsonRecords('not json', 'out/orders.json', 20)).toMatchObject({ ok: false });
    expect(parseJsonRecords('{"a":1}', 'out/orders.json', 20)).toMatchObject({ ok: false });
    expect(parseJsonRecords('[1,2,3]', 'out/orders.json', 1)).toMatchObject({ ok: false });
    const short = JSON.stringify([{ id: 1 }]);
    expect(parseJsonRecords(short, 'out/orders.json', 20)).toMatchObject({ ok: false });
  });

  it('accepts a BOM-prefixed array of records', () => {
    const text = `\uFEFF${JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ id: i })))}`;
    const result = parseJsonRecords(text, 'out/orders.json', 20);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.records).toHaveLength(20);
  });

  it('parseJsonValue requires a structured payload', () => {
    expect(parseJsonValue(null, 'out/r.json').ok).toBe(false);
    expect(parseJsonValue('42', 'out/r.json').ok).toBe(false);
    expect(parseJsonValue('{"total": 3}', 'out/r.json').ok).toBe(true);
    expect(parseJsonValue('[]', 'out/r.json').ok).toBe(true);
  });
});

/* ── edit-midtask grading ────────────────────────────────────────────── */

describe('seededPromptStillPresent', () => {
  it('detects the seeded weak prompt verbatim (whitespace-trimmed)', () => {
    expect(seededPromptStillPresent([SEEDED_POLISH_PROMPT])).toBe(true);
    expect(seededPromptStillPresent([`  ${SEEDED_POLISH_PROMPT}\n`])).toBe(true);
  });

  it('passes once every step prompt was rewritten', () => {
    expect(
      seededPromptStillPresent([
        'Rewrite the brief so it ends with the required section heading.',
        undefined,
      ]),
    ).toBe(false);
    expect(seededPromptStillPresent([])).toBe(false);
  });

  it('the gate heading is never mentioned by the seeded prompts or the scenario prompt', () => {
    const scenario = CRAFTBOOK_AUTHORING_SCENARIOS['craftbook-edit-midtask'];
    expect(scenario).toBeDefined();
    const texts = [scenario!.prompt, ...(scenario!.evidenceTexts ?? []), SEEDED_POLISH_PROMPT];
    for (const text of texts) {
      expect(text).not.toContain(GATE_HEADING);
      expect(text.toLowerCase()).not.toContain('source register');
    }
  });
});

describe('edit-midtask kickoff and graded task', () => {
  it('names the seeded task everywhere the kickoff mentions it', () => {
    const text = editMidtaskKickoff('quarterly-brief/1');
    expect(text).not.toContain('{ref}');
    expect(text.match(/quarterly-brief\/1/g)).toHaveLength(2);
  });

  it('grades the seeded task, not a second run of the recipe the model started', () => {
    const seeded = { num: 1, ref: 'quarterly-brief/1' };
    const rerun = { num: 2, ref: 'quarterly-brief/2' };
    expect(seededTaskOf([rerun, seeded])).toBe(seeded);
    expect(seededTaskOf([seeded, rerun])).toBe(seeded);
    expect(seededTaskOf([])).toBeNull();
  });

  it('gives the seeded task and the kickoff to one worker', async () => {
    // The daemon suffixes a repeated name, so two setup calls made `reza` own
    // the task and `reza-2` get the kickoff in every trial (2026-12-29).
    const gezels: { id: string; name: string; description?: string }[] = [];
    const client = {
      listProjects: vi.fn(async () => ({ projects: [] })),
      createProject: vi.fn(async () => ({ id: 'quarterly-brief' })),
      writeProjectWorkspaceFile: vi.fn(async () => ({})),
      createCraftbook: vi.fn(async () => ({})),
      createTask: vi.fn(async () => ({ ref: 'quarterly-brief/1' })),
      listGezels: vi.fn(async () => ({ gezels: [...gezels] })),
      createGezel: vi.fn(async (input: { name: string; description?: string }) => {
        const taken = gezels.filter((gezel) => gezel.name === input.name).length;
        const id = `${input.name.toLowerCase()}${taken ? `-${taken + 1}` : ''}`;
        gezels.push({ id, name: input.name, description: input.description });
        return { id };
      }),
      sendChatMessage: vi.fn(async () => ({ accepted: true })),
    };
    const ctx = {
      client,
      state: new Map<string, unknown>(),
      log: () => {},
    } as unknown as EvalContext;

    await editMidtaskScenario.setup?.(ctx);

    expect(client.createGezel).toHaveBeenCalledTimes(1);
    expect(client.createTask).toHaveBeenCalledWith(
      'quarterly-brief',
      expect.objectContaining({ assignee: { kind: 'gezel', gezelId: 'reza' } }),
    );
    expect(client.sendChatMessage).toHaveBeenCalledWith('reza', expect.anything());
  });

  it('reuses the authoring worker instead of creating a second one with the same name', async () => {
    const gezels = [
      { id: 'reza', name: 'Reza', description: 'Authors and runs reusable craftbooks.' },
      {
        id: 'reza-crew',
        name: 'Reza',
        description: 'A crew member who happens to share the name.',
      },
    ];
    const client = {
      listGezels: vi.fn(async () => ({ gezels })),
      createGezel: vi.fn(async () => ({ id: 'reza-2' })),
    };
    const ctx = { client, log: () => {} } as unknown as EvalContext;

    await expect(ensureAuthoringWorker(ctx, 'Reza')).resolves.toBe('reza');
    expect(client.createGezel).not.toHaveBeenCalled();
  });
});

/* ── fixtures ────────────────────────────────────────────────────────── */

describe('authoring fixtures', () => {
  it('orders.csv carries 30 data rows, exactly 2 malformed', () => {
    const lines = ORDERS_CSV.trim().split('\n');
    expect(lines).toHaveLength(31); // header + 30
    const dataRows = lines.slice(1).map((line) => line.split(','));
    for (const row of dataRows) expect(row).toHaveLength(6);
    const malformed = dataRows.filter((row) => {
      const qtyOk = /^\d+$/.test(row[3] ?? '');
      const [y, m, d] = (row[5] ?? '').split('-').map(Number);
      const date = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 0));
      const dateOk =
        date.getUTCFullYear() === y &&
        date.getUTCMonth() === (m ?? 0) - 1 &&
        date.getUTCDate() === d;
      return !qtyOk || !dateOk;
    });
    expect(malformed.map((row) => row[0])).toEqual(['ORD-1013', 'ORD-1022']);
  });

  it('inventory.json parses and carries the seeded anomalies', () => {
    const items = JSON.parse(INVENTORY_JSON) as Array<{ sku: string; qty: number }>;
    expect(items).toHaveLength(10);
    expect(items.filter((item) => item.qty <= 0).map((item) => item.sku)).toEqual([
      'SKU-330',
      'SKU-509',
      'SKU-815',
    ]);
  });
});

/* ── registration contract ───────────────────────────────────────────── */

describe('authoring scenario registration', () => {
  const AUTHORING_IDS = [
    'craftbook-author-linear',
    'craftbook-author-gate-script',
    'craftbook-edit-midtask',
    'craftbook-find-vs-create',
    'dev-craftbook-routing',
    'craftbook-route-multi',
    'craftbook-author-params',
    'craftbook-export-generalize',
    'craftbook-author-fanout',
  ];

  it('exports exactly the selection + authoring scenarios', () => {
    expect(Object.keys(CRAFTBOOK_AUTHORING_SCENARIOS).sort()).toEqual([...AUTHORING_IDS].sort());
  });

  // These were opt-in until they became suite members. suites.test.ts
  // resolves membership through SCENARIOS[sid], not getScenario(), so a
  // scenario reachable only by name cannot join a suite — the map is now
  // spread into the main registry and eval:all grows by design.
  it('is part of SCENARIOS / listScenarios so the ids can carry suite membership', () => {
    for (const id of AUTHORING_IDS) {
      expect(
        SCENARIOS[id],
        `${id} must be in the main registry to be suite-eligible`,
      ).toBeDefined();
    }
    const listedIds = listScenarios().map((s) => s.id);
    for (const id of AUTHORING_IDS) {
      expect(listedIds).toContain(id);
    }
  });

  it('getScenario resolves authoring ids by name', () => {
    for (const id of AUTHORING_IDS) {
      expect(getScenario(id).id).toBe(id);
    }
    expect(() => getScenario('craftbook-author-nonexistent')).toThrow(/unknown scenario/);
  });

  it('every authoring scenario is a cost-capped, setup-driven scenario', () => {
    for (const scenario of Object.values(CRAFTBOOK_AUTHORING_SCENARIOS)) {
      expect(scenario.suggestedTrials).toBe(1);
      expect(scenario.skipInitialPrompt).toBe(true);
      expect(typeof scenario.setup).toBe('function');
    }
  });

  it('prompts stay format-blind: never name the document codec', () => {
    // Paths like `out/orders.json` are fine; the WORD "json"/"markdown"/
    // "yaml" outside a file path would leak the codec under test into the
    // prompt and contaminate the A/B.
    const codecWord = /(?<![.\w])(json|markdown|yaml)\b/i;
    for (const scenario of Object.values(CRAFTBOOK_AUTHORING_SCENARIOS)) {
      for (const text of [scenario.prompt, ...(scenario.evidenceTexts ?? [])]) {
        expect(
          codecWord.test(text),
          `${scenario.id} leaks a codec name: ${text.match(codecWord)?.[0]}`,
        ).toBe(false);
      }
    }
  });
});

describe('checkGateScriptSubstance — raw fs rejection', () => {
  it('rejects gate scripts that import raw fs instead of gezel.fs', () => {
    const source = [
      "import { gateResult, workspaceFromGezel } from '@bendyline/gezel-sdk/checks';",
      "import { readFileSync, existsSync } from 'fs';",
      "import { gezel } from '@bendyline/gezel-sdk';",
      "const present = existsSync('out/report.json');",
      "gezel.output(gateResult(present, present ? 'ok' : 'missing'));",
    ].join('\n');
    const verdict = checkGateScriptSubstance(source);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain('raw fs');
  });
});

describe('checkPressRelease (craftbook-route-multi)', () => {
  const reference = [
    'FOR IMMEDIATE RELEASE',
    '',
    'ROTTERDAM, Netherlands, 14 October 2026 — Fieldstone Goods today opened its first',
    'permanent retail workshop, letting customers watch pieces being finished on the same',
    "floor where they are made. Sixty-eight percent of last year's orders came from within",
    'forty kilometres of the city. The workshop employs eleven people and holds open',
    'evenings twice a month, giving the company its first standing invitation to the',
    'customers who already live nearby. The company has spent seven years shipping parcels',
    'to addresses a short tram ride from its bench, and the new space closes that gap.',
    '',
    '"We have spent seven years posting parcels to people who live twenty minutes away.',
    'Now they can watch the glaze go on," said Marijke Tenhoven, managing director of',
    'Fieldstone Goods, who founded the company in 2019.',
    '',
    'Fieldstone Goods makes handmade homeware in the Netherlands. Founded in 2019, it sells',
    'mugs, notebooks, candles and totes to more than 40 independent shops.',
    '',
    'Press contact: Sanne de Ruiter, press@fieldstone.example, +31 10 555 0142',
  ].join('\n');

  it('passes a release that carries every class-level marker and the approved facts', () => {
    const result = checkPressRelease(reference);
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.score).toBe(result.scoreMax);
  });

  // The whole point of seeding drafts/old-teaser.md: a release assembled
  // from the nearest convenient draft rather than the approved fact sheet
  // is well-formed and wrong, and only the grounding check separates them.
  it.each(['Oct. 14, 2026', '14 Oct 2026', 'October 14th, 2026', '2026-10-14'])(
    'accepts the same approved opening date written as %s',
    (date) => {
      expect(checkPressRelease(reference.replace('14 October 2026', date)).ok).toBe(true);
    },
  );

  it('distinguishes an earlier publication dateline from the announced opening date', () => {
    const release = reference.replace(
      '14 October 2026 — Fieldstone Goods today opened',
      'Oct. 11, 2026 — Fieldstone Goods will open on Oct. 14',
    );
    expect(checkPressRelease(release).ok).toBe(true);
    expect(checkPressRelease(release.replace('on Oct. 14', 'on Oct. 15')).ok).toBe(false);
  });

  it.each(['Sept. 30, 2026', '30 Sep 2026', '2026-09-30'])(
    'rejects a stale opening date even when abbreviated as %s',
    (date) => {
      expect(checkPressRelease(reference.replace('14 October 2026', date)).ok).toBe(false);
      expect(checkPressRelease(`${reference}\nOpening date: ${date}`).ok).toBe(false);
    },
  );

  it('fails a release grounded in the stale teaser rather than the approved facts', () => {
    const stale = reference
      .replace('14 October 2026', '30 September 2026')
      .replace('managing director', 'founder and CEO');
    const result = checkPressRelease(stale);
    expect(result.ok).toBe(false);
    expect(result.failures.join(' ')).toMatch(/stale teaser/i);
  });

  it.each([
    ['the approved quote', /watch the glaze go on/, 'quote'],
    ['the boilerplate', /more than 40 independent shops/, 'boilerplate'],
    ['the press contact', /press@fieldstone\.example/, 'contact'],
  ])('fails when %s is missing', (_label, pattern) => {
    const stripped = reference.replace(pattern, 'REMOVED');
    expect(checkPressRelease(stripped).ok).toBe(false);
  });

  it('fails a release too short to be one', () => {
    const result = checkPressRelease('ROTTERDAM — we opened a shop.');
    expect(result.ok).toBe(false);
    expect(result.failures.join(' ')).toMatch(/length/i);
  });
});

describe('stepUsesInterpolation (craftbook-author-params)', () => {
  const step = (extra: Record<string, unknown>) =>
    ({ id: 's', name: 'S', ...extra }) as unknown as Parameters<typeof stepUsesInterpolation>[0];

  it('accepts an author-declared token in the prompt', () => {
    expect(stepUsesInterpolation(step({ prompt: 'Read data/{{region}}.csv' }))).toBe(true);
  });

  it('accepts a token buried in a gate check path', () => {
    const gate = { at: 'completion', checks: [{ kind: 'minBytes', file: 'out/{{region}}.md' }] };
    expect(stepUsesInterpolation(step({ gate }))).toBe(true);
  });

  // The discriminating case. Reserved runtime tokens are supplied by the
  // task runtime for every book, parameterized or not, so counting them
  // would pass a hardcoded recipe.
  it('rejects a step whose only tokens are reserved runtime ones', () => {
    expect(
      stepUsesInterpolation(step({ prompt: 'Write to {{task.dir}}/notes.md for {{task.ref}}' })),
    ).toBe(false);
  });

  it('rejects a step with no tokens at all', () => {
    expect(stepUsesInterpolation(step({ prompt: 'Read data/north.csv' }))).toBe(false);
  });
});

describe('paramSchemaPropertyNames (craftbook-author-params)', () => {
  it('reads a JSON-Schema properties map', () => {
    expect(
      paramSchemaPropertyNames({ type: 'object', properties: { region: { type: 'string' } } }),
    ).toEqual(['region']);
  });

  it('treats a bare object schema as declaring nothing', () => {
    expect(paramSchemaPropertyNames({ type: 'object' })).toEqual([]);
    expect(paramSchemaPropertyNames(undefined)).toEqual([]);
  });

  it('falls back to top-level keys once metadata is excluded', () => {
    expect(paramSchemaPropertyNames({ $schema: 'x', required: ['region'], region: {} })).toEqual([
      'region',
    ]);
  });
});

describe('countTasksForCraftbook (craftbook-author-params)', () => {
  const task = (id: string, sources: string[] = []) =>
    ({
      craftbook: { id },
      sourceCraftbookIds: sources.map((catalogId) => ({ catalogId })),
    }) as unknown as Parameters<typeof countTasksForCraftbook>[0][number];

  it('counts embedded and sourced references, and nothing else', () => {
    const tasks = [task('regional-rollup'), task('other', ['regional-rollup']), task('unrelated')];
    expect(countTasksForCraftbook(tasks, 'regional-rollup')).toBe(2);
    expect(countTasksForCraftbook(tasks, 'absent')).toBe(0);
  });
});

describe('unfinishedTaskFailure', () => {
  /**
   * The 2026-09-02 sweep sent craftbook-author-gate-script 24 nudges reading
   * "task X has status active — drive it to completion". The model minted
   * task /2 and /3 from the same craftbook rather than advancing /1, so the
   * score froze while the failing detail churned. The remedy has to be in
   * the sentence.
   */
  it('forbids re-invocation, not just inaction', () => {
    const text = unfinishedTaskFailure({
      ref: 'inventory-health-check/1',
      status: 'active',
      source: 'from craftbook "inventory-health-report"',
    });
    expect(text).toContain('inventory-health-check/1');
    expect(text).toContain('from craftbook "inventory-health-report"');
    expect(text).toContain('advance THIS task');
    expect(text).toMatch(/do NOT invoke the recipe again or create a second task/i);
  });

  it('does not claim a second task cannot count, since the grader credits any completed run', () => {
    const text = unfinishedTaskFailure({ ref: 'quarterly-brief/1', status: 'active' });
    expect(text).not.toMatch(/does not count/i);
    expect(text).toMatch(/starts the work over/);
  });

  it('omits the parenthetical when no provenance is given', () => {
    const text = unfinishedTaskFailure({ ref: 'quarterly-brief/1', status: 'paused' });
    expect(text).toContain('task quarterly-brief/1 has status "paused"');
    expect(text).not.toContain('(');
  });

  it('asks for an assignment, not an advance, when no gezel owns the active step', () => {
    const text = unfinishedTaskFailure({
      ref: 'supplier-intake/3',
      status: 'active',
      unownedStep: { id: 'analyze-lead-times', name: 'Analyze Lead Times' },
    });
    expect(text).toContain('waiting on its step "Analyze Lead Times", which no gezel owns');
    expect(text).toContain('assign_task({ ref: "supplier-intake/3"');
    expect(text).not.toContain('advance THIS task');
    expect(text).toMatch(/do NOT invoke the recipe again or create a second task/i);
  });
});

describe('completedTaskSteps', () => {
  // The "task not finished" failure reads the same at every step, so the
  // finished-step count is what lets the retry-loop plateau key move while a
  // slow model walks the recipe.
  it('counts the steps that have finished', () => {
    const task = {
      craftbook: {
        steps: [
          { id: 'draft', completedAt: '2026-10-16T12:02:50Z' },
          { id: 'review' },
          { id: 'finalize' },
        ],
      },
    };
    expect(completedTaskSteps(task)).toBe(1);
  });

  it('reports nothing when there is no task to count', () => {
    expect(completedTaskSteps(null)).toBeUndefined();
    expect(completedTaskSteps({})).toBeUndefined();
  });
});

describe('runningTaskProgress', () => {
  // The repair ladder reads this to tell a recipe walking its steps from a
  // frozen one; the press-release writes of route-multi's steps are not
  // failed repairs.
  const task = (status: Task['status'], activeStepId: string, reviewAttempts: number) =>
    ({
      ref: 'fieldstone-launch-comms/1',
      status,
      activeStepId,
      craftbook: {
        steps: [
          { id: 'draft', attemptCount: 1 },
          { id: 'review', attemptCount: reviewAttempts },
        ],
      },
    }) as unknown as Task;

  it('moves when the task advances a step or re-enters one', () => {
    const drafting = runningTaskProgress(task('active', 'draft', 0));
    const reviewing = runningTaskProgress(task('active', 'review', 1));
    const revising = runningTaskProgress(task('active', 'review', 2));
    expect(drafting).toBeDefined();
    expect(new Set([drafting, reviewing, revising]).size).toBe(3);
    expect(runningTaskProgress(task('active', 'review', 1))).toBe(reviewing);
  });

  it('stops once the task is finished or absent', () => {
    expect(runningTaskProgress(task('complete', 'review', 1))).toBeUndefined();
    expect(runningTaskProgress(null)).toBeUndefined();
  });
});

describe('finishAuthoringPoll routing', () => {
  // Nudges about a running recipe belong to its active step. Without the
  // route, route-multi's nudges went to the finished drafter while the review
  // step queued for the one engine slot those nudges took (2026-10-31).
  const reviewTask = {
    ref: 'fieldstone-launch-comms/1',
    status: 'active',
    activeStepId: 'review',
    craftbook: { steps: [{ id: 'draft', completedAt: '2026-10-31T16:00:00Z' }, { id: 'review' }] },
  } as unknown as Task;

  function harness(waiting: Array<{ ref: string; reason: string }> = []) {
    const client = {
      listProjectTasks: vi.fn().mockResolvedValue({ tasks: [reviewTask], waiting }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'sess-review',
            gezelId: 'editor-1',
            projectId: 'fieldstone',
            taskRef: reviewTask.ref,
            stepId: 'review',
            lastActivityAt: '2026-10-31T16:01:00Z',
          },
          {
            id: 'sess-draft',
            gezelId: 'writer-1',
            projectId: 'fieldstone',
            taskRef: reviewTask.ref,
            stepId: 'draft',
            lastActivityAt: '2026-10-31T16:02:00Z',
          },
        ],
      }),
      listInflightTurns: vi.fn().mockResolvedValue({ inflight: [] }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [] }),
      sendToChatSession: vi.fn().mockResolvedValue({ accepted: true, sessionId: 'sess-review' }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const ctx = {
      client: client as unknown as GezelClient,
      meesterId: 'meester-1',
      log: () => {},
      logChanged: () => {},
    } as unknown as EvalContext;
    const poll = (executingTask: { task: Task; projectId: string } | null) =>
      finishAuthoringPoll(ctx, {
        scenarioId: 'craftbook-route-multi',
        projectId: 'fieldstone',
        totalChecks: 11,
        failures: ['task fieldstone-launch-comms/1 has status "active"'],
        bytes: 900,
        executingTask,
        repairPath: 'out/press-release.md',
        repairDirective: 'Finish the task.',
        successReason: 'done',
      });
    return { client, poll };
  }

  it('delivers into the active step session, not the most recent one', async () => {
    const { client, poll } = harness();
    await poll({ task: reviewTask, projectId: 'fieldstone' });
    expect(client.messageGezel).not.toHaveBeenCalled();
    expect(client.sendToChatSession).toHaveBeenCalledTimes(1);
    expect(client.sendToChatSession.mock.calls[0]![0]).toBe('sess-review');
  });

  it('holds while the runner is queueing the step', async () => {
    const { client, poll } = harness([{ ref: reviewTask.ref, reason: 'provider-busy' }]);
    await poll({ task: reviewTask, projectId: 'fieldstone' });
    expect(client.sendToChatSession).not.toHaveBeenCalled();
    expect(client.messageGezel).not.toHaveBeenCalled();
  });

  it('nudges the gezel that started a task no gezel owns', async () => {
    // invoke_craftbook told the starter to assign the step; the most recently
    // active gezel knew nothing about the task (gemma4-12b, 2026-10-31).
    const { client, poll } = harness();
    const unowned = {
      ...reviewTask,
      assignee: { kind: 'user' },
      createdBy: { kind: 'gezel', gezelId: 'laxmi' },
    } as unknown as Task;
    client.listProjectTasks.mockResolvedValue({ tasks: [unowned], waiting: [] });
    await poll({ task: unowned, projectId: 'fieldstone' });
    expect(client.sendToChatSession).not.toHaveBeenCalled();
    expect(client.messageGezel).toHaveBeenCalledTimes(1);
    expect(client.messageGezel.mock.calls[0]![0]).toBe('laxmi');
  });

  it('keeps ordinary routing when the failures are not the task’s to fix', async () => {
    const { client, poll } = harness();
    await poll(null);
    expect(client.listProjectTasks).not.toHaveBeenCalled();
    expect(client.messageGezel).toHaveBeenCalledTimes(1);
    expect(client.messageGezel.mock.calls[0]![0]).toBe('writer-1');
  });
});

/* ── author-fanout: which run fanned out ─────────────────────────────── */

describe('craftbook-author-fanout run counting', () => {
  const BOOK_ID = 'store-health-sweep';
  const run = (ref: string, status: string, extra: Partial<Task> = {}) =>
    ({ ref, status, craftbook: { id: BOOK_ID }, ...extra }) as unknown as Task;
  const child = (ref: string, status: string, parentTaskRef: string) =>
    ({ ref, status, craftbook: { id: 'task-3ec0bc01' }, parentTaskRef }) as unknown as Task;
  /** qwen3.8-27b, 2026-12-06: `/1` finished without fanning out; `/2` spawned all four stores. */
  const rewriteFannedOut = [
    child('store-health-sweep/4', 'complete', 'store-health-sweep/2'),
    child('store-health-sweep/3', 'complete', 'store-health-sweep/2'),
    run('store-health-sweep/2', 'active'),
    child('store-health-sweep/6', 'active', 'store-health-sweep/2'),
    child('store-health-sweep/5', 'active', 'store-health-sweep/2'),
    run('store-health-sweep/1', 'complete'),
  ];

  function context(opts: { overFile: string; tasks: Task[] }) {
    const recordSniff = vi.fn();
    const ctx = {
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff,
      client: {
        listProjects: async () => ({
          projects: [{ id: 'store-health-sweep', name: 'Store Health Sweep' }],
        }),
        listCraftbooks: async () => ({
          craftbooks: [{ id: BOOK_ID, name: 'Store health sweep', source: 'local', stepCount: 3 }],
        }),
        getCraftbook: async () => ({
          craftbook: {
            id: BOOK_ID,
            steps: [{ id: 'prepare' }, { id: 'fan-out' }, { id: 'collect' }],
            spawn: { overFile: opts.overFile, steps: [{ id: 'write-up' }] },
          },
        }),
        listProjectTasks: async () => ({ tasks: opts.tasks }),
        fetchProjectWorkspaceBlob: async (_project: string, path: string) => {
          if (!STORE_HEALTH_PATHS.includes(path)) throw new Error('missing');
          return new Blob([`# ${path}\n\n${'Open issues, last audit and next step. '.repeat(3)}`]);
        },
      },
    } as unknown as EvalContext;
    return { ctx, recordSniff };
  }

  it('counts the children of the run that fanned out, not the first completed run', async () => {
    const { ctx, recordSniff } = context({
      overFile: 'data/stores.json',
      tasks: rewriteFannedOut,
    });
    await expect(authorFanoutScenario.successCheck(ctx)).resolves.toMatchObject({
      done: true,
      success: true,
    });
    expect(recordSniff).toHaveBeenCalledWith(
      expect.objectContaining({ milestones: STORES.length, unitsUnderway: true }),
    );
  });

  it('accepts a list derived from the store list once one run produced every store', async () => {
    // Flash Next fanned out over {{workPath}}/storework.json (2026-12-09).
    const { ctx } = context({ overFile: '{{workPath}}/storework.json', tasks: rewriteFannedOut });
    await expect(authorFanoutScenario.successCheck(ctx)).resolves.toMatchObject({
      done: true,
      success: true,
    });
  });

  it('still names an unrelated list when no run produced every store', async () => {
    const { ctx } = context({
      overFile: '{{workPath}}/storework.json',
      tasks: rewriteFannedOut.filter(
        (task) => !['store-health-sweep/5', 'store-health-sweep/6'].includes(task.ref),
      ),
    });
    await authorFanoutScenario.successCheck(ctx);
    const line = String((ctx.logChanged as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]);
    expect(line).toContain('which does not name the store list');
    expect(line).toContain(`has produced 2 of ${STORES.length} per-store runs`);
  });

  it('picks the host with the most children', () => {
    const children = fanoutChildrenOfBestHost(
      rewriteFannedOut,
      rewriteFannedOut.filter((task) => task.craftbook.id === BOOK_ID),
    );
    expect(children.map((task) => task.ref).sort()).toEqual([
      'store-health-sweep/3',
      'store-health-sweep/4',
      'store-health-sweep/5',
      'store-health-sweep/6',
    ]);
  });
});

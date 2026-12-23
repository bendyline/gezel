import { createHash } from 'node:crypto';
import type { GateAttemptRecord } from '@bendyline/gezel';
import {
  isGateSurgicalEditTurn,
  isImmediateFileWriteTurn,
  isScenarioFileRepairTurn,
} from '@bendyline/gezel-inference/internal/providers/llama-cpp/provider';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GATE_ATTEMPT_TRAIL_CAP,
  appendGateAttempt,
  buildPlateauDiagnosisNote,
  buildProgressExhaustionNote,
  buildProgressPreamble,
  buildStageOneNudge,
  buildStageTwoNudge,
  deliverableMissingInVerdict,
  deliverableSurface,
  escalationDisabled,
  gateFailureSignature,
  gateRemaining,
  plateauScore,
  stageForPlateau,
  withMissingDeliverableHint,
} from './gate-escalation.js';
import type { GateCheckOutcome } from './gate-eval.js';

const outcome = (label: string, ok: boolean, detail = 'detail text'): GateCheckOutcome => ({
  kind: 'contains',
  label,
  ok,
  detail,
});

const coverage: GateCheckOutcome = {
  kind: 'corpusCoverage',
  label: 'corpusCoverage pr-review-coverage.json',
  ok: false,
  detail: 'reviewed 25 path(s), but the connector corpus contains 68.',
};

const trailEntry = (signatureHash: string, attempt = 1): GateAttemptRecord => ({
  at: '2026-07-06T12:00:00.000Z',
  attempt,
  signatureHash,
  messageFingerprint: 'fp',
});

const WRITE_FILE_TOOL = [
  {
    type: 'function' as const,
    function: { name: 'write_file', description: 'Write a file.', parameters: {} },
  },
];

describe('gateFailureSignature', () => {
  it('is stable across detail-prose drift and check order', () => {
    const a = gateFailureSignature(
      [
        outcome('contains report.md /Total/', false, 'missing — 100 bytes'),
        outcome('minBytes report.md', false),
      ],
      [],
    );
    const b = gateFailureSignature(
      [
        outcome('minBytes report.md', false, 'is 4012 bytes, need 5000'),
        outcome('contains report.md /Total/', false, 'missing — 240 bytes'),
      ],
      [],
    );
    expect(a).toBe(b);
  });

  it('changes when a check clears and covers script rejects', () => {
    const both = gateFailureSignature(
      [outcome('contains report.md /Total/', false), outcome('minBytes report.md', false)],
      [],
    );
    const one = gateFailureSignature([outcome('contains report.md /Total/', false)], []);
    expect(both).not.toBe(one);
    const script = gateFailureSignature(undefined, [
      { scriptName: 'checkTone', decision: 'reject' },
    ]);
    expect(script).not.toBe(one);
    expect(script).toBe(
      gateFailureSignature([], [{ scriptName: 'checkTone', decision: 'reject' }]),
    );
  });

  it('ignores passing checks', () => {
    const withPass = gateFailureSignature(
      [outcome('minBytes report.md', true), outcome('contains report.md /Total/', false)],
      [],
    );
    const withoutPass = gateFailureSignature([outcome('contains report.md /Total/', false)], []);
    expect(withPass).toBe(withoutPass);
  });

  // The Pull Request Review shape: one coverage check that a bounded batch
  // loop fails once per batch while genuinely converging.
  it('changes when the outstanding count falls under an unmoved failing check', () => {
    const at = (remaining: number) => gateFailureSignature([{ ...coverage, remaining }], []);
    expect(at(43)).not.toBe(at(18));
    expect(at(18)).toBe(at(18));
    // A count that regresses is not the same state as one that fell to it.
    expect(at(43)).not.toBe(at(68));
  });

  it('leaves count-free checks byte-identical to the legacy signature', () => {
    const legacy = gateFailureSignature([outcome('contains report.md /Total/', false)], []);
    expect(legacy).toBe(
      createHash('sha256').update('contains report.md /Total/').digest('hex').slice(0, 16),
    );
  });
});

describe('gateRemaining', () => {
  it('sums only failing checks that report a count', () => {
    expect(gateRemaining(undefined)).toBeUndefined();
    expect(gateRemaining([outcome('contains report.md /Total/', false)])).toBeUndefined();
    expect(gateRemaining([{ ...coverage, remaining: 18 }])).toBe(18);
    expect(
      gateRemaining([{ ...coverage, remaining: 18 }, outcome('minBytes report.md', false)]),
    ).toBe(18);
    // A cleared coverage check contributes nothing, even at remaining 0.
    expect(gateRemaining([{ ...coverage, ok: true, remaining: 0 }])).toBeUndefined();
  });
});

describe('buildProgressPreamble', () => {
  it('reports what moved and tells the assignee to continue', () => {
    const text = buildProgressPreamble({ previousRemaining: 43, remaining: 18 });
    expect(text).toContain('25 more item(s) covered');
    expect(text).toContain('18 still outstanding');
    expect(text).toMatch(/do NOT restart/);
  });

  it('carries no marker that clamps a llama-cpp turn', () => {
    const text = buildProgressPreamble({ previousRemaining: 43, remaining: 18 });
    expect(text).not.toContain('GATE_TARGETED_EDIT:');
    expect(text).not.toContain('GATE_FULL_REWRITE:');
    expect(isImmediateFileWriteTurn(text, WRITE_FILE_TOOL)).toBe(false);
    expect(isGateSurgicalEditTurn(text, WRITE_FILE_TOOL)).toBe(false);
  });
});

describe('buildProgressExhaustionNote', () => {
  const note = () =>
    buildProgressExhaustionNote({
      stepName: 'Review the next changed-file batch',
      stepId: 'scan',
      passes: 24,
      remaining: 40,
      lastMessage: 'coverage.json: reviewed 160 path(s), but the corpus contains 200.',
    });

  it('names throughput as the problem, not a stuck deliverable', () => {
    const text = note();
    expect(text).toContain('advanced on all 24 of its passes');
    expect(text).toContain('40 item(s) are still outstanding');
    expect(text).toContain('throughput problem');
    expect(text).toContain('batch size');
  });

  it('never claims the plateau note’s "without progress"', () => {
    expect(note()).not.toContain('without progress');
    expect(
      buildPlateauDiagnosisNote({
        stepName: 'Build',
        stepId: 'build',
        trail: [
          {
            at: '2026-07-06T12:00:00.000Z',
            attempt: 1,
            signatureHash: 's',
            messageFingerprint: 'f',
          },
        ],
        lastMessage: 'nope',
      }),
    ).toContain('without progress');
  });
});

describe('plateauScore + stageForPlateau', () => {
  it('counts the trailing run including the current attempt', () => {
    expect(plateauScore(undefined, 'sig-a')).toBe(1);
    expect(plateauScore([trailEntry('sig-a')], 'sig-a')).toBe(2);
    expect(plateauScore([trailEntry('sig-b'), trailEntry('sig-a')], 'sig-a')).toBe(2);
    expect(plateauScore([trailEntry('sig-a'), trailEntry('sig-a')], 'sig-a')).toBe(3);
    // A signature change mid-trail breaks the run.
    expect(plateauScore([trailEntry('sig-a'), trailEntry('sig-b')], 'sig-a')).toBe(1);
  });

  it('maps scores to stages', () => {
    expect(stageForPlateau(1)).toBe(0);
    expect(stageForPlateau(2)).toBe(1);
    expect(stageForPlateau(3)).toBe(2);
    expect(stageForPlateau(4)).toBe(3);
    expect(stageForPlateau(7)).toBe(3);
  });
});

describe('appendGateAttempt', () => {
  it('caps the trail at the rolling window', () => {
    let trail: GateAttemptRecord[] = [];
    for (let i = 1; i <= GATE_ATTEMPT_TRAIL_CAP + 3; i++) {
      trail = appendGateAttempt(trail, trailEntry('sig', i));
    }
    expect(trail).toHaveLength(GATE_ATTEMPT_TRAIL_CAP);
    expect(trail[0]?.attempt).toBe(4);
    expect(trail.at(-1)?.attempt).toBe(GATE_ATTEMPT_TRAIL_CAP + 3);
  });
});

describe('escalation nudges vs llama-cpp turn-mode matchers', () => {
  const bullets = '- index.html failed the html-game check: no render surface';

  it.each([
    '- Acceptance checks for `src/worker.py` failed: missing retry handling.',
    '- Tests are still failing in `src/worker.py`; fix the regression.',
  ])('preserves both escalation strategies with repair-shaped verdicts: %s', (failingBullets) => {
    const repairTools = [
      ...WRITE_FILE_TOOL,
      {
        type: 'function' as const,
        function: { name: 'replace_in_file', description: 'Edit.', parameters: {} },
      },
    ];
    const stage1 = buildStageOneNudge({ file: 'src/worker.py', failingBullets, frozen: false });
    const stage2 = buildStageTwoNudge({ file: 'src/worker.py', failingBullets, repeats: 3 });
    // Scheduler delivery can put ordinary assignment context before the marker.
    for (const prefix of ['', "You're still assigned the implementation step.\n\n"]) {
      expect(isScenarioFileRepairTurn(prefix + stage1, repairTools)).toBe(false);
      expect(isScenarioFileRepairTurn(prefix + stage2, repairTools)).toBe(false);
      expect(isGateSurgicalEditTurn(prefix + stage1, repairTools)).toBe(true);
      expect(isImmediateFileWriteTurn(prefix + stage1, repairTools)).toBe(false);
      expect(isGateSurgicalEditTurn(prefix + stage2, repairTools)).toBe(false);
      expect(isImmediateFileWriteTurn(prefix + stage2, repairTools)).toBe(true);
    }
  });

  it('stage 2 TRIPS immediate-write mode; stage 1 does NOT', () => {
    const stage2 = buildStageTwoNudge({ file: 'index.html', failingBullets: bullets, repeats: 3 });
    expect(isImmediateFileWriteTurn(stage2, WRITE_FILE_TOOL)).toBe(true);

    const stage1Frozen = buildStageOneNudge({
      file: 'index.html',
      failingBullets: bullets,
      frozen: true,
    });
    const stage1Churn = buildStageOneNudge({
      file: 'index.html',
      failingBullets: bullets,
      frozen: false,
    });
    expect(isImmediateFileWriteTurn(stage1Frozen, WRITE_FILE_TOOL)).toBe(false);
    expect(isImmediateFileWriteTurn(stage1Churn, WRITE_FILE_TOOL)).toBe(false);
  });

  it('neither stage matches the scenario-repair prompt matcher', () => {
    const stage1 = buildStageOneNudge({
      file: 'index.html',
      failingBullets: bullets,
      frozen: true,
    });
    const stage2 = buildStageTwoNudge({ file: 'index.html', failingBullets: bullets, repeats: 3 });
    const repairTools = [
      ...WRITE_FILE_TOOL,
      {
        type: 'function' as const,
        function: { name: 'replace_in_file', description: 'Edit.', parameters: {} },
      },
    ];
    expect(isScenarioFileRepairTurn(stage1, repairTools)).toBe(false);
    expect(isScenarioFileRepairTurn(stage2, repairTools)).toBe(false);
  });

  it('stage texts carry the marker, the file, and the bullets', () => {
    const stage2 = buildStageTwoNudge({ file: 'app.js', failingBullets: bullets, repeats: 3 });
    expect(stage2).toContain('GATE_FULL_REWRITE');
    expect(stage2).toContain('app.js');
    expect(stage2).toContain(bullets);
    const stage1 = buildStageOneNudge({ file: 'app.js', failingBullets: bullets, frozen: true });
    expect(stage1).toContain('GATE_TARGETED_EDIT:');
    expect(stage1).toContain('resubmitting unchanged content cannot pass');
    expect(stage1).toContain(bullets);
  });

  it('stage 1 TRIPS the gate-surgical-edit mode; stage 2 does NOT', () => {
    const patchTools = [
      {
        type: 'function' as const,
        function: { name: 'replace_in_file', description: 'Edit.', parameters: {} },
      },
      {
        type: 'function' as const,
        function: { name: 'replace_lines', description: 'Edit lines.', parameters: {} },
      },
      ...WRITE_FILE_TOOL,
    ];
    const stage1Frozen = buildStageOneNudge({
      file: 'index.html',
      failingBullets: bullets,
      frozen: true,
    });
    const stage1Churn = buildStageOneNudge({
      file: 'index.html',
      failingBullets: bullets,
      frozen: false,
    });
    expect(isGateSurgicalEditTurn(stage1Frozen, patchTools)).toBe(true);
    expect(isGateSurgicalEditTurn(stage1Churn, patchTools)).toBe(true);
    // No patch tool on the surface → the mode stays off (prompt-only steer).
    expect(isGateSurgicalEditTurn(stage1Frozen, WRITE_FILE_TOOL)).toBe(false);

    const stage2 = buildStageTwoNudge({ file: 'index.html', failingBullets: bullets, repeats: 3 });
    expect(isGateSurgicalEditTurn(stage2, patchTools)).toBe(false);

    // A scenario-check-shaped prompt containing the marker loses to
    // scenario-repair — the structural exclusion, not chain order.
    const scenarioShaped = `[scenario check] I looked at \`index.html\` and the success criteria aren't met yet.\n${stage1Frozen}`;
    expect(isGateSurgicalEditTurn(scenarioShaped, patchTools)).toBe(false);
  });
});

describe('stage one for a saved report', () => {
  const report = {
    file: 'tasks/3/report.md',
    failingBullets: '- tasks/3/report.md: the Risks section is empty.',
    frozen: false,
    surface: 'artifact' as const,
  };

  it('asks for a change to the named section when the step can make one', () => {
    const nudge = buildStageOneNudge({ ...report, artifactEdit: true });
    expect(nudge).toContain('change only the section the check names with replace_in_artifact');
    expect(nudge).not.toContain('write_artifact');
    expect(buildStageOneNudge(report)).toContain('save it back with write_artifact');
  });

  it('is not taken for a workspace patch turn, which would hide the artifact editor', () => {
    const tools = ['replace_in_file', 'write_file', 'replace_in_artifact'].map((name) => ({
      type: 'function' as const,
      function: { name, description: name, parameters: {} },
    }));
    const nudge = buildStageOneNudge({ ...report, artifactEdit: true });
    expect(isGateSurgicalEditTurn(nudge, tools)).toBe(false);
  });
});

describe('note-surface escalation nudges', () => {
  const bullets =
    '- The task notes do not yet contain /##\\s*Scope\\s*[—-]\\s*PR\\s*#46/ — write the required note (use write_task_note) before advancing.';

  it('does not infer what an opaque script gate reads', () => {
    expect(
      deliverableSurface({
        checks: [],
        scripts: [{ name: 'checkTaskNoteContains', inputs: { pattern: '## Scope' } }],
      }),
    ).toBe('script');
    // A gate that names a file is still judged by that file, script or not.
    expect(
      deliverableSurface({
        checks: [{ kind: 'minBytes', file: 'report.md', bytes: 10 }],
        scripts: [{ name: 'checkTaskNoteContains' }],
      }),
    ).toBe('workspace');
    expect(
      deliverableSurface({ checks: [{ kind: 'minBytes', file: 'r.md', artifact: true }] }),
    ).toBe('artifact');
    // Mixed gates keep workspace wording — the half the model must repair
    // may well be the workspace half.
    expect(
      deliverableSurface({
        checks: [
          { kind: 'minBytes', file: 'r.md', artifact: true },
          { kind: 'minBytes', file: 'index.html' },
        ],
      }),
    ).toBe('workspace');
    // An explicit deliverable still wins outright, and no gate at all is
    // the byte-stable legacy default.
    expect(
      deliverableSurface({
        advanceWhen: { file: 'r.md', artifact: true },
        checks: [{ kind: 'minBytes', file: 'index.html' }],
      }),
    ).toBe('artifact');
    expect(deliverableSurface({})).toBe('workspace');
  });

  it('keeps a script-only repair target opaque even with a passing deliverable', () => {
    // Pull Request Review's `scope` gate: the batch file passes every
    // time, the note script is the only thing rejecting. Reading
    // `advanceWhen` alone aimed both stage directives at the one file the
    // step forbids rewriting.
    expect(
      deliverableSurface({
        advanceWhen: { file: 'tasks/32/pr-review/batches.json', artifact: true },
        scripts: [{ name: 'checkTaskNoteContains' }],
        failedChecks: ['script:checkTaskNoteContains'],
      }),
    ).toBe('script');
    // A failing declarative check anywhere in the set keeps the file
    // wording — that half is a real file the model has to repair.
    expect(
      deliverableSurface({
        advanceWhen: { file: 'r.md', artifact: true },
        scripts: [{ name: 'checkTaskNoteContains' }],
        failedChecks: ['minBytes r.md', 'script:checkTaskNoteContains'],
      }),
    ).toBe('artifact');
    // An empty failing set carries no signal; fall through to the old rules.
    expect(deliverableSurface({ advanceWhen: { file: 'index.html' }, failedChecks: [] })).toBe(
      'workspace',
    );
  });

  it('stage 1 claims no file, names write_task_note, and never names a patch tool', () => {
    const stage1 = buildStageOneNudge({ failingBullets: bullets, frozen: false, surface: 'note' });
    expect(stage1).toContain('GATE_TARGETED_EDIT:');
    expect(stage1).toContain('write_task_note');
    expect(stage1).toContain(bullets);
    // The workspace/artifact opener asserts the deliverable EXISTS. There
    // is no file here, so that claim would be a fabrication — and the
    // wild-caught rendering read "The file the deliverable EXISTS".
    expect(stage1).not.toContain('EXISTS');
    expect(stage1).not.toContain('the deliverable');
    expect(stage1).not.toContain('replace_in_file');
    expect(stage1).not.toContain('write_file');
  });

  it('steers a stuck reviewer to escalate rather than reshape the note to match the checker', () => {
    // Ayza cleared this gate by writing the literal `{{number}}` template
    // token into the task's permanent audit trail. Passing a broken gate
    // is worse than pausing on it.
    const frozen = buildStageOneNudge({ failingBullets: bullets, frozen: true, surface: 'note' });
    expect(frozen).toContain('escalate to the task owner');
    expect(frozen).toContain('reposting unchanged content cannot pass');
  });

  it('does not clamp the turn to patch-only tools', () => {
    // The patch clamp strips write_task_note, so a note-surface stage 1
    // that tripped it could never be repaired — the same trap the
    // artifact surface already escapes.
    const patchTools = [
      {
        type: 'function' as const,
        function: { name: 'replace_in_file', description: 'Edit.', parameters: {} },
      },
      ...WRITE_FILE_TOOL,
    ];
    const stage1 = buildStageOneNudge({ failingBullets: bullets, frozen: false, surface: 'note' });
    expect(isGateSurgicalEditTurn(stage1, patchTools)).toBe(false);
    expect(isImmediateFileWriteTurn(stage1, WRITE_FILE_TOOL)).toBe(false);
  });
});

describe('opaque script gate repair', () => {
  it('preserves artifact repair instructions without inventing a task-note target or a tool clamp', () => {
    const message =
      'Report claims c1 and c2 need independent citations. Repair with read_artifact and write_artifact.';
    const nudge = buildStageOneNudge({ failingBullets: message, frozen: false, surface: 'script' });
    expect(nudge).toContain(message);
    expect(nudge).toContain('GATE_SCRIPT_REPAIR:');
    expect(nudge).not.toContain('This gate reads the task record');
    expect(nudge).not.toContain('write_task_note');
    expect(nudge).not.toContain('EXISTS');
    expect(isGateSurgicalEditTurn(nudge, WRITE_FILE_TOOL)).toBe(false);
    expect(isImmediateFileWriteTurn(nudge, WRITE_FILE_TOOL)).toBe(false);
  });
});

describe('artifact-surface escalation nudges', () => {
  const bullets = '- reports/audit.md is 40 bytes, need ≥ 120';

  it('stage 2 names write_artifact and never write_file', () => {
    const stage2 = buildStageTwoNudge({
      file: 'reports/audit.md',
      failingBullets: bullets,
      repeats: 3,
      surface: 'artifact',
    });
    expect(stage2).toContain('GATE_FULL_REWRITE');
    expect(stage2).toContain('write_artifact({ path: "reports/audit.md"');
    expect(stage2).not.toContain('write_file');
    // The write_file-only immediate-write clamp must NOT trip — the drawer
    // deliverable is written with write_artifact, which that clamp strips.
    expect(isImmediateFileWriteTurn(stage2, WRITE_FILE_TOOL)).toBe(false);
  });

  it('stage 1 steers to read_artifact + write_artifact instead of replace_in_file', () => {
    const stage1 = buildStageOneNudge({
      file: 'reports/audit.md',
      failingBullets: bullets,
      frozen: true,
      surface: 'artifact',
    });
    expect(stage1).toContain('GATE_TARGETED_EDIT:');
    expect(stage1).toContain('write_artifact');
    expect(stage1).toContain('read_artifact');
    expect(stage1).not.toContain('replace_in_file');
    // The patch-tools-only surgical-edit clamp must NOT trip for a drawer
    // deliverable even when patch tools are on the surface.
    const patchTools = [
      {
        type: 'function' as const,
        function: { name: 'replace_in_file', description: 'Edit.', parameters: {} },
      },
      ...WRITE_FILE_TOOL,
    ];
    expect(isGateSurgicalEditTurn(stage1, patchTools)).toBe(false);
  });

  it('the default surface stays byte-identical to the legacy workspace wording', () => {
    const explicit = buildStageTwoNudge({
      file: 'index.html',
      failingBullets: bullets,
      repeats: 3,
      surface: 'workspace',
    });
    const legacy = buildStageTwoNudge({ file: 'index.html', failingBullets: bullets, repeats: 3 });
    expect(explicit).toBe(legacy);
    expect(legacy).toContain('write_file({ path: "index.html"');
  });
});

describe('read-evidence escalation nudges', () => {
  const bullets = '- Batch 1: 1/1 records lack full read evidence. Read data/pr/files/001.md';

  it('classifies corpus read receipts separately from file deliverables', () => {
    expect(
      deliverableSurface({
        checks: [{ kind: 'corpusReadEvidence', batchesFile: 'batches.json' }],
        failedChecks: ['corpusReadEvidence batches.json batch=1'],
      }),
    ).toBe('evidence');
    expect(
      deliverableSurface({
        checks: [{ kind: 'artifactReadEvidence', paths: '["source.json"]' }],
        failedChecks: ['artifactReadEvidence ["source.json"]'],
      }),
    ).toBe('evidence');
    expect(
      deliverableSurface({
        failedChecks: [
          'artifactReadEvidence ["source.json"]',
          'corpusReadEvidence batches.json batch=1',
        ],
      }),
    ).toBe('evidence');
  });

  it('asks for the exact read without triggering edit or rewrite clamps', () => {
    const nudge = buildStageOneNudge({
      failingBullets: bullets,
      frozen: false,
      surface: 'evidence',
    });
    expect(nudge).toContain('GATE_EVIDENCE_REQUIRED:');
    expect(nudge).toContain('available artifact-reading tools');
    expect(nudge).toContain("step's completion procedure");
    expect(nudge).not.toContain('advance_task_step');
    expect(nudge).not.toContain('GATE_TARGETED_EDIT:');
    expect(nudge).not.toContain('replace_in_file');
    expect(nudge).not.toContain('write_artifact');
  });
});

describe('buildPlateauDiagnosisNote', () => {
  it('lists the trail with frozen markers and the last verdict', () => {
    const note = buildPlateauDiagnosisNote({
      stepName: 'Build',
      stepId: 'step-build',
      trail: [
        { ...trailEntry('s', 1), failedChecks: ['contains report.md /Total/'] },
        { ...trailEntry('s', 2), frozen: true, failedChecks: ['contains report.md /Total/'] },
      ],
      lastMessage: '- report.md is missing required content /Total/',
    });
    expect(note).toContain('# Gate plateau — paused for help');
    expect(note).toContain('attempt 1');
    expect(note).toContain('content unchanged (frozen resubmit)');
    expect(note).toContain('- report.md is missing required content /Total/');
    expect(note).toContain('set the task active again');
  });
});

describe('escalationDisabled', () => {
  afterEach(() => {
    delete process.env.GEZEL_DISABLE_GATE_ESCALATION;
  });
  it('reads the kill-switch env', () => {
    expect(escalationDisabled()).toBe(false);
    process.env.GEZEL_DISABLE_GATE_ESCALATION = '1';
    expect(escalationDisabled()).toBe(true);
  });
});

describe('buildStageOneNudge for a deliverable the gate cannot find', () => {
  const bullets =
    '- tasks/1/sites.md is 0 bytes, need >= 500\n- tasks/1/sites.md not found (needed for the nonempty check)\n- tasks/1/sites.md not found';

  it('says the artifact does not exist instead of claiming it EXISTS', () => {
    const nudge = buildStageOneNudge({
      file: 'tasks/1/sites.md',
      failingBullets: bullets,
      frozen: false,
      surface: 'artifact',
    });
    expect(nudge.startsWith('GATE_TARGETED_EDIT:')).toBe(true);
    expect(nudge).toContain('does NOT exist yet');
    expect(nudge).toContain('artifacts drawer');
    expect(nudge).toContain('write_artifact');
    expect(nudge).not.toContain('EXISTS but fails');
    expect(nudge).not.toContain('read the artifact with read_artifact');
  });

  it('names write_file for a missing workspace file', () => {
    const nudge = buildStageOneNudge({
      file: 'tasks/1/sites.md',
      failingBullets: bullets,
      frozen: true,
      surface: 'workspace',
    });
    expect(nudge).toContain('does NOT exist yet');
    expect(nudge).toContain('write_file');
    expect(nudge).not.toContain('replace_in_file');
  });

  it('keeps the EXISTS wording when the verdict is about content, not absence', () => {
    const nudge = buildStageOneNudge({
      file: 'tasks/1/sites.md',
      failingBullets: '- tasks/1/sites.md has 1 recognizable citation(s), need >= 2',
      frozen: false,
      surface: 'artifact',
    });
    expect(nudge).toContain('EXISTS but fails');
    expect(deliverableMissingInVerdict('tasks/1/sites.md', bullets)).toBe(true);
    expect(deliverableMissingInVerdict('other.md', bullets)).toBe(false);
  });
});

describe('withMissingDeliverableHint', () => {
  const verdict =
    '- tasks/1/scope.md is 0 bytes, need >= 120\n- tasks/1/scope.md not found (needed for the nonempty check)';

  it('tells a first-time artifact miss which drawer and which writer', () => {
    const out = withMissingDeliverableHint(verdict, 'tasks/1/scope.md', 'artifact');
    expect(out.startsWith(verdict)).toBe(true);
    expect(out).toContain('artifacts drawer');
    expect(out).toContain('write_artifact');
    expect(out).toContain('reading the path cannot create it');
  });

  it('names write_file for a workspace deliverable', () => {
    const out = withMissingDeliverableHint(verdict, 'tasks/1/scope.md', 'workspace');
    expect(out).toContain('write_file');
    expect(out).not.toContain('write_artifact');
  });

  it('leaves content failures, notes and unknown files alone', () => {
    const content = '- tasks/1/scope.md has 1 recognizable citation(s), need >= 2';
    expect(withMissingDeliverableHint(content, 'tasks/1/scope.md', 'artifact')).toBe(content);
    expect(withMissingDeliverableHint(verdict, 'tasks/1/scope.md', 'note')).toBe(verdict);
    expect(withMissingDeliverableHint(verdict, undefined, 'artifact')).toBe(verdict);
  });
});

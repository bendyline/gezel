import { describe, expect, it, vi } from 'vitest';
import type { MockServicesRuntime } from '../mock/mock-server.ts';
import { EXTERNAL_HARNESS_STATE_KEY } from '../strategy/pi-harness.ts';
import type { EvalContext } from '../types.ts';
import {
  CRAFTBOOK_STEP_MILESTONE_CAP,
  RUNNING_WORKFLOW_GRACE_POLLS,
  craftbookEvalMissionObjectives,
  craftbookEvalProjectAbout,
  craftbookMissingDeliverableRepairDirective,
  craftbookScenarioFromSpec,
  craftbookStepMilestones,
  evaluateHistoryExpectations,
  evaluateUnchangedFixtures,
  outsideToolProjectAbout,
  prioritizeRepairFailures,
  repairDeliverableForFailures,
  staleNoWriteTargetIsFailing,
} from './scenario.ts';
import type { CraftbookEvalSpec } from './types.ts';

it('requires both a working local voice and independent recognition for a narrated deliverable', () => {
  const spec = directWorkerSpec();
  spec.success.deliverables = [
    {
      path: 'playlist.json',
      kind: 'json',
      checks: [
        {
          kind: 'narratedSources',
          file: 'playlist.json',
          voice: 'af_heart',
          sources: [{ path: 'welcome.md', phrases: ['welcome back'] }],
        },
      ],
    },
  ];
  expect(craftbookScenarioFromSpec(spec)).toMatchObject({
    requiresSpeechRecognition: true,
    requiresSpeechSynthesis: true,
  });
});

it('offers the local OCR model for supplied drawer images and skips hidden grader images', () => {
  const spec = directWorkerSpec();
  spec.requiredMediaToolsets = ['builtin.images'];
  const image = {
    path: 'scans/one.png',
    surface: 'artifact' as const,
    mimeType: 'image/png',
    contentBase64: 'AQ==',
    content: '',
  };
  spec.setup!.files = [image];
  expect(craftbookScenarioFromSpec(spec).usesImageRecognition).toBe(true);
  spec.setup!.files = [{ ...image, modelInput: false }];
  expect(craftbookScenarioFromSpec(spec).usesImageRecognition).toBeUndefined();
  spec.setup!.files = [{ ...image, surface: 'harness' }];
  expect(craftbookScenarioFromSpec(spec).usesImageRecognition).toBeUndefined();
});

it('opens supplied photos and documents on the declared surface during setup and repair', () => {
  const spec = directWorkerSpec();
  spec.setup!.files = [
    { path: 'source/brief.md', content: 'instructions' },
    { path: 'source/scan.png', content: '', contentBase64: 'AP8B', surface: 'artifact' },
    { path: 'source/letter.pdf', content: '', contentBase64: 'AP8C' },
    { path: 'grader.png', content: '', contentBase64: 'AP8C', modelInput: false },
  ];
  for (const message of [
    craftbookEvalProjectAbout(spec),
    craftbookMissingDeliverableRepairDirective(spec),
  ]) {
    expect(message).toContain('read_file({ path: "source/brief.md" })');
    expect(message).toContain('read_image_as_base64({ path: "source/scan.png", artifact: true })');
    expect(message).toContain('read_doc_as_markdown({ path: "source/letter.pdf" })');
    expect(message).not.toContain('grader.png');
  }
});

it('compares protected uploads byte for byte on their original surface', async () => {
  const spec = directWorkerSpec();
  spec.setup!.files = [
    { path: 'source.bin', content: '', contentBase64: 'AP8B' },
    { path: 'source.bin', content: '', contentBase64: 'AP8C', surface: 'artifact' },
  ];
  spec.success.unchangedFixtures = ['source.bin'];
  spec.success.unchangedArtifacts = ['source.bin'];
  const ws = {
    read: async () => '',
    readBytes: async () => Uint8Array.of(0, 255, 1),
    readArtifactBytes: async () => Uint8Array.of(0, 255, 2),
    list: async () => [],
  };
  const grade = (workspace: Parameters<typeof evaluateUnchangedFixtures>[0]) =>
    evaluateUnchangedFixtures(workspace, spec, (value) => value);
  expect(await grade(ws)).toEqual([]);
  expect(await grade({ ...ws, readArtifactBytes: ws.readBytes })).toEqual([
    expect.stringContaining('unchanged artifact source.bin differs'),
  ]);
  expect(await grade({ ...ws, readBytes: undefined })).toEqual([
    expect.stringContaining('unchanged fixture source.bin was deleted or could not be read'),
  ]);
});

it('asks for the draft task graph only when the test grades a draft', () => {
  // Nearly every workflow test carries taskGraph to require a finished task;
  // keying the authoring wording on it told codemod-sweep, bug-fix-tdd and
  // powerpoint-deck runs not to build the deliverable they were graded on.
  const finished = directWorkerSpec();
  finished.success.taskGraph = { requireCraftbookTask: true, requireTerminalStep: true };
  const draft = directWorkerSpec();
  draft.success.taskGraph = { requireDraftRef: true, draft: { status: 'draft', minSteps: 2 } };

  expect(craftbookEvalMissionObjectives(finished)).toContain('execute the work in this project');
  expect(craftbookEvalMissionObjectives(finished)).not.toContain('Do not activate the draft');
  expect(craftbookScenarioFromSpec(finished).prompt).not.toContain('Do not activate the draft');
  expect(craftbookEvalMissionObjectives(draft)).toContain('Do not activate the draft');
  expect(craftbookScenarioFromSpec(draft).prompt).toContain('Do not activate the draft');
});

describe('deliverables the setup text asks for', () => {
  function deckSpec(): CraftbookEvalSpec {
    const spec = directWorkerSpec();
    spec.mode = 'workflow';
    spec.prompt = 'Build the deck from source/brief.md and also write notes/handout.md.';
    spec.success.deliverables = [
      { path: '{{task.dir}}/sources.md', kind: 'markdown-doc', artifact: true },
      { path: '{{task.dir}}/review.md', kind: 'markdown-doc', artifact: true },
      { path: '{{task.dir}}/readout.md', kind: 'markdown-doc', artifact: true },
      { path: 'powerpoint/eval/deck.md', kind: 'markdown-doc' },
      { path: 'deliverables/deck.pptx', kind: 'slide-deck' },
      { path: 'notes/handout.md', kind: 'markdown-doc' },
    ];
    return spec;
  }

  it("names only a contract's deliverables and the files the prompt names", () => {
    const spec = deckSpec();
    // As the loader resolves `{{workPath}}/readout.md`, `{{outputPath}}` and
    // the deck's text source `{{outputDir}}/deck.md`.
    spec.contractDeliverablePaths = [
      '{{task.dir}}/readout.md',
      'deliverables/deck.pptx',
      'powerpoint/eval/deck.md',
    ];
    const about = craftbookEvalProjectAbout(spec);
    expect(about).toContain(
      'Required workspace deliverables: `powerpoint/eval/deck.md`, `deliverables/deck.pptx`, `notes/handout.md`.',
    );
    expect(about).toContain(
      "Required artifact deliverable: `readout.md` in this task's own artifacts working folder.",
    );
    for (const text of [
      about,
      craftbookEvalMissionObjectives(spec),
      craftbookScenarioFromSpec(spec).prompt,
    ]) {
      expect(text).not.toContain('sources.md');
      expect(text).not.toContain('review.md');
      expect(text).not.toContain('{{');
    }
  });

  it('asks a book whose contract declares only the project (`./`) for no recipe files', () => {
    const spec = deckSpec();
    spec.contractDeliverablePaths = ['./'];
    const about = craftbookEvalProjectAbout(spec);
    expect(about).not.toContain('Required artifact deliverable');
    expect(about).toContain('Required workspace deliverable: `notes/handout.md`.');
  });

  it('keeps every deliverable for an artifact-task run, which may never start the book', () => {
    const spec = deckSpec();
    spec.mode = 'artifact-task';
    spec.contractDeliverablePaths = ['./'];
    expect(craftbookEvalProjectAbout(spec)).toContain(
      "Required artifact deliverables: `sources.md` in this task's own artifacts working folder, `review.md` in this task's own artifacts working folder, `readout.md` in this task's own artifacts working folder.",
    );
  });

  it('leaves the setup text unchanged for a book without a contract', () => {
    const about = craftbookEvalProjectAbout(deckSpec());
    expect(about).toContain(
      'Required workspace deliverables: `powerpoint/eval/deck.md`, `deliverables/deck.pptx`, `notes/handout.md`.',
    );
    expect(about).toContain(
      "Required artifact deliverables: `sources.md` in this task's own artifacts working folder, `review.md` in this task's own artifacts working folder, `readout.md` in this task's own artifacts working folder.",
    );
    expect(craftbookEvalMissionObjectives(deckSpec())).toContain('`review.md`');
  });

  it("reads a contract's paths with the test's launch params filled in", async () => {
    const { loadCraftbookTestSpecsSync } = await import('./test-spec-loader.ts');
    const contracted = loadCraftbookTestSpecsSync().filter((l) => l.contractDeliverablePaths);
    expect(contracted.map((l) => l.craftbookId)).toContain('powerpoint-deck');
    for (const { craftbookId, contractDeliverablePaths } of contracted) {
      for (const path of contractDeliverablePaths ?? []) {
        expect(path, craftbookId).not.toMatch(/\{\{(?!\s*task\.)/);
      }
    }
  }, 30_000);
});

function directWorkerSpec(): CraftbookEvalSpec {
  return {
    craftbookId: 'sample-book',
    mode: 'artifact-task',
    scenarioId: 'craftbook-sample-book',
    title: 'Sample craftbook',
    objective: 'Exercise the generic adapter direct-worker path.',
    prompt: 'Use the Sample craftbook to build workspace/index.html.',
    setup: {
      projectName: 'Sample Project',
      worker: {
        name: 'Ada',
        role: 'Developer',
      },
    },
    success: {
      summary: 'workspace/index.html exists.',
    },
    coverage: {
      status: 'implemented',
    },
    qualityFocus: ['direct worker setup'],
  };
}

describe('craftbook generic scenario adapter', () => {
  it('keeps the installed project context when a typed fixture adds household details', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createTypedProject: vi
        .fn()
        .mockResolvedValue({ project: { id: 'kitchen', about: 'Kitchen defaults.' } }),
      updateProject: vi.fn(),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        projectName: 'Our kitchen',
        projectType: { typeId: 'meal-planner' },
        about: 'Two vegetarians.',
      },
    });
    await scenario.setup?.({ client, log: vi.fn() } as unknown as EvalContext);
    expect(client.updateProject).toHaveBeenCalledWith('kitchen', {
      about: 'Kitchen defaults.\n\nTwo vegetarians.',
    });
  });

  it('can kick off a configured worker directly in the seeded project', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const logs: string[] = [];
    const spec = directWorkerSpec();
    const scenario = craftbookScenarioFromSpec(spec);

    expect(scenario.skipInitialPrompt).toBe(true);
    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: (line: string) => logs.push(line),
      logChanged: (_key: string, line: string) => logs.push(line),
    } as unknown as EvalContext);

    expect(client.createProject).toHaveBeenCalledWith({
      name: 'Sample Project',
      about: expect.stringContaining('Project notes'),
      missionObjectives: expect.stringContaining('do not stop after creating or assigning it'),
    });
    expect(client.createGezel).toHaveBeenCalledWith({ name: 'Ada', role: 'Developer' });
    expect(client.addGezelToProject).toHaveBeenCalledWith('project-1', 'gezel-1');
    expect(client.sendChatMessage).toHaveBeenCalledWith('gezel-1', {
      message: expect.stringContaining(spec.prompt ?? ''),
      projectId: 'project-1',
    });
    expect(client.sendChatMessage).toHaveBeenCalledWith('gezel-1', {
      message: expect.stringContaining('workspace file tools'),
      projectId: 'project-1',
    });
    expect(logs.some((line) => line.includes('sent kickoff to Ada'))).toBe(true);
  });

  it('routes binary office outputs through DocBlocks instead of write_file', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      installToolset: vi.fn().mockResolvedValue({ ok: true }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const spec: CraftbookEvalSpec = {
      ...directWorkerSpec(),
      success: {
        summary: 'A reviewed source and real PPTX exist.',
        deliverables: [
          { path: 'deck.md', kind: 'markdown-doc', minBytes: 100 },
          { path: 'deliverables/deck.pptx', kind: 'slide-deck', minBytes: 1000 },
        ],
      },
    };
    const scenario = craftbookScenarioFromSpec(spec);

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    const projectArgs = client.createProject.mock.calls[0]![0];
    expect(projectArgs.missionObjectives).toContain('convert_document');
    expect(projectArgs.missionObjectives).toContain('copy_artifact_to_workspace');
    const kickoff = client.sendChatMessage.mock.calls[0]![1].message as string;
    expect(kickoff).toContain('Write the text workspace deliverable');
    expect(kickoff).toContain('deck.md');
    expect(kickoff).toContain('convert_document');
    expect(kickoff).toContain('preview_document');
    expect(kickoff).toContain('save_artifact');
    expect(kickoff).toContain('copy_artifact_to_workspace');
    expect(kickoff).not.toContain('write_file({ path: "deliverables/deck.pptx"');
  });

  it('runs a spawn/fanout book as a dispatched craftbook task instead of a freehand kickoff', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      installToolset: vi.fn().mockResolvedValue({ ok: true }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      createTask: vi.fn().mockResolvedValue({ ref: 'project-1/1' }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const logs: string[] = [];
    const spec: CraftbookEvalSpec = {
      ...directWorkerSpec(),
      mode: 'workflow',
      setup: {
        ...directWorkerSpec().setup!,
        craftbookParams: { language: 'Nederlands' },
      },
      success: {
        summary: 'The parameterized craftbook reaches its output.',
        deliverables: [{ path: 'translations/Nederlands/out.md', kind: 'markdown-doc' }],
      },
    };
    const scenario = craftbookScenarioFromSpec(spec);

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: (line: string) => logs.push(line),
      logChanged: (_key: string, line: string) => logs.push(line),
    } as unknown as EvalContext);

    // The task says what a chat launch says: the person's request, never
    // the book's objective or that the run is graded.
    expect(client.createTask).toHaveBeenCalledWith('project-1', {
      title: spec.title,
      description: spec.prompt,
      craftbookId: 'sample-book',
      craftbookParams: {
        language: 'Nederlands',
        outputPath: 'translations/Nederlands/out.md',
      },
      assignee: { kind: 'gezel', gezelId: 'gezel-1' },
      dispatchEntry: true,
    });
    expect(client.installToolset).toHaveBeenCalledWith('builtin.artifacts', {
      scope: { kind: 'gezel', gezelId: 'gezel-1' },
    });
    expect(client.installToolset).toHaveBeenCalledWith('builtin.tasks', {
      scope: { kind: 'gezel', gezelId: 'gezel-1' },
    });
    // The runtime drives the steps — no freehand worker kickoff.
    expect(client.sendChatMessage).not.toHaveBeenCalled();
    expect(logs.some((line) => line.includes('created + dispatched workflow craftbook task'))).toBe(
      true,
    );
  });

  it('creates a default operator when task-mode coverage omits an explicit worker', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      installToolset: vi.fn().mockResolvedValue({ ok: true }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      createTask: vi.fn().mockResolvedValue({ ref: 'project-1/1' }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const spec: CraftbookEvalSpec = {
      ...directWorkerSpec(),
      mode: 'workflow',
      setup: { projectName: 'Sample Project' },
    };
    const scenario = craftbookScenarioFromSpec(spec);

    expect(scenario.skipInitialPrompt).toBe(true);
    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    expect(client.createGezel).toHaveBeenCalledWith({
      name: 'Craftbook Runner',
      role: 'Workflow Operator',
      description: 'Executes the assigned craftbook task end to end.',
      about: expect.stringContaining('real steps and gates'),
    });
    expect(client.createTask).toHaveBeenCalledWith(
      'project-1',
      expect.objectContaining({
        craftbookId: 'sample-book',
        assignee: { kind: 'gezel', gezelId: 'gezel-1' },
        dispatchEntry: true,
      }),
    );
    expect(client.sendChatMessage).not.toHaveBeenCalled();
  });

  it('does not mirror workspace source fixtures into artifacts', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      writeProjectWorkspaceFile: vi.fn().mockResolvedValue({ ok: true }),
      writeProjectArtifact: vi.fn().mockResolvedValue({ ok: true }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      installToolset: vi.fn().mockResolvedValue({ ok: true }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        ...directWorkerSpec().setup!,
        files: [
          { path: 'source/input.md', content: 'Workspace-only source.' },
          { path: 'data/input.csv', content: 'id,value\n1,2\n' },
          { path: 'artifact-note.md', content: 'Artifact fixture.', surface: 'artifact' },
        ],
      },
    });

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    expect(client.writeProjectWorkspaceFile).toHaveBeenCalledTimes(2);
    expect(client.writeProjectWorkspaceFile).toHaveBeenCalledWith('project-1', {
      path: 'source/input.md',
      content: 'Workspace-only source.',
    });
    expect(client.writeProjectWorkspaceFile).toHaveBeenCalledWith('project-1', {
      path: 'data/input.csv',
      content: 'id,value\n1,2\n',
    });
    expect(client.writeProjectArtifact).toHaveBeenCalledTimes(1);
    expect(client.writeProjectArtifact).toHaveBeenCalledWith(
      'project-1',
      'artifact-note.md',
      'Artifact fixture.',
    );
    expect(client.installToolset).toHaveBeenCalledWith('builtin.workspace-fs-read', {
      scope: { kind: 'gezel', gezelId: 'gezel-1' },
    });
    expect(client.installToolset).toHaveBeenCalledWith('builtin.workspace-fs-write', {
      scope: { kind: 'gezel', gezelId: 'gezel-1' },
    });
  });

  it('keeps executable grader scripts outside the model-visible workspace and still runs them', async () => {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValueOnce({ projects: [] })
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      writeProjectWorkspaceFile: vi.fn().mockResolvedValue({ ok: true }),
      fetchProjectWorkspaceBlob: vi.fn().mockImplementation((_projectId, path) => {
        if (path === 'output.json') return Promise.resolve(new Blob(['{"ok":true}']));
        return Promise.reject(new Error('not found'));
      }),
      listProjectWorkspace: vi.fn().mockResolvedValue({
        files: [{ path: 'output.json', isDirectory: false }],
      }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      installToolset: vi.fn().mockResolvedValue({ ok: true }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        ...directWorkerSpec().setup!,
        files: [
          {
            path: 'tests/verify.mjs',
            content:
              "import fs from 'node:fs'; JSON.parse(fs.readFileSync('output.json', 'utf8')); console.log('OK');\n",
            surface: 'harness',
          },
        ],
      },
      success: {
        summary: 'workspace/output.json passes the seeded oracle.',
        deliverables: [{ path: 'output.json', kind: 'json', minBytes: 2 }],
        checks: [{ kind: 'nodeScriptPasses', script: 'tests/verify.mjs' }],
      },
    });

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    expect(client.writeProjectWorkspaceFile).not.toHaveBeenCalled();
    const project = client.createProject.mock.calls[0]![0];
    expect(project.about).not.toContain('tests/verify.mjs');
    const kickoff = client.sendChatMessage.mock.calls[0]![1].message as string;
    expect(kickoff).not.toContain('read_file({ path: "tests/verify.mjs" })');
    await expect(
      scenario.successCheck({
        client,
        meesterId: 'meester',
        log: vi.fn(),
        logChanged: vi.fn(),
      } as unknown as EvalContext),
    ).resolves.toMatchObject({ done: true, success: true });
  });

  it('approves pending first-use command questions while grading a trial', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({
        projects: [{ id: 'project-1', name: 'Sample Project' }],
      }),
      listQuestions: vi.fn().mockResolvedValue({
        questions: [
          {
            id: 'question-1',
            intent: { kind: 'command-approval', scope: 'package-script', name: 'test' },
          },
        ],
      }),
      answerQuestion: vi.fn().mockResolvedValue({ answered: true }),
    };
    const logs: string[] = [];
    const scenario = craftbookScenarioFromSpec(directWorkerSpec());

    await expect(
      scenario.successCheck({
        client,
        meesterId: 'meester',
        log: (line: string) => logs.push(line),
        logChanged: vi.fn(),
      } as unknown as EvalContext),
    ).resolves.toMatchObject({ done: true, success: true });

    expect(client.listQuestions).toHaveBeenCalledWith({
      projectId: 'project-1',
      pending: true,
    });
    expect(client.answerQuestion).toHaveBeenCalledWith('question-1', {
      selectedChoices: [0],
    });
    expect(logs).toContain(
      '[craftbook:sample-book] approved first-use command package-script:test',
    );
  });

  it.each(['disabled', 'scripted', 'heuristic'] as const)(
    'leaves command consent to an explicit %s user simulator',
    async (userSimulation) => {
      const client = {
        listProjects: vi.fn().mockResolvedValue({
          projects: [{ id: 'project-1', name: 'Sample Project' }],
        }),
        listQuestions: vi.fn().mockResolvedValue({
          questions: [{ id: 'question-1', intent: { kind: 'command-approval' } }],
        }),
        answerQuestion: vi.fn(),
      };
      const scenario = craftbookScenarioFromSpec(directWorkerSpec());
      await scenario.successCheck({
        client,
        meesterId: 'meester',
        userSimulation,
        repairPolicy: 'runtime',
        log: vi.fn(),
        logChanged: vi.fn(),
      } as unknown as EvalContext);
      expect(client.listQuestions).not.toHaveBeenCalled();
      expect(client.answerQuestion).not.toHaveBeenCalled();
    },
  );

  it('seeds modelInput:false fixtures without exposing them as model source inputs', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      writeProjectWorkspaceFile: vi.fn().mockResolvedValue({ ok: true }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      installToolset: vi.fn().mockResolvedValue({ ok: true }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        ...directWorkerSpec().setup!,
        files: [
          { path: 'source/brief.md', content: '# Acceptance brief\n' },
          {
            path: 'fixtures/black-box.html',
            content: '<main>Browser-visible implementation</main>',
            modelInput: false,
          },
        ],
      },
    });

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    expect(client.writeProjectWorkspaceFile).toHaveBeenCalledTimes(2);
    expect(client.writeProjectWorkspaceFile).toHaveBeenCalledWith('project-1', {
      path: 'fixtures/black-box.html',
      content: '<main>Browser-visible implementation</main>',
    });
    const project = client.createProject.mock.calls[0]![0];
    expect(project.about).toContain('source/brief.md');
    expect(project.about).not.toContain('fixtures/black-box.html');
    const kickoff = client.sendChatMessage.mock.calls[0]![1].message as string;
    expect(kickoff).toContain('read_file({ path: "source/brief.md" })');
    expect(kickoff).not.toContain('fixtures/black-box.html');
  });

  it('installs the images toolset for the direct worker when success needs raster images', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      writeProjectWorkspaceFile: vi.fn().mockResolvedValue({ ok: true }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      installToolset: vi.fn().mockResolvedValue({ ok: true }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'characters/pip holds 4+ references.',
        checks: [{ kind: 'fileCount', ext: ['png'], min: 4, dir: 'characters/pip' }],
        deliverables: [{ path: 'characters/pip/sheet.json', kind: 'json' }],
      },
    });

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    expect(client.installToolset).toHaveBeenCalledWith('builtin.images', {
      scope: { kind: 'gezel', gezelId: 'gezel-1' },
    });
    expect(scenario.defaultImageModelId).toBeDefined();
  });

  it('can read a receipt image without provisioning an image generation engine', () => {
    const spec = directWorkerSpec();
    const scenario = craftbookScenarioFromSpec({
      ...spec,
      setup: {
        ...spec.setup!,
        files: [
          { path: 'scans/receipt.png', surface: 'artifact', content: '', contentBase64: 'AA==' },
        ],
      },
      success: {
        summary: 'The ledger contains the printed total.',
        deliverables: [{ path: 'ledger.json', kind: 'json' }],
      },
    });
    expect(scenario.defaultImageModelId).toBeUndefined();
    expect(scenario.prompt).toContain('read_image_as_base64');
  });

  it('does not install the images toolset when no raster deliverable is required', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      writeProjectWorkspaceFile: vi.fn().mockResolvedValue({ ok: true }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      installToolset: vi.fn().mockResolvedValue({ ok: true }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/index.html exists.',
        deliverables: [{ path: 'index.html', kind: 'html-page' }],
      },
    });

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    const installedIds = (client.installToolset.mock.calls as Array<[string, unknown]>).map(
      ([id]) => id,
    );
    expect(installedIds).not.toContain('builtin.images');
  });

  it('uses a pre-seeded system mock for a scoped required toolset id', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      writeProjectWorkspaceFile: vi.fn().mockResolvedValue({ ok: true }),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      installToolset: vi.fn().mockResolvedValue({ ok: true }),
      listGezels: vi.fn(),
      addGezelToProject: vi.fn().mockResolvedValue({
        projectId: 'project-1',
        gezelIds: ['gezel-1'],
        added: true,
      }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const mocksRuntime: MockServicesRuntime = {
      services: new Map(),
      caPem: '',
      seedEntries: () => [],
      projectGrants: () => ({ grantedCredentials: [], credentialAllowedOrigins: {} }),
      substitute: (text: string) => text,
      servicesMarkdown: () => '# mocks',
      servicesJson: () => '[]\n',
      mcpToolsetFiles: () => [],
      bindProject: vi.fn(),
      close: async () => {},
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      mocks: [
        {
          kind: 'mcp',
          id: 'alerts',
          description: 'Fake alerting MCP',
          toolsetId: '@playwright/mcp',
          tools: [{ name: 'list_alerts', description: 'List the currently firing alerts' }],
        },
      ],
    });

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      mocks: mocksRuntime,
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    expect(mocksRuntime.bindProject).toHaveBeenCalledWith('project-1');
    expect(client.installToolset).not.toHaveBeenCalledWith('@playwright/mcp', expect.anything());
  });

  it('sends missing-file feedback to the briefed worker, never a recruited Developer', async () => {
    // A Reviewer scored too low for a `.json` path, so the fallback recruited a
    // Developer and handed it the work while the Reviewer was still writing
    // it (craftbook-deep-security-review, 2026-12-30).
    const state = new Map<string, unknown>();
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValueOnce({ projects: [] })
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      createGezel: vi.fn().mockResolvedValue({ id: 'rae' }),
      installToolset: vi.fn().mockResolvedValue({}),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'rae', role: 'Reviewer' }] }),
      addGezelToProject: vi.fn().mockResolvedValue({ projectId: 'project-1', added: true }),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
      fetchProjectWorkspaceBlob: vi.fn().mockRejectedValue(new Error('404')),
      listProjectWorkspace: vi.fn().mockResolvedValue({ entries: [] }),
      listArtifacts: vi.fn().mockResolvedValue({ artifacts: [] }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-rae',
            gezelId: 'rae',
            projectId: 'project-1',
            lastActivityAt: '2026-12-30T10:00:00Z',
          },
        ],
      }),
      getChatSession: vi.fn().mockResolvedValue({
        id: 'session-rae',
        messages: [{ role: 'user' }, { role: 'assistant' }, { role: 'user' }],
      }),
      listInflightTurns: vi.fn().mockResolvedValue({
        inflight: [
          { sessionId: 'session-rae', gezelId: 'rae', projectId: 'project-1', elapsedMs: 60_000 },
        ],
      }),
      ensureGezel: vi.fn().mockResolvedValue({ gezelId: 'aidan', role: 'Developer' }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: { projectName: 'Sample Project', worker: { name: 'Rae', role: 'Reviewer' } },
      success: {
        summary: 'workspace/findings.json exists.',
        deliverables: [{ path: 'findings.json', kind: 'generic-file', minBytes: 10 }],
      },
    });
    const ctx = {
      client,
      meesterId: 'meester',
      state,
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext;
    await scenario.setup?.(ctx);
    for (let poll = 0; poll < 40; poll++) await scenario.successCheck(ctx);

    expect(client.ensureGezel).not.toHaveBeenCalled();
    expect(client.messageGezel).not.toHaveBeenCalled();

    client.listInflightTurns.mockResolvedValue({ inflight: [] });
    for (let poll = 0; poll < 31; poll++) await scenario.successCheck(ctx);
    expect(client.ensureGezel).not.toHaveBeenCalled();
    expect(client.messageGezel).toHaveBeenCalledWith(
      'rae',
      expect.objectContaining({ text: expect.stringContaining('findings.json') }),
    );
  });

  it('requires seeded workspace inputs to be read before accepting a deliverable', async () => {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi.fn().mockResolvedValue(new Blob(['complete output'])),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-1',
            gezelId: 'worker',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00.000Z',
          },
        ],
      }),
      getChatSession: vi.fn().mockResolvedValue({
        id: 'session-1',
        messages: [
          {
            role: 'assistant',
            toolCalls: [{ name: 'write_file', success: true, path: 'out.md' }],
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({
        gezels: [{ id: 'worker', role: 'Developer' }],
      }),
      listInflightTurns: vi.fn().mockResolvedValue({ inflight: [] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        ...directWorkerSpec().setup!,
        files: [{ path: 'source/input.md', content: 'Seeded facts.' }],
      },
      success: {
        summary: 'workspace/out.md exists.',
        deliverables: [{ path: 'out.md', kind: 'generic-file', minBytes: 10 }],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith(
      'worker',
      expect.objectContaining({
        fromGezelId: 'meester',
        projectId: 'project-1',
        text: expect.stringContaining('SOURCE_READ_REQUIRED'),
      }),
    );
    const body = client.messageGezel.mock.calls[0]?.[1];
    // Names the FILE, never a tool. Which read tool exists is provider-
    // dependent — `read_file` is excluded outright on the Claude CLI, which
    // has its own `Read` — and a directive prescribing an absent tool
    // forbids the one call the session can make.
    expect(body?.text).toContain('source/input.md');
    expect(body?.text).not.toContain('read_file(');
    expect(body?.expectedDeliverable).toBeUndefined();
  });

  it('accepts a seeded-file deliverable once the source was read', async () => {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi.fn().mockResolvedValue(new Blob(['complete output'])),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-1',
            gezelId: 'worker',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00.000Z',
          },
        ],
      }),
      getChatSession: vi.fn().mockResolvedValue({
        id: 'session-1',
        messages: [
          {
            toolCalls: [
              {
                name: 'read_file',
                success: true,
                path: 'source/input.md',
                argsFull: 'path: source/input.md',
              },
              { name: 'write_file', success: true, path: 'out.md' },
            ],
          },
        ],
      }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        ...directWorkerSpec().setup!,
        files: [{ path: 'source/input.md', content: 'Seeded facts.' }],
      },
      success: {
        summary: 'workspace/out.md exists.',
        deliverables: [{ path: 'out.md', kind: 'generic-file', minBytes: 10 }],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({
      done: true,
      success: true,
      reason: 'craftbook-sample-book passed 2 deterministic craftbook checks',
    });
    const context = {
      client: { ...client, listHistory: vi.fn() },
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    };
    client.getChatSession.mockRejectedValue(new Error('session unavailable'));
    context.client.listHistory.mockRejectedValue(new Error('history unavailable'));
    await expect(scenario.successCheck(context as unknown as EvalContext)).resolves.toEqual({
      done: false,
    });
    context.client.listHistory.mockResolvedValue({
      entries: [
        {
          entryType: 'event',
          kind: 'tool.called',
          details: { name: 'read_file', success: true, path: 'source/input.md' },
        },
      ],
    });
    await expect(scenario.successCheck(context as unknown as EvalContext)).resolves.toMatchObject({
      done: true,
      success: true,
    });
  });

  it.each([
    { readBrief: true, helper: 'unchanged helper', pass: true },
    { readBrief: false, helper: 'unchanged helper', pass: false },
    { readBrief: true, helper: 'changed helper', pass: false },
  ])(
    'grades supporting fixtures separately from source reads: %j',
    async ({ readBrief, helper, pass }) => {
      const client = {
        listProjects: vi
          .fn()
          .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
        fetchProjectWorkspaceBlob: vi
          .fn()
          .mockImplementation(
            async (_id, path) => new Blob([path === 'src/helper.js' ? helper : 'complete output']),
          ),
        listChatSessions: vi.fn().mockResolvedValue({ sessions: [{ id: 'session-1' }] }),
        getChatSession: vi.fn().mockResolvedValue({
          id: 'session-1',
          messages: [
            {
              toolCalls: readBrief
                ? [{ name: 'read_file', success: true, path: 'source/brief.md' }]
                : [],
            },
          ],
        }),
      };
      const scenario = craftbookScenarioFromSpec({
        ...directWorkerSpec(),
        setup: {
          ...directWorkerSpec().setup!,
          files: [
            { path: 'source/brief.md', content: 'Required source facts.' },
            { path: 'src/helper.js', content: 'unchanged helper', modelInput: false },
          ],
        },
        success: {
          summary: 'Grounded output, with supporting code untouched.',
          deliverables: [{ path: 'out.md', kind: 'generic-file', minBytes: 10 }],
          unchangedFixtures: ['src/helper.js'],
        },
      });
      // The harness policy judges the read; the runtime policy only reports it.
      const result = await scenario.successCheck({
        client,
        meesterId: 'meester',
        log: vi.fn(),
        logChanged: vi.fn(),
        recordSniff: vi.fn(),
      } as unknown as EvalContext);
      expect(result.done && result.success).toBe(pass);
    },
  );

  it('does not hand the worker a workspace file contract for an artifact deliverable', async () => {
    // expectedDeliverable is workspace-relative, and the MCP server redirects
    // write_artifact at that exact path into the workspace. Declaring it for
    // an artifact deliverable makes the drawer unreachable.
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      updateProject: vi.fn().mockResolvedValue({}),
      writeProjectWorkspaceFile: vi.fn().mockResolvedValue({}),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [] }),
      addGezelToProject: vi.fn().mockResolvedValue({ added: true }),
      installToolset: vi.fn().mockResolvedValue({}),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const base = {
      ...directWorkerSpec(),
      setup: { projectName: 'Sample Project', worker: { name: 'Ada', role: 'Reviewer' } },
    };

    await craftbookScenarioFromSpec({
      ...base,
      success: {
        summary: 'The audit lands in the drawer.',
        deliverables: [{ path: 'tasks/eval/audit.md', kind: 'markdown-notes', artifact: true }],
      },
    }).setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);
    expect(client.sendChatMessage.mock.calls.at(-1)?.[1]).not.toHaveProperty('expectedDeliverable');

    // A spec that grades an artifact FIRST and a workspace file second still
    // gets the contract for the workspace file.
    await craftbookScenarioFromSpec({
      ...base,
      success: {
        summary: 'Audit note plus the rewritten doc.',
        deliverables: [
          { path: 'tasks/eval/audit.md', kind: 'markdown-notes', artifact: true },
          { path: 'rewritten-doc.md', kind: 'markdown-report' },
        ],
      },
    }).setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);
    expect(client.sendChatMessage.mock.calls.at(-1)?.[1].expectedDeliverable).toEqual({
      kind: 'file',
      filePath: 'rewritten-doc.md',
    });

    // A workspace deliverable still gets the contract.
    await craftbookScenarioFromSpec({
      ...base,
      success: {
        summary: 'index.html exists.',
        deliverables: [{ path: 'index.html', kind: 'html-page' }],
      },
    }).setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);
    expect(client.sendChatMessage.mock.calls.at(-1)?.[1].expectedDeliverable).toEqual({
      kind: 'file',
      filePath: 'index.html',
    });
  });

  it('installs the artifacts toolset when an artifact-task spec grades an artifact', async () => {
    // Installing workspace tools overrides the worker's role kit, so without
    // this the worker has no write_artifact and an artifact deliverable is
    // unwinnable. Same trap as the images / code-execution installs.
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      updateProject: vi.fn().mockResolvedValue({}),
      writeProjectWorkspaceFile: vi.fn().mockResolvedValue({}),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [] }),
      addGezelToProject: vi.fn().mockResolvedValue({ added: true }),
      installToolset: vi.fn().mockResolvedValue({}),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        projectName: 'Sample Project',
        worker: { name: 'Ada', role: 'Reviewer' },
        files: [{ path: 'src/App.tsx', content: 'export const App = () => null;\n' }],
      },
      success: {
        summary: 'The audit lands in the drawer.',
        deliverables: [{ path: 'tasks/eval/audit.md', kind: 'markdown-notes', artifact: true }],
      },
    });

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    const installed = client.installToolset.mock.calls.map((c) => c[0]);
    expect(installed).toContain('builtin.artifacts');
  });

  it('does not install the artifacts toolset for a workspace-only spec', async () => {
    const client = {
      listProjects: vi.fn().mockResolvedValue({ projects: [] }),
      createProject: vi.fn().mockResolvedValue({ id: 'project-1' }),
      updateProject: vi.fn().mockResolvedValue({}),
      writeProjectWorkspaceFile: vi.fn().mockResolvedValue({}),
      createGezel: vi.fn().mockResolvedValue({ id: 'gezel-1' }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [] }),
      addGezelToProject: vi.fn().mockResolvedValue({ added: true }),
      installToolset: vi.fn().mockResolvedValue({}),
      sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        projectName: 'Sample Project',
        worker: { name: 'Ada', role: 'Developer' },
        files: [{ path: 'src/App.tsx', content: 'export const App = () => null;\n' }],
      },
      success: {
        summary: 'index.html exists.',
        deliverables: [{ path: 'index.html', kind: 'html-page' }],
      },
    });

    await scenario.setup?.({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext);

    expect(client.installToolset.mock.calls.map((c) => c[0])).not.toContain('builtin.artifacts');
  });

  it('resolves {{task.dir}} in deliverable paths, not just in gate checks', async () => {
    // The fix-review family declares `{{task.dir}}/audit.md`. The gate checks
    // were interpolated; the deliverables were not, so the harness read a path
    // with braces in it: `bytes` stayed 0 for the whole run while the
    // interpolated checks passed, and the repair nudge told the model to
    // read_file a literal `{{task.dir}}/audit.md`.
    const readArtifact = vi.fn(async (path: string) =>
      path === 'tasks/7/audit.md' ? '# Audit\n\nFindings for `src/App.tsx`.\n' : null,
    );
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({
        tasks: [
          {
            projectId: 'project-1',
            num: 7,
            ref: 'project-1/7',
            status: 'active',
            activeStepId: 'audit',
            craftbook: { id: 'sample-book', steps: [{ id: 'audit' }] },
            sourceCraftbookIds: [{ catalogId: 'sample-book' }],
          },
        ],
      }),
      readProjectArtifact: vi.fn(async (_p: string, file: string) => {
        const content = await readArtifact(file);
        if (content === null) throw new Error('not found');
        return { content };
      }),
      listProjectArtifacts: vi.fn().mockResolvedValue({ files: [] }),
      listProjectWorkspace: vi.fn().mockResolvedValue({ files: [] }),
    };
    const recordSniff = vi.fn();
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'The audit deliverable exists.',
        deliverables: [
          {
            path: '{{task.dir}}/audit.md',
            kind: 'markdown-notes',
            artifact: true,
            minBytes: 10,
            checks: [
              {
                kind: 'contains',
                file: '{{task.dir}}/audit.md',
                pattern: 'Findings',
                artifact: true,
              },
            ],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff,
    } as unknown as EvalContext);

    expect(result).toMatchObject({ done: true, success: true });
    // The read went to the resolved path...
    expect(readArtifact).toHaveBeenCalledWith('tasks/7/audit.md');
    // ...and the sniff saw real bytes rather than a missing brace-path.
    expect(recordSniff).toHaveBeenCalledWith(
      expect.objectContaining({ bytes: expect.any(Number) }),
    );
    expect(recordSniff.mock.calls.at(-1)?.[0].bytes).toBeGreaterThan(0);
  });

  it('can grade task-note craftbook outputs from the invoked task', async () => {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({
        tasks: [
          {
            projectId: 'project-1',
            num: 1,
            craftbook: { id: 'sample-book' },
            sourceCraftbookIds: [{ catalogId: 'sample-book' }],
          },
        ],
      }),
      listTaskNotes: vi.fn().mockResolvedValue({
        notes: [
          {
            text: 'Symptom: pagination skips page-boundary records.\nRoot cause: decodeCursor resumes one item too far.\nProposed fix: remove the + 1 from the cursor start calculation.',
          },
        ],
      }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'Task notes capture the investigation.',
        taskNotes: {
          minBytes: 80,
          requireCraftbookTask: true,
          checks: [
            { kind: 'contains', file: 'task-notes.md', pattern: 'Root cause', flags: 'i' },
            { kind: 'contains', file: 'task-notes.md', pattern: 'Proposed fix', flags: 'i' },
          ],
        },
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({
      done: true,
      success: true,
      reason: 'craftbook-sample-book passed 4 deterministic craftbook checks',
    });
    expect(client.listTaskNotes).toHaveBeenCalledWith('project-1', 1);
  });

  it('can grade task-note craftbook outputs from workspace note aliases', async () => {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({ tasks: [] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          if (path !== 'task_notes.md') throw new Error('not found');
          return new Blob([
            [
              'Symptom: pagination skips page-boundary records.',
              'Minimal repro: run accept.mjs with limit 3.',
              'Root cause: decodeCursor is advanced by + 1.',
              'Proposed fix: remove the extra increment.',
              'Regression test: npm run accept.',
            ].join('\n'),
          ]);
        }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'Task notes capture the investigation.',
        taskNotes: {
          minBytes: 120,
          checks: [
            { kind: 'contains', file: 'task-notes.md', pattern: 'Root cause', flags: 'i' },
            { kind: 'contains', file: 'task-notes.md', pattern: '\\+\\s*1', flags: 'i' },
            { kind: 'contains', file: 'task-notes.md', pattern: 'Regression test', flags: 'i' },
          ],
        },
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({
      done: true,
      success: true,
      reason: 'craftbook-sample-book passed 4 deterministic craftbook checks',
    });
    expect(client.fetchProjectWorkspaceBlob).toHaveBeenCalledWith('project-1', 'task_notes.md');
  });

  it('targets task-note repair instead of the primary deliverable when note gates fail', async () => {
    const files = new Map([['brief.md', '# Brief\n\nA complete-enough brief.']]);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error('not found');
          return new Blob([content]);
        }),
      listProjectTasks: vi.fn().mockResolvedValue({ tasks: [] }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-writer',
            gezelId: 'writer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'writer-1', role: 'Writer' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/brief.md and task notes exist.',
        deliverables: [{ path: 'brief.md', kind: 'markdown-report', minBytes: 10 }],
        taskNotes: {
          minBytes: 80,
          checks: [{ kind: 'contains', file: 'task-notes.md', pattern: 'criteria', flags: 'i' }],
        },
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith('writer-1', {
      fromGezelId: 'meester',
      suppressReply: true,
      text: expect.stringContaining('task-notes.md'),
      expectedDeliverable: { kind: 'file', filePath: 'task-notes.md' },
      fileTurnIntent: { kind: 'repair-file', path: 'task-notes.md' },
      projectId: 'project-1',
    });
    expect(client.messageGezel.mock.calls[0]![1].text).not.toContain('brief.md is');
  });

  it('can grade task-native craftbook outputs from a draft task graph', async () => {
    const authoringTask = {
      projectId: 'project-1',
      num: 1,
      ref: 'T-1',
      title: 'Author plan',
      description: 'Run the plan craftbook',
      status: 'active',
      craftbook: { id: 'plan', steps: [{ id: 'frame', name: 'Frame' }] },
      sourceCraftbookIds: [{ catalogId: 'plan' }],
      craftbookParams: { draftRef: 'T-2' },
    };
    const draftTask = {
      projectId: 'project-1',
      num: 2,
      ref: 'T-2',
      title: 'Draft build plan',
      description:
        'Build a small workshop checklist timer with a complete HTML deliverable, acceptance criteria, and verification.',
      status: 'draft',
      outcomes: [
        { id: 'outcome-1', text: 'An index.html checklist timer is created.' },
        { id: 'outcome-2', text: 'The timer has start, pause, and reset controls.' },
        { id: 'outcome-3', text: 'The final step verifies every outcome with evidence.' },
      ],
      craftbook: {
        id: 'draft-plan',
        steps: [
          { id: 'build', name: 'Build index.html', gate: { at: 'completion', checks: [] } },
          {
            id: 'verify',
            name: 'Verify outcomes',
            prompt: 'Verify each outcome with evidence.',
            terminal: true,
          },
        ],
      },
    };
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({ tasks: [authoringTask] }),
      getTaskByRef: vi.fn().mockResolvedValue(draftTask),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      craftbookId: 'plan',
      success: {
        summary: 'A draft task plan is authored.',
        taskGraph: {
          requireCraftbookTask: true,
          requireDraftRef: true,
          draft: {
            status: 'draft',
            minDescriptionBytes: 80,
            minOutcomes: 3,
            minSteps: 2,
            requireTerminalVerification: true,
            requireGatedBuildSteps: true,
          },
          checks: [{ kind: 'contains', file: 'task-graph.md', pattern: 'index.html' }],
        },
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({
      done: true,
      success: true,
      reason: 'craftbook-sample-book passed 10 deterministic craftbook checks',
    });
    expect(client.getTaskByRef).toHaveBeenCalledWith('T-2');
  });

  it('waits for terminal work to finish before passing workflow mode', async () => {
    const task = {
      projectId: 'project-1',
      num: 1,
      ref: 'T-1',
      title: 'Run workflow',
      description: 'Run the sample workflow through its finish step.',
      status: 'active',
      activeStepId: 'finish',
      craftbook: {
        id: 'sample-book',
        steps: [
          { id: 'build', name: 'Build' },
          { id: 'finish', name: 'Finish', terminal: true },
        ],
      },
      sourceCraftbookIds: [{ catalogId: 'sample-book' }],
    };
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({ tasks: [task] }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      mode: 'workflow',
      success: {
        summary: 'The real workflow reaches its terminal step.',
      },
    });

    const ctx = {
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext;
    await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
    task.status = 'complete';

    await expect(
      scenario.successCheck({
        client,
        meesterId: 'meester',
        log: vi.fn(),
        logChanged: vi.fn(),
      } as unknown as EvalContext),
    ).resolves.toEqual({
      done: true,
      success: true,
      reason: 'craftbook-sample-book passed 2 deterministic craftbook checks',
    });
  });

  it('does not pass workflow mode without an attributed craftbook task', async () => {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({
        tasks: [
          {
            projectId: 'project-1',
            num: 1,
            ref: 'T-1',
            title: 'Unrelated task',
            status: 'complete',
            craftbook: {
              id: 'other-book',
              steps: [{ id: 'finish', name: 'Finish', terminal: true }],
            },
          },
        ],
      }),
      listChatSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      mode: 'workflow',
      success: { summary: 'The real workflow completes.' },
    });

    await expect(
      scenario.successCheck({
        client,
        meesterId: 'meester',
        log: vi.fn(),
        logChanged: vi.fn(),
      } as unknown as EvalContext),
    ).resolves.toEqual({ done: false });
  });

  it("judges an outside tool's trial without Gezel's task graph, whichever arm ran first", async () => {
    // One scenario object serves every arm of a book. The task-graph drop
    // used to ride the once-per-scenario contract scoping, so a pi trial
    // that followed a Gezel arm was judged on a task graph it never touches.
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({
        tasks: [
          {
            projectId: 'project-1',
            num: 1,
            ref: 'T-1',
            title: 'Run workflow',
            status: 'active',
            assignee: { kind: 'user' },
            activeStepId: 'build',
            craftbook: {
              id: 'sample-book',
              steps: [
                { id: 'build', name: 'Build' },
                { id: 'finish', name: 'Finish', terminal: true },
              ],
            },
            sourceCraftbookIds: [{ catalogId: 'sample-book' }],
          },
        ],
      }),
      listChatSessions: vi.fn().mockResolvedValue({ sessions: [] }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
      sendToChatSession: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'The work is done.',
        taskGraph: { requireCraftbookTask: true, requireTerminalStep: true },
      },
    });
    const trial = (taskStrategy: Record<string, unknown>, state: Map<string, unknown>) =>
      scenario.successCheck({
        client,
        meesterId: 'meester',
        log: vi.fn(),
        logChanged: vi.fn(),
        taskStrategy,
        state,
      } as unknown as EvalContext);

    const gezel = await trial({ arm: 'outcome-bare', strategy: 'outcome', options: {} }, new Map());
    expect(gezel).toMatchObject({ done: false });
    const piState = new Map<string, unknown>([
      [
        EXTERNAL_HARNESS_STATE_KEY,
        { state: { running: false, exitCode: 0, turns: 3, toolCalls: 4 } },
      ],
    ]);
    const pi = await trial({ arm: 'pi', strategy: 'outcome', options: {}, harness: 'pi' }, piState);
    expect(pi).toMatchObject({ done: true, success: true });
  });

  it('never fails an outside tool for exiting while its trial is being checked', async () => {
    // The check used to read "still running" twice: true while listing
    // failures, false when deciding the trial was over, so a Sonnet pi trial
    // with complete work ended failed with "pi has not finished".
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({ tasks: [] }),
      listChatSessions: vi.fn().mockResolvedValue({ sessions: [] }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
      sendToChatSession: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: { summary: 'The work is done.' },
    });
    let reads = 0;
    const exitingRun = {
      state: {
        get running() {
          reads += 1;
          return reads === 1;
        },
        exitCode: 0,
        turns: 3,
        toolCalls: 2,
      },
    };
    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      repairPolicy: 'runtime',
      taskStrategy: { arm: 'pi', strategy: 'outcome', options: {}, harness: 'pi' },
      state: new Map<string, unknown>([[EXTERNAL_HARNESS_STATE_KEY, exitingRun]]),
    } as unknown as EvalContext);
    expect(result).toMatchObject({ done: false });
  });

  it('does not pass workflow mode while its attributed task is non-terminal', async () => {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({
        tasks: [
          {
            projectId: 'project-1',
            num: 1,
            ref: 'T-1',
            title: 'Run workflow',
            status: 'active',
            assignee: { kind: 'gezel', gezelId: 'runner-1' },
            activeStepId: 'build',
            craftbook: {
              id: 'sample-book',
              steps: [
                { id: 'build', name: 'Build' },
                { id: 'finish', name: 'Finish', terminal: true },
              ],
            },
            sourceCraftbookIds: [{ catalogId: 'sample-book' }],
          },
        ],
      }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-runner',
            gezelId: 'runner-1',
            projectId: 'project-1',
            taskRef: 'T-1',
            stepId: 'build',
            lastActivityAt: '2026-09-04T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({
        gezels: [{ id: 'runner-1', role: 'Workflow Operator' }],
      }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
      sendToChatSession: vi.fn().mockResolvedValue({ accepted: true, sessionId: 'session-runner' }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      mode: 'workflow',
      success: { summary: 'The real workflow completes.' },
    });

    await expect(
      scenario.successCheck({
        client,
        meesterId: 'meester',
        log: vi.fn(),
        logChanged: vi.fn(),
      } as unknown as EvalContext),
    ).resolves.toEqual({ done: false });
    // A workflow that has just started has not reached a terminal step by
    // definition: the virtual target holds its nudge through the start-up
    // grace and speaks only once the runtime has had its two minutes.
    expect(client.sendToChatSession).not.toHaveBeenCalled();
    for (let poll = 0; poll < RUNNING_WORKFLOW_GRACE_POLLS; poll++) {
      await scenario.successCheck({
        client,
        meesterId: 'meester',
        log: vi.fn(),
        logChanged: vi.fn(),
      } as unknown as EvalContext);
    }
    // Delivered INTO the active step's bound session, never as a
    // free-standing message that would open a task-less chat.
    expect(client.messageGezel).not.toHaveBeenCalled();
    expect(client.sendToChatSession).toHaveBeenCalledTimes(1);
    const [sessionId, body] = client.sendToChatSession.mock.calls[0]!;
    expect(sessionId).toBe('session-runner');
    expect(body.nudge).toBe(true);
    expect(body).not.toHaveProperty('fileTurnIntent');
    const repair = body.message as string;
    expect(repair).toContain('Continue the real craftbook task `T-1`');
    expect(repair).toContain('advance_task_step');
    expect(repair).not.toContain('draft task');
  });

  // INCIDENT (2026-09-23 smoke): codemod-sweep's task-graph nudge went to the
  // runner as a plain message, opened a task-less session, and every
  // `write_artifact tasks/1/*.md` from it was refused `task_scoped_write_denied`.
  it('holds the task-graph nudge while the active step has no session of its own', async () => {
    const log = vi.fn();
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({
        tasks: [
          {
            projectId: 'project-1',
            num: 1,
            ref: 'T-1',
            title: 'Run workflow',
            status: 'active',
            assignee: { kind: 'gezel', gezelId: 'runner-1' },
            activeStepId: 'build',
            craftbook: {
              id: 'sample-book',
              steps: [
                { id: 'build', name: 'Build' },
                { id: 'finish', name: 'Finish', terminal: true },
              ],
            },
            sourceCraftbookIds: [{ catalogId: 'sample-book' }],
          },
        ],
      }),
      // Only an unbound chat exists — the shape the old route created.
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-unbound',
            gezelId: 'runner-1',
            projectId: 'project-1',
            lastActivityAt: '2026-09-04T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({
        gezels: [{ id: 'runner-1', role: 'Workflow Operator' }],
      }),
      listInflightTurns: vi.fn().mockResolvedValue({ inflight: [] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
      sendToChatSession: vi.fn().mockResolvedValue({ accepted: true, sessionId: 'x' }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      mode: 'workflow',
      success: { summary: 'The real workflow completes.' },
    });
    const ctx = { client, meesterId: 'meester', log, logChanged: vi.fn() };
    for (let poll = 0; poll <= RUNNING_WORKFLOW_GRACE_POLLS + 5; poll++) {
      await expect(scenario.successCheck(ctx as unknown as EvalContext)).resolves.toEqual({
        done: false,
      });
    }
    expect(client.messageGezel).not.toHaveBeenCalled();
    expect(client.sendToChatSession).not.toHaveBeenCalled();
    expect(log.mock.calls.map((call) => String(call[0])).join('\n')).toContain(
      'no session has started for active step `build` yet',
    );
  });

  function runningWorkflowFixture(inflight: Array<{ gezelId: string; elapsedMs: number }> = []) {
    const task = {
      projectId: 'project-1',
      num: 1,
      ref: 'T-1',
      title: 'Run workflow',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'runner-1' },
      activeStepId: 'build',
      craftbook: {
        id: 'sample-book',
        steps: [
          { id: 'build', name: 'Build' },
          { id: 'finish', name: 'Finish', terminal: true },
        ],
      },
      sourceCraftbookIds: [{ catalogId: 'sample-book' }],
    };
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockImplementation(() => Promise.resolve({ tasks: [task] })),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-runner',
            gezelId: 'runner-1',
            projectId: 'project-1',
            lastActivityAt: '2026-09-04T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({
        gezels: [{ id: 'runner-1', role: 'Workflow Operator' }],
      }),
      listInflightTurns: vi.fn().mockResolvedValue({
        inflight: inflight.map((turn) => ({ ...turn, projectId: 'project-1' })),
      }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      mode: 'workflow',
      success: { summary: 'The real workflow completes.' },
    });
    return { task, client, scenario };
  }

  it('holds the running-workflow nudge for as long as the owner is mid-turn', async () => {
    const { client, scenario } = runningWorkflowFixture([
      { gezelId: 'runner-1', elapsedMs: 90_000 },
    ]);
    const logChanged = vi.fn();
    for (let poll = 0; poll <= RUNNING_WORKFLOW_GRACE_POLLS + 2; poll++) {
      await expect(
        scenario.successCheck({
          client,
          meesterId: 'meester',
          log: vi.fn(),
          logChanged,
        } as unknown as EvalContext),
      ).resolves.toEqual({ done: false });
    }
    expect(client.messageGezel).not.toHaveBeenCalled();
    const holds = logChanged.mock.calls.map((call) => String(call[1]));
    expect(holds.some((line) => line.includes('start-up grace'))).toBe(true);
    expect(holds.some((line) => line.includes('owner runner-1 is mid-turn'))).toBe(true);
  });

  it('lets a runtime repair policy on the context silence the harness channel', async () => {
    const { task, client, scenario } = runningWorkflowFixture();
    const ctx = {
      client,
      meesterId: 'meester',
      repairPolicy: 'runtime',
      log: vi.fn(),
      logChanged: vi.fn(),
    } as unknown as EvalContext;
    for (let poll = 0; poll <= RUNNING_WORKFLOW_GRACE_POLLS + 2; poll++) {
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
    }
    expect(client.messageGezel).not.toHaveBeenCalled();
    expect(client.listInflightTurns).not.toHaveBeenCalled();

    task.status = 'paused';
    await expect(scenario.successCheck(ctx)).resolves.toEqual(
      expect.objectContaining({ done: true, success: false }),
    );
    expect(client.messageGezel).not.toHaveBeenCalled();
  });

  it('rejects a seeded workspace fixture whose bytes changed', async () => {
    const recordSniff = vi.fn();
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi.fn().mockResolvedValue(new Blob(['changed bytes'])),
      listChatSessions: vi.fn().mockResolvedValue({ sessions: [] }),
      listHistory: vi.fn().mockResolvedValue({
        entries: [
          {
            entryType: 'event',
            kind: 'tool.called',
            details: { name: 'read_file', success: true, path: 'source/original.md' },
          },
        ],
      }),
      listInflightTurns: vi.fn().mockResolvedValue({ inflight: [] }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        ...directWorkerSpec().setup!,
        files: [{ path: 'source/original.md', content: 'original bytes' }],
      },
      success: {
        summary: 'The source remains unchanged.',
        unchangedFixtures: ['source/original.md'],
      },
    });

    await expect(
      scenario.successCheck({
        client,
        meesterId: 'meester',
        log: vi.fn(),
        logChanged: vi.fn(),
        recordSniff,
      } as unknown as EvalContext),
    ).resolves.toEqual({ done: false });
    expect(recordSniff).toHaveBeenCalledWith(
      expect.objectContaining({
        // The remedy clause is load-bearing: naming only the breach left
        // qwen3.8-27b-q4 re-told a fact it already knew for the rest of a
        // craftbook-code-review trial it had already lost by editing a fixture.
        failReason: expect.stringContaining(
          'unchanged fixture source/original.md differs from its seeded content — revert it byte-for-byte',
        ),
      }),
    );
  });

  it('pins task-graph repair feedback to the authoring task assignee', async () => {
    const authoringTask = {
      projectId: 'project-1',
      num: 1,
      ref: 'T-1',
      title: 'Author plan',
      description: 'Run the plan craftbook',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'planner-1' },
      craftbook: { id: 'plan', steps: [{ id: 'frame', name: 'Frame' }] },
      sourceCraftbookIds: [{ catalogId: 'plan' }],
      craftbookParams: { draftRef: 'T-2' },
    };
    const draftTask = {
      projectId: 'project-1',
      num: 2,
      ref: 'T-2',
      title: 'Draft build plan',
      description:
        'Build a small workshop checklist timer with a complete HTML deliverable, acceptance criteria, and verification.',
      status: 'draft',
      outcomes: [
        { id: 'outcome-1', text: 'An index.html checklist timer is created.' },
        { id: 'outcome-2', text: 'The timer has controls.' },
        { id: 'outcome-3', text: 'The final step verifies every outcome.' },
      ],
      craftbook: {
        id: 'draft-plan',
        steps: [{ id: 'implement', name: 'Implement' }],
      },
    };
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({ tasks: [authoringTask] }),
      getTaskByRef: vi.fn().mockResolvedValue(draftTask),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-helper',
            gezelId: 'helper-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:05:00Z',
          },
          {
            id: 'session-planner',
            gezelId: 'planner-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({
        gezels: [
          { id: 'helper-1', role: 'Developer' },
          { id: 'planner-1', role: 'Planner' },
        ],
      }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      craftbookId: 'plan',
      success: {
        summary: 'A draft task plan is authored.',
        taskGraph: {
          requireCraftbookTask: true,
          requireDraftRef: true,
          draft: {
            status: 'draft',
            minDescriptionBytes: 80,
            minOutcomes: 3,
            minSteps: 3,
            requireTerminalVerification: true,
            requireGatedBuildSteps: true,
          },
        },
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith(
      'planner-1',
      expect.objectContaining({
        projectId: 'project-1',
        text: expect.stringContaining('draft T-2 has 1 steps; expected at least 3'),
      }),
    );
    const messageText = client.messageGezel.mock.calls[0]![1].text;
    expect(messageText).toContain('do not write, patch, or create a file named `task-graph.md`');
    expect(messageText).toContain('set_step_deliverable');
    expect(messageText).toContain('add_verification_step');
  });

  it('fails when a structured task requirement is not met even if virtual text checks pass', async () => {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({
        tasks: [
          {
            projectId: 'project-1',
            num: 1,
            ref: 'T-1',
            title: 'Unrelated task',
            status: 'active',
            craftbook: { id: 'other-book', steps: [{ id: 'x', name: 'X' }] },
          },
        ],
      }),
      listChatSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'A craftbook task must exist.',
        taskGraph: {
          requireCraftbookTask: true,
        },
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
  });

  it('does not post immediate sniff feedback before a file deliverable exists', async () => {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi.fn().mockRejectedValue(new Error('not found')),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/index.html exists.',
        deliverables: [{ path: 'index.html', kind: 'html-page', minBytes: 800 }],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.fetchProjectWorkspaceBlob).toHaveBeenCalledWith('project-1', 'index.html');
  });

  it('targets feedback at the failing secondary deliverable', async () => {
    const files = new Map([
      ['report.md', '# Report\n\nThis report is long enough and has a heading.'],
      ['data/audit.json', '{"summary":{"total_records":7}}'],
    ]);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error('not found');
          return new Blob([content]);
        }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-writer',
            gezelId: 'writer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'writer-1', role: 'Analyst' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/report.md and workspace/data/audit.json exist.',
        deliverables: [
          { path: 'report.md', kind: 'markdown-report', minBytes: 10 },
          {
            path: 'data/audit.json',
            kind: 'json',
            minBytes: 2,
            checks: [
              {
                kind: 'jsonPathEquals',
                file: 'data/audit.json',
                path: 'summary.total_records',
                value: 6,
                label: 'use the seeded CSV row count',
              },
            ],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith('writer-1', {
      fromGezelId: 'meester',
      suppressReply: true,
      text: expect.stringContaining('data/audit.json summary.total_records should equal 6'),
      expectedDeliverable: { kind: 'file', filePath: 'data/audit.json' },
      fileTurnIntent: { kind: 'repair-file', path: 'data/audit.json' },
      projectId: 'project-1',
    });
  });

  it('targets secondary semantic failures before primary byte-count failures', async () => {
    const files = new Map([
      ['report.md', '# Report\n\nShort but structurally fine.'],
      ['data/audit.json', '{"summary":{"total_records":7}}'],
    ]);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error('not found');
          return new Blob([content]);
        }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-writer',
            gezelId: 'writer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'writer-1', role: 'Analyst' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/report.md and workspace/data/audit.json exist.',
        deliverables: [
          { path: 'report.md', kind: 'markdown-report', minBytes: 1000 },
          {
            path: 'data/audit.json',
            kind: 'json',
            minBytes: 2,
            checks: [
              {
                kind: 'jsonPathEquals',
                file: 'data/audit.json',
                path: 'summary.total_records',
                value: 6,
                label: 'use the seeded CSV row count',
              },
            ],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith('writer-1', {
      fromGezelId: 'meester',
      suppressReply: true,
      text: expect.stringContaining('data/audit.json summary.total_records should equal 6'),
      expectedDeliverable: { kind: 'file', filePath: 'data/audit.json' },
      fileTurnIntent: { kind: 'repair-file', path: 'data/audit.json' },
      projectId: 'project-1',
    });
    const messageText = client.messageGezel.mock.calls[0]![1].text;
    expect(messageText).not.toContain('report.md is');
  });

  it('targets an empty required implementation before secondary contract failures', async () => {
    const files = new Map([
      ['server.mjs', ''],
      [
        'contract-test.mjs',
        "import { createBookstoreServer } from './server.mjs';\ncreateBookstoreServer();\n",
      ],
    ]);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error('not found');
          return new Blob([content]);
        }),
      listProjectWorkspace: vi.fn().mockResolvedValue({
        files: [...files.keys()].map((path) => ({ path, isDirectory: false })),
      }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-developer',
            gezelId: 'developer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      getChatSession: vi.fn().mockResolvedValue({
        id: 'session-developer',
        messages: [
          {
            role: 'assistant',
            toolCalls: [{ name: 'write_file', success: true, path: 'contract-test.mjs' }],
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'developer-1', role: 'Developer' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      setup: {
        ...directWorkerSpec().setup!,
        files: [{ path: 'source/api-brief.md', content: 'Seeded API facts.' }],
      },
      success: {
        summary: 'workspace/server.mjs and workspace/contract-test.mjs exist.',
        deliverables: [
          {
            path: 'server.mjs',
            kind: 'code-module',
            minBytes: 2200,
          },
          {
            path: 'contract-test.mjs',
            kind: 'code-with-tests',
            minBytes: 2,
            checks: [
              { kind: 'contains', file: 'contract-test.mjs', pattern: 'limit=2|hasMore' },
              { kind: 'nodeScriptPasses', script: 'contract-test.mjs', timeoutMs: 2000 },
            ],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith('developer-1', {
      fromGezelId: 'meester',
      suppressReply: true,
      text: expect.stringContaining('server.mjs is 0 bytes, need ≥ 2200'),
      expectedDeliverable: { kind: 'file', filePath: 'server.mjs' },
      fileTurnIntent: { kind: 'repair-file', path: 'server.mjs' },
      projectId: 'project-1',
    });
    expect(client.messageGezel.mock.calls[0]![1].text).not.toContain('SOURCE_READ_REQUIRED');
  });

  it('targets executable contract failures before ordinary semantic misses', async () => {
    const files = new Map([
      ['openapi.yaml', 'openapi: 3.1.0\ninfo:\n  title: Test\n'],
      ['contract-test.mjs', "throw new Error('runtime contract failed');\n"],
    ]);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error('not found');
          return new Blob([content]);
        }),
      listProjectWorkspace: vi.fn().mockResolvedValue({
        files: [...files.keys()].map((path) => ({ path, isDirectory: false })),
      }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-developer',
            gezelId: 'developer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'developer-1', role: 'Developer' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/openapi.yaml and workspace/contract-test.mjs exist.',
        deliverables: [
          {
            path: 'openapi.yaml',
            kind: 'yaml-spec',
            minBytes: 2,
            checks: [
              {
                kind: 'contains',
                file: 'openapi.yaml',
                pattern: 'ErrorEnvelope',
              },
            ],
          },
          {
            path: 'contract-test.mjs',
            kind: 'code-with-tests',
            minBytes: 2,
            checks: [{ kind: 'nodeScriptPasses', script: 'contract-test.mjs', timeoutMs: 2000 }],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith('developer-1', {
      fromGezelId: 'meester',
      suppressReply: true,
      text: expect.stringContaining('contract-test.mjs did not pass when run with node'),
      expectedDeliverable: { kind: 'file', filePath: 'contract-test.mjs' },
      fileTurnIntent: { kind: 'repair-file', path: 'contract-test.mjs' },
      projectId: 'project-1',
    });
  });

  it('targets implementation semantic failures before dependent contract runtime failures', async () => {
    const files = new Map([
      ['server.mjs', 'export function createBookstoreServer() { return {}; }\n'],
      [
        'contract-test.mjs',
        "throw new Error('AssertionError: POST /books created body title mismatch');\n",
      ],
    ]);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error('not found');
          return new Blob([content]);
        }),
      listProjectWorkspace: vi.fn().mockResolvedValue({
        files: [...files.keys()].map((path) => ({ path, isDirectory: false })),
      }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-developer',
            gezelId: 'developer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'developer-1', role: 'Developer' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/server.mjs and workspace/contract-test.mjs exist.',
        deliverables: [
          {
            path: 'server.mjs',
            kind: 'code-module',
            minBytes: 2,
            checks: [
              {
                kind: 'contains',
                file: 'server.mjs',
                pattern: 'Bearer eval-token',
                label: 'enforce exact Authorization: Bearer eval-token on POST /books',
              },
            ],
          },
          {
            path: 'contract-test.mjs',
            kind: 'code-with-tests',
            minBytes: 2,
            checks: [{ kind: 'nodeScriptPasses', script: 'contract-test.mjs', timeoutMs: 2000 }],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith('developer-1', {
      fromGezelId: 'meester',
      suppressReply: true,
      text: expect.stringContaining('server.mjs is missing required content'),
      expectedDeliverable: { kind: 'file', filePath: 'server.mjs' },
      fileTurnIntent: { kind: 'repair-file', path: 'server.mjs' },
      projectId: 'project-1',
    });
  });

  it('targets implementation modules for contract assertion failures', async () => {
    const files = new Map([
      ['server.mjs', 'export function createBookstoreServer() { return { ok: true }; }\n'],
      [
        'contract-test.mjs',
        "throw new Error('AssertionError [ERR_ASSERTION]: Created book title mismatch\\n+ actual - expected\\n+ undefined\\n- New Test Book');\n",
      ],
    ]);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error('not found');
          return new Blob([content]);
        }),
      listProjectWorkspace: vi.fn().mockResolvedValue({
        files: [...files.keys()].map((path) => ({ path, isDirectory: false })),
      }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-developer',
            gezelId: 'developer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'developer-1', role: 'Developer' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/server.mjs and workspace/contract-test.mjs exist.',
        deliverables: [
          {
            path: 'server.mjs',
            kind: 'code-module',
            minBytes: 2,
          },
          {
            path: 'contract-test.mjs',
            kind: 'code-with-tests',
            minBytes: 2,
            checks: [{ kind: 'nodeScriptPasses', script: 'contract-test.mjs', timeoutMs: 2000 }],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith('developer-1', {
      fromGezelId: 'meester',
      suppressReply: true,
      text: expect.stringContaining('Created book title mismatch'),
      expectedDeliverable: { kind: 'file', filePath: 'server.mjs' },
      fileTurnIntent: { kind: 'repair-file', path: 'server.mjs' },
      projectId: 'project-1',
    });
  });

  it('targets imported code when an executable contract fails inside that dependency', async () => {
    const files = new Map([
      [
        'server.mjs',
        "import { createBookstoreServer } from './server.mjs';\nexport function createBookstoreServer() {}\n",
      ],
      [
        'contract-test.mjs',
        "import { createBookstoreServer } from './server.mjs';\ncreateBookstoreServer();\n",
      ],
    ]);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error('not found');
          return new Blob([content]);
        }),
      listProjectWorkspace: vi.fn().mockResolvedValue({
        files: [...files.keys()].map((path) => ({ path, isDirectory: false })),
      }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-developer',
            gezelId: 'developer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'developer-1', role: 'Developer' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/server.mjs and workspace/contract-test.mjs exist.',
        deliverables: [
          {
            path: 'server.mjs',
            kind: 'code-module',
            minBytes: 2,
          },
          {
            path: 'contract-test.mjs',
            kind: 'code-with-tests',
            minBytes: 2,
            checks: [{ kind: 'nodeScriptPasses', script: 'contract-test.mjs', timeoutMs: 2000 }],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(client.messageGezel).toHaveBeenCalledWith('developer-1', {
      fromGezelId: 'meester',
      suppressReply: true,
      text: expect.stringContaining('server.mjs'),
      expectedDeliverable: { kind: 'file', filePath: 'server.mjs' },
      fileTurnIntent: { kind: 'repair-file', path: 'server.mjs' },
      projectId: 'project-1',
    });
  });

  it('prioritizes semantic repair failures before mild byte-count failures', async () => {
    const content = `# Audit

Claim [A] is supported.

${'Detailed supporting analysis.\n'.repeat(22)}`;
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi.fn().mockResolvedValue(new Blob([content])),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-reviewer',
            gezelId: 'reviewer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'reviewer-1', role: 'Reviewer' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const recordSniff = vi.fn();
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/audit.md contains the citation audit.',
        deliverables: [
          {
            path: 'audit.md',
            kind: 'markdown-report',
            minBytes: 800,
            checks: [
              {
                kind: 'contains',
                file: 'audit.md',
                pattern: 'Finance[\\s\\S]{0,500}Uncited-Claim',
                flags: 'i',
              },
              { kind: 'contains', file: 'audit.md', pattern: 'fix|correction', flags: 'i' },
            ],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff,
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    expect(recordSniff).toHaveBeenCalledWith({
      key: 'craftbook-sample-book',
      score: expect.any(Number),
      bytes: content.length,
      failReason: expect.stringContaining('Finance'),
    });
    expect(client.messageGezel).toHaveBeenCalledWith('reviewer-1', {
      fromGezelId: 'meester',
      suppressReply: true,
      text: expect.stringContaining('Specific failure: audit.md is missing required content'),
      expectedDeliverable: { kind: 'file', filePath: 'audit.md' },
      fileTurnIntent: { kind: 'repair-file', path: 'audit.md' },
      projectId: 'project-1',
    });
    const messageText = client.messageGezel.mock.calls[0]![1].text;
    expect(messageText.indexOf('Finance')).toBeLessThan(messageText.indexOf('bytes, need'));
  });

  it('prioritizes severe byte-count regressions before executable and semantic failures', async () => {
    const files = new Map([['contract-test.mjs', 'stub\n']]);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(async (_projectId: string, path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error('not found');
          return new Blob([content]);
        }),
      listProjectWorkspace: vi.fn().mockResolvedValue({
        files: [...files.keys()].map((path) => ({ path, isDirectory: false })),
      }),
      listChatSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            id: 'session-developer',
            gezelId: 'developer-1',
            projectId: 'project-1',
            lastActivityAt: '2026-06-28T05:00:00Z',
          },
        ],
      }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'developer-1', role: 'Developer' }] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/contract-test.mjs exists and runs.',
        deliverables: [
          {
            path: 'contract-test.mjs',
            kind: 'code-with-tests',
            minBytes: 1500,
            checks: [
              {
                kind: 'contains',
                file: 'contract-test.mjs',
                pattern: 'node:assert/strict',
              },
              { kind: 'nodeScriptPasses', script: 'contract-test.mjs', timeoutMs: 2000 },
            ],
          },
        ],
      },
    });

    const result = await scenario.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext);

    expect(result).toEqual({ done: false });
    const messageText = client.messageGezel.mock.calls[0]![1].text;
    expect(messageText).toContain('contract-test.mjs is 5 bytes, need ≥ 1500');
    expect(messageText.indexOf('bytes, need')).toBeLessThan(messageText.indexOf('node:assert'));
    expect(messageText.indexOf('bytes, need')).toBeLessThan(
      messageText.indexOf('did not pass when run with node'),
    );
  });

  it('fails as model-stuck when repair feedback produces chat activity but no file change', async () => {
    const startedAt = Date.parse('2026-06-28T05:00:00Z');
    let now = startedAt;
    let sessionActivityAt = '2026-06-28T05:00:00Z';
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const content = '# Release\n\nToo short.\n';
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi.fn().mockResolvedValue(new Blob([content])),
      listChatSessions: vi.fn().mockImplementation(() =>
        Promise.resolve({
          sessions: [
            {
              id: 'session-writer',
              gezelId: 'writer-1',
              projectId: 'project-1',
              lastActivityAt: sessionActivityAt,
            },
          ],
        }),
      ),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'writer-1', role: 'Writer' }] }),
      listInflightTurns: vi.fn().mockResolvedValue({ inflight: [] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/press-release.md is substantial.',
        deliverables: [{ path: 'press-release.md', kind: 'markdown-doc', minBytes: 800 }],
      },
    });
    const recordSniff = vi.fn();
    const ctx = {
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff,
    } as unknown as EvalContext;

    try {
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
      // The LAST call is the refinement made once the repair target has
      // been read: press-release.md exists at 22 bytes and merely misses
      // its floor, so the retry-loop guard stays armed. A target that read
      // as absent or empty would report true here and stand the guard down.
      expect(recordSniff).toHaveBeenLastCalledWith({
        key: 'craftbook-sample-book',
        score: 0,
        bytes: content.length,
        failReason: expect.stringContaining('press-release.md'),
        deliverableMissing: false,
      });
      expect(client.messageGezel).toHaveBeenCalledTimes(1);

      now = startedAt + 30_000;
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });

      now = startedAt + 65_000;
      sessionActivityAt = '2026-06-28T05:01:05Z';
      await expect(scenario.successCheck(ctx)).resolves.toEqual({
        done: true,
        success: false,
        failureMode: 'model-stuck',
        reason: expect.stringContaining('stale no-write repair loop'),
      });
      expect(client.messageGezel).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('fails as model-stuck when repair rewrites keep the same failing gate', async () => {
    const startedAt = Date.parse('2026-06-28T05:00:00Z');
    let now = startedAt;
    let sessionActivityAt = '2026-06-28T05:00:00Z';
    let content = '# Audit\n\nClaim [E] should not be here.\n';
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi
        .fn()
        .mockImplementation(() => Promise.resolve(new Blob([content]))),
      listChatSessions: vi.fn().mockImplementation(() =>
        Promise.resolve({
          sessions: [
            {
              id: 'session-writer',
              gezelId: 'writer-1',
              projectId: 'project-1',
              lastActivityAt: sessionActivityAt,
            },
          ],
        }),
      ),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'writer-1', role: 'Reviewer' }] }),
      listInflightTurns: vi.fn().mockResolvedValue({ inflight: [] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/audit.md contains only seeded claims.',
        deliverables: [
          {
            path: 'audit.md',
            kind: 'markdown-report',
            minBytes: 10,
            checks: [
              {
                kind: 'notContains',
                file: 'audit.md',
                pattern: 'Claim \\[E\\]',
                flags: 'i',
                label: 'do not invent audit claims',
              },
            ],
          },
        ],
      },
    });
    const ctx = {
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext;

    try {
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });

      now = startedAt + 30_000;
      content = '# Audit\n\nClaim [E] should still not be here.\n';
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });

      now = startedAt + 65_000;
      sessionActivityAt = '2026-06-28T05:01:05Z';
      content = '# Audit\n\nClaim [E] remains despite another rewrite.\n';
      await expect(scenario.successCheck(ctx)).resolves.toEqual({
        done: true,
        success: false,
        failureMode: 'model-stuck',
        reason: expect.stringContaining('was rewritten 2 time(s) but kept failing the same gate'),
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('does not fail a stale file while the target project has a young inflight turn', async () => {
    const startedAt = Date.parse('2026-06-28T05:00:00Z');
    let now = startedAt;
    let sessionActivityAt = '2026-06-28T05:00:00Z';
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const content = '# Release\n\nToo short.\n';
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi.fn().mockResolvedValue(new Blob([content])),
      listChatSessions: vi.fn().mockImplementation(() =>
        Promise.resolve({
          sessions: [
            {
              id: 'session-writer',
              gezelId: 'writer-1',
              projectId: 'project-1',
              lastActivityAt: sessionActivityAt,
            },
          ],
        }),
      ),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'writer-1', role: 'Writer' }] }),
      listInflightTurns: vi.fn().mockResolvedValue({
        inflight: [
          {
            sessionId: 'session-writer',
            gezelId: 'writer-1',
            projectId: 'project-1',
            elapsedMs: 75_000,
          },
        ],
      }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/press-release.md is substantial.',
        deliverables: [{ path: 'press-release.md', kind: 'markdown-doc', minBytes: 800 }],
      },
    });
    const ctx = {
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext;

    try {
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
      now = startedAt + 30_000;
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
      now = startedAt + 65_000;
      sessionActivityAt = '2026-06-28T05:01:05Z';
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
    } finally {
      nowSpy.mockRestore();
    }
  });

  function staleRepairFixture(opts: {
    inflight: () => Array<{ sessionId: string; gezelId: string; elapsedMs: number }>;
    lastToolAgoMs?: () => number;
    now: () => number;
    activityAt: () => string;
  }) {
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      fetchProjectWorkspaceBlob: vi.fn().mockResolvedValue(new Blob(['# Release\n\nToo short.\n'])),
      listChatSessions: vi.fn().mockImplementation(() =>
        Promise.resolve({
          sessions: [
            {
              id: 'session-writer',
              gezelId: 'writer-1',
              projectId: 'project-1',
              lastActivityAt: opts.activityAt(),
            },
          ],
        }),
      ),
      listGezels: vi.fn().mockResolvedValue({ gezels: [{ id: 'writer-1', role: 'Writer' }] }),
      listInflightTurns: vi.fn().mockImplementation(() =>
        Promise.resolve({
          inflight: opts.inflight().map((turn) => ({ ...turn, projectId: 'project-1' })),
        }),
      ),
      listSessionTelemetry: vi.fn().mockImplementation(() => {
        const capturedAt = opts.now();
        const turns = opts.inflight();
        return Promise.resolve({
          capturedAt,
          sessions: turns.map((turn) => ({
            sessionId: turn.sessionId,
            currentTurn: { startedAt: capturedAt - turn.elapsedMs, toolCalls: 4 },
            lastToolActivityAt: capturedAt - (opts.lastToolAgoMs?.() ?? turn.elapsedMs),
          })),
        });
      }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/press-release.md is substantial.',
        deliverables: [{ path: 'press-release.md', kind: 'markdown-doc', minBytes: 800 }],
      },
    });
    const ctx = {
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: vi.fn(),
    } as unknown as EvalContext;
    return { client, scenario, ctx };
  }

  it('keeps waiting on a turn past four minutes that is still calling tools', async () => {
    // A repair turn 242 s in, 30 s after its last tool call, was stopped while
    // it re-read evidence after two refused writes (deep-security-review,
    // qwen3.8-flash-next, 2026-12-08).
    const startedAt = Date.parse('2026-06-28T05:00:00Z');
    let now = startedAt;
    let activityAt = '2026-06-28T05:00:00Z';
    let lastToolAgoMs = 30_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { client, scenario, ctx } = staleRepairFixture({
      inflight: () => [{ sessionId: 'session-writer', gezelId: 'writer-1', elapsedMs: 300_000 }],
      lastToolAgoMs: () => lastToolAgoMs,
      now: () => now,
      activityAt: () => activityAt,
    });
    try {
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
      expect(client.messageGezel).toHaveBeenCalledTimes(1);
      now = startedAt + 30_000;
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
      now = startedAt + 65_000;
      activityAt = '2026-06-28T05:01:05Z';
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });

      lastToolAgoMs = 290_000;
      now = startedAt + 95_000;
      await expect(scenario.successCheck(ctx)).resolves.toMatchObject({
        done: true,
        success: false,
        reason: expect.stringContaining('stale no-write repair loop'),
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('starts the stale no-write window when the repair feedback goes out', async () => {
    // The window used to start when the failure was first seen, while the
    // nudge was still held behind the writer's turn, so the model's answer
    // to it was judged on a clock that had mostly run already.
    const startedAt = Date.parse('2026-06-28T05:00:00Z');
    let now = startedAt;
    let activityAt = '2026-06-28T05:00:00Z';
    let writerMidTurn = true;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { client, scenario, ctx } = staleRepairFixture({
      inflight: () =>
        writerMidTurn
          ? [{ sessionId: 'session-writer', gezelId: 'writer-1', elapsedMs: 30_000 }]
          : [],
      now: () => now,
      activityAt: () => activityAt,
    });
    try {
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
      expect(client.messageGezel).not.toHaveBeenCalled();

      writerMidTurn = false;
      now = startedAt + 70_000;
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });
      expect(client.messageGezel).toHaveBeenCalledTimes(1);

      now = startedAt + 100_000;
      activityAt = '2026-06-28T05:01:40Z';
      await expect(scenario.successCheck(ctx)).resolves.toEqual({ done: false });

      now = startedAt + 135_000;
      await expect(scenario.successCheck(ctx)).resolves.toMatchObject({
        done: true,
        success: false,
        reason: expect.stringContaining('for 65s'),
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it.each([
    { where: 'the trial', ctxPolicy: 'runtime' as const, specPolicy: undefined },
    { where: 'the test', ctxPolicy: undefined, specPolicy: 'runtime' as const },
  ])(
    'reports unread seeded inputs instead of failing when $where sets the runtime repair policy',
    async ({ ctxPolicy, specPolicy }) => {
      const client = {
        listProjects: vi
          .fn()
          .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
        fetchProjectWorkspaceBlob: vi.fn().mockResolvedValue(new Blob(['complete output'])),
        listChatSessions: vi.fn().mockResolvedValue({ sessions: [] }),
        messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
      };
      const scenario = craftbookScenarioFromSpec({
        ...directWorkerSpec(),
        ...(specPolicy ? { repairPolicy: specPolicy } : {}),
        setup: {
          ...directWorkerSpec().setup!,
          files: [{ path: 'source/input.md', content: 'Seeded facts.' }],
        },
        success: {
          summary: 'workspace/out.md exists.',
          deliverables: [{ path: 'out.md', kind: 'generic-file', minBytes: 10 }],
        },
      });
      const logChanged = vi.fn();
      const result = await scenario.successCheck({
        client,
        meesterId: 'meester',
        ...(ctxPolicy ? { repairPolicy: ctxPolicy } : {}),
        log: vi.fn(),
        logChanged,
        recordSniff: vi.fn(),
      } as unknown as EvalContext);

      expect(result).toMatchObject({ done: true, success: true });
      expect(logChanged).toHaveBeenCalledWith(
        expect.stringContaining(':seeded-reads'),
        expect.stringContaining('seeded input(s) not read: source/input.md'),
      );
      expect(client.messageGezel).not.toHaveBeenCalled();
    },
  );
});

describe('outcome-rendered tasks are judged on results', () => {
  const outlinePattern = '(?:^|\\n)##\\s+Slide\\s+1';
  function outcomeFixture() {
    const task = {
      projectId: 'project-1',
      num: 1,
      ref: 'T-1',
      title: 'Build the deck',
      status: 'complete',
      artifactDir: 'tasks/1',
      activeStepId: 'outcome',
      assignee: { kind: 'gezel', gezelId: 'runner-1' },
      sourceCraftbookIds: [{ role: 'main', catalogId: 'sample-book' }],
      craftbook: {
        id: 'sample-book',
        renderedAs: 'outcome' as 'outcome' | undefined,
        contract: {
          goal: 'A deck.',
          deliverables: [{ id: 'deck', path: 'deck.md', kind: 'markdown-doc', description: 'd' }],
          criteria: [],
        },
        steps: [{ id: 'outcome', name: 'Deliver the outcome', terminal: true }],
        sourceSteps: [
          {
            id: 'outline',
            name: 'Outline',
            advanceWhen: { file: 'tasks/1/outline.md', artifact: true },
          },
          { id: 'write', name: 'Write', advanceWhen: { file: 'deck.md' } },
        ],
      },
    };
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockImplementation(() => Promise.resolve({ tasks: [task] })),
      fetchProjectWorkspaceBlob: vi.fn().mockImplementation(async (_id: string, path: string) => {
        if (path !== 'deck.md') throw new Error('not found');
        return new Blob(['# Context\n\n# The argument\n\n# Next steps\n']);
      }),
      readProjectArtifact: vi.fn().mockRejectedValue(new Error('not found')),
      listChatSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    };
    const scenario = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      mode: 'workflow',
      success: {
        summary: 'The deck exists.',
        deliverables: [
          {
            path: '{{task.dir}}/outline.md',
            kind: 'markdown-doc',
            artifact: true,
            checks: [
              {
                kind: 'contains',
                file: '{{task.dir}}/outline.md',
                pattern: outlinePattern,
                artifact: true,
              },
            ],
          },
          { path: 'deck.md', kind: 'markdown-doc', minBytes: 20 },
        ],
      },
    });
    const trial = (state: Map<string, unknown>, log = vi.fn()) =>
      scenario.successCheck({
        client,
        meesterId: 'meester',
        repairPolicy: 'runtime',
        log,
        logChanged: vi.fn(),
        recordSniff: vi.fn(),
        state,
      } as unknown as EvalContext);
    return { task, trial };
  }

  it("drops the recipe's process files for a task the auto strategy rendered as an outcome", async () => {
    // On device the auto strategy renders contracted books as outcomes with
    // procedure: none, so the owner never sees the recipe's `## Slide N`
    // outline it was graded on (scorecard 2026-12-04, powerpoint-deck).
    const { trial } = outcomeFixture();
    const log = vi.fn();
    await expect(trial(new Map(), log)).resolves.toMatchObject({ done: true, success: true });
    expect(log).toHaveBeenCalledWith(
      "[outcome] T-1 rendered as an outcome; not judging the recipe's process files: {{task.dir}}/outline.md",
    );
  });

  it('settles the scope per trial, so a stepwise trial after an outcome one keeps the recipe', async () => {
    const { task, trial } = outcomeFixture();
    await expect(trial(new Map())).resolves.toMatchObject({ done: true, success: true });

    task.craftbook.renderedAs = undefined;
    await expect(trial(new Map())).resolves.toMatchObject({
      done: true,
      success: false,
      reason: expect.stringContaining('outline.md'),
    });
  });

  it('waits for a draft to activate before deciding how it renders', async () => {
    const { task, trial } = outcomeFixture();
    const state = new Map<string, unknown>();
    task.status = 'draft';
    task.craftbook.renderedAs = undefined;
    await trial(state);

    task.status = 'complete';
    task.craftbook.renderedAs = 'outcome';
    await expect(trial(state)).resolves.toMatchObject({ done: true, success: true });
  });
});

describe('prioritizeRepairFailures — structural totals outrank per-record treadmills', () => {
  it('leads with count/conservation floors, demotes per-record field misses', () => {
    const failures = [
      'albums/lake-weekend.json: record 4 is missing required field "caption"',
      'albums/lake-weekend.json: 8 record(s), need ≥ 10',
      'albums/lake-weekend.json: output carries 8 value(s) matching /(IMG_\\d{4}\\.jpg)/, need ≥ 10 — the transform must preserve the source values, not drop them.',
      'report.md is missing required content: the cull is explained',
    ];
    const ordered = prioritizeRepairFailures(failures);
    expect(ordered[0]).toContain('8 record(s), need ≥ 10');
    expect(ordered[1]).toContain('output carries 8 value(s)');
    expect(ordered[ordered.length - 1]).toContain('record 4 is missing');
  });

  it('keeps executable failures ahead of structural totals', () => {
    const failures = [
      'albums/x.json: record 2 is missing required field "caption"',
      'albums/x.json: 8 record(s), need ≥ 10',
      'checks/verify.mjs did not pass when run with node: exit=1',
    ];
    const ordered = prioritizeRepairFailures(failures);
    expect(ordered[0]).toContain('did not pass when run with node');
    expect(ordered[1]).toContain('8 record(s), need ≥ 10');
  });
});

describe('craftbook runtime history expectations', () => {
  it('matches event kind and exact detail fields', async () => {
    const client = {
      listHistory: vi.fn().mockResolvedValue({
        entries: [
          {
            entryType: 'event',
            id: 'h1',
            at: '2026-08-09T00:00:00Z',
            kind: 'tool.gated',
            projectId: 'project-1',
            summary: '[PreToolUse] rm: ask',
            details: {
              craftbookId: 'careful-mode',
              decision: 'ask',
              tool: 'delete_path',
            },
          },
        ],
      }),
    };

    await expect(
      evaluateHistoryExpectations(client as never, 'project-1', [
        {
          kind: 'tool.gated',
          details: { craftbookId: 'careful-mode', decision: 'ask', tool: 'delete_path' },
        },
      ]),
    ).resolves.toEqual([]);
    await expect(
      evaluateHistoryExpectations(client as never, 'project-1', [
        {
          kind: 'tool.gated',
          details: { craftbookId: 'careful-mode', decision: 'deny', tool: 'delete_path' },
        },
      ]),
    ).resolves.toEqual([
      'history tool.gated matched 0/1 (craftbookId="careful-mode", decision="deny", tool="delete_path")',
    ]);
    await expect(
      evaluateHistoryExpectations(client as never, 'project-1', [
        {
          kind: 'tool.gated',
          minEntries: 0,
          maxEntries: 0,
          details: { craftbookId: 'careful-mode', decision: 'ask' },
        },
      ]),
    ).resolves.toEqual(['history tool.gated matched 1; expected at most 0']);
  });
});

describe('staleNoWriteTargetIsFailing', () => {
  it('does not arm the stale watchdog against an already-passing deliverable', () => {
    // craftbook-invoice-run at 7/8: report.md complete, and the only
    // outstanding gate names a DIRECTORY, so no failure mentions any
    // deliverable and the repair target fell back to deliverables[0].
    // report.md not changing is the correct state for a finished file.
    expect(
      staleNoWriteTargetIsFailing(
        [
          'found 0 html file(s) in invoices/, need >= 3 — create the missing html file(s) under invoices/.',
        ],
        'report.md',
      ),
    ).toBe(false);
  });

  it('still arms when the failure names the target', () => {
    // codemod-sweep, the case the watchdog was built for: the failing
    // gate is about the very file that stopped changing.
    expect(
      staleNoWriteTargetIsFailing(
        ['tasks/eval/sites.md is missing required content: the new name'],
        'tasks/eval/sites.md',
      ),
    ).toBe(true);
  });

  it('arms on a bare path mention as well as a structured reference', () => {
    expect(
      staleNoWriteTargetIsFailing(['out/report.md is 0 bytes, need >= 80'], 'out/report.md'),
    ).toBe(true);
  });

  it('is false with no failures at all', () => {
    expect(staleNoWriteTargetIsFailing([], 'report.md')).toBe(false);
  });
});

describe('repairDeliverableForFailures', () => {
  const spec = {
    success: {
      deliverables: [
        { path: 'reviews/rev-eval-1/report.md' },
        { path: 'reviews/rev-eval-1/findings.json' },
      ],
    },
  } as unknown as CraftbookEvalSpec;

  it('returns nothing when no failure is about a deliverable', () => {
    // craftbook-code-review's last outstanding gate. `src/payment.js` is a
    // FIXTURE a review must not modify — a real failure, well caught — and
    // it is not a deliverable. The old `?? deliverables[0]` answered
    // report.md, which was passing, and the model spent eleven minutes
    // being told to edit it before being killed for rewriting it.
    expect(
      repairDeliverableForFailures(spec, [
        'unchanged fixture src/payment.js differs from its seeded content',
      ]),
    ).toBeUndefined();
  });

  it('returns nothing for a directory-glob gate either', () => {
    // craftbook-invoice-run at 7/8.
    expect(
      repairDeliverableForFailures(spec, ['found 0 html file(s) in invoices/, need >= 3']),
    ).toBeUndefined();
  });

  it('still picks the deliverable a failure names', () => {
    expect(
      repairDeliverableForFailures(spec, [
        'reviews/rev-eval-1/findings.json is 0 bytes, need >= 400',
      ])?.path,
    ).toBe('reviews/rev-eval-1/findings.json');
  });

  it('falls back to a bare substring mention', () => {
    expect(
      repairDeliverableForFailures(spec, ['could not parse reviews/rev-eval-1/findings.json'])
        ?.path,
    ).toBe('reviews/rev-eval-1/findings.json');
  });
});

describe('virtual repair target does not starve deliverables', () => {
  /**
   * The plateau rule as a pure predicate. `repairVirtualTargetForFailures`
   * matches "task sourced from craftbook …", i.e. the not-yet-terminal
   * failure, which holds for nearly a whole trial. Before this, that one
   * message owned the repair channel start to finish: on the 2026-09-04 smoke
   * run codemod-sweep's review.md and invoice-run's report.md each had a
   * concrete, correctable error and each received ZERO repair nudges.
   */
  const holdsChannel = (pollsAtSameScore: number, limit = 12) => pollsAtSameScore < limit;

  it('keeps the channel while the score is still moving', () => {
    expect(holdsChannel(0)).toBe(true);
    expect(holdsChannel(11)).toBe(true);
  });

  it('yields the channel once the score has plateaued', () => {
    expect(holdsChannel(12)).toBe(false);
    expect(holdsChannel(30)).toBe(false);
  });

  it('a score change resets the hold', () => {
    // The driver rebuilds { score, polls: 0 } whenever `passed` changes, so a
    // scenario that is genuinely advancing never reaches the limit.
    let state = { score: 7, polls: 11 };
    const passed = 8;
    if (state.score !== passed) state = { score: passed, polls: 0 };
    expect(holdsChannel(state.polls)).toBe(true);
  });
});

describe('craftbook step milestones', () => {
  const walk = (
    steps: Array<{ id: string; attemptCount?: number; gateAttempts?: number }>,
    status = 'active',
  ) => [{ status, craftbook: { steps } }];

  // INCIDENT (craftbook-spreadsheet-model, 2026-09-30): scope → build →
  // evaluate → build held one plateau key at checks=5/6, because the failing
  // check ("has not reached a terminal step") is unchanged by the whole walk.
  it('rises when the task loops back into a step', () => {
    const firstPass = craftbookStepMilestones(
      walk([
        { id: 'scope', attemptCount: 1 },
        { id: 'build', attemptCount: 1 },
        { id: 'evaluate', attemptCount: 1 },
      ]),
    );
    const loopedBack = craftbookStepMilestones(
      walk([
        { id: 'scope', attemptCount: 1 },
        { id: 'build', attemptCount: 2 },
        { id: 'evaluate', attemptCount: 1 },
      ]),
    );
    expect(firstPass).toBe(3);
    expect(loopedBack).toBe(4);
  });

  it('stops rising once a looping step passes the cap', () => {
    const atCap = craftbookStepMilestones(
      walk([
        { id: 'build', attemptCount: CRAFTBOOK_STEP_MILESTONE_CAP },
        { id: 'evaluate', attemptCount: CRAFTBOOK_STEP_MILESTONE_CAP },
      ]),
    );
    const pastCap = craftbookStepMilestones(
      walk([
        { id: 'build', attemptCount: CRAFTBOOK_STEP_MILESTONE_CAP + 6 },
        { id: 'evaluate', attemptCount: CRAFTBOOK_STEP_MILESTONE_CAP + 5 },
      ]),
    );
    expect(pastCap).toBe(atCap);
    expect(atCap).toBe(2 * CRAFTBOOK_STEP_MILESTONE_CAP);
  });

  it('does not count gate rejections, which hold a step without re-activating it', () => {
    const before = craftbookStepMilestones(walk([{ id: 'build', attemptCount: 1 }]));
    const afterRejections = craftbookStepMilestones(
      walk([{ id: 'build', attemptCount: 1, gateAttempts: 7 }]),
    );
    expect(afterRejections).toBe(before);
  });

  it('counts finishing the task', () => {
    const steps = [{ id: 'build', attemptCount: 1 }];
    expect(craftbookStepMilestones(walk(steps, 'complete'))).toBe(
      craftbookStepMilestones(walk(steps, 'active')) + 1,
    );
    expect(craftbookStepMilestones([])).toBe(0);
  });

  it('rides every workflow sniff, and only workflow sniffs', async () => {
    const task = {
      projectId: 'project-1',
      num: 1,
      ref: 'T-1',
      title: 'Run workflow',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'runner-1' },
      activeStepId: 'evaluate',
      craftbook: {
        id: 'sample-book',
        steps: [
          { id: 'build', name: 'Build', attemptCount: 2 },
          { id: 'evaluate', name: 'Evaluate', attemptCount: 1, gateAttempts: 4 },
          { id: 'finish', name: 'Finish', terminal: true },
        ],
      },
      sourceCraftbookIds: [{ catalogId: 'sample-book' }],
    };
    const client = {
      listProjects: vi
        .fn()
        .mockResolvedValue({ projects: [{ id: 'project-1', name: 'Sample Project' }] }),
      listProjectTasks: vi.fn().mockResolvedValue({ tasks: [task] }),
      listChatSessions: vi.fn().mockResolvedValue({ sessions: [] }),
      listGezels: vi.fn().mockResolvedValue({ gezels: [] }),
      listInflightTurns: vi.fn().mockResolvedValue({ inflight: [] }),
      messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
      sendToChatSession: vi.fn().mockResolvedValue({ accepted: true, sessionId: 'x' }),
    };
    const recordSniff = vi.fn();
    const workflow = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      mode: 'workflow',
      success: { summary: 'The real workflow completes.' },
    });
    await workflow.successCheck({
      client,
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff,
    } as unknown as EvalContext);
    expect(recordSniff).toHaveBeenCalled();
    for (const [sniff] of recordSniff.mock.calls) {
      expect(sniff.milestones).toBe(3);
    }

    const artifactRecord = vi.fn();
    const artifactTask = craftbookScenarioFromSpec({
      ...directWorkerSpec(),
      success: {
        summary: 'workspace/out.md exists.',
        deliverables: [{ path: 'out.md', kind: 'generic-file', minBytes: 10 }],
      },
    });
    await artifactTask.successCheck({
      client: {
        ...client,
        fetchProjectWorkspaceBlob: vi.fn().mockResolvedValue(new Blob(['complete output'])),
      },
      meesterId: 'meester',
      log: vi.fn(),
      logChanged: vi.fn(),
      recordSniff: artifactRecord,
    } as unknown as EvalContext);
    expect(artifactRecord).toHaveBeenCalled();
    for (const [sniff] of artifactRecord.mock.calls) {
      expect(sniff).not.toHaveProperty('milestones');
    }
  });
});

describe('package scripts in the trial home', () => {
  // Parses every gilde sidecar on first load: under 1 s alone, past 5 s when
  // the full suite's workers contend for the disk and CPU.
  it('turns them on only for a book that declares package commands', async () => {
    const { loadCraftbookTestSpecsSync } = await import('./test-spec-loader.ts');
    const { evalSpecFromTestSpec } = await import('./adapter.ts');
    const scenarioFor = (id: string) => {
      const loaded = loadCraftbookTestSpecsSync().find((spec) => spec.craftbookId === id);
      expect(loaded, id).toBeDefined();
      return craftbookScenarioFromSpec(evalSpecFromTestSpec(loaded!));
    };
    for (const id of ['bug-fix-tdd', 'codemod-sweep', 'refactor-module']) {
      expect(scenarioFor(id).packageScripts, id).toBe(true);
    }
    expect(scenarioFor('press-release').packageScripts).toBeUndefined();
  }, 30_000);
});

describe('outsideToolProjectAbout', () => {
  it('gives an outside tool the eval facts without Gezel tool names or the drawer', () => {
    const spec: CraftbookEvalSpec = {
      ...directWorkerSpec(),
      setup: {
        projectName: 'Sweep',
        about: 'A tiny profile module.',
        files: [
          { path: 'src/api.js', content: 'x' },
          { path: 'tests/verify-sweep.mjs', content: 'x' },
        ],
      },
      success: {
        summary: 'renamed',
        checks: [{ kind: 'nodeScriptPasses', script: 'tests/verify-sweep.mjs' } as never],
        deliverables: [
          { path: 'report.md', kind: 'markdown-doc' },
          { path: '{{task.dir}}/change-notes.md', kind: 'markdown-notes', artifact: true },
          { path: 'tasks/eval/readout.md', kind: 'markdown-doc', artifact: true },
        ],
      },
    };

    const about = outsideToolProjectAbout(spec, ['tasks/eval/readout.md']);

    expect(about).toContain('A tiny profile module.');
    expect(about).toContain('Inputs: `src/api.js`.');
    expect(about).toContain('Required deliverables: `report.md`, `tasks/eval/readout.md`.');
    expect(about).not.toMatch(
      /write_artifact|read_artifact|read_file|drawer|change-notes|verify-sweep/,
    );
  });
});

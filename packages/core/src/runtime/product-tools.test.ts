import { describe, expect, it, vi } from 'vitest';
import { securityPolicyForLevel } from '../security/policy.js';
import { portableToolResultText } from './portable-tool-results.js';
import {
  PERSON_MEMORY_NEEDS_USER_TURN_HINT,
  type PortableCompute,
  type PortableToolActions,
  executePortableTool,
  personDirectedSession,
  portableToolSurface,
} from './product-tools.js';
import { portableFixture } from './test-files.js';
import { runPortableToolLoop } from './tool-loop.js';

const actions: PortableToolActions = {
  recruit: async () => {
    throw new Error('unexpected recruitment');
  },
  templates: () => [],
  createTask: async () => {},
  completeTask: async () => {},
  assertHandoffAllowed: () => {},
  message: async () => {},
  startProject: async () => {},
};
async function fixture() {
  const { store } = portableFixture();
  await store.ensureLayout();
  const gezel = await store.createGezel({ name: 'Noor', role: 'Generalist' });
  const session = await store.createSession({ gezelId: gezel.id, providerName: 'llama-cpp' });
  return { store, gezel, session };
}

describe('portable tool authority and durable effects', () => {
  it('keeps document generation local to the session and obeys the step’s toolset ceiling', async () => {
    const { store, session, gezel } = await fixture();
    const documents = { run: vi.fn(async () => ({ results: [] })) };
    const hasDocuments = (await portableToolSurface(store, session, false, [], true)).map(
      (t) => t.name,
    );
    expect(hasDocuments).toEqual(
      expect.arrayContaining(['convert_document', 'inspect_document', 'save_artifact']),
    );
    const input = {
      source: { kind: 'markdown', markdown: 'Estimate' },
      targets: [{ format: 'pdf' }],
    };
    await executePortableTool(store, session, 'convert_document', input, { ...actions, documents });
    expect(documents.run).toHaveBeenCalledWith('convert_document', input, session, expect.any(Set));
    await expect(
      executePortableTool(store, session, 'convert_document', input, actions),
    ).rejects.toThrow(/unavailable/);
    const task = await store.createTask('default', {
      title: 'Review',
      description: 'Review the price and availability of each item in the saved estimate.',
      assignee: { kind: 'gezel', gezelId: gezel.id },
      steps: [{ name: 'Review', terminal: true, toolPolicy: { disallowToolsets: ['docblocks'] } }],
    });
    const review = await store.createSession({
      gezelId: gezel.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
      providerName: 'llama-cpp',
    });
    await expect(
      executePortableTool(store, review, 'convert_document', input, { ...actions, documents }),
    ).rejects.toThrow(/unavailable/);
  });
  it('works out numbers and queries from the files this gezel may read', async () => {
    const { store, gezel, session } = await fixture();
    const read = async (_code: string, options: { readFile(path: string): Promise<string> }) => ({
      ok: true,
      output: await options.readFile(_code),
      filesRead: [_code],
      notes: [],
    });
    const compute = {
      maxFileChars: 40,
      calculate: vi.fn(read),
      sql: vi.fn<PortableCompute['sql']>(async (request) => ({
        ok: true,
        output: `${request.load.length} loaded, ${request.run.length} run`,
        notes: [],
      })),
    };
    const using = { ...actions, compute };
    const names = async (on = true) =>
      (await portableToolSurface(store, session, false, [], false, on)).map((tool) => tool.name);
    expect(await names()).toEqual(expect.arrayContaining(['calculate', 'run_sql']));
    expect(await names(false)).not.toEqual(expect.arrayContaining(['calculate']));
    await expect(
      executePortableTool(store, session, 'calculate', { code: '1' }, actions),
    ).rejects.toThrow('unavailable');

    await store.writeFile('workspace', 'default', 'oct.csv', 'x\n1\n');
    await store.writeFile('workspace', 'default', 'query.sql', 'SELECT x FROM oct');
    await store.writeFile('artifacts', 'default', 'tasks/1/oct.csv', 'x\n2\n');
    const calculate = async (code: string) => {
      const raw = await executePortableTool(store, session, 'calculate', { code }, using);
      return (await portableToolResultText(store, session, 'calculate', { code }, raw))?.text;
    };
    // The names a model uses for a file, whichever drawer it is in.
    expect(await calculate('./oct.csv')).toBe('x\n1\n\n\nWorked out from: ./oct.csv');
    expect(await calculate('workspace/oct.csv')).toContain('x\n1');
    expect(await calculate('artifacts/tasks/1/oct.csv')).toContain('x\n2');
    await expect(calculate('gone.csv')).rejects.toThrow('There is no file at gone.csv');
    await expect(calculate('../../config.json')).rejects.toThrow(/could not be read|no file/);
    await expect(calculate('book.xlsx')).rejects.toThrow('cannot be read as text');

    const sql = (input: Record<string, unknown>) =>
      executePortableTool(store, session, 'run_sql', input, using);
    // The query is listed with the data, and still runs.
    expect(await sql({ load: ['oct.csv', 'query.sql'] })).toMatchObject({
      output: '1 loaded, 1 run',
      filesRead: ['oct.csv', 'query.sql'],
    });
    await expect(sql({})).rejects.toThrow('Say what to run');
    await store.writeFile('workspace', 'default', 'big.csv', 'x\n'.repeat(40));
    await expect(sql({ load: ['big.csv'], sql: 'SELECT 1' })).rejects.toThrow('too large');
    compute.sql.mockResolvedValueOnce({
      ok: false,
      error: 'sql line 1: no',
      output: '',
      notes: [],
    });
    await expect(sql({ sql: 'SELECT no' })).rejects.toThrow('sql line 1: no');

    // Neither changes the project, so a read-only one still answers.
    await store.updateProject('default', { status: 'readonly' });
    expect(await sql({ sql: 'SELECT 1' })).toMatchObject({ output: '0 loaded, 1 run' });
    await store.updateProject('default', { status: 'active' });

    // A step that may read only artifacts cannot reach the workspace this way.
    const task = await store.createTask('default', {
      title: 'Add up',
      description: 'Add up the figures in the saved artifact and report the total.',
      assignee: { kind: 'gezel', gezelId: gezel.id },
      steps: [{ name: 'Add', toolPolicy: { allowTools: ['calculate', 'read_artifact'] } }],
    });
    const step = await store.createSession({
      gezelId: gezel.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
      providerName: 'llama-cpp',
    });
    await expect(
      executePortableTool(store, step, 'calculate', { code: 'oct.csv' }, using),
    ).rejects.toThrow('There is no file at oct.csv');

    await store.writeConfig({ securityPolicy: securityPolicyForLevel('super-lockdown') });
    expect(await names()).not.toContain('calculate');
    expect(await names()).toContain('run_sql');
  });
  it('refuses permission changes on a host without the grant handler', async () => {
    const { store, session } = await fixture();
    const askQuestion = vi.fn();
    await expect(
      executePortableTool(
        store,
        session,
        'ask_user_question',
        {
          question: 'May I save this?',
          permissionRequest: 'workspace-write',
        },
        { ...actions, askQuestion },
      ),
    ).rejects.toThrow('desktop app');
    expect(askQuestion).not.toHaveBeenCalled();
  });
  it('applies the same exact authored step ceiling before advertising and executing', async () => {
    const { store, gezel } = await fixture();
    const task = await store.createTask('default', {
      title: 'Read report',
      description: 'Read the project report and identify the decisions that need review.',
      steps: [
        { name: 'Review', prompt: 'Read the file', toolPolicy: { allowTools: ['read_file'] } },
      ],
    });
    const session = await store.createSession({
      gezelId: gezel.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
      providerName: 'llama-cpp',
    });
    expect((await portableToolSurface(store, session)).map((tool) => tool.name)).toEqual([
      'read_file',
    ]);
    await expect(
      executePortableTool(
        store,
        session,
        'write_file',
        { path: 'report.md', content: 'bad' },
        actions,
      ),
    ).rejects.toThrow('unavailable');
    expect(await store.readFile('workspace', 'default', 'report.md')).toBeNull();
  });

  it('narrows a stepwise step to its deliverable kit, keeping what the procedure names', async () => {
    const { store, gezel } = await fixture();
    const task = await store.createTask('default', {
      title: 'Summarise notes',
      description: 'Summarise the meeting notes into a short list of decisions and owners.',
      executionMode: 'stepwise',
      steps: [
        {
          name: 'Summarise',
          prompt: 'Read the notes and write `tasks/1/summary.md` with `write_artifact`.',
          advanceWhen: { file: 'tasks/1/summary.md', artifact: true },
        },
      ],
    });
    const session = await store.createSession({
      gezelId: gezel.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
      providerName: 'llama-cpp',
    });
    const tools = (await portableToolSurface(store, session)).map((tool) => tool.name);
    expect(tools).toEqual(expect.arrayContaining(['write_artifact', 'read_artifact', 'read_file']));
    // Memory survives every narrowing, recall as much as saving.
    expect(tools).toEqual(expect.arrayContaining(['search_memory', 'save_memory']));
    expect(tools).not.toContain('write_file');
    await expect(
      executePortableTool(store, session, 'write_file', { path: 'x.md', content: 'x' }, actions),
    ).rejects.toThrow('unavailable');
    const open = await store.createTask('default', {
      title: 'Talk it through',
      description: 'Talk through the meeting notes and agree on what matters most.',
      executionMode: 'stepwise',
      steps: [{ name: 'Discuss', prompt: 'Talk it through with the person.' }],
    });
    const openSession = await store.createSession({
      gezelId: gezel.id,
      taskRef: open.ref,
      stepId: open.activeStepId,
      providerName: 'llama-cpp',
    });
    expect((await portableToolSurface(store, openSession)).map((tool) => tool.name)).toContain(
      'write_file',
    );
  });

  it('changes one part of a saved artifact and leaves the workspace file of that name alone', async () => {
    const { store, session } = await fixture();
    const run = (name: string, args: Record<string, unknown>) =>
      executePortableTool(store, session, name, args, actions);
    const path = 'tasks/1/report.md';
    await run('write_artifact', { path, content: '# October\n\nTotal: 46,900\n' });
    await run('write_file', { path, content: 'Total: 46,900\n' });
    const edited = await run('replace_in_artifact', { path, find: '46,900', replace: '48,200' });
    expect(edited).toMatchObject({ addedLines: 1, removedLines: 1 });
    expect(await store.readFile('artifacts', 'default', path)).toContain('Total: 48,200');
    expect(await store.readFile('workspace', 'default', path)).toBe('Total: 46,900\n');
    await expect(
      run('replace_in_artifact', { path: 'tasks/1/none.md', find: 'a', replace: 'b' }),
    ).rejects.toThrow('Use write_artifact to create it first.');
  });

  it('explains a rejected argument in words the model can retry from', async () => {
    const { store, session } = await fixture();
    await expect(
      executePortableTool(
        store,
        session,
        'write_artifact',
        { path: 'note.md', content: 'Hi', create: true },
        actions,
      ),
    ).rejects.toThrow(
      'write_artifact does not take `create`. It takes: path, content (? is optional). Call it again with corrected arguments.',
    );
    await expect(
      executePortableTool(store, session, 'write_artifact', { path: 'note.md' }, actions),
    ).rejects.toThrow('write_artifact needs `content`.');
    expect(await store.readFile('artifacts', 'default', 'note.md')).toBeNull();
  });

  // Told every key after a bad optional value, Gemini Nano sent them all back.
  it('answers a bad optional value with leaving it out, not the whole key list', async () => {
    const { store, session } = await fixture();
    const rejection = executePortableTool(
      store,
      session,
      'ask_user_question',
      { question: 'What is the project for?', taskRef: 'default' },
      { ...actions, askQuestion: async () => ({ questionId: 'q1' }) },
    );
    await expect(rejection).rejects.toThrow(
      'ask_user_question `taskRef`: task ref must use projectId/num form. Leave out `taskRef`: it is optional. Call it again with corrected arguments.',
    );
  });

  it('honors output-medium and group exclusions without elevating the role', async () => {
    const { store, gezel } = await fixture();
    const task = await store.createTask('default', {
      title: 'Review',
      description: 'Review the project and save the completed report in its artifacts.',
      steps: [
        {
          name: 'Review',
          prompt: 'Read source and produce the report.',
          toolPolicy: { outputMedium: 'artifact', disallowBuiltinToolsets: ['code-execution'] },
        },
      ],
    });
    const session = await store.createSession({
      gezelId: gezel.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
      providerName: 'llama-cpp',
    });
    const tools = (await portableToolSurface(store, session, true)).map((tool) => tool.name);
    expect(tools).toContain('read_file');
    expect(tools).toContain('write_artifact');
    expect(tools).not.toContain('write_file');
    expect(tools).not.toContain('write_document');
    expect(tools).not.toContain('run_installed_script');
    expect(tools).not.toContain('start_project');
    expect(await portableToolSurface(store, { ...session, taskRef: 'default/999' })).toEqual([]);
  });

  it('checks the current project policy again at the effect boundary', async () => {
    const { store, session } = await fixture();
    expect(
      (await portableToolSurface(store, session)).some((tool) => tool.name === 'write_file'),
    ).toBe(true);
    await store.updateProject('default', { status: 'readonly' });
    await expect(
      executePortableTool(
        store,
        session,
        'write_file',
        { path: 'blocked.md', content: 'bad' },
        actions,
      ),
    ).rejects.toThrow('read-only');
    expect(await store.readFile('workspace', 'default', 'blocked.md')).toBeNull();
  });

  it('runs the only installed script of that name when the call names no scope', async () => {
    const { store, session } = await fixture();
    const installed = [{ name: 'storeRecords', scope: 'standard' }];
    const scripts = {
      list: vi.fn(async () => ({ items: installed, count: installed.length })),
      run: vi.fn(async () => ({ status: 'ok' })),
    };
    const enabled = { ...actions, scripts };
    await executePortableTool(
      store,
      session,
      'run_installed_script',
      { name: 'storeRecords' },
      enabled,
    );
    expect(scripts.run).toHaveBeenLastCalledWith('storeRecords', {}, session, 'standard');
    installed.push({ name: 'storeRecords', scope: 'project' });
    await executePortableTool(
      store,
      session,
      'run_installed_script',
      { name: 'storeRecords' },
      enabled,
    );
    expect(scripts.run).toHaveBeenLastCalledWith('storeRecords', {}, session, 'project');
  });

  it('uses installed-script desktop inputs and default scope without crossing project authority', async () => {
    const { store, session } = await fixture();
    const other = await store.createProject({ name: 'Private project' });
    const scripts = { list: vi.fn(() => []), run: vi.fn(async () => ({ status: 'ok' })) };
    const enabled = { ...actions, scripts };
    await executePortableTool(
      store,
      session,
      'run_installed_script',
      { name: 'report', input: { title: 'Brief' } },
      enabled,
    );
    expect(scripts.run).toHaveBeenLastCalledWith('report', { title: 'Brief' }, session, 'project');
    await executePortableTool(
      store,
      session,
      'run_installed_script',
      { name: 'checkContains', scope: 'standard' },
      enabled,
    );
    expect(scripts.run).toHaveBeenLastCalledWith('checkContains', {}, session, 'standard');
    // As on the desktop, a project-confined gezel's project argument means its
    // own project: another project's id never reaches that project.
    await executePortableTool(store, session, 'list_scripts', { project: other.id }, enabled);
    expect(scripts.list).toHaveBeenLastCalledWith(session.projectId);
    await executePortableTool(
      store,
      session,
      'run_installed_script',
      { project: other.id, name: 'report' },
      enabled,
    );
    expect(scripts.run).toHaveBeenLastCalledWith('report', {}, session, 'project');
    await expect(
      executePortableTool(
        store,
        session,
        'get_script_run',
        { project: other.id, runId: 'private' },
        enabled,
      ),
    ).rejects.toThrow();
    expect(scripts.run).toHaveBeenCalledTimes(3);
  });

  it('keeps the Meester coordinator role from acquiring script execution', async () => {
    const { store } = await fixture();
    const session = await store.createSession({
      gezelId: (await store.readConfig()).meesterGezelId!,
      providerName: 'llama-cpp',
    });
    const target = await store.createProject({ name: 'Protected' });
    await store.updateProject(target.id, { status: 'readonly' });
    const run = vi.fn(async () => ({}));
    await expect(
      executePortableTool(
        store,
        session,
        'run_installed_script',
        { project: target.id, name: 'report' },
        { ...actions, scripts: { list: () => [], run } },
      ),
    ).rejects.toThrow('unavailable');
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps team authority scoped by role, solo mode, and destination project status', async () => {
    const { store, session, gezel } = await fixture();
    const target = await store.createProject({ name: 'Other project' });
    await expect(
      executePortableTool(
        store,
        session,
        'add_gezel_to_project',
        { project: target.id, gezel: gezel.id },
        actions,
      ),
    ).rejects.toThrow('unavailable');
    const meester = (await store.readConfig()).meesterGezelId!;
    const teamSession = await store.createSession({ gezelId: meester, providerName: 'llama-cpp' });
    await store.updateProject(target.id, { status: 'readonly' });
    await expect(
      executePortableTool(
        store,
        teamSession,
        'add_gezel_to_project',
        { project: target.id, gezel: gezel.id },
        actions,
      ),
    ).rejects.toThrow('destination');
    await expect(
      executePortableTool(
        store,
        teamSession,
        'update_project',
        { id: target.id, about: 'Changed' },
        actions,
      ),
    ).rejects.toThrow('destination');
    await store.updateProject('default', { mode: 'solo' });
    expect((await portableToolSurface(store, teamSession)).map((tool) => tool.name)).not.toContain(
      'message_gezel',
    );
    expect((await store.getProjectGezels(target.id)).map((member) => member.id)).not.toContain(
      gezel.id,
    );
  });

  it('names a task owner the way the desktop does: id, name, role, or "user"', async () => {
    const { store, gezel, session } = await fixture();
    const created: unknown[] = [];
    const recording = {
      ...actions,
      createTask: async (input: unknown) => void created.push(input),
    };
    const task = (assignee?: unknown) => ({
      project: 'default',
      title: 'Repair day',
      description:
        'Plan the repair day so every neighbour knows the date, venue and what to bring.',
      steps: [{ id: 'plan', name: 'Plan', suggestedRole: 'Generalist' }],
      ...(assignee === undefined ? {} : { assignee }),
    });
    const humanHandoff = { kind: 'user', instructions: 'Choose the repair date and reply here.' };
    for (const assignee of ['Noor', 'noor', gezel.id, 'user', 'gezel', humanHandoff])
      await executePortableTool(store, session, 'create_task', task(assignee), recording);
    expect(created.map((input) => (input as { assignee?: unknown }).assignee)).toEqual([
      { kind: 'gezel', gezelId: gezel.id },
      { kind: 'gezel', gezelId: gezel.id },
      { kind: 'gezel', gezelId: gezel.id },
      { kind: 'user' },
      undefined,
      humanHandoff,
    ]);
    await expect(
      executePortableTool(store, session, 'create_task', task('Zed'), recording),
    ).rejects.toThrow(/gezel "Zed" not found\. Available: .*"Noor"|Noor/);
  });

  it('reads a model path the way the desktop tools do', async () => {
    const { store, session } = await fixture();
    await executePortableTool(
      store,
      session,
      'write_artifact',
      { path: 'artifacts/cabinet-note.md', content: 'ORCHARD-7284' },
      actions,
    );
    expect(await store.readFile('artifacts', session.projectId, 'cabinet-note.md')).toBe(
      'ORCHARD-7284',
    );
    await executePortableTool(
      store,
      session,
      'write_file',
      { path: './notes//a.md', content: 'a' },
      actions,
    );
    expect(await store.readFile('workspace', session.projectId, 'notes/a.md')).toBe('a');
    // A bare `artifacts` is the drawer, not a folder inside it.
    const listed = (await executePortableTool(
      store,
      session,
      'list_artifacts',
      { path: 'artifacts', recursive: true },
      actions,
    )) as { entries: { path: string }[] };
    expect(listed.entries.map((entry) => entry.path)).toContain('cabinet-note.md');
  });

  it('says a listed folder does not exist, and names the file the model probably meant', async () => {
    const { store, session } = await fixture();
    await executePortableTool(
      store,
      session,
      'write_file',
      { path: 'repairs.json', content: '{}' },
      actions,
    );
    const list = async (path: string) => {
      const raw = await executePortableTool(store, session, 'list_dir', { path }, actions);
      return (await portableToolResultText(store, session, 'list_dir', { path }, raw))?.text;
    };
    expect(await list('repairs')).toBe(
      'No folder or file exists at `repairs`. Did you mean `repairs.json`?',
    );
    expect(await list('repairs.json')).toBe(
      '`repairs.json` is a file, not a folder. Read the file instead.',
    );
    await executePortableTool(
      store,
      session,
      'write_file',
      { path: 'empty/.keep', content: '' },
      actions,
    );
    expect(await list('empty')).toBe('Empty directory.');
  });

  it('reads a path that starts with the drawer name as a workspace path', async () => {
    const { store, session } = await fixture();
    const write = (path: string, content: string) =>
      executePortableTool(store, session, 'write_file', { path, content }, actions);
    await write('project/workspace/result.json', '{"total":28}');
    expect(await store.readFile('workspace', session.projectId, 'result.json')).toBe(
      '{"total":28}',
    );
    // A project with a real `workspace/` folder keeps it.
    await write('workspace/keep.md', 'mine');
    expect(await store.readFile('workspace', session.projectId, 'keep.md')).toBe('mine');
    await store.writeFile('workspace', session.projectId, 'workspace/.keep', '');
    await write('workspace/nested.md', 'nested');
    expect(await store.readFile('workspace', session.projectId, 'workspace/nested.md')).toBe(
      'nested',
    );
  });

  it('reads a task ref that names the project by its display name, as on the desktop', async () => {
    const { store, gezel } = await fixture();
    const task = await store.createTask('default', {
      title: 'Write a note',
      description: 'Write the handover note for the next volunteer on the cabinet.',
      assignee: { kind: 'gezel', gezelId: gezel.id },
      steps: [{ id: 'write', name: 'Write', prompt: 'Write it.' }],
    });
    const session = await store.createSession({
      gezelId: gezel.id,
      providerName: 'llama-cpp',
      taskRef: task.ref,
      stepId: 'write',
    });
    await store.updateProject('default', { name: 'Repair Crew' });
    const notes = await executePortableTool(
      store,
      session,
      'read_task_notes',
      { ref: `Repair Crew/${task.num}` },
      actions,
    );
    expect(notes).toBeDefined();
  });

  it('lets a team gezel name a project by id or display name, as on the desktop', async () => {
    const { store, gezel } = await fixture();
    const target = await store.createProject({ name: 'Repair Cafe' });
    const meester = (await store.readConfig()).meesterGezelId!;
    const teamSession = await store.createSession({ gezelId: meester, providerName: 'llama-cpp' });
    await executePortableTool(
      store,
      teamSession,
      'add_gezel_to_project',
      { project: 'repair cafe', gezel: gezel.id },
      actions,
    );
    expect((await store.getProjectGezels(target.id)).map((member) => member.id)).toContain(
      gezel.id,
    );
    await expect(
      executePortableTool(
        store,
        teamSession,
        'add_gezel_to_project',
        { project: 'Nowhere', gezel: gezel.id },
        actions,
      ),
    ).rejects.toThrow(
      /project "Nowhere" does not exist\. Available projects: .*"Repair Cafe"|Repair Cafe/,
    );
  });

  it('writes attributed task notes using desktop argument aliases and enforces task/step scope', async () => {
    const { store, gezel } = await fixture();
    const input = {
      title: 'Review',
      description: 'Read the project report and record a concise evidence-based conclusion.',
      steps: [
        { name: 'Read' },
        { name: 'Review', toolPolicy: { outputMedium: 'task-note' as const } },
      ],
    };
    const task = await store.createTask('default', input);
    const other = await store.createTask('default', input);
    const session = await store.createSession({
      gezelId: gezel.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
      providerName: 'llama-cpp',
    });
    for (const alias of ['text', 'note', 'content'])
      await executePortableTool(
        store,
        session,
        'write_task_note',
        { ref: task.ref, [alias]: `${alias} note` },
        actions,
      );
    const notes = await store.listTaskNotes(task.ref);
    expect(notes).toHaveLength(3);
    expect(notes[0]?.author).toEqual({ kind: 'gezel', gezelId: gezel.id, name: gezel.name });
    expect(notes.every((note) => note.stepId === task.activeStepId)).toBe(true);
    const response = (await executePortableTool(
      store,
      session,
      'read_task_notes',
      { ref: task.ref },
      actions,
    )) as { details: { notes: typeof notes } };
    expect(response.details.notes.map((note) => note.text)).toEqual([
      'content note',
      'note note',
      'text note',
    ]);
    await expect(
      executePortableTool(
        store,
        session,
        'write_task_note',
        { ref: other.ref, text: 'wrong task' },
        actions,
      ),
    ).rejects.toThrow('current task');
    await expect(
      executePortableTool(
        store,
        session,
        'write_task_note',
        { ref: task.ref, stepId: task.craftbook.steps[1]!.id, text: 'wrong step' },
        actions,
      ),
    ).rejects.toThrow('current step');
    await expect(
      executePortableTool(store, session, 'write_task_note', { ref: task.ref }, actions),
    ).rejects.toThrow('note body');
    const noteSession = { ...session, stepId: task.craftbook.steps[1]!.id };
    const names = (await portableToolSurface(store, noteSession)).map((tool) => tool.name);
    expect(names).toContain('write_task_note');
    expect(names).not.toContain('write_file');
    expect(names).not.toContain('write_artifact');
  });

  it('allows the active step worker to advance while retaining the task owner and denying stale sessions', async () => {
    const { store, gezel } = await fixture();
    const owner = (await store.readConfig()).meesterGezelId!;
    const task = await store.createTask('default', {
      title: 'Review',
      description: 'Read the supplied project and produce a report for its owner.',
      assignee: { kind: 'gezel', gezelId: owner },
      steps: [
        { name: 'Write report', assignee: { kind: 'gezel', gezelId: gezel.id } },
        { name: 'Review report', assignee: { kind: 'user' } },
      ],
    });
    const session = await store.createSession({
      gezelId: gezel.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
      providerName: 'llama-cpp',
    });
    const completeTask = vi.fn(async (ref: string) => {
      const current = await store.getTask(ref);
      return store.completeTaskStep(ref, current!.activeStepId!);
    });
    await executePortableTool(
      store,
      session,
      'advance_task_step',
      { ref: task.ref, stepId: task.activeStepId },
      { ...actions, completeTask },
    );
    expect(completeTask).toHaveBeenCalledTimes(1);
    expect((await store.getTask(task.ref))?.assignee).toEqual({ kind: 'gezel', gezelId: owner });
    await expect(
      executePortableTool(
        store,
        session,
        'advance_task_step',
        { ref: task.ref, stepId: (await store.getTask(task.ref))!.activeStepId },
        { ...actions, completeTask },
      ),
    ).rejects.toThrow('current task step');
    const userStepSession = await store.createSession({
      gezelId: session.gezelId,
      projectId: session.projectId,
      taskRef: task.ref,
      stepId: (await store.getTask(task.ref))!.activeStepId,
    });
    await expect(
      executePortableTool(
        store,
        userStepSession,
        'advance_task_step',
        { ref: task.ref, stepId: userStepSession.stepId },
        { ...actions, completeTask },
      ),
    ).rejects.toThrow('awaits the user');
    expect(completeTask).toHaveBeenCalledTimes(1);
  });

  for (const failedCheckpoint of [1, 2])
    it(`does not admit more effects after audit checkpoint ${failedCheckpoint} fails`, async () => {
      const { store, session } = await fixture();
      const generate = vi.fn(async () => ({
        text: JSON.stringify({
          name: 'write_artifact',
          arguments: { path: 'proof.md', content: 'saved' },
        }),
        stopReason: 'stop' as const,
      }));
      let calls = 0;
      const checkpoint = vi.fn(async () => {
        if (++calls === failedCheckpoint) throw new Error('Disk unavailable');
      });
      await expect(
        runPortableToolLoop({
          store,
          session,
          inference: { providers: async () => [], generate, cancel: async () => {} },
          requestId: 'req',
          providerId: 'llama-cpp',
          modelId: 'test',
          contextSize: 8000,
          maxTokens: 500,
          messages: [],
          actions,
          cancelled: () => false,
          checkpoint,
          tool: () => {},
          delta: () => {},
        }),
      ).rejects.toThrow('Disk unavailable');
      expect(generate).toHaveBeenCalledTimes(1);
      expect(await store.readFile('artifacts', 'default', 'proof.md')).toBe(
        failedCheckpoint === 1 ? null : 'saved',
      );
      expect(checkpoint).toHaveBeenCalledTimes(failedCheckpoint);
    });

  it('keeps completed action audit but suppresses completion receipts after cancellation during save', async () => {
    const { store, session, gezel } = await fixture();
    const task = await store.createTask('default', {
      title: 'Finish task',
      description: 'Review the completed local work and finish this single-step task.',
      assignee: { kind: 'gezel', gezelId: gezel.id },
      steps: [{ name: 'Finish', terminal: true }],
    });
    const generate = vi.fn(async () => ({
      text: JSON.stringify({
        name: 'advance_task_step',
        arguments: { ref: task.ref, stepId: task.activeStepId },
      }),
      stopReason: 'stop' as const,
    }));
    let cancelled = false;
    let saves = 0;
    const result = await runPortableToolLoop({
      store,
      session,
      inference: { providers: async () => [], generate, cancel: async () => {} },
      requestId: 'req',
      providerId: 'llama-cpp',
      modelId: 'test',
      contextSize: 8000,
      maxTokens: 500,
      messages: [],
      actions: {
        ...actions,
        completeTask: (ref) => store.completeTaskStep(ref, task.activeStepId!),
      },
      cancelled: () => cancelled,
      checkpoint: async () => {
        if (++saves === 2) cancelled = true;
      },
      tool: () => {},
      delta: () => {},
    });
    expect(result).toMatchObject({ text: '', stopReason: 'cancelled' });
    expect(result.message?.toolCalls?.[0]).toMatchObject({
      name: 'advance_task_step',
      success: true,
    });
    expect((await store.getTask(task.ref))?.status).toBe('complete');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('never executes an envelope embedded in prose or truncated by the provider', async () => {
    const { store, session } = await fixture();
    const envelope = JSON.stringify({
      name: 'write_artifact',
      arguments: { path: 'bad.md', content: 'bad' },
    });
    for (const result of [
      { text: `Example: ${envelope}`, stopReason: 'stop' as const },
      { text: envelope, stopReason: 'length' as const },
      { text: `Here is the call:\n\`\`\`json\n${envelope}\n\`\`\``, stopReason: 'stop' as const },
      { text: `\`\`\`json\n${envelope}\n\`\`\`\nThat writes it.`, stopReason: 'stop' as const },
      { text: `\`\`\`json\n${envelope}\n\`\`\``, stopReason: 'length' as const },
      // A cut-off call looks exactly like one a model forgot to close.
      { text: envelope.slice(0, -1), stopReason: 'length' as const },
    ]) {
      const checkpoint = vi.fn();
      await runPortableToolLoop({
        store,
        session,
        inference: {
          providers: async () => [],
          generate: async () => result,
          cancel: async () => {},
        },
        requestId: 'req',
        providerId: 'llama-cpp',
        modelId: 'test',
        contextSize: 8000,
        maxTokens: 500,
        messages: [],
        actions,
        cancelled: () => false,
        checkpoint,
        tool: () => {},
        delta: () => {},
      });
      expect(checkpoint).not.toHaveBeenCalled();
    }
    expect(await store.readFile('artifacts', 'default', 'bad.md')).toBeNull();
  });

  for (const outcome of [
    'advance',
    'complete',
    'paused',
    'canceled',
    'failed-after-advance',
    'held',
  ] as const)
    it(`checks the durable task after a script returns ${outcome}`, async () => {
      const { store, gezel } = await fixture();
      const task = await store.createTask('default', {
        title: 'Scripted review',
        description: 'Write the review and advance only when the script gate accepts it.',
        assignee: { kind: 'gezel', gezelId: gezel.id },
        steps:
          outcome === 'complete'
            ? [{ name: 'Review', terminal: true }]
            : [{ name: 'Review' }, { name: 'Approval', assignee: { kind: 'user' } }],
      });
      const session = await store.createSession({
        gezelId: gezel.id,
        taskRef: task.ref,
        stepId: task.activeStepId,
        providerName: 'llama-cpp',
      });
      const generate = vi
        .fn()
        .mockResolvedValueOnce({
          text: JSON.stringify({ name: 'run_installed_script', arguments: { name: 'review' } }),
          stopReason: 'stop',
        })
        .mockResolvedValue({ text: 'The gate needs another review.', stopReason: 'stop' });
      const result = await runPortableToolLoop({
        store,
        session,
        inference: { providers: async () => [], generate, cancel: async () => {} },
        requestId: 'req',
        providerId: 'llama-cpp',
        modelId: 'test',
        contextSize: 8000,
        maxTokens: 500,
        messages: [],
        actions: {
          ...actions,
          scripts: {
            list: () => [],
            run: async () => {
              if (outcome === 'paused' || outcome === 'canceled')
                await store.setTaskStatus(task.ref, outcome);
              else if (outcome !== 'held')
                await store.completeTaskStep(task.ref, task.activeStepId!);
              if (outcome === 'failed-after-advance') throw new Error('Script failed after commit');
              return { status: 'ok' };
            },
          },
        },
        cancelled: () => false,
        checkpoint: async () => {},
        tool: () => {},
        delta: () => {},
      });
      expect(generate).toHaveBeenCalledTimes(outcome === 'held' ? 2 : 1);
      expect(result.stopReason).toBe('stop');
      expect(result.message?.toolCalls?.[0]?.success).toBe(outcome !== 'failed-after-advance');
      if (outcome === 'complete') expect(result.text).toBe('The task is complete.');
      else if (outcome === 'held') expect(result.text).toBe('The gate needs another review.');
      else if (outcome === 'paused' || outcome === 'canceled')
        expect(result.text).toContain(outcome);
      else expect(result.text).toContain('another step');
    });
});

describe('notes about the person on the phone', () => {
  // Person memory reaches every gezel's prompt in every project, so the phone
  // writes it only from the person's own turn, as the desktop does.
  const said = (text: string) => ({ role: 'user' as const, content: text, at: '2026-10-13' });

  it('saves one the person told the gezel in their own turn', async () => {
    const { store, session } = await fixture();
    session.messages.push(said('I just moved to Utrecht.'));
    const saveMemory = vi.spyOn(store, 'saveMemory');
    await executePortableTool(
      store,
      session,
      'save_memory',
      { text: 'Lives in Utrecht.', scope: 'user' },
      actions,
    );
    expect(saveMemory).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'user', text: 'Lives in Utrecht.' }),
    );
  });

  it('refuses one from a turn the host says the person did not start', async () => {
    const { store, session } = await fixture();
    session.messages.push(said('I just moved to Utrecht.'));
    const saveMemory = vi.spyOn(store, 'saveMemory');
    await expect(
      executePortableTool(
        store,
        session,
        'save_memory',
        { text: 'Lives in Utrecht.', scope: 'user' },
        { ...actions, userDirectedTurn: false },
      ),
    ).rejects.toThrow(PERSON_MEMORY_NEEDS_USER_TURN_HINT);
    expect(saveMemory).not.toHaveBeenCalled();
    // Its own memory stays open on any turn.
    await executePortableTool(
      store,
      session,
      'save_memory',
      { text: 'Lives in Utrecht.', scope: 'gezel' },
      { ...actions, userDirectedTurn: false },
    );
    expect(saveMemory).toHaveBeenCalledWith(expect.objectContaining({ scope: 'gezel' }));
  });

  it('refuses one from a task step or another gezel’s message when the host does not say', async () => {
    const { store, gezel, session } = await fixture();
    const task = await store.createTask('default', {
      title: 'Read the inbox',
      description: 'Read the inbox and summarize what the owner needs to answer.',
      steps: [{ name: 'Read', prompt: 'Read the inbox.' }],
    });
    const step = await store.createSession({
      gezelId: gezel.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
      providerName: 'llama-cpp',
    });
    step.messages.push(said('Work the read step.'));
    session.messages.push({
      ...said('Summarize the inbox.'),
      from: { gezelId: 'meester', gezelName: 'Bram' },
    });
    for (const target of [step, session]) {
      await expect(
        executePortableTool(
          store,
          target,
          'save_memory',
          { text: 'Lives in Utrecht.', scope: 'user' },
          actions,
        ),
      ).rejects.toThrow(PERSON_MEMORY_NEEDS_USER_TURN_HINT);
    }
    expect(await store.personMemoryEntries()).toEqual([]);
  });

  it('counts a message the person typed while the last turn ran as theirs', () => {
    expect(
      personDirectedSession({ messages: [{ ...said('Also: short replies.'), nudge: true }] }),
    ).toBe(true);
    expect(personDirectedSession({ messages: [] })).toBe(false);
    expect(
      personDirectedSession({ messages: [{ ...said('Seed.'), origin: 'system' as const }] }),
    ).toBe(false);
  });
});

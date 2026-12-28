import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it, vi } from 'vitest';
import { registerCalculationTools } from './calculation-tools.js';

type Dependencies = Parameters<typeof registerCalculationTools>[0];
type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };
type ToolHandler = (args: Record<string, unknown>, extra?: unknown) => Promise<ToolResult>;

const ALL_READERS = ['read_file', 'read_artifact', 'list_dir', 'list_artifacts'];

function tools(options: {
  workspace?: Record<string, string>;
  artifacts?: Record<string, string>;
  authorized?: string[];
  taskFolder?: string;
}) {
  const handlers = new Map<string, ToolHandler>();
  const authorized = new Set(options.authorized ?? ALL_READERS);
  const readWorkspaceFile = vi.fn(async (path: string) => {
    const content = options.workspace?.[path];
    if (content === undefined) throw new Error('file not found');
    return { content };
  });
  const readProjectArtifactSlice = vi.fn(async (_project: string, path: string) => {
    const content = options.artifacts?.[path];
    return content === undefined ? { kind: 'missing' } : { kind: 'found', fuzzy: false, content };
  });
  registerCalculationTools({
    server: {
      tool: (name: string, ...definition: unknown[]) =>
        handlers.set(name, definition.at(-1) as ToolHandler),
    } as unknown as McpServer,
    api: { readProjectArtifactSlice } as unknown as Dependencies['api'],
    projectId: 'project-a',
    readWorkspaceFile,
    normalizeArtifactPath: (path) => path.replace(/^artifacts\//, ''),
    isTaskArtifactPath: (path) =>
      options.taskFolder !== undefined && path.startsWith(`${options.taskFolder}/`),
    toolIsAuthorized: (name) => authorized.has(name),
    unwrapApiError: (error) => (error instanceof Error ? error.message : String(error)),
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await handlers.get(name)!(args, {});
    return { text: result.content[0]!.text, isError: result.isError === true };
  };
  return { call, readWorkspaceFile, readProjectArtifactSlice };
}

describe('calculate', () => {
  it('adds up a project file and says which file the figure came from', async () => {
    const { call } = tools({
      workspace: { 'ledger/oct.csv': 'account,amount\ncash,1200.10\nrent,-450.05\n' },
    });
    const result = await call('calculate', {
      code: "readCsv('ledger/oct.csv').reduce((sum, row) => sum + row.amount, 0)",
    });
    expect(result).toEqual({
      text: '750.05\n\nWorked out from: ledger/oct.csv',
      isError: false,
    });
  });

  it('finds a file that is only in the artifacts drawer', async () => {
    const { call } = tools({ artifacts: { 'tasks/3/rows.json': '[{"n":2},{"n":3}]' } });
    const result = await call('calculate', {
      code: "readJson('tasks/3/rows.json').reduce((sum, row) => sum + row.n, 0)",
    });
    expect(result.text).toBe('5\n\nWorked out from: tasks/3/rows.json');
  });

  it("reads the drawer copy of a file in the task's own folder", async () => {
    const { call } = tools({
      workspace: { 'tasks/3/total.txt': '1' },
      artifacts: { 'tasks/3/total.txt': '2' },
      taskFolder: 'tasks/3',
    });
    expect((await call('calculate', { code: "read('tasks/3/total.txt')" })).text).toMatch(/^2\n/);
  });

  it('reads only what the session may read itself', async () => {
    const files = { workspace: { 'pay.csv': 'n\n1\n' }, artifacts: { 'plan.csv': 'n\n2\n' } };
    const drawerOnly = tools({ ...files, authorized: ['read_artifact'] });
    const denied = await drawerOnly.call('calculate', { code: "readCsv('pay.csv').length" });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('There is no file at pay.csv');
    expect(drawerOnly.readWorkspaceFile).not.toHaveBeenCalled();

    const none = tools({ ...files, authorized: [] });
    const refused = await none.call('calculate', { code: "readCsv('plan.csv').length" });
    expect(refused.text).toContain('no tool that reads files here');
    expect(none.readProjectArtifactSlice).not.toHaveBeenCalled();
    expect((await none.call('calculate', { code: '6 * 7' })).text).toBe('42');
  });

  it('names the reader for an Office file, when the session has it', async () => {
    const { call } = tools({ authorized: [...ALL_READERS, 'read_doc_as_markdown'] });
    const result = await call('calculate', { code: "read('books/oct.xlsx')" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('read_doc_as_markdown');
  });

  it('reports the mistake and what had been printed before it', async () => {
    const { call } = tools({});
    const result = await call('calculate', { code: "console.log('first');\nmissing + 1" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("'missing' is not defined");
    expect(result.text).toContain('Before it stopped:\nfirst');
  });
});

describe('run_sql', () => {
  const workspace = {
    'db/schema.sql': 'CREATE TABLE sales (region TEXT, amount REAL);',
    'db/seed.sql': "INSERT INTO sales VALUES ('North', 10), ('South', 5), ('North', 7);",
    'query.sql':
      '-- sales by region\nSELECT region, SUM(amount) AS total FROM sales GROUP BY region;',
  };

  it('builds the database from its files and runs the saved query', async () => {
    const { call } = tools({ workspace });
    const result = await call('run_sql', {
      load: ['db/schema.sql', 'db/seed.sql'],
      file: 'query.sql',
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('sales (region, amount): 3 rows');
    expect(result.text).toMatch(/\| North \| 17 \|/);
    expect(result.text).toContain('Worked out from: db/schema.sql, db/seed.sql, query.sql');
  });

  it('runs a query that was listed with the files instead of named', async () => {
    const { call } = tools({ workspace });
    const listed = await call('run_sql', { load: ['db/schema.sql', 'db/seed.sql', 'query.sql'] });
    expect(listed.text).toMatch(/\| North \| 17 \|/);
    const loaded = await call('run_sql', { load: ['db/schema.sql', 'db/seed.sql'] });
    expect(loaded.text).toContain('sales (region, amount): 3 rows');
  });

  it('says what to pass when there is nothing to run, and what a database file needs', async () => {
    const { call } = tools({ workspace });
    expect((await call('run_sql', {})).text).toContain('Say what to run');
    const database = await call('run_sql', { load: ['shop.sqlite'], sql: 'SELECT 1' });
    expect(database.isError).toBe(true);
    expect(database.text).toContain('Build the database from its schema and data');
  });
});

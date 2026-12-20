import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeCli } from './claude.js';
import { codexCli } from './codex.js';
import { textCliEnvironment } from './environment.js';
import { findProgram } from './find.js';
import { runProgram } from './run.js';
import { toolsIn } from './self-check.js';
import { TextClis } from './text-clis.js';
import type { Probe, TextCli } from './types.js';

/**
 * Stands in for both command lines. It notes how it was started, asks a model
 * server when it is given one, and else answers by itself.
 */
const FAKE = `
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
const [, , ...args] = process.argv;
const state = JSON.parse(readFileSync(new URL('./state.json', import.meta.url), 'utf8'));
const say = (event) => console.log(JSON.stringify(event));
const isClaude = args.includes('--print');
const prompt = args.includes('exec') || isClaude ? readFileSync(0, 'utf8') : '';
const base = args.find((arg) => arg.includes('base_url='))?.split('=')[1];
const server = isClaude ? process.env.ANTHROPIC_BASE_URL : base && JSON.parse(base);
appendFileSync(new URL('./log.jsonl', import.meta.url), JSON.stringify({ args, prompt, env: process.env, files: readdirSync('.'), isCheck: Boolean(server) }) + '\\n');
if (args[0] === 'login' || args[0] === 'auth') process.exit(state.signedIn === false ? 1 : 0);
else if (args[0] === 'features') console.log('shell_tool  stable  true\\nold_thing  removed  true\\nsecret_auth_storage  stable  true\\nsleepy  experimental  false\\nbrand_new  under development  true');
else if (args[0] === 'debug') console.log(JSON.stringify({ models: [
  { slug: 'gpt-x', display_name: 'GPT X', visibility: 'list', context_window: 1000, effective_context_window_percent: 95, shell_type: 'unified_exec', tool_mode: 'code_mode_only', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] },
  { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' },
] }));
else {
  const tools = [...(state.tools ?? []), ...(isClaude ? ['StructuredOutput'] : [])].map((name) => ({ name }));
  if (server) await fetch(server + (isClaude ? '/v1/messages?beta=true' : '/responses'), {
    method: 'POST',
    body: JSON.stringify(isClaude ? { model: 'm', messages: [{ role: 'user', content: prompt }], tools } : { model: 'm', input: [{ type: 'additional_tools', tools }, { content: prompt }] }),
  }).then((answer) => answer.text());
  if (isClaude) {
    say({ type: 'system', subtype: 'init', tools: state.toolsWhenAsked && !server ? state.toolsWhenAsked : tools.map(({ name }) => name), mcp_servers: [], slash_commands: [] });
    say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'StructuredOutput' }] } });
    say({ type: 'result', is_error: Boolean(state.refuses), result: state.refuses ?? '', structured_output: { ready: true }, usage: { input_tokens: 3, cache_read_input_tokens: 4, output_tokens: 5 } });
  } else {
    console.log('A notice that is no event');
    say({ type: 'item.completed', item: { type: 'error', message: 'A remark.' } });
    if (state.runs && !server) say({ type: 'item.started', item: { type: state.runs } });
    if (state.waits && !server) await new Promise((resolve) => setTimeout(resolve, 60_000));
    if (state.refuses) { say({ type: 'turn.failed', error: { message: state.refuses } }); process.exit(1); }
    say({ type: 'item.completed', item: { type: 'agent_message', text: '{"ready":true}' } });
    say({ type: 'turn.completed', usage: { input_tokens: 3, cached_input_tokens: 1, output_tokens: 2 } });
  }
}
`;

let folder: string;
let home: string;
let open: TextClis[] = [];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'text-cli-'));
  home = join(folder, 'home');
  await mkdir(home);
  await writeFile(join(folder, 'fake.mjs'), FAKE);
  await is({});
});
afterEach(async () => {
  for (const clis of open) clis.close();
  open = [];
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** What the fake does from now on. */
const is = (state: object) => writeFile(join(folder, 'state.json'), JSON.stringify(state));
const starts = async () =>
  (await readFile(join(folder, 'log.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
const questions = async () =>
  (await starts()).filter(({ prompt, isCheck }) => prompt !== '' && !isCheck);

/** The real adapter, with the fake in place of the program: Node, and the script as its first argument. */
function faked<Facts>(cli: TextCli<Facts>): TextCli {
  const script = join(folder, 'fake.mjs');
  const through =
    (probe: Probe): Probe =>
    (args) =>
      probe([script, ...args]);
  return {
    ...cli,
    isSignedIn: (probe: Probe) => cli.isSignedIn(through(probe)),
    inspect: (probe: Probe) => cli.inspect(through(probe)),
    async launch(facts: Facts, ...rest: [never, never]) {
      const { args, env } = await cli.launch(facts, ...rest);
      return { args: [script, ...args], ...(env ? { env } : {}) };
    },
  } as TextCli;
}

function commandLines(
  clis: TextCli[] = [faked(codexCli), faked(claudeCli)],
  path = process.execPath,
) {
  const made = new TextClis({ home, clis, find: () => path || null });
  open.push(made);
  return made;
}

const QUESTION = { model: 'gpt-x', instructions: 'BE CAREFUL', prompt: 'IS THIS SAFE?' };

describe('command lines as text-only models', () => {
  it('lists what is there, and adds a model after asking it a question', async () => {
    const clis = commandLines();
    const [codex, claude] = await clis.list();
    expect(codex).toMatchObject({
      id: 'codex-cli',
      company: 'OpenAI',
      state: 'ready',
      models: [{ id: 'gpt-x', name: 'GPT X', context_window: 950, added: false }],
    });
    expect(claude).toMatchObject({ state: 'ready', name: 'Claude Code' });
    expect(await clis.added()).toEqual([]);
    expect(await questions()).toEqual([]);

    expect(await clis.add('codex-cli', 'gpt-x')).toBe('codex-cli:gpt-x');
    expect(await clis.add('anthropic-cli', 'sonnet')).toBe('anthropic-cli:sonnet');
    expect(await questions()).toHaveLength(2);
    // Another start of the app still knows them, and starts nothing for that.
    const before = (await starts()).length;
    expect(await commandLines().added()).toEqual([
      { cli: 'codex-cli', id: 'gpt-x', name: 'GPT X', contextWindow: 950 },
      { cli: 'anthropic-cli', id: 'sonnet', name: 'Claude Sonnet', contextWindow: 200_000 },
    ]);
    expect((await starts()).length).toBe(before);

    expect(await clis.remove('codex-cli', 'gpt-x')).toBe(true);
    expect(await clis.remove('codex-cli', 'gpt-x')).toBe(false);
    expect((await clis.added()).map(({ id }) => id)).toEqual(['sonnet']);
  });

  it('asks from an empty folder, without the variables of the app', async () => {
    process.env.GH_TOKEN = 'secret-of-the-person';
    process.env.GEZEL_TOKEN = 'secret-of-gezel';
    process.env.OPENAI_API_KEY = 'sign-in-of-codex';
    try {
      const reply = await commandLines().ask(
        'codex-cli',
        { ...QUESTION, effort: 'none', schema: { type: 'object' } },
        { timeoutMs: 20_000 },
      );
      expect(reply).toEqual({
        text: '{"ready":true}',
        usage: { inputTokens: 3, cachedInputTokens: 1, outputTokens: 2 },
      });
    } finally {
      delete process.env.GH_TOKEN;
      delete process.env.GEZEL_TOKEN;
      delete process.env.OPENAI_API_KEY;
    }
    const [start] = await questions();
    expect(start.prompt).toBe('IS THIS SAFE?');
    expect(start.files).toEqual([]);
    expect(start.env).toMatchObject({ OPENAI_API_KEY: 'sign-in-of-codex' });
    expect(JSON.stringify(start.env)).not.toMatch(/secret-of/);
    // Not where other programs on this computer can read it.
    expect(start.args.join(' ')).not.toMatch(/IS THIS SAFE|BE CAREFUL/);
    expect(start.args).toEqual(
      expect.arrayContaining(['--ignore-user-config', 'read-only', 'model_reasoning_effort="low"']),
    );
    const off = start.args.filter(
      (_: string, index: number) => start.args[index - 1] === '--disable',
    );
    expect(off).toEqual(['shell_tool', 'brand_new']);
    // Nothing of the question stays behind.
    expect(await readdir(join(home, 'runtime', 'text-cli'))).toEqual([]);
  });

  it('does not use a version that gives its model a tool', async () => {
    await is({ tools: ['exec'] });
    const clis = commandLines();
    for (const found of await clis.list()) {
      expect(found.state).toBe('unsuitable');
      expect(found.reason).toMatch(/"exec"/);
    }
    await expect(clis.ask('codex-cli', QUESTION, { timeoutMs: 20_000 })).rejects.toThrow(/exec/);
    await expect(clis.add('anthropic-cli', 'sonnet')).rejects.toThrow(/exec/);
    // Only the server on this computer was ever asked.
    expect(await questions()).toEqual([]);
    // It is looked at again, so an update helps at once.
    await is({});
    expect((await clis.list()).map(({ state }) => state)).toEqual(['ready', 'ready']);
  });

  it('stops a command line that turns out to have a tool later', async () => {
    await is({ runs: 'command_execution', toolsWhenAsked: ['Bash', 'StructuredOutput'] });
    const clis = commandLines();
    await expect(clis.ask('codex-cli', QUESTION, { timeoutMs: 20_000 })).rejects.toThrow(
      /command_execution/,
    );
    await expect(
      clis.ask('anthropic-cli', { ...QUESTION, model: 'sonnet' }, { timeoutMs: 20_000 }),
    ).rejects.toThrow(/Bash/);
  });

  it('checks only once, also for questions at the same time', async () => {
    const clis = commandLines();
    await Promise.all(
      Array.from({ length: 6 }, () => clis.ask('codex-cli', QUESTION, { timeoutMs: 30_000 })),
    );
    expect((await starts()).filter(({ isCheck }) => isCheck)).toHaveLength(1);
    expect(await questions()).toHaveLength(6);
  });

  it('says what is missing', async () => {
    const [missing] = await commandLines([faked(codexCli)], '').list();
    expect(missing).toMatchObject({ state: 'missing', models: [] });
    await is({ signedIn: false });
    const clis = commandLines();
    const [codex] = await clis.list();
    expect(codex).toMatchObject({
      state: 'signed-out',
      reason: expect.stringMatching(/codex login/),
    });
    await expect(clis.add('codex-cli', 'gpt-x')).rejects.toMatchObject({ code: 'signed-out' });
    await is({});
    await expect(clis.add('codex-cli', 'gpt-hidden')).rejects.toMatchObject({
      code: 'unknown-model',
    });
  });

  it('passes on why there is no answer', async () => {
    const clis = commandLines();
    await clis.list();
    await is({ refuses: 'Your plan does not include this model.' });
    await expect(clis.add('codex-cli', 'gpt-x')).rejects.toThrow(/Your plan/);
    await expect(clis.add('anthropic-cli', 'opus')).rejects.toThrow(/Your plan/);
    expect(await clis.added()).toEqual([]);
  });

  it('stops when the question is cancelled', async () => {
    const clis = commandLines();
    await clis.list();
    await is({ waits: true });
    const cancel = new AbortController();
    const asked = clis.ask('codex-cli', QUESTION, { signal: cancel.signal, timeoutMs: 30_000 });
    setTimeout(() => cancel.abort(new Error('enough')), 400);
    await expect(asked).rejects.toThrow('enough');
  });
});

describe('finding and starting a program', () => {
  const cli = {
    command: 'tool',
    title: 'Tool',
    programsBeside: (at: string) => [join(at, 'in', 'tool.exe')],
  };
  const at = (platform: NodeJS.Platform, path: string) =>
    findProgram(cli, { path, folders: [], platform });

  it('never looks in a relative folder', async () => {
    await writeFile(join(folder, 'tool.exe'), '');
    expect(at('win32', folder)).toBe(join(folder, 'tool.exe'));
    expect(at('win32', '.')).toBeNull();
    expect(at('win32', '')).toBeNull();
  });

  it('finds the program behind a script on Windows, and starts no script', async () => {
    await writeFile(join(folder, 'tool.cmd'), '');
    expect(() => at('win32', folder)).toThrow(/does not start scripts/);
    await mkdir(join(folder, 'in'));
    await writeFile(join(folder, 'in', 'tool.exe'), '');
    expect(at('win32', folder)).toBe(join(folder, 'in', 'tool.exe'));
  });

  it('keeps only known variables', () => {
    const env = textCliEnvironment('/usr/bin/tool', ['TOOL_KEY'], [], {
      Path: '/usr/bin',
      HOME: '/home/me',
      TOOL_KEY: 'k',
      NODE_OPTIONS: '--require evil',
      CLAUDECODE: '1',
    });
    expect(Object.keys(env).sort()).toEqual(['HOME', 'PATH', 'TOOL_KEY']);
  });

  it('stops a program that prints without end', async () => {
    // Each write waits for the one before it. A `for (;;)` loop never yields,
    // so on Linux, where a child's stdout is non-blocking, it stalls once the
    // socket buffer fills (about 180 KB) and never reaches the cap.
    const args = [
      '-e',
      'const x = "x".repeat(1e6); const go = () => process.stdout.write(x, go); go();',
    ];
    await expect(
      runProgram(process.execPath, { args, env: {}, cwd: folder, timeoutMs: 30_000 }),
    ).rejects.toThrow(/too much/);
  });

  it('finds tools anywhere in a request', () => {
    expect(
      toolsIn({
        tools: [{ type: 'function', function: { name: 'a' } }, { type: 'web_search' }],
        input: [{ type: 'additional_tools', tools: [{ name: 'space', tools: [{ name: 'b' }] }] }],
      }).sort(),
    ).toEqual(['a', 'b', 'web_search']);
  });
});

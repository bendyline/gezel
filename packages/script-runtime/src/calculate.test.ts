import { stripTypeScriptTypes } from 'node:module';
import { describe, expect, it } from 'vitest';
import { type CalculationLimits, calculate, resolveProjectPath } from './calculate.js';

function run(code: string, files: Record<string, string> = {}, limits?: CalculationLimits) {
  return calculate(
    code,
    {
      now: () => performance.now(),
      // Behind a promise, as a phone's compiler is.
      compileModule: async (_path, source) => stripTypeScriptTypes(source),
      async readFile(path) {
        const text = files[path];
        if (text === undefined) throw new Error(`${path} does not exist`);
        return text;
      },
    },
    limits,
  );
}

const LEDGER = [
  'date,payee,amount,ref',
  '2026-10-01,"Mill Lane, Ltd",1200.10,0071',
  '2026-10-02,Harbor Street,1156.89,0072',
  '2026-10-03,Foundry,,0073',
].join('\n');

describe('calculate', () => {
  it('returns the value the code ends on', async () => {
    expect(await run('const a = 2;\na * 21')).toMatchObject({ ok: true, output: '42' });
    expect((await run('return 6 * 7')).output).toBe('42');
    expect((await run('const x = await Promise.resolve(41);\nreturn x + 1')).output).toBe('42');
    expect((await run('async function main() { return 42 }\nmain()')).output).toBe('42');
  });

  it('prints what the code logs, then the value', async () => {
    const result = await run("console.log('October', { out: 12.5 });\n'done'");
    expect(result.output).toBe('October {"out":12.5}\ndone');
  });

  it('drops the digits binary fractions leave', async () => {
    expect((await run('[0.1 + 0.2, 3000.0800000000004]')).output).toBe('[0.3,3000.08]');
    expect((await run('({ total: 1.1 + 2.2 })')).output).toBe('{"total":3.3}');
  });

  it('adds up a CSV column as numbers and keeps identifiers as text', async () => {
    const files = { 'data/oct.csv': LEDGER };
    const total = await run(
      "readCsv('data/oct.csv').reduce((sum, row) => sum + row.amount, 0)",
      files,
    );
    expect(total).toMatchObject({ ok: true, output: '2356.99', filesRead: ['data/oct.csv'] });
    expect((await run("readCsv('./data/oct.csv')[0]", files)).output).toBe(
      '{"date":"2026-10-01","payee":"Mill Lane, Ltd","amount":1200.1,"ref":"0071"}',
    );
  });

  it('says which cell keeps a column from being numbers', async () => {
    const result = await run("readCsv('oct.csv').length", {
      'oct.csv': 'amount\n1\n2\nn/a\n4\n',
    });
    expect(result.notes).toEqual([
      'Column "amount" in oct.csv is text, not numbers: row 3 holds "n/a". Convert it before adding it up.',
    ]);
  });

  it('reads files the way Node code does, however it imports fs', async () => {
    const files = { 'a.json': '{"n": 20}', 'b.txt': '22' };
    const sync = `const fs = require('node:fs');
      const { join } = require('path');
      JSON.parse(fs.readFileSync(join('.', 'a.json'), 'utf8')).n + Number(fs.readFileSync('b.txt'))`;
    expect(await run(sync, files)).toMatchObject({ output: '42', filesRead: ['a.json', 'b.txt'] });
    const module = `import { readFileSync } from 'node:fs';
      import data from './a.json' with { type: 'json' };
      console.log(data.n + Number(readFileSync('b.txt', 'utf8')));`;
    expect((await run(module, files)).output).toBe('42');
    const promised = `const { readFile } = require('fs/promises');
      return Number(await readFile('b.txt', 'utf8')) + 20`;
    expect((await run(promised, files)).output).toBe('42');
  });

  it("runs the project's own modules, TypeScript included", async () => {
    const files = {
      'src/desk.mjs': "import { limit } from './limits.ts';\nexport const next = (n) => n + limit;",
      'src/limits.ts': 'export const limit: number = 2;',
    };
    const module = "import { next } from './src/desk.mjs';\nconsole.log(next(40));";
    expect((await run(module, files)).output).toBe('42');
    const common = "require('./lib/pair.cjs').double(21)";
    expect((await run(common, { 'lib/pair.cjs': 'exports.double = (n) => n * 2;' })).output).toBe(
      '42',
    );
  });

  it('returns the last value of code that awaits or imports, too', async () => {
    const files = {
      'm.js': 'export const add = (a, b) => a + b;',
      'n.csv': 'x\n20\n22\n',
    };
    const last = async (code: string) => {
      const result = await run(code, files);
      return result.ok ? result.output : `failed: ${result.error}`;
    };
    expect(await last("const m = await import('./m.js'); m.add(40, 2)")).toBe('42');
    expect(await last("import { add } from './m.js';\nadd(40, 2); // the total")).toBe('42');
    expect(await last("import { add } from './m.js';\nPromise.resolve(add(40, 2))")).toBe('42');
    expect(
      await last(
        "import { readFileSync } from 'node:fs';\nconst rows = readCsv('n.csv');\nrows\n  .map((row) => row.x)\n  .reduce((a, b) => a + b)",
      ),
    ).toBe('42');
    // A loop's last line is work, not an answer.
    const loop = 'let n = await 0;\nfor (let i = 0; i < 42; i++)\n  n += 1;\nconsole.log(n);';
    expect(await last(loop)).toBe('42');
    expect(await last('let n = await 0;\nfor (let i = 0; i < 3; i++)\n  n += 1')).toBe('');
    const thrown = await run("import { add } from './m.js';\nadd(1, 2);\nnull.foo", files);
    expect(thrown.error).toMatch(/^TypeError: .*\(line 3\)$/);
  });

  it('requires a module written with export, as Node does', async () => {
    const files = {
      'src/m.js': 'export const add = (a, b) => a + b;\nexport default add;',
      'src/t.ts': "import { add } from './m.js';\nexport const total: number = add(40, 2);",
      'src/late.js': 'export const x = await new Promise(() => {});',
      'src/bad.ts': 'export const = 1;',
    };
    expect((await run("const { add } = require('./src/m.js');\nadd(40, 2)", files)).output).toBe(
      '42',
    );
    expect(await run("require('./src/t.ts').total", files)).toMatchObject({
      output: '42',
      filesRead: ['src/t.ts', 'src/m.js'],
    });
    expect((await run("require('./src/late.js').x", files)).error).toContain('Use import instead');
    expect((await run("require('./src/bad.ts')", files)).ok).toBe(false);
    expect((await run("require('./src/gone.js')", files)).error).toContain('does not exist');
  });

  it('lets the code handle a missing file, and says so when it does not', async () => {
    expect((await run("require('fs').existsSync('nope.csv')")).output).toBe('false');
    const result = await run("const x = 1;\nread('nope.csv')");
    expect(result).toMatchObject({ ok: false, error: 'Error: nope.csv does not exist (line 2)' });
  });

  it('answers a write with what to do instead', async () => {
    const result = await run("require('fs').writeFileSync('out.txt', 'x')");
    expect(result.ok).toBe(false);
    expect(result.error).toContain('calculate saves nothing');
  });

  it("names the code's own line in an error, wrapped or not", async () => {
    expect((await run('const a = 1;\nnull.foo')).error).toMatch(/^TypeError: .*\(line 2\)$/);
    expect((await run('const a = 1;\nnull.foo;\nreturn a')).error).toMatch(/\(line 2\)$/);
    expect((await run('const a = ;')).error).toMatch(/^SyntaxError: .*\(line 1\)$/);
  });

  it('keeps output printed before an error, once', async () => {
    const result = await run("console.log('step one');\nJSON.parse('{');\nreturn 1");
    expect(result).toMatchObject({ ok: false, output: 'step one' });
  });

  it('shows records as a table', async () => {
    const result = await run('[{ month: "Oct", out: 2356.99 }, { month: "Nov", out: 3000.08 }]');
    expect(result.output).toBe(
      '| month | out |\n| --- | --- |\n| Oct | 2356.99 |\n| Nov | 3000.08 |',
    );
  });

  it('formats money the way toLocaleString is asked to', async () => {
    const code =
      "[(1234567.5).toLocaleString('en-US', { minimumFractionDigits: 2 }), (1200).toLocaleString()].join(' ')";
    expect((await run(code)).output).toBe('1,234,567.50 1,200');
  });

  it('stops a loop that never ends and one that waits for nothing', async () => {
    const loop = await run('while (true) {}', {}, { timeoutMs: 200 });
    expect(loop.error).toContain('was stopped after');
    const wait = await run('return await new Promise(() => {})');
    expect(wait.error).toContain('waits for something that never finishes');
  });

  it('bounds memory, files and output', async () => {
    const memory = await run(
      'const a = []; while (true) a.push("x".repeat(1e5) + a.length)',
      {},
      {
        memoryBytes: 8 * 1024 * 1024,
      },
    );
    expect(memory.error).toContain('ran out of memory');
    const files = Object.fromEntries([1, 2, 3].map((n) => [`${n}.txt`, 'x']));
    const many = await run("[1, 2, 3].map((n) => read(n + '.txt'))", files, { maxFiles: 2 });
    expect(many.error).toContain('up to 2 files');
    const long = await run(
      "for (let i = 0; i < 1000; i++) console.log('line ' + i);\n'total 7'",
      {},
      {
        maxOutputChars: 200,
      },
    );
    expect(long.output).toMatch(/… output cut: .*\ntotal 7$/);
    expect(long.output.length).toBeLessThan(320);
  });

  it('gives the code no way out of the sandbox', async () => {
    const probe = `[typeof fetch, typeof XMLHttpRequest, typeof WebAssembly, typeof __read,
      Object.keys(process.env).length].join(' ')`;
    expect((await run(probe)).output).toBe('undefined undefined undefined undefined 0');
    expect((await run("require('child_process')")).error).toContain('is not available');
    const imported = await run("import { exec } from 'node:child_process';\nexec('ls');");
    expect(imported.error).toContain('"node:child_process" is not available');
    const gone = await run("import { x } from './gone.mjs';\nconsole.log(x);");
    expect(gone.error).toContain('gone.mjs does not exist');
  });
});

describe('resolveProjectPath', () => {
  it('follows relative imports from the file that makes them', () => {
    expect(resolveProjectPath('src/desk.mjs', './limits.ts')).toBe('src/limits.ts');
    expect(resolveProjectPath('src/a/b.js', '../c.js')).toBe('src/c.js');
    expect(resolveProjectPath('', './data//oct.csv')).toBe('data/oct.csv');
    expect(resolveProjectPath('src/desk.mjs', 'data/oct.csv')).toBe('data/oct.csv');
  });

  it('leaves a path outside the project for the host to judge', () => {
    expect(resolveProjectPath('', '../other/data.csv')).toBe('../other/data.csv');
    expect(resolveProjectPath('', '/etc/passwd')).toBe('/etc/passwd');
  });
});

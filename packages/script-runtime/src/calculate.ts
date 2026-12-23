/**
 * Run a short JavaScript calculation over a project's files and return what it
 * worked out. Nothing is saved: the guest is QuickJS with no platform API, and
 * the one thing it can reach is `readFile`, which the host answers with
 * whatever the calling session may read.
 *
 * Reads look synchronous to the guest, because models write
 * `readFileSync('sales.csv')`, but a host reads over a promise. So a snippet
 * that asks for a file the run does not hold is stopped, the file is fetched,
 * and the snippet starts again from the top. It has no effects to repeat, and
 * each start costs about a millisecond. A TypeScript module is compiled the
 * same way, because a phone's compiler is behind a promise too.
 */
import {
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
  type VmCallResult,
  getQuickJS,
} from 'quickjs-emscripten';
import { markdownTable, readDelimited } from './tabular.js';

export interface CalculationHost {
  /** The text of a project file. Reject with the reason the snippet should see. */
  readFile(path: string): Promise<string>;
  /** Awake milliseconds, for the time limit. */
  now(): number;
  /** Turn a TypeScript module into JavaScript, where the host can. */
  compileModule?(path: string, source: string): string | Promise<string>;
}

export interface CalculationLimits {
  timeoutMs?: number;
  memoryBytes?: number;
  maxFiles?: number;
  maxFileChars?: number;
  maxOutputChars?: number;
}

export interface CalculationResult {
  ok: boolean;
  /** What the snippet printed, then the value it ended on. */
  output: string;
  /** Set when `ok` is false: what went wrong, with the snippet's own line. */
  error?: string;
  filesRead: string[];
  /** Columns that look like numbers and are not, once each. */
  notes: string[];
}

export const CALCULATION_LIMITS = {
  timeoutMs: 15_000,
  memoryBytes: 64 * 1024 * 1024,
  maxFiles: 40,
  maxFileChars: 8_000_000,
  maxOutputChars: 20_000,
} as const satisfies Required<CalculationLimits>;

const FILE_NAME = 'calculate.js';
const OUT_OF_MEMORY = 'The calculation ran out of memory. Work on less data at a time.';

/**
 * Give the guest the few Node modules a model reaches for by habit. Writing is
 * answered with what to do instead, so a snippet that ends in `writeFileSync`
 * costs one correction and not a search for the missing file.
 */
const PRELUDE = `(() => {
  const { __read: hostRead, __csv: hostCsv, __print: hostPrint, __resolve: resolve, __table: table, __module: moduleCode, __namespace: namespace, __missing: missing } = globalThis;
  for (const name of ['__read', '__csv', '__print', '__resolve', '__table', '__module', '__namespace', '__missing']) delete globalThis[name];
  const clean = (n) => Object.is(n, -0) ? 0 : Number.isFinite(n) && !Number.isInteger(n) ? Number(n.toPrecision(14)) : n;
  const flat = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
    && Object.values(v).every((c) => c === null || c === undefined || typeof c !== 'object');
  const plain = (key, v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? clean(v) : String(v);
    if (typeof v === 'bigint') return String(v);
    if (typeof v === 'function') return '[function]';
    if (v instanceof Map) return Object.fromEntries(v);
    if (v instanceof Set) return [...v];
    if (v instanceof Error) return String(v);
    return v;
  };
  const format = (v) => {
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return String(clean(v));
    if (v === null || v === undefined || typeof v !== 'object') return typeof v === 'function' ? '[function ' + v.name + ']' : String(v);
    if (v instanceof Error) return String(v);
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
    if (Array.isArray(v) && v.length > 1 && v.every(flat)) {
      const names = [...new Set(v.flatMap((row) => Object.keys(row)))];
      if (names.length > 0) return table(JSON.stringify([names, v.map((row) => names.map((name) => plain('', row[name]) ?? null))]));
    }
    try {
      const line = JSON.stringify(v, plain);
      return line.length > 160 ? JSON.stringify(v, plain, 2) : line;
    } catch { return String(v); }
  };
  const print = (...args) => {
    const parts = args.map(format);
    hostPrint(parts.join(parts.some((part) => part.includes('\\n')) ? '\\n' : ' ') + '\\n');
  };
  const noWrite = (name) => () => {
    throw new Error(name + ' is not available: calculate saves nothing. End the code with the value you need, and save it with your own write tool.');
  };
  const read = (path) => hostRead(String(path));
  const exists = (path) => { try { read(path); return true; } catch { return false; } };
  const readCsv = (path) => JSON.parse(hostCsv(String(path)));
  const readJson = (path) => JSON.parse(read(path));
  const fs = { readFileSync: read, existsSync: exists };
  for (const name of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'rmSync', 'unlinkSync', 'copyFileSync', 'renameSync', 'createWriteStream']) fs[name] = noWrite(name);
  fs.readdirSync = () => { throw new Error('readdirSync is not available: calculate reads the files you name. Use list_dir to see a folder.'); };
  fs.promises = { readFile: async (path) => read(path), access: async (path) => { read(path); } };
  for (const name of ['writeFile', 'appendFile', 'mkdir', 'rm', 'unlink']) fs.promises[name] = async () => noWrite(name)();
  const join = (...parts) => resolve('', parts.filter((part) => part).join('/'));
  const path = {
    join, resolve: join, normalize: join, sep: '/',
    basename: (p, ext) => { const name = String(p).split('/').pop(); return ext && name.endsWith(ext) ? name.slice(0, -ext.length) : name; },
    dirname: (p) => String(p).split('/').slice(0, -1).join('/') || '.',
    extname: (p) => /\\.[^./]+$/.exec(String(p))?.[0] ?? '',
  };
  const builtins = { fs, 'fs/promises': fs.promises, path };
  const loaded = new Map();
  const requireFrom = (base) => (name) => {
    const id = String(name).replace(/^node:/, '');
    if (Object.hasOwn(builtins, id)) return builtins[id];
    if (!/^\\.{0,2}\\//.test(name) && !/\\.\\w+$/.test(name)) throw new Error(missing(name));
    const file = resolve(base, name);
    if (loaded.has(file)) return loaded.get(file).exports;
    const source = read(file);
    const module = { exports: {} };
    loaded.set(file, module);
    if (file.endsWith('.json')) module.exports = JSON.parse(source);
    else {
      const code = moduleCode(file, source);
      if (code === null) module.exports = namespace(file);
      else new Function('module', 'exports', 'require', '__filename', '__dirname', code)(module, module.exports, requireFrom(file), file, path.dirname(file));
    }
    return module.exports;
  };
  const digits = (n, options = {}) => {
    const least = options.minimumFractionDigits ?? 0;
    let [whole, fraction = ''] = Math.abs(n).toFixed(options.maximumFractionDigits ?? Math.max(least, 3)).split('.');
    while (fraction.length > least && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
    const grouped = options.useGrouping === false ? whole : whole.replace(/\\B(?=(\\d{3})+$)/g, ',');
    return (n < 0 ? '-' : '') + grouped + (fraction ? '.' + fraction : '');
  };
  Object.defineProperty(Number.prototype, 'toLocaleString', { configurable: true, writable: true, value(_locale, options) { return digits(Number(this), options); } });
  Object.assign(globalThis, {
    read, readJson, readCsv, require: requireFrom(''),
    print,
    console: { log: print, info: print, warn: print, error: print, debug: print, table: print },
    process: { argv: ['node', '${FILE_NAME}'], env: {}, cwd: () => '.', stdout: { write: (text) => { hostPrint(String(text)); return true; } } },
  });
  return format;
})()`;

const BUILTIN_MODULES: Readonly<Record<string, string>> = {
  fs: `const m = require('fs'); export default m; export const { readFileSync, existsSync, writeFileSync, appendFileSync, mkdirSync, rmSync, unlinkSync, readdirSync, promises } = m;`,
  'fs/promises': `const m = require('fs/promises'); export default m; export const { readFile, access, writeFile, mkdir, rm } = m;`,
  path: `const m = require('path'); export default m; export const { join, resolve, basename, dirname, extname, normalize, sep } = m;`,
};

/** Static imports and exports only parse in a module, which ends on no value. */
const MODULE_SYNTAX =
  /^[ \t]*(?:import\s*(?:[\w$]+[\s,]|[{*'"])|export\s+(?:default|const|let|var|function|class|async|[{*]))/m;

/**
 * Cut code before its last expression. Only a script hands back the value it
 * ends on, so code that needs `await` or `import` would otherwise run, print
 * nothing, and cost another call to ask for the answer. Each cut is checked by
 * the parser: the last line of a `for` with no braces is not a value.
 */
function cutLastExpression(
  code: string,
  headParses: (head: string) => boolean,
  tailParses: (tail: string) => boolean,
): { head: string; tail: string } | undefined {
  const body = withoutTrailer(code);
  const starts = [...body.matchAll(/(?:^|[;}\n])\s*(?=[^\s;])/g)].map(
    (match) => match.index + match[0].length,
  );
  for (const at of starts.reverse().slice(0, MAX_CUTS)) {
    const head = body.slice(0, at);
    const tail = body.slice(at);
    // Without a semicolon, a line that starts like this continues the one above it.
    if (/^[([`+\-*/%,.?:&|<>=]/.test(tail) && !/(?:^|[;}])\s*$/.test(head)) continue;
    if (tailParses(tail) && headParses(head)) return { head, tail };
  }
  return undefined;
}
const MAX_CUTS = 40;

/** Code without the semicolons, blank lines and comment lines after its last statement. */
function withoutTrailer(code: string): string {
  const body = code
    .trimEnd()
    .replace(/;$/, '')
    .replace(/([;\n])[ \t]*\/\/[^\n]*$/, '$1');
  return body === code ? body : withoutTrailer(body);
}

/** Where a module leaves the value it ended on. */
const ANSWER = '__answer';

/** `./src/a.js` seen from `lib/b.js` is `lib/src/a.js`; a bare path is from the project root. */
export function resolveProjectPath(from: string, requested: string): string {
  const raw = requested.replace(/\\/g, '/').replace(/^file:\/\//, '');
  const relative = /^\.\.?(?:\/|$)/.test(raw);
  const base = relative && from ? from.split('/').slice(0, -1) : [];
  const out: string[] = [];
  for (const part of [...base, ...raw.split('/')]) {
    if (part === '.' || (part === '' && out.length > 0)) continue;
    if (part === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/** Only a loader's error reaches the guest; one thrown while resolving a name is lost. */
const UNAVAILABLE = 'unavailable:';

function missingModule(name: string): string {
  return `The module "${name}" is not available. A calculation has fs (reading only), path, and this project's own files.`;
}

type VmResult = QuickJSHandle | VmCallResult<QuickJSHandle>;

interface GuestError {
  text: string;
  /** The code did not parse, so none of it ran. */
  unparsed: boolean;
}

interface Attempt {
  output: string;
  /** Rendered final value, or undefined when the snippet ended on nothing. */
  value?: string;
  error?: GuestError;
  needs?: Need;
}

/** What a stopped run is waiting for: a file's text, or a module compiled. */
interface Need {
  path: string;
  compile?: string;
}

type HeldFile = { text: string } | { error: string };

/** The snippet's last value is what it was run for, so it stays when printing is cut. */
function assembleOutput(printed: string, value: string | undefined, limit: number): string {
  const last = value === undefined ? '' : value.slice(0, limit);
  const room = limit - last.length;
  const body = printed.trimEnd();
  const cut =
    body.length > room
      ? `${body.slice(0, Math.max(0, room))}\n… output cut: print less, or end on the total you need.`
      : body;
  return [cut, last].filter(Boolean).join('\n');
}

export async function calculate(
  code: string,
  host: CalculationHost,
  limits: CalculationLimits = {},
): Promise<CalculationResult> {
  const limit = { ...CALCULATION_LIMITS, ...limits };
  const engine = await getQuickJS();
  const files = new Map<string, HeldFile>();
  const compiled = new Map<string, HeldFile>();
  const notes = new Set<string>();
  let chars = 0;
  let spent = 0;
  const filesRead = () => [...files].filter(([, file]) => 'text' in file).map(([path]) => path);
  for (;;) {
    const started = host.now();
    const attempt = runSnippet(engine, code, {
      files,
      compiled: host.compileModule ? compiled : undefined,
      notes,
      memoryBytes: limit.memoryBytes,
      printLimit: limit.maxOutputChars * 2,
      outOfTime: () => spent + (host.now() - started) >= limit.timeoutMs,
    });
    spent += host.now() - started;
    if (attempt.needs === undefined) {
      return {
        ok: !attempt.error,
        output: assembleOutput(attempt.output, attempt.value, limit.maxOutputChars),
        ...(attempt.error
          ? {
              error:
                spent >= limit.timeoutMs
                  ? `The calculation was stopped after ${Math.round(limit.timeoutMs / 1000)} seconds. Look for a loop that never ends, or work on less data.`
                  : attempt.error.text,
            }
          : {}),
        filesRead: filesRead(),
        notes: [...notes],
      };
    }
    const { path, compile } = attempt.needs;
    if (compile !== undefined) {
      compiled.set(path, await held(() => host.compileModule!(path, compile)));
      continue;
    }
    if (files.size >= limit.maxFiles) {
      return {
        ok: false,
        output: '',
        error: `A calculation can read up to ${limit.maxFiles} files. Split the work, or read fewer files.`,
        filesRead: filesRead(),
        notes: [],
      };
    }
    files.set(
      path,
      await held(async () => {
        const text = await host.readFile(path);
        chars += text.length;
        if (chars > limit.maxFileChars) {
          throw new Error(
            `${path} is too large: a calculation can read ${Math.round(limit.maxFileChars / 1_000_000)} million characters in all`,
          );
        }
        return text;
      }),
    );
  }
}

async function held(load: () => string | Promise<string>): Promise<HeldFile> {
  try {
    return { text: await load() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function runSnippet(
  engine: QuickJSWASMModule,
  code: string,
  run: {
    files: ReadonlyMap<string, HeldFile>;
    /** Compiled TypeScript modules, or undefined where the host cannot compile one. */
    compiled: ReadonlyMap<string, HeldFile> | undefined;
    notes: Set<string>;
    memoryBytes: number;
    printLimit: number;
    outOfTime(): boolean;
  },
): Attempt {
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(run.memoryBytes);
  runtime.setMaxStackSize(1024 * 1024);
  // One large typed allocation can grow the WebAssembly heap past the guest's
  // own limit inside a single builtin; see QuickJSScriptExecutor.
  const heap = engine.getWasmMemory();
  const heapAtStart = heap.buffer.byteLength;
  let needs: Need | undefined;
  let overMemory = false;
  runtime.setInterruptHandler(() => {
    if (heap.buffer.byteLength - heapAtStart > run.memoryBytes * 2) overMemory = true;
    return overMemory || needs !== undefined || run.outOfTime();
  });
  const vm = runtime.newContext();
  let output = '';

  const heldText = (requested: string, from = ''): string => {
    const path = resolveProjectPath(from, requested);
    const file = run.files.get(path);
    if (!file) {
      needs ??= { path };
      throw new Error(`${path} is being loaded`);
    }
    if ('error' in file) throw new Error(file.error);
    return file.text;
  };
  const moduleText = (path: string, source: string): string => {
    if (!/\.[mc]?tsx?$/i.test(path)) return source;
    if (!run.compiled) throw new Error(`${path} is TypeScript, which calculate cannot load here`);
    const module = run.compiled.get(path);
    if (!module) {
      needs ??= { path, compile: source };
      throw new Error(`${path} is being compiled`);
    }
    if ('error' in module) throw new Error(module.error);
    return module.text;
  };
  const defineRaw = (name: string, body: (...args: string[]) => VmResult) => {
    const fn = vm.newFunction(name, (...args) => body(...args.map((arg) => vm.getString(arg))));
    vm.setProp(vm.global, name, fn);
    fn.dispose();
  };
  const define = (name: string, body: (...args: string[]) => string) =>
    defineRaw(name, (...args) => vm.newString(body(...args)));
  /** `require` of a file written with `export`: its namespace, as Node returns it. */
  const namespaceOf = (path: string): VmResult => {
    const loaded = vm.evalCode(
      `import * as loaded from ${JSON.stringify(path)};\nexport { loaded };`,
      'require.js',
      { type: 'module' },
    );
    if (loaded.error) return loaded;
    try {
      if (vm.getPromiseState(loaded.value).type !== 'fulfilled')
        throw new Error(`${path} waits for something as it loads. Use import instead of require.`);
      return vm.getProp(loaded.value, 'loaded');
    } finally {
      loaded.value.dispose();
    }
  };

  try {
    define('__read', (path) => heldText(path!));
    define('__csv', (path) => {
      const name = resolveProjectPath('', path!);
      const data = readDelimited(name, heldText(name));
      for (const note of data.notes) run.notes.add(note);
      return JSON.stringify(
        data.rows.map((row) =>
          Object.fromEntries(data.columns.map((column, index) => [column.name, row[index]])),
        ),
      );
    });
    define('__print', (text) => {
      if (output.length < run.printLimit) output += text!;
      return '';
    });
    define('__resolve', (from, requested) => resolveProjectPath(from!, requested!));
    define('__table', (json) => {
      const [names, rows] = JSON.parse(json!) as [string[], unknown[][]];
      return markdownTable(names, rows);
    });
    defineRaw('__module', (path, source) => {
      const text = moduleText(path!, source!);
      return MODULE_SYNTAX.test(text) ? vm.null : vm.newString(text);
    });
    defineRaw('__namespace', (path) => namespaceOf(path!));
    define('__missing', (name) => missingModule(name!));
    runtime.setModuleLoader(
      (name) => {
        const builtin = name.replace(/^node:/, '');
        if (Object.hasOwn(BUILTIN_MODULES, builtin)) return BUILTIN_MODULES[builtin]!;
        if (name.startsWith(UNAVAILABLE))
          throw new Error(missingModule(name.slice(UNAVAILABLE.length)));
        const source = heldText(name);
        return name.endsWith('.json') ? `export default ${source}` : moduleText(name, source);
      },
      (from, requested) => {
        const builtin = requested.replace(/^node:/, '');
        if (Object.hasOwn(BUILTIN_MODULES, builtin)) return builtin;
        if (!/^\.{0,2}\//.test(requested) && !/\.\w+$/.test(requested)) {
          return `${UNAVAILABLE}${requested}`;
        }
        return resolveProjectPath(from === FILE_NAME ? '' : from, requested);
      },
    );

    const prelude = vm.evalCode(PRELUDE, 'prelude.js', { type: 'global', strict: true });
    if (prelude.error) {
      const error = describeError(vm, prelude.error, 0);
      prelude.error.dispose();
      throw new Error(error.text);
    }
    const format = prelude.value;
    try {
      const evaluate = (source: string, type: 'global' | 'module', lineShift: number): Attempt => {
        output = '';
        const evaluated = vm.evalCode(source, FILE_NAME, { type });
        if (evaluated.error) {
          const error = describeError(vm, evaluated.error, lineShift);
          evaluated.error.dispose();
          return { output, error };
        }
        return settle(evaluated.value, type === 'module', lineShift);
      };
      const settle = (result: QuickJSHandle, isModule: boolean, lineShift: number): Attempt => {
        try {
          for (;;) {
            const jobs = runtime.executePendingJobs(256);
            if (jobs.error) {
              const error = describeError(vm, jobs.error, lineShift);
              jobs.error.dispose();
              return { output, error };
            }
            if (!runtime.hasPendingJob()) break;
          }
          const state = vm.getPromiseState(result);
          if (state.type === 'rejected') {
            const error = describeError(vm, state.error, lineShift);
            state.error.dispose();
            return { output, error };
          }
          if (state.type === 'pending') {
            const text =
              'The code waits for something that never finishes. A calculation has no timers and no network.';
            return { output, error: { text, unparsed: false } };
          }
          try {
            const answer = isModule ? vm.getProp(vm.global, ANSWER) : undefined;
            const value = render(vm, format, answer ?? state.value);
            answer?.dispose();
            return { output, ...(value === undefined ? {} : { value }) };
          } finally {
            if (state.value !== result) state.value.dispose();
          }
        } finally {
          result.dispose();
        }
      };

      const parses = (source: string, type: 'global' | 'module') => {
        const checked = vm.evalCode(source, 'parse.js', { type, compileOnly: true });
        (checked.error ?? checked.value).dispose();
        return !checked.error;
      };
      const isExpression = (tail: string) => parses(`(async () => (${tail}\n))`, 'global');

      if (MODULE_SYNTAX.test(code)) {
        const cut = cutLastExpression(code, (head) => parses(head, 'module'), isExpression);
        const source = cut ? `${cut.head}globalThis.${ANSWER} = await (${cut.tail}\n);` : code;
        return finish(evaluate(source, 'module', 0));
      }
      const script = evaluate(code, 'global', 0);
      if (needs !== undefined || !script.error?.unparsed || !/\b(?:await|return)\b/.test(code)) {
        return finish(script);
      }
      // A snippet written like a function body: `return total`, or a top-level
      // `await`. Neither parses as a script, so nothing has run yet.
      const inBody = (body: string) => `(async () => {\n${body}\n})`;
      const cut = cutLastExpression(code, (head) => parses(inBody(head), 'global'), isExpression);
      const body = cut ? `${cut.head}return (${cut.tail}\n);` : code;
      const wrapped = evaluate(`${inBody(body)}()`, 'global', 1);
      return finish(wrapped.error?.unparsed && needs === undefined ? script : wrapped);
    } finally {
      format.dispose();
    }
  } finally {
    vm.dispose();
    runtime.dispose();
  }

  function finish(attempt: Attempt): Attempt {
    if (needs !== undefined) return { output: '', needs };
    return overMemory ? { ...attempt, error: { text: OUT_OF_MEMORY, unparsed: false } } : attempt;
  }
}

function render(
  vm: QuickJSContext,
  format: QuickJSHandle,
  value: QuickJSHandle,
): string | undefined {
  if (vm.typeof(value) === 'undefined') return undefined;
  const rendered = vm.callFunction(format, vm.undefined, value);
  if (rendered.error) {
    rendered.error.dispose();
    return undefined;
  }
  const text = vm.getString(rendered.value);
  rendered.value.dispose();
  return text;
}

function describeError(vm: QuickJSContext, handle: QuickJSHandle, lineShift: number): GuestError {
  const raw: unknown = vm.dump(handle);
  if (!raw || typeof raw !== 'object' || !('message' in raw)) {
    return { text: `The code threw ${JSON.stringify(raw) ?? String(raw)}`, unparsed: false };
  }
  const error = raw as { name?: unknown; message?: unknown; stack?: unknown };
  const name = typeof error.name === 'string' ? error.name : 'Error';
  const message = String(error.message);
  const stack = String(error.stack ?? '');
  if (name === 'InternalError' && /out of memory/i.test(message)) {
    return { text: OUT_OF_MEMORY, unparsed: false };
  }
  const line = /calculate\.js:(\d+)/.exec(stack)?.[1];
  const at = line ? ` (line ${Math.max(1, Number(line) - lineShift)})` : '';
  // JSON.parse throws a SyntaxError too, from inside a frame of running code.
  return {
    text: `${name}: ${message}${at}`,
    unparsed: name === 'SyntaxError' && !/<\w+>|\(native\)/.test(stack),
  };
}

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from '@bendyline/gezel';
import type { AppCommandLine } from '@bendyline/gezel/app-models';
import { z } from 'zod';
import { writeFileAtomic } from '../../fs/atomic.js';
import { claudeCli } from './claude.js';
import { codexCli } from './codex.js';
import { textCliEnvironment } from './environment.js';
import { fileMark, findProgram, usualFolders } from './find.js';
import { runProgram } from './run.js';
import { CHECK_QUESTION, CHECK_SCHEMA, toolsOffered } from './self-check.js';
import {
  type Probe,
  TEXT_CLI_COMPANIES,
  TEXT_CLI_NAMES,
  type TextCli,
  TextCliError,
  type TextCliName,
  type TextCliQuestion,
  type TextCliReply,
} from './types.js';

const log = createLogger('text-cli');

const PROBE_TIMEOUT_MS = 20_000;
const CHECK_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 2 * 60_000;
/** How long a version is believed before the program is asked again, as it can be updated meanwhile. */
const VERSION_TTL_MS = 60_000;
/** Each question is a process of its own, and some take 300 MB. */
const AT_ONCE = 4;

const AddedSchema = z.object({
  models: z
    .array(
      z.object({
        cli: z.enum(TEXT_CLI_NAMES),
        id: z.string().min(1).max(256),
        name: z.string().min(1).max(512),
        contextWindow: z.number().int().positive().optional(),
      }),
    )
    .max(200),
});
export type AddedModel = z.infer<typeof AddedSchema>['models'][number];

interface Found {
  program: string;
  mark: string;
  version: string;
}

/** A program that was looked into, and checked to give its model no tools. */
interface Checked extends Found {
  facts: unknown;
}

export interface TextClisOptions {
  home: string;
  clis?: readonly TextCli[];
  find?: (cli: TextCli) => string | null;
}

/**
 * The command lines that a person is signed in to, as models that answer with
 * text (ADR 0047). Looking for them, and adding one of their models, happens
 * only when asked. What was added is in a file, so a list of models starts none.
 */
export class TextClis {
  private readonly home: string;
  private readonly clis: readonly TextCli[];
  private readonly find: (cli: TextCli) => string | null;
  private readonly checked = new Map<TextCliName, Found & { work: Promise<Checked> }>();
  private readonly versions = new Map<string, { at: number; version: Promise<string> }>();
  private readonly closing = new AbortController();
  private readonly waiting: Array<() => void> = [];
  private running = 0;
  private change: Promise<unknown> = Promise.resolve();

  constructor({ home, clis, find }: TextClisOptions) {
    this.home = home;
    this.clis = clis ?? [claudeCli as TextCli, codexCli as TextCli];
    this.find = find ?? findProgram;
  }

  /** Every command line that Gezel knows, with whether it can be used now and why not. */
  list(signal?: AbortSignal): Promise<AppCommandLine[]> {
    return Promise.all(this.clis.map((cli) => this.describe(cli, signal)));
  }

  private async describe(cli: TextCli, signal?: AbortSignal): Promise<AppCommandLine> {
    const about = { id: cli.name, name: cli.title, company: TEXT_CLI_COMPANIES[cli.name] };
    try {
      const { version, facts } = await this.usable(cli, signal);
      const added = new Set((await this.added()).map((model) => `${model.cli}:${model.id}`));
      const models = cli.models(facts).map((model) => ({
        id: model.id,
        name: model.name,
        ...(model.contextWindow ? { context_window: model.contextWindow } : {}),
        added: added.has(`${cli.name}:${model.id}`),
      }));
      return { ...about, state: 'ready', version: version.slice(0, 128), models };
    } catch (error) {
      signal?.throwIfAborted();
      const { code, message } = asTextCliError(cli, error);
      const state = code === 'missing' || code === 'signed-out' ? code : 'unsuitable';
      return { ...about, state, reason: message.slice(0, 4096), models: [] };
    }
  }

  async added(): Promise<AddedModel[]> {
    const text = await readFile(this.file(), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (text === null) return [];
    const known = new Set(this.clis.map(({ name }) => name));
    try {
      return AddedSchema.parse(JSON.parse(text)).models.filter(({ cli }) => known.has(cli));
    } catch (error) {
      log.warn(`The list of command line models could not be read: ${String(error)}`);
      return [];
    }
  }

  /**
   * Offer a model in the list from now on. It is asked one short question
   * first, because only that shows whether the person's plan includes it.
   */
  async add(name: string, id: string, signal?: AbortSignal): Promise<string> {
    const cli = this.cli(name);
    const { facts } = await this.usable(cli, signal);
    const model = cli.models(facts).find((candidate) => candidate.id === id);
    if (!model) throw new TextCliError('unknown-model', `${cli.title} does not offer "${id}".`);
    const { text } = await this.ask(name, checkQuestion(id), {
      signal,
      timeoutMs: TEST_TIMEOUT_MS,
    });
    if (!isReady(text))
      throw new TextCliError(
        'unsuitable',
        `${model.name} did not answer in the form it was asked.`,
      );
    await this.store((models) => [
      ...models.filter((other) => other.cli !== cli.name || other.id !== id),
      { cli: cli.name, ...model },
    ]);
    return `${cli.name}:${id}`;
  }

  /** False when it was not in the list. */
  async remove(name: string, id: string): Promise<boolean> {
    let wasThere = false;
    await this.store((models) => {
      const others = models.filter((model) => model.cli !== name || model.id !== id);
      wasThere = others.length < models.length;
      return others;
    });
    return wasThere;
  }

  async ask(
    name: string,
    question: TextCliQuestion,
    { signal, timeoutMs }: { signal?: AbortSignal | undefined; timeoutMs: number },
  ): Promise<TextCliReply> {
    const cli = this.cli(name);
    const stop = signal ? AbortSignal.any([signal, this.closing.signal]) : this.closing.signal;
    return this.inTurn(stop, async () => {
      const checked = await this.ready(cli);
      stop.throwIfAborted();
      return this.run(cli, checked, question, { signal: stop, timeoutMs });
    });
  }

  close(): void {
    this.closing.abort(new Error('Inference is shutting down'));
  }

  private cli(name: string): TextCli {
    const cli = this.clis.find((candidate) => candidate.name === name);
    if (!cli) throw new TextCliError('missing', `Gezel does not know the command line "${name}".`);
    return cli;
  }

  /** Looks at the sign-in too. A question does not: the command line says itself that it has none. */
  private async usable(cli: TextCli, signal?: AbortSignal): Promise<Checked> {
    const checked = await this.ready(cli);
    signal?.throwIfAborted();
    if (await cli.isSignedIn(this.probe(cli, checked.program))) return checked;
    throw new TextCliError(
      'signed-out',
      `You are not signed in to ${cli.title}. ${cli.signInHint}`,
    );
  }

  /**
   * Finds the program and makes sure that this version of it gives its model
   * no tools. Repeated when the program changed, so an update is checked too.
   */
  private async ready(cli: TextCli): Promise<Checked> {
    const program = this.find(cli);
    if (!program)
      throw new TextCliError('missing', `${cli.title} is not installed. ${cli.installHint}`);
    const mark = fileMark(program);
    const version = await this.version(cli, program, mark);
    const known = this.checked.get(cli.name);
    if (known?.program === program && known.mark === mark && known.version === version)
      return known.work;
    const work = this.check(cli, { program, mark, version });
    const entry = { program, mark, version, work };
    this.checked.set(cli.name, entry);
    work.catch(() => {
      if (this.checked.get(cli.name) === entry) this.checked.delete(cli.name);
    });
    return work;
  }

  private version(cli: TextCli, program: string, mark: string): Promise<string> {
    const known = this.versions.get(mark);
    if (known && Date.now() - known.at < VERSION_TTL_MS) return known.version;
    const version = this.probe(
      cli,
      program,
    )(['--version']).then(({ code, stdout, stderr }) => {
      if (code === 0 && stdout.trim()) return stdout.trim().slice(0, 256);
      throw new TextCliError(
        'unsuitable',
        `${cli.title} could not be started: ${stderr.trim().slice(0, 500) || `it ended with code ${code}`}`,
      );
    });
    this.versions.set(mark, { at: Date.now(), version });
    version.catch(() => this.versions.delete(mark));
    return version;
  }

  private async check(cli: TextCli, found: Found): Promise<Checked> {
    const facts = await cli.inspect(this.probe(cli, found.program));
    const checked = { ...found, facts };
    const [model] = cli.models(facts);
    if (!model) throw new TextCliError('unsuitable', `${cli.title} offers no models.`);
    let failure: unknown;
    const tools = await toolsOffered(async (testServer) => {
      const options = { signal: this.closing.signal, timeoutMs: CHECK_TIMEOUT_MS, testServer };
      await this.run(cli, checked, checkQuestion(model.id), options).catch((error) => {
        failure = error;
      });
    });
    const other = tools?.find((tool) => !cli.answerTools.has(tool));
    if (other)
      throw new TextCliError(
        'unsuitable',
        `${cli.title} ${found.version} gives its model tools that Gezel cannot switch off, such as "${other.slice(0, 80)}". Gezel does not use it like this.`,
      );
    // What it sent is fine, but without an answer nothing shows that this version can be read.
    if (failure) throw failure;
    if (!tools)
      throw new TextCliError(
        'unsuitable',
        `${cli.title} could not be checked, so Gezel does not use it.`,
      );
    log.info(`${cli.title} ${found.version} gives its model no tools`);
    return checked;
  }

  private probe(cli: TextCli, program: string): Probe {
    return (args) =>
      this.inFolder(async (cwd) =>
        runProgram(program, {
          args,
          cwd,
          env: textCliEnvironment(program, cli.signInVariables, usualFolders()),
          signal: this.closing.signal,
          timeoutMs: PROBE_TIMEOUT_MS,
        }),
      );
  }

  private run(
    cli: TextCli,
    { program, facts }: Checked,
    question: TextCliQuestion,
    options: { signal: AbortSignal; timeoutMs: number; testServer?: string },
  ): Promise<TextCliReply> {
    return this.inFolder(async (cwd, beside) => {
      const { args, env } = await cli.launch(facts, question, {
        async file(name, text) {
          const path = join(beside, name);
          await writeFile(path, text, { mode: 0o600 });
          return path;
        },
        ...(options.testServer ? { testServer: options.testServer } : {}),
      });
      const reader = cli.reader();
      try {
        const { code, stderr } = await runProgram(program, {
          args,
          cwd,
          env: { ...textCliEnvironment(program, cli.signInVariables, usualFolders()), ...env },
          input: question.prompt,
          signal: options.signal,
          timeoutMs: options.timeoutMs,
          onLine(line) {
            const event = parseEvent(line);
            if (event) reader.read(event);
          },
        });
        if (code !== 0)
          log.warn(`${cli.title} ended with code ${code}: ${stderr.trim().slice(-500)}`);
        const reply = reader.finish();
        if (code === 0) return reply;
        throw new TextCliError('failed', `${cli.title} ended with code ${code}.`);
      } catch (error) {
        if (!(error instanceof z.ZodError)) throw error;
        throw new TextCliError(
          'unsuitable',
          `${cli.title} answers in a way that Gezel cannot read. One of the two needs an update.`,
        );
      }
    });
  }

  /** An empty folder to work in, in a folder of its own that goes away with it. */
  private async inFolder<T>(act: (empty: string, beside: string) => Promise<T>): Promise<T> {
    const beside = join(this.home, 'runtime', 'text-cli', randomUUID());
    const empty = join(beside, 'empty');
    await mkdir(empty, { recursive: true, mode: 0o700 });
    try {
      return await act(empty, beside);
    } finally {
      await rm(beside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
        (error: unknown) => log.warn(`A folder was not deleted: ${String(error)}`),
      );
    }
  }

  private async inTurn<T>(signal: AbortSignal, act: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (this.running < AT_ONCE) this.running++;
    else
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal.removeEventListener('abort', leave);
          resolve();
        };
        const leave = () => {
          this.waiting.splice(this.waiting.indexOf(go), 1);
          reject(signal.reason);
        };
        this.waiting.push(go);
        signal.addEventListener('abort', leave, { once: true });
      });
    try {
      return await act();
    } finally {
      // Whoever waits longest takes over this place.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  private store(act: (models: AddedModel[]) => AddedModel[]): Promise<void> {
    const work = this.change.then(async () => {
      const models = act(await this.added());
      await writeFileAtomic(this.file(), `${JSON.stringify({ models }, null, 2)}\n`);
    });
    this.change = work.catch(() => {});
    return work;
  }

  private file(): string {
    return join(this.home, 'command-line-models.json');
  }
}

function checkQuestion(model: string): TextCliQuestion {
  return {
    model,
    instructions: 'Answer in the form that you are given, with ready set to true.',
    prompt: CHECK_QUESTION,
    schema: CHECK_SCHEMA,
    effort: 'none',
  };
}

function isReady(text: string): boolean {
  try {
    return (JSON.parse(text) as { ready?: unknown }).ready === true;
  } catch {
    return false;
  }
}

/** Anything else that is printed, such as a notice about an update, is no event. */
function parseEvent(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function asTextCliError(cli: TextCli, error: unknown): TextCliError {
  if (error instanceof TextCliError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new TextCliError('unsuitable', `${cli.title} could not be started: ${message}`);
}

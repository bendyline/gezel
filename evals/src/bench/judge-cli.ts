/**
 * Judges that run through the Claude and Codex CLIs, shared by the prompt-pack benchmarks.
 *
 * Isolation is the point: each call runs from an empty temporary directory holding only the
 * pictures it is shown, with no settings sources, no MCP servers and no tools beyond reading
 * those pictures, so a verdict depends on what the judge was shown and on nothing in the
 * operator's own configuration. (docbench's original judge omitted `--setting-sources` and
 * `--strict-mcp-config`; it keeps its exact argv so published verdicts stay reproducible.)
 */

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export const JUDGE_TIMEOUT_MS = 10 * 60_000;

function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  const extensions =
    process.platform === 'win32'
      ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map((ext) => ext.toLowerCase())
      : [''];
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const ext of ['', ...extensions]) {
      const candidate = join(dir, `${name}${ext}`);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** The Claude CLI bundled with the VS Code extension, newest first. */
function vscodeBundledClaude(): string | null {
  const root = join(homedir(), '.vscode', 'extensions');
  if (!existsSync(root)) return null;
  const extensions = readdirSync(root)
    .filter((name) => name.startsWith('anthropic.claude-code-'))
    .sort()
    .reverse();
  for (const extension of extensions) {
    for (const file of ['claude.exe', 'claude']) {
      const candidate = join(root, extension, 'resources', 'native-binary', file);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** `--claude-bin`, else GEZEL_CLAUDE_BIN, else `claude` on PATH, else the VS Code extension's copy. */
export function resolveClaudeCli(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const resolved =
    explicit?.trim() ||
    env.GEZEL_CLAUDE_BIN?.trim() ||
    onPath('claude', env) ||
    vscodeBundledClaude();
  if (!resolved) {
    throw new Error(
      'The Claude CLI was not found. Install Claude Code, or pass --claude-bin <path> ' +
        '(or set GEZEL_CLAUDE_BIN). Use --judge none to run without a judge.',
    );
  }
  return resolved;
}

/** `--codex-bin`, else GEZEL_CODEX_BIN, else `codex` on PATH. */
export function resolveCodexCli(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const resolved = explicit?.trim() || env.GEZEL_CODEX_BIN?.trim() || onPath('codex', env);
  if (!resolved)
    throw new Error('The Codex CLI was not found. Install it, or pass --codex-bin <path>.');
  return resolved;
}

/**
 * How to start a CLI without a shell. An npm shim on Windows (`codex.cmd`, `codex.ps1`) can only
 * be spawned through cmd.exe, which mangles JSON arguments; the package's own script runs under
 * Node directly.
 */
export function cliInvocation(bin: string): { command: string; args: string[] } {
  if (process.platform !== 'win32') return { command: bin, args: [] };
  const located = /[\\/]/u.test(bin) ? bin : (onPath(bin, process.env) ?? bin);
  if (/\.(cmd|ps1|bat)$/iu.test(located) || !/\.exe$/iu.test(located)) {
    const script = join(dirname(located), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(script)) return { command: process.execPath, args: [script] };
  }
  return { command: located, args: [] };
}

export interface ProcessResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export function runCliProcess(
  bin: string,
  args: readonly string[],
  input: string,
  cwd: string,
  timeoutMs = JUDGE_TIMEOUT_MS,
): Promise<ProcessResult> {
  return new Promise((resolvePromise, reject) => {
    const invocation = cliInvocation(bin);
    const child = spawn(invocation.command, [...invocation.args, ...args], {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr, timedOut });
    });
    child.stdin.end(input);
  });
}

/** The structured result of `claude -p --output-format json --json-schema`. */
export function parseClaudeOutput(stdout: string): Record<string, unknown> {
  const outer = JSON.parse(stdout) as {
    is_error?: boolean;
    result?: string;
    structured_output?: unknown;
  };
  if (outer.is_error) throw new Error(`judge call failed: ${String(outer.result).slice(0, 300)}`);
  const raw = outer.structured_output ?? JSON.parse(outer.result ?? '');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('judge returned no object');
  }
  return raw as Record<string, unknown>;
}

// ---------------------------------------------------------------- vision judges

export interface VisionPicture {
  /** The file to show. */
  readonly path: string;
  /** The name it has in the judge's working directory, which the prompt refers to. */
  readonly name: string;
}

export interface VisionJudgeRequest {
  readonly prompt: string;
  readonly schema: Record<string, unknown>;
  readonly pictures: readonly VisionPicture[];
}

export interface VisionJudge {
  /** The model id as recorded on every verdict. */
  readonly model: string;
  readonly vendor: 'anthropic' | 'openai';
  ask(request: VisionJudgeRequest): Promise<Record<string, unknown>>;
}

async function inEmptyDirectory<T>(
  pictures: readonly VisionPicture[],
  work: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'bench-judge-'));
  try {
    for (const picture of pictures) await copyFile(picture.path, join(dir, picture.name));
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A Claude model through the Claude CLI, isolated, reading only the pictures it is shown. */
export function claudeVisionJudge(
  model: string,
  cliPath: string,
  effort: 'low' | 'medium' | 'high' = 'medium',
): VisionJudge {
  return {
    model,
    vendor: 'anthropic',
    ask: (request) =>
      inEmptyDirectory(request.pictures, async (dir) => {
        const tools = request.pictures.length > 0 ? 'Read' : '';
        const run = await runCliProcess(
          cliPath,
          [
            '-p',
            '--model',
            model,
            '--output-format',
            'json',
            '--json-schema',
            JSON.stringify(request.schema),
            '--tools',
            tools,
            ...(tools ? ['--allowedTools', tools] : []),
            '--setting-sources',
            '',
            '--strict-mcp-config',
            '--no-session-persistence',
            '--effort',
            effort,
          ],
          request.prompt,
          dir,
        );
        if (run.timedOut) throw new Error(`judge timed out after ${String(JUDGE_TIMEOUT_MS)} ms`);
        if (run.code !== 0 && !run.stdout.trim().startsWith('{')) {
          throw new Error(
            `judge exited ${String(run.code)}: ${(run.stderr || run.stdout).slice(0, 400)}`,
          );
        }
        const outer = JSON.parse(run.stdout) as { modelUsage?: Record<string, unknown> };
        const served = Object.keys(outer.modelUsage ?? {});
        // The CLI answers a retired id with the current model and says so only in modelUsage.
        if (
          served.length > 0 &&
          !served.some((id) => id === model || new RegExp(`^${model}-\\d{8}$`, 'u').test(id))
        ) {
          throw new Error(`the judge served ${served.join(', ')} instead of ${model}`);
        }
        return parseClaudeOutput(run.stdout);
      }),
  };
}

/**
 * A GPT model through the Codex CLI: read-only sandbox, user config and rules ignored, web search
 * and every optional feature off, pictures attached with `--image`, the reply held to the schema
 * with `--output-schema`. A schema Codex refuses is an error, never an unconstrained retry.
 */
export function codexVisionJudge(
  model: string,
  codexBin: string,
  effort: 'low' | 'medium' | 'high' = 'medium',
): VisionJudge {
  return {
    model: `codex-${model}`,
    vendor: 'openai',
    ask: (request) =>
      inEmptyDirectory(request.pictures, async (dir) => {
        const schemaFile = join(dir, '..', `${dir.split(/[\\/]/u).at(-1)}-schema.json`);
        const lastFile = join(dir, '..', `${dir.split(/[\\/]/u).at(-1)}-last.txt`);
        await writeFile(schemaFile, JSON.stringify(request.schema));
        try {
          const run = await runCliProcess(
            codexBin,
            [
              'exec',
              '--json',
              '--ephemeral',
              '--skip-git-repo-check',
              '--ignore-user-config',
              '--ignore-rules',
              '--sandbox',
              'read-only',
              '-C',
              dir,
              '-m',
              model,
              '-c',
              `model_reasoning_effort="${effort}"`,
              '-c',
              'web_search="disabled"',
              ...[
                'apps',
                'plugins',
                'image_generation',
                'multi_agent',
                'browser_use',
                'computer_use',
              ].flatMap((f) => ['-c', `features.${f}=false`]),
              ...request.pictures.flatMap((picture) => ['--image', join(dir, picture.name)]),
              '--output-schema',
              schemaFile,
              '-o',
              lastFile,
              '-',
            ],
            request.prompt,
            dir,
          );
          if (run.timedOut) throw new Error(`judge timed out after ${String(JUDGE_TIMEOUT_MS)} ms`);
          const text = await readFile(lastFile, 'utf8').catch(() => null);
          if (run.code !== 0 || text === null) {
            const errors = run.stdout
              .split('\n')
              .filter((line) => line.includes('"error"') || line.includes('turn.failed'))
              .slice(-2)
              .join(' ');
            throw new Error(
              `codex judge exited ${String(run.code)}: ${(errors || run.stderr).slice(0, 400)}`,
            );
          }
          const start = text.indexOf('{');
          const end = text.lastIndexOf('}');
          if (start < 0 || end < start) throw new Error('codex judge returned no JSON object');
          return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
        } finally {
          await rm(schemaFile, { force: true });
          await rm(lastFile, { force: true });
        }
      }),
  };
}

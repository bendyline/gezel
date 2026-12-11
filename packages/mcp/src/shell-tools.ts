import type { GezelClient } from '@bendyline/gezel-client';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { commandResultIsError } from './command-result.js';
import { ExecutionToolOutputSchema, errorResult, okResult } from './tool-contracts.js';

// ── a gezel's own shell (ADR 0039) ─────────────────────────────────────────
// Registered only when the chat manager set GEZEL_AGENT_SHELL: the security
// policy lets gezels run commands as the person (`allowAgentShell`, on at
// Unrestricted), the project's folder is one gezels may change, and
// no cloud model would read data kept on this computer. The route checks
// each of those again.

/** Kept in step with the route's own limit (`RUN_COMMAND_MAX_CHARS` in core). */
const COMMAND_MAX_CHARS = 200_000;

/**
 * The shell the daemon runs commands in (`GEZEL_AGENT_SHELL_KIND`, from
 * `resolveAgentShell` in the service). Windows PowerShell 5.1 has no `&&`,
 * so the description has to know which one the model is writing for.
 */
export type AgentShellKind = 'bash' | 'sh' | 'pwsh' | 'powershell';

export function parseAgentShellKind(raw: string | undefined): AgentShellKind | undefined {
  return raw === 'bash' || raw === 'sh' || raw === 'pwsh' || raw === 'powershell' ? raw : undefined;
}

interface ShellToolDependencies {
  server: McpServer;
  api: Pick<GezelClient, 'runCommand' | 'readCommandOutput' | 'stopCommand'>;
  projectId: string;
  gezelId?: string;
  sessionId?: string;
  /** Receipt attribution, from this server's env. */
  taskRef?: string;
  stepId?: string;
  platform?: NodeJS.Platform;
  shellKind?: AgentShellKind;
  explainError(err: unknown): string;
}

export interface RunCommandResponse {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  error?: string;
  cwd?: string;
  durationMs?: number;
  /** Damage the command did that later commands would trip over, and the repair. */
  notice?: string;
  /** Still running, as this run: started in the background, or the wait ran out. */
  running?: boolean;
  runId?: string;
}

/** What `read_command_output` and `stop_command` report about a run. */
export interface CommandRunResponse {
  ok: boolean;
  runId: string;
  command: string;
  running: boolean;
  exitCode?: number;
  durationMs: number;
  output: string;
  outputSkipped: boolean;
  logPath?: string;
}

const SHELL_OPENINGS: Record<AgentShellKind, string> = {
  bash: 'Runs one command with bash (`bash -c`).',
  sh: 'Runs one command with sh (`sh -c`).',
  pwsh: 'Runs one command in PowerShell 7 (`pwsh`).',
  powershell: 'Runs one command in Windows PowerShell 5.1.',
};

export function runCommandDescription(
  platform: NodeJS.Platform = process.platform,
  kind: AgentShellKind = platform === 'win32' ? 'powershell' : 'bash',
): string {
  const freshShell =
    'Each call is a fresh shell started in the project folder (or `cwd`): `cd`, variables and activated environments do not carry over, so put dependent steps in one command';
  const chaining =
    kind === 'powershell'
      ? `${freshShell}. Windows PowerShell 5.1 has no \`&&\` or \`||\`: separate steps with \`;\`, and after a step that must succeed add \`if ($LASTEXITCODE) { exit $LASTEXITCODE }\`.`
      : `${freshShell}, chained with \`&&\`.`;
  return [
    `${SHELL_OPENINGS[kind]} Use it to build, test, install, inspect and run anything the project needs.`,
    chaining,
    'Nothing can answer a prompt: pass `-y` / `--yes`, and never start an editor, pager or other interactive program.',
    'For a server, a watcher or anything else that should keep going, pass `background: true`: the call returns at once with a run id, `read_command_output` shows what it prints, and `stop_command` stops it.',
    'A command still running when `timeoutMs` runs out, or (without `timeoutMs`) once it has printed nothing for 90 seconds, is not stopped: the call returns what it printed so far and a run id to wait on it with `read_command_output`.',
    'Output is cut to its last 200,000 characters per stream; send long output to a file and read the part you need.',
    'It runs as the person, on their computer, with the network: never run anything they did not ask for, and never delete what you did not make.',
  ].join(' ');
}

export function formatRunCommandResult(command: string, res: RunCommandResponse): string {
  const label = `$ ${firstLine(command)}`;
  const heading =
    res.running && res.runId
      ? `… ${label} is running as "${res.runId}"`
      : res.ok
        ? `✓ ${label} completed (exit ${res.code})`
        : res.timedOut
          ? `✗ ${label} timed out`
          : `✗ ${label} failed (exit ${res.code})`;
  const parts: string[] = [heading];
  if (res.notice) parts.push(`notice: ${res.notice}`);
  if (res.error) parts.push(`error: ${res.error}`);
  if (res.stdout) {
    parts.push(`stdout${res.stdoutTruncated ? ' (truncated: last part only)' : ''}:`);
    parts.push(res.stdout.trimEnd());
  }
  if (res.stderr) {
    parts.push(`stderr${res.stderrTruncated ? ' (truncated: last part only)' : ''}:`);
    parts.push(res.stderr.trimEnd());
  }
  if (res.ok && !res.running && !res.stdout && !res.stderr) parts.push('(no output)');
  return parts.join('\n');
}

export function formatCommandRun(res: CommandRunResponse, action: 'read' | 'stop'): string {
  const label = `$ ${firstLine(res.command)}`;
  const seconds = Math.round(res.durationMs / 1000);
  const heading = res.running
    ? `… ${label} is still running (${seconds}s so far, run "${res.runId}")`
    : action === 'stop' && res.exitCode !== 0
      ? `■ ${label} was stopped after ${seconds}s`
      : res.ok
        ? `✓ ${label} finished (exit ${res.exitCode ?? 0}, ${seconds}s)`
        : `✗ ${label} failed (exit ${res.exitCode ?? '?'}, ${seconds}s)`;
  const parts = [heading];
  if (res.outputSkipped) {
    parts.push(
      res.logPath
        ? `(earlier output skipped; the whole log is ${res.logPath})`
        : '(earlier output skipped)',
    );
  }
  parts.push(res.output ? res.output.trimEnd() : '(nothing new printed)');
  return parts.join('\n');
}

const WAIT_MS_MAX = 10 * 60_000;

export function registerShellTools(deps: ShellToolDependencies): void {
  const { server, api, projectId } = deps;
  server.tool(
    'run_command',
    runCommandDescription(deps.platform, deps.shellKind),
    {
      command: z.string().min(1).max(COMMAND_MAX_CHARS).describe('The command line to run.'),
      cwd: z
        .string()
        .optional()
        .describe(
          'Folder to start in, relative to the project folder. Defaults to the project folder.',
        ),
      timeoutMs: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'How long to wait for it, in ms: between 1 second and 60 minutes, 5 minutes by default. A command still running then keeps running, with a run id.',
        ),
      background: z
        .boolean()
        .optional()
        .describe(
          'Start it and return at once, for a server, a watcher or a long job. Read it with read_command_output.',
        ),
    },
    async ({ command, cwd, timeoutMs, background }, extra) => {
      try {
        const res = await api.runCommand(
          projectId,
          {
            command,
            ...(cwd ? { cwd } : {}),
            ...(timeoutMs ? { timeoutMs } : {}),
            ...(background ? { background: true } : {}),
            ...(deps.gezelId ? { gezelId: deps.gezelId } : {}),
            ...(deps.sessionId ? { sessionId: deps.sessionId } : {}),
            ...(deps.taskRef ? { taskRef: deps.taskRef } : {}),
            ...(deps.stepId ? { stepId: deps.stepId } : {}),
          },
          // A turn that stops stops the command too, unless it is left running.
          { signal: extra.signal },
        );
        const text = formatRunCommandResult(command, res);
        if (commandResultIsError(res) && !res.running) return errorResult(text);
        return okResult(
          ExecutionToolOutputSchema,
          {
            summary: text.split('\n', 1)[0] ?? 'Command completed.',
            state: res.running ? 'running' : 'completed',
            ...(res.runId ? { runId: res.runId } : {}),
            ok: res.ok,
            code: res.code,
            stdout: res.stdout,
            stderr: res.stderr,
            stdoutTruncated: res.stdoutTruncated,
            stderrTruncated: res.stderrTruncated,
            timedOut: res.timedOut,
            ...(res.error ? { error: res.error } : {}),
            ...(res.notice ? { notice: res.notice } : {}),
          },
          { text },
        );
      } catch (err) {
        return errorResult(deps.explainError(err));
      }
    },
  );

  const identity = {
    ...(deps.gezelId ? { gezelId: deps.gezelId } : {}),
    ...(deps.sessionId ? { sessionId: deps.sessionId } : {}),
  };
  const runResult = (res: CommandRunResponse, action: 'read' | 'stop') => {
    const text = formatCommandRun(res, action);
    return okResult(
      ExecutionToolOutputSchema,
      {
        summary: text.split('\n', 1)[0] ?? 'Command status.',
        state: res.running ? 'running' : res.ok ? 'completed' : 'failed',
        ok: res.ok,
        runId: res.runId,
        ...(res.exitCode !== undefined ? { code: res.exitCode } : {}),
        stdout: res.output,
      },
      { text },
    );
  };

  server.tool(
    'read_command_output',
    'Shows what a command started by run_command (in the background, or still running when its wait ran out) printed since you last read it, and whether it has finished. Pass `waitMs` to wait up to that long (at most 10 minutes) for it to finish first.',
    {
      runId: z.string().min(1).describe('The run id run_command returned.'),
      waitMs: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
          `Wait up to this many ms for it to finish before answering (at most ${WAIT_MS_MAX}).`,
        ),
    },
    async ({ runId, waitMs }, extra) => {
      try {
        const res = await api.readCommandOutput(
          projectId,
          { runId, ...(waitMs ? { waitMs: Math.min(waitMs, WAIT_MS_MAX) } : {}), ...identity },
          { signal: extra.signal },
        );
        return runResult(res, 'read');
      } catch (err) {
        return errorResult(deps.explainError(err));
      }
    },
  );

  server.tool(
    'stop_command',
    'Stops a command started by run_command that is still running, with everything it started, and shows what it printed last.',
    { runId: z.string().min(1).describe('The run id run_command returned.') },
    async ({ runId }) => {
      try {
        return runResult(await api.stopCommand(projectId, { runId, ...identity }), 'stop');
      } catch (err) {
        return errorResult(deps.explainError(err));
      }
    },
  );
}

function firstLine(command: string): string {
  const lines = command.trim().split('\n');
  const head = lines[0] ?? '';
  const shown = head.length > 120 ? `${head.slice(0, 119)}…` : head;
  return lines.length > 1 ? `${shown} …` : shown;
}

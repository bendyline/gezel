import type { GezelClient } from '@bendyline/gezel-client';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { commandResultIsError } from './command-result.js';
import { ExecutionToolOutputSchema, errorResult, okResult } from './tool-contracts.js';

// ── a gezel's own shell (ADR 0039) ─────────────────────────────────────────
// Registered only when the chat manager set GEZEL_AGENT_SHELL: the security
// level is Unrestricted, the project's folder is one gezels may change, and
// no cloud model would read data kept on this computer. The route checks
// each of those again.

/** Kept in step with the route's own limit (`RUN_COMMAND_MAX_CHARS` in core). */
const COMMAND_MAX_CHARS = 200_000;

interface ShellToolDependencies {
  server: McpServer;
  api: Pick<GezelClient, 'runCommand'>;
  projectId: string;
  gezelId?: string;
  sessionId?: string;
  /** Receipt attribution, from this server's env. */
  taskRef?: string;
  stepId?: string;
  platform?: NodeJS.Platform;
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
}

export function runCommandDescription(platform: NodeJS.Platform = process.platform): string {
  const shell =
    platform === 'win32'
      ? 'Runs one command in Windows PowerShell.'
      : 'Runs one command with bash (`bash -c`).';
  const background =
    platform === 'win32'
      ? 'To leave a server running, start it with `Start-Process` and send its output to a file.'
      : 'To leave a server running, background it with its output sent to a file (`npm run dev > dev.log 2>&1 &`), then read the file.';
  return [
    `${shell} Use it to build, test, install, inspect and run anything the project needs.`,
    'Each call is a fresh shell started in the project folder: `cd`, variables and activated environments do not carry over, so chain steps in one command with `&&`, or pass `cwd`.',
    'Nothing can answer a prompt: pass `-y` / `--yes`, and never start an editor, pager or other interactive program.',
    background,
    'Output is cut to its last 200,000 characters per stream; send long output to a file and read the part you need.',
    'It runs as the person, on their computer, with the network: never run anything they did not ask for, and never delete what you did not make.',
  ].join(' ');
}

export function formatRunCommandResult(command: string, res: RunCommandResponse): string {
  const label = `$ ${firstLine(command)}`;
  const heading = res.ok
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
  if (res.ok && !res.stdout && !res.stderr) parts.push('(no output)');
  return parts.join('\n');
}

export function registerShellTools(deps: ShellToolDependencies): void {
  const { server, api, projectId } = deps;
  server.tool(
    'run_command',
    runCommandDescription(deps.platform),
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
          'Stop the command, and everything it started, after this many ms. Between 1 second and 60 minutes; 5 minutes by default.',
        ),
    },
    async ({ command, cwd, timeoutMs }, extra) => {
      try {
        const res = await api.runCommand(
          projectId,
          {
            command,
            ...(cwd ? { cwd } : {}),
            ...(timeoutMs ? { timeoutMs } : {}),
            ...(deps.gezelId ? { gezelId: deps.gezelId } : {}),
            ...(deps.sessionId ? { sessionId: deps.sessionId } : {}),
            ...(deps.taskRef ? { taskRef: deps.taskRef } : {}),
            ...(deps.stepId ? { stepId: deps.stepId } : {}),
          },
          // A turn that stops stops the command too.
          { signal: extra.signal },
        );
        const text = formatRunCommandResult(command, res);
        if (commandResultIsError(res)) return errorResult(text);
        return okResult(
          ExecutionToolOutputSchema,
          {
            summary: text.split('\n', 1)[0] ?? 'Command completed.',
            state: 'completed',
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
}

function firstLine(command: string): string {
  const lines = command.trim().split('\n');
  const head = lines[0] ?? '';
  const shown = head.length > 120 ? `${head.slice(0, 119)}…` : head;
  return lines.length > 1 ? `${shown} …` : shown;
}

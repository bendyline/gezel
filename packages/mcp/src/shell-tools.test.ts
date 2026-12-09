import { describe, expect, it, vi } from 'vitest';
import {
  type RunCommandResponse,
  formatRunCommandResult,
  registerShellTools,
  runCommandDescription,
} from './shell-tools.js';

const ok: RunCommandResponse = {
  ok: true,
  code: 0,
  stdout: 'hello\n',
  stderr: '',
  stdoutTruncated: false,
  stderrTruncated: false,
  timedOut: false,
};

describe('run_command', () => {
  it('names the shell the platform runs', () => {
    expect(runCommandDescription('darwin')).toContain('bash');
    expect(runCommandDescription('linux')).toContain('bash');
    expect(runCommandDescription('win32')).toContain('PowerShell');
    expect(runCommandDescription('win32')).not.toContain('bash -c');
  });

  it('formats a failure with the shape the output cap keeps the tail of', () => {
    const text = formatRunCommandResult('npm test', {
      ...ok,
      ok: false,
      code: 1,
      stdout: 'running\n',
      stderr: 'boom\n',
    });
    expect(text.split('\n')[0]).toBe('✗ $ npm test failed (exit 1)');
    expect(text).toContain('stderr:\nboom');
  });

  it('puts a notice about damage the command did right under the heading', () => {
    const lines = formatRunCommandResult('rustc -o /dev/null x.rs', {
      ...ok,
      notice: 'This command replaced /dev/null with a regular file.',
    }).split('\n');
    expect(lines[1]).toBe('notice: This command replaced /dev/null with a regular file.');
  });

  it('says when a command printed nothing, and shortens a long script to its first line', () => {
    expect(formatRunCommandResult('true', { ...ok, stdout: '' })).toContain('(no output)');
    const heading = formatRunCommandResult('set -e\nmake\nmake test', ok).split('\n')[0];
    expect(heading).toBe('✓ $ set -e … completed (exit 0)');
  });

  it('sends the call with the identity from its env and the call cancel', async () => {
    let handler: ((args: unknown, extra: unknown) => Promise<unknown>) | undefined;
    const server = {
      tool: (_name: string, _desc: string, _schema: unknown, fn: typeof handler) => {
        handler = fn;
      },
    };
    const runCommand = vi.fn(async () => ok);
    registerShellTools({
      server: server as never,
      api: { runCommand } as never,
      projectId: 'p1',
      gezelId: 'g1',
      sessionId: 's1',
      taskRef: 'p1/4',
      stepId: 'build',
      explainError: (err) => String(err),
    });
    const signal = new AbortController().signal;
    const result = (await handler!({ command: 'ls', cwd: 'src' }, { signal })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(runCommand).toHaveBeenCalledWith(
      'p1',
      {
        command: 'ls',
        cwd: 'src',
        gezelId: 'g1',
        sessionId: 's1',
        taskRef: 'p1/4',
        stepId: 'build',
      },
      { signal },
    );
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text).toContain('✓ $ ls completed (exit 0)');
  });

  it('returns a refusal as an error result', async () => {
    let handler: ((args: unknown, extra: unknown) => Promise<unknown>) | undefined;
    const server = {
      tool: (_name: string, _desc: string, _schema: unknown, fn: typeof handler) => {
        handler = fn;
      },
    };
    registerShellTools({
      server: server as never,
      api: {
        runCommand: async () => ({ ...ok, ok: false, code: -1, stdout: '', error: 'not here' }),
      } as never,
      projectId: 'p1',
      explainError: (err) => String(err),
    });
    const result = (await handler!({ command: 'ls' }, { signal: undefined })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('error: not here');
  });
});

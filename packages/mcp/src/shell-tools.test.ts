import { describe, expect, it, vi } from 'vitest';
import {
  type RunCommandResponse,
  formatCommandRun,
  formatRunCommandResult,
  parseAgentShellKind,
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
    expect(runCommandDescription('win32', 'pwsh')).toContain('PowerShell 7');
    expect(runCommandDescription('linux', 'sh')).toContain('sh -c');
  });

  it('tells Windows PowerShell 5.1 to chain without &&, which it lacks', () => {
    const legacy = runCommandDescription('win32', 'powershell');
    expect(legacy).toContain('no `&&`');
    expect(legacy).toContain('if ($LASTEXITCODE) { exit $LASTEXITCODE }');
    expect(legacy).not.toContain('chained with `&&`');
    expect(runCommandDescription('win32', 'pwsh')).toContain('chained with `&&`');
    expect(runCommandDescription('linux', 'bash')).toContain('chained with `&&`');
  });

  it('reads only the shells it knows from the env', () => {
    expect(parseAgentShellKind('pwsh')).toBe('pwsh');
    expect(parseAgentShellKind('powershell')).toBe('powershell');
    expect(parseAgentShellKind('cmd')).toBeUndefined();
    expect(parseAgentShellKind(undefined)).toBeUndefined();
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

  it('reports a command left running as running, not as a failure', () => {
    const text = formatRunCommandResult('npm run build', {
      ...ok,
      ok: false,
      code: -1,
      stdout: 'compiling\n',
      running: true,
      runId: 'cmd-1',
      error: 'The command is still running after 5 minutes',
    });
    expect(text.split('\n')[0]).toBe('… $ npm run build is running as "cmd-1"');
    expect(text).not.toContain('(no output)');
  });

  it('formats what a run printed since the last read, and how it ended', () => {
    const base = {
      ok: true,
      runId: 'cmd-1',
      command: 'npm test',
      running: false,
      exitCode: 0,
      durationMs: 64_000,
      output: '12 passed\n',
      outputSkipped: false,
    };
    expect(formatCommandRun(base, 'read').split('\n')[0]).toBe(
      '✓ $ npm test finished (exit 0, 64s)',
    );
    expect(formatCommandRun({ ...base, running: true, output: '' }, 'read')).toContain(
      '(nothing new printed)',
    );
    expect(formatCommandRun({ ...base, ok: false, exitCode: 143 }, 'stop').split('\n')[0]).toBe(
      '■ $ npm test was stopped after 64s',
    );
    expect(
      formatCommandRun({ ...base, outputSkipped: true, logPath: '/tmp/x.log' }, 'read'),
    ).toContain('the whole log is /tmp/x.log');
  });

  it('registers the tools for commands left running, and reads one with the identity', async () => {
    const handlers = new Map<string, (args: unknown, extra: unknown) => Promise<unknown>>();
    const server = {
      tool: (
        name: string,
        _d: string,
        _s: unknown,
        fn: (a: unknown, e: unknown) => Promise<unknown>,
      ) => {
        handlers.set(name, fn);
      },
    };
    const status = {
      ok: true,
      runId: 'cmd-1',
      command: 'npm test',
      running: true,
      durationMs: 1_000,
      output: 'x',
      outputSkipped: false,
    };
    const readCommandOutput = vi.fn(async () => status);
    const stopCommand = vi.fn(async () => ({ ...status, running: false, ok: false, exitCode: 1 }));
    registerShellTools({
      server: server as never,
      api: { runCommand: vi.fn(), readCommandOutput, stopCommand } as never,
      projectId: 'p1',
      gezelId: 'g1',
      sessionId: 's1',
      explainError: (err) => String(err),
    });
    expect([...handlers.keys()]).toEqual(['run_command', 'read_command_output', 'stop_command']);
    const signal = new AbortController().signal;
    await handlers.get('read_command_output')!({ runId: 'cmd-1', waitMs: 60_000_000 }, { signal });
    expect(readCommandOutput).toHaveBeenCalledWith(
      'p1',
      { runId: 'cmd-1', waitMs: 600_000, gezelId: 'g1', sessionId: 's1' },
      { signal },
    );
    const stopped = (await handlers.get('stop_command')!({ runId: 'cmd-1' }, {})) as {
      isError?: boolean;
    };
    expect(stopped.isError).toBeFalsy();
    expect(stopCommand).toHaveBeenCalledWith('p1', {
      runId: 'cmd-1',
      gezelId: 'g1',
      sessionId: 's1',
    });
  });

  it('says when a command printed nothing, and shortens a long script to its first line', () => {
    expect(formatRunCommandResult('true', { ...ok, stdout: '' })).toContain('(no output)');
    const heading = formatRunCommandResult('set -e\nmake\nmake test', ok).split('\n')[0];
    expect(heading).toBe('✓ $ set -e … completed (exit 0)');
  });

  it('sends the call with the identity from its env and the call cancel', async () => {
    let handler: ((args: unknown, extra: unknown) => Promise<unknown>) | undefined;
    const server = {
      tool: (name: string, _desc: string, _schema: unknown, fn: typeof handler) => {
        if (name === 'run_command') handler = fn;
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
      tool: (name: string, _desc: string, _schema: unknown, fn: typeof handler) => {
        if (name === 'run_command') handler = fn;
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

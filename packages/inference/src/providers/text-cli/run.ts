import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { createAwakeTimeout } from '@bendyline/gezel';
import { windowsHeadlessSpawnOptions } from '@bendyline/gezel/native';
import { killProcessTree } from '../../utils/kill-process-tree.js';

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const KEPT_ERROR_CHARS = 8192;

export interface RunOptions {
  args: readonly string[];
  env: Record<string, string>;
  cwd: string;
  input?: string;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
  /** Gets each line of output. When it throws, the program is stopped and the run fails with that. */
  onLine?(line: string): void;
}

/**
 * Runs a program to its end, never through a shell. It is stopped, together
 * with everything that it started, when it is cancelled, takes too long or
 * prints without end.
 */
export async function runProgram(
  program: string,
  { args, env, cwd, input = '', signal, timeoutMs, onLine }: RunOptions,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  signal?.throwIfAborted();
  const timeout = createAwakeTimeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(program, args, {
        cwd,
        env,
        shell: false,
        stdio: 'pipe',
        // Its own group, so that all of it can be stopped.
        detached: process.platform !== 'win32',
        ...windowsHeadlessSpawnOptions(),
      });
      const decoder = new StringDecoder('utf8');
      let stdout = '';
      let pending = '';
      let stderr = '';
      let bytes = 0;
      let failure: unknown;
      const fail = (error: unknown) => {
        if (failure !== undefined) return;
        failure = error ?? new Error('Stopped');
        killProcessTree(child);
      };
      const onStop = () => fail(stop.reason);
      stop.addEventListener('abort', onStop, { once: true });
      const settle = (act: () => void) => {
        stop.removeEventListener('abort', onStop);
        act();
      };
      const take = (text: string) => {
        if (!onLine) {
          stdout += text;
          return;
        }
        const lines = (pending + text).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) onLine(line);
      };
      const guarded = (act: () => void) => {
        if (failure !== undefined) return;
        try {
          act();
        } catch (error) {
          fail(error);
        }
      };
      child.stdout.on('data', (chunk: Buffer) =>
        guarded(() => {
          bytes += chunk.length;
          if (bytes > MAX_OUTPUT_BYTES) throw new Error('The program printed too much');
          take(decoder.write(chunk));
        }),
      );
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-KEPT_ERROR_CHARS);
      });
      child.once('error', (error) => settle(() => reject(failure ?? error)));
      child.once('close', (code) => {
        guarded(() => take(`${decoder.end()}${onLine ? '\n' : ''}`));
        settle(() => (failure === undefined ? resolve({ code, stdout, stderr }) : reject(failure)));
      });
      // It may end before it read everything, which its exit code tells better.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  } finally {
    timeout.dispose();
  }
}

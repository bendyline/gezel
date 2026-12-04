import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import {
  NodePtyUnavailableError,
  PersistentShell,
  diedMidCommandLogLine,
  loadNodePty,
  scanDeviceAttributeRequests,
  timedOutLogLine,
} from './persistent-shell.js';

const bashAvailable = process.platform !== 'win32' && existsSync('/bin/bash');
const itPosix = bashAvailable ? it : it.skip;
const itWindows = process.platform === 'win32' ? it : it.skip;
// Bash's job-control warnings precede an external command's redirections.
// Isolate the geometry probe's stdout at the shell-group level instead.
const ptySizeCommand = '{ stty size; } 2>/dev/null';

// The service log is kept for a week and attached to bug reports. A command
// prints whatever it prints, so its output stays out of it.
describe('log lines for a failed run', () => {
  const token = `ghp_${'a1B2c3D4e5'.repeat(3)}a1B2c3`;

  it("keeps a timed-out command's output out of the log", () => {
    const output = `$ gh auth token\n${token}\nDB_PASSWORD=hunter2\nwaiting...`;
    const line = timedOutLogLine('command', 300_000, output);
    expect(line).toBe(
      `command timed out after 300000ms; killing shell. ${output.length} chars of command output left out of the log.`,
    );
    expect(line).not.toContain('hunter2');
    expect(line).not.toContain(token);
  });

  it('logs a stuck startup raw and escaped, with credential shapes redacted', () => {
    const banner = `\x1b[?9001h\x1b[?1004h${'x'.repeat(700)}`;
    const line = timedOutLogLine('initialization', 30_000, `${banner}\nGH_TOKEN=${token}\n\x1b[c`);
    expect(line).toMatch(/^shell initialization timed out after 30000ms; killing shell\./);
    expect(line).toContain('First output: "\\u001b[?9001h\\u001b[?1004h');
    expect(line).toContain('GH_TOKEN=[REDACTED]');
    expect(line).toContain('\\u001b[c');
    expect(line).not.toContain(token);
  });

  it('redacts before slicing, so a token across the tail boundary leaves no piece', () => {
    // The token starts 10 characters before the last 400, so slicing first
    // would log all of it but its prefix, which no pattern recognizes.
    const output = `${'.'.repeat(800)}${token}${'.'.repeat(400 - token.length + 10)}`;
    const line = timedOutLogLine('initialization', 30_000, output);
    expect(line).not.toContain(token.slice(10));
    expect(line).toContain(`Last output (${output.length} chars)`);
  });

  it('keeps the output a dead shell left out of the log, but says whether there was any', () => {
    expect(diedMidCommandLogLine(`Error: login failed for ${token}`)).toBe(
      `shell died mid-command after ${`Error: login failed for ${token}`.length} chars of output (left out of the log)`,
    );
    expect(diedMidCommandLogLine('')).toMatch(/NO output captured/);
  });
});

describe('optional node-pty runtime', () => {
  it('wraps an absent or unloadable native addon in a stable terminal error', async () => {
    const cause = new Error('Cannot find package node-pty');
    const importer = vi.fn(async () => Promise.reject(cause));

    await expect(loadNodePty(importer)).rejects.toMatchObject({
      name: 'NodePtyUnavailableError',
      code: 'GEZEL_NODE_PTY_UNAVAILABLE',
      cause,
    });
    await expect(loadNodePty(importer)).rejects.toThrow(
      /Install it alongside Gezel, then retry: npm install node-pty/,
    );
  });

  it('asks the addon probe only for a node-pty that is installed', async () => {
    const probe = vi.fn(() => undefined);
    await loadNodePty(async () => Promise.reject(new Error('dlopen failed')), probe).catch(
      () => undefined,
    );
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('treats an ESM resolution failure for the package as not installed', async () => {
    const cause = Object.assign(
      new Error("Cannot find package 'node-pty' imported from /opt/Gezel/service/dist/index.js"),
      { code: 'ERR_MODULE_NOT_FOUND' },
    );
    const probe = vi.fn(() => 'should not be asked');

    await expect(loadNodePty(async () => Promise.reject(cause), probe)).rejects.toThrow(
      /requires node-pty, but it is not installed\. .*npm install node-pty/,
    );
    expect(probe).not.toHaveBeenCalled();
  });

  it('says an installed addon does not load here, with its real reason, not to install it', async () => {
    // node-pty reports only the last directory it tried, so a pty.node built
    // against a newer glibc reads as a missing prebuild (v1.26334.114 x64).
    const cause = new Error(
      "Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module '../prebuilds/linux-x64/pty.node'",
    );
    const reason =
      "/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.42' not found (required by /opt/Gezel/resources/app.asar.unpacked/dist/service-bundle/node_modules/node-pty/build/Release/pty.node)";

    const error = await loadNodePty(
      async () => Promise.reject(cause),
      () => reason,
    ).catch((err: unknown) => err);
    expect(error).toMatchObject({ code: 'GEZEL_NODE_PTY_UNAVAILABLE', cause });
    expect((error as Error).message).toContain('is installed but does not load on this computer');
    expect((error as Error).message).toContain("version `GLIBC_2.42' not found");
    expect((error as Error).message).toContain('Update or reinstall Gezel');
    expect((error as Error).message).not.toContain('npm install node-pty');

    await expect(
      loadNodePty(
        async () => Promise.reject(cause),
        () => undefined,
      ),
    ).rejects.toThrow(/does not load on this computer \(Failed to load native module: pty\.node/);
  });

  it('does not double-wrap an already normalized unavailable error', async () => {
    const unavailable = new NodePtyUnavailableError(new Error('native ABI mismatch'));
    const importer = vi.fn(async () => Promise.reject(unavailable));

    await expect(loadNodePty(importer)).rejects.toBe(unavailable);
  });
});

describe('ConPTY device-attribute handshake', () => {
  it('counts each DA1 request, with or without its default parameter', () => {
    expect(scanDeviceAttributeRequests('', '\x1b[?9001h\x1b[?1004h\x1b[c')).toEqual({
      requests: 1,
      carry: '',
    });
    expect(scanDeviceAttributeRequests('', '\x1b[0cPS C:\\> \x1b[c').requests).toBe(2);
  });

  it('answers a request split across reads exactly once', () => {
    const first = scanDeviceAttributeRequests('', 'banner\x1b[');
    expect(first).toEqual({ requests: 0, carry: '\x1b[' });
    expect(scanDeviceAttributeRequests(first.carry, 'c rest')).toEqual({ requests: 1, carry: '' });

    const escOnly = scanDeviceAttributeRequests('', 'x\x1b');
    expect(scanDeviceAttributeRequests(escOnly.carry, '[0c').requests).toBe(1);
  });

  it('ignores DA1 replies, DA2 requests, and colors that share the prefix', () => {
    expect(scanDeviceAttributeRequests('', '\x1b[?61;22c\x1b[>c\x1b[?1;2c').requests).toBe(0);
    const sgr = scanDeviceAttributeRequests('', 'red\x1b[0');
    expect(scanDeviceAttributeRequests(sgr.carry, 'm plain')).toEqual({ requests: 0, carry: '' });
  });
});

describe('PersistentShell (POSIX)', () => {
  itPosix('echoes simple command output and captures cwd', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    try {
      const res = await shell.run('echo hello-world');
      expect(res.output).toBe('hello-world');
      expect(res.exitCode).toBe(0);
      expect(res.truncated).toBe(false);
      // tmpdir() resolves through different symlink paths on different
      // platforms (/tmp vs /private/tmp on macOS); just check non-empty.
      expect(res.newCwd.length).toBeGreaterThan(0);
    } finally {
      shell.kill();
    }
  });

  itPosix('cd updates newCwd on the same shell', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    try {
      const before = (await shell.run('pwd')).newCwd;
      const after = (await shell.run('cd / && pwd')).newCwd;
      expect(after).toBe('/');
      expect(after).not.toBe(before);
    } finally {
      shell.kill();
    }
  });

  itPosix('env vars persist across commands (proves shell is persistent)', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    try {
      await shell.run('export GEZEL_TEST_VAR=banana');
      const res = await shell.run('echo $GEZEL_TEST_VAR');
      expect(res.output).toBe('banana');
    } finally {
      shell.kill();
    }
  });

  itPosix('resizes a persistent PTY to the client width before each command', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir(), columns: 120 });
    try {
      const narrow = await shell.run(ptySizeCommand, { columns: 72 });
      expect(narrow.output).toBe('50 72');
      expect(narrow.exitCode).toBe(0);

      const wider = await shell.run(ptySizeCommand, { columns: 96 });
      expect(wider.output).toBe('50 96');
      expect(wider.exitCode).toBe(0);
    } finally {
      shell.kill();
    }
  });

  itPosix(
    'keeps resize setup diagnostics out of captured and streamed command output',
    async () => {
      const shell = await PersistentShell.start({ cwd: tmpdir(), columns: 120 });
      try {
        // Job-control diagnostics precede an external command's redirections.
        // A DEBUG trap reproduces that ordering without depending on a fork race.
        await shell.run(
          `trap 'case "$BASH_COMMAND" in "command stty rows "*|"stty size") printf "bash: child setpgid (123 to 123): Operation not permitted\\n" >&2 ;; esac' DEBUG`,
        );
        const chunks: string[] = [];
        const narrow = await shell.run(
          `${ptySizeCommand}; printf "user diagnostic\\n" >&2; false`,
          {
            columns: 72,
            onChunk: (chunk) => chunks.push(chunk),
          },
        );
        expect(narrow.output).toBe('50 72\nuser diagnostic');
        expect(narrow.exitCode).toBe(1);
        expect(chunks.join('')).toContain('user diagnostic');
        expect(chunks.join('')).not.toContain('child setpgid');

        const wider = await shell.run(ptySizeCommand, { columns: 96 });
        expect(wider.output).toBe('50 96');
        expect(wider.exitCode).toBe(0);
      } finally {
        shell.kill();
        await shell.whenExited();
      }
    },
  );

  itPosix('non-zero exit code is captured', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    try {
      const res = await shell.run('false');
      expect(res.exitCode).toBe(1);
    } finally {
      shell.kill();
    }
  });

  itPosix("command that prints the literal text 'GEZEL_END' doesn't false-terminate", async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    try {
      // The sentinel is `__GEZEL_END_<uuid>__`. A user echo of just
      // the prefix shouldn't match — the per-command uuid is the
      // collision guard.
      const res = await shell.run("echo '__GEZEL_END_'");
      expect(res.output).toBe('__GEZEL_END_');
      expect(res.exitCode).toBe(0);
    } finally {
      shell.kill();
    }
  });

  itPosix('per-command timeout kills the shell and rejects the run', async () => {
    const shell = await PersistentShell.start({
      cwd: tmpdir(),
      commandTimeoutMs: 200,
    });
    try {
      await expect(shell.run('sleep 30')).rejects.toThrow(/timed out|killed/i);
      expect(shell.isAlive()).toBe(false);
    } finally {
      shell.kill();
    }
  });

  itPosix(
    'gives a slow shell start its own budget, not the command budget',
    async () => {
      // The shell takes ~1 s to reach its first prompt, five times the command
      // budget. Startup must still succeed, and commands keep the short budget.
      const shell = await PersistentShell.start({
        cwd: tmpdir(),
        commandTimeoutMs: 200,
        shell: {
          file: '/bin/sh',
          args: ['-c', 'sleep 1; exec /bin/bash --norc --noprofile -i'],
          initLines: [],
          platform: 'posix',
        },
      });
      try {
        await expect(shell.run('sleep 30')).rejects.toThrow(/timed out|killed/i);
      } finally {
        shell.kill();
        await shell.whenExited();
      }
    },
    40_000,
  );

  itPosix('run() rejects after the shell has been killed', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    shell.kill();
    // Give the exit handler a tick to flip `exited`.
    await new Promise((r) => setTimeout(r, 50));
    await expect(shell.run('echo hi')).rejects.toThrow(/exited/i);
  });

  itPosix('whenExited() resolves only after the PTY has actually exited', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    const exited = shell.whenExited();

    // Before kill the barrier is pending — a short timer wins the race.
    const beforeKill = await Promise.race([
      exited.then(() => 'exited' as const),
      new Promise<'pending'>((r) => setTimeout(() => r('pending'), 50)),
    ]);
    expect(beforeKill).toBe('pending');

    shell.kill();

    // After kill the native onExit fires and resolves the barrier; this
    // await is what shutdown() relies on to let node-pty finish its
    // native teardown before the process exits.
    await exited;
    expect(shell.isAlive()).toBe(false);
    // Idempotent: a second call resolves immediately (already exited).
    await shell.whenExited();
  });

  itPosix('kill() escalates to SIGKILL when the shell survives SIGHUP', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    // A DEBUG trap makes bash swallow SIGHUP only intermittently; ignoring
    // it outright reproduces the same survivor every time.
    await shell.run("trap '' HUP");
    shell.kill();
    await shell.whenExited();
    expect(shell.isAlive()).toBe(false);
  });

  itPosix('streams output chunks via onChunk before the final result resolves', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    try {
      const chunks: string[] = [];
      // Three echoes with sleeps between them — guarantees the
      // PTY delivers data in distinct chunks, not all at once.
      const res = await shell.run('echo c1; sleep 0.1; echo c2; sleep 0.1; echo c3', {
        onChunk: (chunk) => chunks.push(chunk),
      });
      // The final batched output contains all three.
      expect(res.output).toContain('c1');
      expect(res.output).toContain('c2');
      expect(res.output).toContain('c3');
      // At least two chunks should have fired (the test guards
      // against fast machines that might still see all three
      // arrive in one node-pty data event — but two or more is
      // the minimum proof that streaming actually streamed).
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      // None of the chunks should contain our sentinel or printf
      // template — those are echo artifacts we must filter out.
      const joined = chunks.join('');
      expect(joined).not.toContain('__GEZEL_END_');
      expect(joined).not.toContain('printf');
      // Joined chunks should equal the final output (modulo
      // trailing whitespace handled by cleanOutput).
      expect(joined.trim()).toContain('c1');
      expect(joined.trim()).toContain('c3');
    } finally {
      shell.kill();
    }
  });

  itPosix('interrupt() sends Ctrl+C without killing the shell', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    try {
      // Start a 30s sleep, then SIGINT it 150ms later. Should
      // resolve with non-zero exit (typically 130 = 128 + SIGINT)
      // and the shell should still be alive afterward.
      const runP = shell.run('sleep 30', { columns: 72 });
      setTimeout(() => shell.interrupt(), 150);
      const res = await runP;
      expect(res.exitCode).not.toBe(0);
      expect(shell.isAlive()).toBe(true);

      // Prove the shell is still usable by running a fresh
      // command after the interrupt.
      const after = await shell.run('echo still-alive');
      expect(after.output).toBe('still-alive');
      expect(after.exitCode).toBe(0);
    } finally {
      shell.kill();
    }
  });

  itPosix('detects an interactive prompt + feedInput unblocks the command', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    try {
      // `read -p "name? " name` blocks waiting for input. Our
      // prompt detector should fire ~600ms after the shell goes
      // quiet on the "name? " line.
      const detected: Array<{ promptLine: string; mode: string }> = [];
      const runP = shell.run('read -p "name? " name && echo "got=$name"', {
        onPromptDetected: (info) => detected.push(info),
      });
      // Wait long enough for prompt detection (600ms idle + a
      // little slack) then send the answer.
      await new Promise((r) => setTimeout(r, 900));
      expect(detected.length).toBeGreaterThanOrEqual(1);
      expect(detected[0]!.mode).toBe('text');
      expect(detected[0]!.promptLine).toMatch(/name\?/i);
      // Feed the response — read picks it up, runs the echo,
      // sentinel fires, run resolves with `got=…` in output.
      expect(shell.feedInput('Mike')).toBe(true);
      const res = await runP;
      expect(res.output).toContain('got=Mike');
      expect(res.exitCode).toBe(0);
    } finally {
      shell.kill();
    }
  });

  itPosix('two concurrent run() calls — second rejects (pool serializes above)', async () => {
    const shell = await PersistentShell.start({ cwd: tmpdir() });
    try {
      const slow = shell.run('sleep 0.3');
      await expect(shell.run('echo hi')).rejects.toThrow(/already running/i);
      await slow;
    } finally {
      shell.kill();
    }
  });
});

describe('PersistentShell (Windows)', () => {
  // Both Windows CI runners hung here at every cap (5 s, then 10 s) from
  // 2026-11-24. The init line ran; the first prompt then stalled in
  // `Get-Location` autoloading across the image's large module set.
  // After that fix a cold start still took 4.5-6 s and once passed 10 s
  // (2026-11-28), so init now has its own 30 s floor and the command keeps
  // the 10 s timeout below. A real hang still fails with its own message and
  // logs what the PTY printed.
  itWindows(
    'finishes initialization before accepting and streaming the first command',
    async () => {
      const shell = await PersistentShell.start({ cwd: tmpdir(), commandTimeoutMs: 10_000 });
      try {
        const chunks: string[] = [];
        const run = shell.run(
          'Write-Output BUILD-START; Start-Sleep -Milliseconds 700; Write-Output BUILD-END',
          {
            onChunk: (chunk) => chunks.push(chunk),
          },
        );

        // If initialization left a prompt-producing line queued, this run
        // resolves almost immediately and the actual command continues
        // unobserved. It must still be in flight while the simulated build
        // is sleeping.
        const early = await Promise.race([
          run.then(() => 'finished' as const),
          new Promise<'running'>((resolve) => setTimeout(() => resolve('running'), 250)),
        ]);
        expect(early).toBe('running');

        const result = await run;
        const streamed = chunks.join('');
        expect(result.output).toContain('BUILD-START');
        expect(result.output).toContain('BUILD-END');
        expect(streamed).toContain('BUILD-START');
        expect(streamed).toContain('BUILD-END');
        expect(result.output).not.toContain('$null');
        expect(result.output).not.toContain('>>');
        expect(result.newCwd).not.toContain(String.fromCharCode(0x1b));
        expect(result.newCwd).not.toMatch(/\[[0-9;]*m/);
        expect(result.durationMs).toBeGreaterThanOrEqual(600);
      } finally {
        shell.kill();
        await shell.whenExited();
      }
    },
    // Startup's own 30 s budget plus the command's 10 s.
    60_000,
  );
});

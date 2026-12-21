import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type RunInSandboxOptions,
  configureSandbox,
  runInSandbox,
  sandboxSupport,
} from './index.js';

// These run real programs in the operating system's sandbox. Node is the
// program, so that each test can try what a hostile program would. On Linux
// they need a built helper: GEZEL_SANDBOX_BIN names it.
const helper = process.env.GEZEL_SANDBOX_BIN;
const onMac = process.platform === 'darwin';
const onLinux = process.platform === 'linux' && Boolean(helper);
const boundary = onMac ? 'macos-seatbelt' : 'linux-landlock';
/** How each platform refuses: Seatbelt says EPERM, Landlock EACCES. */
const DENIED = onMac ? 'EPERM' : 'EACCES';
/** On Linux a socket of any kind but Unix cannot be made at all. */
const NO_NETWORK = onMac ? 'EPERM' : 'EAFNOSUPPORT';

describe.runIf(onMac || onLinux)(`runInSandbox on ${process.platform}`, () => {
  let root: string;
  let read: string;
  let write: string;
  let beside: string;
  let node: string;

  beforeAll(async () => {
    if (onLinux) configureSandbox({ linuxHelper: helper });
    root = await realpath(await mkdtemp(join(tmpdir(), 'gezel-sandbox-test-')));
    read = join(root, 'read');
    write = join(root, 'write');
    beside = join(root, 'beside');
    await Promise.all([mkdir(read), mkdir(write), mkdir(beside)]);
    await writeFile(join(read, 'given.txt'), 'given');
    await writeFile(join(beside, 'secret.txt'), 'secret');
    node = await realpath(process.execPath);
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Run a script in Node, in the sandbox, with the test's folders. */
  const script = (source: string, more: Partial<RunInSandboxOptions> = {}) =>
    runInSandbox({ program: node, args: ['-e', source], read: [read], write, ...more });

  it('proves that this computer can confine a program', async () => {
    expect(await sandboxSupport()).toEqual({ supported: true, boundary });
  });

  it('reads what it is given and writes to its folder', async () => {
    const result = await script(
      `const fs = require('fs');
       fs.writeFileSync(${JSON.stringify(join(write, 'out.txt'))}, fs.readFileSync(${JSON.stringify(join(read, 'given.txt'))}));
       console.log('done');`,
    );
    expect(result).toMatchObject({ outcome: 'exited', exitCode: 0, stdout: 'done\n' });
    expect(await readFile(join(write, 'out.txt'), 'utf8')).toBe('given');
  });

  it('cannot read the home folder, or a file beside the one it was given', async () => {
    const result = await script(
      `const fs = require('fs');
       for (const path of ${JSON.stringify([homedir(), join(beside, 'secret.txt')])}) {
         try { fs.readdirSync(path); console.log('read', path); }
         catch (error) {
           try { fs.readFileSync(path); console.log('read', path); }
           catch (error) { console.log(error.code); }
         }
       }`,
    );
    expect(result).toMatchObject({
      outcome: 'exited',
      exitCode: 0,
      stdout: `${DENIED}\n${DENIED}\n`,
    });
  });

  it('cannot write to a folder it may only read', async () => {
    const target = join(read, 'planted.txt');
    const result = await script(
      `try { require('fs').writeFileSync(${JSON.stringify(target)}, 'x'); console.log('wrote'); }
       catch (error) { console.log(error.code); }`,
    );
    expect(result).toMatchObject({ outcome: 'exited', stdout: `${DENIED}\n` });
    expect(existsSync(target)).toBe(false);
  });

  it('cannot reach a port on this computer', async () => {
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const result = await script(
      `const s = require('net').connect(${port}, '127.0.0.1');
       s.on('connect', () => { console.log('connected'); process.exit(0); });
       s.on('error', (error) => { console.log(error.code); process.exit(0); });`,
    );
    await new Promise((resolve) => server.close(resolve));
    expect(result).toMatchObject({ outcome: 'exited', stdout: `${NO_NETWORK}\n` });
    expect(connections).toBe(0);
  });

  it('cannot signal a process outside the run', async () => {
    const result = await script(
      `try { process.kill(${process.pid}, 0); console.log('signalled'); }
       catch (error) { console.log(error.code); }`,
    );
    expect(result).toMatchObject({ outcome: 'exited', stdout: 'EPERM\n' });
  });

  it('cannot start another program, unless it is named', async () => {
    const start = `try { console.log(require('child_process').execFileSync('/bin/echo', ['started']).toString().trim()); }
       catch (error) { console.log(error.code); }`;
    expect(await script(start)).toMatchObject({ outcome: 'exited', stdout: 'EPERM\n' });
    expect(await script(start, { programs: ['/bin/echo'] })).toMatchObject({
      outcome: 'exited',
      stdout: 'started\n',
    });
  });

  it('can stop a program it started', async () => {
    const result = await script(
      `const child = require('child_process').spawn('/bin/sleep', ['30']);
       setTimeout(() => child.kill('SIGTERM'), 200);
       child.on('exit', (code, signal) => console.log(signal));`,
      { programs: ['/bin/sleep'] },
    );
    expect(result).toMatchObject({ outcome: 'exited', stdout: 'SIGTERM\n' });
  });

  it('gets only the environment it is given, with a home of its own', async () => {
    const result = await script('console.log(JSON.stringify(process.env))', {
      env: { SCAN_MODE: 'fast' },
    });
    expect(result.outcome).toBe('exited');
    if (result.outcome !== 'exited') return;
    const env = JSON.parse(result.stdout) as Record<string, string>;
    expect(env.SCAN_MODE).toBe('fast');
    expect(env.HOME).not.toBe(homedir());
    expect(env.HOME?.startsWith(await realpath(tmpdir()))).toBe(true);
    expect(env.USER).toBeUndefined();
  });

  it('ends a program that detached, when the run ends', async () => {
    const pidFile = join(write, 'detached.pid');
    const result = await script(
      `const child = require('child_process').spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
       child.unref();
       require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
       setTimeout(() => process.exit(0), 700);`,
      { programs: ['/bin/sleep'] },
    );
    expect(result.outcome).toBe('exited');
    const pid = Number(await readFile(pidFile, 'utf8'));
    expect(pid).toBeGreaterThan(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });

  describe('limits', () => {
    it('stops a run that takes too long', async () => {
      const result = await script('setInterval(() => {}, 1000)', { limits: { wallMs: 500 } });
      expect(result).toMatchObject({ outcome: 'stopped', limit: 'wallMs' });
    });

    it('stops a run that uses too much processor time', async () => {
      const result = await script('for (;;) {}', { limits: { cpuMs: 400, wallMs: 20_000 } });
      expect(result).toMatchObject({ outcome: 'stopped', limit: 'cpuMs' });
    });

    it('stops a run that uses too much memory', async () => {
      const result = await script(
        'const kept = []; setInterval(() => kept.push(Buffer.alloc(32 * 1024 * 1024, 1)), 20);',
        { limits: { memoryBytes: 256 * 1024 * 1024, wallMs: 20_000 } },
      );
      expect(result).toMatchObject({ outcome: 'stopped', limit: 'memoryBytes' });
    });

    it('stops a run that prints too much, and keeps what fits', async () => {
      const result = await script(`process.stdout.write('x'.repeat(1_000_000))`, {
        limits: { stdoutBytes: 1000 },
      });
      expect(result).toMatchObject({ outcome: 'stopped', limit: 'stdoutBytes' });
      if (result.outcome === 'stopped') expect(result.stdout).toBe('x'.repeat(1000));
    });

    it('stops a run that writes too much', async () => {
      const result = await script(
        `const fs = require('fs'); const f = fs.openSync(${JSON.stringify(join(write, 'big'))}, 'w');
         setInterval(() => fs.writeSync(f, Buffer.alloc(1024 * 1024)), 10);`,
        { limits: { writeBytes: 4 * 1024 * 1024, wallMs: 20_000 } },
      );
      expect(result).toMatchObject({ outcome: 'stopped', limit: 'writeBytes' });
      await rm(join(write, 'big'), { force: true });
    });

    it('finds a write past the limit that ended before it was measured', async () => {
      const quick = join(write, 'quick');
      const result = await script(
        `require('fs').writeFileSync(${JSON.stringify(quick)}, Buffer.alloc(8 * 1024 * 1024))`,
        { limits: { writeBytes: 4 * 1024 * 1024 } },
      );
      expect(result).toMatchObject({ outcome: 'stopped', limit: 'writeBytes' });
      await rm(quick, { force: true });
    });

    it('stops when the caller cancels', async () => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 300);
      const result = await script('setInterval(() => {}, 1000)', { signal: controller.signal });
      expect(result).toMatchObject({ outcome: 'stopped', limit: 'cancelled' });
    });
  });

  it('refuses a run that would show the person’s files', async () => {
    const result = await runInSandbox({ program: node, read: ['/'], write });
    expect(result.outcome).toBe('refused');
  });

  // GEZEL_SANDBOX_GITLEAKS names a Gitleaks binary to try a real scanner.
  const gitleaks = process.env.GEZEL_SANDBOX_GITLEAKS;
  it.runIf(gitleaks)('runs Gitleaks to the end', async () => {
    const project = join(read, 'project');
    await mkdir(project, { recursive: true });
    await writeFile(
      join(project, 'config.js'),
      `const key = "ghp_${'a1B2c3D4e5'.repeat(4).slice(0, 36)}";\n`,
    );
    const report = join(write, 'report.json');
    const result = await runInSandbox({
      program: gitleaks as string,
      args: [
        'dir',
        project,
        '--no-banner',
        '--report-format',
        'json',
        '--report-path',
        report,
        '--exit-code',
        '0',
      ],
      read: [read],
      write,
    });
    expect(result).toMatchObject({ outcome: 'exited', exitCode: 0 });
    const findings = JSON.parse(await readFile(report, 'utf8')) as { RuleID: string }[];
    expect(findings.map((finding) => finding.RuleID)).toContain('github-pat');
  });
});

describe.runIf(!onMac && !onLinux)('runInSandbox without a sandbox', () => {
  it('refuses, and says why', async () => {
    const support = await sandboxSupport();
    expect(support.supported).toBe(false);
    const result = await runInSandbox({ program: process.execPath, write: tmpdir() });
    expect(result.outcome).toBe('refused');
  });
});

describe.runIf(onLinux)('runInSandbox with a helper it cannot trust', () => {
  afterAll(() => configureSandbox({ linuxHelper: helper }));

  it('refuses a helper that is missing, or is not one', async () => {
    for (const linuxHelper of ['/nowhere/gezel-sandbox', 'gezel-sandbox', '/bin/echo']) {
      configureSandbox({ linuxHelper });
      const support = await sandboxSupport();
      expect(support.supported).toBe(false);
      const result = await runInSandbox({ program: process.execPath, write: tmpdir() });
      expect(result.outcome).toBe('refused');
    }
  });
});

import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { engineApiKey } from '../native/engine-api-key.js';
import {
  probeSdServerAccess,
  resetSdServerAccessForTests,
  sdServerAccessArgs,
} from './sd-server-access.js';

const posix = process.platform !== 'win32';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sd-access-test-'));
});

afterEach(async () => {
  resetSdServerAccessForTests();
  await rm(dir, { recursive: true, force: true });
});

/** A stand-in sd-server whose `--help` prints these lines, to stdout or stderr. */
async function fakeServer(name: string, helpLines: string[], stream: 1 | 2 = 1): Promise<string> {
  const path = join(dir, name);
  const body = helpLines.map((l) => `echo '${l}' >&${stream}`).join('\n');
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

describe.runIf(posix)('sdServerAccessArgs', () => {
  it('locks a build that takes the flags behind the engine key', async () => {
    const bin = await fakeServer('new', [
      '  --api-key-file                   file with API keys, one per line',
      '  --no-media-view                  disable media file viewing',
    ]);
    const args = await sdServerAccessArgs(bin);
    expect(args[0]).toBe('--api-key-file');
    expect(args.slice(2)).toEqual(['--no-media-view']);
    const keyPath = args[1]!;
    expect(await readFile(keyPath, 'utf8')).toBe(`${engineApiKey()}\n`);
    expect((await stat(keyPath)).mode & 0o777).toBe(0o600);
    expect((await stat(dirname(keyPath))).mode & 0o777).toBe(0o700);
  });

  it('passes nothing to a build that predates them', async () => {
    const bin = await fakeServer('old', [
      '  --api-key <string>  not this one',
      '  --listen-port <int>  the port',
    ]);
    expect(await sdServerAccessArgs(bin)).toEqual([]);
  });

  it('reads help printed to stderr', async () => {
    const bin = await fakeServer('stderr', ['  --api-key-file   keys'], 2);
    expect(await probeSdServerAccess(bin)).toEqual({ apiKeyFile: true, noMediaView: false });
  });

  it('passes nothing for a binary that is not there', async () => {
    expect(await sdServerAccessArgs(join(dir, 'missing'))).toEqual([]);
  });

  it('writes the key again when its folder was swept between launches', async () => {
    const bin = await fakeServer('swept', ['  --api-key-file   keys']);
    const first = (await sdServerAccessArgs(bin))[1]!;
    await rm(dirname(first), { recursive: true, force: true });
    const second = (await sdServerAccessArgs(bin))[1]!;
    expect(await readFile(second, 'utf8')).toBe(`${engineApiKey()}\n`);
  });

  it('probes a build again when the binary on disk changes', async () => {
    const bin = await fakeServer('swap', ['  --listen-port <int>']);
    expect(await sdServerAccessArgs(bin)).toEqual([]);
    await writeFile(
      bin,
      "#!/bin/sh\necho '  --no-media-view  off'\necho 'padding so the size changes'\n",
    );
    expect(await sdServerAccessArgs(bin)).toEqual(['--no-media-view']);
  });
});

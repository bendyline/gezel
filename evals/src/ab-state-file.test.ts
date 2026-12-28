import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAbState, writeAbState } from './ab-state-file.ts';

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezel-ab-state-'));
  path = join(dir, 'ab-state.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the state an A/B run resumes from', () => {
  it('is null only before the first trial, and comes back whole', async () => {
    expect(await readAbState(path)).toBeNull();
    await writeAbState(path, { records: { a: 1 } });
    await writeAbState(path, { records: { a: 1, b: 2 } });
    expect(await readAbState(path)).toEqual({ records: { a: 1, b: 2 } });
    expect(await readdir(dir)).toEqual(['ab-state.json']);
  });

  it('stops a run that would otherwise start over and overwrite the results', async () => {
    await writeFile(path, '{"records":{"a":1}');
    await expect(readAbState(path)).rejects.toThrow('is damaged, so nothing was run');
    expect(await readFile(path, 'utf8')).toBe('{"records":{"a":1}');

    await rm(path);
    await mkdir(path);
    await expect(readAbState(path)).rejects.toThrow('could not read');
  });
});

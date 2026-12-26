import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorToResponse } from '@bendyline/gezel/runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  UnreadableFileError,
  isPresent,
  readBytesIfPresent,
  readDirIfPresent,
  readFileIfPresent,
  readJsonToUpdate,
  setAsideDamagedFile,
  splitStoredRows,
} from './state-file.js';

const faults = vi.hoisted(() => ({ code: 'EBUSY', failures: 0, reads: 0, rename: false }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const failure = (code: string) => Object.assign(new Error(`${code}: locked`), { code });
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      faults.reads++;
      if (faults.failures-- > 0) throw failure(faults.code);
      return actual.readFile(...args);
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (faults.rename) throw failure('EBUSY');
      return actual.rename(...args);
    },
  };
});

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gezel-state-file-'));
  file = join(dir, 'questions.json');
  Object.assign(faults, { code: 'EBUSY', failures: 0, reads: 0, rename: false });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('readFileIfPresent', () => {
  it('answers null only when there is no file', async () => {
    expect(await readFileIfPresent(file)).toBeNull();
    await writeFile(file, '');
    expect(await readFileIfPresent(file)).toBe('');
    expect(await readFileIfPresent(join(file, 'below-a-file.json'))).toBeNull();
  });

  it('waits out a lock that passes', async () => {
    await writeFile(file, 'kept');
    faults.failures = 3;
    expect(await readFileIfPresent(file)).toBe('kept');
    expect(faults.reads).toBe(4);
  });

  it('gives up on a lock that stays, and says so in words a person can use', async () => {
    await writeFile(file, 'kept');
    faults.failures = 100;
    const failure = await readFileIfPresent(file).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(UnreadableFileError);
    expect(failure).toMatchObject({ code: 'EBUSY' });

    const reply = errorToResponse(failure, { exposeUnknown: false });
    expect(reply.status).toBe(423);
    expect(JSON.stringify(reply.body)).toContain('Gezel could not open');
  });

  it('does not wait on an error that waiting cannot change', async () => {
    await mkdir(file);
    await expect(readFileIfPresent(file)).rejects.toThrow(UnreadableFileError);
    expect(faults.reads).toBe(1);
  });
});

describe('readJsonToUpdate', () => {
  const list = (value: unknown) => z.array(z.string()).parse(value);

  it('keeps a file that is not JSON, or not what was expected, beside the new one', async () => {
    for (const damaged of ['["cut off', '{"not":"a list"}']) {
      await writeFile(file, damaged);
      expect(await readJsonToUpdate(file, list)).toBeNull();
      const kept = (await readdir(dir)).filter((name) => name.includes('.corrupt-'));
      expect(kept).toHaveLength(1);
      expect(await readFile(join(dir, kept[0]!), 'utf8')).toBe(damaged);
      await rm(join(dir, kept[0]!));
    }
  });

  it('fails when the damaged file cannot be moved, so nothing is saved over it', async () => {
    await writeFile(file, '["cut off');
    faults.rename = true;
    await expect(readJsonToUpdate(file, list)).rejects.toThrow('EBUSY');
    expect(await readFile(file, 'utf8')).toBe('["cut off');
  });

  it('has nothing to set aside once the file is gone', async () => {
    await expect(setAsideDamagedFile(file, 'gone')).resolves.toBeUndefined();
  });
});

describe('folders and bytes', () => {
  it('answer null only for what is not there', async () => {
    expect(await readDirIfPresent(join(dir, 'none'))).toBeNull();
    expect(await readBytesIfPresent(file)).toBeNull();
    expect(await isPresent(file)).toBe(false);

    await writeFile(file, Buffer.from([0, 255, 13, 10]));
    expect((await readDirIfPresent(dir))?.map((entry) => entry.name)).toEqual(['questions.json']);
    expect([...(await readBytesIfPresent(file))!]).toEqual([0, 255, 13, 10]);
    expect(await isPresent(file)).toBe(true);
  });

  it('throw for what is there and does not open', async () => {
    await expect(readBytesIfPresent(dir)).rejects.toBeInstanceOf(UnreadableFileError);
  });
});

describe('splitStoredRows', () => {
  it('hands back the rows it does not understand, untouched', () => {
    const later = { id: 7, addedLater: true };
    const { rows, unread } = splitStoredRows(
      [{ id: 'a' }, later, null],
      z.object({ id: z.string() }),
    );
    expect(rows).toEqual([{ id: 'a' }]);
    expect(unread).toEqual([later, null]);
    expect(unread[0]).toBe(later);
  });

  it('does not take something other than a list for an empty one', () => {
    expect(() => splitStoredRows({}, z.string())).toThrow('expected a list');
    expect(() => splitStoredRows(undefined, z.string())).toThrow('expected a list');
  });
});

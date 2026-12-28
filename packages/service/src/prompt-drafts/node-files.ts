/**
 * The desktop's side of the prompt-draft port: one project's prompts folder
 * on disk, with atomic writes and a removal that tolerates an editor on
 * Windows still holding a just-written file.
 *
 * A read answers "empty" only for what is not there. The draft logic deletes
 * a draft with no text and no attachments, and numbers a new one after the
 * highest it can list, so a folder that would not open must not look empty.
 */
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import type { PromptDraftFiles } from '@bendyline/gezel/runtime';
import { readBytesIfPresent, readDirIfPresent, readFileIfPresent } from '../fs/state-file.js';

export function nodePromptDraftFiles(rootDir: string): PromptDraftFiles {
  const abs = (path: string) => (path ? join(rootDir, ...path.split('/')) : rootDir);
  const walk = async (
    dir: string,
    out: Array<{ path: string; isDirectory: boolean }>,
  ): Promise<void> => {
    for (const entry of (await readDirIfPresent(abs(dir))) ?? []) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      const isDirectory = entry.isDirectory();
      out.push({ path, isDirectory });
      if (isDirectory) await walk(path, out);
    }
  };
  return {
    list: async (dir) =>
      ((await readDirIfPresent(abs(dir))) ?? []).map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
      })),
    readText: (path) => readFileIfPresent(abs(path)),
    readBytes: (path) => readBytesIfPresent(abs(path)),
    tree: async (dir) => {
      const out: Array<{ path: string; isDirectory: boolean }> = [];
      await walk(dir, out);
      return out;
    },
    apply: async (change) => {
      for (const dir of change.mkdirs ?? []) await mkdir(abs(dir), { recursive: true });
      for (const [path, value] of change.writes ?? []) {
        await mkdir(dirname(abs(path)), { recursive: true });
        await writeFileAtomic(abs(path), value);
      }
      for (const path of change.removes ?? [])
        await rm(abs(path), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

import { appendFile, copyFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import { safeJoin } from '@bendyline/gezel-inference/internal/fs/safe-paths';
import {
  type ExternalFolders,
  gezelMemoriesDir,
  projectMemoriesDir,
  projectMemoryIndexDir,
  userMemoriesDir,
  userMemoryIndexDir,
} from '@bendyline/gezel/paths';
import {
  DEFAULT_MEMORY_KIND,
  type MemoryKind,
  type MemoryScope,
  type MemorySource,
  formatMemoryBlock,
} from '../memory/daily-markdown.js';

export interface MemoryStoreOptions {
  home: string;
  external?: ExternalFolders;
}

/** Owns the durable daily-memory, lessons, summary, and index paths. */
export class MemoryStore {
  private readonly home: string;
  private readonly external?: ExternalFolders;

  constructor(opts: MemoryStoreOptions) {
    this.home = opts.home;
    this.external = opts.external;
  }

  private memoryBaseDir(scope: MemoryScope, id: string): string {
    // The person's own memories have one owner, so the id names nothing.
    if (scope === 'user') return userMemoriesDir(this.home);
    return scope === 'gezel'
      ? gezelMemoriesDir(this.home, id, this.external)
      : projectMemoriesDir(this.home, id, this.external);
  }

  private memoryDir(scope: MemoryScope, id: string): string {
    return join(this.memoryBaseDir(scope, id), 'daily');
  }

  private todayFile(scope: MemoryScope, id: string): string {
    const date = new Date().toISOString().slice(0, 10);
    return join(this.memoryDir(scope, id), `${date}.md`);
  }

  async appendMemory(
    scope: MemoryScope,
    id: string,
    text: string,
    kind: MemoryKind = DEFAULT_MEMORY_KIND,
    source?: MemorySource,
  ): Promise<void> {
    const dir = this.memoryDir(scope, id);
    await mkdir(dir, { recursive: true });
    const file = this.todayFile(scope, id);
    const time = new Date().toISOString().slice(11, 16);
    await appendFile(file, formatMemoryBlock(time, text, kind, source), 'utf8');
  }

  async listMemoryDays(scope: MemoryScope, id: string): Promise<string[]> {
    const dir = this.memoryDir(scope, id);
    try {
      const entries = await readdir(dir);
      return entries
        .filter((entry) => entry.endsWith('.md'))
        .map((entry) => entry.replace('.md', ''))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  async readMemoryDay(scope: MemoryScope, id: string, day: string): Promise<string> {
    const file = safeJoin(this.memoryDir(scope, id), `${day}.md`);
    if (!file) return '';
    try {
      return await readFile(file, 'utf8');
    } catch {
      return '';
    }
  }

  async readRecentMemories(scope: MemoryScope, id: string, days = 7): Promise<string> {
    const recent = (await this.listMemoryDays(scope, id)).slice(0, days);
    const parts: string[] = [];
    for (const day of recent) {
      const content = await this.readMemoryDay(scope, id, day);
      if (content.trim()) parts.push(`# ${day}\n${content}`);
    }
    return parts.join('\n\n');
  }

  async writeMemoryDay(
    scope: MemoryScope,
    id: string,
    day: string,
    content: string,
  ): Promise<void> {
    const dir = this.memoryDir(scope, id);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(join(dir, `${day}.md`), content);
  }

  async deleteMemoryDay(scope: MemoryScope, id: string, day: string): Promise<void> {
    await rm(join(this.memoryDir(scope, id), `${day}.md`), { force: true });
  }

  async archiveMemoryDays(
    scope: MemoryScope,
    id: string,
    days: string[],
    runId: string,
  ): Promise<string> {
    const archiveDir = join(this.memoryBaseDir(scope, id), 'archive', runId);
    await mkdir(archiveDir, { recursive: true });
    for (const day of days) {
      await copyFile(join(this.memoryDir(scope, id), `${day}.md`), join(archiveDir, `${day}.md`));
    }
    return archiveDir;
  }

  memorySummaryPath(scope: MemoryScope, id: string): string {
    return join(this.memoryBaseDir(scope, id), 'summary.md');
  }

  memoryLessonsPath(gezelId: string): string {
    return join(this.memoryBaseDir('gezel', gezelId), 'lessons.md');
  }

  async readMemoryLessons(gezelId: string): Promise<string> {
    try {
      return await readFile(this.memoryLessonsPath(gezelId), 'utf8');
    } catch {
      return '';
    }
  }

  async writeMemoryLessons(gezelId: string, content: string): Promise<void> {
    await mkdir(this.memoryBaseDir('gezel', gezelId), { recursive: true });
    await writeFileAtomic(this.memoryLessonsPath(gezelId), content);
  }

  async readMemorySummary(scope: MemoryScope, id: string): Promise<string> {
    try {
      return await readFile(this.memorySummaryPath(scope, id), 'utf8');
    } catch {
      return '';
    }
  }

  memoryIndexDir(scope: MemoryScope, id: string): string {
    if (scope === 'user') return userMemoryIndexDir(this.home);
    return scope === 'project'
      ? projectMemoryIndexDir(this.home, id)
      : join(this.memoryBaseDir(scope, id), 'index');
  }
}

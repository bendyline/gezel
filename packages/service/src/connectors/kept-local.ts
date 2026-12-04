/**
 * Connector data that stays on models that run on this computer.
 *
 * A Google account's records are kept here until the person allows cloud
 * models for that connection (core `connectionKeepsLocal`). This module says
 * what is kept: a connection's own folder, what a removed connection left
 * behind, and what a conversation that read the data wrote. Who is asking is
 * decided by `http/kept-local-gate.ts` for a route and by `ChatManager` for a
 * turn, so a new way to read artifacts must ask one of them
 * (docs/kept-local-data.md lists every one that does).
 */

import { join } from 'node:path';
import {
  type KeptLocalEntry,
  type KeptLocalSource,
  type ProjectConnectorBinding,
  connectionKeepsLocal,
  createLogger,
} from '@bendyline/gezel';
import { isPathInside } from '@bendyline/gezel-inference/internal/fs/safe-paths';
import type { Store } from '../fs/store.js';
import { keptMemoryTagNames } from '../memory/daily-markdown.js';
import { artifactKey, canonicalPath, corpusDirFor } from './corpus-path.js';

/** A folder or file whose contents stay here, and whose data it holds. */
export interface KeptLocalArea {
  /** Relative to the project's artifacts. */
  path: string;
  source: KeptLocalSource;
}

type KeptLocalStore = Pick<
  Store,
  | 'getProject'
  | 'listProjects'
  | 'readKeptLocal'
  | 'updateKeptLocal'
  | 'projectArtifactsDir'
  | 'projectQuarantineDir'
>;

/** Past this many entries a project's oldest file entries fold into their folders. */
const MAX_LEDGER_ENTRIES = 2000;
const log = createLogger('kept-local');

export class KeptLocalData {
  constructor(private readonly store: KeptLocalStore) {}

  /** Everything in this project's artifacts that stays here. Empty for most projects. */
  async areas(projectId: string): Promise<KeptLocalArea[]> {
    const [project, ledger] = await Promise.all([
      this.store.getProject(projectId),
      this.store.readKeptLocal(projectId),
    ]);
    const bindings = project?.connectors ?? [];
    const judge = this.judge();
    const areas: KeptLocalArea[] = bindings
      .filter((b) => connectionKeepsLocal(b))
      .map((b) => ({
        path: corpusDirFor(bindings, b),
        source: keptLocalSource(projectId, b),
      }));
    for (const entry of ledger) {
      // A connection that took the folder again answers for it.
      if (bindings.some((b) => sameFolder(corpusDirFor(bindings, b), entry.path))) continue;
      if (await judge(entry.source)) areas.push(entry);
    }
    return areas;
  }

  /** The sources that still keep their data here. */
  async active(sources: readonly KeptLocalSource[] | undefined): Promise<KeptLocalSource[]> {
    if (!sources || sources.length === 0) return [];
    const judge = this.judge();
    const held: KeptLocalSource[] = [];
    for (const source of sources) if (await judge(source)) held.push(source);
    return held;
  }

  /**
   * Whether a source still keeps its data here, reading each project once. A
   * connection that was removed never allowed cloud models, so what it left
   * does not become readable.
   */
  private judge(): (source: KeptLocalSource) => Promise<boolean> {
    const projects = new Map<string, Promise<ProjectConnectorBinding[]>>();
    return async (source) => {
      let bindings = projects.get(source.projectId);
      if (!bindings) {
        bindings = this.store.getProject(source.projectId).then(
          (p) => p?.connectors ?? [],
          () => [],
        );
        projects.set(source.projectId, bindings);
      }
      const binding = (await bindings).find((b) => b.id === source.bindingId);
      return binding ? connectionKeepsLocal(binding) : true;
    };
  }

  /**
   * The absolute folders and files kept here in every project, and the
   * quarantine beside them. For an agent whose own file tools take absolute
   * paths, so a project boundary means nothing to them.
   */
  async everywhere(): Promise<string[]> {
    const projects = await this.store.listProjects();
    const paths: string[] = [];
    for (const project of projects) {
      const areas = await this.areas(project.id);
      if (areas.length === 0) continue;
      const artifactsDir = this.store.projectArtifactsDir(project.id);
      paths.push(...areas.map((area) => join(artifactsDir, area.path)));
      paths.push(this.store.projectQuarantineDir(project.id));
    }
    return paths;
  }

  /** The connections a memory's `kept` tags name. One that is gone still holds. */
  async sourcesForTags(tags: readonly string[]): Promise<KeptLocalSource[]> {
    if (tags.length === 0) return [];
    const found = new Map<string, KeptLocalSource>();
    const named = new Set<string>();
    for (const project of await this.store.listProjects().catch(() => [])) {
      for (const binding of project.connectors ?? []) {
        for (const tag of tags) {
          if (!keptMemoryTagNames(tag, binding.id)) continue;
          named.add(tag);
          found.set(binding.id, keptLocalSource(project.id, binding));
        }
      }
    }
    for (const tag of tags) {
      if (!named.has(tag)) {
        found.set(tag, { projectId: '', bindingId: tag, name: 'a connection that was removed' });
      }
    }
    return [...found.values()];
  }

  /**
   * Remember artifacts that now hold this data, so later reads are judged by
   * it. Each connection gets its own entry: allowing cloud models for one
   * frees only what that one covers.
   */
  async remember(
    projectId: string,
    paths: readonly string[],
    sources: readonly KeptLocalSource[],
  ): Promise<void> {
    const added = [...new Set(paths.map((p) => artifactKey(p)).filter(Boolean))];
    const connections = uniqueSources(sources);
    if (connections.length === 0 || added.length === 0) return;
    await this.store.updateKeptLocal(projectId, (entries) => {
      const fresh: KeptLocalEntry[] = [];
      for (const source of connections) {
        const own = entries.filter((e) => sameSource(e.source, source));
        for (const path of added) if (!coveredBy(own, path)) fresh.push({ path, source });
      }
      if (fresh.length === 0) return entries;
      return foldLedger([...entries, ...fresh]);
    });
  }

  /** Protect both names of an atomic write. A crash conservatively keeps both. */
  async protectWrite(
    projectId: string,
    paths: readonly string[],
    temporaryPaths: readonly string[],
    sources: readonly KeptLocalSource[],
  ): Promise<void | (() => Promise<void>)> {
    if (sources.length === 0) return;
    await this.remember(projectId, [...paths, ...temporaryPaths], sources);
    if (temporaryPaths.length === 0) return;
    const temporary = new Set(temporaryPaths.map(artifactKey));
    return async () => {
      try {
        await this.store.updateKeptLocal(projectId, (entries) => {
          const retained = entries.filter((e) => !temporary.has(artifactKey(e.path)));
          return retained.length === entries.length ? entries : retained;
        });
      } catch {
        // Publishing succeeded. A stale restriction only covers a former temporary name.
        log.warn(`[kept-local] retained temporary write protection in ${projectId}`);
      }
    };
  }

  /**
   * Every connection that keeps an artifact path here, judged by the path
   * alone. Empty when none does. A path can sit under more than one: a task
   * folder that read Calendar holding a file a Gmail conversation wrote.
   */
  sourcesForPath(areas: readonly KeptLocalArea[], artifactPath: string): KeptLocalSource[] {
    if (areas.length === 0) return [];
    const path = artifactKey(artifactPath);
    // A listing or buffered read can finish after writeFileAtomic renames
    // this sibling and removes its ledger entry. The destination still holds.
    const destination = path.replace(/\.tmp-\d+-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/, '');
    return uniqueSources(
      areas
        .filter((area) => {
          const key = artifactKey(area.path);
          return path === key || destination === key || path.startsWith(`${key}/`);
        })
        .map((area) => area.source),
    );
  }

  /** The kept areas a path is in, or that are in it: an input can name a parent folder. */
  areasTouching(areas: readonly KeptLocalArea[], artifactPath: string): KeptLocalArea[] {
    const path = artifactKey(artifactPath);
    return areas.filter((area) => {
      const key = artifactKey(area.path);
      return key === path || path.startsWith(`${key}/`) || key.startsWith(`${path}/`);
    });
  }

  /**
   * {@link sourcesForPath}, and the connections whose areas hold `file`, the
   * absolute path a reader is about to open. Real paths resolve case,
   * `.`/`..`, links and short names the way the read itself will, so a link
   * from one area into another counts both.
   */
  async sourcesFor(
    projectId: string,
    areas: readonly KeptLocalArea[],
    artifactPath: string,
    file?: string | null,
  ): Promise<KeptLocalSource[]> {
    const found = this.sourcesForPath(areas, artifactPath);
    if (!file || areas.length === 0) return found;
    const target = await canonicalPath(file);
    const artifactsDir = this.store.projectArtifactsDir(projectId);
    for (const area of areas) {
      if (found.some((s) => sameSource(s, area.source))) continue;
      const root = await canonicalPath(join(artifactsDir, area.path));
      if (target === root || isPathInside(target, root)) found.push(area.source);
    }
    return found;
  }

  /**
   * Where a renamed artifact's entries go: a kept area at or above `from`
   * covers `to`, and one inside a renamed folder moves with it.
   */
  carried(
    areas: readonly KeptLocalArea[],
    from: string,
    to: string,
  ): Array<{ path: string; source: KeptLocalSource }> {
    const fromKey = artifactKey(from);
    const toKey = artifactKey(to);
    return this.areasTouching(areas, from).map((area) => {
      const key = artifactKey(area.path);
      const inside = key.startsWith(`${fromKey}/`);
      return { path: inside ? `${toKey}${key.slice(fromKey.length)}` : toKey, source: area.source };
    });
  }
}

/** A task's folder in its project's artifacts. */
export function taskArtifactFolder(num: number): string {
  return `tasks/${num}`;
}

export function keptLocalSource(
  projectId: string,
  binding: Pick<ProjectConnectorBinding, 'id' | 'type' | 'displayName'>,
): KeptLocalSource {
  return { projectId, bindingId: binding.id, name: binding.displayName ?? binding.type };
}

function sameFolder(a: string, b: string): boolean {
  return artifactKey(a) === artifactKey(b);
}

/** Whether one of `entries` is `path` or a folder above it. */
function coveredBy(entries: readonly KeptLocalEntry[], path: string): boolean {
  return entries.some((e) => {
    const key = artifactKey(e.path);
    return path === key || path.startsWith(`${key}/`);
  });
}

/**
 * Over the cap, the oldest files become their folder: wider, never narrower.
 * Folded per connection, so no connection's entry is lost to another's.
 */
function foldLedger(entries: KeptLocalEntry[]): KeptLocalEntry[] {
  if (entries.length <= MAX_LEDGER_ENTRIES) return entries;
  const folded = new Map<string, KeptLocalEntry>();
  entries.forEach((entry, i) => {
    const key = artifactKey(entry.path);
    const folder = i < entries.length / 2 && key.includes('/') ? key.replace(/\/[^/]*$/, '') : key;
    const id = `${sourceKey(entry.source)}\0${folder}`;
    if (!folded.has(id)) folded.set(id, { ...entry, path: folder });
  });
  return [...folded.values()];
}

function sourceKey(source: KeptLocalSource): string {
  return `${source.projectId}\0${source.bindingId}`;
}

/** Whether two sources name the same connection. */
export function sameSource(a: KeptLocalSource, b: KeptLocalSource): boolean {
  return sourceKey(a) === sourceKey(b);
}

/** The distinct sources in a list. */
export function uniqueSources(sources: readonly KeptLocalSource[]): KeptLocalSource[] {
  return [...new Map(sources.map((s) => [sourceKey(s), s])).values()];
}

/** "Google Calendar", "Google Calendar and Gmail", for a sentence. */
export function sourceNames(sources: readonly KeptLocalSource[]): string {
  return new Intl.ListFormat('en', { type: 'conjunction' }).format([
    ...new Set(sources.map((s) => s.name)),
  ]);
}

/** Read by the model, so it names the move that works. */
export function keptLocalRefusal(sources: readonly KeptLocalSource[]): string {
  const names = sourceNames(sources);
  return `${names} stays on this computer: only gezels on a model that runs here can read it, and you run on a cloud model. Don't look for another way to it. If the person asks for it, tell them they can turn on "Let cloud AI read this" for ${names} under the project's Connections, or ask a gezel on a local model.`;
}

/** What a gezel on a local model hears when it passes such a conversation on. */
export function keptLocalPassOnRefusal(sources: readonly KeptLocalSource[], to: string): string {
  return `This conversation read ${sourceNames(sources)}, which stays on this computer, and ${to} runs on a cloud model, so nothing from here can be sent to ${to}. Answer the person yourself, or ask a gezel on a local model. The person can allow it under the project's Connections.`;
}

/** The person's own sentence when a conversation cannot run where it was sent. */
export function keptLocalTurnMessage(sources: readonly KeptLocalSource[]): string {
  const names = sourceNames(sources);
  return `This conversation uses ${names}, which stays on this computer, so it can't run on a cloud AI. Choose a model on this computer, or turn on “Let cloud AI read this” for ${names} under the project's Connections.`;
}

export const KEPT_LOCAL_CODE = 'kept-local-data';

/** A turn or one-shot that would have sent kept-local data off this computer. */
export class KeptLocalDataError extends Error {
  readonly code = KEPT_LOCAL_CODE;
  readonly isActionable = true;
  constructor(readonly sources: readonly KeptLocalSource[]) {
    super(keptLocalTurnMessage(sources));
    this.name = 'KeptLocalDataError';
  }
}

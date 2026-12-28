import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { StartupHomeSnapshot, StartupHomeView } from '@bendyline/gezel';
import {
  DEFAULT_SIDEBAR_SIDE,
  StartupHomeSnapshotSchema,
  StartupHomeViewSchema,
} from '@bendyline/gezel/shell';

const isMissing = (path: string): Promise<boolean> =>
  stat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
  );

async function readSmallJson(path: string): Promise<unknown> {
  if ((await stat(path)).size > 256_000) throw new Error('Startup cache is too large');
  return JSON.parse(await readFile(path, 'utf8'));
}

/** Desktop view state survives navigation; product data remains service-owned. */
export class StartupHomeHost {
  active = true;
  snapshot: StartupHomeSnapshot | null = null;
  state: StartupHomeView = StartupHomeViewSchema.parse({});
  private stateFile = '';
  private writes: Promise<void> = Promise.resolve();

  async load(home: string): Promise<void> {
    // Like supervisor discovery, this runs before Store or an HTTP API exists.
    // Never show a local home's personal data when connecting to a remote.
    const config = (await readSmallJson(join(home, 'config.json')).catch(() => null)) as {
      service?: { url?: string };
      hosting?: string;
      sidebarSide?: unknown;
    } | null;
    const remote = typeof config?.service?.url === 'string' ? config.service.url : undefined;
    const scope = createHash('sha256')
      .update(remote || 'local')
      .digest('hex')
      .slice(0, 20);
    this.stateFile = join(home, 'desktop', `startup-${scope}.json`);
    const [snapshot, state] = await Promise.all([
      config && !config.service && config.hosting !== 'machine-service'
        ? readSmallJson(join(home, 'startup-home.json')).catch(() => null)
        : Promise.resolve(null),
      readSmallJson(this.stateFile).catch(() => null),
    ]);
    const parsed = StartupHomeSnapshotSchema.safeParse(snapshot);
    // The rail's side comes from the config, never the snapshot. A snapshot
    // saved before the default moved to the left (2026-11-11) says `right` for
    // everyone who never chose, and the service rewrites it only after this
    // launch has painted: the start screen drew the rail on the right, and the
    // app kept it there while Settings said Left.
    const chosen = config?.sidebarSide;
    const sidebar = chosen === 'left' || chosen === 'right' ? chosen : DEFAULT_SIDEBAR_SIDE;
    this.snapshot = parsed.success ? { ...parsed.data, sidebar } : null;
    // Someone's first launch. Nothing is saved for them yet, and Home will open
    // on the Meester's welcome; the placeholder conversation would show them
    // exchanges they never had. Every handover leaves a state file, so a home
    // whose service keeps its config elsewhere passes for new only once.
    if (
      (await isMissing(join(home, 'config.json'))) &&
      (await isMissing(join(home, 'startup-home.json'))) &&
      (await isMissing(this.stateFile))
    ) {
      this.snapshot = StartupHomeSnapshotSchema.parse({
        version: 1,
        savedAt: new Date().toISOString(),
        meester: null,
        welcome: true,
      });
    }
    const view = StartupHomeViewSchema.safeParse(state);
    // A launch opens on the greeting, as the live Home does. Only an unsent
    // draft outlives the window; the reading place is this launch's own.
    if (view.success) {
      const { draft, selectionStart, selectionEnd } = view.data;
      this.state = StartupHomeViewSchema.parse({ draft, selectionStart, selectionEnd });
    }
  }

  save(raw: unknown): boolean {
    const parsed = StartupHomeViewSchema.safeParse(raw);
    if (!parsed.success || !this.active) return false;
    this.state = parsed.data;
    const content = JSON.stringify(this.state);
    const path = this.stateFile;
    if (path)
      this.writes = this.writes
        .catch(() => {})
        .then(async () => {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(`${path}.tmp`, content, { mode: 0o600 });
          await rename(`${path}.tmp`, path);
        });
    // Failed cache writes must not turn into unhandled rejections at shutdown.
    void this.writes.catch(() => {});
    return true;
  }

  finish(draft: string): boolean {
    if (draft !== this.state.draft) return false;
    this.save({ ...this.state, draft: '', focused: false });
    this.active = false;
    return true;
  }

  flush(): Promise<void> {
    return this.writes;
  }
}

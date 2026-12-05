// The HTML converter's cold import can take seconds; collection pays for it.
import '@bendyline/squisq-formats';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type GezelConfig, SECURITY_PRESETS } from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../../fs/store.js';
import { FakePageCapturer } from '../../page-capture/fake-capturer.js';
import type { ClosedWindowState, OpenWindowOptions } from '../../page-capture/service.js';
import { ConnectorManager } from '../manager.js';
import { FakeSite } from '../testing/fake-site.js';
import { memorySecrets } from '../testing/harness.js';
import { WebsiteService } from './website-service.js';
import { registerWebsiteAdapters } from './website.js';

registerWebsiteAdapters();

// A save runs a capture, a markdown conversion and a corpus write; a cold or
// loaded worker took the first test past the default 5 s.
vi.setConfig({ testTimeout: 30_000 });

const MANIFEST = {
  schemaVersion: 1 as const,
  kind: 'connector-type' as const,
  id: 'website',
  name: 'Websites',
  description: '',
  tags: [],
  maintainer: { name: 'x' },
  version: '1.0.0',
  releasedAt: '2026-11-16T00:00:00Z',
  driver: 'native' as const,
  source: { adapterId: 'website' },
  normalize: { kind: 'native' as const },
  actions: [],
  completeness: 'window' as const,
  availableVersions: ['1.0.0'],
};

let ws: string;
beforeEach(async () => {
  ws = await mkdtemp(join(tmpdir(), 'gezel-website-svc-'));
  // Production creates these before a pass; the writer's containment check needs them.
  await mkdir(join(ws, 'artifacts'), { recursive: true });
  await mkdir(join(ws, 'private', 'quarantine'), { recursive: true });
  await mkdir(join(ws, 'workspace'), { recursive: true });
});
afterEach(async () => {
  await rm(ws, { recursive: true, force: true });
});

/**
 * A capturer whose windows record how they were opened and closed. A test
 * plays the person closing one with `closeByPerson`.
 */
class SignInCapturer extends FakePageCapturer {
  readonly closedHosts: string[] = [];
  readonly windows: { opts: OpenWindowOptions; closeByPerson: (s: ClosedWindowState) => void }[] =
    [];
  private readonly leases = new Set<string>();
  /** What the next window reports as its cookies at Done. */
  doneCookies: unknown[] = [{ name: 'sid', value: 'fresh', domain: 'site.test', path: '/' }];

  windowOpenFor(key: string): boolean {
    return this.leases.has(key);
  }

  async openSignIn(opts: OpenWindowOptions) {
    let closed = false;
    let closedByPerson = false;
    if (opts.leaseKey) this.leases.add(opts.leaseKey);
    const close = async () => {
      if (closed) return;
      closed = true;
      if (opts.leaseKey) this.leases.delete(opts.leaseKey);
      this.closedHosts.push(opts.host);
    };
    const cookies = this.doneCookies;
    this.windows.push({
      opts,
      closeByPerson: (s) => {
        closedByPerson = true;
        opts.onWindowClosed?.(s);
      },
    });
    return {
      get windowClosed() {
        return closedByPerson;
      },
      get isOpen() {
        return !closed && !closedByPerson;
      },
      currentUrl: async () => opts.startUrl,
      storageState: async () => ({ cookies, origins: [] }),
      learnedHosts: async () => ['cdn.site-assets.test'],
      close,
    };
  }
}

function world(opts: { catalogHasWebsite?: boolean } = {}) {
  const site = new FakeSite();
  site.set('/', {
    title: 'Docs home',
    text: ['The home page of the fake documentation site.'],
    links: ['/guide'],
  });
  site.set('/guide', {
    title: 'Guide',
    text: ['The guide explains everything step by step.'],
    links: ['/guide/deep'],
  });
  site.set('/guide/deep', { title: 'Deep', text: ['A page two links away from the start.'] });
  new FakeSite('https://other.test', site.http).set('/article', {
    title: 'Article',
    text: ['An article somewhere else entirely.'],
  });
  let project = { id: 'p1', connectors: [] as Record<string, unknown>[] };
  const config = {
    securityPolicy: { level: 'lockdown', ...SECURITY_PRESETS.lockdown },
  } as unknown as GezelConfig;
  const store = {
    getProject: async () => project,
    updateProject: async (_id: string, patch: Partial<typeof project>) => {
      project = { ...project, ...patch };
      return project;
    },
    readConfig: async () => config,
    homePath: join(ws, 'home'),
    projectWorkspaceDir: async () => join(ws, 'workspace'),
    projectArtifactsDir: () => join(ws, 'artifacts'),
    projectQuarantineDir: () => join(ws, 'private', 'quarantine'),
    get historyManager() {
      return undefined;
    },
  } as unknown as Store;
  const { secrets } = memorySecrets();
  const catalog = {
    get: async () =>
      opts.catalogHasWebsite === false ? null : { manifest: MANIFEST, sourceId: 'bundled' },
  } as unknown as ConstructorParameters<typeof ConnectorManager>[0]['catalog'];
  const capturer = new SignInCapturer(site.http.fetch);
  let websitesRef: WebsiteService | null = null;
  const connectors = new ConnectorManager({
    store,
    secrets,
    catalog,
    capturer,
    fetch: site.http.fetch,
    // As product-service wires it.
    onStopped: (filter) => void websitesRef?.closeFor(filter),
  });
  const websites = new WebsiteService({ store, connectors, secrets, capturer });
  websitesRef = websites;
  return { site, store, connectors, websites, capturer, project: () => project as never };
}

describe('WebsiteService', () => {
  it('fetches a gezel’s request only for a link the crawler already found', async () => {
    const w = world();
    const binding = await w.connectors.bind(w.project(), {
      type: 'website',
      config: { sites: ['https://site.test/'], followLinks: 1 },
    });
    for (let i = 0; i < 2; i++) {
      const r = await w.connectors.syncBinding(w.project(), binding.id);
      expect(r.error).toBeUndefined();
    }
    expect(w.site.served).not.toContain('/guide/deep');

    // Found as a link, beyond the depth: fetched on request.
    const found = await w.websites.requestPage(w.project(), 'https://site.test/guide/deep');
    expect(found.status).toBe('saved');
    expect(w.site.served).toContain('/guide/deep');

    // Composed by the model: never fetched.
    const before = w.site.http.calls.length;
    const composed = await w.websites.requestPage(
      w.project(),
      'https://other.test/article?q=secret-data',
    );
    expect(composed.status).toBe('needs-permission');
    const sameSite = await w.websites.requestPage(w.project(), 'https://site.test/never-linked');
    expect(sameSite.status).toBe('needs-permission');
    expect(w.site.http.calls.length).toBe(before);
  });

  it('asks the person when the connection says so', async () => {
    const w = world();
    const binding = await w.connectors.bind(w.project(), {
      type: 'website',
      config: { sites: ['https://site.test/'], followLinks: 0, gezelRequests: 'ask' },
    });
    await w.connectors.syncBinding(w.project(), binding.id);
    const r = await w.websites.requestPage(w.project(), 'https://site.test/guide');
    expect(r.status).toBe('needs-permission');
  });

  it('saves a page the person pastes into a Saved pages connection that never follows links', async () => {
    const w = world();
    const saved = await w.websites.savePage(w.project(), 'other.test/article');
    expect(saved.page.state).toBe('saved');
    expect(saved.page.path).toBeTruthy();
    const binding = (
      w.project() as {
        connectors: { id: string; displayName?: string; config: Record<string, unknown> }[];
      }
    ).connectors[0]!;
    expect(binding.displayName).toBe('Saved pages');
    expect(binding.config).toMatchObject({
      followLinks: 0,
      refreshEveryHours: 0,
      savedPages: true,
    });
    const list = await w.websites.list(w.project());
    // Links on the saved page are known (a gezel may ask for one) but never followed.
    expect(list.pages.filter((p) => p.path).map((p) => p.url)).toEqual([
      'https://other.test/article',
    ]);
    expect(list.pages.filter((p) => !p.path).every((p) => p.state === 'skipped')).toBe(true);
  });

  it('keeps saving pasted pages past the 25 addresses a followed connection allows', async () => {
    const w = world();
    await w.websites.savePage(w.project(), 'other.test/article');
    const binding = (
      w.project() as { connectors: { id: string; config: Record<string, unknown> }[] }
    ).connectors[0]!;
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => `https://page${i}.example.test/`);
    await w.connectors.patchBinding(w.project(), binding.id, {
      config: { ...binding.config, sites: ['https://other.test/article', ...many(24)] },
    });
    const saved = await w.websites.savePage(w.project(), 'https://site.test/guide');
    expect(saved.page.state).toBe('saved');

    await w.connectors.patchBinding(w.project(), binding.id, {
      config: { ...binding.config, sites: many(500) },
    });
    await expect(w.websites.savePage(w.project(), 'https://site.test/guide/deep')).rejects.toThrow(
      /already keeps 500 pages/,
    );
  });

  it('saves a pasted page into the connection that already found it, even past a redirect', async () => {
    const w = world();
    w.site.set('/en/learn/intro', { title: 'old', text: [], redirectTo: '/learn/intro' });
    w.site.set('/learn/intro', {
      title: 'Intro',
      text: ['The introduction to the fake product.'],
      links: ['/learn/next'],
    });
    w.site.set('/learn/next', { title: 'Next', text: ['The page after the introduction.'] });
    const binding = await w.connectors.bind(w.project(), {
      type: 'website',
      config: { sites: ['https://site.test/en/learn/intro'], followLinks: 0 },
    });
    await w.connectors.syncBinding(w.project(), binding.id);
    expect((await w.websites.find(w.project(), 'https://site.test/learn/next'))?.state).toBe(
      'skipped',
    );

    const saved = await w.websites.savePage(w.project(), 'https://site.test/learn/next');
    expect(saved.bindingId).toBe(binding.id);
    expect(saved.page).toMatchObject({ bindingId: binding.id, state: 'saved' });
    expect((w.project() as { connectors: unknown[] }).connectors).toHaveLength(1);
  });

  it('closes a sign-in window when its connection is paused or removed, or the network goes off', async () => {
    const w = world();
    const docs = await w.connectors.bind(w.project(), {
      type: 'website',
      config: { sites: ['https://site.test/'] },
    });
    const other = await w.connectors.bind(w.project(), {
      type: 'website',
      config: { sites: ['https://other.test/'] },
    });
    await w.websites.startSignIn(w.project(), docs.id);
    await w.websites.startSignIn(w.project(), other.id);

    await w.connectors.patchBinding(w.project(), docs.id, { disabled: true });
    await vi.waitFor(() => expect(w.capturer.closedHosts).toEqual(['site.test']));

    // App network off stops everything (routes/config.ts).
    await w.websites.startSignIn(w.project(), docs.id);
    w.connectors.cancelPasses({}, 'App network was turned off');
    await vi.waitFor(() =>
      expect([...w.capturer.closedHosts].sort()).toEqual(['other.test', 'site.test', 'site.test']),
    );

    await w.websites.startSignIn(w.project(), other.id);
    await w.connectors.unbind(w.project(), other.id);
    await vi.waitFor(() => expect(w.capturer.closedHosts).toHaveLength(4));
  });

  it('opens the browser signed in, and Done saves the sign-in again', async () => {
    const w = world();
    const binding = await w.connectors.bind(w.project(), {
      type: 'website',
      config: { sites: ['https://site.test/'] },
    });
    await expect(w.websites.openBrowser(w.project(), binding.id)).rejects.toThrow(/Sign in first/);

    const signIn = await w.websites.startSignIn(w.project(), binding.id);
    expect(w.capturer.windows[0]?.opts.showIntro).toBe(true);
    expect(w.capturer.windows[0]?.opts.storageState).toBeUndefined();
    expect((await w.websites.finishSignIn(w.project(), binding.id, signIn.signInId)).ok).toBe(true);

    const opened = await w.websites.openBrowser(w.project(), binding.id);
    const window = w.capturer.windows[1]!;
    expect(window.opts.showIntro).toBe(false);
    expect(window.opts.leaseKey).toBe(binding.id);
    expect(window.opts.storageState?.cookies).toEqual(w.capturer.doneCookies);
    expect(w.websites.windowStatus(w.project(), binding.id)).toMatchObject({
      open: true,
      signInId: opened.signInId,
      mode: 'browse',
    });

    const done = await w.websites.finishSignIn(w.project(), binding.id, opened.signInId);
    expect(done).toMatchObject({ ok: true });
    expect(await w.websites.connectionHosts(w.project(), binding.id)).toEqual([
      'cdn.site-assets.test',
    ]);
    expect(w.websites.windowStatus(w.project(), binding.id).open).toBe(false);
  });

  it('keeps the earlier sign-in when the window ends up looking signed out', async () => {
    const w = world();
    const binding = await w.connectors.bind(w.project(), {
      type: 'website',
      config: { sites: ['https://site.test/'] },
    });
    const signIn = await w.websites.startSignIn(w.project(), binding.id);
    await w.websites.finishSignIn(w.project(), binding.id, signIn.signInId);
    const before = await w.websites.sessionInfo(w.project(), binding.id);

    const opened = await w.websites.openBrowser(w.project(), binding.id);
    w.site.set('/', { title: 'Sign in', text: [], signInWall: true });
    const done = await w.websites.finishSignIn(w.project(), binding.id, opened.signInId);
    expect(done.ok).toBe(false);
    expect(done.message).toMatch(/kept the sign-in it had/);
    expect((await w.websites.sessionInfo(w.project(), binding.id)).savedAt).toBe(before.savedAt);
  });

  it('saves the cookies of a window the person closed instead of pressing Done', async () => {
    const w = world();
    const binding = await w.connectors.bind(w.project(), {
      type: 'website',
      config: { sites: ['https://site.test/'] },
    });
    const signIn = await w.websites.startSignIn(w.project(), binding.id);
    await w.websites.finishSignIn(w.project(), binding.id, signIn.signInId);
    const before = await w.websites.sessionInfo(w.project(), binding.id);

    await w.websites.openBrowser(w.project(), binding.id);
    await new Promise((r) => setTimeout(r, 5));
    w.capturer.windows[1]!.closeByPerson({
      cookies: [{ name: 'sid', value: 'closed', domain: 'site.test', path: '/' }],
      hosts: ['auth.site-login.test'],
    });
    await vi.waitFor(async () => {
      expect(w.websites.windowStatus(w.project(), binding.id).last?.ok).toBe(true);
    });
    const after = await w.websites.sessionInfo(w.project(), binding.id);
    expect(after.savedAt).not.toBe(before.savedAt);
    // The first sign-in's window learned the asset host; this one the login host.
    expect(await w.websites.connectionHosts(w.project(), binding.id)).toEqual([
      'auth.site-login.test',
      'cdn.site-assets.test',
    ]);
    expect(
      await w.websites.forgetConnectionHost(w.project(), binding.id, 'auth.site-login.test'),
    ).toEqual(['cdn.site-assets.test']);
  });

  it('holds a pass for a connection while its window is open', async () => {
    const w = world();
    const binding = await w.connectors.bind(w.project(), {
      type: 'website',
      config: { sites: ['https://site.test/'] },
    });
    const signIn = await w.websites.startSignIn(w.project(), binding.id);
    const held = await w.connectors.syncBinding(w.project(), binding.id);
    expect(held.error).toMatch(/browser window for this connection is open/);
    expect(w.site.served).not.toContain('/');

    await w.websites.cancelSignIn(signIn.signInId);
    const ran = await w.connectors.syncBinding(w.project(), binding.id);
    expect(ran.error).toBeUndefined();
    expect(w.site.served).toContain('/');
  });

  it('says it cannot save pages when the catalog has no website connection', async () => {
    const w = world({ catalogHasWebsite: false });
    expect((await w.websites.list(w.project())).canSave).toBe(false);
    await expect(w.websites.savePage(w.project(), 'www.microsoft.com')).rejects.toThrow(
      /can't save web pages yet/,
    );
    expect((w.project() as { connectors: unknown[] }).connectors).toHaveLength(0);
    const ready = world();
    expect((await ready.websites.list(ready.project())).canSave).toBe(true);
  });
});

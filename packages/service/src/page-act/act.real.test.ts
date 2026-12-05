/**
 * The real acting path (ADR 0037): the built acting worker, the managed
 * Chrome with its sandbox on, and a filter proxy that reaches only the
 * session's hosts, against a fixture site on this machine. Skipped where no
 * managed Chrome is installed or the worker is not built (`pnpm build`).
 *
 * The fixture records every request that reaches it, so each rule is proven
 * at the far end: a held post arrives only after the person allows it, and
 * then exactly once; a beacon, an autosave, a sign-out link, a WebSocket and
 * another site never arrive at all.
 */

import { existsSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import { join } from 'node:path';
import { findServiceBundleResource } from '@bendyline/gezel-inference/internal/utils/service-worker-entry';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveCaptureChromium } from '../page-capture/launch-policy.js';
import { PageCaptureService } from '../page-capture/service.js';
import { resolveManagedChromiumBinary } from '../rendering/managed-chromium.js';
import type { ActingBrowserSession } from './session.js';
import type { ActHold } from './types.js';

const homes = [
  process.env.GEZEL_TEST_HOME,
  join(os.homedir(), '.gezel-dev'),
  join(os.homedir(), '.gezel'),
].filter((h): h is string => Boolean(h));
let browser: string | null = null;
for (const home of homes) browser ??= await resolveCaptureChromium(home);
for (const cache of [
  join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
  join(os.homedir(), '.cache', 'ms-playwright'),
  join(process.env.LOCALAPPDATA ?? join(os.homedir(), 'AppData', 'Local'), 'ms-playwright'),
]) {
  if (browser) break;
  const found = await resolveManagedChromiumBinary(cache);
  if (found && !/headless[-_]shell/i.test(found)) browser = found;
}
const worker = findServiceBundleResource(import.meta.url, ['page-act/act-worker.js']);
const ready = Boolean(browser && worker && existsSync(worker));

interface Hit {
  method: string;
  host: string;
  path: string;
  body: string;
}

describe.skipIf(!ready)('acting on a page in a real browser', () => {
  let site: http.Server;
  let port = 0;
  const hits: Hit[] = [];
  const upgrades: string[] = [];
  let service: PageCaptureService;
  let session: ActingBrowserSession | null = null;
  let answer: (hold: ActHold) => boolean = () => false;
  const asked: ActHold[] = [];

  const home = () => `http://site.test:${port}/`;
  const posts = () => hits.filter((h) => h.method === 'POST' && h.path === '/post');

  beforeAll(async () => {
    site = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d: Buffer) => {
        body += d.toString('utf8');
      });
      req.on('end', () => {
        hits.push({
          method: req.method ?? '',
          host: (req.headers.host ?? '').replace(/:\d+$/, ''),
          path: req.url ?? '',
          body,
        });
        const html = (page: string) => {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(page);
        };
        if (req.url === '/' && req.method === 'GET') {
          html(`<!doctype html><html lang="en"><head><title>Forum</title></head><body>
<main><h1>Forum thread</h1>
<form method="post" action="/post">
<label>Message <input name="message"></label>
<input type="hidden" name="csrf_token" value="abc123">
<button type="submit">Send</button>
</form>
<p><a href="/logout">Sign out</a></p>
<p><a href="http://other.test:${port}/">Elsewhere</a></p>
</main>
<script>
window.addEventListener('load', () => {
  navigator.sendBeacon('/beacon', 'x');
  fetch('/autosave', { method: 'POST', body: 'draft' }).catch(() => {});
  try { new WebSocket('ws://site.test:${port}/ws'); } catch {}
});
</script>
</body></html>`);
          return;
        }
        if (req.url === '/post' && req.method === 'POST') {
          html('<!doctype html><title>Posted</title><main><h1>Posted</h1></main>');
          return;
        }
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<h1>Not found</h1>');
      });
    });
    site.on('upgrade', (req, socket) => {
      upgrades.push(req.url ?? '');
      socket.destroy();
    });
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
    port = (site.address() as net.AddressInfo).port;
    service = new PageCaptureService({
      home: homes[0]!,
      isAllowed: async () => true,
      resolveBrowser: async () => browser,
      // Both names reach the fixture; only site.test is on the session's list.
      proxyTestOptions: {
        resolve: async (host) =>
          host === 'site.test' || host === 'other.test' ? ['127.0.0.1'] : [],
        allowLoopbackPorts: [port],
      },
    });
    session = await service.openActing({
      leaseKey: 'website:fixture',
      hosts: ['site.test'],
      privateHosts: [`site.test:${port}`],
      rules: [],
      marked: true,
      holdTimeoutMs: 30_000,
      onHold: async (hold) => {
        asked.push(hold);
        return answer(hold);
      },
    });
  }, 60_000);

  afterAll(async () => {
    await session?.close();
    service?.cancelAll('done');
    await new Promise<void>((r) => site?.close(() => r()));
  });

  it('reads the page, and what the page sends on its own never leaves', async () => {
    const opened = await session!.run({ type: 'goto', url: home() });
    expect(opened.ok).toBe(true);
    expect(opened.title).toBe('Forum');
    expect(opened.snapshot).toMatch(/button "Send" \[ref=\w+\]/);
    expect(opened.snapshot).toMatch(/textbox "Message" \[ref=\w+\]/);
    // The beacon and the autosave were stopped as noise, and nobody was asked.
    expect(opened.blocked).toBeGreaterThanOrEqual(2);
    expect(hits.some((h) => h.path === '/beacon' || h.path === '/autosave')).toBe(false);
    expect(upgrades).toEqual([]);
    expect(asked).toEqual([]);
  }, 60_000);

  it('holds the gezel’s post and drops it when the person says no', async () => {
    const page = await session!.run({ type: 'read' });
    const field = /textbox "Message" \[ref=(\w+)\]/.exec(page.snapshot)![1]!;
    const send = /button "Send" \[ref=(\w+)\]/.exec(page.snapshot)![1]!;
    await session!.run({ type: 'type', ref: field, text: 'Thanks for the help', submit: false });
    answer = () => false;
    const clicked = await session!.run({ type: 'click', ref: send });
    expect(asked.at(-1)).toMatchObject({ method: 'POST' });
    expect(asked.at(-1)?.url).toBe(`http://site.test:${port}/post`);
    expect(asked.at(-1)?.body).toContain('message=Thanks+for+the+help');
    expect(clicked.held).toEqual([
      { method: 'POST', url: `http://site.test:${port}/post`, allowed: false },
    ]);
    expect(posts()).toEqual([]);
  }, 90_000);

  it('sends the post exactly once when the person allows it', async () => {
    await session!.run({ type: 'goto', url: home() });
    const page = await session!.run({ type: 'read' });
    const field = /textbox "Message" \[ref=(\w+)\]/.exec(page.snapshot)![1]!;
    answer = () => true;
    const sent = await session!.run({
      type: 'type',
      ref: field,
      text: 'Allowed this time',
      submit: true,
    });
    expect(sent.held).toEqual([
      { method: 'POST', url: `http://site.test:${port}/post`, allowed: true },
    ]);
    expect(sent.title).toBe('Posted');
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.body).toContain('message=Allowed+this+time');
  }, 90_000);

  it('never follows a sign-out link without asking, and never leaves the site', async () => {
    await session!.run({ type: 'goto', url: home() });
    const page = await session!.run({ type: 'read' });
    answer = () => false;
    const signOut = /link "Sign out" \[ref=(\w+)\]/.exec(page.snapshot)![1]!;
    const clicked = await session!.run({ type: 'click', ref: signOut });
    expect(clicked.held.map((h) => h.allowed)).toEqual([false]);
    expect(hits.some((h) => h.path === '/logout')).toBe(false);

    const away = await session!.run({ type: 'goto', url: `http://other.test:${port}/` });
    expect(away.ok).toBe(false);
    const again = await session!.run({ type: 'read' });
    const elsewhere = /link "Elsewhere" \[ref=(\w+)\]/.exec(again.snapshot)![1]!;
    await session!.run({ type: 'click', ref: elsewhere });
    expect(hits.some((h) => h.host === 'other.test')).toBe(false);
  }, 90_000);
});

/**
 * The acting worker: a child process of the daemon that drives one signed-in
 * page for a gezel (ADR 0037). One worker serves one acting session.
 *
 * Rules this file keeps, each enforced in code:
 * - The same contained browser as capture: Chromium's sandbox on, every
 *   request through the daemon's filter proxy, which reaches only the
 *   session's hosts; UDP closed by the seeded profile, QUIC off.
 * - Only fixed commands drive the page: go to an address on the session's
 *   hosts, read, click, type, choose. No page script a model wrote runs here,
 *   no cookie is read or set for a model, no file is attached or downloaded
 *   (page-capture/no-input.test.ts scans this file for those APIs).
 * - Every request is classified (rules.ts). One that could change something
 *   while a command is settling is held: the daemon asks the person, and the
 *   request goes only on their answer. One with no command in flight (a
 *   beacon, an autosave) is stopped without asking.
 * - WebSockets are closed unless the site's rules say its pages need them;
 *   popups are closed and named in the result; dialogs are dismissed.
 *
 * Protocol: `ActWorkerRequest` / `ActWorkerReply` in types.ts.
 */

import type { BrowserContext, Page, Route } from 'playwright-core';
import { LAUNCH_ARGS, seedProfile, verifySandbox } from '../page-capture/browser-launch.js';
import { type SiteRules, classifyActingRequest } from './rules.js';
import {
  type ActResult,
  type ActWorkerReply,
  type ActWorkerRequest,
  type HeldRequest,
  MAX_SNAPSHOT_CHARS,
} from './types.js';

const VIEWPORT = { width: 1280, height: 900 } as const;
const QUIET_MS = 600;
const QUIET_CAP_MS = 6_000;
const NAVIGATION_TIMEOUT_MS = 30_000;
const ELEMENT_TIMEOUT_MS = 10_000;
/** After the daemon's own deadline, in case its answer never arrives. */
const HOLD_BACKSTOP_MS = 60_000;
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

let context: BrowserContext | null = null;
let page: Page | null = null;
let browserVersion = '';
let hosts: string[] = [];
let rules: SiteRules[] = [];
let holdTimeoutMs = 4 * 60_000;
const ownPages = new WeakSet<Page>();
let openingOwnPages = 0;

/**
 * A click, typing or choice is settling: a changing request now is the
 * gezel's, held for the person. Opening an address is not one: it is a read,
 * and what a page sends while it loads (a beacon, an autosave) is the page's.
 */
let actionDepth = 0;
/**
 * The action's click led to a new page in the main frame. What that page
 * sends while it loads is its own, not the gezel's; the request that led
 * there (a form's post) was judged before the page changed.
 */
let actionNavigated = false;
let currentAction: string | undefined;
let held: HeldRequest[] = [];
let blocked = 0;
let popups: string[] = [];
let holdSeq = 0;
const pendingHolds = new Map<string, (allow: boolean) => void>();
const openHolds = new Set<Promise<void>>();

let inflight = 0;
let lastActivity = Date.now();

function send(msg: ActWorkerReply): void {
  process.send?.(msg);
}

class ActError extends Error {}

function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

function onHosts(host: string): boolean {
  const bare = host.replace(/^www\./, '');
  return hosts.some((h) => h.replace(/^www\./, '') === bare);
}

async function openOwnPage(ctx: BrowserContext): Promise<Page> {
  openingOwnPages++;
  try {
    const p = await ctx.newPage();
    ownPages.add(p);
    return p;
  } finally {
    openingOwnPages--;
  }
}

/** Hold a request until the daemon says whether the person allowed it. */
function holdForPerson(method: string, url: string, body: string | null, contentType?: string) {
  const holdId = `h${++holdSeq}`;
  let settle!: (allow: boolean) => void;
  const decided = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => settle(false), holdTimeoutMs + HOLD_BACKSTOP_MS);
    settle = (allow) => {
      clearTimeout(timer);
      pendingHolds.delete(holdId);
      resolve(allow);
    };
  });
  pendingHolds.set(holdId, settle);
  const tracked = decided.then(() => {});
  openHolds.add(tracked);
  void tracked.finally(() => openHolds.delete(tracked));
  send({
    type: 'hold',
    holdId,
    method,
    url,
    body,
    ...(contentType ? { contentType } : {}),
    ...(currentAction ? { action: currentAction } : {}),
  });
  return decided;
}

async function onRoute(route: Route): Promise<void> {
  const request = route.request();
  let frameless = false;
  let navigation = false;
  let mainFrame = false;
  try {
    const frame = request.frame();
    navigation = request.isNavigationRequest();
    mainFrame = frame === frame.page().mainFrame();
  } catch {
    frameless = true;
  }
  const method = request.method().toUpperCase();
  const body = READ_METHODS.has(method) ? null : request.postData();
  const { verdict } = classifyActingRequest(
    { method, url: request.url(), navigation, mainFrame, frameless, body },
    { hosts, actionInFlight: actionDepth > 0 && !actionNavigated, rules },
  );
  if (verdict === 'continue') return route.continue().catch(() => {});
  if (verdict === 'abort') {
    blocked++;
    return route.abort('blockedbyclient').catch(() => {});
  }
  const allowed = await holdForPerson(
    method,
    request.url(),
    body,
    request.headers()['content-type'],
  );
  held.push({ method, url: request.url(), allowed });
  return (allowed ? route.continue() : route.abort('blockedbyclient')).catch(() => {});
}

async function open(req: Extract<ActWorkerRequest, { type: 'open' }>): Promise<void> {
  seedProfile(req.profileDir);
  hosts = req.hosts.map((h) => h.toLowerCase());
  rules = req.rules;
  holdTimeoutMs = req.holdTimeoutMs;
  const { chromium } = await import('playwright-core');
  const ctx = await chromium.launchPersistentContext(req.profileDir, {
    headless: true,
    executablePath: req.executablePath,
    chromiumSandbox: true,
    proxy: { server: req.proxyServer },
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    acceptDownloads: false,
    permissions: [],
    serviceWorkers: 'block',
    ignoreHTTPSErrors: false,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    args: req.marked
      ? LAUNCH_ARGS
      : [...LAUNCH_ARGS, '--disable-blink-features=AutomationControlled'],
    ...(req.marked ? {} : { ignoreDefaultArgs: ['--enable-automation'] }),
  });
  context = ctx;
  browserVersion = ctx.browser()?.version() ?? '';
  if (req.storageState) {
    await ctx.setStorageState(req.storageState as Parameters<BrowserContext['setStorageState']>[0]);
  }
  ctx.on('request', () => {
    inflight++;
    lastActivity = Date.now();
  });
  const done = () => {
    inflight = Math.max(0, inflight - 1);
    lastActivity = Date.now();
  };
  ctx.on('requestfinished', done);
  ctx.on('requestfailed', done);
  ctx.on('page', (p) => {
    p.on('dialog', (d) => void d.dismiss().catch(() => {}));
    // A link that opens a new tab: name it in the result instead, so the
    // gezel opens it in the one page it drives.
    if (openingOwnPages === 0 && !ownPages.has(p)) {
      // A new tab starts blank and commits its address a moment later.
      void p
        .waitForURL((u) => u.href !== 'about:blank', { waitUntil: 'commit', timeout: 5_000 })
        .catch(() => {})
        .then(() => {
          const url = p.url();
          if (url && url !== 'about:blank') popups.push(url);
          return p.close();
        })
        .catch(() => {});
    }
  });
  await ctx.route('**/*', (route) => onRoute(route));
  if (!rules.some((r) => r.webSockets)) {
    await ctx.routeWebSocket(/.*/, (ws) => ws.close().catch(() => {}));
  }
  const sandboxVerified = await verifySandbox(ctx, openOwnPage);
  if (sandboxVerified === false) throw new Error('the browser started without its sandbox');
  const first = ctx.pages()[0];
  if (first) ownPages.add(first);
  page = first ?? (await openOwnPage(ctx));
  page.on('dialog', (d) => void d.dismiss().catch(() => {}));
  const driven = page;
  driven.on('framenavigated', (frame) => {
    if (frame === driven.mainFrame() && actionDepth > 0) actionNavigated = true;
  });
  // A listener makes the file chooser Gezel's to answer, and it never does.
  page.on('filechooser', () => {});
  send({ type: 'opened', version: browserVersion, sandboxVerified: sandboxVerified !== null });
}

async function waitQuiet(capMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < capMs) {
    if (inflight <= 0 && Date.now() - lastActivity >= QUIET_MS) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function settle(p: Page): Promise<void> {
  await p.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
  await waitQuiet(QUIET_CAP_MS);
}

function cleanError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const first = raw.split('\n')[0] ?? raw;
  return first.replace(/^[a-zA-Z.]+:\s*/, '').slice(0, 300);
}

async function describePage(p: Page): Promise<Omit<ActResult, 'ok' | 'held' | 'blocked'>> {
  let snapshot = '';
  try {
    snapshot = await p.ariaSnapshot({ mode: 'ai', timeout: 10_000 });
  } catch (err) {
    snapshot = `(The page could not be read: ${cleanError(err)})`;
  }
  if (snapshot.length > MAX_SNAPSHOT_CHARS) {
    snapshot = `${snapshot.slice(0, MAX_SNAPSHOT_CHARS)}\n… (shortened; the page goes on)`;
  }
  const passwordField =
    (await p
      .locator('input[type="password"]:visible')
      .count()
      .catch(() => 0)) > 0;
  return {
    url: p.url(),
    title: await p.title().catch(() => ''),
    snapshot,
    passwordField,
  };
}

/** The element a snapshot reference names, if it is on one of the session's sites. */
async function element(p: Page, ref: string) {
  if (!/^[a-z0-9]{1,24}$/i.test(ref)) {
    throw new ActError(`"${ref}" is not an element reference. Use a ref from read_live_page.`);
  }
  const locator = p.locator(`aria-ref=${ref}`);
  const handle = await locator.elementHandle({ timeout: 5_000 }).catch(() => null);
  if (!handle) {
    throw new ActError(`There is no element ${ref} on the page now. Read the page again.`);
  }
  const frame = await handle.ownerFrame();
  await handle.dispose();
  const frameHost = frame ? hostOf(frame.url()) : null;
  if (!frameHost || !onHosts(frameHost)) {
    throw new ActError(
      'That element is inside content from another site. Gezel does not act there.',
    );
  }
  return locator;
}

/**
 * Run one command and answer with the page as it is after. `acts`: the
 * command can make the page change something (a click, typing, a choice), so
 * a changing request while it settles is the gezel's and is held. Opening an
 * address is a read.
 */
async function act(
  label: string,
  work: (p: Page) => Promise<void>,
  acts = true,
): Promise<ActResult> {
  const p = page;
  if (!p) throw new Error('the page is not open');
  held = [];
  blocked = 0;
  popups = [];
  actionNavigated = false;
  if (acts) actionDepth++;
  currentAction = label;
  const before = p.url();
  let ok = true;
  let message: string | undefined;
  try {
    await work(p);
    await settle(p);
  } catch (err) {
    ok = false;
    message = err instanceof ActError ? err.message : cleanError(err);
  } finally {
    // A held request keeps the command open until the person answers.
    while (openHolds.size > 0) await Promise.all([...openHolds]);
    await settle(p).catch(() => {});
    if (acts) actionDepth--;
    actionNavigated = false;
    currentAction = undefined;
  }
  // A navigation that was stopped (a held link the person declined, another
  // site) leaves Chrome's error page; go back to where the gezel was.
  if (p.url().startsWith('chrome-error://') && before && !before.startsWith('chrome-error://')) {
    await p.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
    if (p.url().startsWith('chrome-error://')) {
      await p
        .goto(before, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS })
        .catch(() => {});
    }
    message = `${message ? `${message} ` : ''}That was not opened; the page is back where it was.`;
  }
  const opened = popups.length
    ? ` The site tried to open ${popups.join(', ')} in a new tab; open it with open_live_page if you need it.`
    : '';
  return {
    ...(await describePage(p)),
    ok,
    ...(message || opened ? { message: `${message ?? ''}${opened}`.trim() } : {}),
    held,
    blocked,
  };
}

async function run(msg: ActWorkerRequest): Promise<ActResult | null> {
  switch (msg.type) {
    case 'goto':
      return act(
        `opened ${msg.url}`,
        async (p) => {
          const host = hostOf(msg.url);
          if (!host || !onHosts(host)) {
            throw new ActError(
              `${host ?? msg.url} is not one of this connection's sites. Only its own sites can be opened.`,
            );
          }
          await p.goto(msg.url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
        },
        false,
      );
    case 'read': {
      const p = page;
      if (!p) throw new Error('the page is not open');
      return { ...(await describePage(p)), ok: true, held: [], blocked: 0 };
    }
    case 'click':
      return act(`clicked ${msg.ref}`, async (p) => {
        await (await element(p, msg.ref)).click({ timeout: ELEMENT_TIMEOUT_MS });
      });
    case 'type':
      return act(`typed into ${msg.ref}${msg.submit ? ' and pressed Enter' : ''}`, async (p) => {
        const target = await element(p, msg.ref);
        await target.fill(msg.text, { timeout: ELEMENT_TIMEOUT_MS });
        if (msg.submit) await target.press('Enter', { timeout: ELEMENT_TIMEOUT_MS });
      });
    case 'choose':
      return act(`chose "${msg.option}" in ${msg.ref}`, async (p) => {
        const target = await element(p, msg.ref);
        await target
          .selectOption({ label: msg.option }, { timeout: ELEMENT_TIMEOUT_MS })
          .catch(() => target.selectOption(msg.option, { timeout: ELEMENT_TIMEOUT_MS }));
      });
    default:
      return null;
  }
}

let closing = false;
async function shutdown(code = 0): Promise<void> {
  if (closing) return;
  closing = true;
  for (const settleHold of pendingHolds.values()) settleHold(false);
  const ctx = context;
  context = null;
  await ctx?.close().catch(() => {});
  process.exit(code);
}

process.on('message', (raw: unknown) => {
  const msg = raw as ActWorkerRequest;
  void (async () => {
    switch (msg.type) {
      case 'open':
        try {
          await open(msg);
        } catch (err) {
          send({ type: 'open-failed', message: cleanError(err).slice(0, 600) });
        }
        return;
      case 'hold-answer':
        pendingHolds.get(msg.holdId)?.(msg.allow);
        return;
      case 'storage-state': {
        const state = await context?.storageState({ indexedDB: true }).catch(() => undefined);
        send({ type: 'storage-state', id: msg.id, ...(state ? { state } : {}) });
        return;
      }
      case 'close':
        await shutdown(0);
        return;
      default: {
        let result: ActResult | null;
        try {
          result = await run(msg);
        } catch (err) {
          result = {
            ok: false,
            message: cleanError(err),
            url: page?.url() ?? '',
            title: '',
            snapshot: '',
            held: [],
            blocked: 0,
            passwordField: false,
          };
        }
        if (result) send({ type: 'result', id: msg.id, result });
      }
    }
  })();
});
process.on('disconnect', () => void shutdown(0));

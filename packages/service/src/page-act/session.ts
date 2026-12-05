/**
 * The daemon side of one acting session: a filter proxy that reaches only the
 * session's hosts, a fresh browser profile, and the acting worker driving one
 * page (ADR 0037). Commands run one at a time; a request the worker holds is
 * handed to `onHold`, whose answer goes back to the worker.
 */

import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeyedLock, createAwakeTimeout, createLogger } from '@bendyline/gezel';
import { findServiceBundleResource } from '@bendyline/gezel-inference/internal/utils/service-worker-entry';
import {
  FilterProxy,
  type FilterProxyOptions,
  SIGN_IN_NETWORK_BUDGET,
} from '../page-capture/filter-proxy.js';
import type { StorageStateLike } from '../page-capture/types.js';
import { spawnBrowserWorker } from '../page-capture/worker-process.js';
import type { SiteRules } from './rules.js';
import type { ActHold, ActResult, ActWorkerReply, ActWorkerRequest } from './types.js';

const log = createLogger('page-act');

const OPEN_BUDGET_MS = 45_000;
const READ_BUDGET_MS = 30_000;
const POLICY_CHECK_MS = 30_000;
const BUDGET_PERIOD_MS = 10 * 60_000;

export interface ActingSessionOptions {
  executable: string;
  home: string;
  /** Re-checked every 30 seconds; false (App network off) stops the session. */
  isAllowed: () => Promise<boolean>;
  /** The only hosts the session reaches. */
  hosts: readonly string[];
  /** Hosts the person typed that may answer with private addresses (an intranet site). */
  privateHosts: readonly string[];
  rules: readonly SiteRules[];
  storageState?: StorageStateLike;
  /** Launch with Chrome's automation marker. */
  marked: boolean;
  /** How long a held request waits for the person. */
  holdTimeoutMs: number;
  /** A request is held: resolve true to let it go. */
  onHold: (hold: ActHold) => Promise<boolean>;
  proxyTestOptions?: Pick<FilterProxyOptions, 'resolve' | 'allowLoopbackPorts'>;
}

type Command =
  | { type: 'goto'; url: string }
  | { type: 'read' }
  | { type: 'click'; ref: string }
  | { type: 'type'; ref: string; text: string; submit: boolean }
  | { type: 'choose'; ref: string; option: string };

interface Pending {
  resolve: (reply: ActWorkerReply) => void;
  reject: (err: Error) => void;
}

export class ActingBrowserSession {
  onClosed: (() => void) | null = null;
  private child: ChildProcess | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private openWaiter: Pending | null = null;
  private closed = false;
  private stopReason: string | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private readonly commands = new KeyedLock();

  private constructor(
    private readonly opts: ActingSessionOptions,
    private readonly proxy: FilterProxy,
    private readonly profileDir: string,
  ) {}

  static async start(opts: ActingSessionOptions): Promise<ActingBrowserSession> {
    const extraPorts = opts.privateHosts
      .map((h) => Number(/:(\d+)$/.exec(h)?.[1]))
      .filter((p) => Number.isInteger(p) && p > 0);
    const proxy = await FilterProxy.start({
      allowedHosts: opts.hosts,
      privateHosts: opts.privateHosts.map((h) => h.replace(/:\d+$/, '')),
      // The worker decides which changing requests leave; the proxy cannot
      // see methods inside TLS anyway.
      allowScriptPost: true,
      extraPorts,
      ...(opts.proxyTestOptions ?? {}),
    });
    // One page for the session's life, its budget renewed every ten minutes.
    proxy.beginPage(opts.hosts[0] ?? '', SIGN_IN_NETWORK_BUDGET);
    // The capture prefix, so the boot sweep removes one a crash left behind.
    const profileDir = await mkdtemp(join(tmpdir(), 'gezel-capture-act-'));
    const session = new ActingBrowserSession(opts, proxy, profileDir);
    try {
      await session.launch();
    } catch (err) {
      await session.teardown();
      throw err;
    }
    session.watch();
    return session;
  }

  get isOpen(): boolean {
    return !this.closed && this.stopReason === null && this.child !== null;
  }

  private async launch(): Promise<void> {
    const entry = findServiceBundleResource(import.meta.url, ['page-act/act-worker.js']);
    if (!entry) throw new Error('the acting worker is not built');
    const child = spawnBrowserWorker(entry, this.opts.home);
    this.child = child;
    child.stderr?.on('data', (d: Buffer) =>
      log.debug(`worker: ${d.toString('utf8').slice(0, 400)}`),
    );
    child.stdout?.on('data', () => {});
    child.on('message', (raw) => this.onMessage(raw as ActWorkerReply));
    child.on('exit', (code, sig) =>
      this.failWorker(new Error(this.stopReason ?? `the browser stopped (${code ?? sig})`)),
    );
    child.on('error', (err) => {
      log.warn(`acting worker failed: ${err.message}`);
      if (this.child === child) this.failWorker(err);
    });
    const deadline = createAwakeTimeout(OPEN_BUDGET_MS);
    try {
      const reply = await new Promise<ActWorkerReply>((resolve, reject) => {
        this.openWaiter = { resolve, reject };
        deadline.signal.addEventListener(
          'abort',
          () => reject(new Error('the browser took too long to start')),
          { once: true },
        );
        this.post({
          type: 'open',
          executablePath: this.opts.executable,
          proxyServer: `http://127.0.0.1:${this.proxy.port}`,
          profileDir: this.profileDir,
          ...(this.opts.storageState ? { storageState: this.opts.storageState } : {}),
          hosts: [...this.opts.hosts],
          rules: [...this.opts.rules],
          marked: this.opts.marked,
          holdTimeoutMs: this.opts.holdTimeoutMs,
        });
      });
      if (reply.type === 'open-failed') throw new Error(reply.message);
      if (reply.type === 'opened') {
        log.info(
          `acting browser ${reply.version} started (sandbox confirmed: ${reply.sandboxVerified})`,
        );
      }
    } finally {
      this.openWaiter = null;
      deadline.dispose();
    }
  }

  private watch(): void {
    const policy = setInterval(() => {
      void this.opts
        .isAllowed()
        .then((allowed) => {
          if (!allowed) this.kill('App network was turned off');
        })
        .catch(() => {});
    }, POLICY_CHECK_MS);
    const period = setInterval(() => {
      this.proxy.renewBudget();
      const now = new Date();
      void utimes(this.profileDir, now, now).catch(() => {});
    }, BUDGET_PERIOD_MS);
    policy.unref();
    period.unref();
    this.timers.push(policy, period);
  }

  private post(msg: ActWorkerRequest): void {
    if (!this.child?.connected) throw new Error('the acting browser is not running');
    this.child.send(msg);
  }

  private onMessage(msg: ActWorkerReply): void {
    if (msg.type === 'opened' || msg.type === 'open-failed') {
      this.openWaiter?.resolve(msg);
      return;
    }
    if (msg.type === 'hold') {
      const { type: _type, ...hold } = msg;
      void this.opts
        .onHold(hold)
        .catch((err) => {
          log.warn(`a held request could not be asked about: ${String(err)}`);
          return false;
        })
        .then((allow) => {
          try {
            this.post({ type: 'hold-answer', holdId: hold.holdId, allow });
          } catch {
            /* the worker is gone; its request went nowhere */
          }
        });
      return;
    }
    const p = this.pending.get(msg.id);
    if (p) {
      this.pending.delete(msg.id);
      p.resolve(msg);
    }
  }

  private failWorker(err: Error): void {
    this.child = null;
    this.openWaiter?.reject(err);
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private request(
    msg: ActWorkerRequest & { id: number },
    budgetMs: number,
  ): Promise<ActWorkerReply> {
    const deadline = createAwakeTimeout(budgetMs);
    return new Promise<ActWorkerReply>((resolve, reject) => {
      const done = () => deadline.dispose();
      this.pending.set(msg.id, {
        resolve: (r) => {
          done();
          resolve(r);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      });
      deadline.signal.addEventListener(
        'abort',
        () => {
          this.pending.delete(msg.id);
          // A command that outlives its budget takes the browser with it.
          this.kill('the page stopped answering');
          reject(new Error('the page took too long'));
        },
        { once: true },
      );
      try {
        this.post(msg);
      } catch (err) {
        this.pending.delete(msg.id);
        done();
        reject(err as Error);
      }
    });
  }

  /** Run one command; commands never overlap. */
  run(command: Command): Promise<ActResult> {
    return this.commands.run('page', async () => {
      if (!this.isOpen) throw new Error(this.stopReason ?? 'The page is closed.');
      const budget =
        command.type === 'read' ? READ_BUDGET_MS : this.opts.holdTimeoutMs + 2 * 60_000;
      const reply = await this.request({ ...command, id: this.nextId++ }, budget);
      if (reply.type !== 'result') throw new Error('The browser gave no answer.');
      return reply.result;
    });
  }

  async storageState(): Promise<StorageStateLike | undefined> {
    if (!this.child) return undefined;
    const reply = await this.request({ type: 'storage-state', id: this.nextId++ }, 15_000).catch(
      () => null,
    );
    return reply?.type === 'storage-state'
      ? (reply.state as StorageStateLike | undefined)
      : undefined;
  }

  /** Stop now: kill the worker; anything held goes nowhere. */
  kill(reason: string): void {
    this.stopReason ??= reason;
    this.child?.kill();
    void this.close();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    if (child?.connected) {
      try {
        child.send({ type: 'close' } satisfies ActWorkerRequest);
      } catch {
        /* already gone */
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          child.kill();
          resolve();
        }, 5_000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    } else {
      child?.kill();
    }
    await this.teardown();
    this.onClosed?.();
  }

  private async teardown(): Promise<void> {
    for (const t of this.timers.splice(0)) clearInterval(t);
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }
    await this.proxy.close().catch(() => {});
    await rm(this.profileDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

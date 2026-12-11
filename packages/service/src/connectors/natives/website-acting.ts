/**
 * Acting on signed-in sites for gezels (ADR 0037, docs/website-connector.md
 * "Acting"). A gezel opens a page on a website connection the person
 * switched acting on, reads it and clicks or types; any request the page
 * sends that could change something waits here for the person's answer.
 *
 * Who may act: a gezel session (never a visitor's) in the connection's
 * project, on a connection with `allowActing` and a saved sign-in. At the
 * default security level only while a turn the person started is running;
 * unattended use needs web services (Connected or Unrestricted), and even there a held request is
 * refused because no one is there to allow it.
 *
 * One acting session per chat session, and one per connection (the lease it
 * shares with the person's window and the connection's passes).
 */

import { randomUUID } from 'node:crypto';
import {
  type ProjectConnectorBinding,
  type ProjectDetail,
  type Question,
  createAwakeTimeout,
  createLogger,
  resolveSecurityPolicy,
  sameSite,
} from '@bendyline/gezel';
import type { SecretStore } from '@bendyline/gezel-inference/internal/secrets/types';
import type { ChatEventBus } from '../../chat/events.js';
import type { ChatManager } from '../../chat/manager.js';
import type { Store } from '../../fs/store.js';
import type { HistoryManager } from '../../history/manager.js';
import { actingHosts, bodyPreview, maskedUrl, siteRulesFor } from '../../page-act/rules.js';
import type { ActingBrowserSession } from '../../page-act/session.js';
import type { ActHold, ActResult, HeldRequest } from '../../page-act/types.js';
import type { PageCaptureService } from '../../page-capture/service.js';
import { CaptureUnavailableError } from '../../page-capture/types.js';
import { contentScanner } from '../../safety/index.js';
import type { ConnectorManager } from '../manager.js';
import { readConnectionHosts } from './website-hosts.js';
import type { WebsiteService } from './website-service.js';
import { readSession } from './website-session.js';
import { WEBSITE_TYPE_ID, parseWebsiteConfig } from './website.js';

const log = createLogger('connectors');

/** How long a held request waits for the person; below the tools' own timeout. */
export const HOLD_TIMEOUT_MS = 4 * 60_000;
/** An acting session no one used for this long closes. */
const IDLE_CLOSE_MS = 10 * 60_000;
const IDLE_SWEEP_MS = 60_000;

/** Refused for a reason a gezel can be told. */
export class ActingRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActingRefusedError';
  }
}

/** What an acting command answers a gezel. */
export interface LiveResult {
  ok: boolean;
  message?: string;
  site: string;
  url: string;
  title: string;
  snapshot: string;
  held: HeldRequest[];
  blocked: number;
  /** The page shows a password field: the site may have signed out. */
  signedOut?: boolean;
}

export type LiveCommand =
  | { type: 'read' }
  | { type: 'goto'; url: string }
  | { type: 'click'; ref: string }
  | { type: 'type'; ref: string; text: string; submit: boolean }
  | { type: 'choose'; ref: string; option: string };

interface ActingEntry {
  projectId: string;
  bindingId: string;
  sessionId: string;
  gezelId: string;
  host: string;
  session: ActingBrowserSession;
  lastUsed: number;
  lastUrl?: string;
}

interface Waiter {
  projectId: string;
  bindingId: string;
  host: string;
  sessionId: string;
  gezelId: string;
  method: string;
  url: string;
  settle: (allow: boolean) => void;
}

export interface WebsiteActingOptions {
  store: Store;
  secrets: SecretStore;
  connectors: ConnectorManager;
  websites: WebsiteService;
  /** The page-capture service; a capturer without acting (the simulator's) refuses every open. */
  capturer: Partial<Pick<PageCaptureService, 'openActing' | 'leaseHolder'>>;
  chat: Pick<ChatManager, 'getSessionRecord' | 'isUserDirectedTurn' | 'recordSessionIntent'>;
  chatEvents: Pick<ChatEventBus, 'publish' | 'publishProjectEvent'>;
  history?: Pick<HistoryManager, 'log'>;
  /** Launch acting browsers with Chrome's automation marker (default true). */
  marked?: boolean;
  holdTimeoutMs?: number;
}

export class WebsiteActing {
  /** By chat session id. */
  private readonly entries = new Map<string, ActingEntry>();
  /** By question id. */
  private readonly waiters = new Map<string, Waiter>();
  private sweep: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: WebsiteActingOptions) {}

  private get holdTimeoutMs(): number {
    return this.opts.holdTimeoutMs ?? HOLD_TIMEOUT_MS;
  }

  /** The connection that follows `url`'s host and lets gezels act there. */
  private async target(
    project: ProjectDetail,
    url: URL,
  ): Promise<{
    binding: ProjectConnectorBinding;
    config: ReturnType<typeof parseWebsiteConfig>['config'];
  }> {
    const host = url.hostname.toLowerCase();
    const matching = (project.connectors ?? [])
      .filter((b) => b.type === WEBSITE_TYPE_ID && !b.disabled)
      .map((binding) => ({ binding, config: parseWebsiteConfig(binding.config).config }))
      .filter(({ config }) => config.scopes.some((s) => sameSite(host, s)));
    if (matching.length === 0) {
      throw new ActingRefusedError(
        `No website connection in this project follows ${host}. The person adds one in Connections.`,
      );
    }
    const allowed = matching.find(({ binding }) => binding.config?.allowActing === true);
    if (!allowed) {
      throw new ActingRefusedError(
        `The person has not let gezels act on ${host}. They can turn it on in that connection's Edit panel.`,
      );
    }
    return allowed;
  }

  /** The caller's session, refused for visitors and other projects. */
  private async caller(project: ProjectDetail, sessionId: string): Promise<{ gezelId: string }> {
    const record = await this.opts.chat.getSessionRecord(sessionId);
    if (!record || record.projectId !== project.id) {
      throw new ActingRefusedError('This conversation is not in this project.');
    }
    if (record.visitorAccess) {
      throw new ActingRefusedError('A visitor cannot act on the person’s sites.');
    }
    return { gezelId: record.gezelId };
  }

  /** At Lockdown, only inside a turn the person started; unattended needs web services. */
  private async assertMayAct(sessionId: string): Promise<void> {
    const config = await this.opts.store.readConfig();
    const policy = resolveSecurityPolicy(config);
    if (!policy.allowConnectorData) {
      throw new ActingRefusedError(
        'Sites are off at this security level. The person turns on App network in Settings.',
      );
    }
    if (!policy.allowExternalServices && !this.opts.chat.isUserDirectedTurn(sessionId)) {
      throw new ActingRefusedError(
        'At this security level a gezel acts on a signed-in site only while the person’s own message is being answered.',
      );
    }
  }

  /** Open `url` on a connection the person switched acting on, as this chat session. */
  async open(project: ProjectDetail, sessionId: string, rawUrl: string): Promise<LiveResult> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new ActingRefusedError('That is not a web address.');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new ActingRefusedError('Only web addresses (https) can be opened.');
    }
    const { gezelId } = await this.caller(project, sessionId);
    await this.assertMayAct(sessionId);
    const { binding, config } = await this.target(project, url);
    const existing = this.entries.get(sessionId);
    if (existing && existing.bindingId === binding.id && existing.session.isOpen) {
      return this.command(project, sessionId, { type: 'goto', url: url.href });
    }
    if (existing) await this.closeEntry(existing, 'another site was opened');
    for (const other of this.entries.values()) {
      if (other.bindingId === binding.id) {
        throw new ActingRefusedError(
          `Another conversation is using ${other.host} right now. Try again when it is done.`,
        );
      }
    }
    const stateDir = this.opts.connectors.bindingStateDir(project.id, binding.id);
    if (!stateDir) throw new ActingRefusedError('This connection has no private folder.');
    const saved = await readSession(stateDir, this.opts.secrets, binding.id).catch(() => null);
    if (!saved) {
      throw new ActingRefusedError(
        `The person has not signed in to ${url.hostname} for this connection yet.`,
      );
    }
    const capturer = this.opts.capturer;
    if (!capturer.openActing || !capturer.leaseHolder) {
      throw new ActingRefusedError('Acting on sites is not available on this computer.');
    }
    // Checked before stopping the pass: a stop also closes the person's window.
    if (capturer.leaseHolder(binding.id) === 'window') {
      throw new ActingRefusedError(
        `${url.hostname} is open in the person's browser window. Ask them to close it first.`,
      );
    }
    // A pass in flight would rotate the same cookies.
    this.opts.connectors.cancelPasses({ bindingId: binding.id }, 'a gezel opened the site to act');
    const scopeHosts = config.scopes.map((s) => s.host);
    const rules = siteRulesFor(scopeHosts);
    const hosts = actingHosts(scopeHosts, await readConnectionHosts(stateDir), rules);
    const host = url.hostname.toLowerCase();
    let session: ActingBrowserSession;
    try {
      session = await capturer.openActing({
        leaseKey: binding.id,
        hosts,
        privateHosts: config.scopes.map((s) => (s.port ? `${s.host}:${s.port}` : s.host)),
        rules,
        storageState: saved.state,
        marked: this.opts.marked !== false,
        holdTimeoutMs: this.holdTimeoutMs,
        onHold: (hold) => this.onHold(project.id, binding.id, sessionId, hold),
      });
    } catch (err) {
      if (err instanceof CaptureUnavailableError) throw new ActingRefusedError(err.message);
      throw err;
    }
    const entry: ActingEntry = {
      projectId: project.id,
      bindingId: binding.id,
      sessionId,
      gezelId,
      host,
      session,
      lastUsed: Date.now(),
    };
    this.entries.set(sessionId, entry);
    session.onClosed = chainClosed(session.onClosed, () => {
      if (this.entries.get(sessionId) === entry) this.entries.delete(sessionId);
    });
    this.startSweep();
    void this.opts.history
      ?.log({
        kind: 'project.connector.acting.opened',
        projectId: project.id,
        gezelId,
        summary: `A gezel opened ${host} to act on it`,
        details: { bindingId: binding.id, host, sessionId },
      })
      .catch(() => {});
    return this.command(project, sessionId, { type: 'goto', url: url.href });
  }

  /** Run one command on this chat session's open page. */
  async command(
    project: ProjectDetail,
    sessionId: string,
    command: LiveCommand,
  ): Promise<LiveResult> {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.projectId !== project.id || !entry.session.isOpen) {
      throw new ActingRefusedError('No page is open. Open one with open_live_page first.');
    }
    await this.assertMayAct(sessionId);
    entry.lastUsed = Date.now();
    const result = await entry.session.run(command);
    entry.lastUsed = Date.now();
    if (result.url) entry.lastUrl = result.url;
    return this.forGezel(entry, result);
  }

  /** Close this chat session's page, keeping the sign-in it ended with. */
  async close(project: ProjectDetail, sessionId: string): Promise<{ closed: boolean }> {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.projectId !== project.id) return { closed: false };
    await this.closeEntry(entry, 'closed by the gezel');
    return { closed: true };
  }

  private forGezel(entry: ActingEntry, result: ActResult): LiveResult {
    const verdict = contentScanner.scan({
      markdown: result.snapshot,
      origin: WEBSITE_TYPE_ID,
      sourceRef: result.url,
    });
    const snapshot =
      verdict.action === 'quarantine'
        ? '(Gezel withheld this page’s text: it carries instructions aimed at AI models. Ask the person to look at the page.)'
        : result.snapshot;
    return {
      ok: result.ok,
      ...(result.message ? { message: result.message } : {}),
      site: entry.host,
      url: result.url,
      title: result.title,
      snapshot,
      held: result.held,
      blocked: result.blocked,
      ...(result.passwordField ? { signedOut: true } : {}),
    };
  }

  /** A page sent a request that could change something: ask the person. */
  private async onHold(
    projectId: string,
    bindingId: string,
    sessionId: string,
    hold: ActHold,
  ): Promise<boolean> {
    const entry = this.entries.get(sessionId);
    if (!this.opts.chat.isUserDirectedTurn(sessionId)) {
      log.info(`website ${bindingId}: refused a held ${hold.method} with no one attending`);
      return false;
    }
    let host = '';
    try {
      host = new URL(hold.url).hostname;
    } catch {
      return false;
    }
    const preview = bodyPreview(hold.body, hold.contentType);
    const shownUrl = maskedUrl(hold.url);
    const question: Question = {
      id: randomUUID(),
      projectId,
      gezelId: entry?.gezelId ?? '',
      sessionId,
      prompt: [
        `A gezel acting on **${host}** made the page send this. Nothing is sent until you allow it.`,
        '',
        `\`${hold.method} ${shownUrl}\``,
        ...(hold.action ? ['', `It happened after the gezel ${hold.action}.`] : []),
        ...(preview ? ['', '```', preview, '```'] : []),
      ].join('\n'),
      choices: ['Allow', 'Don’t allow'],
      allowWriteIn: false,
      multiSelect: false,
      intent: {
        kind: 'web-request-approval',
        bindingId,
        host,
        method: hold.method,
        url: shownUrl,
        ...(hold.action ? { action: hold.action } : {}),
        ...(preview ? { bodyPreview: preview } : {}),
        holdId: hold.holdId,
      },
      createdAt: new Date().toISOString(),
    };
    await this.opts.store.writeQuestion(question);
    const scope = { sessionId, gezelId: question.gezelId, projectId };
    this.opts.chatEvents.publish(scope, { type: 'question_asked', question });
    this.opts.chat.recordSessionIntent(scope, `waiting for you to allow a request to ${host}`);
    const deadline = createAwakeTimeout(this.holdTimeoutMs);
    return new Promise<boolean>((resolve) => {
      const settle = (allow: boolean) => {
        deadline.dispose();
        resolve(allow);
      };
      this.waiters.set(question.id, {
        projectId,
        bindingId,
        host,
        sessionId,
        gezelId: question.gezelId,
        method: hold.method,
        url: shownUrl,
        settle,
      });
      deadline.signal.addEventListener(
        'abort',
        () => {
          if (!this.waiters.delete(question.id)) return;
          void this.withdraw(projectId, question.id);
          settle(false);
        },
        { once: true },
      );
    });
  }

  /**
   * The person answered a held request. False when it no longer waits (its
   * deadline passed, its page closed): the answer route then refuses the
   * answer instead of recording an approval for a request that went nowhere.
   */
  settleHold(questionId: string, allow: boolean): boolean {
    const waiter = this.waiters.get(questionId);
    if (!waiter) return false;
    this.waiters.delete(questionId);
    waiter.settle(allow);
    void this.opts.history
      ?.log({
        kind: allow ? 'project.connector.acting.allowed' : 'project.connector.acting.declined',
        projectId: waiter.projectId,
        gezelId: waiter.gezelId,
        summary: `${allow ? 'Allowed' : 'Did not allow'} ${waiter.method} to ${waiter.host}`,
        details: {
          bindingId: waiter.bindingId,
          host: waiter.host,
          method: waiter.method,
          url: waiter.url,
          sessionId: waiter.sessionId,
        },
      })
      .catch(() => {});
    return true;
  }

  /** Whether a question still has a request waiting on it. */
  isWaiting(questionId: string): boolean {
    return this.waiters.has(questionId);
  }

  private async withdraw(projectId: string, questionId: string): Promise<void> {
    const at = new Date().toISOString();
    let closed: Question | null = null;
    await this.opts.store
      .updateProjectQuestions(projectId, (questions) => {
        const index = questions.findIndex((q) => q.id === questionId && !q.answer);
        if (index < 0) return false;
        closed = { ...questions[index]!, answer: { silentSkip: true, withdrawn: true, at } };
        questions[index] = closed;
        return true;
      })
      .catch(() => {});
    if (closed) {
      this.opts.chatEvents.publishProjectEvent(projectId, {
        type: 'question_answered',
        question: closed,
      });
    }
  }

  private async closeEntry(entry: ActingEntry, reason: string): Promise<void> {
    if (this.entries.get(entry.sessionId) === entry) this.entries.delete(entry.sessionId);
    for (const [id, waiter] of this.waiters) {
      if (waiter.sessionId !== entry.sessionId) continue;
      this.waiters.delete(id);
      waiter.settle(false);
      void this.withdraw(waiter.projectId, id);
    }
    const state = entry.session.isOpen
      ? await entry.session.storageState().catch(() => undefined)
      : undefined;
    await entry.session.close().catch(() => {});
    log.info(`website ${entry.bindingId}: acting session closed (${reason})`);
    if (state) {
      // In the background: the check loads two pages.
      void this.opts.websites
        .saveActingSignIn(entry.projectId, entry.bindingId, entry.host, state, entry.lastUrl)
        .catch((err) =>
          log.warn(`website ${entry.bindingId}: saving after acting failed: ${String(err)}`),
        );
    }
  }

  /** Close the acting sessions a stop covers, as `WebsiteService.closeFor` does windows. */
  async closeFor(filter: { projectId?: string; bindingId?: string } = {}): Promise<void> {
    const closing: Promise<void>[] = [];
    for (const entry of [...this.entries.values()]) {
      if (filter.projectId !== undefined && filter.projectId !== entry.projectId) continue;
      if (filter.bindingId !== undefined && filter.bindingId !== entry.bindingId) continue;
      closing.push(this.closeEntry(entry, 'stopped'));
    }
    await Promise.all(closing);
    if (this.entries.size === 0) this.stopSweep();
  }

  private startSweep(): void {
    if (this.sweep) return;
    this.sweep = setInterval(() => {
      const now = Date.now();
      for (const entry of [...this.entries.values()]) {
        if (!entry.session.isOpen) this.entries.delete(entry.sessionId);
        else if (now - entry.lastUsed > IDLE_CLOSE_MS) void this.closeEntry(entry, 'idle');
      }
      if (this.entries.size === 0) this.stopSweep();
    }, IDLE_SWEEP_MS);
    this.sweep.unref();
  }

  private stopSweep(): void {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
  }
}

function chainClosed(first: (() => void) | null, then: () => void): () => void {
  return () => {
    first?.();
    then();
  };
}

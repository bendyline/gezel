/**
 * Tells the session that launched a task when the task's gate paused on a
 * script from the book that could not run. Nobody else can act on it: the
 * step worker may not change a started task's checks, retrying runs the
 * task's own broken copy again, and the needs-help card only reaches the
 * person. The author can fix the book and start a fresh run, so the notice
 * starts a turn in their session, the way a failed handoff is delivered to
 * its sender (`ChatManager.deliverRuntimeNotice`).
 *
 * A task the person launched gets no turn: the card already tells them. The
 * notice goes at most once per task, step and diagnostic, so a retried pause
 * does not repeat it.
 */
import {
  type BookGateScriptFault,
  type ChatSession,
  type Task,
  bookGateScriptFaultNotice,
  createLogger,
  projectAllowsUnattendedWork,
} from '@bendyline/gezel';
import type { Store } from '../fs/store.js';
import { findTaskLaunchSessionId } from './owner-thread.js';

const log = createLogger('tasks');

/** Faults remembered per daemon; one entry per broken task step, so this never fills in practice. */
const MAX_REMEMBERED_FAULTS = 500;

export type GateFaultNoticeSkip =
  | 'person-launched'
  | 'already-told'
  | 'no-launching-session'
  | 'session-gone'
  | 'other-project'
  | 'not-the-launcher'
  | 'project-at-rest'
  | 'engagement-held';

export type GateFaultNoticeOutcome =
  | { delivered: true; sessionId: string }
  | { delivered: false; reason: GateFaultNoticeSkip };

export interface GateFaultNoticeDeps {
  store: Pick<Store, 'findSessionById' | 'getProject' | 'readTask'>;
  /**
   * Start a runtime-authored turn in a session; false when engagement holds
   * unattended work. Wired to `ChatManager.deliverRuntimeNotice`.
   */
  deliver: (sessionId: string, text: string) => Promise<boolean>;
}

/**
 * The same fault, whichever run reported it: a script's stderr carries run
 * ids, temp folder names and timings that differ on every retry.
 */
function faultKey(fault: BookGateScriptFault): string {
  const diagnostic = fault.diagnostic.replace(/[0-9a-f]{8,}|\d+/gi, '#');
  return [fault.taskRef, fault.stepId, fault.scriptName, diagnostic].join('\u0000');
}

function alreadyInThread(session: ChatSession, text: string): boolean {
  return session.messages.some(
    (m) => m.role === 'user' && m.origin === 'system' && m.content === text,
  );
}

export class GateFaultNotifier {
  private readonly told = new Set<string>();

  constructor(private readonly deps: GateFaultNoticeDeps) {}

  async notify(task: Task, fault: BookGateScriptFault): Promise<GateFaultNoticeOutcome> {
    const launcher = task.createdBy?.kind === 'gezel' ? task.createdBy.gezelId : undefined;
    if (!launcher) return { delivered: false, reason: 'person-launched' };
    const key = faultKey(fault);
    if (this.told.has(key)) return { delivered: false, reason: 'already-told' };
    // Claimed before any await, so two pauses landing together send one notice.
    this.remember(key);
    let outcome: GateFaultNoticeOutcome;
    try {
      outcome = await this.deliver(task, fault, launcher);
    } catch (err) {
      this.told.delete(key);
      throw err;
    }
    if (!outcome.delivered && outcome.reason !== 'already-told') this.told.delete(key);
    if (outcome.delivered) {
      log.info(
        `[tasks] ${task.ref} gate script "${fault.scriptName}" could not run — told the session that launched it (${outcome.sessionId.slice(0, 8)})`,
      );
    } else {
      log.info(
        `[tasks] ${task.ref} gate script "${fault.scriptName}" could not run — no notice (${outcome.reason})`,
      );
    }
    return outcome;
  }

  private async deliver(
    task: Task,
    fault: BookGateScriptFault,
    launcher: string,
  ): Promise<GateFaultNoticeOutcome> {
    const sessionId =
      (await findTaskLaunchSessionId(this.deps.store, task).catch(() => undefined)) ??
      task.requestRef?.sessionId;
    if (!sessionId) return { delivered: false, reason: 'no-launching-session' };
    const session = await this.deps.store.findSessionById(sessionId).catch(() => null);
    if (!session || session.archived || session.visitorAccess) {
      return { delivered: false, reason: 'session-gone' };
    }
    if (session.projectId !== task.projectId) return { delivered: false, reason: 'other-project' };
    if (session.gezelId !== launcher) return { delivered: false, reason: 'not-the-launcher' };
    const project = await this.deps.store.getProject(task.projectId).catch(() => null);
    if (!project || !projectAllowsUnattendedWork(project)) {
      return { delivered: false, reason: 'project-at-rest' };
    }
    const text = bookGateScriptFaultNotice(fault);
    if (alreadyInThread(session, text)) return { delivered: false, reason: 'already-told' };
    if (!(await this.deps.deliver(session.id, text))) {
      return { delivered: false, reason: 'engagement-held' };
    }
    return { delivered: true, sessionId: session.id };
  }

  private remember(key: string): void {
    this.told.add(key);
    if (this.told.size <= MAX_REMEMBERED_FAULTS) return;
    const oldest = this.told.values().next().value;
    if (oldest !== undefined) this.told.delete(oldest);
  }
}

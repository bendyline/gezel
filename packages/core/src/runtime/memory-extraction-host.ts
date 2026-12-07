import { isEngagementAllowed } from '../engagement.js';
import { createLogger } from '../log.js';
import {
  buildExtractionPrompt,
  mayWritePersonMemory,
  parseExtractionReply,
  pastedOnlyWords,
  personSpokeIn,
  unreadMessages,
} from '../memory-extraction.js';
import type { ChatSession } from '../schemas/session.js';
import { USER_MEMORY_ID } from './memory-markdown.js';
import type { PortableStore } from './store.js';

const log = createLogger('memory');

/**
 * Unread messages that make a conversation due on the phone: two exchanges.
 * The desktop's local engines wait for ten; a phone conversation is shorter,
 * and reading it costs one background call to the Scribe that waits for a
 * quiet engine.
 */
export const PORTABLE_EXTRACT_EVERY_N_MESSAGES = 4;
/** Conversations read when the app returns, newest first. */
const RESUME_CATCH_UP_LIMIT = 3;
/** The catch-up on resume leaves conversations quiet longer than this alone. */
const RESUME_CATCH_UP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Status lines from a conversation quiet longer than this are dropped as stale. */
const STATUS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface PortableMemoryExtractionDeps {
  store: PortableStore;
  /**
   * One background completion by the Scribe that waits for a quiet engine and
   * is stopped when the app suspends. Throws when no model can run.
   */
  complete(prompt: string): Promise<string>;
  /** Whether a turn is waiting or running in this conversation. */
  turnActive(sessionId: string): boolean;
  /** False makes every call a no-op: the host has not turned extraction on. */
  enabled?: boolean;
  /** The clock, for tests. */
  now?: () => number;
}

type SessionRef = Pick<ChatSession, 'id' | 'gezelId'>;

/**
 * Reading conversations into memory on the phone, with the desktop's prompt
 * and parser (core `memory-extraction.ts`). After a turn a conversation is
 * read once enough has gathered; when the app returns, the few most recent
 * conversations that ended short of that are read too. The cursor moves only
 * when the messages were read, so a call the app's suspension stopped is
 * tried again later.
 */
export class PortableMemoryExtraction {
  private readonly running = new Set<string>();
  private readonly rerun = new Set<string>();
  /**
   * Cursors moved while a turn held its own copy of the session. The turn's
   * save would write the old cursor back; {@link applyCursor} carries the
   * newer one into it.
   */
  private readonly cursors = new Map<string, { upTo: number; at: string }>();

  constructor(private readonly deps: PortableMemoryExtractionDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Carry a cursor that moved during a turn into the copy the turn is about to save. */
  applyCursor(session: ChatSession): void {
    const moved = this.cursors.get(session.id);
    if (!moved) return;
    if ((session.extractedUpTo ?? 0) < moved.upTo) {
      session.extractedUpTo = Math.min(moved.upTo, session.messages.length);
      session.extractedAt = moved.at;
    }
    this.cursors.delete(session.id);
  }

  /** A turn ended in this conversation: read it if enough has gathered. */
  noteTurn(session: ChatSession): void {
    if (this.deps.enabled === false) return;
    if (this.unreadCount(session) < PORTABLE_EXTRACT_EVERY_N_MESSAGES) return;
    this.schedule(session);
  }

  /** The app returned: read the most recent conversations that ended unread. */
  async catchUp(): Promise<void> {
    if (this.deps.enabled === false) return;
    const now = this.now();
    const due = (await this.deps.store.listSessions())
      .filter((summary) => !summary.visitorAccess && !summary.turnStartedAt)
      .filter((summary) => now - Date.parse(summary.lastActivityAt) <= RESUME_CATCH_UP_MAX_AGE_MS)
      .filter((summary) => (summary.messageCount ?? 0) - (summary.extractedUpTo ?? 0) >= 2)
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
      .slice(0, RESUME_CATCH_UP_LIMIT);
    for (const summary of due) this.schedule(summary);
  }

  private unreadCount(session: Pick<ChatSession, 'messages' | 'extractedUpTo' | 'id'>): number {
    const cursor = Math.max(session.extractedUpTo ?? 0, this.cursors.get(session.id)?.upTo ?? 0);
    return session.messages.length - cursor;
  }

  private schedule(ref: SessionRef): void {
    if (this.running.has(ref.id)) {
      this.rerun.add(ref.id);
      return;
    }
    this.running.add(ref.id);
    void this.read(ref)
      .catch((error) => log.warn(`memory extraction failed for ${ref.id}:`, error))
      .finally(() => {
        this.running.delete(ref.id);
        if (this.rerun.delete(ref.id)) {
          void this.deps.store
            .getSession(ref.gezelId, ref.id)
            .then((session) => {
              if (session) this.noteTurn(session);
            })
            .catch(() => {});
        }
      });
  }

  /** Read one conversation's unread messages and save what they hold. Returns whether they were read. */
  async read(ref: SessionRef): Promise<boolean> {
    const config = await this.deps.store.readConfig();
    if (!isEngagementAllowed(config) || config.memory?.maintenance?.enabled === false) return false;
    const session = await this.deps.store.getSession(ref.gezelId, ref.id);
    if (!session || session.visitorAccess) return false;
    const extractedUpTo = Math.max(
      session.extractedUpTo ?? 0,
      this.cursors.get(session.id)?.upTo ?? 0,
    );
    const prompt = buildExtractionPrompt(session.messages, extractedUpTo);
    if (!prompt) return false;
    const messagesAtTime = session.messages.length;

    let reply: string;
    try {
      reply = await this.deps.complete(prompt);
    } catch (error) {
      // Stopped by the app's suspension or unable to run: the messages stay
      // unread and the next turn or return tries again.
      log.info(
        `memory extraction for ${session.id} did not run: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
    const quietFor = this.now() - Date.parse(session.lastActivityAt);
    const { memories } = parseExtractionReply(reply, {
      personMemory: mayWritePersonMemory({ ...session, extractedUpTo }),
      personSpoke: personSpokeIn(session.messages, extractedUpTo),
      pastedOnly: pastedOnlyWords(unreadMessages(session.messages, extractedUpTo)),
      ...(quietFor > STATUS_MAX_AGE_MS ? { dropStatus: true } : {}),
    });
    for (const memory of memories) {
      await this.deps.store.saveMemory({
        scope: memory.scope,
        id:
          memory.scope === 'gezel'
            ? session.gezelId
            : memory.scope === 'user'
              ? USER_MEMORY_ID
              : session.projectId,
        text: memory.text,
        kind: memory.kind,
        source: { project: session.projectId, gezel: session.gezelId },
      });
    }
    const at = new Date(this.now()).toISOString();
    if (this.deps.turnActive(session.id)) {
      this.cursors.set(session.id, { upTo: messagesAtTime, at });
    }
    await this.deps.store.mutateSession(session.gezelId, session.id, (fresh) => {
      if ((fresh.extractedUpTo ?? 0) >= messagesAtTime) return;
      fresh.extractedUpTo = Math.min(messagesAtTime, fresh.messages.length);
      fresh.extractedAt = at;
    });
    if (memories.length > 0) log.info(`read ${session.id} into memory: ${memories.length} note(s)`);
    return true;
  }
}

import { z } from 'zod';
import { TaskPausedReasonSchema } from './question.js';
import { TaskDeliverableSchema } from './referenced-file.js';

/** The fixed stops a request passes, in order: Got it → Making it → Checking it → Ready. */
export const RequestStopSchema = z.enum(['got-it', 'making', 'checking', 'ready']);
export type RequestStop = z.infer<typeof RequestStopSchema>;

/** Where the request is right now, as the person needs to know it. */
export const RequestStateSchema = z.enum(['working', 'waiting', 'needs-you', 'ready', 'stopped']);
export type RequestState = z.infer<typeof RequestStateSchema>;

/** One fanout shard, named as its task is. */
export const RequestPartSchema = z.object({ taskRef: z.string(), title: z.string() });
export type RequestPart = z.infer<typeof RequestPartSchema>;

/** How many of the parts that start next a request names. */
export const REQUEST_NEXT_PARTS = 3;

/**
 * One person message and everything working on it: the tasks it caused, their
 * fanout shards, the sessions running them, and the questions they asked. One
 * tracker in the thread, one row in Activity, one phrase in the title bar.
 * Presentation only: the lead speaks for the crew here, but `makerGezelId`
 * and `actual` keep who really did the work.
 */
export const RequestTrackSchema = z.object({
  /** `<sessionId>@<at>` (`requestKey`). */
  key: z.string(),
  /** The thread the person wrote in. */
  sessionId: z.string(),
  projectId: z.string(),
  /** When they wrote it, and the message's id when the host stamped one. */
  at: z.string(),
  messageId: z.string().optional(),
  /** Their words, shortened. */
  summary: z.string(),
  /**
   * What the work is called, as the person would say it: the title of the
   * task it is on, absent when that is only the plan's name. The finished-work
   * card leads with it.
   */
  title: z.string().optional(),
  /** `work` has tasks; `conversation` is a reply still being written. */
  kind: z.enum(['work', 'conversation']),
  /** Who the person hears from: the project's lead, else the thread's gezel. */
  leadGezelId: z.string().optional(),
  /** The furthest stop any of its work has reached. Never moves back. */
  stop: RequestStopSchema,
  state: RequestStateSchema,
  /** "{lead} is {doing}"; absent once it is ready with nothing more under way. */
  line: z.object({ gezelId: z.string().optional(), doing: z.string() }).optional(),
  /** The gezel and step really running now. The UI shows this only in debug mode. */
  actual: z
    .object({
      gezelId: z.string().optional(),
      taskRef: z.string(),
      stepId: z.string().optional(),
      stepName: z.string().optional(),
    })
    .optional(),
  eta: z
    .object({
      remainingMs: z.number().nonnegative(),
      firstTime: z.boolean(),
      overdue: z.boolean(),
      text: z.string(),
    })
    .optional(),
  /** Every task working on it: the ones it started, then their shards. */
  taskRefs: z.array(z.string()),
  /**
   * Fanout progress across its shards. While it is under way, `now` names
   * the parts being worked on and `next` the first of those still to start,
   * in the order the runner takes them; `queued` counts every one still to
   * start. "0 of 167 done" alone left the person guessing which part was
   * running and whether a stopped run beneath it was the rest (2026-11-29).
   */
  parts: z
    .object({
      done: z.number().int(),
      total: z.number().int(),
      now: z.array(RequestPartSchema).optional(),
      next: z.array(RequestPartSchema).optional(),
      queued: z.number().int().optional(),
    })
    .optional(),
  /** Sessions with a turn running for it right now. */
  liveSessionIds: z.array(z.string()),
  /** Everyone besides the lead who worked on it. */
  crew: z.array(z.string()),
  /**
   * Crew members hired for it after it started, in the order they joined:
   * the thread's `joined` introductions for its tasks. The tracker folds
   * those introductions away, so it names the newcomers itself.
   */
  joined: z.array(z.string()).optional(),
  deliverable: TaskDeliverableSchema.optional(),
  makerGezelId: z.string().optional(),
  /** Ready, with the thread's gezel still writing its closing reply. */
  trailing: z.boolean().optional(),
  /**
   * Its work stopped and waits for the person to restart it. `reason` is set
   * when the runtime paused the task for help, absent when the person did.
   */
  paused: z.object({ taskRef: z.string(), reason: TaskPausedReasonSchema.optional() }).optional(),
  questionIds: z.array(z.string()),
});
export type RequestTrack = z.infer<typeof RequestTrackSchema>;

/**
 * Whether a request is still under way, for Activity and the title bar: not
 * finished (unless its thread is still writing the wrap-up) and not stopped.
 * A request whose work was all canceled has nothing coming, yet one sat under
 * Next as "stopped working on this" for eleven days (2026-11-29). Its thread's
 * tracker still says that it stopped.
 */
export function requestUnderWay(track: Pick<RequestTrack, 'state' | 'trailing'>): boolean {
  if (track.trailing === true) return true;
  return track.state !== 'ready' && track.state !== 'stopped';
}

export const ListRequestsResponseSchema = z.object({
  requests: z.array(RequestTrackSchema),
  at: z.string(),
});
export type ListRequestsResponse = z.infer<typeof ListRequestsResponseSchema>;

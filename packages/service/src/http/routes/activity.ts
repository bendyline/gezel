import { createLogger, resolveActivity } from '@bendyline/gezel';
import { Hono } from 'hono';
import { withQuestionFileReferences } from '../../references/question-files.js';
import { listRequestTracks } from '../../requests/sources.js';
import { normalizeNightShiftReportAttachment } from '../../tasks/night-review.js';
import type { ServiceContext } from '../context.js';
import { queueStatusSnapshot } from './queues.js';

const log = createLogger('service');

/** Product activity stays in the user daemon, including when engines live in the broker. */
export function activityRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();
  app.get('/', async (c) => {
    const [tasks, questions, projects, queues] = await Promise.all([
      ctx.tasks.list(),
      ctx.store.listAllPendingQuestions(),
      ctx.store.listProjects(),
      queueStatusSnapshot(ctx, c.req.raw, true),
    ]);
    const inflight = ctx.chat.listInflight();
    const knownSessions = new Set(inflight.map((turn) => turn.sessionId));
    const sessionIds = new Set([
      ...queues.sessions.map((queue) => queue.sessionId),
      ...Object.values(queues.providers).flatMap((provider) =>
        [...(provider?.active ?? []), ...(provider?.pending ?? [])].flatMap((row) =>
          row.sessionId ? [row.sessionId] : [],
        ),
      ),
    ]);
    const sessionOwners = (
      await Promise.all(
        [...sessionIds]
          .filter((id) => !knownSessions.has(id))
          .map(async (id) => {
            const session = await ctx.store.readSessionSnapshot(id);
            return session
              ? {
                  sessionId: session.id,
                  projectId: session.projectId,
                  gezelId: session.gezelId,
                  taskRef: session.taskRef,
                }
              : null;
          }),
      )
    ).filter((owner) => owner !== null);
    // Every request, finished ones included: a finished request absorbs its
    // ready receipt so the person sees one row, not "1 ready / 1 working".
    // Folding is a refinement: if requests cannot be read, Activity still
    // lists the work as separate rows rather than failing.
    const requests = await listRequestTracks(ctx, {}, { tasks, questions }).catch((err) => {
      log.warn(`[activity] requests unavailable: ${err instanceof Error ? err.message : err}`);
      return [];
    });
    return c.json(
      resolveActivity({
        tasks,
        questions: await withQuestionFileReferences(
          ctx.store,
          questions.map(normalizeNightShiftReportAttachment),
        ),
        waiting: ctx.taskRunner.waitingStates(),
        inflight,
        inactiveProjectIds: new Set(
          projects
            .filter((p) => p.status === 'inactive' || p.status === 'readonly')
            .map((p) => p.id),
        ),
        queues,
        sessionOwners,
        requests,
      }),
    );
  });
  return app;
}

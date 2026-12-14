import { isTaskWorkAllowed } from '../engagement.js';
import { hasReviewWaiting, missingReviewMessage, taskNeedsWaitingReview } from '../review-input.js';
import { normalizeScriptRefs } from '../schemas/script.js';
import type { Task } from '../schemas/task.js';
import { resolveSecurityPolicy } from '../security/policy.js';
import { HttpStatusError as ProductError } from './http/errors.js';
import {
  type PortableModelRoutingHost,
  portableSessionModel,
  portableTurnRoute,
} from './model-routing.js';
import type { PortableStore } from './store.js';
import { taskActiveAssignee } from './tasks.js';

export interface PortableTaskReadinessHost {
  store: PortableStore;
  /** Whether this device has a script runner installed right now. */
  hasScripts: boolean;
  routing: PortableModelRoutingHost;
}

/**
 * Refuses to start a task this device cannot run yet, naming what the person
 * does next: task work turned off, a plan whose hooks need scripts, a reply
 * batch with no review waiting, an owner who is gone, or a model that is not
 * here. A step its own script finishes asks for no model: the drive checks
 * again before each step, so a later step that needs one is refused then.
 */
export async function assertPortableTaskReady(
  task: Task,
  host: PortableTaskReadinessHost,
): Promise<void> {
  const { store } = host;
  const config = await store.readConfig();
  if (!isTaskWorkAllowed(config))
    throw new ProductError('Allow task work in Settings before starting.', 409);
  const policy = resolveSecurityPolicy(config);
  if (
    task.craftbook.steps.some((step) => step.onEnter || step.onExit) &&
    (!host.hasScripts || !policy.allowScriptExecution)
  )
    throw new ProductError(
      'This plan requires script permission. Review your settings before starting.',
      409,
    );
  if (
    task.activeStepId === task.craftbook.entryStepId &&
    taskNeedsWaitingReview(task) &&
    !(await hasReviewWaiting((await store.getProject(task.projectId))?.projectType?.id, () =>
      store.readFile('workspace', task.projectId, 'feedback.json'),
    ))
  )
    throw new ProductError(missingReviewMessage, 409);
  const assignee = taskActiveAssignee(task);
  if (assignee.kind !== 'gezel') return;
  const owner = await store.getGezel(assignee.gezelId);
  if (!owner) throw new ProductError('Choose someone on the crew first.', 409);
  if (finishedByScript(task)) return;
  const remote = (owner.provider ?? config.provider) === 'remote';
  if (remote && (!policy.allowExternalChat || !policy.allowAppNetwork))
    throw new ProductError('This device does not allow external AI.', 409);
  const target = await portableSessionModel(host.routing, owner, config);
  const route = await portableTurnRoute(host.routing, target, config);
  if (remote && route.kind !== 'remote')
    throw new ProductError('Reconnect your paired computer or choose on-device AI.', 409);
  if (target.inventory && !target.inventory.models.some((item) => item.id === target.model))
    throw new ProductError('Set up on-device AI before starting this task.', 409);
}

/** Whether the active step's on-enter script advances it, so no model turn is planned. */
function finishedByScript(task: Task): boolean {
  const step = task.craftbook.steps.find((item) => item.id === task.activeStepId);
  return normalizeScriptRefs(step?.onEnter).some(
    (ref) => ref.autoAdvanceOnSuccess === true || ref.autoAdvanceWhen !== undefined,
  );
}

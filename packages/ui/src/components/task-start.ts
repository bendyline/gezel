import {
  type ProviderName,
  type Task,
  isScheduleHost,
  isTaskWorkAllowed,
  modelRunsOnThisComputer,
  taskActiveAssignee,
  taskEffectiveStatus,
} from '@bendyline/gezel';
import type { ConfigResponse } from '@bendyline/gezel-client';
import { useCallback } from 'react';
import { api } from '../api.js';
import { callRead } from '../data/api-reads.js';
import { useApiRead } from '../data/index.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { openSettingsSection } from '../settings-nav.js';
import { useFirstRun } from './first-run-context.js';

/** Who runs the work: a gezel's own provider and model, else the install's default. */
type Owner = {
  id?: string | undefined;
  provider?: ProviderName | undefined;
  model?: string | undefined;
};

/** The short status a task card and the task view show. */
export function workStatus(task: Task) {
  const status = taskEffectiveStatus(task);
  if (task.parentTaskRef) return `${status} · follows parent`;
  if (status === 'complete') return 'Ready';
  if (status === 'draft') return 'Draft saved';
  if (status === 'paused') return 'Paused';
  if (status === 'canceled') return 'Canceled';
  if (isScheduleHost(task)) return 'Scheduled';
  if (task.foregroundState === 'waiting' || taskActiveAssignee(task).kind === 'user')
    return 'Waiting for you';
  if (task.foregroundState === 'working') return 'Working';
  if (task.foregroundState === 'idle') return 'Ready to continue';
  return 'Active';
}

/** Everyone a start would put to work, explicitly assigned later steps included. */
export async function taskRecipients(tasks: Task[]) {
  const ids = new Set<string>();
  for (const task of tasks) {
    if (task.assignee.kind === 'gezel') ids.add(task.assignee.gezelId);
    for (const step of task.craftbook.steps) {
      if (step.completedAt) continue;
      if (step.assignee?.kind === 'gezel') ids.add(step.assignee.gezelId);
      else if (!step.assignee && step.suggestedGezelId) ids.add(step.suggestedGezelId);
    }
  }
  return Promise.all([...ids].map((id) => api.getGezel(id)));
}

/** Where a model call for this owner goes: its provider, and whether it stays on this computer. */
export function aiDestination(config: ConfigResponse, owner?: Owner) {
  const provider = owner?.provider ?? config.provider ?? 'llama-cpp';
  const model = owner?.model ?? config.defaultModel?.[provider];
  const customServer =
    provider === 'mlx'
      ? config.mlxBaseUrl
      : provider === 'llama-cpp'
        ? config.llamaCppBaseUrl
        : undefined;
  const local =
    (!customServer ||
      /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/i.test(customServer)) &&
    provider !== 'openai-compatible' &&
    modelRunsOnThisComputer(
      provider,
      model,
      config.ollamaBaseUrl ? { ollamaBaseUrl: config.ollamaBaseUrl } : {},
    );
  return { provider, local };
}

/**
 * What stands between a person and starting work: `blocked` names a setting
 * that rules it out (with `setup` opening that setting), and `check` re-reads
 * the daemon's settings just before a start, since the copy on screen can be
 * stale. Choosing a cloud provider or model is the consent, so nothing here
 * asks again.
 */
export function useTaskStartCheck(owner?: Owner, task = true) {
  const config = useApiRead('getConfig', []).data;
  const firstRun = useFirstRun();
  const destination = config && aiDestination(config, owner);
  const engagementBlocked = config && task && !isTaskWorkAllowed(config);
  const externalBlocked =
    destination && !destination.local && config?.securityPolicy?.allowExternalChat === false;
  const blocked = engagementBlocked
    ? 'Allow task work in Settings'
    : externalBlocked
      ? 'External AI is off in Settings'
      : firstRun && (!owner?.provider || owner.provider === config?.provider)
        ? 'Set up AI'
        : null;
  const check = useCallback(
    async (recipients: Owner[] = []) => {
      const latest = await callRead(api, 'getConfig', []);
      if (!latest) throw new Error('Check AI setup before continuing.');
      if (task && !isTaskWorkAllowed(latest))
        throw new Error('Allow task work in Settings before starting.');
      const destinations = (recipients.length ? recipients : [owner]).map((o) =>
        aiDestination(latest, o),
      );
      if (destinations.every((d) => d.local)) return;
      if (latest.securityPolicy?.allowExternalChat === false)
        throw new Error('External AI is off in Settings.');
      if (
        destinations.some((d) => d.provider === 'remote') &&
        latest.securityPolicy?.allowAppNetwork === false
      )
        throw new Error('Network access is off in Settings.');
    },
    [owner, task],
  );
  const setup = () =>
    openSettingsSection(
      engagementBlocked
        ? 'team'
        : externalBlocked
          ? 'securityCompliance'
          : runtimeCapabilities().daemonSettings
            ? 'defaults'
            : 'models',
    );
  return { check, blocked, setup };
}

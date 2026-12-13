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
import './everyday.css';

type Owner = {
  id?: string | undefined;
  provider?: ProviderName | undefined;
  model?: string | undefined;
};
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

// Include explicitly assigned later steps in the decision before starting.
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
const names: Partial<Record<ProviderName, string>> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  copilot: 'GitHub Copilot',
  'codex-cli': 'Codex',
  'anthropic-cli': 'Claude',
  'openai-compatible': 'Model server',
  ollama: 'Ollama',
  remote: 'Paired computer',
};

export function processingTarget(config: ConfigResponse, owner?: Owner) {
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
  let label = names[provider] ?? provider;
  if (customServer && !local) {
    try {
      label = `Model server · ${new URL(customServer).host}`;
    } catch {
      label = 'Custom model server';
    }
  }
  if (provider === 'ollama' && config.ollamaBaseUrl) {
    try {
      label += ` · ${new URL(config.ollamaBaseUrl).host}`;
    } catch {
      label += ' · custom address';
    }
  }
  if (!local && model) label += ` · ${model}`;
  return {
    provider,
    model,
    local,
    label: local ? 'On this device' : label,
    cost: local
      ? 'No provider fee'
      : provider === 'remote'
        ? 'Runs on your paired computer'
        : 'Your provider may charge',
  };
}

export function useProcessing(owner?: Owner, task = true) {
  const config = useApiRead('getConfig', []).data;
  const firstRun = useFirstRun();
  const target = config && processingTarget(config, owner);
  const engagementBlocked = config && task && !isTaskWorkAllowed(config);
  const externalBlocked =
    target && !target.local && config?.securityPolicy?.allowExternalChat === false;
  const blocked = engagementBlocked
    ? 'Allow task work in Settings'
    : externalBlocked
      ? 'External AI is off in Settings'
      : firstRun && (!owner?.provider || owner.provider === config?.provider)
        ? 'Set up AI'
        : null;
  /**
   * Choosing a cloud provider or model is the person's consent, so nothing
   * asks again here. This re-reads the daemon's settings, since the copy on
   * screen can be stale, and refuses work they no longer allow.
   */
  const check = useCallback(
    async (recipients: Owner[] = []) => {
      const latest = await callRead(api, 'getConfig', []);
      if (!latest) throw new Error('Check AI setup before continuing.');
      if (task && !isTaskWorkAllowed(latest))
        throw new Error('Allow task work in Settings before starting.');
      const targets = (recipients.length ? recipients : [owner]).map((o) =>
        processingTarget(latest, o),
      );
      if (targets.every((t) => t.local)) return;
      if (latest.securityPolicy?.allowExternalChat === false)
        throw new Error('External AI is off in Settings.');
      if (
        targets.some((t) => t.provider === 'remote') &&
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
  /** Where the work goes and what it may cost, in one line. */
  const summary = target ? [target.label, target.cost].join(' · ') : 'Checking AI setup…';
  const notice = <span className="processing-notice">{summary}</span>;
  return { notice, summary, check, target, blocked, setup, config };
}

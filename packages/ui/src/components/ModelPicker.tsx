import type { GezmodelEngine, ModelInfo, ProviderName } from '@bendyline/gezel';
import { composeFitnessBadge } from '@bendyline/gezel';
import type { ModelFitnessEntry, RemoteServerModelsResponse } from '@bendyline/gezel-client';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import {
  MODEL_INVENTORY_CHANGED_EVENT,
  changedModelInventoryEngine,
  modelInventoryRevision,
} from '../model-inventory.js';
import { Select } from '../primitives/index.js';
import { onRadioKeyDown } from '../primitives/radio-keyboard.js';
import { LONG_LIST, SearchablePicker, type SearchableRow } from './SearchablePicker.js';
import { modelFacts, priceNote } from './model-facts.js';

// Cache models per-provider for the lifetime of the page load so multiple
// <ModelPicker /> instances don't each issue their own request.
const inflight = new Map<ProviderName, Promise<ModelInfo[]>>();
const cached = new Map<ProviderName, ModelInfo[]>();
const cacheGeneration = new Map<ProviderName, number>();

function invalidateModels(provider: ProviderName): void {
  cacheGeneration.set(provider, (cacheGeneration.get(provider) ?? 0) + 1);
  cached.delete(provider);
  inflight.delete(provider);
}

/** A sign-in or sign-out changes what a provider lists. */
export function forgetProviderModels(provider: ProviderName): void {
  invalidateModels(provider);
}

async function loadModels(provider: ProviderName, refresh = false): Promise<ModelInfo[]> {
  if (provider === 'remote') return loadRemoteModels();
  if (refresh) invalidateModels(provider);
  if (!refresh) {
    const hit = cached.get(provider);
    if (hit) return hit;
    const existing = inflight.get(provider);
    if (existing) return existing;
  }
  const generation = cacheGeneration.get(provider) ?? 0;
  const p = api
    .listProviderModels(provider, refresh ? { refresh: true } : undefined)
    .then((res) => res.models)
    .then((models) => {
      // An older request may finish after an install event and the forced
      // refresh it triggered. Never let that stale response repopulate the
      // page-lifetime cache.
      if ((cacheGeneration.get(provider) ?? 0) === generation) cached.set(provider, models);
      return models;
    })
    .finally(() => {
      if (inflight.get(provider) === p) inflight.delete(provider);
    });
  inflight.set(provider, p);
  return p;
}

/**
 * Aggregate chat models across every paired server, grouped by server name in
 * the label ("MacStudio · Qwen2.5 72B"). Each id is the namespaced
 * `remote:<remoteId>/<model>` the gezel stores. A server that can't be
 * reached still lists the models it had, marked offline: picking one is
 * fine, and its work runs on this device until the server is back.
 */
async function loadRemoteModels(): Promise<ModelInfo[]> {
  const servers = await loadRemoteServers();
  const models = servers.flatMap((server) =>
    server.models.map((m) => ({
      id: m.id,
      name: `${remoteServerLabel(server)} · ${m.name}`,
      ...(m.supportsTools !== undefined ? { supportsTools: m.supportsTools } : {}),
      ...(m.supportsReasoning !== undefined ? { supportsReasoning: m.supportsReasoning } : {}),
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
      ...(m.parameterSize ? { parameterSize: m.parameterSize } : {}),
    })),
  );
  // Seeds the next picker's first render; freshness is loadRemoteServers' job.
  cached.set('remote', models);
  return models;
}

export type RemoteServerModels = RemoteServerModelsResponse['servers'];

/** "MacStudio", or "MacStudio (offline)" while it can't be reached. */
export function remoteServerLabel(server: RemoteServerModels[number]): string {
  return `${server.displayName}${server.status === 'offline' ? ' (offline)' : ''}`;
}

/** Paired servers come and go, so their list is re-read after this long. */
const REMOTE_MODELS_TTL_MS = 30_000;
let remoteServers: { at: number; servers: RemoteServerModels } | null = null;
let remoteServersInflight: Promise<RemoteServerModels> | null = null;
let remoteServersGeneration = 0;

/**
 * Every paired server with the chat models it offers, read at most once per
 * {@link REMOTE_MODELS_TTL_MS} for every picker on the page. A daemon that
 * predates `/api/remotes/models` reads as no servers.
 */
export function loadRemoteServers(): Promise<RemoteServerModels> {
  if (remoteServers && Date.now() - remoteServers.at < REMOTE_MODELS_TTL_MS) {
    return Promise.resolve(remoteServers.servers);
  }
  if (remoteServersInflight) return remoteServersInflight;
  const generation = remoteServersGeneration;
  const p: Promise<RemoteServerModels> = api
    .listRemoteServerModels()
    .then(({ servers }) => servers)
    .catch(() => [])
    .then((servers) => {
      // A pair or forget that landed mid-request makes this answer stale.
      if (generation === remoteServersGeneration) remoteServers = { at: Date.now(), servers };
      return servers;
    })
    .finally(() => {
      if (remoteServersInflight === p) remoteServersInflight = null;
    });
  remoteServersInflight = p;
  return p;
}

/** Pairing or forgetting a server changes what every picker should offer. */
export function invalidateRemoteServers(): void {
  remoteServersGeneration += 1;
  remoteServers = null;
  remoteServersInflight = null;
  cached.delete('remote');
}

/** {@link loadRemoteServers} as state; `null` until the first answer. */
export function useRemoteServers(enabled = true): RemoteServerModels | null {
  const [servers, setServers] = useState<RemoteServerModels | null>(
    enabled ? (remoteServers?.servers ?? null) : null,
  );
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void loadRemoteServers().then((loaded) => {
      if (!cancelled) setServers(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return servers;
}

function isLocalProvider(p: ProviderName): p is 'mlx' | 'llama-cpp' {
  return p === 'mlx' || p === 'llama-cpp';
}

function isNativeInventoryProvider(p: ProviderName): p is GezmodelEngine {
  return p === 'mlx' || p === 'llama-cpp' || p === 'ds4';
}

// Fitness records, fetched once per page load (same lifetime as the
// models cache above). Advisory pills only — a fetch failure just
// renders no pill.
let fitnessCache: Map<string, ModelFitnessEntry> | null = null;
let fitnessInflight: Promise<Map<string, ModelFitnessEntry>> | null = null;

async function loadFitness(): Promise<Map<string, ModelFitnessEntry>> {
  if (fitnessCache) return fitnessCache;
  if (fitnessInflight) return fitnessInflight;
  fitnessInflight = api
    .listModelFitness()
    .then((res) => {
      fitnessCache = new Map(res.records.map((r) => [r.key, r]));
      return fitnessCache;
    })
    .finally(() => {
      fitnessInflight = null;
    });
  return fitnessInflight;
}

interface LocalEmptyState {
  activeInstallsCount: number;
}

interface ModelGroup {
  label: string | undefined;
  models: ModelInfo[];
}

/**
 * Models bucketed under their `group` heading, in the order each heading
 * first appears. Ungrouped models lead, without a heading, so a provider
 * that sends no groups lists exactly as before.
 */
function groupModels(models: ModelInfo[]): ModelGroup[] {
  const buckets = new Map<string | undefined, ModelInfo[]>();
  for (const model of models) {
    const bucket = buckets.get(model.group);
    if (bucket) bucket.push(model);
    else buckets.set(model.group, [model]);
  }
  return [...buckets]
    .map(([label, members]) => ({ label, models: members }))
    .sort((a, b) => Number(a.label !== undefined) - Number(b.label !== undefined));
}

async function probeLocalEmpty(provider: 'mlx' | 'llama-cpp'): Promise<LocalEmptyState | null> {
  const [installed, active] = await Promise.all([
    provider === 'mlx' ? api.listMlxModels() : api.listLlamaCppModels(),
    provider === 'mlx' ? api.listMlxActiveInstalls() : api.listLlamaCppActiveInstalls(),
  ]);
  if (installed.models.length === 0) {
    return { activeInstallsCount: active.installs.length };
  }
  return null;
}

/**
 * Drop down over the provider's available models with an "Other…" escape
 * hatch for entries the SDK doesn't surface. Resolving selection:
 *   - undefined / '' → provider's own default is used
 *   - an id in the list → that model
 *   - a string not in the list → still kept (shows as "Other" with the id)
 */
export function ModelPicker({
  provider,
  value,
  onChange,
  placeholder = 'Provider default',
}: {
  provider: ProviderName;
  value: string | undefined;
  onChange: (model: string | undefined) => void;
  placeholder?: string;
}) {
  const [models, setModels] = useState<ModelInfo[] | null>(cached.get(provider) ?? null);
  const [loading, setLoading] = useState(!cached.has(provider));
  const [error, setError] = useState<string | null>(null);
  const [localEmpty, setLocalEmpty] = useState<LocalEmptyState | null>(null);
  const [otherMode, setOtherMode] = useState(false);
  const [otherDraft, setOtherDraft] = useState(value ?? '');
  const [fitness, setFitness] = useState<Map<string, ModelFitnessEntry> | null>(fitnessCache);
  const [inventoryEpoch, setInventoryEpoch] = useState(0);
  const changedEngineRef = useRef<GezmodelEngine | null>(null);

  useEffect(() => {
    const onChanged = (event: Event) => {
      const engine = changedModelInventoryEngine(event);
      if (engine !== provider) return;
      changedEngineRef.current = engine;
      invalidateModels(provider);
      setInventoryEpoch((value) => value + 1);
    };
    window.addEventListener(MODEL_INVENTORY_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(MODEL_INVENTORY_CHANGED_EVENT, onChanged);
  }, [provider]);

  useEffect(() => {
    if (provider !== 'llama-cpp' && provider !== 'ds4') return;
    let cancelled = false;
    loadFitness()
      .then((map) => {
        if (!cancelled) setFitness(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [provider]);

  useEffect(() => {
    setLoading(!cached.has(provider));
    setModels(cached.get(provider) ?? null);
    setError(null);
    setLocalEmpty(null);
    setOtherMode(false);
    // Guard against a provider-swap race: if the user switches from
    // 'copilot' to 'ollama' mid-request (e.g. GezellenView initializes
    // globalProvider='copilot' and updates after `api.getConfig()`),
    // a stale copilot 500 could land after the ollama success and
    // falsely set an error. Ignore any result for a provider we've
    // already moved past.
    let cancelled = false;
    const refresh =
      isNativeInventoryProvider(provider) &&
      ((changedEngineRef.current === provider && inventoryEpoch > 0) ||
        modelInventoryRevision(provider) > 0);
    loadModels(provider, refresh)
      .then(async (m) => {
        if (cancelled) return;
        // For local providers (MLX, llama.cpp), `listProviderModels`
        // returns a single placeholder when no models are installed, so
        // its length isn't a reliable empty signal. Probe the strict
        // installed-models endpoint and surface a friendlier state when
        // nothing is on disk yet — including a count of in-progress
        // downloads if the user is mid-install.
        if (isLocalProvider(provider)) {
          try {
            const empty = await probeLocalEmpty(provider);
            if (cancelled) return;
            if (empty) {
              setLocalEmpty(empty);
              setLoading(false);
              return;
            }
          } catch {
            // Local probe failed — fall through to the regular picker.
          }
        }
        setModels(m);
        setLoading(false);
      })
      .catch(async (err) => {
        if (cancelled) return;
        if (isLocalProvider(provider)) {
          try {
            const empty = await probeLocalEmpty(provider);
            if (cancelled) return;
            if (empty) {
              setLocalEmpty(empty);
              setLoading(false);
              return;
            }
          } catch {
            // Local probe failed too — show the original error.
          }
        }
        setError((err as Error).message);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [provider, inventoryEpoch]);

  useEffect(() => {
    setOtherDraft(value ?? '');
  }, [value]);

  const isCustom = useMemo(() => {
    if (!value) return false;
    if (!models) return false;
    return !models.some((m) => m.id === value);
  }, [value, models]);

  const handleSelect = useCallback(
    (v: string) => {
      if (v === '__OTHER__') {
        setOtherMode(true);
        setOtherDraft(value ?? '');
        return;
      }
      if (v === '__CUSTOM__') return;
      onChange(v === '__DEFAULT__' ? undefined : v);
    },
    [onChange, value],
  );

  const commitOther = useCallback(() => {
    onChange(otherDraft.trim() || undefined);
    setOtherMode(false);
  }, [otherDraft, onChange]);

  if (loading) {
    return null;
  }
  if (localEmpty) {
    const n = localEmpty.activeInstallsCount;
    const msg =
      n > 0
        ? `No models downloaded; ${n} download${n === 1 ? '' : 's'} in progress`
        : 'No models downloaded';
    return <span className="muted small">{msg}</span>;
  }
  if (error) {
    return (
      <span className="error small" title={error}>
        failed to load
      </span>
    );
  }

  if (otherMode) {
    return (
      <span className="model-picker-other">
        <input
          type="text"
          value={otherDraft}
          onChange={(e) => setOtherDraft(e.target.value)}
          placeholder="Model ID"
        />
        <button type="button" onClick={commitOther}>
          Save
        </button>
        <button
          type="button"
          onClick={() => {
            setOtherMode(false);
            setOtherDraft(value ?? '');
          }}
        >
          Cancel
        </button>
      </span>
    );
  }

  const selectValue = isCustom ? '__CUSTOM__' : value || '__DEFAULT__';
  const groups = groupModels(models ?? []);
  const headed = groups.some((group) => group.label !== undefined);
  // A badge every row carries tells the person nothing.
  const markReasoning = models?.some((m) => !m.supportsReasoning) ?? false;
  const renderModel = (m: ModelInfo) => (
    <Select.Item
      key={m.id}
      value={m.id}
      trailing={
        m.description ? <span className="model-picker-option-hint">{m.description}</span> : null
      }
    >
      {m.name}
      {markReasoning && m.supportsReasoning ? ' · reasoning' : ''}
    </Select.Item>
  );
  const selectedInfo = value ? models?.find((m) => m.id === value) : undefined;
  const toolsUnknown = selectedInfo && selectedInfo.supportsTools === false;
  // Fresh non-admitted proeve result on the selected local model →
  // loud advisory pill. Stale/failed/missing records render nothing
  // (the model manager's Fitness column is the full surface).
  const fitnessEntry =
    value && (provider === 'llama-cpp' || provider === 'ds4')
      ? fitness?.get(`${provider}:${value}`)
      : undefined;
  const fitnessBadge =
    fitnessEntry && !fitnessEntry.stale && fitnessEntry.record.status === 'probed'
      ? composeFitnessBadge({
          fitness: {
            record: fitnessEntry.record,
            stale: fitnessEntry.stale,
            hardwareChanged: fitnessEntry.hardwareChanged,
          },
        })
      : null;
  const long = (models?.length ?? 0) > LONG_LIST;
  const rows: SearchableRow[] = long
    ? [
        { value: '__DEFAULT__', label: placeholder },
        ...(isCustom && value ? [{ value: '__CUSTOM__', label: `${value} (custom)` }] : []),
        ...groups.flatMap((group) =>
          group.models.map((m) => ({
            value: m.id,
            label: m.name,
            group: group.label,
            facts: [
              ...modelFacts(m),
              ...(markReasoning && m.supportsReasoning ? ['reasoning'] : []),
            ],
          })),
        ),
      ]
    : [];
  return (
    <span className="model-picker-wrap">
      {long ? (
        <SearchablePicker
          value={selectValue}
          rows={rows}
          onChange={handleSelect}
          ariaLabel="Model"
          placeholder={placeholder}
          searchPlaceholder={`Search ${models?.length ?? 0} models`}
          onUseTyped={onChange}
          typedLabel={(typed) => `Use “${typed}” as the model ID`}
          note={priceNote(models ?? [])}
        />
      ) : (
        <Select.Root value={selectValue} onValueChange={handleSelect}>
          <Select.Trigger>
            <Select.Value placeholder={placeholder} />
          </Select.Trigger>
          <Select.Content>
            <Select.Item value="__DEFAULT__">{placeholder}</Select.Item>
            {groups.map((group) =>
              group.label === undefined ? (
                <Fragment key="__ungrouped__">{group.models.map(renderModel)}</Fragment>
              ) : (
                <Fragment key={group.label}>
                  <Select.Separator />
                  <Select.Group>
                    <Select.Label>{group.label}</Select.Label>
                    {group.models.map(renderModel)}
                  </Select.Group>
                </Fragment>
              ),
            )}
            {/* Under a heading, these would read as members of the last group. */}
            {headed && <Select.Separator />}
            {isCustom && <Select.Item value="__CUSTOM__">{value} (custom)</Select.Item>}
            <Select.Item value="__OTHER__">Other…</Select.Item>
          </Select.Content>
        </Select.Root>
      )}
      {toolsUnknown && (
        <span
          className="model-picker-warn"
          title="This model doesn't support structured tool calls, so Gezel can't use MCP tools with it (read/write files, create tasks, etc.). Pick a tool-capable model (llama3.1+, qwen2.5+, mistral, gpt-oss, etc.) if you need tool use."
        >
          no tools
        </span>
      )}
      {fitnessBadge?.tier === 'warn' && (
        <span className="model-picker-warn" title={fitnessBadge.detail}>
          fitness: {fitnessBadge.label}
        </span>
      )}
    </span>
  );
}

/**
 * A provider's model list through the page-lifetime cache; `null` while
 * loading or while `enabled` is false. Listing a CLI provider's models can
 * spawn that CLI, so a caller that only sometimes shows the control passes
 * `enabled` rather than paying for the list on every render.
 */
export function useProviderModels(provider: ProviderName, enabled = true): ModelInfo[] | null {
  const [models, setModels] = useState<ModelInfo[] | null>(
    enabled ? (cached.get(provider) ?? null) : null,
  );

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    loadModels(provider)
      .then((loaded) => {
        if (!cancelled) setModels(loaded);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [provider, enabled]);

  return enabled ? models : null;
}

/**
 * Whether {@link EffortPicker} / {@link EffortTray} will have anything to show
 * for this model. `null` while the model list is loading. Callers use it to
 * keep the "Reasoning effort" label off the page too: a label beside an
 * empty control reads as a broken row, not as "this model has no levels".
 */
export function useReasoningSupport(
  provider: ProviderName,
  model: string | undefined,
  defaultModel?: string,
  enabled = true,
): boolean | null {
  const models = useProviderModels(provider, enabled);
  if (!models) return null;
  const id = model ?? defaultModel;
  if (!id) return false;
  return models.find((candidate) => candidate.id === id)?.supportsReasoning === true;
}

/**
 * Effort picker that renders nothing when the selected model doesn't support
 * reasoning effort. Looks up the allowed values from the model list.
 */
export function EffortPicker({
  provider,
  model,
  value,
  onChange,
}: {
  provider: ProviderName;
  model: string | undefined;
  value: string | undefined;
  onChange: (effort: string | undefined) => void;
}) {
  const models = useProviderModels(provider);

  if (!model || !models) return null;
  const info = models.find((m) => m.id === model);
  if (!info?.supportsReasoning) return null;
  const options = info.reasoningEfforts ?? ['low', 'medium', 'high'];
  const defaultLabel = info.defaultReasoningEffort
    ? `Default (${info.defaultReasoningEffort})`
    : 'Default';
  return (
    <Select.Root
      value={value || '__DEFAULT__'}
      onValueChange={(v) => onChange(v === '__DEFAULT__' ? undefined : v)}
    >
      <Select.Trigger aria-label="Reasoning effort">
        <Select.Value />
      </Select.Trigger>
      <Select.Content>
        <Select.Item value="__DEFAULT__">{defaultLabel}</Select.Item>
        {options.map((e) => (
          <Select.Item key={e} value={e}>
            {e}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Maximum',
  ultra: 'Ultra',
};

/**
 * Radio-like tray variant for prominent provider settings. Like
 * {@link EffortPicker}, its options come from the selected model; `defaultModel`
 * keeps the control visible when the model picker is set to Provider default.
 */
export function EffortTray({
  provider,
  model,
  defaultModel,
  value,
  onChange,
}: {
  provider: ProviderName;
  model: string | undefined;
  defaultModel?: string;
  value: string | undefined;
  onChange: (effort: string | undefined) => void;
}) {
  const models = useProviderModels(provider);

  if (!models) return null;
  const info = models.find((candidate) => candidate.id === (model ?? defaultModel));
  if (!info?.supportsReasoning) return null;

  const options = info.reasoningEfforts ?? ['low', 'medium', 'high'];
  const defaultLabel = info.defaultReasoningEffort
    ? `Model default (${EFFORT_LABELS[info.defaultReasoningEffort] ?? info.defaultReasoningEffort})`
    : 'Model default';
  const choices: ReadonlyArray<readonly [string | undefined, string]> = [
    [undefined, defaultLabel],
    ...options.map((effort) => [effort, EFFORT_LABELS[effort] ?? effort] as const),
  ];
  // A saved effort can outlive a switch to a model that doesn't offer it.
  // Keep the default key reachable even when no choice is selected.
  const hasMatchingChoice = choices.some(
    ([effort]) => value === effort || (!value && effort === undefined),
  );

  return (
    <div
      className="gz-tray reasoning-effort-tray"
      role="radiogroup"
      onKeyDown={onRadioKeyDown}
      aria-label="Reasoning effort"
    >
      {choices.map(([effort, label]) => {
        const selected = value === effort || (!value && effort === undefined);
        return (
          <button
            key={effort ?? '__DEFAULT__'}
            type="button"
            // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of key buttons; a native radio cannot carry the keys-in-trays treatment.
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (!hasMatchingChoice && effort === undefined) ? 0 : -1}
            className={`gz-key${selected ? ' gz-key-active' : ''}`}
            onClick={() => onChange(effort)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

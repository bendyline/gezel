import type {
  HealthResponse,
  LlamaCppBackendHealthResponse,
  LlamaCppContextSizing,
  LlamaCppQuarantineResponse,
} from '@bendyline/gezel';
import type { ConfigResponse } from '@bendyline/gezel-client';
import type { LlamaCppInstalledModel } from '@bendyline/gezel-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { EngineBudgetStrip } from '../components/EngineBudgetStrip.js';
import { EngineClonePicker } from '../components/EngineClonePicker.js';
import { LlamaCppModelManager } from '../components/LlamaCppModelManager.js';
import { MachineHealthSettings } from '../components/MachineHealthSettings.js';
import { ParallelWorkersPicker } from '../components/ParallelWorkersPicker.js';
import {
  engineBackendLabel,
  engineGpuNotice,
  engineOutOfMemoryNotice,
  engineRuntimeNotice,
} from '../system-notices.js';
import { SystemNoticeNote } from './SettingsSystemStatus.js';
import { localEngineSettingsLabel } from './local-engine-label.js';

type QuarantineEntry = LlamaCppQuarantineResponse['entries'][number];

interface Props {
  config: ConfigResponse | null;
  onConfigChanged: (cfg: ConfigResponse) => void;
  /** From `/api/health` — the supervisor's currently-resolved backend
   *  variant. Drives the "Auto (currently: cuda)" hint next to the
   *  override picker so users can see which physical backend the
   *  auto-detect picked. May be undefined when the supervisor hasn't
   *  populated GEZEL_LLAMA_SERVER_BACKEND (e.g. CLI launches). */
  health?: HealthResponse | null;
  /** Matches the platform-aware Settings navigation label. */
  title?: string;
}

type BackendOverride = NonNullable<ConfigResponse['llamaCppBackendOverride']>;
type ConcreteBackend = Exclude<BackendOverride, 'auto'>;
type KvCacheType = NonNullable<ConfigResponse['llamaCppKvCacheType']>;
type SpecType = NonNullable<ConfigResponse['llamaCppSpecType']>;
type DraftSampling = NonNullable<ConfigResponse['llamaCppSpecDraftSampling']>;
type FlashAttnMode = 'auto' | 'on' | 'off';
type TriState = 'auto' | 'on' | 'off';
type LoadMode = NonNullable<ConfigResponse['llamaCppLoadMode']>;
type LazyMode = NonNullable<ConfigResponse['llamaCppLazyMode']>;

// `.new-row` adds a 0.25rem gap after the label, so a 9.75rem column puts each
// control on the same 10rem line as the help text indented beneath it.
const ADVANCED_LABEL_STYLE = { fontSize: 'var(--text-md)', flex: '0 0 9.75rem' } as const;

/** Map a nullable boolean config override to the tri-state select value. */
function triStateValue(v: boolean | null | undefined): TriState {
  if (v === true) return 'on';
  if (v === false) return 'off';
  return 'auto';
}

/**
 * Backends the dropdown should offer for this machine, given:
 *   - the platform (Mac vs Windows/Linux), and
 *   - what the **hardware probe** found, NOT what the user has pinned.
 *     The probe value comes from `health.llamaCppDetectedBackend`
 *     (independent of any override). Using the override-applied value
 *     here would lock a CPU-pinned user out of CUDA/Vulkan options on
 *     a CUDA machine — the very situation that motivated this split.
 *
 * Only "downgrade" options are shown — picking something faster than
 * what the probe found would just hard-fail at boot. The dropdown's
 * "Auto-detect" entry is rendered separately by the caller; this
 * helper returns only the concrete-backend options.
 *
 *   Mac:           Metal only (Mac doesn't ship CUDA/Vulkan variants).
 *   Win/Linux+CUDA: CUDA / Vulkan / CPU (probe found CUDA → either downgrade is valid).
 *   Win/Linux+ROCm: ROCm / Vulkan / CPU (AMD driver → the same two downgrades).
 *   Win/Linux+Vulkan: Vulkan / CPU (no CUDA driver → can only downgrade to CPU).
 *   Win/Linux+CPU:  CPU only (no GPU drivers — nothing to downgrade from).
 *   Unknown probe:  show all PC options as a defensive default so the
 *                   user can still pin something if the supervisor
 *                   didn't populate the env var (e.g. CLI launches).
 */
function availableBackendOptions(
  platform: string | undefined,
  detected: 'cuda' | 'rocm' | 'vulkan' | 'metal' | 'cpu' | undefined,
): ConcreteBackend[] {
  if (platform === 'darwin') return ['metal'];
  if (detected === 'cuda') return ['cuda', 'vulkan', 'cpu'];
  if (detected === 'rocm') return ['rocm', 'vulkan', 'cpu'];
  if (detected === 'vulkan') return ['vulkan', 'cpu'];
  if (detected === 'cpu') return ['cpu'];
  // Unknown / supervisor didn't populate — fall through to the full
  // PC set so the user isn't stuck.
  return ['cuda', 'rocm', 'vulkan', 'cpu'];
}

function backendOptionLabel(b: ConcreteBackend): string {
  if (b === 'cuda') return 'CUDA (Nvidia GPU)';
  if (b === 'rocm') return 'ROCm (AMD GPU)';
  if (b === 'vulkan') return 'Vulkan (any GPU)';
  if (b === 'metal') return 'Metal (Apple GPU)';
  return 'CPU only';
}

/** Why auto-detect runs Vulkan rather than ROCm on this AMD machine, in plain words. */
function rocmBlockerText(
  blocker: NonNullable<LlamaCppBackendHealthResponse['rocmBlocker']>,
): string {
  if (blocker.kind === 'no-device-access') {
    // A Linux package install's shared engine runs as `gezel`, not as you.
    const who = blocker.account ? `the "${blocker.account}" account` : 'your account';
    return `ROCm is not used: ${who} cannot open the AMD compute device (/dev/kfd). Add it to the "render" and "video" groups and restart to use ROCm. Vulkan runs meanwhile.`;
  }
  const kind = blocker.kind;
  if (kind === 'no-supported-gpu') {
    return 'ROCm is not used: this graphics card is not one the ROCm engine is built for, so the Vulkan engine runs it.';
  }
  return 'ROCm is not used: the ROCm engine could not start on this graphics card, so the Vulkan engine runs it.';
}

/**
 * Render the vendor portion of the auto-detect hint, e.g. "
 *   (machine supports: vulkan, AMD GPU detected)"
 * vs the bare "machine supports: vulkan" when the vendor is unknown.
 * Empty string when no vendor info is available so the parent line
 * just reads "machine supports: <backend>".
 */
function vendorSuffix(v: 'amd' | 'nvidia' | 'intel' | undefined): string {
  if (v === 'amd') return ', AMD GPU detected';
  if (v === 'nvidia') return ', Nvidia GPU detected';
  if (v === 'intel') return ', Intel GPU detected';
  return '';
}

/**
 * The supervisor sets `GEZEL_LLAMA_SERVER_BACKEND` once at process
 * start and never re-probes — config-change → env-var update only
 * happens on the next launch. We compare the user's current dropdown
 * intent against what's actually running and prompt for a restart on
 * any divergence.
 *
 * Crucially this fires for the **auto ← override** transition too, not
 * just override ← auto. The previous version only nudged when an
 * override was set, which left users who clicked "Auto-detect" to back
 * out of a pinned `cpu` thinking nothing happened (the supervisor's
 * env var was still `cpu` until restart).
 */
function needsRestart(
  config: ConfigResponse | null,
  health: HealthResponse | null | undefined,
  backendHealth?: LlamaCppBackendHealthResponse | null,
): boolean {
  if (!health?.llamaCppBackend) return false; // no signal yet, don't nag
  const currentlyRunning = health.llamaCppBackend;
  const override = config?.llamaCppBackendOverride;
  const pinned = Boolean(override && override !== 'auto');
  // What WOULD run if we restarted right now: the override if pinned,
  // otherwise whatever the hardware probe found.
  const wouldRun =
    override && override !== 'auto'
      ? override
      : (health.llamaCppDetectedBackend ?? currentlyRunning);
  // Likewise a CUDA build the driver cannot run: auto-detect passes it over
  // on every launch until a restart or driver update, which its own notice
  // asks for.
  if (!pinned && wouldRun === 'cuda' && backendHealth?.cudaBlocker) return false;
  // And a ROCm build with no code for this machine's GPU: auto-detect passes
  // it over for Vulkan on every launch, so a restart changes nothing.
  if (!pinned && wouldRun === 'rocm' && backendHealth?.rocmBlocker) return false;
  // A quarantined backend is detected but unusable, so it is NOT what
  // would run — resolution routes around it every launch. Without this,
  // a machine whose CUDA build crashes reads as permanently
  // "needs restart": detected=cuda, running=vulkan, restart changes
  // nothing, and the prompt never goes away. The quarantine gets its own
  // notice (system-notices.ts) that explains the real situation.
  if (health.llamaCppQuarantinedBackends?.includes(wouldRun)) return false;
  return wouldRun !== currentlyRunning;
}

/**
 * A build the engine switched off after it crashed while starting, with the
 * way back. Same form as the install-health notices in Settings → About: a
 * headline, the plain explanation, the raw reason behind a disclosure.
 */
function EngineQuarantineNotice({
  entry,
  running,
  lifting,
  disabled,
  error,
  onLift,
}: {
  entry: QuarantineEntry;
  running: string | undefined;
  lifting: boolean;
  disabled: boolean;
  error: string | undefined;
  onLift: () => void;
}) {
  const label = engineBackendLabel(entry.backend);
  const when = new Date(entry.at).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const crashed = entry.crashes
    ? `It crashed ${entry.crashes} times in a row while starting, most recently on ${when}`
    : `It crashed while starting on ${when}`;
  const instead =
    running && running !== entry.backend
      ? `, so Gezel is using ${engineBackendLabel(running)} instead. Local models still work, just more slowly.`
      : '. Gezel uses another backend the next time it starts.';
  return (
    <div
      className="settings-notice"
      data-testid={`llama-quarantine-${entry.backend}`}
      style={{ marginTop: '0.75rem' }}
    >
      <strong>{label} is switched off on this machine.</strong>
      <span>
        {crashed}
        {instead} If you have updated your graphics driver or restarted your computer since then,
        try it again. Gezel switches it off again only if it keeps failing to start.
      </span>
      <details>
        <summary>Technical details</summary>
        <p>
          {entry.reason} ({entry.signal})
        </p>
      </details>
      <div className="new-row" style={{ marginTop: '0.5rem' }}>
        <button type="button" disabled={disabled} onClick={onLift}>
          {lifting ? 'Turning it back on…' : `Try ${label} again`}
        </button>
      </div>
      {error && (
        <p className="error" style={{ marginTop: '0.5rem' }}>
          Could not turn {label} back on: {error}
        </p>
      )}
    </div>
  );
}

/**
 * Dedicated tab for llama.cpp — mirrors OllamaSettings in
 * structure but the knob set is much smaller: most of the
 * complexity Ollama surfaces (num_ctx, three separate timeouts,
 * think mode) doesn't apply here. The main event is the model
 * install/list/delete manager; the advanced section lets users
 * override the auto-detected supervisor with an external
 * llama-server URL for dev / LAN scenarios.
 */
export function LlamaCppSettings({ config, onConfigChanged, health, title }: Props) {
  const [baseUrlDraft, setBaseUrlDraft] = useState(config?.llamaCppBaseUrl ?? '');
  const [modelPathDraft, setModelPathDraft] = useState(config?.llamaCppModelPath ?? '');
  const [nCpuFfnDraft, setNCpuFfnDraft] = useState(
    config?.llamaCppNCpuFfn === undefined ? '' : String(config.llamaCppNCpuFfn),
  );
  const [installed, setInstalled] = useState<LlamaCppInstalledModel[]>([]);
  const workerModelId = config?.defaultModel?.['llama-cpp'] ?? null;
  // With no default chosen and one model installed, that model is the one chats use.
  const workerModel =
    installed.find((model) => model.id === workerModelId) ??
    (installed.length === 1 ? installed[0] : undefined);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [contextSizing, setContextSizing] = useState<LlamaCppContextSizing>('adaptive');
  const [contextSizingLoading, setContextSizingLoading] = useState(true);
  const [quarantine, setQuarantine] = useState<LlamaCppQuarantineResponse | null>(null);
  const [backendHealth, setBackendHealth] = useState<LlamaCppBackendHealthResponse | null>(null);
  const [lifting, setLifting] = useState<QuarantineEntry['backend'] | null>(null);
  const [liftResult, setLiftResult] = useState<{
    backend: QuarantineEntry['backend'];
    error?: string;
  } | null>(null);
  const savingResetTimer = useRef<number | null>(null);
  const mounted = useRef(true);

  const clearSavingReset = useCallback(() => {
    if (savingResetTimer.current === null) return;
    window.clearTimeout(savingResetTimer.current);
    savingResetTimer.current = null;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearSavingReset();
    };
  }, [clearSavingReset]);

  const showSavingState = useCallback(
    (state: 'idle' | 'saving') => {
      if (!mounted.current) return;
      clearSavingReset();
      setSaving(state);
    },
    [clearSavingReset],
  );

  const showSavedState = useCallback(() => {
    if (!mounted.current) return;
    clearSavingReset();
    setSaving('saved');
    savingResetTimer.current = window.setTimeout(() => {
      savingResetTimer.current = null;
      if (mounted.current) setSaving('idle');
    }, 1200);
  }, [clearSavingReset]);

  useEffect(() => {
    setBaseUrlDraft(config?.llamaCppBaseUrl ?? '');
  }, [config?.llamaCppBaseUrl]);
  useEffect(() => {
    setModelPathDraft(config?.llamaCppModelPath ?? '');
  }, [config?.llamaCppModelPath]);
  useEffect(() => {
    setNCpuFfnDraft(config?.llamaCppNCpuFfn === undefined ? '' : String(config.llamaCppNCpuFfn));
  }, [config?.llamaCppNCpuFfn]);

  const refreshInstalled = useCallback(async () => {
    try {
      const res = await api.listLlamaCppModels();
      setInstalled(res.models);
    } catch {
      /* ignore — the model-manager panel below surfaces its own errors */
    }
  }, []);

  useEffect(() => {
    void refreshInstalled();
  }, [refreshInstalled]);

  useEffect(() => {
    let cancelled = false;
    void api
      .getLlamaCppContextSizing()
      .then((response) => {
        if (!cancelled) setContextSizing(response.policy);
      })
      .catch(() => {
        /* Keep the safe/default Adaptive choice when the engine is unavailable. */
      })
      .finally(() => {
        if (!cancelled) setContextSizingLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api
      .getLlamaCppQuarantine()
      .then((response) => {
        if (!cancelled) setQuarantine(response);
      })
      .catch(() => {
        /* An engine owner that predates the route reports nothing switched off. */
      });
    void api
      .getLlamaCppBackendHealth()
      .then((response) => {
        if (!cancelled) setBackendHealth(response);
      })
      .catch(() => {
        /* An engine owner that predates the route reports nothing wrong. */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const liftQuarantine = useCallback(async (backend: QuarantineEntry['backend']) => {
    setLifting(backend);
    setLiftResult(null);
    try {
      const next = await api.clearLlamaCppQuarantine(backend);
      if (!mounted.current) return;
      setQuarantine(next);
      setLiftResult({ backend });
    } catch (err) {
      if (!mounted.current) return;
      setLiftResult({ backend, error: err instanceof Error ? err.message : String(err) });
    } finally {
      if (mounted.current) setLifting(null);
    }
  }, []);

  const saveBaseUrl = useCallback(async () => {
    const trimmed = baseUrlDraft.trim();
    showSavingState('saving');
    try {
      const next = await api.updateConfig({
        llamaCppBaseUrl: trimmed === '' ? null : trimmed,
      });
      if (!mounted.current) return;
      onConfigChanged(next);
      showSavedState();
    } catch {
      showSavingState('idle');
    }
  }, [baseUrlDraft, onConfigChanged, showSavedState, showSavingState]);

  const saveBackendOverride = useCallback(
    async (value: BackendOverride) => {
      showSavingState('saving');
      try {
        const next = await api.updateConfig({
          // 'auto' clears the override (returns to auto-detect). Send null,
          // not undefined: undefined is stripped by JSON.stringify and the
          // store only clears a field on explicit null.
          llamaCppBackendOverride: value === 'auto' ? null : value,
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveContextSizing = useCallback(
    async (policy: LlamaCppContextSizing) => {
      showSavingState('saving');
      try {
        const updated = await api.updateLlamaCppContextSizing(policy);
        if (!mounted.current) return;
        setContextSizing(updated.policy);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [showSavedState, showSavingState],
  );

  const saveModelPath = useCallback(async () => {
    const trimmed = modelPathDraft.trim();
    showSavingState('saving');
    try {
      const next = await api.updateConfig({
        llamaCppModelPath: trimmed === '' ? null : trimmed,
      });
      if (!mounted.current) return;
      onConfigChanged(next);
      showSavedState();
    } catch {
      showSavingState('idle');
    }
  }, [modelPathDraft, onConfigChanged, showSavedState, showSavingState]);

  const saveKvCacheType = useCallback(
    async (value: KvCacheType) => {
      showSavingState('saving');
      try {
        const next = await api.updateConfig({
          // q8_0 is the default — clear the override when it's selected so
          // we don't pin a value that just tracks the default. Send null,
          // not undefined: undefined is stripped by JSON.stringify and the
          // store only clears a field on explicit null.
          llamaCppKvCacheType: value === 'q8_0' ? null : value,
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveFlashAttn = useCallback(
    async (value: FlashAttnMode) => {
      showSavingState('saving');
      try {
        const next = await api.updateConfig({
          // 'auto' is the server default — clear the override so we don't
          // pin a value that just tracks the default. Send null, not
          // undefined (see saveKvCacheType).
          llamaCppFlashAttn: value === 'auto' ? null : value,
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveCpuMoe = useCallback(
    async (value: TriState) => {
      showSavingState('saving');
      try {
        // Auto (null) clears the override → the launch-time offload planner
        // decides. On (true) forces --cpu-moe; Off (false) forces experts
        // onto the GPU and suppresses the planner's partial offload too.
        const next = await api.updateConfig({
          llamaCppCpuMoe: value === 'auto' ? null : value === 'on',
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveNCpuFfn = useCallback(async () => {
    const trimmed = nCpuFfnDraft.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 0)) return;
    showSavingState('saving');
    try {
      const next = await api.updateConfig({ llamaCppNCpuFfn: parsed });
      if (!mounted.current) return;
      onConfigChanged(next);
      showSavedState();
    } catch {
      showSavingState('idle');
    }
  }, [nCpuFfnDraft, onConfigChanged, showSavedState, showSavingState]);

  const saveLoadMode = useCallback(
    async (value: LoadMode) => {
      showSavingState('saving');
      try {
        const next = await api.updateConfig({
          llamaCppLoadMode: value === 'auto' ? null : value,
          // Replace the deprecated setting so selecting Auto really means Auto.
          llamaCppMlock: null,
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveLazyMode = useCallback(
    async (value: LazyMode) => {
      showSavingState('saving');
      try {
        const next = await api.updateConfig({
          llamaCppLazyMode: value === 'auto' ? null : value,
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveReasoningPreserve = useCallback(
    async (enabled: boolean) => {
      showSavingState('saving');
      try {
        const next = await api.updateConfig({
          // Off is the Gezel default; clear the override instead of pinning it.
          llamaCppReasoningPreserve: enabled ? true : null,
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveSwaFull = useCallback(
    async (value: TriState) => {
      showSavingState('saving');
      try {
        // Auto (null) clears the override → the model's catalog entry
        // decides, windowed when it is silent. On/Off force the flag.
        const next = await api.updateConfig({
          llamaCppSwaFull: value === 'auto' ? null : value === 'on',
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveSpecType = useCallback(
    async (value: SpecType | 'auto') => {
      showSavingState('saving');
      try {
        const next = await api.updateConfig({
          // Unset is capability-gated Auto: MTP when the installed GGUF
          // confirms a compatible head, off otherwise. `none` must remain an
          // explicit value or it would silently re-enable MTP.
          llamaCppSpecType: value === 'auto' ? null : value,
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveDraftSampling = useCallback(
    async (value: DraftSampling | 'auto') => {
      showSavingState('saving');
      try {
        const next = await api.updateConfig({
          // Auto (null) leaves it to the model's catalog entry, and to the
          // engine's greedy default when the entry is silent.
          llamaCppSpecDraftSampling: value === 'auto' ? null : value,
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [onConfigChanged, showSavedState, showSavingState],
  );

  const saveDefaultModel = useCallback(
    async (value: string | undefined) => {
      showSavingState('saving');
      try {
        const next = await api.updateConfig({
          defaultModel: {
            ...config?.defaultModel,
            'llama-cpp': value ?? undefined,
          },
        });
        if (!mounted.current) return;
        onConfigChanged(next);
        showSavedState();
      } catch {
        showSavingState('idle');
      }
    },
    [config?.defaultModel, onConfigChanged, showSavedState, showSavingState],
  );

  const currentDefault = config?.defaultModel?.['llama-cpp'];
  const hasExternalBaseUrl = Boolean(config?.llamaCppBaseUrl);
  // A pinned backend launches as pinned and is never routed around, so a
  // quarantine entry changes nothing while the pin stands.
  const pinnedBackend =
    config?.llamaCppBackendOverride !== undefined && config.llamaCppBackendOverride !== 'auto';
  const quarantined = pinnedBackend || hasExternalBaseUrl ? [] : (quarantine?.entries ?? []);
  // An external engine is not one this machine launches, so neither notice
  // would describe it.
  const gpuNotice = hasExternalBaseUrl
    ? null
    : engineGpuNotice({
        health: backendHealth,
        ...(health?.platform ? { platform: health.platform } : {}),
      });
  const outOfMemoryNotice = hasExternalBaseUrl
    ? null
    : engineOutOfMemoryNotice({ health: backendHealth });
  const runtimeNotice = hasExternalBaseUrl ? null : engineRuntimeNotice({ health: backendHealth });

  return (
    <div>
      <section style={{ marginBottom: '2rem' }}>
        <h3>{title ?? localEngineSettingsLabel('llama-cpp', health?.platform)}</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Run AI models directly on this device using the llama.cpp engine, making the best use of
          the hardware you already have. Your conversations stay on your computer — no account to
          set up, no data sent to the cloud.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <span className="muted small">Status:</span>
          <span className="gz-status-pill">
            {workerModel
              ? 'Model installed'
              : installed.length
                ? 'Choose a model'
                : 'No model installed'}
          </span>
          {hasExternalBaseUrl && (
            <span
              className="gz-status-pill gz-status-pill--warn"
              title={`Using an external engine at: ${config?.llamaCppBaseUrl}`}
            >
              using external engine
            </span>
          )}
          {saving === 'saved' && <span className="muted small">saved ✓</span>}
        </div>
        {quarantined.map((entry) => (
          <EngineQuarantineNotice
            key={entry.backend}
            entry={entry}
            running={quarantine?.running ?? health?.llamaCppBackend}
            lifting={lifting === entry.backend}
            disabled={lifting !== null}
            error={liftResult?.backend === entry.backend ? liftResult.error : undefined}
            onLift={() => void liftQuarantine(entry.backend)}
          />
        ))}
        {liftResult && !liftResult.error && (
          <output className="muted small" style={{ display: 'block', marginTop: '0.75rem' }}>
            {engineBackendLabel(liftResult.backend)} is back on. Gezel tries it the next time it
            starts a model, and switches it off again only if it keeps failing to start.
          </output>
        )}
        {[runtimeNotice, gpuNotice, outOfMemoryNotice].map(
          (notice) =>
            notice && (
              <SystemNoticeNote key={notice.id} notice={notice} style={{ marginTop: '0.75rem' }} />
            ),
        )}
      </section>

      {installed.length > 1 && (
        <section style={{ marginBottom: '2rem' }}>
          <h4>Default model</h4>
          <p className="muted small" style={{ marginTop: 0 }}>
            Which local model new chat sessions use when a crew member doesn't pin one.
          </p>
          <div className="new-row" style={{ marginTop: '0.5rem' }}>
            <select
              value={currentDefault ?? ''}
              onChange={(e) => void saveDefaultModel(e.target.value || undefined)}
            >
              <option value="">First local model</option>
              {installed.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.id})
                </option>
              ))}
            </select>
          </div>
        </section>
      )}

      <section style={{ marginBottom: '2rem' }}>
        <h4>Models</h4>
        <LlamaCppModelManager
          key={contextSizing}
          onModelsChanged={refreshInstalled}
          backend={health?.llamaCppBackend}
        />
      </section>

      <EngineBudgetStrip provider="llama-cpp">
        <ParallelWorkersPicker
          provider="llama-cpp"
          model={workerModel}
          config={config}
          onConfigChanged={onConfigChanged}
          onSaved={() => void refreshInstalled()}
        />
      </EngineBudgetStrip>

      <MachineHealthSettings
        config={config}
        onConfigChanged={onConfigChanged}
        platform={window.__GEZEL__?.platform ?? health?.platform}
      />

      <details className="llama-advanced-settings">
        <summary className="llama-advanced-summary">
          <span className="llama-advanced-caret" aria-hidden="true">
            &rsaquo;
          </span>
          <h4>Advanced</h4>
        </summary>
        <p className="muted small" style={{ marginTop: '0.75rem' }}>
          Tune how the managed on-device engine starts, or override how Gezel connects to it. Most
          users don't need any of these — the supervised engine handles everything. Set them only
          when you need a different context policy, are running your own engine process, point at a
          weights file that isn't in the catalog, or downgrade the accelerator.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label htmlFor="llama-cpp-context-sizing" className="muted" style={ADVANCED_LABEL_STYLE}>
            Context sizing
          </label>
          <select
            id="llama-cpp-context-sizing"
            value={contextSizing}
            disabled={contextSizingLoading || saving === 'saving' || hasExternalBaseUrl}
            onChange={(e) => void saveContextSizing(e.target.value as LlamaCppContextSizing)}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="adaptive">Adaptive (recommended)</option>
            <option value="model-max">Model maximum (strict)</option>
          </select>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          <em>Adaptive</em> starts from model tuning (64K by default), reduces concurrency before it
          shortens a larger tuned window, and grows the window toward the model's maximum when fast
          memory has room to spare — consolidating down to two concurrent chats when that buys a
          meaningfully longer window, never fewer. On a computer with no graphics card and 24 GB of
          memory or less, it stops at 64K so your other apps keep their room. Each model can also be
          pinned to a specific size from its row in the list below. <em>Model maximum</em> requests
          the model's full advertised window; if one engine slot cannot hold it safely, the model
          will not start. This is a machine-wide managed-engine setting. Changing it restarts idle
          local engines right away; a model that is mid-conversation finishes its current turn
          first.
          {hasExternalBaseUrl ? ' External engine URLs manage their own context size.' : ''}
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label htmlFor="llama-cpp-engine-backend" className="muted" style={ADVANCED_LABEL_STYLE}>
            Engine backend
          </label>
          <select
            id="llama-cpp-engine-backend"
            value={config?.llamaCppBackendOverride ?? 'auto'}
            onChange={(e) => void saveBackendOverride(e.target.value as BackendOverride)}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="auto">
              Auto-detect
              {health?.llamaCppDetectedBackend
                ? ` (machine supports: ${health.llamaCppDetectedBackend}${vendorSuffix(health.llamaCppDetectedVendor)})`
                : ''}
            </option>
            {availableBackendOptions(health?.platform, health?.llamaCppDetectedBackend).map((b) => (
              <option key={b} value={b}>
                {backendOptionLabel(b)}
              </option>
            ))}
          </select>
          <span className="muted" style={{ fontSize: 'var(--text-sm)' }}>
            {needsRestart(config, health, backendHealth) ? 'Restart the app to apply' : ''}
          </span>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          Auto-detect picks the fastest backend your machine supports; the other options are
          downgrades you can pin if the faster path is misbehaving. Switching <em>back</em> to
          Auto-detect from a pinned override also requires a restart.
        </p>
        {backendHealth?.rocmBlocker ? (
          <p
            className="muted small"
            style={{ marginTop: '0.25rem', marginLeft: '10rem' }}
            title={backendHealth.rocmBlocker.detail}
          >
            {rocmBlockerText(backendHealth.rocmBlocker)}
          </p>
        ) : null}

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            KV cache quantization
          </label>
          <select
            value={config?.llamaCppKvCacheType ?? 'q8_0'}
            onChange={(e) => void saveKvCacheType(e.target.value as KvCacheType)}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="f16">f16 — full precision (most memory)</option>
            <option value="q8_0">q8_0 — balanced (default)</option>
            <option value="q4_0">q4_0 — smallest (most savings)</option>
          </select>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          Sets <code>--cache-type-k</code> / <code>--cache-type-v</code> for llama-server.
          Quantizing the KV cache frees RAM for longer contexts and more concurrent sessions: q8_0
          is near-lossless at ~50% savings vs. f16, while q4_0 saves the most but can dent quality
          on attention-sensitive models. Takes effect the next time the engine starts — restart the
          app to apply now.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            Flash attention
          </label>
          <select
            value={
              typeof config?.llamaCppFlashAttn === 'string'
                ? config.llamaCppFlashAttn
                : config?.llamaCppFlashAttn === true
                  ? 'on'
                  : 'auto'
            }
            onChange={(e) => void saveFlashAttn(e.target.value as FlashAttnMode)}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="auto">Auto (recommended)</option>
            <option value="on">On</option>
            <option value="off">Off</option>
          </select>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          Faster attention on modern GPUs, and effectively required for the fast path under a
          quantized KV cache (the default). Auto lets llama-server decide; the engine forces it on
          when the KV cache is quantized. Takes effect the next time the engine starts.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            Speculative decoding
          </label>
          <select
            value={config?.llamaCppSpecType ?? 'auto'}
            onChange={(e) => void saveSpecType(e.target.value as SpecType | 'auto')}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="auto">Auto — the model's own setting (recommended)</option>
            <option value="none">Off</option>
            <option value="ngram-mod">N-gram lookup (no draft model)</option>
            <option value="draft-mtp">Model MTP head (force when compatible)</option>
          </select>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          Drafts several tokens per step and verifies them against the target model. <em>Auto</em>{' '}
          uses a separate draft model where this model has one tested on your graphics hardware, MTP
          when the installed weights confirm a compatible prediction head, and otherwise stays off.{' '}
          <em>N-gram</em> needs no extra model and helps most on repetitive or structured output.
          Takes effect the next time the engine starts.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label
            htmlFor="llama-cpp-spec-draft-sampling"
            className="muted"
            style={ADVANCED_LABEL_STYLE}
          >
            Draft sampling
          </label>
          <select
            id="llama-cpp-spec-draft-sampling"
            aria-describedby="llama-cpp-spec-draft-sampling-hint"
            value={config?.llamaCppSpecDraftSampling ?? 'auto'}
            onChange={(e) => void saveDraftSampling(e.target.value as DraftSampling | 'auto')}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="auto">Auto — the model's own setting (recommended)</option>
            <option value="greedy">Greedy</option>
            <option value="probabilistic">Probabilistic (experimental)</option>
          </select>
        </div>
        <p
          id="llama-cpp-spec-draft-sampling-hint"
          className="muted small"
          style={{ marginTop: '0.25rem', marginLeft: '10rem' }}
        >
          Used with compatible model prediction heads or separate draft models. <em>Auto</em> uses
          the model's own setting, and greedy when it has none. Probabilistic mode can improve speed
          depending on the model and task. Takes effect the next time the engine starts.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            Reasoning history
          </label>
          <select
            value={config?.llamaCppReasoningPreserve === true ? 'on' : 'off'}
            onChange={(e) => void saveReasoningPreserve(e.target.value === 'on')}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="off">Don't retain private reasoning (default)</option>
            <option value="on">Retain across turns</option>
          </select>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          Replays a model's private reasoning into later turns when its chat template supports it.
          This can improve continuity in long tool loops, but consumes more context and can make a
          model cling to an earlier approach. Gezel explicitly keeps both the engine template and
          replay policy in sync. Takes effect the next time the engine starts.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label htmlFor="llama-cpp-n-cpu-ffn" className="muted" style={ADVANCED_LABEL_STYLE}>
            Dense FFN offload
          </label>
          <input
            id="llama-cpp-n-cpu-ffn"
            type="number"
            min={0}
            step={1}
            placeholder="Auto"
            value={nCpuFfnDraft}
            onChange={(e) => setNCpuFfnDraft(e.target.value)}
            style={{ flex: 1, maxWidth: '20rem' }}
          />
          <button
            type="button"
            disabled={
              saving === 'saving' ||
              !/^(?:|0|[1-9]\d*)$/.test(nCpuFfnDraft.trim()) ||
              nCpuFfnDraft.trim() ===
                (config?.llamaCppNCpuFfn === undefined ? '' : String(config.llamaCppNCpuFfn))
            }
            onClick={() => void saveNCpuFfn()}
          >
            Save
          </button>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          Leave blank for Auto: when a dense model narrowly exceeds discrete GPU memory, Gezel keeps
          attention on the GPU and moves only the smallest useful prefix of feed-forward layers to
          safe system RAM. This avoids the larger speed loss of moving whole layers. Enter 0 to
          disable the planner, or a positive layer count to pin <code>--n-cpu-ffn</code>. Takes
          effect the next time the engine starts.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            MoE expert offload
          </label>
          <select
            value={triStateValue(config?.llamaCppCpuMoe)}
            onChange={(e) => void saveCpuMoe(e.target.value as TriState)}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="auto">Auto — detect when offload is needed (default)</option>
            <option value="on">On — always offload experts (--cpu-moe)</option>
            <option value="off">Off — keep experts on the GPU</option>
          </select>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          For big Mixture-of-Experts models on a small GPU: run attention on the GPU while streaming
          the sparse expert weights from system RAM — lets a model that wouldn't fit in VRAM run
          anyway. <em>Auto</em> turns this on only for a MoE model that won't fit in VRAM (and sizes
          a partial split when it can), and leaves dense models and UMA machines alone. Takes effect
          the next time the engine starts.
        </p>
        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            Full SWA cache
          </label>
          <select
            value={triStateValue(config?.llamaCppSwaFull)}
            onChange={(e) => void saveSwaFull(e.target.value as TriState)}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="auto">Auto — windowed unless the model asks for full</option>
            <option value="on">On — always full cache (--swa-full)</option>
            <option value="off">Off — memory-efficient windowed cache</option>
          </select>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          For sliding-window models (the Gemma family): retain old KV entries that the
          memory-efficient windowed cache normally discards. This enables prompt reuse across turns,
          but its memory cost grows with context, and replies usually come more slowly because every
          token reads the larger cache. <em>Auto</em> keeps the windowed cache unless the
          model&apos;s catalog entry asks for the full one. Takes effect the next time the engine
          starts.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            Model loading
          </label>
          <select
            value={config?.llamaCppLoadMode ?? (config?.llamaCppMlock ? 'mlock' : 'auto')}
            onChange={(e) => void saveLoadMode(e.target.value as LoadMode)}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="auto">Auto (recommended)</option>
            <option value="mmap">Memory mapped</option>
            <option value="none">Read into memory</option>
            <option value="mlock">Locked in memory</option>
            <option value="mmap+mlock">Memory mapped + locked</option>
            <option value="dio">Direct I/O</option>
          </select>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          Controls how model files enter memory. Auto normally uses memory mapping and is the best
          general choice. When part of a model has to stay in system RAM because the graphics card
          is too small, Auto reads that part into memory the card can copy from directly, which
          reads long prompts several times faster, provided enough RAM is free. Locked modes resist
          swapping but hold RAM away from other apps; Direct I/O is for storage and platform
          troubleshooting. Existing <code>llamaCppMlock</code> settings are translated to the new
          v0.4.0 load mode without a deprecation warning.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            Lazy tensor loading
          </label>
          <select
            value={config?.llamaCppLazyMode ?? 'auto'}
            onChange={(e) => void saveLazyMode(e.target.value as LazyMode)}
            style={{ flex: 1, maxWidth: '20rem' }}
          >
            <option value="auto">Auto — tensors above 4 GiB (recommended)</option>
            <option value="on">On — always load eligible rows on demand</option>
            <option value="off">Off — keep eligible tensors resident</option>
          </select>
        </div>
        <p className="muted small" style={{ marginTop: '0.25rem', marginLeft: '10rem' }}>
          Loads rows from very large eligible tensors only when they are used. Auto follows
          llama.cpp's 4 GiB threshold; this is what lets models such as Qwen 3.8 Flash Next leave
          their large engram embedding table on fast storage instead of holding all of it in RAM.
          Forcing On can cut resident memory for smaller eligible embeddings but trades decode speed
          for storage reads. The engine memory-maps lazy ranges independently of the general loading
          choice above. Takes effect the next time the engine starts.
        </p>
        <p className="muted small" style={{ marginTop: '0.5rem', marginLeft: '10rem' }}>
          More engine flags (an explicit GPU-layer count, partial expert split, prompt-reuse size,
          threads, and a raw-flag escape hatch) live in <code>config.json</code> under the{' '}
          <code>llamaCpp*</code> keys.
        </p>

        <div className="new-row" style={{ marginTop: '0.75rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            External engine URL
          </label>
          <input
            type="text"
            placeholder="e.g. http://127.0.0.1:9931  (leave blank to use the supervised engine)"
            aria-label="External engine URL"
            value={baseUrlDraft}
            onChange={(e) => setBaseUrlDraft(e.target.value)}
            style={{ flex: 1 }}
          />
          <button
            type="button"
            disabled={saving === 'saving' || baseUrlDraft === (config?.llamaCppBaseUrl ?? '')}
            onClick={() => void saveBaseUrl()}
          >
            Save
          </button>
        </div>

        <div className="new-row" style={{ marginTop: '0.5rem', alignItems: 'center' }}>
          <label className="muted" style={ADVANCED_LABEL_STYLE}>
            Override model path
          </label>
          <input
            type="text"
            placeholder="Absolute path to a .gguf file (overrides the local-models default)"
            aria-label="Override model path"
            value={modelPathDraft}
            onChange={(e) => setModelPathDraft(e.target.value)}
            style={{ flex: 1 }}
          />
          <button
            type="button"
            disabled={saving === 'saving' || modelPathDraft === (config?.llamaCppModelPath ?? '')}
            onClick={() => void saveModelPath()}
          >
            Save
          </button>
        </div>

        <div style={{ marginTop: '1.5rem' }}>
          <EngineClonePicker
            provider="llama-cpp"
            modelId={workerModel?.id ?? workerModelId}
            modelName={workerModel?.name}
            modelBytes={workerModel?.weightsResidentBytes}
            config={config}
            onConfigChanged={onConfigChanged}
          />
        </div>

        <EngineLogViewer />
      </details>
    </div>
  );
}

/**
 * Tail the supervised llama-server's rolling log. Snapshot-only —
 * refresh button fetches the last ~4KB again. Useful for support
 * tickets ("what did the engine say when it died?") and for
 * developers iterating on the native binary. The log captures raw
 * stdout/stderr, so it's technical by design; copy reads that way.
 */
function EngineLogViewer() {
  const [state, setState] = useState<
    | { kind: 'idle' }
    | { kind: 'loading' }
    | { kind: 'loaded'; path: string | null; tail: string }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const res = await api.getLlamaCppLog(4096);
      setState({ kind: 'loaded', path: res.path, tail: res.tail });
    } catch (err) {
      setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  return (
    <details style={{ marginTop: '1rem' }}>
      <summary style={{ cursor: 'pointer', userSelect: 'none' }}>
        Engine log{' '}
        <span className="muted small">
          — technical output from llama-server. Useful for bug reports.
        </span>
      </summary>
      <div style={{ marginTop: '0.5rem' }}>
        <div className="new-row" style={{ alignItems: 'center', gap: '0.5rem' }}>
          <button
            type="button"
            className="secondary"
            onClick={() => void load()}
            disabled={state.kind === 'loading'}
          >
            Refresh
          </button>
          {state.kind === 'loaded' && state.path && (
            <span className="muted small" title={state.path}>
              {state.path}
            </span>
          )}
          {state.kind === 'loaded' && !state.path && (
            <span className="muted small">No supervised engine running.</span>
          )}
        </div>
        {state.kind === 'error' && (
          <div className="muted small" style={{ marginTop: '0.5rem', color: '#ff9b9b' }}>
            Couldn't load log: {state.message}
          </div>
        )}
        {state.kind === 'loaded' && state.tail && (
          <pre
            style={{
              marginTop: '0.5rem',
              padding: '0.5rem',
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: 4,
              maxHeight: '18rem',
              overflow: 'auto',
              fontSize: 'var(--text-2xs)',
              fontFamily:
                'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
            }}
          >
            {state.tail}
          </pre>
        )}
        {state.kind === 'loaded' && !state.tail && state.path && (
          <div className="muted small" style={{ marginTop: '0.5rem' }}>
            Log is empty. (Engine may not have started yet — try chatting on an on-device model
            first.)
          </div>
        )}
      </div>
    </details>
  );
}

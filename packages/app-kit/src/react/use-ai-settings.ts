/**
 * Everything AI settings need, without markup: the live status, preferences,
 * model listings, the shared download, and the actions behind every control.
 * `<AiSettings>` draws it; an app with its own design calls this and draws it
 * itself.
 *
 * Ported from the state and effects of DocBlocks' `AiSettingsControls`.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { isModelReady } from '../port/models.js';
import type {
  AiError,
  AiHost,
  AiModelDownloadInfo,
  AiModelInfo,
  AiPreferences,
  AiPreferencesPatch,
  AiStatus,
} from '../port/types.js';
import { useAiKit } from './context.js';
import {
  type ModelDownloadSession,
  type ModelDownloadSnapshot,
  modelDownloadsFor,
  useModelDownloadSnapshot,
} from './model-downloads.js';
import { useLiveAiStatus } from './use-ai-status.js';

export interface AiSettingsState {
  readonly host: AiHost;
  /** Null until the host first answers. */
  readonly status: AiStatus | null;
  /** Null until the host first answers. */
  readonly preferences: AiPreferences | null;
  /** The person's own Gezel is installed, so connecting to it is worth offering. */
  readonly providerInstalled: boolean;
  readonly ready: boolean;
  readonly enabled: boolean;
  /** A preference write is in flight. */
  readonly saving: boolean;
  /** A provider switch is in flight. */
  readonly busy: boolean;

  readonly models: readonly AiModelInfo[];
  /** The first listing has answered, so an empty one means "none", not "not yet". */
  readonly modelsLoaded: boolean;
  readonly defaultModel: AiModelInfo | null;
  /** The model the picker names: the chosen one, or the default it falls back to. */
  readonly modelInUse: AiModelInfo | null;
  readonly hasReadyModels: boolean;
  /** AI is on but no model of the person's own is ready: steer them to a download. */
  readonly needsOwnModel: boolean;

  /** The host can list and download models. */
  readonly canManageModels: boolean;
  readonly availableModels: readonly AiModelDownloadInfo[];
  readonly loadingAvailableModels: boolean;
  readonly showDownloads: boolean;
  readonly downloadModelId: string;
  /** The provider's one recommendation, offered while the person needs a model. */
  readonly recommendedDownload: AiModelDownloadInfo | null;
  readonly download: ModelDownloadSnapshot;
  readonly downloads: ModelDownloadSession;
  readonly installing: boolean;

  /** A failure worth showing that the status line does not already say. */
  readonly failureMessage: string | null;

  setEnabled(enabled: boolean): Promise<void>;
  setModel(model: string | null): Promise<void>;
  setPreferences(patch: AiPreferencesPatch): Promise<AiPreferences | null>;
  /** Connect the person's own Gezel. Call only from a gesture. */
  connect(): Promise<void>;
  /** Leave the person's own Gezel for the provider the app hosts. */
  switchToBuiltIn(): Promise<void>;
  /** Try the hosted provider again after an error. */
  retry(): Promise<void>;
  setShowDownloads(show: boolean | ((shown: boolean) => boolean)): void;
  setDownloadModelId(id: string): void;
  /** Download a model and make it the one in use once it is ready. */
  install(model: AiModelDownloadInfo): Promise<void>;
  /** Download the model chosen in the download picker. */
  installSelected(): Promise<void>;
  cancelDownload(): void;
}

export function useAiSettings(hostOverride?: AiHost): AiSettingsState {
  const kit = useAiKit();
  const host = hostOverride ?? kit.host;
  const { labels, holdAwake } = kit;
  const { status } = useLiveAiStatus(host);
  const [preferences, setPreferencesState] = useState<AiPreferences | null>(null);
  const [providerInstalled, setProviderInstalled] = useState(false);
  const [models, setModels] = useState<readonly AiModelInfo[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [availableModels, setAvailableModels] = useState<readonly AiModelDownloadInfo[]>([]);
  const [loadingAvailableModels, setLoadingAvailableModels] = useState(false);
  const [showDownloads, setShowDownloads] = useState(false);
  const [downloadModelId, setDownloadModelId] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<AiError | null>(null);
  const downloads = modelDownloadsFor(host);
  const download = useModelDownloadSnapshot(downloads);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    setProviderInstalled(false);
    setPreferencesState(null);
    void host.providerInstalled().then(
      (installed) => {
        if (mounted.current) setProviderInstalled(installed);
      },
      () => undefined,
    );
    void host.getPreferences().then(
      (initial) => {
        if (mounted.current) setPreferencesState(initial);
      },
      () => undefined,
    );
    return () => {
      mounted.current = false;
    };
  }, [host]);

  const ready = status?.kind === 'ready';
  const canManageModels = Boolean(host.availableModels && host.installModel);

  const refreshModels = useCallback(async () => {
    const result = await host.models();
    if (mounted.current && result.ok) {
      setModels(result.value);
      setModelsLoaded(true);
    }
  }, [host]);

  /**
   * Read the download catalog. Only a read the person asked for (opening the
   * picker) reports a failure; the read that looks for a recommendation runs
   * on its own, and its failure just means none is offered.
   */
  const refreshAvailableModels = useCallback(
    async (reportFailure: boolean) => {
      if (!host.availableModels) return;
      setLoadingAvailableModels(true);
      try {
        const result = await host.availableModels();
        if (!mounted.current) return;
        if (result.ok) {
          setAvailableModels(result.value);
          setDownloadModelId((current) =>
            result.value.some((model) => model.id === current)
              ? current
              : (result.value[0]?.id ?? ''),
          );
        } else if (reportFailure) {
          setFailure(result.error);
        }
      } finally {
        if (mounted.current) setLoadingAvailableModels(false);
      }
    },
    [host],
  );

  // A finished download (`download.completed`) changes the listing, so it reads it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: download.completed is the re-read trigger.
  useEffect(() => {
    if (!ready) {
      setModels([]);
      setModelsLoaded(false);
      setAvailableModels([]);
      setShowDownloads(false);
      return;
    }
    void refreshModels();
    void host.getPreferences().then(
      (next) => {
        if (mounted.current) setPreferencesState(next);
      },
      () => undefined,
    );
  }, [host, ready, refreshModels, download.completed]);

  const needsOwnModel =
    modelsLoaded && !models.some((model) => isModelReady(model) && model.system !== true);
  const installing = download.active !== null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: download.completed is the re-read trigger.
  useEffect(() => {
    if (ready && canManageModels && (showDownloads || installing || needsOwnModel)) {
      void refreshAvailableModels(showDownloads);
    }
  }, [
    ready,
    canManageModels,
    showDownloads,
    installing,
    needsOwnModel,
    refreshAvailableModels,
    download.completed,
  ]);

  const setPreferences = useCallback(
    async (patch: AiPreferencesPatch) => {
      try {
        const next = await host.setPreferences(patch);
        if (mounted.current) setPreferencesState(next);
        return next;
      } catch {
        return null;
      }
    },
    [host],
  );

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      const previous = preferences;
      setFailure(null);
      setSaving(true);
      // Keep the checkbox with the person's gesture while the write crosses the host.
      if (previous) setPreferencesState({ ...previous, enabled });
      try {
        const next = await host.setPreferences({ enabled });
        if (mounted.current) setPreferencesState(next);
      } catch {
        if (mounted.current && previous) setPreferencesState(previous);
      } finally {
        if (mounted.current) setSaving(false);
      }
    },
    [host, preferences],
  );

  const setModel = useCallback(
    async (model: string | null) => {
      await setPreferences({ model });
    },
    [setPreferences],
  );

  const connect = useCallback(async () => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await host.connect();
      // A cancelled attempt is one the person ended by switching AI off.
      if (mounted.current && !result.ok && result.error.code !== 'cancelled') {
        setFailure(result.error);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [host]);

  const switchToBuiltIn = useCallback(async () => {
    setBusy(true);
    setFailure(null);
    try {
      await host.disconnect();
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [host]);

  const retry = useCallback(async () => {
    setBusy(true);
    setFailure(null);
    try {
      await host.setPreferences({ enabled: true });
    } catch {
      // The status line reports what the retry found.
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [host]);

  const install = useCallback(
    async (model: AiModelDownloadInfo) => {
      if (!host.installModel) return;
      setFailure(null);
      await downloads.start(host, model, {
        onSuccess: async (installed) => {
          await host.setPreferences({ model: installed.id });
        },
        failureMessage: labels.downloadFailed,
        ...(holdAwake ? { holdAwake } : {}),
      });
    },
    [host, downloads, labels.downloadFailed, holdAwake],
  );

  const installSelected = useCallback(async () => {
    const selected = availableModels.find((model) => model.id === downloadModelId);
    if (selected) await install(selected);
  }, [availableModels, downloadModelId, install]);

  const defaultModel = models.find((model) => model.isDefault) ?? null;
  const modelInUse = preferences?.model
    ? (models.find((model) => model.id === preferences.model) ?? null)
    : defaultModel;
  const recommendedDownload = needsOwnModel
    ? (availableModels.find((model) => model.recommended) ?? null)
    : null;
  // The status line already carries an error status's message; repeat a
  // failed attempt's only when it adds something.
  const failureMessage =
    download.failure?.message ??
    (failure &&
    !(status?.kind === 'error' && status.error.message === failure.message) &&
    !(status?.kind === 'unavailable' && failure.code === 'provider-unavailable')
      ? failure.message
      : null);

  return {
    host,
    status,
    preferences,
    providerInstalled,
    ready,
    enabled: preferences?.enabled === true,
    saving,
    busy,
    models,
    modelsLoaded,
    defaultModel,
    modelInUse,
    hasReadyModels: models.some(isModelReady),
    needsOwnModel,
    canManageModels,
    availableModels,
    loadingAvailableModels,
    showDownloads,
    downloadModelId,
    recommendedDownload,
    download,
    downloads,
    installing,
    failureMessage,
    setEnabled,
    setModel,
    setPreferences,
    connect,
    switchToBuiltIn,
    retry,
    setShowDownloads,
    setDownloadModelId,
    install,
    installSelected,
    cancelDownload: downloads.cancel,
  };
}

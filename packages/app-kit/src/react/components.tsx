/**
 * Styled AI settings controls. Each takes the state from {@link useAiSettings}
 * so an app can place them in its own layout; {@link AiSettings} composes them
 * the way DocBlocks' Settings shows them.
 *
 * Classes are `gk-*`, styled by `@bendyline/gezel-app-kit/react/styles.css`
 * through `--gk-*` tokens.
 */

import { type ReactNode, useEffect, useId, useRef } from 'react';
import { isModelReady } from '../port/models.js';
import type { AiModelInfo } from '../port/types.js';
import { useAiKit } from './context.js';
import type { KitDialogProps } from './dialog.js';
import {
  type AiKitLabels,
  aiStatusSentence,
  downloadOptionLabel,
  formatDownloadSize,
  hasLowScore,
  modelOptionLabel,
  recommendedActionLabel,
} from './labels.js';
import type { ModelLibraryLabels } from './library-labels.js';
import { type ModelLibraryMode, ModelLibraryView } from './model-library.js';
import { type AiSettingsState, useAiSettings } from './use-ai-settings.js';

interface SettingsProps {
  readonly settings: AiSettingsState;
}

function LowScoreWarning({ labels }: { readonly labels: AiKitLabels }) {
  if (!labels.lowScoreWarning) return null;
  return <p className="gk-hint gk-hint--warning">{labels.lowScoreWarning.message}</p>;
}

/** The on/off switch, its explanation, the status line, a pending verification code, and failures. */
export function AiEnableControls({ settings }: SettingsProps) {
  const { labels } = useAiKit();
  const { status, preferences } = settings;
  if (!preferences || !status) return null;
  const code = status.kind === 'connecting' ? status.verificationCode : null;
  const sentence = aiStatusSentence(status, labels);
  return (
    <div className="gk-enable">
      <label className="gk-checkbox">
        <input
          type="checkbox"
          checked={settings.enabled}
          // Not locked while connecting: approval can take minutes, and
          // switching AI off must stay possible throughout.
          disabled={settings.saving}
          onChange={(event) => void settings.setEnabled(event.currentTarget.checked)}
        />
        {labels.enable}
      </label>
      <p className="gk-hint">{labels.enableHint(labels.appName)}</p>
      {settings.enabled && (
        <>
          <output className="gk-hint gk-status" aria-live="polite">
            {sentence}
          </output>
          {code && (
            <p className="gk-hint">
              {labels.verificationCode(labels.appName)} <strong className="gk-code">{code}</strong>
            </p>
          )}
          {settings.failureMessage && (
            <p className="gk-hint gk-hint--error" role="alert">
              {settings.failureMessage}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** The model in use, chosen from the ready models, with reasons for those not ready. */
export function ModelPicker({ settings }: SettingsProps) {
  const { labels } = useAiKit();
  const selectId = useId();
  const { preferences, models, defaultModel, hasReadyModels } = settings;
  if (!settings.ready || !preferences) return null;
  const unavailable = models.filter((model) => !isModelReady(model));
  const optionFor = (model: AiModelInfo) =>
    isModelReady(model)
      ? modelOptionLabel(model, labels)
      : `${model.label} (${labels.readiness(model.availability ?? 'unavailable')})`;
  return (
    <div className="gk-model-picker">
      <label className="gk-field" htmlFor={selectId}>
        <span className="gk-field-label">{labels.model}</span>
        <select
          id={selectId}
          className="gk-select"
          value={preferences.model ?? ''}
          disabled={!hasReadyModels || settings.installing}
          onChange={(event) => void settings.setModel(event.currentTarget.value || null)}
        >
          {hasReadyModels ? (
            <option value="">
              {labels.defaultModel(defaultModel ? modelOptionLabel(defaultModel, labels) : null)}
            </option>
          ) : (
            <option value="">
              {models.length ? labels.noModelsReady : labels.noModelsInstalled}
            </option>
          )}
          {preferences.model && !models.some((model) => model.id === preferences.model) && (
            <option value={preferences.model} disabled>
              {labels.previouslySelected}
            </option>
          )}
          {models.map((model) => (
            <option key={model.id} value={model.id} disabled={!isModelReady(model)}>
              {optionFor(model)}
            </option>
          ))}
        </select>
      </label>
      {hasReadyModels && hasLowScore(settings.modelInUse, labels) && (
        <LowScoreWarning labels={labels} />
      )}
      {unavailable.map((model) => (
        <p className="gk-hint" key={model.id}>
          {model.label}: {model.unavailableReason ?? labels.modelNotAvailable}
        </p>
      ))}
    </div>
  );
}

/**
 * Adding a model: the one-click recommendation while the person has none of
 * their own, the full catalog one click further, and the running download's
 * progress with a way to cancel it.
 */
export function ModelDownloads({ settings }: SettingsProps) {
  const { labels } = useAiKit();
  const cancelRef = useRef<HTMLButtonElement>(null);
  /** The recommendation's key unmounts as its download starts; focus follows to Cancel. */
  const focusCancelOnStart = useRef(false);
  const { download, installing, showDownloads, recommendedDownload } = settings;

  useEffect(() => {
    if (installing && focusCancelOnStart.current) cancelRef.current?.focus();
    focusCancelOnStart.current = false;
  }, [installing]);

  if (!settings.ready || !settings.canManageModels) return null;
  const progress = download.active?.progress ?? null;
  const options =
    download.active &&
    !settings.availableModels.some((model) => model.id === download.active?.item.id)
      ? [download.active.item, ...settings.availableModels]
      : settings.availableModels;
  const selected =
    download.active?.item ?? options.find((model) => model.id === settings.downloadModelId) ?? null;
  const offerRecommended = recommendedDownload !== null && !installing && !showDownloads;
  const selectedSize = selected ? formatDownloadSize(selected.downloadBytes) : null;
  const selectedDetail = selected?.docbench ? labels.measuredDetail(selected.docbench) : null;

  return (
    <div className="gk-model-downloads">
      <div className="gk-actions">
        {offerRecommended && (
          <button
            type="button"
            className="gk-button gk-button--primary"
            onClick={() => {
              focusCancelOnStart.current = true;
              void settings.install(recommendedDownload);
            }}
          >
            {recommendedActionLabel(recommendedDownload, labels)}
          </button>
        )}
        <button
          type="button"
          className="gk-button"
          disabled={installing}
          aria-expanded={showDownloads}
          onClick={() => settings.setShowDownloads((shown) => !shown)}
        >
          {showDownloads
            ? labels.hideDownloads
            : recommendedDownload
              ? labels.pickModel
              : labels.addModel}
        </button>
      </div>
      {offerRecommended && (
        <p className="gk-hint" title={recommendedDownload.fit?.detail}>
          {labels.recommendedHint(recommendedDownload)} {labels.downloadsContinue}
        </p>
      )}
      {offerRecommended && hasLowScore(recommendedDownload, labels) && (
        <LowScoreWarning labels={labels} />
      )}

      {showDownloads && (
        <div className="gk-download-picker">
          <p className="gk-hint">{labels.downloadsContinue}</p>
          {settings.loadingAvailableModels ? (
            <output className="gk-hint">{labels.lookingForModels}</output>
          ) : options.length === 0 ? (
            <p className="gk-hint">{labels.noDownloadableModels}</p>
          ) : (
            <>
              <label className="gk-field">
                <span className="gk-field-label">{labels.modelToDownload}</span>
                <select
                  className="gk-select"
                  value={download.active?.item.id ?? settings.downloadModelId}
                  disabled={installing}
                  onChange={(event) => settings.setDownloadModelId(event.currentTarget.value)}
                >
                  {options.map((model) => (
                    <option key={model.id} value={model.id}>
                      {downloadOptionLabel(model, labels)}
                    </option>
                  ))}
                </select>
              </label>
              {selected && (
                <p className="gk-hint" title={selected.fit?.detail}>
                  {selected.recommended ? labels.recommendedForDevice : labels.runsOnDevice}
                  {selectedSize ? ` · ${selectedSize}` : ''}
                  {selected.fit ? ` · ${selected.fit.label}` : ''}
                </p>
              )}
              {selectedDetail && <p className="gk-hint">{selectedDetail}</p>}
              {hasLowScore(selected, labels) && <LowScoreWarning labels={labels} />}
              <button
                type="button"
                className="gk-button gk-button--primary"
                disabled={!settings.downloadModelId || installing}
                onClick={() => void settings.installSelected()}
              >
                {installing ? labels.downloading : labels.downloadModel}
              </button>
            </>
          )}
        </div>
      )}

      {installing && (
        <output className="gk-download-progress">
          <progress
            max={100}
            value={progress?.percent ?? undefined}
            aria-label={labels.downloadProgress}
          />
          <button
            ref={cancelRef}
            type="button"
            className="gk-button"
            onClick={settings.cancelDownload}
          >
            {labels.cancelDownload}
          </button>
          <span>
            {progress?.message || labels.downloadingModel(download.active?.item.label ?? '')}
            {progress?.percent == null ? '' : ` (${Math.round(progress.percent)}%)`}
          </span>
          {!showDownloads && <span>{labels.downloadsContinue}</span>}
        </output>
      )}
    </div>
  );
}

/**
 * The one provider switch that applies: back to the hosted provider while the
 * person's own Gezel serves, to their Gezel while it is installed, or a retry
 * after an error.
 */
export function ProviderSwitch({ settings }: SettingsProps) {
  const { labels } = useAiKit();
  const { status } = settings;
  if (!settings.enabled || !status) return null;
  if (status.kind === 'ready' && status.provider.mode === 'installed') {
    return (
      <button
        type="button"
        className="gk-button"
        disabled={settings.busy}
        onClick={() => void settings.switchToBuiltIn()}
      >
        {labels.useBuiltIn}
      </button>
    );
  }
  if (status.kind === 'ready' && status.provider.mode === 'hosted' && settings.providerInstalled) {
    return (
      <button
        type="button"
        className="gk-button"
        disabled={settings.busy}
        onClick={() => void settings.connect()}
      >
        {labels.connectProvider(status.provider.name)}
      </button>
    );
  }
  if (status.kind === 'error' && status.retryable) {
    return (
      <button
        type="button"
        className="gk-button gk-button--primary"
        disabled={settings.busy}
        onClick={() => void settings.retry()}
      >
        {labels.retryBuiltIn}
      </button>
    );
  }
  return null;
}

export interface AiSettingsProps {
  /**
   * The app's own sections (knowledge catalogs, image models, …), shown
   * while AI is ready, between the model controls and the provider switch.
   * A function receives the settings state.
   */
  readonly children?: ReactNode | ((settings: AiSettingsState) => ReactNode);
  /** Draw as this element instead of a `<fieldset>` with a legend. */
  readonly bare?: boolean;
  /**
   * Show the models that are here as a list, with an Add model dialog, where
   * the host has a `library`. `simple` hides engines and quantizations.
   * Without it, models are chosen and added in two pickers.
   */
  readonly models?: ModelLibraryMode;
  readonly modelLabels?: Partial<ModelLibraryLabels>;
  /** Draws the Add model dialog with the app's own. */
  readonly renderDialog?: (props: KitDialogProps) => ReactNode;
}

/** The whole AI section of an app's Settings. */
export function AiSettings({
  children,
  bare = false,
  models,
  modelLabels,
  renderDialog,
}: AiSettingsProps) {
  const { labels } = useAiKit();
  const settings = useAiSettings();
  if (!settings.preferences || !settings.status) return null;
  const { library } = settings.host;
  const body = (
    <>
      <AiEnableControls settings={settings} />
      {settings.enabled && (
        <>
          {models && library ? (
            settings.ready && (
              <ModelLibraryView
                library={library}
                mode={models}
                chosenId={settings.modelInUse?.id ?? null}
                onChoose={(model) => void settings.setModel(model?.id ?? null)}
                {...(modelLabels ? { labels: modelLabels } : {})}
                {...(renderDialog ? { renderDialog } : {})}
              />
            )
          ) : (
            <>
              <ModelPicker settings={settings} />
              <ModelDownloads settings={settings} />
            </>
          )}
          {settings.ready && (typeof children === 'function' ? children(settings) : children)}
          <ProviderSwitch settings={settings} />
        </>
      )}
    </>
  );
  if (bare) return <div className="gk-settings">{body}</div>;
  return (
    <fieldset className="gk-settings">
      <legend className="gk-legend">{labels.legend}</legend>
      {body}
    </fieldset>
  );
}

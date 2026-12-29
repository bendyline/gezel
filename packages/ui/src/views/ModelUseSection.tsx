import type { ProviderName } from '@bendyline/gezel';
import type { ConfigResponse } from '@bendyline/gezel-client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { ModelPicker } from '../components/ModelPicker.js';
import { SettingField, SettingsSection } from '../components/SettingsSection.js';
import { onRadioKeyDown } from '../primitives/radio-keyboard.js';

export type ModelRoutingSetting = 'off' | 'efficiency';

const CHOICES: ReadonlyArray<{ id: ModelRoutingSetting; label: string; description: string }> = [
  {
    id: 'off',
    label: 'Full power',
    description: 'Everything runs on your Default model.',
  },
  {
    id: 'efficiency',
    label: 'Efficiency',
    description:
      'Your Default model does the real work. Steps and chores marked as light run on a lighter model, and go back to the Default model if their check fails.',
  },
];

/** Providers Efficiency mode has a lighter model for. */
const EFFICIENCY_PROVIDERS: ReadonlySet<ProviderName> = new Set<ProviderName>([
  'llama-cpp',
  'mlx',
  'anthropic',
  'anthropic-cli',
  'openai',
  'codex-cli',
  'copilot',
  'openrouter',
]);

function choiceFor(setting: ModelRoutingSetting): (typeof CHOICES)[number] {
  return (
    CHOICES.find((choice) => choice.id === setting) ?? (CHOICES[0] as (typeof CHOICES)[number])
  );
}

/**
 * Settings → Artificial intelligence → "Model use". A described keys-in-trays
 * radiogroup (docs/ux.md) over `config.modelRouting`, plus the lighter model
 * Efficiency uses for the current provider (`config.efficientModel`). The
 * rules live in core model-efficiency.ts and docs/model-fitness.md. Like
 * generalist mode, a change reaches new work only.
 */
export function ModelUseSection(props: {
  config: ConfigResponse | null;
  provider: ProviderName;
  onSaved: (config: ConfigResponse) => void;
  setStatus: (status: string) => void;
}) {
  const { config, provider, onSaved, setStatus } = props;
  const selected: ModelRoutingSetting = config?.modelRouting ?? 'off';
  const current = choiceFor(selected);
  const supported = EFFICIENCY_PROVIDERS.has(provider);
  const [automatic, setAutomatic] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (selected !== 'efficiency' || !supported) return;
    let cancelled = false;
    setAutomatic(undefined);
    api
      .getEfficientModelPreview(provider)
      .then((res) => {
        if (!cancelled) setAutomatic(res.model);
      })
      .catch(() => {
        if (!cancelled) setAutomatic(null);
      });
    return () => {
      cancelled = true;
    };
  }, [provider, selected, supported]);

  const save = useCallback(
    async (modelRouting: ModelRoutingSetting) => {
      setStatus('Saving…');
      try {
        const res = await api.updateConfig({ modelRouting });
        onSaved(res);
        const choice = choiceFor(modelRouting);
        setStatus(`Model use is ${choice.label}. ${choice.description}`);
      } catch (err) {
        setStatus(`Could not save model use: ${(err as Error).message}`);
      }
    },
    [onSaved, setStatus],
  );

  const saveLighterModel = useCallback(
    async (model: string | undefined) => {
      setStatus('Saving…');
      try {
        const res = await api.updateConfig({
          efficientModel: { ...(config?.efficientModel ?? {}), [provider]: model },
        });
        onSaved(res);
        setStatus(
          model
            ? `Light work runs on ${model}.`
            : 'Light work runs on a lighter model Gezel picks for you.',
        );
      } catch (err) {
        setStatus(`Could not save the lighter model: ${(err as Error).message}`);
      }
    },
    [config?.efficientModel, provider, onSaved, setStatus],
  );

  const automaticLabel =
    automatic === undefined
      ? 'Automatic'
      : automatic === null
        ? 'Automatic (nothing lighter available)'
        : `Automatic (${automatic})`;

  return (
    <SettingsSection
      id="settings-model-use"
      title="Model use"
      hint="How much model each piece of work gets. Anyone with a model of their own keeps it."
    >
      <div>
        <div
          className="gz-tray gz-tray--described"
          role="radiogroup"
          onKeyDown={onRadioKeyDown}
          aria-label="Model use"
        >
          {CHOICES.map((choice) => (
            <button
              key={choice.id}
              type="button"
              // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of key buttons; a native radio cannot carry the keys-in-trays treatment.
              role="radio"
              aria-checked={selected === choice.id}
              tabIndex={selected === choice.id ? 0 : -1}
              className={`gz-key${selected === choice.id ? ' gz-key-active' : ''}`}
              onClick={() => void save(choice.id)}
              title={selected === choice.id ? undefined : choice.description}
            >
              {choice.label}
            </button>
          ))}
        </div>
        <p className="gz-tray-description" aria-live="polite">
          <strong>{current.label}</strong> — {current.description}
        </p>
      </div>
      {selected === 'efficiency' &&
        (supported ? (
          <SettingField
            label="Lighter model"
            hint={
              provider === 'llama-cpp' || provider === 'mlx'
                ? 'Used only when it is already loaded or fits beside your Default model. Your Default model is never unloaded for light work.'
                : 'Automatic picks one step down: Opus to Sonnet, Sonnet to Haiku, GPT Sol to GPT Luna.'
            }
          >
            <ModelPicker
              provider={provider}
              value={config?.efficientModel?.[provider]}
              onChange={(v) => void saveLighterModel(v)}
              placeholder={automaticLabel}
            />
          </SettingField>
        ) : (
          <p className="gz-setting-hint">
            This provider has no lighter model, so everything runs on your Default model.
          </p>
        ))}
      <p className="gz-setting-hint">Changing it never disturbs a task already under way.</p>
    </SettingsSection>
  );
}

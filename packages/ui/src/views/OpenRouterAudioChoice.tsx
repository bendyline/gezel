import type { CloudAudioEngine, OpenRouterAudioModel, OpenRouterConfig } from '@bendyline/gezel';
import type { ConfigResponse } from '@bendyline/gezel-client';
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '../api-error.js';
import { api } from '../api.js';
import { SearchablePicker } from '../components/SearchablePicker.js';
import { onRadioKeyDown } from '../primitives/radio-keyboard.js';

const ENGINES: ReadonlyArray<{ id: CloudAudioEngine; label: string }> = [
  { id: 'local', label: 'On this computer' },
  { id: 'openrouter', label: 'OpenRouter' },
];

const WORDS = {
  transcription: {
    label: 'Where speech becomes text',
    engine: 'transcriptionEngine',
    model: 'transcriptionModel',
    here: 'Recordings never leave this computer.',
    away: 'What you dictate and the recordings you ask for go to OpenRouter and the company running the model, paid for from your credit.',
  },
  speech: {
    label: 'Who reads aloud',
    engine: 'speechEngine',
    model: 'speechModel',
    here: 'What is read aloud never leaves this computer.',
    away: 'The text of replies and documents you listen to goes to OpenRouter and the company running the voice, paid for from your credit.',
  },
} as const;

/**
 * Whether a kind of speech runs here or through the person's OpenRouter
 * account. Local is the default, and stays in use for cameras, lookouts and
 * anything from a connection that is kept on this computer.
 */
export function OpenRouterAudioChoice({
  kind,
  config,
  onSaved,
}: {
  kind: keyof typeof WORDS;
  config: ConfigResponse;
  onSaved: (config: ConfigResponse) => void;
}) {
  const words = WORDS[kind];
  const engine = config[words.engine] ?? 'local';
  const [models, setModels] = useState<OpenRouterAudioModel[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const away = engine === 'openrouter';

  useEffect(() => {
    if (!away) return;
    let cancelled = false;
    api
      .listOpenRouterAudioModels()
      .then((res) => {
        if (!cancelled) setModels(res[kind]);
      })
      .catch((err) => {
        if (!cancelled) setProblem(apiErrorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [away, kind]);

  const save = useCallback(
    async (patch: Parameters<typeof api.updateConfig>[0]) => {
      setProblem(null);
      try {
        onSaved(await api.updateConfig(patch));
      } catch (err) {
        setProblem(apiErrorMessage(err));
      }
    },
    [onSaved],
  );
  const saveChoice = (openrouter: OpenRouterConfig) => save({ openrouter });

  // Someone who never signed in sees the engines here and nothing about a cloud.
  if (!config.hasOpenrouterApiKey && !away) return null;

  const chosen =
    models?.find((model) => model.id === config.openrouter?.[words.model]) ??
    models?.find((model) => model.recommended) ??
    models?.[0];
  const voices = kind === 'speech' ? (chosen?.voices ?? []) : [];

  return (
    <div className="openrouter-audio-choice">
      <div
        className="gz-tray gz-tray--described"
        role="radiogroup"
        aria-label={words.label}
        onKeyDown={onRadioKeyDown}
      >
        {ENGINES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of key buttons; a native radio cannot carry the keys-in-trays treatment.
            role="radio"
            aria-checked={engine === id}
            tabIndex={engine === id ? 0 : -1}
            className={`gz-key${engine === id ? ' gz-key-active' : ''}`}
            onClick={() => void save({ [words.engine]: id })}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="gz-tray-description" aria-live="polite">
        {away
          ? `${words.away} Anything from a connection kept on this computer still uses the engine below.`
          : words.here}
      </p>
      {away && models && models.length > 0 && (
        <div className="gz-setting-row">
          <SearchablePicker
            value={chosen?.id ?? ''}
            rows={models.map((model) => ({
              value: model.id,
              label: model.name,
              facts: model.recommended ? ['recommended'] : [],
            }))}
            onChange={(id) =>
              // A voice belongs to its model, so a new model starts on its own.
              void saveChoice({
                [words.model]: id,
                ...(kind === 'speech' ? { speechVoice: '' } : {}),
              })
            }
            ariaLabel="Model"
            placeholder="Choose a model"
            searchPlaceholder={`Search ${models.length} models`}
          />
          {voices.length > 0 && (
            <SearchablePicker
              value={config.openrouter?.speechVoice || (voices[0] ?? '')}
              rows={voices.map((voice) => ({ value: voice, label: voice }))}
              onChange={(voice) => void saveChoice({ speechVoice: voice })}
              ariaLabel="Voice"
              placeholder="Choose a voice"
              searchPlaceholder={`Search ${voices.length} voices`}
            />
          )}
        </div>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

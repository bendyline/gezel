import type { InstalledImageModel } from '@bendyline/gezel';
import type { ConfigResponse } from '@bendyline/gezel-client';
import { useEffect, useState } from 'react';
import { apiErrorMessage } from '../api-error.js';
import { api } from '../api.js';
import { SearchablePicker } from '../components/SearchablePicker.js';
import { requestSettingsSection } from '../settings-nav.js';

/** Settings → Image generation with OpenRouter picked: which model draws, and where to sign in. */
export function OpenRouterImageSettings({
  config,
  onModelChange,
}: {
  config: ConfigResponse;
  onModelChange: (id: string) => void;
}) {
  const signedIn = config.hasOpenrouterApiKey === true;
  const [models, setModels] = useState<InstalledImageModel[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    api
      .listInstalledImageModels()
      .then((res) => {
        if (!cancelled) setModels(res.models);
      })
      .catch((err) => {
        if (!cancelled) setProblem(apiErrorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn]);

  if (!signedIn) {
    return (
      <p className="muted small">
        Sign in first, in{' '}
        <button
          type="button"
          className="gz-link-button"
          onClick={() => {
            requestSettingsSection('openRouter');
            window.dispatchEvent(
              new CustomEvent('gezel:navigate', {
                detail: { view: 'settings', section: 'openRouter' },
              }),
            );
          }}
        >
          OpenRouter
        </button>
        .
      </p>
    );
  }

  return (
    <>
      <p className="muted small">
        Your words, and any picture you ask to change, go to OpenRouter and the company running the
        model. Each picture is paid for from your OpenRouter credit.
      </p>
      {models.length > 0 && (
        <div className="provider-row">
          <span>Model</span>
          <SearchablePicker
            value={config.defaultImageModel?.openrouter ?? models[0]?.id ?? ''}
            rows={models.map((model) => ({
              value: model.id,
              label: model.name,
              facts: model.editOnly
                ? ['only changes pictures']
                : model.supportsImg2Img
                  ? ['draws and changes pictures']
                  : ['draws pictures'],
            }))}
            onChange={onModelChange}
            ariaLabel="Image model"
            placeholder={config.defaultImageModel?.openrouter ?? 'Choose a model'}
            searchPlaceholder={`Search ${models.length} models`}
          />
        </div>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

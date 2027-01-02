import type {
  OpenRouterConfig,
  OpenRouterKeyStatus,
  OpenRouterStart,
  OpenRouterStatus,
} from '@bendyline/gezel';
import { formatUsd } from '@bendyline/gezel';
import type { ConfigResponse, ProviderUsage } from '@bendyline/gezel-client';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { apiErrorMessage } from '../api-error.js';
import { api } from '../api.js';
import { EffortPicker, ModelPicker, forgetProviderModels } from '../components/ModelPicker.js';
import { SettingCheck, SettingField, SettingsSection } from '../components/SettingsSection.js';
import { OAuthCancelledError } from '../components/connector-link.js';
import {
  SIGN_IN_MINUTES,
  SUGGESTED_LIMIT_USD,
  beginOpenRouterSignIn,
  canReturnFromBrowser,
  cancelOpenRouterSignIn,
  finishOpenRouterSignIn,
  openRouterSignInUnderWay,
  useOpenRouterSignIn,
  useOpenRouterSignInFailure,
} from '../components/openrouter-sign-in.js';
import { onRadioKeyDown } from '../primitives/radio-keyboard.js';
import { ProviderUsagePanel } from './ProviderUsagePanel.js';

const START_CHOICES: ReadonlyArray<{ id: OpenRouterStart; label: string; hint: string }> = [
  {
    id: 'free',
    label: 'Start free',
    hint: 'Free models only: 20 requests a minute and 50 a day, or 1,000 a day once you have bought about $10 of credit. Companies that train on what you send are skipped.',
  },
  {
    id: 'credits',
    label: 'Use credits',
    hint: 'A model Gezel is tested with, paid for from your OpenRouter credit. More capable, and no daily request limit.',
  },
];

const PERIODS: Record<string, string> = { daily: 'day', weekly: 'week', monthly: 'month' };

function spendingLine(key: OpenRouterKeyStatus): string {
  return `${formatUsd(key.spentToday)} today, ${formatUsd(key.spentThisMonth)} this month.`;
}

function keyFigures(key: OpenRouterKeyStatus): string {
  const { freeRequests: free, expiresAt } = key;
  return [
    spendingLine(key),
    limitLine(key),
    free && `${free.remaining} of ${free.limit} free requests left today.`,
    expiresAt && `It stops working on ${new Date(expiresAt).toLocaleDateString()}.`,
  ]
    .filter(Boolean)
    .join(' ');
}

function limitLine(key: OpenRouterKeyStatus): string {
  if (key.limit === null) return 'This key has no spending limit.';
  const left = `${formatUsd(Math.max(0, key.limitRemaining ?? key.limit))} left of its ${formatUsd(key.limit)} limit`;
  const period = key.limitReset ? PERIODS[key.limitReset] : undefined;
  return period ? `${left}, which starts over every ${period}.` : `${left}.`;
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/**
 * Settings → OpenRouter. Signing in, the one question asked after it, what the
 * key has spent, and who may see what is sent. The key goes in and is never
 * shown again. See docs/openrouter.md.
 */
export function OpenRouterSettings({
  config,
  usage,
  onConfigChanged,
  onAccountChanged,
  onSetDefault,
}: {
  config: ConfigResponse | null;
  usage: ProviderUsage | undefined;
  onConfigChanged: (config: ConfigResponse) => void;
  /** The key or the starting choice changed what the daemon's config says. */
  onAccountChanged: () => void;
  onSetDefault: () => void;
}) {
  const [status, setStatus] = useState<OpenRouterStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const signInFailure = useOpenRouterSignInFailure();
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback((fresh = false) => {
    api
      .getOpenRouterStatus(fresh ? { fresh: true } : undefined)
      .then(setStatus)
      .catch((err) => setProblem(apiErrorMessage(err)));
  }, []);
  useEffect(() => load(), [load]);

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      await work();
    } catch (err) {
      if (!(err instanceof OAuthCancelledError)) setProblem(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }, []);

  const accountChanged = useCallback(
    (next: OpenRouterStatus) => {
      setStatus(next);
      forgetProviderModels('openrouter');
      onAccountChanged();
    },
    [onAccountChanged],
  );

  const save = (patch: Parameters<typeof api.updateConfig>[0], saved: string) =>
    run(async () => {
      onConfigChanged(await api.updateConfig(patch));
      setNotice(saved);
    });
  const savePreference = (openrouter: OpenRouterConfig, saved: string) =>
    save({ openrouter }, saved);

  const choose = (start: OpenRouterStart) =>
    run(async () => {
      const next = await api.startWithOpenRouter(start);
      accountChanged(next);
      setNotice(
        next.madeDefault
          ? 'OpenRouter is ready, and your crew now uses it.'
          : 'OpenRouter is ready. Your crew still uses its current default.',
      );
    });

  const shownProblem = problem ?? (status?.connected ? null : signInFailure);
  const messages = (
    <>
      {shownProblem && (
        <p className="provider-connection-state" data-tone="danger" role="alert">
          {shownProblem}
        </p>
      )}
      {notice && <output className="gz-setting-hint">{notice}</output>}
    </>
  );

  if (!status) {
    return (
      <SettingsSection id="settings-openrouter" title="OpenRouter">
        {messages}
      </SettingsSection>
    );
  }

  if (!status.connected) {
    return (
      <SettingsSection
        id="settings-openrouter"
        title="OpenRouter"
        hint="One account for hundreds of AI models, some of them free. What you send goes to OpenRouter and to the company running the model you pick."
      >
        <SignIn
          busy={busy}
          run={run}
          keysUrl={status.links.keys}
          onSignedIn={accountChanged}
          onProblem={setProblem}
        />
        {messages}
      </SettingsSection>
    );
  }

  const preferences = config?.openrouter ?? {};
  const { key, links } = status;
  const isDefault = config?.provider === 'openrouter';
  const model = config?.defaultModel?.openrouter ?? status.model;

  return (
    <>
      <SettingsSection
        id="settings-openrouter"
        title="OpenRouter"
        hint="What you send goes to OpenRouter and to the company running the model you pick."
        actions={
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                accountChanged(await api.removeOpenRouterKey());
                setNotice(
                  'Signed out. The key still works until you delete it on OpenRouter’s page.',
                );
              })
            }
          >
            Sign out
          </button>
        }
      >
        <SettingField label={status.needsStart ? 'How do you want to start?' : 'Models to use'}>
          <div
            className="gz-tray gz-tray--column"
            role="radiogroup"
            aria-label="How to use OpenRouter"
            onKeyDown={onRadioKeyDown}
          >
            {START_CHOICES.map((choice, index) => {
              const selected = status.start === choice.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of key buttons; a native radio cannot carry the keys-in-trays treatment.
                  role="radio"
                  aria-checked={selected}
                  tabIndex={selected || (!status.start && index === 0) ? 0 : -1}
                  className={`gz-key gz-key--stacked${selected ? ' gz-key-active' : ''}`}
                  disabled={busy}
                  onClick={() => void choose(choice.id)}
                >
                  <span className="gz-key-label">{choice.label}</span>
                  <span className="gz-key-hint">{choice.hint}</span>
                </button>
              );
            })}
          </div>
        </SettingField>
        {messages}
        {status.error && (
          <p className="provider-connection-state" data-tone="danger">
            {status.error.message}
          </p>
        )}
        {!status.needsStart && (
          <SettingField
            label="Default model"
            hint={
              isDefault
                ? 'Your crew uses this unless someone has a model of their own.'
                : 'Used by anyone you put on OpenRouter. Your crew’s default is somewhere else.'
            }
          >
            <div className="gz-setting-row">
              <ModelPicker
                provider="openrouter"
                value={model}
                onChange={(value) =>
                  void save(
                    { defaultModel: { ...config?.defaultModel, openrouter: value } },
                    'Default model saved.',
                  )
                }
              />
              <EffortPicker
                provider="openrouter"
                model={model}
                value={config?.defaultReasoningEffort?.openrouter}
                onChange={(value) =>
                  void save(
                    {
                      defaultReasoningEffort: {
                        ...config?.defaultReasoningEffort,
                        openrouter: value,
                      },
                    },
                    'Reasoning effort saved.',
                  )
                }
              />
              {!isDefault && (
                <button type="button" disabled={busy} onClick={onSetDefault}>
                  Use OpenRouter for my crew
                </button>
              )}
            </div>
          </SettingField>
        )}
      </SettingsSection>

      {!status.needsStart && (
        <>
          <SettingsSection
            id="settings-openrouter-spending"
            title="Spending"
            hint="What OpenRouter reports for this key. OpenRouter enforces its limit, not Gezel."
            actions={
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => load(true)}
              >
                Check again
              </button>
            }
          >
            {key && (
              <SettingField label="This key">
                <p>{keyFigures(key)}</p>
              </SettingField>
            )}
            <p className="gz-setting-hint">
              <ExternalLink href={links.keys}>Change the limit or delete the key</ExternalLink>
              {' · '}
              <ExternalLink href={links.activity}>See every request</ExternalLink>
              {' · '}
              <ExternalLink href={links.credits}>Buy credit</ExternalLink>
            </p>
            {key?.limit === null && status.start === 'credits' && (
              <SettingCheck
                label="Let night work run without a spending limit"
                hint={
                  preferences.nightWorkWithoutLimit
                    ? 'Night work can spend as much as your credit allows.'
                    : 'Night work on OpenRouter waits until the key has a limit.'
                }
                checked={preferences.nightWorkWithoutLimit === true}
                disabled={busy}
                onChange={(checked) =>
                  void savePreference(
                    { nightWorkWithoutLimit: checked },
                    checked
                      ? 'Night work can now run without a limit.'
                      : 'Night work now waits for a limit.',
                  )
                }
              />
            )}
            {usage && <ProviderUsagePanel data={usage} showCost />}
          </SettingsSection>

          <SettingsSection
            id="settings-openrouter-privacy"
            title="Privacy"
            hint="Which companies OpenRouter may send your messages, pictures and recordings to."
          >
            <SettingCheck
              label="Allow free models that may train on what you send"
              hint={
                preferences.allowTrainingOnFreeModels
                  ? 'Companies running free models may keep what you send and train on it. Paid models never go to those companies.'
                  : 'Every request skips companies that train on what they receive. Fewer free models are available.'
              }
              checked={preferences.allowTrainingOnFreeModels === true}
              disabled={busy}
              onChange={(checked) =>
                void savePreference(
                  { allowTrainingOnFreeModels: checked },
                  checked
                    ? 'Free models may now train on what you send.'
                    : 'Companies that train on what they receive are now skipped. What they already have stays with them.',
                )
              }
            />
            <SettingCheck
              label="Use only companies that keep nothing"
              hint={
                preferences.zeroDataRetention
                  ? 'Requests go only to companies that keep nothing you send. Some models are not available.'
                  : 'A company running a model may keep what you send for a while, to watch for abuse.'
              }
              checked={preferences.zeroDataRetention === true}
              disabled={busy}
              onChange={(checked) =>
                void savePreference(
                  { zeroDataRetention: checked },
                  checked
                    ? 'Only companies that keep nothing are used now.'
                    : 'Companies that keep what you send for a while can be used again.',
                )
              }
            />
          </SettingsSection>
        </>
      )}
    </>
  );
}

/** Signing in by browser, by a pasted code where there is no way back, or with a key. */
function SignIn({
  busy,
  run,
  keysUrl,
  onSignedIn,
  onProblem,
}: {
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  keysUrl: string;
  onSignedIn: (status: OpenRouterStatus) => void;
  onProblem: (problem: string | null) => void;
}) {
  const attempt = useOpenRouterSignIn();
  const [canceled, setCanceled] = useState(false);
  const [codeStep, setCodeStep] = useState<{ signInId: string; url: string } | null>(null);
  const [code, setCode] = useState('');
  const [apiKey, setApiKey] = useState('');

  // A sign-in outlasts many renders, and its end is reported once.
  const latest = useRef(onSignedIn);
  useEffect(() => {
    latest.current = onSignedIn;
  }, [onSignedIn]);
  // Not `run`: a key can still be pasted while the browser is open.
  const follow = useCallback((signIn: Promise<OpenRouterStatus>) => {
    signIn.then(
      (status) => latest.current(status),
      // Kept by `useOpenRouterSignInFailure`, which this screen shows.
      () => {},
    );
  }, []);
  // The person left this screen during a sign-in and came back to it.
  useEffect(() => {
    const underWay = openRouterSignInUnderWay();
    if (underWay) follow(underWay);
  }, [follow]);

  const signIn = () => {
    setCanceled(false);
    if (canReturnFromBrowser()) {
      onProblem(null);
      follow(beginOpenRouterSignIn());
      return;
    }
    void run(async () => {
      const started = await api.startOpenRouterSignIn({ limitUsd: SUGGESTED_LIMIT_USD });
      setCodeStep({ signInId: started.signInId, url: started.authorizeUrl });
    });
  };

  return (
    <>
      <SettingField
        label="Sign in"
        hint={`OpenRouter’s page suggests a $${SUGGESTED_LIMIT_USD} spending limit for Gezel. You can change it there.`}
      >
        {codeStep ? (
          <ol className="gz-setting-steps">
            <li>
              Open <ExternalLink href={codeStep.url}>OpenRouter’s sign-in page</ExternalLink> and
              allow Gezel.
            </li>
            <li>
              <form
                className="gz-setting-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(async () =>
                    onSignedIn(await finishOpenRouterSignIn(codeStep.signInId, code.trim())),
                  );
                }}
              >
                <input
                  type="text"
                  aria-label="Code from OpenRouter"
                  placeholder="Paste the code it shows you"
                  autoComplete="off"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
                <button type="submit" disabled={busy || !code.trim()}>
                  Finish signing in
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    setCodeStep(null);
                    setCode('');
                    cancelOpenRouterSignIn();
                    onProblem(null);
                  }}
                >
                  Cancel
                </button>
              </form>
            </li>
          </ol>
        ) : attempt ? (
          <>
            <output className="gz-setting-hint">
              {attempt.returnsTo ? (
                <>
                  Finish on OpenRouter’s page in your browser. OpenRouter then connects back to
                  Gezel on this computer, at <strong>{attempt.returnsTo}</strong>. Gezel waits{' '}
                  {SIGN_IN_MINUTES} minutes.
                </>
              ) : (
                'Opening OpenRouter’s page in your browser.'
              )}
            </output>
            <div className="gz-setting-row">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  cancelOpenRouterSignIn();
                  setCanceled(true);
                }}
              >
                Cancel sign-in
              </button>
              {attempt.page && (
                <span className="gz-setting-hint">
                  <ExternalLink href={attempt.page}>Open the page again</ExternalLink>
                </span>
              )}
            </div>
          </>
        ) : (
          <div className="gz-setting-row">
            <button type="button" className="primary" disabled={busy} onClick={signIn}>
              Sign in with OpenRouter
            </button>
            {canceled && (
              <output className="gz-setting-hint">
                Sign-in canceled. Close that OpenRouter page: it can’t reach Gezel anymore.
              </output>
            )}
          </div>
        )}
      </SettingField>
      <SettingField
        label="Or paste a key"
        controlId="settings-openrouter-key"
        hint={
          <>
            Make one on <ExternalLink href={keysUrl}>OpenRouter’s keys page</ExternalLink>, and give
            it a spending limit.
          </>
        }
      >
        <form
          className="gz-setting-row"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const saved = await api.saveOpenRouterKey(apiKey.trim());
              cancelOpenRouterSignIn();
              onSignedIn(saved);
            });
          }}
        >
          <input
            id="settings-openrouter-key"
            type="password"
            autoComplete="off"
            placeholder="sk-or-…"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
          <button type="submit" className="secondary" disabled={busy || !apiKey.trim()}>
            Save
          </button>
        </form>
      </SettingField>
    </>
  );
}

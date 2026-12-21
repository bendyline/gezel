/**
 * A checkbox that lets an app use the Gezel the person has on this computer:
 * the models it has in memory, and cloud models with the person's own keys.
 *
 * It is a choice beside the app's own engines, not instead of them, so it says
 * at every moment which of the two runs models now.
 */
import type { AiGezelLinkAway, AiGezelLinkState } from '../port/gezel-link.js';

export interface GezelLinkLabels {
  readonly connect: string;
  readonly hint: (appName: string) => string;
  readonly learnMore: string;
  readonly connecting: string;
  /** Before the code that the person types into Gezel. */
  readonly verificationCode: (appName: string) => string;
  readonly connected: (version: string | undefined) => string;
  readonly away: (reason: AiGezelLinkAway, appName: string, message: string | undefined) => string;
  /** On the button. It asks for permission again, or only looks whether Gezel is there. */
  readonly tryAgain: (reason: AiGezelLinkAway) => string;
}

export const DEFAULT_GEZEL_LINK_LABELS: GezelLinkLabels = Object.freeze({
  connect: 'Connect to Gezel',
  hint: (appName: string) =>
    `Use the models of the Gezel app on this computer, including cloud models that you set up there with your own keys. While Gezel is closed, ${appName} runs models on this computer by itself.`,
  learnMore: 'What this means',
  connecting: 'Connecting to Gezel…',
  verificationCode: (appName: string) => `To allow ${appName}, type this code into Gezel:`,
  connected: (version: string | undefined) =>
    version ? `Connected to Gezel ${version}.` : 'Connected to Gezel.',
  away: (reason: AiGezelLinkAway, appName: string, message: string | undefined) => {
    const alone = `${appName} runs models on this computer by itself.`;
    switch (reason) {
      case 'not-installed':
        return `Gezel was not found on this computer. ${alone}`;
      case 'not-running':
        return `Gezel is closed. Until you open it, ${alone}`;
      case 'incompatible':
        return `This version of Gezel and ${appName} do not work together. Update both. Until then, ${alone}`;
      case 'needs-approval':
        return `Gezel has to allow ${appName} first. Until then, ${alone}`;
      case 'declined':
        return `The request was declined in Gezel. ${alone}`;
      case 'no-answer':
        return `Nobody answered the request in Gezel. ${alone}`;
      case 'already-connected':
        return `Gezel still lists ${appName}, but ${appName} has lost its permission. Disconnect ${appName} in Gezel’s settings, and connect again here.`;
      case 'switched-off':
        return `Gezel’s settings do not let apps use its models. ${alone}`;
      default:
        return `Could not connect to Gezel${message ? `: ${message}.` : '.'} ${alone}`;
    }
  },
  tryAgain: (reason: AiGezelLinkAway) =>
    reason === 'not-installed' || reason === 'not-running' || reason === 'incompatible'
      ? 'Look again'
      : 'Ask Gezel again',
});

export interface GezelLinkSettingProps {
  /** The app's name, as the person knows it. */
  readonly appName: string;
  /** Whether the person wants the connection. It stays on while Gezel is away. */
  readonly enabled: boolean;
  readonly state: AiGezelLinkState;
  /** Turning it on connects, and turning it off while it connects gives up. */
  readonly onChange: (enabled: boolean) => void;
  /** Try once more. May raise a prompt in Gezel. */
  readonly onTryAgain: () => void;
  /** Opens what the app says about this. Without it, there is no link. */
  readonly onLearnMore?: () => void;
  readonly disabled?: boolean;
  readonly labels?: Partial<GezelLinkLabels>;
}

/** Needs no `<AiProvider>`: the app holds the setting and reports the state. */
export function GezelLinkSetting(props: GezelLinkSettingProps) {
  const { appName, enabled, state, onLearnMore } = props;
  const labels = { ...DEFAULT_GEZEL_LINK_LABELS, ...props.labels };
  const code = state.status === 'connecting' ? state.verificationCode : undefined;
  return (
    <div className="gk-enable gk-gezel-link" data-status={enabled ? state.status : 'off'}>
      <label className="gk-checkbox">
        <input
          type="checkbox"
          checked={enabled}
          disabled={props.disabled}
          onChange={(event) => props.onChange(event.currentTarget.checked)}
        />
        {labels.connect}
      </label>
      <p className="gk-hint">
        {labels.hint(appName)}
        {onLearnMore && (
          <>
            {' '}
            <button type="button" className="gk-link-button" onClick={onLearnMore}>
              {labels.learnMore}
            </button>
          </>
        )}
      </p>
      {enabled && (
        <output className="gk-hint gk-status" aria-live="polite">
          {code ? (
            <>
              {labels.verificationCode(appName)} <strong className="gk-code">{code}</strong>
            </>
          ) : (
            sentence(state, labels, appName)
          )}
        </output>
      )}
      {enabled && state.status === 'away' && (
        <button
          type="button"
          className="gk-button"
          disabled={props.disabled}
          onClick={props.onTryAgain}
        >
          {labels.tryAgain(state.reason)}
        </button>
      )}
    </div>
  );
}

function sentence(state: AiGezelLinkState, labels: GezelLinkLabels, appName: string): string {
  if (state.status === 'connected') return labels.connected(state.version);
  if (state.status === 'away') return labels.away(state.reason, appName, state.message);
  return labels.connecting;
}

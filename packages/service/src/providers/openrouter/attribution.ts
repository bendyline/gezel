import { GEZEL_VERSION } from '@bendyline/gezel';

export const OPENROUTER_ORIGIN = 'https://openrouter.ai';
export const OPENROUTER_API_ROOT = `${OPENROUTER_ORIGIN}/api/v1`;

/** An unstamped checkout; both release paths replace it (scripts/core-version-stamp.mjs). */
const UNRELEASED_VERSION = '0.0.0';

/**
 * How Gezel names itself to OpenRouter. The referer is the app's identity: its
 * public page (openrouter.ai/apps?url=…) and its usage hang off this address,
 * so it must never change.
 */
const ATTRIBUTION_HEADERS: Readonly<Record<string, string>> = {
  'HTTP-Referer': 'https://gezel.com',
  'X-OpenRouter-Title': 'Gezel',
  'X-OpenRouter-Categories': 'personal-agent,workflow-automation',
};

/**
 * The headers that credit a request to Gezel's public page. Only released
 * builds send them, so the page counts people using Gezel and not our own
 * development, tests and evals. They name the app and nothing else: no person,
 * project or computer.
 */
export function openRouterAttribution(version: string = GEZEL_VERSION): Record<string, string> {
  return version === UNRELEASED_VERSION ? {} : { ...ATTRIBUTION_HEADERS };
}

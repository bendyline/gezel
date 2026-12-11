/**
 * Engines whose sessions can run an app's whole tool loop (`/v1/turns`), by
 * provider name: the ones whose provider sets `supportsToolExecutor`. The turn
 * route still checks the provider it resolves; this list lets it refuse every
 * other target before building a provider for it, which on the daemon meant
 * starting a cloud client only to read the flag.
 */
export const TOOL_LOOP_PROVIDERS: ReadonlySet<string> = new Set([
  'llama-cpp',
  'mlx',
  'ds4',
  'apple-foundation-models',
]);

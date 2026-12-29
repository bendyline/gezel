/**
 * The model a hosted provider runs when neither the gezel nor the install names
 * one. Kept apart from the providers so task-strategy resolution can read it
 * without loading them: a measured strategy applies to the model that will
 * actually run (`resolveExecutionModelFor`), and Efficiency mode steps down
 * from it. Copilot has none: its SDK picks.
 */
export const HOSTED_PROVIDER_DEFAULT_MODELS = {
  anthropic: 'claude-opus-5-5',
  'anthropic-cli': 'sonnet',
  'codex-cli': 'gpt-6.1-sol',
  openai: 'gpt-6.1-sol',
  openrouter: 'anthropic/claude-sonnet-5.5',
} as const;

export function hostedProviderDefaultModel(providerName: string): string | undefined {
  return (HOSTED_PROVIDER_DEFAULT_MODELS as Readonly<Record<string, string>>)[providerName];
}

/**
 * Frontier reference models for docbench. The endpoint now lives in the shared bench harness
 * (`../bench/cli-endpoint.ts`), which meshbench uses too; docbench starts it without
 * `allowImages`, so its requests are refused pictures exactly as before.
 */
export * from '../bench/cli-endpoint.ts';

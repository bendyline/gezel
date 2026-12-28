/**
 * Public surface of the llama.cpp provider package. Other parts of
 * the service import from this barrel rather than reaching into
 * sub-files; the layout (`provider.ts`, `gguf-metadata.ts`,
 * `models.ts`, …) is internal.
 */

export {
  LlamaCppProvider,
  NativeEngineCrashedError,
} from './provider.js';
export { readGgufSummary, type GgufSummary } from './gguf-metadata.js';
export {
  LlamaCppModelManager,
  type InstallEvent,
  type InstalledLlamaCppModel,
  type LlamaCppModelManagerOptions,
} from './models.js';

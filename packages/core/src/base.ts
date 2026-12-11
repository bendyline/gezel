/**
 * `@bendyline/gezel/base` — the helpers a worker thread, a child process or
 * Electron's main process needs, without the schema graph.
 *
 * Importing the package root builds about 10,800 Zod schema nodes, 43 MB of
 * heap in each process that does it (docs/footprint.md). Everything here is a
 * leaf: no `zod`, `@bendyline/gezk`, `yaml` or `@xmldom/xmldom`, and no module
 * under `schemas/`. `scripts/check-lean-imports.mjs` walks this file's imports
 * and fails on the first chain that reaches one. Each export is also exported
 * by the root, from the same module, so a value has one identity whichever
 * entry loaded it.
 */
export * from './ambient-dashboard-limits.js';
export * from './api-compat.js';
export * from './deep-links.js';
export * from './error-report.js';
export * from './event-type-filter.js';
export * from './history-kinds.js';
export * from './log.js';
export * from './net-retry.js';
export * from './now-iso.js';
export * from './outside-in-paths.js';
export * from './path-rules.js';
export * from './process-errors.js';
export { forbiddenFolderPlainName } from './project-inference/forbidden-names.js';
export * from './redact.js';
export * from './save-copy-name.js';
export * from './suspend-clock.js';
export * from './sync-junk.js';
export * from './task-ref.js';
export * from './web-pages/url.js';

/**
 * What components read server state with. `peekRead`, `setRead` and
 * `dataChanged` live in the sibling modules. See docs/ui-architecture.md.
 */
export { type ApiReadResult, useApiRead, useConfig } from './use-api-read.js';

/**
 * `@bendyline/gezel/shell` — what Electron's main process needs beyond
 * `@bendyline/gezel/base`: the few schemas it validates with itself, the
 * security policy resolver, and the earned-notification policy.
 *
 * Unlike `base` this entry loads Zod, but only these schemas, not the root's
 * whole graph (docs/footprint.md). `scripts/check-lean-imports.mjs` keeps it
 * clear of the root barrels and `schemas/api.ts`, and
 * `tests/published/leanEntries.test.ts` caps the bytes of core it loads. Each
 * export is also exported by the root, from the same module.
 */
export * from './notifications/index.js';
export {
  type ReferenceFileLocationRequest,
  ReferenceFileLocationRequestSchema,
} from './schemas/reference-file-location.js';
export { type SecurityPolicy, SecurityPolicySchema } from './schemas/security-policy.js';
export * from './schemas/startup-home.js';
export * from './security/policy.js';

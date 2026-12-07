import { createRequire } from 'node:module';
import type * as MetaModule from '@bendyline/gezel-script-runtime/meta';
import type * as PreviewModule from '@bendyline/gezel-script-runtime/preview-module';
import type * as SourceModule from '@bendyline/gezel-script-runtime/source';

/**
 * script-runtime's compile-side modules, loaded on first use. Each imports the
 * TypeScript compiler, about 30 MB resident, which a daemon that never edits,
 * checks or previews a script does not need (docs/footprint.md).
 *
 * Loaded with require(): Node 24 loads these ES modules synchronously when
 * they have no top-level await, so every caller stays synchronous. The
 * package's exports give these subpaths a `default` condition for this, and
 * tests/published/criticalSubpaths.test.ts holds them to it. The phone's
 * browser worker imports the same modules normally, so the laziness lives
 * here rather than in script-runtime.
 */
const require = createRequire(import.meta.url);

let meta: typeof MetaModule | undefined;
let preview: typeof PreviewModule | undefined;
let source: typeof SourceModule | undefined;

function metaModule(): typeof MetaModule {
  meta ??= require('@bendyline/gezel-script-runtime/meta') as typeof MetaModule;
  return meta;
}

function previewModule(): typeof PreviewModule {
  preview ??= require('@bendyline/gezel-script-runtime/preview-module') as typeof PreviewModule;
  return preview;
}

function sourceModule(): typeof SourceModule {
  source ??= require('@bendyline/gezel-script-runtime/source') as typeof SourceModule;
  return source;
}

export function parseScriptMeta(
  ...args: Parameters<typeof MetaModule.parseScriptMeta>
): ReturnType<typeof MetaModule.parseScriptMeta> {
  return metaModule().parseScriptMeta(...args);
}

export function compilePreviewModule(
  ...args: Parameters<typeof PreviewModule.compilePreviewModule>
): ReturnType<typeof PreviewModule.compilePreviewModule> {
  return previewModule().compilePreviewModule(...args);
}

export function scanPreviewModuleImports(
  ...args: Parameters<typeof PreviewModule.scanPreviewModuleImports>
): ReturnType<typeof PreviewModule.scanPreviewModuleImports> {
  return previewModule().scanPreviewModuleImports(...args);
}

export function computeScriptDiagnostics(
  ...args: Parameters<typeof SourceModule.computeScriptDiagnostics>
): ReturnType<typeof SourceModule.computeScriptDiagnostics> {
  return sourceModule().computeScriptDiagnostics(...args);
}

export function validateCraftbookScripts(
  ...args: Parameters<typeof SourceModule.validateCraftbookScripts>
): ReturnType<typeof SourceModule.validateCraftbookScripts> {
  return sourceModule().validateCraftbookScripts(...args);
}

export function craftbookScriptErrors(
  ...args: Parameters<typeof SourceModule.craftbookScriptErrors>
): ReturnType<typeof SourceModule.craftbookScriptErrors> {
  return sourceModule().craftbookScriptErrors(...args);
}

export function scaffoldScript(
  ...args: Parameters<typeof SourceModule.scaffoldScript>
): ReturnType<typeof SourceModule.scaffoldScript> {
  return sourceModule().scaffoldScript(...args);
}

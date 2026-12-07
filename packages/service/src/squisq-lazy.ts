import { createRequire } from 'node:module';
import type * as DocModule from '@bendyline/squisq/doc';
import type * as MarkdownModule from '@bendyline/squisq/markdown';
import type * as NarrationModule from '@bendyline/squisq/narration';

/**
 * squisq's document modules, loaded on first use. Imported at startup they
 * added about 15 MB to every daemon for work (Help article rendering,
 * narration, document export, the ambient dashboard) that runs later, if at
 * all (docs/footprint.md).
 *
 * Loaded with require(): squisq exports a `default` condition for these
 * subpaths and has no top-level await, so Node 24 loads them synchronously
 * and every caller stays synchronous.
 */
const require = createRequire(import.meta.url);

let markdown: typeof MarkdownModule | undefined;
let doc: typeof DocModule | undefined;
let narration: typeof NarrationModule | undefined;

function markdownModule(): typeof MarkdownModule {
  markdown ??= require('@bendyline/squisq/markdown') as typeof MarkdownModule;
  return markdown;
}

function docModule(): typeof DocModule {
  doc ??= require('@bendyline/squisq/doc') as typeof DocModule;
  return doc;
}

function narrationModule(): typeof NarrationModule {
  narration ??= require('@bendyline/squisq/narration') as typeof NarrationModule;
  return narration;
}

export function parseFrontmatter(
  ...args: Parameters<typeof MarkdownModule.parseFrontmatter>
): ReturnType<typeof MarkdownModule.parseFrontmatter> {
  return markdownModule().parseFrontmatter(...args);
}

export function splitFrontmatterBlock(
  ...args: Parameters<typeof MarkdownModule.splitFrontmatterBlock>
): ReturnType<typeof MarkdownModule.splitFrontmatterBlock> {
  return markdownModule().splitFrontmatterBlock(...args);
}

export function parseMarkdown(
  ...args: Parameters<typeof MarkdownModule.parseMarkdown>
): ReturnType<typeof MarkdownModule.parseMarkdown> {
  return markdownModule().parseMarkdown(...args);
}

export function markdownToDoc(
  ...args: Parameters<typeof DocModule.markdownToDoc>
): ReturnType<typeof DocModule.markdownToDoc> {
  return docModule().markdownToDoc(...args);
}

export function resolveAudioMapping(
  ...args: Parameters<typeof DocModule.resolveAudioMapping>
): ReturnType<typeof DocModule.resolveAudioMapping> {
  return docModule().resolveAudioMapping(...args);
}

export function buildNarrationScript(
  ...args: Parameters<typeof NarrationModule.buildNarrationScript>
): ReturnType<typeof NarrationModule.buildNarrationScript> {
  return narrationModule().buildNarrationScript(...args);
}

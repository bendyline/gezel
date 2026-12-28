import type { Dirent } from 'node:fs';
import { open, readFile, readdir, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { createLogger, nowIso } from '@bendyline/gezel/base';
import { PROJECT_SHADOW_DIR_NAME, projectLocalIndexDbFile } from '@bendyline/gezel/paths';
import { isLibraryInternalPath } from '../fs/sync-junk.js';
import { indexFileSecurity } from '../security/extract.js';
import { discoverWorkspaceFiles, isUnderUnread } from '../workspace/file-walk.js';
import { repairWipedAiShadows } from './ai-shadow.js';
import { classifyFile, isDenseBlob } from './classify.js';
import {
  chunkMarkdown,
  ensureShadowDocSidecar,
  isConvertibleDoc,
  shadowDocFilesPaths,
} from './docs.js';
import { refreshFileEdges } from './edges/refresh.js';
import { evalIndexAllowlist } from './eval-index-allowlist.js';
import { parseFrontmatter } from './frontmatter.js';
import { sha256, sha256File } from './hash.js';
import { exifFromHeifItem, readHeifHeader, readImageStaticMeta } from './image-meta.js';
import { IndexStore } from './index-store.js';
import { extractMarkdownLinks } from './markdown-links.js';
import {
  extractCodeSymbols,
  extractImportEdges,
  extractMarkdownOutline,
  isCodeLangSupported,
} from './symbols.js';

/**
 * Walks a workspace and brings its content index up to date: classify every
 * file, gate on (mtime, size) then content-hash so unchanged files do zero work,
 * and for changed code/markdown files extract symbols into the IndexStore. This
 * is the deterministic structural tier (Phase 1) — no LLM, fully offline.
 */

const log = createLogger('index:content');

/**
 * Files one pass looks at. A photo library runs past 100,000, so this is
 * generous; past it, the walk is capped and removal sweeps stand down.
 */
const MAX_FILES = 200_000;
/** Metadata key on a file whose bytes were only in the cloud when last indexed. */
export const CLOUD_ONLY_META_KEY = 'cloud_only';

/**
 * Bump when the structural extraction OUTPUT SHAPE changes (new columns, new
 * per-file derivations). Hash gating means existing rows never re-extract on
 * their own; a version mismatch forces one re-extract of every CODE file
 * (docs/images keep their gates — no re-conversion). The stamp is written only
 * after a complete walk; until then `redoSince` remembers which files were
 * already redone, so an interrupted or capped pass resumes rather than starting
 * over (idempotent: all per-file writes are replace-by-file).
 * v2: named import bindings on dependency edges.
 * v3: html/css/vue/svelte classify as code — existing rows hold the old
 *     'other' kind, and only this bump re-extracts them (the mtime/size gate
 *     would otherwise keep an unchanged index.html unreviewable forever).
 * v4: exec-regex precision (sink.command-exec no longer matches arbitrary
 *     `.exec(` receivers) + dynamic-import edges only from constant string
 *     specifiers — flushes the stale findings and template-literal imports.
 * v5: import flags (re-export, type-only, dynamic), Rust `mod x;` edges, and
 *     C system includes keep their angle brackets.
 */
const EXTRACTOR_VERSION = 5;
/**
 * Bump when markdown link extraction changes. Its own redo, because a
 * markdown re-read under EXTRACTOR_VERSION would rebuild the document's
 * chunks; this one only re-reads links.
 * 1: links and images become `imports` rows (resolved as `link` edges).
 */
const LINK_EXTRACTOR_VERSION = 1;
/**
 * Bump when the image tier stores new metadata, so photos indexed before it
 * are re-read once (resumably, like EXTRACTOR_VERSION). A re-read of unchanged
 * bytes refreshes metadata and keeps any AI description's chunks and vectors.
 * 2: capture date and camera (`taken_at`, `camera_*`).
 * 3: HEIC and camera RAW, lens and location (`lens`, `gps_lat`, `gps_lon`).
 */
const IMAGE_META_VERSION = 3;
/**
 * Stamped once {@link repairWipedAiShadows} has covered this index, so the
 * repair's scan runs once per index rather than on every pass.
 */
export const AI_SHADOW_REPAIR_META_KEY = 'ai_shadow_repaired_at';
/** Past this, an image is hashed in a stream and only its head is read. */
const STREAM_IMAGE_BYTES = 8 * 1024 * 1024;
/** Enough for every header gezel parses: TIFF IFDs, HEIF `meta`, JPEG APP1. */
const IMAGE_HEAD_BYTES = 2 * 1024 * 1024;
/** A HEIF Exif item is a few KB; a larger one is not worth a read. */
const MAX_EXIF_BYTES = 1024 * 1024;

/**
 * PNG text keys worth putting in the search index, in priority order. Skips
 * ComfyUI's `workflow`, which is a whole serialized node graph — megabytes of
 * JSON that would swamp the FTS table without making anything findable.
 */
const INDEXED_PNG_TEXT_KEYS = ['parameters', 'prompt', 'Description', 'Comment', 'Title'];
const MAX_INDEXED_PNG_TEXT = 2000;

function embeddablePngText(text: Record<string, string> | undefined): string {
  if (!text) return '';
  const parts: string[] = [];
  let budget = MAX_INDEXED_PNG_TEXT;
  for (const key of INDEXED_PNG_TEXT_KEYS) {
    const value = text[key];
    if (!value || budget <= 0) continue;
    parts.push(value.slice(0, budget));
    budget -= value.length;
  }
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

export interface ContentIndexStats {
  scanned: number;
  changed: number;
  symbols: number;
  docsConverted: number;
  removed: number;
  skipped: number;
}

/**
 * Index (or refresh) one already-open collection store against `workspaceDir`.
 * Returns stats. Pure structural tier: files + symbols. `artifactsDir` is the
 * project's artifacts root — converted-document shadows land under its
 * reserved `shadow/` subtree, never inside the (possibly read-only) workspace.
 */
export async function indexWorkspaceContent(
  store: IndexStore,
  workspaceDir: string,
  artifactsDir: string,
  opts: { scope?: 'workspace' | 'library'; maxFiles?: number } = {},
): Promise<ContentIndexStats> {
  const stats: ContentIndexStats = {
    scanned: 0,
    changed: 0,
    symbols: 0,
    docsConverted: 0,
    removed: 0,
    skipped: 0,
  };
  const seen = new Set<string>();
  const indexedAt = nowIso();
  const codeRedoSince = redoSince(store, 'extractor_version', EXTRACTOR_VERSION, indexedAt);
  const imageRedoSince = redoSince(store, 'image_meta_version', IMAGE_META_VERSION, indexedAt);
  const linkRedoSince = redoSince(
    store,
    'link_extractor_version',
    LINK_EXTRACTOR_VERSION,
    indexedAt,
  );

  const maxFiles = opts.maxFiles ?? MAX_FILES;
  const {
    files: walkedFiles,
    capped,
    unread,
  } = await discoverWorkspaceFiles(workspaceDir, {
    maxFiles,
    // The shared document library is a user folder, not a source tree: it
    // holds outside-in companion twins (a derived markdown view of a
    // document already in the listing) and whatever a cloud-sync client
    // leaves behind. Indexing either produces a second, worse hit for the
    // same document.
    ...(opts.scope === 'library'
      ? { ignorePath: isLibraryInternalPath }
      : evalIndexAllowlist(workspaceDir)),
  });
  // Newest first: a pass stopped part-way (window end, a big first scan)
  // has covered the photos and documents the person touched last.
  const ordered = [...walkedFiles].sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const file of ordered) {
    stats.scanned++;
    seen.add(file.path);

    const cls = classifyFile(file.path, file.size);
    const existing = store.getFile(file.path);
    const redoneSince =
      cls.kind === 'code' ? codeRedoSince : cls.modality === 'image' ? imageRedoSince : null;
    const forceThis =
      redoneSince !== null && existing !== undefined && existing.indexedAt < redoneSince;
    if (file.cloudOnly && !cls.trivial) {
      // Only in the cloud: reading it would download it. Record it by name,
      // size and date, and drop the hash so no AI tier reads it either. The
      // tiers key their output by content hash, so whatever an earlier pass
      // made for this file is reused once it is local again.
      const recorded =
        existing !== undefined &&
        existing.hash == null &&
        existing.mtimeMs === file.mtimeMs &&
        existing.size === file.size;
      if (!recorded) {
        store.upsertFile({
          path: file.path,
          hash: null,
          size: file.size,
          mtimeMs: file.mtimeMs,
          lang: cls.lang,
          kind: cls.kind,
          modality: cls.modality,
          trivial: cls.trivial,
          indexedAt,
          loc: existing?.loc ?? null,
        });
        store.mergeMetadata(file.path, [{ key: CLOUD_ONLY_META_KEY, value: '1' }]);
      }
      stats.skipped++;
      continue;
    }
    // A file that came back from the cloud keeps the size and date it had as
    // a placeholder, so the change gate below would never read it.
    const backFromCloud =
      existing?.hash == null &&
      !cls.trivial &&
      existing !== undefined &&
      store.getMetadata(file.path)[CLOUD_ONLY_META_KEY] === '1';
    // Cheap change gate: same mtime + size ⇒ unchanged, no read/hash.
    if (
      !forceThis &&
      !backFromCloud &&
      existing &&
      existing.mtimeMs === file.mtimeMs &&
      existing.size === file.size
    ) {
      stats.skipped++;
      continue;
    }
    if (backFromCloud) store.deleteMetadataKey(file.path, CLOUD_ONLY_META_KEY);

    if (cls.trivial) {
      // Record the file (so deletions/later phases see it) but do no content work.
      store.upsertFile({
        path: file.path,
        hash: null,
        size: file.size,
        mtimeMs: file.mtimeMs,
        lang: cls.lang,
        kind: cls.kind,
        modality: cls.modality,
        trivial: cls.trivial,
        indexedAt,
        loc: null,
      });
      continue;
    }

    if (cls.modality === 'image') {
      // Deterministic image tier (Phase 5): hash, read dimensions, and index a
      // filename-derived chunk so images are searchable by name immediately.
      // Captions and media-search vectors are added later, when idle.
      // A RAW or a big photo is hashed in a stream and only its head is
      // kept: the metadata sits at the front, and a library of 50 MB RAWs
      // must not be buffered whole, one after another.
      let bytes: Buffer;
      let hash: string;
      try {
        if (file.size > STREAM_IMAGE_BYTES) {
          hash = await sha256File(file.abs);
          bytes = await readRange(file.abs, 0, IMAGE_HEAD_BYTES);
        } else {
          bytes = await readFile(file.abs);
          hash = sha256(bytes);
        }
      } catch {
        stats.skipped++;
        continue;
      }
      const record = {
        path: file.path,
        hash,
        size: file.size,
        mtimeMs: file.mtimeMs,
        lang: cls.lang,
        kind: cls.kind,
        modality: cls.modality,
        trivial: cls.trivial,
        indexedAt,
        loc: null,
      };
      if (!forceThis && existing && existing.hash === hash) {
        store.upsertFile(record);
        continue;
      }
      stats.changed++;
      store.upsertFile(record);
      // Location stays in this index, on this computer; tools strip it for
      // a session on a cloud model.
      const meta = readImageStaticMeta(bytes, { fileName: file.path, includeLocation: true });
      if (meta.format === 'heic' && !meta.exif) {
        const at = readHeifHeader(bytes)?.exif;
        if (at && at.length <= MAX_EXIF_BYTES) {
          const item = await readRange(file.abs, at.offset, at.length).catch(() => null);
          const parsed = item ? exifFromHeifItem(item) : null;
          if (parsed) {
            meta.exif = parsed.exif;
            if (parsed.gps) meta.gps = parsed.gps;
          }
        }
      }
      const metaRows: Array<{ key: string; value: string }> = [
        { key: 'format', value: meta.format },
      ];
      if (meta.width) metaRows.push({ key: 'width', value: String(meta.width) });
      if (meta.height) metaRows.push({ key: 'height', value: String(meta.height) });
      if (meta.likelyScreenshot) metaRows.push({ key: 'screenshot', value: '1' });
      const software = meta.pngText?.Software ?? meta.exif?.software;
      if (software) metaRows.push({ key: 'software', value: software });
      const takenAt = exifTakenAt(meta.exif?.dateTimeOriginal ?? meta.exif?.dateTimeDigitized);
      if (takenAt) metaRows.push({ key: 'taken_at', value: takenAt });
      if (meta.exif?.make) metaRows.push({ key: 'camera_make', value: meta.exif.make });
      if (meta.exif?.model) metaRows.push({ key: 'camera_model', value: meta.exif.model });
      if (meta.exif?.lensModel) metaRows.push({ key: 'lens', value: meta.exif.lensModel });
      if (meta.gps) {
        metaRows.push({ key: 'gps_lat', value: meta.gps.lat.toFixed(6) });
        metaRows.push({ key: 'gps_lon', value: meta.gps.lon.toFixed(6) });
      }
      store.setMetadata(file.path, metaRows);
      const nameWords = file.path
        .replace(/\.[^.]+$/, '')
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .join(' ');
      const dimText = meta.width
        ? ` ${meta.format} ${meta.width}x${meta.height}`
        : ` ${meta.format}`;
      // Generation provenance is the one piece of image text we get for free:
      // A1111 writes `parameters`, ComfyUI writes `prompt`/`workflow`. Folding
      // it in makes generated images findable by what they were asked to be,
      // long before any captioning model runs.
      const provenance = embeddablePngText(meta.pngText);
      const chunks = [
        {
          kind: 'image',
          lineStart: 1,
          lineEnd: 1,
          text: `${nameWords}${dimText}${provenance}`,
        },
      ];
      if (existing?.hash === hash) {
        store.putStaticChunksUnlessDescribed(file.path, hash, chunks);
      } else {
        store.putChunks(file.path, hash, chunks);
      }
      continue;
    }

    if (cls.modality === 'audio') {
      // Deterministic audio tier: hash the bytes and index a filename-derived
      // chunk so recordings are findable by name immediately. The transcript
      // shadow is added later by the AI-shadow tier when STT is available.
      let bytes: Buffer;
      try {
        bytes = await readFile(file.abs);
      } catch {
        stats.skipped++;
        continue;
      }
      const hash = sha256(bytes);
      const record = {
        path: file.path,
        hash,
        size: file.size,
        mtimeMs: file.mtimeMs,
        lang: cls.lang,
        kind: cls.kind,
        modality: cls.modality,
        trivial: cls.trivial,
        indexedAt,
        loc: null,
      };
      if (existing && existing.hash === hash) {
        store.upsertFile(record);
        continue;
      }
      stats.changed++;
      store.upsertFile(record);
      const nameWords = file.path
        .replace(/\.[^.]+$/, '')
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .join(' ');
      store.putChunks(file.path, hash, [
        { kind: 'audio', lineStart: 1, lineEnd: 1, text: `${nameWords} audio recording` },
      ]);
      continue;
    }

    if (cls.modality === 'video') {
      // Video: hash by stream (a recording can be gigabytes) and index a
      // filename-derived chunk so it is findable by name at once. The media
      // tier embeds its windows later, when the model and ffmpeg are there.
      let hash: string;
      try {
        hash = await sha256File(file.abs);
      } catch {
        stats.skipped++;
        continue;
      }
      const record = {
        path: file.path,
        hash,
        size: file.size,
        mtimeMs: file.mtimeMs,
        lang: cls.lang,
        kind: cls.kind,
        modality: cls.modality,
        trivial: cls.trivial,
        indexedAt,
        loc: null,
      };
      if (existing && existing.hash === hash) {
        store.upsertFile(record);
        continue;
      }
      stats.changed++;
      store.upsertFile(record);
      const nameWords = file.path
        .replace(/\.[^.]+$/, '')
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .join(' ');
      store.putChunks(file.path, hash, [
        { kind: 'video', lineStart: 1, lineEnd: 1, text: `${nameWords} video recording` },
      ]);
      continue;
    }

    if (cls.modality === 'doc') {
      // Binary document: hash the bytes (gate on content), convert to markdown
      // via squisq into the artifacts `shadow/` tree, and chunk the markdown
      // for FTS. `doc:convert` metadata remembers the last outcome so a
      // blocked/unconvertible doc is not re-attempted every pass, while a
      // successful conversion whose sidecar vanished (deleted cache, pre-shadow
      // install) self-heals here.
      let bytes: Buffer;
      try {
        bytes = await readFile(file.abs);
      } catch {
        stats.skipped++;
        continue;
      }
      const hash = sha256(bytes);
      const record = {
        path: file.path,
        hash,
        size: file.size,
        mtimeMs: file.mtimeMs,
        lang: cls.lang,
        kind: cls.kind,
        modality: cls.modality,
        trivial: cls.trivial,
        indexedAt,
        loc: null,
      };
      const convertible = isConvertibleDoc(extname(file.path));
      if (existing && existing.hash === hash) {
        store.upsertFile(record);
        if (!convertible) continue;
        const paths = shadowDocFilesPaths(artifactsDir, file.path);
        const sidecarPresent = paths
          ? await stat(paths.mdPath).then(
              (s) => s.isFile(),
              () => false,
            )
          : true;
        if (sidecarPresent) continue;
        const state = store.getMetadata(file.path)['doc:convert'];
        if (state && state !== 'ok') continue;
        const conv = await ensureShadowDocSidecar(file.abs, artifactsDir, file.path);
        // Chunks stay untouched: same content hash, and re-chunking would
        // orphan the existing chunk embeddings.
        store.setMetadata(file.path, [{ key: 'doc:convert', value: convState(conv) }]);
        if (conv?.markdown != null) stats.docsConverted++;
        continue;
      }
      stats.changed++;
      store.upsertFile(record);
      if (convertible) {
        const conv = await ensureShadowDocSidecar(file.abs, artifactsDir, file.path);
        store.setMetadata(file.path, [{ key: 'doc:convert', value: convState(conv) }]);
        if (conv?.markdown != null) {
          store.putChunks(file.path, hash, chunkMarkdown(conv.markdown));
          stats.docsConverted++;
        } else if (conv?.blocked) {
          // Refused for safety — index a stub so the file is visible/searchable
          // as "held" without its (unconverted) content entering the index.
          store.putChunks(file.path, hash, [
            {
              kind: 'doc',
              lineStart: 1,
              lineEnd: 1,
              text: `[Attachment held for safety: ${conv.blocked}. Not converted.]`,
            },
          ]);
        }
      } else {
        // A doc-modality format with no importer (.odt/.odp/.ods/.rtf, …).
        // Without a stub these were invisible to search entirely — worse than
        // a BLOCKED docx, which at least indexes a "held" marker. Index the
        // filename words plus an honest note so the file is findable by name
        // and its state is explicit rather than silently absent.
        const nameWords = file.path
          .replace(/\.[^.]+$/, '')
          .split(/[^a-zA-Z0-9]+/)
          .filter(Boolean)
          .join(' ');
        store.setMetadata(file.path, [{ key: 'doc:convert', value: 'unsupported' }]);
        store.putChunks(file.path, hash, [
          {
            kind: 'doc',
            lineStart: 1,
            lineEnd: 1,
            text: `${nameWords} document [no importer for this format — not converted]`,
          },
        ]);
      }
      continue;
    }

    let content: string;
    try {
      content = await readFile(file.abs, 'utf8');
    } catch {
      stats.skipped++;
      continue;
    }
    const hash = sha256(content);
    const loc = content.split(/\r?\n/).length;
    // Machine-generated blob (minified bundle, icon data table): record it
    // like any trivial file — visible on the map, but no symbols/chunks and
    // no LLM enrichment call wasted on unsummarizable data.
    const trivial = cls.trivial || isDenseBlob(file.size, loc);

    // Content unchanged despite mtime touch — just refresh the stat row.
    if (!forceThis && existing && existing.hash === hash) {
      if (
        cls.kind === 'markdown' &&
        !trivial &&
        linkRedoSince !== null &&
        existing.indexedAt < linkRedoSince
      ) {
        store.putImports(file.path, hash, extractMarkdownLinks(parseFrontmatter(content).body));
      }
      store.upsertFile({
        path: file.path,
        hash,
        size: file.size,
        mtimeMs: file.mtimeMs,
        lang: cls.lang,
        kind: cls.kind,
        modality: cls.modality,
        trivial,
        indexedAt,
        loc,
      });
      continue;
    }

    stats.changed++;
    store.upsertFile({
      path: file.path,
      hash,
      size: file.size,
      mtimeMs: file.mtimeMs,
      lang: cls.lang,
      kind: cls.kind,
      modality: cls.modality,
      trivial,
      indexedAt,
      loc,
    });

    if (trivial) {
      continue;
    }
    if (cls.kind === 'code' && isCodeLangSupported(cls.lang)) {
      const syms = await extractCodeSymbols(cls.lang!, content);
      if (syms) {
        store.putSymbols(file.path, hash, syms);
        stats.symbols += syms.length;
      }
      // Dependency edges (the map's "roads"); best-effort, resolved at build time.
      const edges = await extractImportEdges(cls.lang!, content);
      if (edges) store.putImports(file.path, hash, edges);
    } else if (cls.kind === 'markdown') {
      // Lift YAML frontmatter into metadata (email from/to/date, etc.) so it's
      // filterable; outline for code-intel; chunk the body so the document is
      // searchable via search_docs (this is how source-adapter mirrors —
      // emails, etc. — become searchable "for free").
      const { data, body } = parseFrontmatter(content);
      const entries = Object.entries(data).map(([key, value]) => ({ key, value }));
      if (entries.length > 0) store.setMetadata(file.path, entries);
      const syms = extractMarkdownOutline(content);
      store.putSymbols(file.path, hash, syms);
      stats.symbols += syms.length;
      store.putChunks(file.path, hash, chunkMarkdown(body));
      // What it links to: the documents' share of the dependency graph.
      store.putImports(file.path, hash, extractMarkdownLinks(body));
    } else if (cls.modality === 'text') {
      // Plain text, config, data, and small unknown-text files previously had
      // no keyword-searchable body until an asynchronous enrichment pass made
      // a summary. Deterministic chunks make the static index useful
      // immediately and preserve content beyond the old first-1,000-char
      // fallback.
      store.putChunks(file.path, hash, chunkMarkdown(content));
    }

    // Built-in security signals for any code file (regex + entropy — cheap, and
    // independent of tree-sitter grammar support). Empty result clears stale
    // findings for a now-clean file.
    if (cls.kind === 'code') {
      indexFileSecurity(store, file.path, hash, content);
    }
  }

  // Prune files that disappeared; their shadow companions go with them.
  // Never off a capped walk: `seen` then under-represents the tree, and the
  // sweep would delete live rows and shadow sidecars (converted docs, vision
  // descriptions, STT transcripts) whose model calls would have to be re-paid.
  if (capped) {
    log.warn(
      `workspace walk hit the ${maxFiles}-file cap under ${workspaceDir}; later files are not indexed this pass and the removal/shadow sweeps are skipped`,
    );
  } else {
    if (unread.length > 0) {
      log.warn(
        `workspace walk could not read ${unread.length} path(s) under ${workspaceDir}, first "${unread[0]}"; what is indexed below them is kept`,
      );
    }
    for (const f of store.allFiles()) {
      if (!seen.has(f.path) && !isUnderUnread(f.path, unread)) {
        store.deleteFile(f.path);
        stats.removed++;
        if (isConvertibleDoc(extname(f.path))) {
          const paths = shadowDocFilesPaths(artifactsDir, f.path);
          if (paths) await rm(paths.dir, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
    await sweepShadowOrphans(artifactsDir, seen, unread);
  }

  await repairWipedAiShadowsOnce(store, artifactsDir);

  // Resolve the import rows into the stored graph. A capped walk still
  // resolves what it saw, flagged partial.
  const partial = capped || unread.length > 0;
  await refreshFileEdges(store, workspaceDir, { partial });

  // Stamp only after a complete walk: rows the walk did not reach may hold
  // old-version extractions. Files this redo already covered are skipped
  // meanwhile.
  if (codeRedoSince !== null && !partial) {
    finishRedo(store, 'extractor_version', EXTRACTOR_VERSION);
  }
  if (imageRedoSince !== null && !partial) {
    finishRedo(store, 'image_meta_version', IMAGE_META_VERSION);
  }
  if (linkRedoSince !== null && !partial) {
    finishRedo(store, 'link_extractor_version', LINK_EXTRACTOR_VERSION);
  }

  return stats;
}

/**
 * Put back the AI descriptions an earlier build's forced image re-read
 * replaced with filename chunks (see {@link repairWipedAiShadows}). A failure
 * leaves the stamp unset so the next pass tries again; it never fails this one.
 */
async function repairWipedAiShadowsOnce(store: IndexStore, artifactsDir: string): Promise<void> {
  if (store.getMeta(AI_SHADOW_REPAIR_META_KEY)) return;
  try {
    const { restored, reopened } = await repairWipedAiShadows(store, artifactsDir);
    if (restored > 0 || reopened > 0) {
      log.info(
        `[index] ${store.collectionId}: restored ${restored} AI descriptions a metadata re-read had replaced; ${reopened} with no description on disk will be described again`,
      );
    }
    store.setMeta(AI_SHADOW_REPAIR_META_KEY, nowIso());
  } catch (err) {
    log.warn(
      `[index] ${store.collectionId}: AI description repair failed, retrying next pass: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * When a version bump requires redoing files indexed under the old version:
 * the moment the redo began, or null when none is due. A file indexed at or
 * after it has been redone, so a walk the file cap cuts short every time (a
 * library past MAX_FILES) re-reads each file once instead of on every pass.
 * Recorded per version, so a later bump starts its own redo. Never earlier
 * than the newest row already indexed: with the clock set back, a file indexed
 * "later" under the old version would otherwise count as redone.
 */
function redoSince(
  store: IndexStore,
  key: string,
  version: number,
  passStartedAt: string,
): string | null {
  if (store.getMeta(key) === String(version)) return null;
  const progressKey = redoProgressKey(key);
  const [recordedVersion, recordedSince] = (store.getMeta(progressKey) ?? '').split('@');
  if (recordedVersion === String(version) && recordedSince) return recordedSince;
  const newest = Date.parse(store.newestIndexedAt() ?? '');
  const since =
    Number.isFinite(newest) && newest >= Date.parse(passStartedAt)
      ? new Date(newest + 1).toISOString()
      : passStartedAt;
  store.setMeta(progressKey, `${version}@${since}`);
  return since;
}

/**
 * Stamp the version and forget the redo's progress. Kept, the progress would
 * outlive a downgrade: the older build re-reads files after it, and a later
 * upgrade to this version would count them as redone.
 */
function finishRedo(store: IndexStore, key: string, version: number): void {
  store.setMeta(key, String(version));
  store.deleteMeta(redoProgressKey(key));
}

function redoProgressKey(key: string): string {
  return `${key}_redo_since`;
}

const SHADOW_SWEEP_MAX_DIRS = 50_000;

/**
 * Delete shadow companion dirs whose source no longer exists — renames, or a
 * crash between DB prune and dir delete. Only ever called off a COMPLETE walk:
 * `seen` is this pass's live source set, and on a capped walk it
 * under-represents the tree, so sweeping would delete sidecars of live files
 * past the cap (the caller skips both sweeps in that case), and what lies below
 * an `unread` path is kept. A companion dir's
 * name IS its source basename plus `_files`, so the reverse map is lossless.
 * Own walk, no depth cap (GC must reach what the budgeted listing walker never
 * shows), and Dirents never follow symlinks so a planted link cannot recurse
 * the sweep outside the shadow root.
 */
async function sweepShadowOrphans(
  artifactsDir: string,
  seen: ReadonlySet<string>,
  unread: readonly string[],
): Promise<void> {
  const shadowRoot = join(artifactsDir, PROJECT_SHADOW_DIR_NAME);
  const queue: string[] = [''];
  let visited = 0;
  while (queue.length > 0) {
    const rel = queue.shift()!;
    let entries: Dirent[];
    try {
      entries = await readdir(join(shadowRoot, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (++visited > SHADOW_SWEEP_MAX_DIRS) return;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.name.endsWith('_files')) {
        const sourceRel = childRel.slice(0, -'_files'.length);
        if (!seen.has(sourceRel) && !isUnderUnread(sourceRel, unread)) {
          await rm(join(shadowRoot, childRel), { recursive: true, force: true }).catch(() => {});
        }
      } else {
        queue.push(childRel);
      }
    }
  }
}

function convState(conv: { markdown: string | null; blocked?: string } | null): string {
  if (conv?.markdown != null) return 'ok';
  if (conv?.blocked) return 'blocked';
  return 'failed';
}

/**
 * Convenience for tests: open a workspace collection store, index, and close.
 * The database defaults to the workspace's legacy `.gezel/index/` path, which
 * only fixtures use; the daemon goes through `ContentIndex`, whose database is
 * always home-side. Returns null stats when sqlite is unavailable.
 */
export async function runWorkspaceContentIndex(
  workspaceDir: string,
  collectionId: string,
  artifactsDir: string,
  opts: { maxFiles?: number; dbPath?: string } = {},
): Promise<ContentIndexStats | null> {
  const store = await IndexStore.open(opts.dbPath ?? projectLocalIndexDbFile(workspaceDir), {
    collectionId,
    kind: 'workspace',
    rootPath: workspaceDir,
  });
  if (!store) return null;
  try {
    return await indexWorkspaceContent(store, workspaceDir, artifactsDir, opts);
  } finally {
    store.close();
  }
}

/**
 * EXIF's `YYYY:MM:DD HH:MM:SS` capture time as `YYYY-MM-DDTHH:MM:SS`: camera
 * local time with no zone, which EXIF does not record reliably. Sorts and
 * compares as text. Undefined for the all-zero placeholder cameras write.
 */
export function exifTakenAt(raw: string | undefined): string | undefined {
  const m = raw?.trim().match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m || m[1] === '0000') return undefined;
  const [, y, mo, d, h, mi, sec] = m;
  if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31) return undefined;
  return `${y}-${mo}-${d}T${h}:${mi}:${sec}`;
}

/** `length` bytes of a file from `offset` (fewer at the end of the file). */
async function readRange(path: string, offset: number, length: number): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

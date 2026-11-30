import { parseWorkspacePath } from '@bendyline/docblocks/filesystem';
import {
  type AssetSummary,
  type BundleAssetRef,
  DOCBLOCKS_MCP_WIRE_VERSION,
  type DocumentSource,
  parseDocumentSource,
} from '@bendyline/docblocks/mcp';
import {
  type PortableDocumentTools,
  type PortableStore,
  sha256Hex,
} from '@bendyline/gezel/runtime';
import type {
  ConversionResult,
  ConvertOptions,
  ConvertSource,
} from '@bendyline/squisq-formats/registry';
import { defaultRegistry, prepareConversion } from '@bendyline/squisq-formats/registry';
import pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { dependencies } from '../package.json';

const fileLimit = 16 * 1024 * 1024;
const cacheLimit = 48 * 1024 * 1024;
const lifetime = 30 * 60 * 1000;
const limits = { maxInputBytes: fileLimit, maxMarkdownBytes: 2 * 1024 * 1024 };
const zipLimits = {
  maxEntries: 2048,
  maxEntryUncompressedBytes: fileLimit,
  maxUncompressedBytes: 48 * 1024 * 1024,
};
const options: ConvertOptions = {
  limits,
  formatOptions: { docx: zipLimits, pptx: zipLimits, xlsx: zipLimits, dbk: zipLimits },
  resolvePlayerScript: async () =>
    (await import('@bendyline/squisq-react/standalone-source')).PLAYER_BUNDLE,
};
type Owner = { projectId: string; id: string };
interface CachedFile {
  owner: Owner;
  output: ConversionResult;
  expires: number;
}
interface Target {
  format: string;
  fidelity?: string;
  title?: string;
  pageSize?: 'a4' | 'letter';
}

export function createDocumentTools(
  store: Pick<PortableStore, 'readFileBytes' | 'writeFileBytes'>,
): PortableDocumentTools {
  const files = new Map<string, CachedFile>();

  function lookup(uri: string, owner: Owner) {
    const hit = files.get(uri);
    if (
      !hit ||
      hit.owner.projectId !== owner.projectId ||
      hit.owner.id !== owner.id ||
      hit.expires <= Date.now()
    )
      throw new Error(
        'This document preview has expired or belongs to another conversation. Open the saved file or convert the source again.',
      );
    return hit;
  }

  async function readSource(
    source:
      | Extract<DocumentSource, { kind: 'file' | 'artifact' }>
      | { kind: 'file'; rootId: string | null; path: string },
    owner: Owner,
    grants: ReadonlySet<string>,
  ) {
    if (source.kind === 'artifact') {
      const { output } = lookup(source.uri, owner);
      return { bytes: output.bytes, filename: output.suggestedFilename };
    }
    const root = source.rootId;
    if (
      (root !== 'workspace' && root !== 'artifacts') ||
      !grants.has(root === 'artifacts' ? 'read_artifact' : 'read_file')
    )
      throw new Error('Choose a readable folder from list_roots.');
    const bytes = await store.readFileBytes(root, owner.projectId, source.path);
    if (!bytes) throw new Error(`The document could not be found in this project: ${source.path}`);
    return { bytes, filename: source.path };
  }

  async function resolveSource(raw: unknown, owner: Owner, grants: ReadonlySet<string>) {
    const source = parseDocumentSource(raw);
    if (!source)
      throw new Error(
        'Choose Markdown, a document bundle, an artifact URI, or a file from list_roots.',
      );
    let bytes: Uint8Array;
    let filename: string;
    let input: ConvertSource;
    const assets: AssetSummary[] = [];
    if (source.kind === 'markdown' || source.kind === 'bundle') {
      bytes = new TextEncoder().encode(source.markdown);
      filename = source.name || 'document.md';
      input = {
        kind: 'markdown',
        markdown: source.markdown,
        baseName: filename.replace(/\.md$/i, ''),
      };
    } else {
      ({ bytes, filename } = await readSource(source, owner, grants));
      input = { kind: 'bytes', data: bytes, filename };
    }
    const format =
      input.kind === 'markdown' ? 'md' : filename.split('.').at(-1)?.toLowerCase() || '';
    if (bytes.length > fileLimit) throw new Error('Project documents are limited to 16 MiB.');
    if (
      source.kind === 'bundle' ||
      (source.kind === 'file' && ['md', 'markdown'].includes(format))
    ) {
      const markdown = source.kind === 'bundle' ? source.markdown : new TextDecoder().decode(bytes);
      if (bytes.length > limits.maxMarkdownBytes)
        throw new Error('Markdown sources are limited to 2 MiB.');
      const { MemoryContentContainer } = await import('@bendyline/squisq/storage');
      const container = new MemoryContentContainer();
      let refs: readonly BundleAssetRef[];
      if (source.kind === 'bundle') refs = source.assets;
      else {
        const [{ collectImagePaths }, { markdownToDoc }, { parseMarkdown }] = await Promise.all([
          import('@bendyline/squisq-formats/html'),
          import('@bendyline/squisq/doc'),
          import('@bendyline/squisq/markdown'),
        ]);
        const prefix = filename.slice(0, filename.lastIndexOf('/') + 1);
        refs = [...collectImagePaths(markdownToDoc(parseMarkdown(markdown)))].map((path) => ({
          path: parseWorkspacePath(path),
          source: {
            kind: 'file' as const,
            rootId: source.rootId!,
            path: parseWorkspacePath(prefix + path),
          },
          mimeType: null,
          altText: null,
          credit: null,
          license: null,
        }));
      }
      let total = bytes.length;
      if (refs.length > 64) throw new Error('A mobile document can include up to 64 linked files.');
      for (const ref of refs) {
        const linked = await readSource(ref.source, owner, grants);
        total += linked.bytes.length;
        if (total > fileLimit) throw new Error('The document and its linked files exceed 16 MiB.');
        const mimeType = ref.mimeType ?? 'application/octet-stream';
        await container.writeFile(ref.path, linked.bytes);
        assets.push({
          path: ref.path,
          mimeType,
          size: linked.bytes.length,
          sha256: await sha256Hex(linked.bytes),
          altText: ref.altText,
          credit: ref.credit,
          license: ref.license,
        });
      }
      input = {
        kind: 'markdown',
        markdown,
        container,
        baseName: filename
          .split('/')
          .at(-1)!
          .replace(/\.(?:md|markdown)$/i, ''),
      };
    }
    if (format === 'pdf') {
      (await import('@bendyline/squisq-formats/pdf')).configurePdfWorker(pdfWorker);
    }
    return { input, format, assets, hash: await sha256Hex(bytes) };
  }

  return {
    async run(name, args, owner, grants) {
      for (const [uri, file] of files) if (file.expires <= Date.now()) files.delete(uri);
      if (name === 'list_roots') {
        return {
          roots: [
            {
              id: 'workspace',
              label: 'Project files',
              read: grants.has('read_file'),
              write: false,
            },
            {
              id: 'artifacts',
              label: 'Project artifacts',
              read: grants.has('read_artifact'),
              write: grants.has('write_artifact'),
            },
          ].filter((root) => root.read || root.write),
        };
      }
      if (name === 'list_themes') {
        const { getThemeSummaries } = await import('@bendyline/squisq/schemas');
        return { themes: getThemeSummaries() };
      }
      if (name === 'list_formats')
        return {
          formats: defaultRegistry()
            .list()
            .map((f) => ({
              id: f.id,
              label: f.label,
              import: !!(f.importDoc || f.importContainer),
              export: !!f.exportDoc,
            })),
        };
      if (name === 'save_artifact') {
        const file = lookup(String(args.artifactUri), owner);
        const to = args.destination as {
          rootId: string;
          path: string;
          ifExists?: string;
          expectedSha256?: string;
        };
        if (!grants.has('write_artifact') || to.rootId !== 'artifacts')
          throw new Error('Choose a writable project artifacts folder.');
        if (
          !to.path
            .toLowerCase()
            .endsWith(`.${file.output.suggestedFilename.split('.').at(-1)!.toLowerCase()}`)
        )
          throw new Error('Keep the exported document’s file extension.');
        const replace = to.ifExists === 'replace';
        if (replace && !to.expectedSha256)
          throw new Error('Inspect the saved document before replacing it.');
        await store.writeFileBytes(
          'artifacts',
          owner.projectId,
          to.path,
          file.output.bytes,
          replace ? { expectedSha256: to.expectedSha256! } : { createOnly: true },
        );
        return {
          destination: { rootId: to.rootId, path: to.path },
          sha256: await sha256Hex(file.output.bytes),
          size: file.output.bytes.length,
        };
      }
      const rawSource =
        name === 'read_doc_as_markdown'
          ? { kind: 'file', rootId: args.artifact ? 'artifacts' : 'workspace', path: args.path }
          : args.source;
      const source = await resolveSource(rawSource, owner, grants);
      const prepared = await prepareConversion(source.input, {
        ...options,
        ...(typeof args.themeId === 'string' ? { themeId: args.themeId } : {}),
        ...(typeof args.transformId === 'string' ? { transformStyle: args.transformId } : {}),
        ...(typeof args.autoTemplates === 'boolean' ? { autoTemplates: args.autoTemplates } : {}),
        ...(typeof args.title === 'string' ? { title: args.title } : {}),
      });
      if (name === 'convert_document') {
        const pending = new Map<string, CachedFile>();
        const results = [];
        const created = Date.now();
        let bytes = 0;
        for (const target of args.targets as Target[]) {
          if (
            target.fidelity === 'editable-native' &&
            !['docx', 'pptx', 'xlsx', 'dbk'].includes(target.format)
          )
            throw new Error('This format supports semantic export.');
          if (target.pageSize && target.format !== 'pdf')
            throw new Error('Page size applies to PDF export.');
          const output = await prepared.convert(target.format, {
            ...(target.title ? { title: target.title } : {}),
            ...(target.pageSize ? { formatOptions: { pdf: { pageSize: target.pageSize } } } : {}),
          });
          bytes += output.bytes.length;
          if (output.bytes.length > fileLimit || bytes > cacheLimit)
            throw new Error(
              'The resulting documents exceed this device’s file limit. Export fewer or smaller documents.',
            );
          const id = crypto.randomUUID();
          const uri = `docblocks://artifacts/${id}`;
          const artifact = {
            id,
            uri,
            format: target.format,
            mimeType: output.mimeType,
            size: output.bytes.length,
            sha256: await sha256Hex(output.bytes),
            sourceFormat: source.format,
            sourceSha256: source.hash,
            suggestedFilename: output.suggestedFilename,
            appliedOptions: Object.entries(target)
              .filter(([key]) => key !== 'format')
              .map(([name, value]) => ({ name, value })),
            engineVersions: [
              {
                name: '@bendyline/squisq-formats',
                version: dependencies['@bendyline/squisq-formats'],
              },
            ],
            createdAt: new Date(created).toISOString(),
            expiresAt: new Date(created + lifetime).toISOString(),
          };
          results.push({
            version: DOCBLOCKS_MCP_WIRE_VERSION,
            kind: 'conversion',
            sourceFormat: source.format,
            targetFormat: target.format,
            artifact,
            fidelity: target.fidelity ?? 'semantic',
            appliedThemeId: args.themeId ?? null,
            appliedTransformId: args.transformId ?? null,
            sourceAssets: source.assets,
            sourceAssetCount: source.assets.length,
            diagnostics: output.warnings.map((message) => ({
              code: 'conversion-warning',
              severity: 'warning',
              stage: 'export',
              format: target.format,
              count: 1,
              message,
              remediation: null,
              retryable: false,
              location: null,
            })),
          });
          pending.set(uri, {
            owner: { id: owner.id, projectId: owner.projectId },
            output,
            expires: created + lifetime,
          });
        }
        let total = bytes + [...files.values()].reduce((n, v) => n + v.output.bytes.length, 0);
        for (const [uri, file] of files) {
          if (total <= cacheLimit && files.size + pending.size <= 64) break;
          total -= file.output.bytes.length;
          files.delete(uri);
        }
        for (const [uri, file] of pending) files.set(uri, file);
        return { results };
      }
      const markdown = new TextDecoder().decode((await prepared.convert('md')).bytes);
      if (name === 'read_doc_as_markdown')
        return {
          sourcePath: args.path,
          markdown: markdown.slice(0, 32000),
          truncated: markdown.length > 32000,
        };
      const blocks = markdown
        .split(/\n\s*\n/)
        .flatMap((paragraph) => paragraph.match(/[\s\S]{1,1600}/gu) ?? []);
      const cursor = Number(args.cursor ?? args.startIndex ?? 0);
      const limit = Number(args.maxItems ?? args.maxBlocks ?? 12);
      const items = blocks
        .slice(cursor, cursor + limit)
        .map((text, i) => ({ index: cursor + i, text }));
      return {
        kind: name === 'preview_document' ? 'preview' : 'inspection',
        sourceFormat: source.format,
        sourceSha256: source.hash,
        previewBasis: 'reconstructed-import',
        totalItems: blocks.length,
        items,
        nextCursor: cursor + items.length < blocks.length ? cursor + items.length : null,
      };
    },
  };
}

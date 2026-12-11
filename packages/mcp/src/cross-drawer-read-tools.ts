import {
  GEZEL_TOOL_DESCRIPTIONS,
  type ReadWorkspaceFilesResponse,
  WORKSPACE_READ_MAX_FILES,
  WORKSPACE_READ_MAX_RANGE_LINES,
  type WorkspaceReadFileRequest,
  type WorkspaceReadFileSuccess,
  cappedWorkspaceReadEnd,
  cappedWorkspaceReadRange,
  formatWorkspaceRead,
  renderExactToolCall,
  withLineNumbers,
  workspaceReadHint,
  workspaceReadRangeError,
  workspaceReadRangeLabel,
} from '@bendyline/gezel';
import {
  ReadArtifactInputSchema,
  ReadFileInputSchema,
  binaryDocumentExtension,
  isBinaryDocumentPath,
} from '@bendyline/gezel';
import type { GezelClient } from '@bendyline/gezel-client';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { artifactNotFoundText } from './artifact-not-found.js';
import type { LinkedWorkspaceTarget } from './linked-workspace.js';
import { closestFileNames } from './near-miss.js';
import { errorResult } from './tool-contracts.js';

type ConcreteWorkspaceTarget = Exclude<LinkedWorkspaceTarget, { kind: 'links-root' }>;

interface CrossDrawerReadDependencies {
  server: McpServer;
  api: GezelClient;
  projectId: string;
  readWorkspaceFile(path: string): Promise<{ content: string }>;
  readWorkspaceFiles(
    requests: readonly WorkspaceReadFileRequest[],
  ): Promise<ReadWorkspaceFilesResponse>;
  concreteWorkspaceTarget(path: string): Promise<ConcreteWorkspaceTarget>;
  workspaceClient(target: ConcreteWorkspaceTarget): GezelClient;
  normalizeArtifactPath(path: string): string;
  workspaceCollisionForArtifactPath(
    path: string,
  ): Promise<{ kind: 'file' | 'dir'; path: string } | null>;
  toolIsAuthorized(name: string): boolean;
  unwrapApiError(error: unknown): string;
}

type ArtifactSliceArgs = {
  startLine?: number;
  endLine?: number;
  lines?: { start: number; count: number };
  head?: number;
  tail?: number;
};

async function artifactCollisionForWorkspacePath(
  dependencies: CrossDrawerReadDependencies,
  path: string,
): Promise<string | null> {
  try {
    if ((await dependencies.concreteWorkspaceTarget(path)).kind === 'linked') return null;
    const cleanPath = dependencies.normalizeArtifactPath(path);
    const result = await dependencies.api.readProjectArtifactSlice(
      dependencies.projectId,
      cleanPath,
      { head: 0 },
    );
    return result.kind === 'found' && !result.fuzzy ? result.path : null;
  } catch {
    // Preserve the workspace read's ordinary near-match handling when the
    // artifact lookup itself is unavailable.
    return null;
  }
}

function artifactSliceArgsError(args: ArtifactSliceArgs): string | null {
  const canonicalRange = args.startLine !== undefined || args.endLine !== undefined;
  const modes = [
    canonicalRange,
    args.lines !== undefined,
    args.head !== undefined,
    args.tail !== undefined,
  ];
  if (modes.filter(Boolean).length > 1) {
    return 'pass only one slice shape: startLine/endLine, lines, head, or tail';
  }
  if (canonicalRange) return workspaceReadRangeError(args);
  return null;
}

function artifactSliceOpts(args: ArtifactSliceArgs): {
  lines?: { start: number; count: number };
  head?: number;
  tail?: number;
} {
  if (args.startLine !== undefined || args.endLine !== undefined) {
    const start = args.startLine ?? 1;
    return {
      lines: {
        start,
        count:
          args.endLine === undefined ? WORKSPACE_READ_MAX_RANGE_LINES : args.endLine - start + 1,
      },
    };
  }
  if (args.lines) return { lines: args.lines };
  if (typeof args.head === 'number') return { head: args.head };
  if (typeof args.tail === 'number') return { tail: args.tail };
  return {};
}

function artifactSliceStart(
  args: ArtifactSliceArgs,
  totalLines: number,
  linesReturned: number,
): number {
  if (args.startLine !== undefined) return args.startLine;
  if (args.lines) return args.lines.start;
  if (typeof args.tail === 'number') return Math.max(1, totalLines - linesReturned + 1);
  return 1;
}

function reroutedReadNotice(
  requestedTool: 'read_file' | 'read_files' | 'read_artifact' | 'read_artifacts',
  resolvedTool: 'read_file' | 'read_artifact' | 'read_doc_as_markdown',
  surface: 'workspace' | 'artifact',
  path: string,
): string {
  if (resolvedTool === 'read_doc_as_markdown') {
    return `[Rerouted ${requestedTool} → read_doc_as_markdown]\nOpened ${JSON.stringify(path)} as a binary office document and converted it to markdown; reading it as text would have returned container bytes. Call read_doc_as_markdown directly for other documents.`;
  }
  return `[Rerouted ${requestedTool} → ${resolvedTool}]\nOpened ${surface} file ${JSON.stringify(path)}. Use ${
    surface === 'artifact' ? 'read_artifact/write_artifact' : 'read_file/workspace write tools'
  } for subsequent operations on this path.`;
}

/**
 * `read_file` on an office document used to decode the container as UTF-8 and
 * hand the model line-numbered mojibake — `1→PK\x03\x04…[Content_Types].xml…`
 * for a DOCX. Wild-caught on the first binary-source PowerPoint trial: two
 * different gezels each "read" the brief this way, believed they had the
 * source, and the run produced no deck. The step prompt's "never interpret
 * binary bytes as text" is unenforceable while the tool cheerfully does it.
 *
 * Reroute rather than refuse. The sibling artifact-collision path already
 * establishes the pattern — serve the right content and SAY what was
 * substituted — and an error would be worse here than useless: a small model
 * that gets one tends to retry the same call, which is the loop shape the
 * repeat tracker exists to kill. `read_artifact` takes the same path for
 * documents in the artifacts drawer — uploaded craftbook inputs, mostly.
 */
// Images, audio, video, fonts and archives have no text to read. A
// `read_artifact` on a generated PNG decoded 532,946 characters of bytes;
// truncated to 105,000 they still overflowed the 65,536-token context, and the
// pet-shop page was never written (Nemotron 3.5 Lightning, 2026-10-15; LFM2.5
// the same way on 2026-10-13). SVG is text and stays readable.
const BINARY_MEDIA_EXTENSIONS = new Set(
  (
    'png jpg jpeg gif webp bmp ico avif tif tiff heic ' +
    'mp3 wav ogg flac m4a mp4 mov webm woff woff2 ttf otf zip gz'
  ).split(' '),
);

function binaryMediaExtension(path: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(path.trim())?.[1]?.toLowerCase();
  return ext && BINARY_MEDIA_EXTENSIONS.has(ext) ? ext : null;
}

// Pictures a model that sees images can open with read_image_as_base64.
const VIEWABLE_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);

function binaryMediaReadResult(
  requestedTool: 'read_file' | 'read_files' | 'read_artifact' | 'read_artifacts',
  path: string,
  ext: string,
  canViewImages: boolean,
): { content: Array<{ type: 'text'; text: string }>; structuredContent: Record<string, unknown> } {
  const artifact = requestedTool === 'read_artifact' || requestedTool === 'read_artifacts';
  // Only when this session may call it: a model that cannot see images has
  // the tool withheld, and "its bytes carry nothing you can use" is then true.
  const view =
    canViewImages && VIEWABLE_IMAGE_EXTENSIONS.has(ext)
      ? renderExactToolCall('read_image_as_base64', {
          path,
          ...(artifact ? { artifact: true } : {}),
        })
      : null;
  const text = view
    ? `${requestedTool} "${path}": this is a ${ext.toUpperCase()} picture, not text, so it was not read as text. To look at it, call ${view}.`
    : `${requestedTool} "${path}": this is a binary ${ext.toUpperCase()} file, not text, so it was not read. Its bytes carry nothing you can use here; refer to the file by its path instead (for example in an <img> or <audio> element).`;
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: {
      requestedTool,
      requestedPath: path,
      binary: true,
      extension: ext,
      ...(view ? { viewWith: 'read_image_as_base64' } : {}),
    },
  };
}

async function rerouteBinaryDocumentRead(
  dependencies: CrossDrawerReadDependencies,
  path: string,
  surface: 'workspace' | 'artifact',
  batch = false,
): Promise<{
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
} | null> {
  const { api, projectId, toolIsAuthorized, unwrapApiError } = dependencies;
  const artifact = surface === 'artifact';
  const requestedTool = artifact
    ? batch
      ? 'read_artifacts'
      : 'read_artifact'
    : batch
      ? 'read_files'
      : 'read_file';
  const media = binaryMediaExtension(path);
  if (media) {
    return binaryMediaReadResult(
      requestedTool,
      path,
      media,
      toolIsAuthorized('read_image_as_base64'),
    );
  }
  if (!isBinaryDocumentPath(path)) return null;
  const exactCall = renderExactToolCall('read_doc_as_markdown', {
    path,
    ...(artifact ? { artifact: true } : {}),
  });
  if (!toolIsAuthorized('read_doc_as_markdown')) {
    const kind = binaryDocumentExtension(path)?.toUpperCase() ?? 'office';
    return {
      content: [
        {
          type: 'text' as const,
          text: `${requestedTool} "${path}": this is a binary ${kind} document, not text. Reading it as text returns container bytes, not its content. \`read_doc_as_markdown\` is not authorized for this session — hand this source to a gezel that has it (${exactCall}).`,
        },
      ],
    };
  }
  try {
    const res = await api.toolReadDocAsMarkdown(projectId, {
      path,
      ...(artifact ? { artifact: true } : {}),
    });
    if (!res.found) return null;
    const notice = reroutedReadNotice(requestedTool, 'read_doc_as_markdown', surface, path);
    const head = `${res.sourcePath} → ${res.markdownPath}${res.truncated ? ' (truncated)' : ''}`;
    return {
      content: [
        { type: 'text' as const, text: `${notice}\n\n${head}\n---\n${res.markdown ?? ''}` },
      ],
      structuredContent: {
        requestedTool,
        requestedPath: path,
        resolvedTool: 'read_doc_as_markdown',
        resolvedSurface: surface,
        resolvedPath: res.sourcePath,
        rerouted: true,
        content: res.markdown ?? '',
        truncated: res.truncated ?? false,
      },
    };
  } catch (error) {
    // Conversion is best-effort. A failure falls through to the ordinary read
    // so a corrupt or unsupported container still reports its real error.
    void unwrapApiError(error);
    return null;
  }
}

export function registerWorkspaceReadTools(dependencies: CrossDrawerReadDependencies): void {
  const {
    server,
    api,
    projectId,
    readWorkspaceFile,
    readWorkspaceFiles,
    concreteWorkspaceTarget,
    workspaceClient,
    toolIsAuthorized,
    unwrapApiError,
  } = dependencies;

  server.tool(
    'read_file',
    GEZEL_TOOL_DESCRIPTIONS.read_file,
    ReadFileInputSchema.extend({
      endLine: z
        .number()
        .int()
        .min(1)
        .max(10_000_000)
        .optional()
        .describe(
          `1-based last line to return (inclusive). Maximum ${WORKSPACE_READ_MAX_RANGE_LINES} lines per ranged read; omit to read the next bounded chunk.`,
        ),
    }).shape,
    async ({ path, startLine, endLine: requestedEndLine, raw }) => {
      const endLine = cappedWorkspaceReadEnd(startLine, requestedEndLine);
      try {
        // Before any range maths: a binary document has no lines to slice.
        const rerouted = await rerouteBinaryDocumentRead(dependencies, path, 'workspace');
        if (rerouted) return rerouted;
        const rangeError = workspaceReadRangeError({ startLine, endLine });
        if (rangeError) throw new Error(rangeError);
        if (raw && (startLine !== undefined || endLine !== undefined)) {
          throw new Error(
            '`raw: true` cannot be combined with a line range; omit `raw` for a numbered range',
          );
        }
        if (startLine === undefined && endLine === undefined) {
          const result = await readWorkspaceFile(path);
          return {
            content: [
              {
                type: 'text' as const,
                text: raw ? result.content : withLineNumbers(result.content),
              },
            ],
          };
        }

        const response = await readWorkspaceFiles([
          {
            path,
            ...(startLine !== undefined ? { startLine } : {}),
            ...(endLine !== undefined ? { endLine } : {}),
          },
        ]);
        const result = response.results[0];
        if (!result) throw new Error('ranged read returned no result');
        if (result.status === 'error') throw new Error(`[${result.code}] ${result.error}`);
        return {
          content: [{ type: 'text' as const, text: formatWorkspaceRead(result, raw === true) }],
        };
      } catch (error) {
        const base = unwrapApiError(error);
        let text = `read_file "${path}": ${base}`;
        if (/not found|404|no such file/i.test(base)) {
          const artifactCollision = await artifactCollisionForWorkspacePath(dependencies, path);
          if (artifactCollision) {
            const exactCall = renderExactToolCall('read_artifact', {
              path: artifactCollision,
              ...(startLine !== undefined ? { startLine } : {}),
              ...(endLine !== undefined ? { endLine } : {}),
            });
            if (!toolIsAuthorized('read_artifact')) {
              text += `. A project artifact exists at "${artifactCollision}", but read_artifact is not authorized for this session.`;
              return errorResult(text, {
                retryable: false,
                hint: `Delegate to a gezel with artifact read access to run ${exactCall}`,
              });
            }
            try {
              const artifact = await api.readProjectArtifactSlice(
                projectId,
                artifactCollision,
                artifactSliceOpts({ startLine, endLine }),
              );
              if (artifact.kind === 'found' && !artifact.fuzzy) {
                const sliceStart = artifactSliceStart(
                  { startLine, endLine },
                  artifact.totalLines,
                  artifact.linesReturned,
                );
                const body = raw
                  ? artifact.content
                  : withLineNumbers(artifact.content, sliceStart) || '(no lines returned)';
                const notice = reroutedReadNotice(
                  'read_file',
                  'read_artifact',
                  'artifact',
                  artifact.path,
                );
                return {
                  content: [{ type: 'text' as const, text: `${notice}\n\n${body}` }],
                  structuredContent: {
                    requestedTool: 'read_file',
                    requestedPath: path,
                    resolvedTool: 'read_artifact',
                    resolvedSurface: 'artifact',
                    resolvedPath: artifact.path,
                    rerouted: true,
                    content: artifact.content,
                    startLine: sliceStart,
                    endLine: sliceStart + Math.max(0, artifact.linesReturned - 1),
                    totalLines: artifact.totalLines,
                    hasMore: artifact.hasMore,
                  },
                };
              }
            } catch (fallbackError) {
              return errorResult(
                `${text}. The automatic artifact fallback failed: ${unwrapApiError(fallbackError)}`,
                { retryable: true, hint: exactCall },
              );
            }
            return errorResult(`${text}. The artifact disappeared before it could be opened.`, {
              retryable: true,
              hint: exactCall,
            });
          }
          try {
            const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
            const targetDir = await concreteWorkspaceTarget(dir);
            const listing = await workspaceClient(targetDir).listProjectWorkspace(
              targetDir.projectId,
              targetDir.path,
              false,
            );
            const names = listing.files
              .filter((file) => !file.isDirectory)
              .map((file) => file.path.split('/').pop() ?? file.path);
            const target = path.split('/').pop() ?? path;
            const near = closestFileNames(target, names);
            const where = dir === '' ? 'the project root' : `${dir}/`;
            if (near.length > 0) {
              text += `. Nearest existing in ${where}: ${near.join(', ')}`;
            } else if (names.length > 0) {
              text += `. ${where} contains: ${names.slice(0, 10).join(', ')}${names.length > 10 ? ', …' : ''}`;
            }
          } catch {
            // Listing failed (the directory itself is missing); keep the base error.
          }
        }
        return { content: [{ type: 'text' as const, text }], isError: true };
      }
    },
  );

  server.tool(
    'read_files',
    `Read up to ${WORKSPACE_READ_MAX_FILES} known workspace files or line ranges in one call. Pass simple \`paths\` for whole-file first chunks, or richer \`files\` entries with inclusive startLine/endLine ranges; pass exactly one of those fields. Use this for independent files you already identified and grep_files/find_files first when paths are unknown. Results stay in request order and report item-level errors without discarding successful reads.`,
    {
      files: z
        .array(
          z.object({
            path: z.string().min(1).max(4096).describe('Workspace-relative file path.'),
            startLine: z
              .number()
              .int()
              .min(1)
              .max(10_000_000)
              .optional()
              .describe('1-based first line to return (inclusive). Defaults to 1.'),
            endLine: z
              .number()
              .int()
              .min(1)
              .max(10_000_000)
              .optional()
              .describe(
                `1-based last line to return (inclusive); at most ${WORKSPACE_READ_MAX_RANGE_LINES} lines.`,
              ),
          }),
        )
        .min(1)
        .max(WORKSPACE_READ_MAX_FILES)
        .optional()
        .describe('Files/ranges to read, in the order their results should be returned.'),
      paths: z
        .array(z.string().min(1).max(4096))
        .min(1)
        .max(WORKSPACE_READ_MAX_FILES)
        .optional()
        .describe(
          'Simple workspace-relative paths. Use `files` instead when any path needs a range.',
        ),
    },
    async ({ files, paths }) => {
      try {
        if ((files === undefined) === (paths === undefined)) {
          throw new Error('pass exactly one of `paths` or `files`');
        }
        const requested: WorkspaceReadFileRequest[] =
          files ?? paths?.map((path) => ({ path })) ?? [];
        const requests = requested.map(cappedWorkspaceReadRange);
        for (const request of requests) {
          const rangeError = workspaceReadRangeError(request);
          if (rangeError) throw new Error(`${request.path}: ${rangeError}`);
        }
        // Office documents convert and media files are named, as `read_file` does. A
        // batch read used to answer a .pptx with "file contains NUL bytes", and a
        // reviewer told the owner the deck could not be opened (2026-11-12).
        const binaryReads = await Promise.all(
          requests.map((request) =>
            rerouteBinaryDocumentRead(dependencies, request.path, 'workspace', true),
          ),
        );
        const textRequests = requests.filter((_, index) => !binaryReads[index]);
        const response =
          textRequests.length > 0 ? await readWorkspaceFiles(textRequests) : { results: [] };
        const textResults = await Promise.all(
          response.results.map(async (result, index) => {
            if (result.status !== 'error' || result.code !== 'path-not-found') {
              return { ...result, resolvedSurface: 'workspace' as const, rerouted: false as const };
            }
            const request = textRequests[index]!;
            const collision = await artifactCollisionForWorkspacePath(dependencies, request.path);
            if (!collision) {
              return { ...result, resolvedSurface: 'workspace' as const, rerouted: false as const };
            }
            if (!toolIsAuthorized('read_artifact')) {
              return {
                status: 'error' as const,
                path: request.path,
                code: 'artifact-read-unauthorized',
                error: `${result.error}. An artifact exists at "${collision}", but read_artifact is not authorized for this session.`,
                requestedPath: request.path,
                resolvedPath: collision,
                resolvedSurface: 'artifact' as const,
                rerouted: false as const,
              };
            }
            try {
              const artifact = await api.readProjectArtifactSlice(
                projectId,
                collision,
                artifactSliceOpts(request),
              );
              if (artifact.kind !== 'found' || artifact.fuzzy) {
                return {
                  ...result,
                  resolvedSurface: 'workspace' as const,
                  rerouted: false as const,
                };
              }
              const start = artifactSliceStart(
                request,
                artifact.totalLines,
                artifact.linesReturned,
              );
              const end = start + Math.max(0, artifact.linesReturned - 1);
              return {
                status: 'ok' as const,
                path: request.path,
                content: artifact.content,
                startLine: start,
                endLine: end,
                linesReturned: artifact.linesReturned,
                bytesReturned: artifact.bytesReturned,
                scannedBytes: artifact.totalBytes,
                totalLines: artifact.totalLines,
                totalBytes: artifact.totalBytes,
                eof: !artifact.hasMore,
                completeFile: artifact.linesReturned === artifact.totalLines,
                hasMore: artifact.hasMore,
                ...(artifact.hasMore ? { nextStartLine: end + 1 } : {}),
                truncated: artifact.hasMore,
                ...(artifact.hasMore ? { truncationReason: 'line-limit' as const } : {}),
                requestedPath: request.path,
                resolvedPath: artifact.path,
                resolvedSurface: 'artifact' as const,
                rerouted: true as const,
              };
            } catch (fallbackError) {
              return {
                ...result,
                error: `${result.error}. Automatic artifact fallback failed: ${unwrapApiError(fallbackError)}`,
                resolvedSurface: 'workspace' as const,
                rerouted: false as const,
              };
            }
          }),
        );
        let nextText = 0;
        const entries = requests.map((request, position) => {
          const binary = binaryReads[position];
          if (binary) return binaryBatchEntry('workspace', request.path, binary);
          return textBatchEntry(textResults[nextText++]!);
        });
        const index = entries.map((entry, position) => `${position + 1} ${entry.line}`);
        const okCount = entries.filter((entry) => entry.structured.status === 'ok').length;
        const allFailed = entries.length > 0 && okCount === 0;
        return {
          content: [
            {
              type: 'text' as const,
              text: `[read_files requested=${entries.length} ok=${okCount} errors=${entries.length - okCount}]\n${index.join('\n')}\n\n${entries.map((entry) => entry.section).join('\n\n')}`,
            },
          ],
          structuredContent: { results: entries.map((entry) => entry.structured) },
          ...(allFailed ? { isError: true } : {}),
        };
      } catch (error) {
        return {
          content: [{ type: 'text' as const, text: `read_files failed: ${unwrapApiError(error)}` }],
          isError: true,
        };
      }
    },
  );
}

type WorkspaceBatchResult =
  | (Extract<ReadWorkspaceFilesResponse['results'][number], { status: 'ok' }> & {
      resolvedSurface: 'workspace' | 'artifact';
      rerouted: boolean;
      resolvedPath?: string;
    })
  | {
      status: 'error';
      path: string;
      code: string;
      error: string;
      resolvedSurface: 'workspace' | 'artifact';
      rerouted: boolean;
      requestedPath?: string;
      resolvedPath?: string;
    };

interface BatchEntry {
  line: string;
  section: string;
  structured: Record<string, unknown> & { status: 'ok' | 'error' };
}

/**
 * A converted document keeps the `--- <path> (lines=…) ---` header of a text
 * read: the evidence ledger numbers each file of a batch by that header.
 */
function binaryBatchEntry(
  surface: 'workspace' | 'artifact',
  path: string,
  read: {
    content: Array<{ type: 'text'; text: string }>;
    structuredContent?: Record<string, unknown>;
  },
): BatchEntry {
  const text = read.content.map((item) => item.text).join('\n');
  const converted = read.structuredContent?.rerouted === true;
  if (!converted) {
    return {
      line: `ERROR ${path} [binary-file] not text; not read`,
      section: `--- ${path} [ERROR: binary-file] ---\n${text}`,
      structured: {
        path,
        status: 'error',
        code: 'binary-file',
        error: text,
        resolvedSurface: surface,
        rerouted: false,
      },
    };
  }
  const markdown = String(read.structuredContent?.content ?? '');
  const lines = markdown.split('\n').length;
  const truncated = read.structuredContent?.truncated === true;
  const ext = binaryDocumentExtension(path)?.toUpperCase() ?? 'document';
  return {
    line: `OK ${path} lines=1-${lines} converted=read_doc_as_markdown${truncated ? ' truncated' : ' complete'}`,
    section: `--- ${path} (lines=1-${lines} converted from ${ext}) ---\n${text}`,
    structured: {
      path,
      status: 'ok',
      content: markdown,
      startLine: 1,
      endLine: lines,
      completeFile: !truncated,
      resolvedSurface: surface,
      rerouted: true,
    },
  };
}

function textBatchEntry(result: WorkspaceBatchResult): BatchEntry {
  if (result.status === 'error') {
    return {
      line: `ERROR ${result.path} [${result.code}] ${result.error}`,
      section: `--- ${result.path} [ERROR: ${result.code}] ---\n${result.error}`,
      structured: {
        path: result.path,
        status: result.status,
        code: result.code,
        error: result.error,
        ...(result.requestedPath !== undefined ? { requestedPath: result.requestedPath } : {}),
        ...(result.resolvedPath !== undefined ? { resolvedPath: result.resolvedPath } : {}),
        resolvedSurface: result.resolvedSurface,
        rerouted: result.rerouted,
      },
    };
  }
  const range = workspaceReadRangeLabel(result);
  const next = result.nextStartLine ? ` nextStartLine=${result.nextStartLine}` : '';
  const route = result.rerouted ? ` rerouted=artifact:${result.resolvedPath}` : '';
  const body = withLineNumbers(result.content, result.startLine) || '(no lines returned)';
  const notice = result.rerouted
    ? `${reroutedReadNotice('read_files', 'read_artifact', 'artifact', result.resolvedPath ?? result.path)}\n`
    : '';
  return {
    line: `OK ${result.path} ${range}${result.completeFile ? ' complete' : ''}${next}${route}`,
    section: `--- ${result.path} (${range}) ---\n${notice}${body}${workspaceReadHint(result)}`,
    structured: {
      path: result.path,
      status: result.status,
      content: result.content,
      startLine: result.startLine,
      endLine: result.endLine,
      completeFile: result.completeFile,
      totalLines: result.totalLines,
      hasMore: result.hasMore,
      nextStartLine: result.nextStartLine,
      resolvedSurface: result.resolvedSurface,
      rerouted: result.rerouted,
      ...(result.resolvedPath !== undefined ? { resolvedPath: result.resolvedPath } : {}),
    },
  };
}

export function registerArtifactReadTools(dependencies: CrossDrawerReadDependencies): void {
  const {
    server,
    api,
    projectId,
    readWorkspaceFile,
    readWorkspaceFiles,
    normalizeArtifactPath,
    workspaceCollisionForArtifactPath,
    toolIsAuthorized,
    unwrapApiError,
  } = dependencies;

  server.tool(
    'read_artifact',
    GEZEL_TOOL_DESCRIPTIONS.read_artifact,
    ReadArtifactInputSchema.extend({
      endLine: z
        .number()
        .int()
        .min(1)
        .max(10_000_000)
        .optional()
        .describe(
          `Canonical 1-based last line to return (inclusive); at most ${WORKSPACE_READ_MAX_RANGE_LINES} lines.`,
        ),
      lines: z
        .object({
          start: z.number().int().min(1).describe('1-indexed first line to return.'),
          count: z.number().int().min(0).describe('Number of lines to return.'),
        })
        .optional()
        .describe('Legacy range shape; prefer `startLine` / `endLine`.'),
      head: z.number().int().min(0).optional().describe('Legacy: read just the first N lines.'),
      tail: z.number().int().min(0).optional().describe('Legacy: read just the last N lines.'),
    }).shape,
    async ({ path, startLine, endLine, lines, head, tail }) => {
      const sliceArgs = {
        startLine,
        endLine: cappedWorkspaceReadEnd(startLine, endLine),
        lines,
        head,
        tail,
      };
      const sliceError = artifactSliceArgsError(sliceArgs);
      if (sliceError) return errorResult(`read_artifact "${path}": ${sliceError}`);
      const opts = artifactSliceOpts(sliceArgs);
      const clean = normalizeArtifactPath(path);
      const rerouted = await rerouteBinaryDocumentRead(dependencies, clean, 'artifact');
      if (rerouted) return rerouted;
      const result = await api.readProjectArtifactSlice(projectId, clean, opts);
      if (result.kind === 'missing') {
        const workspaceCollision = await workspaceCollisionForArtifactPath(clean);
        if (workspaceCollision) {
          const tool = workspaceCollision.kind === 'dir' ? 'list_dir' : 'read_file';
          const exactCall = renderExactToolCall(tool, { path: workspaceCollision.path });
          if (workspaceCollision.kind === 'dir' || !toolIsAuthorized('read_file')) {
            return errorResult(
              `Artifact "${path}" not found, but a workspace ${workspaceCollision.kind} exists at "${workspaceCollision.path}". ${tool} is not authorized for this session or cannot be safely substituted for this request.`,
              {
                retryable: false,
                hint: `Delegate to a gezel with workspace access to run ${exactCall}`,
              },
            );
          }
          try {
            let content: string;
            let firstLine = 1;
            let totalLines: number | undefined;
            let hasMore = false;
            const emptySliceRequested =
              head === 0 || tail === 0 || (lines !== undefined && lines.count === 0);
            if (emptySliceRequested) {
              const workspace = await readWorkspaceFile(workspaceCollision.path);
              totalLines = workspace.content.split('\n').length;
              content = '';
              firstLine = lines?.start ?? (tail === 0 ? totalLines + 1 : 1);
              hasMore = totalLines > 0;
            } else if (typeof tail === 'number') {
              const workspace = await readWorkspaceFile(workspaceCollision.path);
              const allLines = workspace.content.split('\n');
              const selected = allLines.slice(Math.max(0, allLines.length - tail));
              content = selected.join('\n');
              firstLine = Math.max(1, allLines.length - selected.length + 1);
              totalLines = allLines.length;
              hasMore = selected.length < allLines.length;
            } else {
              const request: WorkspaceReadFileRequest = lines
                ? {
                    path: workspaceCollision.path,
                    startLine: lines.start,
                    endLine: lines.start + Math.max(0, lines.count - 1),
                  }
                : typeof head === 'number'
                  ? { path: workspaceCollision.path, startLine: 1, endLine: Math.max(1, head) }
                  : startLine !== undefined || endLine !== undefined
                    ? {
                        path: workspaceCollision.path,
                        ...(startLine !== undefined ? { startLine } : {}),
                        ...(sliceArgs.endLine !== undefined ? { endLine: sliceArgs.endLine } : {}),
                      }
                    : { path: workspaceCollision.path };
              if (request.startLine === undefined && request.endLine === undefined) {
                const workspace = await readWorkspaceFile(workspaceCollision.path);
                content = workspace.content;
                totalLines = content.split('\n').length;
              } else {
                const workspace = (await readWorkspaceFiles([request])).results[0];
                if (!workspace || workspace.status === 'error') {
                  throw new Error(
                    workspace?.status === 'error'
                      ? workspace.error
                      : 'workspace read returned no result',
                  );
                }
                content = workspace.content;
                firstLine = workspace.startLine;
                totalLines = workspace.totalLines;
                hasMore = workspace.hasMore;
              }
            }
            const notice = reroutedReadNotice(
              'read_artifact',
              'read_file',
              'workspace',
              workspaceCollision.path,
            );
            return {
              content: [{ type: 'text' as const, text: `${notice}\n\n${content}` }],
              structuredContent: {
                requestedTool: 'read_artifact',
                requestedPath: path,
                resolvedTool: 'read_file',
                resolvedSurface: 'workspace',
                resolvedPath: workspaceCollision.path,
                rerouted: true,
                content,
                startLine: firstLine,
                ...(totalLines !== undefined ? { totalLines } : {}),
                hasMore,
              },
            };
          } catch (fallbackError) {
            return errorResult(
              `Artifact "${path}" was not found and its automatic workspace fallback failed: ${unwrapApiError(fallbackError)}`,
              { retryable: true, hint: exactCall },
            );
          }
        }
        return {
          content: [
            {
              type: 'text' as const,
              text: artifactNotFoundText(path, toolIsAuthorized('list_artifacts')),
            },
          ],
          isError: true,
        };
      }
      if (result.kind === 'ambiguous') {
        return {
          content: [
            {
              type: 'text' as const,
              text: `"${path}" matches multiple artifacts. Call read_artifact again with a full path:\n${result.candidates.map((candidate) => `  • ${candidate}`).join('\n')}`,
            },
          ],
          isError: true,
        };
      }
      const header = result.fuzzy ? `(matched ${result.path} by basename)\n` : '';
      const sliceStart = artifactSliceStart(sliceArgs, result.totalLines, result.linesReturned);
      const sliceEnd = sliceStart + Math.max(0, result.linesReturned - 1);
      const emptyRequested = head === 0 || tail === 0 || lines?.count === 0;
      const beyondEnd =
        !emptyRequested && result.linesReturned === 0 && sliceStart > result.totalLines;
      let sliceTail = '';
      if (beyondEnd) {
        // The service's legacy hasMore also counts omitted *earlier* lines.
        // Treating that as forward pagination sent a local reviewer into a
        // loop requesting lines 1201–1600 of a 172-line artifact until timeout.
        sliceTail = `\n\n[End of file: ${result.totalLines} total lines. No lines exist at or after requested startLine ${sliceStart}; do not page further.]`;
      } else if (emptyRequested) {
        sliceTail = `\n\n[No lines requested; file has ${result.totalLines} total lines.]`;
      } else if (result.linesReturned !== result.totalLines) {
        const earlier = sliceStart > 1 ? ' Earlier lines are not included in this slice.' : '';
        const nextStart = sliceEnd + 1;
        const continuation =
          nextStart <= result.totalLines
            ? ` Next: ${renderExactToolCall('read_artifact', { path: result.path, startLine: nextStart, endLine: Math.min(result.totalLines, nextStart + WORKSPACE_READ_MAX_RANGE_LINES - 1) })}`
            : ' End of file; no later lines.';
        sliceTail = `\n\n[lines ${sliceStart}-${sliceEnd} of ${result.totalLines}.${earlier}${continuation}]`;
      }
      return {
        content: [{ type: 'text' as const, text: header + result.content + sliceTail }],
        structuredContent: {
          requestedPath: clean,
          resolvedPath: result.path,
          fuzzy: result.fuzzy,
          content: result.content,
          startLine: sliceStart,
          endLine: sliceEnd,
          linesReturned: result.linesReturned,
          totalLines: result.totalLines,
          hasMore: emptyRequested
            ? result.totalLines > 0
            : !beyondEnd && sliceEnd < result.totalLines,
        },
      };
    },
  );

  server.tool(
    'read_artifacts',
    `Read up to ${WORKSPACE_READ_MAX_FILES} known artifact files or inclusive line ranges in one call. Paths must come from \`list_artifacts\` and stay relative to the artifact root. Pass simple \`paths\` for first chunks, or \`files\` entries with the same \`startLine\`/\`endLine\` shape as \`read_files\`; pass exactly one field. Exact workspace-file mistakes are safely rerouted only when \`read_file\` is authorized. Results stay in request order and preserve item-level errors.`,
    {
      files: z
        .array(
          z.object({
            path: z.string().min(1).max(4096).describe('Artifact-root-relative path.'),
            startLine: z
              .number()
              .int()
              .min(1)
              .max(10_000_000)
              .optional()
              .describe('1-based first line to return (inclusive). Defaults to 1.'),
            endLine: z
              .number()
              .int()
              .min(1)
              .max(10_000_000)
              .optional()
              .describe(
                `1-based last line to return (inclusive); at most ${WORKSPACE_READ_MAX_RANGE_LINES} lines.`,
              ),
          }),
        )
        .min(1)
        .max(WORKSPACE_READ_MAX_FILES)
        .optional()
        .describe('Artifact files/ranges to read, in request order.'),
      paths: z
        .array(z.string().min(1).max(4096))
        .min(1)
        .max(WORKSPACE_READ_MAX_FILES)
        .optional()
        .describe('Simple artifact-root-relative paths. Use `files` for ranges.'),
    },
    async ({ files, paths }) => {
      if ((files === undefined) === (paths === undefined)) {
        return errorResult('read_artifacts failed: pass exactly one of `paths` or `files`');
      }
      const requested: WorkspaceReadFileRequest[] = files ?? paths?.map((path) => ({ path })) ?? [];
      const requests = requested.map(cappedWorkspaceReadRange);
      for (const request of requests) {
        const rangeError = workspaceReadRangeError(request);
        if (rangeError) return errorResult(`read_artifacts failed: ${request.path}: ${rangeError}`);
      }

      // Office documents convert and media files are named, as `read_artifact`
      // does; the slice read would decode a .pptx's container bytes as text.
      const binaryReads = await Promise.all(
        requests.map((request) =>
          rerouteBinaryDocumentRead(
            dependencies,
            normalizeArtifactPath(request.path),
            'artifact',
            true,
          ),
        ),
      );
      const textRequests = requests.filter((_, index) => !binaryReads[index]);
      const results = await Promise.all(
        textRequests.map(async (request) => {
          const clean = normalizeArtifactPath(request.path);
          try {
            const artifact = await api.readProjectArtifactSlice(
              projectId,
              clean,
              artifactSliceOpts(request),
            );
            if (artifact.kind === 'found') {
              const start = artifactSliceStart(
                request,
                artifact.totalLines,
                artifact.linesReturned,
              );
              const end = start + Math.max(0, artifact.linesReturned - 1);
              return {
                status: 'ok' as const,
                path: request.path,
                content: artifact.content,
                startLine: start,
                endLine: end,
                completeFile: artifact.linesReturned === artifact.totalLines,
                totalLines: artifact.totalLines,
                hasMore: artifact.hasMore,
                ...(artifact.hasMore ? { nextStartLine: end + 1 } : {}),
                resolvedSurface: 'artifact' as const,
                resolvedPath: artifact.path,
                rerouted: false,
                fuzzy: artifact.fuzzy,
              };
            }
            if (artifact.kind === 'ambiguous') {
              return {
                status: 'error' as const,
                path: request.path,
                code: 'ambiguous',
                error: `matches multiple artifacts: ${artifact.candidates.join(', ')}`,
                resolvedSurface: 'artifact' as const,
                rerouted: false,
              };
            }
            const workspace = await workspaceCollisionForArtifactPath(clean);
            if (!workspace || workspace.kind !== 'file') {
              return {
                status: 'error' as const,
                path: request.path,
                code: 'path-not-found',
                error: 'artifact not found',
                resolvedSurface: 'artifact' as const,
                rerouted: false,
              };
            }
            if (!toolIsAuthorized('read_file')) {
              return {
                status: 'error' as const,
                path: request.path,
                code: 'workspace-read-unauthorized',
                error: `a workspace file exists at "${workspace.path}", but read_file is not authorized for this session`,
                requestedPath: request.path,
                resolvedPath: workspace.path,
                resolvedSurface: 'workspace' as const,
                rerouted: false,
              };
            }
            const workspaceResult = (
              await readWorkspaceFiles([
                {
                  path: workspace.path,
                  ...(request.startLine !== undefined ? { startLine: request.startLine } : {}),
                  ...(request.endLine !== undefined ? { endLine: request.endLine } : {}),
                },
              ])
            ).results[0];
            if (!workspaceResult || workspaceResult.status === 'error') {
              return {
                status: 'error' as const,
                path: request.path,
                code: workspaceResult?.status === 'error' ? workspaceResult.code : 'read-failed',
                error:
                  workspaceResult?.status === 'error'
                    ? workspaceResult.error
                    : 'workspace fallback returned no result',
                resolvedSurface: 'artifact' as const,
                rerouted: false,
              };
            }
            return {
              status: 'ok' as const,
              path: request.path,
              content: workspaceResult.content,
              startLine: workspaceResult.startLine,
              endLine: workspaceResult.endLine,
              completeFile: workspaceResult.completeFile,
              totalLines: workspaceResult.totalLines,
              hasMore: workspaceResult.hasMore,
              nextStartLine: workspaceResult.nextStartLine,
              resolvedSurface: 'workspace' as const,
              resolvedPath: workspace.path,
              rerouted: true,
              fuzzy: false,
            };
          } catch (error) {
            return {
              status: 'error' as const,
              path: request.path,
              code: 'read-failed',
              error: unwrapApiError(error),
              resolvedSurface: 'artifact' as const,
              rerouted: false,
            };
          }
        }),
      );

      const textEntry = (result: (typeof results)[number]): BatchEntry => {
        if (result.status === 'error') {
          return {
            line: `ERROR ${result.path} [${result.code}] ${result.error}`,
            section: `--- ${result.path} [ERROR: ${result.code}] ---\n${result.error}`,
            structured: result,
          };
        }
        const route = result.rerouted ? ` rerouted=workspace:${result.resolvedPath}` : '';
        const next = result.nextStartLine ? ` nextStartLine=${result.nextStartLine}` : '';
        const notice = result.rerouted
          ? `${reroutedReadNotice('read_artifacts', 'read_file', 'workspace', result.resolvedPath)}\n`
          : '';
        const fuzzy = result.fuzzy ? `(matched ${result.resolvedPath} by basename)\n` : '';
        return {
          line: `OK ${result.path} lines=${result.startLine}-${result.endLine}${result.totalLines !== undefined ? ` totalLines=${result.totalLines}` : ''}${result.completeFile ? ' complete' : ''}${next}${route}`,
          section: `--- ${result.path} (lines=${result.startLine}-${result.endLine}) ---\n${notice}${fuzzy}${result.content}`,
          structured: result,
        };
      };
      let nextText = 0;
      const entries = requests.map((request, position) => {
        const binary = binaryReads[position];
        if (binary) return binaryBatchEntry('artifact', request.path, binary);
        return textEntry(results[nextText++]!);
      });
      const okCount = entries.filter((entry) => entry.structured.status === 'ok').length;
      const allFailed = entries.length > 0 && okCount === 0;
      return {
        content: [
          {
            type: 'text' as const,
            text: `[read_artifacts requested=${entries.length} ok=${okCount} errors=${entries.length - okCount}]\n${entries.map((entry, position) => `${position + 1} ${entry.line}`).join('\n')}\n\n${entries.map((entry) => entry.section).join('\n\n')}`,
          },
        ],
        structuredContent: { results: entries.map((entry) => entry.structured) },
        ...(allFailed ? { isError: true } : {}),
      };
    },
  );
}

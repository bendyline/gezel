import { z } from 'zod';
import type { ChatSession } from '../schemas/session.js';

const formats = z.enum([
  'md',
  'pdf',
  'docx',
  'pptx',
  'xlsx',
  'csv',
  'epub',
  'html',
  'htmlzip',
  'dbk',
]);
const fileSource = z.object({
  kind: z.literal('file'),
  rootId: z.enum(['workspace', 'artifacts']),
  path: z.string(),
});
const artifactSource = z.object({ kind: z.literal('artifact'), uri: z.string() });
const source = z.union([
  z.object({ kind: z.literal('markdown'), markdown: z.string(), name: z.string().optional() }),
  fileSource,
  artifactSource,
  z.object({
    kind: z.literal('bundle'),
    markdown: z.string(),
    name: z.string().optional(),
    assets: z
      .array(
        z.strictObject({
          path: z.string(),
          source: z.union([fileSource, artifactSource]),
          mimeType: z.string().optional(),
          altText: z.string().optional(),
          credit: z.string().optional(),
          license: z.string().optional(),
        }),
      )
      .max(64),
  }),
]);
const empty = z.strictObject({});

export const documentTools = {
  read_doc_as_markdown: {
    description:
      'Read a Word, PDF, PowerPoint or spreadsheet file in this project as Markdown. Set artifact to read from the project artifacts folder.',
    input: z.strictObject({ path: z.string().min(1), artifact: z.boolean().optional() }),
  },
  list_themes: { description: 'List the document themes this device can apply.', input: empty },
  list_roots: {
    description:
      'List the document folders available in this project and their read and write permissions.',
    input: empty,
  },
  list_formats: {
    description: 'List the document formats this device can import and export.',
    input: empty,
  },
  convert_document: {
    description:
      'Convert Markdown or a project document into one or more document artifacts on this device. Use save_artifact with a returned URI to keep the file.',
    input: z.strictObject({
      source,
      targets: z
        .array(
          z.strictObject({
            format: formats,
            fidelity: z.enum(['semantic', 'editable-native']).optional(),
            pageSize: z.enum(['letter', 'a4']).optional(),
            title: z.string().optional(),
          }),
        )
        .min(1)
        .max(8),
      themeId: z.string().optional(),
      transformId: z.string().optional(),
      autoTemplates: z.boolean().optional(),
      title: z.string().optional(),
    }),
  },
  inspect_document: {
    description:
      'Read the text, outline and content hash of a document. Paginate long documents with cursor.',
    input: z.strictObject({
      source,
      cursor: z.coerce.number().int().nonnegative().optional(),
      maxBlocks: z.number().int().min(1).max(100).optional(),
    }),
  },
  preview_document: {
    description:
      'Review reconstructed document sections, including text and tables. A section preview reports its basis and does not measure page layout.',
    input: z.strictObject({
      source,
      startIndex: z.number().int().nonnegative().optional(),
      maxItems: z.number().int().min(1).max(12).optional(),
    }),
  },
  save_artifact: {
    description:
      'Save a converted document in this project’s artifacts folder. To replace a saved file, inspect it first and supply its current SHA-256.',
    input: z.strictObject({
      artifactUri: z.string(),
      destination: z.strictObject({
        rootId: z.literal('artifacts'),
        path: z.string(),
        ifExists: z.enum(['error', 'replace']).optional(),
        expectedSha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      }),
    }),
  },
} as const;

export type DocumentToolName = keyof typeof documentTools;
export function isDocumentTool(name: string): name is DocumentToolName {
  return Object.hasOwn(documentTools, name);
}
export interface PortableDocumentTools {
  run(
    name: DocumentToolName,
    args: Record<string, unknown>,
    session: Pick<ChatSession, 'id' | 'projectId'>,
    grants: ReadonlySet<string>,
  ): Promise<unknown>;
}

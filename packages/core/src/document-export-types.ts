/** Formats the Files picker can save, with the MIME type matching the filename. */
export const documentExportTypes = {
  zip: 'application/zip',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  md: 'text/markdown',
  csv: 'text/csv',
  html: 'text/html',
  epub: 'application/epub+zip',
  dbk: 'application/zip',
} as const satisfies Record<string, string>;

export function documentExportMime(extension: string): string | undefined {
  return Object.hasOwn(documentExportTypes, extension)
    ? documentExportTypes[extension as keyof typeof documentExportTypes]
    : undefined;
}

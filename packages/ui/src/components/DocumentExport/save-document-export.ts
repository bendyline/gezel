import { documentExportMime } from '@bendyline/gezel';
import { downloadBlob } from './download-blob.js';

export async function saveDocumentExport(blob: Blob, filename: string): Promise<void> {
  const save = window.__GEZEL__?.saveExportedFile;
  if (!save) return downloadBlob(blob, filename);
  const dot = filename.lastIndexOf('.');
  const stem = filename
    .slice(0, dot)
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}._ -]+/gu, ' ')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim()
    .slice(0, 60)
    .trimEnd();
  const ext = filename.slice(dot);
  const mimeType = documentExportMime(ext.slice(1).toLowerCase());
  if (!mimeType) throw new Error('This file type cannot be saved on this device.');
  await save({
    name: (stem || 'Document') + ext,
    mimeType,
    bytes: new Uint8Array(await blob.arrayBuffer()),
  });
}

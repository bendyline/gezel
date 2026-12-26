/**
 * Sibling-document link provider for squisq's link-insert dialog.
 *
 * Squisq's editor surfaces a "Browse documents" picker when a
 * `documentLinkProvider` is wired into `EditorShell`. The provider is
 * called with the user's query string (empty on first open, then the
 * substring they're typing) and returns up to N candidates. Each
 * candidate's `path` lands verbatim in the markdown URL — we hand back
 * paths *relative to the current document* so refactoring the docs
 * tree later doesn't break links.
 */

import type { GezelClient } from '@bendyline/gezel-client';
import type { DocumentLinkProvider } from '@bendyline/squisq-editor-react';

/** Wide enough for a useful list, narrow enough that the dialog stays scannable. */
const MAX_CANDIDATES = 20;

export interface DocumentLinkProviderOptions {
  client: GezelClient;
  /** Path of the document the editor is currently displaying. */
  currentDocumentPath: string;
  /** Offer this project's artifacts instead of the documents library. */
  projectId?: string;
}

function relativizePath(currentDocPath: string, targetPath: string): string {
  const currentDir = currentDocPath.replace(/\/[^/]*$/, '');
  if (!currentDir) return targetPath;
  if (targetPath.startsWith(`${currentDir}/`)) {
    return targetPath.slice(currentDir.length + 1);
  }
  // Different subtree — fall back to a project-root-relative path.
  return targetPath;
}

export function createDocumentLinkProvider(
  options: DocumentLinkProviderOptions,
): DocumentLinkProvider {
  const { client, currentDocumentPath, projectId } = options;

  return async (query: string) => {
    const q = query.trim().toLowerCase();
    try {
      const res = projectId
        ? await client.listProjectArtifacts(projectId, undefined, true)
        : await client.listDocuments(undefined, true);
      const matches = res.files
        .filter((f) => !f.isDirectory)
        .filter((f) => f.path !== currentDocumentPath)
        .filter((f) => /\.(md|markdown|mdx|txt)$/i.test(f.name))
        .filter((f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q))
        .slice(0, MAX_CANDIDATES);
      return matches.map((f) => ({
        path: relativizePath(currentDocumentPath, f.path),
        label: f.name.replace(/\.(md|markdown|mdx|txt)$/i, ''),
        description: f.path,
      }));
    } catch {
      return [];
    }
  };
}

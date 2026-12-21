import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import { type GezelClient, apiErrorMessage } from '@bendyline/gezel-client/node';
import { GezelSdkError } from './errors.js';
import { type ModelImports, notify, sdkError } from './model-manager.js';

const PROGRESS_MS = 500;

/**
 * Models from outside the catalog, on a Gezel hosted inside this app. The
 * files are read here and sent, because Gezel opens no path that it is given.
 */
export function createModelImports(client: GezelClient): ModelImports {
  const translated = async <T>(act: () => Promise<T>): Promise<T> => {
    try {
      return await act();
    } catch (error) {
      const known = sdkError(error);
      if (error instanceof GezelSdkError || known.code === 'aborted') throw known;
      // The host explains in a sentence for people why it refuses a model.
      throw new GezelSdkError(apiErrorMessage(error), {
        code: 'model_import_refused',
        cause: error,
      });
    }
  };
  return {
    review: (reference, { file, signal } = {}) =>
      translated(async () => {
        signal?.throwIfAborted();
        const review = await client.reviewModelImport({ reference, ...(file ? { file } : {}) });
        signal?.throwIfAborted();
        return review;
      }),

    reviewFiles: (paths, { signal, onProgress } = {}) =>
      translated(async () => {
        if (paths.length === 0)
          throw new GezelSdkError('Choose at least one file', { code: 'invalid_request' });
        const files = await Promise.all(
          paths.map(async (path) => ({ name: basename(path), blob: await openAsBlob(path) })),
        );
        const totalBytes = files.reduce((sum, { blob }) => sum + blob.size, 0);
        const { importId } = await client.startLocalModelImport();
        const timer = setInterval(() => {
          client.getLocalModelImport(importId).then(
            ({ bytesReceived }) => notify(onProgress, { bytesWritten: bytesReceived, totalBytes }),
            () => {},
          );
        }, PROGRESS_MS);
        try {
          for (const { name, blob } of files) {
            signal?.throwIfAborted();
            await client.uploadLocalModelFile(importId, blob, name, signal);
          }
          return await client.reviewLocalModelImport(importId);
        } catch (error) {
          await client.cancelLocalModelImport(importId).catch(() => {});
          throw error;
        } finally {
          clearInterval(timer);
        }
      }),

    confirm: (review, { signal } = {}) =>
      translated(async () => {
        signal?.throwIfAborted();
        const { source } = review;
        const { engine, id } =
          source.kind === 'local-file'
            ? await client.confirmLocalModelImport(source.importId)
            : await client.confirmModelImport({
                repo: source.repo,
                revision: source.revision,
                file: review.selectedFile,
              });
        return `${engine}:${id}`;
      }),

    discard: (review) =>
      translated(async () => {
        if (review.source.kind === 'local-file')
          await client.cancelLocalModelImport(review.source.importId);
      }),
  };
}

import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  type KokoroPrecision,
  SPEECH_MODEL_CATALOG,
  SpeechAssetStore,
  type SpeechModelEntry,
  kokoroModelFiles,
  speechAssetOptions,
  verifiedDownload,
  verifyFile,
} from '@bendyline/gezel/speech-models';
import { KOKORO_MARKER, KOKORO_MODEL_ID } from './models.js';

/**
 * Build-time only: puts a Kokoro model and chosen voices into a folder an app
 * packages, so it speaks from first launch with no download. Every file is
 * checked against Gezel's pinned SHA-256. A copy Gezel already downloaded on
 * this machine is reused; the rest comes from the pinned Hugging Face commits.
 */

export interface StageKokoroOptions {
  /** Holds `<model id>/`. Anything else inside that model folder is deleted. */
  readonly root: string;
  /** `fp32` for desktop (326 MB, about 2.8× faster); `int8` for phones (92 MB). */
  readonly precision: 'fp32' | 'int8';
  readonly voices: readonly string[];
  readonly log?: (message: string) => void;
  /** Where to look for files Gezel already has; null to always download. */
  readonly gezelHome?: string | null;
  readonly fetchImpl?: typeof fetch;
}

export interface StagedKokoroFiles {
  readonly directory: string;
  readonly bytes: number;
  /** How many files had to be downloaded. */
  readonly downloaded: number;
}

async function filesUnder(directory: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? filesUnder(path.join(directory, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`],
    ),
  );
  return nested.flat();
}

export async function stageKokoro(options: StageKokoroOptions): Promise<StagedKokoroFiles> {
  const precision: KokoroPrecision = options.precision;
  const files = kokoroModelFiles(precision, options.voices);
  if (files.length < 2) throw new Error('Choose at least one Kokoro voice to stage.');
  const directory = path.join(options.root, KOKORO_MODEL_ID);
  const marker = path.join(directory, KOKORO_MARKER);
  const expected = new Set(files.map((file) => file.name));
  // No marker while files change: an interrupted run must not look complete.
  await rm(marker, { force: true });
  for (const name of await filesUnder(directory)) {
    if (!expected.has(name)) await rm(path.join(directory, name), { force: true });
  }

  const home = options.gezelHome === undefined ? path.join(homedir(), '.gezel') : options.gezelHome;
  const entry = SPEECH_MODEL_CATALOG.find((model) => model.id === KOKORO_MODEL_ID);
  const store = home
    ? new SpeechAssetStore(speechAssetOptions({ home, sharedAssets: null }))
    : null;
  let downloaded = 0;
  for (const file of files) {
    const destination = path.join(directory, ...file.name.split('/'));
    if (await verifyFile(destination, file.sha256, file.size)) continue;
    await mkdir(path.dirname(destination), { recursive: true });
    const local = await store?.find(entry as SpeechModelEntry, file).catch(() => null);
    if (local) {
      // Copied, not linked: packaging may sign or rewrite what it stages.
      await copyFile(local, destination);
      if (await verifyFile(destination, file.sha256, file.size)) continue;
      await rm(destination, { force: true });
    }
    options.log?.(`Downloading ${file.name} (${(file.size / 1e6).toFixed(1)} MB)`);
    await verifiedDownload({ ...file, destination, fetchImpl: options.fetchImpl });
    downloaded += 1;
  }
  await writeFile(
    marker,
    `${JSON.stringify({ files: Object.fromEntries(files.map((f) => [f.name, f.sha256])) }, null, 2)}\n`,
  );
  return { directory, bytes: files.reduce((sum, file) => sum + file.size, 0), downloaded };
}

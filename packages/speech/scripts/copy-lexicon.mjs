// Ships the very dictionaries the desktop daemon and phones read, checked
// against the inference package's manifest before they are copied.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(packageRoot, '../inference/assets/kokoro');
const destination = path.join(packageRoot, 'lexicon');
const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8'));
await rm(destination, { recursive: true, force: true });
await mkdir(destination);
for (const [name, expected] of [
  ...Object.entries(manifest.files).map(([file, entry]) => [file, entry.sha256]),
  [manifest.license.file, manifest.license.sha256],
]) {
  const digest = createHash('sha256')
    .update(await readFile(path.join(source, name)))
    .digest('hex');
  if (digest !== expected) throw new Error(`Kokoro dictionary integrity mismatch: ${name}`);
  await copyFile(path.join(source, name), path.join(destination, name));
}

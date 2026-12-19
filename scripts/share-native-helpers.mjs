#!/usr/bin/env node
/**
 * Copy the helpers that every engine archive carries from their platform's
 * general folder into each of its engine folders.
 *
 *   node scripts/share-native-helpers.mjs --root native/build
 *
 * `.github/workflows/build-native.yml`'s draft-release job runs this once all
 * build legs are unpacked. The helper is built and signed once per platform,
 * so a copy carries its signature, and no leg has to build it again.
 * `check-native-payload.mjs` then fails the release if one is missing.
 */
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedHelperCopies } from './native-payload.mjs';

/** Returns the copies made, as `<key>/<file>`. Never replaces a file with other bytes. */
export function shareNativeHelpers(root) {
  return sharedHelperCopies().map(({ from, to, file }) => {
    const source = join(root, from, file);
    const target = join(root, to, file);
    if (!existsSync(source)) throw new Error(`${from}/${file} is missing: did its build leg run?`);
    if (!existsSync(join(root, to))) throw new Error(`${to} is missing: did its build legs run?`);
    if (existsSync(target) && !readFileSync(source).equals(readFileSync(target)))
      throw new Error(`${to}/${file} is already there with different bytes`);
    // Keeps the mode, so it stays executable on Linux.
    cpSync(source, target, { preserveTimestamps: true });
    return `${to}/${file}`;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const at = process.argv.indexOf('--root');
  const root = at === -1 ? undefined : process.argv[at + 1];
  if (!root) {
    console.error('usage: share-native-helpers.mjs --root <dir>');
    process.exit(2);
  }
  try {
    for (const copy of shareNativeHelpers(resolve(root))) console.log(`  shared ${copy}`);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}

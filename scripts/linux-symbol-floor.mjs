/**
 * Check the C and C++ runtime versions every ELF file in a Linux installer
 * payload needs, against the floor the installer declares.
 *
 * The .deb and .rpm declare glibc 2.38 (verify-linux-runtime-dependencies.mjs),
 * and build-native.yml holds the engines to that floor. Nothing held the rest
 * of the payload to it. node-pty has no Linux prebuild, so its pty.node is
 * compiled on whichever runner fills the pnpm store. In v1.26334.114 that was
 * ubuntu-26.04, and the x64 packages shipped a pty.node needing GLIBC_2.42:
 * the Terminal tab failed on Ubuntu 24.04 and Debian 13 while every check
 * passed, because the build runner satisfies whatever it just compiled.
 *
 * That pty.node is not a loose file in the package. It sits inside
 * app.asar.unpacked/dist/service-bundle.tar.gz, which the supervisor unpacks
 * at first launch, so gzipped tarballs in the payload are read entry by entry.
 *
 * The needs come from each file's version-needs table (.gnu.version_r, what
 * `objdump -T` prints), read directly so the check runs anywhere Node does.
 */
import { closeSync, openSync, readSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import * as tar from 'tar';
import { LINUX_SYMBOL_FLOOR } from './verify-linux-runtime-dependencies.mjs';

const ELF_MAGIC = 0x7f454c46;
const SHT_GNU_VERNEED = 0x6ffffffe;
const CHECKED = [
  { prefix: 'GLIBC', key: 'glibc' },
  { prefix: 'GLIBCXX', key: 'glibcxx' },
  { prefix: 'CXXABI', key: 'cxxabi' },
];
const VERSIONED = /^(GLIBC|GLIBCXX|CXXABI)_(\d+(?:\.\d+)*)$/;
const TARBALL = /\.(?:tar\.gz|tgz)$/i;

function fileReader(fd) {
  return (position, length) => {
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, position);
    return read === length ? buffer : buffer.subarray(0, read);
  };
}

function bufferReader(buffer) {
  return (position, length) => buffer.subarray(position, position + length);
}

function readCString(readAt, position) {
  let text = '';
  for (let at = position; ; at += 256) {
    const chunk = readAt(at, 256);
    const end = chunk.indexOf(0);
    if (end >= 0) return text + chunk.toString('latin1', 0, end);
    if (chunk.length < 256) throw new Error('unterminated string in the version-needs table');
    text += chunk.toString('latin1');
  }
}

/**
 * The symbol versions an ELF image needs from its shared libraries, or null
 * when it is not ELF. `readAt(position, length)` returns up to `length` bytes.
 * An image without a version-needs table (a static binary, or one linked
 * without versioned symbols) needs none.
 */
export function parseElfVersionNeeds(readAt) {
  const ident = readAt(0, 64);
  if (ident.length < 52 || ident.readUInt32BE(0) !== ELF_MAGIC) return null;
  const is64 = ident[4] === 2;
  const le = ident[5] === 1;
  if ((!is64 && ident[4] !== 1) || (!le && ident[5] !== 2)) return null;
  if (is64 && ident.length < 64) return null;

  const view = (buffer) => new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const u16 = (v, at) => v.getUint16(at, le);
  const u32 = (v, at) => v.getUint32(at, le);
  const word = (v, at) => (is64 ? Number(v.getBigUint64(at, le)) : v.getUint32(at, le));
  const header = view(ident);
  const shoff = word(header, is64 ? 0x28 : 0x20);
  const shentsize = u16(header, is64 ? 0x3a : 0x2e);
  if (shoff === 0) return [];
  if (shentsize < (is64 ? 64 : 40)) throw new Error(`section header size ${shentsize}`);

  const section = (index) => {
    const entry = readAt(shoff + index * shentsize, shentsize);
    if (entry.length < shentsize) throw new Error(`section header ${index} is truncated`);
    const v = view(entry);
    return {
      type: u32(v, 4),
      offset: word(v, is64 ? 24 : 16),
      size: word(v, is64 ? 32 : 20),
      link: u32(v, is64 ? 40 : 24),
      info: u32(v, is64 ? 44 : 28),
    };
  };
  let count = u16(header, is64 ? 0x3c : 0x30);
  // More than 0xff00 sections: the real count lives in section 0's size.
  if (count === 0) count = section(0).size;

  const needs = [];
  for (let index = 0; index < count; index++) {
    const table = section(index);
    if (table.type !== SHT_GNU_VERNEED) continue;
    const strings = section(table.link);
    const bytes = readAt(table.offset, table.size);
    if (bytes.length < table.size) throw new Error('version-needs table is truncated');
    const v = view(bytes);
    const fits = (at) => at >= 0 && at + 16 <= bytes.length;
    let need = 0;
    for (let n = 0; n < table.info; n++) {
      if (!fits(need)) throw new Error('version-needs entry runs past its table');
      let aux = need + u32(v, need + 8);
      for (let a = 0; a < u16(v, need + 2); a++) {
        if (!fits(aux)) throw new Error('version-needs entry runs past its table');
        needs.push(readCString(readAt, strings.offset + u32(v, aux + 8)));
        const next = u32(v, aux + 12);
        if (next === 0) break;
        aux += next;
      }
      const next = u32(v, need + 12);
      if (next === 0) break;
      need += next;
    }
  }
  return needs;
}

/** {@link parseElfVersionNeeds} for a file on disk. */
export function readElfVersionNeeds(path) {
  const fd = openSync(path, 'r');
  try {
    return parseElfVersionNeeds(fileReader(fd));
  } finally {
    closeSync(fd);
  }
}

/**
 * Call `visit(entryPath, needs | Error)` for each ELF file inside a gzipped
 * tarball. Only regular-file entries are read, and only ELF ones are kept in
 * memory, one at a time; links and directories are skipped.
 */
async function visitTarballElfFiles(file, visit) {
  await tar.list({
    file,
    strict: true,
    onReadEntry(entry) {
      if (entry.type !== 'File') return;
      const chunks = [];
      let size = 0;
      let elf;
      entry.on('data', (chunk) => {
        if (elf === false) return;
        chunks.push(chunk);
        size += chunk.length;
        if (elf === undefined && size >= 4) {
          elf = Buffer.concat(chunks).readUInt32BE(0) === ELF_MAGIC;
          if (!elf) chunks.length = 0;
        }
      });
      entry.on('end', () => {
        if (!elf) return;
        const path = entry.path.replace(/^\.\//, '');
        try {
          visit(path, parseElfVersionNeeds(bufferReader(Buffer.concat(chunks))));
        } catch (error) {
          visit(path, error);
        }
      });
    },
  });
}

export function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const delta = (left[i] ?? 0) - (right[i] ?? 0);
    if (delta !== 0) return Math.sign(delta);
  }
  return 0;
}

/** The highest GLIBC, GLIBCXX and CXXABI versions in a list of needs. */
export function highestNeeds(needs) {
  const highest = {};
  for (const name of needs) {
    const match = VERSIONED.exec(name);
    if (!match) continue;
    const { key } = CHECKED.find((entry) => entry.prefix === match[1]);
    if (!highest[key] || compareVersions(match[2], highest[key]) > 0) highest[key] = match[2];
  }
  return highest;
}

/** Each need above the floor, as `GLIBC_2.42`. Unversioned names such as GLIBC_PRIVATE are ignored. */
export function symbolFloorViolations(needs, floor = LINUX_SYMBOL_FLOOR) {
  const highest = highestNeeds(needs);
  return CHECKED.filter(
    ({ key }) => highest[key] && compareVersions(highest[key], floor[key]) > 0,
  ).map(({ prefix, key }) => `${prefix}_${highest[key]}`);
}

// Dirent types come from lstat: links are neither files nor directories here,
// so a library's soname links are not read twice and no link leaves the tree.
function* regularFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* regularFiles(path);
    else if (entry.isFile()) yield path;
  }
}

/**
 * Scan every regular file under `root`, and every file inside a gzipped
 * tarball there, and throw, naming each file, when any ELF file needs a
 * newer GLIBC, GLIBCXX or CXXABI than the floor. A file inside a tarball is
 * named `<tarball>!/<entry>`. Returns the number of ELF files, the number of
 * tarballs read and the highest versions found.
 */
export async function verifyLinuxSymbolFloor(root, floor = LINUX_SYMBOL_FLOOR) {
  let elfFiles = 0;
  let tarballs = 0;
  const all = new Set();
  const failures = [];
  const unreadable = [];
  const record = (name, needs) => {
    if (needs instanceof Error) {
      unreadable.push(`${name}: ${needs.message}`);
      return;
    }
    if (needs === null) return;
    elfFiles++;
    for (const need of needs) all.add(need);
    const over = symbolFloorViolations(needs, floor);
    if (over.length > 0) failures.push(`${name} needs ${over.join(', ')}`);
  };

  for (const path of regularFiles(root)) {
    const name = relative(root, path).split(sep).join('/');
    if (TARBALL.test(path)) {
      tarballs++;
      try {
        await visitTarballElfFiles(path, (entry, needs) => record(`${name}!/${entry}`, needs));
      } catch (error) {
        unreadable.push(`${name}: ${error.message}`);
      }
      continue;
    }
    try {
      record(name, readElfVersionNeeds(path));
    } catch (error) {
      record(name, error);
    }
  }

  if (unreadable.length > 0) {
    throw new Error(
      [
        `${unreadable.length} file${unreadable.length === 1 ? '' : 's'} could not be checked against the Linux floor:`,
        ...unreadable.map((line) => `  ${line}`),
      ].join('\n'),
    );
  }
  if (failures.length > 0) {
    const declared = `GLIBC_${floor.glibc}, GLIBCXX_${floor.glibcxx}, CXXABI_${floor.cxxabi}`;
    throw new Error(
      [
        `${failures.length} file${failures.length === 1 ? '' : 's'} need${failures.length === 1 ? 's' : ''} more than the declared Linux floor (${declared}):`,
        ...failures.map((line) => `  ${line}`),
        'A file compiled during the build was made on a newer image than the floor describes. Build on ubuntu-24.04, or raise the floor deliberately: LINUX_SYMBOL_FLOOR, build-native.yml LINUX_MAX_*, and docs/native-runtime-requirements.md.',
      ].join('\n'),
    );
  }
  return { elfFiles, tarballs, highest: highestNeeds([...all]) };
}

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as tar from 'tar';
import {
  compareVersions,
  readElfVersionNeeds,
  symbolFloorViolations,
  verifyLinuxSymbolFloor,
} from './linux-symbol-floor.mjs';
import { LINUX_SYMBOL_FLOOR } from './verify-linux-runtime-dependencies.mjs';

const SHT_STRTAB = 3;
const SHT_GNU_VERNEED = 0x6ffffffe;

/**
 * A minimal shared object: header, .dynstr, .gnu.version_r and three section
 * headers (null, .dynstr, .gnu.version_r). `needs` is
 * [{ file: 'libc.so.6', versions: ['GLIBC_2.17', ...] }].
 */
function elf({ is64 = true, le = true, needs = [] } = {}) {
  const ehsize = is64 ? 64 : 52;
  const shentsize = is64 ? 64 : 40;

  const strings = [];
  const offsets = new Map();
  let strtabSize = 1;
  for (const name of needs.flatMap((need) => [need.file, ...need.versions])) {
    if (offsets.has(name)) continue;
    offsets.set(name, strtabSize);
    strings.push(name);
    strtabSize += Buffer.byteLength(name) + 1;
  }
  const strtab = Buffer.concat([Buffer.alloc(1), ...strings.map((s) => Buffer.from(`${s}\0`))]);

  const verneed = Buffer.alloc(
    needs.reduce((size, need) => size + 16 + 16 * need.versions.length, 0),
  );
  const vv = new DataView(verneed.buffer);
  let at = 0;
  needs.forEach((need, n) => {
    const size = 16 + 16 * need.versions.length;
    vv.setUint16(at, 1, le);
    vv.setUint16(at + 2, need.versions.length, le);
    vv.setUint32(at + 4, offsets.get(need.file), le);
    vv.setUint32(at + 8, 16, le);
    vv.setUint32(at + 12, n === needs.length - 1 ? 0 : size, le);
    need.versions.forEach((version, a) => {
      const aux = at + 16 + 16 * a;
      vv.setUint32(aux + 8, offsets.get(version), le);
      vv.setUint32(aux + 12, a === need.versions.length - 1 ? 0 : 16, le);
    });
    at += size;
  });

  const strtabOffset = ehsize;
  const verneedOffset = strtabOffset + strtab.length;
  const shoff = verneedOffset + verneed.length;
  const file = Buffer.alloc(shoff + 3 * shentsize);
  const v = new DataView(file.buffer);
  file.set([0x7f, 0x45, 0x4c, 0x46, is64 ? 2 : 1, le ? 1 : 2, 1]);
  v.setUint16(16, 3, le);
  if (is64) {
    v.setBigUint64(0x28, BigInt(shoff), le);
    v.setUint16(0x34, ehsize, le);
    v.setUint16(0x3a, shentsize, le);
    v.setUint16(0x3c, 3, le);
  } else {
    v.setUint32(0x20, shoff, le);
    v.setUint16(0x28, ehsize, le);
    v.setUint16(0x2e, shentsize, le);
    v.setUint16(0x30, 3, le);
  }
  const section = (index, { type, offset, size, link = 0, info = 0 }) => {
    const base = shoff + index * shentsize;
    v.setUint32(base + 4, type, le);
    if (is64) {
      v.setBigUint64(base + 24, BigInt(offset), le);
      v.setBigUint64(base + 32, BigInt(size), le);
      v.setUint32(base + 40, link, le);
      v.setUint32(base + 44, info, le);
    } else {
      v.setUint32(base + 16, offset, le);
      v.setUint32(base + 20, size, le);
      v.setUint32(base + 24, link, le);
      v.setUint32(base + 28, info, le);
    }
  };
  section(1, { type: SHT_STRTAB, offset: strtabOffset, size: strtab.length });
  section(2, {
    type: SHT_GNU_VERNEED,
    offset: verneedOffset,
    size: verneed.length,
    link: 1,
    info: needs.length,
  });
  strtab.copy(file, strtabOffset);
  verneed.copy(file, verneedOffset);
  return file;
}

const libc = (...versions) => ({ file: 'libc.so.6', versions });
const libstdcxx = (...versions) => ({ file: 'libstdc++.so.6', versions });

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'gezel-symbol-floor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('reads the version needs of 64-bit little-endian and 32-bit big-endian ELF files', async (t) => {
  const root = await scratch(t);
  const needs = [
    libc('GLIBC_2.17', 'GLIBC_2.42', 'GLIBC_PRIVATE'),
    libstdcxx('GLIBCXX_3.4.32', 'CXXABI_1.3.15'),
  ];
  for (const [name, layout] of [
    ['le64.so', { is64: true, le: true }],
    ['be32.so', { is64: false, le: false }],
  ]) {
    await writeFile(join(root, name), elf({ ...layout, needs }));
    assert.deepEqual(readElfVersionNeeds(join(root, name)), [
      'GLIBC_2.17',
      'GLIBC_2.42',
      'GLIBC_PRIVATE',
      'GLIBCXX_3.4.32',
      'CXXABI_1.3.15',
    ]);
  }
  await writeFile(join(root, 'static'), elf({ needs: [] }));
  assert.deepEqual(readElfVersionNeeds(join(root, 'static')), []);
  await writeFile(
    join(root, 'notes.txt'),
    'not an ELF file, but long enough to hold an ELF header',
  );
  assert.equal(readElfVersionNeeds(join(root, 'notes.txt')), null);
  await writeFile(join(root, 'tiny'), '\x7fELF');
  assert.equal(readElfVersionNeeds(join(root, 'tiny')), null);
});

test('compares versions numerically, not as text', () => {
  assert.equal(compareVersions('2.9', '2.38'), -1);
  assert.equal(compareVersions('3.4.32', '3.4.4'), 1);
  assert.equal(compareVersions('2.38', '2.38.0'), 0);
});

test('names only the needs above the floor and ignores unversioned names', () => {
  assert.deepEqual(
    symbolFloorViolations([
      'GLIBC_2.2.5',
      'GLIBC_2.38',
      'GLIBC_PRIVATE',
      'GLIBC_ABI_DT_RELR',
      'GLIBCXX_3.4.32',
      'CXXABI_1.3.15',
    ]),
    [],
  );
  assert.deepEqual(
    symbolFloorViolations(['GLIBC_2.17', 'GLIBC_2.42', 'GLIBCXX_3.4.34', 'CXXABI_1.3.16']),
    ['GLIBC_2.42', 'GLIBCXX_3.4.34', 'CXXABI_1.3.16'],
  );
  assert.equal(LINUX_SYMBOL_FLOOR.glibc, '2.38');
});

test('fails a payload with a module compiled on a newer image, naming the file', async (t) => {
  const root = await scratch(t);
  const ptyDir = join(root, 'opt', 'Gezel', 'node_modules', 'node-pty', 'build', 'Release');
  await mkdir(ptyDir, { recursive: true });
  await writeFile(join(root, 'opt', 'Gezel', 'gezel'), elf({ needs: [libc('GLIBC_2.17')] }));
  await writeFile(join(ptyDir, 'pty.node'), elf({ needs: [libc('GLIBC_2.34', 'GLIBC_2.42')] }));
  await writeFile(join(root, 'opt', 'Gezel', 'LICENSE'), 'MIT');

  await assert.rejects(verifyLinuxSymbolFloor(root), (error) => {
    assert.match(error.message, /^1 file needs more than the declared Linux floor \(GLIBC_2\.38/);
    assert.match(
      error.message,
      /opt\/Gezel\/node_modules\/node-pty\/build\/Release\/pty\.node needs GLIBC_2\.42/,
    );
    assert.doesNotMatch(error.message, /opt\/Gezel\/gezel /);
    assert.match(error.message, /Build on ubuntu-24\.04/);
    return true;
  });
});

test('passes a payload within the floor and reports the highest needs', async (t) => {
  const root = await scratch(t);
  const lib = join(root, 'lib');
  await mkdir(lib, { recursive: true });
  await writeFile(
    join(lib, 'libllama.so.0.0.1'),
    elf({ needs: [libc('GLIBC_2.38'), libstdcxx('GLIBCXX_3.4.32', 'CXXABI_1.3.15')] }),
  );
  await writeFile(join(lib, 'libcudart.so.12'), elf({ needs: [libc('GLIBC_2.17')] }));
  await writeFile(join(root, 'README.md'), '# Gezel');
  try {
    await symlink('libllama.so.0.0.1', join(lib, 'libllama.so'));
  } catch (error) {
    // Windows without Developer Mode cannot create symlinks; the link is
    // only here to prove it is skipped, which a plain tree also shows.
    if (error.code !== 'EPERM') throw error;
  }

  assert.deepEqual(await verifyLinuxSymbolFloor(root), {
    elfFiles: 2,
    tarballs: 0,
    highest: { glibc: '2.38', glibcxx: '3.4.32', cxxabi: '1.3.15' },
  });
});

test('reports a malformed ELF file by path instead of passing it', async (t) => {
  const root = await scratch(t);
  const broken = elf({ needs: [libc('GLIBC_2.17')] });
  // .dynstr is "\0libc.so.6\0GLIBC_2.17\0" (22 bytes) after the 64-byte
  // header; point the one entry's vn_aux far past the end of its table.
  new DataView(broken.buffer).setUint32(64 + 22 + 8, 4096, true);
  await writeFile(join(root, 'broken.so'), broken);
  await assert.rejects(
    verifyLinuxSymbolFloor(root),
    /^Error: 1 file could not be checked against the Linux floor:\n {2}broken\.so: version-needs entry/,
  );
});

test('reads ELF files inside a gzipped tarball, such as the service bundle', async (t) => {
  const root = await scratch(t);
  const staging = join(root, 'staging');
  const pty = join(staging, 'node_modules', 'node-pty', 'build', 'Release');
  await mkdir(pty, { recursive: true });
  await writeFile(join(pty, 'pty.node'), elf({ needs: [libc('GLIBC_2.34', 'GLIBC_2.42')] }));
  await writeFile(join(staging, 'node_modules', 'node-pty', 'package.json'), '{}');
  await writeFile(join(staging, 'onnx.so'), elf({ needs: [libstdcxx('GLIBCXX_3.4.30')] }));
  const unpacked = join(root, 'payload', 'opt', 'Gezel', 'resources', 'app.asar.unpacked', 'dist');
  await mkdir(unpacked, { recursive: true });
  const bundle = join(unpacked, 'service-bundle.tar.gz');
  await tar.create({ gzip: true, cwd: staging, file: bundle }, ['.']);

  await assert.rejects(verifyLinuxSymbolFloor(join(root, 'payload')), (error) => {
    assert.match(error.message, /^1 file needs more than the declared Linux floor/);
    assert.match(
      error.message,
      /opt\/Gezel\/resources\/app\.asar\.unpacked\/dist\/service-bundle\.tar\.gz!\/node_modules\/node-pty\/build\/Release\/pty\.node needs GLIBC_2\.42/,
    );
    return true;
  });

  await writeFile(join(pty, 'pty.node'), elf({ needs: [libc('GLIBC_2.34')] }));
  await tar.create({ gzip: true, cwd: staging, file: bundle }, ['.']);
  assert.deepEqual(await verifyLinuxSymbolFloor(join(root, 'payload')), {
    elfFiles: 2,
    tarballs: 1,
    highest: { glibc: '2.34', glibcxx: '3.4.30' },
  });
});

test('fails on a tarball it cannot read rather than skipping it', async (t) => {
  const root = await scratch(t);
  await writeFile(join(root, 'service-bundle.tar.gz'), 'not gzip at all');
  await assert.rejects(
    verifyLinuxSymbolFloor(root),
    /could not be checked against the Linux floor:\n {2}service-bundle\.tar\.gz: /,
  );
});

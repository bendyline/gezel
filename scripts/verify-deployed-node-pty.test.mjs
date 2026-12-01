import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyDeployedNodePty } from './verify-deployed-node-pty.mjs';

async function deployedTree(t, { index, builtBinary }) {
  const root = await mkdtemp(join(tmpdir(), 'gezel-deployed-pty-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pkg = join(root, 'node_modules', 'node-pty');
  await mkdir(join(pkg, 'lib'), { recursive: true });
  await writeFile(join(pkg, 'package.json'), '{"name":"node-pty","main":"lib/index.js"}\n');
  await writeFile(join(pkg, 'lib', 'index.js'), index);
  if (builtBinary !== undefined) {
    await mkdir(join(pkg, 'build', 'Release'), { recursive: true });
    await writeFile(join(pkg, 'build', 'Release', 'pty.node'), builtBinary);
  }
  return root;
}

test('accepts a node-pty that exports spawn', async (t) => {
  const root = await deployedTree(t, { index: 'exports.spawn = function spawn() {};\n' });
  await verifyDeployedNodePty(root);
});

test('names build/Release/pty.node when the compiled module does not load here', async (t) => {
  const root = await deployedTree(t, {
    index: 'exports.spawn = function spawn() {};\n',
    builtBinary: 'not a native module',
  });
  await assert.rejects(
    verifyDeployedNodePty(root),
    /bundled node-pty does not load: Error: build\/Release\/pty\.node does not load on this host/,
  );
});

test('rejects a node-pty without a spawn export', async (t) => {
  const root = await deployedTree(t, { index: 'exports.other = 1;\n' });
  await assert.rejects(verifyDeployedNodePty(root), /bundled node-pty spawn export missing/);
});

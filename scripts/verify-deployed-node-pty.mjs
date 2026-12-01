import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/**
 * The script a fresh Node process runs to prove a deployed node-pty loads.
 *
 * node-pty's own loader tries build/Release, build/Debug and
 * prebuilds/<platform>-<arch> in turn and reports only the last error, so a
 * compiled pty.node that this machine cannot load reads as a missing
 * prebuild. The 2026-11-30 Docker release failed that way: its pty.node was
 * compiled on ubuntu-26.04 (glibc 2.43) and loaded on ubuntu-24.04. Loading
 * build/Release first puts the real reason in the message.
 */
export function nodePtySmokeScript(root) {
  const pkg = join(root, 'node_modules', 'node-pty');
  const built = join(pkg, 'build', 'Release', 'pty.node');
  const index = pathToFileURL(join(pkg, 'lib', 'index.js')).href;
  return [
    "const { existsSync } = await import('node:fs');",
    "const { createRequire } = await import('node:module');",
    `const built = ${JSON.stringify(built)};`,
    'if (existsSync(built)) {',
    '  try {',
    '    createRequire(built)(built);',
    '  } catch (error) {',
    "    throw new Error('build/Release/pty.node does not load on this host; it was likely compiled on a newer runner image: ' + error.message);",
    '  }',
    '}',
    `const pty = await import(${JSON.stringify(index)});`,
    "if (typeof pty.spawn !== 'function') throw new Error('bundled node-pty spawn export missing');",
  ].join('\n');
}

/**
 * Import the node-pty in a deployment tree in a throwaway process. The service
 * loads it lazily, on the first terminal command, so a bundle that cannot load
 * it would otherwise ship unnoticed.
 */
export async function verifyDeployedNodePty(root) {
  try {
    await exec(process.execPath, ['--input-type=module', '-e', nodePtySmokeScript(root)], {
      cwd: root,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = String(error?.stderr ?? '');
    const reason = stderr.split('\n').find((line) => /^\w*Error: /.test(line));
    throw new Error(
      `bundled node-pty does not load: ${reason ?? (stderr.trim() || error.message)}`,
    );
  }
}

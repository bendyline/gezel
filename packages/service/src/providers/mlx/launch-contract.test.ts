import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  OMLX_VERSION,
  mlxVenvPackages,
  mlxVenvSpec,
} from '@bendyline/gezel-inference/internal/providers/mlx/venv';
import { describe, expect, it } from 'vitest';

/**
 * The MLX launcher (build-provider.ts) and the engine server
 * (python/gezel_mlx_server.py, oMLX inside) are two languages either side of
 * an argv boundary, and nothing type-checks across it. `--kv-bits` once sat in
 * the launcher for months against a server whose `parse_args()` rejected it,
 * so the setting took the engine down on use.
 */
const HERE = join(import.meta.dirname, '../../../../inference/src/providers/mlx');
const BUILDER = readFileSync(join(HERE, 'build-provider.ts'), 'utf8');
const SERVER = readFileSync(join(HERE, 'python', 'gezel_mlx_server.py'), 'utf8');

/** Long-form flags the launcher can put on the server's command line. */
function launcherFlags(): string[] {
  return [...new Set(BUILDER.match(/'--[a-z0-9-]+'/g) ?? [])].map((s) => s.slice(1, -1));
}

/** Long-form flags the server's argparse declares. */
function serverFlags(): string[] {
  return [...new Set(SERVER.match(/"--[a-z0-9-]+"/g) ?? [])].map((s) => s.slice(1, -1));
}

describe('MLX launcher ↔ engine server argv contract', () => {
  it('every flag the launcher emits is one the server declares', () => {
    const accepted = new Set(serverFlags());
    const unknown = launcherFlags().filter((flag) => !accepted.has(flag));
    expect(
      unknown,
      'gezel_mlx_server.py uses parse_args(), which exits non-zero on an unrecognized ' +
        'argument, so a flag here that it does not declare kills the engine at startup. ' +
        'Add the matching add_argument() in python/gezel_mlx_server.py.',
    ).toEqual([]);
  });

  it('passes the memory plan the daemon made', () => {
    // The ceiling bounds oMLX's memory guard; the wired limit is what this
    // engine may pin. Both are named so deleting either side reads as a break.
    for (const flag of ['--gpu-memory-limit-mb', '--wired-limit-mb', '--max-concurrency']) {
      expect(launcherFlags()).toContain(flag);
      expect(serverFlags()).toContain(flag);
    }
    expect(SERVER).toMatch(/mx\.set_wired_limit\(ARGS\.wired_limit_mb/);
    expect(SERVER).toMatch(/memory_ceiling_bytes=max\(0, ARGS\.gpu_memory_limit_mb\)/);
  });

  it('serves embedding tables from SSD when the catalog priced them there', () => {
    // Without the flag oMLX keeps the tables resident whenever its ceiling
    // allows: Qwen 3.8 Flash Next held 100 GB against an 80 GB price on a
    // 128 GB Mac and decoded under 1 token/s while the machine paged.
    expect(BUILDER).toMatch(
      /modelCatalogInfo\?\.ssdEmbeddings === true \? \['--ssd-embeddings'\] : \[\]/,
    );
    expect(serverFlags()).toContain('--ssd-embeddings');
    expect(SERVER).toContain('ssd_embeddings=ARGS.ssd_embeddings');
    const RUNTIME = readFileSync(join(HERE, 'python', 'omlx_runtime.py'), 'utf8');
    expect(RUNTIME).toMatch(
      /if self\.ssd_embeddings:\s*\n(?:\s*#.*\n)*\s*current\.qwen4_ple_ssd_offload = True/,
    );
  });

  it('always plans KV at f16', () => {
    // oMLX keeps KV in the model's dtype; planning against a quantized-KV
    // discount would under-reserve, and an MLX overcommit SIGABRTs the whole
    // python process rather than failing one request.
    expect(BUILDER).toMatch(/const mlxKvCacheType = 'f16';/);
    expect(BUILDER).not.toContain("'--kv-bits'");
  });

  it('prices the Settings preview the way the launch plans', () => {
    // The installed-model listing priced chats with a q8 discount while the
    // launch refused it: Settings showed 4 chats at 52.7 GB for a model the
    // engine ran at 3 chats and 66.2 GB.
    const RUNTIME = readFileSync(join(HERE, '..', 'native', 'local-engine-runtime.ts'), 'utf8');
    expect(RUNTIME).not.toMatch(/mlxKvBits/);
  });
});

describe('MLX venv spec', () => {
  it('pins the oMLX wheel by file and SHA-256 for each Python it publishes', () => {
    const spec = mlxVenvSpec();
    expect(spec.pinnedWheels.map((w) => w.python)).toEqual(['3.11', '3.12', '3.13']);
    for (const wheel of spec.pinnedWheels) {
      const tag = `cp${wheel.python?.replace('.', '')}`;
      expect(wheel.name).toBe('omlx');
      expect(wheel.file).toBe(`omlx-${OMLX_VERSION}-${tag}-${tag}-macosx_15_0_universal2.whl`);
      expect(wheel.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("tries Gezel's copy of the wheels first and the publisher's release second", () => {
    // A vanished upstream release must not strand new installs; the digest
    // makes the two sources interchangeable.
    for (const wheel of mlxVenvSpec().pinnedWheels) {
      expect(wheel.sources).toEqual([
        `https://github.com/bendyline/gezel/releases/download/omlx-v${OMLX_VERSION}`,
        `https://github.com/jundot/omlx/releases/download/v${OMLX_VERSION}`,
      ]);
    }
  });

  it('pins the packages the wheel was built against exactly', () => {
    // oMLX's custom Metal kernels are ABI-coupled to its exact mlx release.
    const packages = mlxVenvPackages();
    for (const exact of [
      /^mlx==\d+\.\d+\.\d+$/,
      /^mlx-lm==\d+\.\d+\.\d+$/,
      /^mlx-vlm==\d+\.\d+\.\d+$/,
    ]) {
      expect(packages.some((p) => exact.test(p))).toBe(true);
    }
    // The wheel's own metadata names git commits; none may leak into the list.
    expect(packages.some((p) => p.includes('git+'))).toBe(false);
    expect(mlxVenvPackages('mlx-vlm==9.9.9')).toContain('mlx-vlm==9.9.9');
  });
});

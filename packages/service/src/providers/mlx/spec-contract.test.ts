import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * MTP speculative decoding crosses the untyped argv boundary the launch
 * contract guards. oMLX's Lightning MTP loads the drafter as the model's own
 * MTP layer, so the server merges it into a view of the model folder; a
 * catalog model folder must never change, because its files are pinned by
 * hash. These are text-level assertions because nothing type-checks across
 * the two languages.
 */
const HERE = join(import.meta.dirname, '../../../../inference/src/providers/mlx');
const BUILDER = readFileSync(join(HERE, 'build-provider.ts'), 'utf8');
const SERVER = readFileSync(join(HERE, 'python', 'gezel_mlx_server.py'), 'utf8');
const RUNTIME = readFileSync(join(HERE, 'python', 'omlx_runtime.py'), 'utf8');

describe('MLX MTP speculative-decoding contract', () => {
  it('launcher emits exactly the flags the server declares', () => {
    for (const flag of ['--spec-draft-model', '--mtp-view-dir']) {
      expect(BUILDER).toContain(`'${flag}'`);
      expect(SERVER, `${flag} must stay in the server's argparse`).toContain(`"${flag}"`);
    }
  });

  it('arms from a resolved drafter, not from raw config', () => {
    // Default-on means "on when a drafter exists beside the model", so the
    // launcher goes through the resolver, which also prices the drafter.
    expect(BUILDER).toContain('resolveSpecDrafter(');
    expect(BUILDER).toMatch(/specArgs[^=]*=\s*specDrafter/);
  });

  it('prices the drafter into the memory plan', () => {
    // A drafter is a second resident set of weights. Leaving its bytes out
    // under-reserves, and an MLX over-commit aborts the whole python process.
    expect(BUILDER).toMatch(/mlxWeightsBytes\s*=[\s\S]{0,200}specDrafter\?\.bytes/);
  });

  it('keeps a master off switch in config', () => {
    expect(BUILDER).toContain('config.mlxSpeculativeDecoding');
  });

  it('task fan-outs are not held to one session while a drafter is armed', () => {
    // The previous sidecar dropped its drafter in multi-stream waves, so task
    // steps ran one at a time. oMLX batches MTP across rows.
    expect(BUILDER).not.toContain('speculativeDrafter');
  });

  it('builds the view from links and never writes into the model folder', () => {
    expect(RUNTIME).toContain('os.link(target, staging / entry.name)');
    expect(RUNTIME).toMatch(/shutil\.copy2\(entry, staging \/ entry\.name\)/);
    expect(RUNTIME).toContain('os.replace(staging, view)');
  });

  it("runs a build's own MTP layer from the catalog flag, only without a drafter", () => {
    // oMLX oQ `-mtp` builds keep the MTP layer in the model's shards, so no
    // view is built: the server takes the model folder as is.
    expect(BUILDER).toContain("'--mtp-builtin'");
    expect(SERVER).toContain('"--mtp-builtin"');
    expect(BUILDER).toMatch(
      /builtInMtp\s*=\s*!specDrafter\s*&&\s*modelCatalogInfo\?\.builtInMtp === true\s*&&\s*config\.mlxSpeculativeDecoding !== false/,
    );
    expect(SERVER).toContain('return MODEL_DIR, bool(ARGS.mtp_builtin)');
  });

  it('serves without MTP when the merge fails', () => {
    expect(SERVER).toMatch(
      /except Exception as exc:\s*\n\s*print\(f"\[mtp\] off: drafter merge failed/,
    );
  });
});

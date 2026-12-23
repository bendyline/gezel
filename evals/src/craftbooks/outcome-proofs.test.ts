import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CraftbookDoc } from '@bendyline/gezel';
import { gildeDataDir } from '@bendyline/gezel-catalog';
import { describe, expect, it } from 'vitest';
import { type OutcomeProof, checkOutcomeProof } from './outcome-proof.ts';

/**
 * Replays each saved proof through its book's own test and contract: good work
 * in two wordings has to pass both, and each planted mistake has to fail. A
 * stricter runtime check or a reworded test that turns good work away shows up
 * here in seconds, not in a model run that reads as a weak model.
 *
 * The tests' own programs run only with `GEZEL_FULL_PROOFS=1`: they take about
 * a minute, and nothing in this repo can change them.
 *
 * A proof waits until the pinned catalog holds the version it was written for.
 * To replace one, redraft it with `pnpm --filter @bendyline/gezel-evals
 * craftbook:draft-tests` and copy its `proof`.
 */
const PROOFS = join(import.meta.dirname, 'outcome-proofs');
const TEMPLATES = join(gildeDataDir(), 'craftbook-templates');

const skipPrograms = process.env.GEZEL_FULL_PROOFS !== '1';

const parts = (version: string) => version.split('.').map(Number);
const atLeast = (version: string, floor: string) => {
  const [a, b] = [parts(version), parts(floor)];
  const i = a.findIndex((n, at) => n !== b[at]);
  return i < 0 || a[i]! > b[i]!;
};

const index = JSON.parse(readFileSync(join(TEMPLATES, 'index.json'), 'utf8')) as {
  entries: { manifest: { id: string; version: string } }[];
};
const active = new Map(index.entries.map(({ manifest }) => [manifest.id, manifest.version]));

const proofs = readdirSync(PROOFS)
  .filter((file) => file.endsWith('.json'))
  .map((file) => JSON.parse(readFileSync(join(PROOFS, file), 'utf8')) as OutcomeProof);

describe('craftbook outcome proofs', { timeout: 120_000 }, () => {
  for (const proof of proofs) {
    const version = active.get(proof.craftbookId);
    const ready = version !== undefined && atLeast(version, proof.version);
    (ready ? it.concurrent : it.skip)(
      `${proof.craftbookId} accepts good work and rejects each mistake`,
      async () => {
        const dir = join(
          TEMPLATES,
          proof.craftbookId.slice(0, 2),
          proof.craftbookId,
          'versions',
          version!,
        );
        const doc = JSON.parse(readFileSync(join(dir, 'craftbook.json'), 'utf8')) as CraftbookDoc;
        const test: unknown = JSON.parse(readFileSync(join(dir, 'test.json'), 'utf8'));
        expect(
          (await checkOutcomeProof(doc, test, proof, version, { skipPrograms })).problems,
        ).toEqual([]);
      },
    );
  }

  it('names each proof after its book', () => {
    const files = readdirSync(PROOFS).filter((file) => file.endsWith('.json'));
    expect(proofs.map((proof) => `${proof.craftbookId}.json`)).toEqual(files);
  });
});

import type { ChatSession, GezelDetail } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import type { Store } from '../fs/store.js';
import {
  directFileWorkConstraintActive,
  scenarioFileRepairConstraintActive,
} from './tool-clamps.js';

const store = { listInstalledToolsets: async () => [] } as unknown as Store;
const builder = { id: 'g', name: 'Bo', role: 'Builder' } as unknown as GezelDetail;
const session = (unattended: boolean) =>
  ({
    id: 's',
    gezelId: 'g',
    messages: [],
    expectedDeliverable: { kind: 'file', filePath: 'index.html' },
    ...(unattended ? { unattended: true } : {}),
  }) as unknown as ChatSession;

describe('file-work clamps', () => {
  // Each clamp ends the turn once a write lands, for a validator to answer.
  // An unattended run has none: a Terminal-Bench run ended on a half-written
  // R file (2026-12-08).
  it('never hold an unattended run to direct file work', async () => {
    const ask = 'Build the board.';
    expect(await directFileWorkConstraintActive(store, session(false), builder, ask)).toBe(true);
    expect(await directFileWorkConstraintActive(store, session(true), builder, ask)).toBe(false);
  });

  it('never hold an unattended run to scenario file repair', async () => {
    const repair =
      "[scenario check] I looked at `index.html` and the success criteria aren't met yet.\n" +
      "Signals that didn't fire: **js-parses**.\n" +
      "Specific failure: inline JS does not parse (Unexpected token ']').\n" +
      'Because this is a source parse failure in an existing file, patch the deliverable with the smallest syntax fix first.';
    expect(await scenarioFileRepairConstraintActive(store, session(false), builder, repair)).toBe(
      true,
    );
    expect(await scenarioFileRepairConstraintActive(store, session(true), builder, repair)).toBe(
      false,
    );
  });
});

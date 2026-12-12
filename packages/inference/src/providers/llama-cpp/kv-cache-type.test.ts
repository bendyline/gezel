import { describe, expect, it } from 'vitest';
import {
  F16_PREFERRED_CTX_CAP_TOKENS,
  type LlamaCppKvCacheType,
  planLlamaCppKv,
} from './kv-cache-type.js';

// The ladder's f16 rungs ask `fitsAt`, which prices the whole admission
// budget: graphics memory plus free system RAM. On a discrete card that let
// f16 "fit" by spilling into RAM whenever enough RAM was free. Nanbeige 4.3
// 3B at 64k on a 12 GB RTX 5070 Ti Laptop spilled at f16 (9–12 tok/s) while
// q8_0 stayed on the card (55 tok/s), and the choice flipped with what other
// programs held (2026-12-11). `fitsGpu` is the graphics-memory gate.
describe('planLlamaCppKv — f16 never spills a model q8_0 keeps on the GPU', () => {
  const nanbeige = { architecture: 'nanbeige', modelId: 'nanbeige4.3-3b-q4' };
  // A 12 GB card: weights ~3.1 GB, KV 180 KB/token at f16 and half that at
  // q8_0, ~11.3 GB of graphics memory for this launch.
  const gpuPool = 11.3e9;
  const kvPerToken = (kv: LlamaCppKvCacheType) => (kv === 'f16' ? 180_224 : 95_744);
  const fitsGpu = (kv: LlamaCppKvCacheType, ctxTokens: number, slots: number) =>
    3.1e9 + slots * ctxTokens * kvPerToken(kv) <= gpuPool;
  const base = {
    ...nanbeige,
    slotsConfigured: false as const,
    maxSlots: 1,
    requestedCtxTokens: 65_536,
    minimumCtxTokens: 32_768,
    ctxConfigured: false,
    ceilingFor: () => 1,
    // Free system RAM makes f16 fit the admission budget.
    fitsAt: () => true,
  };

  it('takes q8_0 when f16 would spill and q8_0 stays on the card', () => {
    const plan = planLlamaCppKv({ ...base, fitsGpu });
    expect(plan).toMatchObject({ kvCacheType: 'q8_0', upgraded: false });
    expect(plan.ctxCapTokens).toBeUndefined();
    expect(plan.reason).toMatch(/spill/);
  });

  it('keeps f16 when it stays on the card too', () => {
    const plan = planLlamaCppKv({ ...base, requestedCtxTokens: 32_768, fitsGpu });
    expect(plan).toMatchObject({ kvCacheType: 'f16' });
  });

  it('is unchanged where q8_0 cannot stay on the card either', () => {
    const plan = planLlamaCppKv({ ...base, fitsGpu: () => false });
    expect(plan).toMatchObject({ kvCacheType: 'f16', reason: 'f16 fits the full plan' });
  });

  it('is unchanged on hosts with no separate graphics pool', () => {
    const plan = planLlamaCppKv(base);
    expect(plan).toMatchObject({ kvCacheType: 'f16' });
  });

  it('still sacrifices slots for f16 when one slot stays on the card', () => {
    // The production ceiling is priced against the same card.
    const cardCeiling = (kv: LlamaCppKvCacheType, ctxTokens: number) =>
      Math.max(1, Math.floor((gpuPool - 3.1e9) / (ctxTokens * kvPerToken(kv))));
    const plan = planLlamaCppKv({
      ...base,
      maxSlots: 2,
      requestedCtxTokens: 32_768,
      ceilingFor: cardCeiling,
      fitsGpu,
    });
    // Two f16 slots at 32k need 3.1 + 11.8 GB; one needs 3.1 + 5.9 GB.
    expect(plan).toMatchObject({ kvCacheType: 'f16' });
    expect(plan.reason).toMatch(/1 slot/);
  });

  it('still caps context above 64k for f16 when the capped window stays on the card', () => {
    const roomy = (kv: LlamaCppKvCacheType, ctxTokens: number, slots: number) =>
      3.1e9 + slots * ctxTokens * kvPerToken(kv) <= 16e9;
    const plan = planLlamaCppKv({
      ...base,
      requestedCtxTokens: 131_072,
      fitsGpu: roomy,
    });
    // On a 16 GB pool f16 at 131k (3.1 + 23.6 GB) spills and at 64k
    // (3.1 + 11.8 GB) stays; q8_0 at 131k (3.1 + 12.5 GB) stays too, but
    // policy trades context above 64k for f16 first.
    expect(plan).toMatchObject({ kvCacheType: 'f16', ctxCapTokens: F16_PREFERRED_CTX_CAP_TOKENS });
  });

  it('leaves the Gemma correctness default alone', () => {
    const plan = planLlamaCppKv({
      ...base,
      architecture: 'gemma4',
      modelId: 'gemma4-e4b-q4',
      fitsGpu,
    });
    expect(plan).toMatchObject({ kvCacheType: 'f16' });
  });

  it('never second-guesses an explicit kvCacheType', () => {
    const plan = planLlamaCppKv({ ...base, override: 'f16', fitsGpu });
    expect(plan).toMatchObject({ kvCacheType: 'f16' });
  });
});

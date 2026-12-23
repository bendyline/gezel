import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { estimateExactPerSlotKvBytesF16 } from '@bendyline/gezel-inference/internal/providers/llama-cpp/offload-planner';
import { readMlxModelGeometry } from '@bendyline/gezel-inference/internal/providers/mlx/model-geometry';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mlx-geometry-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeConfig(config: unknown): string {
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  return dir;
}

describe('readMlxModelGeometry', () => {
  it('reads a gemma4-style SWA layout from text_config (real gemma4-12b shape)', () => {
    // 48 layers, 5:1 sliding:full, SWA layers 8 heads × 256 dims, global
    // layers 1 head × 512 dims — matches the GGUF header byte for byte.
    const layerTypes = Array.from({ length: 48 }, (_, i) =>
      (i + 1) % 6 === 0 ? 'full_attention' : 'sliding_attention',
    );
    const geometry = readMlxModelGeometry(
      writeConfig({
        model_type: 'gemma4',
        text_config: {
          num_hidden_layers: 48,
          num_key_value_heads: 8,
          num_global_key_value_heads: 1,
          head_dim: 256,
          global_head_dim: 512,
          sliding_window: 1024,
          layer_types: layerTypes,
        },
      }),
    );
    expect(geometry).toMatchObject({ blockCount: 48, slidingWindow: 1024 });
    expect(geometry?.slidingWindowPattern?.filter((swa) => !swa)).toHaveLength(8);
    expect(geometry?.headCountKvPerLayer?.[5]).toBe(1);
    expect(geometry?.headCountKvPerLayer?.[0]).toBe(8);
    // The shared estimator prices it windowed: 8 global layers scale,
    // 40 SWA layers are a fixed window block.
    const perSlot = estimateExactPerSlotKvBytesF16(geometry ?? {}, 65_536);
    expect(perSlot).toBe(8 * 1 * 1024 * 2 * 65_536 + 40 * 8 * 512 * 2 * (1024 + 2048));
  });

  it('prices only the cache-owning layers of a KV-shared gemma4 (real E4B shape)', () => {
    // 42 layers, 5:1 sliding:full, the last 18 reuse earlier K/V. mlx-vlm's
    // make_cache stops at layer 24, which leaves 4 full-attention caches of
    // the 7 full-attention layers. Measured on an M2 (2026-09-30): a
    // 12,213-token prompt left 290 MiB resident; this pricing says 290.8
    // MiB, and pricing all 7 layers said 509.
    const layerTypes = Array.from({ length: 42 }, (_, i) =>
      (i + 1) % 6 === 0 ? 'full_attention' : 'sliding_attention',
    );
    const geometry = readMlxModelGeometry(
      writeConfig({
        model_type: 'gemma4',
        text_config: {
          num_hidden_layers: 42,
          num_key_value_heads: 2,
          head_dim: 256,
          global_head_dim: 512,
          sliding_window: 512,
          num_kv_shared_layers: 18,
          layer_types: layerTypes,
        },
      }),
    );
    expect(geometry).toMatchObject({ blockCount: 42, sharedKvLayers: 18 });
    const perSlot = estimateExactPerSlotKvBytesF16(geometry ?? {}, 32_768);
    expect(perSlot).toBe(4 * 2 * 1024 * 2 * 32_768 + 20 * 2 * 512 * 2 * (512 + 2048));
  });

  it('treats linear-attention hybrid layers as bounded state (qwen3.6-a3b shape)', () => {
    const layerTypes = Array.from({ length: 40 }, (_, i) =>
      i % 4 === 3 ? 'full_attention' : 'linear_attention',
    );
    const geometry = readMlxModelGeometry(
      writeConfig({
        text_config: {
          num_hidden_layers: 40,
          num_key_value_heads: 2,
          head_dim: 256,
          layer_types: layerTypes,
        },
      }),
    );
    // No sliding_window in the config: linear layers get the synthetic
    // 1024-token state window instead of pricing all 40 layers full.
    expect(geometry?.slidingWindow).toBe(1024);
    expect(geometry?.slidingWindowPattern?.filter((bounded) => bounded)).toHaveLength(30);
    const perSlot = estimateExactPerSlotKvBytesF16(geometry ?? {}, 65_536);
    const fullAllLayers = 40 * 2 * 512 * 2 * 65_536;
    expect(perSlot).toBeLessThan(fullAllLayers / 3);
  });

  it('prices Qwen4 sparse-indexer state alongside its full-attention KV', () => {
    const layerTypes = Array.from({ length: 48 }, (_, i) =>
      (i + 1) % 4 === 0 ? 'full_attention' : 'linear_attention',
    );
    const geometry = readMlxModelGeometry(
      writeConfig({
        model_type: 'qwen4_exp',
        text_config: {
          model_type: 'qwen4_exp_text',
          num_hidden_layers: 48,
          num_key_value_heads: 2,
          head_dim: 256,
          indexer_kv_heads: 1,
          indexer_head_dim: 128,
          indexer_compress_ratio: 4,
          layer_types: layerTypes,
        },
      }),
    );
    // 128 raw-index elements + 32 compressed-block elements + worst-case
    // 3-axis int64 positions = 172 f16-equivalent elements. Across two KV
    // heads that raises the key width from 256 to 342.
    expect(geometry).toMatchObject({
      blockCount: 48,
      headCountKv: 2,
      keyLength: 342,
      valueLength: 256,
      slidingWindow: 1024,
    });
    expect(geometry?.slidingWindowPattern?.filter((bounded) => !bounded)).toHaveLength(12);
    const perSlot = estimateExactPerSlotKvBytesF16(geometry ?? {}, 65_536);
    const qsa = 12 * 2 * (342 + 256) * 2 * 65_536;
    const linear = 36 * 2 * (256 + 256) * 2 * (1024 + 2048);
    expect(perSlot).toBe(qsa + linear);
  });

  it("prices Mistral 5's sparse attention layers and their indexer keys (real Nano shape)", () => {
    const pattern = 'M-M-M*EMEMEM*EMEMEMEM*EMEMEMEM*EMEMEMEM*EMEMEMEM*EMEMEMEM*EMEMEM*EMEM-M-';
    const layerTypes = [...pattern]
      .filter((symbol) => symbol === 'M' || symbol === '*')
      .map((symbol) => (symbol === '*' ? 'full_attention' : 'linear_attention'));
    const geometry = readMlxModelGeometry(
      writeConfig({
        model_type: 'mistral_large5',
        text_config: {
          model_type: 'mistral_large5',
          num_hidden_layers: 40,
          num_key_value_heads: 1,
          head_dim: 256,
          index_head_dim: 128,
          layer_types: layerTypes,
        },
      }),
    );
    expect(geometry).toMatchObject({ blockCount: 40, keyLength: 384, valueLength: 256 });
    expect(geometry?.slidingWindowPattern?.filter((bounded) => !bounded)).toHaveLength(8);
  });

  describe('Nemotron-H 30B', () => {
    const PATTERN = 'MEMEM*EMEMEM*EMEMEM*EMEMEM*EMEMEM*EMEMEMEM*EMEMEMEME';
    const names: Record<string, string> = { M: 'mamba', E: 'moe', '*': 'attention' };
    const base = {
      model_type: 'nemotron_h',
      num_hidden_layers: 52,
      num_key_value_heads: 2,
      head_dim: 128,
    };

    it.each([
      ['Cascade 3: a pattern string', { ...base, hybrid_override_pattern: PATTERN }],
      [
        '3.5 Lightning: block names',
        { ...base, layers_block_type: [...PATTERN].map((block) => names[block]) },
      ],
      [
        '3 Nano Omni: nested under llm_config',
        { llm_config: { ...base, hybrid_override_pattern: PATTERN } },
      ],
    ])('charges context to its six attention layers (%s)', (_name, config) => {
      const geometry = readMlxModelGeometry(writeConfig(config))!;
      expect(geometry.slidingWindowPattern?.filter((bounded) => !bounded)).toHaveLength(6);
      const at = (ctx: number) => estimateExactPerSlotKvBytesF16(geometry, ctx)!;
      expect((at(65_536) - at(8_192)) / (65_536 - 8_192)).toBe(6_144);
      expect(at(0)).toBeLessThan(150 * 2 ** 20);
    });
  });

  it('prices the released Qwen4 MoE config like Flash Next (real Qwen4-35B-A3B shape)', () => {
    const layerTypes = Array.from({ length: 40 }, (_, i) =>
      (i + 1) % 4 === 0 ? 'full_attention' : 'linear_attention',
    );
    const geometry = readMlxModelGeometry(
      writeConfig({
        model_type: 'qwen4_moe',
        text_config: {
          model_type: 'qwen4_moe_text',
          num_hidden_layers: 40,
          num_key_value_heads: 2,
          head_dim: 256,
          indexer_kv_heads: 1,
          indexer_head_dim: 128,
          indexer_compress_ratio: 4,
          layer_types: layerTypes,
        },
      }),
    );
    expect(geometry).toMatchObject({
      blockCount: 40,
      headCountKv: 2,
      keyLength: 342,
      valueLength: 256,
    });
    expect(geometry?.slidingWindowPattern?.filter((bounded) => !bounded)).toHaveLength(10);
  });

  it('reads a dense top-level config and derives head_dim from hidden/heads', () => {
    const geometry = readMlxModelGeometry(
      writeConfig({
        num_hidden_layers: 36,
        num_key_value_heads: 8,
        num_attention_heads: 32,
        hidden_size: 4096,
      }),
    );
    expect(geometry).toEqual({
      blockCount: 36,
      headCountKv: 8,
      keyLength: 128,
      valueLength: 128,
    });
  });

  it('returns undefined for unreadable or dimension-less configs', () => {
    expect(readMlxModelGeometry(join(dir, 'missing'))).toBeUndefined();
    expect(readMlxModelGeometry(writeConfig({ model_type: 'x' }))).toBeUndefined();
    expect(
      readMlxModelGeometry(writeConfig({ num_hidden_layers: 40, num_key_value_heads: 8 })),
    ).toBeUndefined();
  });
});

describe('readMlxModelGeometry — Inkling 2 Mini', () => {
  it('reads local_layer_ids, the swa head shape and the looped core', () => {
    // Shape of thinkingmachines/Inkling-2-Mini text_config (and the
    // mlx-community 4-bit conversion): no layer_types, local layers by index.
    const local = [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22];
    const geometry = readMlxModelGeometry(
      writeConfig({
        model_type: 'inkling2_loop',
        text_config: {
          model_type: 'inkling2_loop_text',
          num_hidden_layers: 24,
          hidden_size: 2304,
          num_attention_heads: 24,
          num_key_value_heads: 8,
          head_dim: 128,
          local_layer_ids: local,
          swa_head_dim: 128,
          swa_num_key_value_heads: 8,
          sliding_window_size: 1024,
          loop_config: { core_start: 6, core_end: 18, num_passes: 3, gate_rank: 64 },
        },
      }),
    );
    expect(geometry?.slidingWindow).toBe(1024);
    expect(geometry?.slidingWindowPattern?.filter((swa) => !swa)).toHaveLength(4);
    expect(geometry?.loopSpan).toEqual({ start: 6, end: 18, count: 3 });
    // 8 global slots after the loop, plus 40 window-bounded ones.
    const perSlotToken = 8 * 256 * 2;
    expect(estimateExactPerSlotKvBytesF16(geometry ?? { blockCount: 0 }, 4096)).toBe(
      8 * perSlotToken * 4096 + 40 * perSlotToken * (1024 + 2048),
    );
  });
});

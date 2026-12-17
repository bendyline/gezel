import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LLAMA_CPP_LAZY_AUTO_MIN_BYTES,
  effectiveLazyTensorBytes,
  ggufQuantizationTag,
  ggufRequiresUnifiedKv,
  llamaCppAutoLazyReads,
  readGgufSummary,
  resolveLlamaCppLazyMode,
} from '@bendyline/gezel-inference/internal/providers/llama-cpp/gguf-metadata';
import { readGgufSummaryAsync } from '@bendyline/gezel-inference/internal/providers/llama-cpp/gguf-metadata-async';
import {
  PROJECTOR_IMAGE_MAX_TOKENS,
  imageMaxTokensArgs,
  imageMaxTokensForProjector,
} from '@bendyline/gezel-inference/internal/providers/llama-cpp/image-max-tokens';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Build a synthetic GGUF binary in-memory so we can test the parser
 * without committing a multi-MB fixture or hitting the network.
 *
 * Layout follows the v3 spec:
 *   magic "GGUF" (4)
 *   version uint32
 *   tensor_count uint64
 *   metadata_kv_count uint64
 *   then metadata_kv_count entries of (key gguf_string, type uint32, value)
 */

const VTYPE = {
  UINT8: 0,
  INT8: 1,
  UINT16: 2,
  INT16: 3,
  UINT32: 4,
  INT32: 5,
  FLOAT32: 6,
  BOOL: 7,
  STRING: 8,
  ARRAY: 9,
  UINT64: 10,
  INT64: 11,
  FLOAT64: 12,
} as const;

const TENSOR_ALIGNMENT = 32;

class GgufBuilder {
  private parts: Buffer[] = [];
  private metaCount = 0n;
  private tensors: { name: string; sizeBytes: number }[] = [];

  header(version = 3, tensorCount = 0n) {
    this.parts.push(Buffer.from('GGUF', 'ascii'));
    this.parts.push(this.u32(version));
    this.parts.push(this.u64(tensorCount));
    // metadata-count slot (8 bytes), patched in finish() once we
    // know how many entries we wrote.
    this.parts.push(this.u64(0n));
    return this;
  }

  /**
   * Declare a tensor with an exact data payload size. finish() writes the
   * info section (offsets aligned like the spec demands) and a zero-filled
   * data section to match, so offset-delta sizing has real bytes to check.
   */
  tensor(name: string, sizeBytes: number) {
    this.tensors.push({ name, sizeBytes });
    return this;
  }

  metaString(key: string, value: string) {
    this.parts.push(this.gguf_string(key));
    this.parts.push(this.u32(VTYPE.STRING));
    this.parts.push(this.gguf_string(value));
    this.metaCount++;
    return this;
  }

  metaU32(key: string, value: number) {
    this.parts.push(this.gguf_string(key));
    this.parts.push(this.u32(VTYPE.UINT32));
    this.parts.push(this.u32(value));
    this.metaCount++;
    return this;
  }

  metaU64(key: string, value: bigint) {
    this.parts.push(this.gguf_string(key));
    this.parts.push(this.u32(VTYPE.UINT64));
    this.parts.push(this.u64(value));
    this.metaCount++;
    return this;
  }

  metaBool(key: string, value: boolean) {
    this.parts.push(this.gguf_string(key));
    this.parts.push(this.u32(VTYPE.BOOL));
    const b = Buffer.alloc(1);
    b.writeUInt8(value ? 1 : 0, 0);
    this.parts.push(b);
    this.metaCount++;
    return this;
  }

  metaU32Array(key: string, values: number[]) {
    this.parts.push(this.gguf_string(key));
    this.parts.push(this.u32(VTYPE.ARRAY));
    this.parts.push(this.u32(VTYPE.UINT32));
    this.parts.push(this.u64(BigInt(values.length)));
    for (const v of values) this.parts.push(this.u32(v));
    this.metaCount++;
    return this;
  }

  metaBoolArray(key: string, values: boolean[]) {
    this.parts.push(this.gguf_string(key));
    this.parts.push(this.u32(VTYPE.ARRAY));
    this.parts.push(this.u32(VTYPE.BOOL));
    this.parts.push(this.u64(BigInt(values.length)));
    const b = Buffer.alloc(values.length);
    values.forEach((v, i) => b.writeUInt8(v ? 1 : 0, i));
    this.parts.push(b);
    this.metaCount++;
    return this;
  }

  /**
   * Add an array of strings — the most common metadata array shape
   * (e.g. tokenizer vocab) and the one the parser must skip
   * correctly without materialising into memory.
   */
  metaStringArray(key: string, values: string[]) {
    this.parts.push(this.gguf_string(key));
    this.parts.push(this.u32(VTYPE.ARRAY));
    this.parts.push(this.u32(VTYPE.STRING));
    this.parts.push(this.u64(BigInt(values.length)));
    for (const v of values) this.parts.push(this.gguf_string(v));
    this.metaCount++;
    return this;
  }

  finish(): Buffer {
    const tensorParts: Buffer[] = [];
    let dataOffset = 0;
    const dataSpans: { offset: number; sizeBytes: number }[] = [];
    for (const t of this.tensors) {
      tensorParts.push(this.gguf_string(t.name));
      tensorParts.push(this.u32(1)); // n_dims
      tensorParts.push(this.u64(1n)); // dim[0]
      tensorParts.push(this.u32(0)); // ggml type (F32 — irrelevant to sizing)
      tensorParts.push(this.u64(BigInt(dataOffset)));
      dataSpans.push({ offset: dataOffset, sizeBytes: t.sizeBytes });
      dataOffset += Math.ceil(t.sizeBytes / TENSOR_ALIGNMENT) * TENSOR_ALIGNMENT;
    }

    const header = Buffer.concat([...this.parts, ...tensorParts]);
    header.writeBigUInt64LE(this.metaCount, 16);
    if (this.tensors.length === 0) return header;
    // Tensor-count slot sits at offset 8; only meaningful (and only
    // patched) when this builder declared real tensor infos — metadata-only
    // tests pass a synthetic count through header() untouched.
    header.writeBigUInt64LE(BigInt(this.tensors.length), 8);

    const dataStart = Math.ceil(header.byteLength / TENSOR_ALIGNMENT) * TENSOR_ALIGNMENT;
    const last = dataSpans[dataSpans.length - 1] as { offset: number; sizeBytes: number };
    const blob = Buffer.alloc(dataStart + last.offset + last.sizeBytes);
    header.copy(blob, 0);
    return blob;
  }

  private u32(n: number): Buffer {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n, 0);
    return b;
  }
  private u64(n: bigint): Buffer {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n, 0);
    return b;
  }
  private gguf_string(s: string): Buffer {
    const utf8 = Buffer.from(s, 'utf8');
    const out = Buffer.alloc(8 + utf8.byteLength);
    out.writeBigUInt64LE(BigInt(utf8.byteLength), 0);
    utf8.copy(out, 8);
    return out;
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gguf-test-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('readGgufSummary', () => {
  it('extracts architecture, name, context length, file type, and chat template', () => {
    const blob = new GgufBuilder()
      .header(3, 1234n)
      .metaString('general.architecture', 'qwen2')
      .metaString('general.name', 'qwen2.5-test')
      .metaU32('general.file_type', 15) // MOSTLY_Q4_K_M
      .metaU32('qwen2.context_length', 32768)
      .metaString('tokenizer.chat_template', '{%- if tools %}\n{{- "tool intro" }}\n{%- endif %}')
      .finish();
    const path = join(dir, 'synthetic.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.magic).toBe('GGUF');
    expect(s.version).toBe(3);
    expect(s.tensorCount).toBe(1234n);
    expect(s.architecture).toBe('qwen2');
    expect(s.name).toBe('qwen2.5-test');
    expect(s.contextLength).toBe(32768n);
    expect(s.fileType).toBe(15);
    expect(s.fileTypeName).toBe('MOSTLY_Q4_K_M');
    expect(s.chatTemplate).toBeDefined();
    expect(s.chatTemplateMissing).toBe(false);
    expect(s.chatTemplate).toContain('tool intro');
    // For this synthetic blob the parser legitimately reads to the
    // end (no tensor data follows); on a real GGUF the tensor payload
    // dwarfs the metadata block and bytesRead would be a tiny fraction.
    expect(s.bytesRead).toBeLessThanOrEqual(blob.byteLength);
  });

  it('flags chatTemplateMissing when the metadata key is absent', () => {
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'gemma3')
      .metaU32('gemma3.context_length', 8192)
      .finish();
    const path = join(dir, 'no-template.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.chatTemplate).toBeUndefined();
    expect(s.chatTemplateMissing).toBe(true);
    expect(s.architecture).toBe('gemma3');
    expect(s.contextLength).toBe(8192n);
  });

  it('skips array-typed metadata (e.g. tokenizer vocab) without breaking', () => {
    // Tokenizer vocabs in real GGUFs are 50K+ entries — the parser
    // must skip them rather than materialise. Synthetic 5-entry array
    // is enough to exercise the type=ARRAY code path.
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'llama')
      .metaStringArray('tokenizer.ggml.tokens', ['<|endoftext|>', 'a', 'b', 'c', 'd'])
      .metaU32('llama.context_length', 4096)
      .finish();
    const path = join(dir, 'with-array.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.architecture).toBe('llama');
    expect(s.contextLength).toBe(4096n);
  });

  it('skips a production-sized tokenizer vocabulary with bounded file reads', () => {
    const tokens = Array.from({ length: 50_000 }, (_, i) => `token-${i}`);
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'llama')
      .metaStringArray('tokenizer.ggml.tokens', tokens)
      .metaU32('llama.context_length', 131_072)
      .finish();
    const path = join(dir, 'large-vocab.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.contextLength).toBe(131_072n);
    // The former reader issued one readSync per string length (50K+ calls).
    // Read-ahead should keep this proportional to metadata bytes instead.
    expect(s.readOperations).toBeLessThan(32);
  });

  it('caches async inspection results by file identity and options', async () => {
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'llama')
      .metaU32('llama.context_length', 8192)
      .finish();
    const path = join(dir, 'async-cache.gguf');
    writeFileSync(path, blob);

    const first = await readGgufSummaryAsync(path);
    const second = await readGgufSummaryAsync(path);
    expect(first.contextLength).toBe(8192n);
    expect(second).toBe(first);
  });

  it('rejects a non-GGUF file', () => {
    const path = join(dir, 'not-gguf.bin');
    writeFileSync(path, Buffer.from('NOPE\x00\x00\x00\x00', 'binary'));
    expect(() => readGgufSummary(path)).toThrow(/not a GGUF file/);
  });

  it('rejects an unsupported version', () => {
    const blob = new GgufBuilder().header(99, 0n).finish();
    const path = join(dir, 'bad-version.gguf');
    writeFileSync(path, blob);
    expect(() => readGgufSummary(path)).toThrow(/unsupported GGUF version/);
  });

  it('reports the underlying file_type number when the lookup table misses', () => {
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'imagined')
      .metaU32('general.file_type', 999)
      .finish();
    const path = join(dir, 'unknown-type.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.fileType).toBe(999);
    expect(s.fileTypeName).toBe('UNKNOWN_999');
  });

  it('names file_type values by the upstream llama_ftype enum (30 is IQ4_XS, 32 BF16, 39 NVFP4)', () => {
    const nameFor = (fileType: number) => {
      const path = join(dir, `ftype-${fileType}.gguf`);
      writeFileSync(
        path,
        new GgufBuilder()
          .header(3, 0n)
          .metaString('general.architecture', 'imagined')
          .metaU32('general.file_type', fileType)
          .finish(),
      );
      return readGgufSummary(path).fileTypeName;
    };
    expect(nameFor(30)).toBe('MOSTLY_IQ4_XS');
    expect(nameFor(32)).toBe('MOSTLY_BF16');
    expect(nameFor(38)).toBe('MOSTLY_MXFP4_MOE');
    expect(nameFor(39)).toBe('MOSTLY_NVFP4');
  });

  it('reads the KV-estimate attention dims', () => {
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'qwen3moe')
      .metaU32('qwen3moe.block_count', 48)
      .metaU32('qwen3moe.embedding_length', 4096)
      .metaU32('qwen3moe.attention.head_count', 32)
      .metaU32('qwen3moe.attention.head_count_kv', 8)
      .metaU32('qwen3moe.attention.key_length', 128)
      .metaU32('qwen3moe.attention.value_length', 128)
      .finish();
    const path = join(dir, 'kv-dims.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.blockCount).toBe(48);
    expect(s.embeddingLength).toBe(4096);
    expect(s.headCount).toBe(32);
    expect(s.headCountKv).toBe(8);
    expect(s.keyLength).toBe(128);
    expect(s.valueLength).toBe(128);
  });

  it('reads a per-layer head_count_kv array as its mean (Gemma 4)', () => {
    // Gemma 4 stores one KV-head count per layer. Skipping the array left
    // headCountKv undefined, the KV estimate degraded to the weights
    // heuristic, and a ~105 GB full-attention cache passed admission
    // (2026-08-05 gemma4-31b Metal OOM). The mean × block_count keeps the
    // aggregate KV total exact.
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'gemma4')
      .metaU32('gemma4.block_count', 4)
      .metaU32Array('gemma4.attention.head_count_kv', [16, 16, 8, 16])
      .metaU32('gemma4.attention.key_length', 512)
      .metaU32('gemma4.attention.value_length', 512)
      .finish();
    const path = join(dir, 'kv-dims-array.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.headCountKv).toBe(14);
    expect(s.keyLength).toBe(512);
  });

  it('reads the SWA layout: window, per-layer pattern, swa head dims, raw per-layer heads (Gemma 4)', () => {
    // Mirrors gemma4-26b's real header shape: 5 SWA layers per global
    // layer, SWA layers at half the head dims and different head counts.
    // These fields feed estimateWindowedKvLinearization — the admission
    // input when `--swa-full` is declined or pinned off.
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'gemma4')
      .metaU32('gemma4.block_count', 6)
      .metaU32Array('gemma4.attention.head_count_kv', [8, 8, 8, 8, 8, 2])
      .metaU32('gemma4.attention.key_length', 512)
      .metaU32('gemma4.attention.value_length', 512)
      .metaU32('gemma4.attention.sliding_window', 1024)
      .metaBoolArray('gemma4.attention.sliding_window_pattern', [
        true,
        true,
        true,
        true,
        true,
        false,
      ])
      .metaU32('gemma4.attention.shared_kv_layers', 2)
      .metaU32('gemma4.attention.key_length_swa', 256)
      .metaU32('gemma4.attention.value_length_swa', 256)
      .finish();
    const path = join(dir, 'swa-layout.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.headCountKv).toBe(7);
    expect(s.headCountKvPerLayer).toEqual([8, 8, 8, 8, 8, 2]);
    expect(s.slidingWindow).toBe(1024);
    expect(s.slidingWindowPattern).toEqual([true, true, true, true, true, false]);
    expect(s.sharedKvLayers).toBe(2);
    expect(s.keyLengthSwa).toBe(256);
    expect(s.valueLengthSwa).toBe(256);
  });

  it('reads num_loops on a looped transformer', () => {
    // Nanbeige4.2-3B: 22 logical blocks run twice over shared weights, so
    // llama.cpp allocates 44 layers of KV. Without this key every KV estimate
    // is short by exactly the loop factor.
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'nanbeige')
      .metaU32('nanbeige.block_count', 22)
      .metaU32('nanbeige.embedding_length', 3072)
      .metaU32('nanbeige.attention.head_count', 48)
      .metaU32('nanbeige.attention.head_count_kv', 8)
      .metaU32('nanbeige.attention.key_length', 128)
      .metaU32('nanbeige.attention.value_length', 128)
      .metaU32('nanbeige.num_loops', 2)
      .finish();
    const path = join(dir, 'looped.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.blockCount).toBe(22);
    expect(s.loopCount).toBe(2);
  });

  it('reads a looped core span (Inkling 2 Mini)', () => {
    // 24 blocks; blocks [6, 18) run three times, so llama.cpp allocates
    // 24 + 2 * 12 = 48 cache slots. This is a span, not `num_loops`.
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'inkling2_loop')
      .metaU32('inkling2_loop.block_count', 24)
      .metaU32('inkling2_loop.loop.start', 6)
      .metaU32('inkling2_loop.loop.end', 18)
      .metaU32('inkling2_loop.loop.count', 3)
      .metaU32('inkling2_loop.loop.gate_rank', 64)
      .finish();
    const path = join(dir, 'loop-span.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.blockCount).toBe(24);
    expect(s.loopSpan).toEqual({ start: 6, end: 18, count: 3 });
    expect(s.loopCount).toBeUndefined();
  });

  it('leaves loopSpan absent when a loop key is missing', () => {
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'inkling2_loop')
      .metaU32('inkling2_loop.block_count', 24)
      .metaU32('inkling2_loop.loop.start', 6)
      .metaU32('inkling2_loop.loop.count', 3)
      .finish();
    const path = join(dir, 'loop-span-partial.gguf');
    writeFileSync(path, blob);

    expect(readGgufSummary(path).loopSpan).toBeUndefined();
  });

  it('leaves loopCount absent on an ordinary header', () => {
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'llama')
      .metaU32('llama.block_count', 32)
      .metaU32('llama.attention.head_count_kv', 8)
      .finish();
    const path = join(dir, 'unlooped.gguf');
    writeFileSync(path, blob);

    expect(readGgufSummary(path).loopCount).toBeUndefined();
  });

  it('leaves SWA fields absent on non-SWA headers and keeps the stream in sync past them', () => {
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'qwen3moe')
      .metaU32('qwen3moe.block_count', 48)
      .metaU32('qwen3moe.attention.head_count_kv', 8)
      .metaU32('qwen3moe.attention.key_length', 128)
      .finish();
    const path = join(dir, 'no-swa.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path);
    expect(s.slidingWindow).toBeUndefined();
    expect(s.slidingWindowPattern).toBeUndefined();
    expect(s.headCountKvPerLayer).toBeUndefined();
    expect(s.keyLength).toBe(128);
  });

  it('lists every metadata key in file order only when asked', () => {
    const blob = new GgufBuilder()
      .header(3, 0n)
      .metaString('general.architecture', 'kolibri1')
      .metaU32('kolibri1.block_count', 50)
      .metaStringArray('tokenizer.ggml.tokens', ['a', 'b'])
      .metaU32('kolibri1.attention.indexer.top_k', 2048)
      .finish();
    const path = join(dir, 'keys.gguf');
    writeFileSync(path, blob);

    expect(readGgufSummary(path).metadataKeys).toBeUndefined();
    expect(readGgufSummary(path, { includeMetadataKeys: true }).metadataKeys).toEqual([
      'general.architecture',
      'kolibri1.block_count',
      'tokenizer.ggml.tokens',
      'kolibri1.attention.indexer.top_k',
    ]);
  });

  it('needs a unified KV cache only for kolibri1/bienenelfe1 with sparse attention', () => {
    const write = (name: string, arch: string, indexer: boolean) => {
      const builder = new GgufBuilder()
        .header(3, 0n)
        .metaString('general.architecture', arch)
        .metaU32(`${arch}.block_count`, 50);
      if (indexer) builder.metaU32(`${arch}.attention.indexer.top_k`, 2048);
      const path = join(dir, name);
      writeFileSync(path, builder.finish());
      return readGgufSummary(path);
    };
    const kolibri11 = write('kolibri11.gguf', 'kolibri1', true);
    expect(kolibri11.indexerTopK).toBe(2048);
    expect(ggufRequiresUnifiedKv(kolibri11)).toBe(true);
    expect(ggufRequiresUnifiedKv(write('kolibri1.gguf', 'kolibri1', false))).toBe(false);
    expect(ggufRequiresUnifiedKv(write('bienenelfe11.gguf', 'bienenelfe1', true))).toBe(true);
    expect(ggufRequiresUnifiedKv(write('other.gguf', 'glm-dsa', true))).toBe(false);
  });
});

describe('readGgufSummary — tensor sizing (includeTensorSizes)', () => {
  it('recognizes architecture-marked row-addressable embedding bytes', () => {
    const blob = new GgufBuilder()
      .header(3)
      .metaString('general.architecture', 'qwen4exp')
      .tensor('per_layer_token_embd.weight', 8192)
      .tensor('blk.0.attn_q.weight', 1024)
      .finish();
    const path = join(dir, 'qwen4exp-lazy.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path, { includeTensorSizes: true });
    expect(s.lazyTensorBytesTotal).toBe(8192);
    expect(s.nonExpertBytes).toBe(8192 + 1024);
  });

  it('aggregates tensor sizes across standard GGUF split siblings', async () => {
    const prefix = join(dir, 'qwen-split');
    writeFileSync(
      `${prefix}-00001-of-00003.gguf`,
      new GgufBuilder()
        .header(3)
        .metaString('general.architecture', 'qwen4exp')
        .metaU32('qwen4exp.block_count', 2)
        .finish(),
    );
    writeFileSync(
      `${prefix}-00002-of-00003.gguf`,
      new GgufBuilder().header(3).tensor('per_layer_token_embd.weight', 4096).finish(),
    );
    writeFileSync(
      `${prefix}-00003-of-00003.gguf`,
      new GgufBuilder().header(3).tensor('blk.1.ffn_gate_exps.weight', 2048).finish(),
    );

    const s = await readGgufSummaryAsync(`${prefix}-00001-of-00003.gguf`, {
      includeTensors: true,
      includeTensorSizes: true,
    });
    expect(s.shardCount).toBe(3);
    expect(s.tensorCount).toBe(2n);
    expect(s.tensorNames).toEqual(['per_layer_token_embd.weight', 'blk.1.ffn_gate_exps.weight']);
    expect(s.lazyTensorBytesTotal).toBe(4096);
    expect(s.expertBytesTotal).toBe(2048);
    expect(s.nonExpertBytes).toBe(4096);
    expect(s.expertBytesByLayer).toEqual([0, 2048]);
    expect(s.fileSizeBytes).toBe(
      [1, 2, 3].reduce(
        (sum, index) =>
          sum +
          readGgufSummary(`${prefix}-${String(index).padStart(5, '0')}-of-00003.gguf`)
            .fileSizeBytes,
        0,
      ),
    );
  });

  it('splits expert vs non-expert bytes and sums experts per layer', () => {
    // Sizes are multiples of the 32-byte alignment so offset-delta sizing
    // is exact, matching how real GGUFs pack quantized blocks.
    const blob = new GgufBuilder()
      .header(3)
      .metaString('general.architecture', 'mixtral-ish')
      .metaU32('mixtral-ish.expert_count', 8)
      .metaU32('mixtral-ish.block_count', 2)
      .tensor('token_embd.weight', 1024)
      .tensor('blk.0.attn_q.weight', 2048)
      .tensor('blk.0.ffn_gate_exps.weight', 4096)
      .tensor('blk.0.ffn_up_exps.weight', 4096)
      .tensor('blk.1.ffn_down_exps.weight', 8192)
      .tensor('blk.1.ffn_gate_shexp.weight', 512)
      .tensor('output.weight', 1024)
      .finish();
    const path = join(dir, 'moe-tensors.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path, { includeTensorSizes: true });
    // Routed experts only — the shared expert (`_shexp`) stays GPU-resident
    // under --cpu-moe and must count as non-expert.
    expect(s.expertBytesTotal).toBe(4096 + 4096 + 8192);
    expect(s.nonExpertBytes).toBe(1024 + 2048 + 512 + 1024);
    expect(s.expertBytesByLayer).toEqual([8192, 8192]);
    expect(s.denseFfnBytesTotal).toBe(0);
    expect(s.nonDenseFfnBytes).toBe(1024 + 2048 + 4096 + 4096 + 8192 + 512 + 1024);
    expect(s.denseFfnBytesByLayer).toEqual([]);
  });

  it('counts fused gate_up and channel experts the way llama.cpp places them', () => {
    // Gemma 4 26B's layout: a fused `ffn_gate_up_exps` beside `ffn_down_exps`
    // and its scale, plus the always-active dense FFN and router. llama.cpp's
    // LLM_FFN_EXPS_REGEX moves all three expert tensors under --cpu-moe.
    const blob = new GgufBuilder()
      .header(3)
      .metaString('general.architecture', 'gemma4')
      .metaU32('gemma4.expert_count', 128)
      .metaU32('gemma4.block_count', 2)
      .tensor('token_embd.weight', 1024)
      .tensor('blk.0.ffn_gate.weight', 512)
      .tensor('blk.0.ffn_gate_inp.weight', 256)
      .tensor('blk.0.ffn_gate_up_exps.weight', 8192)
      .tensor('blk.0.ffn_down_exps.weight', 4096)
      .tensor('blk.0.ffn_down_exps.scale', 32)
      .tensor('blk.1.ffn_up_chexps.weight', 2048)
      .finish();
    const path = join(dir, 'fused-experts.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path, { includeTensorSizes: true });
    expect(s.expertBytesTotal).toBe(8192 + 4096 + 32 + 2048);
    expect(s.nonExpertBytes).toBe(1024 + 512 + 256);
    expect(s.expertBytesByLayer).toEqual([8192 + 4096 + 32, 2048]);
  });

  it('reports zero expert bytes and sizes dense FFN by layer for a dense model', () => {
    const blob = new GgufBuilder()
      .header(3)
      .metaString('general.architecture', 'llama')
      .metaU32('llama.block_count', 2)
      .tensor('token_embd.weight', 1024)
      .tensor('blk.0.attn_q.weight', 2048)
      .tensor('blk.0.ffn_gate.weight', 4096)
      .tensor('blk.0.ffn_up.weight', 4096)
      .tensor('blk.1.ffn_down.weight', 8192)
      .tensor('blk.1.ffn_gate_shexp.weight', 512)
      .finish();
    const path = join(dir, 'dense-tensors.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path, { includeTensorSizes: true });
    expect(s.expertBytesTotal).toBe(0);
    expect(s.nonExpertBytes).toBe(1024 + 2048 + 4096 + 4096 + 8192 + 512);
    expect(s.expertBytesByLayer).toEqual([]);
    expect(s.denseFfnBytesTotal).toBe(4096 + 4096 + 8192);
    expect(s.nonDenseFfnBytes).toBe(1024 + 2048 + 512);
    expect(s.denseFfnBytesByLayer).toEqual([8192, 8192]);
  });

  it('leaves sizing fields unset when not asked for them', () => {
    const blob = new GgufBuilder()
      .header(3)
      .metaString('general.architecture', 'llama')
      .tensor('blk.0.ffn_gate_exps.weight', 4096)
      .finish();
    const path = join(dir, 'unsized.gguf');
    writeFileSync(path, blob);

    const s = readGgufSummary(path, { includeTensors: true });
    expect(s.tensorNames).toEqual(['blk.0.ffn_gate_exps.weight']);
    expect(s.expertBytesTotal).toBeUndefined();
    expect(s.nonExpertBytes).toBeUndefined();
    expect(s.expertBytesByLayer).toBeUndefined();
    expect(s.denseFfnBytesTotal).toBeUndefined();
    expect(s.nonDenseFfnBytes).toBeUndefined();
    expect(s.denseFfnBytesByLayer).toBeUndefined();
  });
});

describe('effectiveLazyTensorBytes', () => {
  it('matches llama.cpp v0.4 Auto, On, and Off semantics', () => {
    expect(
      effectiveLazyTensorBytes(
        {
          architecture: 'qwen4exp',
          lazyTensorBytesTotal: LLAMA_CPP_LAZY_AUTO_MIN_BYTES,
        },
        'auto',
      ),
    ).toBe(0);
    expect(
      effectiveLazyTensorBytes(
        {
          architecture: 'qwen4exp',
          lazyTensorBytesTotal: LLAMA_CPP_LAZY_AUTO_MIN_BYTES + 1,
        },
        undefined,
      ),
    ).toBe(LLAMA_CPP_LAZY_AUTO_MIN_BYTES + 1);
    expect(
      effectiveLazyTensorBytes({ architecture: 'qwen4exp', lazyTensorBytesTotal: 1024 }, 'on'),
    ).toBe(1024);
    expect(
      effectiveLazyTensorBytes(
        {
          architecture: 'qwen4exp',
          lazyTensorBytesTotal: LLAMA_CPP_LAZY_AUTO_MIN_BYTES + 1,
        },
        'off',
      ),
    ).toBe(0);
    expect(
      effectiveLazyTensorBytes(
        { architecture: 'gemma3n', lazyTensorBytesTotal: 8 * 1024 ** 3 },
        'on',
      ),
    ).toBe(0);
  });

  // On a GB10, Auto held Qwen4's 10.7 GiB and Flash Next's 26.8 GiB tables in
  // RAM while gezel budgeted them as file-backed (load_mode = none).
  it('budgets Auto as resident on an integrated GPU that cannot map files', () => {
    const table = { architecture: 'qwen4exp', lazyTensorBytesTotal: 27 * 1024 ** 3 };
    const gb10 = { backend: 'cuda', gpuMemoryKind: 'unified', platform: 'linux' };
    expect(effectiveLazyTensorBytes(table, 'auto', gb10)).toBe(0);
    expect(effectiveLazyTensorBytes(table, undefined, gb10)).toBe(0);
    // An explicit `on` lazy-reads there too (measured: `lazy read enabled`).
    expect(effectiveLazyTensorBytes(table, 'on', gb10)).toBe(table.lazyTensorBytesTotal);
    expect(
      effectiveLazyTensorBytes(table, 'auto', { backend: 'cuda', gpuMemoryKind: 'discrete' }),
    ).toBe(table.lazyTensorBytesTotal);
  });
});

describe('resolveLlamaCppLazyMode', () => {
  const big = { architecture: 'qwen4exp', lazyTensorBytesTotal: 27 * 1024 ** 3 };
  const gb10 = { backend: 'cuda', gpuMemoryKind: 'unified', platform: 'linux' };

  it('reads a large table lazily on a CUDA integrated GPU, where it costs nothing measurable', () => {
    expect(resolveLlamaCppLazyMode(undefined, undefined, big, gb10)).toBe('on');
    // A catalog `auto` is the engine default, not an opinion.
    expect(resolveLlamaCppLazyMode(undefined, 'auto', big, gb10)).toBe('on');
  });

  it("leaves the person's and the catalog's own choices alone", () => {
    expect(resolveLlamaCppLazyMode('auto', undefined, big, gb10)).toBe('auto');
    expect(resolveLlamaCppLazyMode('off', 'on', big, gb10)).toBe('off');
    expect(resolveLlamaCppLazyMode(undefined, 'off', big, gb10)).toBe('off');
  });

  it("keeps llama.cpp's Auto elsewhere and for tables Auto would not lazy-read", () => {
    const small = { architecture: 'gemma4', lazyTensorBytesTotal: 2 * 1024 ** 3 };
    expect(resolveLlamaCppLazyMode(undefined, undefined, small, gb10)).toBe('auto');
    expect(resolveLlamaCppLazyMode(undefined, undefined, null, gb10)).toBe('auto');
    expect(
      resolveLlamaCppLazyMode(undefined, undefined, big, {
        backend: 'vulkan',
        gpuMemoryKind: 'integrated',
      }),
    ).toBe('auto');
    expect(
      resolveLlamaCppLazyMode(undefined, undefined, big, {
        backend: 'cuda',
        gpuMemoryKind: 'discrete',
      }),
    ).toBe('auto');
    expect(
      resolveLlamaCppLazyMode(undefined, undefined, big, {
        backend: 'metal',
        gpuMemoryKind: 'unified',
        platform: 'darwin',
      }),
    ).toBe('auto');
  });
});

describe('llamaCppAutoLazyReads', () => {
  it("follows ggml's mmap support: none on an integrated CUDA, ROCm or Vulkan device", () => {
    expect(llamaCppAutoLazyReads({ backend: 'cuda', gpuMemoryKind: 'unified' })).toBe(false);
    expect(llamaCppAutoLazyReads({ backend: 'rocm', gpuMemoryKind: 'integrated' })).toBe(false);
    expect(llamaCppAutoLazyReads({ backend: 'vulkan', gpuMemoryKind: 'integrated' })).toBe(false);
    expect(llamaCppAutoLazyReads({ gpuMemoryKind: 'unified', platform: 'linux' })).toBe(false);
    expect(llamaCppAutoLazyReads({ backend: 'cuda', gpuMemoryKind: 'discrete' })).toBe(true);
    expect(llamaCppAutoLazyReads({ backend: 'vulkan', gpuMemoryKind: 'unknown' })).toBe(true);
  });

  it('keeps lazy reads on Metal and the CPU backend', () => {
    expect(llamaCppAutoLazyReads({ backend: 'metal', gpuMemoryKind: 'unified' })).toBe(true);
    expect(llamaCppAutoLazyReads({ gpuMemoryKind: 'unified', platform: 'darwin' })).toBe(true);
    expect(llamaCppAutoLazyReads({ backend: 'cpu', gpuMemoryKind: 'integrated' })).toBe(true);
  });
});

describe('ggufQuantizationTag', () => {
  it('drops the enum prefix so the tag reads like a catalog label', () => {
    expect(ggufQuantizationTag({ fileTypeName: 'MOSTLY_Q4_K_M' })).toBe('Q4_K_M');
    expect(ggufQuantizationTag({ fileTypeName: 'MOSTLY_BF16' })).toBe('BF16');
    expect(ggufQuantizationTag({ fileTypeName: 'ALL_F32' })).toBe('F32');
  });

  it('has nothing to offer for a file_type this build cannot name', () => {
    expect(ggufQuantizationTag({ fileTypeName: 'UNKNOWN_999' })).toBeUndefined();
    expect(ggufQuantizationTag({})).toBeUndefined();
  });
});

describe('a vision projector (mmproj) file', () => {
  function writeMmproj(name: string, keys: Array<[string, string]>): string {
    const builder = new GgufBuilder().header(3, 0n).metaString('general.architecture', 'clip');
    for (const [key, value] of keys) builder.metaString(key, value);
    const path = join(dir, name);
    writeFileSync(path, builder.finish());
    return path;
  }

  it('reports its projector type', () => {
    const path = writeMmproj('qwen.gguf', [['clip.projector_type', 'qwen3vl_merger']]);
    expect(readGgufSummary(path).projectorType).toBe('qwen3vl_merger');
  });

  it('prefers the vision projector of a file that also carries audio, whichever key comes first', () => {
    const visionLast = writeMmproj('omni-a.gguf', [
      ['clip.projector_type', 'qwen2.5o'],
      ['clip.vision.projector_type', 'qwen2.5vl_merger'],
    ]);
    const visionFirst = writeMmproj('omni-b.gguf', [
      ['clip.vision.projector_type', 'qwen2.5vl_merger'],
      ['clip.projector_type', 'qwen2.5o'],
    ]);
    expect(readGgufSummary(visionLast).projectorType).toBe('qwen2.5vl_merger');
    expect(readGgufSummary(visionFirst).projectorType).toBe('qwen2.5vl_merger');
  });

  it("gets the projector's own image limit back from llama.cpp v1.2.0's default cap", async () => {
    const qwen = writeMmproj('qwen-vl.gguf', [['clip.projector_type', 'qwen3vl_merger']]);
    const gemma = writeMmproj('gemma.gguf', [['clip.projector_type', 'gemma4v']]);
    expect(await imageMaxTokensArgs(qwen)).toEqual(['--image-max-tokens', '4096']);
    expect(await imageMaxTokensArgs(gemma)).toEqual(['--image-max-tokens', '1120']);
  });

  it('leaves the engine default for a projector whose limit is not a known constant', async () => {
    const other = writeMmproj('lfm3.gguf', [['clip.projector_type', 'lfm3vl']]);
    expect(await imageMaxTokensArgs(other)).toEqual([]);
    expect(imageMaxTokensForProjector('toString')).toBeUndefined();
    expect(imageMaxTokensForProjector(undefined)).toBeUndefined();
  });

  it('defers to a value the launch already sets, and to an unreadable file', async () => {
    const qwen = writeMmproj('qwen-vl-2.gguf', [['clip.projector_type', 'qwen3vl_merger']]);
    expect(await imageMaxTokensArgs(qwen, ['--image-max-tokens', '1024'])).toEqual([]);
    expect(await imageMaxTokensArgs(join(dir, 'missing.gguf'))).toEqual([]);
  });

  it('never names a limit below the 46x46 default it restores, except where the default is lower still', () => {
    for (const [projector, limit] of Object.entries(PROJECTOR_IMAGE_MAX_TOKENS)) {
      const engineDefault = projector.startsWith('gemma4')
        ? 280
        : projector === 'muse-glimmer' || projector === 'inkling2v'
          ? 32 * 32
          : 46 * 46;
      expect(limit, projector).toBeGreaterThan(engineDefault);
    }
  });
});

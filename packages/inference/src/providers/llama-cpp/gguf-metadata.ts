// Minimal GGUF header metadata reader.
//
// Reads only the metadata block at the start of the file, not the
// tensor data — enough to answer the Phase 0 questions:
//
//   1. Does this model have a `tokenizer.chat_template`? (If missing,
//      llama-server falls back silently to a Llama-2 template, which
//      is one of the footguns the research flagged.)
//   2. What's the context length?
//   3. What's the quantization (via `general.file_type`)?
//   4. What architecture string does the model declare?
//
// Spec: https://github.com/ggml-org/ggml/blob/master/docs/gguf.md
//
// Endianness: GGUF is little-endian by spec. We don't handle the
// obscure big-endian variant; upstream llama.cpp flags it separately
// and we'd punt too.

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

// Matches `enum gguf_metadata_value_type` in ggml's gguf.h.
const GgufValueType = {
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
type GgufValueType = (typeof GgufValueType)[keyof typeof GgufValueType];

// `general.file_type` enum (`llama_ftype`) from llama.cpp's include/llama.h.
// Copy new values from upstream rather than guessing: this table once mapped
// 30 to BF16 (upstream 30 is IQ4_XS, BF16 is 32) and had no NVFP4 at all.
// Anything unrecognised is reported by number.
const FILE_TYPE_NAMES: Record<number, string> = {
  0: 'ALL_F32',
  1: 'MOSTLY_F16',
  2: 'MOSTLY_Q4_0',
  3: 'MOSTLY_Q4_1',
  7: 'MOSTLY_Q8_0',
  8: 'MOSTLY_Q5_0',
  9: 'MOSTLY_Q5_1',
  10: 'MOSTLY_Q2_K',
  11: 'MOSTLY_Q3_K_S',
  12: 'MOSTLY_Q3_K_M',
  13: 'MOSTLY_Q3_K_L',
  14: 'MOSTLY_Q4_K_S',
  15: 'MOSTLY_Q4_K_M',
  16: 'MOSTLY_Q5_K_S',
  17: 'MOSTLY_Q5_K_M',
  18: 'MOSTLY_Q6_K',
  19: 'MOSTLY_IQ2_XXS',
  20: 'MOSTLY_IQ2_XS',
  21: 'MOSTLY_Q2_K_S',
  22: 'MOSTLY_IQ3_XS',
  23: 'MOSTLY_IQ3_XXS',
  24: 'MOSTLY_IQ1_S',
  25: 'MOSTLY_IQ4_NL',
  26: 'MOSTLY_IQ3_S',
  27: 'MOSTLY_IQ3_M',
  28: 'MOSTLY_IQ2_S',
  29: 'MOSTLY_IQ2_M',
  30: 'MOSTLY_IQ4_XS',
  31: 'MOSTLY_IQ1_M',
  32: 'MOSTLY_BF16',
  36: 'MOSTLY_TQ1_0',
  37: 'MOSTLY_TQ2_0',
  38: 'MOSTLY_MXFP4_MOE',
  39: 'MOSTLY_NVFP4',
  40: 'MOSTLY_Q1_0',
  41: 'MOSTLY_Q2_0',
};

/**
 * The quantization tag a GGUF declares about itself, in the shape the model
 * table already understands (`Q4_K_M`, `BF16`, `F32`). Derived from
 * `general.file_type`, so unlike a catalog-authored `quantization` string it
 * cannot drift into prose — `muse-glimmer-30b-q4` shipped `K-Quant-17GB`,
 * copied from the upstream filename, and rendered verbatim in a column of
 * bit depths.
 *
 * Undefined for a file_type this build has no name for: `UNKNOWN_29` is a
 * worse thing to show a user than whatever the catalog wrote.
 */
export function ggufQuantizationTag(summary: {
  fileTypeName?: string;
}): string | undefined {
  const name = summary.fileTypeName;
  if (!name || name.startsWith('UNKNOWN_')) return undefined;
  return name.replace(/^(?:MOSTLY|ALL)_/, '');
}

/** A looped core span: blocks `[start, end)` run `count` times. See {@link GgufSummary.loopSpan}. */
export interface KvLoopSpan {
  start: number;
  end: number;
  count: number;
}

export interface GgufSummary {
  magic: string;
  version: number;
  tensorCount: bigint;
  metadataCount: bigint;
  architecture?: string;
  name?: string;
  contextLength?: bigint;
  fileType?: number;
  fileTypeName?: string;
  chatTemplate?: string;
  chatTemplateMissing: boolean;
  /**
   * `<arch>.expert_count` — number of MoE experts. `> 1` marks a
   * Mixture-of-Experts model (drives the hardware-aware offload
   * planner: big MoE on a small GPU → keep experts in system RAM).
   * Absent / `0` on dense models.
   */
  expertCount?: number;
  /** `<arch>.expert_used_count` — experts routed per token (the "active" count). */
  expertUsedCount?: number;
  /** `<arch>.block_count` — transformer layer count (bounds `--n-cpu-moe N`). */
  blockCount?: number;
  /** `<arch>.embedding_length` — hidden size (KV-cache estimate input). */
  embeddingLength?: number;
  /** `<arch>.attention.head_count` — query heads. */
  headCount?: number;
  /**
   * `<arch>.attention.head_count_kv` — KV heads (GQA). Archs that store a
   * per-layer array here (Gemma 4) yield the array MEAN, possibly
   * fractional — the KV estimate multiplies by `block_count`, so the mean
   * keeps the aggregate exact. See readUintScalarOrArrayDetail for why
   * "degrade to unavailable" was the wrong policy.
   */
  headCountKv?: number;
  /**
   * The raw per-layer `head_count_kv` array when the arch stores one
   * (Gemma 4) — index-aligned with `slidingWindowPattern`, which is what
   * makes the windowed-KV estimate exact: Gemma 4's global layers carry
   * DIFFERENT head counts than its SWA layers (31b: 4 vs 16), so a mean
   * cannot price the two cache shapes. Absent for scalar-headed archs.
   */
  headCountKvPerLayer?: number[];
  /** `<arch>.attention.key_length` — per-head K dim when it differs from embd/heads. */
  keyLength?: number;
  /** `<arch>.attention.value_length` — per-head V dim when it differs from embd/heads. */
  valueLength?: number;
  /**
   * `<arch>.attention.sliding_window` — SWA window size in tokens.
   * `> 0` marks the model as sliding-window-attention; layers listed
   * `true` in `slidingWindowPattern` cache only ~this many tokens under
   * the default (windowed) KV cache.
   */
  slidingWindow?: number;
  /**
   * `<arch>.attention.sliding_window_pattern` — one flag per layer,
   * `true` = SWA (window-capped cache), `false` = global attention
   * (full-context cache). Gemma 4 ships 5:1. Input to
   * `estimateWindowedKvLinearization`; absent on non-SWA archs and on
   * GGUFs that predate the key.
   */
  slidingWindowPattern?: boolean[];
  /**
   * `<arch>.attention.shared_kv_layers` — trailing layers that reuse K/V
   * from the last cache-owning layer of the same attention type. llama.cpp
   * allocates cache tensors only for the leading `blockCount - N` layers.
   * Gemma 4 E4B declares 18, which reduces its 42 logical layers to 24
   * cache-owning layers; ignoring this field overprices its full KV cache.
   */
  sharedKvLayers?: number;
  /**
   * `<arch>.num_loops` — a LOOPED transformer runs its whole block stack
   * this many times over the same shared weights, and **each pass keeps its
   * own KV cache**. llama.cpp unrolls the loops into `n_layer`, so a model
   * declaring `block_count: 22, num_loops: 2` reports `n_layer = 44` and
   * allocates 44 layers' worth of cache.
   *
   * The mirror image of {@link sharedKvLayers}: that one SUBTRACTS layers
   * that own no cache, this one MULTIPLIES layers that own one each. Without
   * it every KV estimate is short by exactly this factor — Nanbeige4.2-3B
   * (`num_loops: 2`) was priced at 90112 B/token against a measured 180224
   * (`llama_kv_cache: size = 1408.00 MiB (8192 cells, 44 layers)`), so a 256K
   * window was admitted as 23.6 GB and then claimed 47.2 GB.
   *
   * Absent / `1` on ordinary models.
   */
  loopCount?: number;
  /**
   * `<arch>.loop.{start,end,count}` — a transformer that loops only a CORE
   * span of its blocks. Blocks in `[start, end)` run `count` times over shared
   * weights, each pass with its own KV and conv state; the blocks outside the
   * span run once. llama.cpp expands the cache to
   * `blockCount + (count - 1) * (end - start)` slots, each replaying the
   * SWA/global type of its block. Inkling 2 Mini declares 24 blocks with core
   * `[6, 18)` x 3, so 48 slots: reading `blockCount` alone priced its global
   * KV at half of what the engine allocates.
   *
   * Set only when all three keys are present. Absent on ordinary models.
   */
  loopSpan?: KvLoopSpan;
  /** `<arch>.attention.key_length_swa` — per-head K dim on SWA layers when it differs (Gemma 4: 256 vs 512). */
  keyLengthSwa?: number;
  /** `<arch>.attention.value_length_swa` — per-head V dim on SWA layers when it differs. */
  valueLengthSwa?: number;
  /**
   * `<arch>.full_attention_interval` — on linear-attention hybrids
   * (`qwen35moe`: Qwen 3.5 MoE, Ornith, BTL-4), every Nth layer is full
   * attention and the rest are SSM/linear layers whose state is
   * context-INDEPENDENT. Only the full-attention layers grow their KV with
   * the context window.
   *
   * Load-bearing for memory pricing: a 40-layer model at interval 4 has 10
   * KV-scaling layers, not 40. Reading this key is what stops the estimate
   * being 4x high — the same class of error as skipping Gemma's per-layer
   * `head_count_kv` array (which overstated a 31b by ~6x and OOM'd Metal).
   */
  fullAttentionInterval?: number;
  /**
   * `<arch>.ssm.*` — recurrent-state geometry on those linear layers.
   * Present alongside {@link fullAttentionInterval}; recorded so the fixed
   * per-slot state can be priced instead of guessed.
   */
  ssmInnerSize?: number;
  ssmStateSize?: number;
  ssmConvKernel?: number;
  /**
   * `<arch>.nextn_predict_layers` — number of multi-token-prediction
   * (MTP / "nextn") layers. `> 0` means the GGUF carries an MTP head,
   * i.e. `--spec-type draft-mtp` is applicable. Absent on models whose
   * conversion stripped (or never had) MTP.
   */
  nextnPredictLayers?: number;
  /**
   * Tensor names — populated only when `readGgufSummary` is called with
   * `{ includeTensors: true }`. Lets callers detect MoE (`*_exps`) and
   * MTP (`nextn` / `eh_proj` / `shared_head`) tensors directly from the
   * weights, the ground truth when metadata is ambiguous.
   */
  tensorNames?: string[];
  /**
   * On-disk bytes of the routed-expert weights — exactly the tensors
   * llama.cpp's `--cpu-moe` override matches (`ffn_{up,down,gate}_exps`).
   * Populated with `{ includeTensorSizes: true }`. Shared experts
   * (`*_shexp`) stay GPU-resident under `--cpu-moe`, so they count as
   * non-expert here.
   */
  expertBytesTotal?: number;
  /**
   * On-disk bytes of everything `--cpu-moe` leaves on the GPU: attention,
   * dense/shared FFN, norms, embeddings, output head. The VRAM floor a
   * full-offload MoE launch cannot go below.
   */
  nonExpertBytes?: number;
  /**
   * Routed-expert bytes per transformer block, indexed by `blk.N` — the
   * exact input `--n-cpu-moe N` planning needs (N puts blocks `0..N-1`'s
   * experts on the CPU). Blocks without expert tensors (dense-start
   * hybrids) hold 0.
   */
  expertBytesByLayer?: number[];
  /**
   * On-disk bytes of dense FFN tensors matched by llama.cpp v0.4.0's
   * `--n-cpu-ffn` override (`ffn_{up,down,gate}`). Expert and shared-expert
   * tensors are deliberately excluded.
   */
  denseFfnBytesTotal?: number;
  /** Everything `--n-cpu-ffn` leaves on the GPU. */
  nonDenseFfnBytes?: number;
  /** Dense FFN bytes per transformer block, indexed by `blk.N`. */
  denseFfnBytesByLayer?: number[];
  /**
   * On-disk bytes of architecture-marked row-addressable tensors that
   * llama.cpp v0.4 can mmap and read on demand. Today this is
   * `per_layer_token_embd.weight` for Qwen 3.8 Flash Next (`qwen4exp`) and
   * Gemma 4. Populated with `{ includeTensorSizes: true }`.
   */
  lazyTensorBytesTotal?: number;
  /** Number of GGUF split files represented by this summary. */
  shardCount?: number;
  /** `general.type` — `model`, or `adapter` for a LoRA, when the converter wrote it. */
  generalType?: string;
  /** `adapter.type` — `lora` on adapter files. */
  adapterType?: string;
  /**
   * The vision projector of a multimodal projector (mmproj) file, as
   * llama.cpp's mtmd names it (`qwen3vl_merger`, `gemma4v`, ...):
   * `clip.vision.projector_type` when the file also carries audio,
   * otherwise `clip.projector_type`.
   */
  projectorType?: string;
  /** `general.basename`. */
  basename?: string;
  /** `general.size_label` (`8B`, `30B-A3B`). */
  sizeLabel?: string;
  /** `general.license`. */
  license?: string;
  /** `general.organization`. */
  organization?: string;
  /** `general.base_model.N.repo_url` — what this file was converted or tuned from. */
  baseModelUrls?: string[];
  /** `tokenizer.ggml.model`; absent means the file carries no tokenizer. */
  tokenizerModel?: string;
  /** `tokenizer.ggml.pre`, the pre-tokenizer llama.cpp refuses at load when it doesn't know it. */
  tokenizerPre?: string;
  /** `<arch>.pooling_type`, set by embedding and reranker heads. */
  poolingType?: number;
  /** `split.count` — files a split model spans. */
  splitCount?: number;
  /**
   * ggml tensor type id → tensors stored in it. Populated with
   * `{ includeTensorTypes: true }`; describes this file only.
   */
  tensorTypeCounts?: Record<number, number>;
  /** Parameters in this file's tensor table, with `{ includeTensorTypes: true }`. */
  parameterCount?: number;
  /**
   * Every metadata key in the header, in file order (capped at
   * {@link MAX_METADATA_KEYS}). Populated with `{ includeMetadataKeys: true }`.
   */
  metadataKeys?: string[];
  /** `<arch>.attention.indexer.top_k` — keys a sparse-attention query attends to. */
  indexerTopK?: number;
  /** Total on-disk size of the GGUF (a resident-footprint proxy for the planner). */
  fileSizeBytes: number;
  // Read stats — for confirming we really don't have to slurp the file.
  bytesRead: number;
  /** Physical read(2) calls made by the buffered reader. A large tokenizer
   *  vocabulary should cost tens of reads, not one syscall per token. */
  readOperations: number;
}

// Small buffered reader over a file descriptor. Tokenizer vocabularies can
// contain hundreds of thousands of strings. Reading each 8-byte length with a
// separate readSync pinned Electron's main thread for minutes when Settings
// previewed context sizing. One bounded read-ahead window turns that syscall
// storm into sequential I/O, while skip() avoids reading ignored payloads.
const READ_AHEAD_BYTES = 256 * 1024;

/**
 * Where the header bytes come from: a file descriptor, or the prefix of a
 * remote file fetched with a ranged request. `read` follows readSync's
 * contract: copy up to `length` bytes from `position`, return the count.
 */
interface GgufByteSource {
  size: number;
  read(buffer: Buffer, offset: number, length: number, position: number): number;
}

class Reader {
  private pos = 0;
  private bytesRead = 0;
  private readOperations = 0;
  private readonly readAhead = Buffer.allocUnsafe(READ_AHEAD_BYTES);
  private readAheadStart = -1;
  private readAheadEnd = -1;
  private source: GgufByteSource;
  private fileSize: number;

  constructor(source: GgufByteSource) {
    this.source = source;
    this.fileSize = source.size;
  }

  bytes(n: number): Buffer {
    this.assertRange(n);
    if (n === 0) return Buffer.alloc(0);

    if (
      n <= this.readAhead.length &&
      this.pos >= this.readAheadStart &&
      this.pos + n <= this.readAheadEnd
    ) {
      const offset = this.pos - this.readAheadStart;
      this.pos += n;
      return this.readAhead.subarray(offset, offset + n);
    }

    if (n <= this.readAhead.length) {
      const available = Math.min(this.readAhead.length, this.fileSize - this.pos);
      const got = this.source.read(this.readAhead, 0, available, this.pos);
      this.readOperations++;
      this.bytesRead += got;
      if (got < n) throw new Error(`unexpected EOF at offset ${this.pos + got}`);
      this.readAheadStart = this.pos;
      this.readAheadEnd = this.pos + got;
      this.pos += n;
      return this.readAhead.subarray(0, n);
    }

    // Large values we intentionally retain (notably chat templates) bypass
    // the read-ahead window so they don't require an equally large permanent
    // buffer. Ignored strings take skipString() and never land here.
    const buf = Buffer.allocUnsafe(n);
    let total = 0;
    while (total < n) {
      const got = this.source.read(buf, total, n - total, this.pos + total);
      this.readOperations++;
      if (got === 0) {
        throw new Error(`unexpected EOF at offset ${this.pos + total}`);
      }
      total += got;
    }
    this.pos += n;
    this.bytesRead += total;
    this.readAheadStart = -1;
    this.readAheadEnd = -1;
    return buf;
  }

  skip(n: number): void {
    this.assertRange(n);
    this.pos += n;
  }

  private assertRange(n: number): void {
    if (!Number.isSafeInteger(n) || n < 0 || this.pos + n > this.fileSize) {
      throw new Error(`invalid GGUF read length ${n} at offset ${this.pos}`);
    }
  }

  u8(): number {
    return this.bytes(1).readUInt8(0);
  }
  i8(): number {
    return this.bytes(1).readInt8(0);
  }
  u16(): number {
    return this.bytes(2).readUInt16LE(0);
  }
  i16(): number {
    return this.bytes(2).readInt16LE(0);
  }
  u32(): number {
    return this.bytes(4).readUInt32LE(0);
  }
  i32(): number {
    return this.bytes(4).readInt32LE(0);
  }
  f32(): number {
    return this.bytes(4).readFloatLE(0);
  }
  u64(): bigint {
    return this.bytes(8).readBigUInt64LE(0);
  }
  i64(): bigint {
    return this.bytes(8).readBigInt64LE(0);
  }
  f64(): number {
    return this.bytes(8).readDoubleLE(0);
  }
  bool(): boolean {
    return this.u8() !== 0;
  }

  string(): string {
    const len = Number(this.u64());
    if (len > 16 * 1024 * 1024) {
      // GGUF strings in metadata are names, templates, tokenizer
      // vocab entries — none legitimately huge. If we see 16MB we've
      // likely lost sync with the file.
      throw new Error(`absurdly large string length ${len} at offset ${this.pos - 8}`);
    }
    return this.bytes(len).toString('utf8');
  }

  skipString(): void {
    const len = Number(this.u64());
    if (len > 16 * 1024 * 1024) {
      throw new Error(`absurdly large string length ${len} at offset ${this.pos - 8}`);
    }
    this.skip(len);
  }

  // Read a value of the given type. For ARRAY, recurse one level —
  // most of the arrays in GGUF metadata are token vocabularies which
  // we don't care about, so we skip them without materialising.
  skipValue(type: GgufValueType): void {
    switch (type) {
      case GgufValueType.UINT8:
      case GgufValueType.INT8:
      case GgufValueType.BOOL:
        this.skip(1);
        return;
      case GgufValueType.UINT16:
      case GgufValueType.INT16:
        this.skip(2);
        return;
      case GgufValueType.UINT32:
      case GgufValueType.INT32:
      case GgufValueType.FLOAT32:
        this.skip(4);
        return;
      case GgufValueType.UINT64:
      case GgufValueType.INT64:
      case GgufValueType.FLOAT64:
        this.skip(8);
        return;
      case GgufValueType.STRING:
        this.skipString();
        return;
      case GgufValueType.ARRAY: {
        const elemType = this.u32() as GgufValueType;
        const count = Number(this.u64());
        if (!Number.isSafeInteger(count) || count < 0) {
          throw new Error(`invalid GGUF array length ${count} at offset ${this.pos - 8}`);
        }
        const width = fixedWidth(elemType);
        if (width !== null) {
          this.skip(count * width);
          return;
        }
        for (let i = 0; i < count; i++) this.skipValue(elemType);
        return;
      }
      default:
        throw new Error(`unknown GGUF value type ${type} at offset ${this.pos - 4}`);
    }
  }

  totalBytesRead(): number {
    return this.bytesRead;
  }

  totalReadOperations(): number {
    return this.readOperations;
  }

  currentPos(): number {
    return this.pos;
  }

  size(): number {
    return this.fileSize;
  }
}

function fixedWidth(type: GgufValueType): number | null {
  switch (type) {
    case GgufValueType.UINT8:
    case GgufValueType.INT8:
    case GgufValueType.BOOL:
      return 1;
    case GgufValueType.UINT16:
    case GgufValueType.INT16:
      return 2;
    case GgufValueType.UINT32:
    case GgufValueType.INT32:
    case GgufValueType.FLOAT32:
      return 4;
    case GgufValueType.UINT64:
    case GgufValueType.INT64:
    case GgufValueType.FLOAT64:
      return 8;
    default:
      return null;
  }
}

/**
 * Read a small unsigned-integer metadata scalar (expert / block counts).
 * Handles the int types GGUF uses for these keys; for anything else it
 * consumes the value (to stay in sync with the stream) and returns
 * undefined.
 */
function readUintScalar(r: Reader, type: GgufValueType): number | undefined {
  switch (type) {
    case GgufValueType.UINT32:
      return r.u32();
    case GgufValueType.INT32:
      return r.i32();
    case GgufValueType.UINT16:
      return r.u16();
    case GgufValueType.UINT64:
      return Number(r.u64());
    case GgufValueType.INT64:
      return Number(r.i64());
    default:
      r.skipValue(type);
      return undefined;
  }
}

/**
 * Like {@link readUintScalar}, but also accepts a per-layer ARRAY,
 * returning both the MEAN (possibly fractional) and the raw values.
 * Gemma 4 stores `attention.head_count_kv` as one entry per layer; the
 * aggregate KV estimate multiplies the mean by `block_count` (keeping the
 * total exactly equal to the per-layer sum), while the windowed-KV
 * estimate needs the raw values because global and SWA layers carry
 * different head counts. Skipping arrays here is what left `headCountKv`
 * undefined and silently downgraded the RAM admission check to the
 * weights-scaled heuristic — which judged a ~33 GB full-attention KV
 * cache as fitting (2026-08-05 gemma4-31b Metal OOM under `--swa-full`).
 */
function readUintScalarOrArrayDetail(
  r: Reader,
  type: GgufValueType,
): { mean?: number; perLayer?: number[] } {
  if (type !== GgufValueType.ARRAY) {
    const v = readUintScalar(r, type);
    return v !== undefined ? { mean: v } : {};
  }
  const elemType = r.u32() as GgufValueType;
  const count = Number(r.u64());
  const values: number[] = [];
  let sum = 0;
  let readable = 0;
  for (let i = 0; i < count; i++) {
    const v = readUintScalar(r, elemType);
    if (v !== undefined) {
      values.push(v);
      sum += v;
      readable++;
    }
  }
  if (readable !== count || count === 0) return {};
  return { mean: sum / count, perLayer: values };
}

/**
 * Read a BOOL (or 0/1 integer) ARRAY — the shape of Gemma 4's
 * `attention.sliding_window_pattern`. Non-array values and arrays with
 * unreadable elements are consumed and reported as undefined, so the
 * windowed-KV estimate degrades to unavailable rather than guessing a
 * layer layout.
 */
function readBoolArray(r: Reader, type: GgufValueType): boolean[] | undefined {
  if (type !== GgufValueType.ARRAY) {
    r.skipValue(type);
    return undefined;
  }
  const elemType = r.u32() as GgufValueType;
  const count = Number(r.u64());
  const values: boolean[] = [];
  let readable = true;
  for (let i = 0; i < count; i++) {
    if (elemType === GgufValueType.BOOL || elemType === GgufValueType.UINT8) {
      values.push(r.u8() !== 0);
      continue;
    }
    // readUintScalar consumes the element either way, keeping the stream
    // in sync — never break out of this loop early.
    const v = readUintScalar(r, elemType);
    if (v === undefined) readable = false;
    else values.push(v !== 0);
  }
  return readable && values.length === count ? values : undefined;
}

/**
 * The tensors `--cpu-moe` / `--n-cpu-moe` keep in system RAM. Mirrors
 * llama.cpp's `LLM_FFN_EXPS_REGEX` (`common/common.h`) exactly, so the
 * planner's byte math matches what the engine will actually place. The
 * fused `ffn_gate_up_exps` form matters: Gemma 4 26B ships it, and an
 * earlier copy without it counted ~8 GiB of that model's experts as
 * GPU-resident residue, so every offload plan for it on a small card was
 * wrong. Upstream's own converters merge Qwen 3.5 experts the same way.
 */
const EXPERT_TENSOR_RE = /\.ffn_(?:up|down|gate|gate_up)_(?:ch)?exps/;
/** Mirrors llama.cpp's `LLM_FFN_DENSE_REGEX`. */
const DENSE_FFN_TENSOR_RE = /\.ffn_(?:up|down|gate)\./;
const BLOCK_INDEX_RE = /^blk\.(\d+)\./;

/** Exact tensor name architectures may mark TENSOR_READ_LAZY upstream. */
function isLazyTensorCandidate(tensorName: string): boolean {
  return tensorName === 'per_layer_token_embd.weight';
}

/** llama.cpp v0.4's LLAMA_LAZY_MODE_AUTO cutoff (strictly greater than 4 GiB). */
export const LLAMA_CPP_LAZY_AUTO_MIN_BYTES = 4 * 1024 ** 3;

/** What decides whether llama.cpp's `--lazy-mode auto` reads from disk on a host. */
export interface LlamaCppLazyHost {
  /** The llama-server build's backend (`cuda`, `rocm`, `vulkan`, `metal`, `cpu`). */
  backend?: string | null;
  /** `MemoryProfile.gpuMemoryKind`. */
  gpuMemoryKind?: string | null;
  platform?: string;
}

/**
 * Whether `--lazy-mode auto` leaves row-addressable tensors on disk here.
 * llama.cpp turns Auto off when any device reports no mmap support, which
 * ggml sets for an integrated GPU on CUDA, ROCm and Vulkan (GB10, Strix Halo,
 * Intel iGPUs): lazy reads halved an iGPU's prefill (upstream #28160), so
 * there the table loads into RAM in full. Qwen4 35B's 10.7 GiB table and
 * Flash Next's 26.8 GiB were budgeted as file-backed on a GB10 while
 * llama.cpp held them in memory. Metal and the CPU backend map files, and an
 * explicit `on` lazy-reads on every backend.
 */
export function llamaCppAutoLazyReads(host: LlamaCppLazyHost): boolean {
  const backend = host.backend?.toLowerCase();
  if (backend === 'metal' || backend === 'cpu' || host.platform === 'darwin') return true;
  return host.gpuMemoryKind !== 'integrated' && host.gpuMemoryKind !== 'unified';
}

/**
 * The lazy mode a launch uses: the person's setting, else the catalog's
 * (whose `auto` is the engine default, not an opinion), else ours. On a CUDA
 * integrated GPU ours is `on` for a table Auto would lazy-read elsewhere:
 * llama.cpp's Auto turns lazy reads off there for an AMD Vulkan iGPU's sake,
 * but on a GB10 they cost Flash Next nothing (12.5K-token prefill 760 vs 762
 * t/s, decode 26.1 vs 26.0) and Qwen4 2% of prefill, while keeping 26.8 and
 * 10.7 GiB out of memory. Small tables stay on Auto: llama.cpp skips them for
 * the per-read overhead.
 */
export function resolveLlamaCppLazyMode(
  configured: 'on' | 'auto' | 'off' | undefined,
  catalog: 'on' | 'auto' | 'off' | undefined,
  summary: Pick<GgufSummary, 'architecture' | 'lazyTensorBytesTotal'> | null | undefined,
  host: LlamaCppLazyHost,
): 'on' | 'auto' | 'off' {
  const chosen = configured ?? (catalog === 'auto' ? undefined : catalog);
  if (chosen) return chosen;
  const cudaIntegrated =
    host.backend?.toLowerCase() === 'cuda' &&
    host.platform !== 'darwin' &&
    (host.gpuMemoryKind === 'integrated' || host.gpuMemoryKind === 'unified');
  return cudaIntegrated && summary && effectiveLazyTensorBytes(summary, 'auto') > 0 ? 'on' : 'auto';
}

/**
 * Bytes the engine will leave file-backed instead of treating as resident.
 * Unset is Auto because that is llama.cpp's own default. Without a `host`,
 * Auto is taken to lazy-read, as on a discrete GPU.
 */
export function effectiveLazyTensorBytes(
  summary: Pick<GgufSummary, 'architecture' | 'lazyTensorBytesTotal'>,
  mode: 'on' | 'auto' | 'off' | undefined,
  host?: LlamaCppLazyHost,
): number {
  // Gemma 3n carries the same tensor name but does not mark it lazy. Split
  // GGUF data shards often omit architecture metadata, so the raw parser
  // records the candidate by name and this check runs on the aggregated
  // summary whose architecture comes from metadata-only shard 1.
  if (summary.architecture !== 'qwen4exp' && summary.architecture !== 'gemma4') return 0;
  const bytes = summary.lazyTensorBytesTotal ?? 0;
  if (mode === 'off') return 0;
  if (mode === 'on') return bytes;
  if (host && !llamaCppAutoLazyReads(host)) return 0;
  return bytes > LLAMA_CPP_LAZY_AUTO_MIN_BYTES ? bytes : 0;
}

/** GGUF default tensor-data alignment when `general.alignment` is absent. */
const DEFAULT_ALIGNMENT = 32;

/** Real headers carry tens of keys; the cap bounds what a hostile file can make us hold. */
const MAX_METADATA_KEYS = 1024;
const MAX_METADATA_KEY_LENGTH = 256;

export interface ReadGgufSummaryOptions {
  includeTensors?: boolean;
  includeTensorSizes?: boolean;
  /** Count tensors per ggml type and parameters per the dims (model-import checks). */
  includeTensorTypes?: boolean;
  /** List the header's metadata keys (model-import checks for design revisions). */
  includeMetadataKeys?: boolean;
}

/**
 * Whether llama-server must hold every slot in one unified KV cache for this
 * model. Kolibri 1.1's sparse attention (`kolibri1` with an indexer) builds
 * its selection inputs from the cells of a single stream, so its loader
 * refuses several partitioned sequences: the same condition llama.cpp checks
 * (ggml-org/llama.cpp#32891). llama.cpp v1.2.0 renamed the design
 * `bienenelfe1` and still loads files under the old name.
 */
export function ggufRequiresUnifiedKv(
  summary: Pick<GgufSummary, 'architecture' | 'indexerTopK'>,
): boolean {
  return (
    (summary.architecture === 'kolibri1' || summary.architecture === 'bienenelfe1') &&
    (summary.indexerTopK ?? 0) > 0
  );
}

export function readGgufSummary(path: string, opts?: ReadGgufSummaryOptions): GgufSummary {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    return parseGgufSummary(
      {
        size,
        read: (buffer, offset, length, position) => readSync(fd, buffer, offset, length, position),
      },
      opts,
    );
  } finally {
    closeSync(fd);
  }
}

/**
 * The header did not fit in the bytes fetched so far. Fetch a longer prefix
 * (up to the cap the caller accepts) and parse again.
 */
export class GgufPrefixTooShortError extends Error {
  readonly prefixBytes: number;
  constructor(prefixBytes: number) {
    super(`the first ${prefixBytes} bytes do not hold the whole GGUF header`);
    this.name = 'GgufPrefixTooShortError';
    this.prefixBytes = prefixBytes;
  }
}

/**
 * Parse a GGUF header from the leading bytes of a file that is `totalSize`
 * long, without the rest of it — a ranged read of a model on Hugging Face.
 * Throws {@link GgufPrefixTooShortError} when the header runs past the prefix.
 */
export function readGgufSummaryFromPrefix(
  prefix: Buffer,
  totalSize: number,
  opts?: ReadGgufSummaryOptions,
): GgufSummary {
  const source: GgufByteSource = {
    size: Math.max(totalSize, prefix.length),
    read: (buffer, offset, length, position) => {
      if (position >= prefix.length) return 0;
      const end = Math.min(prefix.length, position + length);
      prefix.copy(buffer, offset, position, end);
      return end - position;
    },
  };
  try {
    return parseGgufSummary(source, opts);
  } catch (err) {
    if (prefix.length < totalSize && err instanceof Error && /unexpected EOF/.test(err.message)) {
      throw new GgufPrefixTooShortError(prefix.length);
    }
    throw err;
  }
}

function parseGgufSummary(source: GgufByteSource, opts?: ReadGgufSummaryOptions): GgufSummary {
  const r = new Reader(source);

  const magic = r.bytes(4).toString('ascii');
  if (magic !== 'GGUF') {
    throw new Error(`not a GGUF file: magic=${JSON.stringify(magic)}`);
  }
  const version = r.u32();
  if (version < 2 || version > 3) {
    // v1 had a different header shape (no 64-bit counts). v3 is
    // current. Fail loud on anything outside this range.
    throw new Error(`unsupported GGUF version ${version}`);
  }
  const tensorCount = r.u64();
  const metadataCount = r.u64();

  const summary: GgufSummary = {
    magic,
    version,
    tensorCount,
    metadataCount,
    chatTemplateMissing: true,
    fileSizeBytes: source.size,
    bytesRead: 0,
    readOperations: 0,
  };

  let alignment = DEFAULT_ALIGNMENT;
  const metadataKeys: string[] | undefined = opts?.includeMetadataKeys ? [] : undefined;
  let loopStart: number | undefined;
  let loopEnd: number | undefined;
  let loopPasses: number | undefined;

  for (let i = 0n; i < metadataCount; i++) {
    const key = r.string();
    const type = r.u32() as GgufValueType;
    if (
      metadataKeys &&
      metadataKeys.length < MAX_METADATA_KEYS &&
      key.length <= MAX_METADATA_KEY_LENGTH
    ) {
      metadataKeys.push(key);
    }

    // Read the scalar-valued keys we care about; skip everything
    // else. For arch-qualified keys like `llama.context_length` we
    // match on the suffix since the arch prefix varies (llama,
    // gemma, qwen2, ...).
    if (key === 'general.alignment') {
      const v = readUintScalar(r, type);
      if (v !== undefined && v > 0) alignment = v;
    } else if (key === 'general.architecture' && type === GgufValueType.STRING) {
      summary.architecture = r.string();
    } else if (key === 'general.name' && type === GgufValueType.STRING) {
      summary.name = r.string();
    } else if (key === 'general.type' && type === GgufValueType.STRING) {
      summary.generalType = r.string();
    } else if (key === 'adapter.type' && type === GgufValueType.STRING) {
      summary.adapterType = r.string();
    } else if (key === 'clip.vision.projector_type' && type === GgufValueType.STRING) {
      summary.projectorType = r.string();
    } else if (key === 'clip.projector_type' && type === GgufValueType.STRING) {
      const legacy = r.string();
      summary.projectorType ??= legacy;
    } else if (key === 'general.basename' && type === GgufValueType.STRING) {
      summary.basename = r.string();
    } else if (key === 'general.size_label' && type === GgufValueType.STRING) {
      summary.sizeLabel = r.string();
    } else if (key === 'general.license' && type === GgufValueType.STRING) {
      summary.license = r.string();
    } else if (key === 'general.organization' && type === GgufValueType.STRING) {
      summary.organization = r.string();
    } else if (/^general\.base_model\.\d+\.repo_url$/.test(key) && type === GgufValueType.STRING) {
      const url = r.string();
      const urls = summary.baseModelUrls ?? [];
      if (urls.length < 8) urls.push(url);
      summary.baseModelUrls = urls;
    } else if (key === 'tokenizer.ggml.model' && type === GgufValueType.STRING) {
      summary.tokenizerModel = r.string();
    } else if (key === 'tokenizer.ggml.pre' && type === GgufValueType.STRING) {
      summary.tokenizerPre = r.string();
    } else if (key === 'split.count') {
      summary.splitCount = readUintScalar(r, type);
    } else if (key.endsWith('.pooling_type')) {
      summary.poolingType = readUintScalar(r, type);
    } else if (key === 'general.file_type' && type === GgufValueType.UINT32) {
      const ft = r.u32();
      summary.fileType = ft;
      summary.fileTypeName = FILE_TYPE_NAMES[ft] ?? `UNKNOWN_${ft}`;
    } else if (key === 'tokenizer.chat_template' && type === GgufValueType.STRING) {
      summary.chatTemplate = r.string();
      summary.chatTemplateMissing = false;
    } else if (key.endsWith('.context_length')) {
      if (type === GgufValueType.UINT32) {
        summary.contextLength = BigInt(r.u32());
      } else if (type === GgufValueType.UINT64) {
        summary.contextLength = r.u64();
      } else {
        r.skipValue(type);
      }
    } else if (key.endsWith('.nextn_predict_layers')) {
      summary.nextnPredictLayers = readUintScalar(r, type);
    } else if (key.endsWith('.expert_count')) {
      summary.expertCount = readUintScalar(r, type);
    } else if (key.endsWith('.expert_used_count')) {
      summary.expertUsedCount = readUintScalar(r, type);
    } else if (key.endsWith('.block_count')) {
      summary.blockCount = readUintScalar(r, type);
    } else if (key.endsWith('.embedding_length')) {
      summary.embeddingLength = readUintScalar(r, type);
    } else if (key.endsWith('.attention.head_count')) {
      summary.headCount = readUintScalar(r, type);
    } else if (key.endsWith('.attention.head_count_kv')) {
      const detail = readUintScalarOrArrayDetail(r, type);
      if (detail.mean !== undefined) summary.headCountKv = detail.mean;
      if (detail.perLayer) summary.headCountKvPerLayer = detail.perLayer;
    } else if (key.endsWith('.attention.key_length')) {
      summary.keyLength = readUintScalar(r, type);
    } else if (key.endsWith('.attention.value_length')) {
      summary.valueLength = readUintScalar(r, type);
    } else if (key.endsWith('.attention.sliding_window')) {
      summary.slidingWindow = readUintScalar(r, type);
    } else if (key.endsWith('.attention.sliding_window_pattern')) {
      const pattern = readBoolArray(r, type);
      if (pattern) summary.slidingWindowPattern = pattern;
    } else if (key.endsWith('.attention.shared_kv_layers')) {
      summary.sharedKvLayers = readUintScalar(r, type);
    } else if (key.endsWith('.num_loops')) {
      summary.loopCount = readUintScalar(r, type);
    } else if (key.endsWith('.loop.start')) {
      loopStart = readUintScalar(r, type);
    } else if (key.endsWith('.loop.end')) {
      loopEnd = readUintScalar(r, type);
    } else if (key.endsWith('.loop.count')) {
      loopPasses = readUintScalar(r, type);
    } else if (key.endsWith('.attention.key_length_swa')) {
      summary.keyLengthSwa = readUintScalar(r, type);
    } else if (key.endsWith('.attention.value_length_swa')) {
      summary.valueLengthSwa = readUintScalar(r, type);
    } else if (key.endsWith('.full_attention_interval')) {
      summary.fullAttentionInterval = readUintScalar(r, type);
    } else if (key.endsWith('.ssm.inner_size')) {
      summary.ssmInnerSize = readUintScalar(r, type);
    } else if (key.endsWith('.ssm.state_size')) {
      summary.ssmStateSize = readUintScalar(r, type);
    } else if (key.endsWith('.ssm.conv_kernel')) {
      summary.ssmConvKernel = readUintScalar(r, type);
    } else if (key.endsWith('.attention.indexer.top_k')) {
      summary.indexerTopK = readUintScalar(r, type);
    } else {
      r.skipValue(type);
    }
  }
  if (metadataKeys) summary.metadataKeys = metadataKeys;
  if (loopStart !== undefined && loopEnd !== undefined && loopPasses !== undefined) {
    summary.loopSpan = { start: loopStart, end: loopEnd, count: loopPasses };
  }

  // Tensor-info section follows the metadata. `includeTensors` reads
  // just the names — the ground-truth way to detect MoE (`*_exps`) and
  // MTP (`nextn`/`eh_proj`) tensors. `includeTensorSizes` additionally
  // sizes each tensor from the offset deltas: tensor data is packed in
  // offset order with only alignment padding between entries, so
  // `next.offset - this.offset` is exact to within one alignment unit
  // (≤32 B/tensor) — and needs no per-quant GGML type-size table that
  // would go stale as upstream adds formats.
  if (opts?.includeTensors || opts?.includeTensorSizes || opts?.includeTensorTypes) {
    const names: string[] = [];
    const infos: { name: string; offset: number }[] = [];
    const typeCounts: Record<number, number> = {};
    let parameters = 0;
    for (let i = 0n; i < tensorCount; i++) {
      const name = r.string();
      const nDims = r.u32();
      if (nDims > 8) throw new Error(`implausible tensor rank ${nDims} for ${name}`);
      let elements = 1;
      for (let d = 0; d < nDims; d++) elements *= Number(r.u64());
      const ggmlType = r.u32();
      const offset = r.u64(); // data offset, relative to the data section
      names.push(name);
      if (opts?.includeTensorSizes) infos.push({ name, offset: Number(offset) });
      if (opts?.includeTensorTypes) {
        typeCounts[ggmlType] = (typeCounts[ggmlType] ?? 0) + 1;
        parameters += elements;
      }
    }
    if (opts?.includeTensors) summary.tensorNames = names;
    if (opts?.includeTensorTypes) {
      summary.tensorTypeCounts = typeCounts;
      if (Number.isFinite(parameters)) summary.parameterCount = parameters;
    }

    if (opts?.includeTensorSizes && infos.length > 0) {
      const headerEnd = r.currentPos();
      const dataStart = Math.ceil(headerEnd / alignment) * alignment;
      const dataBytes = Math.max(0, source.size - dataStart);
      infos.sort((a, b) => a.offset - b.offset);
      let expertTotal = 0;
      let nonExpertTotal = 0;
      let denseFfnTotal = 0;
      let nonDenseFfnTotal = 0;
      let lazyTensorTotal = 0;
      const expertByLayer: number[] = [];
      const denseFfnByLayer: number[] = [];
      for (let i = 0; i < infos.length; i++) {
        const info = infos[i] as { name: string; offset: number };
        const end = i + 1 < infos.length ? (infos[i + 1] as { offset: number }).offset : dataBytes;
        const size = Math.max(0, end - info.offset);
        if (EXPERT_TENSOR_RE.test(info.name)) {
          expertTotal += size;
          const block = BLOCK_INDEX_RE.exec(info.name);
          if (block) {
            const idx = Number(block[1]);
            expertByLayer[idx] = (expertByLayer[idx] ?? 0) + size;
          }
        } else {
          nonExpertTotal += size;
        }
        if (DENSE_FFN_TENSOR_RE.test(info.name)) {
          denseFfnTotal += size;
          const block = BLOCK_INDEX_RE.exec(info.name);
          if (block) {
            const idx = Number(block[1]);
            denseFfnByLayer[idx] = (denseFfnByLayer[idx] ?? 0) + size;
          }
        } else {
          nonDenseFfnTotal += size;
        }
        if (isLazyTensorCandidate(info.name)) {
          lazyTensorTotal += size;
        }
      }
      summary.expertBytesTotal = expertTotal;
      summary.nonExpertBytes = nonExpertTotal;
      summary.expertBytesByLayer = Array.from(expertByLayer, (v) => v ?? 0);
      summary.denseFfnBytesTotal = denseFfnTotal;
      summary.nonDenseFfnBytes = nonDenseFfnTotal;
      summary.denseFfnBytesByLayer = Array.from(denseFfnByLayer, (v) => v ?? 0);
      summary.lazyTensorBytesTotal = lazyTensorTotal;
    }
  }

  summary.bytesRead = r.totalBytesRead();
  summary.readOperations = r.totalReadOperations();
  return summary;
}

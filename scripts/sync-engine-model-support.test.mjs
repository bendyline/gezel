import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unloadableRevisions } from './sync-engine-model-support.mjs';

const KOLIBRI = {
  architecture: 'kolibri1',
  key: 'attention.indexer.top_k',
  reads: 'LLM_KV_ATTENTION_INDEXER_TOP_K',
  source: 'src/models/kolibri1.cpp',
  model: 'Kolibri 1.1',
  upstream: 'https://github.com/ggml-org/llama.cpp/pull/32891',
};

test('keeps a revision while the pinned loader never reads its key', () => {
  const sources = {
    'src/models/kolibri1.cpp': 'ml.get_key(LLM_KV_ATTENTION_SLIDING_WINDOW, hparams.n_swa);',
  };
  assert.deepEqual(unloadableRevisions([KOLIBRI], sources), [
    {
      architecture: 'kolibri1',
      key: 'kolibri1.attention.indexer.top_k',
      model: 'Kolibri 1.1',
      upstream: 'https://github.com/ggml-org/llama.cpp/pull/32891',
    },
  ]);
});

test('drops a revision on the bump whose loader reads its key', () => {
  const sources = {
    'src/models/kolibri1.cpp':
      'ml.get_key(LLM_KV_ATTENTION_INDEXER_TOP_K, hparams.indexer_top_k, false);',
  };
  assert.deepEqual(unloadableRevisions([KOLIBRI], sources), []);
});

test('matches the whole constant, not a longer one that starts with it', () => {
  const sources = {
    'src/models/kolibri1.cpp': 'ml.get_key(LLM_KV_ATTENTION_INDEXER_TOP_K_BLOCKS, n);',
  };
  assert.equal(unloadableRevisions([KOLIBRI], sources).length, 1);
});

const QWEN4 = {
  architecture: 'qwen4exp',
  tokenizerPre: 'qwen4',
  reads: 'qwen4',
  source: 'src/llama-vocab.cpp',
  model: 'Qwen4',
  upstream: 'https://github.com/ggml-org/llama.cpp/pull/33626',
};

test('keeps a pre-tokenizer revision while the pinned vocab never names it', () => {
  // v1.1.0 knows Flash Next's `qwen35` and the `qwen4exp` design, not `qwen4`.
  const sources = {
    'src/llama-vocab.cpp':
      'tokenizer_pre == "qwen35") { pre_type = LLAMA_VOCAB_PRE_TYPE_QWEN35; } // qwen4exp uses qwen35',
  };
  assert.deepEqual(unloadableRevisions([QWEN4], sources), [
    {
      architecture: 'qwen4exp',
      tokenizerPre: 'qwen4',
      model: 'Qwen4',
      upstream: 'https://github.com/ggml-org/llama.cpp/pull/33626',
    },
  ]);
});

test('drops a pre-tokenizer revision on the bump whose vocab reads it', () => {
  const sources = {
    'src/llama-vocab.cpp': '} else if (\n    tokenizer_pre == "qwen4") {',
  };
  assert.deepEqual(unloadableRevisions([QWEN4], sources), []);
});

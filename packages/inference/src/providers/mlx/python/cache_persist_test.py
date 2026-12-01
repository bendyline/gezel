#!/usr/bin/env python3
"""Stdlib-only regression test for scalar leaves in MLX prompt caches."""

from __future__ import annotations

import pickle
import sys
import tempfile
import types
from collections import defaultdict
from pathlib import Path
from types import SimpleNamespace


class FakeArray:
    def __init__(self, value):
        self.value = value


def tree_flatten(tree, prefix="", is_leaf=None, destination=None):
    destination = [] if destination is None else destination
    if is_leaf is not None and is_leaf(tree):
        destination.append((prefix[1:], tree))
    elif isinstance(tree, (list, tuple)):
        for index, value in enumerate(tree):
            tree_flatten(value, f"{prefix}.{index}", is_leaf, destination)
    elif isinstance(tree, dict):
        for key, value in tree.items():
            tree_flatten(value, f"{prefix}.{key}", is_leaf, destination)
    else:
        destination.append((prefix[1:], tree))
    return destination


def tree_unflatten(tree):
    items = list(tree.items()) if isinstance(tree, dict) else list(tree)
    if len(items) == 1 and items[0][0] == "":
        return items[0][1]
    children = defaultdict(list)
    for key, value in items:
        current, *rest = key.split(".", maxsplit=1)
        children[current].append((rest[0] if rest else "", value))
    try:
        integer_keys = {int(key): key for key in children}
        is_list = len(integer_keys) == len(children)
    except ValueError:
        is_list = False
    if is_list:
        result = []
        for index, key in sorted(integer_keys.items()):
            result.extend({} for _ in range(index - len(result)))
            result.append(tree_unflatten(children[key]))
        return result
    return {key: tree_unflatten(value) for key, value in children.items()}


def save_safetensors(path, arrays, metadata):
    # Match the real API's array-only contract so an integer leaf reproduces
    # the 0.7.1 QSA failure this regression protects against.
    assert all(isinstance(value, FakeArray) for value in arrays.values())
    Path(path).write_bytes(pickle.dumps((arrays, metadata)))


def load_safetensors(path, return_metadata=False):
    payload = pickle.loads(Path(path).read_bytes())
    return payload if return_metadata else payload[0]


mlx = types.ModuleType("mlx")
mlx_core = types.ModuleType("mlx.core")
mlx_core.save_safetensors = save_safetensors
mlx_core.load = load_safetensors
mlx_utils = types.ModuleType("mlx.utils")
mlx_utils.tree_flatten = tree_flatten
mlx_utils.tree_unflatten = tree_unflatten
mlx.core = mlx_core
sys.modules["mlx"] = mlx
sys.modules["mlx.core"] = mlx_core
sys.modules["mlx.utils"] = mlx_utils


class QSAKVCache:
    def __init__(self, state=None, meta_state=None):
        self.state = state
        self.meta_state = meta_state or {}

    @classmethod
    def from_state(cls, state, meta_state):
        return cls(state, meta_state)


QSAKVCache.__module__ = "mlx_vlm.models.qwen4_exp.language"


mlx_lm = types.ModuleType("mlx_lm")
mlx_lm_models = types.ModuleType("mlx_lm.models")
mlx_lm_cache = types.ModuleType("mlx_lm.models.cache")
mlx_lm_cache.QSAKVCache = QSAKVCache
sys.modules["mlx_lm"] = mlx_lm
sys.modules["mlx_lm.models"] = mlx_lm_models
sys.modules["mlx_lm.models.cache"] = mlx_lm_cache

mlx_vlm = types.ModuleType("mlx_vlm")
mlx_vlm_generate = types.ModuleType("mlx_vlm.generate")
mlx_vlm_generate.PromptCacheState = lambda: SimpleNamespace(cache=[], token_ids=[])
mlx_vlm_models = types.ModuleType("mlx_vlm.models")
mlx_vlm_qwen4 = types.ModuleType("mlx_vlm.models.qwen4_exp")
mlx_vlm_qwen4_language = types.ModuleType("mlx_vlm.models.qwen4_exp.language")
mlx_vlm_qwen4_language.QSAKVCache = QSAKVCache
sys.modules["mlx_vlm"] = mlx_vlm
sys.modules["mlx_vlm.generate"] = mlx_vlm_generate
sys.modules["mlx_vlm.models"] = mlx_vlm_models
sys.modules["mlx_vlm.models.qwen4_exp"] = mlx_vlm_qwen4
sys.modules["mlx_vlm.models.qwen4_exp.language"] = mlx_vlm_qwen4_language

import cache_persist  # noqa: E402 - install the fake MLX modules first


def test_qsa_scalar_round_trip():
    qsa_state = (
        FakeArray("keys"),
        FakeArray("values"),
        FakeArray("index-keys"),
        None,
        FakeArray("block-keys"),
        4,
    )
    state = SimpleNamespace(
        cache=[QSAKVCache(qsa_state, {"offset": 12})],
        token_ids=[1, 2, 3],
    )
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        assert cache_persist.save_cache(root, "model", "session", state)
        restored = cache_persist.load_cache(root, "model", "session")
        assert restored is not None
        assert restored.token_ids == [1, 2, 3]
        layer_state = restored.cache[0].state
        assert layer_state[3] is None
        assert layer_state[5] == 4
        assert layer_state[4].value == "block-keys"
    print("PASS Qwen4 QSA scalar cache-state round trip")


class SplitArraysCache:
    """mlx-lm 0.31 shape: state is the bare list, metadata lives apart."""

    def __init__(self, state=None, meta_state=None):
        self.state = state
        self.meta_state = meta_state or ""

    @classmethod
    def from_state(cls, state, meta_state):
        return cls(state, meta_state)


class StateOnlyArraysCache:
    """mlx-lm 0.32 shape: state is (cache, left_padding, lengths), no meta_state."""

    def __init__(self, state=None):
        self.state = state

    @classmethod
    def from_state(cls, state):
        obj = cls.__new__(cls)
        obj.state = state
        return obj


def _arrays_cache(cls):
    cls.__name__ = "ArraysCache"
    cls.__module__ = "mlx_lm.models.cache"
    mlx_lm_cache.ArraysCache = cls
    return cls


def test_state_only_api_round_trip():
    cls = _arrays_cache(StateOnlyArraysCache)
    layer = cls(([FakeArray("conv"), FakeArray("ssm")], None, 7))
    state = SimpleNamespace(cache=[layer], token_ids=[4, 5])
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        assert cache_persist.save_cache(root, "model", "session", state)
        restored = cache_persist.load_cache(root, "model", "session")
        assert restored is not None
        cache, left_padding, lengths = restored.cache[0].state
        assert [a.value for a in cache] == ["conv", "ssm"]
        assert left_padding is None and lengths == 7
    print("PASS mlx-lm 0.32 state-only cache round trip")


def test_layer_whose_api_changed_is_a_miss():
    # Written under mlx-lm 0.31, read after the bump to 0.32: a bare
    # two-array list must not be served as (cache, left_padding, lengths).
    _arrays_cache(SplitArraysCache)
    state = SimpleNamespace(
        cache=[SplitArraysCache([FakeArray("conv"), FakeArray("ssm")])], token_ids=[4, 5]
    )
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        assert cache_persist.save_cache(root, "model", "session", state)
        _arrays_cache(StateOnlyArraysCache)
        assert cache_persist.load_cache(root, "model", "session") is None
    print("PASS a layer whose state API changed is a cache miss")


def test_schema_3_file_reads_as_split_api():
    _arrays_cache(SplitArraysCache)
    state = SimpleNamespace(
        cache=[SplitArraysCache([FakeArray("conv"), FakeArray("ssm")], "")], token_ids=[9]
    )
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        assert cache_persist.save_cache(root, "model", "session", state)
        target = cache_persist.cache_path(root, "model", "session")
        arrays, metadata = pickle.loads(target.read_bytes())
        metadata = {k: v for k, v in metadata.items() if k != "state_apis"}
        metadata["schema_version"] = "3"
        target.write_bytes(pickle.dumps((arrays, metadata)))
        restored = cache_persist.load_cache(root, "model", "session")
        assert restored is not None
        assert [a.value for a in restored.cache[0].state] == ["conv", "ssm"]
        _arrays_cache(StateOnlyArraysCache)
        assert cache_persist.load_cache(root, "model", "session") is None
    print("PASS schema 3 files read as the split API")


class BufferedRotatingKVCache:
    """mlx-vlm's Gemma 4 spec cache: the inherited from_state assigns state
    first, and this state setter reads `offset`, which only meta_state sets."""

    @classmethod
    def from_state(cls, state, meta_state):
        obj = cls.__new__(cls)
        obj.state = state
        obj.meta_state = meta_state
        return obj

    @property
    def state(self):
        return self.keys, self.values

    @state.setter
    def state(self, v):
        self.keys, self.values = v
        self._idx = 3
        self.start_position = max(0, int(self.offset) - self._idx)

    @property
    def meta_state(self):
        return tuple(map(str, (self.offset, self._idx, self.start_position)))

    @meta_state.setter
    def meta_state(self, v):
        self.offset, self._idx, self.start_position = map(int, v)


BufferedRotatingKVCache.__module__ = "mlx_vlm.models.cache"


def test_state_setter_that_reads_metadata_round_trips():
    mlx_vlm_cache = types.ModuleType("mlx_vlm.models.cache")
    mlx_vlm_cache.BufferedRotatingKVCache = BufferedRotatingKVCache
    sys.modules["mlx_vlm.models.cache"] = mlx_vlm_cache
    live = BufferedRotatingKVCache.__new__(BufferedRotatingKVCache)
    live.meta_state = ("40", "3", "37")
    live.state = (FakeArray("k"), FakeArray("v"))
    state = SimpleNamespace(cache=[live], token_ids=list(range(40)))
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        assert cache_persist.save_cache(root, "model", "session", state)
        restored = cache_persist.load_cache(root, "model", "session")
        assert restored is not None
        layer = restored.cache[0]
        assert (layer.offset, layer._idx, layer.start_position) == (40, 3, 37)
        assert layer.keys.value == "k" and layer.values.value == "v"
    print("PASS a state setter that reads offset restores (Gemma 4 + MTP)")


if __name__ == "__main__":
    test_qsa_scalar_round_trip()
    test_state_only_api_round_trip()
    test_layer_whose_api_changed_is_a_miss()
    test_schema_3_file_reads_as_split_api()
    test_state_setter_that_reads_metadata_round_trips()

"""Stdlib tests for the parts of omlx_runtime.py that need no oMLX.

Run: python3 omlx_runtime_test.py
"""

import json
import os
import sys
import tempfile
from collections import deque
from pathlib import Path
from types import ModuleType, SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import omlx_runtime  # noqa: E402


def req(name, background):
    return SimpleNamespace(request_id=name, background=background)


def order(waiting):
    return [r.request_id for r in waiting]


def queue(waiting, request):
    waiting.append(request)
    omlx_runtime.queue_ahead_of_background(waiting, request, lambda r: r.background)


def test_interactive_jumps_queued_background():
    waiting = deque()
    queue(waiting, req("bg1", True))
    queue(waiting, req("bg2", True))
    queue(waiting, req("fg1", False))
    assert order(waiting) == ["fg1", "bg1", "bg2"], order(waiting)


def test_interactive_stays_first_come_first_served():
    waiting = deque()
    queue(waiting, req("fg1", False))
    queue(waiting, req("bg1", True))
    queue(waiting, req("fg2", False))
    queue(waiting, req("bg2", True))
    queue(waiting, req("fg3", False))
    assert order(waiting) == ["fg1", "fg2", "fg3", "bg1", "bg2"], order(waiting)


def test_background_keeps_its_place():
    waiting = deque()
    queue(waiting, req("bg1", True))
    queue(waiting, req("bg2", True))
    assert order(waiting) == ["bg1", "bg2"]


def test_a_request_not_at_the_tail_is_left_alone():
    waiting = deque([req("bg1", True)])
    stray = req("fg1", False)
    omlx_runtime.queue_ahead_of_background(waiting, stray, lambda r: r.background)
    assert order(waiting) == ["bg1"]


def test_background_marks_are_forgotten():
    omlx_runtime.mark_background("r1", True)
    assert omlx_runtime._is_background("r1")
    omlx_runtime.forget_request("r1")
    assert not omlx_runtime._is_background("r1")
    omlx_runtime.mark_background("r2", False)
    assert not omlx_runtime._is_background("r2")


def test_omlx_code_pins_are_closed():
    table = {"5c39": "someone/model/tokenization.py"}
    patches = ModuleType("omlx.patches")
    patches.trusted_remote_code = SimpleNamespace(TRUSTED_REMOTE_CODE=table)
    fakes = {"omlx": ModuleType("omlx"), "omlx.patches": patches}
    saved = {name: sys.modules.get(name) for name in fakes}
    sys.modules.update(fakes)
    try:
        # Emptied in place: oMLX's loader reads this same dict.
        omlx_runtime.close_omlx_code_pins()
        assert table == {}
        del patches.trusted_remote_code
        try:
            omlx_runtime.close_omlx_code_pins()
        except ImportError:
            pass
        else:
            raise AssertionError("a missing table must stop the engine")
    finally:
        for name, module in saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module


def test_view_stamp_tracks_both_folders():
    with tempfile.TemporaryDirectory() as root:
        model = Path(root) / "model"
        drafter = Path(root) / "drafter"
        model.mkdir()
        drafter.mkdir()
        (model / "config.json").write_text("{}")
        (drafter / "config.json").write_text(json.dumps({"model_type": "qwen3_5_mtp"}))
        first = omlx_runtime._view_stamp(model, drafter)
        assert first == omlx_runtime._view_stamp(model, drafter)
        (drafter / "model.safetensors").write_text("weights")
        assert first != omlx_runtime._view_stamp(model, drafter)
        assert not omlx_runtime._drafter_is_gemma_assistant(drafter)
        (drafter / "config.json").write_text(json.dumps({"model_type": "gemma4_assistant"}))
        assert omlx_runtime._drafter_is_gemma_assistant(drafter)


def test_mtp_view_reuses_a_current_view():
    with tempfile.TemporaryDirectory() as root:
        model = Path(root) / "model"
        drafter = Path(root) / "drafter"
        view = Path(root) / "view"
        for folder in (model, drafter, view):
            folder.mkdir()
        (model / "config.json").write_text("{}")
        (drafter / "config.json").write_text("{}")
        stamp = omlx_runtime._view_stamp(model, drafter)
        (view / omlx_runtime._VIEW_MARKER).write_text(json.dumps(stamp))
        # A current view returns without merging (no mlx needed).
        assert omlx_runtime.mtp_view(model, drafter, view) == view


def test_weights_under_language_model():
    import struct

    def shard(path, names):
        header = json.dumps({n: {"dtype": "F16", "shape": [1], "data_offsets": [0, 2]} for n in names}).encode()
        path.write_bytes(struct.pack("<Q", len(header)) + header + b"\x00\x00")

    with tempfile.TemporaryDirectory() as root:
        folder = Path(root)
        shard(folder / "model.safetensors", ["language_model.model.embed_tokens.weight",
                                             "language_model.lm_head.weight"])
        assert omlx_runtime.weights_under_language_model(folder)
        shard(folder / "model.safetensors", ["model.embed_tokens.weight", "language_model.x"])
        assert not omlx_runtime.weights_under_language_model(folder)
        (folder / "model.safetensors.index.json").write_text(json.dumps(
            {"weight_map": {"language_model.a": "model.safetensors"}}))
        assert omlx_runtime.weights_under_language_model(folder)
    with tempfile.TemporaryDirectory() as root:
        assert not omlx_runtime.weights_under_language_model(Path(root))


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for test in tests:
        test()
    print(f"PASS omlx_runtime ({len(tests)} tests)")

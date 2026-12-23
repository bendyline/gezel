"""Stdlib tests for gezel_mlx_protocol.py; the image cases also need Pillow.

Run: python3 gezel_mlx_protocol_test.py
"""

import base64
import json
import os
import struct
import sys
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from typing import NamedTuple

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import gezel_mlx_protocol as protocol  # noqa: E402


def png(color=(255, 0, 0), size=8) -> bytes:
    raw = b"".join(b"\x00" + bytes(color) * size for _ in range(size))

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff))

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


class TextPrompt(NamedTuple):
    prompt: str
    token_ids: list


class MediaPrompt(NamedTuple):
    prompt: str
    token_ids: list
    image_tokens: int


def test_prepared_prompt_goes_back_to_omlx_unchanged():
    # A text engine returns a plain pair; a vision engine returns its own
    # types and checks them again when the prompt comes back.
    for rendered in (("hi", (1, 2)), TextPrompt("hi", [1, 2]), MediaPrompt("hi", [1, 2], 256)):
        prepared = protocol.Prepared([{"role": "user"}], rendered, False, None, None)
        assert (prepared.prompt, prepared.ids) == ("hi", [1, 2])
        assert prepared.stream_kwargs({}, "gz-1")["_prepared_prompt"] is rendered


def test_prepared_stream_kwargs():
    sampling = {"max_tokens": 8}
    prepared = protocol.Prepared([], ("hi", [1]), True, [{"type": "function"}], {"enable_thinking": False})
    assert prepared.stream_kwargs(sampling, "gz-1") == {
        "max_tokens": 8, "_request_id": "gz-1", "_prepared_prompt": ("hi", [1]), "is_partial": True,
        "tools": [{"type": "function"}], "chat_template_kwargs": {"enable_thinking": False},
    }
    # A paused request is resubmitted from the same sampling settings.
    assert sampling == {"max_tokens": 8}
    bare = protocol.Prepared([], ("hi", [1]), False, None, None).stream_kwargs({}, "gz-2")
    assert "tools" not in bare and "chat_template_kwargs" not in bare


def test_reasoning_open_header():
    assert protocol.prompt_opens_reasoning("<|im_start|>assistant\n<think>\n")
    assert protocol.prompt_opens_reasoning("<start_of_turn>model\n<|channel>thought\n")
    assert protocol.prompt_opens_reasoning("[THINK]")
    assert not protocol.prompt_opens_reasoning("<think>done</think>\n\nanswer")
    assert not protocol.prompt_opens_reasoning("<|im_start|>assistant\n")
    assert not protocol.prompt_opens_reasoning("")


def test_leading_echo():
    def run(opener, pieces):
        echo = protocol.LeadingEcho(opener)
        return "".join(echo.feed(p) for p in pieces) + echo.finish()

    assert protocol.reasoning_opener("<|im_start|>assistant\n<think>\n") == "<think>"
    assert protocol.reasoning_opener("<start_of_turn>model\n<|channel>thought\n") == "<|channel>thought"
    assert protocol.reasoning_opener("plain") is None
    assert run("<think>", ["<think>\nWe need", " to add"]) == "We need to add"
    assert run("<think>", ["<thi", "nk>", "\nok</think>done"]) == "ok</think>done"
    assert run("<think>", ["We need", " more"]) == "We need more"
    assert run("<think>", ["<th"]) == "<th"
    assert run(None, ["<think>x"]) == "<think>x"
    assert run("<|channel>thought", ["<|channel>thought\nplan<channel|>answer"]) == "plan<channel|>answer"


def test_scrub_keeps_tool_markers():
    assert protocol.scrub("<eos><|tool_response><eos>") == ""
    kept = "<|tool_call>call:write_file{}<tool_call|>"
    assert protocol.scrub(kept) == kept
    assert protocol.scrub("<tool_call>\n<function=x>\n</function>\n</tool_call>") == \
        "<tool_call>\n<function=x>\n</function>\n</tool_call>"
    assert protocol.scrub("a<|im_end|>b") == "ab"
    assert protocol.scrub(None) == ""


def test_tool_call_deltas():
    calls = protocol.tool_call_deltas([
        {"id": "c1", "name": "write_file", "arguments": {"path": "a.txt"}},
        {"name": ""},
        {"function": {"name": "read_file", "arguments": "{\"path\": \"b\"}"}},
        "not a call",
    ])
    assert [c["function"]["name"] for c in calls] == ["write_file", "read_file"]
    assert [c["index"] for c in calls] == [0, 1]
    assert calls[0]["id"] == "c1" and calls[1]["id"].startswith("call_")
    assert json.loads(calls[0]["function"]["arguments"]) == {"path": "a.txt"}
    assert calls[1]["function"]["arguments"] == "{\"path\": \"b\"}"
    assert protocol.tool_call_deltas(None) == []


def test_finish_reason():
    assert protocol.finish_reason("length", True) == "length"
    assert protocol.finish_reason("stop", True) == "tool_calls"
    assert protocol.finish_reason(None, False) == "stop"


def test_usage_rates_wait_for_a_second_token():
    now = [100.0]
    usage = protocol.Usage(started=99.0, clock=lambda: now[0])
    usage.update(SimpleNamespace(completion_tokens=1, new_text="a", prompt_tokens=1000, cached_tokens=600))
    first = usage.as_dict()
    assert first["generation_tps"] == 0.0, first
    assert first["prompt_tps"] == 400.0, first
    assert first["input_tokens"] == 1000 and first["cached_tokens"] == 600
    now[0] = 102.0
    usage.update(SimpleNamespace(completion_tokens=21, new_text="b", prompt_tokens=0, cached_tokens=0))
    later = usage.as_dict()
    assert later["generation_tps"] == 10.0, later
    assert later["output_tokens"] == 21 and later["total_tokens"] == 1021
    assert later["cached_tokens"] == 600, "a zero in a later output must not erase the count"


def test_sse_chunk_shape():
    usage = protocol.Usage(started=0.0, clock=lambda: 1.0)
    line = protocol.sse_chunk("id1", "m", {"content": "hi"}, usage, "stop")
    assert line.startswith("data: ") and line.endswith("\n\n")
    body = json.loads(line[6:])
    assert body["choices"][0] == {"index": 0, "delta": {"content": "hi"}, "finish_reason": "stop"}
    assert set(body["usage"]) == {"input_tokens", "output_tokens", "total_tokens", "prompt_tps",
                                  "generation_tps", "cached_tokens"}


def test_reasoning_tag_for():
    assert protocol.reasoning_tag_for("qwen3_5", False) == "qwen_3_5"
    assert protocol.reasoning_tag_for("qwen3_5_moe", True) == "qwen_3_5"
    assert protocol.reasoning_tag_for("qwen3", False) == "qwen_3"
    assert protocol.reasoning_tag_for("gemma4_unified", False) == "gemma_4"
    assert protocol.reasoning_tag_for("llama", True) == "qwen_3"
    assert protocol.reasoning_tag_for("llama", False) is None
    assert protocol.reasoning_tag_for(None, False) is None


def test_template_kwargs_and_stops():
    assert protocol.template_kwargs(None, None) is None
    assert protocol.template_kwargs({"enable_thinking": False}, None) == {"enable_thinking": False}
    assert protocol.template_kwargs({}, "{{x}}") == {"chat_template": "{{x}}"}
    assert protocol.stop_list(None) is None
    assert protocol.stop_list("") is None
    assert protocol.stop_list("END") == ["END"]
    assert protocol.stop_list(["a", "", None, "b"]) == ["a", "b"]


def test_restore_tool_call_types():
    msgs = [{"role": "user", "content": "x"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "1", "function": {"name": "f"}},
                                                               {"id": "2", "type": "custom", "function": {}}]}]
    protocol.restore_tool_call_types(msgs)
    assert msgs[1]["tool_calls"][0]["type"] == "function"
    assert msgs[1]["tool_calls"][1]["type"] == "custom"


def test_fold_leading_system():
    msgs = [{"role": "system", "content": "Be terse."}, {"role": "user", "content": "hi"},
            {"role": "assistant", "content": "hello"}]
    folded = protocol.fold_leading_system(msgs)
    assert folded == [{"role": "user", "content": "Be terse.\n\nhi"}, {"role": "assistant", "content": "hello"}]
    assert msgs[1]["content"] == "hi", "the input must not change"
    parts = protocol.fold_leading_system([{"role": "system", "content": "S"},
                                          {"role": "user", "content": [{"type": "image_url"}]}])
    assert parts[0]["content"][0] == {"type": "text", "text": "S"}
    assert protocol.fold_leading_system([{"role": "user", "content": "hi"}]) is None
    assert protocol.fold_leading_system([{"role": "system", "content": "S"},
                                         {"role": "assistant", "content": "x"}]) is None


def test_template_repairs():
    msgs = [{"role": "user", "content": "x"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "1", "type": "function",
                                                                "function": {"name": "f", "arguments": {"a": 1}}}]},
            {"role": "tool", "content": "ok"}]
    repair, fixed = protocol.template_repair('can only concatenate str (not "dict") to str', msgs)
    assert repair and fixed[1]["tool_calls"][0]["function"]["arguments"] == '{"a": 1}'
    assert msgs[1]["tool_calls"][0]["function"]["arguments"] == {"a": 1}, "the input must not change"
    assert protocol.stringify_tool_arguments(fixed) is None
    repair, fixed = protocol.template_repair("Conversation roles must alternate user/assistant",
                                             [{"role": "system", "content": "S"}, {"role": "user", "content": "u"}])
    assert fixed == [{"role": "user", "content": "S\n\nu"}]
    assert protocol.template_repair("something else", msgs) == ("", None)


def test_text_of():
    assert protocol.text_of(None) == ""
    assert protocol.text_of("x") == "x"
    assert protocol.text_of([{"type": "text", "text": "a"}, {"text": "b"}]) == "a\nb"
    try:
        protocol.text_of([{"type": "image_url", "image_url": {"url": "http://x"}}])
    except ValueError:
        pass
    else:
        raise AssertionError("an image part in content must be refused")


def test_image_parts():
    try:
        import PIL  # noqa: F401
    except ImportError:
        print("SKIP image parts: Pillow is not installed")
        return
    good = base64.b64encode(png()).decode()
    parts = protocol.image_parts([good], protocol.ImageBudget())
    assert parts[0]["type"] == "image_url"
    assert parts[0]["image_url"]["url"].startswith("data:image/png;base64,iVBOR")
    budget = protocol.ImageBudget()
    for bad, why in [("not base64!", "invalid base64"),
                     (base64.b64encode(b"GIF89a" + b"\x00" * 20).decode(), "a GIF")]:
        try:
            protocol.image_parts([bad], budget)
        except Exception:
            continue
        raise AssertionError(f"{why} must be refused")
    budget = protocol.ImageBudget()
    budget.count = protocol.MAX_IMAGES
    try:
        protocol.image_parts([good], budget)
    except ValueError:
        pass
    else:
        raise AssertionError("more than MAX_IMAGES images must be refused")


class LazyGrammarEngine:
    """Builds its grammar compiler on first use, as oMLX does, and answers
    None to anyone who asks while it builds."""

    def __init__(self) -> None:
        self._compiler = None
        self._attempted = False
        self.builds = 0
        self.building = threading.Event()

    @property
    def grammar_compiler(self):
        if self._compiler is not None:
            return self._compiler
        if self._attempted:
            return None
        self._attempted = True
        self.builds += 1
        self.building.set()
        time.sleep(0.05)
        self._compiler = object()
        return self._compiler


def test_grammar_compiler_waits_for_its_build():
    # Asked straight, a request during the build gets none.
    engine = LazyGrammarEngine()
    first = threading.Thread(target=lambda: engine.grammar_compiler)
    first.start()
    engine.building.wait()
    assert engine.grammar_compiler is None
    first.join()

    # Through the helper, every request gets the one compiler, built once.
    engine = LazyGrammarEngine()
    with ThreadPoolExecutor(max_workers=6) as pool:
        got = list(pool.map(lambda _: protocol.grammar_compiler(engine), range(6)))
    assert got[0] is not None
    assert all(compiler is got[0] for compiler in got)
    assert engine.builds == 1
    # An engine without grammar support stays without.
    assert protocol.grammar_compiler(SimpleNamespace()) is None


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for test in tests:
        test()
    print(f"PASS gezel_mlx_protocol ({len(tests)} tests)")

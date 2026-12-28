"""The wire details of Gezel's MLX contract, kept free of oMLX and MLX imports.

gezel_mlx_server.py starts the engine at import, so the pieces a test needs
to check without a model live here: images, the reasoning-open header, the
framing-token scrub, per-chunk usage and tool-call deltas.
gezel_mlx_protocol_test.py covers them.
"""

from __future__ import annotations

import base64
import io
import json
import re
import threading
import time
import uuid
from typing import Any, Dict, List, Optional

# ───────── Images ─────────

MAX_IMAGES = 32
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_TOTAL_IMAGE_BYTES = 32 * 1024 * 1024
MAX_IMAGE_PIXELS = 20_000_000
_IMAGE_SIGNATURES = (("iVBOR", "image/png"), ("/9j/", "image/jpeg"), ("UklGR", "image/webp"))


class ImageBudget:
    """Counts images and decoded bytes across one request."""

    def __init__(self) -> None:
        self.count = 0
        self.bytes = 0


def image_parts(images: List[str], budget: ImageBudget) -> List[dict]:
    """Validate raw base64 images and turn them into data-URL content parts.

    The daemon sends raw base64 only; a URL or a path never reaches the
    engine. PNG, JPEG and WebP, at most 32 images, 8 MiB each and 32 MiB in
    all, 20 megapixels each.
    """
    from PIL import Image

    parts = []
    for value in images:
        budget.count += 1
        if budget.count > MAX_IMAGES:
            raise ValueError(f"At most {MAX_IMAGES} images may be included in a vision request")
        if not isinstance(value, str) or len(value) > (MAX_IMAGE_BYTES * 4 // 3 + 4):
            raise ValueError("Image exceeds the 8 MiB encoded-input limit")
        raw = base64.b64decode(value, validate=True)
        budget.bytes += len(raw)
        if len(raw) > MAX_IMAGE_BYTES or budget.bytes > MAX_TOTAL_IMAGE_BYTES:
            raise ValueError("Vision request exceeds its image byte budget")
        with Image.open(io.BytesIO(raw)) as source:
            if source.format not in ("PNG", "JPEG", "WEBP"):
                raise ValueError("Vision accepts PNG, JPEG and WebP images")
            if source.width * source.height > MAX_IMAGE_PIXELS:
                raise ValueError("Image exceeds 20 megapixels")
        mime = next((m for prefix, m in _IMAGE_SIGNATURES if value.startswith(prefix)), "image/png")
        parts.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{value}"}})
    return parts


def text_of(content: Any) -> str:
    """A message's text. Images travel in the message's `images` array."""
    if isinstance(content, list):
        if any(isinstance(part, dict) and part.get("type") not in ("text", None) for part in content):
            raise ValueError("Use the message images array for MLX image input")
        return "\n".join(str(part.get("text", "")) for part in content if isinstance(part, dict))
    return "" if content is None else str(content)


# ───────── Prompt ─────────

# An opener the chat template left as the last thing before generation: the
# model then starts inside reasoning and streams only the closer. Gemma 4
# names its channel on the opener's line (`<|channel>thought\n`).
_OPEN_TAIL = re.compile(r"(?:<think>|<reasoning>|\[THINK\]|<\|channel>[A-Za-z_][\w-]*)\s*$", re.IGNORECASE)


def reasoning_opener(prompt: str) -> Optional[str]:
    """The reasoning opener the rendered prompt ends with (`<think>`,
    `<|channel>thought`, ...), or None."""
    match = _OPEN_TAIL.search(prompt or "")
    return match.group(0).strip() if match else None


class LeadingEcho:
    """Drops the prompt's reasoning opener when the reply repeats it first.

    oMLX echoes a generation prompt that ends inside a reasoning block as the
    first text of the reply. The daemon already learns that from the
    X-Gezel-Reasoning-Open header and reads a second opener as reasoning
    text, so the reply leaves without it, as the previous engine sent it.
    """

    def __init__(self, opener: Optional[str]) -> None:
        self.opener = opener or ""
        self.pending = ""
        self.done = not self.opener
        self.drop_newline = False

    def feed(self, text: str) -> str:
        if self.drop_newline and text:
            self.drop_newline = False
            if text.startswith("\n"):
                text = text[1:]
        if self.done or not text:
            return text
        self.pending += text
        held = self.pending.lstrip()
        if len(held) < len(self.opener):
            if self.opener.startswith(held):
                return ""
            return self._release()
        self.done = True
        if held.startswith(self.opener):
            rest = held[len(self.opener):]
            self.pending = ""
            if not rest:
                self.drop_newline = True
            return rest[1:] if rest.startswith("\n") else rest
        return self._release()

    def finish(self) -> str:
        return self._release() if not self.done else ""

    def _release(self) -> str:
        self.done = True
        out, self.pending = self.pending, ""
        return out


def prompt_opens_reasoning(prompt: str) -> bool:
    """Whether the rendered prompt leaves generation inside a reasoning block.

    The daemon splits live reasoning from the reply and cannot tell this from
    the template text: Qwen 3.5's small models open `<think>` only when
    `enable_thinking` is true, and Gemma 4 opens its thought channel only
    after a tool response. A wrong guess streams thoughts as the answer.
    """
    return bool(_OPEN_TAIL.search(prompt or ""))


# xgrammar's builtin structural tags, by model architecture (prefix match on
# config.json's model_type). The tag knows the model's reasoning markers, so a
# schema binds only once the model closes its thinking. gpt-oss (harmony) and
# Inkling are mapped by oMLX itself.
_REASONING_TAGS_BY_MODEL_TYPE = (
    ("qwen3_5", "qwen_3_5"),
    ("qwen3_6", "qwen_3_5"),
    ("qwen3", "qwen_3"),
    ("gemma4", "gemma_4"),
    ("deepseek_v4", "deepseek_v4"),
    ("glm4_moe", "glm_4_7"),
    ("minimax", "minimax"),
    ("lfm2", "qwen_3"),
)


def reasoning_tag_for(model_type: Optional[str], prompt_opens_think: bool) -> Optional[str]:
    """The xgrammar structural tag a response-format grammar is wrapped in.

    By architecture when known; otherwise, if the prompt leaves the model
    inside reasoning, the generic `<think>` tag (`qwen_3`); otherwise none,
    and the grammar binds from the first token.
    """
    kind = (model_type or "").lower()
    for prefix, tag in _REASONING_TAGS_BY_MODEL_TYPE:
        if kind.startswith(prefix):
            return tag
    return "qwen_3" if prompt_opens_think else None


def template_kwargs(request_kwargs: Optional[dict], override: Optional[str]) -> Optional[dict]:
    """Template variables for the render; a curated template rides along as
    `chat_template`, which `apply_chat_template` takes in place of the
    model's own."""
    kwargs = dict(request_kwargs or {})
    if override:
        kwargs["chat_template"] = override
    return kwargs or None


class Prepared:
    """One request's rendered prompt, and what generation needs to reuse it.

    `rendered` is whatever oMLX's `prepare_chat_prompt` returned, handed back
    to it unchanged. Since 0.8.6 a vision engine returns its own types: two
    fields for a text prompt it can generate from as is, three for one whose
    images it still has to place. It tells them apart by type, so rebuilding
    or unpacking the value breaks image requests. Only the first two fields,
    the prompt text and its token ids, are read here.
    """

    def __init__(self, messages: List[dict], rendered: Any, is_partial: bool,
                 tools: Optional[list], template_kwargs: Optional[dict]) -> None:
        self.messages = messages
        self.rendered = rendered
        self.prompt: str = rendered[0]
        self.ids: List[int] = list(rendered[1])
        self.is_partial = is_partial
        self.tools = tools
        self.template_kwargs = template_kwargs

    def stream_kwargs(self, kwargs: Dict[str, Any], request_id: str) -> Dict[str, Any]:
        """`kwargs` for one `stream_chat` call that generates from this prompt."""
        out = dict(kwargs)
        out["_request_id"] = request_id
        out["_prepared_prompt"] = self.rendered
        out["is_partial"] = self.is_partial
        if self.tools:
            out["tools"] = self.tools
        if self.template_kwargs:
            out["chat_template_kwargs"] = self.template_kwargs
        return out


def restore_tool_call_types(messages: List[dict]) -> None:
    """Put back the `"type": "function"` oMLX's extractor drops from tool calls.

    oMLX (0.8.4 through 0.8.9) reshapes an assistant turn's calls to `{id, function}`. Templates
    that read `tool.type` (DeepSeek R1 distills) then fail to render any turn
    after a tool call: "'dict object' has no attribute 'type'".
    """
    for message in messages:
        for call in message.get("tool_calls") or []:
            if isinstance(call, dict):
                call.setdefault("type", "function")


def fold_leading_system(messages: List[dict]) -> Optional[List[dict]]:
    """The messages with a leading system turn folded into the first user turn.

    None when there is no leading system turn followed by a user turn. Text
    content is joined with a blank line; list content gets the system text as
    its first part.
    """
    if len(messages) < 2 or messages[0].get("role") != "system" or messages[1].get("role") != "user":
        return None
    system = text_of(messages[0].get("content"))
    user = dict(messages[1])
    content = user.get("content")
    if isinstance(content, list):
        user["content"] = [{"type": "text", "text": system}] + list(content)
    else:
        user["content"] = f"{system}\n\n{text_of(content)}" if system else text_of(content)
    return [user] + [dict(m) for m in messages[2:]]


def stringify_tool_arguments(messages: List[dict]) -> Optional[List[dict]]:
    """The messages with every tool call's arguments as a JSON string; None if none are dicts.

    oMLX parses arguments into a mapping, which Qwen-style templates iterate;
    DeepSeek R1 distills concatenate them as text and fail on a mapping.
    """
    changed = False
    out = []
    for message in messages:
        calls = message.get("tool_calls")
        if not calls:
            out.append(message)
            continue
        new_calls = []
        for call in calls:
            function = dict(call.get("function") or {}) if isinstance(call, dict) else {}
            arguments = function.get("arguments")
            if isinstance(arguments, (dict, list)):
                function["arguments"] = json.dumps(arguments, ensure_ascii=False)
                changed = True
                new_calls.append({**call, "function": function})
            else:
                new_calls.append(call)
        out.append({**message, "tool_calls": new_calls})
    return out if changed else None


def template_repair(error: str, messages: List[dict]) -> tuple[str, Optional[List[dict]]]:
    """The repair a template error asks for, and the repaired messages (or None)."""
    text = error.lower()
    if "alternate" in text:
        return "the system turn folded into the first user turn", fold_leading_system(messages)
    if "concatenate str" in text and "dict" in text:
        return "tool-call arguments as JSON text", stringify_tool_arguments(messages)
    return "", None


def stop_list(stop: Any) -> Optional[List[str]]:
    if stop is None:
        return None
    if isinstance(stop, str):
        return [stop] if stop else None
    out = [str(s) for s in stop if s]
    return out or None


# ───────── Streaming ─────────

# Chat-template framing tokens that tight quants sometimes emit as text
# (gemma4-e4b-q4 streamed `<eos><|tool_response><eos>` after its calls).
# Tool-call markers are deliberately kept: the daemon salvages calls from them.
_LEAKED_MARKER_RE = re.compile(
    r"<\|?(?:eos|bos|pad|unk|mask|turn|tool_response|start_of_turn|end_of_turn|im_start|im_end)\|?>",
    re.IGNORECASE,
)


def scrub(text: Optional[str]) -> str:
    if not text or "<" not in text:
        return text or ""
    return _LEAKED_MARKER_RE.sub("", text)


class Usage:
    """Token counts and rates, sent on every chunk in the daemon's field names.

    The daemon reads `input_tokens`, `output_tokens`, `prompt_tps`,
    `generation_tps` and `cached_tokens` from each chunk for live progress
    and turn telemetry.
    """

    def __init__(self, started: float, clock=time.monotonic) -> None:
        self.started = started
        self.clock = clock
        self.first_token_at: Optional[float] = None
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self.cached_tokens = 0

    def update(self, output: Any) -> None:
        if self.first_token_at is None and (output.completion_tokens or output.new_text):
            self.first_token_at = self.clock()
        self.prompt_tokens = output.prompt_tokens or self.prompt_tokens
        self.completion_tokens = output.completion_tokens or self.completion_tokens
        self.cached_tokens = output.cached_tokens or self.cached_tokens

    def as_dict(self) -> dict:
        now = self.clock()
        prefill_s = (self.first_token_at or now) - self.started
        decode_s = now - self.first_token_at if self.first_token_at else 0.0
        prefilled = max(0, self.prompt_tokens - self.cached_tokens)
        return {
            "input_tokens": self.prompt_tokens,
            "output_tokens": self.completion_tokens,
            "total_tokens": self.prompt_tokens + self.completion_tokens,
            "prompt_tps": round(prefilled / prefill_s, 2) if prefill_s > 0 and prefilled else 0.0,
            # One token's timing is noise (it read 333,000 tok/s), so the
            # rate waits for a second token.
            "generation_tps": (round((self.completion_tokens - 1) / decode_s, 2)
                               if decode_s > 0 and self.completion_tokens > 1 else 0.0),
            "cached_tokens": self.cached_tokens,
        }


def sse_chunk(chunk_id: str, model: str, delta: dict, usage: Usage,
              finish: Optional[str] = None) -> str:
    body = {
        "id": chunk_id,
        "object": "chat.completion.chunk",
        "created": int(time.time()),
        "model": model,
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        "usage": usage.as_dict(),
    }
    return f"data: {json.dumps(body, ensure_ascii=False)}\n\n"


def tool_call_deltas(calls: Optional[list]) -> List[dict]:
    """oMLX protocol-parser calls as OpenAI streaming tool-call deltas.

    Its parsers (Gemma 4, gpt-oss, Inkling, ...) return `{id, name,
    arguments}`; an OpenAI-shaped `{function: {...}}` is accepted too.
    Arguments always leave as a JSON string.
    """
    out = []
    for call in calls or []:
        if not isinstance(call, dict):
            continue
        function = call.get("function") if isinstance(call.get("function"), dict) else call
        name = function.get("name")
        if not name:
            continue
        arguments = function.get("arguments", "{}")
        if not isinstance(arguments, str):
            arguments = json.dumps(arguments, ensure_ascii=False)
        out.append({
            "index": len(out),
            "id": call.get("id") or f"call_{uuid.uuid4().hex[:12]}",
            "type": "function",
            "function": {"name": name, "arguments": arguments},
        })
    return out


def finish_reason(engine_reason: Optional[str], has_calls: bool) -> str:
    if engine_reason == "length":
        return "length"
    return "tool_calls" if has_calls else "stop"


# ───────── Structured output ─────────

_grammar_lock = threading.Lock()


def grammar_compiler(engine: Any) -> Any:
    """The engine's grammar compiler, or None when it cannot have one.

    oMLX builds it on first use, and while it builds, it answers None to
    every other request, as if grammar support were not installed. An app
    that asks several questions at once right after a model loads had those
    refused. Here one request builds it and the others wait for it. Once it
    is built, oMLX hands it back at once, so the lock costs nothing.
    """
    with _grammar_lock:
        return getattr(engine, "grammar_compiler", None)

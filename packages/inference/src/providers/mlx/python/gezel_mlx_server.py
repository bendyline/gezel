"""Gezel's MLX engine server: oMLX's engine behind Gezel's MLX contract.

The daemon (packages/inference/src/providers/mlx) launches this script from
its uv-managed venv, one process per loaded model, and talks to it over
loopback HTTP. oMLX (Apache-2.0, https://github.com/jundot/omlx) does the
work: continuous batching on mlx-lm's BatchGenerator, mlx-vlm for models with
a vision tower, a paged prompt cache kept on disk, block snapshots for models
whose cache cannot be trimmed, and batched Lightning MTP when a drafter is
merged in. See omlx_runtime.py for how its engine is set up.

This file keeps the contract the daemon relies on:

  GET  /health                   200 once the model is loaded
  POST /v1/chat/completions      SSE (or JSON when stream=false)
  POST /v1/cache/warm            prefill a prompt so the next turn starts warm
  GET  /v1/cache/stats           [] (oMLX's cache is keyed by content, not id)
  DELETE /v1/cache/{cache_id}    accepted; content-keyed blocks age out alone
  POST /admin/flush[?settle_ms]  wait for the engine to go idle

Request extensions read here: `priority` ("background" waits behind
interactive work), `cache_id` (tags this request's stdout lines),
`max_thinking_tokens`, `chat_template_kwargs`, `chat_template_override`,
`response_format`, and `images` on a message (raw base64). Tool calls come
back as the model wrote them, in `content`, unless oMLX's protocol parser for
the model (Gemma 4, gpt-oss, Inkling, ...) pulled them out, in which case
they arrive as `tool_calls` deltas; the daemon handles both.

stdout lines the daemon parses (stdout-parser.ts, engine-log-router.ts):
  `[batch] waiting|admitted cache=<id> ...`   queue position, re-arms watchdogs
  `Prefill: NN%|  | done/total [batched] cache=<id>`  long prefill progress
  `[cache] reuse cache_id=<id> cached_tokens=N prefilled_tokens=M`  per request
"""

from __future__ import annotations

import argparse
import asyncio
import faulthandler
import json
import logging
import os
import re
import sys
import threading
import time
import traceback
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator, Dict, List, Optional

# ───────── Arguments ─────────

parser = argparse.ArgumentParser(description="Gezel MLX engine server (oMLX)")
parser.add_argument("--model", required=True, help="Model directory")
parser.add_argument("--host", default="127.0.0.1")
parser.add_argument("--port", type=int, required=True)
parser.add_argument("--max-concurrency", type=int, default=1,
                    help="Requests the daemon plans to run at once")
parser.add_argument("--prefill-step-size", type=int, default=None)
parser.add_argument("--cache-budget-mb", type=int, default=0,
                    help="In-memory share of the prompt cache")
parser.add_argument("--persist-dir", default=None, help="Prompt cache root on disk")
parser.add_argument("--model-fingerprint", default=None,
                    help="Segments the disk cache per installed model")
parser.add_argument("--disk-cache-budget-mb", type=int, default=8192)
parser.add_argument("--state-dir", default=None,
                    help="oMLX's settings for this model; defaults under --persist-dir")
parser.add_argument("--gpu-memory-limit-mb", type=int, default=0,
                    help="Memory ceiling for this engine (0: oMLX's default guard)")
parser.add_argument("--wired-limit-mb", type=int, default=0)
parser.add_argument("--spec-draft-model", default=None,
                    help="MTP drafter folder, merged into a view of --model")
parser.add_argument("--mtp-view-dir", default=None,
                    help="Where the merged model+drafter view lives")
parser.add_argument("--chunked-prefill", choices=("on", "off"), default=None,
                    help="Interleave long prefills with other work (default on; needed to pause background prefills)")
parser.add_argument("--text-only", action="store_true",
                    help="Load a checkpoint with a vision tower as text only")
ARGS = parser.parse_args()

MODEL_DIR = Path(ARGS.model).expanduser().resolve()


# ───────── Parent-death watchdog ─────────


def _start_parent_death_watchdog() -> None:
    """Exit when the daemon that started us goes away.

    This process holds the model's weights in unified memory. macOS has no
    PR_SET_PDEATHSIG, so poll getppid(): a reparented process belongs to
    nobody and would hold that memory until reboot.
    """
    initial = os.getppid()
    if initial == 1:
        print("[gezel-mlx] parent already pid=1 at startup; refusing to load model", flush=True)
        os._exit(1)

    def watch() -> None:
        while True:
            time.sleep(2.0)
            current = os.getppid()
            if current != initial:
                print(f"[gezel-mlx] parent vanished (was {initial}, now {current}); exiting", flush=True)
                os._exit(0)

    threading.Thread(target=watch, name="gezel-parent-death-watchdog", daemon=True).start()


_start_parent_death_watchdog()
faulthandler.enable()


# ───────── Logging ─────────


class _ContainedTracebackFormatter(logging.Formatter):
    """Indent tracebacks so a contained error never reads as a fatal one.

    The daemon treats a bare `SomeError: ...` line before the model is
    serving as a failed start. oMLX logs and recovers from many errors (a
    vision tower that falls back to text, an optional kernel), so every
    traceback line it logs is prefixed.
    """

    def formatException(self, ei):  # noqa: N802 - logging API
        text = super().formatException(ei)
        return "\n".join(f"  | {line}" for line in text.splitlines())

    def formatStack(self, stack_info):  # noqa: N802 - logging API
        return "\n".join(f"  | {line}" for line in stack_info.splitlines())


_handler = logging.StreamHandler(sys.stdout)
_handler.setFormatter(_ContainedTracebackFormatter("[%(name)s] %(levelname)s %(message)s"))
logging.basicConfig(level=logging.INFO, handlers=[_handler], force=True)
for noisy in ("httpx", "httpcore", "urllib3", "huggingface_hub", "filelock"):
    logging.getLogger(noisy).setLevel(logging.WARNING)
log = logging.getLogger("gezel.mlx")

print(f"Started server process [{os.getpid()}]", flush=True)
print("Waiting for application startup.", flush=True)

import gezel_mlx_flights as flights  # noqa: E402
import gezel_mlx_protocol as protocol  # noqa: E402
import omlx_runtime  # noqa: E402

omlx_runtime.configure_process_environment()

import mlx.core as mx  # noqa: E402
import uvicorn  # noqa: E402
from fastapi import FastAPI, HTTPException, Request  # noqa: E402
from fastapi.responses import JSONResponse, StreamingResponse  # noqa: E402
from pydantic import BaseModel  # noqa: E402

# oMLX's own CLI sets the allocator's cache limit to all of memory: freed
# Metal buffers then stay pooled and are released only through
# mx.clear_cache() behind a synchronize, avoiding an M4 kernel panic.
_total_memory = int(mx.device_info().get("memory_size", 0) or 0)
if _total_memory > 0:
    mx.set_cache_limit(_total_memory)
if ARGS.wired_limit_mb > 0:
    mx.set_wired_limit(ARGS.wired_limit_mb * 1024 * 1024)

omlx_runtime.install_priority_queue()


# ───────── Engine ─────────


def _state_dir() -> Path:
    if ARGS.state_dir:
        return Path(ARGS.state_dir)
    root = Path(ARGS.persist_dir) if ARGS.persist_dir else MODEL_DIR.parent / ".gezel-omlx"
    return root / (ARGS.model_fingerprint or "default") / "omlx-state"


def _ssd_cache_dir() -> Optional[Path]:
    if not ARGS.persist_dir or not ARGS.model_fingerprint:
        return None
    return Path(ARGS.persist_dir) / ARGS.model_fingerprint / "omlx-cache"


def _model_folder() -> tuple[Path, bool]:
    drafter = Path(ARGS.spec_draft_model).expanduser().resolve() if ARGS.spec_draft_model else None
    if drafter is None or not drafter.is_dir():
        return MODEL_DIR, False
    view = Path(ARGS.mtp_view_dir) if ARGS.mtp_view_dir else _state_dir().parent / "mtp-view"
    try:
        return omlx_runtime.mtp_view(MODEL_DIR, drafter, view), True
    except Exception as exc:
        print(f"[mtp] off: drafter merge failed ({type(exc).__name__}: {exc})", flush=True)
        return MODEL_DIR, False


MODEL_ID = re.sub(r"[^A-Za-z0-9._-]", "-", MODEL_DIR.name) or "model"
HOST: Optional[omlx_runtime.EngineHost] = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global HOST
    print(f"Loading model from: {MODEL_DIR}", flush=True)
    removed = protocol.sweep_legacy_cache(ARGS.persist_dir, ARGS.model_fingerprint)
    if removed:
        print(f"[cache] removed {removed} entries left by the previous MLX engine", flush=True)
    folder, mtp = _model_folder()
    ssd_dir = _ssd_cache_dir()
    if ssd_dir is not None:
        ssd_dir.mkdir(parents=True, exist_ok=True)
    state = _state_dir()
    state.mkdir(parents=True, exist_ok=True)
    config = omlx_runtime.build_scheduler_config(
        max_concurrency=ARGS.max_concurrency,
        prefill_step_size=ARGS.prefill_step_size,
        ssd_cache_dir=ssd_dir,
        ssd_cache_max_bytes=max(0, ARGS.disk_cache_budget_mb) * 1024 * 1024,
        hot_cache_bytes=max(0, ARGS.cache_budget_mb) * 1024 * 1024,
        chunked_prefill=None if ARGS.chunked_prefill is None else ARGS.chunked_prefill == "on",
    )
    HOST = omlx_runtime.EngineHost(
        model_dir=folder,
        model_id=MODEL_ID,
        state_dir=state,
        scheduler_config=config,
        mtp=mtp,
        memory_ceiling_bytes=max(0, ARGS.gpu_memory_limit_mb) * 1024 * 1024,
        text_only=ARGS.text_only,
    )
    await HOST.start()
    print(f"[engine] oMLX {type(HOST.engine).__name__} images={HOST.accepts_images()} "
          f"mtp={'on' if mtp else 'off'} rows={config.max_num_seqs} "
          f"cache={'disk' if ssd_dir else 'off'}", flush=True)
    print("Model and processor loaded successfully.", flush=True)
    try:
        yield
    finally:
        await HOST.stop()


app = FastAPI(lifespan=lifespan)


# ───────── Request shapes ─────────


class ChatMessageReq(BaseModel):
    role: str
    content: Any = None
    images: Optional[List[str]] = None  # raw base64, never a path or URL
    tool_call_id: Optional[str] = None
    tool_calls: Optional[List[Dict[str, Any]]] = None
    name: Optional[str] = None
    reasoning_content: Optional[str] = None


class ChatRequest(BaseModel):
    model: Optional[str] = None
    messages: List[ChatMessageReq]
    stream: bool = True
    tools: Optional[List[Dict[str, Any]]] = None
    cache_id: Optional[str] = None
    priority: Optional[str] = None
    max_tokens: Optional[int] = None
    temperature: Optional[float] = None
    top_p: Optional[float] = None
    top_k: Optional[int] = None
    min_p: Optional[float] = None
    seed: Optional[int] = None
    stop: Optional[Any] = None
    repetition_penalty: Optional[float] = None
    repetition_context_size: Optional[int] = None
    presence_penalty: Optional[float] = None
    frequency_penalty: Optional[float] = None
    max_thinking_tokens: Optional[int] = None
    response_format: Optional[Dict[str, Any]] = None
    chat_template_override: Optional[str] = None
    chat_template_kwargs: Optional[Dict[str, Any]] = None


class CacheWarmRequest(BaseModel):
    cache_id: str
    messages: List[ChatMessageReq]
    model: Optional[str] = None
    tools: Optional[List[Dict[str, Any]]] = None
    chat_template_kwargs: Optional[Dict[str, Any]] = None
    persist: bool = True


def omlx_messages(messages: List[ChatMessageReq], accepts_images: bool) -> list:
    """Gezel's message list as oMLX's Message models."""
    from omlx.api.openai_models import Message

    out = []
    budget = protocol.ImageBudget()
    for message in messages:
        text = protocol.text_of(message.content)
        content: Any = text
        if message.images:
            if not accepts_images:
                raise HTTPException(status_code=422, detail="This model has no vision tower")
            content = [{"type": "text", "text": text}] + protocol.image_parts(message.images, budget)
        fields: Dict[str, Any] = {"role": message.role, "content": content}
        if message.tool_calls:
            fields["tool_calls"] = message.tool_calls
        if message.tool_call_id:
            fields["tool_call_id"] = message.tool_call_id
        if message.name:
            fields["name"] = message.name
        if message.reasoning_content:
            fields["reasoning_content"] = message.reasoning_content
        out.append(Message(**fields))
    return out


# ───────── Prompt ─────────

class Prepared:
    def __init__(self, messages: list, prompt: str, ids: list, is_partial: bool,
                 tools: Optional[list], template_kwargs: Optional[dict]) -> None:
        self.messages = messages
        self.prompt = prompt
        self.ids = ids
        self.is_partial = is_partial
        self.tools = tools
        self.template_kwargs = template_kwargs


def prepare(engine: Any, messages: List[ChatMessageReq], tools: Optional[list],
            template_kwargs: Optional[dict]) -> Prepared:
    """Render and tokenize the prompt the way oMLX's own handler does."""
    from omlx.api.utils import (
        detect_and_strip_partial,
        extract_multimodal_content,
        extract_text_content,
        prepare_system_messages_for_template,
    )

    assert HOST is not None
    raw = omlx_messages(messages, HOST.accepts_images())
    extractor = getattr(engine, "message_extractor", None)
    if extractor is not None:
        try:
            extracted = extractor(raw, None, engine.tokenizer, consolidate_system_messages=False)
        except TypeError:
            extracted = extractor(raw, None, engine.tokenizer)
    elif HOST.accepts_images():
        extracted = extract_multimodal_content(raw, None, engine.tokenizer,
                                               consolidate_system_messages=False)
    else:
        extracted = extract_text_content(raw, None, engine.tokenizer,
                                         consolidate_system_messages=False)
    protocol.restore_tool_call_types(extracted)
    is_partial = detect_and_strip_partial(extracted)
    extracted = prepare_system_messages_for_template(
        extracted, engine.tokenizer, tools=tools,
        chat_template_kwargs=template_kwargs, is_partial=is_partial,
    )
    tried: set = set()
    while True:
        try:
            prompt, ids = engine.prepare_chat_prompt(extracted, tools, template_kwargs, is_partial)
            break
        except Exception as exc:
            # Templates disagree on shapes oMLX normalizes one way. Each repair
            # is tried at most once, and only for the error it answers.
            repair, retry = protocol.template_repair(str(exc), extracted)
            if retry is None or repair in tried:
                raise
            tried.add(repair)
            log.info("template refused the prompt (%s); retrying with %s", exc, repair)
            extracted = retry
    return Prepared(extracted, prompt, list(ids), is_partial, tools, template_kwargs)


# ───────── Structured output ─────────


class ResponseFormatError(ValueError):
    pass


def compile_response_format(engine: Any, response_format: dict, prepared: Prepared) -> Any:
    """An xgrammar grammar for `response_format`, deferred past reasoning.

    Borrowed from oMLX's handler, which wraps the schema in xgrammar's
    builtin structural tag for the model's reasoning format so the grammar
    takes over once the model closes its thinking. Raises
    ResponseFormatError (HTTP 422, which the daemon maps to an unsupported
    response format) when the schema cannot be enforced.
    """
    kind = response_format.get("type")
    if kind in (None, "text"):
        return None
    if kind not in ("json_object", "json_schema"):
        raise ResponseFormatError(f"Unsupported response_format type {kind!r}")
    if getattr(engine, "grammar_compiler", None) is None:
        raise ResponseFormatError("The response format's schema cannot be enforced: "
                                  "grammar support is not installed")
    from omlx.api.openai_models import ResponseFormat
    import omlx.server as omlx_server  # helpers only; its app is never served

    fields: Dict[str, Any] = {"type": kind}
    if kind == "json_schema":
        spec = dict(response_format.get("json_schema") or {})
        spec.setdefault("name", "response")
        fields["json_schema"] = spec
    model_settings = getattr(engine, "_model_settings", None)
    parser_name = getattr(model_settings, "reasoning_parser", None) or protocol.reasoning_tag_for(
        getattr(engine, "model_type", None), protocol.prompt_opens_reasoning(prepared.prompt))
    parser_name = omlx_server._grammar_reasoning_parser(engine, parser_name)
    template_kwargs = prepared.template_kwargs
    if protocol.prompt_opens_reasoning(prepared.prompt):
        # The template opened a reasoning block whatever enable_thinking says
        # (LFM2.5 always does), so the grammar must let the model close it
        # before the answer starts.
        template_kwargs = {**(template_kwargs or {}), "enable_thinking": True}
    try:
        fmt = omlx_server._build_format_element(None, ResponseFormat(**fields))
        if fmt is None:
            return None
        compiler = engine.grammar_compiler
        if parser_name:
            return omlx_server._compile_with_structural_tag(
                compiler, fmt, parser_name, template_kwargs)
        return omlx_server._compile_bare_grammar(compiler, fmt)
    except Exception as exc:
        raise ResponseFormatError(f"The response format's schema cannot be enforced: {exc}") from exc


def reasoning_opener_mask(engine: Any) -> Any:
    """A logits processor that keeps a model from opening a reasoning block.

    xgrammar's mask lets special tokens through, so a model that thinks
    whatever `enable_thinking` says (LFM2.5) opened `<think>` under a JSON
    grammar and never closed it, and the daemon read the whole answer as
    reasoning. Stateless, so it is safe beside oMLX's other processors.
    """
    tokenizer = getattr(engine, "tokenizer", None)
    if tokenizer is None:
        return None
    ids = []
    for marker in ("<think>", "[THINK]"):
        try:
            tid = tokenizer.convert_tokens_to_ids(marker)
        except Exception:
            continue
        unk = getattr(tokenizer, "unk_token_id", None)
        if isinstance(tid, int) and tid >= 0 and tid != unk:
            ids.append(tid)
    if not ids:
        return None
    blocked = mx.array(ids)

    def mask(_tokens: Any, logits: Any) -> Any:
        logits[..., blocked] = -float("inf")
        return logits

    return mask


# ───────── Streaming ─────────

async def watch_queue(engine: Any, request_id: str, cache_id: str, total: int,
                      started: protocol.Usage, done: asyncio.Event) -> None:
    """Print the queue and prefill lines the daemon's watchdogs listen for."""
    from omlx.prefill_progress import get_prefill_tracker

    tracker = get_prefill_tracker()
    waited_since = time.monotonic()
    last_waiting = 0.0
    last_prefill = 0.0
    reported_wait = False
    while not done.is_set():
        try:
            await asyncio.wait_for(done.wait(), timeout=1.0)
            break
        except asyncio.TimeoutError:
            pass
        now = time.monotonic()
        if started.first_token_at is not None:
            break
        ahead = omlx_runtime.queue_position(engine, request_id)
        if ahead is not None:
            if now - last_waiting >= 8.0:
                print(f"[batch] waiting cache={cache_id} ahead={ahead}", flush=True)
                last_waiting = now
                reported_wait = True
            continue
        if reported_wait:
            print(f"[batch] admitted cache={cache_id} waited={now - waited_since:.1f}s", flush=True)
            reported_wait = False
        entry = tracker.get(request_id)
        if entry and now - last_prefill >= 4.0:
            processed = int(entry.get("processed") or 0)
            whole = int(entry.get("total") or total or 0)
            if whole >= 2048 and processed < whole:
                pct = int(processed * 100 / whole)
                speed = float(entry.get("speed") or 0.0)
                print(f"Prefill: {pct}%|          | {processed}/{whole} [00:00, {speed:.1f}tok/s] "
                      f"[batched] cache={cache_id}", flush=True)
                last_prefill = now


def _sampling(req: ChatRequest) -> Dict[str, Any]:
    kwargs: Dict[str, Any] = {
        "max_tokens": int(req.max_tokens or 16384),
        "temperature": 0.0 if req.temperature is None else float(req.temperature),
        "top_p": 1.0 if req.top_p is None else float(req.top_p),
        "top_k": int(req.top_k or 0),
        "min_p": float(req.min_p or 0.0),
        "repetition_penalty": float(req.repetition_penalty or 1.0),
        "presence_penalty": float(req.presence_penalty or 0.0),
    }
    if req.frequency_penalty:
        kwargs["frequency_penalty"] = float(req.frequency_penalty)
    if req.repetition_context_size:
        kwargs["repetition_context_size"] = int(req.repetition_context_size)
    if req.seed is not None:
        kwargs["seed"] = int(req.seed)
    stops = protocol.stop_list(req.stop)
    if stops:
        kwargs["stop"] = stops
        kwargs["stop_skips_reasoning"] = True
    if req.max_thinking_tokens and req.max_thinking_tokens > 0:
        kwargs["thinking_budget"] = int(req.max_thinking_tokens)
    return kwargs


def with_format_note(messages: List[ChatMessageReq], response_format: Optional[dict]) -> List[ChatMessageReq]:
    """Tell the model the format it must answer in.

    The grammar only masks tokens: a model that does not know the schema fills
    it with whatever the mask leaves. The note (oMLX's own wording) goes on
    the most recent user message, so the system prompt, which the prompt cache
    shares across turns, stays byte-identical.
    """
    if not response_format or response_format.get("type") not in ("json_object", "json_schema"):
        return messages
    from omlx.api.tool_calling import build_json_system_prompt

    note = build_json_system_prompt(response_format)
    if not note:
        return messages
    out = list(messages)
    for role in ("user", "system"):
        for index in range(len(out) - 1, -1, -1):
            message = out[index]
            if message.role != role:
                continue
            content = message.content
            if isinstance(content, list):
                content = list(content) + [{"type": "text", "text": note}]
            else:
                content = f"{protocol.text_of(content)}\n\n{note}"
            out[index] = message.model_copy(update={"content": content})
            return out
    return out


async def _admit(req: ChatRequest) -> tuple[Any, Prepared, Dict[str, Any]]:
    if HOST is None or HOST.engine is None:
        raise HTTPException(status_code=503, detail="Model is still loading")
    engine = HOST.engine
    template_kwargs = protocol.template_kwargs(req.chat_template_kwargs, req.chat_template_override)
    messages = with_format_note(req.messages, req.response_format)
    try:
        prepared = await asyncio.to_thread(prepare, engine, messages, req.tools, template_kwargs)
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        # oMLX already retries a rejected reasoning-effort value; anything
        # else the template raises (an unsupported role, a malformed message)
        # is the request's problem, not the engine's.
        raise HTTPException(status_code=400, detail=f"Chat template error: {exc}") from exc
    kwargs = _sampling(req)
    if req.response_format:
        try:
            grammar = await asyncio.to_thread(compile_response_format, engine, req.response_format, prepared)
        except ResponseFormatError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if grammar is not None:
            kwargs["compiled_grammar"] = grammar
            kwargs.setdefault("thinking_budget", min(kwargs["max_tokens"] // 2, 4096))
            if (template_kwargs or {}).get("enable_thinking") is False:
                mask = reasoning_opener_mask(engine)
                if mask is not None:
                    kwargs["logits_observer"] = mask
    return engine, prepared, kwargs


def _stream_kwargs(prepared: Prepared, kwargs: Dict[str, Any], request_id: str) -> Dict[str, Any]:
    out = dict(kwargs)
    out["_request_id"] = request_id
    out["_prepared_prompt"] = (prepared.prompt, prepared.ids)
    out["is_partial"] = prepared.is_partial
    if prepared.tools:
        out["tools"] = prepared.tools
    if prepared.template_kwargs:
        out["chat_template_kwargs"] = prepared.template_kwargs
    return out


def _log_reuse(cache_id: str, usage: protocol.Usage) -> None:
    prefilled = max(0, usage.prompt_tokens - usage.cached_tokens)
    print(f"[cache] reuse cache_id={cache_id} cached_tokens={usage.cached_tokens} "
          f"prefilled_tokens={prefilled} [batched]", flush=True)


def _prefill_progress(request_id: str) -> Optional[dict]:
    from omlx.prefill_progress import get_prefill_tracker

    return get_prefill_tracker().get(request_id)


FLIGHTS = flights.FlightBook(progress=_prefill_progress)


async def run_generation(engine: Any, prepared: Prepared, kwargs: Dict[str, Any],
                         request_id: str, cache_id: str, background: bool,
                         usage: protocol.Usage) -> AsyncIterator[Any]:
    """oMLX outputs for one request, with queue lines while it waits.

    A background request still prefilling may be paused for a person's
    request and resubmitted (gezel_mlx_flights.py); its client never sees it.
    """
    watch: Dict[str, Any] = {}

    def on_submit(engine_id: str) -> None:
        omlx_runtime.mark_background(engine_id, background)
        done = asyncio.Event()
        watch[engine_id] = (done, asyncio.create_task(
            watch_queue(engine, engine_id, cache_id, len(prepared.ids), usage, done)))

    def on_settle(engine_id: str) -> None:
        done, task = watch.pop(engine_id, (None, None))
        if done is not None:
            done.set()
            task.cancel()
        omlx_runtime.forget_request(engine_id)

    def submit(engine_id: str) -> AsyncIterator[Any]:
        return engine.stream_chat(prepared.messages, **_stream_kwargs(prepared, kwargs, engine_id))

    async for output in FLIGHTS.run(engine, request_id, cache_id, background, submit,
                                    on_submit=on_submit, on_settle=on_settle):
        usage.update(output)
        yield output


@app.post("/v1/chat/completions")
@app.post("/chat/completions")
async def chat_completions(req: ChatRequest, http_request: Request):
    engine, prepared, kwargs = await _admit(req)
    request_id = f"gz-{uuid.uuid4().hex[:16]}"
    cache_id = req.cache_id or request_id
    background = (req.priority or "").lower() == "background"
    model_name = req.model or MODEL_ID
    chunk_id = f"chatcmpl-{uuid.uuid4().hex[:24]}"
    usage = protocol.Usage(time.monotonic())

    echo = protocol.LeadingEcho(protocol.reasoning_opener(prepared.prompt))
    if not req.stream:
        text_parts: List[str] = []
        last = None
        async for output in run_generation(engine, prepared, kwargs, request_id, cache_id, background, usage):
            text_parts.append(echo.feed(protocol.scrub(output.new_text)))
            last = output
        text_parts.append(echo.finish())
        _log_reuse(cache_id, usage)
        calls = protocol.tool_call_deltas(getattr(last, "tool_calls", None))
        message: Dict[str, Any] = {"role": "assistant", "content": "".join(text_parts)}
        if calls:
            message["tool_calls"] = [{k: v for k, v in c.items() if k != "index"} for c in calls]
        finish = "tool_calls" if calls else (getattr(last, "finish_reason", None) or "stop")
        return JSONResponse({
            "id": chunk_id, "object": "chat.completion", "created": int(time.time()),
            "model": model_name,
            "choices": [{"index": 0, "message": message, "finish_reason": finish}],
            "usage": usage.as_dict(),
        })

    async def events() -> AsyncIterator[str]:
        last = None
        sent_role = False
        try:
            async for output in run_generation(engine, prepared, kwargs, request_id, cache_id, background, usage):
                last = output
                text = echo.feed(protocol.scrub(output.new_text))
                if text:
                    delta: Dict[str, Any] = {"content": text}
                    if not sent_role:
                        delta["role"] = "assistant"
                        sent_role = True
                    yield protocol.sse_chunk(chunk_id, model_name, delta, usage)
            tail = echo.finish()
            if tail:
                yield protocol.sse_chunk(chunk_id, model_name, {"content": tail}, usage)
            calls = protocol.tool_call_deltas(getattr(last, "tool_calls", None))
            if calls:
                yield protocol.sse_chunk(chunk_id, model_name, {"tool_calls": calls}, usage)
            finish = protocol.finish_reason(getattr(last, "finish_reason", None), bool(calls))
            yield protocol.sse_chunk(chunk_id, model_name, {"content": ""}, usage, finish)
            yield "data: [DONE]\n\n"
            _log_reuse(cache_id, usage)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.error("generation failed for cache=%s: %s\n%s", cache_id, exc,
                      "".join(f"  | {line}" for line in traceback.format_exc().splitlines(True)))
            yield f"data: {json.dumps({'error': f'{type(exc).__name__}: {exc}'})}\n\n"

    headers = {
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
        "X-Gezel-Reasoning-Open": "1" if protocol.prompt_opens_reasoning(prepared.prompt) else "0",
    }
    return StreamingResponse(events(), media_type="text/event-stream", headers=headers)


# ───────── Cache and lifecycle endpoints ─────────


@app.get("/health")
async def health():
    if HOST is None or HOST.engine is None:
        return JSONResponse({"status": "loading"}, status_code=503)
    return {"status": "ok", "vision": HOST.accepts_images()}


@app.post("/v1/cache/warm")
async def cache_warm(req: CacheWarmRequest):
    """Prefill the prompt so oMLX's cache holds it; content-keyed, so any
    later request that starts with these messages reuses it."""
    if any(m.images for m in req.messages):
        raise HTTPException(status_code=422, detail="Cache warm does not take images")
    messages = list(req.messages)
    if not any(m.role == "user" for m in messages):
        # Qwen-family templates refuse a prompt with no user turn. oMLX
        # stores the shared system prefix on its own, so a stand-in user
        # costs nothing a real turn would reuse.
        messages.append(ChatMessageReq(role="user", content="hi"))
    chat = ChatRequest(model=req.model, messages=messages, tools=req.tools,
                       chat_template_kwargs=req.chat_template_kwargs, max_tokens=1,
                       priority="background", cache_id=req.cache_id)
    engine, prepared, kwargs = await _admit(chat)
    request_id = f"gz-warm-{uuid.uuid4().hex[:12]}"
    usage = protocol.Usage(time.monotonic())
    async for _ in run_generation(engine, prepared, kwargs, request_id, req.cache_id, True, usage):
        pass
    return {"warmed": True, "cache_id": req.cache_id, "token_count": len(prepared.ids),
            "persisted": bool(req.persist and _ssd_cache_dir() is not None)}


@app.get("/v1/cache/stats")
async def cache_stats():
    return []


@app.delete("/v1/cache/{cache_id:path}")
async def cache_delete(cache_id: str):
    return {"evicted": False, "cache_id": cache_id}


@app.post("/admin/flush")
async def admin_flush(settle_ms: int = 0):
    """Wait (up to settle_ms, at most 60 s) for in-flight requests to finish.

    oMLX writes prompt-cache blocks to disk as it goes; there is no dirty
    in-memory state to flush, so settling is all a stop needs.
    """
    deadline = time.monotonic() + min(max(0, settle_ms), 60_000) / 1000
    settled = HOST.idle() if HOST else True
    while not settled and time.monotonic() < deadline:
        await asyncio.sleep(0.1)
        settled = HOST.idle() if HOST else True
    return {"flushed": 0, "settled": settled}


if __name__ == "__main__":
    uvicorn.run(app, host=ARGS.host, port=ARGS.port, log_level="info",
                timeout_graceful_shutdown=2)

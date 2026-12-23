"""oMLX's engine, set up for one model inside Gezel's MLX server process.

oMLX (https://github.com/jundot/omlx, Apache-2.0) ships an OpenAI server of
its own, but `omlx.server` builds its FastAPI app at import time, writes
`settings.json` and `~/.omlx/`, and adds an admin UI, auth and CORS. Gezel
uses only its engine layer: `EnginePool` -> `BatchedEngine` /
`VLMBatchedEngine` -> scheduler, with oMLX's paged SSD prompt cache, batched
Lightning MTP and its memory guard. Everything oMLX writes stays under the
state and cache folders Gezel passes in.

What Gezel adds here:
  * a view of the model folder with the MTP drafter merged in, which is what
    Lightning MTP loads (a catalog model folder is never modified: its files
    are pinned by hash);
  * request priority: an interactive request is queued ahead of background
    ones (oMLX admits strictly first come, first served);
  * the memory ceiling and wired limit the daemon planned.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger("gezel.omlx")

# Engine request id -> True for background work. Read on the engine thread
# when a request reaches the scheduler's queue.
_BACKGROUND: dict[str, bool] = {}
_BACKGROUND_LOCK = threading.Lock()


def configure_process_environment() -> None:
    """Offline, headless, and nothing written outside Gezel's folders."""
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    os.environ.setdefault("TRANSFORMERS_NO_ADVISORY_WARNINGS", "1")
    os.environ["OMLX_HEADLESS"] = "1"


def mark_background(request_id: str, background: bool) -> None:
    with _BACKGROUND_LOCK:
        if background:
            _BACKGROUND[request_id] = True
        else:
            _BACKGROUND.pop(request_id, None)


def forget_request(request_id: str) -> None:
    with _BACKGROUND_LOCK:
        _BACKGROUND.pop(request_id, None)


def _is_background(request_id: str) -> bool:
    with _BACKGROUND_LOCK:
        return _BACKGROUND.get(request_id, False)


def install_priority_queue() -> None:
    """Queue interactive requests ahead of background ones.

    oMLX's scheduler admits from the head of a plain deque and pushes
    deferred requests back with appendleft, so reordering at insertion is
    enough to keep the order. Requests already decoding are not paused:
    continuous batching admits an interactive request into the running batch
    as soon as a row is free, and the daemon keeps one row spare for it.
    """
    from omlx.scheduler import Scheduler

    if getattr(Scheduler.add_request, "_gezel_priority", False):
        return
    original = Scheduler.add_request

    def add_request(self, request):  # type: ignore[no-untyped-def]
        original(self, request)
        try:
            queue_ahead_of_background(self.waiting, request,
                                      lambda queued: _is_background(queued.request_id))
        except Exception as exc:  # never let ordering break admission
            logger.warning("priority reorder skipped: %s", exc)

    add_request._gezel_priority = True  # type: ignore[attr-defined]
    Scheduler.add_request = add_request


def close_omlx_code_pins() -> None:
    """Keep trust_remote_code off for every model, whatever oMLX has pinned.

    From 0.8.6, oMLX turns trust_remote_code on by itself for a model folder
    holding a file whose SHA-256 is in its own table (Qwen4, ERNIE 5.5). Gezel
    runs only the code it reviewed in gezel_vetted/, so the table is emptied
    before a model loads. The import is strict on purpose: if a later oMLX
    moves the table, the engine must fail to start, not trust it.
    """
    from omlx.patches import trusted_remote_code

    trusted_remote_code.TRUSTED_REMOTE_CODE.clear()


def queue_ahead_of_background(waiting: Any, request: Any, is_background) -> None:
    """Move a just-queued interactive request ahead of queued background ones.

    `waiting` is the scheduler's deque with `request` just appended. A
    background request keeps its place; an interactive one goes in front of
    the first background request, behind any interactive ones already
    waiting, so interactive requests stay first come, first served among
    themselves.
    """
    if is_background(request) or not waiting or waiting[-1] is not request:
        return
    for index, queued in enumerate(waiting):
        if queued is request:
            return
        if is_background(queued):
            waiting.pop()
            waiting.insert(index, request)
            return


def queue_position(engine: Any, request_id: str) -> Optional[int]:
    """How many requests wait ahead of this one, or None once it runs."""
    scheduler = scheduler_of(engine)
    if scheduler is None:
        return None
    try:
        for index, queued in enumerate(list(scheduler.waiting)):
            if queued.request_id == request_id:
                return index
    except Exception:
        return None
    return None


def scheduler_of(engine: Any) -> Any:
    core = getattr(engine, "_engine", None)
    inner = getattr(core, "engine", None)
    return getattr(inner, "scheduler", None) or getattr(core, "scheduler", None)


# ───────── MTP drafter view ─────────

_VIEW_MARKER = ".gezel-omlx-view.json"


def _drafter_is_gemma_assistant(drafter: Path) -> bool:
    try:
        config = json.loads((drafter / "config.json").read_text())
    except (OSError, ValueError):
        return False
    return str(config.get("model_type", "")).endswith("_assistant")


def _view_stamp(model: Path, drafter: Path) -> dict[str, Any]:
    def files(folder: Path) -> list[list[Any]]:
        out = []
        for entry in sorted(folder.iterdir()):
            if entry.is_file():
                stat = entry.stat()
                out.append([entry.name, stat.st_size, int(stat.st_mtime)])
        return out

    return {"version": 1, "model": str(model), "drafter": str(drafter),
            "modelFiles": files(model), "drafterFiles": files(drafter)}


def mtp_view(model: Path, drafter: Path, view: Path) -> Path:
    """A folder Lightning MTP can load: `model`'s files plus the drafter merged in.

    Shards are linked, never copied; `config.json`, the index and the merged
    MTP shard are the only new bytes. The view is rebuilt when either source
    folder changes, and reused otherwise.
    """
    stamp = _view_stamp(model, drafter)
    marker = view / _VIEW_MARKER
    try:
        if json.loads(marker.read_text()) == stamp:
            return view
    except (OSError, ValueError):
        pass

    staging = view.with_name(view.name + f".building-{os.getpid()}")
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    for entry in model.iterdir():
        if entry.name in ("config.json", "model.safetensors.index.json"):
            shutil.copy2(entry, staging / entry.name)
        elif entry.name == "manifest.json" or entry.name.startswith("."):
            continue
        else:
            target = entry.resolve()
            try:
                os.link(target, staging / entry.name)
            except OSError:
                os.symlink(target, staging / entry.name)

    started = time.time()
    if _drafter_is_gemma_assistant(drafter):
        from omlx.oq import combine_gemma4_assistant_mtp

        combine_gemma4_assistant_mtp(str(staging), str(drafter))
    else:
        _merge_mtp_head(staging, drafter)
    (staging / _VIEW_MARKER).write_text(json.dumps(stamp))
    shutil.rmtree(view, ignore_errors=True)
    view.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.replace(staging, view)
    except OSError:
        # Another replica of this model finished the same view first.
        shutil.rmtree(staging, ignore_errors=True)
        if json.loads(marker.read_text()) != stamp:
            raise
        return view
    print(f"[mtp] view built for {model.name} in {time.time() - started:.1f}s", flush=True)
    return view


def _merge_mtp_head(folder: Path, drafter: Path) -> None:
    """Qwen 3.5-family drafters are the model's MTP layer under another prefix."""
    import mlx.core as mx

    index_path = folder / "model.safetensors.index.json"
    if index_path.exists():
        index = json.loads(index_path.read_text())
    else:
        index = {"metadata": {}, "weight_map": {}}
        for shard in sorted(folder.glob("*.safetensors")):
            for key in mx.load(str(shard)):
                index["weight_map"][key] = shard.name
    weights: dict[str, Any] = {}
    for shard in sorted(drafter.glob("*.safetensors")):
        weights.update(mx.load(str(shard)))
    merged = {f"language_model.mtp.{key}": value for key, value in weights.items()}
    mx.save_safetensors(str(folder / "model-mtp.safetensors"), merged, metadata={"format": "mlx"})
    for key in merged:
        index["weight_map"][key] = "model-mtp.safetensors"
    index_path.write_text(json.dumps(index, indent=2))


# ───────── Engine ─────────


def weights_under_language_model(model_dir: Path) -> bool:
    """Whether every tensor name starts with `language_model.`.

    Some conversions of text models store their weights the way mlx-vlm
    lays out a multimodal checkpoint (mlx-community's LFM2.5-2.6B-4bit:
    600 of 600). mlx-lm's loader rejects them ("Received 600 parameters
    not in model"); mlx-vlm loads them. Reads only the index or the
    safetensors headers.
    """
    import struct

    names: list[str] = []
    index = model_dir / "model.safetensors.index.json"
    try:
        if index.exists():
            names = list(json.loads(index.read_text()).get("weight_map", {}))
        else:
            for shard in sorted(model_dir.glob("*.safetensors")):
                with open(shard, "rb") as fh:
                    size = struct.unpack("<Q", fh.read(8))[0]
                    header = json.loads(fh.read(size))
                names.extend(k for k in header if k != "__metadata__")
    except (OSError, ValueError, struct.error):
        return False
    return bool(names) and all(name.startswith("language_model.") for name in names)



def build_scheduler_config(
    *,
    max_concurrency: int,
    prefill_step_size: Optional[int],
    ssd_cache_dir: Optional[Path],
    ssd_cache_max_bytes: int,
    hot_cache_bytes: int,
    chunked_prefill: Optional[bool] = None,
) -> Any:
    """oMLX's `omlx serve` defaults, sized by what the daemon planned."""
    from omlx.scheduler import SchedulerConfig
    from omlx.settings import CacheSettings, SchedulerSettings

    scheduler = SchedulerSettings()
    cache = CacheSettings()
    # One row beyond the daemon's planned width: the engine gate lets one
    # interactive request in past a full set of background work, and it
    # should join the batch rather than wait for a row to free.
    rows = max(1, int(max_concurrency)) + 1
    config = SchedulerConfig(
        max_num_seqs=rows,
        completion_batch_size=rows,
        # On by default (oMLX's default is off): a long prefill must span
        # engine steps for a background request to be paused for a chat.
        chunked_prefill=True if chunked_prefill is None else chunked_prefill,
        prefill_speed_priority=(scheduler.prefill_priority == "speed"),
        decode_fairness=scheduler.decode_fairness,
        adaptive_decode_share=scheduler.concurrent_priority == "balanced",
        initial_cache_blocks=cache.initial_cache_blocks,
        paged_ssd_cache_dir=str(ssd_cache_dir) if ssd_cache_dir else None,
        hot_cache_only=False,
        paged_ssd_cache_max_size=ssd_cache_max_bytes if ssd_cache_dir else 0,
        paged_ssd_cache_auto_size=False,
        hot_cache_max_size=hot_cache_bytes if ssd_cache_dir else 0,
        hot_cache_write_through=cache.hot_cache_write_through,
        gdn_ssd_split_enabled=bool(ssd_cache_dir),
        gdn_ssd_pending_max_bytes=512 * 1024 * 1024,
        gdn_sidecar_state_dtype=cache.gdn_sidecar_state_dtype,
    )
    if prefill_step_size:
        config.prefill_step_size = int(prefill_step_size)
    return config


class EngineHost:
    """The pool, the one model it serves, and the memory guard around it."""

    def __init__(
        self,
        *,
        model_dir: Path,
        model_id: str,
        state_dir: Path,
        scheduler_config: Any,
        mtp: bool,
        memory_ceiling_bytes: int,
        text_only: bool = False,
        ssd_embeddings: bool = False,
    ) -> None:
        self.model_dir = model_dir
        self.model_id = model_id
        self.state_dir = state_dir
        self.scheduler_config = scheduler_config
        self.mtp = mtp
        self.ssd_embeddings = ssd_embeddings
        self.memory_ceiling_bytes = memory_ceiling_bytes
        self.text_only = text_only
        self.vision_tower = True
        self.pool: Any = None
        self.engine: Any = None
        self.enforcer: Any = None

    async def start(self) -> Any:
        from omlx.engine_pool import EnginePool
        from omlx.model_settings import ModelSettings, ModelSettingsManager

        import gezel_mlx_vetted_code as vetted

        close_omlx_code_pins()
        # Before anything reads the configs: a model that names reviewed
        # tokenizer/processor code gets Gezel's copy, or is refused.
        bundles = vetted.check_model_dir(self.model_dir)
        if bundles:
            classes = vetted.install(bundles)
            print(f"[vetted] {self.model_id}: reviewed {', '.join(classes)}", flush=True)

        models = self.state_dir / "models"
        shutil.rmtree(models, ignore_errors=True)
        models.mkdir(parents=True)
        os.symlink(self.model_dir, models / self.model_id)

        settings = ModelSettingsManager(self.state_dir)
        current = settings.get_settings(self.model_id)
        current.is_pinned = True
        current.mtp_enabled = self.mtp
        if self.ssd_embeddings:
            # oMLX keeps these tables resident whenever its ceiling allows,
            # while Gezel priced them on SSD. Each setting only applies to its
            # own architecture, so setting both is safe.
            current.qwen4_ple_ssd_offload = True
            current.deepseek_v41_engram_ssd_offload = True
            print("[engine] embedding tables served from SSD", flush=True)
        settings.set_settings(self.model_id, current)
        if not isinstance(current, ModelSettings):  # pragma: no cover - defensive
            raise RuntimeError("unexpected oMLX model settings type")

        self.pool = EnginePool(scheduler_config=self.scheduler_config)
        self.pool._settings_manager = settings
        self.pool.discover_models([str(models)], [self.model_id])
        entry = self.pool.get_entry(self.model_id)
        if entry is None:
            raise RuntimeError(f"oMLX found no loadable model at {self.model_dir}")
        if getattr(entry, "engine_type", None) == "batched" and weights_under_language_model(self.model_dir):
            entry.model_type = "vlm"
            entry.engine_type = "vlm"
            self.text_only = False
            self.vision_tower = False
            print("[engine] weights are stored under language_model.; loading through mlx-vlm", flush=True)

        if self.memory_ceiling_bytes > 0:
            from omlx.process_memory_enforcer import ProcessMemoryEnforcer

            enforcer = ProcessMemoryEnforcer(
                engine_pool=self.pool,
                memory_guard_tier="custom",
                memory_guard_custom_ceiling_gb=self.memory_ceiling_bytes / 1024**3,
                settings_manager=settings,
            )
            self.pool._process_memory_enforcer = enforcer
            self.pool._get_final_ceiling = enforcer.get_final_ceiling
            self.pool._get_admission_ceiling = enforcer.get_admission_ceiling
            self.pool._get_admission_soft_target = enforcer.get_admission_soft_target
            self.pool._get_residency_ceiling = enforcer.get_residency_ceiling
            enforcer.start()
            self.enforcer = enforcer

        self.engine = await self.pool.get_engine(self.model_id, force_lm=self.text_only)
        return self.engine

    async def stop(self) -> None:
        if self.enforcer is not None:
            try:
                await _maybe_await(self.enforcer.stop())
            except Exception as exc:
                logger.warning("memory guard stop failed: %s", exc)
        if self.pool is not None:
            await _maybe_await(self.pool.shutdown())

    def accepts_images(self) -> bool:
        from omlx.engine import VLMBatchedEngine

        if not self.vision_tower:
            return False
        return isinstance(self.engine, VLMBatchedEngine) or bool(
            getattr(self.engine, "accepts_image_input", False)
        )

    def idle(self) -> bool:
        engine = self.engine
        if engine is None:
            return True
        try:
            return not engine.has_active_requests()
        except Exception:
            return True


async def _maybe_await(value: Any) -> Any:
    if hasattr(value, "__await__"):
        return await value
    return value

"""Rebuild standalone MLX cache layers from their saved state.

Pure stdlib on purpose: cache_persist imports mlx at module top, and
spec_decode clones live cache layers through the same contract. Keeping the
reconstruction here lets spec_decode's gate suite run on a bare python3
(CI runners have no MLX venv) without importing mlx.

mlx-lm 0.32 dropped `meta_state` from its cache classes: offsets, window
sizes and padding now ride inside `state`, and `from_state` takes the state
alone. mlx-vlm's classes keep the split.
"""

from __future__ import annotations

import inspect
from typing import Any

# State APIs a cache layer class can use.
SPLIT_STATE_API = "meta"
STATE_ONLY_API = "state"


def layer_state_api(cls: type) -> str:
    """Which state API ``cls`` uses: split ``state`` + ``meta_state``, or
    ``state`` alone (mlx-lm 0.32+)."""
    from_state = getattr(cls, "from_state", None)
    if not callable(from_state):
        return SPLIT_STATE_API
    try:
        params = inspect.signature(from_state).parameters
    except (TypeError, ValueError):
        return SPLIT_STATE_API
    return SPLIT_STATE_API if len(params) >= 2 else STATE_ONLY_API


def rebuild_layer(cls: type, state: Any, meta_state: Any) -> Any:
    """Construct a standalone cache layer of ``cls`` from saved state.

    ``meta_state`` is ignored for a class on the state-only API, where the
    metadata is already part of ``state``.
    """
    if layer_state_api(cls) == STATE_ONLY_API:
        return cls.from_state(state)
    from_state = getattr(cls, "from_state", None)
    if callable(from_state):
        # from_state bypasses __init__'s required args such as
        # RotatingKVCache's `max_size`.
        try:
            return from_state(state, meta_state)
        except AttributeError:
            # The inherited from_state assigns state before meta_state, but
            # mlx-vlm's BufferedRotatingKVCache (Gemma 4 + MTP) reads
            # `offset` in its state setter, so every reload and prompt
            # snapshot of a Gemma 4 spec session failed on it. Fall through.
            pass
    # Metadata first so a state setter can read it, then again so the saved
    # values win over anything the state setter derived.
    instance = cls.__new__(cls)
    instance.meta_state = meta_state
    instance.state = state
    instance.meta_state = meta_state
    return instance

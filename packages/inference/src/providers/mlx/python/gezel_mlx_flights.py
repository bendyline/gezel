"""Requests in flight through the engine, and pausing background prefills for people.

oMLX admits strictly in order and finishes a prefill before the next, so a
chat that arrived during an 11k-token task prefill on qwen3.8-27b waited
about 20 s for it (the previous engine parked background work: 3.7 s).
Aborting a background request mid-prefill with oMLX's keep_cache stores the
prefix it has computed; the request is resubmitted once every waiting
person's request has its first token, and resumes from that prefix. This
needs chunked prefill (omlx_runtime turns it on), or a prefill runs inside
one engine step and cannot be interrupted. Requests already decoding are
left alone: a chat joins their batch.

Kept free of oMLX and MLX imports so gezel_mlx_flights_test.py can drive it
with a fake engine.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any, AsyncIterator, Callable, Dict, Optional

# A background prefill shorter than this finishes faster than it pauses.
PREEMPT_MIN_REMAINING_TOKENS = 2048
# Each pause keeps the computed prefix, but a request a busy chat keeps
# interrupting must still finish.
MAX_PREEMPTIONS = 3
RESUME_WAIT_S = 120.0
MARKER_INTERVAL_S = 8.0


class Flight:
    """One client request through the engine, across any resubmissions."""

    def __init__(self, request_id: str, cache_id: str, background: bool) -> None:
        self.request_id = request_id
        self.cache_id = cache_id
        self.background = background
        self.first_token = False
        self.preempted = False
        self.preemptions = 0
        self.ended = False


class FlightBook:
    """The requests in flight, keyed by their current engine request id."""

    def __init__(self, progress: Callable[[str], Optional[dict]],
                 say: Callable[[str], None] = lambda line: print(line, flush=True),
                 clock: Callable[[], float] = time.monotonic,
                 poll_s: float = 0.2) -> None:
        self.flights: Dict[str, Flight] = {}
        self.progress = progress  # engine request id -> {"processed", "total"} while prefilling
        self.say = say
        self.clock = clock
        self.poll_s = poll_s

    async def preempt_for(self, engine: Any, interactive: Flight) -> int:
        """Pause long background prefills so `interactive` starts now; return how many."""
        paused = 0
        for flight in list(self.flights.values()):
            if (not flight.background or flight.first_token or flight.preempted or flight.ended
                    or flight.preemptions >= MAX_PREEMPTIONS):
                continue
            entry = self.progress(flight.request_id)
            if not entry:
                continue
            remaining = int(entry.get("total") or 0) - int(entry.get("processed") or 0)
            if remaining < PREEMPT_MIN_REMAINING_TOKENS:
                continue
            flight.preempted = True
            flight.preemptions += 1
            if await engine.abort_request(flight.request_id):
                self.say(f"[batch] paused cache={flight.cache_id} for={interactive.cache_id}")
                paused += 1
            else:
                flight.preempted = False
        return paused

    def people_waiting(self) -> bool:
        return any(not f.background and not f.first_token and not f.ended
                   for f in self.flights.values())

    async def wait_to_resume(self, flight: Flight) -> None:
        """Hold a paused request until no person's request still waits for its first token."""
        started = self.clock()
        last_marker = started
        while self.clock() - started < RESUME_WAIT_S and self.people_waiting():
            await asyncio.sleep(self.poll_s)
            if self.clock() - last_marker >= MARKER_INTERVAL_S:
                # Liveness for the paused request's own watchdog.
                self.say(f"[batch] paused cache={flight.cache_id} for=chat")
                last_marker = self.clock()
        self.say(f"[batch] admitted cache={flight.cache_id} waited={self.clock() - started:.1f}s")

    async def run(self, engine: Any, request_id: str, cache_id: str, background: bool,
                  submit: Callable[[str], AsyncIterator[Any]],
                  on_submit: Callable[[str], None] = lambda _id: None,
                  on_settle: Callable[[str], None] = lambda _id: None) -> AsyncIterator[Any]:
        """The engine's outputs for one client request, across pauses.

        `submit(engine_id)` starts the request in the engine and yields its
        outputs. A paused background request (it had produced no tokens) is
        resubmitted under `<request_id>-r<n>` and keeps streaming to the same
        client.
        """
        flight = Flight(request_id, cache_id, background)
        engine_id = request_id
        attempt = 0
        try:
            while True:
                flight.request_id = engine_id
                self.flights[engine_id] = flight
                on_submit(engine_id)
                if not background:
                    await self.preempt_for(engine, flight)
                paused = False
                try:
                    async for output in submit(engine_id):
                        if flight.preempted and not flight.first_token and output.finished:
                            paused = True
                            break
                        if output.completion_tokens or output.new_text:
                            flight.first_token = True
                        yield output
                        if output.finished:
                            break
                finally:
                    self.flights.pop(engine_id, None)
                    on_settle(engine_id)
                if not paused:
                    return
                await self.wait_to_resume(flight)
                flight.preempted = False
                attempt += 1
                engine_id = f"{request_id}-r{attempt}"
        finally:
            flight.ended = True

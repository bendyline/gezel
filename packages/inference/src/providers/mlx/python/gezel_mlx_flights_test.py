"""Stdlib tests for gezel_mlx_flights.py, with a fake engine.

Run: python3 gezel_mlx_flights_test.py
"""

import asyncio
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import gezel_mlx_flights as flights  # noqa: E402


def out(text="", finished=False, reason=None):
    return SimpleNamespace(new_text=text, completion_tokens=1 if text else 0,
                           finished=finished, finish_reason=reason)


class FakeEngine:
    """Each engine id prefills for `prefill_steps` ticks, then streams `tokens` words.

    An abort while prefilling ends that id's stream with an abort output, as
    oMLX's collector does.
    """

    def __init__(self, prefill_steps=5, tokens=3):
        self.prefill_steps = prefill_steps
        self.tokens = tokens
        self.progress = {}
        self.aborted = set()
        self.submitted = []

    async def abort_request(self, engine_id):
        if engine_id in self.progress:
            self.aborted.add(engine_id)
            return True
        return False

    async def stream(self, engine_id, total=10_000, steps=None):
        self.submitted.append(engine_id)
        steps = self.prefill_steps if steps is None else steps
        for step in range(steps):
            self.progress[engine_id] = {"processed": step * total // max(steps, 1), "total": total}
            await asyncio.sleep(0.01)
            if engine_id in self.aborted:
                self.progress.pop(engine_id, None)
                yield out(finished=True, reason="abort")
                return
        self.progress.pop(engine_id, None)
        for i in range(self.tokens):
            await asyncio.sleep(0.005)
            yield out(f"w{i} ", finished=i == self.tokens - 1, reason="stop" if i == self.tokens - 1 else None)


def book(engine, lines):
    return flights.FlightBook(progress=engine.progress.get, say=lines.append, poll_s=0.005)


async def collect(gen):
    return "".join(o.new_text for o in [o async for o in gen])


def test_a_chat_pauses_a_long_background_prefill_which_then_resumes():
    async def main():
        engine = FakeEngine(prefill_steps=20)
        lines = []
        b = book(engine, lines)
        bg = asyncio.create_task(collect(b.run(engine, "bg", "task-1", True, lambda i: engine.stream(i))))
        await asyncio.sleep(0.05)
        fg = await collect(b.run(engine, "fg", "chat-1", False, lambda i: engine.stream(i, total=1000, steps=1)))
        text = await bg
        assert fg == "w0 w1 w2 ", fg
        assert text == "w0 w1 w2 ", text
        assert engine.submitted == ["bg", "fg", "bg-r1"], engine.submitted
        assert "[batch] paused cache=task-1 for=chat-1" in lines, lines
        assert any(line.startswith("[batch] admitted cache=task-1") for line in lines), lines
        assert b.flights == {}
    asyncio.run(main())


def test_a_short_background_prefill_is_left_to_finish():
    async def main():
        engine = FakeEngine(prefill_steps=20)
        lines = []
        b = book(engine, lines)
        bg = asyncio.create_task(collect(b.run(engine, "bg", "task-1", True,
                                               lambda i: engine.stream(i, total=1500))))
        await asyncio.sleep(0.05)
        await collect(b.run(engine, "fg", "chat-1", False, lambda i: engine.stream(i, steps=1)))
        await bg
        assert engine.submitted == ["bg", "fg"], engine.submitted
        assert not any("paused" in line for line in lines), lines
    asyncio.run(main())


def test_decoding_and_interactive_requests_are_never_paused():
    async def main():
        engine = FakeEngine(prefill_steps=1, tokens=30)
        lines = []
        b = book(engine, lines)
        other = asyncio.create_task(collect(b.run(engine, "chat-a", "chat-a", False, lambda i: engine.stream(i, steps=20))))
        decoding = asyncio.create_task(collect(b.run(engine, "bg", "task-1", True, lambda i: engine.stream(i))))
        await asyncio.sleep(0.05)
        await collect(b.run(engine, "chat-b", "chat-b", False, lambda i: engine.stream(i, steps=1)))
        await other
        await decoding
        assert not any("paused" in line for line in lines), lines
        assert "bg-r1" not in engine.submitted and "chat-a-r1" not in engine.submitted
    asyncio.run(main())


def test_a_request_is_paused_at_most_max_preemptions_times():
    async def main():
        engine = FakeEngine(prefill_steps=40)
        lines = []
        b = book(engine, lines)
        bg = asyncio.create_task(collect(b.run(engine, "bg", "task-1", True, lambda i: engine.stream(i))))
        for n in range(flights.MAX_PREEMPTIONS + 2):
            await asyncio.sleep(0.04)
            await collect(b.run(engine, f"fg{n}", f"chat-{n}", False, lambda i: engine.stream(i, steps=1)))
        assert await bg == "w0 w1 w2 "
        resubmits = [s for s in engine.submitted if s.startswith("bg-r")]
        assert len(resubmits) == flights.MAX_PREEMPTIONS, engine.submitted
    asyncio.run(main())


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for test in tests:
        test()
    print(f"PASS gezel_mlx_flights ({len(tests)} tests)")

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EnginePhaseEvent } from '@bendyline/gezel-inference/internal/providers/streaming-session';
import { describe, expect, it } from 'vitest';

import { MlxProvider } from '@bendyline/gezel-inference/internal/providers/mlx/provider';

/**
 * A supervised engine has ONE stdout shared by every session running on it, so
 * a phase parsed from a log line reaches all of them. That is right for
 * whole-engine phases and wrong for per-request progress: with two sessions on
 * one engine, the one streaming its reply drew the other's prefill bar — at
 * the other's token total — and it flickered, because each of its own content
 * deltas cleared the bar that the neighbour's next `Prefill:` line re-drew.
 *
 * The sidecar now stamps each prefill marker with the owning `cache_id`, and
 * the fanout routes on it. Untagged phases still broadcast, so an engine that
 * doesn't emit the tag degrades to the old behaviour rather than going dark.
 */
interface FakeSession {
  seen: EnginePhaseEvent[];
  ownsCacheId(cacheId: string): boolean;
  publishEnginePhase(event: EnginePhaseEvent): void;
}

function session(id: string): FakeSession {
  const seen: EnginePhaseEvent[] = [];
  return {
    seen,
    ownsCacheId: (cacheId) => cacheId === id,
    publishEnginePhase: (event) => void seen.push(event),
  };
}

function providerWith(...sessions: FakeSession[]): MlxProvider {
  const p = new MlxProvider({ baseUrl: 'http://127.0.0.1:6229' });
  for (const s of sessions) p._registerActiveSession(s as never);
  return p;
}

describe('MLX engine-phase fanout', () => {
  it('delivers a tagged prefill marker only to its owner', () => {
    const a = session('sess-a');
    const b = session('sess-b');
    const p = providerWith(a, b);

    p.onStdoutLine('[mlx] Prefill:  46%|          | 28672/62915 [batched] cache=sess-b');

    expect(a.seen).toHaveLength(0);
    expect(b.seen.map((e) => e.progress)).toEqual([0.46]);
  });

  it('broadcasts untagged phases to every session', () => {
    const a = session('sess-a');
    const b = session('sess-b');
    const p = providerWith(a, b);

    // Engine-wide: both sessions are affected by the model loading.
    p.onStdoutLine('[mlx] Loading model from: /models/qwen');
    // Untagged prefill — an engine without the tag must not go dark.
    p.onStdoutLine('[mlx] Prefill:   9%|          | 2048/22528 [batched]');

    expect(a.seen.map((e) => e.phase)).toEqual(['loading_model', 'prefill']);
    expect(b.seen.map((e) => e.phase)).toEqual(['loading_model', 'prefill']);
  });

  it('does not dedupe two subs whose markers render identically', () => {
    const a = session('sess-a');
    const b = session('sess-b');
    const p = providerWith(a, b);

    // Same percentage and same totals — only the owner differs. Keying the
    // repeat-suppressor on detail alone dropped the second one, stalling that
    // session's bar at whatever it last saw.
    p.onStdoutLine('[mlx] Prefill:  50%|          | 1024/2048 [batched] cache=sess-a');
    p.onStdoutLine('[mlx] Prefill:  50%|          | 1024/2048 [batched] cache=sess-b');

    expect(a.seen).toHaveLength(1);
    expect(b.seen).toHaveLength(1);
  });

  it('catches a late joiner up on engine-wide phases only', () => {
    // A session registering mid-run replays the last phase so a chat opened
    // during a long weight load shows what the engine is doing. But a TAGGED
    // phase belongs to one session's prefill — replaying it is how a fresh
    // chat would inherit a neighbour's progress bar, which is the same
    // fanout bug one level removed.
    const a = session('sess-a');
    const p = providerWith(a);

    p.onStdoutLine('[mlx] Loading model from: /models/qwen');
    const late = session('sess-late');
    p._registerActiveSession(late as never);
    expect(late.seen.map((e) => e.phase)).toEqual(['loading_model']);

    const tagged = session('sess-tagged');
    p.onStdoutLine('[mlx] Prefill:  20%|          | 400/2048 [batched] cache=sess-a');
    p._registerActiveSession(tagged as never);
    expect(tagged.seen).toHaveLength(0);
  });

  it('drops a tagged marker no live session owns', () => {
    const a = session('sess-a');
    const p = providerWith(a);

    p.onStdoutLine('[mlx] Prefill:  10%|          | 200/2048 [batched] cache=sess-gone');

    expect(a.seen).toHaveLength(0);
  });
});

describe('the engine server/parser format contract', () => {
  const server = readFileSync(
    join(import.meta.dirname, '../../../../inference/src/providers/mlx/python/gezel_mlx_server.py'),
    'utf8',
  );

  it('the server stamps each prefill and queue marker with its own cache id', () => {
    // Nothing type-checks across the two languages: the server's print and
    // the parser's regex agree by hand. A marker without its owner would
    // re-arm every session's watchdog, or none.
    const watcher = server.slice(server.indexOf('async def watch_queue'));
    expect(watcher).toContain('f"[batched] cache={cache_id}"');
    expect(watcher).toContain('print(f"[batch] waiting cache={cache_id} ahead={ahead}"');
    expect(watcher).toContain('print(f"[batch] admitted cache={cache_id} waited=');
  });

  it('routes the prefill line the server prints to its owner', () => {
    const owner = session('sess-a');
    const other = session('sess-b');
    const p = providerWith(owner, other);
    p.onStdoutLine(
      '[mlx] Prefill: 38%|          | 4096/10562 [00:00, 831.0tok/s] [batched] cache=sess-a',
    );
    expect(owner.seen).toHaveLength(1);
    expect(other.seen).toHaveLength(0);
  });
});

describe('engine wave-scheduling markers', () => {
  it('delivers every repeat of a waiting marker to its owner alone', () => {
    // The repeats are the point: each one is liveness that re-arms the
    // waiting session's watchdog, so the repeat filter must not eat them.
    const held = session('sess-held');
    const running = session('sess-running');
    const p = providerWith(held, running);
    const line = '[mlx] [batch] waiting cache=sess-held ahead=0 behind=sess-running';
    p.onStdoutLine(line);
    p.onStdoutLine(line);
    p.onStdoutLine(line);
    expect(held.seen).toHaveLength(3);
    expect(held.seen[0]?.engineQueue).toEqual({
      state: 'waiting',
      ahead: 0,
      behind: ['sess-running'],
    });
    expect(running.seen).toHaveLength(0);
  });

  it('is never replayed to a late joiner and is not mistaken for prefill work', () => {
    const held = session('sess-held');
    const p = providerWith(held);
    const since = Date.now() - 1;
    p.onStdoutLine('[mlx] [batch] waiting cache=sess-held ahead=1 behind=sess-a,sess-b');
    const late = session('sess-late');
    p._registerActiveSession(late as never);
    expect(late.seen).toHaveLength(0);
    // "The engine was busy prefilling for someone else" must stay reserved
    // for real prefill: a hold marker names the HELD session, not the busy one.
    expect(p.prefillForOtherSessionSince('sess-other', since)).toBeNull();
  });

  it('parses the queue lines the engine server prints, and the older paused form', () => {
    const held = session('s1');
    const parked = session('bg');
    const p = providerWith(held, parked);
    p.onStdoutLine('[batch] waiting cache=s1 ahead=2 behind=r1,r2');
    p.onStdoutLine('[batch] waiting cache=s1 ahead=0 behind=-');
    p.onStdoutLine('[batch] paused cache=bg for=chat');
    p.onStdoutLine('[batch] admitted cache=s1 waited=12.3s');
    expect(held.seen.map((e) => e.engineQueue)).toEqual([
      { state: 'waiting', ahead: 2, behind: ['r1', 'r2'] },
      { state: 'waiting', ahead: 0, behind: [] },
      { state: 'admitted' },
    ]);
    expect(parked.seen.map((e) => e.engineQueue)).toEqual([{ state: 'paused', behind: ['chat'] }]);
  });

  it('ignores the diagnostic queued line', () => {
    const held = session('s1');
    const p = providerWith(held);
    p.onStdoutLine(
      '[batch] queued request=chatcmpl-1 cache=s1 priority=interactive ahead=0 behind=bg',
    );
    expect(held.seen).toHaveLength(0);
  });
});

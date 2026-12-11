import { GezelSdkError } from '@bendyline/gezel-app-sdk/browser';
import type { PortableInference } from '@bendyline/gezel/mobile-inference';

/**
 * Who holds a phone's one text engine, across every client of the same native
 * runtime. The engine admits one request at a time, and a turn is many: each
 * round of the model is its own request, so between two rounds a chat could
 * take the engine and the turn's next round would fail. A turn therefore
 * holds the engine from its first round to its last.
 */
interface Holders {
  turn: string | null;
  chats: number;
}

const engines = new WeakMap<PortableInference, Holders>();

function holdersOf(inference: PortableInference): Holders {
  let holders = engines.get(inference);
  if (!holders) {
    holders = { turn: null, chats: 0 };
    engines.set(inference, holders);
  }
  return holders;
}

/** Holds the engine for a whole turn. Throws `turn_busy` while anything else holds it. */
export function claimEngineForTurn(inference: PortableInference, turnId: string): () => void {
  const holders = holdersOf(inference);
  if (holders.turn !== null || holders.chats > 0)
    throw new GezelSdkError(
      holders.turn !== null
        ? 'Another turn is running on this phone. Wait for it or stop it.'
        : 'A response is running on this phone. Wait for it or stop it.',
      { code: 'turn_busy' },
    );
  holders.turn = turnId;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (holders.turn === turnId) holders.turn = null;
  };
}

/** Holds the engine for one chat request. Throws `busy` while a turn holds it. */
export function claimEngineForChat(inference: PortableInference): () => void {
  const holders = holdersOf(inference);
  if (holders.turn !== null)
    throw new GezelSdkError('A turn is running on this phone. Wait for it or stop it.', {
      code: 'busy',
    });
  holders.chats += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders.chats -= 1;
  };
}

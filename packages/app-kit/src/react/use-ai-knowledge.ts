import { useMemo, useRef, useState } from 'react';
import type { ChatApi } from '../port/chat-once.js';
import type { AiChatEvidence, AiChatKnowledge } from '../port/knowledge.js';
import { mergeAiKnowledge } from '../port/knowledge.js';

function sameEvidence(a: readonly AiChatEvidence[], b: readonly AiChatEvidence[]): boolean {
  return a.length === b.length && a.every((passage, index) => passage.text === b[index]?.text);
}

/**
 * Whether `next` keeps the run's `[n]` numbers meaning one passage each. A
 * continuation that retrieves different passages numbers them from 1 again.
 */
function numberingHolds(current: AiChatKnowledge | null, next: AiChatKnowledge): boolean {
  return (
    current?.outcome !== 'used' ||
    next.outcome !== 'used' ||
    sameEvidence(current.evidence, next.evidence)
  );
}

/**
 * Track what knowledge catalogs added to a run of requests. Send the run's
 * requests through the returned `ai`; `reset` starts a new run, and anything a
 * superseded run reports afterwards is ignored. `citable` says every `[n]` in
 * the run's output means one known passage.
 *
 * Ported from DocBlocks' `Ai/ai-knowledge.ts`.
 */
export function useAiKnowledge(ai: ChatApi) {
  const [run, setRun] = useState<{ knowledge: AiChatKnowledge | null; citable: boolean }>({
    knowledge: null,
    citable: true,
  });
  const runRef = useRef(0);
  const helpers = useMemo(() => {
    const tapped: ChatApi = {
      chat(request, onEvent) {
        const started = runRef.current;
        return ai.chat(request, (event) => {
          if (event.kind === 'knowledge' && started === runRef.current) {
            setRun((current) => ({
              knowledge: mergeAiKnowledge(current.knowledge, event.knowledge),
              citable: current.citable && numberingHolds(current.knowledge, event.knowledge),
            }));
          }
          onEvent(event);
        });
      },
    };
    const reset = () => {
      runRef.current += 1;
      setRun({ knowledge: null, citable: true });
    };
    // `ai` and `reset` stay stable across renders, for effect and callback deps.
    return { ai: tapped, reset };
  }, [ai]);
  return { knowledge: run.knowledge, citable: run.citable, ...helpers };
}

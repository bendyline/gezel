/**
 * The local turn's step fold (core local-loop/turn-step-fold.ts) over the
 * paired-server transcript. B is stateless and sees A's whole tool loop as
 * prior messages, so only A can fold the turn's own older steps; it does so on
 * a view in the fold's message shape and applies the same cut to the wire
 * transcript.
 */
import {
  type FoldableMessage,
  type TurnStepFoldResult,
  type TurnStepFoldState,
  foldTurnSteps,
} from '@bendyline/gezel/local-loop';
import type { PriorMessageWire } from './wire.js';

function foldableView(message: PriorMessageWire): FoldableMessage {
  if (message.role === 'tool') {
    return { role: 'tool', content: message.content, tool_call_id: message.toolCallId };
  }
  if ('toolCalls' in message) {
    return {
      role: 'assistant',
      content: message.content,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        function: { name: call.name, arguments: call.arguments },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

/**
 * Fold the older steps of the turn that opens at `turnStart` in
 * `priorMessages`, in place. The request keeps its images; only its text gains
 * the record. Null, with the transcript untouched, when there is nothing worth
 * folding.
 */
export function foldRemoteTurnSteps(args: {
  priorMessages: PriorMessageWire[];
  turnStart: number;
  previous: TurnStepFoldState | null;
  limitChars: number;
  allow?: () => boolean;
}): TurnStepFoldResult | null {
  const { priorMessages, turnStart, previous } = args;
  const request = priorMessages[turnStart];
  if (request?.role !== 'user') return null;
  const view = priorMessages.map(foldableView);
  // The fold knows its earlier note by the request's identity; the view is
  // rebuilt each time, so hand back the object it wrote while the text matches.
  if (previous && previous.request.content === request.content) view[turnStart] = previous.request;
  const fold = foldTurnSteps({
    messages: view,
    turnStart,
    previous,
    limitChars: args.limitChars,
    allow: args.allow,
  });
  if (!fold) return null;
  priorMessages.splice(turnStart + 1, fold.removed);
  priorMessages[turnStart] = { ...request, content: fold.state.request.content ?? request.content };
  return fold;
}

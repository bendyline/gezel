/**
 * What a request is doing while a person waits: the phase in words, the time
 * it has taken, and what has arrived.
 *
 * Ported from DocBlocks' `Ai/AiGenerationStatus.tsx` and `Ai/model-name.ts`.
 */

import { useEffect, useState } from 'react';
import type { AiChatProgress } from '../port/chat.js';

export interface GenerationState {
  readonly progress: AiChatProgress | null;
  readonly startedAt: number;
  readonly lastActivityAt: number;
}

/**
 * A model's name as status lines show it: the label without a trailing
 * technical parenthetical, "Inkling 2 Mini" for "Inkling 2 Mini (26B-A3B,
 * NVFP4)". Only a parenthetical holding a digit goes, so "Whisper base
 * (English)" keeps its words. Pickers keep the whole label.
 */
export function modelShortName(label: string): string {
  const trimmed = label.trim();
  return trimmed.replace(/\s*\([^()]*\d[^()]*\)$/u, '') || trimmed;
}

export interface GenerationLabels {
  /** Each phase in words, naming the model where its name is known. */
  readonly phase: (phase: AiChatProgress['phase'], model: string | null) => string;
  readonly waiting: string;
  readonly elapsed: (duration: string) => string;
  readonly tokens: (count: number) => string;
  readonly characters: (count: number) => string;
  readonly speed: (tokensPerSecond: number) => string;
  readonly lastUpdate: (duration: string) => string;
  readonly noUpdates: string;
}

export const DEFAULT_GENERATION_LABELS: GenerationLabels = Object.freeze({
  phase: (phase: AiChatProgress['phase'], model: string | null) => {
    switch (phase) {
      case 'starting':
        return `Waiting for ${model ?? 'model'}…`;
      case 'queued':
        return model ? `Waiting for ${model} to be free…` : 'Waiting for an available model…';
      case 'loading_model':
        return `Loading ${model ?? 'model'}…`;
      case 'prefill':
        return 'Processing input (prefill)…';
      case 'reasoning':
        return 'Thinking…';
      default:
        return 'Writing…';
    }
  },
  waiting: 'Waiting for response…',
  elapsed: (duration: string) => `${duration} elapsed`,
  tokens: (count: number) => `${count.toLocaleString()} tokens generated`,
  characters: (count: number) => `${count.toLocaleString()} characters received`,
  speed: (tokensPerSecond: number) => `${tokensPerSecond.toFixed(1)} tokens/s`,
  lastUpdate: (duration: string) => `Last update ${duration} ago`,
  noUpdates: 'No progress updates received',
});

function duration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

export interface GenerationStatusProps {
  readonly state: GenerationState;
  /** Characters received so far, shown when the engine reports no token count. */
  readonly characters: number;
  /** The label of the model answering, when the caller knows it. */
  readonly model?: string | null;
  readonly labels?: Partial<GenerationLabels>;
}

export function GenerationStatus({ state, characters, model, labels }: GenerationStatusProps) {
  const words = { ...DEFAULT_GENERATION_LABELS, ...labels };
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const progress = state.progress;
  const name = model?.trim() ? modelShortName(model) : null;
  const label = progress ? words.phase(progress.phase, name) : words.waiting;
  // This measures prompt processing, never completion of the whole response.
  const percent = progress?.phase === 'prefill' ? progress.percent : null;
  const details = [words.elapsed(duration(now - state.startedAt))];
  if (progress?.outputTokens != null) details.push(words.tokens(progress.outputTokens));
  else if (characters > 0) details.push(words.characters(characters));
  if (progress?.tokensPerSecond != null) details.push(words.speed(progress.tokensPerSecond));
  if (now - state.lastActivityAt >= 15_000) {
    details.push(
      progress || characters > 0
        ? words.lastUpdate(duration(now - state.lastActivityAt))
        : words.noUpdates,
    );
  }

  return (
    <div className="gk-generation">
      <output className="gk-generation-label">
        <span className="gk-spinner" aria-hidden="true" />
        {label}
        {percent != null ? ` ${Math.floor(percent)}%` : ''}
      </output>
      {percent != null && (
        <progress aria-label={label.replace('…', '')} max={100} value={percent} />
      )}
      {/* Counters and the clock stay readable without announcing every tick. */}
      <p className="gk-generation-details" aria-live="off">
        {details.join(' · ')}
      </p>
    </div>
  );
}

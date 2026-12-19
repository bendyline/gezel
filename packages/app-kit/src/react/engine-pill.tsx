/**
 * A light in an app's title bar for the AI inside the app: how much memory its
 * models hold beside everything else, and on a click, which models they are
 * and how busy.
 *
 * A small version of the engine pill in Gezel's own title bar. It only looks:
 * nothing here loads, stops or configures a model.
 */

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type {
  AiActivity,
  AiActivityMemory,
  AiActivityModel,
  ReadAiActivity,
} from '../port/activity.js';
import { formatDownloadSize } from './labels.js';

/** How often to look while there is something to follow, and while there is not. */
const BUSY_PAUSE_MS = 2_000;
const QUIET_PAUSE_MS = 5_000;
/** More squares than this say less than the words beside them. */
const MOST_SQUARES = 16;

export interface EnginePillLabels {
  /** On the pill itself. */
  readonly name: string;
  readonly panel: string;
  /** The pill in words, for a tooltip and for screen readers. */
  readonly summary: (activity: AiActivity) => string;
  readonly unread: string;
  readonly nothingLoaded: string;
  readonly memoryKind: (kind: AiActivityMemory['kind']) => string;
  readonly memoryTotal: (size: string) => string;
  readonly ai: string;
  readonly other: string;
  readonly free: string;
  readonly about: (size: string) => string;
  readonly reserved: (size: string) => string;
  readonly state: (model: AiActivityModel) => string;
  readonly atOnce: (slots: number) => string;
  readonly waiting: (count: number) => string;
  /** `minutes` is 0 for less than one. */
  readonly unloads: (minutes: number) => string;
}

export const DEFAULT_ENGINE_PILL_LABELS: EnginePillLabels = Object.freeze({
  name: 'AI',
  panel: 'AI in this app',
  summary: ({ models, memory }: AiActivity) => {
    if (models.length === 0) {
      const none = 'AI: no model in memory';
      return memory?.otherBytes
        ? `${none}, and everything else uses ${sizeOf(memory.otherBytes)} of ${sizeOf(memory.totalBytes)}`
        : none;
    }
    const doing = models.some(({ state }) => state === 'working')
      ? 'working'
      : models.some(({ state }) => state === 'loading')
        ? 'loading a model'
        : 'ready';
    if (!memory) return `AI: ${doing}`;
    const size = `${memory.approximate ? 'about ' : ''}${sizeOf(memory.aiBytes)}`;
    const ai = `AI: ${doing}, using ${size} of ${sizeOf(memory.totalBytes)}`;
    return memory.otherBytes === null
      ? ai
      : `${ai}, and everything else ${sizeOf(memory.otherBytes)}`;
  },
  unread: 'What AI is doing could not be read. Trying again.',
  nothingLoaded: 'No model is in memory. One loads when there is work for it.',
  memoryKind: (kind: AiActivityMemory['kind']) => (kind === 'vram' ? 'Graphics memory' : 'Memory'),
  memoryTotal: (size: string) => `${size} in all`,
  ai: 'AI in this app',
  other: 'Everything else',
  free: 'Free',
  about: (size: string) => `about ${size}`,
  reserved: (size: string) => `${size} set aside`,
  state: ({ state, running }: AiActivityModel) =>
    state === 'loading'
      ? 'Loading'
      : state === 'idle'
        ? 'Ready'
        : `Working on ${running.toLocaleString()} ${running === 1 ? 'request' : 'requests'}`,
  atOnce: (slots: number) =>
    slots === 1 ? 'one at a time' : `up to ${slots.toLocaleString()} at once`,
  waiting: (count: number) => `${count.toLocaleString()} waiting`,
  unloads: (minutes: number) =>
    minutes === 0 ? 'unloads in less than a minute' : `unloads in about ${minutes} min`,
});

export interface EnginePillProps {
  /**
   * Says what the app's AI does now. Keep the same function between renders.
   * While it answers null, nothing is shown.
   */
  readonly read: ReadAiActivity;
  readonly labels?: Partial<EnginePillLabels>;
}

/** Needs no `<AiProvider>`. Everything comes from `read`, which is asked only while the page is visible. */
export function EnginePill(props: EnginePillProps) {
  const labels = { ...DEFAULT_ENGINE_PILL_LABELS, ...props.labels };
  const [isOpen, setIsOpen] = useState(false);
  const { activity, hasFailed } = useAiActivity(props.read, isOpen);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!isOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setIsOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setIsOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [isOpen]);

  if (!activity && !hasFailed) return null;
  const isActive = activity?.models.some(({ state }) => state !== 'idle') ?? false;
  const summary = activity ? labels.summary(activity) : labels.unread;
  const { aiBytes = 0, otherBytes = 0, totalBytes = 0 } = activity?.memory ?? {};
  return (
    <div className="gk-engine" ref={root}>
      <button
        ref={button}
        type="button"
        className="gk-engine-pill"
        aria-label={summary}
        title={isOpen ? undefined : summary}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        data-active={isActive || undefined}
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="gk-engine-light" />
        {labels.name}
        <span className="gk-engine-bar">
          <span className="gk-engine-fill" style={{ width: share(aiBytes, totalBytes) }} />
          <span className="gk-engine-other" style={{ width: share(otherBytes ?? 0, totalBytes) }} />
        </span>
      </button>
      {isOpen && (
        <section id={panelId} className="gk-engine-panel" aria-label={labels.panel}>
          {!activity ? (
            <p className="gk-hint">{labels.unread}</p>
          ) : (
            <>
              {activity.memory && <Memory memory={activity.memory} labels={labels} />}
              {activity.models.length === 0 ? (
                <p className="gk-hint">{labels.nothingLoaded}</p>
              ) : (
                <ul className="gk-engine-models">
                  {activity.models.map((model) => (
                    <Model key={model.id} model={model} labels={labels} />
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

function Memory({ memory, labels }: { memory: AiActivityMemory; labels: EnginePillLabels }) {
  const { aiBytes, otherBytes, totalBytes } = memory;
  const ai = sizeOf(aiBytes);
  return (
    <div className="gk-engine-memory">
      <p className="gk-engine-heading">
        <strong>{labels.memoryKind(memory.kind)}</strong>
        <span>{labels.memoryTotal(sizeOf(totalBytes))}</span>
      </p>
      {/* The list below has the same amounts in words. */}
      <div className="gk-engine-meter" aria-hidden="true">
        <span data-part="ai" style={{ width: share(aiBytes, totalBytes) }} />
        <span data-part="other" style={{ width: share(otherBytes ?? 0, totalBytes) }} />
      </div>
      <dl>
        <Amount part="ai" name={labels.ai} size={memory.approximate ? labels.about(ai) : ai} />
        {otherBytes !== null && (
          <>
            <Amount part="other" name={labels.other} size={sizeOf(otherBytes)} />
            <Amount
              part="free"
              name={labels.free}
              size={sizeOf(Math.max(0, totalBytes - aiBytes - otherBytes))}
            />
          </>
        )}
      </dl>
    </div>
  );
}

function Amount({ part, name, size }: { part: string; name: string; size: string }) {
  return (
    <div>
      <dt data-part={part}>{name}</dt>
      <dd>{size}</dd>
    </div>
  );
}

function Model({ model, labels }: { model: AiActivityModel; labels: EnginePillLabels }) {
  const { running, slots, waiting, reservedBytes, unloadsAt } = model;
  const facts: ReactNode[] = [labels.state(model)];
  if (slots > 0) facts.push(labels.atOnce(slots));
  if (waiting > 0) facts.push(labels.waiting(waiting));
  if (model.state === 'idle' && unloadsAt !== null) {
    const minutes = Math.floor(Math.max(0, unloadsAt - Date.now()) / 60_000);
    facts.push(labels.unloads(minutes));
  }
  return (
    <li>
      <p className="gk-engine-heading">
        <strong>{model.name ?? model.id}</strong>
        {reservedBytes > 0 && <span>{labels.reserved(sizeOf(reservedBytes))}</span>}
      </p>
      <p className="gk-hint">{facts.join(', ')}</p>
      {slots > 1 && slots <= MOST_SQUARES && (
        <span className="gk-engine-slots" aria-hidden="true">
          {Array.from({ length: slots }, (_, place) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the places are all alike and never move
            <span key={place} data-busy={place < running || undefined} />
          ))}
        </span>
      )}
    </li>
  );
}

interface Reading {
  readonly activity: AiActivity | null;
  readonly hasFailed: boolean;
}

/** The newest answer. Asks one at a time, so that a slow app is never asked twice at once. */
function useAiActivity(read: ReadAiActivity, isOpen: boolean): Reading {
  const [reading, setReading] = useState<Reading>({ activity: null, hasFailed: false });
  const isActive = reading.activity?.models.some(({ state }) => state !== 'idle') ?? false;
  const pause = isOpen || isActive ? BUSY_PAUSE_MS : QUIET_PAUSE_MS;

  useEffect(() => {
    let isCurrent = true;
    let isAsking = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      if (isAsking || document.hidden) return;
      clearTimeout(timer);
      isAsking = true;
      const answer = await read().then(
        (activity) => ({ activity, hasFailed: false }),
        () => ({ activity: null, hasFailed: true }),
      );
      isAsking = false;
      if (!isCurrent) return;
      setReading(answer);
      timer = setTimeout(ask, pause);
    };
    void ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [read, pause]);
  return reading;
}

function sizeOf(bytes: number): string {
  return bytes > 0 ? (formatDownloadSize(bytes) ?? '') : '0 GB';
}

function share(bytes: number, totalBytes: number): string {
  return totalBytes > 0 ? `${Math.min(100, (100 * bytes) / totalBytes)}%` : '0%';
}

import { type ReactNode, createContext, useContext, useMemo } from 'react';
import type { AiHost } from '../port/types.js';
import { type AiKitLabels, DEFAULT_AI_KIT_LABELS } from './labels.js';

export interface AiKitContextValue {
  readonly host: AiHost;
  readonly labels: AiKitLabels;
  /**
   * Keep the device awake while a download runs, returning a release
   * function. A phone pauses downloads when its screen locks.
   */
  readonly holdAwake?: () => () => void;
}

const AiKitContext = createContext<AiKitContextValue | null>(null);

export interface AiProviderProps {
  readonly host: AiHost;
  readonly labels?: Partial<AiKitLabels>;
  readonly holdAwake?: () => () => void;
  readonly children?: ReactNode;
}

/** Makes an {@link AiHost} and the app's labels available to the kit's components. */
export function AiProvider({ host, labels, holdAwake, children }: AiProviderProps) {
  const value = useMemo<AiKitContextValue>(
    () => ({
      host,
      labels: labels ? { ...DEFAULT_AI_KIT_LABELS, ...labels } : DEFAULT_AI_KIT_LABELS,
      ...(holdAwake ? { holdAwake } : {}),
    }),
    [host, labels, holdAwake],
  );
  return <AiKitContext.Provider value={value}>{children}</AiKitContext.Provider>;
}

/** The nearest `<AiProvider>`'s host and labels. Throws outside one. */
export function useAiKit(): AiKitContextValue {
  const value = useContext(AiKitContext);
  if (!value) throw new Error('A Gezel app kit component is outside <AiProvider>.');
  return value;
}

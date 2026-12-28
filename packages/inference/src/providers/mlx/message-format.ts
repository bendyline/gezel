import { InklingMessageStream, templateTextUsesInklingMessages } from './inkling-messages.js';
import { MistralMessageStream, templateTextUsesMistralToolCalls } from './mistral-messages.js';
import { readChatTemplate } from './reasoning-stream.js';

/**
 * A model's own reply format that the engine streams as text and Gezel
 * rewrites, ahead of every other stream filter, into the `<think>` and
 * `<|tool_call|>` shapes they read.
 */
export type MlxMessageFormat = 'inkling' | 'mistral';

export interface MessageStream {
  push(chunk: string): string;
  flush(): string;
}

/** What the daemon log calls each format. */
export const MESSAGE_FORMAT_NAMES: Readonly<Record<MlxMessageFormat, string>> = {
  inkling: 'Inkling',
  mistral: 'Mistral',
};

export function createMessageStream(format: MlxMessageFormat): MessageStream {
  return format === 'inkling' ? new InklingMessageStream() : new MistralMessageStream();
}

export function messageFormatOfTemplate(template: string): MlxMessageFormat | undefined {
  if (templateTextUsesInklingMessages(template)) return 'inkling';
  if (templateTextUsesMistralToolCalls(template)) return 'mistral';
  return undefined;
}

/** The format of the model in `modelDir`, from its chat template. Read once per provider build. */
export function readModelMessageFormat(modelDir: string): MlxMessageFormat | undefined {
  const template = readChatTemplate(modelDir);
  return template === undefined ? undefined : messageFormatOfTemplate(template);
}

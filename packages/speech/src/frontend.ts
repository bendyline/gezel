import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  type KokoroLexicon,
  type KokoroWordTokens,
  parseKokoroLexicon,
  planKokoroSpeech,
} from '@bendyline/gezel/kokoro';

/**
 * Kokoro's text frontend with source offsets.
 *
 * Kokoro reads phoneme ids, not text. The usual route, kokoro-js calling
 * `phonemizer`, embeds eSpeak NG, which is GPL-3 and cannot ship in a store
 * build. `@bendyline/gezel/kokoro` and its pinned dictionaries replace it, so
 * an app pronounces every sentence as Gezel does. Each utterance also knows
 * which slice of the request text it speaks, so timing and highlights can map
 * audio back to the text.
 */

export type KokoroLanguage = 'us' | 'gb';

export interface KokoroUtterance {
  /** UTF-16 range of the request text this utterance speaks. */
  readonly textStart: number;
  readonly textEnd: number;
  readonly phonemes: string;
  /** Padded token ids. */
  readonly tokens: readonly number[];
  readonly words: readonly KokoroWordTokens[];
}

/** American voices are `a*`, British voices are `b*`; anything else reads as American. */
export function kokoroLanguageForVoice(voiceId: string): KokoroLanguage {
  return voiceId.startsWith('b') ? 'gb' : 'us';
}

const LEXICON_FILES: Readonly<Record<KokoroLanguage, string>> = {
  us: 'lexicon-us-en.txt.gz',
  gb: 'lexicon-gb-en.txt.gz',
};

/** Sentences with their offsets: Gezel's split on `[.!?…]` followed by whitespace. */
export function splitSentences(text: string): Array<{ text: string; start: number; end: number }> {
  const sentences: Array<{ text: string; start: number; end: number }> = [];
  const boundary = /(?<=[.!?…])\s+/gu;
  let cursor = 0;
  const push = (from: number, to: number) => {
    const raw = text.slice(from, to);
    const leading = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (trimmed) {
      sentences.push({
        text: trimmed,
        start: from + leading,
        end: from + leading + trimmed.length,
      });
    }
  };
  for (const match of text.matchAll(boundary)) {
    push(cursor, match.index);
    cursor = match.index + match[0].length;
  }
  push(cursor, text.length);
  return sentences;
}

export class KokoroFrontend {
  private readonly loaded = new Map<KokoroLanguage, Promise<KokoroLexicon>>();

  constructor(private readonly lexiconDir: string) {}

  private lexicon(language: KokoroLanguage): Promise<KokoroLexicon> {
    const cached = this.loaded.get(language);
    if (cached) return cached;
    const file = path.join(this.lexiconDir, LEXICON_FILES[language]);
    const pending = readFile(file).then(
      // The language enables readings chosen by context ("to present", "the present").
      (packed) => parseKokoroLexicon(gunzipSync(packed).toString('utf8'), { language }),
      (cause: unknown) => {
        throw new Error(`The narration pronunciation dictionary is missing at ${file}.`, {
          cause,
        });
      },
    );
    // A failed read must not be cached as a permanent failure.
    void pending.catch(() => this.loaded.delete(language));
    this.loaded.set(language, pending);
    return pending;
  }

  /** Break text into model-sized utterances, sentence by sentence. */
  async plan(text: string, voiceId: string): Promise<KokoroUtterance[]> {
    const lexicon = await this.lexicon(kokoroLanguageForVoice(voiceId));
    const utterances: KokoroUtterance[] = [];
    for (const sentence of splitSentences(text)) {
      for (const piece of planKokoroSpeech(sentence.text, { lexicon })) {
        utterances.push({
          ...piece,
          textStart: sentence.start + piece.textStart,
          textEnd: sentence.start + piece.textEnd,
          words: piece.words.map((word) => ({
            ...word,
            textStart: sentence.start + word.textStart,
            textEnd: sentence.start + word.textEnd,
          })),
        });
      }
    }
    return utterances;
  }
}

/**
 * The style vector for an utterance: voice packs hold one 256-float vector per
 * phoneme count, and kokoro-js indexes them by token count minus the two pads.
 */
export function styleOffset(tokenCount: number): number {
  return 256 * Math.min(Math.max(tokenCount - 2, 0), 509);
}

/**
 * What the narration engine and its utility process say to each other, and the
 * events an app receives. Plain data, so it crosses `postMessage` unchanged.
 */

export const KOKORO_OUTPUT_SAMPLE_RATE = 24_000;

/** When a word is spoken, in seconds from its chunk's start. */
export interface SpeechWordTiming {
  /** UTF-16 range of the request text. */
  readonly textStart: number;
  readonly textEnd: number;
  readonly startSec: number;
  readonly endSec: number;
}

export type KokoroRequest =
  | {
      readonly type: 'synthesize';
      readonly id: string;
      readonly modelFile: string;
      readonly voiceFile: string;
      readonly voice: string;
      readonly text: string;
      readonly speed: number;
      readonly lexiconDir: string;
    }
  | { readonly type: 'prepare'; readonly id: string; readonly modelFile: string }
  | { readonly type: 'cancel'; readonly id: string };

export type KokoroReply =
  | {
      readonly type: 'progress';
      readonly id: string;
      readonly phase: 'loading' | 'synthesizing';
      readonly completed: number;
      readonly total: number;
    }
  | {
      readonly type: 'chunk';
      readonly id: string;
      readonly index: number;
      readonly pcm: Float32Array;
      readonly sampleRate: number;
      readonly durationSec: number;
      readonly textStart: number;
      readonly textEnd: number;
      readonly wordTimings?: readonly SpeechWordTiming[];
    }
  | {
      readonly type: 'done';
      readonly id: string;
      readonly durationSec: number;
      readonly chunks: number;
    }
  | { readonly type: 'error'; readonly id: string; readonly message: string };

export interface KokoroSpeechInput {
  readonly modelFile: string;
  readonly voiceFile: string;
  /** Voice id; its first letter picks the American or British dictionary. */
  readonly voice: string;
  readonly text: string;
  /** 0.5 to 2; 1 is the voice's own pace. */
  readonly speed: number;
}

/** One utterance of audio: mono 32-bit float PCM. */
export interface KokoroSpeechChunk {
  readonly index: number;
  readonly pcm: ArrayBuffer;
  readonly sampleRate: number;
  readonly durationSec: number;
  readonly textStart: number;
  readonly textEnd: number;
  readonly wordTimings?: readonly SpeechWordTiming[];
}

export type KokoroSpeechEvent =
  | {
      readonly kind: 'progress';
      readonly phase: 'loading' | 'synthesizing';
      readonly completedCharacters: number;
      readonly totalCharacters: number;
    }
  | { readonly kind: 'chunk'; readonly chunk: KokoroSpeechChunk };

export interface KokoroSpeechSummary {
  readonly voice: string;
  readonly model: string;
  readonly sampleRate: number;
  readonly durationSec: number;
  readonly chunks: number;
}

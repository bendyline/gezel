/**
 * Kokoro speech for desktop apps built beside Gezel: the main process's side
 * of the engine, and where its files are. Loads neither Electron nor ONNX
 * Runtime; the model runs in the utility process this package also ships.
 */
export {
  KokoroEngine,
  KokoroEngineError,
  type KokoroChannel,
  type KokoroEngineOptions,
} from './engine.js';
export {
  fakeKokoroUtilityPath,
  kokoroLexiconDir,
  kokoroUtilityPath,
  onnxRuntimeBinding,
  utilityProcessChannel,
  type UtilityProcessLike,
} from './electron.js';
export { KOKORO_MODEL_ID, readStagedKokoro, type StagedKokoro } from './models.js';
export {
  KOKORO_OUTPUT_SAMPLE_RATE,
  type KokoroReply,
  type KokoroRequest,
  type KokoroSpeechChunk,
  type KokoroSpeechEvent,
  type KokoroSpeechInput,
  type KokoroSpeechSummary,
  type SpeechWordTiming,
} from './protocol.js';

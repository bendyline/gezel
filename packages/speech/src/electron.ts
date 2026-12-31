import path from 'node:path';
import type { KokoroChannel } from './engine.js';
import type { KokoroReply, KokoroRequest } from './protocol.js';

/** The parts of Electron's `UtilityProcess` used here, so this package needs no Electron. */
export interface UtilityProcessLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}

/** Wrap `utilityProcess.fork(kokoroUtilityPath())` for {@link KokoroChannel}. */
export function utilityProcessChannel(child: UtilityProcessLike): KokoroChannel {
  return {
    postMessage: (message: KokoroRequest) => child.postMessage(message),
    onMessage: (listener) => child.on('message', (reply) => listener(reply as KokoroReply)),
    onExit: (listener) => child.on('exit', (code) => listener(code)),
    kill: () => {
      child.kill();
    },
  };
}

/**
 * The script to fork. It loads `onnxruntime-node`, so the app installs that
 * package beside this one and leaves its binaries outside any archive.
 */
export function kokoroUtilityPath(): string {
  return path.join(__dirname, 'utility.cjs');
}

/** Speaks a tone for each sentence instead of loading a model; for tests. */
export function fakeKokoroUtilityPath(): string {
  return path.join(__dirname, 'fake-utility.cjs');
}

/** The pronunciation dictionaries this package ships (Apache-2.0; see `lexicon/LICENSE`). */
export function kokoroLexiconDir(): string {
  return path.join(__dirname, '..', 'lexicon');
}

/** The ONNX Runtime binding for a platform, to check before offering speech. */
export function onnxRuntimeBinding(
  onnxRuntimePackageJson: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  return path.join(
    path.dirname(onnxRuntimePackageJson),
    'bin',
    'napi-v6',
    platform,
    arch,
    'onnxruntime_binding.node',
  );
}

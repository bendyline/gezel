# @bendyline/gezel-speech

Kokoro text to speech for desktop apps built beside Gezel. The model runs in an
Electron utility process through ONNX Runtime, so a native fault or a stuck run
costs a respawn, never the app. The pronunciation dictionaries are included; no
eSpeak NG (GPL-3) is involved.

Phones use `@bendyline/gezel-capacitor`, which reads the same staged models.

## Ship the model with your app

```ts
import { stageKokoro } from '@bendyline/gezel-speech/staging';

await stageKokoro({ root: 'dist/speech', precision: 'fp32', voices: ['af_heart', 'bm_george'] });
```

Every file is checked against Gezel's pinned SHA-256. `fp32` is 326 MB and about
2.8 times faster than `int8` (92 MB) on a desktop processor.

## Speak

```ts
import { utilityProcess } from 'electron';
import {
  KokoroEngine,
  kokoroLexiconDir,
  kokoroUtilityPath,
  readStagedKokoro,
  utilityProcessChannel,
} from '@bendyline/gezel-speech';

const models = readStagedKokoro('/path/to/speech');
const engine = new KokoroEngine({
  lexiconDir: kokoroLexiconDir(),
  fork: () => utilityProcessChannel(utilityProcess.fork(kokoroUtilityPath())),
});
const voiceFile = models?.voiceFile('af_heart');
if (models && voiceFile)
  await engine.synthesize(
    { modelFile: models.modelFile, voiceFile, voice: 'af_heart', text: 'Hello.', speed: 1 },
    (event) => {
      if (event.kind === 'chunk') play(event.chunk.pcm, event.chunk.sampleRate);
    },
  );
```

The process unloads after five idle minutes. Aborting the signal stops a request
at the next sentence without restarting the process.

## Packaging

- Install `onnxruntime-node` in the app and keep it outside the asar archive. It
  ships every platform's binaries, so exclude the others.
- Its macOS binary needs macOS 14 or later. On Windows it needs the Visual C++
  runtime, which an installer should carry.
- `fakeKokoroUtilityPath()` speaks the same protocol with tones, for tests.

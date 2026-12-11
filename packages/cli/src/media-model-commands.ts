import type { GezelClient } from '@bendyline/gezel-client';
import type { Command } from 'commander';
import { SPEECH_RUNTIME_MISSING } from './cli-errors.js';
import { CliError } from './connection.js';
import { stderrProgress } from './progress-output.js';

/**
 * `gezel image` and `gezel audio`: the models `create-image` and
 * `create-audio` need, listed, downloaded and removed from a terminal.
 */
export function registerMediaModelCommands(
  program: Command,
  connect: () => Promise<GezelClient>,
): void {
  registerImageModelCommands(program, connect);
  registerAudioModelCommands(program, connect);
}

function registerImageModelCommands(program: Command, connect: () => Promise<GezelClient>): void {
  const image = program.command('image').description('Manage image-generation models');

  image
    .command('status')
    .description('Show the image engine status and local model count')
    .action(async () => {
      const client = await connect();
      const { engine, modelCount } = await client.getImageEngineStatus();
      console.log(
        `engine: ${engine.provider ?? 'unknown'} (${engine.kind ?? '?'}) — ${engine.status}`,
      );
      if (engine.error) console.log(`  ${engine.error}`);
      console.log(`local models: ${modelCount}`);
    });

  image
    .command('models')
    .description('List local image models')
    .action(async () => {
      const client = await connect();
      const { models } = await client.listInstalledImageModels();
      if (models.length === 0) {
        console.log('(no local image models — download one with `gezel image pull <id>`)');
        return;
      }
      for (const m of models) {
        console.log(
          `${m.id.padEnd(24)}  ${(m.approxSizeBytes / 1e9).toFixed(2).padStart(6)} GB  ${m.name}`,
        );
      }
    });

  image
    .command('pull <id>')
    .description('Download an image model from the catalog (e.g. krea-2-turbo-q4)')
    .action(async (id: string) => {
      const client = await connect();
      let lastPct = -1;
      let pullError: string | undefined;
      const progress = stderrProgress();
      await client.pullImageModel(id, (ev) => {
        if (ev.type === 'progress') {
          const total = ev.totalBytes ?? 0;
          const pct = total > 0 ? Math.floor((ev.bytesWritten / total) * 100) : 0;
          if (pct !== lastPct) {
            lastPct = pct;
            progress(
              `\rpulling ${id}: ${String(pct).padStart(3)}%  ${(ev.bytesWritten / 1e9).toFixed(2)}/${(total / 1e9).toFixed(2)} GB`,
            );
          }
        } else if (ev.type === 'retrying') {
          progress(`\n  retry ${ev.attempt}/${ev.maxAttempts}: ${ev.reason}\n`);
        } else if (ev.type === 'error') {
          pullError = ev.error;
          progress('\n');
        } else if (ev.type === 'done' && !pullError) {
          progress(`\rpulled ${id}${' '.repeat(48)}\n`);
        }
      });
      if (pullError) throw new CliError(`pull failed: ${pullError}`);
    });

  image
    .command('rm <id>')
    .description('Delete a local image model')
    .action(async (id: string) => {
      const client = await connect();
      await client.deleteImageModel(id);
      console.log(`removed ${id}`);
    });
}

// `create-audio` needs a voice model, and before this group a terminal had no
// way to download one: its error named the desktop app's Settings → Audio.
function registerAudioModelCommands(program: Command, connect: () => Promise<GezelClient>): void {
  const audio = program
    .command('audio')
    .description('Manage voice (text-to-speech) and transcription (speech-to-text) models');

  audio
    .command('status')
    .description('Show whether speech and transcription are ready')
    .action(async () => {
      const client = await connect();
      const [status, catalog] = await Promise.all([
        client.getAudioEngineStatus(),
        client.listAudioCatalog(),
      ]);
      const models = (n: number) => `${n} local model${n === 1 ? '' : 's'}`;
      console.log(
        `speech (create-audio): ${status.tts.status}${status.tts.provider ? ` (${status.tts.provider})` : ''}, ${models(status.tts.modelCount)}`,
      );
      // The service's own health text names the desktop app's Settings → Audio.
      if (catalog.tts.length === 0) console.log(`  ${SPEECH_RUNTIME_MISSING}`);
      else if (status.tts.status === 'no-model') {
        console.log(`  download a voice with \`gezel audio pull ${catalog.tts[0]!.id}\``);
      }
      console.log(
        `transcription: ${status.stt.status}${status.stt.provider ? ` (${status.stt.provider})` : ''}, ${models(status.stt.modelCount)}`,
      );
      if (status.stt.status === 'not-configured') {
        console.log('  install its engine with `gezel native install --engine whisper-server`');
      } else if (status.stt.status === 'no-model') {
        console.log(
          `  download a model with \`gezel audio pull ${catalog.stt.find((m) => m.recoScore)?.id ?? catalog.stt[0]?.id ?? '<id>'}\``,
        );
      }
    });

  audio
    .command('models')
    .description('List local voice and transcription models')
    .option('--available', 'list the models you can download instead')
    .action(async (opts: { available?: boolean }) => {
      const client = await connect();
      if (opts.available) {
        const catalog = await client.listAudioCatalog();
        for (const m of [...catalog.tts, ...catalog.stt]) {
          console.log(
            `${m.id.padEnd(28)}  ${m.kind === 'tts' ? 'voice' : 'transcription'}  ${(m.approxSizeBytes / 1e6).toFixed(0).padStart(5)} MB  ${m.name}`,
          );
        }
        return;
      }
      const [tts, stt] = await Promise.all([
        client.listInstalledTtsModels(),
        client.listInstalledSttModels(),
      ]);
      const rows = [
        ...tts.models.map((m) => ({ ...m, kind: 'voice' })),
        ...stt.models.map((m) => ({ ...m, kind: 'transcription' })),
      ];
      if (rows.length === 0) {
        console.log(
          '(no local voice or transcription models — `gezel audio models --available` lists them, `gezel audio pull <id>` downloads one)',
        );
        return;
      }
      for (const m of rows) {
        console.log(
          `${m.id.padEnd(28)}  ${m.kind.padEnd(13)}  ${(m.approxSizeBytes / 1e6).toFixed(0).padStart(5)} MB  ${m.name}`,
        );
      }
    });

  audio
    .command('pull <id>')
    .description('Download a voice or transcription model (e.g. kokoro-82m-v1.0)')
    .action(async (id: string) => {
      const client = await connect();
      const catalog = await client.listAudioCatalog();
      const entry = [...catalog.tts, ...catalog.stt].find((m) => m.id === id);
      if (!entry) {
        if (catalog.tts.length === 0 && /kokoro/i.test(id)) {
          throw new CliError(`cannot download ${id}: ${SPEECH_RUNTIME_MISSING}`);
        }
        const ids = [...catalog.tts, ...catalog.stt].map((m) => m.id).join(', ');
        throw new CliError(`unknown audio model "${id}"; available: ${ids || '(none)'}`);
      }
      let lastPct = -1;
      let pullError: string | undefined;
      const progress = stderrProgress();
      await client.pullAudioModel(entry.kind, id, (ev) => {
        if (ev.type === 'progress') {
          const total = ev.totalBytes ?? 0;
          const pct = total > 0 ? Math.floor((ev.bytesWritten / total) * 100) : 0;
          if (pct !== lastPct) {
            lastPct = pct;
            progress(
              `\rpulling ${id}: ${String(pct).padStart(3)}%  ${(ev.bytesWritten / 1e6).toFixed(0)}/${(total / 1e6).toFixed(0)} MB`,
            );
          }
        } else if (ev.type === 'error') {
          pullError = ev.error;
          progress('\n');
        } else if (ev.type === 'done' && !pullError) {
          progress(`\rpulled ${id}${' '.repeat(48)}\n`);
        }
      });
      if (pullError) throw new CliError(`pull failed: ${pullError}`);
    });

  audio
    .command('rm <id>')
    .description('Delete a local voice or transcription model')
    .action(async (id: string) => {
      const client = await connect();
      const tts = await client.listInstalledTtsModels();
      if (tts.models.some((m) => m.id === id)) await client.deleteTtsModel(id);
      else await client.deleteSttModel(id);
      console.log(`removed ${id}`);
    });
}

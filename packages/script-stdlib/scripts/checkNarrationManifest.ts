import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkNarrationManifest',
  kind: 'gate',
  description: 'Match narrated text files to actual WAV recordings in the project drawer.',
  inputs: {
    file: { type: 'string', required: true, description: 'Narration manifest in the workspace.' },
    scopeFile: {
      type: 'string',
      required: true,
      description: 'Source selection and voice in the task drawer.',
    },
    sourceFolder: {
      type: 'string',
      description: 'Optional workspace folder of text files to narrate in full.',
    },
    voice: { type: 'string', description: 'Voice chosen by the owner.' },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Missing source or recording.' },
  },
  requires: ['artifacts.read', 'workspace.read'],
} as const);

async function verify() {
  const selection = JSON.parse(await gezel.artifacts.read(String(gezel.input.scopeFile)));
  if (
    !Array.isArray(selection?.sources) ||
    !selection.sources.length ||
    !selection.sources.every((s: unknown) => typeof s === 'string' && s.trim())
  )
    return 'List each workspace source path in the scope’s sources array.';
  const sources = new Set<string>(selection.sources);
  const folder = String(gezel.input.sourceFolder ?? '')
    .trim()
    .replace(/\/+$/, '');
  const voice = String(gezel.input.voice || selection.voice || '').trim();
  if (!voice || (gezel.input.voice && selection.voice !== voice))
    return 'Record the selected voice in the scope.';
  if (folder) {
    const files = (await gezel.fs.list(folder)).filter(
      (f) => !f.isDirectory && /\.(?:txt|md|markdown)$/i.test(f.name),
    );
    const requested = files.map((f) => (folder === '.' ? '' : folder + '/') + f.name);
    if (requested.length !== sources.size || requested.some((p) => !sources.has(p)))
      return (
        'The scope must include every text file in the selected folder: ' + requested.join(', ')
      );
  }
  const files = new Set(await gezel.fs.listAll());
  for (const path of sources) if (!files.has(path)) return 'Missing workspace source: ' + path;
  const { tracks } = JSON.parse(await gezel.fs.read(String(gezel.input.file)));
  if (!Array.isArray(tracks) || tracks.length !== sources.size)
    return 'Save one entry per source in the manifest’s tracks array.';
  const recordings = new Map((await gezel.artifacts.list('audio')).map((a) => [a.path, a.size]));
  const used = new Map<string, string>();
  for (const [index, track] of tracks.entries()) {
    if (!sources.delete(track?.source))
      return 'Unknown or duplicate narration source: ' + track?.source;
    if (track.source !== selection.sources[index]) return 'Use the listening order from the scope.';
    if (
      !recordings.has(track.audio) ||
      !/^audio\/[^/\\]+\.wav$/i.test(track.audio) ||
      recordings.get(track.audio)! <= 44
    ) {
      // A model can turn the filename's timestamp hyphens back into clock colons.
      // Show a verified filename without silently associating a different recording.
      const normalized = String(track.audio).replace(/:/g, '-');
      const hint = recordings.has(normalized)
        ? ' Copy this exact existing path: ' + normalized
        : ' Open the audio drawer with list_artifacts to recover the original path.';
      return 'Missing recording for ' + track.source + ': ' + track.audio + '.' + hint;
    }
    if (
      track.voice !== voice ||
      !Number.isFinite(track.durationSeconds) ||
      track.durationSeconds <= 0
    )
      return 'Use the recorded duration and the selected voice for ' + track.source;
    const prior = used.get(track.audio);
    if (prior && (await gezel.fs.read(prior)) !== (await gezel.fs.read(track.source)))
      return 'Different texts need separate recordings: ' + prior + ' and ' + track.source;
    used.set(track.audio, track.source);
  }
  return '';
}
let issue: string;
try {
  issue = await verify();
} catch (err) {
  issue = 'Open the scope, manifest and recordings before finishing: ' + String(err);
}
gezel.output(gateResult(!issue, issue || 'Every selected source has a saved recording.'));

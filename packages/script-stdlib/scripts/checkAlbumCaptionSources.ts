import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkAlbumCaptionSources',
  kind: 'gate',
  description: 'Check the private caption evidence for photos with companion notes.',
  inputs: {
    albumFile: { type: 'string', required: true, description: 'Ordered workspace album.' },
    evidenceFile: {
      type: 'string',
      required: true,
      description: 'Private drawer note with the excerpts used.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Evidence found or the next correction.' },
  },
  requires: ['workspace.read', 'artifacts.read'],
} as const);

const normalize = (s: string) => s.replace(/\s+/gu, ' ').trim();

async function verify(): Promise<string | null> {
  const album = JSON.parse(await gezel.fs.read(String(gezel.input.albumFile)));
  if (!Array.isArray(album)) return 'Save the ordered album as an array of photo picks.';
  const files = new Set(await gezel.fs.listAll());
  const evidencePath = String(gezel.input.evidenceFile);
  let evidence: unknown;
  for (const pick of album) {
    if (
      typeof pick?.file !== 'string' ||
      !pick.file ||
      pick.file
        .split('/')
        .some((part: string) => !part || part === '..' || part === '.' || /[\\:]/.test(part))
    )
      return 'Each album entry needs the exact relative filename from the photo inventory.';
    const path = pick.file.startsWith('photos/') ? pick.file : `photos/${pick.file}`;
    const stem = path.replace(/\.[^./]+$/, '');
    const notes = new Map<string, string>();
    for (const name of [`${stem}.txt`, `${stem}.md`]) {
      if (!files.has(name)) continue;
      const body = normalize(
        (await gezel.fs.read(name)).replace(/^CAPTION NOTE \([^\n]*\)[ \t]*\r?\n/i, ''),
      );
      if (body) notes.set(name, body);
    }
    if (!notes.size) continue;
    if (evidence === undefined) {
      try {
        evidence = JSON.parse(await gezel.artifacts.read(evidencePath));
      } catch {
        evidence = null;
      }
    }
    const entry = Array.isArray(evidence) && evidence.find((item) => item?.file === pick.file);
    const original = entry && notes.get(entry.source);
    if (original && typeof entry.quote === 'string') {
      const quote = normalize(entry.quote);
      if (quote.length >= Math.min(8, original.length) && original.includes(quote)) continue;
    }
    return `Open ${[...notes.keys()].join(' or ')} for ${pick.file}. Use a visible detail in its caption and save an entry with file, source and an exact quote in the private drawer file ${evidencePath}.`;
  }
  return null;
}

const problem = await verify();
gezel.output(
  gateResult(!problem, problem ?? 'The caption notes used for the selected photos are supported.'),
);

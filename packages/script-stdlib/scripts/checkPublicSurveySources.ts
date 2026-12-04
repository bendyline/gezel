import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkPublicSurveySources',
  kind: 'gate',
  description: 'Keep references to files marked internal out of the public survey notice.',
  inputs: {
    file: {
      type: 'string',
      description: 'Final notice in the drawer. Omit to check the scope before analysis.',
    },
    privateFiles: { type: 'string', description: 'Internal-only paths, one per line.' },
    sharingFile: {
      type: 'string',
      description: 'Workspace file with the organizer’s sharing instructions.',
    },
    scopeFile: {
      type: 'string',
      required: true,
      description: 'Sharing decisions in the task drawer.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Internal reference to remove.' },
  },
  requires: ['artifacts.read', 'workspace.read'],
} as const);
const scope = await gezel.artifacts.read(String(gezel.input.scopeFile));
const paths = [
  ...String(gezel.input.privateFiles ?? '').split(/\r?\n/),
  ...[
    ...scope.matchAll(/^[ \t]*(?:[-*] )?(?:\*\*)?Internal file:(?:\*\*)?[ \t]*(.+?)[ \t]*$/gim),
  ].map((m) => {
    const value = m[1]!.trim();
    return (
      value.match(/^[\x60<]([^\x60>]+)[\x60>]/)?.[1] ??
      value.replace(/\s+(?:\[\d+\]|\(.*\)).*$/, '')
    );
  }),
];
const target = (s: string) =>
  s
    .trim()
    .replace(/^[<\x60]|[>\x60]$/g, '')
    .replace(/\\/g, '/')
    .toLowerCase();
const raw = gezel.input.file ? await gezel.artifacts.read(String(gezel.input.file)) : '';
const body = target(
  raw.replace(/%[a-f0-9]{2}/gi, (c) => String.fromCharCode(Number.parseInt(c.slice(1), 16))),
);
const pathsInNotice = paths.map(target).filter((p) => p && body.includes(p));
let missingInstruction = false;
if (gezel.input.sharingFile) {
  const instructions = await gezel.fs.read(String(gezel.input.sharingFile));
  const line = scope.match(
    /^\s*(?:[-*] )?(?:\*\*)?Sharing instruction:(?:\*\*)?[ \t]*(.+)$/im,
  )?.[1];
  const plain = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const quote = plain((line ?? '').replace(/\s*\[\d+\]\s*$/, ''));
  missingInstruction = !quote || !` ${plain(instructions)} `.includes(` ${quote} `);
}
gezel.output(
  gateResult(
    !missingInstruction && !pathsInNotice.length,
    missingInstruction
      ? `Open ${String(gezel.input.sharingFile)} with read_file. Copy the applicable instruction on its own line starting “Sharing instruction:” in the scope.`
      : pathsInNotice.length
        ? `Remove internal references from the public notice: ${[...new Set(pathsInNotice)].join(', ')}. Cite a public aggregate or describe the poll without a file reference.`
        : 'Internal references are absent from the notice.',
  ),
);

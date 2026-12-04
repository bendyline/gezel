import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult, htmlLinkDestinations } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkEmailDestinations',
  kind: 'gate',
  description: 'Verify the required links in the saved HTML email.',
  inputs: {
    file: { type: 'string', required: true, description: 'Workspace HTML email.' },
    designFile: {
      type: 'string',
      required: true,
      description: 'Design note with one Required link line per destination.',
    },
    requiredLinks: {
      type: 'string',
      description: 'Exact links the sender supplied, one per line.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Missing destination to correct.' },
  },
  requires: ['workspace.read', 'artifacts.read'],
} as const);

const design = await gezel.artifacts.read(String(gezel.input.designFile));
const supplied = String(gezel.input.requiredLinks ?? '').split(/\r?\n/);
const designLinks = [
  ...design.matchAll(/^[ \t]*(?:[-*] )?(?:\*\*)?Required link:(?:\*\*)?[ \t]*([\S]+)[ \t]*$/gim),
].map((m) => m[1]!);
const required = [
  ...new Set(
    [...supplied, ...designLinks].map((s) => s.trim().replace(/^[<`]|[>`]$/g, '')).filter(Boolean),
  ),
];
const hrefs = new Set(htmlLinkDestinations(await gezel.fs.read(String(gezel.input.file))));
const missing = required.filter((target) => !hrefs.has(target));
gezel.output(
  gateResult(
    !missing.length,
    missing.length
      ? `Use the sender’s exact destination in a clickable link: ${missing.join(', ')}.`
      : 'Required email links are present.',
  ),
);

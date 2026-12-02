import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult, wordBand } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkScopedWordLimit',
  kind: 'gate',
  description: 'Check the maximum word count agreed in the scope against the saved deliverable.',
  inputs: {
    scopeFile: {
      type: 'string',
      required: true,
      description: 'Artifact recording the word limit.',
    },
    file: {
      type: 'string',
      description: 'Completed artifact to count. Omit when checking the scope.',
    },
    workspaceFile: {
      type: 'string',
      description: 'Workspace document to count when the deliverable is saved there.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: {
      type: 'string',
      description: 'Recorded limit or a correction with the measured count.',
    },
  },
  requires: ['artifacts.read', 'workspace.read'],
} as const);

const scope = await gezel.artifacts.read(String(gezel.input.scopeFile));
const labels = scope
  .replace(/[*_`]/g, '')
  .split(/\r?\n/)
  .map(
    (line) =>
      /^\s*(?:[-+]\s*)?(?:word limit|maximum words|target length)\s*:\s*(.*?)\s*$/i.exec(line)?.[1],
  )
  .filter((label): label is string => label !== undefined);
const label = labels.length === 1 ? labels[0] : '';
const number = /^(?:(?:<=|≤|at most|up to|maximum(?: of)?)\s*)?([1-9]\d*)\s*(?:words?)?\.?$/i.exec(
  label ?? '',
);
const unlimited = /^(?:none|no (?:word )?limit)\.?$/i.test(label ?? '');
const limit = number ? Number(number[1]) : undefined;

if (!unlimited && !Number.isSafeInteger(limit)) {
  gezel.output(
    gateResult(
      false,
      'Record one line in the scope: "Word limit: N", using the requested maximum, or "Word limit: none" if no limit was requested.',
    ),
  );
} else if (!gezel.input.file && !gezel.input.workspaceFile) {
  gezel.output(
    gateResult(true, unlimited ? 'No maximum was requested.' : `Maximum: ${limit} words.`),
  );
} else {
  const text = gezel.input.workspaceFile
    ? await gezel.fs.read(String(gezel.input.workspaceFile))
    : await gezel.artifacts.read(String(gezel.input.file));
  const result = wordBand(text, { min: 1, max: limit, stripMarkdown: false });
  gezel.output(
    gateResult(
      result.ok,
      result.ok || result.words === 0
        ? result.detail
        : `${result.detail}. Shorten the saved text, including headings and source notes. Keep the reader’s essential actions and remove repetition.`,
    ),
  );
}

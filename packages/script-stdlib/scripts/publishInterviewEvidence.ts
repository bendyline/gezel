import { defineScript, gezel } from '@bendyline/gezel-sdk';

export const meta = defineScript({
  name: 'publishInterviewEvidence',
  kind: 'action',
  description:
    'Append attributed interview passages to a family register while preserving its existing records.',
  inputs: {
    interview: {
      type: 'string',
      required: true,
      description: 'Workspace path of the filed interview.',
    },
    evidence: {
      type: 'string',
      required: true,
      description: 'Drawer JSON with proposed interview evidence.',
    },
    register: {
      type: 'string',
      required: true,
      description: 'Workspace path of the family register.',
    },
  },
  outputs: {
    ok: { type: 'boolean', description: 'True when the script finished; failures throw.' },
    register: { type: 'string', description: 'Workspace path of the family register.' },
    added: { type: 'number', description: 'Passages newly appended to the register.' },
  },
  requires: ['artifacts.read', 'workspace.read', 'workspace.write'],
} as const);

const interview = String(gezel.input.interview);
const register = String(gezel.input.register);
if (interview === register)
  throw new Error('Keep the interview and the family register in separate files.');
const normalize = (s: string) =>
  s.normalize('NFKC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
const transcript = normalize(await gezel.fs.read(interview));
const entries = JSON.parse(await gezel.artifacts.read(String(gezel.input.evidence)))?.entries;
if (!Array.isArray(entries))
  throw new Error(
    'File the extracted passages in an entries array. Use an empty array when there are no publishable passages.',
  );
let appended = 0;
if (entries.length) {
  const original = (await gezel.fs.listAll()).includes(register)
    ? await gezel.fs.read(register)
    : null;
  const tree = original === null ? { people: [] } : JSON.parse(original);
  if (
    !tree ||
    typeof tree !== 'object' ||
    Array.isArray(tree) ||
    ('interviewEvidence' in tree && !Array.isArray(tree.interviewEvidence))
  )
    throw new Error(
      'The register uses a different structure. Keep the existing file and review its format.',
    );
  const existing: unknown[] = tree.interviewEvidence ?? [];
  const added = existing.slice();
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  for (const entry of entries) {
    const subject = clean(entry?.subject);
    const quote = clean(entry?.quote);
    const status = entry?.status;
    if (!subject || !quote || !['recollection', 'uncertain', 'conflict'].includes(status))
      throw new Error(
        'Each passage needs a subject, an exact interview quote and status recollection, uncertain or conflict.',
      );
    if (!transcript.includes(normalize(quote)))
      throw new Error(
        `The passage for ${subject} was not found in ${interview}. Copy words from the filed interview.`,
      );
    const prior = added.find((record): record is { status: unknown } => {
      if (!record || typeof record !== 'object') return false;
      const row = record as Record<string, unknown>;
      return (
        row.source === interview &&
        normalize(clean(row.subject)) === normalize(subject) &&
        normalize(clean(row.quote)) === normalize(quote)
      );
    });
    if (prior && prior.status !== status)
      throw new Error(
        'A previously filed passage has a different status. Review the earlier entry.',
      );
    if (!prior) added.push({ subject, quote, status, source: interview });
  }
  appended = added.length - existing.length;
  if (appended) {
    tree.interviewEvidence = added;
    await gezel.fs.writeIfUnchanged(register, original, `${JSON.stringify(tree, null, 2)}\n`);
  }
}
gezel.output({ ok: true, register, added: appended });

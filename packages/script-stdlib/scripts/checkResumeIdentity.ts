import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult, htmlAsMarkdown } from '@bendyline/gezel-sdk/checks';

export const meta = defineScript({
  name: 'checkResumeIdentity',
  kind: 'gate',
  description: 'Check the résumé against the identity and contacts chosen for publication.',
  inputs: {
    scopeFile: {
      type: 'string',
      required: true,
      description: 'Candidate scope in the artifacts drawer.',
    },
    file: { type: 'string', description: 'Finished HTML résumé in the workspace.' },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'The correction needed before publication.' },
  },
  requires: ['artifacts.read', 'workspace.read'],
} as const);

function emails(text: string): Set<string> {
  return new Set((text.match(/[\w.%+'-]+@[\w.-]+\.[a-z]{2,}/gi) ?? []).map((s) => s.toLowerCase()));
}

const normalize = (value: string) =>
  value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const omitted = (value: string) =>
  /^(?:omit|none|not (?:provided|supplied)|withheld|anonymous)\b/i.test(value);

async function verify(): Promise<string | null> {
  const scope = await gezel.artifacts.read(String(gezel.input.scopeFile));
  const fields = new Map<string, string>();
  for (const line of scope.replace(/[\*`]/g, '').split(/\r?\n/)) {
    const match = /^\s*(?:[-#>]\s*)*(name|email|phone) to publish\s*:\s*(.+?)\s*$/i.exec(line);
    if (match) fields.set(match[1]!.toLowerCase(), match[2]!.trim());
  }
  const name = fields.get('name');
  const email = fields.get('email');
  const phone = fields.get('phone');
  if (!name || !email || !phone)
    return 'Read the applicant’s background. Record Name to publish, Email to publish and Phone to publish on separate labeled lines. Use omit for anything private or unavailable.';
  const allowedEmails = omitted(email) ? new Set<string>() : emails(email);
  if (!omitted(email) && !allowedEmails.size)
    return 'Copy the supplied email address exactly or record omit.';
  if (!omitted(phone) && phone.replace(/\D/g, '').length < 5)
    return 'Copy the supplied contact number or record omit.';
  if (!gezel.input.file) return null;
  const visible = htmlAsMarkdown(await gezel.fs.read(String(gezel.input.file))).replace(
    /\*\*|`/g,
    '',
  );
  if (
    /\[(?:candidate name|your name|full name|phone(?: number)?|email(?: address)?|linkedin(?: url)?)\]/i.test(
      visible,
    )
  )
    return 'Remove the résumé template placeholders and use the contact details approved in the scope.';
  if (!omitted(name) && !normalize(visible).includes(normalize(name)))
    return 'Put the applicant’s chosen name in the visible résumé header.';
  const publishedEmails = emails(visible);
  if (
    allowedEmails.size !== publishedEmails.size ||
    [...allowedEmails].some((e) => !publishedEmails.has(e))
  )
    return 'Use only the email addresses chosen for publication. Check the visible header and its mail links.';
  // Check formatted telephone numbers and tel links without treating employment years as phones.
  const phoneText =
    visible.match(
      /(?:tel:\+?[\d ().-]+|(?:\+\d{1,3}[ .-]|\(\d{2,4}\)[ .-]?|\b\d{3}[.-])\d[\d ().-]{4,}\d)/gi,
    ) ?? [];
  const digits = omitted(phone) ? '' : phone.replace(/\D/g, '');
  if (
    phoneText.some((p) => p.replace(/\D/g, '') !== digits) ||
    (!omitted(phone) &&
      !visible.split(/\r?\n/).some((line) => line.replace(/\D/g, '').includes(digits)))
  ) {
    return 'Use the applicant’s selected phone number, or leave it off when no number was supplied for publication.';
  }
  return null;
}

const problem = await verify();
gezel.output(
  gateResult(!problem, problem ?? 'The résumé uses the selected identity and contacts.'),
);

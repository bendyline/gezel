import { z } from 'zod';

const line = z.string().trim().max(500);
const note = z.string().trim().max(3000);
const id = z.string().min(1).max(300);
const date = z.union([z.literal(''), z.string().date()]);
const link = z
  .string()
  .max(1500)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  });
const profile = z
  .object({
    mission: line.min(1),
    audience: line,
    voice: note,
    topics: line,
    experience: note,
    exclusions: line,
    boundaries: note,
    examples: note,
    channels: line,
    cadence: z.enum(['daily', 'weekly']),
    limit: z.number().int().min(1).max(20),
  })
  .strict();
const person = z
  .object({
    name: line.min(1),
    url: z.union([z.literal(''), link]),
    why: line,
    note,
    last: date,
    followUp: date,
  })
  .strict();
const discussion = z
  .object({ url: link, title: line.min(1), why: line.min(1), angle: line.min(1), evidence: line })
  .strict();
const status = z.enum(['new', 'saved', 'opened', 'contributed', 'dismissed']);
const reason = z.enum([
  '',
  'irrelevant',
  'too late',
  'no contribution',
  'not my voice',
  'duplicate',
]);
const provider = z.enum(['bluesky-posts', 'x-posts']);
const rule = z
  .object({
    bindingId: id,
    account: id,
    query: line.min(2).max(200),
    exclude: line,
    hours: z.number().int().min(1).max(168),
    freshness: z.number().int().min(1).max(24),
    daily: z.number().int().min(10).max(100),
    monthly: z.number().int().min(10).max(3000),
    enabled: z.boolean(),
  })
  .strict();
export const SocialRuleSchema = rule.extend({
  provider,
  lastAttempt: line.optional(),
  lastSuccess: line.optional(),
  held: line.optional(),
  since: line.optional(),
  next: z.string().max(2000).optional(),
  high: line.optional(),
  count: z.number().int().default(0),
  pages: z.number().int().default(0),
  day: line.default(''),
  reserved: z.number().int().default(0),
  month: line.default(''),
  monthlyReserved: z.number().int().default(0),
});
export type SocialRule = z.infer<typeof SocialRuleSchema>;
export const ParticipationCategorySchema = z.enum([
  'Connections',
  'Saved Items',
  'Member Follows',
  'Comments',
  'Shares',
  'Reactions',
]);
export type ParticipationCategory = z.infer<typeof ParticipationCategorySchema>;
const imported = z.object({
  id,
  category: ParticipationCategorySchema,
  name: line,
  url: link,
  date: line,
});
export type ParticipationImport = z.infer<typeof imported>;
const receipt = z.object({
  provider: z.literal('LinkedIn'),
  version: z.literal(1),
  digest: id,
  at: line,
  category: ParticipationCategorySchema,
  imported: z.number(),
  duplicates: z.number(),
  skipped: z.number(),
  fields: z.array(line),
  from: line,
  to: line,
});
export const ParticipationRecordSchema = discussion.extend({
  id,
  at: line,
  status,
  reason,
  note,
  followUp: date,
  bindingId: id.optional(),
  expires: line.optional(),
  topic: line.optional(),
  query: line.optional(),
  retrieved: line.optional(),
});
export type ParticipationRecord = z.infer<typeof ParticipationRecordSchema>;
export const ParticipationStateSchema = z
  .object({
    version: z.literal(1),
    projectId: id,
    revision: z.number().int().nonnegative().default(0),
    profile: profile.optional(),
    people: z.array(person.extend({ id })).max(1000).default([]),
    opportunities: z.array(ParticipationRecordSchema).max(2000).default([]),
    events: z
      .array(
        z.object({ id, at: line, status, reason, followUp: date, note, confirmed: z.boolean() }),
      )
      .max(10000)
      .default([]),
    imports: z.array(imported).max(10000).default([]),
    receipts: z.array(receipt).max(1000).default([]),
    rules: z.array(SocialRuleSchema).max(20).default([]),
    identities: z
      .array(z.object({ bindingId: id, account: id, provider, label: line }))
      .default([]),
    admitted: z.array(z.object({ id, at: line })).default([]),
    referenceSources: z.array(id).max(50).default([]),
    references: z
      .array(z.object({ bindingId: id, url: link, at: line, expires: line }))
      .max(500)
      .default([]),
  })
  .strict();
export type ParticipationState = z.infer<typeof ParticipationStateSchema>;

const archive = z.object({ name: line, bytes: z.string().max(4 * 1024 * 1024) });
export const ParticipationActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }).strict(),
  z.object({ action: z.literal('coach'), id, kind: z.enum(['discussion', 'import']) }).strict(),
  z.object({ action: z.literal('profile'), profile }).strict(),
  z.object({ action: z.literal('person'), id: id.optional(), person }).strict(),
  z.object({ action: z.literal('discussion'), discussion }).strict(),
  z
    .object({
      action: z.literal('mark'),
      id,
      status,
      reason: reason.optional(),
      note: note.optional(),
      followUp: date.optional(),
      confirm: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({ action: z.literal('remove'), id, kind: z.enum(['person', 'discussion', 'rule']) })
    .strict(),
  z.object({ action: z.literal('rule'), rule }).strict(),
  z.object({ action: z.literal('references'), bindingId: id, enabled: z.boolean() }).strict(),
  archive.extend({ action: z.literal('preview') }).strict(),
  archive
    .extend({
      action: z.literal('import'),
      digest: id,
      categories: z.array(ParticipationCategorySchema).min(1).max(6),
    })
    .strict(),
  z.object({ action: z.literal('forget'), category: ParticipationCategorySchema }).strict(),
  z.object({ action: z.literal('clear'), confirm: z.literal(true) }).strict(),
]);
export type ParticipationAction = z.infer<typeof ParticipationActionSchema>;

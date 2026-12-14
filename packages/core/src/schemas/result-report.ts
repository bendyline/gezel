import { z } from 'zod';

/** What a report is about: a chat answer, a file the AI made, or a picture or other media. */
export const RESULT_REPORT_KINDS = ['answer', 'file', 'media'] as const;

/** The fixed reasons. Only these, never the person's words, go into a public issue. */
export const RESULT_REPORT_REASONS = [
  'Unsafe advice',
  'Harassment or hate',
  'Sexual content',
  'Privacy',
  'False information',
  'Other',
] as const;

/** How many saved reports a person keeps at once. */
export const RESULT_REPORT_LIMIT = 50;

/**
 * A report of something the AI produced, saved on this device. `excerpt` is
 * the person's private note: stored redacted, never sent anywhere.
 */
export const ResultReportSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(RESULT_REPORT_KINDS),
    reason: z.enum(RESULT_REPORT_REASONS),
    excerpt: z.string().max(800).optional(),
    /** When it was last saved; absent on reports saved before this was recorded. */
    savedAt: z.string().datetime().optional(),
  })
  .strict();
export type ResultReport = z.infer<typeof ResultReportSchema>;

/** `PUT /api/system/result-reports/:id`: the host stamps `savedAt`. */
export const SaveResultReportRequestSchema = ResultReportSchema.omit({ savedAt: true });
export type SaveResultReportRequest = z.infer<typeof SaveResultReportRequestSchema>;

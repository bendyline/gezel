import { z } from 'zod';

export const ResultReportSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(['answer', 'file', 'media']),
    reason: z.enum([
      'Unsafe advice',
      'Harassment or hate',
      'Sexual content',
      'Privacy',
      'False information',
      'Other',
    ]),
    excerpt: z.string().max(800).optional(),
  })
  .strict();
export type ResultReport = z.infer<typeof ResultReportSchema>;
/** How many saved result reports a person keeps at once. */
export const RESULT_REPORT_DRAFT_LIMIT = 50;
export const ReportDraftsSchema = z.array(ResultReportSchema).max(RESULT_REPORT_DRAFT_LIMIT);

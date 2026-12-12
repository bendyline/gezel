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
export const ReportDraftsSchema = z.array(ResultReportSchema).max(50);

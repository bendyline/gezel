import { z } from 'zod';
import { ProjectRefSchema } from './common.js';

export const EnsureGezelInputSchema = z.object({ jobTitle: z.string().min(1).max(200) }).strict();

export const ListProjectGezelsInputSchema = z.object({ project: ProjectRefSchema }).strict();

export const AddGezelToProjectInputSchema = z
  .object({
    gezel: z.string().describe('Gezel id or display name'),
    project: ProjectRefSchema,
  })
  .strict();

/**
 * `gezel` is required, and declared before the long `message`. llama.cpp's
 * grammar puts required arguments first, so while `gezel` was optional a
 * model that wrote `message` first could not go back to name anyone: Mistral
 * 5 Nano sent 34 of 43 calls without a target (2026-12-30), and every one
 * failed. The `gezelId` spelling models reach for is not advertised; the
 * `gezel-target-arg-normalizer` wrapper turns it into `gezel` before
 * validation.
 */
export const MessageGezelInputSchema = z
  .object({
    gezel: z.string().min(1).describe('Target gezel id or display name'),
    message: z.string().min(1).describe('What to ask or tell them'),
    project: z
      .string()
      .optional()
      .describe('Project id or name. Defaults to your current project.'),
  })
  .strict();

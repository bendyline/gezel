import { z } from 'zod';
import { coerceFileList } from '../coerce.js';

export const CalculateInputSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .describe(
        "JavaScript that ends with the value you need, e.g. `readCsv('data/oct.csv').reduce((sum, row) => sum + row.amount, 0)`. Print more than one result with console.log.",
      ),
  })
  .strict();

export const RunSqlInputSchema = z
  .object({
    load: coerceFileList(
      z
        .array(z.string())
        .optional()
        .describe(
          'Files to build the database from, in order, e.g. ["db/schema.sql", "db/seed.sql"]. A .csv, .tsv or .json file becomes a table named after the file.',
        ),
    ),
    file: z.string().optional().describe('A saved query to run, e.g. "query.sql".'),
    sql: z.string().optional().describe('Statements to run, when they are not in a file.'),
  })
  .strict();

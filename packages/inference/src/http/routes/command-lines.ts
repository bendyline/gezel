import { AppCommandLineAddRequestSchema } from '@bendyline/gezel/app-models';
import { Hono } from 'hono';
import type { TextClis } from '../../providers/text-cli/text-clis.js';
import { TextCliError } from '../../providers/text-cli/types.js';

/**
 * The command lines that the person has, as a source of models for the app
 * around this host (ADR 0047). Both routes start those programs, so an app
 * calls them when the person asks, and never to fill a list by itself.
 *
 *   GET  /    What is installed and signed in, and which models each offers.
 *   POST /    `{command_line, model}`: asks the model a short question, and
 *             lists it in `/v1/models` from then on.
 */
export function commandLineRoutes(commandLines: Pick<TextClis, 'list' | 'add'>): Hono {
  const app = new Hono();

  app.get('/', async (c) => c.json({ command_lines: await commandLines.list(c.req.raw.signal) }));

  app.post('/', async (c) => {
    const { command_line, model } = AppCommandLineAddRequestSchema.parse(await c.req.json());
    try {
      const id = await commandLines.add(command_line, model, c.req.raw.signal);
      return c.json({ model_id: id }, 201);
    } catch (error) {
      if (!(error instanceof TextCliError)) throw error;
      // One code for all: its sentence says what to do, and apps show that.
      return c.json({ error: { code: 'command_line_refused', message: error.message } }, 409);
    }
  });

  return app;
}

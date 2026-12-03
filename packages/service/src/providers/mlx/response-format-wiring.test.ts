/**
 * Source-level guards for MLX structured output. Motivation: the MLX map once
 * sent `output.jsonSchema` nowhere and the engine's request model had no
 * `response_format` field, so on gezel's default Apple-silicon engine every
 * structured-output request (a workflow's `complete({ jsonSchema })`, an
 * app's `response_format`) came back as unconstrained text, silently. The
 * engine now enforces the schema with oMLX's xgrammar path, deferred past the
 * model's reasoning; the behavior itself is exercised against a live model by
 * the MLX contract smoke, since CI has neither oMLX nor a model.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  MLX_TUNING_MAP,
  applyTuning,
  resolveTuning,
} from '@bendyline/gezel-inference/internal/model-profile/tuning';

function source(name: string): string {
  return readFileSync(
    fileURLToPath(
      new URL(`../../../../inference/src/providers/mlx/python/${name}`, import.meta.url),
    ),
    'utf8',
  );
}
const SERVER_SRC = source('gezel_mlx_server.py');

describe('MLX structured-output wiring', () => {
  it('sends a JSON schema to the sidecar in the OpenAI shape', () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };
    const body: Record<string, unknown> = {};
    applyTuning(
      body,
      resolveTuning({ catalog: { output: { jsonSchema: schema } } }),
      MLX_TUNING_MAP,
    );
    expect(body.response_format).toEqual({ type: 'json_schema', json_schema: { schema } });
  });

  it('declares the field and rejects what it cannot enforce', () => {
    expect(SERVER_SRC).toMatch(/response_format:\s*Optional\[Dict\[str, Any\]\]/);
    // Compiled before generation; a schema the engine cannot enforce is a
    // 422 whose detail names the response format (the daemon maps it to an
    // unsupported-format error), never free text.
    expect(SERVER_SRC).toMatch(/compile_response_format, engine, req\.response_format, prepared/);
    expect(SERVER_SRC).toMatch(
      /except ResponseFormatError as exc:\s*\n\s*raise HTTPException\(status_code=422/,
    );
    expect(SERVER_SRC).toContain("The response format's schema cannot be enforced");
    expect(SERVER_SRC).toMatch(/kwargs\["compiled_grammar"\] = grammar/);
  });

  it('holds the grammar back until the model closes its reasoning', () => {
    // oMLX wraps the schema in xgrammar's structural tag for the model's
    // reasoning format; without a parser the grammar would bind from the
    // first token and a thinking model could only emit JSON inside <think>.
    expect(SERVER_SRC).toMatch(/_compile_with_structural_tag\(\s*compiler, fmt, parser_name/);
    expect(SERVER_SRC).toMatch(/protocol\.prompt_opens_reasoning\(prepared\.prompt\)/);
  });

  it('tells the model the format, outside the cached system prompt', () => {
    expect(SERVER_SRC).toContain('build_json_system_prompt(response_format)');
    expect(SERVER_SRC).toMatch(/for role in \("user", "system"\):/);
  });
});

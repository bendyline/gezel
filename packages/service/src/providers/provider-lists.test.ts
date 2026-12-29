import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProviderNameSchema } from '@bendyline/gezel';
import { expect, it } from 'vitest';

/**
 * Many lists of providers accept a plain string, so TypeScript says nothing
 * when a new provider is missing from one: the model route once answered an
 * unknown provider with Copilot's models. A file that names both hosted API
 * providers has a list or a switch in it, so it must name OpenRouter too, or
 * say here why it does not.
 */
const LEFT_OUT: Readonly<Record<string, string>> = {
  'inference/src/http/openai-compat/translate.ts':
    'other apps cannot pick an OpenRouter model: it would spend the person’s credit',
  'inference/src/http/routes/v1-models.ts': 'as above, for the list those apps read',
  'service/src/http/routes/ollama-compat.ts': 'as above, for apps that speak Ollama',
  'service/src/providers/api-observation.ts': 'records eval runs on two vendors’ own APIs',
  'service/src/providers/mock.ts': 'the names a test double can take',
};

const packages = fileURLToPath(new URL('../../../', import.meta.url));

function sources(): string[] {
  return readdirSync(packages).flatMap((name) => {
    const src = join(packages, name, 'src');
    try {
      return readdirSync(src, { recursive: true, encoding: 'utf8' })
        .filter((file) => /\.tsx?$/.test(file) && !/\.test\.|test-utils|testing/.test(file))
        .map((file) => join(src, file));
    } catch {
      return [];
    }
  });
}

const COMMENT = /^\s*(?:\*|\/\/|\/\*)/;

/** Whether code, not a comment, names the provider as a value or a key. */
function names(text: string, provider: string): boolean {
  if (!text.includes(provider)) return false;
  const named = new RegExp(`['"]${provider}['"]|\\b${provider}:`);
  return text.split('\n').some((line) => named.test(line) && !COMMENT.test(line));
}

it('names OpenRouter wherever it names the other hosted providers', { timeout: 30_000 }, () => {
  const missing = sources()
    .filter((file) => {
      const text = readFileSync(file, 'utf8');
      return names(text, 'openai') && names(text, 'anthropic') && !names(text, 'openrouter');
    })
    .map((file) => relative(packages, file).split(sep).join('/'));
  expect(missing.sort()).toEqual(Object.keys(LEFT_OUT).sort());
});

it('still has every provider this file reasons about', () => {
  expect(ProviderNameSchema.options).toEqual(
    expect.arrayContaining(['openai', 'anthropic', 'openrouter']),
  );
});

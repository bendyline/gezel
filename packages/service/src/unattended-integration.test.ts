import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunningService, startService } from './service.js';
import { UNATTENDED_SWITCHES } from './unattended.js';

/**
 * A whole daemon booted with `GEZEL_UNATTENDED=1`, the way a benchmark
 * container or `gezel run --unattended` starts one: it boots, serves an
 * unattended session's turn, and stops, with every background switch on.
 */

let svc: RunningService;
let baseUrl: string;
let token: string;
let httpFetch: typeof fetch;
const envBefore = { ...process.env };

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  process.env.GEZEL_UNATTENDED = '1';
  for (const name of Object.keys(UNATTENDED_SWITCHES)) delete process.env[name];
  const home = await mkdtemp(join(tmpdir(), 'gezel-unattended-integ-'));
  svc = await startService({ home });
  baseUrl = `${svc.cert ? 'https' : 'http'}://127.0.0.1:${svc.port}`;
  token = svc.context.token;
  httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
}, 60_000);

afterAll(async () => {
  await svc?.stop();
  if (svc) await rm(svc.context.home, { recursive: true, force: true }).catch(() => {});
  for (const name of Object.keys(process.env)) {
    if (!(name in envBefore)) delete process.env[name];
  }
  Object.assign(process.env, envBefore);
}, 30_000);

function api(method: string, path: string, body?: unknown) {
  return httpFetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

describe('an unattended daemon', () => {
  it('turns on every background switch at boot', () => {
    for (const [name, value] of Object.entries(UNATTENDED_SWITCHES)) {
      expect(process.env[name], name).toBe(value);
    }
  });

  it('serves an unattended session from create to reply', async () => {
    const gezel = (await (
      await api('POST', '/api/gezels', { name: 'Ada', role: 'Developer' })
    ).json()) as { id: string };
    const create = await api('POST', '/api/sessions', { gezelId: gezel.id, unattended: true });
    expect(create.status).toBe(201);
    const session = (await create.json()) as { id: string; unattended?: boolean };
    expect(session.unattended).toBe(true);

    const send = await api('POST', `/api/sessions/${session.id}/send`, { message: 'run it' });
    expect(send.status).toBe(202);

    const deadline = Date.now() + 10_000;
    let messages: Array<{ role: string }> = [];
    while (Date.now() < deadline) {
      const full = (await (await api('GET', `/api/sessions/${session.id}`)).json()) as {
        messages: typeof messages;
        unattended?: boolean;
      };
      expect(full.unattended).toBe(true);
      messages = full.messages;
      if (messages.some((m) => m.role === 'assistant')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(messages.some((m) => m.role === 'assistant')).toBe(true);
  }, 15_000);
});

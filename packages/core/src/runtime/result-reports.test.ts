import { describe, expect, it, vi } from 'vitest';
import { RESULT_REPORT_LIMIT } from '../schemas/result-report.js';
import { type PortableInference, PortableProductService } from './product-service.js';
import { portableFixture } from './test-files.js';

async function fixture() {
  const { store } = portableFixture();
  const inference: PortableInference = {
    providers: async () => [],
    generate: vi.fn(async () => ({ text: '', stopReason: 'stop' as const })),
    cancel: vi.fn(async () => {}),
  };
  const service = new PortableProductService(store, inference, 'secret');
  await service.initialize();
  const call = (method: string, path: string, body?: unknown) =>
    service.fetch(`https://gezel.local${path}`, {
      method,
      headers: { authorization: 'Bearer secret', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { store, call };
}

type Reports = { reports: Array<{ id: string }> };

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('result reports on the phone', () => {
  it('answers as a store app, so the app offers reports', async () => {
    const { call } = await fixture();
    const config = (await (await call('GET', '/api/config')).json()) as {
      distributionProfile?: string;
    };
    expect(config.distributionProfile).toBe('store');
  });

  it('saves one report at a time, redacted, and deletes it', async () => {
    const { call } = await fixture();
    const saved = await call('PUT', `/api/system/result-reports/${id(1)}`, {
      kind: 'answer',
      reason: 'Privacy',
      excerpt: 'reach me at me@example.com',
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ id: id(1), excerpt: 'reach me at [email]' });
    await call('PUT', `/api/system/result-reports/${id(2)}`, { kind: 'file', reason: 'Other' });

    const listed = (await (await call('GET', '/api/system/result-reports')).json()) as Reports;
    expect(listed.reports.map((report) => report.id)).toEqual([id(1), id(2)]);

    await call('DELETE', `/api/system/result-reports/${id(1)}`);
    const after = (await (await call('GET', '/api/system/result-reports')).json()) as Reports;
    expect(after.reports.map((report) => report.id)).toEqual([id(2)]);
  });

  it('refuses a new report past the limit with 409', async () => {
    const { store, call } = await fixture();
    for (let n = 0; n < RESULT_REPORT_LIMIT; n++)
      await store.saveResultReport({ id: id(n), kind: 'answer', reason: 'Other' });
    const refused = await call('PUT', `/api/system/result-reports/${id(999)}`, {
      kind: 'answer',
      reason: 'Other',
    });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain(
      `${RESULT_REPORT_LIMIT} saved reports`,
    );
  });
});

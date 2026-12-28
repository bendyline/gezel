import { describe, expect, it, vi } from 'vitest';
import { responseFromStart } from './fetch-response.js';

const start = (status: number) => ({ status, statusText: '', headers: { 'x-request-id': 'r1' } });

describe('responseFromStart', () => {
  it.each([204, 205, 304])('resolves a %s reply, which has no body to open', (status) => {
    const openBody = vi.fn(() => new ReadableStream<Uint8Array>());
    const response = responseFromStart(start(status), openBody);
    expect(response.status).toBe(status);
    expect(response.body).toBeNull();
    expect(response.headers.get('x-request-id')).toBe('r1');
    expect(openBody).not.toHaveBeenCalled();
  });

  it('streams the body of any other reply', async () => {
    const body = new Response('hello').body!;
    expect(await responseFromStart(start(200), () => body).text()).toBe('hello');
  });
});

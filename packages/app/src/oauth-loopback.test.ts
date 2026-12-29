import { type Server, createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { type LoopbackListener, listenOnLoopback } from './oauth-loopback.js';

const open: LoopbackListener[] = [];
const others: Server[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((l) => l.close()));
  await Promise.all(others.splice(0).map((s) => new Promise((done) => s.close(done))));
});

const answer = async (url: string) => (await fetch(url)).text();

async function start(opts?: Parameters<typeof listenOnLoopback>[1]) {
  const listener = await listenOnLoopback((req, res) => res.end(`saw ${req.url}`), opts);
  open.push(listener);
  return listener;
}

function hasIpv6(): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(0, '::1', () => probe.close(() => resolve(true)));
  });
}

describe('listenOnLoopback', () => {
  it('uses the numeric address unless asked for the name', async () => {
    const listener = await start();
    expect(listener.redirectUri).toBe(`http://127.0.0.1:${listener.port}/callback`);
    expect(await answer(`${listener.redirectUri}?code=a`)).toBe('saw /callback?code=a');
  });

  it('answers to localhost on whichever address the browser picks', async () => {
    const listener = await start({ host: 'localhost' });
    expect(listener.redirectUri).toBe(`http://localhost:${listener.port}/callback`);
    expect(await answer(`http://127.0.0.1:${listener.port}/callback`)).toBe('saw /callback');
    if (await hasIpv6()) {
      expect(await answer(`http://[::1]:${listener.port}/callback`)).toBe('saw /callback');
    }
  });

  it('frees the port when it is closed', async () => {
    const first = await start({ host: 'localhost' });
    await first.close();
    const second = await start({ host: 'localhost', port: first.port });
    expect(second.port).toBe(first.port);
  });

  it('lets the page being sent arrive whole when it is closed', async () => {
    let closed: Promise<void> | undefined;
    const listener = await listenOnLoopback((_req, res) => {
      res.write('You can close ');
      closed = listener.close();
      setTimeout(() => res.end('this tab.'), 50);
    });
    expect(await answer(listener.redirectUri)).toBe('You can close this tab.');
    await closed;
  });

  it('does not wait on a connection that never finishes', async () => {
    const listener = await listenOnLoopback((_req, res) => void res.write('half'));
    const stuck = await fetch(listener.redirectUri);
    await listener.close();
    await expect(stuck.text()).rejects.toThrow();
  });

  it('says so when a fixed port is taken', async () => {
    const first = await start();
    await expect(start({ port: first.port })).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  it('never shares a port with another program listening on ::1', async (ctx) => {
    if (!(await hasIpv6())) return ctx.skip();
    const other = createServer();
    others.push(other);
    const port = await new Promise<number>((resolve) => {
      other.listen(0, '::1', () => resolve((other.address() as { port: number }).port));
    });
    await expect(start({ host: 'localhost', port })).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });
});

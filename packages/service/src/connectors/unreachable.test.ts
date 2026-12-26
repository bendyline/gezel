import { type AddressInfo, type Server, createServer } from 'node:net';
import { HttpStatusError } from '@bendyline/gezel';
import nodemailer from 'nodemailer';
import { afterEach, describe, expect, it } from 'vitest';
import { describeUnreachable, sendNeverDelivered, unreachableFrom } from './unreachable.js';

/** What undici throws: a bare "fetch failed" with the reason in `cause`. */
function fetchFailed(cause: unknown): TypeError {
  return new TypeError('fetch failed', { cause });
}

function errno(code: string, message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code, ...extra });
}

const online = () => true;
const offline = () => false;

describe('unreachableFrom', () => {
  it('reads the reason and the host from the cause chain', () => {
    const err = fetchFailed(
      errno('ENOTFOUND', 'getaddrinfo ENOTFOUND gmail.googleapis.com', {
        hostname: 'gmail.googleapis.com',
      }),
    );
    expect(unreachableFrom(err, online)).toEqual({
      offline: false,
      code: 'ENOTFOUND',
      host: 'gmail.googleapis.com',
    });
    expect(unreachableFrom(err, offline)?.offline).toBe(true);
  });

  it('looks inside an AggregateError and an undici connect timeout', () => {
    const refused = fetchFailed(
      new AggregateError([errno('ECONNREFUSED', 'connect ECONNREFUSED 10.0.0.1:443')], ''),
    );
    expect(unreachableFrom(refused, online)).toEqual({ offline: false, code: 'ECONNREFUSED' });
    const timeout = fetchFailed(
      errno(
        'UND_ERR_CONNECT_TIMEOUT',
        'Connect Timeout Error (attempted address: graph.microsoft.com:443, timeout: 10000ms)',
      ),
    );
    expect(unreachableFrom(timeout, online)).toMatchObject({
      code: 'UND_ERR_CONNECT_TIMEOUT',
      host: 'graph.microsoft.com',
    });
  });

  it('still recognizes a bare "fetch failed" and an IMAP error that only names its code', () => {
    expect(unreachableFrom(new TypeError('fetch failed'), offline)).toEqual({
      offline: true,
      code: 'FETCH_FAILED',
    });
    expect(unreachableFrom(new Error('getaddrinfo ENOTFOUND imap.example.test'), online)).toEqual({
      offline: false,
      code: 'ENOTFOUND',
    });
  });

  it('is null when the service answered, the request was cancelled, or it is a bug', () => {
    expect(unreachableFrom(new HttpStatusError(503, 'unavailable'), offline)).toBeNull();
    expect(
      unreachableFrom(Object.assign(new Error('aborted'), { name: 'AbortError' }), offline),
    ).toBeNull();
    expect(unreachableFrom(new Error('Cannot read properties of undefined'), offline)).toBeNull();
    expect(
      unreachableFrom(new Error('The sign-in was revoked. Re-link the account.'), offline),
    ).toBeNull();
  });
});

describe('describeUnreachable', () => {
  it('says offline plainly, and otherwise why the host did not answer', () => {
    expect(
      describeUnreachable({ offline: true, code: 'ENOTFOUND', host: 'gmail.googleapis.com' }),
    ).toBe("Couldn't reach gmail.googleapis.com: this computer seems to be offline.");
    expect(describeUnreachable({ offline: false, code: 'ECONNREFUSED' }, 'Fastmail')).toBe(
      "Couldn't reach Fastmail: it refused the connection (ECONNREFUSED).",
    );
    expect(describeUnreachable({ offline: false, code: 'FETCH_FAILED' })).toBe(
      "Couldn't reach the service: the request could not be sent.",
    );
  });
});

describe('sendNeverDelivered', () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
    server = null;
  });

  /** Send one message to a mail server that ends the session at `at`. */
  async function sendTo(at: 'ehlo' | 'after-message'): Promise<unknown> {
    server = createServer((socket) => {
      let inMessage = false;
      socket.on('error', () => {});
      socket.write('220 mail.test ESMTP\r\n');
      socket.on('data', (chunk) => {
        const text = chunk.toString();
        if (inMessage) {
          // Taken in full, then gone without a word: it may well be delivered.
          if (text.endsWith('\r\n.\r\n')) socket.end();
          return;
        }
        if (/^EHLO/i.test(text)) {
          socket.write(at === 'ehlo' ? '421 mail.test closing\r\n' : '250 mail.test\r\n');
        } else if (/^DATA/i.test(text)) {
          inMessage = true;
          socket.write('354 go ahead\r\n');
        } else socket.write('250 ok\r\n');
      });
    });
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const transport = nodemailer.createTransport({
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      secure: false,
      ignoreTLS: true,
    });
    return transport
      .sendMail({ from: 'a@example.test', to: 'b@example.test', subject: 'Hi', text: 'Hello' })
      .then(
        () => null,
        (err: unknown) => err,
      );
  }

  it('does not call a message unsent when the server took it and hung up', async () => {
    const err = await sendTo('after-message');
    expect(err).toMatchObject({ code: 'ECONNECTION' });
    expect(sendNeverDelivered(err)).toBe(false);
  });

  it('knows nothing was sent when the server turned the session away', async () => {
    const err = await sendTo('ehlo');
    expect(err).toMatchObject({ code: 'ECONNECTION' });
    expect(sendNeverDelivered(err)).toBe(true);
  });

  it('knows nothing was sent when no connection was made', () => {
    expect(sendNeverDelivered(errno('ECONNREFUSED', 'connect ECONNREFUSED'))).toBe(true);
    expect(sendNeverDelivered(errno('ECONNRESET', 'read ECONNRESET'))).toBe(false);
  });
});

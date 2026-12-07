/**
 * Read a server's TLS certificate without trusting it and without sending
 * anything: the handshake completes, the certificate is copied, the socket
 * closes. This is how Test shows a self-signed certificate for the person to
 * confirm before any request (and so any key) goes to that server.
 */
import net from 'node:net';
import tls from 'node:tls';

export interface ServerCertificateInfo {
  /** Whether the system's trusted authorities accept it for this host. */
  trusted: boolean;
  /** Why not, in Node's words (`DEPTH_ZERO_SELF_SIGNED_CERT`), when it is not. */
  untrustedReason?: string;
  pem: string;
  /** SHA-256 of the DER bytes, colon-separated hex. */
  fingerprint256: string;
  subject?: string;
  issuer?: string;
  validFrom?: string;
  validTo?: string;
}

const CERTIFICATE_TIMEOUT_MS = 5_000;

function nameOf(fields: unknown): string | undefined {
  if (!fields || typeof fields !== 'object') return undefined;
  const record = fields as Record<string, unknown>;
  const cn = record.CN;
  if (typeof cn === 'string') return cn;
  const o = record.O;
  return typeof o === 'string' ? o : undefined;
}

/** Null for an `http:` address, which has no certificate. Rejects when the server cannot be reached. */
export async function readServerCertificate(
  baseUrl: string,
  opts: { timeoutMs?: number } = {},
): Promise<ServerCertificateInfo | null> {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:') return null;
  const port = url.port ? Number(url.port) : 443;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise<ServerCertificateInfo>((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      // SNI names a host, never an address.
      ...(net.isIP(host) === 0 ? { servername: host } : {}),
      rejectUnauthorized: false,
      ALPNProtocols: ['http/1.1'],
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error('the connection timed out'), { code: 'ETIMEDOUT' }));
    }, opts.timeoutMs ?? CERTIFICATE_TIMEOUT_MS);
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate(false);
      const trusted = socket.authorized;
      const reason = socket.authorizationError;
      socket.end();
      if (!cert?.raw) {
        reject(new Error('the server presented no certificate'));
        return;
      }
      const base64 = cert.raw.toString('base64');
      resolve({
        trusted,
        ...(!trusted && reason ? { untrustedReason: String(reason) } : {}),
        pem: `-----BEGIN CERTIFICATE-----\n${base64.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`,
        fingerprint256: cert.fingerprint256,
        ...(nameOf(cert.subject) ? { subject: nameOf(cert.subject) } : {}),
        ...(nameOf(cert.issuer) ? { issuer: nameOf(cert.issuer) } : {}),
        ...(cert.valid_from ? { validFrom: cert.valid_from } : {}),
        ...(cert.valid_to ? { validTo: cert.valid_to } : {}),
      });
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

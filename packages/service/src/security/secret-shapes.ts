/**
 * Secret shapes that are nearly never anything else. Nothing Gezel posts to
 * GitHub on a gezel's behalf has a reason to carry one; an injected gezel
 * does. Shared by the comment route a gezel calls and the review a finished
 * task publishes, so the two refuse the same text.
 */
export const SECRET_SHAPES: readonly RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
];

/** Whether `text` holds something shaped like a credential or private key. */
export function looksLikeSecret(text: string): boolean {
  return SECRET_SHAPES.some((shape) => shape.test(text));
}

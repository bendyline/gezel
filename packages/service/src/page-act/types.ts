/**
 * The acting worker's protocol (IPC, both directions JSON) and what each
 * command answers. Contract: docs/website-connector.md "Acting", ADR 0037.
 */

import type { SiteRules } from './rules.js';

export type ActWorkerRequest =
  | {
      type: 'open';
      executablePath: string;
      proxyServer: string;
      profileDir: string;
      /** The connection's saved sign-in. */
      storageState?: unknown;
      /** Hosts the session may reach; the proxy enforces the same list. */
      hosts: string[];
      rules: SiteRules[];
      /** Launch with Chrome's automation marker (the default). */
      marked: boolean;
      /** How long a held request waits for the person. */
      holdTimeoutMs: number;
    }
  | { type: 'goto'; id: number; url: string }
  | { type: 'read'; id: number }
  | { type: 'click'; id: number; ref: string }
  | { type: 'type'; id: number; ref: string; text: string; submit: boolean }
  | { type: 'choose'; id: number; ref: string; option: string }
  | { type: 'hold-answer'; holdId: string; allow: boolean }
  | { type: 'storage-state'; id: number }
  | { type: 'close' };

/** A request the person was asked about during a command, and their answer. */
export interface HeldRequest {
  method: string;
  url: string;
  allowed: boolean;
}

/** What a command answers: where the page is now and what it shows. */
export interface ActResult {
  ok: boolean;
  /** Why the command failed, in words a model can act on. */
  message?: string;
  url: string;
  title: string;
  /**
   * The page as an accessibility snapshot. Elements carry `[ref=…]`, which
   * click, type and choose take. Shortened past {@link MAX_SNAPSHOT_CHARS}.
   */
  snapshot: string;
  /** Requests held for the person during this command, with their answers. */
  held: HeldRequest[];
  /** Changing requests stopped during this command without asking (no action of the gezel's). */
  blocked: number;
  /** The page shows a password field: it may have signed out. */
  passwordField: boolean;
}

/** A request the worker holds until the daemon answers. */
export interface ActHold {
  holdId: string;
  method: string;
  url: string;
  body?: string | null;
  contentType?: string;
  /** The command that made the page send it. */
  action?: string;
}

export type ActWorkerReply =
  | { type: 'opened'; version: string; sandboxVerified: boolean }
  | { type: 'open-failed'; message: string }
  | { type: 'result'; id: number; result: ActResult }
  | { type: 'storage-state'; id: number; state?: unknown }
  | ({ type: 'hold' } & ActHold);

export const MAX_SNAPSHOT_CHARS = 40_000;

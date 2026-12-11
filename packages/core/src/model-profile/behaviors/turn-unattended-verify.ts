/**
 * `turn.unattended-verify` — marker behavior. When an unattended send (no
 * one watching, no task gates) changed a file or ran a command and is about
 * to end, the chat manager gives the model one more turn to check the result
 * against the request: names, paths and output format, then run what it made.
 *
 * Why: unattended runs ended on a confident summary of work that was never
 * run. On a Terminal-Bench pilot (2026-12-08) seven tasks finished early and
 * wrong with most of their time unused; one said "everything is created and
 * verified" 30 seconds in, with its own check script never run and failing
 * on its first import. A person watching would have asked "did you run it?".
 *
 * Off by default until the unattended eval suite measures it; turn it on for
 * a run with `GEZEL_FORCE_BEHAVIORS=turn.unattended-verify`. Text and gating
 * live in the chat manager (`UNATTENDED_VERIFY_NUDGE`).
 */

import type { Behavior } from '../types.js';

export const TurnUnattendedVerify: Behavior = {
  id: 'turn.unattended-verify',
  description:
    'Before an unattended send that changed files or ran commands ends, gives the model one turn to check its work against the request and run what it made.',
};

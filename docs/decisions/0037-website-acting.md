# 0037 — Websites: a gezel may act on a signed-in site, and a change waits for the person

Status: Accepted (2026-12). Amends [0031](0031-website-connector.md) decisions 3, 4
and 6 and two of its rejected alternatives.
Contract: [website-connector.md](../website-connector.md).

## Context

Many services a person uses have no API Gezel can reach, or one that grows
harder to configure every year, and some (an airline's booking pages) have
none at all. A website connection already holds the one thing those pages
need: a sign-in, saved per connection, in a contained browser the person can
open. 0031 kept that browser read only. People want their crew to do the
work there: read the pages behind the sign-in, fill a form, prepare a post.

The danger is the same as with any agent driving a browser. A page can carry
instructions, and a click can send something in the person's name. The
design rests on one rule a model cannot argue with: the runtime sees every
request the page makes and decides what leaves.

## Decision

1. **Acting is a separate worker.** `page-act/act-worker.ts` drives a page on
   the gezel's behalf through a fixed set of commands: open an address on
   the connection's sites, read the page, click, type, choose, scroll, go
   back. It evaluates no script a model supplies, reads no cookies, uploads
   and downloads nothing. The capture worker stays input-free, and its test
   now scans every capture file except the acting worker.
2. **The person switches it on per connection** (`allowActing`), from their
   own app only. A gezel's session cannot set it.
3. **A change waits for the person.** The acting worker classifies every
   request a page makes. Reads (GET, HEAD, OPTIONS) continue. A request that
   could change something (any other method, or a link that reads as an
   action, such as sign out or delete) is held while a gezel's action is in
   flight and shown to the person as a question: the site, what the gezel
   did, the method and path, and the body, shortened and with secrets
   removed. It continues only on the person's click and is aborted on a
   decline, at its deadline, or when no one is there to answer (the turn was
   not the person's). A changing request with no gezel action in flight (a
   beacon, an autosave) is aborted and counted, never asked about.
4. **The connection's hosts are the boundary, not route checks.** An acting
   session's proxy has an allowlist: the connection's own hosts, the hosts
   learned in its window, and hosts a site rule names. It refuses any other
   name before resolving it. The 0031 escapes of route-only checks are
   closed by other means: redirect hops and worker requests can only reach
   allowed hosts (the proxy), WebSockets are closed in the browser
   (`routeWebSocket`), WebRTC's UDP is closed by the seeded profile, and the
   proxy pins addresses against rebinding. Non-GET requests without a frame
   (workers) are aborted.
5. **At Lockdown, only in the person's turn.** Looking and clicking need the
   connection's switch and, at the default level, a turn the person started.
   Unattended acting (a schedule, night work) needs Unrestricted, and even
   there a change is aborted because no one can answer. This is the one
   place a gezel drives a browser below Unrestricted; it is allowed because
   nothing leaves without the person's click.
6. **Page text is untrusted.** What an acting read returns passes the content
   scanner, is labeled untrusted, and joins the turn's untrusted context.
7. **Site rules are code.** Which non-GET requests of a site only read (a
   GraphQL query, a search) and which are noise to drop is a rule in an
   in-code registry, never content a catalog source can ship, because a rule
   decides what may leave without asking.

## Consequences

- One sign-in per connection stays: a window, a pass and an acting session
  hold its lease one at a time, so none of them signs the others out.
- A site that reads through POST raises a question per page until it has
  rules. Such sites are not usable for acting until then.
- The hold sees what the browser's request rules see. A site that changes
  something on a plain GET link that does not read as an action is not held.
- A changing request that escapes the browser's route (if any does) can
  only reach the connection's allowed hosts.
- In a crew, only the session the person is talking to can get a change
  approved; a gezel-to-gezel turn never counts as the person's.

## Rejected

- **Driving the person's own browser**: every site they are signed in to,
  and their whole history, in reach of a page's instructions.
- **An Android emulator or a dedicated phone**: the emulator's images cannot
  be redistributed and apps that check device integrity refuse it; a phone
  needs a second Google account and developer mode, which is too much to ask.
- **A per-site switch that lets a gezel act without asking**: one prompt
  injection on that site would post in the person's name.
- **Holding every request**: pages fetch dozens of things to draw themselves.

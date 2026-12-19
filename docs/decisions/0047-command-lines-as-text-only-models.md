# 0047 — Command lines as text-only models in an app's own host

Status: Accepted (2026-12). Preview, like the app kit.

## Context

An app with a Gezel host of its own can use models on this computer. For a
model in the cloud, it needs a key, and the embedded host keeps none
([0046](0046-model-library-for-apps.md)). Many people are signed in to Claude
Code or Codex already. Those programs keep the sign-in themselves.

But they are agents. Gezel refuses to serve them to other apps, because a Codex
agent behind `/v1` was a shell for any local program (`caller-providers.ts`).
An app that wants an answer in text does not want an agent.

Their flags do not say what a model gets. We measured that by giving each
command line a model server on this computer to talk to:

| | As it comes | With the flags for "no tools" | As Gezel starts it now |
| --- | --- | --- | --- |
| Codex 0.172.0 | 11 tools, skills, tools of the account | Its shell is off, but an `exec` tool with `apply_patch`, `view_image` and sub-agents stays | None |
| Claude Code 2.1.353 | 14 tools, the person's `CLAUDE.md`, hooks run | None | None, or one that takes the answer in its JSON schema |
| Copilot 1.0.103 | — | 18 tools with an empty allow-list, none with a made-up name | Not offered |

## Decision

**The embedded host can offer Claude Code and Codex as models that answer with
text.** An app turns that on with `host.commandLines`. It is off otherwise,
because what those models are asked leaves the computer. `/v1/chat` serves
them, with a JSON schema if the app gives one. Tools, turns and images are
refused. The daemon's `/v1` goes on refusing both.

**No tools, and Gezel checks that.** Each question is a new process: no shell,
an empty folder, a short list of environment variables, the question through
standard input, and none of the person's settings beyond the sign-in. Codex
gets a description of its model without tools, since that is where they come
from. Before the first use, and whenever the program changed, Gezel lets it ask
a server on this computer and reads which tools the request offers. One
unknown tool, and the command line is not used. A tool in the output of a
later run ends that run. Claude Code lists its tools at the start of each, so
there the check is repeated every time.

**Nothing starts unasked.** `GET /api/command-lines` starts the programs to see
what is there, so an app calls it when the person asks. Adding a model asks it
one short question, because only that shows whether the person's plan has it.
Then it is in a file, and `/v1/models` lists it without starting anything:
`source: cli`, `runs_on: cloud`, and `company`, which says who gets the
questions. A model that was not added is refused.

**The app asks for consent.** Gezel says where a model runs. What an app sends,
and what it tells people before, is up to the app. The app kit's dialog has a
tab for command lines in its advanced mode, and says where questions go.

**Copilot is not offered.** Its instructions for an agent cannot be replaced, it
keeps to no schema, and each question costs a third of a premium request.

## Alternatives considered

- **Trust the flags.** They were not enough for Codex, and any update can add a
  tool.
- **Move the daemon's providers into `inference`.** They are built for agents:
  MCP servers, permissions, saved sessions, quota. What an app needs shares
  little with that.
- **The companies' own SDKs.** They need a key, or the sign-in of the person,
  which Gezel would then hold.

## Consequences

- A program of another company runs with network access and the person's
  sign-in. It is not in a sandbox.
- The limit for the length of a reply does not reach a command line, so a reply
  is never reported as cut off.
- On Windows, Gezel starts only a real program and no `.cmd` script, as that
  takes a shell. It knows where the npm packages keep theirs.
- `child` mode does not offer them yet, because the daemon does not pass the
  option on.
- Anthropic's terms forbid an app to offer the Claude sign-in or to pass on
  requests with it, and allow people to sign in to the unmodified Claude Code.
  Gezel starts the program that the person installed and never reads its
  sign-in. Settle for each app whether that is enough before it is released.
- The daemon's own text-only use of Codex still relies on flags. It should use
  the description without tools as well.

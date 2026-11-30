# DocBlocks toolset — real documents and media from Markdown

Gezel desktop ships the [DocBlocks](https://github.com/bendyline/docblocks) MCP server as a
**bundled catalog toolset** (`docblocks`), so gezels can turn markdown into real
Office documents and rendered media — editable `.pptx` and `.docx`, `.pdf`, XLSX,
CSV, HTML, EPUB, DBK, MP4, animated GIF, and (from 2.4.0) single-image dashboard
PNGs — instead of hand-assembling HTML, raw OOXML, or base64.

## Phones and tablets

Gezel bundles the DocBlocks document-source contract and its Squisq format
converters in the mobile app. A conversation can read a project document,
convert it, review its contents and save the resulting bytes to the project.
Word, PDF, PowerPoint, Excel, CSV, EPUB, HTML, HTML ZIP, Markdown and DBK
exports run on the device. Document previews show reconstructed content.
The native Files picker can save a copy for use outside Gezel.

The portable plan picker lists workflows whose tools, scripts and checks the
host supplies. A plan that also requires web research, browser automation or
video rendering remains available on desktop. Quotes & Bids can price and
save an estimate independently of its suggested export toolset.

## Desktop

## 1. The bundled toolset

[data/toolsets/do/docblocks/ in bendyline/gilde](https://github.com/bendyline/gilde/tree/main/data/toolsets/do/docblocks)
pins `@bendyline/docblocks-cli` by exact version + tarball SHA-256 and spawns it
as a stdio MCP server via the normal `npm-package` install pipeline
(`node <install>/dist/bin.js mcp`). The version manifest lists all **19 canonical
tools** — that list is load-bearing: craftbook `autoAllow` derives its
pre-authorized tool set from `tools[].name`
(see [docs/craftbook-toolsets.md](craftbook-toolsets.md)), so keep it in sync with
the server when bumping versions (`docblocks mcp` publishes exactly 19 tools, no
aliases; verify with a `tools/list` against the new tarball).

Since 2.7.3 the daemon ships DocBlocks itself: `@bendyline/docblocks-cli` is an
exact-pinned dependency of `packages/service`, currently **2.8.5** (tarball
SHA-256 `0ff35ddfc7720cc5f62db4d8efea0728399941bd5e115ea9b149c3987509935b`).
[bundled-docblocks.ts](../packages/service/src/toolsets/bundled-docblocks.ts)
resolves it as an immutable system toolset, so it works on first launch and
offline with no catalog download, and an install request returns it instead of
fetching Gilde's copy. The Gilde manifest still supplies the tool inventory that
craftbook `autoAllow` reads, so its `tools[]` must match what the bundled
server publishes; the catalog contract test pins that list.

The bundled copy joins only sessions that make a document
(`bundledDocblocksJoinsSession`): a task whose craftbook declares `docblocks`
(steps that set `toolPolicy.disallowToolsets: ['docblocks']` still drop it),
a delegation whose expected deliverable is a binary document, and a chat in
which the person named a `.pptx`, `.docx` or `.xlsx` file. That last one is
read from the person's own messages, so it only ever turns on, and the session
is rebuilt once, on the message that first names one. PDFs do not count:
reading one is `read_doc_as_markdown`'s job, and making one is a craftbook's.
Without it, a designer asked in plain chat to restyle a deck from a brand deck
had no `infer_theme_from_file` (docblocks-theme-roundtrip, 0 of 6 trials,
2026-10-29). Its 19 tool
schemas cost about 14,000 prompt tokens and a Node process per session; when
1.26299.99 gave it to every session, the Meester's first turn grew from 22.7k
to 37.4k prompt tokens. The gate filters the system roster once, before the
prompt listing and the bridge spawn both read it. A copy installed at gezel,
shared or project scope (an install from before 2.7.3, for example) is not
gated.
Compared with the old 2.0.0 inventory,
`validate_document` is gone and `get_authoring_context` is present. Plain
Markdown needs no validation preflight; conversion reports and previews carry
the useful diagnostics.

**2.4.0 adds squisq dashboards as a conversion target** — no new tool names
(the 19-tool inventory is unchanged, so craftbook `autoAllow` derivations are
unaffected): `convert_document` accepts a `{ format: 'png', resolution?,
width?/height?, layout?, style?, title? }` target that renders the markdown's
top-level blocks as one PNG mosaic (resolution presets `hd`, `fhd` (default),
`4k`, `square`, `square-2k`, `portrait`, `portrait-4k`, `standard`; styles
`basic | card | panel | accent`), plus a `create-dashboard` MCP prompt.
Gezel's own ambient dashboard (see [ADR 0007](decisions/0007-ambient-display-applier.md))
renders through `@bendyline/squisq-cli` directly and does not depend on this
toolset — the `png` target is the agentic, on-demand surface.

To bump: set the new version in `packages/service/package.json` and in
`bundled-docblocks.ts` (`VERSION`, plus `SHA256` = `sha256sum` of the
`npm pack` tarball), refresh the lockfile under the install lock, and confirm a
`tools/list` against the new package still returns the 19 tools above. When the
inventory changes, update Gilde's `versions/<ver>/manifest.json` too and bump
Gezel's Gilde pin once that release is published.

Outside AI apps (Claude Code, Codex and the rest) get six of these tools
through Gezel's harness, which starts this same bundled DocBlocks beside
itself and lists the tools from a snapshot of its schemas. A DocBlocks bump
therefore also needs `node scripts/snapshot-docblocks-tools.mjs`. See
[harness-tools.md](harness-tools.md#making-documents).

## 2. Project-scoped filesystem authority (ChatManager)

`docblocks mcp` starts with **zero filesystem authority** — roots must be granted
as CLI args at spawn. The toolset-spawn loop in
[packages/service/src/chat/manager.ts](../packages/service/src/chat/manager.ts)
(same pattern as the `@playwright/mcp` special-args branch) grants each session
its project scope:

- `--allow-read <workspaceDir> <artifactsDir>` — so file-kind document sources
  (`report.md` in the workspace, a previously saved `.docx` in artifacts) resolve
  via `list_roots`.
- `--allow-write <artifactsDir>` — **artifacts only, never the workspace.**
  Workspace writes stay behind the security-gated builtin tools
  (`allowFileEdits`); the artifacts drawer is the deliberately-ungated output
  surface, and anything DocBlocks saves there shows up in the project's
  Artifacts tab immediately.

DocBlocks physically validates every root at startup, so only directories that
exist are granted (the artifacts drawer is created on demand; an external
`workingDir` is the user's folder and is skipped when missing). Non-builtin
toolsets remain subject to the security ceiling — locked-down postures refuse to
spawn them at all. Coverage:
[manager-docblocks-toolset.test.ts](../packages/service/src/chat/manager-docblocks-toolset.test.ts).

## 3. The craftbooks

Four bundled craftbooks exercise the Markdown → convert → preview →
`save_artifact` workflow end to end, declaring the toolset with `autoAllow: true`
so unattended runs never stall on a permission prompt:

- **`powerpoint-deck`** — PowerPoint from Content: outline → slide-structured
  `deck.md` (one `#` per slide) → `convert_document` to editable PPTX
  (`slideBreak: h1`, theme, `autoTemplates`) → preview → save `deck.pptx`.
- **`research-to-document`** — Word Document from Content or Research: scope →
  supplied/researched source log → `report.md` → one conversion to `.docx`
  (+ `.pdf` on request) → preview → save. There is no obsolete
  `validate_document` call.
- **`report-pdf`** — Formatted PDF Report: outline → complete `report.md` →
  direct PDF conversion → page preview → save `report.pdf`. The legacy
  `report.html`/print-CSS phase and generic Developer are gone.
- **`narrated-slideshow`** (displayed as Animated Content Slideshow) — outline →
  `slideshow.md` (one `#` per scene) → one atomic MP4+GIF conversion → frame
  previews → save both rendered files. The legacy HTML player is gone.

All four gate on the real saved artifact (`minBytes` with `artifact: true`).
Their production roles are content/design specialists, not Developers hired solely
to make an intermediary page.

## Workflow notes for prompt authors

- Conversions are **artifact-first**: `convert_document` returns immutable
  session artifacts; nothing touches disk until `save_artifact`. Saving uses
  no-replace by default — replacing an existing file needs `ifExists: "replace"`
  plus the `expectedSha256` of the current file (available from the earlier
  save/convert result).
- Call `list_roots` first for durable output. Prefer a file source such as
  `{ "kind": "file", "rootId": "<workspace>", "path": "report.md" }` so
  DocBlocks reads the Markdown directly from its granted project root.
- Plain Markdown converts directly. Call `get_authoring_context` only when exact
  target, template, theme, transform, or annotation guidance would materially
  help; do not turn it into a mandatory preflight.
- Read existing workspace DOCX/PPTX/PDF/XLSX sources with `read_doc_as_markdown`,
  not the text-only `read_file`. Use DocBlocks `inspect_document` for structure,
  tables, theme, and format diagnostics; reopen saved outputs using file sources
  because artifact URIs belong to the MCP session that created them.
- `preview_document` returns bounded visual items (max 20 per call). Check
  `previewBasis`: Office/PDF previews reconstruct imported content and do not
  establish native pagination, fonts, or clipping; MP4/GIF previews currently
  extract only the first frame. Review notes must say what was actually checked.
  The bundled 2.6.1 release delivers inline MCP images with a shared 4 MiB
  encoded budget.
- Default fidelity is `editable-native` for DOCX/PPTX, `rendered-fidelity` for
  MP4/GIF, and `semantic` for most other formats. MP4/GIF (and
  `rendered-fidelity`/`hybrid` PPTX/PDF) need Chromium; MP4/GIF also need
  FFmpeg. Surface a missing media runtime as a blocker instead of substituting
  HTML.
- Discover vocabulary live (`list_themes`, `list_templates`,
  `list_transform_styles`, `list_formats`) instead of hard-coding IDs in
  prompts.
- From 2.7.16 a PPTX slide whose whole body is one list of 2–6 short items is
  drawn as a picture of how the items relate, with no annotation: a numbered
  list as steps, `Label: detail` items as cards, dated items as a timeline.
  `recommend_templates` reports the reading as `profile.listShape`. A book that
  wants plain bullets annotates the heading `{[list]}` or keeps an introduction
  sentence on the slide. Neither preview shows the picture: a Markdown source
  previews the list as written, and a saved deck's `reconstructed-import`
  preview (like `read_doc_as_markdown`) gives each step number its own line and
  a card's label and detail separate lines. Review prompts must not read either
  as a defect.

## Real integration evals

The `craftbooks` suite retains its hermetic simulators. Those scorecards are useful
for orchestration, but fake conversion results and Markdown-only checks cannot
prove the DocBlocks integration. The separate `docblocks` suite runs all four
production workflows, installs the real toolset, and requires successful convert,
preview, and save calls plus valid saved binary containers. It observes the
craftbook's own repair routing; the eval does not tell an active researcher to
write the final document early.

```sh
pnpm eval:all --suite docblocks --count 1 --provider mlx --model <installed-model>

# Test a built local CLI without changing product configuration or release pins.
GEZEL_EVAL_DOCBLOCKS_DIR=/absolute/path/to/docblocks/packages/cli \
  pnpm eval:all --suite docblocks --count 1 --provider mlx --model <installed-model>

# Deterministic real-MCP probe: PPTX/DOCX/PDF/XLSX/CSV/MP4/GIF, previews, restart.
GEZEL_EVAL_DOCBLOCKS_DIR=/absolute/path/to/docblocks/packages/cli \
  node scripts/run-with-dependency-lease.mjs --direct-node evals/src/bin/docblocks-smoke.ts
```

Build the CLI before running. Keep that build fixed for the duration of a matrix;
an isolated package copy is useful during iteration. Local overrides record the
actual package version and entry SHA-256 alongside the catalog identity in
`docblocks-eval-provenance.json`. Chromium is required for visual previews and
FFmpeg for media; run in an environment that can launch them. The smoke probe
retains evidence, real outputs, and returned preview PNGs for inspection.
Set `SQUISQ_FFMPEG` to an absolute FFmpeg executable path if it is not discoverable
on `PATH`; the smoke probe forwards this override to the MCP server.

The override is installed in the shared toolset roster, and scenario setup checks
its resolved path. A system-scoped override can otherwise be shadowed by a
shared published install and silently test the wrong CLI.

Craftbook review success should advance to publishing or finishing by default;
only a named defect should route back to writing. DocBlocks publishing roles
must be reasoning roles: the `video-generator` role dispatches `generate_video`
directly and cannot follow a multi-tool DocBlocks procedure. Render GIF and MP4
in separate calls with explicit dimensions and frame rates so each receives its
own operation budget.

The current `consumes` contract synthesizes `read_file`/`read_artifact` text-read
instructions. Keep native binaries in format-aware procedure instructions and
output gates until required-input metadata can name a native reader. Markdown
artifacts remain declared inputs. `read_artifact` and `read_files` supply requested
text slices and pagination fields in both text and structured MCP results;
batched reads also preserve item-level errors.

Run DocBlocks' own `npm run eval:mcp -- run --suite full` as complementary
PowerPoint/Word content coverage. Its content/grounding scores and native package
checks are distinct from Gezel's multi-role completion gates. Neither substitutes
for opening the saved files in Word or PowerPoint when assessing native fidelity.

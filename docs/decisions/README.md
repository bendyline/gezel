# Architecture decisions

This directory records decisions whose rationale is easy to lose by reading
the implementation alone. Keep the small amount of personality in nearby code
comments; use a decision record to preserve the constraint, alternatives, and
regression surface when an anecdote is carrying architectural weight.

| Decision | Status | Subject |
| --- | --- | --- |
| [0001](0001-runtime-tool-inventory.md) | Accepted | Generate model tool instructions from the runtime tool surface |
| [0002](0002-onnxruntime-public-hoist.md) | Accepted | Publicly hoist `onnxruntime-*` packages under pnpm |
| [0003](0003-throughput-scaled-eval-ceilings.md) | Accepted | Scale eval hard ceilings by measured decode throughput |
| [0004](0004-accounts-and-project-acls.md) | Proposed | Accounts and per-project ACLs for shared machines |
| [0005](0005-indexing-3.0.md) | Accepted | Indexing 3.0: the `artifacts/shadow` tree, index provenance, whole-file reviews |
| [0006](0006-shared-library-project.md) | Accepted | The shared document library is a project (Documents becomes a facade) |
| [0007](0007-ambient-display-applier.md) | Accepted | Gezel is the wallpaper rotator, applied from Electron main |
| [0008](0008-per-task-artifact-folders.md) | Accepted | Per-task artifact folders (`tasks/<num>/`) over dedicated task-file tools |
| [0009](0009-observation-corpora.md) | Accepted | Observation corpora: tabular connector data, Parquet, and a local query engine |
| [0010](0010-shared-band-prefix-reuse.md) | Accepted | Shared-band prompt-prefix reuse on MLX (cache keying + the never-lengthen invariant) |
| [0011](0011-workspace-tables.md) | Accepted | Workspace spreadsheets and data files become queryable tables |
| [0012](0012-gezk-open-format.md) | Accepted | gezk becomes an open format (0.5) published on Hugging Face |
| [0013](0013-app-tool-relay.md) | Accepted | Apps register tools the daemon relays back to them (in-memory MCP bridge) |
| [0014](0014-craftbook-inputs.md) | Accepted | Craftbook inputs: declared source files, read in place or uploaded |
| [0015](0015-project-inference.md) | Accepted | Document path → project folder inference (well-known folders, forbidden roots, the climb) |
| [0016](0016-office-host.md) | Accepted | Office host: a per-user local CA, a stable HTTPS listener, and same-origin consent |
| [0017](0017-relevance-model.md) | Accepted | A relevance model: an on-device cross-encoder, calibrated or reorder-only |
| [0018](0018-local-add-in-grants.md) | Accepted | Gezel's own local add-ins connect without a connection code |
| [0019](0019-multimodal-embeddings.md) | Accepted | Multimodal embeddings with EmbeddingGemma 2: one space for text, photos, video and audio |
| [0020](0020-phone-photo-reading.md) | Accepted | Phones read chat photos with the OS first and a small vision model second |
| [0021](0021-read-only-folders.md) | Accepted | Added folders: read-only, indexed home-side, crewed only by the person's act |
| [0022](0022-windows-mxc-sandbox.md) | Accepted | Windows scripts run in Microsoft's MXC process container |
| [0023](0023-harness-tools.md) | Accepted | Gezel's tools in other AI apps: a project-bound, ephemeral `harness` token and a nine-tool profile |
| [0024](0024-resolved-file-edges.md) | Accepted | Resolved file edges are an index artifact; villages keep the graph they were founded on |
| [0025](0025-device-connectors.md) | Accepted | Device connectors: local hardware as a live, private connector (cameras first) |
| [0026](0026-lookouts.md) | Accepted | Lookouts: a person's standing instruction to a project, acted on structured answers only |
| [0027](0027-issue-triage.md) | Accepted | Issue triage: outside coding apps judge the night shift's leads, and the verdicts teach the reviewer |
| [0028](0028-package-scripts-and-egress-tripwire.md) | Accepted | Package scripts get their own switches, and tool calls pass an egress tripwire |
| [0029](0029-container-hosting-and-accounts.md) | Accepted | Container hosting: a container listener, and accounts for network sign-in |
| [0030](0030-per-backend-speculation.md) | Accepted | Speculation is chosen per backend, and a drafter can never cost a working model |
| [0031](0031-website-connector.md) | Accepted | Websites: an offline web gezels can read without reaching it |
| [0032](0032-connector-test-strategy.md) | Accepted | Testing connectors without an account for each provider |
| [0033](0033-spectral-published-components.md) | Accepted | Spectral connectors run Prismatic's published components |
| [0034](0034-page-libraries.md) | Accepted | Pages load libraries from a local shelf |
| [0035](0035-kept-local-data.md) | Accepted | A connection's data can stay on models on this computer |
| [0036](0036-app-turns.md) | Accepted | Apps run a turn on the engine, with their own tools |
| [0037](0037-website-acting.md) | Accepted | A gezel may act on a signed-in site; a change waits for the person |
| [0038](0038-model-servers.md) | Accepted | Model servers: OpenAI-compatible servers a person adds by address, with their own privacy switch |
| [0039](0039-native-shell.md) | Accepted | A gezel's own shell, `run_command`, at Unrestricted |
| [0040](0040-shell-switch-and-connected-level.md) | Accepted | Running commands as the person is a switch of its own; Connected sits below it |
| [0041](0041-catalog-viewer-in-app-kit.md) | Accepted | The app kit has a viewer for knowledge catalogs |
| [0042](0042-liniebench-in-the-eval-harness.md) | Accepted | The eval harness runs Linie's security review benchmark |
| [0043](0043-engine-pill-in-app-kit.md) | Accepted | The app kit has an engine pill, fed by the app's own engines |
| [0044](0044-chat-runner-in-app-kit.md) | Proposed | The app kit's chat can run its turns outside the page |
| [0045](0045-app-turns-stream-the-reply.md) | Proposed | An app turn streams only the reply, and sends what the model thinks apart |
| [0046](0046-model-library-for-apps.md) | Accepted | Apps get one model list, whatever the engine or source, and a dialog that adds to it |
| [0047](0047-command-lines-as-text-only-models.md) | Accepted | Claude Code and Codex as text-only models in an app's own host, checked to have no tools |
| [0048](0048-any-program-in-the-sandbox.md) | Proposed | Any program runs in the sandbox, from a small package of its own |
| [0049](0049-an-app-linked-to-the-persons-gezel.md) | Proposed | An app with engines of its own can also use the person's Gezel, whenever that is open |
| [0050](0050-calculations-in-an-interpreter.md) | Accepted | Calculations and queries run in an interpreter that can only read, and save nothing |
| [0051](0051-openrouter.md) | Accepted | OpenRouter is a provider of its own, on Gezel's turn loop, credited by released builds only |
| [0052](0052-catalogs-about-places.md) | Proposed | Catalogs about places say how well known a place is, what it is, and whether its point is exact |
| [0053](0053-catalogs-declare-typed-fields.md) | Accepted | Catalogs declare typed fields that search, browsing and counts can filter on (gezk 0.9) |

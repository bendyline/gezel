/**
 * ─ Built-in toolsets ────────────────────────────────────────────────
 *
 * The main MCP server (`@bendyline/gezel-mcp`) registers 90+ tools.
 * Sending all of them on every chat turn fills 10K+ input tokens of
 * tool schemas before the user's message is even read — enough to
 * trip OpenAI Tier-1 TPM caps on a fresh "hello?" turn. The fix is
 * to bucket those tools into named groups and only expose the groups
 * a given gezel actually needs.
 *
 * Each group surfaces in the catalog as a synthetic toolset manifest
 * with `runtime.kind === 'builtin'`. A gezel's toolsets can install /
 * uninstall these groups exactly like third-party MCP toolsets;
 * `ChatManager` reads the per-gezel toolsets, expands the groups to a
 * tool-name allowlist, and hands it to `McpBridgePool` which strips
 * everything else before serializing for the model.
 *
 * Membership is the single source of truth for role defaults
 * (`role-tool-filter.ts` references group ids, not tool names) and
 * for the picker UI. New tools added to the MCP server should be
 * dropped into a relevant group here so they reach gezels at all.
 *
 * Catalog id format: `builtin.<group-id>` (e.g. `builtin.workspace-fs-read`).
 * The prefix keeps us out of the third-party id namespace.
 */
export interface BuiltinToolsetGroup {
  id: string;
  name: string;
  description: string;
  tools: string[];
}

export const BUILTIN_TOOLSETS: BuiltinToolsetGroup[] = [
  {
    id: 'memory',
    name: 'Memory',
    description:
      'Search indexed project knowledge through one unified surface, plus persistent notes a gezel can recall and write back. The generic search spans workspace content, artifacts, project/gezel memory, and shared documents.',
    tools: [
      'search',
      'knowledge_nearby',
      'knowledge_fields',
      'search_memory',
      'save_memory',
      'list_memories',
    ],
  },
  {
    id: 'workspace-fs-read',
    name: 'Workspace File Reading',
    description:
      "Read, list, search, and diff files in the project workspace, look at its pictures, and retrieve a referenced tracked issue's durable metadata. Mirrors Node's `fs` reads plus content/glob search. Diagnose-only — pair with `workspace-fs-write` to actually mutate.",
    // Looking at a picture in the folder is a read. With the reader only in
    // `images`, a Builder asked what a chess board showed had no way to see
    // it (Terminal-Bench chess-best-move, 2026-12-08). A session whose model
    // cannot see images has it withheld by its provider.
    tools: [
      'list_dir',
      'read_file',
      'read_files',
      'read_image_as_base64',
      'stat',
      'validate',
      'grep_files',
      'find_files',
      'diff_files',
      'get_file_issue',
    ],
  },
  {
    id: 'code-intel',
    name: 'Code Intelligence',
    description:
      "Navigate and understand the codebase via the workspace index instead of reading whole files: outline a file's symbols, jump to a definition, read just one symbol's source, find usages, and map the repo. Every result carries line ranges so the model reads only the span it needs — a big context saver for small/medium local models.",
    tools: [
      'outline_file',
      'find_symbol',
      'read_symbol',
      'find_references',
      'map_repo',
      'search_code',
      'file_review',
      'list_file_issues',
      'set_file_issue_status',
    ],
  },
  {
    id: 'security-intel',
    name: 'Security Intelligence',
    description:
      'Static security analysis pushed into the index and reused as tools: run a whole-repo scan (dependency inventory + opportunistic semgrep/osv-scanner/gitleaks), get a posture overview with candidate systemic themes, list findings by severity/category, map the attack surface (entry points, routes, auth boundaries, secret touchpoints), inventory dependencies with advisories, and trace import-graph reachability for source→sink flows. The substrate for a deep, systemic security review.',
    tools: [
      'security_scan',
      'security_overview',
      'scan_findings',
      'map_attack_surface',
      'list_dependencies',
      'trace_taint',
    ],
  },
  {
    id: 'doc-intel',
    name: 'Document Intelligence',
    description:
      'Search and read office documents (Word, PDF, PowerPoint, Excel) that gezel has converted to markdown in the index. Keyword-search across a document corpus and read any document as scannable markdown on demand — no need to wrestle with binary files.',
    tools: ['search_docs', 'read_doc_as_markdown'],
  },
  {
    id: 'image-intel',
    name: 'Image Intelligence',
    description:
      'Navigate an indexed image library: search images by filename/caption/dimensions, summarize a folder of images for review or reorganizing, and find visually similar images. Built for folder-operations over large image collections.',
    tools: [
      'search_images',
      'find_similar_images',
      'describe_folder',
      'list_photos',
      'photo_groups',
    ],
  },
  {
    id: 'entity-intel',
    name: 'Entity Intelligence',
    description:
      'Cross-file entities the index resolved from structured metadata — email senders, document parties — and where each appears. Ask "every email from X" or "every contract naming Y" and get a dated, cross-file view.',
    tools: ['find_entity', 'list_entity_mentions'],
  },
  {
    id: 'workspace-fs-write',
    name: 'Workspace File Writing',
    description:
      'Create, write, surgically edit, rename, and delete files in the project workspace. Always paired with `workspace-fs-read` for the roles that build (developer, designer, reviewer); split out so coordinator roles (crew lead) can investigate without being tempted to do the building themselves.',
    tools: [
      'write_file',
      'append_to_file',
      'replace_in_file',
      'replace_lines',
      'apply_patch',
      'insert_at_marker',
      'copy_artifact_to_workspace',
      'make_dir',
      'delete_path',
      'rename',
      'copy_path',
    ],
  },
  {
    id: 'archives',
    name: 'Archive Tools',
    description: 'List and extract zip / tar archives in the workspace.',
    tools: ['list_archive', 'extract_archive'],
  },
  {
    id: 'documents-readonly',
    name: 'Reference Reading',
    description:
      'Read and search shared documents and knowledge sources without changing the library.',
    tools: ['list_documents', 'read_document', 'search_documents'],
  },
  {
    id: 'documents',
    name: 'Shared document library',
    description:
      'Cross-project shared library — mission docs, guidelines, and any markdown the user wants every gezel to be able to find.',
    tools: [
      'list_documents',
      'read_document',
      'write_document',
      'delete_document',
      'search_documents',
    ],
  },
  {
    id: 'artifacts',
    name: 'Project Artifacts',
    description:
      'Project-scoped read-write outputs (reports, scratch files, scripts a gezel produces, and large outputs auto-saved by tools that exceed the inline cap).',
    tools: [
      'list_artifacts',
      'read_artifact',
      'read_artifacts',
      'write_artifact',
      'replace_in_artifact',
      'grep_artifact',
    ],
  },
  {
    id: 'cameras',
    name: 'Cameras and Lookouts',
    description:
      "See what a project camera sees right now, list the person's lookouts, and propose a new lookout for them to approve. What a camera recorded earlier is in its event records, read as files.",
    tools: ['look_at_camera', 'list_lookouts', 'propose_lookout'],
  },
  {
    id: 'web-pages',
    name: 'Saved Web Pages',
    description:
      'Read the offline copies of web pages a project follows, and ask for a page the crawler already found as a link. Gezels never visit the web through these; an address that is not a found link is the person’s to save.',
    tools: ['list_web_pages', 'read_web_page', 'request_web_page'],
  },
  {
    id: 'live-pages',
    name: 'Signed-in Sites',
    description:
      'Look around and click on a site the person signed in to and switched on for acting, as them. Anything that would send or change something on the site waits for the person to allow it.',
    tools: [
      'open_live_page',
      'read_live_page',
      'click_live_page',
      'type_live_page',
      'choose_live_page',
      'close_live_page',
    ],
  },
  {
    id: 'data-tables',
    name: 'Data Tables',
    description:
      "Read a project's mirrored data tables with SQL. `list_tables` shows what is there, `describe_table` explains a table's columns and units, and `query_table` runs one read-only query and returns the answer — never the underlying rows, which is what lets a table be far larger than the context window.",
    tools: ['list_tables', 'describe_table', 'query_table'],
  },
  {
    // Apart from `code-execution`: neither tool can change a file or reach the
    // network, so a step that may not run scripts can still add up its sources.
    id: 'calculation',
    name: 'Calculation',
    description:
      'Work out numbers and try SQL without saving a file. `calculate` runs a short piece of JavaScript over project files, and `run_sql` runs queries in a throwaway database. Neither can change a file or use the network.',
    tools: ['calculate', 'run_sql'],
  },
  {
    id: 'tasks',
    name: 'Task Management',
    description:
      'Create, assign, advance, and report on tasks. The full task surface including notes, steps, and child instance spawning.',
    tools: [
      'list_tasks',
      'get_task',
      'list_craftbooks',
      'suggest_craftbook',
      'import_skill',
      'create_task',
      'start_plan',
      'invoke_craftbook',
      'update_task',
      'set_outcomes',
      'verify_outcome',
      'add_verification_step',
      'set_task_status',
      'activate_task',
      'list_task_children',
      'add_task_step',
      'advance_task_step',
      'assign_task',
      'read_task_notes',
      'write_task_note',
      'spawn_task_instances',
    ],
  },
  {
    id: 'craftbooks',
    name: 'Plan Authoring',
    description:
      "Read and write a whole craftbook, add/remove/reorder steps, set the entry step, and attach focused deliverable gates. `craftbook_write` is the atomic create/replace path; the large surgical update schema is loaded only inside an explicit craftbook-editing session. The unified surface targets either a task's embedded craftbook or a standalone local template.",
    tools: [
      'craftbook_read',
      'craftbook_write',
      'craftbook_add_step',
      'set_step_deliverable',
      'craftbook_remove_step',
      'craftbook_reorder_steps',
      'craftbook_set_entry',
      'craftbook_update',
      'export_task_craftbook',
    ],
  },
  {
    id: 'tasks-readonly',
    name: 'Task Visibility',
    description:
      'Read-only task surface for delegation roles — list tasks, inspect a specific task, read its notes. The "ping projects to see status" subset, without any of the mutation tools (create, update, assign, status, advance) that belong to the assignee or crew lead. Pair with `team-management` for a complete delegation surface.',
    tools: ['list_tasks', 'get_task', 'list_craftbooks', 'suggest_craftbook', 'read_task_notes'],
  },
  {
    id: 'task-oversight',
    name: 'Task Oversight',
    description:
      'Coordinator controls for running work: pause, resume or cancel a task, reassign it, and leave it a note. Deliberately excludes authoring, advancing and completing — those stay with the assignee and its step gates.',
    tools: ['manage_task', 'assign_task', 'write_task_note'],
  },
  {
    id: 'craftbook-launch',
    name: 'Plan Launcher',
    description:
      'Procedure-first task launch surface for coordinators: rank applicable craftbooks and invoke a selected recipe after its required setup is ready.',
    tools: ['list_craftbooks', 'suggest_craftbook', 'invoke_craftbook'],
  },
  {
    id: 'work-routing',
    name: 'Work Routing',
    description:
      'One ranked list of every way to handle a request — a craftbook, a typed or new project, a task here, recurring work, or a verdict to answer or ask — and one call that starts the option chosen. Replaces the craftbook launcher and the project macros for a coordinator; gated by the `tools.work-routing` behavior, so no role kit lists it.',
    tools: ['suggest_work', 'start_work'],
  },
  {
    id: 'team-management',
    name: 'Team & Project Management',
    description:
      'Spin up other gezels, message them, browse the gilde of templates, and manage projects + project membership. The Meester surface.',
    tools: [
      'list_gezels',
      'create_gezel',
      'update_gezel',
      'ensure_gezel',
      'message_gezel',
      'list_projects',
      'start_project',
      'fetch_repo',
      'fetch_diff',
      'update_project',
      'list_gilde',
      'list_project_types',
      'apply_project_type',
      'start_project_from_type',
      'list_project_gezels',
      'add_gezel_to_project',
      'remove_gezel_from_project',
      'list_suggested_work',
      'enable_suggested_work',
      'disable_suggested_work',
    ],
  },
  {
    id: 'ai-apps',
    name: 'AI Apps',
    description:
      'Package a configured project into a shareable .gezapp bundle and install one back. Deliberately in no role default: this is a distribution chore the user drives from Settings or the `gezel app` CLI, not something a gezel reaches for mid-conversation. Install it on a gezel whose actual job is publishing app bundles.',
    tools: ['export_ai_app', 'import_ai_app'],
  },
  {
    id: 'audio',
    name: 'Audio',
    description:
      'Speech-to-text (`transcribe_audio`) and text-to-speech (`synthesize_speech`). Heavy — only useful for gezels that do voice work.',
    tools: ['transcribe_audio', 'synthesize_speech'],
  },
  {
    id: 'code-execution',
    name: 'Code Execution',
    description:
      'Run Node scripts, npm install, run package scripts, invoke npx. Sandboxed to the project workspace. Where the security settings let gezels run commands as you (Unrestricted), also run shell commands (`run_command`, with `read_command_output` and `stop_command` for those left running).',
    tools: [
      'run_command',
      'read_command_output',
      'stop_command',
      'run_nodejs_script',
      'derive_file',
      'npm_install',
      'run_npx',
      'run_installed_script',
      'run_package_script',
      'list_packages',
      'list_package_scripts',
      'list_scripts',
      'get_script_run',
    ],
  },
  {
    id: 'browser-automation',
    name: 'Browser Automation',
    description:
      'Drive a headless Chromium via Playwright scripts. Heavy — only useful for gezels that genuinely need browser work.',
    tools: ['run_playwright_script'],
  },
  {
    id: 'git',
    name: 'Git & GitHub',
    description:
      'Run read-only git commands inside the project workspace, inspect GitHub pull requests, post review comments, open PRs, and check workflow status for linked project repositories.',
    tools: [
      'run_git',
      'github_pr_list',
      'github_pr_view',
      'github_pr_files',
      'github_pr_file',
      'github_pr_diff',
      'github_pr_comments',
      'github_pr_comment',
      'github_pr_create',
      'github_workflow_runs',
      'github_check_status',
    ],
  },
  {
    id: 'web',
    name: 'Web Access',
    description:
      'Search the web (when a keyed backend like Brave is configured) or Wikipedia, fetch URL contents, and find interactive elements on a browser-controlled page (after a Playwright navigate / click / type). `web_search` only registers when a real keyed backend is configured; `wikipedia_search` / `wikipedia_read` only register for non-cloud models (cloud models already have Wikipedia in training). Wikipedia search results arrive with article lead text already included, so reading a result does not need a follow-up fetch.',
    tools: [
      'web_search',
      'wikipedia_search',
      'wikimedia_image_search',
      'wikipedia_read',
      'fetch_url',
      'browser_find_page_element',
    ],
  },
  {
    id: 'images',
    name: 'Image Tools',
    description:
      'Render charts/diagrams, read and describe existing images, and generate new images via the configured image model.',
    tools: [
      'render_image',
      'read_image_as_base64',
      'generate_image',
      'describe_image',
      'read_image_metadata',
    ],
  },
  {
    id: 'videos',
    name: 'Video Tools',
    description: 'Generate short video clips via the configured local video model (LTX / WAN).',
    tools: ['generate_video'],
  },
  {
    id: 'history',
    name: 'Audit & History',
    description:
      'Search the install-wide audit log of who did what and when, plus past chat transcripts.',
    tools: ['search_history', 'search_sessions'],
  },
  {
    id: 'handboek',
    name: 'Help',
    description:
      "Consult gezel's built-in documentation for meta questions about gezel itself — roles, craftbooks, projects, memory, models, setup. In every role's kit so a gezel answers 'how does gezel work?' from the real docs instead of guessing.",
    tools: ['how_do_i'],
  },
  {
    id: 'advisers',
    name: 'Advisers',
    description:
      'Ask an existing gezel or a specialist for advice to bring back into the conversation.',
    tools: ['list_gezels', 'ask_gezel', 'ask_specialist'],
  },
  {
    id: 'interaction',
    name: 'User Interaction',
    description:
      'Pose a structured question mid-turn — to the user (`ask_user_question`), to a specific gezel (`ask_gezel`), or to a role-shaped specialist (`ask_specialist`) — instead of guessing.',
    tools: ['ask_user_question', 'ask_gezel', 'ask_specialist'],
  },
  {
    id: 'role-delegation',
    name: 'Role Delegation (downward)',
    description:
      'Hand work to a teammate by ROLE instead of by name: `delegate_<role>` (async hand-off) and `consult_<role>` (sync question) for each doer role — developer, designer, reviewer, planner, researcher, builder, writer, image-generator. The target lives in the tool identity (no free-text `gezel`/`role` argument), which small/medium local models route far more reliably. Each resolves to the project gezel of that role, creating one on demand. Orchestrator (Meester/crew lead) surface; gated by the `tools.gezels-as-roles` behavior.',
    tools: [
      'delegate_developer',
      'consult_developer',
      'delegate_designer',
      'consult_designer',
      'delegate_reviewer',
      'consult_reviewer',
      'delegate_planner',
      'consult_planner',
      'delegate_researcher',
      'consult_researcher',
      'delegate_builder',
      'consult_builder',
      'delegate_writer',
      'consult_writer',
      'delegate_image_generator',
      'consult_image_generator',
    ],
  },
  {
    id: 'role-delegation-escalation',
    name: 'Role Delegation (escalation)',
    description:
      'Reach a coordination role by ROLE: `delegate_voorman` / `consult_voorman` (the crew lead) and `delegate_meester` / `consult_meester`. The escalation counterpart to `role-delegation` — lets a specialist hand work or questions UP to their crew lead or the Meester. Gated by the `tools.gezels-as-roles` behavior.',
    tools: ['delegate_voorman', 'consult_voorman', 'delegate_meester', 'consult_meester'],
  },
];

/** Built-in tool name → the group that carries it. */
export const BUILTIN_TOOL_TO_GROUP = new Map<string, BuiltinToolsetGroup>(
  // A tool in two groups (`read_image_as_base64`) belongs to the first.
  [...BUILTIN_TOOLSETS]
    .reverse()
    .flatMap((g) => g.tools.map((toolName) => [toolName, g] as const)),
);

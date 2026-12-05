---
id: connected-apps
title: "Integrations: let other tools use Gezel"
order: 9
summary: Editors and other programs can talk to Gezel through standard AI endpoints — with your approval, on your terms.
---

# Integrations

Gezel isn't only a place you visit — it can also serve your models and crew to *other* programs on your computer. A code editor, a writing tool, or a browser extension that knows how to talk to an AI service can talk to gezel instead, and get your local models with all of gezel's know-how applied.

Everything described here lives in **Settings → Integrations**.

## How an app connects

Apps speak to gezel using the same "OpenAI-style" language most AI tools already know. Two things make it work:

1. **An address.** The address panel in **Settings → Integrations** shows where gezel is listening on your machine. On most personal installs that is `https://127.0.0.1:6228/v1`; when the Gezel machine service is installed, the app API moves to a per-launch port (shown in the panel) because the machine service holds 6228. For apps that need an address that never changes, turn on **Ollama emulation** — it always answers at `http://127.0.0.1:11434`, over plain HTTP and without a key, so any program on this computer can use your models while it is on. From a terminal, `gezel integrations address` prints every address and `gezel integrations ollama on` turns the emulation on.
2. **Permission.** The first time an app asks for access, gezel shows you an approval request — who is asking, and for what. Nothing gets through until you approve, and you can revoke any app later from the same panel. Gezel's own add-ins for Word, Excel, PowerPoint, LibreOffice, and VS Code are the exception: they can prove they run as you on this computer, so they connect without asking. Revoking one of them only resets it; to disconnect it for good, remove the add-in.

## Gezel's tools in other AI apps

The rest of this page is about other apps using your crew and models. This part is the reverse: AI apps that already have their own model — **Claude Code**, **Claude Desktop**, **Codex**, **Cursor** and **VS Code** — can use what Gezel knows and does:

- **Search** the folder they are working in (its files, and the text inside its Word, PDF, PowerPoint and Excel files), your shared document library, your saved memories, and the knowledge catalogs you installed.
- **Read** Word, PDF, PowerPoint and Excel files as text.
- **Describe** an image on this computer, or read the text in it.
- **Make an image** with the image engine you chose in Gezel.
- **Make a Word, PowerPoint, PDF or Excel file** from what the app writes, with the same document maker Gezel uses. Gezel keeps the file in the project's artifacts, and the app copies it into your folder.
- **Remember** a decision or a preference, so Gezel and every other app see it later.
- **Check the issues** Gezel's night shift found: say which are real, and fix them if you ask.

Set an app up on its own tab: **Gezel's tools in Claude Code**, and so on. Gezel adds a server called `gezel` to that app's own settings and changes nothing else there. Claude Code and Codex are set up through their own commands; when Gezel cannot find the command, the tab shows the line to run yourself. If you use the Gezel extension for VS Code, it adds the tools to each workspace on its own.

**Getting the app to use it.** An app with Gezel's tools still reaches for its own search first. Once it's set up, its tab shows one line to add near the top of the instructions file in a folder you work in: *CLAUDE.md* for Claude Code, *AGENTS.md* for Codex, Cursor and VS Code. Put it near the top: at the end of a long file, apps overlook it. With that line, the apps usually reach for Gezel's search first. How much it helps depends on the model. In our tests, Claude Code on Sonnet 5 answered questions about the code about a quarter faster, and up to twice as fast on large, little-documented codebases. Newer models that already find their way quickly (Sonnet 5.5, Opus 5.5, and Codex) were no faster. Gezel shows the line for you to copy; it never changes your files.

**Which folder.** An app works with the Gezel project for the folder it was started in. A folder Gezel does not know yet becomes a read-only project the first time the app uses Gezel's tools there, so Gezel can index it; Gezel never writes into it. If you would rather not, choose **Only folders already in Gezel**: in other folders the app still reaches your library, memories and knowledge. Claude Desktop has no folder, so you pick its project on its tab.

**What they may do.** On the Overview tab, under **Gezel's tools in other apps**:

- **Let other apps use Gezel's tools** turns all of it off or on.
- **Memory**: *Off*, *Read*, or *Save to the project*. A saved memory goes to the project the app is working in, labeled with the app's name, and everyone working in that project sees it. Apps never save to your own "About you" memories.
- **Images**: *Off*, *On this computer* (the default), or *Any image engine*. With *Any image engine* an app can use a cloud engine you set up, which may charge for each image without asking you first. Images are saved in Gezel; the app copies one into its folder when it needs it there.
- **Issues**: *Off*, *List them*, or *List and judge them* (the default). See below.

**Checking the night shift's issues.** Overnight, a small model on this computer reads your code and flags things that look wrong. Many of them aren't, and a stronger model like the one in Claude Code is good at telling which. Once Claude Code is set up, run `/mcp__gezel__triage_issues` in a folder Gezel knows (add a number for how many), or `/mcp__gezel__fix_issues` to have it fix the real ones too; in VS Code it's `/mcp.gezel.triage_issues`. The app reads the code at each issue and tells Gezel what it found: fixed, real, not a bug, true but not worth fixing, and so on. Each issue then shows the answer and which app gave it, and you can reopen any of them. Gezel also learns from the answers: a lead judged not a bug stops coming back the next night in different words. For an app without Gezel's tools, open **Reports → Issues for review**, copy or save the list, let the app fill in the answer under each issue, and use **Import answers**.

The same section lists the apps using Gezel's tools right now and the folder each is working in. **Stop for this folder** stops that app there until you turn it back on. Under the strictest security level, Super Lockdown, no app can use Gezel's tools: Gezel cannot see whether an outside app's model runs on this computer.

The tools work only while Gezel is running. From a terminal, `gezel mcp status`, `gezel mcp install <app>` and `gezel mcp remove <app>` do the same as these tabs.

## Codex and other agent harnesses

The authenticated address also serves the OpenAI **Responses API** at `/v1/responses`. That lets a harness such as Codex keep ownership of its coding tools, sandbox, approvals, and conversation loop while a model installed in gezel supplies the inference. VS Code, OpenCode, and [pi](https://pi.dev) connect the same way through the chat endpoint — see [VS Code](#vs-code), [OpenCode](#opencode), and [pi](#pi) below. Word, Excel, PowerPoint, and LibreOffice connect differently: they open real conversations in a project rather than borrowing a model — see [Word, Excel, and PowerPoint](#word-excel-and-powerpoint) and [LibreOffice](#libreoffice).

For Codex, use **Gezel's models in Codex** on the Codex tab. Gezel creates an isolated `gezel-local` Codex profile, a model catalog, and a dedicated revocable credential. It does not edit Codex's main configuration, authentication, conversations, sandbox rules, or approval settings. Start Codex with the command shown on the card (`codex --profile gezel-local`).

If the card says **Needs attention**, the `gezel-local` profile on disk was hand-edited or was written by a different Gezel installation, so gezel will not touch it. **Repair Codex setup** writes a fresh profile pointed at this copy of gezel and keeps the old file beside it as `gezel-local.config.toml.backup`. The one conflict repair cannot resolve is another connected app holding the Codex credential identity — revoke that app first.

Keep Gezel running while Codex uses the local model. If you want the model bridge available without keeping the desktop window open, turn on Gezel's daemon autostart setting.

The managed profile talks to a narrow, authenticated loopback bridge. Operationally it provides the stable address that an Ollama-style integration needs, but it keeps bearer authentication: only the Responses and model-discovery routes are present, and the credential grants no access to Gezel projects, files, terminals, or settings. The token is read by Codex through a command-backed provider credential rather than copied into a project or shell profile. Revoking the Codex entry under Integrations immediately stops it from using the bridge.

One-click setup is available only when the desktop and the Gezel service are on the same computer. In remote-service mode the card stays read-only, because writing a profile on the service host would not configure Codex on the computer in front of you.

Codex custom providers use `wire_api = "responses"`. The managed profile also sets the top-level `web_search = "disabled"`: Codex otherwise advertises a provider-hosted search tool that a local inference server cannot truthfully execute. Do not combine the Gezel profile with Codex's `--search` flag, which explicitly turns that hosted tool back on. Ordinary Codex tools such as shell commands, patching, and helper-agent namespaces remain available because Codex executes those itself.

The setup card puts eligible crew members first. Choosing one gives Codex that crew member's character (`about.md`), effective local model, and tuning while Codex keeps its own tools, sandbox, approvals, and conversation loop. The profile stores their stable id, so renaming them does not break the connection. Raw installed models remain available in a separate fallback group for users who want inference without a persona.

The crew member you choose on the card is the profile's *default*, not its only option: gezel writes a model catalog listing every eligible crew member and local model, so Codex's own model picker shows the whole crew and you can switch between them inside a Codex session.

A crew member appears here only when their effective local model is installed and can participate in Codex's caller-executed tool loop. The facade does not attach Gezel chat sessions, memories, project context, or MCP tools, and it does not silently route unknown aliases through the fallback crew member. It also refuses `codex-cli:` / `anthropic-cli:` targets because those are full nested agent harnesses rather than inference providers. Gezel's search, memories, Office reading and images come to Codex the other way, through **Gezel's tools in Codex** on the same tab; see [Gezel's tools in other AI apps](#gezels-tools-in-other-ai-apps).

## VS Code

**Gezel's models in VS Code** uses VS Code's built-in custom-endpoint support, so it does not install or require the Gezel VSIX. Gezel adds one provider named `Gezel` to the selected VS Code profile's `chatLanguageModels.json`. Every eligible crew member and raw local model then appears in VS Code's native model picker while VS Code keeps control of its agent tools, permissions, and conversations.

This is a shared profile file, so setup uses a narrow merge: entries belonging to other providers are preserved, and **Remove setup** removes only Gezel's entry. Named VS Code profiles have separate files; choose the profile you want before setup. To move the integration later, clear it and set up the other profile.

There is one important tradeoff. Without an extension, VS Code cannot give Gezel access to its encrypted extension secret store. The dedicated VS Code credential is therefore written as plain text in `chatLanguageModels.json`. Gezel limits the effect of that exposure: the credential has inference-only scope, talks to a VS Code-only listener on `127.0.0.1`, reaches only chat completions and model discovery, and is individually revocable. It cannot read Gezel projects, files, terminals, chats, or settings. The profile file is written with private file permissions where the operating system supports them.

The listener's port stays stable even though the ordinary Gezel daemon port can rotate. Keep Gezel running while VS Code uses the models; daemon autostart makes that available without keeping the desktop window open. Gezel periodically reconciles the provider entry, so installing or removing a model, changing a crew member, or changing an effective context limit updates VS Code's model picker automatically.

If the card says **Needs attention**, Gezel could not prove it owns the existing provider entry or could not safely parse the shared file. **Repair VS Code setup** first saves the complete existing file beside it as `chatLanguageModels.json.backup`, then replaces the conflicting Gezel entry. Other parseable provider entries remain in place. If the entire file is damaged, the backup is the recoverable original and the repaired file contains only the working Gezel provider.

## OpenCode

[OpenCode](https://opencode.ai) connects the same way, through **Use Gezel in OpenCode** in this Settings screen. Gezel writes its own settings file, a model list covering your eligible crew, and a dedicated revocable credential. It never edits your own OpenCode configuration, sessions, or permissions — instead it hands you a command that points OpenCode at the Gezel-owned file for that run:

```
OPENCODE_CONFIG=<path shown on the card> opencode
```

On Windows the card shows the PowerShell form of the same command. OpenCode merges configuration files rather than replacing them, so your own settings still apply; Gezel only adds a provider named `gezel`.

The crew member you choose is the one OpenCode starts with. Every eligible crew member and local model is listed in the file, so OpenCode's own model picker shows the whole crew and you can switch inside a session. Gezel also pins OpenCode's *small* model — the one it uses for titles and summaries — to the same choice, so a machine set up for local inference never quietly reaches for a cloud provider you have not configured.

### Without the command

**Add to OpenCode** writes one further file — `gezel.js`, in OpenCode's own `plugins` folder — and from then on the `gezel` provider is in every OpenCode session on that computer, no command needed. This is the one file Gezel places outside its own home, so it is worth being precise about what it is: a file Gezel *adds and owns*, never an edit to a file of yours. It holds no password. It reads Gezel's settings and credential when OpenCode starts, and does nothing at all when Gezel is not running or not set up — an unrelated OpenCode session is never affected either way. `opencode --pure` starts without it, and without any other plugin.

It deliberately does not change which model OpenCode starts with: that stays your choice in OpenCode's own model picker, because this file loads in every project. To check it took effect, run `opencode models` — the crew appears under `gezel/`.

**Remove from OpenCode** deletes it, and removing the whole setup deletes it too. If a `gezel.js` written by a different Gezel installation — or edited by hand — is already there, Gezel says so and leaves it exactly as it is; **Replace OpenCode plugin** keeps the old one beside it as `gezel.js.backup`.

If the card says **Needs attention**, the managed file was hand-edited or was written by a different Gezel installation, so gezel will not touch it. **Repair OpenCode setup** writes a fresh file and keeps the old one beside it as `opencode.json.backup`. The one conflict repair cannot resolve is another connected app holding the OpenCode credential identity — revoke that app first.

Because the credential lives in its own file and the config references it by path, revoking the OpenCode entry under Integrations immediately stops it from using the bridge, and no secret is ever copied into a project or shell profile.

As with Codex, a crew member appears here only when their effective local model is installed and can take part in a caller-executed tool loop, one-click setup needs the desktop and the Gezel service on the same computer, and Gezel must stay running while OpenCode uses the model. The bridge carries only inference: the credential grants no access to Gezel projects, files, terminals, or settings.

## pi

[pi](https://pi.dev) is a coding agent that keeps its own tools, permissions, and conversation loop, and lets a provider supply the model. Gezel writes a small **extension** of its own — plus the model list that extension reads — and hands you a command that loads it for that run:

```
pi -e <path shown on the card>
```

Both files live in Gezel's own folder, so this mode writes nothing into pi at all. `pi` merges what an extension registers with your own configuration; Gezel only adds a provider named `gezel`, and never touches your `models.json`, settings, or sessions.

### Without the command

**Add to pi** copies that same extension into pi's own `extensions` folder, and from then on the `gezel` provider is in every pi session on that computer. It is a file Gezel *adds and owns*, never an edit to a file of yours. It holds no password: it reads Gezel's model list and credential when pi starts, and quietly does nothing when Gezel is not running. `pi -ne` starts without it, and without any other extension.

To check it took effect, run `pi --list-models` — the crew appears under `gezel/`. **Remove from pi** deletes it, and removing the whole setup deletes it too. If a `gezel.js` written by a different Gezel installation — or edited by hand — is already there, Gezel says so and leaves it alone; **Replace pi extension** keeps the old one beside it as `gezel.js.backup`.

Unlike the Codex profile, nothing here pins pi's own default model. The extension loads in every project, so which model pi starts with stays your choice in its model picker. If you point pi somewhere else with `PI_CODING_AGENT_DIR` in your shell, note that the gezel service cannot see a variable set only in your login shell — the card shows the folder it actually resolved.

As with the others, a crew member appears here only when their effective local model is installed and can take part in a caller-executed tool loop, one-click setup needs the desktop and the Gezel service on the same computer, and Gezel must stay running while pi uses the model.

## Word, Excel, and PowerPoint

**Use Gezel in Word, Excel, and PowerPoint** adds a **Gezel** button to the Home tab of the desktop Office apps on Windows and macOS. It opens a pane beside your document where you chat about it with someone from the project's crew. While the pane is open, they can read the document and, when you allow it, edit it: insert and replace text in Word, read and write cells in Excel, and add slides in PowerPoint.

No store is involved. Gezel serves the pane itself, from this computer, and registers it with each Office app for your account only.

Office only opens add-ins over a secure connection that your computer trusts. So during setup Gezel creates its own security certificate for this computer and asks your system to trust it. That certificate:

- works only for this computer's own address (`localhost`), so it cannot vouch for any website;
- is trusted for your account only, not every account on the machine;
- is removed when you remove the setup.

Your system asks you to confirm once. On a Mac that means your password, and macOS may also ask whether Gezel may access data from other apps; allow it so Gezel can add itself to Office.

After setup, restart any Office app that was open. The first time, choose **Add-ins** on the Home tab and then **Gezel** (on Windows it is listed under **Developer Add-ins**): Office shows Gezel's button on the Home tab only after the add-in has been opened once from that menu. From then on, choose **Gezel** on the Home tab. The pane connects to Gezel on its own, with no connection code to type, because Gezel set it up for your account.

The pane works in the project that owns the document's folder. If there isn't one yet, Gezel creates one for that folder. It picks the folder sensibly: your Documents folder for a loose document there, a folder like `engineeringdocs` when the document sits in one of several work folders inside it, or the Default project for a document saved directly in your home folder. Projects created this way are **read-only**: Gezel cannot change files in the folder, only the document you have open, through the pane. You can allow file changes later in the project's settings.

The **Allow edits** switch in the pane controls whether Gezel may change the open document at all. Turn it off and it can still read the document.

Only the crew member you pick in the pane can use the document, and only while the pane is open; the rest of the project's crew never sees it. Someone who runs on GitHub Copilot, Claude CLI, or Codex CLI can chat with you but cannot read or change the document, and the pane says so when you pick them.

If the Gezel button does not appear, check that **optional connected experiences** are turned on in Office's privacy settings, then use **Clear Office cache** on the card with Office closed. Office on the web and Outlook are not supported.

## LibreOffice

**Use Gezel in LibreOffice** installs Gezel's extension into LibreOffice Writer, Calc, and Impress for your account, using LibreOffice's own installer. Close LibreOffice before installing. Afterwards choose **Tools > Gezel**, or open the Gezel panel in the sidebar.

The panel connects to Gezel on its own, with no connection code to type. It then works like the Office pane: it finds the project for the document's folder, lets you pick who to talk to, and offers the same document tools, with an **Allow edits** switch. The conversation is about the open document, so when you ask for something to be written, such as a paragraph, an essay or a list, it goes into the document at the cursor.

Choose a different project from the **Project** list at the top of the panel. While someone is working, the line above the message box says what they are doing, and **Send** becomes **Stop**. When you reopen a document, its last conversation is still there; **New chat** starts another.

LibreOffice needs no certificate setup, because the extension runs inside LibreOffice and connects to Gezel directly. On Linux, some distributions ship LibreOffice's Python support separately; install it if the panel does not appear.

## Who answers: crew choices and the fallback

Gezel presents your crew to connected apps as model choices, including each one's name and role. When an app chooses one, that crew member answers with their character, model, and settings.

Some apps cannot choose from that list and ask for a hardcoded model such as `gpt-4o`. The **fallback crew member** answers those requests. It defaults to your Meester, so there is always a useful front door; you can choose someone else from **Settings → Integrations**.

## Supporting behaviors

Gezel knows how to get the best out of each model — catching runaway rambling, tidying leaked reasoning, applying model-specific fixes. The **Supporting behaviors** switch controls whether connected apps get that help too. On (the default) is recommended; off gives plain serving with just the model's tuned settings.

## Emulating Ollama

Some tools don't ask where your AI lives — they simply look for [Ollama](https://ollama.com) on its standard port. The **Emulate Ollama** switch makes gezel answer there, so those tools discover your crew with zero setup.

One honest caveat, spelled out next to the switch: Ollama's convention is no password. While emulation is on, any program on this computer can use your models without asking first. Gezel keeps this off unless you turn it on, only ever answers your own machine, and refuses to take the port if the real Ollama is already running.

## Keeping an eye on things

Every chat an app completes through these endpoints is recorded in the **History** tab (look for "App chat" entries), and the tokens they consume count in the **Usage** view — so you can always see who has been using your models, and how much.

If you are developing one of these applications, continue with the technical guide [Building connected apps with gezel-app-sdk](../technical/building-connected-apps-with-gezel-app-sdk.md). It opens with a [quick start](../technical/building-connected-apps-with-gezel-app-sdk.md#quick-start-with-curl): three commands, ending in one `curl` call that gets a reply from a local model.

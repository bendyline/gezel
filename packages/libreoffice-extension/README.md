# Gezel for LibreOffice

A LibreOffice extension (`gezel.oxt`) that adds a **Gezel** panel to Writer,
Calc, and Impress. The panel connects to the Gezel app on the same computer,
chats with the project's gezels about the open document, and offers them
document tools so they can read it and make the edits the user asks for.

It ships inside the Gezel service bundle (`dist/libreoffice/gezel.oxt`) and is
installed for the current user by the desktop app: Settings, Integrations,
**Use Gezel in LibreOffice**. That runs LibreOffice's own installer,
`unopkg add -f -s gezel.oxt` (per user; never `--shared`).

## Layout

| Path | What |
|---|---|
| `src/description.xml`, `src/META-INF/manifest.xml` | Extension identity (`com.bendyline.gezel`) and contents |
| `src/Addons.xcu` | **Tools > Gezel**, which opens the sidebar deck |
| `src/Sidebar.xcu`, `src/Factory.xcu` | The Gezel deck and panel, and the panel factory |
| `src/ProtocolHandler.xcu` | The `com.bendyline.gezel:` command protocol |
| `src/python/gezel_ext.py` | UNO component entry: protocol handler and panel factory |
| `src/python/pythonpath/gezel/` | The package; LibreOffice puts `pythonpath/` on `sys.path` |
| `scripts/build-oxt.mjs` | Deterministic `.oxt` build (the daemon detects updates by hash) |

Pure modules (`discovery`, `client`, `consent`, `relay`, `chat`, `project`,
`toolspec`, `activity`) have stdlib-only unit tests. UNO modules (`dispatch`,
`uno_docs`, `panel`) need LibreOffice; `tests/uno/panel_smoke.py` drives them
in a headless one (see below).

## How it connects

1. Reads `runtime/port` and `runtime/cert.pem` from the Gezel home and
   verifies TLS against that per-launch certificate. The home is
   `GEZEL_HOME` when set; otherwise whichever of `~/.gezel` and
   `~/.gezel-dev` (a development build of the desktop app) has a daemon
   answering on its published port, preferring the one whose
   `integrations/libreoffice/setup.json` says it installed this extension.
   The panel resolves it again on every connect.
2. Holds a `product` grant as app `libreoffice`, kept at
   `~/.gezel/integrations/libreoffice/token` (0600). Setting LibreOffice up
   in Gezel writes that file; failing that, the extension trades the owner
   credential in `runtime/auth-token` for the grant
   (`POST /v1/apps/local-connect`). Neither shows a code (ADR 0018). Only when
   both fail does the panel show a connection code for the user to approve
   in Gezel.
3. Maps the document to a project through the daemon's folder inference
   (`POST /api/projects/infer-for-path`), chats through `/api/sessions`, and
   registers its document tools through the app-tool relay while the panel is
   open. Tool names match the Office pane: `doc_*` (Writer), `sheet_*` (Calc),
   `slide_*` (Impress), and `office_*` for all three.
4. Registers the document as the chat's **subject**, as the Office pane does.
   That is what makes the panel's threads conversations about this document:
   the daemon names it in the prompt, narrows the tools to the document's plus
   a small core, and opens each message with the current selection. A request
   to write something goes into the document, not into a file.

## What the panel shows

One title bar (the sidebar deck's), then **Project** and **Talk to** dropdowns
with **Allow edits** beside them, the conversation, a status line, the input,
and **New chat** / **Send**. Reopening a saved document continues its latest
thread with the gezel used last. While a turn runs, the status line says what
the gezel is doing ("Ida is reading your message…", with the elapsed time once
it passes ten seconds), the reply line shows "…", and Send becomes **Stop**.
Tool calls appear as plain lines ("· Added text to the document"). Background
gezels (the Librarian, the Scribe, the Inspector) are not offered or chosen by
default, and a gezel on Copilot or a CLI provider gets a notice that it cannot
reach the document. Details: [docs/office-integrations.md](../../docs/office-integrations.md#document-focus).

## Build and test

```sh
pnpm --filter @bendyline/gezel-libreoffice-extension build     # dist/gezel.oxt
pnpm --filter @bendyline/gezel-libreoffice-extension test       # builder tests
pnpm --filter @bendyline/gezel-libreoffice-extension test:py    # Python unit tests
```

## Manual smoke test

The UNO layer can only be exercised inside LibreOffice. With Gezel running:

1. Close LibreOffice, then install the build:
   ```sh
   # macOS
   /Applications/LibreOffice.app/Contents/MacOS/unopkg add -f -s dist/gezel.oxt
   # Windows
   "C:\Program Files\LibreOffice\program\unopkg.exe" add -f -s dist\gezel.oxt
   # Linux
   unopkg add -f -s dist/gezel.oxt
   ```
2. Open a Writer document saved in a folder, then **Tools > Gezel**. The
   sidebar opens on the Gezel deck.
3. The panel connects on its own when Gezel is running (click **Connect to
   Gezel** otherwise); no connection code appears. The sidebar shows one
   "Gezel" title, the **Project** and **Talk to** dropdowns, and a status line
   such as "Ida can read and edit this document." In Default the gezel is
   not the Librarian. To see the fallback, run with a `GEZEL_HOME` whose
   `runtime/auth-token` is unreadable: a code appears, to approve in Gezel
   under Integrations.
4. Select a paragraph and send "Summarize my selection". The status line
   moves while the gezel works, and the reply needs no tool call: the
   selection opens the message.
5. Ask for an essay ("Add a short essay about the state of AI"). It appears
   in the document at the cursor, with a "· Added text to the document" line
   in the transcript, and no question about where it should go.
6. Press **Stop** during a long reply: the transcript ends with "(Stopped.)".
7. Clear **Allow edits** and ask again; the gezel puts the text in its reply.
8. Close and reopen the panel: the conversation is still there. **New chat**
   starts another.
9. Repeat a read in Calc (`sheet_read_range`) and a slide insert in Impress
   (`slide_insert`).
10. Remove: `unopkg remove com.bendyline.gezel` (LibreOffice closed).

Logs: `~/.gezel/logs/libreoffice-extension.log`.

## Headless smoke run

`tests/uno/panel_smoke.py` runs the real panel inside a headless LibreOffice
against the stub daemon, in a scratch profile and a scratch `GEZEL_HOME`, so
it never touches your LibreOffice settings or a running Gezel. It installs
nothing for you: install the build into the scratch profile, start LibreOffice
listening on a socket, then run the script with LibreOffice's own Python.

```powershell
# Windows (PowerShell); $work is any empty folder
$prog = "C:\Program Files\LibreOffice\program"
$profileUrl = "file:///" + ($work -replace '\\','/') + "/profile"
& "$prog\unopkg.com" add -s dist\gezel.oxt "-env:UserInstallation=$profileUrl"
$lo = Start-Process "$prog\soffice.exe" -PassThru -ArgumentList @(
  "--headless","--norestore","--nodefault","-env:UserInstallation=$profileUrl",
  "--accept=socket,host=127.0.0.1,port=2083;urp;")
& "$prog\python.exe" tests\uno\panel_smoke.py $work
Stop-Process -Id $lo.Id
```

On macOS LibreOffice's Python is
`/Applications/LibreOffice.app/Contents/Resources/python`; on Linux, the
system `python3` with the `uno` module. Every check prints `ok` or `FAIL`, and
the script exits non-zero on a failure.

On Linux distributions that split Python scripting out of LibreOffice, install
the Python script provider (for example `libreoffice-script-provider-python`)
first.

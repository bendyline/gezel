"""Drive the real Gezel panel inside a headless LibreOffice, against the stub
daemon from tests/python: connect, resume the document's thread, register the
document as the chat's subject, answer relay tool calls against a real Writer
document, run a streamed turn, switch edits off, start a new chat.

It never talks to a running Gezel: GEZEL_HOME points at a scratch folder.
See README.md, "Headless smoke run", for how to start LibreOffice for it.

    <LibreOffice python> tests/uno/panel_smoke.py <work-dir> [port]
"""

import json
import os
import sys
import time

EXT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
WORK = sys.argv[1]
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 2083
sys.path.insert(0, os.path.join(EXT, "src", "python", "pythonpath"))
sys.path.insert(0, os.path.join(EXT, "tests", "python"))

import uno  # noqa: E402
from com.sun.star.awt import Rectangle, WindowDescriptor  # noqa: E402
from com.sun.star.awt.WindowClass import TOP  # noqa: E402
from com.sun.star.beans import PropertyValue  # noqa: E402
from stub_server import StubDaemon  # noqa: E402

failures = []


def check(cond, label):
    print(("ok   " if cond else "FAIL ") + label)
    if not cond:
        failures.append(label)


def wait_for(fn, seconds=15):
    end = time.time() + seconds
    while time.time() < end:
        try:
            if fn():
                return True
        except Exception:
            pass
        time.sleep(0.1)
    return False


# ── stub daemon ───────────────────────────────────────────────────────────
os.makedirs(WORK, exist_ok=True)
daemon = StubDaemon()
home = os.path.join(WORK, "home")
os.makedirs(os.path.join(home, "runtime"), exist_ok=True)
os.makedirs(os.path.join(home, "integrations", "libreoffice"), exist_ok=True)
with open(os.path.join(home, "runtime", "port"), "w") as f:
    f.write(str(daemon.port))
with open(os.path.join(home, "integrations", "libreoffice", "token"), "w") as f:
    f.write("tok")
os.environ["GEZEL_HOME"] = home

relay_puts, tool_results, sends, relay_event_calls = [], [], [], [0]
R = daemon.routes
R[("GET", "/api/config")] = lambda *_: (200, {"meesterGezelId": "mira", "provider": "llama-cpp"})
R[("POST", "/api/projects/infer-for-path")] = lambda *_: (
    200,
    {"project": {"id": "default", "name": "Default"}, "readOnly": False},
)
R[("GET", "/api/projects")] = lambda *_: (
    200,
    {
        "projects": [
            {"id": "default", "name": "Default"},
            {"id": "novel", "name": "Novel"},
            {"id": "old", "name": "Old", "archived": True},
            {"id": "shared", "name": "Documents", "properties": {"gezel.sharedLibrary": "1"}},
        ]
    },
)
R[("GET", "/api/gezels")] = lambda *_: (
    200,
    {
        "gezels": [
            {"id": "andres", "name": "Andres", "role": "Librarian", "writesFactually": True},
            {"id": "mira", "name": "Mira", "role": "Meester"},
            {"id": "ida", "name": "Ida", "role": "Writer", "writesFactually": True},
        ]
    },
)
# An earlier visit's thread about this document, with Ida.
R[("GET", "/api/sessions")] = lambda _b, path, _h: (
    200,
    {"sessions": [{"id": "s0", "gezelId": "ida", "projectId": "default"}] if "subject=file" in path else []},
)
R[("GET", "/api/sessions/s0")] = lambda *_: (
    200,
    {"messages": [{"role": "user", "content": "Hi"}, {"role": "assistant", "content": "Hello again."}]},
)
R[("POST", "/api/sessions")] = lambda *_: (201, {"id": "s1"})


def send(body, path, headers):
    sends.append((path, body, headers.get("x-gezel-app-surface")))
    return 202, {"ok": True}


R[("POST", "/api/sessions/s0/send")] = send


def frame(event):
    return "data: " + json.dumps(event) + "\n\n"


def chat_events(_b, _p, _h):
    time.sleep(0.5)  # let the send land first, as a real turn would
    return 200, [
        frame({"type": "engine_phase", "provider": "llama-cpp", "phase": "prefill", "progress": 0.4}),
        frame({"type": "tool", "name": "office_read_selection", "durationMs": 5, "success": True}),
        frame({"type": "tool", "name": "doc_insert_text", "durationMs": 9, "success": True}),
        frame({"type": "delta", "content": "I added the essay "}),
        frame({"type": "delta", "content": "at the cursor."}),
        frame({"type": "complete", "message": {"role": "assistant", "content": "I added the essay at the cursor."}}),
        frame({"type": "done"}),
    ]


R[("GET", "/events/chat")] = chat_events
R[("POST", "/api/app-tools/relays")] = lambda *_: (200, {"relayId": "r1"})


def put_tools(body, _p, _h):
    relay_puts.append(body)
    return 200, {"ok": True, "toolsetId": "app-tools:libreoffice", "registered": []}


R[("PUT", "/api/app-tools/relays/r1/tools")] = put_tools


def relay_events(_b, _p, _h):
    relay_event_calls[0] += 1
    if relay_event_calls[0] == 1:
        return 200, [
            frame(
                {
                    "type": "tool_call",
                    "callId": "c1",
                    "tool": "doc_insert_text",
                    "arguments": {"text": "# The state of AI\n\nModels got smaller and better.", "where": "end", "format": "markdown"},
                    "sessionId": "s0",
                    "gezelId": "ida",
                    "projectId": "default",
                    "timeoutMs": 60000,
                    "at": "2026-12-04T00:00:00Z",
                }
            ),
            frame(
                {
                    "type": "tool_call",
                    "callId": "c2",
                    "tool": "office_read_selection",
                    "arguments": {},
                    "sessionId": "s0",
                    "gezelId": "ida",
                    "projectId": "default",
                    "timeoutMs": 3000,
                    "at": "2026-12-04T00:00:01Z",
                }
            ),
        ]
    time.sleep(2)
    return 200, []


R[("GET", "/api/app-tools/relays/r1/events")] = relay_events
for call in ("c1", "c2"):
    R[("POST", f"/api/app-tools/relays/r1/calls/{call}/result")] = (
        lambda c: (lambda body, _p, _h: (tool_results.append((c, body)) or (200, {}))))(call)
R[("DELETE", "/api/app-tools/relays/r1")] = lambda *_: (200, {})

# ── LibreOffice ───────────────────────────────────────────────────────────
local = uno.getComponentContext()
resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
ctx = None
for _ in range(60):
    try:
        ctx = resolver.resolve(f"uno:socket,host=127.0.0.1,port={PORT};urp;StarOffice.ComponentContext")
        break
    except Exception:
        time.sleep(0.5)
check(ctx is not None, "connected to headless LibreOffice")
smgr = ctx.ServiceManager


def prop(name, value):
    p = PropertyValue()
    p.Name, p.Value = name, value
    return p


# The installed extension's sidebar entry carries the optional title bar.
provider = smgr.createInstanceWithContext("com.sun.star.configuration.ConfigurationProvider", ctx)
try:
    node = provider.createInstanceWithArguments(
        "com.sun.star.configuration.ConfigurationAccess",
        (prop("nodepath", "/org.openoffice.Office.UI.Sidebar/Content/PanelList/GezelPanel"),),
    )
    check(node.getByName("TitleBarIsOptional") is True, "panel title bar is optional (one 'Gezel' header)")
except Exception as err:
    check(False, f"read sidebar config: {err}")

desktop = smgr.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
doc = desktop.loadComponentFromURL("private:factory/swriter", "_blank", 0, (prop("Hidden", False),))

from gezel.uno_docs import WriterDoc, document_path  # noqa: E402

writer = WriterDoc(doc)
check(writer.is_empty() is True, "a new Writer document is empty")
path = os.path.join(WORK, "smoke.odt")
doc.storeAsURL(uno.systemPathToFileUrl(path), ())
check(document_path(doc) == path, "saved document has a path")

toolkit = smgr.createInstanceWithContext("com.sun.star.awt.Toolkit", ctx)
desc = WindowDescriptor()
desc.Type = TOP
desc.WindowServiceName = "window"
desc.Bounds = Rectangle(0, 0, 360, 720)
desc.WindowAttributes = 0
parent = toolkit.createWindow(desc)
parent.setVisible(True)

from gezel import panel as panel_mod  # noqa: E402

frame_ = doc.getCurrentController().getFrame()
ui = panel_mod.GezelPanel(ctx, frame_, parent, "private:resource/toolpanel/GezelPanelFactory/GezelPanel")
session, view = ui.session, ui.view
check(session is not None, "panel session started")

check(wait_for(lambda: session.chat is not None and relay_puts), "connected, thread loaded, relay registered")
check(view.model("project").StringItemList == ("Default", "Novel"), f"projects offered: {view.model('project').StringItemList}")
check(view.model("gezel").StringItemList == ("Mira", "Ida"), f"Librarian hidden from picker: {view.model('gezel').StringItemList}")
check(session.gezel_id == "ida", f"resumed the document's thread with Ida (got {session.gezel_id})")
check(session.chat.session_id == "s0", "continues thread s0")
check("You: Hi" in view.model("transcript").Text and "Ida: Hello again." in view.model("transcript").Text,
      "earlier messages shown")
subject = relay_puts[0].get("subject") or {}
check(
    subject.get("kind") == "document" and subject.get("app") == "Writer" and subject.get("title") == "smoke.odt"
    and subject.get("path") == path and subject.get("focus") == "item" and subject.get("stateTool") == "office_read_selection",
    f"relay registered the document subject: {subject}",
)
check(relay_puts[0].get("surfaceId") == session.surface_id and relay_puts[0].get("gezelIds") == ["ida"],
      "tools scoped to this panel and Ida")
check(wait_for(lambda: "can read and edit this document" in view.model("activity").Label),
      f"idle line: {view.model('activity').Label!r}")

# The relay's queued tool calls ran against the real document.
check(wait_for(lambda: len(tool_results) >= 2), f"relay answered both calls: {tool_results}")
results = dict(tool_results)
check(results.get("c1", {}).get("ok") is True, f"doc_insert_text ok: {results.get('c1')}")
check("Models got smaller" in doc.getText().getString(), "essay text landed in the Writer document")
check(writer.is_empty() is False, "the document is no longer empty")
state = json.loads(results.get("c2", {}).get("content") or "{}")
check(state.get("isEmpty") is True and state.get("documentIsEmpty") is False,
      f"state tool: nothing selected, document not empty: {state}")

# Layout: every visible control sits inside the panel and below the previous one.
size = parent.getPosSize()
for name in ("project", "gezel", "edits", "transcript", "activity", "input", "send"):
    r = view.controls[name].getPosSize()
    check(r.X >= 0 and r.Y >= 0 and r.X + r.Width <= size.Width and r.Y + r.Height <= size.Height + 1,
          f"{name} inside the panel: {r.X},{r.Y} {r.Width}x{r.Height}")
order = [view.controls[n].getPosSize().Y for n in ("project", "gezel", "transcript", "activity", "input", "send")]
check(order == sorted(order), f"controls stack top to bottom: {order}")

# A turn: busy line while it runs, tool lines and the reply after.
labels = []
view.model("input").Text = "Add an essay about the state of AI"
session.send()
check(view.model("send").Label == "Stop", "Send becomes Stop while the turn runs")
wait_for(lambda: labels.append(view.model("activity").Label) or "Ida is" in labels[-1], 3)
check(any(label.startswith("Ida is ") for label in labels), f"busy line shown: {labels[-1:]}")
check(wait_for(lambda: not session.busy, 20), "turn ended")
text = view.model("transcript").Text
check("You: Add an essay about the state of AI" in text, "the message is in the transcript")
check("  · Read your selection" in text and "  · Added text to the document" in text, "tool lines in plain words")
check("I added the essay at the cursor." in text, "reply text")
check(view.model("send").Label == "Send", "Stop turns back into Send")
check(sends and sends[0][2] == session.surface_id, f"sent with the panel surface: {sends}")
check(sends and sends[0][1] == {"message": "Add an essay about the state of AI"}, "sent the person's words")

# Edits off withdraws the write tool and tells the daemon.
before = len(relay_puts)
view.model("edits").State = 0
session.on_edits_changed()
check(wait_for(lambda: len(relay_puts) > before), "edits switch re-published")
names = {t["name"] for t in relay_puts[-1]["tools"]}
check("doc_insert_text" not in names and relay_puts[-1]["subject"]["editable"] is False,
      "write tools withdrawn and subject not editable")
check("Allow edits to let them change it" in view.model("activity").Label, "idle line says edits are off")

# New chat starts fresh.
session.new_chat()
check(session.chat.session_id is None and "Ask Ida to read or change this document" in view.model("transcript").Text,
      "New chat starts a fresh thread")

ui.dispose()
time.sleep(0.5)
doc.close(True)
daemon.close()
print()
print("FAILED: " + ", ".join(failures) if failures else "ALL PASSED")
sys.exit(1 if failures else 0)

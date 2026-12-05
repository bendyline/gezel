"""The Gezel sidebar panel: a project and a gezel to talk to, "Allow edits",
the conversation about this document, a status line that shows the gezel
working, and an input. Everything network-bound runs on worker threads;
every UI change goes through dispatch.MainThread."""

from __future__ import annotations

import threading
import time
import uuid

import uno
import unohelper
from com.sun.star.awt import Selection, XActionListener, XItemListener, XWindowListener
from com.sun.star.awt.PosSize import POSSIZE
from com.sun.star.document import XDocumentEventListener
from com.sun.star.lang import XComponent
from com.sun.star.ui import LayoutSize, XSidebarPanel, XToolPanel, XUIElement
from com.sun.star.ui.UIElementType import TOOLPANEL

from .activity import Transcript, activity_for_event, answer_for_choice, busy_line, question_text, tool_done
from .chat import ChatThread
from .client import GezelHttp, HttpError
from .consent import ConsentError, TokenStore, ensure_token
from .discovery import DaemonNotRunning, gezel_home, read_owner_token
from .dispatch import MainThread
from .log import get_logger
from .project import (
    gezel_provider,
    infer_project,
    latest_document_thread,
    list_gezels,
    list_projects,
    offered_gezels,
    pick_default_gezel,
    provider_label,
    subject_key,
    thread_history,
    uses_managed_bridge,
)
from .relay import Relay
from .toolspec import KIND_LABELS, SUBJECT_KINDS, document_subject, document_title, tools_for
from .uno_docs import adapter_for, document_kind, document_path

PAD = 6
ROW = 26
TICK_SECONDS = 0.45
# How long a send waits for the document tools to be registered, so the
# first message of a fresh panel is not answered without the document.
RELAY_WAIT_SECONDS = 8


def _service(ctx, name):
    return ctx.ServiceManager.createInstanceWithContext(name, ctx)


class _Action(unohelper.Base, XActionListener):
    def __init__(self, fn):
        self._fn = fn

    def actionPerformed(self, _event):
        self._fn()

    def disposing(self, _event):
        pass


class _Item(unohelper.Base, XItemListener):
    def __init__(self, fn):
        self._fn = fn

    def itemStateChanged(self, _event):
        self._fn()

    def disposing(self, _event):
        pass


class _Resize(unohelper.Base, XWindowListener):
    def __init__(self, fn):
        self._fn = fn

    def windowResized(self, _event):
        self._fn()

    def windowMoved(self, _event):
        pass

    def windowShown(self, _event):
        self._fn()

    def windowHidden(self, _event):
        pass

    def disposing(self, _event):
        pass


class _DocumentEvents(unohelper.Base, XDocumentEventListener):
    def __init__(self, fn):
        self._fn = fn

    def documentEventOccured(self, event):
        self._fn(event.EventName)

    def disposing(self, _event):
        pass


class PanelView:
    """The controls, laid out top to bottom, resized with the sidebar. Only
    the controls shown take up room."""

    def __init__(self, ctx, parent_window):
        self.ctx = ctx
        self.parent = parent_window
        toolkit = _service(ctx, "com.sun.star.awt.Toolkit")
        self.container = _service(ctx, "com.sun.star.awt.UnoControlContainer")
        self.container.setModel(_service(ctx, "com.sun.star.awt.UnoControlContainerModel"))
        self.container.createPeer(toolkit, parent_window)
        self.controls = {}
        self.shown = {}
        self._add("message", "FixedText", Label="", MultiLine=True)
        self._add("code", "Edit", Text="", ReadOnly=True, Align=1)
        self._add("copy", "Button", Label="Copy code")
        self._add("connect", "Button", Label="Connect to Gezel")
        self._add("project_label", "FixedText", Label="Project")
        self._add("project", "ListBox", Dropdown=True, LineCount=12)
        self._add("gezel_label", "FixedText", Label="Talk to")
        self._add("gezel", "ListBox", Dropdown=True, LineCount=12)
        self._add("edits", "CheckBox", Label="Allow edits", State=1)
        self._add("transcript", "Edit", Text="", MultiLine=True, ReadOnly=True, VScroll=True, AutoVScroll=True)
        self._add("activity", "FixedText", Label="")
        self._add("input", "Edit", Text="", MultiLine=True, VScroll=True, AutoVScroll=True)
        self._add("new", "Button", Label="New chat")
        self._add("send", "Button", Label="Send", DefaultButton=True)
        for name in ("project_label", "gezel_label", "activity"):
            self._middle(name)
        self.parent.addWindowListener(_Resize(self.layout))
        self.layout()

    def _add(self, name, kind, **props):
        model = _service(self.ctx, f"com.sun.star.awt.UnoControl{kind}Model")
        for key, value in props.items():
            setattr(model, key, value)
        control = _service(self.ctx, f"com.sun.star.awt.UnoControl{kind}")
        control.setModel(model)
        self.container.addControl(name, control)
        self.controls[name] = control
        self.shown[name] = True

    def _middle(self, name):
        try:
            self.model(name).VerticalAlign = uno.Enum("com.sun.star.style.VerticalAlignment", "MIDDLE")
        except Exception:  # noqa: BLE001 - an older LibreOffice draws it top-aligned
            pass

    def model(self, name):
        return self.controls[name].getModel()

    def show(self, name, visible):
        self.shown[name] = visible
        self.controls[name].setVisible(visible)

    def show_only(self, names):
        for name in self.controls:
            self.show(name, name in names)
        self.layout()

    def _preferred(self, name, fallback_width, fallback_height=ROW):
        try:
            size = self.controls[name].getPreferredSize()
            return max(size.Width, 1), max(size.Height, 1)
        except Exception:  # noqa: BLE001
            return fallback_width, fallback_height

    def _text_height(self, name, width):
        text = self.model(name).Label or ""
        if not text:
            return 0
        line_width, line_height = self._preferred(name, len(text) * 7, 18)
        lines = max(1, -(-line_width // max(width, 1)))
        return min(max(lines * line_height + 4, ROW), 5 * ROW)

    def layout(self):
        size = self.parent.getPosSize()
        width = max(size.Width, 200)
        height = max(size.Height, 300)
        self.container.setPosSize(0, 0, width, height, POSSIZE)
        inner = width - 2 * PAD

        def place(name, x, y, w, h):
            self.controls[name].setPosSize(x, y, max(w, 1), max(h, 1), POSSIZE)

        y = PAD
        if self.shown["message"]:
            # An empty notice takes no room and must not sit over the pickers.
            h = self._text_height("message", inner)
            self.controls["message"].setVisible(h > 0)
            if h:
                place("message", PAD, y, inner, h)
                y += h + PAD
        if self.shown["code"]:
            place("code", PAD, y, inner - 90, ROW)
            place("copy", PAD + inner - 84, y, 84, ROW)
            y += ROW + PAD
        if self.shown["connect"]:
            place("connect", PAD, y, inner, ROW)
            y += ROW + PAD
        if self.shown["project"]:
            label_w = max(self._preferred("project_label", 48)[0], self._preferred("gezel_label", 48)[0]) + 4
            field_x = PAD + label_w + PAD
            field_w = inner - label_w - PAD
            place("project_label", PAD, y, label_w, ROW)
            place("project", field_x, y, field_w, ROW)
            y += ROW + PAD
            edits_w = self._preferred("edits", 96)[0] + 12
            place("gezel_label", PAD, y, label_w, ROW)
            if field_w - edits_w - PAD >= 120:
                place("gezel", field_x, y, field_w - edits_w - PAD, ROW)
                place("edits", PAD + inner - edits_w, y, edits_w, ROW)
                y += ROW + PAD
            else:
                place("gezel", field_x, y, field_w, ROW)
                y += ROW + PAD
                place("edits", field_x, y, field_w, ROW)
                y += ROW + PAD
        if self.shown["transcript"]:
            buttons_y = height - PAD - ROW
            input_h = 3 * ROW
            input_y = buttons_y - PAD - input_h
            activity_y = input_y - PAD - ROW
            transcript_h = max(activity_y - PAD - y, 3 * ROW)
            place("transcript", PAD, y, inner, transcript_h)
            place("activity", PAD, activity_y, inner, ROW)
            place("input", PAD, input_y, inner, input_h)
            place("new", PAD, buttons_y, 90, ROW)
            place("send", PAD + inner - 90, buttons_y, 90, ROW)

    def set_message(self, text):
        self.model("message").Label = text
        self.layout()

    def set_activity(self, text):
        self.model("activity").Label = text

    def set_transcript(self, text):
        model = self.model("transcript")
        if model.Text == text:
            return
        model.Text = text
        try:
            self.controls["transcript"].setSelection(Selection(len(text), len(text)))
        except Exception:  # noqa: BLE001
            pass

    def set_items(self, name, labels, selected_index):
        model = self.model(name)
        model.StringItemList = tuple(labels)
        if labels:
            index = selected_index if 0 <= selected_index < len(labels) else 0
            uno.invoke(model, "setPropertyValue", ("SelectedItems", uno.Any("[]short", (index,))))

    def selected_index(self, name):
        items = self.model(name).SelectedItems
        return items[0] if items else -1

    def enable(self, names, enabled):
        for name in names:
            self.model(name).Enabled = enabled

    def dispose(self):
        try:
            self.container.dispose()
        except Exception:  # noqa: BLE001
            pass


class PanelSession:
    """Connect, chat, and offer document tools for one document window."""

    def __init__(self, ctx, frame, view: PanelView):
        self.ctx = ctx
        self.frame = frame
        self.view = view
        self.main = MainThread(ctx)
        self.log = get_logger()
        self.model = frame.getController().getModel() if frame is not None else None
        self.kind = document_kind(self.model)
        self.path = document_path(self.model)
        self.home = gezel_home()
        self.http = GezelHttp(self.home)
        self.store = TokenStore.for_home(self.home)
        self.token = None
        self.project = None
        self.inferred = None
        self.projects = []
        self.roster = []
        self.offered = []
        self.gezel_id = None
        self.meester_id = None
        self.default_provider = None
        self.edits = True
        self.chat = None
        # One per panel: the daemon offers this panel's document tools only to
        # the thread its own chat writes to (see chat.SURFACE_HEADER).
        self.surface_id = uuid.uuid4().hex
        self.relay = None
        self.relay_status = "closed"
        self.connecting = False
        self.cancel = threading.Event()
        self.transcript = Transcript()
        self._render_pending = False
        self._updating = False
        self.busy = False
        # The chat whose turn made the panel busy. Reconnecting mid-turn
        # replaces `self.chat`, and that turn must still end the busy state.
        self.turn_chat = None
        self.activity = "thinking"
        self.started_at = 0.0
        self.tick = 0
        self.ticker_stop = None
        self.pending_question = None
        self.doc_events = None

        controls = view.controls
        controls["connect"].addActionListener(_Action(self.connect))
        controls["send"].addActionListener(_Action(self.send_or_stop))
        controls["new"].addActionListener(_Action(self.new_chat))
        controls["copy"].addActionListener(_Action(self.copy_code))
        controls["project"].addItemListener(_Item(self.on_project_changed))
        controls["gezel"].addItemListener(_Item(self.on_gezel_changed))
        controls["edits"].addItemListener(_Item(self.on_edits_changed))
        self._watch_document()
        self._show_connect()
        if self.kind is None:
            self._show_connect("Open Gezel from Writer, Calc, or Impress.", button=False)
        elif self.store.load() or read_owner_token(self.home):
            self.connect()

    # ── states ──────────────────────────────────────────────────────────
    def _show_connect(self, message="Connect this document to Gezel to work on it with your gezels.", button=True):
        self.view.model("message").Label = message
        self.view.show_only({"message", "connect"} if button else {"message"})

    def _show_code(self, code):
        self.view.model("message").Label = "In the Gezel app, approve LibreOffice and enter this code. You only do this once."
        self.view.model("code").Text = code
        self.view.show_only({"message", "code", "copy"})

    def _show_ready(self):
        self.view.show_only(
            {"message", "project_label", "project", "gezel_label", "gezel", "edits", "transcript", "activity", "input", "new", "send"}
        )
        self._fill_pickers()
        self._refresh_status()
        self._render()

    def _fill_pickers(self):
        self._updating = True
        try:
            index = next((i for i, p in enumerate(self.projects) if p["id"] == self.project["id"]), 0)
            self.view.set_items("project", [p["name"] for p in self.projects], index)
            self.offered = offered_gezels(self.roster, self.gezel_id)
            index = next((i for i, g in enumerate(self.offered) if g.get("id") == self.gezel_id), 0)
            self.view.set_items("gezel", [g.get("name") or g.get("id", "?") for g in self.offered], index)
        finally:
            self._updating = False

    def _gezel(self):
        return next((g for g in self.roster if g.get("id") == self.gezel_id), None)

    def _name(self):
        gezel = self._gezel()
        return (gezel or {}).get("name") or "Gezel"

    def _out_of_reach(self):
        """The chosen gezel runs on a provider that runs its own tool loop and
        never receives the document's tools."""
        provider = gezel_provider(self._gezel(), self.default_provider)
        return provider if provider and not uses_managed_bridge(provider) else None

    def _refresh_status(self):
        """The notice over the pickers and the line under the conversation,
        while no turn is running."""
        name = self._name()
        provider = self._out_of_reach()
        self.view.set_message(
            f"{name} runs on {provider_label(provider)}, which can't reach this document. "
            "Choose someone else to read or edit it."
            if provider
            else ""
        )
        if self.busy:
            return
        if provider:
            line = ""
        elif self.relay_status == "connected":
            line = (
                f"{name} can read and edit this document."
                if self.edits
                else f"{name} can read this document. Allow edits to let them change it."
            )
        elif self.relay_status == "reconnecting":
            line = "Reconnecting to Gezel…"
        elif self.relay_status == "closed" and self.relay is not None:
            line = "The document is not connected."
        else:
            line = "Connecting the document…"
        self.view.set_activity(line)

    def _follow_home(self):
        """Talk to whichever Gezel is running now: it may have started, or a
        development build taken over, since the panel opened."""
        home = gezel_home()
        if home != self.home:
            self.home = home
            self.http = GezelHttp(home)
            self.store = TokenStore.for_home(home)

    # ── the conversation on screen ──────────────────────────────────────
    def _render(self):
        self._render_pending = False
        self.view.set_transcript(self.transcript.render())

    def _schedule_render(self):
        if not self._render_pending:
            self._render_pending = True
            self.main.defer(self._render)

    def _intro(self):
        noun = SUBJECT_KINDS.get(self.kind, "document")
        self.transcript.note(f"Ask {self._name()} to read or change this {noun}. Select part of it first to point at it.")

    def _load_thread(self, thread):
        """Show a thread picked up from an earlier visit, or start fresh."""
        self.transcript.clear()
        if thread and thread.get("messages"):
            self.transcript.history(self._name(), thread["messages"], thread.get("earlier", False))
        else:
            self._intro()
        self.chat = ChatThread(
            self.http, self.token, self.project["id"], self.gezel_id, self.surface_id, (thread or {}).get("id")
        )
        self.pending_question = None

    def _find_thread(self, project_id, gezel_id=None):
        """Worker-side: the latest thread about this document, with its last messages."""
        key = subject_key(self.path, None)
        if not key:
            return None
        try:
            found = latest_document_thread(self.http, self.token, project_id, [key], gezel_id)
            if not found:
                return None
            messages, earlier = thread_history(self.http, self.token, found["id"])
            return {"id": found["id"], "gezelId": found.get("gezelId"), "messages": messages, "earlier": earlier}
        except Exception:  # noqa: BLE001 - a fresh thread is a fine answer
            self.log.exception("could not look up this document's last thread")
            return None

    # ── actions ─────────────────────────────────────────────────────────
    def connect(self):
        if self.connecting:
            return
        self.connecting = True
        self._show_connect("Connecting to Gezel…", button=False)

        def work():
            try:
                self._follow_home()
                token = ensure_token(
                    self.http,
                    self.store,
                    home=self.home,
                    on_code=lambda code: self.main.post(lambda: self._show_code(code)),
                    cancel=self.cancel,
                )
                self.token = token
                inferred = infer_project(self.http, token, self.path)
                try:
                    projects = list_projects(self.http, token, inferred)
                except Exception:  # noqa: BLE001 - the inferred project alone still works
                    self.log.exception("could not list projects")
                    projects = [inferred]
                roster = list_gezels(self.http, token)
                config = self.http.request_json("GET", "/api/config", token=token)
                ids = {g.get("id") for g in roster}
                thread = self._find_thread(inferred["id"])
                remembered = thread.get("gezelId") if thread and thread.get("gezelId") in ids else None
                gezel_id = pick_default_gezel(
                    inferred, roster, config.get("meesterGezelId"), remembered, config.get("provider")
                )
                if thread and thread.get("gezelId") != gezel_id:
                    thread = None

                def ready():
                    self.inferred, self.project, self.projects = inferred, inferred, projects
                    self.roster, self.gezel_id = roster, gezel_id
                    self.meester_id, self.default_provider = config.get("meesterGezelId"), config.get("provider")
                    self._load_thread(thread)
                    self._show_ready()
                    self._start_relay()

                self.main.post(ready)
            # Each message is built before it is posted: Python unbinds `err`
            # when its except block ends, before the main thread runs the
            # callback, and a callback that read it left the panel on
            # "Connecting to Gezel…" for good.
            except ConsentError as err:
                message = str(err)
                self.main.post(lambda: self._show_connect(message))
            except DaemonNotRunning:
                self.main.post(lambda: self._show_connect("Gezel is not running. Start Gezel, then connect."))
            except HttpError as err:
                if err.status in (401, 403):
                    self.store.clear()
                message = f"Could not connect: {err}"
                self.main.post(lambda: self._show_connect(message))
            except Exception as err:  # noqa: BLE001
                self.log.exception("connect failed")
                message = f"Could not connect: {err}"
                self.main.post(lambda: self._show_connect(message))
            finally:
                self.connecting = False

        threading.Thread(target=work, name="gezel-connect", daemon=True).start()

    def copy_code(self):
        try:
            from com.sun.star.datatransfer import DataFlavor, XTransferable

            text = self.view.model("code").Text

            class _Text(unohelper.Base, XTransferable):
                def getTransferData(self, _flavor):
                    return text

                def getTransferDataFlavors(self):
                    return (DataFlavor("text/plain;charset=utf-16", "Unicode-Text", uno.getTypeByName("string")),)

                def isDataFlavorSupported(self, flavor):
                    return flavor.MimeType.startswith("text/plain")

            clipboard = _service(self.ctx, "com.sun.star.datatransfer.clipboard.SystemClipboard")
            clipboard.setContents(_Text(), None)
            self.view.model("copy").Label = "Copied"
        except Exception:  # noqa: BLE001 - the code stays visible to type by hand
            self.log.exception("copy failed")

    def send_or_stop(self):
        if self.busy:
            self.stop()
        else:
            self.send()

    def send(self):
        if not self.chat or self.busy:
            return
        message = self.view.model("input").Text.strip()
        if not message:
            return
        self.view.model("input").Text = ""
        chat = self.chat
        question = self.pending_question
        self.pending_question = None
        outgoing = answer_for_choice(question, message) if question else message
        self.transcript.user(message)
        self.transcript.start_reply(self._name())
        self._render()
        self.turn_chat = chat
        self._begin_turn()

        relay = self.relay
        out_of_reach = self._out_of_reach()

        def before_send():
            if question:
                chat.skip_question(question["id"])
            if relay is not None and not out_of_reach and not relay.wait_connected(RELAY_WAIT_SECONDS):
                self.main.post(
                    lambda: (
                        self.transcript.note(f"The document is not connected yet, so {self._name()} can't read it this time."),
                        self._schedule_render(),
                    )
                )

        def on_event(event):
            self.main.post(lambda: self._on_event(chat, event))

        def on_end(outcome, error):
            self.main.post(lambda: self._on_end(chat, outcome, error))

        chat.send(outgoing, on_event, on_end, before_send=before_send)

    def stop(self):
        chat = self.turn_chat or self.chat
        if chat is None:
            return
        self.activity = "stopping"
        threading.Thread(target=chat.cancel, name="gezel-cancel", daemon=True).start()

    def _on_event(self, chat, event):
        if chat is not self.chat:
            return
        kind = event.get("type")
        if kind == "delta":
            self.transcript.delta(event.get("content", ""))
        elif kind == "tool":
            self.transcript.tool(
                tool_done(event.get("name"), event.get("success", True), event.get("errorMessage"), event.get("path"))
            )
        elif kind == "complete":
            message = event.get("message") or {}
            self.transcript.complete(message.get("content", ""))
        elif kind == "question_asked":
            question = event.get("question") or {}
            if question.get("intent"):
                self.transcript.question(
                    self._name(), f"{question.get('prompt', '')}\n(Answer this in the Gezel app.)".strip()
                )
            else:
                self.pending_question = question
                self.transcript.question(self._name(), question_text(question))
        activity = activity_for_event(event)
        if activity and self.activity != "stopping":
            self.activity = activity
        self._schedule_render()

    def _on_end(self, chat, outcome, error):
        if chat is not self.turn_chat:
            return
        self.turn_chat = None
        # A turn from a chat the panel has since replaced (a reconnect while it
        # ran) has no reply on screen to close, but it still made the panel
        # busy: ignoring its end left Send reading "Stop" and the pickers off.
        if chat is self.chat:
            if outcome == "cancelled":
                self.transcript.end_reply("Stopped.")
            elif outcome == "error":
                self.transcript.end_reply(f"Something went wrong: {error}")
            else:
                self.transcript.end_reply()
        self._end_turn()
        self._render()

    def _begin_turn(self):
        self.busy = True
        self.activity = "thinking"
        self.started_at = time.monotonic()
        self.tick = 0
        self.view.model("send").Label = "Stop"
        self.view.enable(("project", "gezel", "new"), False)
        self._tick()
        stop = threading.Event()
        self.ticker_stop = stop

        def loop():
            while not stop.wait(TICK_SECONDS):
                self.main.post(self._tick)

        threading.Thread(target=loop, name="gezel-ticker", daemon=True).start()

    def _tick(self):
        if not self.busy:
            return
        self.tick += 1
        self.view.set_activity(busy_line(self._name(), self.activity, time.monotonic() - self.started_at, self.tick))

    def _end_turn(self):
        self.busy = False
        if self.ticker_stop is not None:
            self.ticker_stop.set()
            self.ticker_stop = None
        self.view.model("send").Label = "Send"
        self.view.enable(("project", "gezel", "new"), True)
        self._refresh_status()
        try:
            self.view.controls["input"].setFocus()
        except Exception:  # noqa: BLE001
            pass

    def new_chat(self):
        if self.busy or not self.project:
            return
        if self.chat:
            self.chat.close()
        self._load_thread(None)
        self._render()

    def on_project_changed(self):
        if self._updating or self.busy:
            return
        index = self.view.selected_index("project")
        if index < 0 or index >= len(self.projects):
            return
        chosen = self.projects[index]
        if not self.project or chosen["id"] == self.project["id"]:
            return
        self.project = chosen
        # A relay's registration is keyed by project: close this one and
        # open another rather than leave the document's tools in both.
        if self.relay:
            old = self.relay
            self.relay = None
            threading.Thread(target=old.stop, daemon=True).start()
        self._start_relay()
        self._reopen_thread()

    def on_gezel_changed(self):
        if self._updating or self.busy:
            return
        index = self.view.selected_index("gezel")
        if index < 0 or index >= len(self.offered):
            return
        chosen = self.offered[index].get("id")
        if chosen == self.gezel_id or not self.project:
            return
        self.gezel_id = chosen
        if self.relay:
            relay = self.relay
            threading.Thread(target=lambda: relay.set_gezel(chosen), daemon=True).start()
        self._fill_pickers()
        self._refresh_status()
        self._reopen_thread()

    def _reopen_thread(self):
        """Pick up this gezel's last thread about the document in the chosen
        project, or start a fresh one."""
        if self.chat:
            self.chat.close()
        project_id, gezel_id = self.project["id"], self.gezel_id
        self.chat = None
        self.transcript.clear()
        self._render()

        def work():
            thread = self._find_thread(project_id, gezel_id)

            def apply():
                if self.project["id"] == project_id and self.gezel_id == gezel_id and self.chat is None:
                    self._load_thread(thread)
                    self._render()

            self.main.post(apply)

        threading.Thread(target=work, name="gezel-thread", daemon=True).start()

    def on_edits_changed(self):
        self.edits = self.view.model("edits").State == 1
        self._refresh_status()
        self._republish()

    # ── document tools ──────────────────────────────────────────────────
    def _describe(self):
        return {
            "host": KIND_LABELS.get(self.kind, "LibreOffice"),
            "title": document_title(self.path),
            "path": self.path,
            "projectId": (self.project or {}).get("id"),
            "projectName": (self.project or {}).get("name"),
            "projectReadOnly": bool((self.project or {}).get("readOnly")),
            "editsEnabled": self.edits,
        }

    def _tools(self):
        adapter = adapter_for(self.kind, self.model)
        return tools_for(self.kind, self.edits, self._describe, adapter.selection_text, adapter)

    def _subject(self):
        return document_subject(self.kind, self.path, self.edits)

    def _republish(self):
        if self.relay:
            relay, tools, subject = self.relay, self._tools(), self._subject()
            threading.Thread(target=lambda: relay.update(tools, subject), daemon=True).start()

    def _start_relay(self):
        def on_status(status):
            def apply():
                if relay is not self.relay:
                    return
                self.relay_status = status
                if status == "unauthorized":
                    self.store.clear()
                    self._show_connect("Gezel removed this connection. Connect again.")
                    return
                self._refresh_status()

            self.main.post(apply)

        label = f"{KIND_LABELS.get(self.kind, 'LibreOffice')}: {document_title(self.path)}"
        self.relay_status = "connecting"
        relay = Relay(
            self.http,
            self.token,
            self.project["id"],
            label,
            self._tools(),
            run_on_main=lambda fn: self.main.call(fn, timeout=55),
            on_status=on_status,
            gezel_id=self.gezel_id,
            surface_id=self.surface_id,
            subject=self._subject(),
        )
        self.relay = relay
        relay.start()
        self._refresh_status()

    def _watch_document(self):
        """A Save As gives the document a path (and maybe a new name): tell
        the daemon, which moves this panel's threads onto it."""
        if self.model is None:
            return

        def on_event(name):
            if name not in ("OnSaveAsDone", "OnSaveDone", "OnTitleChanged"):
                return
            path = document_path(self.model)
            if path != self.path:
                self.path = path
                self._republish()

        try:
            self.doc_events = _DocumentEvents(on_event)
            self.model.addDocumentEventListener(self.doc_events)
        except Exception:  # noqa: BLE001 - an old document model without the broadcaster
            self.doc_events = None

    def dispose(self):
        self.cancel.set()
        if self.ticker_stop is not None:
            self.ticker_stop.set()
        if self.doc_events is not None:
            try:
                self.model.removeDocumentEventListener(self.doc_events)
            except Exception:  # noqa: BLE001
                pass
        if self.chat:
            self.chat.close()
        if self.relay:
            relay = self.relay
            threading.Thread(target=relay.stop, daemon=True).start()
        self.view.dispose()


class GezelPanel(unohelper.Base, XUIElement, XToolPanel, XSidebarPanel, XComponent):
    """The sidebar's UI element. LibreOffice reads Frame, ResourceURL, Type
    and Window as attributes."""

    def __init__(self, ctx, frame, parent_window, url):
        self.ctx = ctx
        self.Frame = frame
        self.ResourceURL = url
        self.Type = TOOLPANEL
        self.view = PanelView(ctx, parent_window)
        self.Window = self.view.container
        self.session = None
        try:
            self.session = PanelSession(ctx, frame, self.view)
        except Exception:  # noqa: BLE001
            get_logger().exception("panel session failed to start")
            self.view.model("message").Label = "Gezel could not start here. See ~/.gezel/logs/libreoffice-extension.log."
            self.view.show_only({"message"})

    # XUIElement
    def getRealInterface(self):
        return self

    # XToolPanel
    def createAccessible(self, _parent):
        return self.Window.getAccessibleContext() if hasattr(self.Window, "getAccessibleContext") else None

    # XSidebarPanel
    def getHeightForWidth(self, _width):
        return LayoutSize(360, -1, 600)

    def getMinimalWidth(self):
        return 260

    # XComponent
    def dispose(self):
        if self.session:
            self.session.dispose()
        else:
            self.view.dispose()

    def addEventListener(self, _listener):
        pass

    def removeEventListener(self, _listener):
        pass

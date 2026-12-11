"""The panel's busy state follows the turn that set it, not the current chat.

`panel.py` imports LibreOffice's UNO modules, so they are stood in for while
it is imported; only the turn bookkeeping is driven, on a session built
without its UNO-backed constructor.
"""

import importlib.abc
import importlib.machinery
import sys
import types
import unittest
from unittest import mock

import _path  # noqa: F401

STUBBED = ("uno", "unohelper", "com")
panel = None


class _AnyName(types.ModuleType):
    """A module whose every attribute is a fresh placeholder class."""

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        value = type(name, (), {})
        setattr(self, name, value)
        return value


class _UnoStubs(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split(".")[0] in STUBBED:
            return importlib.machinery.ModuleSpec(fullname, self, is_package=True)
        return None

    def create_module(self, spec):
        module = _AnyName(spec.name)
        module.__path__ = []
        return module

    def exec_module(self, module):
        pass


_finder = _UnoStubs()


def setUpModule():
    global panel
    sys.meta_path.insert(0, _finder)
    panel = importlib.import_module("gezel.panel")


def tearDownModule():
    sys.meta_path.remove(_finder)
    for name in list(sys.modules):
        if name.split(".")[0] in STUBBED or name in ("gezel.panel", "gezel.dispatch", "gezel.uno_docs"):
            del sys.modules[name]


class _Field:
    Label = ""


class _View:
    def __init__(self):
        self.fields = {"send": _Field()}
        self.enabled = None
        self.controls = {}

    def model(self, name):
        return self.fields.setdefault(name, _Field())

    def enable(self, names, on):
        self.enabled = on


class _Transcript:
    def __init__(self):
        self.ended = []

    def end_reply(self, text=None):
        self.ended.append(text)


class _Chat:
    def __init__(self):
        self.cancelled = False

    def cancel(self):
        self.cancelled = True


def busy_session(turn_chat):
    """A session part way through a turn on `turn_chat`."""
    session = object.__new__(panel.PanelSession)
    session.view = _View()
    session.transcript = _Transcript()
    session.chat = turn_chat
    session.turn_chat = turn_chat
    session.busy = True
    session.ticker_stop = None
    session.activity = "thinking"
    session._refresh_status = lambda: None
    session._render = lambda: None
    session.view.model("send").Label = "Stop"
    return session


class PanelTurnTests(unittest.TestCase):
    def test_a_turn_ends_the_busy_state_after_a_reconnect_replaced_its_chat(self):
        old = _Chat()
        session = busy_session(old)
        session.chat = _Chat()  # what ready() does when the person reconnects mid-turn

        session._on_end(old, "error", "unauthorized")

        self.assertFalse(session.busy)
        self.assertEqual(session.view.model("send").Label, "Send")
        self.assertTrue(session.view.enabled)
        # The reply it would close belongs to the replaced thread, no longer on screen.
        self.assertEqual(session.transcript.ended, [])

    def test_a_turn_on_the_current_chat_closes_its_reply(self):
        chat = _Chat()
        session = busy_session(chat)

        session._on_end(chat, "cancelled", None)

        self.assertFalse(session.busy)
        self.assertEqual(session.transcript.ended, ["Stopped."])

    def test_an_end_from_a_chat_with_no_turn_running_is_ignored(self):
        session = busy_session(_Chat())

        session._on_end(_Chat(), "ok", None)

        self.assertTrue(session.busy)
        self.assertEqual(session.view.model("send").Label, "Stop")

    def test_stop_cancels_the_running_turn_not_the_new_chat(self):
        old = _Chat()
        session = busy_session(old)
        session.chat = _Chat()
        cancelled = []

        def thread(target, **_):
            return types.SimpleNamespace(start=lambda: cancelled.append(target))

        with mock.patch.object(panel.threading, "Thread", thread):
            session.stop()

        self.assertEqual(cancelled, [old.cancel])


if __name__ == "__main__":
    unittest.main()

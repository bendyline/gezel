import os
import stat
import tempfile
import unittest
import urllib.parse

import _path  # noqa: F401
from gezel.client import GezelHttp
from gezel.consent import ConsentError, TokenStore, ensure_token
from gezel.project import (
    infer_project,
    latest_document_thread,
    list_projects,
    project_writable,
    offered_gezels,
    pick_default_gezel,
    subject_key,
    thread_history,
)
from stub_server import StubDaemon


class ConsentTests(unittest.TestCase):
    def setUp(self):
        self.daemon = StubDaemon()
        self.home = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.home, "runtime"))
        with open(os.path.join(self.home, "runtime", "port"), "w") as f:
            f.write(str(self.daemon.port))
        self.http = GezelHttp(self.home)
        self.store = TokenStore.for_home(self.home)

    def tearDown(self):
        self.daemon.close()

    def test_code_then_approval_stores_token_0600(self):
        codes = []
        self.daemon.routes[("POST", "/v1/apps/register")] = lambda body, _p, _h: (
            202,
            {"grantRequestId": "g1", "status": "pending", "verificationRequired": True, "verificationCode": "ABC123"},
        )
        self.daemon.routes[("GET", "/v1/apps/grant/g1")] = lambda *_: (200, {"status": "approved", "token": "tok"})
        token = ensure_token(self.http, self.store, codes.append)
        self.assertEqual(token, "tok")
        self.assertEqual(codes, ["ABC123"])
        self.assertEqual(self.store.load(), "tok")
        register_body = next(r[2] for r in self.daemon.requests if r[1] == "/v1/apps/register")
        self.assertEqual(register_body, {"appId": "libreoffice", "appName": "LibreOffice", "scopes": ["product"]})
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(os.stat(self.store.path).st_mode), 0o600)

    def test_reuses_a_working_token(self):
        self.store.save("kept")
        self.daemon.routes[("GET", "/api/config")] = lambda *_: (200, {})
        self.assertEqual(ensure_token(self.http, self.store, lambda _c: None), "kept")
        self.assertFalse(any(r[1] == "/v1/apps/register" for r in self.daemon.requests))

    def test_revoked_token_is_cleared_and_replaced(self):
        self.store.save("old")
        self.daemon.routes[("GET", "/api/config")] = lambda *_: (401, {"error": "unauthorized"})
        self.daemon.routes[("POST", "/v1/apps/register")] = lambda *_: (202, {"grantRequestId": "g", "status": "pending"})
        self.daemon.routes[("GET", "/v1/apps/grant/g")] = lambda *_: (200, {"status": "approved", "token": "new"})
        self.assertEqual(ensure_token(self.http, self.store, lambda _c: None), "new")

    def test_denied_and_already_connected(self):
        self.daemon.routes[("POST", "/v1/apps/register")] = lambda *_: (202, {"grantRequestId": "g", "status": "pending"})
        self.daemon.routes[("GET", "/v1/apps/grant/g")] = lambda *_: (200, {"status": "denied"})
        with self.assertRaises(ConsentError) as ctx:
            ensure_token(self.http, self.store, lambda _c: None)
        self.assertEqual(ctx.exception.kind, "denied")
        self.daemon.routes[("POST", "/v1/apps/register")] = lambda *_: (409, {"error": "already_connected"})
        with self.assertRaises(ConsentError) as ctx:
            ensure_token(self.http, self.store, lambda _c: None)
        self.assertEqual(ctx.exception.kind, "already-connected")

    def write_owner_token(self, token="OWNER"):
        with open(os.path.join(self.home, "runtime", "auth-token"), "w") as f:
            f.write(token + "\n")

    def test_owner_credential_connects_without_a_code(self):
        self.write_owner_token()
        codes = []
        self.daemon.routes[("POST", "/v1/apps/local-connect")] = lambda body, _p, headers: (
            (200, {"appId": "libreoffice", "token": "claimed"})
            if headers.get("Authorization") == "Bearer OWNER" and body == {"appId": "libreoffice"}
            else (400, {"error": "unexpected"})
        )
        token = ensure_token(self.http, self.store, codes.append, home=self.home)
        self.assertEqual(token, "claimed")
        self.assertEqual(self.store.load(), "claimed")
        self.assertEqual(codes, [])
        self.assertFalse(any(r[1] == "/v1/apps/register" for r in self.daemon.requests))

    def test_a_revoked_token_reconnects_as_the_owner(self):
        self.store.save("revoked")
        self.write_owner_token()
        self.daemon.routes[("GET", "/api/config")] = lambda *_: (401, {"error": "unauthorized"})
        self.daemon.routes[("POST", "/v1/apps/local-connect")] = lambda *_: (200, {"token": "fresh"})
        self.assertEqual(ensure_token(self.http, self.store, lambda _c: None, home=self.home), "fresh")

    def test_falls_back_to_the_code_when_the_daemon_declines(self):
        self.write_owner_token()
        codes = []
        self.daemon.routes[("POST", "/v1/apps/local-connect")] = lambda *_: (404, {"error": "not_found"})
        self.daemon.routes[("POST", "/v1/apps/register")] = lambda *_: (
            202,
            {"grantRequestId": "g", "status": "pending", "verificationCode": "XYZ789"},
        )
        self.daemon.routes[("GET", "/v1/apps/grant/g")] = lambda *_: (200, {"status": "approved", "token": "coded"})
        self.assertEqual(ensure_token(self.http, self.store, codes.append, home=self.home), "coded")
        self.assertEqual(codes, ["XYZ789"])

    def test_infers_the_project(self):
        self.daemon.routes[("POST", "/api/projects/infer-for-path")] = lambda body, _p, _h: (
            200,
            {"project": {"id": "docs", "name": "Documents"}, "readOnly": True, "matchedBy": "well-known", "echo": body},
        )
        project = infer_project(self.http, "t", "/Users/me/Documents/a.odt")
        self.assertEqual(project["id"], "docs")
        self.assertTrue(project["readOnly"])
        sent = next(r[2] for r in self.daemon.requests if r[1] == "/api/projects/infer-for-path")
        self.assertEqual(sent, {"kind": "document", "source": "libreoffice", "path": "/Users/me/Documents/a.odt"})

    def test_pick_default_gezel(self):
        roster = [{"id": "a"}, {"id": "b"}, {"id": "m"}]
        self.assertEqual(pick_default_gezel({"voormanGezelId": "a"}, roster, "m", "b"), "b")
        self.assertEqual(pick_default_gezel({"voormanGezelId": "a"}, roster, "m"), "a")
        self.assertEqual(pick_default_gezel({"gezelIds": ["x", "b"]}, roster, "m"), "b")
        self.assertEqual(pick_default_gezel({}, roster, "m"), "m")
        self.assertEqual(pick_default_gezel({}, [], None), "")

    def test_pick_default_gezel_prefers_a_writer(self):
        roster = [
            {"id": "lead"},
            {"id": "res", "writesFactually": True},
            {"id": "cw", "writesFactually": True},
            {"id": "m"},
        ]
        self.assertEqual(pick_default_gezel({"voormanGezelId": "lead", "gezelIds": ["cw"]}, roster, "m"), "cw")
        self.assertEqual(pick_default_gezel({"voormanGezelId": "lead"}, roster, "m"), "res")
        self.assertEqual(pick_default_gezel({"voormanGezelId": "lead"}, roster, "m", "lead"), "lead")

    def test_pick_default_gezel_passes_over_the_librarian(self):
        # The Default project's Librarian reads as a writer to the factual
        # check; the panel opened on it and it listed folders for an essay.
        for role in ("Librarian", "boekwachter", " Scribe ", "Inspector"):
            roster = [{"id": "andres", "role": role, "writesFactually": True}, {"id": "m", "role": "Meester"}]
            self.assertEqual(pick_default_gezel({"voormanGezelId": "andres"}, roster, "m"), "m")
        only = [{"id": "andres", "role": "Librarian"}]
        self.assertEqual(pick_default_gezel({}, only, None), "andres")

    def test_pick_default_gezel_passes_over_providers_without_app_tools(self):
        roster = [{"id": "cop", "provider": "copilot", "writesFactually": True}, {"id": "m"}]
        self.assertEqual(pick_default_gezel({}, roster, "m"), "m")
        self.assertEqual(pick_default_gezel({}, [{"id": "a"}, {"id": "b", "provider": "llama-cpp"}], None, None, "codex-cli"), "b")
        self.assertEqual(pick_default_gezel({}, [{"id": "a"}], None, None, "codex-cli"), "a")

    def test_offered_gezels_hide_background_roles_unless_chosen(self):
        roster = [{"id": "andres", "role": "Librarian"}, {"id": "ida", "role": "Writer"}]
        self.assertEqual([g["id"] for g in offered_gezels(roster, "ida")], ["ida"])
        self.assertEqual([g["id"] for g in offered_gezels(roster, "andres")], ["andres", "ida"])

    def test_subject_key_matches_core(self):
        self.assertEqual(subject_key("C:\\Docs\\Plan.ODT", "s1"), "file:c:/docs/plan.odt")
        self.assertEqual(subject_key(None, "panel1234"), "surface:panel1234")
        self.assertIsNone(subject_key("  ", None))

    def test_lists_projects_the_document_can_move_to(self):
        self.daemon.routes[("GET", "/api/projects")] = lambda *_: (
            200,
            {
                "projects": [
                    {"id": "default", "name": "Default"},
                    {"id": "zoo", "name": "zoo notes"},
                    {"id": "old", "name": "Old", "archived": True},
                    {"id": "shared", "name": "Library", "properties": {"gezel.sharedLibrary": "1"}},
                    {"id": "docs", "name": "Documents"},
                    {"id": "apps", "name": "Apps"},
                ]
            },
        )
        inferred = {"id": "docs", "name": "Documents", "readOnly": True}
        projects = list_projects(self.http, "t", inferred)
        self.assertEqual([p["id"] for p in projects], ["docs", "apps", "default", "zoo"])
        self.assertTrue(projects[0]["readOnly"])

    def test_a_listed_project_with_a_folder_of_its_own_reads_as_read_only(self):
        self.daemon.routes[("GET", "/api/projects")] = lambda *_: (
            200,
            {
                "projects": [
                    {"id": "notes", "name": "Notes"},
                    {"id": "repo", "name": "Repo", "workingDir": "/home/ada/repo"},
                    {
                        "id": "site",
                        "name": "Site",
                        "workingDir": "/home/ada/site",
                        "managedWorkspaceWritePolicy": "allow",
                    },
                ]
            },
        )
        inferred = {"id": "docs", "name": "Documents", "readOnly": False}
        projects = {p["id"]: p for p in list_projects(self.http, "t", inferred)}
        self.assertFalse(projects["notes"]["readOnly"])
        self.assertTrue(projects["repo"]["readOnly"])
        self.assertFalse(projects["site"]["readOnly"])

    def test_project_writable_matches_core(self):
        # projectManagedWorkspaceWritable's cases in core's policy.test.ts, and
        # the explicit policy winning over the legacy flag.
        self.assertTrue(project_writable({}))
        self.assertFalse(project_writable({"workingDir": "/home/user/repo"}))
        self.assertTrue(project_writable({"workingDir": "/home/user/repo", "allowGezelWrites": True}))
        self.assertFalse(project_writable({"allowGezelWrites": False}))
        self.assertFalse(project_writable({"managedWorkspaceWritePolicy": "deny"}))
        self.assertTrue(
            project_writable({"workingDir": "/r", "managedWorkspaceWritePolicy": "allow", "allowGezelWrites": False})
        )

    def test_finds_the_last_thread_about_the_document(self):
        self.daemon.routes[("GET", "/api/sessions")] = lambda *_: (
            200,
            {
                "sessions": [
                    {"id": "task", "gezelId": "ida", "taskRef": "docs/3"},
                    {"id": "gone", "gezelId": "ida", "archived": True},
                    {"id": "s2", "gezelId": "ida"},
                ]
            },
        )
        self.daemon.routes[("GET", "/api/sessions/s2")] = lambda *_: (
            200,
            {
                "messages": [
                    {"role": "user", "content": "Add an essay"},
                    {"role": "assistant", "content": "Summary", "synthetic": "compaction-summary"},
                    {"role": "assistant", "content": "Done: it is at the cursor."},
                    {"role": "user", "content": "hidden", "hidden": True},
                ]
            },
        )
        found = latest_document_thread(self.http, "t", "docs", ["file:c:/docs/plan.odt"], "ida")
        self.assertEqual(found["id"], "s2")
        path = next(r[1] for r in self.daemon.requests if r[1].startswith("/api/sessions?"))
        self.assertIn("project=docs", path)
        self.assertIn("subject=" + urllib.parse.quote_plus("file:c:/docs/plan.odt"), path)
        self.assertIn("gezel=ida", path)
        messages, earlier = thread_history(self.http, "t", "s2")
        self.assertEqual(messages, [("user", "Add an essay"), ("assistant", "Done: it is at the cursor.")])
        self.assertFalse(earlier)
        self.assertIsNone(latest_document_thread(self.http, "t", "docs", [None]))


if __name__ == "__main__":
    unittest.main()

"""The Gezel project for the open document, the gezels to offer beside it,
and the thread about it to pick up again. Pure: every function takes the
HTTP client or plain data, so it is unit-tested without LibreOffice."""

from __future__ import annotations

import urllib.parse

# Mirrors isBackgroundServiceRole in core's app-subject.ts. Roles are shown and
# stored in plain English since the role rename, and older installs still
# carry the Dutch keys, so both spellings are the same role here.
BACKGROUND_SERVICE_ROLES = frozenset({"boekwachter", "klerk", "keurmeester", "librarian", "scribe", "inspector"})

# Mirrors providerUsesManagedMcpBridge in core: these run their own tool loop
# and never receive the tools an app registers.
OWN_TOOL_LOOP_PROVIDERS = {"copilot": "Copilot", "anthropic-cli": "Claude CLI", "codex-cli": "Codex CLI"}

# Mirrors SHARED_PROJECT_MARKER in core's shared-project.ts.
SHARED_LIBRARY_MARKER = "gezel.sharedLibrary"


def infer_project(http, token, path):
    body = {"kind": "document", "source": "libreoffice"}
    if path:
        body["path"] = path
    res = http.request_json("POST", "/api/projects/infer-for-path", body, token=token)
    project = res.get("project") or {}
    return {
        "id": project.get("id", "default"),
        "name": project.get("name", "Default"),
        "readOnly": bool(res.get("readOnly")),
        "voormanGezelId": project.get("voormanGezelId"),
        "gezelIds": project.get("gezelIds") or [],
        "matchedBy": res.get("matchedBy"),
    }


def list_gezels(http, token):
    return http.request_json("GET", "/api/gezels", token=token).get("gezels", [])


def project_writable(project):
    """Mirrors projectManagedWorkspaceWritable in core's security/policy.ts:
    an explicit policy wins, then the legacy allowGezelWrites, and otherwise a
    project with a folder of its own is read-only to gezels. Every project but
    the inferred one used to read as writable, so after a switch the model was
    told it could write into a folder it could not."""
    policy = project.get("managedWorkspaceWritePolicy")
    if policy not in ("allow", "deny", "auto"):
        legacy = project.get("allowGezelWrites")
        policy = "allow" if legacy is True else "deny" if legacy is False else "auto"
    if policy == "allow":
        return True
    if policy == "deny":
        return False
    return not project.get("workingDir")


def list_projects(http, token, inferred):
    """The projects a person can move this document's chat to: the inferred
    one first, then the rest by name. Archived projects and the shared
    library are left out (the library is not a jobsite) unless the document
    already belongs to one of them."""
    raw = http.request_json("GET", "/api/projects", token=token).get("projects", [])
    others = []
    for project in raw:
        pid = project.get("id")
        if not pid or pid == inferred["id"]:
            continue
        if project.get("archived"):
            continue
        if (project.get("properties") or {}).get(SHARED_LIBRARY_MARKER) == "1":
            continue
        others.append(
            {
                "id": pid,
                "name": project.get("name") or pid,
                "readOnly": not project_writable(project),
                "voormanGezelId": project.get("voormanGezelId"),
                "gezelIds": project.get("gezelIds") or [],
            }
        )
    others.sort(key=lambda p: p["name"].lower())
    return [inferred, *others]


def is_background_service_role(role):
    return (role or "").strip().lower() in BACKGROUND_SERVICE_ROLES


def uses_managed_bridge(provider):
    return provider not in OWN_TOOL_LOOP_PROVIDERS


def provider_label(provider):
    return OWN_TOOL_LOOP_PROVIDERS.get(provider, provider or "")


def gezel_provider(gezel, default_provider):
    return (gezel or {}).get("provider") or default_provider


def pick_default_gezel(project, roster, meester_id=None, remembered=None, default_provider=None):
    """Remembered choice, else a writer (crew first, then anyone), else the
    lead, a member, the Meester, anyone. Mirrors the Office pane's
    pickDefaultGezel: background-service gezels (the Librarian, the Scribe,
    the Inspector) are passed over while anyone else qualifies, and so are
    gezels whose provider cannot reach the document's tools.

    A writer is a gezel the daemon reports as `writesFactually`: its role
    states facts for a living, so it is briefed for the citation rule every
    document session runs under.
    """
    by_id = {g.get("id"): g for g in roster if g.get("id")}
    if remembered and remembered in by_id:
        return remembered

    def writes(gid):
        return bool(by_id.get(gid, {}).get("writesFactually"))

    crew = [project.get("voormanGezelId"), *(project.get("gezelIds") or [])]
    candidates = [
        *(c for c in crew if writes(c)),
        *(g.get("id") for g in roster if g.get("writesFactually")),
        *crew,
        meester_id,
        *(g.get("id") for g in roster),
    ]
    candidates = [c for c in candidates if c and c in by_id]
    conversational = [c for c in candidates if not is_background_service_role(by_id[c].get("role"))]
    order = conversational or candidates
    for candidate in order:
        if uses_managed_bridge(gezel_provider(by_id[candidate], default_provider)):
            return candidate
    return order[0] if order else ""


def offered_gezels(roster, chosen_id):
    """The picker's list: everyone but background-service gezels, which stay
    only while one is already the choice."""
    return [g for g in roster if not is_background_service_role(g.get("role")) or g.get("id") == chosen_id]


def subject_key(path, surface_id):
    """Mirrors appSubjectKey in core's app-subject.ts: the document's path
    once saved, else this panel's surface. Threads the daemon stamps for this
    document carry this key."""
    if path and path.strip():
        return "file:" + path.strip().replace("\\", "/").lower()
    if surface_id and surface_id.strip():
        return "surface:" + surface_id.strip()
    return None


def latest_document_thread(http, token, project_id, keys, gezel_id=None):
    """The most recent ordinary thread about this document in the project
    (with `gezel_id`, that gezel's), or None. The daemon lists newest first."""
    keys = [k for k in keys if k]
    if not keys:
        return None
    query = [("project", project_id), *(("subject", k) for k in keys)]
    if gezel_id:
        query.append(("gezel", gezel_id))
    res = http.request_json("GET", "/api/sessions?" + urllib.parse.urlencode(query), token=token)
    for session in res.get("sessions", []):
        if session.get("archived") or session.get("taskRef"):
            continue
        return session
    return None


def thread_history(http, token, session_id, limit=12):
    """The last `limit` messages of a thread, as (role, text) pairs, and
    whether earlier ones were left out."""
    record = http.request_json("GET", f"/api/sessions/{urllib.parse.quote(session_id)}", token=token)
    shown = [
        (m.get("role"), (m.get("content") or "").strip())
        for m in record.get("messages", [])
        if m.get("role") in ("user", "assistant") and not m.get("hidden") and not m.get("synthetic")
    ]
    shown = [(role, text) for role, text in shown if text]
    return shown[-limit:], len(shown) > limit

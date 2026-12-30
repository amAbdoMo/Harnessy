"""Private Harnessy Cloud API. Bind only to loopback behind a trusted HTTPS proxy."""

import argparse
import json
import os
import re
import secrets
import sqlite3
import sys
import tempfile
import threading
import time
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import accounts
import cloud
import runner
from runner import Rejected, digest, require

ROUTE = "/harnessy-cloud/v1"
DESKTOP = "dsh-app://cloud"
FIELDS = {
    "sync": (), "head": (), "submit": ("revision", "path", "instruction", "request"),
    "cancel": ("id",), "preview": ("id",), "review": ("id", "sha", "decision"),
    "publish": ("id", "sha"),
}


def connect(state):
    db = cloud.connect(state)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS devices(
            name TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, project TEXT NOT NULL,
            config_hash TEXT NOT NULL, revision TEXT, resolved INTEGER);
        CREATE TABLE IF NOT EXISTS invitations(
            device TEXT PRIMARY KEY REFERENCES devices(name) ON DELETE CASCADE, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS publishers(
            device TEXT PRIMARY KEY REFERENCES devices(name) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS reviews(
            task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
            sha TEXT NOT NULL, decision TEXT NOT NULL, device TEXT NOT NULL, reviewed INTEGER NOT NULL);
    """)
    return db


def grant(db, state, project, name, *, invite=False, publish=False):
    for label in (project, name):
        require(re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", label), "invalid_name")
    spec = runner.project(state, project)
    require(not publish or spec.get("github_app", {}).get("draft_pr"), "publishing_disabled")
    token = ("hi_" if invite else "hc_") + secrets.token_urlsafe(32)
    with db:
        db.execute("DELETE FROM devices WHERE name IN (SELECT device FROM invitations WHERE expires<=?)",
                   (int(time.time()),))
        result = db.execute("""INSERT INTO devices(name,token_hash,project,config_hash)
                               VALUES(?,?,?,?) ON CONFLICT(name) DO NOTHING""",
                            (name, digest(token.encode()), project, cloud.fingerprint(spec)))
        require(result.rowcount, "device_exists")
        if publish:
            db.execute("INSERT INTO publishers VALUES(?)", (name,))
        if invite:
            db.execute("INSERT INTO invitations VALUES(?,?)", (name, int(time.time()) + 300))
    return token


def redeem(db, state, header):
    match = re.fullmatch(r"Bearer (hi_[A-Za-z0-9_-]{43})", header)
    require(match, "unauthorized")
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("""SELECT d.* FROM devices d JOIN invitations i ON d.name=i.device
                            WHERE token_hash=? AND expires>?""",
                         (digest(match[1].encode()), int(time.time()))).fetchone()
        require(row, "unauthorized")
        require(cloud.fingerprint(runner.project(state, row["project"])) == row["config_hash"], "project_changed")
        token = "hc_" + secrets.token_urlsafe(32)
        db.execute("UPDATE devices SET token_hash=? WHERE name=?", (digest(token.encode()), row["name"]))
        db.execute("DELETE FROM invitations WHERE device=?", (row["name"],))
    return {"token": token}


def authorize(db, state, header):
    match = re.fullmatch(r"Bearer (hc_[A-Za-z0-9_-]{43})", header)
    require(match, "unauthorized")
    device = db.execute("SELECT * FROM devices WHERE token_hash=?",
                        (digest(match[1].encode()),)).fetchone()
    require(device, "unauthorized")
    spec = runner.project(state, device["project"])
    require(cloud.fingerprint(spec) == device["config_hash"], "project_changed")
    return device, spec


def tasks(db, scope, task_id=None):
    query = """SELECT id, path, revision, status, updated, created, reason, patch_sha256,
               substr(instruction,1,120) AS title, decision, device,
               a.requested,a.selected AS account,p.phase AS publication,p.number AS pr_number,p.error AS pr_error
               FROM tasks LEFT JOIN reviews r ON r.task=id AND r.sha=patch_sha256
               LEFT JOIN task_accounts a ON a.task=id
               LEFT JOIN publications p ON p.task=id AND p.sha=patch_sha256
               WHERE project=? AND config_hash=?"""
    if task_id is not None:
        query += " AND id=?"
        scope = (*scope, task_id)
    return [dict(row) for row in db.execute(query + " ORDER BY tasks.rowid DESC LIMIT 50", scope)]


def dispatch(db, state, header, body):
    if body == {"action": "redeem"}:
        return redeem(db, state, header)
    device, spec = authorize(db, state, header)
    if isinstance(body, dict) and body.get("action") == "submit" and "paths" in body:
        require("path" not in body, "invalid_selection")
        body = body.copy()
        body["path"] = runner.selection(body.pop("paths"))
    elif isinstance(body, dict) and isinstance(body.get("path"), str):
        require("," not in body["path"], "invalid_selection")
    require(isinstance(body, dict) and all(isinstance(v, str) for v in body.values()), "invalid_body")
    action = body.get("action")
    fields = set(body)
    account = ""
    if action == "submit" and "account" in body:
        fields.remove("account")
        account = body["account"]
    require(action in FIELDS and fields == {"action", *FIELDS[action]}, "invalid_action")
    project = device["project"]
    scope = (project, device["config_hash"])
    now = int(time.time())
    if action == "sync":
        can_publish = db.execute("SELECT 1 FROM publishers WHERE device=?", (device["name"],)).fetchone()
        return dict(repository=spec["repository"], files=spec["files"], tasks=tasks(db, scope),
                    max_files=runner.MAX_FILES, can_publish=bool(can_publish),
                    **(accounts.snapshot(db, scope, spec) if "accounts" in spec else {}))
    if action == "head":
        try:
            with tempfile.TemporaryDirectory(dir=state) as tmp:
                revision = runner.head(Path(tmp), spec)
        except (Rejected, OSError, KeyError, TypeError, ValueError) as error:
            raise Rejected("github_unavailable") from error
        with db:
            updated = db.execute("UPDATE devices SET revision=?, resolved=? WHERE token_hash=?",
                                 (revision, now, device["token_hash"]))
            require(updated.rowcount, "unauthorized")
        return dict(revision=revision)
    if action == "submit":
        require(re.fullmatch("[0-9a-f]{32}", body["request"]), "invalid_request_id")
        key = digest((device["token_hash"] + body["request"]).encode())
        require((device["revision"] == body["revision"] and now - device["resolved"] < 3600)
                or db.execute("SELECT 1 FROM tasks WHERE request_id=?", (key,)).fetchone(),
                "refresh_revision")
        job = cloud.submit(db, state, project, body["revision"], body["path"], body["instruction"],
                           key, expected_config=device["config_hash"], account=account)
        return dict(id=job["id"])
    task_id = body["id"]
    rows = tasks(db, scope, task_id)
    require(rows, "unknown_task")
    if action == "cancel":
        cloud.cancel(db, task_id)
        return dict(id=task_id)
    patch = cloud.artifact(db, task_id)
    sha = digest(patch)
    if action == "preview":
        return dict(id=task_id, sha=sha, patch=patch.decode(), decision=rows[0]["decision"])
    if action == "publish":
        require(spec.get("github_app", {}).get("draft_pr"), "publishing_disabled")
        with db:
            db.execute("BEGIN IMMEDIATE")
            job = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
            require(job and sha == body["sha"] and cloud.artifact(db, task_id) == patch, "invalid_review")
            cloud.publication_allowed(db, job, device["token_hash"], sha)
            db.execute("""INSERT INTO publications(task,sha,device_hash,phase) VALUES(?,?,?,'pending')
                          ON CONFLICT(task) DO UPDATE SET phase='pending',error=NULL,device_hash=excluded.device_hash
                          WHERE publications.phase='failed' AND publications.sha=excluded.sha""",
                       (task_id, sha, device["token_hash"]))
        return dict(id=task_id)
    decision = body["decision"]
    require(decision in ("approved", "rejected") and body["sha"] == sha, "invalid_review")
    with db:
        result = db.execute("""INSERT INTO reviews(task,sha,decision,device,reviewed)
            SELECT id,patch_sha256,?,?,? FROM tasks WHERE id=? AND status='ready'
            AND patch_sha256=? AND patch=? ON CONFLICT(task) DO NOTHING""",
                            (decision, device["name"], now, task_id, sha, patch))
        require(result.rowcount == 1, "review_conflict")
    return dict(id=task_id, decision=decision)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Keep request data and device secrets out of the journal.

    def reply(self, status, payload):
        data = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        if self.headers.get("Origin") == DESKTOP:
            self.send_header("Access-Control-Allow-Origin", DESKTOP)
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "POST")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.reply(200 if self.path == ROUTE else 404, {})

    def do_POST(self):
        try:
            require(self.path == ROUTE and self.headers.get("Origin") in (None, DESKTOP), "invalid_request")
            require(len(self.headers.get_all("Authorization", [])) == 1, "unauthorized")
            require(self.headers.get_content_type() == "application/json"
                    and not self.headers.get("Transfer-Encoding")
                    and len(self.headers.get_all("Content-Length", [])) == 1, "invalid_request")
            size = int(self.headers["Content-Length"])
            require(0 < size <= 16384, "invalid_size")
            body = json.loads(self.rfile.read(size))
            with closing(connect(self.server.state)) as db:
                result = dispatch(db, self.server.state, self.headers["Authorization"], body)
        except Rejected as error:
            self.reply(401 if str(error) == "unauthorized" else 400, dict(error=str(error)))
        except (ValueError, RecursionError):
            self.reply(400, dict(error="invalid_json"))
        except (sqlite3.Error, OSError):
            self.reply(503, dict(error="unavailable"))
        else:
            self.reply(200, result)


class Server(ThreadingHTTPServer):
    def __init__(self, state, port):
        self.state = state
        self.slots = threading.BoundedSemaphore(6)
        super().__init__(("127.0.0.1", port), Handler)

    def process_request(self, request, address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        request.settimeout(10)
        super().process_request(request, address)

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.slots.release()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, default=cloud.DEFAULT_STATE)
    actions = parser.add_subparsers(required=True, dest="action")
    for action in ("grant", "invite"):
        add = actions.add_parser(action)
        add.add_argument("device")
        add.add_argument("project")
        add.add_argument("--publish", action="store_true", help="Permit explicit draft pull requests")
        if action == "invite":
            add.add_argument("origin", help="Public HTTPS origin without a path")
    actions.add_parser("revoke").add_argument("device")
    actions.add_parser("devices")
    actions.add_parser("serve").add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    os.umask(0o077)
    state = args.state.absolute()
    with closing(connect(state)) as db:
        if args.action == "grant":
            print(grant(db, state, args.project, args.device, publish=args.publish))
        elif args.action == "invite":
            import qrcode
            require(len(args.origin) <= 256 and re.fullmatch(r"https://[A-Za-z0-9.-]+(:[0-9]{1,5})?",
                                                             args.origin), "invalid_origin")
            token = grant(db, state, args.project, args.device, invite=True, publish=args.publish)
            qr = qrcode.QRCode(border=4)
            qr.add_data("harnessy-cloud:v1|" + args.origin + "|" + token)
            print("One use within 5 minutes. Scan in Harnessy Cloud or enter the origin and code.")
            qr.print_ascii(invert=True)
            print(args.origin, token)
        elif args.action == "revoke":
            with db:
                require(db.execute("DELETE FROM devices WHERE name=?", (args.device,)).rowcount,
                        "unknown_device")
        elif args.action == "devices":
            cloud.emit([dict(row) for row in db.execute("""SELECT name,project,expires AS invite_expires,
                        p.device IS NOT NULL AS can_publish FROM devices d
                        LEFT JOIN invitations i ON d.name=i.device LEFT JOIN publishers p ON d.name=p.device
                        ORDER BY name""")])
    if args.action == "serve":
        with Server(state, args.port) as server:
            server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except (Rejected, OSError, sqlite3.Error, ValueError, ImportError) as exc:
        cloud.emit(dict(error=str(exc) if isinstance(exc, Rejected) else type(exc).__name__), sys.stderr)
        sys.exit(2)

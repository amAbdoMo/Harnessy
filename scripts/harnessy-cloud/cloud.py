"""Local Harnessy Cloud queue. One operator, one SQLite state directory, one worker."""

import argparse
import json
import os
import re
import sqlite3
import sys
import tempfile
import time
import uuid
from contextlib import closing, contextmanager
from pathlib import Path

import accounts
import runner
from runner import Rejected, digest, require

DEFAULT_STATE = Path.home() / ".local" / "state" / "harnessy-cloud"
MAX_INSTRUCTION = 4096
PUBLIC = """id, project, path, revision, status, created, updated, session, reason,
            source_sha256, result_sha256, patch_sha256, length(patch) AS patch_bytes,
            (SELECT requested FROM task_accounts WHERE task=tasks.id) AS requested,
            (SELECT selected FROM task_accounts WHERE task=tasks.id) AS account"""


def connect(state):
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(not state.is_symlink(), "unsafe_state")
    if os.name == "posix":
        require(state.stat().st_uid == os.getuid() and not state.stat().st_mode & 0o077,
                "state_must_be_private")
    db = sqlite3.connect(state / "queue.sqlite")
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("""CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, project TEXT NOT NULL,
        config_hash TEXT NOT NULL, path TEXT NOT NULL, revision TEXT NOT NULL,
        instruction TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL,
        updated INTEGER NOT NULL, session TEXT UNIQUE, reason TEXT,
        source_sha256 TEXT, result_sha256 TEXT, patch_sha256 TEXT, patch BLOB
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS publications(
        task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
        sha TEXT NOT NULL, device_hash TEXT NOT NULL, phase TEXT NOT NULL,
        number INTEGER, error TEXT)""")
    accounts.init(db)
    return db


def fingerprint(spec):
    return digest(json.dumps(spec, sort_keys=True).encode())


def status(db, task_id, *, allow_forgotten=False):
    row = db.execute(f"SELECT {PUBLIC} FROM tasks WHERE id=?", (task_id,)).fetchone()
    if row is None and allow_forgotten:
        return {"id": task_id, "status": "forgotten"}
    require(row, "unknown_task")
    return dict(row)


def submit(db, state, project, revision, path, instruction, request_id, *, expected_config=None, account=""):
    require(re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", project), "invalid_project")
    require(re.fullmatch(r"[a-f0-9]{40}", revision), "expected_full_commit")
    require(re.fullmatch(r"[a-zA-Z0-9_-]{1,96}", request_id), "invalid_request_id")
    require(0 < len(instruction.encode()) <= MAX_INSTRUCTION and instruction.strip()
            and "\x00" not in instruction, "invalid_instruction")
    spec = runner.project(state, project, path)
    require(expected_config is None or fingerprint(spec) == expected_config, "project_changed")
    require(account == "" or any(a["name"] == account for a in spec.get("accounts", [])),
            "invalid_account")
    params = (project, fingerprint(spec), path, revision, instruction)
    now = int(time.time())
    with db:
        db.execute("BEGIN IMMEDIATE")
        if expected_config is not None:
            require(db.execute("SELECT 1 FROM tasks WHERE request_id=?", (request_id,)).fetchone()
                    or db.execute("""SELECT count(*) FROM tasks WHERE status IN
                                  ('queued','fetching','requesting','verifying')""").fetchone()[0] < 8,
                    "queue_full")
        inserted = db.execute("""INSERT INTO tasks
            (id,request_id,project,config_hash,path,revision,instruction,status,created,updated)
            VALUES (?,?,?,?,?,?,?,'queued',?,?) ON CONFLICT(request_id) DO NOTHING""",
                   (uuid.uuid4().hex, request_id, *params, now, now))
        row = db.execute("""SELECT id,project,config_hash,path,revision,instruction
                            FROM tasks WHERE request_id=?""", (request_id,)).fetchone()
        require(row[1:] == params, "request_id_conflict")
        if "accounts" in spec:
            if inserted.rowcount:
                db.execute("INSERT INTO task_accounts(task,requested) VALUES(?,?)", (row["id"], account))
            saved = db.execute("SELECT requested FROM task_accounts WHERE task=?", (row["id"],)).fetchone()
            require(saved and saved[0] == account, "request_id_conflict")
    return status(db, row["id"])


def cancel(db, task_id):
    with db:
        result = db.execute("""UPDATE tasks SET status='cancelled',updated=?
                               WHERE id=? AND status IN ('queued','fetching')""",
                            (int(time.time()), task_id))
        require(result.rowcount == 1, "cannot_cancel_after_dispatch_or_completion")
    return status(db, task_id)


def artifact(db, task_id):
    row = db.execute("SELECT patch,patch_sha256 FROM tasks WHERE id=? AND status='ready'",
                     (task_id,)).fetchone()
    require(row and row[0] and digest(row[0]) == row[1], "no_verified_patch")
    return row[0]


@contextmanager
def worker_lock(state):
    """A separate SQLite lock releases on exit without blocking queue writers."""
    with closing(sqlite3.connect(state / "worker.sqlite", timeout=0)) as lock:
        try:
            lock.execute("BEGIN EXCLUSIVE")
        except sqlite3.OperationalError as exc:
            raise Rejected("worker_lock_unavailable") from exc
        yield


def recover(db):
    """The previous worker may have submitted a remote turn before losing its response."""
    with db:
        db.execute("""UPDATE publications SET phase='uncertain', error='worker_interrupted'
                      WHERE phase='publishing'""")
        db.execute("""UPDATE tasks SET status=CASE WHEN status='requesting' THEN 'uncertain'
                      ELSE 'failed' END, reason='worker_interrupted',updated=?
                      WHERE status IN ('fetching','requesting','verifying')""", (int(time.time()),))


def transition(db, task_id, previous, new, **fields):
    assignments = "".join(f",{key}=?" for key in fields)
    with db:
        result = db.execute(f"UPDATE tasks SET status=?,updated=?{assignments} WHERE id=? AND status=?",
                            (new, int(time.time()), *fields.values(), task_id, previous))
        return result.rowcount == 1


def process(db, state, job):
    task_id = job["id"]
    spec = runner.project(state, job["project"], job["path"])
    require(fingerprint(spec) == job["config_hash"], "project_changed")
    require(Path(spec["codex"]).is_file() and
            ("accounts" in spec or Path(spec["codex_home"]).is_dir()), "missing_provider")
    with tempfile.TemporaryDirectory(dir=state) as tmp:
        data = runner.fetch(Path(tmp), spec, job["revision"], job["path"])
    require(runner.project(state, job["project"], job["path"]) == spec, "project_changed")
    profile = None
    if "accounts" in spec:
        require(job["requested"] is not None, "missing_account_selection")
        profile = accounts.choose(db, state, job, spec)
        require(runner.project(state, job["project"]) == spec, "project_changed")
    with db:
        changed = db.execute("""UPDATE tasks SET status='requesting',updated=?,source_sha256=?
                                WHERE id=? AND status='fetching'""",
                             (int(time.time()), runner.fingerprint(data), task_id))
        if not changed.rowcount:
            return  # Cancellation won the dispatch race.
        if profile:
            db.execute("UPDATE task_accounts SET selected=? WHERE task=?", (profile["name"], task_id))
            spec = dict(spec, codex_home=profile["codex_home"])

    def save_session(session):
        require(transition(db, task_id, "requesting", "requesting", session=session), "session_conflict")

    try:
        with tempfile.TemporaryDirectory(dir=state) as tmp:
            patch = runner.request(Path(tmp), spec, job, data, save_session)
    finally:
        if profile:
            with db:
                db.execute("""UPDATE account_usage SET pending=1
                              WHERE project=? AND config_hash=? AND name=?""",
                           (job["project"], job["config_hash"], profile["name"]))
    require(transition(db, task_id, "requesting", "verifying"), "lost_task")
    with tempfile.TemporaryDirectory(dir=state) as tmp:
        result = runner.verify(Path(tmp), job["path"], data, patch)
    transition(db, task_id, "verifying", "ready", result_sha256=result,
               patch_sha256=digest(patch), patch=patch)


def publication_allowed(db, job, device_hash, sha):
    grant = db.execute("""SELECT 1 FROM devices d JOIN publishers p ON p.device=d.name
                          WHERE d.token_hash=? AND d.project=? AND d.config_hash=?""",
                       (device_hash, job["project"], job["config_hash"])).fetchone()
    require(grant, "publisher_revoked")
    require(sha == job["patch_sha256"] and db.execute(
        "SELECT 1 FROM reviews WHERE task=? AND sha=? AND decision='approved'",
        (job["id"], sha)).fetchone(), "approval_required")


def publish(db, state, entry):
    from github_app import Repository
    task_id = entry["task"]
    job = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
    spec = runner.project(state, job["project"], job["path"])
    require(fingerprint(spec) == job["config_hash"] and spec.get("github_app", {}).get("draft_pr"),
            "project_changed")

    def authorized():
        publication_allowed(db, job, entry["device_hash"], entry["sha"])
        return artifact(db, task_id)

    patch = authorized()
    repo = Repository(spec)
    files, root, modes = repo.read(job["revision"], job["path"].split(","))
    require(runner.fingerprint(files) == job["source_sha256"], "source_changed")
    with tempfile.TemporaryDirectory(dir=state) as tmp:
        changes = runner.verified_changes(Path(tmp), files, patch)
    require(runner.fingerprint(changes) == job["result_sha256"], "result_changed")

    def before_write():
        with db:
            db.execute("BEGIN IMMEDIATE")
            require(runner.project(state, job["project"]) == spec, "project_changed")
            require(authorized() == patch, "patch_changed")
            require(db.execute("""UPDATE publications SET phase='publishing'
                                  WHERE task=? AND phase='pending'""", (task_id,)).rowcount, "lost_publication")

    number = repo.publish(job, changes, root, modes, before_write)
    with db:
        db.execute("UPDATE publications SET phase='created',number=? WHERE task=?", (number, task_id))


def next_task(db, state):
    entry = db.execute("SELECT * FROM publications WHERE phase='pending' ORDER BY rowid LIMIT 1").fetchone()
    if entry:
        try:
            publish(db, state, entry)
        except Exception as exc:
            reason = str(exc) if isinstance(exc, Rejected) else type(exc).__name__
            with db:
                db.execute("""UPDATE publications SET error=?,phase=CASE WHEN phase='publishing'
                              THEN 'uncertain' ELSE 'failed' END WHERE task=?""", (reason, entry["task"]))
        result = db.execute("SELECT task AS id,phase AS status,error AS reason,number FROM publications WHERE task=?",
                            (entry["task"],)).fetchone()
        return dict(result) if result else {"id": entry["task"], "status": "forgotten"}
    job = db.execute("""SELECT tasks.*,a.requested FROM tasks LEFT JOIN task_accounts a ON a.task=tasks.id
                        WHERE status='queued' ORDER BY tasks.rowid LIMIT 1""").fetchone()
    if not job:
        return None
    task_id = job["id"]
    if transition(db, task_id, "queued", "fetching"):
        try:
            process(db, state, job)
        except Exception as exc:
            # Provider diagnostics and exception text can contain account details or source.
            reason = str(exc) if isinstance(exc, Rejected) else type(exc).__name__
            phase = status(db, task_id, allow_forgotten=True)["status"]
            if phase in ("fetching", "requesting", "verifying"):
                end = "uncertain" if phase == "requesting" else "failed"
                transition(db, task_id, phase, end, reason=reason)
    # An operator can forget a cancelled job while the fetch is winding down.
    return status(db, task_id, allow_forgotten=True)


def emit(result, stream=sys.stdout):
    print(json.dumps(result, separators=(",", ":")), file=stream, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, default=DEFAULT_STATE)
    commands = parser.add_subparsers(dest="action", required=True)
    add = commands.add_parser("submit", help="Read a task instruction from standard input")
    add.add_argument("--account", default="", help="Pin to one project account, or omit for automatic selection")
    add.add_argument("--file", action="append", required=True)
    for field in ("project", "revision", "request-id"):
        add.add_argument("--" + field, required=True)
    for action in ("status", "cancel", "patch", "forget"):
        commands.add_parser(action).add_argument("id")
    commands.add_parser("accounts").add_argument("project")
    commands.add_parser("list")
    commands.add_parser("work").add_argument("--once", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    state = args.state.absolute()
    with closing(connect(state)) as db:
        if args.action == "submit":
            prompt = sys.stdin.buffer.read(MAX_INSTRUCTION + 1).decode()
            emit(submit(db, state, args.project, args.revision, runner.selection(args.file), prompt, args.request_id,
                        account=args.account))
        elif args.action == "accounts":
            spec = runner.project(state, args.project)
            require("accounts" in spec, "single_profile_project")
            emit(accounts.snapshot(db, (args.project, fingerprint(spec)), spec))
        elif args.action == "list":
            emit([dict(r) for r in db.execute(f"SELECT {PUBLIC} FROM tasks ORDER BY rowid DESC LIMIT 50")])
        elif args.action == "status":
            emit(status(db, args.id))
        elif args.action == "cancel":
            emit(cancel(db, args.id))
        elif args.action == "patch":
            sys.stdout.buffer.write(artifact(db, args.id))
        elif args.action == "forget":
            with db:
                deleted = db.execute("""DELETE FROM tasks WHERE id=?
                                        AND status IN ('ready','failed','cancelled','uncertain')
                                        AND NOT EXISTS (SELECT 1 FROM publications WHERE task=tasks.id
                                        AND phase IN ('pending','publishing'))""", (args.id,))
                require(deleted.rowcount == 1, "unknown_or_active_task")
            emit({"forgotten": args.id})
        elif args.action == "work":
            with worker_lock(state):
                recover(db)
                while True:
                    result = next_task(db, state)
                    if result or args.once:
                        emit(result or {"status": "idle"})
                    if args.once:
                        return 1 if result and result["status"] in ("failed", "uncertain") else 0
                    if not result:
                        accounts.refresh_one(db, state, fingerprint)
                        time.sleep(2)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Rejected, OSError, sqlite3.Error, ValueError, TypeError) as error:
        emit({"error": str(error) if isinstance(error, Rejected) else type(error).__name__}, sys.stderr)
        sys.exit(2)

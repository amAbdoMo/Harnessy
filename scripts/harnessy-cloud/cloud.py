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

import runner
from runner import Rejected, digest, require

DEFAULT_STATE = Path.home() / ".local" / "state" / "harnessy-cloud"
MAX_INSTRUCTION = 4096
PUBLIC = """id, project, path, revision, status, created, updated, session, reason,
            source_sha256, result_sha256, patch_sha256, length(patch) AS patch_bytes"""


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
    return db


def fingerprint(spec):
    return digest(json.dumps(spec, sort_keys=True).encode())


def status(db, task_id, *, allow_forgotten=False):
    row = db.execute(f"SELECT {PUBLIC} FROM tasks WHERE id=?", (task_id,)).fetchone()
    if row is None and allow_forgotten:
        return {"id": task_id, "status": "forgotten"}
    require(row, "unknown_task")
    return dict(row)


def submit(db, state, project, revision, path, instruction, request_id, *, expected_config=None):
    require(re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", project), "invalid_project")
    require(re.fullmatch(r"[a-f0-9]{40}", revision), "expected_full_commit")
    require(re.fullmatch(r"[a-zA-Z0-9_-]{1,96}", request_id), "invalid_request_id")
    require(0 < len(instruction.encode()) <= MAX_INSTRUCTION and instruction.strip()
            and "\x00" not in instruction, "invalid_instruction")
    spec = runner.project(state, project, path)
    require(expected_config is None or fingerprint(spec) == expected_config, "project_changed")
    params = (project, fingerprint(spec), path, revision, instruction)
    now = int(time.time())
    with db:
        db.execute("BEGIN IMMEDIATE")
        if expected_config is not None:
            require(db.execute("SELECT 1 FROM tasks WHERE request_id=?", (request_id,)).fetchone()
                    or db.execute("""SELECT count(*) FROM tasks WHERE status IN
                                  ('queued','fetching','requesting','verifying')""").fetchone()[0] < 8,
                    "queue_full")
        db.execute("""INSERT INTO tasks
            (id,request_id,project,config_hash,path,revision,instruction,status,created,updated)
            VALUES (?,?,?,?,?,?,?,'queued',?,?) ON CONFLICT(request_id) DO NOTHING""",
                   (uuid.uuid4().hex, request_id, *params, now, now))
        row = db.execute("""SELECT id,project,config_hash,path,revision,instruction
                            FROM tasks WHERE request_id=?""", (request_id,)).fetchone()
        require(row[1:] == params, "request_id_conflict")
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
    require(Path(spec["codex"]).is_file() and Path(spec["codex_home"]).is_dir(), "missing_provider")
    with tempfile.TemporaryDirectory(dir=state) as tmp:
        data = runner.fetch(Path(tmp), spec, job["revision"], job["path"])
    require(runner.project(state, job["project"], job["path"]) == spec, "project_changed")
    if not transition(db, task_id, "fetching", "requesting", source_sha256=digest(data)):
        return  # Cancellation won the dispatch race.

    def save_session(session):
        require(transition(db, task_id, "requesting", "requesting", session=session), "session_conflict")

    with tempfile.TemporaryDirectory(dir=state) as tmp:
        patch = runner.request(Path(tmp), spec, job, data, save_session)
    require(transition(db, task_id, "requesting", "verifying"), "lost_task")
    with tempfile.TemporaryDirectory(dir=state) as tmp:
        result = runner.verify(Path(tmp), job["path"], data, patch)
    transition(db, task_id, "verifying", "ready", result_sha256=result,
               patch_sha256=digest(patch), patch=patch)


def next_task(db, state):
    job = db.execute("SELECT * FROM tasks WHERE status='queued' ORDER BY rowid LIMIT 1").fetchone()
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
    for field in ("project", "revision", "file", "request-id"):
        add.add_argument("--" + field, required=True)
    for action in ("status", "cancel", "patch", "forget"):
        commands.add_parser(action).add_argument("id")
    commands.add_parser("list")
    commands.add_parser("work").add_argument("--once", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    state = args.state.absolute()
    with closing(connect(state)) as db:
        if args.action == "submit":
            prompt = sys.stdin.buffer.read(MAX_INSTRUCTION + 1).decode()
            emit(submit(db, state, args.project, args.revision, args.file, prompt, args.request_id))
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
                                        AND status IN ('ready','failed','cancelled','uncertain')""", (args.id,))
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
                        time.sleep(2)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Rejected, OSError, sqlite3.Error, ValueError, TypeError) as error:
        emit({"error": str(error) if isinstance(error, Rejected) else type(error).__name__}, sys.stderr)
        sys.exit(2)

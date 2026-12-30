"""Project-scoped Codex profiles. Only the serial worker contacts the provider."""

import json
import os
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import runner
from runner import Rejected, require

THRESHOLD = 95
REFRESH_SECONDS = 60
PROBE_TIMEOUT = 12


def read_limits(child):
    remaining = 1024 * 1024

    def rpc(index, method, params):
        nonlocal remaining
        request = dict(method=method, params=params)
        if index:
            request["id"] = index
        child.stdin.write(json.dumps(request).encode() + b"\n")
        child.stdin.flush()
        if not index:
            return
        while remaining > 0:
            line = child.stdout.readline(remaining + 1)
            require(line and len(line) <= remaining, "usage_unavailable")
            remaining -= len(line)
            message = json.loads(line)
            if message.get("id") == index:
                return message["result"]
        raise Rejected("usage_unavailable")

    rpc(1, "initialize", dict(clientInfo=dict(name="harnessy_cloud", version="1.0")))
    rpc(None, "initialized", {})
    account = rpc(2, "account/read", dict(refreshToken=False))["account"]
    require(account and account["type"] == "chatgpt", "sign_in_required")
    return rpc(3, "account/rateLimits/read", {})["rateLimits"]


def probe(state, codex, home):
    folder = Path(home)
    require(folder.is_dir() and not folder.is_symlink(), "missing_profile")
    if os.name == "posix":
        require(folder.stat().st_uid == os.getuid() and not folder.stat().st_mode & 0o077,
                "insecure_profile")
    with tempfile.TemporaryDirectory(dir=state) as tmp:
        env = dict(runner.environment(Path(tmp)), CODEX_HOME=home)
        with subprocess.Popen([codex, "app-server", "--listen", "stdio://"], cwd=tmp, env=env,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, start_new_session=os.name == "posix") as child:
            timer = threading.Timer(PROBE_TIMEOUT, runner.stop_process, (child,))
            timer.start()
            try:
                limits = read_limits(child)
            finally:
                timer.cancel()
                timer.join()
                child.stdin.close()
                try:
                    child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    runner.stop_process(child)
                    child.wait()
    return summarize(limits)


def summarize(limits):
    windows = []
    for key in ("primary", "secondary"):
        raw = limits.get(key)
        if raw is None:
            continue
        used, minutes, reset = raw["usedPercent"], raw.get("windowDurationMins"), raw.get("resetsAt")
        require(type(used) is int and 0 <= used <= 100
                and (minutes is None or type(minutes) is int and 0 < minutes <= 525600)
                and (reset is None or type(reset) is int and 0 < reset < 253402300800),
                "invalid_usage")
        windows.append(dict(used=used, minutes=minutes, reset=reset))
    require(windows, "usage_unavailable")
    blocked = bool(limits.get("rateLimitReachedType") or limits.get("spendControlReached"))
    return dict(windows=windows, available=not blocked and all(w["used"] < THRESHOLD for w in windows))


def init(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS task_accounts(
            task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
            requested TEXT NOT NULL, selected TEXT);
        CREATE TABLE IF NOT EXISTS account_usage(
            project TEXT NOT NULL, config_hash TEXT NOT NULL, name TEXT NOT NULL,
            checked INTEGER NOT NULL DEFAULT 0, snapshot TEXT, pending INTEGER NOT NULL,
            PRIMARY KEY(project,config_hash,name));
    """)


def snapshot(db, scope, spec):
    """Request bounded, asynchronous refreshes without spawning processes from HTTP handlers."""
    now = int(time.time())
    rows = []
    with db:
        for profile in spec["accounts"]:
            name = profile["name"]
            db.execute("""INSERT INTO account_usage(project,config_hash,name,pending) VALUES(?,?,?,1)
                          ON CONFLICT(project,config_hash,name) DO UPDATE SET pending=1
                          WHERE pending=0 AND checked<=?""", (*scope, name, now - REFRESH_SECONDS))
            row = db.execute("""SELECT * FROM account_usage
                                WHERE project=? AND config_hash=? AND name=?""", (*scope, name)).fetchone()
            info = json.loads(row["snapshot"]) if row["snapshot"] else {}
            rows.append(dict(name=name, checked=row["checked"], pending=bool(row["pending"]), **info))
    return dict(accounts=rows, threshold=THRESHOLD)


def measure(db, state, scope, spec, profile):
    try:
        info = probe(state, spec["codex"], profile["codex_home"])
    except (OSError, KeyError, TypeError, ValueError, AttributeError, RecursionError, Rejected):
        info = dict(available=False, windows=[])
    with db:
        db.execute("""INSERT OR REPLACE INTO account_usage
                      (project,config_hash,name,checked,snapshot,pending) VALUES(?,?,?,?,?,0)""",
                   (*scope, profile["name"], int(time.time()), json.dumps(info)))
    return info["available"]


def refresh_one(db, state, fingerprint):
    row = db.execute("SELECT * FROM account_usage WHERE pending=1 ORDER BY checked,rowid LIMIT 1").fetchone()
    if not row:
        return
    scope = (row["project"], row["config_hash"])
    try:
        spec = runner.project(state, row["project"])
        if fingerprint(spec) == row["config_hash"]:
            for profile in spec["accounts"]:
                if profile["name"] == row["name"]:
                    measure(db, state, scope, spec, profile)
                    return
    except (OSError, ValueError, KeyError, Rejected):
        pass
    with db:
        db.execute("DELETE FROM account_usage WHERE project=? AND config_hash=?", scope)


def choose(db, state, job, spec):
    scope = (job["project"], job["config_hash"])
    for profile in spec["accounts"]:
        if job["requested"] and job["requested"] != profile["name"]:
            continue
        if measure(db, state, scope, spec, profile):
            return profile
    raise Rejected("account_unavailable" if job["requested"] else "no_available_account")

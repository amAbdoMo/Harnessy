"""Exercise the private CLI with disposable Git objects and a credential-free Codex substitute."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import cloud
import gateway
import runner

FILE = "lib/hello.js"
SOURCE = b"// Greeting\nconst greeting = 'hello';\n// End\n"
DIFF = (b"--- a/lib/hello.js\n+++ b/lib/hello.js\n@@ -1,3 +1,3 @@\n"
        b" // Greeting\n-const greeting = 'hello';\n+const greeting = 'welcome';\n // End\n")
SESSION = "42dac956-6807-4e8c-8b1e-a14979d47c5e"
HERE = Path(__file__).resolve().parent

# Only the transport URL and executable are local substitutes. Exercise the actual
# subprocess, Git object, JSONL, SQLite, CLI and patch handling paths.
WORKER = """
import os, sys
import cloud, runner
command = runner.command
def local(argv, cwd, env, stage, *args, **kwargs):
    if stage == 'fetch':
        assert env['GIT_ALLOW_PROTOCOL']=='ssh'
        assert 'StrictHostKeyChecking=yes' in env['GIT_SSH_COMMAND']
        env = dict(env, GIT_ALLOW_PROTOCOL='file')
        if argv[-1] == 'ssh://git@github.com/test/gallery.git':
            argv[-1] = os.environ['FIXTURE_REPO']
    if stage == 'cloud':
        argv = [sys.executable, '-I', *argv]
    return command(argv, cwd, env, stage, *args, **kwargs)
runner.command = local
sys.exit(cloud.main())
"""
PROVIDER = """
import sys, os, json
from pathlib import Path
assert sys.argv[1:]==['exec','--cloud','--json','--ignore-user-config','--skip-git-repo-check','-']
assert not {'GH_TOKEN','SSH_AUTH_SOCK','FIXTURE_REPO','OPENAI_API_KEY'} & os.environ.keys()
assert not list(Path.cwd().glob('**/*.js'))
payload = sys.stdin.read()
fields = json.loads(payload.splitlines()[-1])
assert fields['source'].encode()==SOURCE
marker = 'HARNESSY-'+payload.split('HARNESSY-',1)[1][:32]
home = Path(os.environ['CODEX_HOME'])
with (home/'calls').open('a') as f:
    print('call',file=f)
print(json.dumps(dict(type='thread.started',thread_id=SESSION)))
print(json.dumps(dict(type='turn.started')))
if fields['task']=='exit':
    print('private provider diagnostic',file=sys.stderr)
    sys.exit(1)
if fields['task']=='wrong':
    DIFF=DIFF.replace(b'hello.js',b'other.js')
print(json.dumps(dict(type='item.completed',item=dict(type='agent_message',phase='final_answer',
                      text=marker+'\\n'+DIFF.decode()))))
print(json.dumps(dict(type='turn.completed')))
"""


class QueueTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.state = self.base / "state"
        self.db = cloud.connect(self.state)
        self.addCleanup(self.db.close)
        self.repo = self.base / "remote"
        self.repo.mkdir()
        env = runner.git_env(self.repo)

        def git(*args):
            return subprocess.run(["git", "-c", "core.autocrlf=false", "-c", "core.hooksPath=" + os.devnull,
                                   *args], cwd=self.repo, env=env, capture_output=True, check=True).stdout

        git("init", "--template=")
        git("config", "uploadpack.allowFilter", "true")
        (self.repo / "lib").mkdir()
        (self.repo / FILE).write_bytes(SOURCE)
        git("add", FILE)
        git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture")
        self.rev = git("rev-parse", "HEAD").decode().strip()
        self.git = git
        self.home = self.base / "account"
        self.home.mkdir()
        self.provider = self.base / "provider.py"
        self.provider.write_text(f"SOURCE={SOURCE!r}\nSESSION={SESSION!r}\nDIFF={DIFF!r}\n" + PROVIDER)
        self.key = self.base / "dummy-key"
        self.key.touch(mode=0o600)
        self.spec = dict(repository="test/gallery", files=[FILE], deploy_key=str(self.key),
                         known_hosts=str(self.key), codex=str(self.provider), codex_home=str(self.home))
        self.config = self.state / "projects.json"
        self.config.write_text(json.dumps({"gallery": self.spec}))

    def cli(self, *args, data=b"", code=0):
        entry = ["-c", WORKER] if args[0] == "work" else [str(HERE / "cloud.py")]
        env = dict(os.environ, FIXTURE_REPO=self.repo.as_uri(), GH_TOKEN="fake", SSH_AUTH_SOCK="fake",
                   OPENAI_API_KEY="fake")
        result = subprocess.run([sys.executable, "-B", *entry, "--state", str(self.state), *args],
                                input=data, cwd=HERE, env=env, capture_output=True, timeout=40)
        self.assertEqual(result.returncode, code, (result.stdout, result.stderr))
        if code == 2:
            self.assertEqual(result.stdout, b"")
            return json.loads(result.stderr)
        return result.stdout if args[0] == "patch" else json.loads(result.stdout)

    def submit(self, request="one", text="Change greeting"):
        return cloud.submit(self.db, self.state, "gallery", self.rev, FILE, text, request)["id"]

    def test_phone_submit_worker_desktop_approval_and_forget(self):
        db = gateway.connect(self.state)
        self.addCleanup(db.close)
        phone = "Bearer " + gateway.grant(db, self.state, "gallery", "phone")
        desktop = "Bearer " + gateway.grant(db, self.state, "gallery", "desktop")

        def send(grant, action, **fields):
            return gateway.dispatch(db, self.state, grant, dict(action=action, **fields))

        with patch.object(runner, "ssh_env", return_value=dict(runner.git_env(self.repo),
                                                              GIT_ALLOW_PROTOCOL="file")), \
                patch.object(runner, "remote", return_value=self.repo.as_uri()):
            self.assertEqual(send(phone, "head")["revision"], self.rev)
        task = send(phone, "submit", revision=self.rev, request="d"*32, path=FILE, instruction="greet")
        self.assertEqual(send(desktop, "sync")["tasks"][0]["status"], "queued")
        self.assertEqual(self.cli("work", "--once")["status"], "ready")
        preview = send(desktop, "preview", **task)
        self.assertEqual(preview["patch"].encode(), DIFF)
        send(desktop, "review", sha=runner.digest(DIFF), decision="approved", **task)
        self.assertEqual(send(phone, "sync")["tasks"][0]["decision"], "approved")
        self.assertEqual((self.repo / FILE).read_bytes(), SOURCE)
        self.cli("forget", task["id"])
        self.assertEqual(db.execute("SELECT COUNT(*) FROM reviews").fetchone()[0], 0)

    def test_multiple_files_share_one_pinned_fetch(self):
        other = "lib/second.js"
        (self.repo / other).write_bytes(SOURCE)
        self.git("add", other)
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                 "commit", "-m", "two files")
        rev = self.git("rev-parse", "HEAD").decode().strip()
        self.spec["files"].append(other)
        self.config.write_text(json.dumps({"gallery": self.spec}))
        task = self.cli("submit", "--project", "gallery", "--revision", rev, "--file", FILE,
                        "--file", other, "--request-id", "both", data=b"change both")
        self.assertEqual(task["path"], FILE + "," + other)
        combined = DIFF + DIFF.replace(FILE.encode(), other.encode())
        script = PROVIDER.replace("fields['source'].encode()==SOURCE",
                                  "fields['files']=={p:SOURCE.decode() for p in ('lib/hello.js','lib/second.js')}")
        self.provider.write_text(f"SOURCE={SOURCE!r}\nSESSION={SESSION!r}\nDIFF={combined!r}\n" + script)
        self.assertEqual(self.cli("work", "--once")["status"], "ready")
        self.assertEqual(self.cli("patch", task["id"]), combined)
        self.assertEqual((self.home / "calls").read_text().splitlines(), ["call"])

    def test_cli_delivers_only_reversible_patch(self):
        args = ["submit", "--project", "gallery", "--revision", self.rev, "--file", FILE, "--request-id", "r1"]
        task = self.cli(*args, data=b"private instruction")
        self.assertNotIn("private instruction", str(task))
        self.assertEqual(task, self.cli(*args, data=b"private instruction"))
        self.assertEqual(self.cli(*args, data=b"different", code=2)["error"], "request_id_conflict")
        self.assertEqual(self.cli("list"), [task])
        self.assertEqual(self.cli("work", "--once")["status"], "ready")
        result = self.cli("status", task["id"])
        self.assertEqual(result["session"], SESSION)
        self.assertEqual(result["source_sha256"], runner.digest(SOURCE))
        self.assertEqual(result["result_sha256"], runner.digest(SOURCE.replace(b"hello", b"welcome")))
        self.assertEqual(self.cli("patch", task["id"]), DIFF)
        self.assertEqual(self.cli("work", "--once"), {"status": "idle"})
        self.assertEqual((self.home / "calls").read_text().splitlines(), ["call"])
        self.assertEqual((self.repo / FILE).read_bytes(), SOURCE)
        self.assertFalse(any(f.is_dir() for f in self.state.iterdir()))
        with self.db:
            self.db.execute("UPDATE tasks SET patch=?", (b"damaged",))
        self.assertEqual(self.cli("patch", task["id"], code=2)["error"], "no_verified_patch")
        self.cli("forget", task["id"])
        self.assertEqual(self.cli("list"), [])

    def test_failed_dispatch_is_never_replayed(self):
        task = self.submit(text="exit")
        result = self.cli("work", "--once", code=1)
        self.assertEqual(result["status"], "uncertain")
        self.assertEqual(result["session"], SESSION)
        self.assertEqual(self.cli("cancel", task, code=2)["error"], "cannot_cancel_after_dispatch_or_completion")
        self.assertNotIn("private provider diagnostic", str(result))
        self.assertEqual(self.cli("work", "--once"), {"status": "idle"})
        self.assertEqual((self.home / "calls").read_text().splitlines(), ["call"])
        self.cli("patch", task, code=2)

    def test_wrong_target_is_withheld(self):
        task = self.submit(text="wrong")
        result = self.cli("work", "--once", code=1)
        self.assertEqual((result["status"], result["reason"]), ("failed", "wrong_target"))
        self.cli("patch", task, code=2)

    def test_cancellation_prevents_dispatch(self):
        task = self.submit()
        self.assertEqual(self.cli("cancel", task)["status"], "cancelled")
        other = self.submit("other")

        def cancel_fetch(*args):
            cloud.cancel(self.db, other)
            return {FILE: SOURCE}

        with patch.object(runner, "fetch", side_effect=cancel_fetch), patch.object(runner, "request") as request:
            self.assertEqual(cloud.next_task(self.db, self.state)["status"], "cancelled")
            request.assert_not_called()

    def test_worker_ownership_and_recovery(self):
        with cloud.worker_lock(self.state):
            with self.assertRaisesRegex(runner.Rejected, "worker_lock"):
                with cloud.worker_lock(self.state):
                    self.fail("second worker")
        for phase in ("requesting", "fetching", "verifying"):
            task = self.submit(phase)
            cloud.transition(self.db, task, "queued", phase)
            cloud.recover(self.db)
            self.assertEqual(cloud.status(self.db, task)["status"],
                             "uncertain" if phase == "requesting" else "failed")
        self.assertIsNone(cloud.next_task(self.db, self.state))

    def test_forgetting_a_cancelled_fetch_keeps_the_worker_alive(self):
        task = self.submit()

        def interrupt(*args):
            self.cli("cancel", task)
            self.cli("forget", task)
            raise runner.Rejected("fetch_timeout")

        with patch.object(runner, "fetch", side_effect=interrupt):
            self.assertEqual(cloud.next_task(self.db, self.state)["status"], "forgotten")
        self.assertEqual(self.cli("list"), [])

    def test_revoking_file_during_fetch_stops_dispatch(self):
        self.submit()

        def revoke(*args):
            self.spec["files"] = []
            self.config.write_text(json.dumps({"gallery": self.spec}))
            return SOURCE

        with patch.object(runner, "fetch", side_effect=revoke), patch.object(runner, "request") as request:
            self.assertEqual(cloud.next_task(self.db, self.state)["reason"], "file_not_allowed")
            request.assert_not_called()

    def test_fetch_rejects_symlinks_and_large_blobs_before_dispatch(self):
        for mode, data, reason in (("120000", b"../other", "missing_or_nonregular_file"),
                                   ("100644", b"x" * runner.MAX_SOURCE + b"\n", "source_size")):
            (self.repo / FILE).write_bytes(data)
            blob = self.git("hash-object", "-w", FILE).decode().strip()
            self.git("update-index", "--cacheinfo", mode, blob, FILE)
            self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                     "commit", "-m", "fixture")
            self.rev = self.git("rev-parse", "HEAD").decode().strip()
            self.submit(mode)
            result = self.cli("work", "--once", code=1)
            self.assertEqual((result["status"], result["reason"]), ("failed", reason))
        self.assertFalse((self.home / "calls").exists())

    def test_interruption_preserves_session_without_redispatch(self):
        task = self.submit()

        def interrupt(work, spec, job, data, record_session):
            record_session(SESSION)
            with self.assertRaisesRegex(runner.Rejected, "cannot_cancel"):
                cloud.cancel(self.db, task)
            raise KeyboardInterrupt()

        with patch.object(runner, "fetch", return_value={FILE: SOURCE}), patch.object(runner, "request", interrupt):
            with self.assertRaises(KeyboardInterrupt):
                cloud.next_task(self.db, self.state)
        self.assertEqual(self.cli("work", "--once"), {"status": "idle"})
        result = self.cli("status", task)
        self.assertEqual((result["status"], result["session"]), ("uncertain", SESSION))

    def test_project_and_revision_cannot_be_redirected(self):
        for rev, path in (("main", FILE), (self.rev, "../other"), (self.rev, ".env")):
            with self.assertRaises(runner.Rejected):
                cloud.submit(self.db, self.state, "gallery", rev, path, "change", "one")
        self.submit()
        self.spec["repository"] = "other/repo"
        self.config.write_text(json.dumps({"gallery": self.spec}))
        self.assertEqual(cloud.next_task(self.db, self.state)["reason"], "project_changed")
        self.assertFalse((self.home / "calls").exists())


class ValidationTest(unittest.TestCase):
    def test_malformed_turns_never_deliver_a_patch(self):
        start = dict(type="thread.started", thread_id=SESSION)
        turn = dict(type="turn.started")
        final = dict(type="item.completed", item=dict(type="agent_message", phase="final_answer",
                                                       text="expected\n" + DIFF.decode()))
        done = dict(type="turn.completed")
        tool = dict(type="item.completed", item=dict(type="command_execution"))
        for events in ([start, turn, final], [start, turn, final, final, done],
                       [start, turn, tool, final, done],
                       [start, turn, final, dict(type="turn.failed")],
                       [start, turn, final, done, start], [start, turn, done]):
            with self.assertRaises(runner.Rejected):
                runner.parse_turn(b"\n".join(json.dumps(e).encode() for e in events), "expected")
        with self.assertRaisesRegex(runner.Rejected, "response_mismatch"):
            runner.parse_turn(b"\n".join(json.dumps(e).encode() for e in [start, turn, final, done]), "old")

    def test_unsafe_or_broken_diffs_are_rejected(self):
        for diff in (DIFF + DIFF, DIFF.replace(b"hello.js", b"../escape"),
                     DIFF.replace(b"welcome';", b"welcome;"), DIFF.replace(b"hello';", b"other';"),
                     DIFF + b"diff --git a/x b/y\n", DIFF.replace(b"welcome", b"hello"),
                     b"x" * (runner.MAX_PATCH + 1)):
            with tempfile.TemporaryDirectory() as tmp, self.assertRaises(runner.Rejected):
                runner.verify(Path(tmp), FILE, SOURCE, diff)

    def test_commands_have_output_and_time_limits(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            for code, reason in (("print('x'*100)", "oversize"), ("import time; time.sleep(60)", "timeout")):
                with self.assertRaisesRegex(runner.Rejected, reason):
                    runner.command([sys.executable, "-c", code], work, runner.environment(work),
                                   "test", timeout=1, limit=10)


if __name__ == "__main__":
    unittest.main()

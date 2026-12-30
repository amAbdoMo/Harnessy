"""Real loopback transport, test-only credentials and a disposable SQLite queue."""

import http.client
import json
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import cloud
import gateway
import runner


class GatewayTest(unittest.TestCase):
    def setUp(self):
        private = tempfile.TemporaryDirectory()
        self.addCleanup(private.cleanup)
        self.state = Path(private.name)
        self.spec = dict(repository="demo/gallery", files=["test.js"], deploy_key=private.name,
                         known_hosts=private.name, codex=private.name, codex_home=private.name)
        self.config = self.state / "projects.json"
        self.config.write_text(json.dumps(dict(gallery=self.spec, second=self.spec)))
        self.config.chmod(0o600)
        self.db = gateway.connect(self.state)
        self.addCleanup(self.db.close)
        self.token = gateway.grant(self.db, self.state, "gallery", "desktop")
        self.phone = gateway.grant(self.db, self.state, "gallery", "phone")
        self.other = gateway.grant(self.db, self.state, "second", "other")
        self.server = gateway.Server(self.state, 0)
        thread = threading.Thread(target=self.server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def call(self, action, token=None, status=200, origin=gateway.DESKTOP, **fields):
        headers = {"Authorization": "Bearer " + (token or self.token), "Content-Type": "application/json"}
        if origin:
            headers["Origin"] = origin
        with gateway.closing(http.client.HTTPConnection(*self.server.server_address, timeout=5)) as connection:
            connection.request("POST", gateway.ROUTE, json.dumps(dict(action=action, **fields)), headers)
            response = connection.getresponse()
            data = response.read()
            self.assertEqual(status, response.status, data)
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertEqual(response.getheader("Connection"), "close")
            self.assertNotIn(self.token.encode(), data)
            self.assertNotIn(b"deploy_key", data)
            return json.loads(data)

    def test_auth_and_scope(self):
        with gateway.closing(http.client.HTTPConnection(*self.server.server_address, timeout=5)) as conn:
            conn.request("OPTIONS", gateway.ROUTE, headers={"Origin": gateway.DESKTOP})
            self.assertEqual(conn.getresponse().getheader("Access-Control-Allow-Origin"), gateway.DESKTOP)
        self.call("sync", origin="null", status=400)
        self.call("sync", token="wrong", status=401)
        self.call("sync", origin="https://unknown.example", status=400)
        self.call("sync", project="second", status=400)
        self.call("forget", status=400)
        self.assertEqual(self.call("sync", origin=None)["files"], ["test.js"])
        with self.db:
            self.db.execute("DELETE FROM devices WHERE name='phone'")
        self.call("sync", token=self.phone, status=401)
        self.spec["repository"] = "new/gallery"
        self.config.write_text(json.dumps(dict(gallery=self.spec)))
        self.assertEqual(self.call("sync", status=400)["error"], "project_changed")

    def test_operator_grants_are_private_and_revocable(self):
        def cli(*args, code=0):
            run = subprocess.run([sys.executable, "-B", gateway.__file__, "--state", str(self.state), *args],
                                 text=True, capture_output=True, timeout=10)
            self.assertEqual(run.returncode, code)
            return run.stdout.strip()

        token = cli("grant", "tablet", "gallery")
        self.assertEqual(self.call("sync", token=token)["repository"], "demo/gallery")
        self.assertNotIn(token, cli("devices"))
        self.assertNotIn(token.encode(), (self.state / "queue.sqlite").read_bytes())
        self.assertEqual(cli("grant", "tablet", "second", code=2), "")
        cli("revoke", "tablet")
        self.call("sync", token=token, status=401)
        self.assertNotEqual(cli("grant", "tablet", "second"), token)
        self.call("sync", token=token, status=401)

    def test_remote_failure_and_pinned_submission(self):
        with patch.object(runner, "head", side_effect=runner.Rejected("sensitive diagnostic")):
            self.assertEqual(self.call("head", status=400)["error"], "github_unavailable")
        args = dict(request="a"*32, instruction="Fix it", revision="b"*40, path="test.js")
        self.call("submit", status=400, **args)
        with patch.object(runner, "head", return_value=args["revision"]):
            self.call("head")
        self.call("submit", status=400, **dict(args, path=".env"))
        job = self.call("submit", **args)
        with self.db:
            self.db.execute("UPDATE devices SET resolved=0")
        self.assertEqual(self.call("submit", status=400, **dict(args, request="c"*32))["error"],
                         "refresh_revision")
        self.assertEqual(job, self.call("submit", **args))
        self.call("submit", status=400, **dict(args, instruction="Something else"))
        self.assertEqual(self.call("sync", token=self.other)["tasks"], [])
        self.call("cancel", token=self.other, status=400, **job)
        self.call("preview", status=400, **job)
        self.call("cancel", token=self.phone, **job)
        self.assertEqual(self.call("sync")["tasks"][0]["status"], "cancelled")

    def test_git_head_and_admission_limits(self):
        revision = "a" * 40
        with patch.object(runner, "ssh_env", return_value={}), patch.object(
                runner, "command", return_value=(revision + "\tHEAD\n").encode()) as command:
            self.assertEqual(self.call("head")["revision"], revision)
            self.assertEqual(command.call_args.args[0], ["git", "ls-remote", "--exit-code",
                                                         "ssh://git@github.com/demo/gallery.git", "HEAD"])
            command.return_value = b"bad"
            self.call("head", status=400)
        for i in range(9):
            args = dict(request=str(i)*32, revision=revision, path="test.js", instruction="fix")
            self.call("submit", status=400 if i == 8 else 200, **args)
        self.assertEqual(len(self.call("sync")["tasks"]), 8)
        self.call("submit", **dict(args, request="0"*32))

    def test_review_digest_and_conflicting_device(self):
        for decision in ("approved", "rejected"):
            tid = cloud.submit(self.db, self.state, "gallery", "e"*40, "test.js", "fix", decision)["id"]
            sha = runner.digest(b"diff")
            cloud.transition(self.db, tid, "queued", "ready", patch=b"diff", patch_sha256=sha)
            self.assertEqual(self.call("preview", id=tid)["patch"], "diff")
            self.call("preview", token=self.other, id=tid, status=400)
            self.call("review", id=tid, sha="old", decision=decision, status=400)
            self.call("review", id=tid, sha=sha, decision=decision)
            self.call("review", token=self.phone, id=tid, sha=sha, decision=decision, status=400)
            self.assertEqual(self.call("sync", token=self.phone)["tasks"][0]["decision"], decision)
            with self.db:
                self.db.execute("UPDATE tasks SET patch=? WHERE id=?", (b"bad", tid))
            self.call("preview", id=tid, status=400)

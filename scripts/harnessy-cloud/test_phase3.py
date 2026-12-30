"""Exercise the real worker and patch checks with a private in-memory GitHub API substitute."""

import base64
import json
import os
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import accounts
import cloud
import gateway
import github_app
import runner
from test_cloud import DIFF, FILE, SOURCE, SESSION

OTHER = "lib/second.js"
BOTH = DIFF + DIFF.replace(FILE.encode(), OTHER.encode())
REV = "a" * 40


class PhaseThree(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.db = gateway.connect(self.state)
        self.addCleanup(self.db.close)
        self.spec = dict(repository="test/gallery", files=[FILE, OTHER], codex=sys.executable,
                         codex_home=tmp.name, github_app=dict(client_id="Iv1test",
                         installation_id=12, repository_id=17, private_key=str(self.state/"app.pem"), draft_pr=True))
        self.config = self.state / "projects.json"
        self.config.write_text(json.dumps({"gallery": self.spec}))
        self.token = gateway.grant(self.db, self.state, "gallery", "phone", publish=True)
        self.limited = gateway.grant(self.db, self.state, "gallery", "desktop")
        self.calls = []
        self.head = REV
        self.failure = ""
        self.mode = "100755"
        self.replace(github_app, "installation", lambda app, write: "write" if write else "read")
        self.replace(github_app, "api", self.github)

    def replace(self, obj, name, val):
        stub = patch.object(obj, name, val)
        stub.start()
        self.addCleanup(stub.stop)

    def send(self, action, token=None, **fields):
        return gateway.dispatch(self.db, self.state, "Bearer " + (token or self.token),
                                dict(action=action, **fields))

    def github(self, token, path, body=None):
        self.assertTrue(path.startswith("/repos/test/gallery"))
        suffix = path[len("/repos/test/gallery"):]
        self.assertEqual(token, "write" if body else "read")
        if body:
            self.calls.append((suffix, body))
        if self.failure == suffix and suffix:
            raise OSError("sensitive response")
        if not suffix:
            return dict(default_branch="main", id=17, full_name="test/gallery")
        if suffix == "/git/ref/heads/main":
            return dict(ref="refs/heads/main", object=dict(type="commit", sha=self.head))
        if suffix == "/git/commits/" + REV:
            return dict(sha=REV, tree=dict(sha="b"*40))
        if suffix == "/git/trees/" + "b"*40:
            return dict(sha="b"*40, truncated=False, tree=[dict(path="lib", type="tree", sha="c"*40)])
        if suffix == "/git/trees/" + "c"*40:
            return dict(sha="c"*40, truncated=False, tree=[
                dict(path=Path(p).name, mode=self.mode, type="blob", sha="d"*40, size=len(SOURCE))
                for p in [FILE, OTHER]])
        if suffix == "/git/blobs/" + "d"*40:
            return dict(sha="d"*40, content=base64.b64encode(SOURCE).decode(), encoding="base64")
        if suffix == "/git/trees":
            return dict(sha="e"*40)
        if suffix == "/git/commits":
            return dict(sha="f"*40)
        if suffix == "/git/refs":
            return dict(ref=body["ref"], object=dict(sha="f"*40))
        if suffix == "/pulls":
            return dict(draft=True, head=dict(sha="f"*40), base=dict(sha=REV), number=42)
        self.fail(suffix)

    def prepare(self):
        self.assertEqual(self.send("head")["revision"], REV)
        fields = dict(paths=[FILE, OTHER], revision=REV, request="1"*32, instruction="Change both")
        task = self.send("submit", **fields)
        self.assertEqual(self.send("submit", **fields), task)

        command = runner.command

        def respond(argv, cwd, env, stage, data=b"", timeout=45, on_start=None):
            if stage != "cloud":
                return command(argv, cwd, env, stage, data, timeout)
            self.assertNotIn("app.pem", data.decode())
            self.assertEqual(json.loads(data.splitlines()[-1])["files"], {FILE: SOURCE.decode(), OTHER: SOURCE.decode()})
            events = [dict(type="thread.started", thread_id=SESSION), dict(type="turn.started"),
                      dict(type="item.completed", item=dict(type="agent_message", phase="final_answer",
                           text="HARNESSY-" + task["id"] + "\n" + BOTH.decode())), dict(type="turn.completed")]
            on_start(json.dumps(events[0]))
            return b"\n".join(json.dumps(x).encode() for x in events)
        with patch.object(runner, "command", respond):
            job = self.work()
            self.assertEqual(job["status"], "ready", job)
        self.assertEqual(self.send("preview", **task)["patch"], BOTH.decode())
        return dict(**task, sha=runner.digest(BOTH))

    def work(self):
        return cloud.next_task(self.db, self.state)

    def approved(self):
        task = self.prepare()
        self.send("review", decision="approved", **task)
        self.send("publish", **task)
        return task

    def test_draft_is_separate_scoped_and_idempotent(self):
        self.assertFalse(self.send("sync", self.limited)["can_publish"])
        task = self.prepare()
        with self.assertRaisesRegex(runner.Rejected, "approval_required"):
            self.send("publish", **task)
        self.send("review", decision="approved", **task)
        self.assertIsNone(self.work())
        with self.assertRaisesRegex(runner.Rejected, "publisher_revoked"):
            self.send("publish", self.limited, **task)
        with self.assertRaisesRegex(runner.Rejected, "invalid_review"):
            self.send("publish", **dict(task, sha="bad"))
        self.send("publish", **task)
        self.send("publish", **task)
        self.assertEqual(self.work()["status"], "created")
        self.send("publish", **task)
        self.assertIsNone(self.work())
        self.assertEqual([p for p, _ in self.calls], ["/git/trees", "/git/commits", "/git/refs", "/pulls"])
        tree, commit, ref, pr = [req for _, req in self.calls]
        self.assertEqual(tree["base_tree"], "b"*40)
        self.assertEqual([f["path"] for f in tree["tree"]], [FILE, OTHER])
        self.assertTrue(all(f["mode"] == self.mode and "welcome" in f["content"] for f in tree["tree"]))
        self.assertEqual(commit["parents"], [REV])
        self.assertEqual(ref["ref"], "refs/heads/harnessy/" + task["id"])
        self.assertTrue(pr["draft"])
        self.assertEqual(pr["base"], "main")
        self.assertEqual(self.send("sync", self.limited)["tasks"][0]["pr_number"], 42)

    def test_approved_multi_account_job_publishes_without_running_codex_again(self):
        del self.spec["codex_home"]
        self.spec["accounts"] = [
            dict(name="primary", codex_home=str(self.state/"first")),
            dict(name="backup", codex_home=str(self.state/"second")),
        ]
        self.config.write_text(json.dumps({"gallery": self.spec}))
        self.token = gateway.grant(self.db, self.state, "gallery", "pilot", publish=True)
        with patch.object(accounts, "probe", side_effect=[
            accounts.summarize(dict(primary=dict(usedPercent=95))),
            accounts.summarize(dict(primary=dict(usedPercent=25))),
        ]) as probe:
            task = self.approved()
            self.assertEqual(self.send("sync")["tasks"][0]["account"], "backup")
            self.assertEqual(self.work()["status"], "created")
            self.assertEqual(probe.call_count, 2)
        self.assertEqual(self.calls[-1][1]["body"], "Reviewed patch SHA-256: " + task["sha"])
        self.assertEqual(self.send("sync")["tasks"][0]["pr_number"], 42)

    def test_refuse_stale_or_revoked_before_writing(self):
        task = self.approved()
        self.head = "c"*40
        self.assertEqual(self.work()["reason"], "base_changed")
        self.head = REV
        self.send("publish", **task)
        with self.db:
            self.db.execute("DELETE FROM devices WHERE name='phone'")
        self.assertEqual(self.work()["reason"], "publisher_revoked")
        self.assertEqual(self.calls, [])

    def test_unknown_write_is_not_replayed(self):
        task = self.approved()
        self.failure = "/pulls"
        self.assertEqual(self.work()["status"], "uncertain")
        self.send("publish", **task)
        self.assertIsNone(self.work())
        self.assertEqual(len(self.calls), 4)
        with self.db:
            self.db.execute("UPDATE publications SET phase='publishing'")
        cloud.recover(self.db)
        self.assertEqual(self.send("sync")["tasks"][0]["publication"], "uncertain")
        self.assertIsNone(self.work())

    def test_invalid_file_sets_and_nonregular_entries(self):
        self.send("head")
        for paths in ([], [FILE, FILE], [FILE, "lib/hidden.js"], [FILE, 1], [FILE + "," + OTHER],
                      ["a"+str(i) for i in range(9)]):
            with self.assertRaises(runner.Rejected):
                self.send("submit", paths=paths, revision=REV, request="1"*32, instruction="a")
        self.mode = "120000"
        with self.assertRaisesRegex(runner.Rejected, "nonregular"):
            runner.fetch(self.state, self.spec, REV, FILE)
        with self.assertRaisesRegex(runner.Rejected, "source_size"):
            runner.checked_sources({FILE: b"x"*runner.MAX_SOURCE+b"\n", OTHER: SOURCE})
        with self.assertRaisesRegex(runner.Rejected, "wrong_target"):
            runner.verified_changes(self.state, {FILE: SOURCE}, BOTH)

    def test_invitation_single_use_expiry_and_revocation(self):
        invite = gateway.grant(self.db, self.state, "gallery", "new", invite=True)
        with self.assertRaises(runner.Rejected):
            self.send("sync", invite)

        def attempt(_):
            with gateway.closing(gateway.connect(self.state)) as db:
                try:
                    return gateway.redeem(db, self.state, "Bearer " + invite)["token"]
                except runner.Rejected:
                    return None
        with ThreadPoolExecutor(2) as workers:
            winners = list(filter(None, workers.map(attempt, range(2))))
        self.assertEqual(len(winners), 1)
        self.assertFalse(self.send("sync", winners[0])["can_publish"])
        with patch.object(gateway.time, "time", return_value=1):
            old = gateway.grant(self.db, self.state, "gallery", "old", invite=True)
        with self.assertRaisesRegex(runner.Rejected, "unauthorized"):
            self.send("redeem", old)
        fresh = gateway.grant(self.db, self.state, "gallery", "old", invite=True)
        self.assertNotIn(fresh.encode(), (self.state/"queue.sqlite").read_bytes())
        with self.db:
            self.db.execute("DELETE FROM devices WHERE name='old'")
        with self.assertRaises(runner.Rejected):
            self.send("redeem", fresh)

    def test_cli_invite_and_redemption(self):
        proc = subprocess.run([sys.executable, "-B", gateway.__file__, "--state", str(self.state),
                               "invite", "new", "gallery", "https://test.example", "--publish"],
                              capture_output=True, env=dict(os.environ, PYTHONIOENCODING="utf-8"), timeout=10)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        token = proc.stdout.decode().splitlines()[-1].split()[1]
        self.assertTrue(self.send("sync", self.send("redeem", token)["token"])["can_publish"])


class AppTokenTest(unittest.TestCase):
    def test_signed_installation_grants_limit_permissions_and_repository(self):
        import jwt
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.hazmat.primitives import serialization
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        with tempfile.TemporaryDirectory() as tmp:
            pem = Path(tmp)/"key.pem"
            pem.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                              serialization.NoEncryption()))
            pem.chmod(0o600)
            app = dict(private_key=str(pem), installation_id=7, client_id="Iv1test",
                       draft_pr=True, repository_id=123)
            for write in (False, True):
                perms = {"contents": "write", "pull_requests": "write"} if write else {"contents": "read"}
                response = dict(repositories=[{"id": 123}], permissions=perms, token="fake")
                with patch.object(github_app, "api", return_value=response) as api:
                    self.assertEqual(github_app.installation(app, write), "fake")
                    signed, path, body = api.call_args.args
                    self.assertEqual(jwt.decode(signed, key.public_key(), algorithms=["RS256"])["iss"], "Iv1test")
                    self.assertEqual(path, "/app/installations/7/access_tokens")
                    self.assertEqual(body, dict(repository_ids=[123], permissions=perms))
                    response["repositories"].append({"id": 124})
                    with self.assertRaisesRegex(runner.Rejected, "unexpected_app_grant"):
                        github_app.installation(app, write)

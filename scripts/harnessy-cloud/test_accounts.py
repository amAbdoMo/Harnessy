"""Use disposable profiles and a real stdio exchange without account credentials."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import accounts
import cloud
import gateway
import runner
from test_cloud import FILE, SOURCE, PROVIDER, DIFF, SESSION

REV = "a"*40
SERVER = """
import sys, os, json
from pathlib import Path
home = Path(os.environ['CODEX_HOME'])
assert not {'GH_TOKEN', 'SSH_AUTH_SOCK', 'OPENAI_API_KEY'} & os.environ.keys()
assert not list(Path.cwd().glob('**/*.js'))
for method in ['initialize', 'initialized', 'account/read', 'account/rateLimits/read']:
    msg = json.loads(sys.stdin.readline())
    assert msg['method'] == method
    if method == 'initialized': continue
    if method == 'account/read':
        assert msg['params']['refreshToken'] is False
    print(json.dumps(dict(method='notification')))
    print(json.dumps(dict(id=msg['id'],result=dict(
        account=dict(type='chatgpt',email='sensitive'),
        rateLimits=json.loads((home/'usage').read_text())
    ))),flush=True)
assert not sys.stdin.readline()
"""


def limits(primary, secondary=0):
    return dict(primary=dict(usedPercent=primary, windowDurationMins=300, resetsAt=2000000000),
                secondary=dict(usedPercent=secondary, windowDurationMins=10080, resetsAt=2000400000),
                credits=dict(balance="sensitive"))


class AccountsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.db = gateway.connect(self.state)
        self.addCleanup(self.db.close)
        self.profiles = [dict(name=name, codex_home=str(self.state/name)) for name in ("work", "extra")]
        for profile in self.profiles:
            Path(profile["codex_home"]).mkdir(mode=0o700)
        self.usage("work", 94, 94)
        self.usage("extra", 14, 30)
        self.spec = dict(repository="test/gallery", files=[FILE], deploy_key=tmp.name, known_hosts=tmp.name,
                         codex=sys.executable, accounts=self.profiles)
        self.save()
        self.auth = "Bearer " + gateway.grant(self.db, self.state, "demo", "phone")
        self.probed = []
        real = subprocess.Popen

        def fixture(argv, **kw):
            if argv[1] == "app-server":
                self.probed.append(Path(kw["env"]["CODEX_HOME"]).name)
                argv = [sys.executable, "-I", "-c", SERVER]
            elif argv[1] == "exec":
                code = f"SOURCE={SOURCE!r}\nSESSION={SESSION!r}\nDIFF={DIFF!r}\n" + PROVIDER
                argv = [sys.executable, "-I", "-c", code, *argv[1:]]
            return real(argv, **kw)

        for stub in (patch.object(subprocess, "Popen", fixture), patch.object(runner, "head", return_value=REV),
                     patch.object(runner, "fetch", return_value={FILE: SOURCE})):
            stub.start()
            self.addCleanup(stub.stop)
        self.send("head")

    def save(self):
        (self.state/"projects.json").write_text(json.dumps(dict(demo=self.spec)))

    def usage(self, name, primary, secondary):
        (self.state/name/"usage").write_text(json.dumps(limits(primary, secondary)))

    def send(self, action, **fields):
        return gateway.dispatch(self.db, self.state, self.auth, dict(action=action, **fields))

    def submit(self, key="1", instruction="fix", **opts):
        return self.send("submit", revision=REV, path=FILE, request=key*32, instruction=instruction, **opts)

    def work(self):
        return cloud.next_task(self.db, self.state)

    def test_window_switching_sticks_until_next_job(self):
        tid = self.submit()["id"]
        real = runner.request

        def running(work, spec, job, data, record):
            self.assertEqual(cloud.status(self.db, tid)["account"], "work")
            self.usage("work", 94, 95)
            self.assertEqual(self.send("sync")["tasks"][0]["account"], "work")
            return real(work, spec, job, data, record)

        with patch.object(runner, "request", running):
            self.assertEqual(self.work()["status"], "ready")
        self.assertTrue((self.state/"work"/"calls").exists())
        self.assertFalse((self.state/"extra"/"calls").exists())
        self.submit("2")
        # Each Cloud job must return its own session.
        with patch(f"{__name__}.SESSION", "a1f84b6c-0001-4567-8901-012345678901"):
            row = self.work()
        self.assertEqual((row["account"], row["status"]), ("extra", "ready"))
        self.assertEqual(self.probed, ["work", "work", "extra"])
        self.assertEqual([t["account"] for t in self.send("sync")["tasks"]], ["extra", "work"])

    def test_pin_is_scoped_idempotent_and_never_falls_back(self):
        self.assertEqual(self.submit(account="extra"), self.submit(account="extra"))
        for account in ("", "work", "../work", "other", self.profiles[0]["codex_home"]):
            with self.assertRaisesRegex(runner.Rejected, "invalid_account|request_id_conflict"):
                self.submit(account=account)
        self.usage("extra", 95, 0)
        self.assertEqual(self.work()["reason"], "account_unavailable")
        self.assertEqual(self.probed, ["extra"])
        self.assertFalse(list(self.state.glob("*/calls")))
        self.usage("extra", 0, 0)
        self.submit("2", account="extra")
        self.assertEqual(self.work()["account"], "extra")
        self.assertEqual(self.probed, ["extra", "extra"])

    def test_refresh_is_scoped_coalesced_and_never_authorizes_dispatch(self):
        for _ in range(3):
            self.assertTrue(self.send("sync")["accounts"][0]["pending"])
        for _ in range(3):
            accounts.refresh_one(self.db, self.state, cloud.fingerprint)
        self.assertEqual(self.probed, ["work", "extra"])
        data = self.send("sync")
        self.assertEqual(data["threshold"], 95)
        self.assertNotIn("sensitive", json.dumps(data))
        self.assertNotIn("codex_home", json.dumps(data))
        self.assertEqual(data["accounts"][0]["windows"][0], dict(used=94, minutes=300, reset=2000000000))
        self.assertFalse(data["accounts"][0]["pending"])
        with patch.object(accounts.time, "time", return_value=data["accounts"][0]["checked"]+61):
            self.assertTrue(self.send("sync")["accounts"][0]["pending"])
        self.usage("work", 95, 0)
        (self.state/"extra"/"usage").write_text("{}")
        self.submit()
        row = self.work()
        self.assertEqual((row["status"], row["reason"], row["account"]), ("failed", "no_available_account", None))
        self.assertFalse(list(self.state.glob("*/calls")))
        self.assertFalse(any(a["available"] for a in self.send("sync")["accounts"]))

    def test_account_configuration_is_validated_and_fenced(self):
        self.submit()
        for invalid in ([], self.profiles*2, [self.profiles[0],dict(self.profiles[0], name="other")],
                        [dict(name="bad name", codex_home=str(self.state))],
                        [dict(name="a", codex_home="relative")]):
            self.spec["accounts"] = invalid
            self.save()
            with self.assertRaises(runner.Rejected):
                runner.project(self.state, "demo")
        self.spec["accounts"] = self.profiles[::-1]
        self.save()
        with self.assertRaisesRegex(runner.Rejected, "project_changed"):
            self.send("sync")
        self.assertEqual(self.work()["reason"], "project_changed")
        self.assertFalse(self.probed)

    def test_unknown_turn_is_not_retried_with_another_account(self):
        self.submit(instruction="exit")
        row = self.work()
        self.assertEqual((row["status"], row["account"], row["session"]), ("uncertain", "work", SESSION))
        cloud.recover(self.db)
        self.assertIsNone(self.work())
        self.assertEqual(self.probed, ["work"])

    def test_cancel_and_project_change_during_probe_prevent_dispatch(self):
        tid = self.submit()["id"]
        def cancel(*_):
            cloud.cancel(self.db, tid)
            return True
        with patch.object(accounts, "measure", cancel):
            self.assertEqual(self.work()["status"], "cancelled")
        self.submit("2")
        def change(*_):
            self.profiles.reverse()
            self.save()
            return True
        with patch.object(accounts, "measure", change):
            self.assertEqual(self.work()["reason"], "project_changed")
        self.assertFalse(list(self.state.glob("*/calls")))

    def test_unreadable_profile_is_skipped_and_old_refresh_is_discarded(self):
        self.send("sync")
        (self.state/"work"/"usage").write_text("invalid")
        self.submit()
        row = self.work()
        self.assertEqual((row["status"], row["account"]), ("ready", "extra"))
        self.assertEqual(self.send("sync")["accounts"][0]["windows"], [])
        self.profiles.pop()
        self.save()
        accounts.refresh_one(self.db, self.state, cloud.fingerprint)
        self.assertEqual(self.db.execute("SELECT count(*) FROM account_usage").fetchone()[0], 0)
        self.assertEqual(self.probed, ["work", "extra"])

    def test_unresponsive_probe_is_reaped(self):
        children = []
        def never_respond(child):
            children.append(child)
            return accounts_original(child)
        accounts_original = accounts.read_limits
        with patch(f"{__name__}.SERVER", "import sys; sys.stdin.read()"), \
                patch.object(accounts, "read_limits", never_respond), \
                patch.object(accounts, "PROBE_TIMEOUT", 1):
            self.submit(account="work")
            self.assertEqual(self.work()["reason"], "account_unavailable")
        self.assertEqual(len(children), 1)
        self.assertIsNotNone(children[0].poll())
        self.assertTrue(children[0].stdout.closed and children[0].stdin.closed)
        self.assertFalse(list(self.state.glob("*/calls")))

    def test_spend_caps_missing_or_malformed_windows(self):
        for flag in ("rateLimitReachedType", "spendControlReached"):
            self.assertFalse(accounts.summarize(dict(limits(1), **{flag: True}))["available"])
        for raw in ({}, dict(primary=dict(usedPercent=True)), limits(-1), limits(101)):
            with self.assertRaises(runner.Rejected):
                accounts.summarize(raw)

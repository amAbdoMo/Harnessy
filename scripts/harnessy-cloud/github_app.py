"""GitHub App transport for pinned reads and explicit draft pull requests."""

import base64
import http.client
import json
import os
import re
import time
from pathlib import Path
from urllib.parse import quote

import runner
from runner import Rejected, require


def api(token, path, body=None):
    """Send one request to the fixed GitHub API host, without redirects or retries."""
    client = http.client.HTTPSConnection("api.github.com", timeout=12)
    try:
        headers = {"User-Agent": "Harnessy-Cloud", "Accept": "application/vnd.github+json",
                   "Authorization": "Bearer " + token, "Content-Type": "application/json"}
        client.request("GET" if body is None else "POST", path,
                       None if body is None else json.dumps(body).encode(), headers)
        response = client.getresponse()
        require(response.status in (200, 201), "github_http_" + str(response.status))
        data = response.read(runner.MAX_OUTPUT + 1)
        require(len(data) <= runner.MAX_OUTPUT, "github_response_limit")
        return json.loads(data)
    except (OSError, ValueError, http.client.HTTPException) as error:
        raise Rejected("github_unavailable") from error
    finally:
        client.close()


def installation(app, write):
    require(not write or app["draft_pr"], "publishing_disabled")
    key = Path(app["private_key"])
    require(key.is_file() and not key.is_symlink(), "missing_app_key")
    if os.name == "posix":
        require(not key.stat().st_mode & 0o077, "insecure_app_key")
    try:
        import jwt
        now = int(time.time())
        signed = jwt.encode({"iat": now - 60, "exp": now + 480, "iss": app["client_id"]},
                            key.read_bytes(), algorithm="RS256")
    except Exception as error:
        raise Rejected("app_signing_failed") from error
    permissions = {"contents": "write", "pull_requests": "write"} if write else {"contents": "read"}
    grant = api(signed, f"/app/installations/{app['installation_id']}/access_tokens",
                {"repository_ids": [app["repository_id"]], "permissions": permissions})
    require([repo["id"] for repo in grant["repositories"]] == [app["repository_id"]]
            and all(grant["permissions"].get(k) == v for k, v in permissions.items())
            and all(k in permissions or (k == "metadata" and v == "read")
                    for k, v in grant["permissions"].items()), "unexpected_app_grant")
    return grant["token"]


def oid(obj):
    value = obj["sha"]
    require(re.fullmatch("[0-9a-f]{40}", value), "invalid_github_object")
    return value


class Repository:
    def __init__(self, spec):
        self.app = spec["github_app"]
        self.repo = spec["repository"]
        self.token = installation(self.app, False)

    def call(self, suffix, body=None):
        return api(self.token, "/repos/" + self.repo + suffix, body)

    def head(self):
        info = self.call("")
        require(info["id"] == self.app["repository_id"] and info["full_name"].lower() == self.repo.lower(),
                "repository_changed")
        branch = info["default_branch"]
        ref = self.call("/git/ref/heads/" + quote(branch, safe="/"))
        require(ref["ref"] == "refs/heads/" + branch and ref["object"]["type"] == "commit", "invalid_ref")
        return branch, oid(ref["object"])

    def read(self, revision, paths):
        commit = self.call("/git/commits/" + revision)
        require(oid(commit) == revision, "revision_mismatch")
        root = oid(commit["tree"])
        trees, files, modes = {}, {}, {}
        remaining = runner.MAX_SOURCE
        for path in paths:
            tree = root
            parts = path.split("/")
            for i, part in enumerate(parts):
                if tree not in trees:
                    result = self.call("/git/trees/" + tree)
                    require(oid(result) == tree and not result["truncated"], "incomplete_tree")
                    trees[tree] = {item["path"]: item for item in result["tree"]}
                entry = trees[tree].get(part)
                require(entry, "missing_file")
                if i < len(parts) - 1:
                    require(entry["type"] == "tree", "invalid_directory")
                    tree = oid(entry)
            require(entry["type"] == "blob" and entry["mode"] in ("100644", "100755"),
                    "missing_or_nonregular_file")
            require(0 < entry["size"] <= remaining, "source_size")
            blob = self.call("/git/blobs/" + oid(entry))
            require(oid(blob) == oid(entry) and blob["encoding"] == "base64", "invalid_blob")
            data = base64.b64decode(blob["content"].replace("\n", ""), validate=True)
            require(len(data) == entry["size"], "invalid_blob")
            remaining -= len(data)
            files[path], modes[path] = data, entry["mode"]
        return runner.checked_sources(files), root, modes

    def publish(self, job, changes, root, modes, before_write):
        """Use a new ref only. Never update an existing branch, merge or retry a mutation."""
        branch, revision = self.head()
        require(revision == job["revision"], "base_changed")
        require(re.fullmatch("[a-f0-9]{32}", job["id"]), "invalid_task")
        name = "harnessy/" + job["id"]
        title = "Harnessy proposal " + job["id"][:12]
        tree = [dict(path=p, mode=modes[p], type="blob", content=data.decode())
                for p, data in changes.items()]
        self.token = installation(self.app, True)
        before_write()
        target = oid(self.call("/git/trees", dict(base_tree=root, tree=tree)))
        commit = oid(self.call("/git/commits", dict(message=title, tree=target, parents=[revision])))
        ref = self.call("/git/refs", dict(ref="refs/heads/" + name, sha=commit))
        require(oid(ref["object"]) == commit and ref["ref"] == "refs/heads/" + name, "unexpected_branch")
        pr = self.call("/pulls", dict(title=title, head=name, base=branch, draft=True,
                                     body="Reviewed patch SHA-256: " + job["patch_sha256"]))
        require(pr["draft"] is True and pr["head"]["sha"] == commit and pr["base"]["sha"] == revision
                and type(pr["number"]) is int and pr["number"] > 0, "unexpected_pr")
        return pr["number"]

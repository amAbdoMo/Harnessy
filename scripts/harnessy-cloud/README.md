# Harnessy Cloud worker

English | [中文](README.zh.md)

The private Linux worker retrieves up to eight allowed files from a pinned GitHub commit, asks Codex Cloud for a diff and verifies it in a temporary directory. Submit tasks locally or connect Desktop and Android through the optional gateway. The worker runs independently of the PC and relay. Review is the default. Publishing a draft pull request requires separate permission and confirmation.

## Connect Desktop and Android

Complete the Linux setup below first. Run the matching versions of `cloud.py work` and `gateway.py serve` as separate supervised processes under the same private user with the same state directory. Keep the Python modules together. The gateway listens on 127.0.0.1 port 8765 by default. Expose only `/harnessy-cloud/v1` through a trusted private HTTPS reverse proxy with a valid certificate. Forward POST and OPTIONS, Authorization and Origin unchanged. Disable redirects, caching and logging of headers and bodies. Limit requests and body sizes at the proxy. Do not expose the raw socket or route it through PC pairing.

Run these commands in a private terminal, replacing demo with the configured project. Each grant prints its token once. Keep tokens in a password manager and give each device its own name. A token can consume provider quota, see the last 50 tasks and review any patch for its project. This is a single-owner service. Use a separate read-only deploy key or GitHub App per project. Project configuration changes invalidate access until you revoke and issue new grants.

```sh
python3 gateway.py grant desktop demo
python3 gateway.py grant phone demo
python3 gateway.py devices
```

Open Harnessy Cloud in the Desktop application menu or Cloud from Android Settings. Enter the trusted HTTPS origin without a path and the device token. Choose one to eight files and get the latest commit from the default branch. Submit within an hour. The worker sends the selected files and instructions to Codex Cloud. Refresh to see work from another device. If delivery is unclear, check history before submitting again. Closing the view or disconnecting clears the client sign-in. To disable future requests run `python3 gateway.py revoke phone`. Already queued tasks continue.

Review the commit and diff. The first decision is final for that checksum. Approval enables saving the patch on Desktop or copying it to the Android clipboard, which can expose private code to other software. Review is a workflow decision. The local operator retains CLI export access, and any device with preview access can read the patch. Test changes separately before applying them.

## Sign in by QR code

In a private VPS terminal run `python3 gateway.py invite phone demo https://cloud.example.org`. In Android Cloud choose **Scan invitation QR code**, verify the address and tap **Connect**. Scanning uses Google Play services. Both clients also accept the origin and one-time code manually. Keep the QR private. It expires in five minutes and works once. The client holds the redeemed token in memory. After closing, revoke the previous device with `revoke phone` before inviting the same name again. For reusable access use a separate device grant stored in a password manager.

## Test without accounts

From the repository root, run the following with Python 3.10 or later, Git and Node.js on PATH.

```sh
python3 -m pip install -r scripts/harnessy-cloud/requirements.txt
python3 -B -m unittest discover -s scripts/harnessy-cloud -v
```

The tests substitute a local Git remote and a scripted provider. They exercise the CLI, SQLite, Git object retrieval, syntax checks, patch verification and recovery without network access. A live VPS smoke test is a separate step.

## Prepare a private Linux pilot

Use a dedicated unprivileged account with Python 3.10+, SQLite, recent Git and OpenSSH, Node.js 24 and a Codex CLI supporting `exec --cloud --json` (the protocol fixture targets 0.180.0). Use a dedicated Python virtual environment for both services and install `requirements.txt`. Use a trusted PATH and local disk. Keep all state and credentials outside the source tree.

1. Set `umask 077` and run `mkdir -p -m 700 "$HOME/.local/state/harnessy-cloud"`. Use `--state /absolute/directory` before each subcommand to select a different private directory.
2. Choose the GitHub App option below or use a separate read-only deploy key for the selected repository. Set the private key mode to 600. Pin GitHub in a dedicated known_hosts file using [GitHub's published host keys](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints). SSH runs noninteractively without an agent. The key can read the repository history. Revoke it after the pilot.
3. Choose a dedicated, already authenticated VPS Codex home with only the required permissions. Confirm the intended account with `CODEX_HOME=/absolute/profile /absolute/bin/codex login status`. Never copy a desktop profile. The worker clears inherited tokens and passes no SSH settings to Codex. Both programs run as the same OS user, so this is not a sandbox. Restrict provider tools and connected accounts separately. The prompt asks for no tools and the worker rejects reported tool use after the fact.
4. Save a private `projects.json` inside the state directory. Replace every example value with the operator-approved configuration. Changes to the selected entry invalidate queued requests when fetched.

```json
{
  "demo": {
    "repository": "owner/example",
    "files": ["lib/hello.js"],
    "deploy_key": "/home/worker/keys/demo-read",
    "known_hosts": "/home/worker/keys/github-hosts",
    "codex": "/home/worker/tools/node_modules/.bin/codex",
    "codex_home": "/home/worker/profiles/demo"
  }
}
```

## Choose Codex accounts for a project

Keep `codex_home` for unchanged single-account behavior. To enable usage tracking and routing, replace that field with an ordered `accounts` list of one to eight profiles. Include only accounts authorized to receive every allowed file and instruction for this project. All devices granted this project can see the aliases and usage and select any listed profile.

```json
{
  "accounts": [
    { "name": "Work1", "codex_home": "/home/worker/profiles/work1" },
    { "name": "Work2", "codex_home": "/home/worker/profiles/work2" }
  ]
}
```

Create separate private directories with mode 700. Sign in on the VPS once per directory, for example with `CODEX_HOME=/home/worker/profiles/work1 /absolute/bin/codex login --device-auth`. Check the intended workspace before authorizing each sign-in. Use unique aliases of up to 32 letters, digits, underscores or hyphens. Keep directories distinct and never replace credentials during active work. Finish reviews and publications before changing the list or order, then revoke and reissue device grants. Remove a profile from the list to stop offering it.

Choose **Automatic** on Desktop or Android to use the first eligible profile in project order. The worker checks current usage just before dispatch. It skips profiles at or above 95% in any reported window, blocked accounts and profiles without a usable reading. Selecting a name or passing `--account Work2` to `submit` restricts the task to that profile. If none qualify, the task fails before sending files to Codex. Check usage or sign in again and submit a new task when capacity returns. Running tasks stay on their original profile. The worker never redeems reset credits.

The clients display usage and local reset times. Check the timestamp because the serial worker refreshes the display between tasks. Run `python3 cloud.py accounts demo` to request and inspect snapshots with the continuous worker running. Read again after pending checks finish. Display readings are cached for up to a minute before a refresh can be requested. Dispatch always checks again.

## GitHub App access and draft pull requests

For ongoing access create a dedicated private [GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) installed only on the selected repository with read-only Contents permission. Protect the private key on the VPS with mode 600. Replace `deploy_key` and `known_hosts` in the project with the following field, keeping the other project fields and substituting actual IDs. Reads use short-lived installation tokens limited to one repository. Credentials stay off the clients and out of Codex requests.

```json
{
  "github_app": {
    "client_id": "Iv1Example",
    "installation_id": 123,
    "repository_id": 456,
    "private_key": "/home/worker/keys/app.pem",
    "draft_pr": false
  }
}
```

To enable publishing, grant the app read and write access to Contents and Pull requests, set `draft_pr` to `true` and add `--publish` to `grant` or `invite` only for trusted devices. Issue fresh grants and submit new work after changing configuration. After approval choose **Create draft pull request** and confirm. The worker rechecks the patch and default branch revision, commits to a new `harnessy/<task ID>` branch and opens a draft. GitHub workflows may run. There is no automatic merge. Check GitHub if the write outcome is uncertain. The worker never retries those writes or deletes the branch. Device revocation blocks publication before the write starts. Uninstall the app and revoke the private key to retire repository access.

## Submit and review

Run from the worker directory. Repeat `--file` to select multiple files. Set `REVISION` to a trusted full lowercase commit SHA. The selected files, their paths, the revision and the instruction go to Codex Cloud. Choose a file whose contents may be shared with that account. Each job starts a new Cloud session and may consume usage.

```sh
umask 077
printf '%s' 'Change the greeting from hello to welcome.' |
  python3 cloud.py submit --project demo --revision "$REVISION" \
    --file lib/hello.js --request-id demo-001
python3 cloud.py work --once
python3 cloud.py list
```

Use the returned task ID as `TASK_ID`. Check the status before exporting a patch to a fresh file.

```sh
python3 cloud.py status "$TASK_ID"
python3 cloud.py patch "$TASK_ID" > proposal.diff && sha256sum proposal.diff
```

Compare the digest to `patch_sha256`. Review the diff against the exact revision and run the project's tests in an isolated environment before accepting it. A `ready` task passed a path-restricted Git apply, change detection, JavaScript syntax check where applicable and byte-for-byte reverse check. No project code or test suite runs on the worker. Other languages receive text and Git checks only.

## Queue behavior

- Worker commands emit JSON except for successful raw patch export. Command errors go to stderr with exit 2. `work --once` prioritizes pending drafts, then handles the oldest queued task or reports `idle`. It returns 1 for a failed or uncertain job. `work` keeps servicing the queue, one job at a time. Only one worker can own a state directory.
- Repeat the same request ID and identical input to retrieve the existing task. A different request with that ID fails. `list` shows the latest 50 tasks. `cancel "$TASK_ID"` works while queued or fetching. Dispatch closes the cancellation window.
- After a crash, starting the worker marks interrupted fetches and verifications failed. An interrupted or ambiguous Cloud request becomes `uncertain`. Check the recorded session with the provider before deciding whether to submit a new request. The worker never automatically replays it.
- `forget "$TASK_ID"` removes a terminal row, its patch and its request ID protection. This does not erase provider history, backups or private exports. Protect the database, which includes instructions and diffs. Check the state directory for temporary files after abrupt termination.
- Input limits are 4 KiB of instruction and 48 KiB of UTF-8 source in total with LF endings and a final newline. Use ordinary relative paths without spaces, hidden components or symlinks. Patches are limited to 64 KiB. Cloud stdout is capped at 2 MiB and the CLI timeout is five minutes. A Git fetch may transfer more data before file size validation. Set disk and memory limits for the worker separately from the relay, and use a process supervisor that stops the whole process group on shutdown.

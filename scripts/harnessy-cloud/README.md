# Harnessy Cloud worker

English | [中文](README.zh.md)

The private Linux worker retrieves one allowed file from a pinned GitHub commit, asks Codex Cloud for a diff and verifies it in a temporary directory. Submit tasks locally or connect Desktop and Android through the optional gateway. The worker runs independently of the PC and relay. It never commits, pushes or deploys a patch.

## Connect Desktop and Android

Complete the Linux setup below first. Run the matching versions of `cloud.py work` and `gateway.py serve` as separate supervised processes under the same private user with the same state directory. Keep all three Python modules together. The gateway listens on 127.0.0.1 port 8765 by default. Expose only `/harnessy-cloud/v1` through a trusted private HTTPS reverse proxy with a valid certificate. Forward POST and OPTIONS, Authorization and Origin unchanged. Disable redirects, caching and logging of headers and bodies. Limit requests and body sizes at the proxy. Do not expose the raw socket or route it through PC pairing.

Run these commands in a private terminal, replacing demo with the configured project. Each grant prints its token once. Keep tokens in a password manager and give each device its own name. A token can consume provider quota, see the last 50 tasks and review any patch for its project. This is a single-owner service. Use a separate read-only GitHub key per repository. Project configuration changes invalidate access until you revoke and issue new grants.

```sh
python3 gateway.py grant desktop demo
python3 gateway.py grant phone demo
python3 gateway.py devices
```

Open Harnessy Cloud in the Desktop application menu or Cloud from Android Settings. Enter the trusted HTTPS origin without a path and the device token. Choose a file and get the latest commit from the default branch. Submit within an hour. The worker sends the selected file and instructions to Codex Cloud. Refresh to see work from another device. If delivery is unclear, check history before submitting again. Closing the view or disconnecting clears the client sign-in. To disable future requests run `python3 gateway.py revoke phone`. Already queued tasks continue.

Review the commit and diff. The first decision is final for that checksum. Approval enables saving the patch on Desktop or copying it to the Android clipboard, which can expose private code to other software. Review is a workflow decision. The local operator retains CLI export access, and any device with preview access can read the patch. Test changes separately before applying them.

## Test without accounts

From the repository root, run the following with Python 3.10 or later, Git and Node.js on PATH.

```sh
python3 -B -m unittest discover -s scripts/harnessy-cloud -v
```

The tests substitute a local Git remote and a scripted provider. They exercise the CLI, SQLite, Git object retrieval, syntax checks, patch verification and recovery without network access. A live VPS smoke test is a separate step.

## Prepare a private Linux pilot

Use a dedicated unprivileged account with Python 3.10+, SQLite, recent Git and OpenSSH, Node.js 24 and a Codex CLI supporting `exec --cloud --json` (the protocol fixture targets 0.180.0). Keep `cloud.py` and `runner.py` together. Use a trusted PATH and local disk. Keep all state and credentials outside the source tree.

1. Set `umask 077` and run `mkdir -p -m 700 "$HOME/.local/state/harnessy-cloud"`. Use `--state /absolute/directory` before each subcommand to select a different private directory.
2. Use a separate read-only deploy key for the selected repository. Set the private key mode to 600. Pin GitHub in a dedicated known_hosts file using [GitHub's published host keys](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints). SSH runs noninteractively without an agent. The key can read the repository history. Revoke it after the pilot.
3. Choose a dedicated, already authenticated VPS Codex home with only the required permissions. Confirm the intended account with `CODEX_HOME=/absolute/profile /absolute/bin/codex login status`. Never copy a desktop profile. The worker clears inherited tokens and passes no SSH settings to Codex. Both programs run as the same OS user, so this is not a sandbox. Restrict provider tools and connected accounts separately. The prompt asks for no tools and the worker rejects reported tool use after the fact.
4. Save a private `projects.json` inside the state directory. Replace every example value with the operator-approved configuration. Changes to the selected entry invalidate queued requests when fetched. Use a separate project name for each account.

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

## Submit and review

Run from the worker directory. Set `REVISION` to a trusted full lowercase commit SHA. The entire selected file, its path, the revision and the instruction go to Codex Cloud. Choose a file whose contents may be shared with that account. Each job starts a new Cloud session and may consume usage.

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

Compare the digest to `patch_sha256`. Review the diff against the exact revision and run the project's tests in an isolated environment before accepting it. A `ready` task passed a single-file Git apply, change detection, JavaScript syntax check where applicable and byte-for-byte reverse check. No project code or test suite runs on the worker. Other languages receive text and Git checks only.

## Queue behavior

- Commands emit JSON except for successful raw patch export. Command errors go to stderr with exit 2. `work --once` handles the oldest pending job or reports `idle`. It returns 1 for a failed or uncertain job. `work` keeps servicing the queue, one job at a time. Only one worker can own a state directory.
- Repeat the same request ID and identical input to retrieve the existing task. A different request with that ID fails. `list` shows the latest 50 tasks. `cancel "$TASK_ID"` works while queued or fetching. Dispatch closes the cancellation window.
- After a crash, starting the worker marks interrupted fetches and verifications failed. An interrupted or ambiguous Cloud request becomes `uncertain`. Check the recorded session with the provider before deciding whether to submit a new request. The worker never automatically replays it.
- `forget "$TASK_ID"` removes a terminal row, its patch and its request ID protection. This does not erase provider history, backups or private exports. Protect the database, which includes instructions and diffs. Check the state directory for temporary files after abrupt termination.
- Input limits are 4 KiB of instruction and 48 KiB of UTF-8 source with LF endings and a final newline. Use ordinary relative paths without spaces, hidden components or symlinks. Patches are limited to 64 KiB. Cloud stdout is capped at 2 MiB and the CLI timeout is five minutes. A Git fetch may transfer more data before file size validation. Set disk and memory limits for the worker separately from the relay, and use a process supervisor that stops the whole process group on shutdown.

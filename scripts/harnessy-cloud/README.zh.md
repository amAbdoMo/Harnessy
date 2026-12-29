# Harnessy Cloud 工作进程

[English](README.md) | 中文

首版运行在私有 Linux 主机上。工作进程接收本机操作员提交的任务，从指定的 GitHub 提交中读取一个获准使用的文件，请求 Codex Cloud 生成差异补丁，并在临时目录中验证补丁。操作员负责审查结果。工作进程不监听网络端口，尚未接入手机端或桌面端，也不推送代码或执行部署。它独立于中继服务运行。

## 无需账号的测试

请确保 PATH 中有 Python 3.10 或更高版本、Git 和 Node.js，然后在仓库根目录执行以下命令。

```sh
python3 -B -m unittest discover -s scripts/harnessy-cloud -v
```

测试使用本地 Git 仓库模拟远端，并以脚本模拟提供方。测试覆盖 CLI、SQLite、Git 对象读取、语法检查、补丁验证和故障恢复，全程无需联网。还需单独在真实 VPS 上进行冒烟测试。

## 准备私有 Linux 试运行环境

使用专用的非特权账号，准备 Python 3.10+、SQLite、较新版本的 Git 和 OpenSSH、Node.js 24，以及支持 `exec --cloud --json` 的 Codex CLI（协议测试样例以 0.180.0 版为准）。将 `cloud.py` 和 `runner.py` 放在同一目录下。使用可信的 PATH 和本地磁盘。所有状态和凭据均应存放在源码树之外。

1. 设置 `umask 077`，然后运行 `mkdir -p -m 700 "$HOME/.local/state/harnessy-cloud"`。如需指定其他私有目录，在每条子命令前加上 `--state /absolute/directory`。
2. 为目标仓库单独配置只读部署密钥。将私钥权限设为 600。根据 [GitHub 公布的主机密钥](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints)，在专用的 known_hosts 文件中固定 GitHub 的主机密钥。SSH 以非交互方式运行，不使用 SSH 代理。此密钥可以读取仓库历史记录。试运行结束后请撤销密钥。
3. 在 VPS 上选择已登录且仅具备必要权限的专用 Codex 主目录。用 `CODEX_HOME=/absolute/profile /absolute/bin/codex login status` 确认账号。切勿复制桌面端的配置目录。工作进程会清除继承的令牌，也不会将 SSH 设置传给 Codex。两个程序以同一系统用户身份运行，因此不具备沙箱隔离能力。请另行限制提供方可用的工具和关联账号。提示词要求禁用工具，工作进程只能在事后检测并拒绝报告了工具调用的结果。
4. 将私有的 `projects.json` 保存在状态目录中。将所有示例值替换为操作员批准的配置。读取文件时，如果所选配置项已更改，排队中的请求将失效。每个账号使用不同的项目名。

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

## 提交与审查

请在工作进程目录下运行。将 `REVISION` 设为可信提交的完整小写 SHA。工作进程会把所选文件的全部内容、路径、版本号和指令发送给 Codex Cloud。请确认文件内容可以与该账号共享。每个任务都会启动一次新的 Cloud 会话，可能消耗使用额度。

```sh
umask 077
printf '%s' 'Change the greeting from hello to welcome.' |
  python3 cloud.py submit --project demo --revision "$REVISION" \
    --file lib/hello.js --request-id demo-001
python3 cloud.py work --once
python3 cloud.py list
```

将返回的任务 ID 赋给 `TASK_ID`。先检查状态，再将补丁导出到新文件。

```sh
python3 cloud.py status "$TASK_ID"
python3 cloud.py patch "$TASK_ID" > proposal.diff && sha256sum proposal.diff
```

将摘要与 `patch_sha256` 比对。接受补丁之前，请对照指定提交审查差异，并在隔离环境中运行项目测试。状态为 `ready` 表示补丁已通过单文件 Git 应用检查、实际变更检测、适用的 JavaScript 语法检查以及逐字节回滚验证。工作进程不会运行项目代码或测试套件。其他语言仅进行文本和 Git 检查。

## 队列行为

- 除成功导出原始补丁外，各命令均输出 JSON。命令错误写入标准错误流，退出码为 2。`work --once` 处理最早入队的待办任务，队列为空时报告 `idle`。任务失败或结果不确定时返回 1。`work` 持续处理队列，每次处理一个任务。一个状态目录只能由一个工作进程占用。
- 用相同请求 ID 和完全相同的输入再次提交即可获取原任务。使用同一 ID 提交不同请求会失败。`list` 显示最近 50 个任务。排队或读取文件期间可用 `cancel "$TASK_ID"` 取消任务。一旦开始派发，就无法取消。
- 进程崩溃后，重新启动工作进程会将文件读取或验证被中断的任务标记为失败。Cloud 请求中断或结果不明确时，任务状态变为 `uncertain`。请先在提供方核实已记录的会话，再决定是否提交新请求。工作进程不会自动重放该请求。
- `forget "$TASK_ID"` 会删除已结束任务的记录和补丁，同时解除该请求 ID 的重复提交保护。提供方历史记录、备份或私有导出文件仍会保留。数据库中包含指令和差异补丁，请妥善保护。进程异常终止后，请检查状态目录中是否遗留临时文件。
- 指令上限为 4 KiB，UTF-8 源文件上限为 48 KiB，须使用 LF 换行且文件末尾须有换行符。请使用普通相对路径，避免空格、隐藏路径分量和符号链接。补丁上限为 64 KiB。Cloud 标准输出上限为 2 MiB，CLI 超时时间为五分钟。Git 在验证文件大小之前可能会传输更多数据。请为工作进程设置独立于中继服务的磁盘和内存限额，并使用能在关闭时停止整个进程组的进程管理器。

# Harnessy Cloud 工作进程

[English](README.md) | 中文

私有 Linux 工作进程从指定的 GitHub 提交读取最多八个获准使用的文件，请求 Codex Cloud 生成补丁并在临时目录验证。可在本机提交任务，也可通过可选网关连接桌面端和 Android。工作进程独立于电脑和中继运行，默认仅供审查。发布草稿拉取请求需要单独授权和确认。

## 连接桌面端和 Android

先完成下方 Linux 配置。将各 Python 模块放在一起，在同一私有账户和状态目录下分别托管同版本的 `cloud.py work` 与 `gateway.py serve` 进程。网关默认监听 127.0.0.1 的 8765 端口。使用证书有效、可信的私有 HTTPS 反向代理，仅开放 `/harnessy-cloud/v1`。原样转发 POST、OPTIONS、Authorization 和 Origin。禁用重定向、缓存、请求头与正文日志，并在代理限制请求频率与大小。不要直接开放端口或借用电脑配对通道。

在私有终端执行以下命令，将 demo 换成已配置的项目名。每次授权仅显示一次令牌，请存入密码管理器并为每台设备单独命名。令牌可消耗模型额度、查看该项目最近 50 个任务并审核该项目任一补丁。此服务仅供单一所有者使用。每个项目使用独立的只读部署密钥或 GitHub App。修改项目配置后须撤销并重新授权。

```sh
python3 gateway.py grant desktop demo
python3 gateway.py grant phone demo
python3 gateway.py devices
```

在桌面应用菜单打开 Harnessy Cloud，或在 Android 设置打开云端。输入不含路径的可信 HTTPS 地址和设备令牌。选择一至八个文件并获取默认分支最新提交，在一小时内提交任务。工作进程将选中的文件及指令发送至 Codex Cloud。刷新即可查看其他设备的任务。若发送状态未知，请先查看历史记录。关闭页面或断开连接会清除客户端登录信息。运行 `python3 gateway.py revoke phone` 可禁止后续访问，已排队的任务仍会继续。

审核提交与补丁。针对该校验值的首次决定不可更改。通过后可在桌面保存补丁，或在 Android 复制到剪贴板，此操作可能使其他软件读到私有代码。审核属于工作流程，本机操作员仍可用命令行导出，拥有预览权限的设备也能读取补丁。应用前请单独测试。

## 扫码登录

在 VPS 私有终端运行 `python3 gateway.py invite phone demo https://cloud.example.org`。在 Android 云端页面点击**扫描邀请二维码**，核对地址后点击**连接**。扫描需要 Google Play 服务。两端也可手动输入地址和一次性邀请码。二维码仅在五分钟内有效，请勿分享。兑换后的设备令牌仅保留在客户端内存中。关闭后如需重新登录，先用 `revoke phone` 撤销旧授权，再签发新邀请。需要反复登录时可使用密码管理器保存的独立设备令牌。

## 无需账号的测试

请确保 PATH 中有 Python 3.10 或更高版本、Git 和 Node.js，然后在仓库根目录执行以下命令。

```sh
python3 -m pip install -r scripts/harnessy-cloud/requirements.txt
python3 -B -m unittest discover -s scripts/harnessy-cloud -v
```

测试使用本地 Git 仓库模拟远端，并以脚本模拟提供方。测试覆盖 CLI、SQLite、Git 对象读取、语法检查、补丁验证和故障恢复，全程无需联网。还需单独在真实 VPS 上进行冒烟测试。

## 准备私有 Linux 试运行环境

使用专用的非特权账号，准备 Python 3.10+、SQLite、较新版本的 Git 和 OpenSSH、Node.js 24，以及支持 `exec --cloud --json` 的 Codex CLI（协议测试样例以 0.180.0 版为准）。为服务创建专用 Python 虚拟环境并安装 `requirements.txt`。使用可信的 PATH 和本地磁盘。所有状态和凭据均应存放在源码树之外。

1. 设置 `umask 077`，然后运行 `mkdir -p -m 700 "$HOME/.local/state/harnessy-cloud"`。如需指定其他私有目录，在每条子命令前加上 `--state /absolute/directory`。
2. 使用下方 GitHub App 方案，或为目标仓库单独配置只读部署密钥。将私钥权限设为 600。根据 [GitHub 公布的主机密钥](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints)，在专用的 known_hosts 文件中固定 GitHub 的主机密钥。SSH 以非交互方式运行，不使用 SSH 代理。此密钥可以读取仓库历史记录。试运行结束后请撤销密钥。
3. 在 VPS 上选择已登录且仅具备必要权限的专用 Codex 主目录。用 `CODEX_HOME=/absolute/profile /absolute/bin/codex login status` 确认账号。切勿复制桌面端的配置目录。工作进程会清除继承的令牌，也不会将 SSH 设置传给 Codex。两个程序以同一系统用户身份运行，因此不具备沙箱隔离能力。请另行限制提供方可用的工具和关联账号。提示词要求禁用工具，工作进程只能在事后检测并拒绝报告了工具调用的结果。
4. 将私有的 `projects.json` 保存在状态目录中。将所有示例值替换为操作员批准的配置。读取文件时，如果所选配置项已更改，排队中的请求将失效。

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

## 为项目选择 Codex 账号

保留 `codex_home` 即可沿用单账号行为。如需跟踪用量和分配任务，请将该字段替换为按优先级排列的 `accounts` 列表，包含一至八个配置。只添加有权接收此项目所有允许文件和指令的账号。获得该项目授权的所有设备均可查看别名和用量，并选择列表中的任一账号。

```json
{
  "accounts": [
    { "name": "Work1", "codex_home": "/home/worker/profiles/work1" },
    { "name": "Work2", "codex_home": "/home/worker/profiles/work2" }
  ]
}
```

为各账号分别创建权限为 700 的私有目录。在 VPS 上为每个目录登录一次，例如运行 `CODEX_HOME=/home/worker/profiles/work1 /absolute/bin/codex login --device-auth`。每次授权登录前请核对工作区。别名必须唯一，最多 32 个英文字母、数字、下划线或连字符。各目录应相互独立，任务执行期间切勿更换凭据。更改列表或顺序前，请完成审核和发布，然后撤销并重新签发设备授权。从列表移除配置即可停止提供该账号。

在桌面端或 Android 端选择**自动选择**，即可按项目顺序使用首个符合条件的账号。工作进程在派发前检查当前用量。任何已报告周期的用量达到或超过 95%、账号受限或无法读取有效用量时，将跳过该账号。选择账号名称或向 `submit` 传入 `--account Work2` 可限定任务只使用该账号。如果没有符合条件的账号，任务将在向 Codex 发送文件前失败。请检查用量或重新登录，并在额度恢复后提交新任务。运行中的任务始终使用原账号。工作进程不会兑换重置额度。

客户端显示用量和当地时间的重置时间。串行工作进程在任务之间刷新显示数据，请查看检查时间。持续运行工作进程时，可执行 `python3 cloud.py accounts demo` 请求并查看快照。待检查完成后再次读取。显示数据缓存最多一分钟后即可请求刷新。每次派发前都会重新检查。

## GitHub App 与草稿拉取请求

为持续访问创建专用的私有 [GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)，仅安装到选定仓库，默认只授予内容读取权限。私钥权限设为 600，保存在 VPS 上。使用以下项目字段替换 `deploy_key` 和 `known_hosts`，保留其余字段并填写实际 ID。读取使用单仓库短期令牌，不会把凭据发送到客户端或 Codex。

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

若需发布，须为应用授予内容和拉取请求读写权限，设置 `draft_pr` 为 `true`，并仅为可信设备在 `grant` 或 `invite` 命令后加 `--publish`。更改配置后请重新授权并提交新任务。审核通过后，选择**创建草稿拉取请求**并确认。工作进程重新验证补丁及默认分支版本，在新的 `harnessy/<任务 ID>` 分支提交更改并创建草稿。GitHub 工作流可能运行。不会自动合并。写入结果未知时先检查 GitHub，系统不会重试或删除分支。撤销设备权限可阻止尚未开始的发布。卸载应用并撤销私钥可终止仓库访问。

## 提交与审查

请在工作进程目录下运行。多个文件请重复使用 `--file`。将 `REVISION` 设为可信提交的完整小写 SHA。工作进程会把所选文件的全部内容、路径、版本号和指令发送给 Codex Cloud。请确认文件内容可以与该账号共享。每个任务都会启动一次新的 Cloud 会话，可能消耗使用额度。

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

将摘要与 `patch_sha256` 比对。接受补丁之前，请对照指定提交审查差异，并在隔离环境中运行项目测试。状态为 `ready` 表示补丁已通过所选路径的 Git 应用检查、实际变更检测、适用的 JavaScript 语法检查以及逐字节回滚验证。工作进程不会运行项目代码或测试套件。其他语言仅进行文本和 Git 检查。

## 队列行为

- 除成功导出原始补丁外，工作进程命令均输出 JSON。命令错误写入标准错误流，退出码为 2。`work --once` 优先处理待发布的草稿，再处理最早入队的待办任务，队列为空时报告 `idle`。任务失败或结果不确定时返回 1。`work` 持续处理队列，每次处理一个任务。一个状态目录只能由一个工作进程占用。
- 用相同请求 ID 和完全相同的输入再次提交即可获取原任务。使用同一 ID 提交不同请求会失败。`list` 显示最近 50 个任务。排队或读取文件期间可用 `cancel "$TASK_ID"` 取消任务。一旦开始派发，就无法取消。
- 进程崩溃后，重新启动工作进程会将文件读取或验证被中断的任务标记为失败。Cloud 请求中断或结果不明确时，任务状态变为 `uncertain`。请先在提供方核实已记录的会话，再决定是否提交新请求。工作进程不会自动重放该请求。
- `forget "$TASK_ID"` 会删除已结束任务的记录和补丁，同时解除该请求 ID 的重复提交保护。提供方历史记录、备份或私有导出文件仍会保留。数据库中包含指令和差异补丁，请妥善保护。进程异常终止后，请检查状态目录中是否遗留临时文件。
- 指令上限为 4 KiB，UTF-8 源文件总大小上限为 48 KiB，须使用 LF 换行且文件末尾须有换行符。请使用普通相对路径，避免空格、隐藏路径分量和符号链接。补丁上限为 64 KiB。Cloud 标准输出上限为 2 MiB，CLI 超时时间为五分钟。Git 在验证文件大小之前可能会传输更多数据。请为工作进程设置独立于中继服务的磁盘和内存限额，并使用能在关闭时停止整个进程组的进程管理器。

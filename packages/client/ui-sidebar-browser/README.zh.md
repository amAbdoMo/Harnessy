---
description: "右侧 Sidebar 浏览器 tab：在 sandbox 中访问 HTTP(S) 页面，包括 loopback 服务。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-sidebar-browser

[English](README.md) | 中文

## 概述

在独立的右侧 Sidebar tab 中浏览 HTTP(S) 页面，包括 loopback 服务。Web 使用 iframe 和应用维护的 history；Desktop 使用 Electron `<webview>`、原生导航 history 和保活页面。Browser 使用单一页面区域和紧凑的导航、反馈工具栏。本包不会向被访问内容注入 Electron 或 Node 能力。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Browser 在 Web profile 中默认禁用，在 Desktop 中默认启用。Web 用户可通过 profile patch 启用随附条目。可以从右侧 Sidebar guide 打开 **浏览器**并输入 HTTP(S) URL。Chat 的[链接偏好](../ui-chat/README.zh.md)选择**应用内侧边栏**时，HTTP(S) 链接会在此打开。不带 scheme 的主机名会补全为 HTTPS。公共目标与 loopback 目标使用相同的默认 sandbox。每次 guide 操作或委托到此的消息链接操作都会创建一个新的 Browser tab。

Desktop 浏览器标签页绑定到所属聊天，并保留 Chromium 登录存储。接管会停止 Agent 操作；恢复 Agent 会将控制权交回所属聊天。工具栏不再提供设备模式切换。Agent 浏览器操作和所有权见 [Desktop 包](../../../apps/desktop/README.zh.md)。

### 何时选择

当 Web 页面需要保留在当前 Session 旁时，选择 Browser。本地文件使用 [Document Preview](../ui-sidebar-documentpreview/README.zh.md)；站点拒绝 iframe 嵌入或需要本包不授予的浏览器 capability 时，使用明确的外部浏览器操作。

### 最小配置

本包没有插件配置字段。Web profile 通过其 profile patch 启用随附条目：

```yaml
- id: ui-sidebar-browser
  disabled: false
```

Client 插件可以调用 `ctx.sidebarRight.openTab('browser', { params: { url } })` 打开 tab。可选 URL 会在导航前接受与地址栏输入相同的校验。

命令 `browser.new` 在焦点停靠分栏打开独立浏览器页，替换开始页并保留已有内容页。从聊天区或浮动内容页触发时，使用活动停靠分栏。桌面默认键在 macOS 上为 Cmd+T，在 Windows 上为 Ctrl+T；Windows 和 macOS Web 使用[快捷键服务的平台默认值](../shortcuts/README.zh.md)；Linux Web 默认不绑定此命令。开始页按钮使用蓝色地球图标，并在按钮内显示有效快捷键，不额外弹出重复提示。

工具栏使用带无障碍标签的图标按钮进行导航、标签页控制和标注。**标注网页**会捕获当前视口，并在页面上显示选择、区域、绘制、擦除和撤销工具及备注输入框。取消或按 Escape 会丢弃标注。捕获会切换为人工控制，直到你选择**恢复 Agent**。标注期间无法导航或恢复 Agent。**添加到对话**会将标注 PNG、备注、页面标题、地址及元素信息加入当前聊天草稿待检查。页面提供 React 开发元数据时，元素信息包含组件名称和源位置。普通 Desktop 标签页保留标题及地址检查点。保存账号的标签页保留配置的起始地址。通过工具栏菜单管理保存的账号和加密登录信息。

使用备注输入框旁的麦克风向该字段听写。麦克风使用[语音输入组合包](../../experimental/voice-input-bundle/README.zh.md)。如果尚未完成设置，点击控件会打开语音设置。停止录制后会转写语音。检查文字后选择**添加到对话**。关闭标注会取消正在进行的听写。

地址栏最多建议十个最近地址。在 Windows 上，建议来自当前项目的历史记录，并根据页面标题或地址匹配。其他桌面平台使用当前标签页的最近地址。点击建议，或用方向键选中后按 Enter，即可重新打开。

在 Windows 的空白普通标签页中，**本地服务器**列出可通过本机回环地址访问的网页服务器。点击任意一项可在当前标签页打开。**最近使用**为每个项目保留最多 50 条访问记录，重启后仍可查看，并在可用时显示上次访问时间和网站图标。通过保存的配置访问过的页面会显示配置名称，点击后会用该配置重新打开。可以逐项移除记录。无痕访问保持私密，保存的地址会去除凭据、查询字符串和片段。项目外的会话各自保存历史记录。

在**远程开发预览**中输入 SSH 主机或别名，然后选择**查找服务器**。Windows OpenSSH 必须已信任该主机，并能无提示登录。查找功能使用远程主机上的 POSIX shell、`curl` 和 `ss` 或 `lsof`，列出可从主机回环地址访问且有响应的 HTTP 服务。选择结果即可转发并在当前标签页打开。也可以直接输入开发服务器的 HTTP 地址，例如 `http://localhost:3000/`，再选择**打开预览**。使用浏览器工具栏为网页添加批注并放入聊天草稿。相对链接和同源 WebSocket 通过预览访问。指向 `localhost` 的绝对地址会在 Windows 本机打开。从空白标签页断开预览或退出桌面应用后，预览地址即失效，且不会保存到历史记录。

在 Desktop 中，导航期间会显示**停止加载**，取代**刷新**。**网页操作**菜单可忽略 HTTP 缓存刷新已加载的页面，也可将截图和页面信息添加到聊天草稿。在人工控制的普通标签页中选择**在网页中查找**，可在原生页面中突出显示匹配项。在 Windows 中，将焦点放在浏览器标签页上后按 Ctrl+F，即可打开查找。Enter 选择下一个匹配项，Shift+Enter 选择上一个，Escape 清除高亮并关闭查找。**在响应式预览中打开**会在单独的标签页中打开当前普通页面，并提供[手机和平板控件](../ui-device-preview/README.zh.md)。

在 Windows 中，按 Ctrl+Shift+T 可重新打开当前会话中最近关闭的普通或保存账号的浏览器标签页。普通标签页从最后记录的地址开始新的导航历史。保存的账号标签页打开当前配置的起始页。最近关闭的地址保留到应用关闭。

在**设置 → 浏览器**中为 Desktop 的新普通标签页选择初始缩放、视口和网页外观。视口可以填满面板，也可以使用手机或平板预设。选择**自定义尺寸**，输入网页缩放为 100% 时的宽度和高度（像素），然后选择**保存尺寸**。**跟随系统**使用 Desktop 当前的外观。**浅色**或**深色**会向支持的站点请求对应的配色。选项保存在本机，重启 Desktop 后继续生效。已打开的标签页保留其初始设置。

在 Windows 中，选择**网页操作 → 外观**可将当前标签页切换为**跟随系统**、**浅色**或**深色**。同一菜单中的**清除缓存**可清除当前配置的 HTTP 缓存。**清除 Cookie**需要确认，因为共享同一配置的标签页可能会退出登录。对于连接了 MCP 的配置，请使用配置控制中的**退出登录**清除验证信息并重置账号访问权限。

在接管的普通 Desktop 标签页中，打开**网页操作 → 视口**选择预设，或恢复**填满面板**。使用标签页工具栏中的**视口控制**输入宽度和高度、拖动边缘或角点，或旋转视口。按 Enter 应用输入值，按 Escape 恢复原值。聚焦拖动手柄后，按方向键可调整一个像素，按 Shift 加方向键可调整十个像素。启用**锁定宽高比**后，更改宽度或高度会同步调整另一项。网页保持加载，更改仅用于当前标签页。停止录制和共享后可使用视口控制。

选择用于 Desktop 地址栏文字搜索的**搜索引擎**，默认为 DuckDuckGo。要使用其他服务，请选择**自定义**，输入 HTTP(S) 模板（如 `https://example.com/search?q=%s`），然后点击**保存搜索网址**。浏览器将编码后的搜索词填入 `%s` 所在位置。输入域名或完整的 HTTP(S) 地址即可直接访问。访问只有一个词的本地主机名时，请加上协议或端口。**网页链接默认打开方式**控制聊天中的网页链接是在内置浏览器还是在系统浏览器中打开。

Desktop 的**设置 → 浏览器**默认开启**自动显示浮动预览**。助手打开的标签页会悬浮在对话上方。收起右侧边栏时，当前打开的浏览器标签页会移到浮动面板。使用面板上的停靠按钮可将页面移回侧边栏。关闭该设置后，助手会在侧边栏打开标签页，收起侧边栏时也不会自动悬浮当前标签页。

在 Windows 中，接管普通标签页后，选择**网页操作 → 在独立窗口中打开预览**。预览窗口仅供查看，可调整大小，并保持在其他窗口上方。选择**停靠预览**或关闭窗口，即可回到已加载的原页面。关闭标签页也会关闭其预览窗口。

在**设置 → 浏览器 → 助手浏览器权限**中选择项目，开启或关闭**允许助手使用浏览器**。项目默认开启该权限。关闭后立即阻止该项目的对话使用内置浏览器工具，包括打开标签页、点击、读取页面和截图。你仍可手动浏览相同的标签页。选项保存在当前安装中，项目重命名后继续有效。

在**设置 → 浏览器**中选择**默认网站配置**。从右侧栏引导选择**浏览器**或使用新建浏览器快捷键时，新标签页会使用该配置的存储，并打开已设置的起始页面。选择**无默认配置**可打开空白普通标签页。偏好保存在本机，重启后仍用于新建标签页。带有明确地址或账号的聊天链接和浏览器操作会使用其提供的导航参数。

**接管**后，在**网页操作**中选择**缩放**可调整页面比例。在普通标签页中，**打开开发者工具**会在单独的窗口中打开 Chromium 检查器。**录制页面**最多可录制 60 秒可见标签页画面，不含音频。结束录制后，请在离开页面前选择**保存 WebM**。选择**与已配对的 Android 手机共享**，可在已配对的 Harnessy Android 应用的**实时浏览器**中观看可见标签页。使用网页查看器时，选择**共享实时画面**，然后选择**复制查看链接**。网页观看需要启用[私有浏览器访问](../../../apps/desktop/README.zh.md#legacy-private-browser-access)并通过现有网页登录。嵌入式框架加载时会继续共享。在 Desktop 或查看页面中选择**停止共享**即可结束共享。共享也会在 15 分钟后，或主页面、可见性或控制权发生变化时结束。

在**设置 → 浏览器 → 录制设置**中可选择每秒 8、15、24、30 或 60 帧，并开启鼠标点击圈或按键提示。所选帧率是录制目标，实际帧率取决于捕获和编码速度。按键提示显示导航键的名称，输入文字时使用通用提示。更改保存在本机，并在下一次录制时生效。

在由你控制的普通 Windows 标签页中，点击相机按钮即可保存 PNG 截图。按住 Shift 点击相机开始录制，再点一次即可停止并保存 WebM。两种文件都保存在**下载 → Harnessy Browser**中。保存通知提供**复制路径**和**在资源管理器中显示**，截图还可以选择**复制图片**。

在 Windows 上，从你控制的标签页启动的网站下载会保存到**下载**文件夹。如果已有同名文件，下载的副本会在文件名后加上序号。登录按钮可打开使用同一浏览器配置的独立窗口。标题会显示当前网站的来源，登录后可返回打开它的标签页。关闭标签页或将控制权交还智能体时，相关登录窗口也会关闭。

打开**保存的网站配置 → 新建网站配置**并输入名称，即可创建可重复使用的个人配置。使用该配置打开的标签页共享网站数据和登录状态，重启 Desktop 后仍可使用。可以设置起始网址，也可以留空打开空白标签页。个人配置仅供手动浏览。若要连接 MCP，请输入网址并选择已启用且已连接的服务器。下拉列表与**设置 → MCP 服务器**使用相同的服务器列表。选择**重试**可保留草稿并重新加载列表。不带协议的主机名默认使用 HTTPS。保存的起始网址不能包含凭据、查询参数或片段。

打开**保存的网站配置 → 新建无痕标签页**可开始独立的内存会话。每个无痕标签页具有自己的 Cookie 和网站数据。关闭标签页会清除该会话。标签页恢复和关闭记录不包含无痕网址或网页标题。无痕标签页仅供手动浏览。

在**已保存的网站配置**中选择**导入浏览器配置**，可从导出的 HTML 书签文件选择一条书签，或从格式为 `{"version":1,"profiles":[{"name":"Example","url":"https://example.com/"}]}` 的 JSON 文件选择一条记录。选择一个网站，确认其名称和起始地址，再填写保存配置表单。请在新配置中单独登录。导入只读取名称和网站地址。

在 Windows 上，选择**已保存的网站配置 → 导入浏览器登录会话**，查找 Windows 标准目录中的 Firefox、Zen 和 Helium 配置。选择来源和新建或现有的 Harnessy 配置，再确认网站和目标。现有配置会保留标识、MCP 连接和其他 Cookie。导入会关闭其已打开的标签页，关闭智能体访问，并使用导入的 Cookie 打开起始页。没有起始地址的个人配置会使用在向导中输入的网站作为起始页。

在 Windows 桌面端，新建网站配置时可选择**从浏览器导入登录会话**。退出源浏览器，Firefox 或 Zen 请选择配置目录中的 `cookies.sqlite`，Helium 请选择配置文件夹。在原生对话框中确认网站。Harnessy 仅复制此主机名下仍有效的持久 Cookie 到新配置。Helium 导入支持 Windows 同一用户的标准加密。容器和分区 Cookie、其他主机的 Cookie 以及 localStorage 等存储保留在源浏览器中。打开该网站，检查它是否接受复制的登录会话。智能体访问初始关闭。

Chromium 拒绝信任网站证书的签发方时，标签页会提供重试及在系统浏览器中检查网址的操作。主框架收到有效的 HTTP 响应后会清除之前的错误。[Desktop 包](../../../apps/desktop/README.zh.md#local-https-devices)说明公共网站和本地设备的证书验证方式。

打开已有的保存配置不要求其配对 MCP 服务器保持连接或配置不变；旧版配对请求的恢复操作仍会验证该绑定。在账号菜单中，**编辑网址**可修改保存的起始地址，无需重建配置，也不会清除浏览器存储或加密登录信息。保存后会在原标签页位置打开新地址。更换源地址需要原生确认；网站 Cookie 仍受原域名限制。取消或保存失败会保留旧地址。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

### 协议策略

地址解析器接受 HTTP 与 HTTPS，包括 loopback 目标。`file:` URL、脚本/data/blob 输入、内嵌凭据、DSH 应用自身 origin 和畸形地址会被拒绝。本地文件由 Document Preview 负责渲染。

### Iframe 载体

Web 默认使用 `sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox"`。frame 没有直接的下载或顶层导航 flag。popup 会脱离 sandbox；在 Web 中，逃逸的 popup 会保留 opener，并可以导航顶层应用。被访问的 origin 可以使用自身 Cookie 与 Web storage，但跨域目标无法读取 DSH DOM、storage 或 API 响应。iframe 不发送 referrer，也不添加包自有的 Permissions Policy，因此浏览器默认策略与用户授权生效。toolbar 可以为当前 tab occurrence 移除 sandbox；该选择不持久化。未受 sandbox 约束的页面可以按浏览器 activation 规则导航顶层应用，并使用下载、模态对话框和输入锁定。本包不代理或探测远程页面。

Web 记录 toolbar 提交和 typed tab 打开。导航状态机把每个受控 revision 的第一次 iframe load 视为已知，把后续 load 视为页面已经变化到不可读取 URL 的证据。进入 unknown 状态后，地址会显示标记，后退、前进和外部打开会禁用，刷新则返回最后一个受控 URL。body 重挂载时会重新加载应用最后已知的 URL，并且仅在尚无受控目标时使用可选初始 URL。不产生 iframe load 的 History API 与 fragment 变化仍不可见。iframe `error` event 会显示临时加载失败 notice，直到下一个受控加载，但不会改变 URL history。

### Controller

Desktop 向私有 [Browser 响应式集成](../ui-device-preview/README.zh.md)提供以纯类型声明共享的 `nativeBrowser` 页面服务。使用者负责页面销毁。普通页面可以在不导航的情况下应用固定 CSS 视口尺寸；已保存账号页面不提供视口操作。原生命令成功后的通知标识精确租约及已确认尺寸，释放操作则在实际等待 guest 结束前撤销关联。

每个 tab 的 `BrowserController` 负责地址校验、命令和显式恢复。`BrowserFrame` 提供与载体无关的导航状态；`IframeImpl` 使用 `BrowserNavigation`，`ElectronWebViewImpl` 仅为普通 tab 观察 Chromium history。`BrowserPresentation` 负责 DOM 的物理挂载。Session 所有的 `WebsiteRequestSession` 维护有界请求列表与精确 claim；每个已保存账户页面负责自身的准入、撤销和清理等待。销毁会同步停止请求列表观察，并在不等待原生清理完成的情况下撤下控件。它会等待准入和 guest 释放，包括迟到的获取结果；失败的清理仍可等待，并阻止复用。框架绑定的 Browser、profile 和 request hook 提供快照；组件只接收普通 callback，不接收 provider 或 observable 对象。

Desktop Main 管理 guest lease、标签页所有权、人工控制、账号存储和加密登录保险库。Preload 提供限定范围的人工控制，以及有界的标注捕获和选择。共享声明通过 `/types` 提供；Host 与 Client 分别编译。Desktop 在切换 Session 或折叠时保留账号标签页。标签页所有权跟随聊天，不绑定单次执行代次。旧版保存账号请求准入仍独立用于配对 MCP 工具。

页面刷新快捷键调用工具栏使用的同一重载操作。其 Tooltip 和 ARIA 组合随有效绑定更新。Desktop 通过所属窗口路由已批准 guest 中的有效快捷键；获焦 webview 必须仍持有该 guest 的租约。Web 保留浏览器专用组合。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [右侧 Sidebar](../../../docs/subsystems/sidebar-right.zh.md)——tab composition、导航与生命周期。
- [Document Preview](../ui-sidebar-documentpreview/README.zh.md)——本地源码、Markdown、图片、HTML 与 PDF 渲染。
- [Sidebar Browser 决策](../../../.agents/notes/implemented/feature/2026-09-16-sidebar-browser.zh.md)——iframe 行为与 controller 所有权。
- [Desktop Browser 决策](../../../.agents/notes/implemented/feature/2026-09-20-desktop-browser-webview.zh.md)——webview 租约、CWD 存储分组与手动恢复。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本 Client 插件仅提供 Browser 呈现，不注册工具、prompt 或 Session event，也不向模型暴露访问的页面内容。

#### KV Cache 影响

无；浏览内容与人工请求控件不进入模型请求，`website_profiles` 和 `website_prepare` 则由独立的 Desktop Host 注册。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

隔离策略有意放弃部分浏览器兼容性：

- 很多站点拒绝 iframe 嵌入，或需要默认 sandbox 不向 frame 授予的下载与顶层导航。HTTPS 应用还可能按 mixed-content 策略阻止公共 HTTP 页面。关闭 sandbox 会用自身限制换取兼容性，但不会绕过 mixed-content 或 private-network 策略。未受 sandbox 约束的 frame 可以按浏览器 activation 规则导航顶层应用，并使用下载、模态对话框和输入锁定。该模式不会按 Browser tab 隔离被访问 origin 的 Cookie，也无法阻止 iframe 内页面自行选择后续 URL。
- 在 Web 中，逃逸出 sandbox 的 popup 会保留 opener，并可以通过该链导航顶层应用。Desktop 会单独处理 popup 创建。
- 后续 iframe load 能表明发生了导航，但无法给出新的跨域 URL。History API 与 fragment 变化可能仍不可见；状态变成 unknown 后，Web 的后退与前进不可用。
- 出于安全原因，浏览器会隐藏很多 iframe 失败：DNS、TLS、mixed-content、CSP 与 `X-Frame-Options` 失败可能触发 `load`，也可能不提供可操作 event，而不是触发 `error`。加载失败 notice 只能作为 best-effort 提示。
- 普通 tab 只要仍在 Sidebar 布局中，就会跨刷新与插件卸载保留标题/URL 检查点；已保存账户 tab 改为保留 profile id 与配置的起始 URL。关闭 tab 会删除其检查点。重启恢复不恢复页面内存、未保存的表单、Chromium history 或请求授权。
- 本地文件会被拒绝，并继续由 Document Preview 负责。
- 普通 Desktop tab 按规范化的工作区 CWD 共享进程内存储分区；未解析的 Workspace 按 Session 隔离。[本地 HTTPS 设备标签页](../../../apps/desktop/README.zh.md#local-https-devices) 改用全新且限定于源地址的分区；证书接受及登录存储不跨标签页共享，存储切换会在原 guest 实际释放后替换它。已保存账户 tab 使用独立持久分区，认证一直保留到成功退出或遗忘。清理会撤销权限，等待每个 guest 释放，即使同批其他释放失败，然后清除 storage、cache、认证和连接。任何清理等待失败都会保留存储并阻止使用该 profile；中断的清理在重启后仍保持阻止状态。持久化不防止同一 OS 用户读取 Cookie。guest 权限、下载与原生 popup 均被拒绝；通过检查的 HTTP(S) popup 请求会打开 Sidebar tab。Host 地址过滤不是通用私网或 DNS-rebinding 防火墙。
- Desktop Agent 浏览器操作使用原生预览工具集和标签页所有权。旧版保存账号工具保留独立的配对 MCP 授权与结果不确定时的锁。标注选择读取顶层文档。组件信息取决于被检查的构建所提供的 React 元数据。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>

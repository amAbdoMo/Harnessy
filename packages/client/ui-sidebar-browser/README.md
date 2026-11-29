---
description: "Right-Sidebar browser tabs for sandboxed HTTP(S) pages, including loopback services."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-sidebar-browser

English | [中文](README.zh.md)

## Summary

Browse HTTP(S) pages, including loopback services, inside independent right-Sidebar tabs. Web uses an iframe with application-managed history; Desktop uses Electron `<webview>` with native navigation history and retained pages. Browser uses one page surface with a compact navigation and feedback toolbar. The package never injects Electron or Node access into visited content.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Browser is disabled by default in Web profiles and enabled on Desktop. Enable the shipped entry through the Web profile patch to use it. Open **Browser** from the right-Sidebar guide and enter an HTTP(S) URL. Chat HTTP(S) links open here when the [link preference](../ui-chat/README.md) selects **In-App Sidebar**. A host name without a scheme becomes HTTPS. Public and loopback targets use the same default sandbox. Each guide action or delegated message-link activation creates another Browser tab.

Desktop browser tabs bind to their chat while preserving Chromium sign-in storage. Take control stops agent actions; Resume agent returns control to the owning chat. The toolbar has no device-mode switches. Agent browser operations and ownership are described in the [Desktop package](../../../apps/desktop/README.md).

### When to choose it

Choose Browser for a Web page that should remain beside the current Session. Choose [Document Preview](../ui-sidebar-documentpreview/README.md) for local files, and use the explicit external-browser action when a site refuses iframe embedding or needs browser capabilities this package withholds.

### Minimal configuration

The package has no plugin configuration. A Web profile enables the shipped entry through its profile patch:

```yaml
- id: ui-sidebar-browser
  disabled: false
```

Client plugins can open a tab through `ctx.sidebarRight.openTab('browser', { params: { url } })`. The optional URL passes the same validation as address-bar input before navigation.

The `browser.new` command opens a separate Browser page in the focused dock pane, replacing a guide and retaining existing content pages. From the conversation or a floating content page, it uses the active dock pane. Desktop defaults to Cmd+T on macOS and Ctrl+T on Windows; Windows and macOS Web use the [shortcut service’s platform defaults](../shortcuts/README.md); Linux Web leaves the command unbound. The guide button uses a blue globe and displays the effective shortcut inline without a duplicate tooltip.

The toolbar uses labeled icon buttons for navigation, tab control and annotation. **Annotate page** captures the current viewport and opens inline Select, Region, Draw, Erase and Undo tools with a comment field. Cancel or Escape discards the annotations. Capturing takes human control until you select **Resume agent**. Navigation and agent resume stay unavailable while annotation is open. **Add to chat** puts the annotated PNG, comment, page title, address, and element details in the current chat draft for review. When the inspected page exposes React development metadata, element details include the component name and source location. Ordinary Desktop tabs retain title and address checkpoints. Saved-account tabs retain their configured landing URL. Manage saved accounts and encrypted logins in the toolbar menus.

Use the microphone beside the annotation comment to dictate into that field. The microphone uses the [Voice input bundle](../../experimental/voice-input-bundle/README.md). If setup is pending, the control opens voice setup. Stop to transcribe, review the text, then choose **Add to chat**. Closing the annotation cancels in-progress dictation.

The address field suggests up to ten recent addresses. On Windows it uses the current project's history and matches the page title or address. Other Desktop platforms use recent addresses from the live tab. Select a suggestion or use the arrow keys and Enter to reopen it.

In a blank ordinary Windows tab, **Local servers** lists web servers reachable on this PC through loopback. Click one to open it in the current tab. **Recently used** keeps up to 50 visits per project across restarts, with last-visited times and site icons where available. Entries from saved profiles show the profile name and reopen in that profile. You can remove individual entries. Incognito visits stay private, and saved addresses omit credentials, query strings, and fragments. Chats outside a project have separate history.

In **Remote development previews**, enter an SSH host or alias and select **Find servers**. Windows OpenSSH must already trust the host and be able to sign in without prompting. Discovery uses a POSIX shell, `curl`, and either `ss` or `lsof` on the remote host to list responding HTTP listeners reachable from its loopback addresses. Select a result to forward and open it in the current tab. You can also enter the dev server's HTTP address, such as `http://localhost:3000/`, and choose **Open preview**. Annotate the page and add the result to the chat draft using the browser toolbar. Relative links and same-origin WebSockets use the preview. An absolute URL pointing at `localhost` opens on the Windows PC. The preview address expires when you disconnect it from a blank tab or quit Desktop and is omitted from saved history.

On Desktop, **Stop loading** replaces **Reload** during a navigation. The **Page actions** menu can reload a loaded page without the HTTP cache or add a screenshot and page details to the chat draft. Choose **Find in page** on a human-controlled ordinary tab to highlight matches in the native page. On Windows, press Ctrl+F while the browser tab has focus. Enter selects the next match, Shift+Enter selects the previous one, and Escape clears highlights and closes search. **Open responsive preview** opens the current ordinary page in a separate tab with [phone and tablet controls](../ui-device-preview/README.md).

On Windows, press Ctrl+Shift+T to reopen the most recently closed ordinary or saved-profile browser tab in this chat. An ordinary tab opens at its last recorded address with fresh navigation history. A saved-profile tab opens at the profile’s current landing page. Recently closed addresses are available until the app closes.

Open **Settings → Browser** to choose the starting zoom, viewport, and page appearance for new ordinary Desktop tabs. The viewport can fill the panel or use a phone or tablet preset. Choose **Custom size**, enter width and height in pixels at 100% page zoom, then select **Save size**. **System** uses the current Desktop appearance. **Light** or **Dark** requests that color scheme from sites that support it. Choices save locally and carry over when Desktop restarts. Open tabs keep the choices they started with.

In Windows, choose **Page actions → Appearance** to change the current tab to **System**, **Light**, or **Dark**. In the same menu, **Clear cache** removes the current profile's HTTP cache. **Clear cookies** asks first because tabs sharing that profile can be signed out. For an MCP-linked profile, use **Sign out** in its profile controls to clear authentication and reset account access.

In an ordinary Desktop tab you control, open **Page actions → Viewport** to choose a preset or return to **Fill panel**. Use **Viewport controls** in the tab toolbar to enter a width and height, drag an edge or corner, or rotate the viewport. Enter applies a field and Escape restores its value. A focused handle resizes with the arrow keys or Shift+arrow for ten pixels. **Lock aspect ratio** links the dimensions so changing one adjusts the other. The page stays loaded, and changes apply to the current tab. Viewport controls are available while recording and sharing are stopped.

Choose **Search engine** for text searches from the Desktop address bar. DuckDuckGo is the default. To use another service, select **Custom**, enter an HTTP(S) template such as `https://example.com/search?q=%s`, and select **Save search URL**. The browser encodes the search terms and inserts them in place of `%s`. Enter a domain or a full HTTP(S) address to navigate directly. To open a single-word local hostname, include its protocol or port. **Open chat links in** controls whether web links in chat open in the built-in browser or the system browser.

**Auto-show floating preview** is on by default in **Settings → Browser** on Desktop. Agent-opened tabs appear in a floating panel over the chat. Collapsing the right sidebar moves its active Browser tab to a floating panel. Use the panel’s dock button to return the page to the sidebar. Turn the setting off to open agent tabs in the sidebar and collapse it without floating the active tab.

On Windows, choose **Page actions → Open separate preview window** in an ordinary tab you control. The view-only window can be resized and stays above other windows. Select **Dock preview** or close the window to return to the same loaded page. Closing the tab also closes its preview.

Under **Settings → Browser → Agent browser access**, select a project and turn **Allow agent browser access** on or off. Projects start with access on. Turning it off blocks the built-in Browser tools for that project’s chats immediately, including opening tabs, clicking, reading pages and taking screenshots. You can still browse the same tabs manually. The choice saves on this installation and follows the project when it is renamed.

Choose **Default browser profile** in **Settings → Browser** to use its storage when you select **Browser** in the right-sidebar guide or press the new-browser shortcut. The tab opens at the profile’s starting page if it has one. Choose **No default profile** to open a blank ordinary tab. The preference saves on this desktop and is used for new tabs after a restart. Chat links and browser actions with an explicit address or account use their supplied navigation.

With **Take control** active, choose **Zoom** from **Page actions** to change the page scale. On an ordinary tab, **Open developer tools** opens Chromium’s inspector in a separate window. **Record page** captures up to 60 seconds of the visible tab as a silent video. Stop the recording and select **Save WebM** before leaving the page. Choose **Share with paired Android phones** to send the visible tab to **Live browser** in the already paired Harnessy Android app. For the Web viewer, choose **Share live view**, then **Copy viewer link**. Web viewing requires [private browser access](../../../apps/desktop/README.md#legacy-private-browser-access) and its existing Web sign-in. Sharing continues while embedded frames load. Select **Stop sharing** on Desktop or in the viewer to end the share. Sharing also ends after 15 minutes or when the main page, visibility or control changes.

Open **Settings → Browser → Recording settings** to choose 8, 15, 24, 30, or 60 frames per second and turn on mouse click rings or key press badges. The selected rate is a target, and the recorded rate depends on capture and encoding speed. The badges show named navigation keys and a generic marker for typing. Changes save locally and apply to the next recording.

In an ordinary Windows tab you control, click the camera to save a PNG. Shift-click the camera to start recording, then click it again to stop and save a WebM. Both go to **Downloads → Harnessy Browser**. The save notification offers **Copy path** and **Show in Explorer** for either file and **Copy image** for screenshots.

On Windows, a website download you start from a tab you control saves to **Downloads**. If a file with that name already exists, the downloaded copy receives a numbered suffix. A sign-in button can open a separate window that uses the same browser profile. The title shows the current website’s origin, and the sign-in can return to the tab that opened it. Closing the tab or handing it back to the agent closes its sign-in windows.

Open **Saved website profiles → New saved profile** and enter a name to make a reusable personal profile. Its website data and sign-ins are shared by tabs opened with that profile and carry over after Desktop restarts. Enter a starting page or leave the address blank. Personal profiles are for manual browsing. To link a website to MCP, enter its address and choose an enabled, connected server. The dropdown uses the server list from **Settings → MCP Servers**. **Retry** reloads that list while keeping the draft. A bare host name uses HTTPS. Saved starting addresses exclude credentials, queries and fragments.

Open **Saved website profiles → New incognito tab** for a separate in-memory session. Each incognito tab has its own cookies and site data. Closing the tab clears that session. Tab restoration and closed-tab history exclude its addresses and page titles. Incognito tabs are for manual browsing.

Choose **Import browser profile** from **Saved website profiles** to use a bookmark from an exported HTML file or an entry from a JSON file with the format `{"version":1,"profiles":[{"name":"Example","url":"https://example.com/"}]}`. Select one website, review its name and landing address, then finish the saved-profile form. Sign in separately in the new profile. The import reads only names and website addresses.

On Windows, choose **Saved website profiles → Import browser sign-in** to find Firefox, Zen, and Helium profiles in their standard Windows folders. Select a source and a new or existing Harnessy profile, then confirm the website and destination. An existing profile keeps its identity, MCP connection, and unrelated cookies. The import closes its open tabs, turns off agent access, and reopens its landing page with the imported cookies. A blank personal profile uses the website entered in the wizard as its landing address.

In Windows Desktop, select **Import sign-in from** while creating a saved website profile. Close the source browser and choose `cookies.sqlite` for Firefox or Zen, or choose the profile folder for Helium. Confirm the site in the native dialog. Harnessy copies unexpired, persistent cookies for the exact hostname to the new profile. Helium import supports standard same-user Windows encryption. Container and partitioned cookies, other hosts, and storage such as localStorage stay in the source browser. Open the site to check whether it accepts the copied sign-in. Agent access starts disabled.

When Chromium rejects a site's certificate authority, the tab gives you actions to retry or check the address in your system browser. A successful main-frame HTTP response clears the previous error. The [Desktop package](../../../apps/desktop/README.md#local-https-devices) describes certificate verification for public sites and local devices.

Opening an existing saved profile does not require its paired MCP server to remain connected or unchanged; legacy paired-request Resume still verifies that binding. In the account menu, **Edit URL** changes the saved landing address without recreating the profile or clearing its browser storage and encrypted login. Saving opens the new address in the same tab position. A different origin requires native confirmation; site cookies remain subject to their original domain. A cancelled or failed save retains the old address.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Protocol policy

The address parser accepts HTTP and HTTPS, including loopback targets. It rejects `file:` URLs, script/data/blob input, embedded credentials, the DSH application origin, and malformed addresses. Document Preview owns local-file rendering.

### Iframe carrier

Web uses `sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox"` by default. The frame has no direct download or top-navigation flag. Popups leave the sandbox; in Web, an escaped popup retains its opener and can navigate the top-level application. The visited origin can use its own cookies and Web storage but a cross-origin target cannot read DSH DOM, storage, or API responses. The iframe sends no referrer and adds no package-owned Permissions Policy, so browser defaults and user grants apply. The toolbar can remove the sandbox for the current tab occurrence; the choice is not persisted. An unsandboxed page can navigate the top-level application under browser activation rules and use downloads, modal dialogs, and input locks. The package does not proxy or probe remote pages.

Web records toolbar submissions and typed tab opens. A navigation state machine treats the first iframe load for each controlled revision as known and a later load as proof that the page changed to an unreadable URL. In that unknown state the address is marked, Back, Forward, and external-open are disabled, and Reload returns to the last controlled URL. A remounted body reloads the latest application-known URL and uses its optional initial URL only before the first controlled target. History API and fragment changes that emit no iframe load remain invisible. An iframe `error` event displays a transient load-failure notice until the next controlled load without changing URL history.

### Controller

Desktop provides the type-only `nativeBrowser` page service to the private [Browser responsive integration](../ui-device-preview/README.md). Consumers own page disposal. Ordinary pages can apply fixed CSS viewport metrics without navigation; saved-account pages expose no viewport operation. Successful native command notifications identify the exact lease and acknowledged geometry, while release revokes the association before physical guest drainage.

Each tab's `BrowserController` owns address validation, commands, and explicit restoration. `BrowserFrame` supplies carrier-neutral navigation state; `IframeImpl` uses `BrowserNavigation`, while `ElectronWebViewImpl` observes Chromium history only for ordinary tabs. `BrowserPresentation` owns physical DOM attachment. A Session-owned `WebsiteRequestSession` maintains the bounded request roster and exact claims; each saved-account page owns its admission, revocation, and drainage. Disposal stops roster observation synchronously and withdraws controls without waiting for native drainage. It joins admission and guest releases, including late acquisitions; failed drainage remains joinable and blocks reuse. Framework-bound Browser, profile, and request hooks supply snapshots; components receive plain callbacks, never providers or observable objects.

Desktop Main owns guest leases, tab ownership, human control, account storage and the encrypted login vault. Preload exposes scoped human controls and bounded annotation capture/selection. Shared declarations use `/types`; Host and Client compile separately. Desktop keeps account tabs mounted across Session switches and collapse. Tab ownership follows the chat instead of one execution generation. Legacy saved-account request admission remains separate for paired MCP tools.

The page refresh shortcut calls the same reload operation as the toolbar. Its tooltip and ARIA key combination follow the effective binding. Desktop routes accepted shortcuts from an approved guest through its owning window; the focused webview must still carry that guest’s lease. Web leaves browser-reserved combinations unchanged.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Right Sidebar](../../../docs/subsystems/sidebar-right.md) — tab composition, navigation, and lifecycle.
- [Document Preview](../ui-sidebar-documentpreview/README.md) — local source, Markdown, images, HTML, and PDF rendering.
- [Sidebar Browser decision](../../../.agents/notes/implemented/feature/2026-09-16-sidebar-browser.md) — iframe behavior and controller ownership.
- [Desktop Browser decision](../../../.agents/notes/implemented/feature/2026-09-20-desktop-browser-webview.md) — webview leases, CWD storage grouping and manual restoration.

-----

<a id="model-experience"></a>
## Model Experience

None, as this Client plugin adds only Browser presentation, registers no tools, prompts, or Session events, and exposes no visited content to the model.

#### KV Cache effect

None; browsing and human request controls do not enter a model request, while `website_profiles` and `website_prepare` are registered by the separate Desktop Host.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The isolation policy deliberately gives up some browser compatibility:

- Many sites refuse iframe embedding or need downloads or top-level navigation withheld from the frame by the default sandbox. An HTTPS application can also block public HTTP pages as mixed content. Disabling the sandbox trades its restrictions for compatibility but does not bypass mixed-content or private-network policy. The unsandboxed frame can navigate the top-level application under browser activation rules and use downloads, modal dialogs, and input locks. It does not isolate the visited origin's cookies per Browser tab or prevent an in-frame page from choosing its own next URL.
- In Web, a popup that escapes the sandbox retains its opener and can use that chain to navigate the top-level application. Desktop handles popup creation separately.
- A later iframe load reveals that navigation occurred but not the new cross-origin URL. History API and fragment changes may remain invisible; Web Back and Forward are unavailable after the state becomes unknown.
- Browsers conceal many iframe failures for security: DNS, TLS, mixed-content, CSP, and `X-Frame-Options` failures may emit `load` or no actionable event instead of `error`. The load-failure notice is best-effort.
- Ordinary tabs retain title/URL checkpoints across reloads and plugin unload while present in Sidebar's layout; saved-account tabs retain the profile id and configured landing URL instead. Closing a tab removes its checkpoint. Restart restoration recovers neither page memory, unsaved forms, Chromium history, nor request grants.
- Local files are rejected and remain owned by Document Preview.
- Ordinary Desktop tabs share process-local storage partitions by canonical workspace CWD; unresolved Workspaces are isolated per Session. [Local HTTPS device tabs](../../../apps/desktop/README.md#local-https-devices) instead use fresh origin-scoped partitions; certificate consent and login storage do not cross tabs, and a storage transition replaces the guest after physical release. Saved-account tabs use separate persistent partitions, retaining authentication until successful sign-out or forgetting. Cleanup revokes authority, joins every guest release even after a sibling fails, then clears storage, cache, authentication, and connections. Any drainage failure preserves storage and blocks the profile; interrupted cleanup stays blocked after restart. Persistence does not protect cookies from the same OS user. Guest permissions, downloads, and native popups are denied; approved HTTP(S) popup requests open Sidebar tabs. Host-address filtering is not a general private-network or DNS-rebinding firewall.
- Desktop agent browser operations use the native preview toolkit and tab ownership. Legacy saved-account tools retain their separate paired MCP authorization and uncertain-outcome locks. Annotation selection reads the top document. Component details depend on React metadata exposed by the inspected build.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

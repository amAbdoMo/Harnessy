/** Electron shell: desktop project ownership, custom protocol, windows, and lifecycle. */

import { WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.ts'
import { openCloudWindow } from './cloud-window.ts'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification as ElectronNotification,
  powerMonitor,
  nativeTheme,
  net,
  protocol,
  session,
  safeStorage,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import {
  CUSTOM_HARNESS_PRODUCT,
  resolveDevelopmentCustomHarnessDesktopState,
  resolvePackagedCustomHarnessDesktopState,
  type CustomHarnessDesktopState,
} from '../../../scripts/custom-harness-product.mjs'
import { resolveDesktopPaths, type DesktopPaths } from './paths.ts'
import { DesktopProjectManager } from './project-manager.ts'
import { DesktopHostFatalError, DesktopHostProcess, DesktopHostUncleanExitError } from './host-process.ts'
import { DesktopPlatformView, PLATFORM_IPC, platformBounds } from './platform-view.ts'
import { installDesktopDirectoryPicker } from './directory-picker.ts'
import { installDesktopFileDrag } from './file-drag.ts'
import { installMicrophonePermissions } from './microphone-permissions.ts'
import { DesktopBackendController } from './backend-controller.ts'
import { DESKTOP_IPC, SCHEME, assertDesktopSender, parseDesktopNotificationPayload, type DesktopUpdateState } from './ipc.ts'
import { readDeviceInfo } from './device-info.ts'
import { desktopFullDownloadDetail, desktopUpdateReadyConfirmation, formatDesktopMessage, resolveDesktopLocale, resolveDesktopStartupLocale } from './locale.ts'
import { claimDesktopSingleInstance } from './single-instance.ts'
import { DesktopUpdateCoordinator } from './update-coordinator.ts'
import { DesktopCommandManager } from './command-management.ts'
import { serveWebDocument, authenticateWebHost, forwardWebRequest } from './web-document.ts'
import { pruneDesktopHostCookies } from './host-cookies.ts'
import { DesktopFatalRecovery } from './fatal-recovery.ts'
import { pruneCrashReports, RendererConsoleTail, writeCrashReport, type CrashReportSource } from './crash-report.ts'
import { openWelcomeWindow } from './welcome-window.ts'
import { WELCOME_IPC, needsWelcome, type WelcomeAuthentication, type WelcomeNotice } from './welcome-api.ts'
import { connectDesktopWelcome, type DesktopWelcomeBackend } from './welcome-backend.ts'
import { DesktopUpdateJournal } from './update-journal.ts'
import { DesktopUpdatePreparationError } from './update-error.ts'
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from './update-schedule.ts'
import { desktopUpdateErrorSummary, presentDesktopUpdate } from './update-presentation.ts'
import { desktopErrorState } from './startup-error.ts'
import { readDesktopLoginShellEnvironment, resolveDesktopLoginShellConfig } from './login-shell-environment.ts'
import { DesktopMandatoryUpdatePolicy, resolveDesktopPolicyConfig, type DesktopPolicyState } from './mandatory-update-policy.ts'
import { desktopClientMetadata, desktopClientVersion } from './client-metadata.ts'
import { DesktopMandatoryUpdateWindow } from './mandatory-update-window.ts'
import { DesktopPolicyTestAuth } from './policy-test-auth.ts'
import { DesktopUpdateDialog, type UpdateDialogOptions } from './update-dialog.ts'
import { readApplicationDialogTheme } from './application-dialog-theme.ts'
import { readDesktopRuntime } from './runtime-tree.ts'
import { DesktopBrowserGuests } from './browser-guests.ts'
import { DesktopBrowserPopout } from './browser-popout.ts'
import { discoverLocalBrowserServers } from './browser-local-servers.ts'
import { DesktopBrowserRemotePreviews } from './browser-remote-previews.ts'
import { DesktopBrowserPreview } from './browser-preview.ts'
import { BrowserProjectAccess, browserProjectId } from './browser-project-access.ts'
import type { DesktopBrowserLeaseId, DesktopWebsiteSessionImportSource, DesktopWebsiteSignInSourceId,
  DesktopWebsiteSignInSource } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import { captureBrowserAnnotation, pickBrowserElement } from './browser-annotation.ts'
import { DesktopBrowserCaptureFiles } from './browser-capture-files.ts'
import { DesktopDevicePreviews } from './device-preview.ts'
import { parseDevicePreviewAcknowledgement, parseDevicePreviewBinding, parseDevicePreviewId, parseDevicePreviewProjectId, parseDevicePreviewUnbinding } from './device-preview-protocol.ts'
import { DesktopWebsiteAuthority } from './website-authority.ts'
import { parseWebsiteProfileId } from './website-profiles.ts'
import { readFirefoxWebsiteCookies } from './firefox-website-cookies.ts'
import { readHeliumWebsiteCookies } from './helium-website-cookies.ts'
import { canImportWebsiteCookies } from './website-cookie-import.ts'
import { discoverWebsiteSignInSources } from './website-profile-sources.ts'
import { WebsiteProfileError } from './website-profile-errors.ts'
import { DesktopWebsiteCredentials, electronWebsiteCredentialProtector } from './website-credentials.ts'
import { DesktopWebsiteLogin, electronWebsiteLoginForm } from './website-login.ts'
import { installWebsiteRequestIpc } from './website-request-ipc.ts'
import { installDesktopShortcuts } from './keyboard.ts'
import { DesktopUpdateOverlays } from './update-overlay.ts'
import { DesktopQuitConfirmation } from './quit-confirmation.ts'
import { DesktopTray } from './tray.ts'
import { DesktopTaskbarUnread, installDesktopTaskbarIpc } from './taskbar-unread.ts'
import { DesktopBackgroundNotice } from './background-notice.ts'
import { DesktopPhoneConnection, installDesktopPhoneConnectionIpc } from './phone-connection.ts'
import { DesktopCompanion, installDesktopCompanionIpc } from './companion-native.ts'
import { windowsNotificationApplicationId, windowsNotificationShortcut } from './windows-notifications.ts'
import { registerWindowsToastIdentity, type LegacyWindowsToastShortcut } from './windows-notification-registration.ts'
import { DesktopNotificationActivation, NOTIFICATION_ACTIVATION_SCHEME, parseNotificationActivationArguments, parseNotificationActivationUri, windowsNotificationToastXml } from './notification-activation.ts'

const protocolNotifications = process.platform === 'win32' && app.isPackaged
const notificationActivation = new DesktopNotificationActivation()

let focusPrimaryWindow = (): void => {}
let stopForRecovery = async (): Promise<void> => {}
let shuttingDown = false
/**
 * Set by quit entries that must not ask: crash recovery exit and restart, and the
 * development restart command. The installer handoff has its own before-quit branch.
 */
let skipQuitConfirmation = false
let windowsLanguage: string | undefined
/**
 * Whether the backend has reached ready: false until the first ready, back to
 * false when a restart returns it to starting, frozen during shutdown so a
 * failure while tearing down a ready backend still reads as `running`.
 */
let backendReady = false
/** Error-level console output of the primary window, attached to crash reports. */
const rendererConsole = new RendererConsoleTail()

// Platform-conventional logs directory (macOS ~/Library/Logs/<name>, otherwise under userData);
// set before ready so the first fatal report already resolves under it.
app.setAppLogsPath()

function customHarnessDesktopState(): CustomHarnessDesktopState {
  const localApplicationData = process.env.LOCALAPPDATA ?? app.getPath('appData')
  const developmentData = join(localApplicationData, CUSTOM_HARNESS_PRODUCT.dataDirectoryName, 'Development')
  return app.isPackaged
    ? resolvePackagedCustomHarnessDesktopState(localApplicationData)
    : resolveDevelopmentCustomHarnessDesktopState(developmentData)
}

function configureCustomHarnessProductIdentity(state: CustomHarnessDesktopState): void {
  process.env.DSH_HOME = state.home
  process.env.DSH_AGENTS_HOME = state.agents
  process.env.CUSTOM_HARNESS_DATA_DIR = state.data
  process.env.CUSTOM_HARNESS_AGENTS_DIR = state.agents
  process.env.CUSTOM_HARNESS_LOG_DIR = state.logs
  process.env.CUSTOM_HARNESS_CACHE_DIR = state.cache
  app.setName(CUSTOM_HARNESS_PRODUCT.displayName)
  app.setAppUserModelId(windowsNotificationApplicationId(CUSTOM_HARNESS_PRODUCT.windowsAppId, app.isPackaged))
  app.setPath('userData', state.userData)
}

function currentDesktopPaths(): DesktopPaths {
  return resolveDesktopPaths(undefined, app.isPackaged ? undefined : process.env.DSH_DESKTOP_PROFILE_DIR)
}

function prepareCustomHarnessProductState(state: CustomHarnessDesktopState): void {
  for (const directory of [state.data, state.home, state.agents, state.logs, state.cache, state.userData]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
  }
  app.setAppLogsPath(state.logs)
}

async function prepareWindowsNotifications(): Promise<boolean> {
  const shortcut = windowsNotificationShortcut({
    platform: process.platform,
    packaged: app.isPackaged,
    roamingApplicationData: process.env.APPDATA ?? app.getPath('appData'),
    executable: process.execPath,
    // A shortcut whose icon comes from electron.exe would also become the
    // taskbar group's icon, overriding the unpackaged window's own icon; the
    // multi-size app icon keeps the real Harnessy logo at every scale.
    icon: app.isPackaged ? join(process.resourcesPath, 'icon.ico') : join(app.getAppPath(), 'resources', 'app-windows.ico'),
    displayName: CUSTOM_HARNESS_PRODUCT.displayName,
    applicationId: CUSTOM_HARNESS_PRODUCT.windowsAppId,
    // An unpackaged executable has no installer shortcut, so Windows would
    // answer toast clicks with a bare Electron launch; the arguments reopen
    // this development application against its own user data instead.
    ...(app.isPackaged ? {} : {
      launchArguments: `--user-data-dir="${app.getPath('userData')}" "${app.getAppPath()}"`,
    }),
  })
  if (shortcut === undefined) return true
  try {
    mkdirSync(dirname(shortcut.path), { recursive: true })
    const operation = existsSync(shortcut.path) ? 'update' : 'create'
    if (!shell.writeShortcutLink(shortcut.path, operation, shortcut.details)) {
      throw new Error('Windows rejected the Harnessy notification shortcut')
    }
    const registered = shell.readShortcutLink(shortcut.path)
    if (registered.appUserModelId !== shortcut.details.appUserModelId
      || win32.resolve(registered.target).toLowerCase() !== win32.resolve(shortcut.details.target).toLowerCase()
      || (registered.args ?? '') !== shortcut.details.args) {
      throw new Error('Windows retained an unexpected Harnessy notification shortcut identity')
    }
    let legacy: LegacyWindowsToastShortcut | undefined
    const legacyPath = join(dirname(shortcut.path), 'Electron.lnk')
    if (app.isPackaged && existsSync(legacyPath)) {
      let details: Electron.ShortcutDetails | undefined
      try { details = shell.readShortcutLink(legacyPath) } catch (error) {
        console.warn('Harnessy could not inspect a legacy notification shortcut.', error)
      }
      if (details !== undefined && details.appUserModelId === CUSTOM_HARNESS_PRODUCT.windowsAppId
        && win32.basename(details.target).toLowerCase() === 'electron.exe'
        && (details.args === undefined || details.args.trim() === '')) {
        legacy = { path: legacyPath, target: details.target, appUserModelId: details.appUserModelId,
          ...details.toastActivatorClsid === undefined ? {} : { toastActivatorClsid: details.toastActivatorClsid } }
      }
    }
    const repaired = await registerWindowsToastIdentity({ applicationId: shortcut.details.appUserModelId,
      displayName: shortcut.details.description, icon: shortcut.details.icon, executable: process.execPath,
      ...legacy === undefined ? {} : { legacy } })
    if (legacy !== undefined && !repaired) throw new Error('A conflicting Electron notification activator could not be verified')
    // Unpackaged Electron COM activation cannot restore the development launcher's runtime environment.
    // Its isolated identity is registered, but activity stays in the in-app notification center.
    return app.isPackaged
  } catch (error) {
    console.warn('Harnessy could not register its Windows notification identity.', error)
    return false
  }
}

function currentDesktopLocale(): ReturnType<typeof resolveDesktopLocale> {
  return resolveDesktopLocale(windowsLanguage ?? app.getLocale())
}
/** Quit without the task confirmation; the caller has already decided the application must stop. */
function quitWithoutConfirmation(): void {
  skipQuitConfirmation = true
  app.quit()
}
const recovery = new DesktopFatalRecovery({
  messages: () => currentDesktopLocale().messages,
  show: options => dialog.showMessageBox(options),
  stop: () => { shuttingDown = true; return stopForRecovery() },
  disablePlugins: async () => {
    const manager = new DesktopProjectManager(currentDesktopPaths(), runtimeResources())
    const backupPath = await manager.disableAllPlugins()
    console.info('Desktop profile recovery completed:', { profilePatchBackup: backupPath ?? null, homePatch: 'unchanged' })
  },
  exit: () => { quitWithoutConfirmation() },
  restart: () => { app.relaunch(); quitWithoutConfirmation() },
  writeReport: (error, source) => persistCrashReport(error, source),
})

function persistCrashReport(error: unknown, source: CrashReportSource): Promise<string | undefined> {
  return writeCrashReport(app.getPath('logs'), {
    source,
    phase: backendReady ? 'running' : 'startup',
    error,
    ...(error instanceof DesktopHostFatalError && error.diagnostic !== undefined ? { hostDiagnostic: error.diagnostic } : {}),
    rendererConsole: rendererConsole.snapshot(),
    app: {
      name: app.name, version: app.getVersion(), platform: process.platform, arch: process.arch,
      electron: process.versions.electron, node: process.versions.node, locale: currentDesktopLocale().id,
    },
    time: new Date(),
  })
}

function reportFatal(error: unknown, source: CrashReportSource): void {
  console.error(error)
  if (shuttingDown) {
    // No dialog during shutdown, but the report still records what failed on the way out.
    void persistCrashReport(error, source)
    return
  }
  void recovery.report(error, source).catch((failure: unknown) => { console.error(failure); app.exit(1) })
}

protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
    codeCache: true,
  },
}])

interface RuntimeResources {
  readonly nodeBin: string
  readonly node: string
  readonly pnpm: string
  readonly dsh: string
}

function runtimeResources(): RuntimeResources {
  const development = !app.isPackaged
  const node = process.execPath
  const nodeBin = development ? join(app.getAppPath(), 'scripts', 'node-bin') : join(process.resourcesPath, 'runtime', 'bin')
  const pnpm = (development ? process.env.DSH_DESKTOP_PNPM_ENTRY : undefined)
    ?? (development ? join(developmentPrimaryRuntime(), 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')
      : join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'))
  const dsh = (development ? process.env.DSH_DESKTOP_DSH_DIR : undefined)
    ?? (development ? join(app.getAppPath(), '.desktop-build', 'development', 'project') : join(app.getAppPath(), 'dsh'))
  return { node, nodeBin, pnpm, dsh }
}

function developmentPrimaryRuntime(): string {
  const directory = process.env.DSH_DESKTOP_PRIMARY_RUNTIME_DIR
  if (directory === undefined || directory === '') {
    throw new Error('dsh desktop: DSH_DESKTOP_PRIMARY_RUNTIME_DIR is required for an unpackaged launch')
  }
  return directory
}

function developmentHostInspectPort(enabled: boolean): number | undefined {
  const configured = process.env.DSH_DESKTOP_HOST_INSPECT_PORT
  if (!enabled || configured === undefined || configured === '') return undefined
  const port = Number(configured)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('dsh desktop: DSH_DESKTOP_HOST_INSPECT_PORT must be an integer from 1 through 65535')
  }
  return port
}

/**
 * Opaque chrome fallback matching the built-in sidebar palette (the resolved
 * `--dsw-static-neutral-bluish-900` / `-50` tokens). An approximation for
 * custom themes: Windows swaps in the renderer's measured palette over the
 * windowsAppearance IPC, and macOS shows it only while minimized or hidden.
 * @returns the sidebar fill hex for the active system color scheme.
 */
function chromeFallbackFill(): string {
  return nativeTheme.shouldUseDarkColors ? '#1b1b1c' : '#f9fafb'
}

/**
 * Add the effective Desktop palette to a Platform authorization URL so the
 * login page opens in the application's theme. `system` resolves through
 * `nativeTheme.shouldUseDarkColors`, which follows the theme source the
 * application preload publishes.
 * @param authorizeUrl - validated Platform authorization URL.
 * @returns the authorization URL carrying `theme=light` or `theme=dark`.
 */
function platformLoginUrl(authorizeUrl: string): string {
  const url = new URL(authorizeUrl)
  url.searchParams.set('theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  return url.href
}

function createWindow(preload: string, icon: string, show = false, primary = false): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    icon,
    minWidth: 520,
    minHeight: 600,
    show,
    ...(process.platform === 'win32' && primary ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: { height: WINDOWS_TITLEBAR_HEIGHT, color: chromeFallbackFill(),
        symbolColor: nativeTheme.shouldUseDarkColors ? '#f9fafb' : '#0f1115' },
    } : {}),
    // hiddenInset places traffic lights inside the sidebar; sidebar vibrancy
    // needs a transparent window background to show through the page.
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 16, y: 18 },
      vibrancy: 'sidebar' as const,
      // 'active' keeps the vibrancy material stable when the window blurs;
      // 'followWindow' washes the sidebar out behind an unfocused window.
      visualEffectState: 'active' as const,
      backgroundColor: '#00000000',
    } : {}),
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: primary,
      devTools: true,
    },
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.platform === 'darwin' || process.platform === 'win32') {
    // Fullscreen hides native window controls; overlays drop their caption clearance.
    const sendFullscreen = (): void => {
      if (!window.isDestroyed()) window.webContents.send(DESKTOP_IPC.windowFullscreen, window.isFullScreen())
    }
    window.on('enter-full-screen', sendFullscreen)
    window.on('leave-full-screen', sendFullscreen)
    // Reloads and navigations re-register the preload listener; resend the
    // current state so a fullscreen reload does not fall back to windowed CSS.
    window.webContents.on('did-finish-load', sendFullscreen)
  }
  if (process.platform === 'darwin') {
    // Deminiaturize reattaches the NSVisualEffectView material late
    // (electron/electron#25368), so a transparent window shows the desktop
    // through the sidebar until then. Paint an opaque base while minimized or
    // hidden so the deminiaturize animation and the reattachment gap show a
    // solid fill; restoring flips back, and the null -> 'sidebar' transition
    // forces the material to reattach.
    const applyBackdrop = (): void => {
      if (window.isDestroyed()) return
      if (window.isMinimized() || !window.isVisible()) {
        window.setVibrancy(null)
        window.setBackgroundColor(chromeFallbackFill())
      } else {
        window.setVibrancy('sidebar')
        window.setBackgroundColor('#00000000')
      }
    }
    window.on('minimize', applyBackdrop)
    window.on('hide', applyBackdrop)
    window.on('restore', applyBackdrop)
    window.on('show', applyBackdrop)
  }
  window.webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
    const items: MenuItemConstructorOptions[] = []
    if (isEditable) {
      items.push(
        { role: 'undo', enabled: editFlags.canUndo },
        { role: 'redo', enabled: editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: editFlags.canCut },
        { role: 'copy', enabled: editFlags.canCopy },
        { role: 'paste', enabled: editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: editFlags.canSelectAll },
      )
    } else if (selectionText.length > 0) {
      items.push({ role: 'copy', enabled: editFlags.canCopy })
    }
    // Empty accelerators suppress Electron's default shortcut labels for native roles.
    if (items.length > 0) {
      const messages = currentDesktopLocale().messages
      Menu.buildFromTemplate(items.map(item => ({
        ...item,
        ...(process.platform === 'win32' && item.role !== undefined && item.role in messages
          ? { label: messages[item.role as keyof typeof messages] } : {}),
        accelerator: '',
      }))).popup({ window })
    }
  })
  window.webContents.on('will-navigate', (event, url) => {
    const destination = new URL(url)
    const current = new URL(window.webContents.getURL())
    if (destination.protocol !== `${SCHEME}:`
      && !(destination.protocol === 'http:' && destination.origin === current.origin)) {
      event.preventDefault()
      if (['http:', 'https:'].includes(destination.protocol)) void shell.openExternal(url)
    }
  })
  return window
}

async function main(): Promise<void> {
  void pruneCrashReports(app.getPath('logs'))
  const notificationProtocolReady = !protocolNotifications || app.setAsDefaultProtocolClient(NOTIFICATION_ACTIVATION_SCHEME)
  if (!notificationProtocolReady) console.warn('Harnessy could not register its notification activation protocol.')
  const nativeNotificationsReady = process.platform === 'win32' && !app.isPackaged
    ? false : await prepareWindowsNotifications() && notificationProtocolReady
  const journalDirectory = process.env.DSH_DESKTOP_UPDATE_JOURNAL_DIR
  const updateJournal = journalDirectory === undefined ? undefined : new DesktopUpdateJournal(journalDirectory, app.getVersion())
  const resources = runtimeResources()
  const paths = currentDesktopPaths()
  const development = !app.isPackaged
  const applicationIconPath = process.platform === 'win32'
    ? development ? join(app.getAppPath(), 'resources', 'app-windows.ico') : join(process.resourcesPath, 'icon.ico')
    : development ? join(app.getAppPath(), 'assets', 'harnessy.png') : join(process.resourcesPath, 'icon.png')
  if (process.platform === 'darwin' && development) app.dock?.setIcon(applicationIconPath)
  const primaryRuntime = development
    ? developmentPrimaryRuntime()
    : join(process.resourcesPath, 'runtime', 'primary-runtime')
  const activeProject = paths.profile
  const manager = new DesktopProjectManager(paths, resources)
  // Dock and Finder launches inherit only launchd's environment; every Host shares one login-shell read.
  const loginShellRead = new AbortController()
  // The probe runs in its own process group, which outlives Desktop unless the read is aborted.
  app.on('will-quit', () => { loginShellRead.abort() })
  const loginShell = readDesktopLoginShellEnvironment(process.env, resolveDesktopLoginShellConfig(process.env), {
    signal: loginShellRead.signal,
  }).then((result) => {
    for (const failure of result.failures) console.warn(`desktop login shell: ${failure.shell} failed (${failure.reason})`)
    return result.environment
  })
  let hostEnvironment: NodeJS.ProcessEnv = process.env
  const prepareHostEnvironment = async (): Promise<void> => { hostEnvironment = await loginShell }
  let quitting = false
  let startup: Promise<void> | undefined
  let workspaceRecovery: Promise<void> | undefined
  let mainWindow: BrowserWindow | undefined
  let welcomeWindow: BrowserWindow | undefined
  let enteredWorkspace = false
  // NSIS passes --updated when it launches the application after installation.
  let raiseAfterUpdate = process.platform === 'win32' && process.argv.includes('--updated')
  let shellInstallerOwnsQuit = false
  let requireCleanStop = false
  let updateStoppedHost = false
  let updateStopFailure: DesktopHostUncleanExitError | undefined
  let updateState: DesktopUpdateState = { phase: 'idle' }
  const nativeNotifications = new Set<ElectronNotification>()
  const systemLanguages = app.getPreferredSystemLanguages()
  let locale = resolveDesktopStartupLocale(null, systemLanguages)
  windowsLanguage = locale.id
  let mandatoryPolicy: DesktopMandatoryUpdatePolicy | undefined
  let mandatoryUI: DesktopMandatoryUpdateWindow | undefined
  let policyAuth: DesktopPolicyTestAuth | undefined
  let tray: DesktopTray | undefined
  let taskbar: DesktopTaskbarUnread | undefined
  /**
   * The operating system is ending the session: the quit skips its confirmation. Windows sets it
   * on the definitive session-end message. macOS sets it on the power-off notification, which
   * another application can still cancel, so the next focus or show of the main window clears it.
   */
  let sessionEnding = false
  const isQuitting = (): boolean => quitting
  const currentMainWindow = (): BrowserWindow | undefined => mainWindow
  const ordinaryDialogs = new Set<AbortController>()
  const currentDialogWindow = (): BrowserWindow | undefined => welcomeWindow ?? mainWindow
  const updateOverlays = new DesktopUpdateOverlays()
  const updateDialog = new DesktopUpdateDialog(fileURLToPath(new URL('./preload-update-dialog.cjs', import.meta.url)), () => locale, updateOverlays)
  const isMandatory = (): boolean => mandatoryPolicy?.state.blocking === true
  const ordinaryMessageBox = async (options: UpdateDialogOptions): Promise<Electron.MessageBoxReturnValue> => {
    const controller = new AbortController()
    ordinaryDialogs.add(controller)
    try {
      const parent = currentDialogWindow()
      if (parent === undefined) return { response: options.cancelId ?? 0, checkboxChecked: false }
      return await updateDialog.show(parent, { ...options, signal: controller.signal })
    }
    finally { ordinaryDialogs.delete(controller) }
  }
  // Copy comes from the same locale as the update prompts so the dialog
  // chrome and its content never mix languages.
  const showAbout = async (): Promise<void> => {
    await ordinaryMessageBox({ type: 'info', title: locale.messages.aboutMenu, message: locale.messages.aboutProduct,
      detail: formatDesktopMessage(locale.messages.aboutVersion, { version: app.getVersion() }),
      buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
  }
  const commandManager = new DesktopCommandManager({
    resources: process.resourcesPath,
    isPackaged: app.isPackaged,
    isInstalledLocation: () => process.platform !== 'darwin' || app.isInApplicationsFolder(),
    isInstalling: () => updateState.phase === 'installing',
    isQuitting,
    messages: () => currentDesktopLocale().messages,
    show: ordinaryMessageBox,
  })
  const appPreload = fileURLToPath(new URL('./preload-app.cjs', import.meta.url))
  const applicationUrl = `${SCHEME}://app/`
  let hostUrl: string | undefined
  let hostCookie: string | undefined
  const browserGuests = new DesktopBrowserGuests(() => hostUrl,
    (owner, lease, address): boolean => websiteAuthority.allowsNativeNavigation(owner, lease, address),
    async ({ owner, origin, fingerprint, signal }): Promise<boolean> => {
      const parent = mainWindow
      if (parent === undefined) return false
      const available = (): boolean => parent === mainWindow && !parent.isDestroyed() && parent.webContents === owner
        && parent.isVisible() && !signal.aborted && !isQuitting() && !isMandatory()
      if (!available()) return false
      const controller = new AbortController()
      const dialogSignal = AbortSignal.any([signal, controller.signal])
      const cancel = (): void => { controller.abort() }
      ordinaryDialogs.add(controller)
      parent.on('hide', cancel)
      parent.once('closed', cancel)
      app.on('before-quit', cancel)
      try {
        const { messages } = currentDesktopLocale()
        const result = await dialog.showMessageBox(parent, {
          type: 'warning', title: messages.browserCertificateTitle, message: messages.browserCertificateWarning,
          detail: formatDesktopMessage(messages.browserCertificateDetail, { origin, fingerprint }),
          buttons: [messages.browserCertificateContinue, messages.cancel], defaultId: 1, cancelId: 1, noLink: true, signal: dialogSignal,
        })
        return result.response === 0 && !dialogSignal.aborted && available()
      }
      finally {
        ordinaryDialogs.delete(controller)
        parent.removeListener('hide', cancel)
        parent.removeListener('closed', cancel)
        app.removeListener('before-quit', cancel)
      }
    }, process.platform === 'win32' ? {
      canAct: (owner, lease): boolean => {
        const window = mainWindow
        if (window === undefined || window.isDestroyed() || window.webContents !== owner || !window.isVisible()
          || window.isMinimized() || isQuitting() || isMandatory()) return false
        try { browserPreview.assertPageSettingsControl(owner, lease); return true }
        catch (_error: unknown) { return false }
      },
      popupTitle: origin => formatDesktopMessage(currentDesktopLocale().messages.browserSignInPopup, { origin }),
      downloadFailed: (owner) => {
        const window = mainWindow
        if (window === undefined || window.isDestroyed() || window.webContents !== owner || !window.isVisible() || isQuitting()) return
        const { messages } = currentDesktopLocale()
        void ordinaryMessageBox({ type: 'error', title: messages.browserDownloadFailedTitle,
          message: messages.browserDownloadFailed, buttons: [messages.updateAcknowledge], cancelId: 0 })
          .catch((_error: unknown) => { /* The app can close while the failure dialog opens. */ })
      },
    } : undefined)
  const websiteCredentials = new DesktopWebsiteCredentials(join(app.getPath('userData'), 'website-login-vault.json'),
    electronWebsiteCredentialProtector(safeStorage))
  const websiteLogin = new DesktopWebsiteLogin(websiteCredentials)
  const websiteProfiles = browserGuests.createProfiles(join(app.getPath('userData'), 'website-profiles.json'), {
    inspect: async (serverName) => {
      const host = backend.host
      if (host === undefined) throw new WebsiteProfileError('host-unavailable', 'Website MCP registry is unavailable while the Host is restarting')
      let binding: Awaited<ReturnType<DesktopHostProcess['inspectWebsiteMcp']>>
      try { binding = await host.inspectWebsiteMcp(serverName) }
      catch (error) {
        if (backend.host !== host) throw new WebsiteProfileError('host-unavailable', 'Website MCP Host changed during pairing', { cause: error })
        throw new WebsiteProfileError('mcp-unavailable', 'Website pairing requires an enabled, connected MCP server', { cause: error })
      }
      if (backend.host !== host) throw new WebsiteProfileError('host-unavailable', 'Website MCP Host changed during pairing')
      return binding
    },
    enroll: async (profiles) => {
      const host = websiteHost
      const backendHost = backend.host
      if (host === undefined || backendHost === undefined) throw new WebsiteProfileError('host-unavailable', 'Website MCP Host is unavailable for enrollment')
      try { await host.websiteControl({ action: 'sync', profiles }) }
      catch (error) { throw new WebsiteProfileError('host-unavailable', 'Website MCP Host could not enroll the pairing', { cause: error }) }
      if (websiteHost !== host || backend.host !== backendHost) throw new WebsiteProfileError('host-unavailable', 'Website MCP Host changed during enrollment')
    },
    confirm: async (input, binding) => {
      const result = await ordinaryMessageBox({ type: 'question', title: locale.messages.websitePairingTitle,
        message: locale.messages.websitePairingMessage,
        detail: formatDesktopMessage(locale.messages.websitePairingDetail,
          { server: input.mcpServerName, endpoint: binding.endpoint, website: input.url,
            account: input.accountLabel || locale.messages.websitePairingUnnamedAccount }),
        buttons: [locale.messages.websitePairingConfirm, locale.messages.cancel], defaultId: 1, cancelId: 1 })
      if (result.response !== 0) throw new WebsiteProfileError('cancelled', 'Website pairing was cancelled')
    },
  }, account => websiteAuthority.requests.revokeAccount(account), websiteCredentials)
  let websiteHost: DesktopHostProcess | undefined
  let previewHost: DesktopHostProcess | undefined
  const browserProjectAccess = new BrowserProjectAccess(join(app.getPath('userData'), 'browser-project-access.json'))
  const browserPreview = new DesktopBrowserPreview(browserGuests, () => mainWindow?.webContents,
    async () => (await websiteProfiles.list()).filter(profile => profile.mcpServerName !== ''),
    project => browserProjectAccess.allows(project))
  const browserPopout = new DesktopBrowserPopout()
  const detachBrowserPopout = browserGuests.onInvalidated((owner, lease) => { browserPopout.close(owner, lease) })
  app.once('will-quit', () => { detachBrowserPopout(); browserPopout.dispose() })
  const devicePreviews = new DesktopDevicePreviews({ window: () => mainWindow, currentHost: () => previewHost,
    guest: (owner, lease) => browserGuests.inspectPreview(owner, lease),
    cancelGuest: (owner, lease, guest) => { browserGuests.cancelPreview(owner, lease, guest) },
    retired: (host, previewId) => { if (previewHost !== undefined && host === previewHost) previewHost.retireDevicePreview(previewId) },
  })
  const detachPreviewGuests = browserGuests.onInvalidated((owner, lease) => { devicePreviews.invalidate(owner, lease) })
  app.once('will-quit', detachPreviewGuests)
  const websiteAuthority = new DesktopWebsiteAuthority({
    prepared: (request) => {
      if (mainWindow === undefined || mainWindow.isDestroyed()) return
      mainWindow.webContents.send(DESKTOP_IPC.websiteRequestPrepared, request)
    },
    prepareLogin: async (guest, profile, signal) => {
      signal.throwIfAborted()
      if (profile.access !== 'automatic') return
      // A competing account reservation can defer the tab's initial navigation.
      if (guest.getURL().startsWith('about:blank')) await guest.loadURL(profile.url)
      signal.throwIfAborted()
      if (!profile.hasSavedLogin) return
      const cancellation = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      let outcome: Awaited<ReturnType<DesktopWebsiteLogin['signInAutomatically']>>
      try { outcome = await websiteLogin.signInAutomatically(profile, electronWebsiteLoginForm(guest, profile.url), cancellation) }
      catch (_error: unknown) { throw new Error('Website sign-in could not finish') }
      if (outcome === 'unavailable') throw new Error('This website needs you to finish signing in')
      signal.throwIfAborted()
    },
    currentHost: () => backend.host === undefined ? undefined : websiteHost,
    window: () => mainWindow, applicationUrl, profiles: websiteProfiles, guests: browserGuests,
  })
  const detachWebsitePopups = websiteAuthority.subscribe(() => { browserGuests.recheckWebsitePopups() })
  app.once('will-quit', detachWebsitePopups)
  websiteProfiles.subscribe(() => {
    websiteAuthority.profilesChanged()
    browserGuests.recheckWebsitePopups()
    if (websiteHost !== undefined && backend.host !== undefined) {
      void websiteAuthority.synchronize(websiteHost).catch((error: unknown) => { console.error('Website pairing synchronization failed', error) })
    }
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.webContents.send(DESKTOP_IPC.websiteProfilesChanged)
  })
  let injections: readonly unknown[] = []
  let welcomeBackend: DesktopWelcomeBackend | undefined
  let stopAccount: (() => void) | undefined
  let openedAttempt: string | undefined
  let returnedAttempt: string | undefined
  let pendingWelcomeNotice: WelcomeNotice | undefined
  let previousAccountStatus: string | undefined
  const requiresNativeWelcome = (authentication: WelcomeAuthentication): boolean =>
    CUSTOM_HARNESS_PRODUCT.nativeDeepSeekOnboarding && needsWelcome(authentication)
  const assertProductSender = (event: IpcMainInvokeEvent): void => {
    assertDesktopSender(event, ['app'])
    if (mainWindow === undefined || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
      || event.senderFrame === null || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('dsh desktop: rejected IPC from an unowned renderer')
    }
  }
  const remotePreviews = new DesktopBrowserRemotePreviews()
  const companion = new DesktopCompanion(() => {
    const window = mainWindow
    const host = backend.host?.phoneOwner
    if (isQuitting() || shuttingDown || window === undefined || window.isDestroyed() || host === undefined) return undefined
    return { host, window }
  }, () => locale.id, {
    async show(owner, options) {
      const window = mainWindow
      if (window === undefined || window !== owner.window || window.isDestroyed()) {
        return Promise.reject(new Error('Companion native window retired'))
      }
      const applicationTheme = await readApplicationDialogTheme(window.webContents, options.signal)
      if (window !== mainWindow || window.isDestroyed()) throw new Error('Companion native window retired')
      return updateDialog.show(window, { ...options, applicationTheme })
    },
    copy(text) { return clipboard.writeText(text) },
  })
  const detachCompanionIpc = installDesktopCompanionIpc(ipcMain, assertProductSender, companion)
  app.once('will-quit', () => {
    detachCompanionIpc()
    void companion.close().catch((error: unknown) => { console.warn('Companion native teardown failed', error) })
  })
  const phoneConnection = new DesktopPhoneConnection(
    () => isQuitting() || shuttingDown ? undefined : backend.host?.phoneOwner,
    text => clipboard.writeText(text),
  )
  const detachPhoneConnectionIpc = installDesktopPhoneConnectionIpc(ipcMain, assertProductSender, phoneConnection)
  app.once('will-quit', detachPhoneConnectionIpc)
  const detachTaskbarIpc = installDesktopTaskbarIpc(ipcMain, assertProductSender, () => taskbar)
  app.once('will-quit', () => { detachTaskbarIpc(); taskbar?.dispose() })
  const detachWebsiteRequestIpc = installWebsiteRequestIpc(ipcMain, assertProductSender, websiteAuthority)
  const detachWebsiteRequestChanges = websiteAuthority.subscribe(() => {
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(DESKTOP_IPC.websiteRequestsChanged)
      mainWindow.webContents.send(DESKTOP_IPC.websiteProfilesChanged)
    }
  })
  app.once('will-quit', () => { detachWebsiteRequestIpc(); detachWebsiteRequestChanges() })
  ipcMain.handle(DESKTOP_IPC.notificationsShow, (event, payload: unknown): boolean => {
    assertProductSender(event)
    const copy = parseDesktopNotificationPayload(payload)
    if (!nativeNotificationsReady || !ElectronNotification.isSupported()) return false
    const notification = new ElectronNotification(protocolNotifications
      ? { title: copy.title, body: copy.body, toastXml: windowsNotificationToastXml(copy) }
      : { title: copy.title, body: copy.body, icon: applicationIconPath })
    const release = (): void => { nativeNotifications.delete(notification) }
    nativeNotifications.add(notification)
    notification.once('click', () => {
      release()
      // Protocol toasts select only through OS argv/open-url, even if Electron also emits click.
      if (!protocolNotifications) notificationActivation.activate(copy)
    })
    notification.once('close', release)
    notification.once('failed', (_event, error) => {
      release()
      console.warn('Harnessy native notification failed.', error)
    })
    notification.show()
    return true
  })
  let navigation: { window: BrowserWindow; url: string; promise: Promise<void> } | undefined
  const navigateMain = (url: string): Promise<void> => {
    const window = mainWindow
    if (quitting || window === undefined || window.isDestroyed()) return Promise.resolve()
    if (navigation?.window === window && navigation.url === url) return navigation.promise
    const next = { window, url, promise: Promise.resolve() }
    next.promise = window.loadURL(url).catch((error: unknown) => {
      if (quitting || shuttingDown || window.isDestroyed() || navigation !== next
        || (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) return
      navigation = undefined
      throw error
    })
    navigation = next
    return next.promise
  }
  const platformView = new DesktopPlatformView(join(app.getAppPath(), 'lib', 'preload-platform-account.cjs'),
    () => locale.id === 'zh-CN' ? 'zh_CN' : 'en_US', process.platform === 'win32' ? 'win32' : 'darwin')
  const backend = new DesktopBackendController((onFailure) => {
    const hostInspectPort = developmentHostInspectPort(development)
    let active = true
    const host = new DesktopHostProcess(resources.node, resources.dsh, activeProject,
      hostInspectPort, { ...hostEnvironment, DSH_CLIENT_VERSION: desktopClientVersion() }, (error) => {
        active = false
        phoneConnection.retire(host)
        companion.retire(host)
        void websiteAuthority.requests.revokeHost(host).catch((_failure: unknown) => { /* Captured failed transactions stay locked. */ })
        if (previewHost === host) { previewHost = undefined; browserPreview.retireHost() }
        void devicePreviews.retireHost(host).catch((failure: unknown) => { console.error('Device preview Host retirement failed', failure) })
        onFailure(error)
      },
      primaryRuntime,
      resources, (next) => { platformView.setSession(next) })
    phoneConnection.begin(host)
    websiteHost = host
    if (previewHost !== undefined) browserPreview.retireHost()
    previewHost = host
    const detachPreviewHost = host.onDevicePreviewRequest(request => devicePreviews.request(host, request))
    const detachBrowserPreviewHost = host.onBrowserPreviewRequest(request => previewHost === host
      ? browserPreview.request(request) : Promise.resolve(undefined))
    const detachWebsiteHost = websiteAuthority.attachHost(host)
    return {
      phoneOwner: host,
      start: async () => {
        const ready = await host.start()
        await websiteAuthority.synchronize(host)
        hostCookie = await authenticateWebHost(ready.url)
        await pruneDesktopHostCookies(ready.url, hostCookie, session.defaultSession.cookies)
        hostUrl = ready.url
        if (ready.injections === undefined) throw new Error('Desktop Host did not provide boot injections')
        injections = ready.injections
        welcomeBackend = await connectDesktopWelcome(ready.url, (input, init) => net.fetch(input, init), async () => (await session.defaultSession.cookies.get({ url: ready.url })).map(cookie => `${cookie.name}=${cookie.value}`).join('; '))
        stopAccount?.()
        const accountBackend = welcomeBackend.account
        stopAccount = accountBackend.watch((state) => {
          if (quitting) return
          if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
          const attempt = state.attempt
          if (attempt?.phase === 'waiting-browser' && attempt.authorizeUrl !== undefined && openedAttempt !== attempt.id) {
            openedAttempt = attempt.id
            void shell.openExternal(platformLoginUrl(attempt.authorizeUrl)).catch(() => undefined)
          }
          if ((attempt?.phase === 'failed' || attempt?.phase === 'expired') && returnedAttempt !== attempt.id) {
            returnedAttempt = attempt.id
            focusPrimaryWindow()
          }
          if (state.status === 'credential-stored' && attempt?.phase === 'succeeded' && welcomeWindow !== undefined) void enterWorkspace({ activate: false }).catch(() => undefined)
          if (previousAccountStatus === 'credential-stored' && state.status === 'signed-out') {
            void readWelcomeState().then(async (value) => {
              if (requiresNativeWelcome(value) && !quitting) {
                enteredWorkspace = false
                await showWelcome()
                if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
              }
              return undefined
            }).catch(() => undefined)
          }
          previousAccountStatus = state.status
        }, () => {
          // The stream reconnects; a transport failure does not change account state.
        }, () => {
          void readWelcomeState().then(async (value) => {
            if (!requiresNativeWelcome(value) || quitting) return
            pendingWelcomeNotice = 'session-expired'
            enteredWorkspace = false
            await showWelcome()
            const state = await accountBackend.state()
            if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
          }).catch(() => undefined)
        })
        if (!active || isQuitting() || shuttingDown) throw new Error('Desktop Host retired during startup')
        phoneConnection.ready(host, ready)
      },
      stop: async () => {
        active = false
        phoneConnection.retire(host)
        companion.retire(host)
        detachPreviewHost()
        detachBrowserPreviewHost()
        if (previewHost === host) { browserPreview.retireHost(); previewHost = undefined }
        const previewDraining = devicePreviews.retireHost(host)
        const draining = detachWebsiteHost()
        if (websiteHost === host) websiteHost = undefined
        await draining.catch((error: unknown) => { console.error('Website authority could not confirm settlement before Host shutdown', error) })
        await previewDraining
        stopAccount?.()
        try { await host.stop(requireCleanStop) }
        catch (error) {
          if (!requireCleanStop || !(error instanceof DesktopHostUncleanExitError)) throw error
          // Backend cleanup succeeded; installation still rejects the unsuccessful task teardown.
          updateStopFailure = error
        }
      },
      updateTasks: (action: 'inspect' | 'lock' | 'unlock') => host.updateTasks(action),
      inspectQuit: () => host.inspectQuit(),
      inspectWebsiteMcp: (serverName: string) => host.inspectWebsiteMcp(serverName),
      resolveDragResource: (address: string) => host.resolveDragResource(address),
    }
  }, (state) => {
    if (state.phase === 'error') reportFatal(state.failure, 'host')
    else if (!shuttingDown) backendReady = state.phase === 'ready'
  })

  const updateErrors = new WeakMap<DesktopUpdateState, Promise<void>>()
  let releaseFileDrag: (() => Promise<void>) | undefined
  const retiredFileDrags = new Set<() => Promise<void>>()
  const ensureFileDrag = (): void => {
    if (releaseFileDrag !== undefined) return
    releaseFileDrag = installDesktopFileDrag((event) => {
      assertProductSender(event)
      const window = mainWindow
      const host = backend.host
      if (isQuitting() || shuttingDown || window === undefined || host === undefined) throw new Error('File drag owner unavailable')
      return { window, host }
    }, async (address) => {
      const host = backend.host
      if (host === undefined) throw new Error('File drag Host unavailable')
      const resource = await host.resolveDragResource(address)
      if (backend.host !== host) throw new Error('File drag Host changed during authorization')
      return resource
    })
  }
  const disposeFileDrag = async (): Promise<void> => {
    const release = releaseFileDrag
    releaseFileDrag = undefined
    if (release !== undefined) retiredFileDrags.add(release)
    const results = await Promise.allSettled([...retiredFileDrags].map(async (dispose) => {
      await dispose()
      retiredFileDrags.delete(dispose)
    }))
    const failures: unknown[] = []
    for (const result of results) if (result.status === 'rejected') failures.push(result.reason)
    if (failures.length > 0) throw new AggregateError(failures, 'File drag cleanup failed')
  }
  ensureFileDrag()
  function retryOrdinaryUpdate(): void { setTimeout(() => { void openUpdatePrompt(false) }, 0) }
  const showUpdateFailure = (state: DesktopUpdateState): Promise<void> => {
    if (state.phase !== 'error') return Promise.resolve()
    if (isMandatory()) { mandatoryUI?.sync(); return Promise.resolve() }
    let shown = updateErrors.get(state)
    if (shown === undefined) {
      shown = (async () => {
        const details = state.technicalDetails ?? state.message ?? ''
        const result = await ordinaryMessageBox({ type: 'error', title: locale.messages.updateFailedTitle,
          message: desktopUpdateErrorSummary(state, locale.messages), technicalDetails: details,
          buttons: [locale.messages.updateRetry, locale.messages.updateCopyDetails,
            locale.messages.updateOpenRelease, locale.messages.updateLater], cancelId: 3 })
        if (result.response === 0) retryOrdinaryUpdate()
        else if (result.response === 1) await clipboard.writeText(details)
        else if (result.response === 2) {
          await shell.openExternal(`https://github.com/${CUSTOM_HARNESS_PRODUCT.updateRepository.owner}/${CUSTOM_HARNESS_PRODUCT.updateRepository.repo}/releases/latest`)
        }
      })().finally(() => { updateErrors.delete(state) })
      updateErrors.set(state, shown)
    }
    return shown
  }
  const publishUpdate = (state: DesktopUpdateState): DesktopUpdateState => {
    updateJournal?.state(state)
    updateState = state
    mandatoryUI?.sync()
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(DESKTOP_IPC.updatesPresentation, presentDesktopUpdate(state))
    }
    if (state.phase === 'error' && state.failedOperation !== 'check') {
      if (!quitting) ensureFileDrag()
      const restoreHost = state.failedOperation === 'install' && updateStoppedHost && !quitting
      shellInstallerOwnsQuit = false
      updateStoppedHost = false
      if (restoreHost) {
        // Only confirmed process exit permits replacement before another installation confirmation.
        const hostReady = backend.start(prepareHostEnvironment)
        startup = hostReady
        const recovery = hostReady.then(async () => {
          if (quitting) return
          // A replacement Host can have a new port, cookie, or boot injections even at the same URL.
          navigation = undefined
          await navigateMain(applicationUrl)
          if (backend.host !== undefined) updateJournal?.action('workspace-ready')
        })
        workspaceRecovery = recovery
        void recovery.catch((error: unknown) => { reportFatal(error, 'main') }).finally(() => {
          if (startup === hostReady) startup = undefined
          if (workspaceRecovery === recovery) workspaceRecovery = undefined
        })
      }
      void showUpdateFailure(state).catch((error: unknown) => { console.error(error) })
    }
    return state
  }

  const readWelcomeState = async () => {
    if (backend.host === undefined || welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return welcomeBackend.read()
  }
  stopForRecovery = () => backend.close()

  const reconcileBackend = (): Promise<void> => {
    startup ??= (async () => {
      await navigateMain(applicationUrl)
      await backend.start(async () => {
        await Promise.all([manager.applyRelease(), prepareHostEnvironment()])
      })
      if (backend.host !== undefined) await openInitialWindow()
      if (backend.host !== undefined) updateJournal?.action('workspace-ready')
      // The existing Web document resumes through the boot IPC response.
    })().catch((error: unknown) => {
      updateJournal?.action('workspace-failed')
      reportFatal(error, 'main')
      throw error
    }).finally(() => { startup = undefined })
    return startup
  }

  let restartWait: AbortController | undefined
  const updates = new DesktopUpdateCoordinator(
    publishUpdate,
    async (admittedVersion) => {
      await commandManager.idle()
      await workspaceRecovery
      await startup?.catch(() => undefined)
      const host = backend.host
      if (host === undefined) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
      const active = await host.updateTasks('inspect')
      const ready = desktopUpdateReadyConfirmation(locale.messages, admittedVersion, process.platform)
      const confirmation: Electron.MessageBoxOptions = {
        type: active ? 'warning' : 'info', title: locale.messages.updateTitle,
        message: active ? locale.messages.updateActiveTasks : ready.message,
        detail: active ? locale.messages.updateActiveTasksDetail : ready.detail,
        buttons: active
          ? [locale.messages.updateStopTasks, locale.messages.updateRestartWhenIdle, locale.messages.updateLater]
          : [locale.messages.installAndRestart, locale.messages.updateLater],
        defaultId: active ? 2 : 1, cancelId: active ? 2 : 1,
      }
      let waitForIdle = false
      if (isMandatory()) {
        if (!await mandatoryUI?.confirm(admittedVersion, active)) return false
      } else {
        const parent = currentDialogWindow()
        if (parent === undefined) return false
        const result = await updateDialog.show(parent, confirmation)
        if (result.response === confirmation.cancelId || isMandatory()) return false
        waitForIdle = active && result.response === 1
      }
      if (backend.host !== host) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
      let locked = false
      try {
        if (waitForIdle) {
          restartWait?.abort()
          const controller = new AbortController()
          restartWait = controller
          updates.setWaiting(true)
          while (!controller.signal.aborted) {
            const stillActive = await host.updateTasks('inspect')
            if (!stillActive) {
              locked = true
              if (!await host.updateTasks('lock')) break
              locked = false
              await host.updateTasks('unlock')
            }
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 1_000)
              controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
            })
            if (backend.host !== host) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
          }
          if (controller.signal.aborted) {
            if (locked) { await host.updateTasks('unlock'); locked = false }
            updates.setWaiting(false)
            return false
          }
        } else {
          locked = true
          await host.updateTasks('lock')
        }
        restartWait = undefined
        if ((await updates.verify(admittedVersion)).phase !== 'ready') {
          throw new Error('desktop update: admitted release failed final verification')
        }
        mandatoryUI?.preparingRestart(active)
        // The embedded Platform document holds credentials issued by the Host that is about to stop.
        await platformView.closeAndWait()
        await disposeFileDrag()
        await remotePreviews.dispose()
        requireCleanStop = true
        updateStopFailure = undefined
        await backend.stop()
        updateStoppedHost = true
        // The backend's async cleanup callback can assign this after the reset above.
        const stopFailure = updateStopFailure as DesktopHostUncleanExitError | undefined
        if (stopFailure !== undefined) throw new DesktopUpdatePreparationError('stop-failed', locale.messages.updateStopFailed, stopFailure.message)
        updateJournal?.action('install-confirmed')
        shellInstallerOwnsQuit = true
      } catch (error) {
        if (locked && !updateStoppedHost) await host.updateTasks('unlock').catch((unlockError: unknown) => { console.error(unlockError) })
        throw error
      } finally {
        restartWait = undefined
        requireCleanStop = false
      }
      return true
    },
    undefined,
    () => app.isPackaged && process.platform === 'win32' && process.arch === 'x64'
      && existsSync(join(process.resourcesPath, 'app-update.yml')),
  )

  const updateSchedule = new DesktopUpdateSchedule(updates, resolveDesktopUpdateScheduleConfig(process.env))

  const downloadUpdate = async (version: string): Promise<DesktopUpdateState> => {
    updateJournal?.action('download-requested')
    return updates.download(version)
  }
  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url)
    // Shell-owned documents live in the application bundle and never pass through the Host.
    if (url.hostname === 'shell') return serveWebDocument(request, join(app.getAppPath(), 'renderer'))
    if (url.hostname === 'app') {
      if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/')
        || ['/favicon.svg', '/manifest.webmanifest'].includes(url.pathname)) {
        return serveWebDocument(request, join(resources.dsh, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist'))
      }
      if (backend.host === undefined || hostUrl === undefined || hostCookie === undefined) {
        return Promise.resolve(new Response(null, { status: 503 }))
      }
      return forwardWebRequest(request, hostUrl, hostCookie)
    }
    return Promise.resolve(new Response(null, { status: 404 }))
  })

  installDesktopDirectoryPicker(() => mainWindow)
  installMicrophonePermissions(session.defaultSession, () => mainWindow?.webContents)
  const shortcuts = installDesktopShortcuts(() => mainWindow, app.getPath('userData'),
    process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux', () => { refreshApplicationMenu() }, window => updateOverlays.input(window))
  app.on('will-quit', () => { shortcuts.dispose() })

  ipcMain.handle(DESKTOP_IPC.boot, async (event) => {
    assertDesktopSender(event, ['app'])
    await startup
    if (backend.host === undefined || hostUrl === undefined) throw new Error('Desktop Host is unavailable')
    return { injections, streamBaseUrl: new URL(hostUrl).origin }
  })

  ipcMain.handle(DESKTOP_IPC.bootFailed, (event, message: unknown) => {
    assertDesktopSender(event, ['app'])
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('dsh desktop: rejected startup failure from a non-primary frame')
    }
    if (typeof message !== 'string') throw new Error('dsh desktop: startup failure must be text')
    reportFatal(new Error(message), 'web-boot')
  })

  ipcMain.handle(DESKTOP_IPC.browserAcquire, (event, workspace: unknown, addressHint: unknown, defaults: unknown, incognito: unknown) => {
    assertProductSender(event)
    return browserGuests.acquire(event.sender, workspace, addressHint, defaults, incognito)
  })
  ipcMain.handle(DESKTOP_IPC.browserBind, (event, lease: DesktopBrowserLeaseId, sessionId: string | null) => {
    assertProductSender(event)
    browserPreview.bind(event.sender, lease, sessionId)
  })
  ipcMain.handle(DESKTOP_IPC.browserProjectAccessList, (event) => {
    assertProductSender(event)
    return browserProjectAccess.list()
  })
  ipcMain.handle(DESKTOP_IPC.browserProjectAccessSet, (event, input: unknown, enabled: unknown) => {
    assertProductSender(event)
    const projectId = browserProjectId(input)
    if (typeof enabled !== 'boolean') throw new Error('Invalid project browser access choice')
    return browserProjectAccess.set(projectId, enabled, () => { browserPreview.revokeProject(projectId) })
  })
  ipcMain.handle(DESKTOP_IPC.browserControl, (event, lease: DesktopBrowserLeaseId, human: boolean) => {
    assertProductSender(event)
    if (human === false) browserPopout.close(event.sender, lease)
    return browserPreview.control(event.sender, lease, human)
  })
  ipcMain.handle(DESKTOP_IPC.browserStatus, (event, lease: DesktopBrowserLeaseId) => {
    assertProductSender(event)
    return browserPreview.status(event.sender, lease)
  })
  let localServerDiscovery: Promise<readonly string[]> | undefined
  ipcMain.handle(DESKTOP_IPC.browserListLocalServers, (event) => {
    assertProductSender(event)
    localServerDiscovery ??= discoverLocalBrowserServers(hostUrl).finally(() => { localServerDiscovery = undefined })
    return localServerDiscovery
  })
  ipcMain.handle(DESKTOP_IPC.browserListRemotePreviews, (event) => {
    assertProductSender(event)
    return remotePreviews.list()
  })
  ipcMain.handle(DESKTOP_IPC.browserDiscoverRemoteServers, (event, host: unknown) => {
    assertProductSender(event)
    if (isQuitting() || shellInstallerOwnsQuit) throw new Error('Desktop is closing')
    return remotePreviews.discover(host)
  })
  ipcMain.handle(DESKTOP_IPC.browserOpenRemotePreview, (event, host: unknown, address: unknown) => {
    assertProductSender(event)
    if (isQuitting() || shellInstallerOwnsQuit) throw new Error('Desktop is closing')
    return remotePreviews.open(host, address)
  })
  ipcMain.handle(DESKTOP_IPC.browserCloseRemotePreview, (event, id: unknown) => {
    assertProductSender(event)
    return remotePreviews.close(id)
  })
  ipcMain.handle(DESKTOP_IPC.browserSetPopout, (event, lease: DesktopBrowserLeaseId, open: unknown) => {
    assertProductSender(event)
    if (process.platform !== 'win32' || typeof open !== 'boolean') throw new Error('Unsupported browser preview window request')
    const owner = event.sender
    if (!open) { browserPopout.close(owner, lease); return }
    const guest = browserGuests.inspectRecordingBrowser(owner, lease)
    if (guest === undefined || !browserGuests.allowsBrowserAddress(guest.getURL())
      || mainWindow?.isVisible() !== true || mainWindow.isMinimized() || !browserPreview.status(owner, lease).humanControl) {
      throw new Error('Browser preview window requires a visible tab under human control')
    }
    return browserPopout.open({ owner, lease, guest, changed: (visible) => {
      if (!owner.isDestroyed()) owner.send(DESKTOP_IPC.browserPopoutChanged, lease, visible)
    } }, locale)
  })
  ipcMain.handle(DESKTOP_IPC.browserSetZoom, (event, lease: DesktopBrowserLeaseId, factor: unknown) => {
    assertProductSender(event)
    return browserPreview.setZoom(event.sender, lease, factor)
  })
  ipcMain.handle(DESKTOP_IPC.browserSetAppearance, (event, lease: DesktopBrowserLeaseId, appearance: unknown) => {
    assertProductSender(event)
    if (process.platform !== 'win32') throw new Error('Browser appearance is unavailable')
    browserPreview.assertPageSettingsControl(event.sender, lease)
    return browserGuests.setAppearance(event.sender, lease, appearance)
  })
  ipcMain.handle(DESKTOP_IPC.browserClearData, (event, lease: DesktopBrowserLeaseId, kind: unknown) => {
    assertProductSender(event)
    if (process.platform !== 'win32') throw new Error('Browser data cleanup is unavailable')
    browserPreview.assertPageSettingsControl(event.sender, lease)
    return browserGuests.clearData(event.sender, lease, kind)
  })
  ipcMain.handle(DESKTOP_IPC.browserOpenDevTools, (event, lease: DesktopBrowserLeaseId) => {
    assertProductSender(event)
    browserPreview.openDevTools(event.sender, lease)
  })
  ipcMain.handle(DESKTOP_IPC.browserCapture, (event, lease: DesktopBrowserLeaseId) => {
    assertProductSender(event)
    return captureBrowserAnnotation(browserPreview.guest(event.sender, lease))
  })
  if (process.platform === 'win32') {
    const captureFiles = new DesktopBrowserCaptureFiles()
    ipcMain.handle(DESKTOP_IPC.browserSaveScreenshot, async (event, lease: DesktopBrowserLeaseId, expectedUrl: unknown) => {
      assertProductSender(event)
      const owner = event.sender
      const guest = browserGuests.inspectBrowser(owner, lease)
      const eligible = (): boolean => guest !== undefined && browserGuests.inspectBrowser(owner, lease) === guest
        && guest.getURL() === expectedUrl && browserGuests.allowsBrowserAddress(guest.getURL()) && !guest.isLoadingMainFrame()
        && mainWindow?.isVisible() === true && !mainWindow.isMinimized() && browserPreview.status(owner, lease).humanControl
      if (guest === undefined || !eligible()) throw new Error('Browser screenshot requires a visible page under human control')
      const capture = await captureBrowserAnnotation(guest)
      if (!eligible()) throw new Error('Browser page changed during screenshot capture')
      return captureFiles.saveScreenshot(owner, Buffer.from(capture.png, 'base64'))
    })
    ipcMain.handle(DESKTOP_IPC.browserSaveRecording, (event, bytes: unknown) => {
      assertProductSender(event)
      return captureFiles.saveRecording(event.sender, bytes)
    })
    ipcMain.handle(DESKTOP_IPC.browserCaptureFileAction, (event, id: unknown, action: unknown) => {
      assertProductSender(event)
      return captureFiles.act(event.sender, id, action)
    })
  }
  ipcMain.handle(DESKTOP_IPC.browserCaptureRecordingFrame,
    (event, lease: DesktopBrowserLeaseId, url: unknown, documentId: unknown, indicators: unknown) => {
      assertProductSender(event)
      const permitted = (guest: Electron.WebContents): boolean => mainWindow?.isVisible() === true
        && !mainWindow.isMinimized() && browserGuests.inspectRecordingBrowser(event.sender, lease) === guest
      return browserPreview.captureRecordingFrame(event.sender, lease, url, documentId, permitted, indicators)
    })
  ipcMain.handle(DESKTOP_IPC.browserBeginRemoteShare, (event, lease: DesktopBrowserLeaseId) => {
    assertProductSender(event)
    const connection = phoneConnection.describe()
    if (!connection.enabled) return null
    return browserPreview.beginRemoteShare(event.sender, lease, connection.remoteRoot, guest =>
      mainWindow?.isVisible() === true && !mainWindow.isMinimized() && browserGuests.inspectRecordingBrowser(event.sender, lease) === guest)
  })
  ipcMain.handle(DESKTOP_IPC.browserBeginPhoneShare, (event, lease: DesktopBrowserLeaseId) => {
    assertProductSender(event)
    const host = previewHost
    return browserPreview.beginPhoneShare(event.sender, lease, guest =>
      mainWindow?.isVisible() === true && !mainWindow.isMinimized() && browserGuests.inspectRecordingBrowser(event.sender, lease) === guest,
    async () => {
      const status = await companion.describe()
      assertProductSender(event)
      if (host === undefined || previewHost !== host || !status.available || status.pairedCount === 0) return false
      if (!status.connected) throw new Error('Android phone connection is offline')
      return true
    })
  })
  ipcMain.handle(DESKTOP_IPC.browserEndRemoteShare, (event, lease: DesktopBrowserLeaseId, url: unknown) => {
    assertProductSender(event)
    browserPreview.endRemoteShare(event.sender, lease, url)
  })
  ipcMain.handle(DESKTOP_IPC.browserPick, (event, lease: DesktopBrowserLeaseId, point: { x: number; y: number }) => {
    assertProductSender(event)
    return pickBrowserElement(browserPreview.guest(event.sender, lease), point)
  })
  ipcMain.handle(DESKTOP_IPC.browserCompleteOpen, (event, requestId: string, lease: DesktopBrowserLeaseId) => {
    assertProductSender(event)
    browserPreview.completeOpen(event.sender, requestId, lease)
  })
  ipcMain.handle(DESKTOP_IPC.browserRelease, (event, lease: unknown) => {
    assertProductSender(event)
    return browserGuests.release(event.sender, lease)
  })
  ipcMain.handle(DESKTOP_IPC.browserCommand, async (event, lease: unknown, command: unknown) => {
    assertProductSender(event)
    if (typeof lease === 'string' && typeof command === 'object' && command !== null && 'kind' in command
      && command.kind !== 'preview-viewport') {
      await browserPreview.takeForNavigation(event.sender, lease as DesktopBrowserLeaseId)
    }
    return browserGuests.command(event.sender, lease, command)
  })
  ipcMain.handle(DESKTOP_IPC.devicePreviewAcknowledge, (event, input: unknown) => {
    assertProductSender(event)
    devicePreviews.acknowledge(event.sender, parseDevicePreviewAcknowledgement(input))
  })
  ipcMain.handle(DESKTOP_IPC.devicePreviewBind, (event, input: unknown) => {
    assertProductSender(event)
    devicePreviews.bind(event.sender, parseDevicePreviewBinding(input))
  })
  ipcMain.handle(DESKTOP_IPC.devicePreviewUnbind, (event, input: unknown) => {
    assertProductSender(event)
    devicePreviews.unbind(event.sender, parseDevicePreviewUnbinding(input))
  })
  ipcMain.handle(DESKTOP_IPC.devicePreviewClose, (event, input: unknown) => {
    assertProductSender(event)
    return devicePreviews.close(event.sender, parseDevicePreviewId(input))
  })
  ipcMain.handle(DESKTOP_IPC.devicePreviewStop, async (event, input: unknown) => {
    assertProductSender(event)
    const projectId = parseDevicePreviewProjectId(input)
    const host = previewHost
    if (host === undefined || !devicePreviews.canStop(event.sender, projectId)) throw new Error('Device preview does not own this launcher')
    await host.stopDevicePreview(projectId)
    assertProductSender(event)
    if (previewHost !== host) throw new Error('Device preview Host changed during Stop')
  })
  ipcMain.handle(DESKTOP_IPC.websiteProfilesList, async (event) => {
    assertProductSender(event)
    return websiteAuthority.projectProfiles(await websiteProfiles.list())
  })
  const signInBrowserNames = { firefox: 'Firefox', zen: 'Zen', helium: 'Helium' }
  const assertSignInWindow = (owner: BrowserWindow): void => {
    if (owner.isDestroyed() || owner !== mainWindow) throw new WebsiteProfileError('cancelled', 'Import window closed')
  }
  const requireSignInSite = (site: URL): void => {
    if (!canImportWebsiteCookies(site)) {
      throw new WebsiteProfileError('session-import-site', 'Sign-in import requires a secure website')
    }
  }
  const readApprovedSignIn = async (owner: BrowserWindow, source: DesktopWebsiteSessionImportSource,
    selected: string, site: URL, destination?: { readonly sourceName: string; readonly name: string; readonly existing: boolean }) => {
    requireSignInSite(site)
    assertSignInWindow(owner)
    const browser = signInBrowserNames[source]
    const consent = await ordinaryMessageBox({
      type: 'question', title: formatDesktopMessage(locale.messages.websiteImportTitle, { browser }),
      message: destination === undefined
        ? formatDesktopMessage(locale.messages.websiteImportMessage, { browser, website: site.origin })
        : formatDesktopMessage(locale.messages.websiteWizardImportMessage,
          { browser, source: destination.sourceName, website: site.origin, target: destination.name }),
      detail: destination?.existing === true ? locale.messages.websiteWizardImportExisting : locale.messages.websiteImportDetail,
      buttons: [locale.messages.websiteImportConfirm, locale.messages.cancel], defaultId: 1, cancelId: 1,
    })
    if (consent.response !== 0) throw new WebsiteProfileError('cancelled', 'Browser sign-in import cancelled')
    assertSignInWindow(owner)
    const cookies = await (source === 'helium' ? readHeliumWebsiteCookies : readFirefoxWebsiteCookies)(selected, site)
    assertSignInWindow(owner)
    return cookies
  }
  if (process.platform === 'win32') {
    type SignInSource = Awaited<ReturnType<typeof discoverWebsiteSignInSources>>[number]
    const sourcesByOwner = new WeakMap<WebContents, ReadonlyMap<string, SignInSource>>()
    ipcMain.handle(DESKTOP_IPC.websiteSignInSources, async (event): Promise<readonly DesktopWebsiteSignInSource[]> => {
      assertProductSender(event)
      const roaming = process.env.APPDATA ?? app.getPath('appData')
      const sources = await discoverWebsiteSignInSources(roaming, process.env.LOCALAPPDATA ?? roaming)
      assertProductSender(event)
      const inventory = new Map<string, SignInSource>()
      const summaries = sources.map((source) => {
        const id = randomUUID() as DesktopWebsiteSignInSourceId
        inventory.set(id, source)
        return { id, browser: source.browser, name: source.name }
      })
      sourcesByOwner.set(event.sender, inventory)
      return summaries
    })
    ipcMain.handle(DESKTOP_IPC.websiteSignInImport, async (event, id: unknown, target: unknown) => {
      assertProductSender(event)
      const owner = mainWindow
      const source = typeof id === 'string' ? sourcesByOwner.get(event.sender)?.get(id) : undefined
      if (source === undefined || owner === undefined) {
        throw new WebsiteProfileError('session-import-source', 'The detected browser profile is unavailable')
      }
      if (typeof target !== 'object' || target === null || !('kind' in target) || !('url' in target)) {
        throw new WebsiteProfileError('session-import-target', 'Invalid sign-in destination')
      }
      if (target.kind === 'new' && 'name' in target && typeof target.name === 'string') {
        const name = target.name.trim()
        return websiteProfiles.create({ name, url: target.url, accountLabel: '', mcpServerName: '' }, async (profile, site) => {
          const cookies = await readApprovedSignIn(owner, source.browser, source.path, site,
            { sourceName: source.name, name, existing: false })
          return browserGuests.seedProfileCookies(profile, cookies)
        })
      }
      if (target.kind === 'existing' && 'id' in target) {
        return websiteProfiles.importSignIn(target.id, target.url, async (profile, site) => {
          const cookies = await readApprovedSignIn(owner, source.browser, source.path, site,
            { sourceName: source.name, name: profile.name, existing: true })
          return () => {
            assertSignInWindow(owner)
            return browserGuests.mergeProfileCookies(profile.id, site, cookies)
          }
        })
      }
      throw new WebsiteProfileError('session-import-target', 'Invalid sign-in destination')
    })
  }
  ipcMain.handle(DESKTOP_IPC.websiteProfilesCreate, async (event, input: unknown, importFrom?: unknown) => {
    assertProductSender(event)
    if (importFrom === undefined || importFrom === false) return websiteProfiles.create(input)
    const source = importFrom === true ? 'firefox' : importFrom
    const owner = mainWindow
    if ((source !== 'firefox' && source !== 'zen' && source !== 'helium') || process.platform !== 'win32' || owner === undefined) {
      throw new WebsiteProfileError('session-import-failed', 'Browser sign-in import is unavailable')
    }
    const browser = signInBrowserNames[source]
    return websiteProfiles.create(input, async (id, site) => {
      requireSignInSite(site)
      assertSignInWindow(owner)
      const picker = await dialog.showOpenDialog(owner, source === 'helium'
        ? { title: locale.messages.websiteHeliumSelect, properties: ['openDirectory'] }
        : {
          title: formatDesktopMessage(locale.messages.websiteGeckoSelect, { browser }),
          defaultPath: join(app.getPath('appData'), ...(source === 'firefox' ? ['Mozilla', 'Firefox', 'Profiles'] : ['zen', 'Profiles'])),
          properties: ['openFile'], filters: [{ name: 'SQLite', extensions: ['sqlite'] }],
        })
      const selected = picker.filePaths[0]
      if (picker.canceled || selected === undefined) throw new WebsiteProfileError('cancelled', 'Browser profile selection cancelled')
      const cookies = await readApprovedSignIn(owner, source, selected, site)
      return browserGuests.seedProfileCookies(id, cookies)
    })
  })
  ipcMain.handle(DESKTOP_IPC.websiteProfilesAcquire, async (event, id: unknown, addressHint: unknown) => {
    assertProductSender(event)
    const profile = await websiteProfiles.acquire(id)
    assertProductSender(event)
    websiteProfiles.assertAvailable(profile.id)
    const personal = profile.mcpServerName === ''
    if (addressHint !== undefined && typeof addressHint !== 'string') throw new Error('Browser profile address hint is invalid')
    const address = personal ? addressHint ?? profile.url : profile.url
    return browserGuests.acquireProfile(event.sender, profile.id, address, personal)
  })
  ipcMain.handle(DESKTOP_IPC.websiteProfilesUrl, (event, id: unknown, url: unknown) => {
    assertProductSender(event)
    return websiteProfiles.setUrl(id, url)
  })
  ipcMain.handle(DESKTOP_IPC.websiteProfilesControl, (event, id: unknown, control: unknown) => {
    assertProductSender(event)
    if (control !== 'human') throw new Error('Resume requires an acknowledged website request, not profile-wide permission')
    const draining = websiteAuthority.takeover(parseWebsiteProfileId(id))
    return websiteProfiles.setControl(id, 'human').then(() => draining)
  })
  ipcMain.handle(DESKTOP_IPC.websiteProfilesAccess, (event, id: unknown, access: unknown) => {
    assertProductSender(event)
    return websiteProfiles.setAccess(id, access)
  })
  ipcMain.handle(DESKTOP_IPC.websiteProfilesSaveLogin, async (event, id: unknown, login: unknown) => {
    assertProductSender(event)
    try { await websiteProfiles.saveLogin(id, login) }
    catch (_error: unknown) { throw new Error('Website login could not be saved securely') }
  })
  ipcMain.handle(DESKTOP_IPC.websiteProfilesRemoveLogin, (event, id: unknown) => {
    assertProductSender(event)
    return websiteProfiles.removeLogin(id)
  })
  ipcMain.handle(DESKTOP_IPC.websiteProfilesSignOut, (event, id: unknown) => {
    assertProductSender(event)
    return websiteProfiles.signOut(id)
  })
  ipcMain.handle(DESKTOP_IPC.websiteProfilesForget, (event, id: unknown) => {
    assertProductSender(event)
    return websiteProfiles.forget(id)
  })

  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['ws://127.0.0.1/*'] }, (details, callback) => {
    if (hostUrl === undefined || hostCookie === undefined || details.webContentsId !== mainWindow?.webContents.id) {
      callback({})
      return
    }
    const target = new URL(hostUrl)
    const requested = new URL(details.url)
    if (requested.host !== target.host) { callback({}); return }
    const headers = Object.fromEntries(Object.entries(details.requestHeaders).map(([name, value]) => [name.toLowerCase(), value]))
    if (headers.origin !== 'dsh-app://app') { callback({ cancel: true }); return }
    callback({ requestHeaders: { ...headers, origin: target.origin, cookie: hostCookie, 'sec-fetch-site': 'same-origin' } })
  })

  const assertMainApplication = (event: IpcMainInvokeEvent): BrowserWindow => {
    const owner = mainWindow
    if (owner === undefined || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame
      || !event.senderFrame.url.startsWith('dsh-app://app/')) throw new Error('Rejected Platform command')
    return owner
  }
  ipcMain.on(PLATFORM_IPC.bootstrap, (event) => {
    try { event.returnValue = platformView.bootstrap(event) }
    catch { event.returnValue = null }
  })
  ipcMain.handle(PLATFORM_IPC.open, (event, page: unknown, bounds: unknown) => {
    const owner = assertMainApplication(event)
    if (page !== 'usage' && page !== 'top-up') throw new Error('Invalid Platform page')
    return platformView.open(owner, page, platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.bounds, (event, bounds: unknown) => {
    assertMainApplication(event)
    platformView.setBounds(platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.close, (event) => { assertMainApplication(event); platformView.close() })
  // Only the main window may synchronize its palette with the native material.
  ipcMain.on(DESKTOP_IPC.nativeThemeSet, (event, source: unknown) => {
    if (mainWindow === undefined || event.sender !== mainWindow.webContents) return
    if (source === 'light' || source === 'dark' || source === 'system') nativeTheme.themeSource = source
  })
  ipcMain.handle(DESKTOP_IPC.localeBootstrap, async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame
      || new URL(event.senderFrame.url).origin !== new URL(applicationUrl).origin) {
      throw new Error('desktop welcome: rejected locale request from an unowned frame')
    }
    if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return { languages: systemLanguages, preference: await welcomeBackend.readLocalePreference() }
  })
  ipcMain.on(DESKTOP_IPC.localeChanged, (event, next: unknown) => {
    const window = mainWindow
    if (window === undefined || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
      || typeof next !== 'string') return
    const current = resolveDesktopStartupLocale(next, systemLanguages)
    if (current.id === locale.id) return
    locale = current
    platformView.notifyLocaleChanged()
    windowsLanguage = locale.id
    refreshApplicationMenu()
  })
  ipcMain.handle(DESKTOP_IPC.updatesStatus, (event) => {
    assertProductSender(event)
    return presentDesktopUpdate(updates.state)
  })
  ipcMain.handle(DESKTOP_IPC.deviceInfo, (event) => {
    assertProductSender(event)
    return readDeviceInfo()
  })
  ipcMain.handle(DESKTOP_IPC.onboardingApiKey, async (event) => {
    assertProductSender(event)
    return (await readWelcomeState()).hasApiKey
  })
  ipcMain.on(DESKTOP_IPC.onboardingActive, (event, active: unknown) => {
    const window = mainWindow
    if (window === undefined || window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame !== window.webContents.mainFrame
      || !event.senderFrame.url.startsWith(`${SCHEME}://app/`) || typeof active !== 'boolean') return
    window.setMinimumSize(active ? 960 : 520, 600)
    if (active) {
      const { width, height } = window.getBounds()
      if (width < 960) window.setSize(960, height)
    }
  })
  ipcMain.handle(DESKTOP_IPC.updatesCheck, async (event) => {
    assertProductSender(event)
    await openUpdatePrompt(true)
  })
  ipcMain.handle(DESKTOP_IPC.updatesOpen, async (event) => {
    assertProductSender(event)
    await openUpdatePrompt()
  })
  ipcMain.handle(DESKTOP_IPC.updatesCancelRestart, (event) => {
    assertProductSender(event)
    restartWait?.abort()
  })

  let promptOperation: Promise<void> | undefined
  let policyAuthenticationQueued = false
  const openUpdatePrompt = (manual = false): Promise<void> => {
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
    }
    let failedOperation: 'check' | 'download' | 'verify' | 'install' = 'check'
    promptOperation ??= Promise.resolve().then(async () => {
      if (manual) updateJournal?.action('check-requested')
      const joinedPolicyAuthentication = authenticationOperation !== undefined
      if (joinedPolicyAuthentication) await authenticatePolicy()
      if (isMandatory()) {
        mandatoryUI?.focus()
        if (manual) await Promise.all([checkPolicyManually(), updateSchedule.check(true)])
        return
      }
      let controller: AbortController | undefined
      let progress: Promise<unknown> | undefined
      try {
        let state = updates.state
        if (manual || state.phase === 'idle' || (state.phase === 'error' && state.failedOperation === 'check')) {
          controller = new AbortController()
          ordinaryDialogs.add(controller)
          const parent = currentDialogWindow()
          progress = parent === undefined ? Promise.resolve() : updateDialog.show(parent, { type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateChecking, buttons: [locale.messages.later], cancelId: 0, signal: controller.signal })
          if (!joinedPolicyAuthentication) {
            void checkPolicyManually('deferred').catch((error: unknown) => { console.error(error) })
          }
          state = await updateSchedule.check(true)
        }
        if (isMandatory()) { mandatoryUI?.focus(); return }
        if (state.phase === 'error' && state.failedOperation === 'check') { await showUpdateFailure(state); return }
        if (state.phase === 'error' && state.failedOperation === 'verify') {
          failedOperation = 'verify'
          state = await updateSchedule.check(true)
          if (state.phase === 'error') await showUpdateFailure(state)
          return
        }
        if (state.phase === 'idle') {
          await ordinaryMessageBox({ type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateCurrent,
            detail: formatDesktopMessage(locale.messages.updateCurrentDetail, { version: app.getVersion() }) })
          return
        }
        if (state.phase === 'ready' || (state.phase === 'error' && state.failedOperation === 'install')) {
          if (state.version !== undefined) {
            failedOperation = 'install'
            await showUpdateFailure(await updates.install(state.version))
          }
          return
        }
        if (state.phase === 'available' || state.phase === 'error' && state.failedOperation === 'download') {
          if (manual) {
            const result = await ordinaryMessageBox({ title: locale.messages.updateCheckTitle,
              message: formatDesktopMessage(locale.messages.updateAvailable, { version: state.version ?? '' }),
              detail: locale.messages.updateDetail,
              buttons: [locale.messages.updateDownload], cancelId: 1 })
            if (result.response !== 0) return
          }
          if (isMandatory() || state.version === undefined) return
          controller?.abort()
          failedOperation = 'download'
          state = await downloadUpdate(state.version)
          await showUpdateFailure(state)
        }
        if (state.phase === 'full-download-required' && !isMandatory()) {
          controller?.abort()
          await progress
          failedOperation = 'download'
          const result = await ordinaryMessageBox({ type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateFullDownloadRequired, detail: desktopFullDownloadDetail(locale, state.totalBytes),
            buttons: [locale.messages.updateDownloadFull, locale.messages.updateLater], cancelId: 1 })
          if (result.response === 0 && !isMandatory() && !quitting) {
            await showUpdateFailure(await updates.downloadFull(state))
          }
        }
      } finally {
        controller?.abort()
        if (controller !== undefined) ordinaryDialogs.delete(controller)
        await progress
      }
    }).catch((error: unknown) => showUpdateFailure({ phase: 'error', failedOperation,
      message: desktopErrorState(error).message }))
      .finally(() => { promptOperation = undefined; flushQueuedPolicyAuthentication() })
    return promptOperation
  }

  let authenticationOperation: Promise<DesktopPolicyState | undefined> | undefined
  const authenticatePolicy = () => {
    if (authenticationOperation !== undefined) { policyAuth?.focus(); updateDialog.focus() }
    authenticationOperation ??= runPolicyAuthentication().finally(() => { authenticationOperation = undefined })
    return authenticationOperation
  }
  const flushQueuedPolicyAuthentication = (): void => {
    if (!policyAuthenticationQueued || promptOperation !== undefined || authenticationOperation !== undefined
      || isMandatory() || quitting) return
    policyAuthenticationQueued = false
    void authenticatePolicy().catch((error: unknown) => { console.error(error) })
  }
  const queuePolicyAuthentication = (): void => {
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
      return
    }
    policyAuthenticationQueued = true
    flushQueuedPolicyAuthentication()
  }
  const runPolicyAuthentication = async () => {
    if (policyAuth === undefined || mandatoryPolicy === undefined || quitting) return undefined
    const parent = mandatoryUI?.confirmationWindow ?? currentDialogWindow()
    if (parent === undefined) return undefined
    const consent = await updateDialog.show(parent, { type: 'info', title: locale.messages.policyLoginTitle,
      message: locale.messages.policyLoginRequired, buttons: [locale.messages.policyLogin, locale.messages.later], cancelId: 1 })
    if (consent.response !== 0 || isQuitting()) return undefined
    const outcome = await policyAuth.login()
    if (isQuitting() || outcome === 'cancelled') return undefined
    if (outcome === 'failed') {
      await updateDialog.show(parent, { type: 'error', title: locale.messages.policyLoginTitle,
        message: locale.messages.policyLoginFailed, buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
      return undefined
    }
    // Drain a pre-login request before asking the server to evaluate the new cookies.
    await mandatoryPolicy.check('login-return')
    if (isQuitting()) return undefined
    return mandatoryPolicy.check('login-return', true)
  }

  const checkPolicyManually = async (authentication: 'immediate' | 'deferred' = 'immediate') => {
    if (authenticationOperation !== undefined) return authenticatePolicy()
    const policy = await mandatoryPolicy?.check('manual', true)
    if (policy?.error !== 'authentication-required') return policy
    if (authentication === 'immediate') return authenticatePolicy()
    queuePolicyAuthentication()
    return policy
  }

  const automaticCheck = (): void => {
    if (!quitting) void mandatoryPolicy?.check('foreground-or-resume').catch((error: unknown) => { console.error(error) })
    if (!quitting) void updateSchedule.check().catch((error: unknown) => { console.error(error) })
  }
  powerMonitor.on('resume', automaticCheck)
  app.on('will-quit', () => {
    tray?.dispose()
    tray = undefined
    nativeNotifications.clear()
    updateSchedule.dispose()
    powerMonitor.off('resume', automaticCheck)
    updates.dispose()
  })

  app.setAboutPanelOptions({
    applicationName: CUSTOM_HARNESS_PRODUCT.displayName,
    applicationVersion: app.getVersion(),
    // The release has no separate build number; omit Electron's bundle version.
    version: '',
    copyright: '',
    iconPath: applicationIconPath,
  })
  // A custom application menu replaces Electron's default menu, so macOS needs
  // its standard menus and application hide commands declared explicitly.
  // Keep app.name stable: Electron derives its default userData directory from it.
  const darwin = process.platform === 'darwin'
  const platformMenus = (): MenuItemConstructorOptions[] => darwin
    ? [shortcuts.fileMenu(currentDesktopLocale().messages), { role: 'editMenu' }, { role: 'windowMenu' }]
    : [{ role: 'editMenu' }]
  const hideCommands: MenuItemConstructorOptions[] = darwin
    ? [{ role: 'hide', label: currentDesktopLocale().messages.hideApplication },
      { role: 'hideOthers', label: currentDesktopLocale().messages.hideOtherApplications },
      { role: 'unhide', label: currentDesktopLocale().messages.showAllApplications }, { type: 'separator' }]
    : []
  const applicationItems = (): MenuItemConstructorOptions[] => [
    // Windows has no system About panel; Electron's fallback is a plain
    // message box, so the shell shows its own dimmed dialog instead.
    process.platform === 'win32'
      ? { label: currentDesktopLocale().messages.aboutMenu,
        click: () => { void showAbout().catch((error: unknown) => { console.error(error) }) } }
      : { label: currentDesktopLocale().messages.aboutMenu, role: 'about' },
    { type: 'separator' },
    { label: currentDesktopLocale().messages.cloudMenu, click: () => { openCloudWindow(currentDesktopLocale(), focusPrimaryWindow) } },
    { label: currentDesktopLocale().messages.checkUpdatesMenu, click: () => { void openUpdatePrompt(true) } },
    ...process.platform === 'darwin' || process.platform === 'win32'
      ? [{ label: currentDesktopLocale().messages.cliCommandMenu, click: () => { void commandManager.show() } }] : [],
    ...development ? [
      { type: 'separator' as const },
      { label: currentDesktopLocale().messages.reloadPageMenu, role: 'reload' as const },
      { label: currentDesktopLocale().messages.restartAppHostMenu, click: () => {
        if (quitting) return
        app.relaunch()
        quitWithoutConfirmation()
      } },
    ] : [],
    { type: 'separator' },
    ...hideCommands,
    { role: 'quit', ...(darwin ? { label: currentDesktopLocale().messages.quitApplication }
      : process.platform === 'win32' ? { label: currentDesktopLocale().messages.exitApplication } : {}) },
  ]
  const devToolsItems: MenuItemConstructorOptions[] = [
    { role: 'toggleDevTools', visible: false },
    { role: 'toggleDevTools', visible: false, accelerator: 'F12' },
  ]
  const refreshApplicationMenu = (): void => {
    Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === 'win32' ? devToolsItems : [{
      label: darwin ? app.name : currentDesktopLocale().messages.application,
      submenu: [...applicationItems(), ...devToolsItems],
    }, ...platformMenus()]))
    tray?.relabel()
    taskbar?.repaint()
  }
  refreshApplicationMenu()
  const trayIconPath = development ? join(app.getAppPath(), 'resources', 'tray-windows.ico')
    : join(process.resourcesPath, 'tray.ico')
  if (process.platform === 'win32') {
    // The tray is the way back to a hidden window; without it, relaunching the application still focuses it.
    try {
      tray = new DesktopTray({ iconPath: trayIconPath, locale: currentDesktopLocale,
        open: () => { focusPrimaryWindow() }, quit: () => { app.quit() } })
    } catch (error) { console.warn('desktop tray: unavailable', error) }
  }
  const backgroundNotice = process.platform === 'win32'
    ? new DesktopBackgroundNotice({ markerPath: join(app.getPath('userData'), 'background-close-confirmed'),
      locale: () => locale, show: ordinaryMessageBox, focus: () => { updateDialog.focus() } })
    : undefined
  const quitConfirmation = new DesktopQuitConfirmation({
    locale: () => locale,
    inspect: () => backend.host?.inspectQuit(),
    // No owner window: a hidden window stays hidden and the native box is its own top-level window.
    show: options => dialog.showMessageBox(options),
    // macOS raises the open alert with the application; Electron exposes no handle to the Windows task
    // dialog, so a repeated request there only joins the open decision.
    focus: () => { if (process.platform === 'darwin') app.focus({ steal: true }) },
    // The task dialog draws its main icon at the system icon size; the multi-size ICO yields that
    // size directly, where the 1024 px PNG would be scaled down by GDI.
    ...(process.platform === 'win32' ? { icon: nativeImage.createFromPath(trayIconPath) } : {}),
  })

  if (process.platform === 'win32') {
    ipcMain.handle(DESKTOP_IPC.windowsMenu, (event, name: unknown, x: unknown, y: unknown) => {
      assertDesktopSender(event, ['app'])
      if (mainWindow === undefined || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('desktop menu: rejected sender')
      if ((name !== 'application' && name !== 'edit')
        || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
        || x < 0 || y < 0 || x > 100_000 || y > 100_000) throw new Error('desktop menu: invalid popup request')
      const window = mainWindow
      // Editor-owned history listens to key events rather than Chromium's native undo stack.
      const editItem = (label: string, keyCode: string, modifiers: Array<'control'>, accelerator?: string): MenuItemConstructorOptions => ({
        label,
        ...(accelerator === undefined ? {} : { accelerator }),
        click: () => {
          shortcuts.sendEditingKey(keyCode, modifiers)
        },
      })
      const items: MenuItemConstructorOptions[] = name === 'application' ? applicationItems() : [
        editItem(currentDesktopLocale().messages.undo, 'Z', ['control'], 'Ctrl+Z'),
        editItem(currentDesktopLocale().messages.redo, 'Y', ['control'], 'Ctrl+Y'),
        { type: 'separator' },
        editItem(currentDesktopLocale().messages.cut, 'X', ['control'], 'Ctrl+X'),
        editItem(currentDesktopLocale().messages.copy, 'C', ['control'], 'Ctrl+C'),
        editItem(currentDesktopLocale().messages.paste, 'V', ['control'], 'Ctrl+V'),
        editItem(currentDesktopLocale().messages.delete, 'Delete', []),
        { type: 'separator' },
        editItem(currentDesktopLocale().messages.selectAll, 'A', ['control'], 'Ctrl+A'),
      ]
      const zoom = mainWindow.webContents.getZoomFactor()
      return new Promise<void>((resolve) => {
        Menu.buildFromTemplate(items).popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve })
      })
    })
    ipcMain.on(DESKTOP_IPC.windowsAppearance, (event, language: unknown, color: unknown, symbolColor: unknown) => {
      if (mainWindow === undefined || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame) return
      if (!event.senderFrame.url.startsWith(`${SCHEME}://app/`)) return
      if (typeof language === 'string' && /^[a-zA-Z]+(?:-[a-zA-Z0-9]+)*$/u.test(language)) {
        windowsLanguage = language
      }
      // Empty colors precede client stylesheet installation; only CSS color values cross IPC.
      const validColor = (value: unknown): value is string => typeof value === 'string'
        && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/iu.test(value)
      if (validColor(color) && validColor(symbolColor)) mainWindow.setTitleBarOverlay({ color, symbolColor })
    })
  }

  const hideMainWindow = (window: BrowserWindow): void => {
    void websiteAuthority.requests.revokeOwner(window.webContents, false)
      .catch((_error: unknown) => { /* Hidden guests remain unauthorized after failed settlement. */ })
    if (process.platform === 'darwin' && window.isFullScreen()) {
      // Hiding a fullscreen window leaves an empty black space; leave fullscreen first.
      window.once('leave-full-screen', () => { if (!window.isDestroyed()) window.hide() })
      window.setFullScreen(false)
    } else {
      window.hide()
    }
  }
  const createMainWindow = (): BrowserWindow => {
    const window = createWindow(appPreload, applicationIconPath, false, true)
    mainWindow = window
    taskbar?.dispose()
    taskbar = process.platform === 'win32' ? new DesktopTaskbarUnread(window, currentDesktopLocale) : undefined
    window.webContents.on('did-finish-load', () => { notificationActivation.flush() })
    browserGuests.bind(window, (guest, name) => shortcuts.attachGuest(window, guest, name))
    shortcuts.attach(window)
    window.on('focus', automaticCheck)
    const revokeWebsiteOwner = (includeAutomatic = true): void => {
      void websiteAuthority.requests.revokeOwner(window.webContents, includeAutomatic)
        .catch((_error: unknown) => { /* Native privacy changes retain failed drainage. */ })
    }
    const revokePreviewOwner = (): void => {
      browserGuests.recheckWebsitePopups()
      browserPreview.revokeRemoteShare(window.webContents)
      void devicePreviews.revokeOwner(window.webContents)
        .catch((error: unknown) => { console.error('Device preview visibility revocation could not settle', error) })
    }
    const retirePreviewOwner = (): void => {
      browserPreview.revokeRemoteShare(window.webContents)
      void devicePreviews.revokeOwner(window.webContents, true)
        .catch((error: unknown) => { console.error('Device preview renderer retirement could not settle', error) })
    }
    window.on('hide', revokePreviewOwner)
    window.on('minimize', revokePreviewOwner)
    window.on('close', revokePreviewOwner)
    window.webContents.on('render-process-gone', retirePreviewOwner)
    window.webContents.once('destroyed', retirePreviewOwner)
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) retirePreviewOwner()
    })
    window.on('hide', () => { revokeWebsiteOwner(false) })
    window.on('minimize', () => { revokeWebsiteOwner(false) })
    window.on('close', () => { revokeWebsiteOwner(false) })
    window.webContents.on('render-process-gone', () => { revokeWebsiteOwner() })
    window.webContents.once('destroyed', () => { revokeWebsiteOwner() })
    // Closing hides: the page and the Host keep running, and the next show resumes the same document.
    window.on('close', (event) => {
      if (quitting || shellInstallerOwnsQuit || sessionEnding) return
      event.preventDefault()
      if (process.platform !== 'win32' && isMandatory()) { app.quit(); return }
      if (updateDialog.isOpen) { updateDialog.focus(); return }
      const hide = (): void => {
        if (!quitting && !shellInstallerOwnsQuit && !sessionEnding && !window.isDestroyed()) hideMainWindow(window)
      }
      if (backgroundNotice === undefined) hide()
      else backgroundNotice.close(hide)
    })
    if (process.platform === 'win32') {
      // Shutdown, restart, and log-off must not wait on a confirmation. query-session-end is only a
      // question that another application can veto without any follow-up message, so it does not count.
      window.on('session-end', () => { sessionEnding = true })
    } else {
      // The macOS power-off notification arrives before the terminate request; a cancelled shutdown
      // leaves the process running, and user attention on the window shows the session continues.
      window.on('focus', () => { sessionEnding = false })
      window.on('show', () => { sessionEnding = false })
    }
    window.on('closed', () => {
      if (mainWindow === window) mainWindow = undefined
      void remotePreviews.dispose().catch((error: unknown) => { console.error(error) })
    })
    window.webContents.on('console-message', (details) => {
      if (details.level !== 'error') return
      rendererConsole.push(`${details.sourceId}:${String(details.lineNumber)} ${details.message}`)
    })
    window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3 && !quitting && !window.isDestroyed()) {
        reportFatal(new Error(`Desktop page failed to load: ${url} (${String(code)}: ${description})`), 'renderer')
      }
    })
    window.webContents.on('preload-error', (_event, _path, error) => {
      if (!quitting && !window.isDestroyed()) reportFatal(error, 'renderer')
    })
    window.webContents.on('render-process-gone', (_event, details) => {
      navigation = undefined
      if (!quitting && !window.isDestroyed() && details.reason !== 'clean-exit') {
        reportFatal(new Error(`Desktop renderer exited: ${details.reason}`), 'renderer')
      }
    })
    return window
  }
  const enterWorkspace = async ({ activate = true }: { activate?: boolean } = {}): Promise<void> => {
    if (quitting) return
    const window = mainWindow ?? createMainWindow()
    await navigateMain(applicationUrl)
    if (isQuitting() || recovery.active || window.isDestroyed()) return
    if (activate) window.show()
    else window.showInactive()
    enteredWorkspace = true
    if (welcomeWindow !== undefined) {
      welcomeWindow.close()
      window.webContents.send(DESKTOP_IPC.enterWorkspace)
    }
    welcomeWindow = undefined
    notificationActivation.flush()
    if (raiseAfterUpdate) {
      raiseAfterUpdate = false
      window.moveTop()
      window.focus()
    }
    if (activate && development && process.env.DSH_DESKTOP_OPEN_DEVTOOLS !== '0') {
      window.webContents.openDevTools({ mode: 'detach' })
    }
  }
  let openingWelcome: Promise<void> | undefined
  const showWelcome = (): Promise<void> => {
    if (quitting) return Promise.resolve()
    if (!CUSTOM_HARNESS_PRODUCT.nativeDeepSeekOnboarding) return enterWorkspace()
    if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) {
      welcomeWindow.show()
      welcomeWindow.focus()
      return Promise.resolve()
    }
    openingWelcome ??= (async () => {
      welcomeWindow = await openWelcomeWindow(locale, {
        analyticsEnabled: () => Promise.resolve(false),
        takeNotice: () => {
          const notice = pendingWelcomeNotice
          pendingWelcomeNotice = undefined
          return Promise.resolve(notice)
        },
        startSignIn: async () => {
          if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
          return welcomeBackend.account.start(desktopClientMetadata(locale.id))
        },
        cancelSignIn: async (id) => {
          if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
          return welcomeBackend.account.cancel(id)
        },
        copySignInLink: async (id) => {
          const state = await welcomeBackend?.account.state()
          if (state?.attempt?.id !== id || state.attempt.phase !== 'waiting-browser' || state.attempt.authorizeUrl === undefined) {
            throw new Error('desktop welcome: login link is unavailable')
          }
          await clipboard.writeText(platformLoginUrl(state.attempt.authorizeUrl))
        },
        saveApiKey: async (apiKey) => {
          if (backend.host === undefined || welcomeBackend === undefined) return { ok: false }
          const saved = await welcomeBackend.save(apiKey)
          if (!saved.ok) return saved
          await enterWorkspace()
          return { ok: true }
        },
        skip: enterWorkspace,
      })
      const window = welcomeWindow
      window.once('closed', () => {
        void welcomeBackend?.account.state().then((state) => {
          if (state.attempt !== null && !enteredWorkspace) return welcomeBackend?.account.cancel(state.attempt.id)
          return undefined
        }).catch(() => undefined)
      })
      window.once('closed', () => {
        if (welcomeWindow === window) welcomeWindow = undefined
        if (enteredWorkspace || recovery.active) return
        // Nothing runs before the workspace opens. macOS keeps the Dock convention and drops the
        // unused main window so the next activation rebuilds the welcome; elsewhere the close quits.
        if (process.platform === 'darwin') mainWindow?.destroy()
        else app.quit()
      })
      if (isQuitting() || recovery.active || enteredWorkspace) window.close()
      else mainWindow?.hide()
    })().finally(() => { openingWelcome = undefined })
    return openingWelcome
  }
  const openInitialWindow = async (): Promise<void> => {
    if (quitting || recovery.active) return
    const state = await readWelcomeState()
    if (isQuitting() || backend.state.phase !== 'ready') return
    locale = resolveDesktopStartupLocale(state.localePreference, systemLanguages)
    windowsLanguage = locale.id
    refreshApplicationMenu()
    if (!enteredWorkspace && requiresNativeWelcome({ loggedIn: state.loggedIn, hasApiKey: state.hasApiKey })) {
      // A later login must retain its own activation policy instead of replaying startup focus.
      raiseAfterUpdate = false
      await showWelcome()
    } else {
      await enterWorkspace()
    }
  }
  focusPrimaryWindow = () => {
    if (quitting) return
    if (isMandatory()) { mandatoryUI?.focus(); return }
    const window = welcomeWindow ?? mainWindow
    if (window === undefined || window.isDestroyed()) {
      try { createMainWindow() } catch (error) { reportFatal(error, 'main'); return }
      void (backend.state.phase === 'ready' ? openInitialWindow() : navigateMain(applicationUrl)).catch((error: unknown) => { reportFatal(error, 'main') })
      return
    }
    // Startup and sign-out select the visible window before activation may reveal the workspace.
    if (window === mainWindow && !enteredWorkspace) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  if (app.isPackaged || process.env.DSH_DESKTOP_DEV_APP === '1') app.setAsDefaultProtocolClient('dsh')
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (url === 'dsh://open' || url === 'dsh://open/') focusPrimaryWindow()
  })

  app.on('activate', (_event, hasVisibleWindows) => {
    if (!hasVisibleWindows) focusPrimaryWindow()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  if (process.platform !== 'win32') powerMonitor.on('shutdown', () => { sessionEnding = true })
  const finishQuit = (): void => {
    quitting = true
    shuttingDown = true
    updateJournal?.action('quit-requested')
    quitConfirmation.dispose()
    backgroundNotice?.dispose()
    tray?.dispose()
    taskbar?.dispose()
    stopAccount?.()
    if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.hide()
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.hide()
    updateSchedule.dispose()
    restartWait?.abort()
    updateDialog.dispose()
    mandatoryUI?.dispose()
    void Promise.all([disposeFileDrag(), remotePreviews.dispose(), backend.close(),
      Promise.resolve(mandatoryPolicy?.dispose()).then(() => policyAuth?.dispose()),
      // A Platform cleanup failure is logged without cutting the remaining Host shutdown short.
      platformView.dispose().catch((error: unknown) => { console.error(error) })])
      .catch((error: unknown) => { console.error(error) }).finally(() => { app.quit() })
  }
  app.on('before-quit', (event) => {
    if (shellInstallerOwnsQuit) {
      shuttingDown = true
      quitConfirmation.dispose()
      backgroundNotice?.dispose()
      updateJournal?.action('quit-requested')
      tray?.dispose()
      taskbar?.dispose()
      updateDialog.dispose()
      mandatoryUI?.dispose()
      // Installation preparation already awaited Platform storage cleanup.
      void platformView.dispose().catch((error: unknown) => { console.error(error) })
      return
    }
    if (quitting) return
    event.preventDefault()
    if (skipQuitConfirmation || sessionEnding) { finishQuit(); return }
    void quitConfirmation.confirm().then((approved) => {
      if (quitting || shellInstallerOwnsQuit) return
      if (approved) { finishQuit(); return }
      // A quit that started from closing the welcome window destroyed it; a cancelled quit needs it back.
      if (!enteredWorkspace && !recovery.active) void showWelcome().catch((error: unknown) => { reportFatal(error, 'main') })
    }).catch((error: unknown) => { console.error(error); if (!quitting && !shellInstallerOwnsQuit) finishQuit() })
  })

  mainWindow = createMainWindow()
  const manifest: unknown = JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8'))
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop policy: invalid application manifest')
  const updateEnvironment = 'dshDesktopUpdateEnvironment' in manifest ? manifest.dshDesktopUpdateEnvironment : undefined
  updates.setStableOnly(updateEnvironment !== 'test')
  const developmentPolicy = app.isPackaged ? undefined : process.env.DSH_DESKTOP_MANDATORY_UPDATE_CONFIG
  const policyInput: unknown = app.isPackaged
    ? ('dshMandatoryUpdatePolicy' in manifest ? manifest.dshMandatoryUpdatePolicy : undefined)
    : developmentPolicy === undefined ? undefined : JSON.parse(developmentPolicy) as unknown
  const policyConfig = resolveDesktopPolicyConfig(policyInput, !app.isPackaged)
  if (policyConfig !== undefined) {
    if (policyConfig.authentication === 'feishu-test') {
      policyAuth = new DesktopPolicyTestAuth(policyConfig.origin, policyConfig.allowedAuthOrigins, locale,
        () => mandatoryUI?.confirmationWindow ?? currentDialogWindow(),
        (event) => { console.info(`desktop policy authentication: ${event}`); updateJournal?.action(`policy-login-${event}`) })
    }
    if (!['win32', 'darwin'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch)) throw new Error('desktop policy: unsupported platform')
    let wasBlocking = false
    mandatoryPolicy = new DesktopMandatoryUpdatePolicy(policyConfig, {
      platform: process.platform as 'win32' | 'darwin', arch: process.arch as 'x64' | 'arm64',
      bundledDshVersion: app.isPackaged ? readDesktopRuntime(resources.dsh).release.version : app.getVersion(),
    }, (state) => {
      if (state.error !== 'authentication-required') policyAuthenticationQueued = false
      if (state.blocking) {
        for (const controller of ordinaryDialogs) controller.abort()
        if (!wasBlocking) updateDialog.cancel()
      }
      mandatoryUI?.sync()
      if (state.blocking && !wasBlocking) void updateSchedule.check(false, true).catch((error: unknown) => { console.error(error) })
      wasBlocking = state.blocking
      if (!state.blocking) notificationActivation.flush()
    }, policyAuth?.request, () => desktopClientMetadata(locale.id))
    const policy = mandatoryPolicy
    mandatoryUI = new DesktopMandatoryUpdateWindow({
      overlays: updateOverlays,
      preload: fileURLToPath(new URL('./preload-mandatory.cjs', import.meta.url)), locale,
      allowedPageOrigins: policyConfig.allowedPageOrigins, parent: () => mainWindow,
      policy: () => policy.state, update: () => updates.state,
      refresh: async () => { await Promise.all([checkPolicyManually(), updateSchedule.check(true)]) },
      download: downloadUpdate, downloadFull: confirmation => updates.downloadFull(confirmation),
      install: version => updates.install(version),
    })
    void mandatoryPolicy.check('launch').then((state) => {
      if (app.isPackaged && state.error === 'authentication-required' && !isQuitting()) queuePolicyAuthentication()
    }).catch((error: unknown) => { console.error(error) })
  }
  notificationActivation.connect({
    focus: () => { focusPrimaryWindow() },
    selectSession: (sessionId) => {
      const window = mainWindow
      if (quitting || recovery.active || isMandatory() || backend.state.phase !== 'ready' || !enteredWorkspace || welcomeWindow !== undefined
        || window === undefined || window.isDestroyed() || window.webContents.isDestroyed()
        || window.webContents.isLoadingMainFrame()) return false
      const currentUrl = window.webContents.getURL()
      if (currentUrl === '') return false
      const url = new URL(currentUrl)
      if (url.protocol !== `${SCHEME}:` || url.host !== 'app' || url.username !== '' || url.password !== '') return false
      window.webContents.send(DESKTOP_IPC.notificationActivated, sessionId)
      return true
    },
  })
  automaticCheck()
  await reconcileBackend().catch(() => undefined)
  // Window lifecycle callbacks run while backend startup is pending.
  if (isQuitting()) return
  const window = currentMainWindow()
  if (window !== undefined && development && process.env.DSH_DESKTOP_OPEN_DEVTOOLS !== '0') {
    window.webContents.openDevTools({ mode: 'detach' })
  }
  publishUpdate(updateState)
}

const desktopProductState = customHarnessDesktopState()
configureCustomHarnessProductIdentity(desktopProductState)
// Electron stores its instance lock under userData, so the directory must exist before the claim.
prepareCustomHarnessProductState(desktopProductState)
const ownsDesktopInstance = claimDesktopSingleInstance(app, (argv) => {
  const action = protocolNotifications && argv !== undefined ? parseNotificationActivationArguments(argv) : undefined
  if (action !== undefined) notificationActivation.activate(action)
  else focusPrimaryWindow()
}, () => {
  // A staging launch that loses the lock has already built for minutes; a
  // silent exit would leave the launcher's window never appearing with no
  // explanation. The packaged app keeps its quiet focus-the-owner behavior.
  if (app.isPackaged) return
  dialog.showErrorBox(CUSTOM_HARNESS_PRODUCT.displayName,
    'Another Harnessy instance is already running with this profile. Quit it from its system tray, then start the staging app again.')
})

if (ownsDesktopInstance && protocolNotifications) {
  const action = parseNotificationActivationArguments(process.argv)
  if (action !== undefined) notificationActivation.activate(action)
  // Install before ready so cold open-url delivery cannot precede the activation listener.
  app.on('open-url', (event, uri) => {
    const action = parseNotificationActivationUri(uri)
    if (action === undefined) return
    event.preventDefault()
    notificationActivation.activate(action)
  })
}

if (ownsDesktopInstance) void app.whenReady().then(main).catch(async (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(error)
  const diagnosticFile = process.env.DSH_DESKTOP_DIAGNOSTIC_FILE
  if (diagnosticFile !== undefined) {
    await writeFile(diagnosticFile, `${error instanceof Error ? error.stack ?? message : message}\n`).catch(() => undefined)
  }
  reportFatal(error, 'main')
}).catch((error: unknown) => {
  console.error(error)
  app.exit(1)
})

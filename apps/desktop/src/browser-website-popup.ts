/** Native sign-in window that retains the website opener without granting app access. */
import type { BrowserWindow, BrowserWindowConstructorOptions, Session } from 'electron'

/**
 * Set security preferences before Chromium allocates the child renderer.
 * @param session - the originating tab's already restricted session.
 * @param title - trusted native title while the popup is loading.
 * @returns options for Electron's native window creation.
 */
export function websitePopupOptions(session: Session, title: string): BrowserWindowConstructorOptions {
  return {
    title, show: false, width: 640, height: 740, center: true,
    fullscreen: false, fullscreenable: false, frame: true, transparent: false, alwaysOnTop: false,
    webPreferences: {
      session, contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, navigateOnDragDrop: false,
    },
  }
}

/**
 * Restrict navigation and keep website titles out of the native sign-in chrome.
 * @param popup - native child already attached to its opener.
 * @param canNavigate - checks the exact opener and approved HTTP(S) destinations.
 * @param title - localized title for the committed origin.
 * @param openerOrigin - trusted origin to display while the popup remains blank.
 */
export function bindWebsitePopup(popup: BrowserWindow,
  canNavigate: (url: string) => boolean, title: (origin: string) => string, openerOrigin: string): void {
  popup.removeMenu()
  const contents = popup.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-attach-webview', (event) => { event.preventDefault() })
  contents.on('login', (event, _details, _authentication, callback) => { event.preventDefault(); callback() })
  popup.on('page-title-updated', (event) => { event.preventDefault() })
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame && !canNavigate(event.url)) event.preventDefault()
  })
  contents.on('will-redirect', (event, url, _inPlace, mainFrame) => {
    if (mainFrame && !canNavigate(url)) event.preventDefault()
  })
  contents.on('did-navigate', (_event, url) => {
    if (!canNavigate(url)) { popup.destroy(); return }
    popup.setTitle(title(url === 'about:blank' ? openerOrigin : new URL(url).origin))
  })
  contents.once('render-process-gone', () => { if (!popup.isDestroyed()) popup.destroy() })
  popup.once('ready-to-show', () => {
    const url = contents.getURL() || 'about:blank'
    if (canNavigate(url)) popup.show()
    else popup.destroy()
  })
}

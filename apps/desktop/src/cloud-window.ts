/** Standalone Cloud client with no host credentials, preload or persistent browser storage. */
import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { SCHEME } from './ipc.ts'
import type { DesktopLocale } from './locale.ts'
import { serveWebDocument } from './web-document.ts'

let current: BrowserWindow | undefined

/**
 * Open one private task window per Desktop process.
 * @param locale - Shell language.
 * @param local - Restore the primary workspace when the user selects Local.
 */
export function openCloudWindow(locale: DesktopLocale, local: () => void): void {
  if (current !== undefined) {
    if (current.isMinimized()) current.restore()
    current.show()
    current.focus()
    return
  }
  const view = new BrowserWindow({
    width: 1060, height: 760, minWidth: 520, minHeight: 500, show: false,
    title: 'Harnessy Cloud', autoHideMenuBar: true,
    webPreferences: {
      partition: 'harnessy-cloud', sandbox: true, nodeIntegration: false, contextIsolation: true,
      devTools: false, spellcheck: false, webSecurity: true,
    },
  })
  current = view
  view.setMenu(null)
  const contents = view.webContents
  const isolated = contents.session
  isolated.setPermissionRequestHandler((_sender, _permission, respond) => { respond(false) })
  isolated.setPermissionCheckHandler(() => false)
  isolated.protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url)
    if (url.host !== 'cloud' || !['/cloud.html', '/cloud.css', '/cloud.js'].includes(url.pathname)) {
      return new Response(null, { status: 404 })
    }
    return serveWebDocument(request, join(app.getAppPath(), 'renderer'))
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const page = 'dsh-app://cloud/cloud.html?lang=' + locale.id
  contents.on('will-navigate', (event, url) => {
    if (url === page) return
    event.preventDefault()
    if (url === 'dsh-app://cloud/local') {
      view.close()
      local()
    }
  })
  view.once('closed', () => {
    isolated.protocol.unhandle(SCHEME)
    current = undefined
  })
  view.once('ready-to-show', () => { if (!view.isDestroyed()) view.show() })
  void view.loadURL(page).catch(() => {
    if (!view.isDestroyed()) view.close()
  })
}

/** A local, view-only window for a live native browser guest. */
import { BrowserWindow, type WebContents } from 'electron'
import type { DesktopBrowserLeaseId } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import type { DesktopLocale } from './locale.ts'

const DOCK_URL = 'about:blank#dock-preview'
const FRAME_INTERVAL_MS = 50
const MAX_FRAME_WIDTH = 1440
const MAX_FRAME_HEIGHT = 1080

function escapeText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
}

function viewerUrl(locale: DesktopLocale): string {
  const { browserPopoutTitle, browserPopoutDock, browserPopoutWaiting } = locale.messages
  const html = `<!doctype html>
<html lang="${locale.id}">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escapeText(browserPopoutTitle)}</title>
<style>
  :root { color-scheme: light dark; font: 13px system-ui, sans-serif; color: CanvasText; background: Canvas; }
  body { display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100vh; margin: 0; }
  header { display: flex; justify-content: flex-end; padding: 6px 8px; border-bottom: 1px solid GrayText; }
  a { display: block; padding: 4px 10px; border: 1px solid GrayText; border-radius: 4px; color: inherit; text-decoration: none; }
  a:hover { background: ButtonFace; } a:focus-visible { outline: 2px solid Highlight; }
  main { display: grid; place-items: center; overflow: hidden; }
  img { width: 100%; height: 100%; object-fit: contain; }
  [hidden] { display: none; }
</style>
<header><a href="${DOCK_URL}">${escapeText(browserPopoutDock)}</a></header>
<main><p id="waiting" role="status">${escapeText(browserPopoutWaiting)}</p>
<img id="preview" alt="${escapeText(browserPopoutTitle).replaceAll('"', '&quot;')}" hidden></main>
</html>`
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
}

interface BrowserPopoutSource {
  readonly lease: DesktopBrowserLeaseId
  readonly owner: WebContents
  readonly guest: WebContents
  readonly changed: (open: boolean) => void
}

interface OpenPopout extends BrowserPopoutSource {
  readonly window: BrowserWindow
  readonly ownerThrottled: boolean
  readonly guestThrottled: boolean
  timer?: ReturnType<typeof setTimeout>
  lastFrame?: string
}

/** Owns one detached preview. The original guest remains attached to its tab for the entire lifetime. */
export class DesktopBrowserPopout {
  private current: OpenPopout | undefined

  /**
   * Open a viewer for an approved ordinary guest and retain the original document.
   * @param source - exact attached guest, owner, lease and renderer notification.
   * @param locale - trusted Desktop window labels.
   * @returns after the viewer is shown.
   */
  async open(source: BrowserPopoutSource, locale: DesktopLocale): Promise<void> {
    if (this.current?.owner === source.owner && this.current.lease === source.lease) {
      if (this.current.window.isVisible()) this.current.window.focus()
      return
    }
    this.dispose()
    const window = new BrowserWindow({
      title: locale.messages.browserPopoutTitle, width: 640, height: 460, minWidth: 280, minHeight: 200,
      show: false, alwaysOnTop: true, autoHideMenuBar: true, skipTaskbar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
        partition: 'harnessy-browser-preview-window', backgroundThrottling: false },
    })
    const active: OpenPopout = { ...source, window,
      ownerThrottled: source.owner.getBackgroundThrottling(), guestThrottled: source.guest.getBackgroundThrottling() }
    this.current = active
    const contents = window.webContents
    const url = viewerUrl(locale)
    window.removeMenu()
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => {
      event.preventDefault()
      if (this.current !== active || event.url !== DOCK_URL) return
      this.dispose()
      BrowserWindow.fromWebContents(source.owner)?.show()
    })
    contents.once('render-process-gone', () => { if (this.current === active) this.dispose() })
    window.once('closed', () => { this.finish(active) })
    try {
      source.owner.setBackgroundThrottling(false)
      source.guest.setBackgroundThrottling(false)
      await window.loadURL(url)
      if (this.current !== active) return
      window.show()
      source.changed(true)
      void this.capture(active, contents.getURL())
    } catch (error) {
      if (this.current !== active) return
      this.close(source.owner, source.lease)
      throw new Error('Browser preview window could not open', { cause: error })
    }
  }

  /**
   * Destroy the local viewer for an exact lease. The tab and its document remain in place.
   * @param owner - authenticated product renderer.
   * @param lease - tab whose preview should dock.
   */
  close(owner: WebContents, lease: DesktopBrowserLeaseId): void {
    if (this.current?.owner === owner && this.current.lease === lease) this.dispose()
  }

  /** Close the current viewer and stop scheduling captures. */
  dispose(): void {
    const active = this.current
    if (active === undefined) return
    this.finish(active)
    if (!active.window.isDestroyed()) active.window.destroy()
  }

  private finish(active: OpenPopout): void {
    if (this.current !== active) return
    this.current = undefined
    clearTimeout(active.timer)
    if (!active.guest.isDestroyed()) active.guest.setBackgroundThrottling(active.guestThrottled)
    if (!active.owner.isDestroyed()) {
      active.owner.setBackgroundThrottling(active.ownerThrottled)
      active.changed(false)
    }
  }

  private async capture(active: OpenPopout, url: string): Promise<void> {
    const { guest, window } = active
    if (this.current !== active) return
    try {
      const image = await guest.capturePage(undefined, { stayHidden: true, stayAwake: true })
      if (this.current !== active) return
      if (window.webContents.getURL() !== url) { this.dispose(); return }
      if (!image.isEmpty()) {
        const { width, height } = image.getSize()
        const scale = Math.min(1, MAX_FRAME_WIDTH / width, MAX_FRAME_HEIGHT / height)
        const pixels = scale === 1 ? image : image.resize({ width: Math.max(1, Math.round(width * scale)) })
        const encoded = 'data:image/jpeg;base64,' + pixels.toJPEG(82).toString('base64')
        if (encoded !== active.lastFrame) {
          await window.webContents.executeJavaScript(`{
            const image = document.getElementById('preview');
            image.src = ${JSON.stringify(encoded)};
            image.hidden = false;
            document.getElementById('waiting').hidden = true;
          }`)
          active.lastFrame = encoded
        }
      }
      if (this.current === active) active.timer = setTimeout(() => { void this.capture(active, url) }, FRAME_INTERVAL_MS)
    } catch (_error: unknown) {
      if (this.current === active) this.dispose()
    }
  }
}

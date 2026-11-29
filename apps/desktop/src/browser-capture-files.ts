/** Windows file and clipboard operations for explicitly saved browser captures. */
import { randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, clipboard, ClipboardItem, shell, type WebContents } from 'electron'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { BrowserCaptureFile, BrowserCaptureFileId } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'

const RECORDING_LIMIT = 32 * 1024 * 1024
const RECEIPT_LIMIT = 64

/** Associates short-lived clipboard and Explorer actions with files written by this window. */
export class DesktopBrowserCaptureFiles {
  private readonly records = new Map<string, { readonly owner: number; readonly file: BrowserCaptureFile; readonly path: string }>()

  /**
   * Write a bounded captured PNG.
   * @param owner - authenticated product renderer.
   * @param bytes - PNG from the native capture operation.
   * @returns a receipt for the new file.
   */
  saveScreenshot(owner: WebContents, bytes: Buffer): Promise<BrowserCaptureFile> {
    return this.save(owner, 'screenshot', bytes)
  }

  /**
   * Validate and write the completed WebM from the renderer's recorder.
   * @param owner - authenticated product renderer.
   * @param input - encoded WebM bytes from IPC.
   * @returns a receipt for the new file.
   */
  saveRecording(owner: WebContents, input: unknown): Promise<BrowserCaptureFile> {
    if (!(input instanceof Uint8Array) || input.byteLength <= 4 || input.byteLength > RECORDING_LIMIT
      || input[0] !== 0x1a || input[1] !== 0x45 || input[2] !== 0xdf || input[3] !== 0xa3) {
      throw new Error('Browser recording data rejected')
    }
    return this.save(owner, 'recording', input)
  }

  /**
   * Act on a file previously written for this renderer.
   * @param owner - authenticated product renderer.
   * @param id - receipt received over IPC.
   * @param action - requested clipboard or Explorer operation.
   * @returns after native dispatch.
   */
  async act(owner: WebContents, id: unknown, action: unknown): Promise<void> {
    if (action !== 'copy-image' && action !== 'copy-path' && action !== 'reveal') throw new Error('Browser capture action rejected')
    const record = typeof id === 'string' ? this.records.get(id) : undefined
    if (record?.owner !== owner.id || !(await lstat(record.path)).isFile()) throw new Error('Browser capture file unavailable')
    if (owner.isDestroyed()) throw new Error('Browser capture window closed')
    if (action === 'reveal') shell.showItemInFolder(record.path)
    else if (action === 'copy-path') await clipboard.writeText(record.path)
    else {
      if (record.file.kind !== 'screenshot') throw new Error('Browser capture is not an image')
      const image = await readFile(record.path)
      if (owner.isDestroyed()) throw new Error('Browser capture window closed')
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(image)], { type: 'image/png' }) })])
    }
  }

  private async save(owner: WebContents, kind: BrowserCaptureFile['kind'], bytes: Uint8Array): Promise<BrowserCaptureFile> {
    const id = randomUUID() as BrowserCaptureFileId
    const directory = join(app.getPath('downloads'), 'Harnessy Browser')
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
    const path = join(directory, `${kind}-${stamp}-${id}.${kind === 'screenshot' ? 'png' : 'webm'}`)
    await writeFileAtomic(path, bytes, { mode: 0o600, dirMode: 0o700 })
    const file = { kind, id }
    if (!owner.isDestroyed()) {
      this.records.set(id, { owner: owner.id, file, path })
      if (this.records.size > RECEIPT_LIMIT) {
        const oldest = this.records.keys().next().value
        if (oldest !== undefined) this.records.delete(oldest)
      }
    }
    return file
  }
}

/** Publish a completed, human-initiated guest download into the Windows Downloads folder. */
import { constants, mkdtempSync } from 'node:fs'
import { copyFile, mkdir, rmdir, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { app, type DownloadItem } from 'electron'

/** @param suggested - Chromium's suggested filename. @returns one safe Windows filename. */
export function websiteDownloadName(suggested: string): string {
  const leaf = suggested.split(/[\\/]/u).at(-1) ?? ''
  const clean = leaf.replace(/[<>:"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, '_').replace(/[ .]+$/u, '')
  if (clean === '') return 'download'
  const extension = extname(clean).slice(0, 24)
  const stem = clean.slice(0, clean.length - extname(clean).length).slice(0, 150)
  const reserved = /^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/iu.test(stem)
  return (reserved ? '_' : '') + stem + extension
}

async function copyIntoDownloads(source: string, directory: string, name: string): Promise<void> {
  await mkdir(directory, { recursive: true })
  const extension = extname(name)
  const stem = extension === '' ? name : name.slice(0, -extension.length)
  for (let index = 0; index < 100; index++) {
    const target = join(directory, index === 0 ? name : `${stem} (${index})${extension}`)
    try { await copyFile(source, target, constants.COPYFILE_EXCL); return }
    catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'EEXIST') throw error
    }
  }
  throw new Error('Could not select an unused download name')
}

async function discard(directory: string, payload: string): Promise<void> {
  for (const filename of [payload, payload + '.crdownload']) {
    try { await unlink(filename) }
    catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') throw error
    }
  }
  await rmdir(directory)
}

/**
 * Configure the native item before its save dialog opens. Publish only completed transfers.
 * @param item - authorized Chromium download.
 * @param failed - report an interrupted transfer or publication failure.
 */
export function saveWebsiteDownload(item: DownloadItem, failed: () => void): void {
  const name = websiteDownloadName(item.getFilename())
  const output = app.getPath('downloads')
  const directory = mkdtempSync(join(app.getPath('temp'), 'dsh-site-download-'))
  const payload = join(directory, name)
  const cleanup = (): Promise<void> => discard(directory, payload).catch((_error: unknown) => {
    console.warn('Temporary browser download could not be discarded')
  })
  try { item.setSavePath(payload) }
  catch (error) { void cleanup(); throw error }
  item.once('done', (_event, state) => {
    const completed = state === 'completed' ? copyIntoDownloads(payload, output, name)
      : state === 'interrupted' ? Promise.reject(new Error('Browser download interrupted')) : Promise.resolve()
    void completed.catch(() => { failed() }).finally(cleanup).catch((_error: unknown) => {
      console.warn('Browser download completion could not be reported')
    })
  })
}

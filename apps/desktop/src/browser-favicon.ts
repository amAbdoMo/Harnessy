/** Read a page's own icon through its restricted Chromium session. */
import { nativeImage, type Session } from 'electron'

const MAX_ICON_BYTES = 64 * 1024
const MAX_OUTPUT_LENGTH = 1_800

async function iconBytes(session: Session, origin: string, candidate: string, signal: AbortSignal): Promise<Buffer | undefined> {
  if (candidate.startsWith('data:image/png;base64,')) {
    if (candidate.length > MAX_ICON_BYTES * 4 / 3 + 32) return undefined
    return Buffer.from(candidate.slice('data:image/png;base64,'.length), 'base64')
  }
  if (candidate.length > 2048 || !URL.canParse(candidate)) return undefined
  const url = new URL(candidate)
  if (url.origin !== origin || url.username !== '' || url.password !== ''
    || (url.protocol !== 'https:' && url.protocol !== 'http:')) return undefined
  const response = await session.fetch(url.href, { credentials: 'omit', redirect: 'error', signal })
  if (response.body === null) return undefined
  const reader = response.body.getReader()
  try {
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_ICON_BYTES) return undefined
    const parts: Uint8Array[] = []
    let length = 0
    for (;;) {
      const part = await reader.read()
      if (part.done) return Buffer.concat(parts, length)
      length += part.value.byteLength
      if (length > MAX_ICON_BYTES) return undefined
      parts.push(part.value)
    }
  } finally { await reader.cancel() }
}

/**
 * Return a small local PNG for an icon reported by the attached page.
 * @param session - the existing webpage session.
 * @param origin - validated top-level HTTP(S) origin.
 * @param candidates - Chromium-reported favicon URLs.
 * @param signal - cancellation when the tab or document changes.
 * @returns a bounded PNG data URL, or undefined for an unavailable icon.
 */
export async function readBrowserFavicon(session: Session, origin: string, candidates: readonly string[],
  signal: AbortSignal): Promise<string | undefined> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(4_000)])
  for (const candidate of candidates.slice(0, 4)) {
    if (deadline.aborted) break
    try {
      const bytes = await iconBytes(session, origin, candidate, deadline)
      if (bytes === undefined || deadline.aborted) continue
      const image = nativeImage.createFromBuffer(bytes)
      if (image.isEmpty()) continue
      const size = image.getSize()
      if (size.width * size.height > 1024 * 1024) continue
      const png = image.resize({ width: 16, height: 16 }).toDataURL()
      if (png.length <= MAX_OUTPUT_LENGTH) return png
    } catch (_error: unknown) { /* Try the next icon if the site or decoder refuses this file. */ }
  }
  return undefined
}

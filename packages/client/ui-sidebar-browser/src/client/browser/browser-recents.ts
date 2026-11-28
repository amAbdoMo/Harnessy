/** Local, bounded history for the Windows Browser start page. */
import { parseBrowserAddress, type BrowserTarget } from './url.ts'

const STORAGE_KEY = 'dsh.browser.recents.v1'
const MAX_ENTRIES = 8

/** A recently opened ordinary page, with its display title. */
export interface BrowserRecent {
  readonly url: string
  readonly title: string
}

function recent(url: string, title: string): BrowserRecent | undefined {
  if (!/^https?:\/\//iu.test(url) || url.length > 2048) return undefined
  const address = parseBrowserAddress(url)
  if (!address.ok) return undefined
  const parsed = new URL(address.target.url)
  parsed.search = ''
  parsed.hash = ''
  return { url: parsed.href, title: title.trim().slice(0, 160) || parsed.host }
}

/**
 * Read stored ordinary visits in most-recent-first order.
 * @returns up to eight validated visits.
 */
export function readBrowserRecents(): BrowserRecent[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (!Array.isArray(stored)) return []
    const entries = new Map<string, BrowserRecent>()
    for (const value of stored.slice(0, MAX_ENTRIES)) {
      if (typeof value !== 'object' || value === null || typeof value.url !== 'string' || typeof value.title !== 'string') continue
      const entry = recent(value.url, value.title)
      if (entry !== undefined && !entries.has(entry.url)) entries.set(entry.url, entry)
    }
    return Array.from(entries.values())
  } catch (_error: unknown) {
    return []
  }
}

function storeRecents(entries: BrowserRecent[]): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(entries)) }
  catch (_error: unknown) { /* An unavailable history store must not prevent browsing. */ }
}

/**
 * Record a loaded ordinary page for the start page.
 * @param target - current page's observed address and title.
 */
export function recordBrowserRecent(target: BrowserTarget): void {
  const entry = recent(target.url, target.title)
  if (entry === undefined) return
  const entries = readBrowserRecents()
  if (entries[0]?.url === entry.url && entries[0].title === entry.title) return
  storeRecents([entry, ...entries.filter(item => item.url !== entry.url)].slice(0, MAX_ENTRIES))
}

/**
 * Remove one suggested address.
 * @param url - exact list entry.
 * @returns the updated list.
 */
export function removeBrowserRecent(url: string): BrowserRecent[] {
  const remaining = readBrowserRecents().filter(entry => entry.url !== url)
  storeRecents(remaining)
  return readBrowserRecents()
}

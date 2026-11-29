/** Bounded, project-owned Windows Browser visits. */
import { parseBrowserAddress, type BrowserTarget } from './url.ts'

const STORAGE_KEY = 'dsh.browser.recents.v2'
const MAX_ENTRIES = 50
const MAX_PROJECTS = 20

/** A committed ordinary page, with its local raster icon when available. */
export type BrowserRecent = BrowserTarget & { readonly icon?: string | undefined }

const empty: readonly BrowserRecent[] = []
const listeners = new Set<() => void>()
let projects: ReadonlyMap<string, readonly BrowserRecent[]> | undefined

/**
 * Validate the image before the shell renders it.
 * @param value - native or persisted image.
 * @returns a bounded inline PNG, when valid.
 */
export function browserSiteIcon(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 1800 && /^data:image\/png;base64,[a-z0-9+/]+={0,2}$/iu.test(value)
    ? value : undefined
}

function recent(url: string, title: string, value: unknown): BrowserRecent | undefined {
  if (!/^https?:\/\//iu.test(url) || url.length > 2048) return undefined
  const address = parseBrowserAddress(url)
  if (!address.ok) return undefined
  const parsed = new URL(address.target.url)
  parsed.search = ''
  parsed.hash = ''
  const icon = browserSiteIcon(value)
  return { ...address.target, url: parsed.href, title: title.trim().slice(0, 160) || parsed.host,
    ...(icon === undefined ? {} : { icon }) }
}

function readProjects(): ReadonlyMap<string, readonly BrowserRecent[]> {
  if (projects !== undefined) return projects
  const loaded = new Map<string, readonly BrowserRecent[]>()
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (Array.isArray(stored)) {
      for (const project of stored.slice(0, MAX_PROJECTS)) {
        if (!Array.isArray(project) || typeof project[0] !== 'string' || !Array.isArray(project[1])) continue
        const entries = new Map<string, BrowserRecent>()
        for (const value of project[1].slice(0, MAX_ENTRIES)) {
          if (typeof value !== 'object' || value === null || typeof value.url !== 'string' || typeof value.title !== 'string') continue
          const entry = recent(value.url, value.title, value.icon)
          if (entry !== undefined && !entries.has(entry.url)) entries.set(entry.url, entry)
        }
        loaded.set(project[0], [...entries.values()])
      }
    }
  } catch (_error: unknown) { /* Browsing remains usable if local preferences are unavailable. */ }
  projects = loaded
  return projects
}

/**
 * Read the current visit snapshot.
 * @param project - stable Workspace or ungrouped Session key.
 * @returns the project's recent visits.
 */
export function readBrowserRecents(project: string | undefined): readonly BrowserRecent[] {
  return project === undefined ? empty : readProjects().get(project) ?? empty
}

/**
 * Observe writes to project history.
 * @param listener - notified after the per-project history snapshot changes.
 * @returns a function that removes the listener.
 */
export function subscribeBrowserRecents(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function storeRecents(project: string, entries: readonly BrowserRecent[]): void {
  const rest = [...readProjects()].filter(([key]) => key !== project)
  const next = new Map((entries.length === 0 ? rest : [[project, entries] as const, ...rest]).slice(0, MAX_PROJECTS))
  projects = next
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...next])) }
  catch (_error: unknown) { /* History stays available for this window if saving fails. */ }
  for (const listener of listeners) listener()
}

/**
 * Record a committed ordinary visit without credentials, queries or fragments.
 * @param project - stable scope for this tab.
 * @param target - observed page address and title.
 * @param icon - native PNG for the same page, when available.
 */
export function recordBrowserRecent(project: string, target: BrowserTarget, icon?: string): void {
  const entry = recent(target.url, target.title, icon)
  if (entry === undefined) return
  const entries = readBrowserRecents(project)
  const previous = entries.find(item => item.url === entry.url)
  const merged = entry.icon === undefined && previous?.icon !== undefined ? { ...entry, icon: previous.icon } : entry
  const first = entries[0]
  if (first?.url === merged.url && first.title === merged.title && first.icon === merged.icon) return
  storeRecents(project, [merged, ...entries.filter(item => item.url !== merged.url)].slice(0, MAX_ENTRIES))
}

/**
 * Forget a saved visit.
 * @param project - stable scope.
 * @param url - stored address to remove from that scope.
 */
export function removeBrowserRecent(project: string, url: string): void {
  const entries = readBrowserRecents(project)
  const remaining = entries.filter(entry => entry.url !== url)
  if (remaining.length !== entries.length) storeRecents(project, remaining)
}

/**
 * Look up a page icon without using query or fragment details.
 * @param entries - one project's visits.
 * @param url - current browser address.
 * @returns the stored icon, when present.
 */
export function findBrowserRecentIcon(entries: readonly BrowserRecent[], url: string | undefined): string | undefined {
  if (url === undefined) return undefined
  const address = recent(url, '', undefined)
  return entries.find(entry => entry.url === address?.url)?.icon
}

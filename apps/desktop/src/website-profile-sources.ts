/** Windows browser profile inventory. Discovery reads names and paths, never cookie databases. */
import { lstat, open, readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DesktopWebsiteSessionImportSource } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'

const MAX_PROFILE_METADATA = 4 * 1024 * 1024
const MAX_SOURCES = 64

interface Source {
  readonly browser: DesktopWebsiteSessionImportSource
  readonly name: string
  readonly path: string
}

function label(value: string): string {
  return value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, '').trim().slice(0, 100)
}

function dictionary(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

async function metadata(path: string): Promise<string> {
  try {
    const entry = await lstat(path)
    if (!entry.isFile() || entry.size > MAX_PROFILE_METADATA) return ''
    const handle = await open(path, 'r')
    try {
      const size = (await handle.stat()).size
      if (size > MAX_PROFILE_METADATA) return ''
      const buffer = Buffer.alloc(size)
      const { bytesRead } = await handle.read(buffer, 0, size, 0)
      return buffer.toString('utf8', 0, bytesRead)
    } finally { await handle.close() }
  } catch (_error: unknown) {
    return ''
  }
}

async function directories(path: string): Promise<readonly string[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).filter(entry => entry.isDirectory())
      .map(entry => entry.name).sort((left, right) => left.localeCompare(right)).slice(0, MAX_SOURCES)
  } catch (_error: unknown) {
    return []
  }
}

async function ordinaryFile(path: string): Promise<boolean> {
  try { return (await lstat(path)).isFile() }
  catch (_error: unknown) { return false }
}

async function gecko(root: string, browser: 'firefox' | 'zen'): Promise<readonly Source[]> {
  const ini = await metadata(join(root, 'profiles.ini'))
  const candidates = new Map<string, { readonly directory: string; readonly name: string }>()
  for (const section of ini.split(/^[\t ]*\[/mu).slice(1, MAX_SOURCES + 1)) {
    if (!/^Profile\d+\]/u.test(section)) continue
    const fields = new Map(section.split(/\r?\n/u).slice(1).flatMap((line) => {
      const [, key, value] = /^(Name|Path|IsRelative)=(.*)$/u.exec(line) ?? []
      return key === undefined || value === undefined ? [] : [[key, value.trim()] as const]
    }))
    const path = fields.get('Path')
    if (path === undefined || path === '') continue
    const directory = resolve(root, path)
    const fromRoot = relative(root, directory)
    const insideRoot = fromRoot !== '' && fromRoot !== '..' && !fromRoot.startsWith('..' + sep) && !isAbsolute(fromRoot)
    const localAbsolutePath = fields.get('IsRelative') === '0' && /^[A-Za-z]:[\\/]/u.test(path)
    if (fields.get('IsRelative') === '1' ? !insideRoot : !localAbsolutePath) continue
    candidates.set(directory.toLowerCase(), { directory, name: label(fields.get('Name') ?? '') || label(path.split(/[\\/]/u).at(-1) ?? '') })
  }
  for (const entry of await directories(join(root, 'Profiles'))) {
    const directory = join(root, 'Profiles', entry)
    if (!candidates.has(directory.toLowerCase())) candidates.set(directory.toLowerCase(), { directory, name: label(entry) })
  }
  const sources = await Promise.all([...candidates.values()].slice(0, MAX_SOURCES).map(async ({ directory, name }) => {
    const path = join(directory, 'cookies.sqlite')
    return name !== '' && (await lstat(directory).catch(() => undefined))?.isDirectory() === true && await ordinaryFile(path)
      ? { browser, name, path } : undefined
  }))
  return sources.filter(source => source !== undefined)
}

async function helium(root: string): Promise<readonly Source[]> {
  let names: Record<string, unknown> | undefined
  try {
    const state: unknown = JSON.parse(await metadata(join(root, 'Local State')))
    names = dictionary(dictionary(dictionary(state)?.['profile'])?.['info_cache'])
  } catch (_error: unknown) { /* Directory names remain usable when profile labels are unavailable. */ }
  const sources = await Promise.all((await directories(root)).map(async (directory): Promise<Source | undefined> => {
    if (directory !== 'Default' && !/^Profile \d+$/u.test(directory) && !Object.hasOwn(names ?? {}, directory)) return undefined
    const path = join(root, directory)
    if (!await ordinaryFile(join(path, 'Network', 'Cookies'))) return undefined
    const name = dictionary(names?.[directory])?.['name']
    return { browser: 'helium', name: label(typeof name === 'string' ? name : '') || label(directory), path }
  }))
  return sources.filter(source => source !== undefined)
}

/**
 * Read profile metadata from the current Windows user's supported browser directories.
 * @param roaming - Windows roaming data directory.
 * @param local - Windows local data directory.
 * @returns Main-only candidates in browser/name order.
 */
export async function discoverWebsiteSignInSources(roaming: string, local: string): Promise<readonly Source[]> {
  const groups = await Promise.all([
    gecko(join(roaming, 'Mozilla', 'Firefox'), 'firefox'), gecko(join(roaming, 'zen'), 'zen'),
    helium(join(local, 'imput', 'Helium', 'User Data')),
  ])
  return groups.flatMap(group => [...group].sort((left, right) => left.name.localeCompare(right.name)))
}

/** Address-bar search destinations, selected only for human-entered queries. */

const ENGINES = {
  duckduckgo: 'https://duckduckgo.com/',
  google: 'https://www.google.com/search',
  bing: 'https://www.bing.com/search',
  brave: 'https://search.brave.com/search',
  kagi: 'https://kagi.com/search',
  ecosia: 'https://www.ecosia.org/search',
} as const

/** Search engines offered in Browser settings. */
export type BrowserSearchEngine = keyof typeof ENGINES | 'custom'

/** Search engines in display order. */
export const BROWSER_SEARCH_ENGINES: readonly BrowserSearchEngine[] = [
  'duckduckgo', 'google', 'bing', 'brave', 'kagi', 'ecosia', 'custom',
]

/** Maximum length of a saved custom search template. */
export const MAX_CUSTOM_SEARCH_URL_LENGTH = 2048

/**
 * Accept HTTP(S) search URLs with a query placeholder outside the authority and fragment.
 * @param value - user-entered or persisted template.
 * @returns the trimmed template when it can produce a valid search URL.
 */
export function browserCustomSearchUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const template = value.trim()
  if (template.length > MAX_CUSTOM_SEARCH_URL_LENGTH || /[\s\\]/u.test(template)) return undefined
  const authority = /^https?:\/\/[^/?#]+/iu.exec(template)?.[0]
  if (authority === undefined || authority.includes('%s') || !template.slice(authority.length).includes('%s')
    || template.includes('#') || !URL.canParse(template.replaceAll('%s', 'search'))) return undefined
  const url = new URL(template.replaceAll('%s', 'search'))
  return url.username === '' && url.password === '' ? template : undefined
}

/**
 * Send queries to the selected engine and leave address-like input to the normal URL validator.
 * @param input - text submitted from the native ordinary tab's address bar.
 * @param engine - selected search destination.
 * @param customUrl - validated custom search template, when configured.
 * @returns a search URL or the original input for address validation.
 */
export function browserAddressSubmission(input: string, engine: BrowserSearchEngine, customUrl?: string): string {
  const text = input.trim()
  if (text === '' || /^[A-Za-z][A-Za-z\d+.-]*:/u.test(text)
    || /^\[|^localhost(?:[/?#]|$)|@/iu.test(text)
    || (!/\s/u.test(text) && /[./\\:]/u.test(text))) return input
  if (engine === 'custom') return customUrl?.replaceAll('%s', encodeURIComponent(text.toWellFormed())) ?? input
  const url = new URL(ENGINES[engine])
  url.searchParams.set('q', text)
  return url.href
}

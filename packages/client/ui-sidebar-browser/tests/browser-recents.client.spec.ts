// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { BrowserTarget } from '../src/client/browser/url.ts'

const icon = 'data:image/png;base64,iVBORw0KGgo='
const target = (url: string, title = 'Site'): BrowserTarget => ({ kind: 'https', url, title })

it('retains project-scoped visits and their icons after reloading the store', async () => {
  localStorage.clear()
  const history = await import('../src/client/browser/browser-recents.ts')
  const listener = vi.fn()
  const stop = history.subscribeBrowserRecents(listener)
  try {
    const shared = 'https://example.test/'
    history.recordBrowserRecent('project:alpha', target(shared + '?secret=x#fragment'), icon)
    history.recordBrowserRecent('project:alpha', target(shared, 'Updated title'))
    history.recordBrowserRecent('project:bravo', target(shared, 'Other title'), 'https://example.test/favicon.png')
    expect(history.readBrowserRecents('project:alpha')).toEqual([{ ...target(shared, 'Updated title'), icon }])
    expect(history.readBrowserRecents('project:bravo')).toEqual([target(shared, 'Other title')])
    expect(listener).toHaveBeenCalledTimes(3)
    vi.resetModules()
    const reopened = await import('../src/client/browser/browser-recents.ts')
    expect(reopened.readBrowserRecents('project:alpha')).toEqual([{ ...target(shared, 'Updated title'), icon }])
    reopened.removeBrowserRecent('project:alpha', shared)
    expect(reopened.readBrowserRecents('project:alpha')).toEqual([])
    expect(reopened.readBrowserRecents('project:bravo')).toEqual([target(shared, 'Other title')])
  } finally {
    stop()
    localStorage.clear()
    vi.resetModules()
  }
})

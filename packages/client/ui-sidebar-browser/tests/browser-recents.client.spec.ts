// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { BrowserTarget } from '../src/client/browser/url.ts'

const icon = 'data:image/png;base64,iVBORw0KGgo='
const target = (url: string, title = 'Site'): BrowserTarget => ({ kind: 'https', url, title })
const at = 1780142400000

it('retains project-scoped timestamps, profiles and icons alongside older visits', async () => {
  localStorage.setItem('dsh.browser.recents.v2', JSON.stringify([
    ['project:alpha', [target('https://earlier.test/')]],
  ]))
  const history = await import('../src/client/browser/browser-recents.ts')
  const { storedBrowserProfileId } = await import('../src/client/browser/defaults.ts')
  const profileId = storedBrowserProfileId('70f355d3-70a4-46ca-90f5-d2cbcb825d5e')!
  const listener = vi.fn()
  const stop = history.subscribeBrowserRecents(listener)
  try {
    const shared = 'https://example.test/'
    history.recordBrowserRecent('project:alpha', target(shared + '?secret=x#fragment'), { lastVisitedAt: at, icon })
    history.recordBrowserRecent('project:alpha', target(shared + '?profile=y', 'Profile visit'), { lastVisitedAt: at + 1, profileId })
    history.recordBrowserRecent('project:alpha', target(shared, 'Updated title'), { lastVisitedAt: at })
    history.recordBrowserRecent('project:bravo', target(shared, 'Other title'), { lastVisitedAt: at + 2, icon: shared + 'favicon.png' })
    const profileVisit = { ...target(shared, 'Profile visit'), lastVisitedAt: at + 1, profileId }
    const ordinaryVisit = { ...target(shared, 'Updated title'), lastVisitedAt: at, icon }
    const priorVisit = target('https://earlier.test/')
    const bravoVisit = { ...target(shared, 'Other title'), lastVisitedAt: at + 2 }
    expect(history.readBrowserRecents('project:alpha')).toEqual([profileVisit, ordinaryVisit, priorVisit])
    expect(history.readBrowserRecents('project:bravo')).toEqual([bravoVisit])
    expect(listener).toHaveBeenCalledTimes(4)
    vi.resetModules()
    const reopened = await import('../src/client/browser/browser-recents.ts')
    expect(reopened.readBrowserRecents('project:alpha')).toEqual([profileVisit, ordinaryVisit, priorVisit])
    reopened.removeBrowserRecent('project:alpha', profileVisit)
    expect(reopened.readBrowserRecents('project:alpha')).toEqual([ordinaryVisit, priorVisit])
    expect(reopened.readBrowserRecents('project:bravo')).toEqual([bravoVisit])
  } finally {
    stop()
    localStorage.clear()
    vi.resetModules()
  }
})

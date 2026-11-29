/** Windows start surface for ordinary Browser tabs. */
import { useEffect, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { removeBrowserRecent, type BrowserRecent } from '../browser/browser-recents.ts'
import { BrowserSiteIcon } from './BrowserSiteIcon.tsx'
import css from './Browser.module.css'

/**
 * Show current local servers and recent ordinary visits.
 * @param props - local server provider, navigation callback and labels.
 * @returns the start panel or its empty state.
 */
export function BrowserNewTab({ listLocalServers, project, recents, open, t }: PropsLocale<'sidebarBrowser'> & {
  readonly listLocalServers: () => Promise<readonly string[]>
  readonly project: string | undefined
  readonly recents: readonly BrowserRecent[]
  readonly open: (url: string) => void
}): ReactNode {
  const [servers, setServers] = useState<readonly string[]>([])
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const discover = async (): Promise<void> => {
      try {
        const urls = await listLocalServers()
        if (active) setServers(urls)
      } catch (_error: unknown) {
        if (active) setServers([])
      } finally {
        if (active) timer = setTimeout(() => { void discover() }, 8_000)
      }
    }
    void discover()
    return () => { active = false; clearTimeout(timer) }
  }, [listLocalServers])

  if (recents.length === 0 && servers.length === 0) return <div className={css.start}>{t('start')}</div>

  return <div className={css.newTab}>
    {recents.length > 0 && <section aria-label={t('start.recent')}>
      <h2>{t('start.recent')}</h2>
      <ul className={css.startList}>{recents.map(({ url, title, icon }) => <li key={url}>
        <button type="button" className={css.startLink} onClick={() => { open(url) }}>
          <span className={css.startSite}><BrowserSiteIcon icon={icon} className={css.startIcon} />
            <span>{title}{' '}<small>{url}</small></span></span>
        </button>
        <button type="button" className={css.startRemove} title={t('start.removeRecent', { title })}
          aria-label={t('start.removeRecent', { title })} onClick={() => { if (project !== undefined) removeBrowserRecent(project, url) }}>×</button>
      </li>)}</ul>
    </section>}
    {servers.length > 0 && <section aria-label={t('start.servers')}>
      <h2>{t('start.servers')}</h2>
      <ul className={css.startList}>{servers.map(url => <li key={url}>
        <button type="button" className={css.startLink} onClick={() => { open(url) }}>{url}</button>
      </li>)}</ul>
    </section>}
  </div>
}

/** Windows start surface for ordinary Browser tabs. */
import { useEffect, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { removeBrowserRecent, type BrowserRecent } from '../browser/browser-recents.ts'
import type { BrowserRemotePreviews, DesktopWebsiteProfile, DesktopWebsiteProfileId } from '../../types.ts'
import { BrowserRemotePreviewForm } from './BrowserRemotePreviewForm.tsx'
import { BrowserSiteIcon } from './BrowserSiteIcon.tsx'
import css from './Browser.module.css'

/**
 * Show current local servers and this project's recent visits.
 * @param props - local server provider, navigation callback and labels.
 * @returns the start panel or its empty state.
 */
export function BrowserNewTab({ listLocalServers, project, recents, profiles, remotePreviews, open, t }: PropsLocale<'sidebarBrowser'> & {
  readonly listLocalServers: () => Promise<readonly string[]>
  readonly project: string | undefined
  readonly recents: readonly BrowserRecent[]
  readonly profiles: readonly DesktopWebsiteProfile[]
  readonly remotePreviews?: BrowserRemotePreviews | undefined
  readonly open: (url: string, profileId?: DesktopWebsiteProfileId) => void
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

  const profileNames = new Map(profiles.map(profile => [profile.id, profile.name]))
  const visits = recents.filter(visit => visit.profileId === undefined || profileNames.has(visit.profileId))
  if (visits.length === 0 && servers.length === 0 && remotePreviews === undefined) return <div className={css.start}>{t('start')}</div>
  const dateFormat = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { dateStyle: 'medium', timeStyle: 'short' })

  return <div className={css.newTab}>
    {visits.length > 0 && <section aria-label={t('start.recent')}>
      <h2>{t('start.recent')}</h2>
      <ul className={css.startList}>{visits.map(({ url, title, icon, profileId, lastVisitedAt }) => <li key={`${profileId ?? ''} ${url}`}>
        <button type="button" className={css.startLink} onClick={() => { open(url, profileId) }}>
          <span className={css.startSite}><BrowserSiteIcon icon={icon} className={css.startIcon} />
            <span>{title}{' '}<small>{url}</small>
              {profileId !== undefined && <small>{profileNames.get(profileId)}</small>}
              {lastVisitedAt !== undefined && <small><time dateTime={new Date(lastVisitedAt).toISOString()}>
                {t('start.lastVisited', { time: dateFormat.format(lastVisitedAt) })}
              </time></small>}
            </span></span>
        </button>
        <button type="button" className={css.startRemove} title={t('start.removeRecent', { title })}
          aria-label={t('start.removeRecent', { title })}
          onClick={() => { if (project !== undefined) removeBrowserRecent(project, { url, profileId }) }}>×</button>
      </li>)}</ul>
    </section>}
    {servers.length > 0 && <section aria-label={t('start.servers')}>
      <h2>{t('start.servers')}</h2>
      <ul className={css.startList}>{servers.map(url => <li key={url}>
        <button type="button" className={css.startLink} onClick={() => { open(url) }}>{url}</button>
      </li>)}</ul>
    </section>}
    {remotePreviews !== undefined && <BrowserRemotePreviewForm previews={remotePreviews} open={open} t={t} />}
  </div>
}

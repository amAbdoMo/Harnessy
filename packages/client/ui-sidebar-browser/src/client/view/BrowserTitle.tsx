/** Live Browser tab title from the Browser store. */
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkspaceSource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { currentBrowserTarget } from '../browser/BrowserPersistence.ts'
import type { BrowserStore } from '../browser/store.ts'
import type { BrowserTabParams } from '../responsive.ts'
import { findBrowserRecentIcon } from '../browser/browser-recents.ts'
import { BrowserSiteIcon, useBrowserHistoryProject, useBrowserRecents } from './BrowserSiteIcon.tsx'
import css from './Browser.module.css'

/** Browser title props assembled by the Sidebar title seat. */
export type BrowserTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> & PropsStore<BrowserStore> & PropsLocale<'sidebarBrowser'>
  & InjectFace<{ readonly historySessionId: string; readonly historyWorkspaces?: WorkspaceSource | undefined }>

/** Browser icon and current host name. */
export function BrowserTitle({ useTabInfo, useStore, historySessionId, historyWorkspaces, t }: BrowserTitleProps): ReactNode {
  const { tab } = useTabInfo()
  const entry = useStore(state => currentBrowserTarget(state.byTab[tab.id]))
  const incognito = (tab.navigation.params as BrowserTabParams | undefined)?.incognito === true
  const project = useBrowserHistoryProject(historyWorkspaces, historySessionId)
  const ordinary = !incognito && (tab.navigation.params as BrowserTabParams | undefined)?.profileId === undefined
  const recents = useBrowserRecents(ordinary ? project : undefined)
  return <><BrowserSiteIcon className={css.titleIcon} icon={findBrowserRecentIcon(recents, entry?.url)} />
    {incognito ? t('incognito.title') : entry?.title ?? tab.title}</>
}

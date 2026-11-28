/** Live Browser tab title from the Browser store. */
import type { ReactNode } from 'react'
import { IconGlobeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import { currentBrowserTarget } from '../browser/BrowserPersistence.ts'
import type { BrowserStore } from '../browser/store.ts'
import type { BrowserTabParams } from '../responsive.ts'
import css from './Browser.module.css'

/** Browser title props assembled by the Sidebar title seat. */
export type BrowserTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> & PropsStore<BrowserStore> & PropsLocale<'sidebarBrowser'>

/** Browser icon and current host name. */
export function BrowserTitle({ useTabInfo, useStore, t }: BrowserTitleProps): ReactNode {
  const { tab } = useTabInfo()
  const entry = useStore(state => currentBrowserTarget(state.byTab[tab.id]))
  const incognito = (tab.navigation.params as BrowserTabParams | undefined)?.incognito === true
  return <><IconGlobeOutlineRegular className={css.titleIcon} />{incognito ? t('incognito.title') : entry?.title ?? tab.title}</>
}

/** Render local browser icons without a network request from the shell. */
import { useCallback, useSyncExternalStore, type ReactNode } from 'react'
import { IconGlobeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkspaceSource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { browserSiteIcon, readBrowserRecents, subscribeBrowserRecents } from '../browser/browser-recents.ts'

/** @param source - Desktop Workspace inventory, when supported. @param sessionId - tab owner.
 * @returns stable project history scope, or an isolated scope for an ungrouped session. */
export function useBrowserHistoryProject(source: WorkspaceSource | undefined, sessionId: string): string | undefined {
  const subscribe = useCallback((listener: () => void) => source?.subscribe(listener) ?? (() => {}), [source])
  const snapshot = useSyncExternalStore(subscribe, () => source?.getSnapshot())
  if (snapshot?.phase !== 'ready') return undefined
  const project = snapshot.items.find(item => item.sessionIds.some(id => id === sessionId))
  return project === undefined ? `session:${sessionId}` : `project:${project.workspaceId}`
}

/** @param project - history scope. @returns its current ordered visits. */
export function useBrowserRecents(project: string | undefined) {
  return useSyncExternalStore(subscribeBrowserRecents, () => readBrowserRecents(project))
}

/** @param props - validated source icon and layout class. @returns a decorative fixed-size icon. */
export function BrowserSiteIcon({ icon, className }: {
  readonly icon?: string | undefined
  readonly className?: string | undefined
}): ReactNode {
  const src = browserSiteIcon(icon)
  return src === undefined ? <IconGlobeOutlineRegular className={className} size={14} aria-hidden />
    : <img src={src} className={className} alt="" width={14} height={14} draggable={false} />
}

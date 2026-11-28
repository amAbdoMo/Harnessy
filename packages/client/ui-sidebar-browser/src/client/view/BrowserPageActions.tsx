/** Secondary native Browser commands. */
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Button, IconEllipsisOutlineRegular, Menu, Modal, Toast, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { BrowserAnnotationCapture, DesktopBrowserDefaults } from '../../types.ts'
import { BROWSER_APPEARANCES, BROWSER_VIEWPORT_PRESETS, ZOOM_PRESETS } from '../browser/defaults.ts'
import type { BrowserViewportAction, BrowserViewportLayout } from '../browser/defaults.ts'
import css from './Browser.module.css'

/** One available page command in the current tab. */
export interface BrowserPageCommand {
  readonly id: string
  readonly label: string
  readonly run: () => void | Promise<void>
  readonly success?: 'page.data.cacheCleared'
}

/**
 * Expose secondary actions for a native page.
 * @param props - current visible page and its permitted commands.
 * @returns the action menu and capture status.
 */
export function BrowserPageActions({ visible, disabled, hasPage, find, responsivePreview, hardReload, capture, addFeedback,
  zoom, viewport, appearance, clearCookies, commands, trigger, t }:
  PropsLocale<'sidebarBrowser'> & {
    readonly visible: boolean
    readonly disabled: boolean
    readonly hasPage: boolean
    readonly find: (() => void) | undefined
    readonly responsivePreview: (() => void) | undefined
    readonly hardReload: (() => void) | undefined
    readonly capture: () => Promise<BrowserAnnotationCapture>
    readonly addFeedback: ((file: File, text: string) => boolean) | undefined
    readonly zoom: { readonly factor: number; readonly set: (factor: number) => Promise<void> } | undefined
    readonly viewport: { readonly layout: BrowserViewportLayout; readonly set: (action: BrowserViewportAction) => void } | undefined
    readonly appearance: {
      readonly value: DesktopBrowserDefaults['appearance']
      readonly set: (choice: DesktopBrowserDefaults['appearance']) => Promise<void>
    } | undefined
    readonly clearCookies: (() => Promise<void>) | undefined
    readonly commands: readonly BrowserPageCommand[]
    readonly trigger: RefObject<HTMLButtonElement>
  }): ReactNode {
  const [open, setOpen] = useState(false)
  const [submenu, setSubmenu] = useState<'zoom' | 'viewport' | 'appearance'>()
  const [busy, setBusy] = useState(false)
  const [confirmCookies, setConfirmCookies] = useState(false)
  const [success, setSuccess] = useState<'page.data.cacheCleared' | 'page.data.cookiesCleared'>()
  const [failure, setFailure] = useState<'screenshot.failed' | 'page.commandFailed'>()
  const generation = useRef(0)
  const enabled = visible && !disabled
  const closeMenu = (): void => { setOpen(false); setSubmenu(undefined) }
  useLayoutEffect(() => {
    if (!visible) {
      closeMenu()
      setBusy(false)
      setFailure(undefined)
      setConfirmCookies(false)
    }
    return () => { generation.current++ }
  }, [visible])
  useLayoutEffect(() => { if (disabled) { closeMenu(); setConfirmCookies(false) } }, [disabled])
  const takeScreenshot = async (): Promise<void> => {
    if (addFeedback === undefined) return
    const current = ++generation.current
    setBusy(true)
    setFailure(undefined)
    try {
      const shot = await capture()
      if (current !== generation.current) return
      const bytes = Uint8Array.from(atob(shot.png), character => character.charCodeAt(0))
      const file = new File([bytes], 'browser-screenshot.png', { type: 'image/png' })
      if (!addFeedback(file, [shot.title, shot.url].filter(Boolean).join('\n\n'))) setFailure('screenshot.failed')
    } catch (_error: unknown) {
      if (current === generation.current) setFailure('screenshot.failed')
    } finally {
      if (current === generation.current) setBusy(false)
    }
  }
  const zoomCommands: readonly BrowserPageCommand[] = zoom === undefined ? [] : ZOOM_PRESETS.map(percent => ({
    id: `zoom-${percent}`,
    label: t('page.zoom.percent', { percent }),
    run: () => zoom.set(percent / 100),
  }))
  const viewportCommands: readonly BrowserPageCommand[] = viewport === undefined ? [] : BROWSER_VIEWPORT_PRESETS.map(preset => ({
    id: `viewport-${preset}`, label: t(`defaults.viewport.${preset}`), run: () => { viewport.set(preset) },
  }))
  const appearanceCommands: readonly BrowserPageCommand[] = appearance === undefined ? [] : BROWSER_APPEARANCES.map(choice => ({
    id: `appearance-${choice}`, label: t(`defaults.appearance.${choice}`), run: () => appearance.set(choice),
  }))
  const canRotate = viewport?.layout.dimensions !== undefined
  const runCommand = async (run: BrowserPageCommand['run'], notice?: typeof success): Promise<void> => {
    const current = generation.current
    setFailure(undefined)
    if (notice !== undefined) { setSuccess(undefined); setBusy(true) }
    try {
      await run()
      if (current === generation.current && notice !== undefined) setSuccess(notice)
    }
    catch (_error: unknown) {
      if (current === generation.current) setFailure('page.commandFailed')
    } finally {
      if (notice !== undefined && current === generation.current) setBusy(false)
    }
  }
  return <>
    <Menu portal compact align="end" open={enabled && open} autoFocus={submenu !== undefined}
      anchor={<Tooltip label={t('page.actions')} side="bottom">
        <button type="button" className={css.tool} ref={trigger} aria-label={t('page.actions')} aria-haspopup="menu"
          aria-expanded={enabled && open} disabled={!enabled} onClick={() => { if (open) closeMenu(); else setOpen(true) }}>
          <IconEllipsisOutlineRegular size={14} />
        </button>
      </Tooltip>}
      selectedId={submenu === 'zoom' && zoom !== undefined ? `zoom-${Math.round(zoom.factor * 100)}`
        : submenu === 'viewport' && viewport !== undefined ? `viewport-${viewport.layout.preset}`
          : submenu === 'appearance' && appearance !== undefined ? `appearance-${appearance.value}` : undefined}
      items={submenu === 'zoom' && zoom !== undefined ? [
        { id: 'actions-back', label: t('back') }, ...zoomCommands.map(({ id, label }) => ({ id, label })),
      ] : submenu === 'viewport' && viewport !== undefined ? [
        { id: 'actions-back', label: t('back') },
        ...viewportCommands.map(({ id, label }) => ({ id, label })),
        { id: 'viewport-rotate', label: t('page.viewport.rotate'), disabled: !canRotate },
      ] : submenu === 'appearance' && appearance !== undefined ? [
        { id: 'actions-back', label: t('back') }, ...appearanceCommands.map(({ id, label }) => ({ id, label })),
      ] : [
        ...(find === undefined ? [] : [{ id: 'find', label: t('find.label') }]),
        ...(hardReload === undefined ? [] : [{ id: 'hard-reload', label: t('reload.hard'), disabled: !hasPage || busy }]),
        ...(addFeedback === undefined ? [] : [{ id: 'screenshot', label: t('screenshot.add'), disabled: !hasPage || busy }]),
        ...(responsivePreview === undefined ? [] : [{ id: 'responsive', label: t('page.responsive'), disabled: !hasPage }]),
        ...(zoom === undefined ? [] : [{ id: 'zoom', label: t('page.zoom', { percent: Math.round(zoom.factor * 100) }) }]),
        ...(viewport === undefined ? [] : [{ id: 'viewport', label: t('defaults.viewport') }]),
        ...(appearance === undefined ? [] : [{ id: 'appearance', label: t('page.appearance') }]),
        ...commands.map(({ id, label, success: notice }) => ({ id, label, disabled: notice !== undefined && busy })),
        ...(clearCookies === undefined ? [] : [{ id: 'clear-cookies', label: t('page.data.cookies'), disabled: busy }]),
      ]}
      onClose={closeMenu} onSelect={(id) => {
        if (id === 'zoom' || id === 'viewport' || id === 'appearance' || id === 'actions-back') {
          if (id === 'actions-back') trigger.current?.focus()
          setSubmenu(id === 'actions-back' ? undefined : id)
          return
        }
        closeMenu()
        if (id === 'find') find?.()
        else if (id === 'hard-reload') hardReload?.()
        else if (id === 'screenshot') void takeScreenshot()
        else if (id === 'responsive') responsivePreview?.()
        else if (id === 'viewport-rotate' && canRotate) viewport?.set('rotate')
        else if (id === 'clear-cookies' && clearCookies !== undefined) setConfirmCookies(true)
        else {
          const command = commands.find(item => item.id === id) ?? zoomCommands.find(item => item.id === id)
            ?? viewportCommands.find(item => item.id === id) ?? appearanceCommands.find(item => item.id === id)
          if (command !== undefined) void runCommand(command.run, command.success)
        }
      }} />
    {confirmCookies && clearCookies !== undefined && <Modal open onClose={() => { setConfirmCookies(false) }}
      title={t('page.data.cookies')} description={t('page.data.cookiesConfirm')} closeLabel={t('close')}
      footer={<>
        <Button variant="outline" data-modal-autofocus onClick={() => { setConfirmCookies(false) }}>{t('cancel')}</Button>
        <Button variant="primary" onClick={() => {
          setConfirmCookies(false)
          void runCommand(clearCookies, 'page.data.cookiesCleared')
        }}>{t('page.data.cookies')}</Button>
      </>} />}
    {failure !== undefined && <span role="status" className={css.screenshotNotice}>{t(failure)}</span>}
    {success !== undefined && <Toast text={t(success)} tone="success" onDone={() => { setSuccess(undefined) }} />}
  </>
}

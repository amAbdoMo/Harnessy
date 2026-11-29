/** Windows browser capture control and saved-file feedback. */
import { useRef, useState, type ReactNode } from 'react'
import { IconStopFillRegular, Toast, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { BrowserCaptureFile, BrowserCaptureFileAction, DesktopBrowserCaptureFiles } from '../../types.ts'
import css from './Browser.module.css'

type CaptureMessage = 'capture.savedScreenshot' | 'capture.savedRecording' | 'capture.saveFailed'
  | 'capture.imageCopied' | 'capture.pathCopied' | 'capture.actionFailed'

/**
 * Save one capture at a time and keep native file actions tied to its receipt.
 * @param files - Windows save and clipboard operations.
 * @returns the save callback, pending status, and the active notification.
 */
export function useBrowserCaptureNotice(files: DesktopBrowserCaptureFiles | undefined) {
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ readonly message: CaptureMessage; readonly file?: BrowserCaptureFile }>()
  const save = async (work: () => Promise<BrowserCaptureFile>): Promise<boolean> => {
    if (files === undefined || pending.current) return false
    pending.current = true
    setSaving(true)
    try {
      const file = await work()
      setNotice({ file, message: file.kind === 'screenshot' ? 'capture.savedScreenshot' : 'capture.savedRecording' })
      return true
    } catch (_error: unknown) {
      setNotice({ message: 'capture.saveFailed' })
      return false
    } finally {
      pending.current = false
      setSaving(false)
    }
  }
  const act = async (file: BrowserCaptureFile, action: BrowserCaptureFileAction): Promise<void> => {
    if (files === undefined) return
    try {
      await files.act(file.id, action)
      if (action === 'reveal') return
      const message = action === 'copy-image' ? 'capture.imageCopied' : 'capture.pathCopied'
      setNotice(current => current?.file === file ? { file, message } : current)
    } catch (_error: unknown) {
      setNotice(current => current?.file === file ? { file, message: 'capture.actionFailed' } : current)
    }
  }
  return { saving, save, notice, act, dismiss: () => { setNotice(undefined) } }
}

/**
 * Render the screenshot button, with Shift-click recording and a stop control while recording.
 * @param props - capture availability and toolbar actions.
 * @returns the native Browser toolbar button.
 */
export function BrowserCamera({ disabled, recording, canRecord, save, start, stop, t }: PropsLocale<'sidebarBrowser'> & {
  readonly disabled: boolean
  readonly recording: boolean
  readonly canRecord: boolean
  readonly save: () => void
  readonly start: () => void
  readonly stop: () => void
}): ReactNode {
  const label = t(recording ? 'capture.stop' : 'capture.screenshot')
  return <Tooltip label={recording || !canRecord ? label : t('capture.cameraHint')} side="bottom">
    <button type="button" className={css.tool} aria-label={label} disabled={disabled} onClick={(event) => {
      if (recording) stop()
      else if (!event.shiftKey) save()
      else if (canRecord) start()
    }}>
      {recording ? <IconStopFillRegular size={12} /> :
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.15"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M2.5 5h2l1-2h5l1 2h2a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" />
          <circle cx="8" cy="9" r="2.35" />
        </svg>}
    </button>
  </Tooltip>
}

/**
 * Announce the result and expose the actions valid for the saved file.
 * @param props - current capture notification and labels.
 * @returns an actionable toast when a save has settled.
 */
export function BrowserCaptureNotice({ capture, t }: PropsLocale<'sidebarBrowser'> & {
  readonly capture: ReturnType<typeof useBrowserCaptureNotice>
}): ReactNode {
  if (capture.notice === undefined) return null
  const { file, message } = capture.notice
  const actions = file === undefined ? undefined : [
    ...(file.kind === 'screenshot' ? [{ label: t('capture.copyImage'), onClick: () => { void capture.act(file, 'copy-image') } }] : []),
    { label: t('capture.copyPath'), onClick: () => { void capture.act(file, 'copy-path') } },
    { label: t('capture.reveal'), onClick: () => { void capture.act(file, 'reveal') } },
  ]
  const successful = message !== 'capture.saveFailed' && message !== 'capture.actionFailed'
  return <Toast key={file?.id ?? message} text={t(message)} {...(successful ? { tone: 'success' as const } : {})}
    {...(actions === undefined ? {} : { actions })} holdMs={file === undefined ? 4500 : 15_000} onDone={capture.dismiss} />
}

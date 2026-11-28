/** Size fields and resize handles for a human-controlled ordinary browser tab. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconLinkOutlineRegular, IconRefreshOutlineRegular, Input, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { BROWSER_DIMENSION_BOUNDS, browserDimension, type BrowserDimensions, type BrowserViewportAction } from '../browser/defaults.ts'
import { resizeViewportAxis, resizeViewportDrag } from '../browser/viewport-resize.ts'
import css from './Browser.module.css'

type Axis = keyof BrowserDimensions
type ViewportControlsProps = Pick<PropsLocale<'sidebarBrowser'>, 't'> & {
  readonly dimensions: BrowserDimensions
  readonly aspectRatio: number | undefined
  readonly apply: (action: BrowserViewportAction) => void
}

function DimensionField({ label, hint, size, apply }: {
  readonly label: string
  readonly hint: string
  readonly size: number
  readonly apply: (size: number) => void
}): ReactNode {
  const [draft, setDraft] = useState<string>()
  const parsed = draft === undefined ? size : browserDimension(draft)
  const commit = (): void => {
    if (parsed !== undefined && parsed !== size) apply(parsed)
    setDraft(undefined)
  }
  return <Input className={css.viewportInput as string} inputMode="numeric" aria-label={label} aria-invalid={parsed === undefined}
    title={hint} value={draft ?? String(size)} onChange={(event) => { setDraft(event.target.value) }} onBlur={commit}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && draft !== undefined) {
        event.stopPropagation()
        setDraft(undefined)
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        if (parsed !== undefined) commit()
      }
    }} />
}

/**
 * Edit CSS dimensions and link the axes while keeping the current document.
 * @param props - the current tab settings and synchronous viewport writer.
 * @returns the compact controls below the browser address bar.
 */
export function BrowserViewportControls({ dimensions, aspectRatio, apply, t }: ViewportControlsProps): ReactNode {
  const change = (axis: Axis, size: number): void => { apply(resizeViewportAxis(dimensions, axis, size, aspectRatio)) }
  const hint = t('defaults.dimensionHint', { min: String(BROWSER_DIMENSION_BOUNDS.min), max: String(BROWSER_DIMENSION_BOUNDS.max) })
  return <div className={css.viewportControls} role="group" aria-label={t('page.viewport.controls')}>
    <DimensionField label={t('defaults.width')} hint={hint} size={dimensions.width} apply={(size) => { change('width', size) }} />
    <span aria-hidden="true">×</span>
    <DimensionField label={t('defaults.height')} hint={hint} size={dimensions.height} apply={(size) => { change('height', size) }} />
    <Tooltip label={t('page.viewport.lock')}>
      <button type="button" className={css.tool} aria-label={t('page.viewport.lock')} aria-pressed={aspectRatio !== undefined}
        onClick={() => { apply('toggle-aspect-ratio') }}><IconLinkOutlineRegular size={14} /></button>
    </Tooltip>
    <Tooltip label={t('page.viewport.rotate')}>
      <button type="button" className={css.tool} aria-label={t('page.viewport.rotate')}
        onClick={() => { apply('rotate') }}><IconRefreshOutlineRegular size={14} /></button>
    </Tooltip>
  </div>
}

const HANDLE_AXES = {
  left: [-1, 0], right: [1, 0], bottom: [0, 1], bottomLeft: [-1, 1], bottomRight: [1, 1],
} as const
type Handle = keyof typeof HANDLE_AXES
const HANDLES = Object.keys(HANDLE_AXES) as Handle[]

interface ViewportDrag {
  readonly pointer: number
  readonly element: HTMLButtonElement
  readonly start: BrowserDimensions
  readonly ratio: number | undefined
  readonly scale: number
  readonly x: number
  readonly y: number
}

function releaseDrag(drag: ViewportDrag | undefined): void {
  if (drag !== undefined && drag.element.hasPointerCapture(drag.pointer)) drag.element.releasePointerCapture(drag.pointer)
}

/**
 * Resize inside the native tab around the fitted guest. Pointer movement uses the scale at pointerdown.
 * @param props - the live dimensions, lock, and synchronous viewport writer.
 * @returns keyboard-accessible grips above the fixed-size carrier.
 */
export function BrowserViewportHandles({ dimensions, aspectRatio, apply, t }: ViewportControlsProps): ReactNode {
  const frame = useRef<HTMLDivElement>(null)
  const active = useRef<ViewportDrag | undefined>(undefined)
  const [dragging, setDragging] = useState<Handle>()
  const finish = useCallback((): void => {
    const previous = active.current
    active.current = undefined
    releaseDrag(previous)
    setDragging(undefined)
  }, [])
  useLayoutEffect(() => () => {
    const previous = active.current
    active.current = undefined
    releaseDrag(previous)
  }, [])
  useEffect(() => {
    if (dragging === undefined) return
    window.addEventListener('blur', finish)
    return () => { window.removeEventListener('blur', finish) }
  }, [dragging, finish])

  function start(handle: Handle, event: PointerEvent<HTMLButtonElement>): void {
    if (event.button !== 0 || !event.isPrimary || active.current !== undefined || frame.current === null) return
    const scale = frame.current.getBoundingClientRect().width / dimensions.width
    if (scale <= 0) return
    event.preventDefault()
    const element = event.currentTarget
    element.focus({ preventScroll: true })
    element.setPointerCapture(event.pointerId)
    active.current = { element, pointer: event.pointerId, start: dimensions, ratio: aspectRatio,
      scale, x: event.clientX, y: event.clientY }
    setDragging(handle)
  }

  function move(handle: Handle, event: PointerEvent<HTMLButtonElement>): void {
    const drag = active.current
    if (drag === undefined || drag.pointer !== event.pointerId) return
    const [horizontal, vertical] = HANDLE_AXES[handle]
    apply(resizeViewportDrag(drag.start, {
      width: (event.clientX - drag.x) * horizontal / drag.scale,
      height: (event.clientY - drag.y) * vertical / drag.scale,
    }, drag.ratio))
  }

  function keyboard(handle: Handle, event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'Escape' && dragging !== undefined) {
      event.preventDefault()
      event.stopPropagation()
      finish()
      return
    }
    if (dragging !== undefined || event.altKey || event.ctrlKey || event.metaKey) return
    const [horizontal, vertical] = HANDLE_AXES[handle]
    const width = horizontal * (event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0)
    const height = vertical * (event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0)
    if (width === 0 && height === 0) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 10 : 1
    apply(resizeViewportDrag(dimensions, { width: width * step, height: height * step }, aspectRatio))
  }

  return <>
    <div className={css.viewportGrips} ref={frame}>
      {HANDLES.map(handle => <button key={handle} type="button" className={css.viewportGrip} data-edge={handle}
        aria-label={t(`page.viewport.resize.${handle}`)}
        onPointerDown={(event) => { start(handle, event) }} onPointerMove={(event) => { move(handle, event) }}
        onPointerUp={(event) => { if (event.pointerId === active.current?.pointer) { move(handle, event); finish() } }}
        onPointerCancel={(event) => { if (event.pointerId === active.current?.pointer) finish() }}
        onLostPointerCapture={(event) => { if (event.pointerId === active.current?.pointer) finish() }}
        onKeyDown={(event) => { keyboard(handle, event) }} />)}
    </div>
    {dragging !== undefined && createPortal(
      <div aria-hidden="true" className={css.viewportDragShield} data-edge={dragging} />, document.body,
    )}
  </>
}

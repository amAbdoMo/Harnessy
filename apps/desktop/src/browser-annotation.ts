/** Human-requested screenshot and element context from one Main-validated browser guest. */
import type { NativeImage, WebContents } from 'electron'
import type { BrowserAnnotationCapture, BrowserPickedElement } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'

const MAX_CAPTURE_BYTES = 16 * 1024 * 1024

interface AnnotationGuest {
  readonly getURL: WebContents['getURL']
  readonly getTitle: WebContents['getTitle']
  readonly isDestroyed: WebContents['isDestroyed']
  readonly executeJavaScriptInIsolatedWorld: WebContents['executeJavaScriptInIsolatedWorld']
  capturePage(): Promise<Pick<NativeImage, 'isEmpty' | 'toPNG' | 'getSize'>>
}

/** @param guest - exact live guest belonging to the requesting renderer. @returns its visible PNG and page context. */
export async function captureBrowserAnnotation(guest: AnnotationGuest): Promise<BrowserAnnotationCapture> {
  if (guest.isDestroyed()) throw new Error('Browser tab is closed')
  const url = guest.getURL()
  const title = guest.getTitle()
  const viewport: unknown = await guest.executeJavaScriptInIsolatedWorld(999, [{ code: '({width: innerWidth, height: innerHeight})' }])
  if (typeof viewport !== 'object' || viewport === null || !('width' in viewport) || typeof viewport.width !== 'number'
    || !('height' in viewport) || typeof viewport.height !== 'number' || !Number.isFinite(viewport.width)
    || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) throw new Error('Browser viewport is unavailable')
  const image = await guest.capturePage()
  if (guest.isDestroyed() || guest.getURL() !== url) throw new Error('Browser page changed during capture; capture it again')
  if (image.isEmpty()) throw new Error('Browser screenshot is empty')
  const png = image.toPNG()
  const { width, height } = image.getSize()
  if (png.byteLength > MAX_CAPTURE_BYTES || width <= 0 || height <= 0) throw new Error('Browser screenshot exceeds the capture limit')
  return { png: png.toString('base64'), width, height, viewportWidth: viewport.width, viewportHeight: viewport.height, url, title }
}

const ELEMENT_AT_POINT = `(point => {
  let element = document.elementFromPoint(point.x, point.y);
  if (!element) return null;
  while (element.shadowRoot) {
    const inner = element.shadowRoot.elementFromPoint(point.x, point.y);
    if (!inner || inner === element) break;
    element = inner;
  }
  return element;
})`

const PICK_ELEMENT = `(point => {
  const element = ${ELEMENT_AT_POINT}(point);
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  const parts = [];
  for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
    if (node.id) { parts.unshift('#' + CSS.escape(node.id)); break; }
    const tag = node.tagName.toLowerCase();
    const siblings = node.parentElement ? [...node.parentElement.children].filter(child => child.tagName === node.tagName) : [];
    parts.unshift(siblings.length > 1 ? tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')' : tag);
  }
  const text = element.matches('input,textarea,select,[contenteditable]') ? '' : (element.textContent || '').slice(0, 2048);
  return { selector: parts.join(' > ').slice(0, 4096), tagName: element.tagName.toLowerCase(), text,
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
})`

const READ_REACT_COMPONENT = `((point, tagName) => {
  const element = ${ELEMENT_AT_POINT}(point);
  if (!element || element.tagName.toLowerCase() !== tagName) return null;
  const key = Object.keys(element).find(name => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'));
  if (!key) return null;
  const fiber = element[key];
  let owner = fiber?._debugOwner ?? fiber?.return;
  let name;
  for (let depth = 0; owner && depth < 32; depth++, owner = owner.return) {
    const type = owner.type;
    if (typeof type !== 'function' && (type === null || typeof type !== 'object')) continue;
    name = type.displayName || type.name || type.render?.displayName || type.render?.name || type.type?.name;
    if (typeof name === 'string' && name.trim()) break;
  }
  const source = fiber?._debugSource ?? owner?._debugSource;
  const stack = fiber?._debugStack?.stack ?? owner?._debugStack?.stack;
  return {
    name: typeof name === 'string' ? name.slice(0, 160) : undefined,
    file: typeof source?.fileName === 'string' ? source.fileName.slice(0, 512) : undefined,
    line: typeof source?.lineNumber === 'number' ? source.lineNumber : undefined,
    column: typeof source?.columnNumber === 'number' ? source.columnNumber : undefined,
    stack: typeof stack === 'string' ? stack.slice(0, 8192) : undefined,
  };
})`

function sourceLocation(file: unknown, line: unknown, column: unknown): NonNullable<BrowserPickedElement['component']>['source'] {
  if (typeof file !== 'string' || file.length > 512 || /[\r\n]/u.test(file)
    || typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) return undefined
  const path = file.split(/[?#]/u, 1)[0]?.trim()
  if (!path) return undefined
  return { file: path, line,
    ...(typeof column === 'number' && Number.isSafeInteger(column) && column > 0 ? { column } : {}) }
}

function stackLocation(stack: unknown): NonNullable<BrowserPickedElement['component']>['source'] {
  if (typeof stack !== 'string' || stack.length > 8192) return undefined
  for (const frame of stack.split('\n').slice(1, 16)) {
    const text = frame.trim()
    if (!text.startsWith('at ')) continue
    const trace = text.slice(Math.max(3, text.lastIndexOf('(') + 1))
    const match = /^(.+?):(\d+):(\d+)\)?$/u.exec(trace)
    const file = match?.[1]
    if (file === undefined || /node_modules|react[-\w.]*\.(?:js|mjs)\b/u.test(file)) continue
    const location = sourceLocation(file, Number(match?.[2]), Number(match?.[3]))
    if (location !== undefined) return location
  }
  return undefined
}

function readComponentDetails(value: unknown): BrowserPickedElement['component'] {
  if (typeof value !== 'object' || value === null) return undefined
  const name = 'name' in value && typeof value.name === 'string' && value.name.length <= 160 && !/[\r\n]/u.test(value.name)
    ? value.name.trim() : undefined
  const source = sourceLocation('file' in value ? value.file : undefined, 'line' in value ? value.line : undefined,
    'column' in value ? value.column : undefined) ?? stackLocation('stack' in value ? value.stack : undefined)
  if (!name && source === undefined) return undefined
  return { ...(name ? { name } : {}), ...(source === undefined ? {} : { source }) }
}

function isPickedElement(value: unknown): value is BrowserPickedElement {
  if (typeof value !== 'object' || value === null || !('selector' in value) || typeof value.selector !== 'string'
    || !('tagName' in value) || typeof value.tagName !== 'string' || !('text' in value) || typeof value.text !== 'string'
    || !('rect' in value) || typeof value.rect !== 'object' || value.rect === null) return false
  const rect = value.rect
  return 'x' in rect && typeof rect.x === 'number' && Number.isFinite(rect.x)
    && 'y' in rect && typeof rect.y === 'number' && Number.isFinite(rect.y)
    && 'width' in rect && typeof rect.width === 'number' && Number.isFinite(rect.width) && rect.width >= 0
    && 'height' in rect && typeof rect.height === 'number' && Number.isFinite(rect.height) && rect.height >= 0
}

/**
 * Pick DOM context in isolation and enrich it with development metadata reported by the same page.
 * @param guest - exact live guest belonging to the requesting renderer.
 * @param point - CSS viewport coordinates.
 * @returns bounded context or null when no element occupies that point. Form values are omitted.
 */
export async function pickBrowserElement(guest: Pick<WebContents, 'executeJavaScriptInIsolatedWorld' | 'executeJavaScript' | 'getURL' | 'isDestroyed'>,
  point: { readonly x: number; readonly y: number }): Promise<BrowserPickedElement | null> {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0
    || point.x > 8192 || point.y > 8192) throw new Error('Browser selection coordinates are invalid')
  if (guest.isDestroyed()) throw new Error('Browser tab is closed')
  const url = guest.getURL()
  const selected: unknown = await guest.executeJavaScriptInIsolatedWorld(999, [{ code: `${PICK_ELEMENT}(${JSON.stringify(point)})` }])
  if (guest.isDestroyed()) throw new Error('Browser tab is closed')
  if (guest.getURL() !== url) throw new Error('Browser page changed during selection')
  if (selected === null) return null
  if (!isPickedElement(selected)) throw new Error('Browser selection returned invalid element context')
  let details: unknown
  try { details = await guest.executeJavaScript(`${READ_REACT_COMPONENT}(${JSON.stringify(point)}, ${JSON.stringify(selected.tagName)})`) }
  catch (_error: unknown) { /* An unavailable page-world reader leaves the ordinary DOM context intact. */ }
  if (guest.isDestroyed() || guest.getURL() !== url) throw new Error('Browser page changed during selection')
  const component = readComponentDetails(details)
  return component === undefined ? selected : { ...selected, component }
}

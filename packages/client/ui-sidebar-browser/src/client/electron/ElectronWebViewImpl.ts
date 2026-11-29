/** Electron navigation and guest lifetime, independent from DOM placement. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { BrowserAnnotationCapture, BrowserPickedElement, BrowserTabStatus, BrowserViewport, DesktopBrowserBridge, DesktopBrowserLeaseId, DesktopBrowserReservation } from '../../types.ts'
import type { BrowserRecordingDocumentId, BrowserRecordingFrame, BrowserRecordingIndicators } from '../../types.ts'
import type { BrowserDataKind, DesktopBrowserDefaults } from '../../types.ts'
import type { BrowserCaptureFile } from '../../types.ts'
import type { ElectronWebviewPresentation, WebviewElement } from './ElectronWebviewPresentation.ts'
import { emptyBrowserFrame, type BrowserFrame, type BrowserFrameState, type BrowserLoadError, type BrowserRemoteShareControl } from '../browser/BrowserFrame.ts'
import type { BrowserPageOptions } from '../browser/BrowserPage.ts'
import type { WebsiteRequestPage } from '../browser/WebsiteRequestPage.ts'
import { browserAddressCheckpoint, currentBrowserTarget } from '../browser/BrowserPersistence.ts'
import { parseBrowserAddress, type BrowserTarget } from '../browser/url.ts'
import {
  browserViewportLayout, rotateBrowserViewport,
  type BrowserDefaults, type BrowserDimensions, type BrowserViewportAction, type BrowserViewportLayout,
} from '../browser/defaults.ts'

interface NavigationEvent extends Event { readonly isMainFrame: boolean }
interface DocumentNavigationEvent extends NavigationEvent { readonly httpResponseCode: number }
interface LoadFailureEvent extends NavigationEvent {
  readonly errorCode: number
  readonly errorDescription: string
}
interface FindEvent extends Event {
  readonly result: { readonly requestId: number; readonly activeMatchOrdinal: number; readonly matches: number }
}

/** Owns native history and translates Electron observations into common frame state. */
export class ElectronWebViewImpl implements BrowserFrame {
  private readonly store: SnapshotStore<BrowserFrameState>
  private readonly lifetime = new AbortController()
  private guestLifetime: AbortController | undefined
  private element: WebviewElement | undefined
  private lease: DesktopBrowserLeaseId | undefined
  private workspaceKey: string | undefined
  private initializing: Promise<void> | undefined
  private ready = false
  private pending: BrowserTarget | undefined
  private revision = 0
  private firstDocument = true
  private checkpoint: BrowserTarget | undefined
  private readonly privateBrowsing: boolean
  private disposal: Promise<void> | undefined
  private attachment: AbortController | undefined
  private readonly releases = new Set<Promise<void>>()
  private viewport: BrowserViewport | undefined
  private findRequest: number | undefined
  private zoomOverride: number | undefined
  private appearanceOverride: DesktopBrowserDefaults['appearance'] | undefined
  readonly setViewport?: (viewport: BrowserViewport) => void
  readonly setViewportLayout?: (action: BrowserViewportAction) => void

  /**
   * @param options - saved address, persistence and source-tab opening callback.
   * @param bridge - main-process guest operations.
   * @param workspace - resolves the storage account once for this frame lifetime.
   * @param presentation - tag and Sidebar placement adapter.
   * @param requests - page-local admission control for its actual native guest.
   * @param defaults - initial zoom, appearance and viewport for this ordinary tab.
   */
  constructor(private readonly options: BrowserPageOptions, private readonly bridge: DesktopBrowserBridge,
    private readonly workspace: (signal: AbortSignal) => Promise<string>,
    private readonly presentation: ElectronWebviewPresentation,
    private readonly requests?: WebsiteRequestPage, private readonly defaults?: BrowserDefaults) {
    // A saved-profile page has no restorable address: a signed-in address can
    // carry a one-time token, so its navigation is never written.
    this.privateBrowsing = options.incognito === true || options.personalProfile === true
    this.checkpoint = options.profileId === undefined && !this.privateBrowsing ? currentBrowserTarget(options.initial) : undefined
    const ordinaryTools = options.profileId === undefined && !this.privateBrowsing
    const viewportLayout = defaults === undefined ? undefined : browserViewportLayout(defaults.viewport, defaults.customDimensions)
    this.store = createSnapshotStore({ ...emptyBrowserFrame(),
      ...(this.privateBrowsing ? { humanControl: true } : {}),
      ...(viewportLayout === undefined ? {} : { viewportLayout }),
      ...(bridge.setAppearance === undefined ? {} : { appearance: defaults?.appearance ?? 'system' }),
      ...(bridge.clearData === undefined ? {} : { cleanupAvailable: true }),
      ...(ordinaryTools && bridge.captureRecordingFrame !== undefined ? { recordingSupported: true } : {}),
      ...(ordinaryTools && bridge.beginRemoteShare !== undefined && bridge.endRemoteShare !== undefined
        ? { remoteShareSupported: true } : {}),
      ...(ordinaryTools && bridge.beginPhoneShare !== undefined && bridge.endRemoteShare !== undefined
        ? { phoneShareSupported: true } : {}),
      ...(ordinaryTools && bridge.openDevTools !== undefined ? { devToolsAvailable: true } : {}),
      ...(ordinaryTools && defaults !== undefined && bridge.setPopout !== undefined && bridge.onPopoutChanged !== undefined
        ? { popoutOpen: false } : {}),
    })
    if (options.profileId === undefined) this.setViewport = (viewport) => {
      if (this.lifetime.signal.aborted) return
      this.viewport = { width: viewport.width, height: viewport.height, scale: viewport.scale }
      this.applyViewport()
    }
    if (defaults !== undefined && viewportLayout !== undefined) {
      let customDimensions = defaults.customDimensions
      this.presentation.setDimensions(viewportLayout.dimensions)
      this.setViewportLayout = (action) => {
        const state = this.store.getSnapshot()
        if (this.lifetime.signal.aborted || state.humanControl !== true || state.viewportLayout === undefined) return
        const layout = this.resolveViewportAction(state.viewportLayout, action, customDimensions)
        if (layout === state.viewportLayout) return
        if (layout.preset === 'custom' && layout.dimensions !== undefined) customDimensions = layout.dimensions
        if (layout.dimensions !== state.viewportLayout.dimensions) this.presentation.setDimensions(layout.dimensions)
        this.store.set({ ...state, viewportLayout: layout })
      }
    }
  }

  private resolveViewportAction(
    current: BrowserViewportLayout, action: BrowserViewportAction, custom: BrowserDimensions,
  ): BrowserViewportLayout {
    if (action === 'rotate') return rotateBrowserViewport(current)
    const { dimensions, aspectRatio } = current
    if (action === 'toggle-aspect-ratio') {
      if (dimensions === undefined) return current
      return aspectRatio === undefined ? { ...current, aspectRatio: dimensions.width / dimensions.height }
        : { preset: current.preset, dimensions }
    }
    if (typeof action !== 'string') {
      if (current.preset === 'custom' && dimensions?.width === action.width && dimensions.height === action.height) return current
      return { ...current, preset: 'custom', dimensions: action }
    }
    if (current.preset === action) return current
    const preset = browserViewportLayout(action, custom)
    return aspectRatio === undefined || preset.dimensions === undefined ? preset
      : { ...preset, aspectRatio: preset.dimensions.width / preset.dimensions.height }
  }

  /** Capture the visible page for user-authored feedback. @returns image and current page context. */
  capture = async (): Promise<BrowserAnnotationCapture> => {
    await this.control(true)
    if (this.bridge.capture === undefined) throw new Error('Browser capture is unavailable')
    return this.bridge.capture(this.currentLease())
  }

  /**
   * Capture a frame without taking ownership of the page.
   * @param url - address that the user began recording.
   * @param documentId - current native document identity after the first frame.
   * @returns a JPEG for that exact document under human control.
   */
  captureRecordingFrame = async (url: string, documentId?: BrowserRecordingDocumentId,
    indicators?: BrowserRecordingIndicators): Promise<BrowserRecordingFrame> => {
    const current = this.store.getSnapshot()
    if (this.bridge.captureRecordingFrame === undefined || this.options.profileId !== undefined || current.humanControl !== true
      || current.address !== 'observed' || current.loading || current.target?.url !== url) throw new Error('Browser recording is unavailable')
    return this.bridge.captureRecordingFrame(this.currentLease(), url, documentId, indicators)
  }

  /** @param audience - paired Android app or private Web viewer. @returns Private share with exact stop operation. */
  beginRemoteShare = async (audience: 'phone' | 'web'): Promise<BrowserRemoteShareControl | null> => {
    const { beginRemoteShare, beginPhoneShare, endRemoteShare, onRemoteShareEnded } = this.bridge
    const begin = audience === 'phone' ? beginPhoneShare : beginRemoteShare
    if (begin === undefined || endRemoteShare === undefined || this.options.profileId !== undefined) {
      throw new Error('Browser sharing is unavailable')
    }
    const lease = this.currentLease()
    const share = await begin(lease)
    if (share === null) return null
    const receipt = 'receipt' in share ? share.receipt : share.url
    return {
      expiresAt: share.expiresAt, ...('url' in share ? { url: share.url } : {}), stop: () => endRemoteShare(lease, receipt),
      ...(onRemoteShareEnded === undefined ? {} : { onEnded: (listener: () => void) => onRemoteShareEnded(receipt, listener) }),
    }
  }

  /** @param factor - native zoom factor. @returns After this guest acknowledges the change. */
  setZoom = async (factor: number): Promise<void> => {
    if (this.bridge.setZoom === undefined) throw new Error('Browser zoom is unavailable')
    const lease = this.currentLease()
    const acknowledged = await this.bridge.setZoom(lease, factor)
    if (this.lease === lease) {
      this.zoomOverride = acknowledged
      this.store.set({ ...this.store.getSnapshot(), zoomFactor: acknowledged })
    }
  }

  /** @param appearance - color scheme for this page. @returns after the guest applies the choice. */
  setAppearance = async (appearance: DesktopBrowserDefaults['appearance']): Promise<void> => {
    if (this.bridge.setAppearance === undefined) throw new Error('Browser appearance is unavailable')
    const lease = this.currentLease()
    await this.bridge.setAppearance(lease, appearance)
    if (this.lease === lease) {
      this.appearanceOverride = appearance
      this.store.set({ ...this.store.getSnapshot(), appearance })
    }
  }

  /** @param kind - targeted browser data. @returns after native cleanup. */
  clearData = async (kind: BrowserDataKind): Promise<void> => {
    if (this.bridge.clearData === undefined) throw new Error('Browser cleanup is unavailable')
    await this.bridge.clearData(this.currentLease(), kind)
  }

  /** @param url - expected page address. @returns the local PNG receipt. */
  saveScreenshot = async (url: string): Promise<BrowserCaptureFile> => {
    if (this.bridge.saveScreenshot === undefined || this.privateBrowsing) throw new Error('Browser screenshot saving is unavailable')
    return this.bridge.saveScreenshot(this.currentLease(), url)
  }

  /** @returns After native inspector dispatch. */
  openDevTools = async (): Promise<void> => {
    if (this.bridge.openDevTools === undefined) throw new Error('Browser DevTools are unavailable')
    await this.bridge.openDevTools(this.currentLease())
  }

  /** @param open - open or dock the local preview. @returns after native dispatch. */
  setPopout = async (open: boolean): Promise<void> => {
    if (this.bridge.setPopout === undefined) throw new Error('Browser preview window unavailable')
    await this.bridge.setPopout(this.currentLease(), open)
  }

  /** Inspect a human-selected viewport point. @param point - CSS coordinates. @returns bounded element context. */
  pick = async (point: { readonly x: number; readonly y: number }): Promise<BrowserPickedElement | null> => {
    if (this.bridge.pick === undefined) throw new Error('Browser selection is unavailable')
    return this.bridge.pick(this.currentLease(), point)
  }

  /** Set current tab control. @param human - takeover or agent resume. @returns native acknowledgment. */
  control = async (human: boolean): Promise<void> => {
    if (this.bridge.control === undefined) throw new Error('Browser control is unavailable')
    if (!human) {
      this.findInPage('')
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      this.store.set({ ...this.store.getSnapshot(), humanControl: false })
    }
    try { await this.bridge.control(this.currentLease(), human) }
    finally { await this.refreshControl() }
  }

  /** @param query - text to find or empty to clear. @param forward - match direction, absent for a new search. */
  findInPage = (query: string, forward?: boolean): void => {
    const current = this.store.getSnapshot()
    const element = this.element
    if (this.options.profileId !== undefined || element === undefined || !this.ready) return
    if (query !== '' && (current.humanControl !== true || current.address !== 'observed' || current.loading || query.length > 200)) return
    if (forward === undefined) this.store.set({ ...current, findResult: undefined })
    const previousRequest = this.findRequest
    this.findRequest = undefined
    try {
      if (query !== '') this.findRequest = element.findInPage?.(query, { forward: forward ?? true, findNext: forward === undefined })
      else if (previousRequest !== undefined) element.stopFindInPage?.('clearSelection')
    } catch (_error: unknown) {
      if (query !== '') this.store.set({ ...this.store.getSnapshot(), findResult: 'failed' })
    }
  }

  /** Read this tab's native ownership. @returns current status. */
  status = async (): Promise<BrowserTabStatus> => {
    if (this.bridge.status === undefined) throw new Error('Browser status is unavailable')
    return this.bridge.status(this.currentLease())
  }

  private currentLease(): DesktopBrowserLeaseId {
    if (this.lease === undefined || !this.ready || this.lifetime.signal.aborted) throw new Error('Browser tab is unavailable')
    return this.lease
  }

  private async refreshControl(): Promise<void> {
    const lease = this.lease
    if (lease === undefined || !this.ready || this.lifetime.signal.aborted || this.bridge.status === undefined) return
    const status = await this.bridge.status(lease)
    if (this.lease !== lease) return
    if (!status.humanControl && this.findRequest !== undefined) this.findInPage('')
    this.store.set({ ...this.store.getSnapshot(), humanControl: status.humanControl })
  }

  /** @returns immutable carrier-neutral navigation state. */
  getSnapshot = (): BrowserFrameState => this.store.getSnapshot()
  /** @param listener - state invalidation. @returns unsubscribe callback. */
  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener)

  /** A physical mount may recreate a lost guest; ordinary Sidebar hiding never calls this. */
  attach(): void {
    if (this.lifetime.signal.aborted) return
    this.attachment = new AbortController()
    this.pending ??= this.store.getSnapshot().target
    if (this.pending !== undefined) {
      this.store.set({ ...this.store.getSnapshot(), address: 'requested', loading: true,
        canGoBack: false, canGoForward: false, error: undefined })
      this.initialize()
    }
  }

  /** Invalidate pending attachment before the containing DOM is removed. */
  detach(): void {
    this.attachment?.abort()
    this.attachment = undefined
    this.pending = this.store.getSnapshot().target
    void this.dropGuest()
  }

  /** @param target - validated address, loaded without replacing the guest. */
  loadUrl(target: BrowserTarget): void {
    if (this.lifetime.signal.aborted) return
    const current = this.store.getSnapshot()
    if (this.ready && current.address === 'observed' && current.target?.url === target.url) {
      this.reload()
      return
    }
    this.revision++
    this.pending = target
    this.store.set({ ...current, target, address: 'requested', loading: true, error: undefined })
    this.persist(target)
    if (this.ready) this.loadPending()
    else this.initialize()
  }

  /** Move backward through Chromium history. */
  goBack(): void {
    if (this.store.getSnapshot().canGoBack) this.navigate('back')
  }

  /** Move forward through Chromium history. */
  goForward(): void {
    if (this.store.getSnapshot().canGoForward) this.navigate('forward')
  }

  /** Reload the actual current page, or retry failed guest creation. */
  reload(): void {
    const current = this.store.getSnapshot()
    if (this.lifetime.signal.aborted || current.target === undefined) return
    if (!this.ready || current.error !== undefined || current.address === 'requested') {
      this.revision++
      this.pending = current.target
      this.store.set({ ...current, loading: true, error: undefined })
      if (this.ready) this.loadPending()
      else this.initialize()
    } else this.navigate('reload')
  }

  /** Cancel an outstanding native load, including an address waiting for guest attachment. */
  stopLoading = (): void => {
    const current = this.store.getSnapshot()
    if (this.lifetime.signal.aborted || !current.loading) return
    if (this.ready) this.navigate('stop-loading')
    else {
      this.pending = undefined
      this.store.set({ ...current, loading: false })
    }
  }

  /** Reload a committed native page without using the HTTP cache. */
  hardReload = (): void => {
    if (this.store.getSnapshot().address === 'observed') this.navigate('hard-reload')
  }

  /** @returns after initialization and every guest release settle; rejects if any release failed. */
  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.lifetime.abort()
    this.pending = undefined
    this.disposal = Promise.allSettled([this.dropGuest(), this.initializing]).then(async () => {
      const results = await Promise.allSettled(this.releases)
      const failures = results.filter(result => result.status === 'rejected').map((result): unknown => result.reason)
      if (failures.length !== 0) throw new AggregateError(failures, 'Desktop browser guests failed to drain')
    })
    this.presentation.dispose()
    return this.disposal
  }

  private navigate(kind: 'back' | 'forward' | 'reload' | 'stop-loading' | 'hard-reload'): void {
    const element = this.element
    const lease = this.lease
    if (this.lifetime.signal.aborted || !this.ready || element === undefined || lease === undefined) return
    const revision = ++this.revision
    this.pending = undefined
    if (kind !== 'stop-loading') this.store.set({ ...this.store.getSnapshot(), loading: true, error: undefined })
    void this.bridge.command(lease, { kind, revision }).catch((error: unknown) => {
      if (this.element === element && !this.lifetime.signal.aborted && this.revision === revision) this.commandFailed(error)
    })
  }

  private initialize(): void {
    const attachment = this.attachment
    if (attachment === undefined || this.initializing !== undefined || this.element !== undefined || this.lifetime.signal.aborted) return
    const signal = AbortSignal.any([this.lifetime.signal, attachment.signal])
    let failed = false
    const initializing = this.createGuest(signal).catch(async (error: unknown) => {
      failed = true
      // Release failures stay in the owned inventory for terminal disposal.
      await Promise.allSettled([this.dropGuest()])
      if (!signal.aborted) this.commandFailed(error)
    }).finally(() => {
      if (this.initializing !== initializing) return
      this.initializing = undefined
      if ((!failed || this.attachment !== attachment) && this.element === undefined && this.pending !== undefined) this.initialize()
    })
    this.initializing = initializing
  }

  private async createGuest(attachmentSignal: AbortSignal): Promise<void> {
    // A failed native release blocks all replacement and retry acquisitions.
    await Promise.all(this.releases)
    if (attachmentSignal.aborted) return
    const reservation = await this.reserve(attachmentSignal)
    if (reservation === undefined) return
    // Cancellation can change while Main processes the reservation.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (attachmentSignal.aborted) { await this.release(reservation.lease); return }
    this.lease = reservation.lease
    this.guestLifetime = new AbortController()
    const signal = AbortSignal.any([attachmentSignal, this.guestLifetime.signal])
    const element = this.presentation.createElement(reservation)
    this.element = element
    const unsubscribeOpen = this.bridge.onOpenRequested(reservation.lease, (url) => {
      if (this.element === element && !signal.aborted) this.options.openRequested(url)
    })
    signal.addEventListener('abort', unsubscribeOpen, { once: true })
    if (this.options.profileId === undefined) {
      const unsubscribeReacquire = this.bridge.onReacquireRequested(reservation.lease, (url, revision) => {
        if (this.element !== element || this.lease !== reservation.lease || signal.aborted || revision !== this.revision) return
        const parsed = parseBrowserAddress(url)
        if (!parsed.ok) return
        this.revision++
        this.pending = parsed.target
        this.store.set({ ...this.store.getSnapshot(), target: parsed.target, address: 'requested', loading: true,
          canGoBack: false, canGoForward: false, error: undefined })
        this.persist(parsed.target)
        void this.dropGuest()
        this.initialize()
      })
      signal.addEventListener('abort', unsubscribeReacquire, { once: true })
    }
    const binding = { lease: reservation.lease, signal }
    let bound = false
    let completing = false
    const completeOpen = (): void => {
      const requestId = this.options.openRequestId
      if (!bound || completing || requestId === undefined || !/^https?:/.test(element.getURL())) return
      completing = true
      void this.bridge.control?.(reservation.lease, false)
        .then(() => this.bridge.completeOpen?.(requestId, reservation.lease)).catch((error: unknown) => {
          if (!signal.aborted) this.commandFailed(error)
        })
    }
    const unsubscribeControl = this.options.sessionId === undefined || this.privateBrowsing ? undefined
      : this.bridge.onControlChanged?.(() => {
        void this.refreshControl().catch((error: unknown) => { if (!signal.aborted) this.commandFailed(error) })
      })
    if (unsubscribeControl !== undefined) signal.addEventListener('abort', unsubscribeControl, { once: true })
    const unsubscribePopout = this.store.getSnapshot().popoutOpen === undefined ? undefined
      : this.bridge.onPopoutChanged?.(reservation.lease, (open) => { this.store.set({ ...this.store.getSnapshot(), popoutOpen: open }) })
    if (unsubscribePopout !== undefined) signal.addEventListener('abort', unsubscribePopout, { once: true })
    const unsubscribeFavicon = this.bridge.onFavicon?.(reservation.lease, (url, icon) => {
      if (signal.aborted || this.element !== element || !this.ready || element.getURL() !== url) return
      const current = this.store.getSnapshot()
      this.store.set({ ...current, favicon: { url, icon } })
    })
    if (unsubscribeFavicon !== undefined) signal.addEventListener('abort', unsubscribeFavicon, { once: true })
    element.addEventListener('dom-ready', () => {
      if (this.options.sessionId === undefined || this.bridge.bind === undefined || this.privateBrowsing) {
        this.requests?.bind(binding)
        this.ready = true
        this.observe(this.store.getSnapshot().address !== 'requested')
        this.applyViewport()
        this.loadPending()
        return
      }
      if (bound) { completeOpen(); return }
      bound = true
      void this.bridge.bind(reservation.lease, this.options.sessionId ?? null).then(() => {
        if (signal.aborted || this.element !== element) return
        this.requests?.bind(binding)
        this.ready = true
        this.observe(this.store.getSnapshot().address !== 'requested')
        this.applyViewport()
        this.loadPending()
        return this.refreshControl()
      }).catch((error: unknown) => { if (!signal.aborted) this.commandFailed(error) })
    }, { signal })
    element.addEventListener('did-navigate', () => { this.observe(true) }, { signal })
    element.addEventListener('did-frame-navigate', (event) => {
      const navigation = event as DocumentNavigationEvent
      if (navigation.isMainFrame && navigation.httpResponseCode >= 100) this.observe(true, 'document')
    }, { signal })
    element.addEventListener('did-navigate-in-page', (event) => {
      if ((event as NavigationEvent).isMainFrame) this.observe(true)
    }, { signal })
    element.addEventListener('did-start-navigation', (event) => {
      if ((event as NavigationEvent).isMainFrame) {
        if (this.findRequest !== undefined) this.findInPage('')
        this.store.set({ ...this.store.getSnapshot(), loading: true, error: undefined })
      }
    }, { signal })
    element.addEventListener('found-in-page', (event) => {
      const { requestId, activeMatchOrdinal, matches } = (event as FindEvent).result
      if (this.findRequest !== requestId) return
      const current = this.store.getSnapshot()
      const previous = typeof current.findResult === 'object' ? current.findResult : undefined
      this.store.set({ ...current, findResult: {
        active: activeMatchOrdinal < 0 ? previous?.active ?? 0 : activeMatchOrdinal,
        matches: matches < 0 ? previous?.matches ?? 0 : matches,
      } })
    }, { signal })
    for (const name of ['did-start-loading', 'did-stop-loading', 'page-title-updated', 'zoom-changed']) {
      element.addEventListener(name, () => {
        this.observe((name === 'page-title-updated' || name === 'zoom-changed') && this.store.getSnapshot().address === 'observed')
      }, { signal })
    }
    element.addEventListener('did-fail-load', (event) => {
      const failure = event as LoadFailureEvent
      if (failure.isMainFrame && failure.errorCode !== -3) {
        this.failed({ code: failure.errorCode, description: failure.errorDescription })
      }
    }, { signal })
    for (const name of ['render-process-gone', 'destroyed']) {
      element.addEventListener(name, () => { void this.dropGuest(); this.failed() }, { signal })
    }
    this.presentation.present(element)
  }

  /**
   * Reserve the guest this frame loads into.
   * @param attachmentSignal - current physical attachment lifetime.
   * @returns the approved reservation, or undefined when the lifetime ended first.
   */
  private async reserve(attachmentSignal: AbortSignal): Promise<DesktopBrowserReservation | undefined> {
    const profile = this.options.profileId
    // A saved-profile page uses that account's persistent partition instead of
    // the Workspace-keyed one, so its sign-in survives until the user clears it.
    if (profile !== undefined) return this.options.personalProfile === true
      ? this.bridge.profiles.acquire(profile, this.pending?.url) : this.bridge.profiles.acquire(profile)
    this.workspaceKey ??= await this.workspace(attachmentSignal)
    while (!attachmentSignal.aborted) {
      const addressHint = this.pending?.url
      const defaults = this.defaults === undefined ? undefined
        : { appearance: this.appearanceOverride ?? this.defaults.appearance, zoomFactor: this.zoomOverride ?? this.defaults.zoomFactor }
      const reservation = this.options.incognito === true ? await this.bridge.acquire(this.workspaceKey, addressHint, defaults, true)
        : defaults === undefined ? await this.bridge.acquire(this.workspaceKey, addressHint)
          : await this.bridge.acquire(this.workspaceKey, addressHint, defaults)
      // The awaited reservation does not preserve the signal's earlier state.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (attachmentSignal.aborted || addressHint === this.pending?.url) return reservation
      // An acquisition selected for a superseded target never reaches the DOM.
      await this.release(reservation.lease)
    }
    return undefined
  }

  private applyViewport(): void {
    const viewport = this.viewport
    const element = this.element
    const lease = this.lease
    if (!this.ready || viewport === undefined || element === undefined || lease === undefined) return
    // Fit updates share the current navigation revision: resizing cannot cancel an approved storage transition.
    void this.bridge.command(lease, { kind: 'preview-viewport', viewport, revision: this.revision }).catch((error: unknown) => {
      if (this.element === element && !this.lifetime.signal.aborted && this.viewport === viewport) this.commandFailed(error)
    })
  }

  private loadPending(): void {
    const target = this.pending
    const element = this.element
    const lease = this.lease
    if (!this.ready || target === undefined || element === undefined || lease === undefined) return
    const revision = this.revision
    this.pending = undefined
    void this.bridge.command(lease, { kind: 'navigate', url: target.url, revision }).catch((error: unknown) => {
      if (this.element !== element || this.lifetime.signal.aborted || this.revision !== revision) return
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ERR_ABORTED') return
      if (this.store.getSnapshot().error === undefined) this.commandFailed(error)
    })
  }

  private observe(committed: boolean, navigation?: 'document'): void {
    if (!this.ready || this.element === undefined || this.lifetime.signal.aborted) return
    try { this.observeReady(this.element, committed, navigation) }
    catch (error) { this.commandFailed(error) }
  }

  private observeReady(element: WebviewElement, committed: boolean, navigation: 'document' | undefined): void {
    const current = this.store.getSnapshot()
    const parsed = committed ? parseBrowserAddress(element.getURL()) : undefined
    if (parsed?.ok && this.firstDocument) {
      // The lease-bearing bootstrap document is not a user history entry.
      element.clearHistory()
      this.firstDocument = false
    }
    let target = current.target
    let address = current.address
    if (parsed?.ok) {
      target = { ...parsed.target, title: element.getTitle() || parsed.target.title }
      address = 'observed'
      this.presentation.show(target.title)
    }
    const error = navigation === 'document' && parsed?.ok ? undefined : current.error
    const loading = error === undefined && element.isLoading()
    const canGoBack = element.canGoBack()
    const canGoForward = element.canGoForward()
    const zoomFactor = address === 'observed' && this.bridge.setZoom !== undefined ? element.getZoomFactor?.() ?? 1 : undefined
    if (target?.url !== current.target?.url || target?.title !== current.target?.title || address !== current.address
      || loading !== current.loading || canGoBack !== current.canGoBack || canGoForward !== current.canGoForward
      || error !== current.error || zoomFactor !== current.zoomFactor) {
      this.store.set({ ...current, target, address, loading, canGoBack, canGoForward, error, zoomFactor })
    }
    if (parsed?.ok && target !== undefined) this.persist(target)
  }

  private persist(target: BrowserTarget): void {
    // Observed and signed-in addresses, with their queries and titles, stay out
    // of storage for a saved-profile page; only the ephemeral workspace page
    // reports where it went.
    if (this.options.profileId !== undefined || this.privateBrowsing) return
    if (target.url === this.checkpoint?.url && target.title === this.checkpoint.title) return
    this.checkpoint = target
    this.options.persist(browserAddressCheckpoint(target, this.revision))
  }

  private failed(error: BrowserLoadError = { code: undefined, description: undefined }): void {
    if (this.lifetime.signal.aborted) return
    const current = this.store.getSnapshot()
    this.store.set({ ...current, loading: false, error,
      canGoBack: this.ready && current.canGoBack, canGoForward: this.ready && current.canGoForward })
  }

  private commandFailed(error: unknown): void {
    if (this.options.profileId === undefined && !this.privateBrowsing) console.error('Desktop browser operation failed', error)
    this.failed()
  }

  private dropGuest(): Promise<void> {
    this.findRequest = undefined
    const current = this.store.getSnapshot()
    if (current.findResult !== undefined || current.popoutOpen === true) {
      this.store.set({ ...current, findResult: undefined, ...(current.popoutOpen === true ? { popoutOpen: false } : {}) })
    }
    this.guestLifetime?.abort()
    this.guestLifetime = undefined
    this.presentation.clear()
    this.element = undefined
    this.ready = false
    this.firstDocument = true
    const lease = this.lease
    this.lease = undefined
    return lease === undefined ? Promise.resolve() : this.release(lease)
  }

  private release(lease: DesktopBrowserLeaseId): Promise<void> {
    const released = (async () => this.bridge.release(lease))()
    this.releases.add(released)
    void released.then(() => { this.releases.delete(released) }, (error: unknown) => {
      // Failed releases remain joinable; private guest diagnostics are not published.
      void error
    })
    return released
  }
}

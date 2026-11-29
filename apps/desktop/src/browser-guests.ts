/** Main-process ownership and fixed isolation policy for Sidebar webview guests. */
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { app, session, webContents, type BrowserWindow, type CookiesSetDetails, type Event as ElectronEvent, type Session, type WebContents } from 'electron'
import type { BrowserViewport, DesktopBrowserDefaults, DesktopBrowserLeaseId, DesktopBrowserOpenRequest, DesktopBrowserReacquireRequest, DesktopBrowserReservation, DesktopWebsiteProfileId } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import { DESKTOP_IPC } from './ipc.ts'
import { bindBrowserCertificateErrors, localBrowserDeviceOrigin, type ConfirmBrowserCertificate } from './browser-certificates.ts'
import { executeHumanBrowserCommand } from './browser-human-command.ts'
import { BrowserPreviewViewport } from './browser-preview-viewport.ts'
import { DesktopWebsiteProfiles, type DesktopWebsiteAccount, type DesktopWebsitePairing } from './website-profiles.ts'
import { WebsiteProfileError } from './website-profile-errors.ts'
import { saveWebsiteDownload } from './browser-website-download.ts'
import { bindWebsitePopup, websitePopupOptions } from './browser-website-popup.ts'
import { readBrowserFavicon } from './browser-favicon.ts'

const POPUP_GESTURE_MS = 5_000

function websitePartition(id: DesktopWebsiteProfileId): string {
  return `persist:dsh-website-${id}`
}

interface GuestLease {
  readonly owner: WebContents
  readonly partition: string
  readonly profile?: DesktopWebsiteProfileId
  readonly privateBrowsing?: true
  readonly certificateOrigin?: string
  readonly defaults?: DesktopBrowserDefaults
  appearance?: DesktopBrowserDefaults['appearance']
  attached: boolean
  invalidated: boolean
  navigationRevision: number
  devToolsRequested?: boolean
  devToolsFrontend?: WebContents
  presentation?: BrowserPreviewViewport
  initializedZoom?: boolean
  invalidation?: Promise<void>
  release?: Promise<void> | undefined
  attachment?: Promise<WebContents | null>
  resolveAttachment?: ((guest: WebContents | null) => void) | undefined
  guest?: WebContents
  closeGuest?: () => void
  releaseCertificates?: () => void
  releaseInput?: (() => void) | undefined
  popupGestureAt?: number
}

function parseBrowserDefaults(input: unknown): DesktopBrowserDefaults | undefined {
  if (input === undefined) return undefined
  if (typeof input !== 'object' || input === null || Object.keys(input).length !== 2
    || !Object.hasOwn(input, 'appearance') || !('appearance' in input)
    || (input.appearance !== 'system' && input.appearance !== 'light' && input.appearance !== 'dark')
    || !Object.hasOwn(input, 'zoomFactor') || !('zoomFactor' in input) || typeof input.zoomFactor !== 'number'
    || !Number.isFinite(input.zoomFactor) || input.zoomFactor < 0.5 || input.zoomFactor > 3) {
    throw new Error('Desktop browser defaults rejected')
  }
  return { appearance: input.appearance, zoomFactor: input.zoomFactor }
}

interface NativeGuestDrain {
  readonly settled: Promise<void>
  session?: Session
  bound: boolean
  close(retry?: boolean): void
}

interface BrowserWebsiteActions {
  canAct(owner: WebContents, lease: DesktopBrowserLeaseId): boolean
  popupTitle(origin: string): string
  downloadFailed(owner: WebContents): void
}

/** Exact live native identity of an attached, non-releasing website guest. */
export interface DesktopWebsiteGuestInspection {
  readonly owner: WebContents
  readonly guest: WebContents
  readonly profile: DesktopWebsiteProfileId
}

/** Owns workspace storage partitions independently from individual tab guests. */
export class DesktopBrowserGuests {
  private readonly partitions = new Map<string, string>()
  private readonly leases = new Map<DesktopBrowserLeaseId, GuestLease>()
  private readonly nativeGuests = new Set<NativeGuestDrain>()
  private readonly nativeRecords = new WeakSet<WebContents>()
  private readonly websitePopups = new Map<number, {
    readonly id: DesktopBrowserLeaseId
    readonly lease: GuestLease
    readonly window: BrowserWindow
  }>()
  private readonly invalidationListeners = new Set<(owner: WebContents, lease: DesktopBrowserLeaseId) => void | Promise<void>>()

  private readonly profilePartitions = new Set<DesktopWebsiteProfileId>()

  /**
   * @param hostUrl - current authenticated DSH Host, which guests cannot request.
   * @param websiteNavigation - request-owner policy through admission and drainage; omitted only for guests without request authority.
   * @param confirmCertificate - human consent for valid-date local-device authority/name failures in lease-exclusive Sessions;
   * shared Sessions remain ineligible and certificate consent never grants website request authority.
   * @param websiteActions - optional Windows adapters for user downloads and sign-in windows.
   */
  constructor(private readonly hostUrl: () => string | undefined,
    private readonly websiteNavigation?: (owner: WebContents, lease: DesktopBrowserLeaseId, address?: string) => boolean,
    private readonly confirmCertificate?: ConfirmBrowserCertificate,
    private readonly websiteActions?: BrowserWebsiteActions) {}

  /** @param owner - owning application renderer. @param id - exact tab lease whose popups must close. */
  closeWebsitePopups(owner: WebContents, id: DesktopBrowserLeaseId): void {
    const lease = this.leases.get(id)
    if (lease?.owner !== owner) return
    delete lease.popupGestureAt
    for (const popup of this.websitePopups.values()) {
      if (popup.id === id && popup.lease === lease && !popup.window.isDestroyed()) popup.window.destroy()
    }
  }

  /** Close sign-in windows when their opener loses permission to browse as the user. */
  recheckWebsitePopups(): void {
    for (const popup of this.websitePopups.values()) {
      if (!this.permitsWebsiteAction(popup.id, popup.lease)) this.closeWebsitePopups(popup.lease.owner, popup.id)
    }
  }

  /**
   * Sign-out and forgetting join every related guest release; any failure retains authentication storage.
   * @param filename - metadata path.
   * @param pairing - Host inspection and human endpoint confirmation.
   * @param drainAccount - synchronously revokes account aliases and joins native/Host work before storage deletion.
   * @returns profiles whose cleanup revokes all related guests before clearing authentication.
   */
  createProfiles(filename: string, pairing: DesktopWebsitePairing,
    drainAccount: (account: DesktopWebsiteAccount) => Promise<void>,
    credentials?: ConstructorParameters<typeof DesktopWebsiteProfiles>[4]): DesktopWebsiteProfiles {
    return new DesktopWebsiteProfiles(filename, async (id) => {
      const storage = await this.closeProfileGuests(id)
      await storage.clearStorageData()
      await storage.clearCache()
      await storage.clearAuthCache()
      await storage.closeAllConnections()
    }, pairing, drainAccount, credentials)
  }

  /**
   * @param id - fresh, unpublished profile ID whose persistent partition has no guests.
   * @param cookies - Main-validated settings for the approved profile site.
   * @returns cleanup used if the profile cannot be saved.
   */
  async seedProfileCookies(id: DesktopWebsiteProfileId, cookies: readonly CookiesSetDetails[]): Promise<() => Promise<void>> {
    const storage = session.fromPartition(websitePartition(id))
    const clear = async (): Promise<void> => {
      await storage.clearStorageData({ storages: ['cookies'] })
      await storage.cookies.flushStore()
    }
    try {
      for (const cookie of cookies) await storage.cookies.set(cookie)
      await storage.cookies.flushStore()
    } catch (_error: unknown) {
      // Avoid serializing rejected CookieSetDetails or filesystem data.
      await clear()
      throw new WebsiteProfileError('session-import-failed', 'Firefox cookies could not be installed')
    }
    return clear
  }

  private async closeProfileGuests(id: DesktopWebsiteProfileId): Promise<Session> {
    const releases = [...this.leases].filter(([, lease]) => lease.profile === id)
      .map(([lease, held]) => this.release(held.owner, lease))
    const results = await Promise.allSettled(releases)
    const failures = results.filter(result => result.status === 'rejected').map((result): unknown => result.reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length !== 0) throw new AggregateError(failures, 'Desktop website guests failed to drain')
    const storage = session.fromPartition(websitePartition(id))
    await this.drainNativeGuests([...this.nativeGuests].filter(native => native.session === storage))
    return storage
  }

  /**
   * Replace matching cookie identities in an existing profile while its guests are closed.
   * @param id - existing profile fenced by the profile registry.
   * @param site - the approved website.
   * @param cookies - Main-validated sign-in cookies for that site.
   * @returns a rollback for the touched cookies if the landing address cannot be saved.
   */
  async mergeProfileCookies(id: DesktopWebsiteProfileId, site: URL, cookies: readonly CookiesSetDetails[]): Promise<() => Promise<void>> {
    const storage = await this.closeProfileGuests(id)
    await storage.closeAllConnections()
    const prior = await storage.cookies.get({ domain: site.hostname })
    const applied: CookiesSetDetails[] = []
    const undo = async (): Promise<void> => {
      for (const cookie of applied.toReversed()) await storage.cookies.set(cookie)
      await storage.cookies.flushStore()
    }
    try {
      for (const cookie of cookies) {
        const domain = cookie.domain ?? site.hostname
        const previous = prior.find(entry => entry.domain === domain && entry.name === cookie.name && entry.path === cookie.path)
        const restore = previous === undefined ? { ...cookie, expirationDate: 1 } : {
          ...cookie, value: previous.value, sameSite: previous.sameSite,
          secure: previous.secure ?? false, httpOnly: previous.httpOnly ?? false,
        }
        if (previous !== undefined) {
          if (previous.expirationDate === undefined) delete restore.expirationDate
          else restore.expirationDate = previous.expirationDate
        }
        await storage.cookies.set(cookie)
        applied.push(restore)
      }
      await storage.cookies.flushStore()
      return undo
    } catch (_error: unknown) {
      try { await undo() }
      catch (_rollbackError: unknown) {
        throw new WebsiteProfileError('session-import-failed', 'Sign-in cookie rollback did not finish')
      }
      throw new WebsiteProfileError('session-import-failed', 'Sign-in cookies could not be installed')
    }
  }

  /**
   * @param owner - authenticated primary renderer. @param profile - approved site/account.
   * @param address - first URL, or an empty start page. Local HTTPS devices get tab-only storage.
   * @param privateBrowsing - personal profile whose pages operate outside agent and capture tools.
   * @returns profile-bound reservation; public profiles retain persistent storage.
   */
  acquireProfile(owner: WebContents, profile: DesktopWebsiteProfileId, address: string,
    privateBrowsing = false): DesktopBrowserReservation {
    if (address !== '' && !this.allowedNavigation(address)) throw new Error('desktop browser: profile address rejected')
    const certificateOrigin = localBrowserDeviceOrigin(address)
    if (certificateOrigin !== undefined) return this.acquireIsolated(owner, certificateOrigin, profile, undefined, privateBrowsing)
    const partition = websitePartition(profile)
    if (!this.profilePartitions.has(profile)) {
      this.configureSession(session.fromPartition(partition))
      this.profilePartitions.add(profile)
    }
    const lease = randomUUID() as DesktopBrowserLeaseId
    this.leases.set(lease, { owner, partition, profile, attached: false, invalidated: false, navigationRevision: 0,
      ...(privateBrowsing ? { privateBrowsing: true } : {}) })
    return { lease, partition }
  }

  /**
   * Reserve a workspace guest or a lease-exclusive local-device guest.
   * @param owner - authenticated primary application WebContents.
   * @param workspace - workspace identity received over IPC.
   * @param addressHint - optional initial address; local HTTPS devices receive a lease-exclusive Session.
   * @param input - optional renderer-supplied ordinary tab defaults.
   * @param incognito - true requests a lease-exclusive memory-only Session.
   * @returns opaque lease and the partition approved for it.
   */
  acquire(owner: WebContents, workspace: unknown, addressHint?: unknown, input?: unknown, incognito?: unknown): DesktopBrowserReservation {
    if (typeof workspace !== 'string' || workspace.length === 0 || workspace.length > 4096) {
      throw new Error('desktop browser: a workspace storage identity is required')
    }
    if (addressHint !== undefined && (typeof addressHint !== 'string' || Buffer.byteLength(addressHint, 'utf8') > 4096
      || !this.allowedNavigation(addressHint))) throw new Error('desktop browser: initial address rejected')
    const certificateOrigin = typeof addressHint === 'string' ? localBrowserDeviceOrigin(addressHint) : undefined
    const defaults = parseBrowserDefaults(input)
    if (incognito !== undefined && incognito !== true) throw new Error('Desktop browser privacy mode rejected')
    if (incognito === true || certificateOrigin !== undefined) {
      return this.acquireIsolated(owner, certificateOrigin, undefined, defaults, incognito === true)
    }
    let partition = this.partitions.get(workspace)
    if (partition === undefined) {
      partition = `dsh-sidebar-browser-${randomUUID()}`
      this.configureSession(session.fromPartition(partition))
      this.partitions.set(workspace, partition)
    }
    const lease = randomUUID() as DesktopBrowserLeaseId
    this.leases.set(lease, { owner, partition, attached: false, invalidated: false, navigationRevision: 0,
      ...(defaults === undefined ? {} : { defaults }) })
    return { lease, partition }
  }

  /**
   * @param listener - synchronously revoke authority and return its drainage; failed settlement blocks profile cleanup.
   * @returns registration disposer.
   */
  onInvalidated(listener: (owner: WebContents, lease: DesktopBrowserLeaseId) => void | Promise<void>): () => void {
    this.invalidationListeners.add(listener)
    return () => { this.invalidationListeners.delete(listener) }
  }

  /** @param owner - authenticated application renderer. @param id - exact ordinary preview lease.
   * @returns its attached viewport-controlled guest, never a saved-account guest; undefined after invalidation.
   */
  inspectPreview(owner: WebContents, id: DesktopBrowserLeaseId): WebContents | undefined {
    const lease = this.leases.get(id)
    if (lease === undefined || lease.owner !== owner || lease.profile !== undefined || lease.presentation?.hasViewport !== true
      || !lease.attached || lease.invalidated || lease.release !== undefined || lease.guest === undefined
      || owner.isDestroyed() || lease.guest.isDestroyed()) return undefined
    return lease.guest
  }

  /** Revoke and close only a captured ordinary preview guest, including an invalidated lease awaiting metrics drainage.
   * Native observations reject on guest destruction; active inspection admission is not a cancellation prerequisite.
   * @param owner - authenticated application renderer.
   * @param id - exact viewport-controlled lease.
   * @param expected - captured native guest; replacement guests must survive stale cancellation.
   */
  cancelPreview(owner: WebContents, id: DesktopBrowserLeaseId, expected: WebContents): void {
    const lease = this.leases.get(id)
    if (lease === undefined || lease.owner !== owner || lease.profile !== undefined || lease.presentation?.hasViewport !== true
      || lease.guest !== expected || expected.isDestroyed()) return
    this.invalidate(id, lease)
    this.releaseInput(lease)
    if (lease.closeGuest !== undefined) lease.closeGuest()
    else expected.close({ waitForBeforeUnload: false })
  }

  /** @param owner - authenticated IPC sender. @param id - exact lease. @returns attached website guest, or undefined after invalidation. */
  inspectWebsite(owner: WebContents, id: DesktopBrowserLeaseId): DesktopWebsiteGuestInspection | undefined {
    const lease = this.leases.get(id)
    if (lease === undefined || lease.owner !== owner || lease.profile === undefined || !lease.attached
      || lease.invalidated || lease.release !== undefined || lease.guest === undefined
      || owner.isDestroyed() || lease.guest.isDestroyed()) return undefined
    return { owner, guest: lease.guest, profile: lease.profile }
  }

  /** @param owner - authenticated application renderer. @param id - exact tab lease.
   * @returns its live attached guest for preview tooling. Private browsing stays outside this surface.
   */
  inspectBrowser(owner: WebContents, id: DesktopBrowserLeaseId): WebContents | undefined {
    return this.attachedGuest(owner, id, false)?.guest
  }

  private attachedGuest(owner: WebContents, id: DesktopBrowserLeaseId, allowPrivate: boolean):
    { readonly guest: WebContents; readonly lease: GuestLease } | undefined {
    const lease = this.leases.get(id)
    if (lease === undefined || lease.owner !== owner || (!allowPrivate && lease.privateBrowsing === true) || !lease.attached
      || lease.invalidated || lease.release !== undefined || lease.guest === undefined || owner.isDestroyed()
      || lease.guest.isDestroyed()) return undefined
    return { guest: lease.guest, lease }
  }

  /**
   * Apply Chromium page zoom on an attached tab without changing its viewport mode.
   * @param owner - authenticated application renderer with Human Takeover.
   * @param id - exact tab lease.
   * @param factor - untrusted factor between 0.5 and 3.
   * @returns the factor acknowledged by Chromium.
   */
  setZoom(owner: WebContents, id: DesktopBrowserLeaseId, factor: unknown): number {
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0.5 || factor > 3) {
      throw new Error('Desktop browser zoom is out of range')
    }
    const { guest } = this.manualToolGuest(owner, id)
    guest.setZoomFactor(factor)
    return guest.getZoomFactor()
  }

  /**
   * Set the CSS color scheme of one attached page.
   * @param owner - authenticated application renderer.
   * @param id - exact tab lease.
   * @param input - system, light or dark.
   * @returns after Chromium acknowledges the change.
   */
  async setAppearance(owner: WebContents, id: DesktopBrowserLeaseId, input: unknown): Promise<void> {
    if (input !== 'system' && input !== 'light' && input !== 'dark') throw new Error('Desktop browser appearance rejected')
    const { guest, lease } = this.manualToolGuest(owner, id, true)
    if (lease.devToolsRequested || guest.isDevToolsOpened()) throw new Error('Close DevTools to change page appearance')
    const previous = lease.appearance
    lease.appearance = input
    try { await this.guestPresentation(owner, id, lease, guest).setAppearance(input) }
    catch (error: unknown) {
      if (lease.appearance === input) {
        if (previous === undefined) delete lease.appearance
        else lease.appearance = previous
      }
      throw error
    }
  }

  /**
   * Clear the selected data type in the exact tab's browser partition.
   * @param owner - authenticated application renderer.
   * @param id - exact tab lease.
   * @param kind - HTTP cache or cookies. Paired account authentication uses profile sign-out.
   * @returns after the selected data has been removed.
   */
  async clearData(owner: WebContents, id: DesktopBrowserLeaseId, kind: unknown): Promise<void> {
    if (kind !== 'cache' && kind !== 'cookies') throw new Error('Desktop browser data choice rejected')
    const { guest, lease } = this.manualToolGuest(owner, id, true)
    const storage = guest.session
    if (kind === 'cache') { await storage.clearCache(); return }
    if (lease.profile !== undefined && lease.privateBrowsing !== true) throw new Error('Use sign-out for paired account authentication')
    await storage.clearStorageData({ storages: ['cookies'] })
    await storage.cookies.flushStore()
  }

  /**
   * Open an ordinary tab's local inspector without enabling a remote debugger.
   * @param owner - authenticated application renderer with Human Takeover.
   * @param id - exact tab lease.
   */
  openLocalDevTools(owner: WebContents, id: DesktopBrowserLeaseId): void {
    const { guest, lease } = this.manualToolGuest(owner, id)
    if (lease.profile !== undefined) throw new Error('Desktop browser DevTools unavailable')
    if (lease.devToolsRequested || guest.isDevToolsOpened()) {
      guest.devToolsWebContents?.focus()
      return
    }
    lease.presentation?.suspendAppearance()
    if (guest.debugger.isAttached()) throw new Error('Desktop browser DevTools unavailable')
    lease.devToolsRequested = true
    const closed = (): void => {
      lease.devToolsRequested = false
      delete lease.devToolsFrontend
      const appearance = lease.appearance ?? lease.defaults?.appearance
      if (lease.invalidated || lease.release !== undefined || guest.isDestroyed() || appearance === undefined || appearance === 'system') return
      void lease.presentation?.setAppearance(appearance).catch((error: unknown) => {
        console.error('Desktop browser appearance could not be restored', error)
      })
    }
    guest.once('devtools-closed', closed)
    try {
      // Electron creates the inspector in the guest session before its first request.
      const existing = new Set(webContents.getAllWebContents().map(contents => contents.id))
      guest.openDevTools({ mode: 'detach' })
      const frontend = webContents.getAllWebContents().find(contents => !existing.has(contents.id)
        && contents.getType() === 'remote' && contents.session === guest.session)
      if (frontend !== undefined) lease.devToolsFrontend = frontend
    }
    catch (error: unknown) {
      guest.removeListener('devtools-closed', closed)
      closed()
      throw error
    }
  }

  /**
   * Dismiss the local inspector before releasing a tab's Human Takeover.
   * @param owner - authenticated application renderer.
   * @param id - exact tab lease.
   */
  closeLocalDevTools(owner: WebContents, id: DesktopBrowserLeaseId): void {
    const lease = this.leases.get(id)
    if (lease?.owner !== owner) return
    const guest = this.inspectBrowser(owner, id)
    if (guest !== undefined && (lease.devToolsRequested || guest.isDevToolsOpened())) guest.closeDevTools()
  }

  private manualToolGuest(owner: WebContents, id: DesktopBrowserLeaseId, allowPrivate = false):
  { readonly guest: WebContents; readonly lease: GuestLease } {
    const attached = this.attachedGuest(owner, id, allowPrivate)
    if (attached === undefined || attached.lease.presentation?.hasViewport === true || !this.allowedNavigation(attached.guest.getURL())
      || (attached.lease.profile !== undefined && this.websiteNavigation?.(owner, id) === false)) {
      throw new Error('Desktop browser page tools unavailable')
    }
    return attached
  }

  private guestPresentation(owner: WebContents, key: DesktopBrowserLeaseId, lease: GuestLease, guest: WebContents): BrowserPreviewViewport {
    return lease.presentation ??= new BrowserPreviewViewport(guest,
      () => this.leases.get(key) === lease && !lease.invalidated && lease.release === undefined
        && lease.guest === guest && !owner.isDestroyed(),
      () => {
        console.error('Desktop browser presentation debugger ownership lost')
        void this.release(owner, key).catch((error: unknown) => { console.error('Desktop browser release failed', error) })
      })
  }

  /** @param address - requested agent destination. @returns whether normal guest navigation permits it. */
  allowsBrowserAddress(address: string): boolean { return this.allowedNavigation(address) }

  /** @param owner - authenticated application renderer. @param id - exact lease. @returns a live ordinary guest for recording. */
  inspectRecordingBrowser(owner: WebContents, id: DesktopBrowserLeaseId): WebContents | undefined {
    const lease = this.leases.get(id)
    if (lease === undefined || lease.profile !== undefined || lease.presentation?.hasViewport === true) return undefined
    return this.inspectBrowser(owner, id)
  }

  /**
   * @param owner - authenticated primary renderer, not a website guest.
   * @param id - native lease received over IPC.
   * @param input - bounded Human browser or ordinary-guest viewport command, including deferred initial loads.
   * @returns after native load settlement, metrics acknowledgement or command dispatch; ownership is checked in Main.
   */
  command(owner: WebContents, id: unknown, input: unknown): Promise<void> {
    if (typeof id !== 'string' || id.length > 128) throw new Error('desktop browser: invalid guest lease')
    const key = id as DesktopBrowserLeaseId
    const lease = this.leases.get(key)
    if (lease === undefined || lease.owner !== owner || !lease.attached || lease.invalidated
      || lease.release !== undefined || lease.guest === undefined || owner.isDestroyed() || lease.guest.isDestroyed()) {
      throw new Error('desktop browser: guest is unavailable')
    }
    let command = input
    let revision: number | undefined
    if (typeof input === 'object' && input !== null && !Array.isArray(input) && 'revision' in input) {
      const { revision: candidate, ...nativeCommand } = input
      if (!Object.hasOwn(input, 'revision') || typeof candidate !== 'number' || !Number.isSafeInteger(candidate) || candidate < 0
        || candidate < lease.navigationRevision) throw new Error('desktop browser: navigation revision rejected')
      revision = candidate
      command = nativeCommand
    }
    const guest = lease.guest
    const defaults = lease.defaults
    const presentation = (): BrowserPreviewViewport => this.guestPresentation(owner, key, lease, guest)
    return executeHumanBrowserCommand({
      navigationHistory: guest.navigationHistory,
      ...(lease.presentation === undefined && defaults === undefined ? {} : {
        navigationReady: async () => {
          if (defaults !== undefined && !lease.initializedZoom) {
            guest.setZoomMode('isolated')
            guest.setZoomFactor(defaults.zoomFactor)
            lease.initializedZoom = true
          }
          const appearance = lease.appearance ?? defaults?.appearance
          if (appearance !== undefined && appearance !== 'system' && !lease.devToolsRequested) {
            await presentation().setAppearance(appearance)
          }
          await lease.presentation?.settled()
        },
      }),
      ...(lease.profile !== undefined || lease.devToolsRequested ? {} : {
        setViewport: (viewport: BrowserViewport) => presentation().set(viewport),
      }),
      reload: () => { guest.reload() },
      stop: () => { guest.stop() },
      reloadIgnoringCache: () => { guest.reloadIgnoringCache() },
      loadURL: async (url) => {
        if (this.reacquireForAddress(key, lease, url, 'GET')) return
        try { await guest.loadURL(url) }
        catch (error) {
          if (lease.privateBrowsing !== true) throw error
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ERR_ABORTED') return
          throw new Error('Private browser navigation failed')
        }
      },
    }, command, url => this.allowedLeaseNavigation(key, lease, url), () => {
      const allowed = !lease.invalidated && lease.release === undefined && lease.guest === guest
        && !owner.isDestroyed() && !guest.isDestroyed()
        && (revision === undefined || revision >= lease.navigationRevision)
        && (lease.profile === undefined || this.websiteNavigation?.(owner, key) !== false)
      if (allowed && revision !== undefined) lease.navigationRevision = revision
      return allowed
    })
  }

  /**
   * Release an owned lease after joining native closure and authority drainage; either failure retains it and workspace storage survives.
   * @param owner - authenticated IPC sender.
   * @param id - lease received over IPC.
   */
  async release(owner: WebContents, id: unknown): Promise<void> {
    if (typeof id !== 'string') throw new Error('desktop browser: invalid guest lease')
    const key = id as DesktopBrowserLeaseId
    const lease = this.leases.get(key)
    if (lease === undefined) return
    if (lease.owner !== owner) throw new Error('desktop browser: guest belongs to another window')
    if (lease.release !== undefined) return lease.release
    const nativeClose = Promise.resolve().then(async () => {
      const presentationDrain = lease.presentation?.dispose()
      let guest = lease.guest
      if (guest === undefined && lease.attachment !== undefined) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          guest = await Promise.race([
            lease.attachment.then(value => value ?? undefined),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => { reject(new Error('desktop browser: guest attachment did not finish; cleanup remains blocked')) }, 5_000)
            }),
          ])
        } finally { clearTimeout(timer) }
      }
      if (guest !== undefined) {
        const closing = guest
        let timer: ReturnType<typeof setTimeout> | undefined
        let onDestroyed: (() => void) | undefined
        try {
          const destroyed = closing.isDestroyed() ? Promise.resolve() : new Promise<void>((resolve) => {
            onDestroyed = resolve
            closing.once('destroyed', onDestroyed)
          })
          const deadline = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => { reject(new Error('desktop browser: guest destruction did not finish; cleanup remains blocked')) }, 5_000)
          })
          if (!closing.isDestroyed()) {
            if (lease.closeGuest !== undefined) lease.closeGuest()
            else closing.close({ waitForBeforeUnload: false })
          }
          await Promise.race([Promise.all([destroyed, presentationDrain]), deadline])
        } finally {
          clearTimeout(timer)
          if (onDestroyed !== undefined) closing.removeListener('destroyed', onDestroyed)
        }
      }
    })
    const pending = Promise.resolve().then(async () => {
      const outcomes = await Promise.allSettled([nativeClose, lease.invalidation])
      const failures = outcomes.filter(outcome => outcome.status === 'rejected').map((outcome): unknown => outcome.reason)
      if (failures.length === 1) throw failures[0]
      if (failures.length !== 0) throw new AggregateError(failures, 'Desktop browser guest failed to drain')
      if (lease.certificateOrigin !== undefined || (lease.privateBrowsing === true && lease.profile === undefined)) {
        const browserSession = session.fromPartition(lease.partition)
        await this.drainNativeGuests([...this.nativeGuests].filter(native => native.session === browserSession))
        await Promise.all([browserSession.clearStorageData(), browserSession.clearCache(), browserSession.clearAuthCache()])
        await browserSession.closeAllConnections()
      }
      this.leases.delete(key)
    })
    lease.release = pending
    this.invalidate(key, lease)
    this.releaseInput(lease)
    try { await pending }
    finally { lease.release = undefined }
  }

  /**
   * Install attachment checks before the application document can create a webview.
   * @param window - primary application window.
   * @param attachInput - attaches native input after guest ownership is verified and returns its disposer.
   */
  bind(window: BrowserWindow, attachInput: (guest: WebContents, name: DesktopBrowserLeaseId) => () => void): void {
    const owner = window.webContents
    let cancellations = 0
    owner.on('will-attach-webview', (event, preferences, params) => {
      const id = typeof params.src === 'string' && params.src.startsWith('about:blank#')
        ? params.src.slice('about:blank#'.length) : ''
      const lease = this.leases.get(id as DesktopBrowserLeaseId)
      if (cancellations !== 0 || owner.isDestroyed() || lease === undefined || lease.owner !== owner || lease.attached || lease.invalidated
        || lease.release !== undefined || params.partition !== lease.partition) {
        event.preventDefault()
        return
      }
      lease.attached = true
      lease.attachment = new Promise((resolve) => { lease.resolveAttachment = resolve })
      // Keep Electron's allowpopups dispatch flag; the guest handler still denies native windows.
      for (const key of Object.keys(preferences)) {
        if (key !== 'disablePopups') Reflect.deleteProperty(preferences, key)
      }
      Object.assign(preferences, {
        partition: lease.partition,
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
        webviewTag: false, plugins: false, navigateOnDragDrop: false, disableDialogs: true,
        devTools: lease.profile === undefined,
      })
      params.httpreferrer = ''
    })
    const nativeGuests = new Set<NativeGuestDrain>()
    const inventory = (guest: WebContents): void => {
      if (!guest.isDestroyed() && guest.getType() === 'webview' && guest.hostWebContents === owner) {
        this.attachGuest(owner, guest, attachInput, nativeGuests)
      }
    }
    const created = (_event: ElectronEvent, guest: WebContents): void => { inventory(guest) }
    app.on('web-contents-created', created)
    owner.on('did-attach-webview', (_event, guest) => { this.attachGuest(owner, guest, attachInput, nativeGuests) })
    const releaseAll = (): void => {
      cancellations++
      const canceled = [...this.leases].filter(([, lease]) => lease.owner === owner)
      for (const [id] of canceled) void this.release(owner, id).catch((_error: unknown) => {
        /* Failed drainage remains joinable without logging private native diagnostics. */
      })
      for (const native of nativeGuests) if (!native.bound) native.close()
      void (async () => {
        // Electron 44 creates the native guest synchronously after approval; seal after that call stack completes.
        await setImmediate()
        for (const guest of webContents.getAllWebContents()) inventory(guest)
        if (owner.isDestroyed()) app.removeListener('web-contents-created', created)
        const draining = [...nativeGuests]
        for (const native of draining) if (!native.bound) native.close()
        await Promise.all(draining.map(native => native.settled))
        for (const [id, lease] of canceled) {
          if (this.leases.get(id) === lease && lease.guest === undefined) {
            lease.resolveAttachment?.(null)
            lease.resolveAttachment = undefined
          }
        }
        cancellations--
      })().catch((_error: unknown) => { /* Unknown native settlement retains attachment and admission fences. */ })
    }
    owner.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) releaseAll()
    })
    owner.on('render-process-gone', releaseAll)
    owner.once('destroyed', releaseAll)
  }

  /** Unidentified native guests remain in owner drainage until physical destruction. */
  private attachGuest(owner: WebContents, guest: WebContents,
    attachInput: (guest: WebContents, name: DesktopBrowserLeaseId) => () => void,
    nativeGuests: Set<NativeGuestDrain>): void {
    if (this.nativeRecords.has(guest)) return
    this.nativeRecords.add(guest)
    if (guest.isDestroyed()) return
    let bound: { id: DesktopBrowserLeaseId; lease: GuestLease } | undefined
    let closing = false
    let closeIssued = false
    let bootstrapFinished = false
    let faviconRequest: AbortController | undefined
    let resolveDestroyed!: () => void
    const settled = new Promise<void>((resolve) => { resolveDestroyed = resolve })
    const stopBootstrap = (): void => {
      bootstrapFinished = true
      clearTimeout(timer)
      guest.removeListener('did-start-navigation', onStart)
      guest.removeListener('did-navigate', onCommit)
      guest.removeListener('did-navigate-in-page', onFragment)
    }
    const requestClose = (): void => {
      closing = true
      faviconRequest?.abort()
      releaseCertificates()
      stopBootstrap()
      if (closeIssued || guest.isDestroyed()) return
      guest.close({ waitForBeforeUnload: false })
      closeIssued = true
    }
    const close = (retry = false): void => {
      if (retry) closeIssued = false
      try { requestClose() }
      catch (_error: unknown) { /* Physical destruction remains unconfirmed and blocks cleanup. */ }
    }
    const native: NativeGuestDrain = { settled, close, bound: false }
    nativeGuests.add(native)
    this.nativeGuests.add(native)
    const timer = setTimeout(close, 5_000)
    const usable = (): boolean => bound !== undefined && !closing && !owner.isDestroyed() && !guest.isDestroyed()
      && this.leases.get(bound.id) === bound.lease && bound.lease.guest === guest
      && !bound.lease.invalidated && bound.lease.release === undefined
    const invalidate = (): void => {
      if (bound === undefined) return
      this.invalidate(bound.id, bound.lease)
      this.releaseInput(bound.lease)
    }
    const destroyed = (): void => {
      faviconRequest?.abort()
      stopBootstrap()
      nativeGuests.delete(native)
      this.nativeGuests.delete(native)
      resolveDestroyed()
      invalidate()
      if (bound !== undefined && bound.lease.release === undefined) {
        const { id, lease } = bound
        if (lease.certificateOrigin !== undefined || (lease.privateBrowsing === true && lease.profile === undefined)) {
          void this.release(lease.owner, id).catch((_error: unknown) => { /* Failed isolated storage cleanup stays joinable. */ })
        }
        else {
          void lease.invalidation?.then(() => {
            if (this.leases.get(id) === lease) this.leases.delete(id)
          }).catch((_error: unknown) => { /* Failed drainage retains this lease for profile cleanup. */ })
        }
      }
    }
    guest.once('destroyed', destroyed)
    const reapplyViewport = (): void => {
      const viewport = bound?.lease.presentation
      if (viewport === undefined || !usable()) return
      void viewport.reapply().catch((error: unknown) => {
        if (!usable()) return
        console.error('Desktop browser viewport reapplication failed', error)
        invalidate()
        close()
      })
    }
    guest.on('dom-ready', reapplyViewport)
    guest.on('did-navigate', reapplyViewport)
    guest.on('render-process-gone', () => { invalidate(); close() })
    const humanInputAllowed = (): boolean => bound === undefined || bound.lease.profile === undefined
      || this.websiteNavigation?.(owner, bound.id) !== false
    const rememberPopupGesture = (): void => {
      if (bound !== undefined && usable() && this.permitsWebsiteAction(bound.id, bound.lease)) {
        bound.lease.popupGestureAt = performance.now()
      }
    }
    guest.on('before-input-event', (event, key) => {
      if (!humanInputAllowed()) event.preventDefault()
      else if (key.type === 'keyDown' && !key.isAutoRepeat && (key.key === 'Enter' || key.key === ' ')) rememberPopupGesture()
    })
    guest.on('before-mouse-event', (event, mouse) => {
      if (!humanInputAllowed()) event.preventDefault()
      else if (mouse.type === 'mouseDown' && mouse.button === 'left') rememberPopupGesture()
    })
    if (this.websiteActions !== undefined) {
      guest.on('did-start-navigation', (event) => {
        if (bound !== undefined && event.isMainFrame && !event.isSameDocument) delete bound.lease.popupGestureAt
      })
    }
    guest.on('did-create-window', (popup) => {
      const actions = this.websiteActions
      if (actions === undefined || bound === undefined || !usable() || !this.permitsWebsiteAction(bound.id, bound.lease)
        || !this.allowedNavigation(guest.getURL()) || popup.webContents.session !== guest.session) {
        popup.destroy()
        return
      }
      const { id, lease } = bound
      const childId = popup.webContents.id
      this.websitePopups.set(childId, { id, lease, window: popup })
      popup.once('closed', () => { this.websitePopups.delete(childId) })
      bindWebsitePopup(popup, address => this.permitsWebsiteAction(id, lease)
        && (address === 'about:blank' || this.allowedLeaseNavigation(id, lease, address)), actions.popupTitle,
      new URL(guest.getURL()).origin)
    })
    guest.setWindowOpenHandler(({ url, disposition, postBody }) => {
      const actions = this.websiteActions
      if (actions !== undefined && disposition === 'new-window') {
        if (!usable() || bound === undefined || !this.permitsWebsiteAction(bound.id, bound.lease)
          || (!this.allowedNavigation(url) && url !== 'about:blank')
          || performance.now() - (bound.lease.popupGestureAt ?? -Infinity) > POPUP_GESTURE_MS
          || !this.allowedNavigation(guest.getURL())) return { action: 'deny' }
        const openerOrigin = new URL(guest.getURL()).origin
        delete bound.lease.popupGestureAt
        return { action: 'allow', overrideBrowserWindowOptions: websitePopupOptions(guest.session, actions.popupTitle(openerOrigin)) }
      }
      if (usable() && bound !== undefined && postBody === undefined && this.allowedNavigation(url)
        && (bound.lease.profile === undefined || this.websiteNavigation?.(owner, bound.id) !== false)) {
        const request: DesktopBrowserOpenRequest = { lease: bound.id, url: new URL(url).href }
        owner.send(DESKTOP_IPC.browserOpenRequested, request)
      }
      return { action: 'deny' }
    })
    const navigationAllowed = (url: string): boolean => {
      if (closing) return false
      if (bound !== undefined) return (!bootstrapFinished && url === `about:blank#${bound.id}`)
        || (usable() && this.allowedLeaseNavigation(bound.id, bound.lease, url))
      return url === 'about:blank' || this.bootstrapLease(owner, guest, url) !== undefined
    }
    const releaseCertificates = bindBrowserCertificateErrors(guest, owner,
      url => bound !== undefined && usable() && bound.lease.certificateOrigin !== undefined
        && new URL(url).origin === bound.lease.certificateOrigin && this.allowedLeaseNavigation(bound.id, bound.lease, url),
      this.confirmCertificate)
    guest.on('will-frame-navigate', (event) => {
      if (event.isMainFrame && !navigationAllowed(event.url)) { event.preventDefault(); if (bound === undefined) close() }
    })
    guest.on('will-redirect', (event, url, _inPlace, mainFrame) => {
      if (mainFrame && !navigationAllowed(url)) { event.preventDefault(); if (bound === undefined) close() }
    })
    guest.on('will-attach-webview', (event) => { event.preventDefault() })
    guest.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
    const identify = (url: string): void => {
      if (bootstrapFinished || guest.isDestroyed()) return
      if (url === '' || url === 'about:blank') return
      const match = this.bootstrapLease(owner, guest, url)
      if (match === undefined) { close(); return }
      bound = match
      native.bound = true
      match.lease.guest = guest
      match.lease.releaseCertificates = () => { releaseCertificates() }
      match.lease.closeGuest = () => { closeIssued = false; requestClose() }
      stopBootstrap()
      match.lease.resolveAttachment?.(guest)
      match.lease.resolveAttachment = undefined
      if (!usable()) { if (match.lease.release === undefined) close(); return }
      if (process.platform === 'win32' && this.websiteActions !== undefined
        && match.lease.profile === undefined && match.lease.privateBrowsing !== true) {
        guest.on('did-start-navigation', (event) => { if (event.isMainFrame && !event.isSameDocument) faviconRequest?.abort() })
        guest.on('page-favicon-updated', (_event, icons) => {
          if (!usable()) return
          const address = guest.getURL()
          if (!this.allowedNavigation(address)) return
          faviconRequest?.abort()
          const request = new AbortController()
          faviconRequest = request
          void readBrowserFavicon(guest.session, new URL(address).origin, icons, request.signal).then((icon) => {
            if (icon === undefined || request.signal.aborted || !usable() || guest.getURL() !== address) return
            owner.send(DESKTOP_IPC.browserFavicon, match.id, address, icon)
          }).catch((_error: unknown) => { /* A disposed tab cannot receive an icon. */ })
        })
      }
      let disposeInput: () => void
      try { disposeInput = attachInput(guest, match.id) }
      catch (_error: unknown) { invalidate(); close(); return }
      if (usable()) match.lease.releaseInput = disposeInput
      else this.disposeInput(disposeInput)
    }
    function onStart(event: { isMainFrame: boolean; url: string }): void {
      if (event.isMainFrame) identify(event.url)
    }
    function onCommit(_event: ElectronEvent, url: string): void { identify(url) }
    function onFragment(_event: ElectronEvent, url: string, mainFrame: boolean): void {
      if (mainFrame) identify(url)
    }
    guest.on('did-start-navigation', onStart)
    guest.on('did-navigate', onCommit)
    guest.on('did-navigate-in-page', onFragment)
    if (guest.isDestroyed()) { destroyed(); return }
    native.session = guest.session
    if (owner.isDestroyed()) { close(); return }
    let url: string
    try { url = guest.getURL() }
    catch (_error: unknown) { close(); return }
    identify(url)
  }

  private bootstrapLease(owner: WebContents, guest: WebContents, url: string):
    { id: DesktopBrowserLeaseId; lease: GuestLease } | undefined {
    if (!url.startsWith('about:blank#')) return undefined
    const id = url.slice('about:blank#'.length) as DesktopBrowserLeaseId
    const lease = this.leases.get(id)
    if (lease === undefined || lease.owner !== owner || !lease.attached || lease.guest !== undefined
      || guest.hostWebContents !== owner || guest.session !== session.fromPartition(lease.partition)) return undefined
    return { id, lease }
  }

  private releaseInput(lease: GuestLease): void {
    const dispose = lease.releaseInput
    lease.releaseInput = undefined
    this.disposeInput(dispose)
  }

  private disposeInput(dispose: (() => void) | undefined): void {
    try { dispose?.() }
    catch (_error: unknown) { /* Revoked input cannot prevent physical guest drainage. */ }
  }

  private async drainNativeGuests(natives: readonly NativeGuestDrain[]): Promise<void> {
    if (natives.length === 0) return
    for (const native of natives) native.close(true)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([Promise.all(natives.map(native => native.settled)), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new Error('Desktop website native guest drainage did not finish')) }, 5_000)
      })])
    } finally { clearTimeout(timer) }
  }

  private invalidate(id: DesktopBrowserLeaseId, lease: GuestLease): void {
    if (lease.invalidated) return
    lease.invalidated = true
    this.closeWebsitePopups(lease.owner, id)
    lease.releaseCertificates?.()
    delete lease.releaseCertificates
    const settlements: Promise<void>[] = []
    // Publish shared settlement before listeners can reenter release or destruction.
    lease.invalidation = Promise.resolve().then(async () => {
      const outcomes = await Promise.allSettled(settlements)
      const failures = outcomes.filter(outcome => outcome.status === 'rejected').map((outcome): unknown => outcome.reason)
      if (failures.length > 0) throw new AggregateError(failures, 'Website guest authority drainage failed')
    })
    void lease.invalidation.catch((_error: unknown) => { /* Release/profile cleanup observes the retained failure. */ })
    for (const listener of this.invalidationListeners) {
      try { settlements.push(Promise.resolve(listener(lease.owner, id))) }
      catch (error) { settlements.push(Promise.reject(new AggregateError([error], 'Website authority invalidation failed'))) }
    }
  }

  private reacquireForAddress(id: DesktopBrowserLeaseId, lease: GuestLease, url: string, method: string): boolean {
    if (lease.profile !== undefined || localBrowserDeviceOrigin(url) === lease.certificateOrigin) return false
    if (method === 'GET' && !lease.invalidated && lease.release === undefined && this.leases.get(id) === lease
      && !lease.owner.isDestroyed() && lease.guest !== undefined && !lease.guest.isDestroyed()
      && Buffer.byteLength(url, 'utf8') <= 4096 && this.allowedNavigation(url)) {
      lease.owner.send(DESKTOP_IPC.browserReacquireRequested,
        { lease: id, url, revision: lease.navigationRevision } satisfies DesktopBrowserReacquireRequest)
    }
    return true
  }

  private acquireIsolated(owner: WebContents, certificateOrigin: string | undefined, profile?: DesktopWebsiteProfileId,
    defaults?: DesktopBrowserDefaults, privateBrowsing = false): DesktopBrowserReservation {
    const partition = `dsh-sidebar-local-${randomUUID()}`
    const lease = randomUUID() as DesktopBrowserLeaseId
    const entry: GuestLease = { owner, partition, ...(certificateOrigin === undefined ? {} : { certificateOrigin }),
      ...(profile === undefined ? {} : { profile }), ...(privateBrowsing ? { privateBrowsing: true } : {}),
      attached: false, invalidated: false, navigationRevision: 0, ...(defaults === undefined ? {} : { defaults }) }
    this.leases.set(lease, entry)
    this.configureSession(session.fromPartition(partition), entry)
    return { lease, partition }
  }

  private allowedLeaseNavigation(id: DesktopBrowserLeaseId, lease: GuestLease, url: string): boolean {
    if (!this.allowedNavigation(url)) return false
    if (lease.profile === undefined) return true
    return (lease.certificateOrigin === undefined || new URL(url).origin === lease.certificateOrigin)
      && this.websiteNavigation?.(lease.owner, id, url) !== false
  }

  private permitsWebsiteAction(id: DesktopBrowserLeaseId, lease: GuestLease): boolean {
    return this.websiteActions !== undefined && this.leases.get(id) === lease
      && !lease.invalidated && lease.release === undefined && lease.certificateOrigin === undefined
      && !lease.owner.isDestroyed() && lease.guest !== undefined && !lease.guest.isDestroyed()
      && (lease.profile === undefined || this.websiteNavigation?.(lease.owner, id) !== false)
      && this.websiteActions.canAct(lease.owner, id)
  }

  private configureSession(browserSession: Session, isolated?: GuestLease): void {
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setDevicePermissionHandler(() => false)
    browserSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
    browserSession.on('will-download', (event, item, source) => {
      const actions = this.websiteActions
      const popup = this.websitePopups.get(source?.id)
      const origin = popup === undefined ? [...this.leases].find(([, lease]) => lease.guest === source && source !== undefined)
        : [popup.id, popup.lease] as const
      if (actions === undefined || origin === undefined || source === undefined || source.isDestroyed()
        || source.session !== browserSession || !item.hasUserGesture() || !this.permitsWebsiteAction(...origin)) {
        event.preventDefault()
        return
      }
      const [id, lease] = origin
      const chain = item.getURLChain()
      if (chain.length === 0 || !chain.every(address => this.allowedLeaseNavigation(id, lease, address)
        || (address.startsWith('blob:') && this.allowedNavigation(source.getURL()) && URL.canParse(address)
          && new URL(address).origin === new URL(source.getURL()).origin))) {
        event.preventDefault()
        return
      }
      const failed = (): void => { actions.downloadFailed(lease.owner) }
      try { saveWebsiteDownload(item, failed) }
      catch (_error: unknown) { event.preventDefault(); failed() }
    })
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url)
      const network = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
      let cancel = network
        ? url.username !== '' || url.password !== '' || this.isApplicationHost(url)
        : !['about:', 'data:', 'blob:'].includes(url.protocol)
      if (url.protocol === 'devtools:' && url.host === 'devtools' && url.pathname.startsWith('/bundled/')) {
        cancel = ![...this.leases.values()].some(lease => !lease.invalidated && lease.release === undefined
          && lease.devToolsFrontend?.id === details.webContentsId && lease.devToolsRequested === true)
      }
      if (isolated !== undefined && (isolated.invalidated || isolated.release !== undefined)) cancel = true
      const popup = this.websitePopups.get(details.webContentsId ?? -1)
      if (!cancel && popup !== undefined) {
        cancel = !this.permitsWebsiteAction(popup.id, popup.lease)
          || (details.resourceType === 'mainFrame' && details.url !== 'about:blank'
            && !this.allowedLeaseNavigation(popup.id, popup.lease, details.url))
      }
      if (!cancel && network && details.resourceType === 'mainFrame') {
        const match = [...this.leases].find(([, lease]) => lease.guest?.id === details.webContentsId)
        if (match !== undefined) {
          cancel = !this.allowedLeaseNavigation(match[0], match[1], details.url)
            || this.reacquireForAddress(match[0], match[1], details.url, details.method)
        }
      }
      if (!cancel && network && isolated?.certificateOrigin !== undefined) {
        const tlsAddress = new URL(details.url)
        if (['http:', 'ws:', 'wss:'].includes(tlsAddress.protocol)) tlsAddress.protocol = 'https:'
        const device = localBrowserDeviceOrigin(tlsAddress.href)
        if (device !== undefined && (device !== isolated.certificateOrigin || !['https:', 'wss:'].includes(url.protocol))) cancel = true
        if (isolated.profile !== undefined && details.resourceType === 'mainFrame' && url.origin !== isolated.certificateOrigin) cancel = true
      }
      callback({ cancel })
    })
  }

  private allowedNavigation(value: string): boolean {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && url.username === '' && url.password === ''
      && !this.isApplicationHost(url)
  }

  private isApplicationHost(url: URL): boolean {
    const value = this.hostUrl()
    if (value === undefined) return false
    const host = new URL(value)
    return url.port === host.port
      && (url.hostname === host.hostname || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  }
}

/** Type-only Electron bridge declarations shared by the desktop shell and browser provider. */
import type { Branded, BrandedNumber } from '@deepseek-ai/dsh-brand'

/** Carries the WorkspaceId brand across the native bridge. */
export type BrowserProjectId = Branded<'WorkspaceId'>

/** Main-owned preference operations for agent use of the built-in Browser. */
export interface BrowserProjectAccessBridge {
  /** @returns projects with native agent browser access turned off. */
  list(): Promise<readonly BrowserProjectId[]>
  /** @param projectId - target project. @param enabled - desired access.
   * @returns the committed list of disabled projects.
   */
  set(projectId: BrowserProjectId, enabled: boolean): Promise<readonly BrowserProjectId[]>
}

/** Main-issued identity of one guest reservation. */
export type DesktopBrowserLeaseId = Branded<'DesktopBrowserLeaseId'>

/** Main-issued identity of a persistent website/account profile. */
export type DesktopWebsiteProfileId = Branded<'DesktopWebsiteProfileId'>

/** Host-created domain request identity; transport correlation numbers never confer authority. */
export type DesktopWebsiteRequestId = Branded<'DesktopWebsiteRequestId'>

/** Main-created logical visibility occurrence; reopening never restores an old grant. */
export type DesktopWebsiteVisibilityId = Branded<'DesktopWebsiteVisibilityId'>

/** Saved access choice for a website/account, independent of filesystem permissions. */
export type DesktopWebsiteAccess = 'automatic' | 'ask' | 'disabled'

/** Human-entered login delivered only to the private native profile bridge. */
export interface DesktopWebsiteSavedLogin {
  readonly username: string
  readonly password: string
}

/** Exact native generation, logical visibility occurrence and guest lease; preparation grants no observation. */
export interface DesktopWebsiteRequestReceipt {
  readonly requestId: DesktopWebsiteRequestId
  readonly epoch: number
  readonly visibility: DesktopWebsiteVisibilityId
  readonly lease: DesktopBrowserLeaseId
}

/** Renderer association of an already captured Host request with the initiating Session's native guest. */
export interface DesktopWebsiteRequestPreparation {
  readonly requestId: DesktopWebsiteRequestId
  readonly sessionId: Branded<'SessionId'>
  readonly lease: DesktopBrowserLeaseId
}

/** Human-only, request-specific native controls; no operation accepts a profile-wide grant. */
export interface DesktopWebsiteRequestsBridge {
  /** @param listener - captured Host request that needs its saved-account tab. @returns unsubscribe callback. */
  onPrepared(this: void, listener: (request: DesktopWebsiteHostSnapshot) => void): () => void
  /**
   * @param sessionId - initiating Session, never the globally selected Session.
   * @returns captured requests without login data or native objects.
   */
  list(this: void, sessionId: Branded<'SessionId'>): Promise<readonly DesktopWebsiteHostSnapshot[]>
  /** @param input - exact Session/request/lease association. @returns acknowledged native receipt; no access is granted. */
  prepare(this: void, input: DesktopWebsiteRequestPreparation): Promise<DesktopWebsiteRequestReceipt>
  /**
   * @param requestId - prepared request.
   * @param visible - committed logical tab visibility.
   * @returns fresh occurrence, or undefined after revocation.
   */
  visible(this: void, requestId: DesktopWebsiteRequestId, visible: boolean): Promise<DesktopWebsiteRequestReceipt | undefined>
  /** @param receipt - current visible occurrence. @returns after native acknowledgement; grants nothing. */
  acknowledge(this: void, receipt: DesktopWebsiteRequestReceipt): Promise<void>
  /**
   * @param receipt - exact acknowledged request from the explicit human action.
   * @returns committed receipt; stale or lost authority rejects.
   */
  resume(this: void, receipt: DesktopWebsiteRequestReceipt): Promise<DesktopWebsiteRequestReceipt>
  /** @param requestId - exact request being taken over. @returns after synchronous revocation and drainage. */
  takeover(this: void, requestId: DesktopWebsiteRequestId): Promise<void>
  /** @param listener - process-local request-state invalidation. @returns registration disposer. */
  onChanged(this: void, listener: () => void): () => void
}

/** Non-secret saved pairing sent only over the private Main/Host channel. */
export interface DesktopWebsiteHostProfile {
  readonly id: DesktopWebsiteProfileId
  readonly name: string
  readonly accountLabel: string
  readonly url: string
  readonly access: DesktopWebsiteAccess
  readonly serverName: string
  readonly mcpBinding: { readonly identity: string; readonly endpoint: string }
}

/** Private process control operations; validation alone never grants website access. */
export type DesktopWebsiteHostCommand =
  | { readonly action: 'sync'; readonly profiles: readonly DesktopWebsiteHostProfile[] }
  | { readonly action: 'validate'; readonly id: DesktopWebsiteRequestId; readonly epoch: number }
  | { readonly action: 'commit'; readonly id: DesktopWebsiteRequestId; readonly epoch: number }
  | { readonly action: 'revoke'; readonly id: DesktopWebsiteRequestId }
  | { readonly action: 'drain'; readonly id: DesktopWebsiteRequestId }
  | { readonly action: 'remove'; readonly id: DesktopWebsiteRequestId }

/** Process-local authority snapshot; no Agent objects, cancellation handles or login data cross IPC. */
export interface DesktopWebsiteHostSnapshot {
  readonly id: DesktopWebsiteRequestId
  readonly profile: DesktopWebsiteProfileId
  readonly sessionId: Branded<'SessionId'>
  readonly epoch: number
  readonly status: 'pending' | 'granted' | 'revoked'
  /** Present only after the original owner ends; reversible hide/Takeover revocation omits it. */
  readonly terminal?: true
}

/** Host-minted monotonic positive safe integer, used only for private operation correlation. */
export type DesktopWebsiteOperationId = BrandedNumber<'DesktopWebsiteOperationId'>

/** Bounded observation of the exact approved guest; origin omits credentials, path, query and fragment. */
export interface DesktopWebsitePageInfo {
  readonly origin: string
  readonly title: string
  readonly titleTruncated: boolean
}

/** Explicit bounded operations on one approved guest; Host supplies one-call fallback/action consent. */
export type DesktopWebsiteBrowserOperation =
  | { readonly kind: 'dom-read'; readonly selector: string; readonly maxElements: number; readonly maxTextChars: number }
  | { readonly kind: 'click'; readonly selector: string }
  | { readonly kind: 'fill'; readonly selector: string; readonly text: string }
  | { readonly kind: 'navigate'; readonly url: string }
  /** Reserved wire tag; Main rejects it before observing or executing page code. */
  | { readonly kind: 'evaluate'; readonly code: string }
  | { readonly kind: 'screenshot'; readonly clip: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } }

/** Bounded JSON page observations; no native objects or accessors cross the private process channel. */
export type DesktopWebsiteBrowserJson =
  | null | boolean | number | string | DesktopWebsiteBrowserJson[] | { [key: string]: DesktopWebsiteBrowserJson }

/** Screenshot bytes are private transport data, never a tool JSON value or a renderer bridge response. */
export type DesktopWebsiteBrowserResult =
  | { readonly kind: 'json'; readonly value: DesktopWebsiteBrowserJson }
  | { readonly kind: 'screenshot'; readonly png: string; readonly width: number; readonly height: number }

/** Private Host-to-Main operation packets; no operation is exposed through the renderer bridge. */
export type DesktopWebsiteOperationCommand =
  | { readonly type: 'website-operation'; readonly operationId: DesktopWebsiteOperationId; readonly snapshot: DesktopWebsiteHostSnapshot; readonly operation: 'page-info' | DesktopWebsiteBrowserOperation }
  | { readonly type: 'website-operation-cancel'; readonly operationId: DesktopWebsiteOperationId }

/** Main emits exactly one terminal answer after native settlement; errors never include guest data. */
export type DesktopWebsiteOperationResponse =
  | { readonly type: 'website-operation-result'; readonly operationId: DesktopWebsiteOperationId; readonly snapshot: DesktopWebsiteHostSnapshot; readonly outcome: 'success'; readonly value: DesktopWebsitePageInfo | DesktopWebsiteBrowserResult }
  | { readonly type: 'website-operation-result'; readonly operationId: DesktopWebsiteOperationId; readonly snapshot: DesktopWebsiteHostSnapshot; readonly outcome: 'rejected' }

/** Saved-profile list status: `agent` projects an account reservation, not permission for a page; cleanup blocks Resume. */
export type DesktopWebsiteControl = 'human' | 'agent' | 'clearing' | 'cleanup-failed'

/** Non-secret website/account association and current main-process control state. */
export interface DesktopWebsiteProfile {
  readonly id: DesktopWebsiteProfileId
  readonly name: string
  readonly accountLabel: string
  readonly url: string
  readonly mcpServerName: string
  readonly control: DesktopWebsiteControl
  readonly access: DesktopWebsiteAccess
  readonly hasSavedLogin: boolean
}

/** Non-secret profile failure categories translated by the Browser UI. */
export type DesktopWebsiteProfileFailureReason = 'invalid-name' | 'invalid-account-label' | 'invalid-url' | 'unsafe-url'
  | 'invalid-mcp-name' | 'mcp-unavailable' | 'host-unavailable' | 'cancelled' | 'profile-limit' | 'pairing-changed'
  | 'save-failed' | 'session-import-empty' | 'session-import-failed' | 'session-import-site' | 'session-import-protection'
  | 'session-import-source' | 'session-import-target' | 'unknown'

/** Browsers supported by the native, site-scoped sign-in importer. */
export type DesktopWebsiteSessionImportSource = 'firefox' | 'zen' | 'helium'

/** Main-issued identity for a detected, local sign-in source. */
export type DesktopWebsiteSignInSourceId = Branded<'DesktopWebsiteSignInSourceId'>

/** Display data for a detected browser profile. Local paths and credentials stay in Main. */
export interface DesktopWebsiteSignInSource {
  readonly id: DesktopWebsiteSignInSourceId
  readonly browser: DesktopWebsiteSessionImportSource
  readonly name: string
}

/** Import one website into a new personal profile or an existing saved profile. */
export type DesktopWebsiteSignInDestination =
  | { readonly kind: 'new'; readonly name: string; readonly url: string }
  | { readonly kind: 'existing'; readonly id: DesktopWebsiteProfileId; readonly url: string }

/** Windows-only discovery and explicitly confirmed sign-in migration. */
export interface DesktopWebsiteSignInImport {
  /** @returns installed browser profile labels and opaque IDs. */
  discover(this: void): Promise<readonly DesktopWebsiteSignInSource[]>
  /** @param source - a detected profile. @param destination - approved website and destination.
   * @returns saved profile after native confirmation and cookie installation. */
  save(this: void, source: DesktopWebsiteSignInSourceId, destination: DesktopWebsiteSignInDestination): Promise<DesktopWebsiteProfile>
}

/** Browser profile fields. Empty MCP name creates a personal profile with an optional landing address. */
export interface DesktopWebsiteProfileInput {
  readonly name: string
  readonly accountLabel: string
  readonly url: string
  readonly mcpServerName: string
  /** Omitted legacy inputs keep interactive access. */
  readonly access?: DesktopWebsiteAccess
}

/** User-only profile operations, never exposed through an agent's browser transport. */
export interface DesktopWebsiteProfilesBridge {
  /** Native sign-in sources supported on this platform. */
  readonly sessionImportSources?: readonly DesktopWebsiteSessionImportSource[]
  /** Installed-profile discovery and sign-in migration on Windows. */
  readonly importSignIn?: DesktopWebsiteSignInImport
  /** @returns profiles without passwords, cookies or filesystem paths. */
  list(this: void): Promise<readonly DesktopWebsiteProfile[]>
  /** @param input - user-confirmed pairing. @param importFrom - browser for the optional native sign-in import.
   * @returns saved profile in human-control mode. */
  create(this: void, input: DesktopWebsiteProfileInput, importFrom?: DesktopWebsiteSessionImportSource): Promise<DesktopWebsiteProfile>
  /** @param profile - saved identity to retain. @param url - new landing address; Main confirms origin changes. */
  setUrl(this: void, profile: DesktopWebsiteProfileId, url: string): Promise<void>
  /** @param profile - approved profile identity. @param address - initial URL for a personal profile, if known.
   * @returns one profile guest reservation. */
  acquire(this: void, profile: DesktopWebsiteProfileId, address?: string): Promise<DesktopBrowserReservation>
  /** @param profile - account being controlled. @param control - user's takeover or explicit resume decision. */
  setControl(this: void, profile: DesktopWebsiteProfileId, control: 'human' | 'agent'): Promise<void>
  /** @param profile - saved account. @param access - remembered website access choice. */
  setAccess(this: void, profile: DesktopWebsiteProfileId, access: DesktopWebsiteAccess): Promise<void>
  /** @param profile - saved account. @param login - private login values encrypted by Main, never returned. */
  saveLogin(this: void, profile: DesktopWebsiteProfileId, login: DesktopWebsiteSavedLogin): Promise<void>
  /** @param profile - saved account whose protected login is removed without clearing browser cookies. */
  removeLogin(this: void, profile: DesktopWebsiteProfileId): Promise<void>
  /** @param profile - account whose guests are closed and authentication/storage cleared before returning. */
  signOut(this: void, profile: DesktopWebsiteProfileId): Promise<void>
  /** @param profile - account cleared before its saved association is removed; cleanup failures retain it. */
  forget(this: void, profile: DesktopWebsiteProfileId): Promise<void>
  /** @param listener - invalidation consumer. @returns unsubscribe callback. */
  onChanged(this: void, listener: () => void): () => void
}

/** A guest's approved storage partition, ephemeral unless acquired through website profiles. */
export interface DesktopBrowserReservation {
  readonly lease: DesktopBrowserLeaseId
  readonly partition: string
}

/** Main-approved request to open an HTTP(S) page from an existing guest. */
export interface DesktopBrowserOpenRequest {
  readonly lease: DesktopBrowserLeaseId
  readonly url: string
}

/** Main-approved GET storage transition, correlated with the latest owned navigation command. */
export interface DesktopBrowserReacquireRequest {
  readonly lease: DesktopBrowserLeaseId
  readonly url: string
  readonly revision: number
}

/** Integer layout dimensions (1–8192 CSS pixels) and native visual fit; no device identity or user-agent emulation. */
export interface BrowserViewport {
  readonly width: number
  readonly height: number
  /** Finite positive compositor fit factor, at most one; does not change layout pixels. */
  readonly scale: number
}

/** Initial native presentation of an ordinary Desktop Browser tab. */
export interface DesktopBrowserDefaults {
  readonly zoomFactor: number
  readonly appearance: 'system' | 'light' | 'dark'
}

/** Data that a human can clear in the active tab's browser partition. */
export type BrowserDataKind = 'cookies' | 'cache'

/** Human toolbar and presentation actions; Main checks the exact lease and account reservation before execution. */
export type DesktopBrowserHumanCommand = (
  | { readonly kind: 'navigate'; readonly url: string }
  | { readonly kind: 'back' }
  | { readonly kind: 'forward' }
  | { readonly kind: 'reload' }
  | { readonly kind: 'stop-loading' }
  | { readonly kind: 'hard-reload' }
  | { readonly kind: 'preview-viewport'; readonly viewport: BrowserViewport }
) & {
  /** Nonnegative safe integer; renderer commands always supply it, manual callers may omit it. */
  readonly revision?: number
}

/** Main-issued identity of a Windows SSH preview. */
export type BrowserRemotePreviewId = Branded<'BrowserRemotePreviewId'>

/** An active SSH connection to a development server with its Windows browser address. */
export interface BrowserRemotePreview {
  readonly id: BrowserRemotePreviewId
  readonly host: string
  readonly address: string
  readonly url: string
}

/** Result of opening a remote development preview. */
export type BrowserRemotePreviewResult =
  | { readonly preview: BrowserRemotePreview }
  | { readonly error: 'invalid' | 'unavailable' | 'limit' }

/** Outcome of inspecting the listening web servers on a trusted SSH host. */
export type BrowserRemoteServerDiscovery =
  | { readonly servers: readonly string[] }
  | { readonly error: 'invalid' | 'unavailable' | 'unsupported' | 'busy' }

/** Human-operated remote development previews for one Windows Desktop window. */
export interface BrowserRemotePreviews {
  /** @returns active private previews. */
  list(): Promise<readonly BrowserRemotePreview[]>
  /** @param host - SSH alias or user and host. @returns loopback HTTP listeners on the host. */
  discover(host: string): Promise<BrowserRemoteServerDiscovery>
  /** @param host - SSH alias. @param address - remote loopback HTTP address. @returns the connection outcome. */
  open(host: string, address: string): Promise<BrowserRemotePreviewResult>
  /** @param id - preview to disconnect. @returns after its streams close. */
  close(id: BrowserRemotePreviewId): Promise<void>
}

/** Origin-scoped operations; no Electron objects or arbitrary IPC cross this interface. */
export interface DesktopBrowserBridge {
  /** Private SSH previews, when supported by the Windows shell. */
  readonly remotePreviews?: BrowserRemotePreviews
  /** Installation-local access preferences, when the desktop shell provides them. */
  readonly projectAccess?: BrowserProjectAccessBridge
  /** Bind a mounted tab to its chat; null leaves a manually opened tab unclaimed. */
  bind?(lease: DesktopBrowserLeaseId, sessionId: string | null): Promise<void>
  /** Take human control or resume the tab's owning agent, draining prior actions. */
  control?(lease: DesktopBrowserLeaseId, human: boolean): Promise<void>
  /** Read native tab ownership and navigation state. */
  status?(lease: DesktopBrowserLeaseId): Promise<BrowserTabStatus>
  /** @param lease - locally controlled page. @param factor - zoom from 0.5 to 3. @returns Chromium's applied factor. */
  setZoom?(lease: DesktopBrowserLeaseId, factor: number): Promise<number>
  /** @param lease - locally controlled page. @param appearance - CSS color scheme. @returns after native acknowledgement. */
  setAppearance?(lease: DesktopBrowserLeaseId, appearance: DesktopBrowserDefaults['appearance']): Promise<void>
  /** @param lease - locally controlled page. @param kind - exact browser data to remove. @returns after removal. */
  clearData?(lease: DesktopBrowserLeaseId, kind: BrowserDataKind): Promise<void>
  /** @param lease - locally controlled ordinary page. @returns after native inspector dispatch. */
  openDevTools?(lease: DesktopBrowserLeaseId): Promise<void>
  /** @returns reachable local web server addresses for the Windows start page. */
  listLocalServers?(): Promise<readonly string[]>
  /** @param lease - attached ordinary guest. @param open - open or dock the preview. @returns after native dispatch. */
  setPopout?(lease: DesktopBrowserLeaseId, open: boolean): Promise<void>
  /** @param lease - source guest. @param listener - viewer visibility change. @returns an unsubscribe callback. */
  onPopoutChanged?(lease: DesktopBrowserLeaseId, listener: (open: boolean) => void): () => void
  /** @param lease - exact guest. @param listener - committed page address and a bounded PNG data URL.
   * @returns a subscription disposer. */
  onFavicon?(lease: DesktopBrowserLeaseId, listener: (url: string, icon: string) => void): () => void
  /** Capture the exact mounted native page for human annotations. */
  capture?(lease: DesktopBrowserLeaseId): Promise<BrowserAnnotationCapture>
  /** @param lease - exact human-controlled ordinary tab. @param url - its expected page. @returns its saved PNG. */
  saveScreenshot?(lease: DesktopBrowserLeaseId, url: string): Promise<BrowserCaptureFile>
  /** Windows file and clipboard operations for finished browser captures. */
  readonly captureFiles?: DesktopBrowserCaptureFiles
  /** Capture one bounded JPEG from the human-controlled ordinary page, fenced by its native navigation and control. */
  captureRecordingFrame?(lease: DesktopBrowserLeaseId, url: string, documentId?: BrowserRecordingDocumentId,
    indicators?: BrowserRecordingIndicators): Promise<BrowserRecordingFrame>
  /** @param lease - exact human-controlled tab. @returns Private view link, or null when Phone Connection is disabled. */
  beginRemoteShare?(lease: DesktopBrowserLeaseId): Promise<BrowserRemoteShare | null>
  /** @param lease - exact human-controlled tab. @returns Share receipt, or null without a paired Android phone. */
  beginPhoneShare?(lease: DesktopBrowserLeaseId): Promise<BrowserPhoneShare | null>
  /** @param lease - exact tab. @param url - receipt of the share to end. */
  endRemoteShare?(lease: DesktopBrowserLeaseId, url: string): Promise<void>
  /** @param url - exact share receipt. @param listener - called when its viewer stops the share. @returns Unsubscribe callback. */
  onRemoteShareEnded?(url: string, listener: () => void): () => void
  /** Pick one element at viewport coordinates for human feedback. */
  pick?(lease: DesktopBrowserLeaseId, point: { readonly x: number; readonly y: number }): Promise<BrowserPickedElement | null>
  /** Subscribe to agent requests to mount a new browser tab. */
  onAgentOpen?(listener: (request: BrowserAgentOpenRequest) => void): () => void
  /** Complete a pending agent opening only after native attachment and ownership binding. */
  completeOpen?(requestId: string, lease: DesktopBrowserLeaseId): Promise<void>
  /** Observe native control changes. */
  onControlChanged?(listener: () => void): () => void
  readonly profiles: DesktopWebsiteProfilesBridge
  readonly requests: DesktopWebsiteRequestsBridge
  /**
   * @param workspace - resolved storage account.
   * @param addressHint - latest pending address; Main alone selects the guest's storage Session.
   * @param defaults - initial zoom and color scheme for an ordinary Browser tab.
   * @param incognito - use memory-only storage dedicated to the guest.
   * @returns one approved guest reservation.
   */
  acquire(workspace: string, addressHint?: string, defaults?: DesktopBrowserDefaults, incognito?: true): Promise<DesktopBrowserReservation>
  /**
   * @param lease - exact native guest.
   * @param command - Human action, including a deferred load.
   * @returns after dispatch or load settlement; reserved accounts reject.
   */
  command(lease: DesktopBrowserLeaseId, command: DesktopBrowserHumanCommand): Promise<void>
  /** @param lease - the caller's reservation. @returns after its guest has been destroyed. */
  release(lease: DesktopBrowserLeaseId): Promise<void>
  /** @param lease - originating guest. @param listener - approved URL consumer. @returns unsubscribe callback. */
  onOpenRequested(lease: DesktopBrowserLeaseId, listener: (url: string) => void): () => void
  /**
   * @param lease - exact ordinary guest requiring a storage Session transition.
   * @param listener - Main-approved GET address and owned command revision; never a POST replay.
   * Consumers ignore superseded revisions before replacement.
   * @returns unsubscribe callback; saved-profile guests do not request replacement.
   */
  onReacquireRequested(lease: DesktopBrowserLeaseId, listener: (url: string, revision: number) => void): () => void
}

/** Native screenshot supplied to a human annotation surface. */
export interface BrowserAnnotationCapture {
  readonly png: string
  readonly width: number
  readonly height: number
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly url: string
  readonly title: string
}

/** One attached recording document and human control generation. */
export type BrowserRecordingDocumentId = Branded<'BrowserRecordingDocumentId'>

/** Local receipt for a file created by the application. */
export type BrowserCaptureFileId = Branded<'BrowserCaptureFileId'>

/** A saved PNG or WebM. The path stays in the native process. */
export interface BrowserCaptureFile {
  readonly id: BrowserCaptureFileId
  readonly kind: 'screenshot' | 'recording'
}

/** Native actions available for a saved browser capture. */
export type BrowserCaptureFileAction = 'copy-image' | 'copy-path' | 'reveal'

/** Windows operations for completed browser recordings and capture files. */
export interface DesktopBrowserCaptureFiles {
  /** @param bytes - WebM video within the recording cap. @returns the saved file receipt. */
  saveRecording(bytes: Uint8Array): Promise<BrowserCaptureFile>
  /** @param id - exact saved capture. @param action - clipboard or Explorer operation. @returns after dispatch. */
  act(id: BrowserCaptureFileId, action: BrowserCaptureFileAction): Promise<void>
}

/** Optional local recording indicators, requested independently of the frame rate. */
export interface BrowserRecordingIndicators {
  readonly clicks: boolean
  readonly keys: boolean
}

/** Bounded JPEG from the exact human-controlled document. */
export interface BrowserRecordingFrame {
  readonly documentId: BrowserRecordingDocumentId
  readonly jpeg: string
  /** Recent human input. Click coordinates are fractions of the captured viewport. Printable keys are masked. */
  readonly marks?: {
    readonly click?: { readonly x: number; readonly y: number }
    readonly key?: string
  }
}

/** An expiring view link that requires the existing private Web sign-in. */
export interface BrowserRemoteShare {
  readonly url: string
  readonly expiresAt: number
}

/** A live share in the paired Android app, identified only within the Desktop renderer. */
export interface BrowserPhoneShare {
  readonly receipt: BrowserPhoneShareReceipt
  readonly expiresAt: number
}

/** Exact Desktop receipt for an active browser share with paired phones. */
export type BrowserPhoneShareReceipt = Branded<'BrowserPhoneShareReceipt'>

/** Bounded element context selected by the human. */
export interface BrowserPickedElement {
  readonly selector: string
  readonly tagName: string
  readonly text: string
  /** Development metadata reported by the visited page. */
  readonly component?: {
    readonly name?: string
    readonly source?: { readonly file: string; readonly line: number; readonly column?: number }
  }
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
}

/** Non-secret native tab state, with chat ownership independent from human control. */
export interface BrowserTabStatus {
  readonly tabId: DesktopBrowserLeaseId
  readonly sessionId: string | null
  readonly humanControl: boolean
  readonly generation: number
  readonly url: string
  readonly title: string
  readonly loading: boolean
}

/** Private request to mount an agent-opened page in its owning chat. */
export interface BrowserAgentOpenRequest {
  readonly requestId: string
  readonly sessionId: string
  readonly url: string
  readonly profileId?: DesktopWebsiteProfileId
}

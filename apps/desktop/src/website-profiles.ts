/** Main-owned website/account metadata and revocable permission to observe a logged-in page. */
import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { WebsiteProfileError } from './website-profile-errors.ts'
import type {
  DesktopWebsiteAccess, DesktopWebsiteControl, DesktopWebsiteHostProfile, DesktopWebsiteProfile, DesktopWebsiteProfileId,
  DesktopWebsiteProfileInput,
} from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
interface WebsiteProfileCredentials {
  has(profile: DesktopWebsiteProfileId): Promise<boolean>
  save(profile: DesktopWebsiteProfileId, login: unknown): Promise<void>
  remove(profile: DesktopWebsiteProfileId): Promise<void>
}

/** Current MCP endpoint binding; authentication values are never returned to the shell. */
export interface DesktopWebsiteMcpBinding {
  readonly identity: string
  readonly endpoint: string
}

/** Trusted Host inspection and the human's native endpoint/site/account approval. */
export interface DesktopWebsitePairing {
  /** @param serverName - configured namespace. @returns current endpoint/project identity, without authentication values. */
  inspect(serverName: string): Promise<DesktopWebsiteMcpBinding>
  /** @param input - canonical human-entered pairing. @param binding - trusted configured endpoint. */
  confirm(input: DesktopWebsiteProfileInput, binding: DesktopWebsiteMcpBinding): Promise<void>
  /** @param inventory - complete approved inventory before a newly saved account is published or acquired. */
  enroll(inventory: readonly DesktopWebsiteHostProfile[]): Promise<void>
}

/** Saved non-secret account identities used for request admission and cleanup. */
export interface DesktopWebsiteAccount extends Pick<DesktopWebsiteProfileInput, 'url' | 'mcpServerName'> {
  readonly profile: DesktopWebsiteProfileId
  readonly mcpBinding: DesktopWebsiteMcpBinding
}

/** @param account - saved website and MCP pairing. @returns conservative shared-account identities for admission and revocation. */
export function websiteAccountKeys(account: Omit<DesktopWebsiteAccount, 'profile'>): readonly string[] {
  return [...new Set([`origin:${new URL(account.url).origin}`, `namespace:${account.mcpServerName}`,
    `binding:${account.mcpBinding.identity}`, `endpoint:${account.mcpBinding.endpoint}`])]
}

interface ProfileFields extends Omit<DesktopWebsiteProfileInput, 'access'> {
  readonly access: DesktopWebsiteAccess
}

interface StoredProfile extends ProfileFields {
  readonly id: DesktopWebsiteProfileId
  readonly loginConfirmed: boolean
  readonly cleanupPending: boolean
  readonly mcpBinding?: DesktopWebsiteMcpBinding
}

interface ProfileControl {
  control: DesktopWebsiteControl
  epoch: number
}

const PROFILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const INPUT_KEYS = ['name', 'accountLabel', 'url', 'mcpServerName', 'access']
const V1_STORED_KEYS = ['name', 'accountLabel', 'url', 'mcpServerName', 'id', 'loginConfirmed', 'cleanupPending', 'mcpBinding']
const V2_STORED_KEYS = [...INPUT_KEYS, 'id', 'loginConfirmed', 'cleanupPending', 'mcpBinding']
const MAX_PROFILES = 64
const MAX_FILE_BYTES = 256 * 1024

function record(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)
    || Object.keys(input).some(key => !keys.includes(key))) {
    throw new Error('Website profile contains unsupported fields')
  }
  return input as Record<string, unknown>
}

function label(input: unknown, name: 'name' | 'account label', required: boolean): string {
  if (typeof input !== 'string' || input.length > 120 || /[\x00-\x1f\x7f]/.test(input)) {
    throw new WebsiteProfileError(name === 'name' ? 'invalid-name' : 'invalid-account-label', `Website profile ${name} must be a short label`)
  }
  const trimmed = input.trim()
  if (required && trimmed.length === 0) throw new WebsiteProfileError('invalid-name', `Website profile ${name} is required`)
  return trimmed
}

function access(input: unknown, defaultAsk = true): DesktopWebsiteAccess {
  if (input === undefined && defaultAsk) return 'ask'
  if (input !== 'automatic' && input !== 'ask' && input !== 'disabled') throw new Error('Website profile access is invalid')
  return input
}

function pairingFields(input: Record<string, unknown>): ProfileFields {
  const name = label(input.name, 'name', true)
  const accountLabel = label(input.accountLabel, 'account label', false)
  const server = input.mcpServerName === undefined ? '' : input.mcpServerName
  if (typeof server !== 'string' || (server !== '' && !/^[A-Za-z0-9_-]{1,32}$/.test(server))) {
    throw new WebsiteProfileError('invalid-mcp-name', 'Website profile MCP server name is invalid')
  }
  const requestedAccess = access(input.access)
  const fields = { name, accountLabel, mcpServerName: server, access: server === '' ? 'disabled' as const : requestedAccess }
  if (input.url === '' && server === '') return { ...fields, url: '' }
  if (typeof input.url !== 'string' || input.url.length > 2048 || !URL.canParse(input.url)) {
    throw new WebsiteProfileError('invalid-url', 'Website profile requires an HTTP(S) website address')
  }
  const url = new URL(input.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new WebsiteProfileError('unsafe-url', 'Website profile address cannot contain credentials, query parameters or fragments')
  }
  return { ...fields, url: url.href }
}

/** @param input - untrusted IPC or file identity. @returns a validated main-issued profile ID. */
export function parseWebsiteProfileId(input: unknown): DesktopWebsiteProfileId {
  if (typeof input !== 'string' || !PROFILE_ID.test(input)) throw new Error('Website profile identity is invalid')
  return input as DesktopWebsiteProfileId
}

function storedProfile(input: unknown, version: 1 | 2 | 3): StoredProfile {
  const fields = record(input, version === 1 ? V1_STORED_KEYS : V2_STORED_KEYS)
  if (typeof fields.loginConfirmed !== 'boolean') throw new Error('Website profile login confirmation is invalid')
  if (typeof fields.cleanupPending !== 'boolean') throw new Error('Website profile cleanup state is invalid')
  const parsed = { ...pairingFields(version === 1 ? { ...fields, access: 'ask' } : fields), id: parseWebsiteProfileId(fields.id),
    loginConfirmed: fields.loginConfirmed, cleanupPending: fields.cleanupPending }
  if (version === 3 && fields.mcpServerName === '' && fields.mcpBinding === undefined
    && fields.access === 'disabled' && !fields.loginConfirmed) return parsed
  if (parsed.mcpServerName === '') throw new Error('Website MCP endpoint binding is invalid')
  const binding = record(fields.mcpBinding, ['identity', 'endpoint'])
  if (typeof binding.identity !== 'string' || !/^[0-9a-f]{64}$/.test(binding.identity)
    || typeof binding.endpoint !== 'string' || binding.endpoint.length === 0 || binding.endpoint.length > 2048
    || /[\x00-\x1f\x7f]/.test(binding.endpoint)) throw new Error('Website MCP endpoint binding is invalid')
  return { ...parsed, mcpBinding: { identity: binding.identity, endpoint: binding.endpoint } }
}

function storedProfiles(text: string): StoredProfile[] {
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new Error('Website profile file exceeds its size limit')
  const document = record(JSON.parse(text), ['version', 'profiles'])
  const { version } = document
  if ((version !== 1 && version !== 2 && version !== 3)
    || !Array.isArray(document.profiles) || document.profiles.length > MAX_PROFILES) {
    throw new Error('Website profile file has an unsupported version or profile list')
  }
  const profiles = document.profiles.map(profile => storedProfile(profile, version))
  if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error('Website profile identities are duplicated')
  return profiles
}

/** Persists associations, not passwords or cookies; Electron owns each profile's authentication storage. */
export class DesktopWebsiteProfiles {
  private profiles: readonly StoredProfile[] = []
  private loading: Promise<void> | undefined
  private queue: Promise<void> = Promise.resolve()
  private readonly controls = new Map<DesktopWebsiteProfileId, ProfileControl>()
  private readonly listeners = new Set<() => void>()
  private readonly savedLogins = new Set<DesktopWebsiteProfileId>()
  private readonly changingAccess = new Set<DesktopWebsiteProfileId>()

  /**
   * @param filename - metadata file.
   * @param clearStorage - closes profile guests and awaits authentication/storage cleanup.
   * @param pairing - configured MCP inspection and human confirmation.
   * @param drainAccount - synchronously revokes intersecting native/Host requests and joins their physical work, without retiring owners.
   */
  constructor(
    private readonly filename: string,
    private readonly clearStorage: (id: DesktopWebsiteProfileId) => Promise<void>,
    private readonly pairing: DesktopWebsitePairing,
    private readonly drainAccount: (account: DesktopWebsiteAccount) => Promise<void>,
    private readonly credentials?: WebsiteProfileCredentials,
  ) {}

  /** @returns saved associations and control state; malformed, future or unreadable files reject without replacement. */
  async list(): Promise<readonly DesktopWebsiteProfile[]> {
    await this.load()
    return this.profiles.map(profile => this.view(profile))
  }

  /** @returns the complete non-secret pairing inventory for this captured Host; no website permission is restored. */
  async hostInventory(): Promise<readonly DesktopWebsiteHostProfile[]> {
    await this.load()
    return this.hostProfiles(this.profiles)
  }

  private hostProfiles(profiles: readonly StoredProfile[]): DesktopWebsiteHostProfile[] {
    return profiles.flatMap(({ mcpBinding, id, name, accountLabel, url, mcpServerName, access }) => mcpBinding === undefined ? []
      : [{ id, name, accountLabel, url, serverName: mcpServerName, mcpBinding: { ...mcpBinding }, access }])
  }

  /** @param id - loaded association. @returns saved non-secret endpoint binding; it is not proof of current MCP connectivity. */
  binding(id: DesktopWebsiteProfileId): DesktopWebsiteMcpBinding {
    return { ...this.bindingForProfile(this.requireProfile(id)) }
  }

  /**
   * @param input - untrusted user pairing.
   * @param seedSession - native-only first-use import. Returns cleanup for an unpublished partition.
   * @returns profile after its first atomic save, in human mode.
   */
  create(
    input: unknown,
    seedSession?: (id: DesktopWebsiteProfileId, site: URL) => Promise<() => Promise<void>>,
  ): Promise<DesktopWebsiteProfile> {
    const resolved = pairingFields(record(input, INPUT_KEYS))
    const fields: ProfileFields = seedSession === undefined ? resolved : { ...resolved, access: 'disabled' }
    if (seedSession !== undefined && fields.url === '') {
      throw new WebsiteProfileError('session-import-site', 'Sign-in import requires a secure website')
    }
    return this.serial(async () => {
      await this.load()
      if (this.profiles.length >= MAX_PROFILES) throw new WebsiteProfileError('profile-limit', 'Website profile limit reached')
      const mcpBinding = fields.mcpServerName === '' ? undefined : await this.pairing.inspect(fields.mcpServerName)
      if (mcpBinding !== undefined) await this.pairing.confirm(fields, mcpBinding)
      const profile: StoredProfile = { ...fields, id: randomUUID() as DesktopWebsiteProfileId,
        loginConfirmed: false, cleanupPending: false, ...(mcpBinding === undefined ? {} : { mcpBinding }) }
      const cleanup = await seedSession?.(profile.id, new URL(profile.url))
      try {
        if (mcpBinding !== undefined) {
          await this.verifyPairing(profile)
          await this.pairing.enroll(this.hostProfiles([...this.profiles, profile]))
        }
        await this.save([...this.profiles, profile])
      } catch (error) {
        await cleanup?.()
        throw error
      }
      this.controls.set(profile.id, { control: 'human', epoch: 0 })
      this.notify()
      return this.view(profile)
    })
  }

  /**
   * Refresh the sign-in in one saved partition and withdraw its previous account authority.
   * @param input - existing profile identity.
   * @param requested - its unchanged landing address, or the first address for a blank personal profile.
   * @param prepare - native confirmation and source read. Returns an installer with a cookie rollback.
   * @returns the same saved profile under human control.
   */
  async importSignIn(input: unknown, requested: unknown,
    prepare: (profile: DesktopWebsiteProfile, site: URL) => Promise<() => Promise<() => Promise<void>>>,
  ): Promise<DesktopWebsiteProfile> {
    const id = parseWebsiteProfileId(input)
    await this.load()
    const profile = this.requireProfile(id)
    const fields = pairingFields({ ...profile, url: requested })
    if (fields.url === '' || (profile.url !== '' && fields.url !== profile.url)) {
      throw new WebsiteProfileError('session-import-target', 'The website of the destination does not match')
    }
    this.requireEditable(id)
    const install = await prepare(this.view(profile), new URL(fields.url))
    if (this.requireProfile(id) !== profile) {
      throw new WebsiteProfileError('session-import-target', 'The destination changed during confirmation')
    }
    const state = this.requireEditable(id)
    this.changingAccess.add(id)
    state.epoch++
    state.control = 'human'
    this.notify()
    try {
      await this.drainProfileAccount(profile)
      return await this.serial(async () => {
        if (this.requireProfile(id) !== profile) {
          throw new WebsiteProfileError('session-import-target', 'The destination changed during import')
        }
        if (profile.access !== 'disabled' || profile.loginConfirmed) {
          await this.save(this.profiles.map(candidate => candidate.id === id
            ? { ...candidate, access: 'disabled', loginConfirmed: false } : candidate))
        }
        const undo = await install()
        if (profile.url !== fields.url) {
          try {
            await this.save(this.profiles.map(candidate => candidate.id === id ? { ...candidate, url: fields.url } : candidate))
          } catch (error) {
            await undo()
            throw error
          }
        }
        return this.view(this.requireProfile(id))
      })
    } finally {
      this.changingAccess.delete(id)
      this.notify()
    }
  }

  /** Browser storage is independent of MCP connectivity; legacy Resume still verifies the pairing.
   * @param input - approved identity. @returns current association; missing or clearing profiles reject.
   */
  async acquire(input: unknown): Promise<DesktopWebsiteProfile> {
    await this.load()
    const id = parseWebsiteProfileId(input)
    return this.assertAvailable(id)
  }

  /** Update the landing address without changing the storage or protected login identity.
   * @param input - saved profile identity. @param requested - HTTP(S) address without credentials, query or fragment.
   * @returns after old account work drains and the new address is committed; a different origin requires confirmation.
   */
  async setUrl(input: unknown, requested: unknown): Promise<void> {
    const id = parseWebsiteProfileId(input)
    await this.load()
    const profile = this.requireProfile(id)
    const fields = pairingFields({ ...profile, url: requested })
    const state = this.requireEditable(id)
    if (fields.url === profile.url) return
    this.changingAccess.add(id)
    state.epoch++
    state.control = 'human'
    this.notify()
    try {
      if (profile.mcpBinding !== undefined && new URL(fields.url).origin !== new URL(profile.url).origin) {
        await this.pairing.confirm(fields, profile.mcpBinding)
      }
      await this.drainProfileAccount(profile)
      await this.serial(async () => {
        await this.save(this.profiles.map(candidate => candidate.id === id
          ? { ...candidate, url: fields.url, loginConfirmed: false } : candidate))
      })
    } finally {
      this.changingAccess.delete(id)
      this.notify()
    }
  }

  /**
   * Check current usability immediately before allocating a guest, without an asynchronous gap.
   * @param id - loaded profile identity.
   * @returns current association; cleanup, removal or previous cleanup failure rejects.
   */
  assertAvailable(id: DesktopWebsiteProfileId): DesktopWebsiteProfile {
    const profile = this.requireProfile(id)
    this.requireEditable(id)
    return this.view(profile)
  }

  /** @param input - account identity. @param requested - user's takeover or explicit login-complete action. */
  async setControl(input: unknown, requested: unknown): Promise<void> {
    if (requested !== 'human' && requested !== 'agent') throw new Error('Website control must be human or agent')
    await this.load()
    const id = parseWebsiteProfileId(input)
    const profile = this.requireProfile(id)
    if (requested === 'agent') this.bindingForProfile(profile)
    const state = this.requireEditable(id)
    state.epoch++
    state.control = 'human'
    this.notify()
    if (requested === 'human') return
    const epoch = state.epoch
    await this.serial(async () => {
      this.requireEditable(id)
      await this.verifyPairing(this.requireProfile(id))
      if (state.epoch !== epoch) return
      await this.save(this.profiles.map(profile => profile.id === id ? { ...profile, loginConfirmed: true } : profile))
      // A human takeover or cleanup while the save was pending cannot be undone by its completion.
      if (state.epoch === epoch) { state.control = 'agent'; this.notify() }
    })
  }

  /**
   * Saves protected login values without adding them to profile metadata or public results.
   * @param input - saved profile identity.
   * @param login - private login values from the trusted editor.
   * @returns after the protected login has been committed.
   */
  saveLogin(input: unknown, login: unknown): Promise<void> {
    const id = parseWebsiteProfileId(input)
    const credentials = this.credentials
    if (credentials === undefined) return Promise.reject(new Error('Protected website credential storage is unavailable'))
    return this.serial(async () => {
      await this.load()
      this.binding(id)
      this.requireEditable(id)
      await credentials.save(id, login)
      this.savedLogins.add(id)
      this.notify()
    })
  }

  /**
   * Removes protected login values while retaining the website profile and its browser storage.
   * @param input - saved profile identity.
   * @returns after removal of the protected login.
   */
  removeLogin(input: unknown): Promise<void> {
    const id = parseWebsiteProfileId(input)
    const credentials = this.credentials
    if (credentials === undefined) return Promise.reject(new Error('Protected website credential storage is unavailable'))
    return this.serial(async () => {
      await this.load()
      this.binding(id)
      this.requireEditable(id)
      await credentials.remove(id)
      this.savedLogins.delete(id)
      this.notify()
    })
  }

  /**
   * Revokes and joins existing account work before committing a new persistent admission preference.
   * @param input - saved profile identity. @param requested - new persistent access decision.
   */
  async setAccess(input: unknown, requested: unknown): Promise<void> {
    const id = parseWebsiteProfileId(input)
    const next = access(requested, false)
    await this.load()
    const profile = this.requireProfile(id)
    if (profile.access === next) return
    if (profile.mcpBinding === undefined) throw new Error('Browser profile has no MCP connection')
    const state = this.requireEditable(id)
    if (this.changingAccess.has(id)) throw new Error('Website profile access change is already in progress')
    this.changingAccess.add(id)
    state.epoch++
    state.control = 'human'
    this.notify()
    let draining: Promise<void>
    try {
      draining = this.drainProfileAccount(profile)
    } catch (error) {
      draining = Promise.reject(error instanceof Error ? error : new Error('Website account revocation failed', { cause: error }))
    }
    void draining.catch((_error: unknown) => { /* The serialized change joins drainage before releasing its fence. */ })
    try {
      await this.serial(async () => {
        await draining
        await this.save(this.profiles.map(candidate => candidate.id === id ? { ...candidate, access: next } : candidate))
      })
    } finally {
      this.changingAccess.delete(id)
      this.notify()
    }
  }

  /** @param input - account to retain after all guests/authentication/storage are cleared. */
  signOut(input: unknown): Promise<void> { return this.clear(input, 'retain') }

  /** @param input - account removed only after storage cleanup succeeds; failed cleanup remains visible and blocked. */
  forget(input: unknown): Promise<void> { return this.clear(input, 'forget') }

  /**
   * Require agent permission at execution and again before returning an asynchronous observation.
   * @param id - prepared profile identity.
   * @param epoch - captured permission generation, when checking a completed operation.
   * @returns current generation; human takeover, cleanup or removal throws.
   */
  assertAgent(id: DesktopWebsiteProfileId, epoch?: number): number {
    this.requireProfile(id)
    const state = this.requireControl(id)
    if (state.control !== 'agent' || (epoch !== undefined && state.epoch !== epoch)) {
      throw new Error('Website observation is paused; wait for the user to resume control')
    }
    this.requireEditable(id)
    return state.epoch
  }

  /** @param listener - committed state invalidation. @returns unsubscribe callback. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private async clear(input: unknown, disposition: 'retain' | 'forget'): Promise<void> {
    const id = parseWebsiteProfileId(input)
    // An admitted account is already loaded; fence it in this turn, before queued saves or notifications.
    if (!this.controls.has(id)) await this.load()
    const profile = this.requireProfile(id)
    const state = this.requireControl(id)
    if (this.changingAccess.has(id)) throw new Error('Website profile access change is in progress')
    if (state.control === 'clearing') throw new Error('Website profile cleanup is already in progress')
    state.epoch++
    state.control = 'clearing'
    let draining: Promise<void>
    try {
      draining = this.drainProfileAccount(profile)
    } catch (error) {
      draining = Promise.reject(error instanceof Error ? error : new Error('Website account revocation failed', { cause: error }))
    }
    void draining.catch((_error: unknown) => { /* The queued cleanup joins drainage even if persistence fails. */ })
    this.notify()
    try {
      await this.serial(async () => {
        // Persist the cleanup fence before deleting authentication; persistence failure still joins physical work.
        const outcomes = await Promise.allSettled([draining, this.save(this.profiles.map(candidate =>
          candidate.id === id ? { ...candidate, access: candidate.mcpBinding === undefined ? 'disabled' : 'ask',
            loginConfirmed: false, cleanupPending: true } : candidate))])
        const failures = outcomes.filter(outcome => outcome.status === 'rejected').map((outcome): unknown => outcome.reason)
        if (failures.length === 1) throw failures[0]
        if (failures.length > 1) throw new AggregateError(failures, 'Website account cleanup failed')
        await this.clearStorage(id)
        if (disposition === 'forget') {
          await this.credentials?.remove(id)
          await this.save(this.profiles.filter(profile => profile.id !== id))
          this.savedLogins.delete(id)
          this.controls.delete(id)
        } else {
          await this.save(this.profiles.map(profile => profile.id === id ? { ...profile, cleanupPending: false } : profile))
          state.control = 'human'
        }
        this.notify()
      })
    } catch (error) {
      state.control = 'cleanup-failed'
      this.notify()
      throw error
    }
  }

  private load(): Promise<void> {
    return this.loading ??= (async () => {
      let text: string
      try {
        const file = await open(this.filename, 'r')
        try {
          const bytes = Buffer.alloc(MAX_FILE_BYTES + 1)
          let length = 0
          while (length < bytes.length) {
            const read = await file.read(bytes, length, bytes.length - length, null)
            if (read.bytesRead === 0) break
            length += read.bytesRead
          }
          if (length > MAX_FILE_BYTES) throw new Error('Website profile file exceeds its size limit')
          text = bytes.subarray(0, length).toString('utf8')
        } finally { await file.close() }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      const profiles = storedProfiles(text)
      this.profiles = profiles
      const credentials = this.credentials
      if (credentials !== undefined) {
        const loginStates = await Promise.all(profiles.map(async profile => [profile.id, await credentials.has(profile.id)] as const))
        for (const [id, saved] of loginStates) if (saved) this.savedLogins.add(id)
      }
      // Each process needs fresh request receipts even when the saved profile permits Automatic admission.
      for (const profile of profiles) this.controls.set(profile.id, { control: profile.cleanupPending ? 'cleanup-failed' : 'human', epoch: 0 })
    })()
  }

  private requireProfile(id: DesktopWebsiteProfileId): StoredProfile {
    const profile = this.profiles.find(candidate => candidate.id === id)
    if (profile === undefined) throw new Error('Website profile is unavailable')
    return profile
  }

  private requireControl(id: DesktopWebsiteProfileId): ProfileControl {
    const state = this.controls.get(id)
    if (state === undefined) throw new Error('Website profile control is unavailable')
    return state
  }

  private requireEditable(id: DesktopWebsiteProfileId): ProfileControl {
    const state = this.requireControl(id)
    if (this.changingAccess.has(id)) throw new Error('Website profile access change is in progress')
    const own = this.requireProfile(id)
    const ownAccount = this.profileAccount(own)
    if (ownAccount === undefined) {
      if (state.control === 'clearing' || state.control === 'cleanup-failed') {
        throw new Error('Website profile data must be cleared successfully before it can be used')
      }
      return state
    }
    const keys = new Set(websiteAccountKeys(ownAccount))
    if (this.profiles.some((profile) => {
      const control = this.requireControl(profile.id).control
      const account = this.profileAccount(profile)
      return (control === 'clearing' || control === 'cleanup-failed')
        && account !== undefined && websiteAccountKeys(account).some(key => keys.has(key))
    })) throw new Error('Website profile data must be cleared successfully before it can be used')
    return state
  }

  private async verifyPairing(profile: StoredProfile): Promise<void> {
    const binding = this.bindingForProfile(profile)
    const current = await this.pairing.inspect(profile.mcpServerName)
    if (current.identity !== binding.identity) {
      throw new WebsiteProfileError('pairing-changed', 'Website MCP endpoint or project changed; clear and pair the account again')
    }
  }

  private bindingForProfile(profile: StoredProfile): DesktopWebsiteMcpBinding {
    if (profile.mcpBinding === undefined) throw new Error('Browser profile has no MCP connection')
    return profile.mcpBinding
  }

  private profileAccount(profile: StoredProfile): DesktopWebsiteAccount | undefined {
    const { id, url, mcpServerName, mcpBinding } = profile
    return mcpBinding === undefined ? undefined : { profile: id, url, mcpServerName, mcpBinding }
  }

  private drainProfileAccount(profile: StoredProfile): Promise<void> {
    const account = this.profileAccount(profile)
    return account === undefined ? Promise.resolve() : this.drainAccount(account)
  }

  private view(profile: StoredProfile): DesktopWebsiteProfile {
    const { loginConfirmed: _loginConfirmed, cleanupPending: _cleanupPending, mcpBinding: _mcpBinding, ...fields } = profile
    return { ...fields, control: this.requireControl(profile.id).control, hasSavedLogin: this.savedLogins.has(profile.id) }
  }

  private async save(profiles: readonly StoredProfile[]): Promise<void> {
    const version = profiles.some(profile => profile.mcpBinding === undefined) ? 3 : 2
    const text = `${JSON.stringify({ version, profiles }, null, 2)}\n`
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw new Error('Website profile file exceeds its size limit')
    try { await writeFileAtomic(this.filename, text, { mode: 0o600, dirMode: 0o700 }) }
    catch (error) { throw new WebsiteProfileError('save-failed', 'Could not save website profile', { cause: error }) }
    this.profiles = profiles
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(operation)
    this.queue = pending.then(() => {}, () => {})
    return pending
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try { listener() }
      catch (error) { console.error('Website profile listener failed', error) }
    }
  }
}

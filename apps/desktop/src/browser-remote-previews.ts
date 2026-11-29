/** Loopback-only TCP previews backed by the owner's trusted Windows SSH configuration. */
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { request } from 'node:http'
import { createServer, type Socket } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type {
  BrowserRemotePreview, BrowserRemotePreviewId, BrowserRemotePreviewResult, BrowserRemoteServerDiscovery,
} from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import { discoveredRemoteBrowserServers, REMOTE_BROWSER_SERVERS_COMMAND } from './browser-remote-servers.ts'

const loopback = '127.0.0.1'
const maxPreviews = 8
const maxConnections = 32
const sshDestination = /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/u
const runSsh = promisify(execFile)

function sshInvocation(systemRoot: string) {
  const profile = homedir()
  const config = join(profile, '.ssh', 'config')
  const file = join(systemRoot, 'System32', 'OpenSSH', 'ssh.exe')
  const args = [
    ...(existsSync(config) ? ['-F', config] : []),
    '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no',
    '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
    '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
  ]
  const options = {
    windowsHide: true,
    env: { SystemRoot: systemRoot, WINDIR: systemRoot, ProgramData: process.env.ProgramData, USERPROFILE: profile,
      PATH: process.env.PATH, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
  }
  return { file, args, options }
}

function previewTarget(host: unknown, input: unknown): { host: string; address: URL; port: number } | undefined {
  if (typeof host !== 'string' || !sshDestination.test(host) || typeof input !== 'string' || input.length > 4096) return undefined
  let address: URL
  try { address = new URL(input) }
  catch (error) { void error; return undefined }
  if (address.protocol !== 'http:' || !['localhost', loopback, '[::1]'].includes(address.hostname)
    || address.username !== '' || address.password !== '') return undefined
  return { host, address, port: Number(address.port || 80) }
}

function answersHttp(url: URL): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = request({
      host: loopback, port: url.port, path: url.pathname + url.search, method: 'HEAD',
      headers: { Host: url.host }, agent: false, signal: AbortSignal.timeout(15_000),
    }, (response) => { response.destroy(); resolve(true) })
    probe.on('error', () => { resolve(false) })
    probe.end()
  })
}

class PreviewTunnel {
  readonly hostname = `remote-preview-${randomUUID()}.localhost`
  private readonly streams = new Map<Socket, Promise<void>>()
  private readonly server = createServer((socket) => { this.forward(socket) })
  readonly ready: Promise<number>
  private retiring = false
  private closure: Promise<void> | undefined

  constructor(private readonly host: string, private readonly target: string, private readonly systemRoot: string) {
    this.server.maxConnections = maxConnections
    this.ready = this.listen()
  }

  private async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, loopback, () => { this.server.off('error', reject); resolve() })
    })
    const address = this.server.address()
    if (address === null || typeof address === 'string') throw new Error('Browser preview listener has no TCP address')
    return address.port
  }

  close(): Promise<void> {
    this.retiring = true
    this.closure ??= this.closeStreams()
    return this.closure
  }

  private async closeStreams(): Promise<void> {
    await this.ready.catch(() => undefined)
    const listener = new Promise<void>((resolve) => { this.server.close(() => { resolve() }) })
    const active = [...this.streams]
    for (const [socket] of active) socket.destroy()
    await Promise.all([listener, ...active.map(([, done]) => done)])
  }

  private forward(socket: Socket): void {
    if (this.retiring || this.streams.size >= maxConnections) { socket.destroy(); return }
    const { file, args, options } = sshInvocation(this.systemRoot)
    const ssh = spawn(file, [...args, '-W', this.target, this.host], { ...options, stdio: ['pipe', 'pipe', 'ignore'] })
    const childClosed = new Promise<void>((resolve) => {
      ssh.once('close', (code) => {
        if (code !== 0) socket.destroy()
        resolve()
      })
    })
    const socketClosed = new Promise<void>((resolve) => {
      socket.once('close', () => { ssh.kill(); resolve() })
    })
    this.streams.set(socket, Promise.all([childClosed, socketClosed]).then(() => { this.streams.delete(socket) }))
    const abort = (): void => { socket.destroy(); ssh.kill() }
    socket.on('error', abort)
    ssh.on('error', abort)
    ssh.stdin.on('error', abort)
    ssh.stdout.on('error', abort)
    socket.pipe(ssh.stdin)
    ssh.stdout.pipe(socket)
  }
}

/** Own authenticated previews and their listeners for one Desktop window. */
export class DesktopBrowserRemotePreviews {
  private readonly previews = new Map<string, { tunnel: PreviewTunnel; preview?: BrowserRemotePreview }>()
  private discovery: { host: string; abort: AbortController; done: Promise<BrowserRemoteServerDiscovery> } | undefined

  /** @returns currently usable preview addresses. */
  list(): readonly BrowserRemotePreview[] {
    return Array.from(this.previews.values()).flatMap(entry => entry.preview === undefined ? [] : [entry.preview])
  }

  /**
   * List responding HTTP listeners on an explicitly selected SSH host.
   * @param host - existing SSH alias or user and host.
   * @returns discovered loopback addresses or a refusal category.
   */
  async discover(host: unknown): Promise<BrowserRemoteServerDiscovery> {
    if (typeof host !== 'string' || !sshDestination.test(host)) return { error: 'invalid' }
    if (this.discovery !== undefined) {
      return this.discovery.host === host ? this.discovery.done : { error: 'busy' }
    }
    const systemRoot = process.env.SystemRoot
    if (process.platform !== 'win32' || systemRoot === undefined) return { error: 'unavailable' }
    const abort = new AbortController()
    const { file, args, options } = sshInvocation(systemRoot)
    const done = runSsh(file, [...args, '-n', host, REMOTE_BROWSER_SERVERS_COMMAND], {
      ...options, signal: abort.signal, timeout: 15_000, maxBuffer: 64 * 1024,
    }).then(({ stdout }): BrowserRemoteServerDiscovery => ({ servers: discoveredRemoteBrowserServers(stdout) }),
      (error: unknown): BrowserRemoteServerDiscovery => ({
        error: error instanceof Error && 'code' in error && error.code === 65 ? 'unsupported' : 'unavailable',
      })).finally(() => { this.discovery = undefined })
    this.discovery = { host, abort, done }
    return done
  }

  /**
   * Open a live preview after the private server answers through SSH.
   * @param host - existing SSH alias or user and host.
   * @param input - HTTP address on the SSH host's loopback.
   * @returns the browser-ready preview or a refusal category.
   */
  async open(host: unknown, input: unknown): Promise<BrowserRemotePreviewResult> {
    const target = previewTarget(host, input)
    if (target === undefined || target.port === 0) return { error: 'invalid' }
    if (this.previews.size >= maxPreviews) return { error: 'limit' }
    const systemRoot = process.env.SystemRoot
    if (process.platform !== 'win32' || systemRoot === undefined) return { error: 'unavailable' }
    const tunnel = new PreviewTunnel(target.host, `${target.address.hostname}:${target.port}`, systemRoot)
    const entry: { tunnel: PreviewTunnel; preview?: BrowserRemotePreview } = { tunnel }
    this.previews.set(tunnel.hostname, entry)
    try {
      const port = await tunnel.ready
      if (this.previews.get(tunnel.hostname) !== entry) return { error: 'unavailable' }
      const url = new URL(target.address.href)
      url.hostname = tunnel.hostname
      url.port = String(port)
      if (await answersHttp(url) && this.previews.get(tunnel.hostname) === entry) {
        const preview = { id: tunnel.hostname as BrowserRemotePreviewId, host: target.host, address: target.address.href, url: url.href }
        entry.preview = preview
        return { preview }
      }
    } catch (error) {
      // Listener failures are shown alongside the connection form.
      console.error('Remote browser preview could not listen', error)
    }
    await this.close(tunnel.hostname)
    return { error: 'unavailable' }
  }

  /** @param id - preview selected for disconnection. */
  async close(id: unknown): Promise<void> {
    if (typeof id !== 'string') return
    const entry = this.previews.get(id)
    if (entry === undefined) return
    this.previews.delete(id)
    await entry.tunnel.close()
  }

  /** Close the window's pending and established browser preview channels. */
  async dispose(): Promise<void> {
    const discovery = this.discovery
    discovery?.abort.abort()
    await Promise.all([discovery?.done, ...Array.from(this.previews.keys(), id => this.close(id))])
  }
}

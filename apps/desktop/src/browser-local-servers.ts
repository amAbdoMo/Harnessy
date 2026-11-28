/** Find browser-ready listeners on this Windows machine. */
import { execFile } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const CANDIDATE_LIMIT = 64
const RESULT_LIMIT = 12
const BATCH_SIZE = 8

/**
 * Extract TCP listeners that accept loopback connections.
 * @param output - numeric Windows netstat output.
 * @param excludedPorts - Harnessy's internal ports.
 * @returns loopback origins.
 */
export function localListenerOrigins(output: string, excludedPorts: ReadonlySet<number>): string[] {
  const origins = new Set<string>()
  for (const row of output.split(/\r?\n/u)) {
    const [protocol, local, peer, , pid] = row.trim().split(/\s+/u)
    if (protocol !== 'TCP') continue
    if (peer !== '0.0.0.0:0' && peer !== '[::]:0') continue
    if (pid === undefined || !/^\d+$/u.test(pid) || pid === String(process.pid)) continue
    const address = /^(127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d{1,5})$/u.exec(local ?? '')
    if (address === null) continue
    const port = Number(address[2])
    if (port < 1 || port > 65535 || excludedPorts.has(port)) continue
    const host = address[1]?.startsWith('[') ? '[::1]' : '127.0.0.1'
    origins.add(`http://${host}:${port}/`)
  }
  return [...origins].slice(0, CANDIDATE_LIMIT)
}

function answersHttp(url: URL): Promise<boolean> {
  return new Promise((resolve) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest
    const pending = request(url, { method: 'HEAD', agent: false, signal: AbortSignal.timeout(450) }, (response) => {
      resolve(response.statusCode !== undefined && response.statusCode !== 400)
      response.destroy()
    })
    pending.on('error', () => { resolve(false) })
    pending.end()
  })
}

async function browserOrigin(candidate: string): Promise<string | undefined> {
  const url = new URL(candidate)
  if (await answersHttp(url)) return url.href
  const secure = new URL(candidate.replace(/^http:/u, 'https:'))
  return await answersHttp(secure) ? secure.href : undefined
}

/**
 * Find listening loopback web servers without following redirects or sending browser credentials.
 * @param hostUrl - Harnessy's current internal HTTP endpoint.
 * @returns up to twelve reachable server addresses.
 */
export async function discoverLocalBrowserServers(hostUrl: string | undefined): Promise<readonly string[]> {
  const systemRoot = process.env.SystemRoot
  if (process.platform !== 'win32' || systemRoot === undefined) return []
  const { stdout } = await execute(join(systemRoot, 'System32', 'netstat.exe'), ['-ano'], {
    windowsHide: true, timeout: 5_000, maxBuffer: 512 * 1024, env: { SystemRoot: systemRoot },
  })
  const internal = hostUrl === undefined ? 0 : Number(new URL(hostUrl).port)
  const candidates = localListenerOrigins(stdout, new Set([internal]))
  const found = new Map<number, string>()
  for (let offset = 0; offset < candidates.length && found.size < RESULT_LIMIT; offset += BATCH_SIZE) {
    const batch = await Promise.all(candidates.slice(offset, offset + BATCH_SIZE).map(browserOrigin))
    for (const url of batch) {
      if (url === undefined) continue
      const parsed = new URL(url)
      const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
      if (!found.has(port)) found.set(port, url)
    }
  }
  return Array.from(found.values()).slice(0, RESULT_LIMIT)
}

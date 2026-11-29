/** Exercise the HTTP discovery output accepted from a remote login shell. */
import { expect, it } from 'vitest'
import { discoveredRemoteBrowserServers } from '../src/browser-remote-servers.ts'

it('lists marked loopback addresses in port order and drops duplicates', () => {
  expect(discoveredRemoteBrowserServers([
    'Connection accepted',
    'HARNESSY_HTTP http://[::1]:5173/',
    'HARNESSY_HTTP http://127.0.0.1:80/',
    'HARNESSY_HTTP http://localhost:3000/',
    'HARNESSY_HTTP http://localhost:3000/',
  ].join('\r\n'))).toEqual(['http://127.0.0.1/', 'http://localhost:3000/', 'http://[::1]:5173/'])
})

it('ignores unmarked, nonloopback and malformed addresses', () => {
  expect(discoveredRemoteBrowserServers([
    'http://127.0.0.1:3000/',
    'HARNESSY_HTTP https://127.0.0.1:3000/',
    'HARNESSY_HTTP http://10.0.0.10:3000/',
    'HARNESSY_HTTP http://127.0.0.1:0/',
    'HARNESSY_HTTP http://127.0.0.1:65536/',
    'HARNESSY_HTTP http://user@127.0.0.1:3000/',
    'HARNESSY_HTTP http://127.0.0.1:3000/other',
  ].join('\n'))).toEqual([])
})

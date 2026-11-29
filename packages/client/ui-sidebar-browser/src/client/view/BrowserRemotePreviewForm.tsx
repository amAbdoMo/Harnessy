/** Connect to private dev servers from a blank Windows browser tab. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  BrowserRemotePreview, BrowserRemotePreviews, BrowserRemotePreviewResult, BrowserRemoteServerDiscovery,
} from '../../types.ts'
import css from './Browser.module.css'

type Issue = Extract<BrowserRemotePreviewResult | BrowserRemoteServerDiscovery, { error: string }>['error'] | 'host'

/**
 * Show SSH previews and open their temporary addresses in the native browser.
 * @param props - authenticated connection commands and current tab navigation.
 * @returns remote development controls.
 */
export function BrowserRemotePreviewForm({ previews, open, t }: PropsLocale<'sidebarBrowser'> & {
  readonly previews: BrowserRemotePreviews
  readonly open: (url: string) => void
}): ReactNode {
  const id = useId()
  const active = useRef(false)
  const [host, setHost] = useState('')
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState<'discovery' | 'opening'>()
  const [issue, setIssue] = useState<Issue>()
  const [servers, setServers] = useState<readonly string[]>()
  const [connections, setConnections] = useState<readonly BrowserRemotePreview[]>([])
  const canDiscover = busy === undefined && host.trim() !== ''
  const canConnect = canDiscover && address.trim() !== ''

  useEffect(() => {
    active.current = true
    let current = true
    void previews.list().then((items) => { if (current) setConnections(items) }, () => { if (current) setIssue('unavailable') })
    return () => { current = false; active.current = false }
  }, [previews])

  const discover = async (): Promise<void> => {
    setBusy('discovery')
    setIssue(undefined)
    try {
      const result = await previews.discover(host.trim())
      if (!active.current) return
      if ('error' in result) setIssue(result.error === 'invalid' ? 'host' : result.error)
      else setServers(result.servers)
    } catch (error) {
      void error
      if (active.current) setIssue('unavailable')
    } finally {
      if (active.current) setBusy(undefined)
    }
  }

  const connect = async (server: string): Promise<void> => {
    setBusy('opening')
    setIssue(undefined)
    try {
      const result = await previews.open(host.trim(), server)
      if (!active.current) {
        if ('preview' in result) await previews.close(result.preview.id)
        return
      }
      if ('error' in result) setIssue(result.error)
      else open(result.preview.url)
    } catch (error) {
      void error
      if (active.current) setIssue('unavailable')
    } finally {
      if (active.current) setBusy(undefined)
    }
  }

  const disconnect = async (preview: BrowserRemotePreview): Promise<void> => {
    try {
      await previews.close(preview.id)
      if (active.current) setConnections(items => items.filter(item => item.id !== preview.id))
    } catch (error) {
      void error
      if (active.current) setIssue('unavailable')
    }
  }

  return <section aria-label={t('remote.title')}>
    <h2>{t('remote.title')}</h2>
    {connections.length > 0 && <ul className={css.startList}>{connections.map(preview => <li key={preview.id}>
      <button type="button" className={css.startLink} onClick={() => { open(preview.url) }}>
        <span>{preview.host}<small>{preview.address}</small></span>
      </button>
      <Button type="button" variant="ghost" size="sm" className={css.remoteDisconnect}
        aria-label={t('remote.disconnectNamed', { host: preview.host })} onClick={() => { void disconnect(preview) }}>
        {t('remote.disconnect')}
      </Button>
    </li>)}</ul>}
    <form className={css.remoteForm} onSubmit={(event) => { event.preventDefault(); if (canConnect) void connect(address.trim()) }}>
      <label htmlFor={`${id}-host`}>{t('remote.host')}</label>
      <Input id={`${id}-host`} value={host} autoComplete="off" spellCheck={false} maxLength={193}
        placeholder={t('remote.hostExample')} disabled={busy !== undefined} onChange={(event) => {
          setHost(event.currentTarget.value)
          setServers(undefined)
          setIssue(undefined)
        }} />
      <Button type="button" size="sm" variant="outline" disabled={!canDiscover} onClick={() => { void discover() }}>
        {t(busy === 'discovery' ? 'remote.discovering' : 'remote.discover')}
      </Button>
      {servers !== undefined && <div role="region" aria-label={t('remote.servers')}>
        {servers.length === 0 ? <p role="status">{t('remote.noServers')}</p>
          : <ul className={css.startList}>{servers.map(server => <li key={server}>
            <button type="button" className={css.startLink} disabled={busy !== undefined} onClick={() => { void connect(server) }}>
              {server}
            </button>
          </li>)}</ul>}
      </div>}
      <label htmlFor={`${id}-address`}>{t('remote.address')}</label>
      <Input id={`${id}-address`} value={address} autoComplete="off" spellCheck={false} inputMode="url" maxLength={4096}
        placeholder={t('remote.addressExample')} disabled={busy !== undefined} onChange={(event) => { setAddress(event.currentTarget.value) }} />
      <Button type="submit" size="sm" disabled={!canConnect}>
        {t(busy === 'opening' ? 'remote.connecting' : 'remote.open')}
      </Button>
      {issue !== undefined && <div role="alert">{t(`remote.error.${issue}`)}</div>}
    </form>
  </section>
}

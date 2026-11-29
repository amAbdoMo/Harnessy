/** Connect to private dev servers from a blank Windows browser tab. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { BrowserRemotePreview, BrowserRemotePreviews, BrowserRemotePreviewResult } from '../../types.ts'
import css from './Browser.module.css'

type Issue = Extract<BrowserRemotePreviewResult, { error: string }>['error']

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
  const [connecting, setConnecting] = useState(false)
  const [issue, setIssue] = useState<Issue>()
  const [connections, setConnections] = useState<readonly BrowserRemotePreview[]>([])
  const canConnect = !connecting && host.trim() !== '' && address.trim() !== ''

  useEffect(() => {
    active.current = true
    let current = true
    void previews.list().then((items) => { if (current) setConnections(items) }, () => { if (current) setIssue('unavailable') })
    return () => { current = false; active.current = false }
  }, [previews])

  const connect = async (): Promise<void> => {
    setConnecting(true)
    setIssue(undefined)
    try {
      const result = await previews.open(host.trim(), address.trim())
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
      if (active.current) setConnecting(false)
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
    <form className={css.remoteForm} onSubmit={(event) => { event.preventDefault(); if (canConnect) void connect() }}>
      <label htmlFor={`${id}-host`}>{t('remote.host')}</label>
      <Input id={`${id}-host`} value={host} autoComplete="off" spellCheck={false} maxLength={193}
        placeholder={t('remote.hostExample')} disabled={connecting} onChange={(event) => { setHost(event.currentTarget.value) }} />
      <label htmlFor={`${id}-address`}>{t('remote.address')}</label>
      <Input id={`${id}-address`} value={address} autoComplete="off" spellCheck={false} inputMode="url" maxLength={4096}
        placeholder={t('remote.addressExample')} disabled={connecting} onChange={(event) => { setAddress(event.currentTarget.value) }} />
      <Button type="submit" size="sm" disabled={!canConnect}>
        {t(connecting ? 'remote.connecting' : 'remote.open')}
      </Button>
      {issue !== undefined && <div role="alert">{t(`remote.error.${issue}`)}</div>}
    </form>
  </section>
}

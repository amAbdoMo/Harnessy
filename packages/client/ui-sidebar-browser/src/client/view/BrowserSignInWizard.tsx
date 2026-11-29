/** Windows sign-in source and destination selection. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input, Modal, Select } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { DesktopWebsiteProfile, DesktopWebsiteSignInSource } from '../../types.ts'
import type { WebsiteProfileCommands } from '../browser/profiles.ts'
import { resolveWebsiteProfileInput } from '../browser/profile-input.ts'
import { websiteProfileFailureText } from './profile-failure-text.ts'
import css from './Browser.module.css'

/**
 * Discover browser profiles and collect one site's approved import destination.
 * @param props - authorized Windows commands, saved profiles, and localized labels.
 * @returns the import dialog.
 */
export function BrowserSignInWizard({ command, profiles, blocked, onClose, onSaved, t }: PropsLocale<'sidebarBrowser'> & {
  readonly command: NonNullable<WebsiteProfileCommands['importSignIn']>
  readonly profiles: readonly DesktopWebsiteProfile[]
  readonly blocked: boolean
  readonly onClose: () => void
  readonly onSaved: (profile: DesktopWebsiteProfile) => void
}): ReactNode {
  const [sources, setSources] = useState<readonly DesktopWebsiteSignInSource[] | 'loading' | 'failed'>('loading')
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState('')
  const [destination, setDestination] = useState('')
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const sourceId = useId()
  const destinationId = useId()
  useEffect(() => {
    let active = true
    void command.discover().then(
      (listed) => { if (active) setSources(listed) },
      () => { if (active) setSources('failed') },
    )
    return () => { active = false }
  }, [command, revision])

  const installed = typeof sources === 'string' ? [] : sources
  const source = installed.find(option => option.id === selected)
  const available = profiles.filter(profile => profile.control === 'human' || profile.control === 'agent')
  const target = available.find(profile => profile.id === destination)
  const targetAddress = target?.url || address
  const input = resolveWebsiteProfileInput({ name: target?.name ?? name, url: targetAddress, mcpServerName: '', accountLabel: '' })
  const locked = blocked || saving
  const complete = source !== undefined && (destination === '' || target !== undefined)
    && (target !== undefined || name.trim() !== '') && targetAddress.trim() !== ''
  const refresh = (): void => { setSelected(''); setSources('loading'); setRevision(value => value + 1) }
  const submit = (): void => {
    if (locked || pending.current || !complete || source === undefined) return
    setSubmitted(true)
    if (!input.ok || input.value.url === '') return
    pending.current = true
    setSaving(true)
    void command.save(source.id, target === undefined
      ? { kind: 'new', name: input.value.name, url: input.value.url }
      : { kind: 'existing', id: target.id, url: input.value.url }).then((saved) => {
      pending.current = false
      setSaving(false)
      if (saved !== undefined) onSaved(saved)
    })
  }
  return <Modal open onClose={() => { if (!locked) onClose() }} closeLabel={t('close')}
    title={t('profiles.wizard.title')} description={t('profiles.wizard.description')}
    footer={<>
      <Button variant="outline" disabled={locked} onClick={onClose}>{t('cancel')}</Button>
      <Button variant="primary" disabled={locked || !complete} onClick={submit}>{t('profiles.wizard.action')}</Button>
    </>}>
    <div className={css.profileForm}>
      <div className={css.profileField}>
        <label className={css.profileFieldLabel} htmlFor={sourceId}>{t('profiles.wizard.source')}</label>
        <Select id={sourceId} disabled={locked || installed.length === 0} value={selected}
          options={[{ value: '', label: t('profiles.wizard.chooseSource'), disabled: true },
            ...installed.map(option => ({ value: option.id, label: t('profiles.wizard.sourceOption',
              { browser: t(`profiles.sessionImport.${option.browser}`), name: option.name }) }))]} onChange={setSelected} />
        <span className={css.profileFieldHint} role="status">
          {t(sources === 'loading' ? 'profiles.wizard.scanning' : sources === 'failed' ? 'profiles.wizard.scanFailed'
            : installed.length === 0 ? 'profiles.wizard.empty' : 'profiles.wizard.sourceHint')}
        </span>
        {sources !== 'loading' && <div><Button size="sm" variant="outline" disabled={locked} onClick={refresh}>
          {t('profiles.wizard.refresh')}
        </Button></div>}
      </div>
      <div className={css.profileField}>
        <label className={css.profileFieldLabel} htmlFor={destinationId}>{t('profiles.wizard.destination')}</label>
        <Select id={destinationId} disabled={locked} value={destination}
          options={[{ value: '', label: t('profiles.wizard.new') },
            ...available.map(profile => ({ value: profile.id, label: profile.name }))]} onChange={setDestination} />
        {target !== undefined && <span className={css.profileFieldHint}>{t('profiles.wizard.existingHint')}</span>}
      </div>
      {target === undefined && <label className={css.profileField}>
        <span className={css.profileFieldLabel}>{t('profiles.create.name')}</span>
        <Input value={name} disabled={locked} onChange={(event) => { setName(event.currentTarget.value) }} />
      </label>}
      <label className={css.profileField}>
        <span className={css.profileFieldLabel}>{t('profiles.create.url')}</span>
        <Input value={targetAddress} disabled={locked} readOnly={target?.url !== undefined && target.url !== ''}
          onChange={(event) => { setAddress(event.currentTarget.value) }} />
      </label>
      {submitted && !input.ok && <span className={css.profileFieldError} role="alert">{websiteProfileFailureText(input.issue.reason, t)}</span>}
    </div>
  </Modal>
}

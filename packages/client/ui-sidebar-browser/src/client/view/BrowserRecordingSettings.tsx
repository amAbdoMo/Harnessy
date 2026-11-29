/** Local preferences for native browser recordings. */
import { useId, useState, type ReactNode } from 'react'
import { Checkbox, Select } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { BrowserRecordingIndicators } from '../../types.ts'
import css from './Browser.module.css'

const FRAME_RATES = ['8', '15', '24', '30', '60'] as const
const STORAGE_KEY = 'dsh.browser.recording'
const DEFAULT_SETTINGS: BrowserRecordingSettingsValue = { frameRate: '8', clicks: false, keys: false }

/** Local recording settings retained between sessions on the current Desktop installation. */
export interface BrowserRecordingSettingsValue extends BrowserRecordingIndicators {
  readonly frameRate: typeof FRAME_RATES[number]
}

/** @returns the saved options, or the default when storage is unavailable or malformed. */
export function readBrowserRecordingSettings(): BrowserRecordingSettingsValue {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (typeof stored === 'object' && stored !== null && 'frameRate' in stored && 'clicks' in stored && 'keys' in stored) {
      const frameRate = FRAME_RATES.find(rate => rate === stored.frameRate)
      if (frameRate !== undefined && typeof stored.clicks === 'boolean' && typeof stored.keys === 'boolean') {
        return { frameRate, clicks: stored.clicks, keys: stored.keys }
      }
    }
  } catch (_error: unknown) { /* A denied or obsolete preference must not prevent recording. */ }
  return DEFAULT_SETTINGS
}

/** @param props - recording preference copy. @returns the settings for the next recording. */
export function BrowserRecordingSettings({ t }: Pick<PropsLocale<'sidebarBrowser'>, 't'>): ReactNode {
  const [settings, setSettings] = useState(readBrowserRecordingSettings)
  const [failed, setFailed] = useState(false)
  const id = useId()
  const save = (next: BrowserRecordingSettingsValue): void => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)) }
    catch (_error: unknown) { setFailed(true); return }
    setSettings(next)
    setFailed(false)
  }
  return <section className={css.profileField} aria-labelledby={`${id}-heading`}>
    <h3 id={`${id}-heading`} className={css.defaultsHeading}>{t('recording.settings')}</h3>
    <span className={css.profileFieldHint}>{t('recording.settings.hint')}</span>
    <div className={css.profileField}>
      <label className={css.profileFieldLabel} htmlFor={`${id}-frame-rate`}>{t('recording.settings.frameRate')}</label>
      <Select id={`${id}-frame-rate`} value={settings.frameRate}
        options={FRAME_RATES.map(rate => ({ value: rate, label: t('recording.settings.fps', { rate }) }))}
        onChange={(value) => {
          const frameRate = FRAME_RATES.find(rate => rate === value)
          if (frameRate !== undefined) save({ ...settings, frameRate })
        }} />
    </div>
    <Checkbox checked={settings.clicks} label={t('recording.settings.clicks')}
      onChange={(clicks) => { save({ ...settings, clicks }) }} />
    <div className={css.profileField}>
      <Checkbox checked={settings.keys} label={t('recording.settings.keys')}
        onChange={(keys) => { save({ ...settings, keys }) }} />
      <span className={css.profileFieldHint}>{t('recording.settings.keyHint')}</span>
    </div>
    {failed && <span className={css.profileFieldError} role="alert">{t('recording.settings.saveFailed')}</span>}
  </section>
}

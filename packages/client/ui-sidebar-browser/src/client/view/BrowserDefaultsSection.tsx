/** Settings for new Desktop Browser tabs. */
import { useId, useState, type ReactNode } from 'react'
import { Button, Input, Select, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import { BROWSER_APPEARANCES, BROWSER_DIMENSION_BOUNDS, BROWSER_VIEWPORT_PRESETS, browserDimension,
  readBrowserDefaults, saveBrowserDefaults, ZOOM_PRESETS, type BrowserDefaults } from '../browser/defaults.ts'
import { BROWSER_SEARCH_ENGINES, browserCustomSearchUrl, MAX_CUSTOM_SEARCH_URL_LENGTH } from '../browser/search.ts'
import type { BrowserInjected } from '../browser/BrowserController.ts'
import type { WorkspaceSource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { BrowserProjectAccessBridge } from '../../types.ts'
import { BrowserProjectAccess } from './BrowserProjectAccess.tsx'
import { BrowserRecordingSettings } from './BrowserRecordingSettings.tsx'
import css from './Browser.module.css'

/** Profile catalog and refresh command for the default-profile picker. */
export type BrowserDefaultsInjected = Pick<BrowserInjected, 'hooks'> & {
  readonly reloadProfiles: () => Promise<void>
  readonly projectAccess: BrowserProjectAccessBridge | undefined
  readonly projects: WorkspaceSource | undefined
}

/** Render browser settings with the current saved-profile choices.
 * @param props - browser locale and profile catalog.
 * @returns the installation-local browser settings.
 */
export function BrowserDefaultsSection({ t, useWebsiteProfiles, reloadProfiles, renderSlot, projectAccess, projects }: PropsLocale<'sidebarBrowser'>
  & InjectFace<BrowserDefaultsInjected> & PropsRenderSlots<'settings.browser.link-opening'>): ReactNode {
  const id = useId()
  const [defaults, setDefaults] = useState(readBrowserDefaults)
  const [widthText, setWidthText] = useState(() => String(defaults.customDimensions.width))
  const [heightText, setHeightText] = useState(() => String(defaults.customDimensions.height))
  const [customSearchText, setCustomSearchText] = useState(() => defaults.customSearchUrl ?? '')
  const [editingFirstCustomSearch, setEditingFirstCustomSearch] = useState(false)
  const [failed, setFailed] = useState(false)
  const profileState = useWebsiteProfiles(current => current)
  const selectedProfile = profileState.profiles.find(profile => profile.id === defaults.profileId)
  const width = browserDimension(widthText)
  const height = browserDimension(heightText)
  const customSearchUrl = browserCustomSearchUrl(customSearchText)
  const save = (next: BrowserDefaults): boolean => {
    try { saveBrowserDefaults(next) }
    catch (_error: unknown) { setFailed(true); return false }
    setDefaults(next)
    setFailed(false)
    return true
  }
  return <section className={css.profileForm} aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`} className={css.defaultsHeading}>{t('defaults.title')}</h3>
    <div className={css.profileField}>
      <label className={css.profileFieldLabel} htmlFor={`${id}-profile`}>{t('defaults.profile')}</label>
      <Select id={`${id}-profile`} value={selectedProfile?.id ?? ''}
        disabled={profileState.phase !== 'ready'}
        options={[
          { value: '', label: t('defaults.profile.none') },
          ...profileState.profiles.map(profile => ({
            value: profile.id, label: profile.accountLabel === '' ? profile.name : `${profile.name} (${profile.accountLabel})`,
          })),
        ]}
        onChange={(value) => {
          const profile = profileState.profiles.find(candidate => candidate.id === value)
          if (value === '' || profile !== undefined) save({ ...defaults, profileId: profile?.id })
        }} />
      <span className={css.profileFieldHint}>{t('defaults.profile.hint')}</span>
      {profileState.phase === 'failed' && <div className={css.profileActions}>
        <span className={css.profileFieldError} role="alert">{t('profiles.loadFailed')}</span>
        <Button size="sm" variant="outline" onClick={() => { void reloadProfiles() }}>{t('retry')}</Button>
      </div>}
    </div>
    <p className={css.profileFieldHint}>{t('defaults.description')}</p>
    <div className={css.profileField}>
      <label className={css.profileFieldLabel} htmlFor={`${id}-zoom`}>{t('defaults.zoom')}</label>
      <Select id={`${id}-zoom`} value={String(Math.round(defaults.zoomFactor * 100))}
        options={ZOOM_PRESETS.map(percent => ({ value: String(percent), label: t('page.zoom.percent', { percent }) }))}
        onChange={(value) => { save({ ...defaults, zoomFactor: Number(value) / 100 }) }} />
    </div>
    <div className={css.profileField}>
      <label className={css.profileFieldLabel} htmlFor={`${id}-viewport`}>{t('defaults.viewport')}</label>
      <Select id={`${id}-viewport`} value={defaults.viewport}
        options={BROWSER_VIEWPORT_PRESETS.map(value => ({ value, label: t(`defaults.viewport.${value}`) }))}
        onChange={(value) => {
          const viewport = BROWSER_VIEWPORT_PRESETS.find(choice => choice === value)
          if (viewport !== undefined) save({ ...defaults, viewport })
        }} />
    </div>
    {defaults.viewport === 'custom' && <div className={css.profileField}>
      <div className={css.defaultsDimensions}>
        <div className={css.profileField}>
          <label className={css.profileFieldLabel} htmlFor={`${id}-width`}>{t('defaults.width')}</label>
          <Input id={`${id}-width`} value={widthText} inputMode="numeric" maxLength={4}
            aria-invalid={width === undefined} aria-describedby={`${id}-dimension-hint`}
            onChange={(event) => { setWidthText(event.currentTarget.value) }} />
        </div>
        <div className={css.profileField}>
          <label className={css.profileFieldLabel} htmlFor={`${id}-height`}>{t('defaults.height')}</label>
          <Input id={`${id}-height`} value={heightText} inputMode="numeric" maxLength={4}
            aria-invalid={height === undefined} aria-describedby={`${id}-dimension-hint`}
            onChange={(event) => { setHeightText(event.currentTarget.value) }} />
        </div>
      </div>
      <span id={`${id}-dimension-hint`} className={css.profileFieldHint}>{t('defaults.dimensionHint', BROWSER_DIMENSION_BOUNDS)}</span>
      <div className={css.profileActions}>
        <Button size="sm" disabled={width === undefined || height === undefined
          || (width === defaults.customDimensions.width && height === defaults.customDimensions.height)} onClick={() => {
          if (width !== undefined && height !== undefined) save({ ...defaults, customDimensions: { width, height } })
        }}>{t('defaults.applySize')}</Button>
      </div>
    </div>}
    <div className={css.profileField}>
      <label className={css.profileFieldLabel} htmlFor={`${id}-appearance`}>{t('defaults.appearance')}</label>
      <Select id={`${id}-appearance`} value={defaults.appearance}
        options={BROWSER_APPEARANCES.map(value => ({ value, label: t(`defaults.appearance.${value}`) }))}
        onChange={(value) => {
          const appearance = BROWSER_APPEARANCES.find(choice => choice === value)
          if (appearance !== undefined) save({ ...defaults, appearance })
        }} />
    </div>
    <div className={css.profileField}>
      <label className={css.profileFieldLabel} htmlFor={`${id}-search`}>{t('defaults.search')}</label>
      <Select id={`${id}-search`} value={editingFirstCustomSearch ? 'custom' : defaults.searchEngine}
        options={BROWSER_SEARCH_ENGINES.map(value => ({ value, label: t(`defaults.search.${value}`) }))}
        onChange={(value) => {
          const searchEngine = BROWSER_SEARCH_ENGINES.find(engine => engine === value)
          if (searchEngine === undefined) return
          if (searchEngine === 'custom' && defaults.customSearchUrl === undefined) {
            setEditingFirstCustomSearch(true)
          } else if (save({ ...defaults, searchEngine })) {
            setEditingFirstCustomSearch(false)
          }
        }} />
      <span className={css.profileFieldHint}>{t('defaults.searchHint')}</span>
    </div>
    {(editingFirstCustomSearch || defaults.searchEngine === 'custom') && <div className={css.profileField}>
      <label className={css.profileFieldLabel} htmlFor={`${id}-search-url`}>{t('defaults.customSearchUrl')}</label>
      <Input id={`${id}-search-url`} value={customSearchText} inputMode="url" spellCheck={false}
        maxLength={MAX_CUSTOM_SEARCH_URL_LENGTH} aria-describedby={`${id}-search-url-hint`}
        aria-invalid={customSearchText.trim() !== '' && customSearchUrl === undefined}
        onChange={(event) => { setCustomSearchText(event.currentTarget.value) }} />
      <span id={`${id}-search-url-hint`} className={css.profileFieldHint}>{t('defaults.customSearchHint')}</span>
      <div className={css.profileActions}>
        <Button size="sm" disabled={customSearchUrl === undefined || customSearchUrl === defaults.customSearchUrl} onClick={() => {
          if (customSearchUrl !== undefined && save({ ...defaults, searchEngine: 'custom', customSearchUrl })) {
            setCustomSearchText(customSearchUrl)
            setEditingFirstCustomSearch(false)
          }
        }}>{t('defaults.saveSearchUrl')}</Button>
      </div>
    </div>}
    {renderSlot('settings.browser.link-opening', {})}
    <div className={css.profileField}>
      <div className={css.defaultsToggle}>
        <span className={css.profileFieldLabel}>{t('defaults.autoShowFloatingPreview')}</span>
        <Switch label={t('defaults.autoShowFloatingPreview')} checked={defaults.autoShowFloatingPreview}
          onChange={(autoShowFloatingPreview) => { save({ ...defaults, autoShowFloatingPreview }) }} />
      </div>
      <span className={css.profileFieldHint}>{t('defaults.autoShowFloatingPreviewHint')}</span>
    </div>
    {failed && <span className={css.profileFieldError} role="alert">{t('defaults.saveFailed')}</span>}
    <BrowserRecordingSettings t={t} />
    {projectAccess !== undefined && projects !== undefined && <BrowserProjectAccess t={t} access={projectAccess} projects={projects} />}
  </section>
}

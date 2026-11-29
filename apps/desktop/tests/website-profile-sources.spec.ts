/** Tests for detecting supported Windows profile layouts from metadata alone. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { discoverWebsiteSignInSources } from '../src/website-profile-sources.ts'

it('finds named Firefox, Zen and Helium profiles without opening their cookie databases', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sign-in-sources-'))
  const roaming = join(root, 'roaming')
  const local = join(root, 'local')
  const firefox = join(roaming, 'Mozilla', 'Firefox')
  const zen = join(roaming, 'zen')
  const helium = join(local, 'imput', 'Helium', 'User Data')
  const work = join(firefox, 'Profiles', 'work', 'cookies.sqlite')
  const study = join(zen, 'Profiles', 'study', 'cookies.sqlite')
  const personal = join(helium, 'Profile 1', 'Network', 'Cookies')
  const outside = join(roaming, 'Mozilla', 'outside', 'cookies.sqlite')
  try {
    for (const path of [work, study, personal, outside]) {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, 'profile discovery does not parse this file')
    }
    await writeFile(join(firefox, 'profiles.ini'), [
      '[Profile0]', 'Name=Work', 'IsRelative=1', 'Path=Profiles/work',
      '[Profile1]', 'Name=Outside', 'IsRelative=1', 'Path=../outside',
      '[Profile2]', 'Name=Missing', 'IsRelative=1', 'Path=Profiles/missing',
    ].join('\r\n'))
    await writeFile(join(helium, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Profile 1': { name: 'Personal' } } } }))
    expect(await discoverWebsiteSignInSources(roaming, local)).toEqual([
      { browser: 'firefox', name: 'Work', path: work },
      { browser: 'zen', name: 'study', path: study },
      { browser: 'helium', name: 'Personal', path: join(helium, 'Profile 1') },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

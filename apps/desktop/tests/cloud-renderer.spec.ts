import { createHash, webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'

const html = readFileSync(new URL('../renderer/cloud.html', import.meta.url), 'utf8')
const script = readFileSync(new URL('../renderer/cloud.js', import.meta.url), 'utf8')
const patch = '+<script>unchanged text</script>\n'
const sha = createHash('sha256').update(patch).digest('hex')
const revision = 'a'.repeat(40)
const grant = 'hc_' + 'x'.repeat(43)
let dom: JSDOM
afterEach(() => { dom.window.close() })

const invitation = 'hi_' + 'y'.repeat(43)
function requestBody(init: RequestInit) {
  if (typeof init.body !== 'string') throw new Error('Expected a JSON string')
  return JSON.parse(init.body) as Record<string, string>
}

function setup(phaseThree = false, profiles = false) {
  dom = new JSDOM(html, { url: 'dsh-app://cloud/cloud.html', runScripts: 'outside-only' })
  const w = dom.window
  const task = {
    id: 'task', path: 'file.js', status: 'ready', title: 'Fix', revision,
    created: 123, patch_sha256: sha, decision: '', publication: '', pr_number: 0,
  }
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://example.org/harnessy-cloud/v1')
    const data = requestBody(init)
    expect(init).toMatchObject({ redirect: 'error', credentials: 'omit',
      headers: { Authorization: 'Bearer ' + (data.action === 'redeem' ? invitation : grant) } })
    if (data.action === 'redeem') return Response.json({ token: grant })
    if (data.action === 'publish') {
      expect(data).toEqual({ action: 'publish', sha, id: task.id })
      task.publication = 'created'
      task.pr_number = 42
      return Response.json({ id: task.id })
    }
    if (data.action === 'head') return Response.json({ revision })
    if (data.action === 'preview') return Response.json({ id: task.id, sha, patch })
    if (data.action === 'review') {
      expect(data.sha).toBe(sha)
      task.decision = data.decision!
      return Response.json({ id: task.id, decision: task.decision })
    }
    if (data.action === 'submit') throw new Error('lost response')
    if (profiles) return Response.json({ repository: 'demo/test', files: [task.path],
      threshold: 95, accounts: [
        { name: 'work', available: false, checked: 123, windows: [{ used: 95, minutes: 300, reset: 2000000000 }] },
        { name: 'second', available: true, checked: 123, windows: [{ used: 20, minutes: 10080 }] },
      ], tasks: [{ ...task, account: 'second' }] })
    if (phaseThree) return Response.json({ repository: 'demo/test', files: [task.path, 'other.js', 'extra.js'],
      max_files: 2, can_publish: true, tasks: [task] })
    return Response.json({ repository: 'demo/test', files: [task.path], tasks: [task] })
  })
  Object.assign(w.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  Object.assign(w, { fetch, TextDecoder, TextEncoder, AbortSignal, AbortController })
  Object.defineProperty(w, 'crypto', { value: webcrypto })
  w.eval(script)
  const get = (selector: string) => w.document.querySelector<HTMLInputElement>(selector)!
  const click = async (selector: string) => {
    get(selector).click()
    await vi.waitFor(() => { expect(get('progress').hidden).toBe(true) })
  }
  const login = async (url = 'https://example.org') => {
    get('#origin').value = url
    get('#token').value = phaseThree ? invitation : grant
    await click('#login button')
  }
  return { get, click, login, fetch, task }
}

it.each(['approved', 'rejected'])('reviews the exact patch and gates export for %s', async (decision) => {
  const { login, get, click, fetch } = setup()
  await login('http://example.org')
  expect(fetch).not.toHaveBeenCalled()
  await login()
  expect(get('#token').value).toBe('')
  expect(get('#profiles').hidden).toBe(true)
  await click('#tasks button')
  expect(get('#patch').textContent).toBe(patch)
  expect(get('#patch').childElementCount).toBe(0)
  expect(get('#export').hidden).toBe(true)
  await click(decision === 'approved' ? '#approve' : '#reject')
  expect(get('#approve').hidden).toBe(true)
  expect(get('#publish').hidden).toBe(true)
  expect(get('#export').hidden).toBe(decision !== 'approved')
})

it('withholds a corrupted patch', async () => {
  const { login, get, task, click } = setup()
  task.patch_sha256 = 'b'.repeat(64)
  await login()
  await click('#tasks button')
  expect(get('article').hidden).toBe(true)
  expect(get('#error').hidden).toBe(false)
})

it('requires refresh after lost delivery and preserves the request ID on manual retry', async () => {
  const { login, get, click, fetch } = setup()
  await login()
  await click('#resolve')
  get('#draft').value = 'Fix'
  get('#draft').dispatchEvent(new dom.window.Event('input'))
  await click('#send')
  expect(get('#send').disabled).toBe(true)
  expect(get('#error').textContent).toContain('Delivery unclear')
  await click('#refresh')
  await click('#send')
  const posts = fetch.mock.calls.map(([, init]) => requestBody(init))
    .filter(post => post.action === 'submit')
  expect(posts).toHaveLength(2)
  expect(posts[0]).toEqual(posts[1])
  expect(posts[0]).toMatchObject({ path: 'file.js', revision })
  expect(posts[0]?.request).toMatch(/^[a-f0-9]{32}$/u)
})

it('redeems once and keeps the selected files through refresh', async () => {
  const { login, get, click, fetch } = setup(true)
  await login()
  expect(get('#token').value).toBe('')
  await click('#files label:nth-child(2) input')
  expect(get('#files label:nth-child(3) input').disabled).toBe(true)
  await click('#refresh')
  await click('#resolve')
  get('#draft').value = 'Update both'
  get('#draft').dispatchEvent(new dom.window.Event('input'))
  await click('#send')
  const calls = fetch.mock.calls.map(([, init]) => requestBody(init))
  expect(calls.filter(call => call.action === 'redeem')).toEqual([{ action: 'redeem' }])
  expect(calls.at(-1)).toMatchObject({ action: 'submit', paths: ['file.js', 'other.js'], revision })
})

it('requires explicit confirmation after approval, then displays one draft', async () => {
  const { login, get, click, fetch } = setup(true)
  await login()
  await click('#tasks button')
  expect(get('#publish').hidden).toBe(true)
  await click('#approve')
  expect(get('#publish').hidden).toBe(false)
  const count = fetch.mock.calls.length
  await click('#publish')
  await click('#dismiss')
  expect(fetch.mock.calls).toHaveLength(count)
  await click('#publish')
  await click('#create')
  expect(get('#publication').textContent).toBe('https://github.com/demo/test/pull/42')
  expect(get('#publish').hidden).toBe(true)
})

it('shows project usage, retains a pin on refresh and binds it to the request ID', async () => {
  const { login, get, click, fetch } = setup(false, true)
  await login()
  expect(get('#profiles').hidden).toBe(false)
  expect(get('#account').value).toBe('')
  expect(get('#usage').textContent).toContain('95% used')
  expect(get('#usage').textContent).toContain('Resets')
  const meter = dom.window.document.querySelector<HTMLMeterElement>('#usage .unavailable meter')!
  expect(meter.value).toBeGreaterThan(meter.high)
  expect(get('#tasks').textContent).toContain('Codex account · second')
  await click('#resolve')
  get('#draft').value = 'Fix'
  get('#draft').dispatchEvent(new dom.window.Event('input'))
  await click('#send')
  await click('#refresh')
  get('#account').value = 'second'
  get('#account').dispatchEvent(new dom.window.Event('change'))
  await click('#refresh')
  expect(get('#routing').textContent).toContain('this account only')
  await click('#send')
  const posts = fetch.mock.calls.map(([, init]) => requestBody(init))
    .filter(post => post.action === 'submit')
  expect(posts).toHaveLength(2)
  expect(posts[0]).not.toHaveProperty('account')
  expect(posts[1]?.account).toBe('second')
  expect(posts[0]?.request).not.toBe(posts[1]?.request)
})

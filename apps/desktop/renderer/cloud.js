/** Private, single-project client. Keep the grant and pending requests in memory only. */
const labels = {
  title: ['Cloud', '云端'],
  local: ['Local', '本地'],
  connect: ['Connect', '连接'],
  disconnect: ['Disconnect', '断开连接'],
  origin: ['Gateway HTTPS address', '网关 HTTPS 地址'],
  token: ['Device token', '设备令牌'],
  help: ['Use your private gateway and a token for this device. Closing this view clears your sign-in.', '使用私有网关和本设备的令牌。关闭此页面后将清除登录信息。'],
  auth: ['Check the HTTPS address and device token.', '请检查 HTTPS 地址和设备令牌。'],
  git_error: ['Check the read-only GitHub connection and refresh the commit.', '请检查 GitHub 只读连接并刷新提交。'],
  conflict: ['Already reviewed. Refresh to see the decision.', '已完成审核。请刷新查看结果。'],
  error: ['The gateway declined the request. Refresh and check project access or queue capacity.', '网关拒绝了请求。请刷新并检查项目权限或队列容量。'],
  network: ['Could not verify the response. Check the connection and refresh.', '无法验证响应。请检查连接并刷新。'],
  unknown: ['Delivery unclear. Refresh and check history before sending again.', '发送状态未知。再次发送前，请刷新并查看历史记录。'],
  resolve: ['Get latest commit', '获取最新提交'],
  draft: ['Describe the change', '描述所需更改'],
  send: ['Run in Codex Cloud', '在 Codex Cloud 中运行'],
  notice: ['The selected file and instructions will be sent to Codex Cloud. No automatic commits or pushes.', '所选文件和指令将发送至 Codex Cloud。不会自动提交或推送。'],
  history: ['Recent tasks', '最近的任务'],
  empty: ['No tasks yet', '暂无任务'],
  refresh: ['Refresh', '刷新'],
  cancel: ['Cancel', '取消'],
  preview: ['View patch', '查看补丁'],
  back: ['Back to tasks', '返回任务列表'],
  review: ['Your decision is final for this patch. Approval allows export. It does not change GitHub.', '此补丁的审核结果无法更改。通过后可导出，不会更改 GitHub。'],
  approve: ['Approve', '通过'],
  reject: ['Reject', '拒绝'],
  export: ['Save patch', '保存补丁'],
  queued: ['Queued', '已排队'],
  fetching: ['Fetching file', '正在获取文件'],
  requesting: ['Running in Codex Cloud', '正在 Codex Cloud 中运行'],
  verifying: ['Verifying patch', '正在验证补丁'],
  failed: ['Failed', '失败'],
  cancelled: ['Cancelled', '已取消'],
  uncertain: ['Outcome unknown · Check Codex before retrying', '结果未知 · 重试前请检查 Codex'],
  ready: ['Ready for review', '待审核'],
  approved: ['Approved', '已通过'],
  declined: ['Rejected', '已拒绝'],
  file: ['Source file', '源文件'],
  newtask: ['New task', '新任务'],
}
const language = new URL(location.href).searchParams.get('lang') === 'zh-CN' ? 1 : 0
document.documentElement.lang = language ? 'zh-CN' : 'en'
const text = key => labels[key]?.[language] ?? key
const get = selector => document.querySelector(selector)
for (const node of document.querySelectorAll('[data-label]')) node.textContent = text(node.dataset.label)

let endpoint
let token
let busy = false
let uncertain = false
let active = false
let revision = ''
let preview
let pending
let timer
let request

function renderControls() {
  get('progress').hidden = !busy
  for (const field of document.querySelectorAll('input, button, select, textarea')) {
    field.disabled = busy && field.id !== 'disconnect' && !(field.id === 'draft' && !sending)
    if (uncertain && field.matches('#approve, #reject, .cancel')) field.disabled = true
  }
  const draft = get('#draft').value
  get('#send').disabled = busy || uncertain || !revision || !draft.trim() || new TextEncoder().encode(draft).length > 4096
}

function report(message) {
  get('#error').textContent = message
  get('#error').hidden = !message
}

class Refused extends Error {}

async function post(action, fields = {}) {
  const response = await fetch(endpoint, {
    method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(22000)]),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...fields }),
  })
  if (response.status === 401) throw new Refused(text('auth'))
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let raw = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 524288) {
      await reader.cancel()
      throw new Error()
    }
    raw += decoder.decode(value, { stream: true })
  }
  const data = JSON.parse(raw + decoder.decode())
  if (response.status === 400) {
    if (['github_unavailable', 'refresh_revision'].includes(data.error)) throw new Refused(text('git_error'))
    throw new Refused(text(data.error === 'review_conflict' ? 'conflict' : 'error'))
  }
  if (!response.ok) throw new Error()
  return data
}

let sending = false
async function run(operation, mutation = false) {
  if (busy || (mutation && uncertain)) return
  clearTimeout(timer)
  busy = true
  sending = mutation
  request = new AbortController()
  report('')
  renderControls()
  try {
    await operation()
    if (mutation) {
      mutation = false
      await sync()
    }
    if (active && !preview && !uncertain) timer = setTimeout(() => run(sync), 5000)
  } catch (error) {
    if (get('#connected').hidden) token = undefined
    if (mutation && !(error instanceof Refused)) uncertain = true
    report(uncertain ? text('unknown') : error instanceof Refused ? error.message : text('network'))
  } finally {
    busy = false
    sending = false
    renderControls()
  }
}

function element(tag, content) {
  const node = document.createElement(tag)
  node.textContent = content
  return node
}

function taskRow(task) {
  const row = document.createElement('div')
  const status = task.decision === 'rejected' ? 'declined' : task.decision || task.status
  row.append(element('b', text(status)), element('strong', task.title),
    element('small', task.path + ' · ' + task.revision.slice(0, 12) + ' · ' + new Date(task.created * 1000).toLocaleString()))
  if (task.reason) row.append(element('small', task.reason))
  if (['queued', 'fetching'].includes(task.status)) {
    const cancel = element('button', text('cancel'))
    cancel.className = 'cancel'
    cancel.onclick = () => run(() => post('cancel', { id: task.id }), true)
    row.append(cancel)
  }
  if (task.status === 'ready') {
    const button = element('button', text('preview'))
    button.onclick = () => run(async () => {
      const data = await post('preview', { id: task.id })
      const bytes = new TextEncoder().encode(data.patch)
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const sha = Array.from(hash, value => value.toString(16).padStart(2, '0')).join('')
      if (data.id !== task.id || sha !== task.patch_sha256 || sha !== data.sha) throw new Error()
      showPreview({ ...data, task })
      get('#back').focus()
    })
    row.append(button)
  }
  return row
}

function showPreview(data) {
  preview = data
  get('article').hidden = !data
  get('.columns').hidden = Boolean(data)
  get('#patch').textContent = data?.patch ?? ''
  if (!data) return
  get('#subject').textContent = data.task.title
  get('#commit').textContent = data.task.path + ' @ ' + data.task.revision
  get('#checksum').textContent = 'SHA-256 ' + data.sha
  get('#decision').textContent = text(data.decision === 'rejected' ? 'declined' : data.decision || 'review')
  get('#approve').hidden = get('#reject').hidden = Boolean(data.decision)
  get('#export').hidden = data.decision !== 'approved'
}

async function sync() {
  const data = await post('sync')
  const selected = get('#file').value
  const rows = data.tasks.map(taskRow)
  if (rows.length === 0) rows.push(element('p', text('empty')))
  get('#tasks').replaceChildren(...rows)
  get('#repo').textContent = data.repository
  get('#file').replaceChildren(...data.files.map(file => new Option(file, file)))
  if (data.files.includes(selected)) get('#file').value = selected
  if (preview) {
    const task = data.tasks.find(item => item.id === preview.id && item.patch_sha256 === preview.sha)
    showPreview(task && { ...preview, decision: task.decision })
  }
  active = data.tasks.some(task => ['queued', 'fetching', 'requesting', 'verifying'].includes(task.status))
  get('#login').hidden = true
  get('#disconnect').hidden = get('#connected').hidden = false
  uncertain = false
}

get('#login').onsubmit = event => {
  event.preventDefault()
  const origin = get('#origin').value.trim()
  const secret = get('#token').value.trim()
  get('#token').value = ''
  if (!/^https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?\/?$/u.test(origin) || !URL.canParse(origin)
    || !/^hc_[a-zA-Z0-9_-]{43}$/u.test(secret)) return report(text('auth'))
  endpoint = new URL('/harnessy-cloud/v1', origin).href
  token = secret
  void run(sync)
}
get('#disconnect').onclick = () => {
  token = undefined
  request?.abort()
  clearTimeout(timer)
  location.reload()
}
get('#refresh').onclick = () => run(sync)
get('#back').onclick = () => {
  showPreview()
  void run(sync)
}
get('#draft').oninput = renderControls
get('#resolve').onclick = () => run(async () => {
  revision = ''
  get('#revision').textContent = ''
  const data = await post('head')
  if (!/^[a-f0-9]{40}$/u.test(data.revision)) throw new Error()
  revision = data.revision
  get('#revision').textContent = revision.slice(0, 12)
  get('#revision').title = revision
})
get('#compose').onsubmit = event => {
  event.preventDefault()
  if (get('#send').disabled) return
  void run(async () => {
    const fields = { revision, instruction: get('#draft').value, path: get('#file').value }
    const key = JSON.stringify(fields)
    if (pending?.key !== key) pending = { key, id: crypto.randomUUID().replaceAll('-', '') }
    const result = await post('submit', { ...fields, request: pending.id })
    if (!result.id) throw new Error()
    pending = undefined
    get('#draft').value = ''
  }, true)
}
for (const [selector, decision] of [['#approve', 'approved'], ['#reject', 'rejected']]) {
  get(selector).onclick = () => run(async () => {
    const { id, sha } = preview
    await post('review', { id, sha, decision })
    showPreview({ ...preview, decision })
  }, true)
}
get('#export').onclick = () => {
  if (preview?.decision !== 'approved') return
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([preview.patch], { type: 'application/octet-stream' }))
  link.download = 'harnessy-' + preview.sha.slice(0, 12) + '.diff'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

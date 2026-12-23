import { request as http } from 'node:http'
import { request as https } from 'node:https'

export class UserError extends Error {}
export type Row = Record<string, unknown>
export function isRow(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function records(value: unknown): Row[] {
  if (Array.isArray(value)) return value.filter(isRow)
  if (!isRow(value)) return []
  return Object.entries(value).flatMap(([id, row]) => isRow(row) ? [{ id, ...row }] : [])
}
export function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
}
export function numericId(value: unknown): number | undefined {
  const id = text(isRow(value) ? value.id : value)
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : undefined
}

interface Reply { status: number; bytes: Buffer; type: string }
const maxJson = 6 * 1024 * 1024
export const maxFile = 5 * 1024 * 1024

// Never use a URL from an issue as a request target or follow an HTTP redirect.
function send(url: URL, cap: number, token?: string, login?: string): Promise<Reply> {
  const request = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = request(url, {
      agent: false,
      signal: AbortSignal.timeout(12_000),
      method: login ? 'POST' : 'GET',
      headers: {
        ...(token ? { Token: token } : {}),
        ...(login ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(login) } : {})
      }
    }, res => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (buf: Buffer) => {
        size += buf.length
        if (size > cap) {
          reject(new UserError('响应超过大小限制，已中止下载。'))
          res.destroy()
          return
        }
        chunks.push(buf)
      })
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        bytes: Buffer.concat(chunks),
        type: (res.headers['content-type'] ?? '').split(';')[0]!.toLowerCase()
      }))
      res.on('error', () => reject(new UserError('禅道响应中断，请重试。')))
    })
    req.on('error', (error: NodeJS.ErrnoException) => {
      const code = error.code === 'ABORT_ERR' ? '请求超时' : error.code ?? '连接错误'
      reject(new UserError('无法连接禅道（' + code + '），请核对地址和当前 VPN。'))
    })
    req.end(login)
  })
}

function success(reply: Reply): void {
  if (reply.status >= 300 && reply.status < 400) throw new UserError('禅道返回重定向，请核对站点根路径和登录方式。')
  if (reply.status === 401) throw new UserError('禅道认证失败或令牌已过期，检查本机凭据。')
  if (reply.status === 403) throw new UserError('当前账号没有访问权限。')
  if (reply.status < 200 || reply.status >= 300) throw new UserError('禅道请求失败，HTTP ' + reply.status)
}
// Some versions append an HTML diagnostics block to the JSON view.
// Find the outer object's closing brace without interpreting anything after it.
function viewJson(raw: string): string {
  const s = raw.trimStart()
  if (!s.startsWith('{')) return s
  let depth = 0, quoted = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted && c === '\\') { i++; continue }
    if (c === '"') quoted = !quoted
    if (quoted) continue
    if (c === '{') depth++
    if (c === '}' && --depth === 0) {
      const tail = s.slice(i + 1).trimStart()
      return !tail || tail.startsWith('<') ? s.slice(0, i + 1) : s
    }
  }
  return s
}

function json(reply: Reply, view = false): Row {
  success(reply)
  let result: unknown
  try {
    const raw = reply.bytes.toString('utf8')
    result = JSON.parse(view ? viewJson(raw) : raw)
  } catch {
    throw new UserError('响应不是 JSON，请检查站点根路径及 REST API v1。')
  }
  if (!isRow(result) || result.error || result.status === 'fail') throw new UserError('禅道未返回有效数据，请检查账号权限、参数和接口版本。')
  return result
}

function siteRoot(value: string): string {
  const url = URL.parse(value.trim())
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      /\.php(?:\/|$)|\.html$/i.test(url.pathname)) {
    throw new UserError('请提供含安装子目录的禅道根地址，不要填写工单链接。')
  }
  return url.href.replace(/\/+$/, '')
}

export class ZenTao {
  private readonly linkRoots: string[]
  readonly base: string
  readonly account: string
  private readonly password?: string
  private token?: string
  private pendingLogin?: Promise<string>
  private readonly httpAllowed: boolean

  constructor(env: NodeJS.ProcessEnv) {
    this.base = siteRoot(env.ZENTAO_BASE_URL ?? '')
    // Aliases only help parse pasted links. Credentials always go to this.base.
    const aliases = (env.ZENTAO_LINK_ALIASES ?? '').split(';').filter(value => value.trim()).map(siteRoot)
    this.linkRoots = [this.base, ...aliases].sort((a, b) => b.length - a.length)
    this.account = env.ZENTAO_ACCOUNT?.trim() ?? ''
    this.token = env.ZENTAO_TOKEN?.trim() || undefined
    this.password = this.token ? undefined : env.ZENTAO_PASSWORD
    this.httpAllowed = this.base.startsWith('https://') || env.ZENTAO_ALLOW_HTTP === '1'
  }

  private parseLink(input: string) {
    const link = URL.parse(input)
    if (!link || link.username || link.password) return
    const base = this.linkRoots.find(root => link.href.startsWith(root + '/'))
    if (base) return { link, relative: link.href.slice(base.length + 1).split(/[?#]/)[0]! }
  }

  parseList(input: string): { kind: 'my' } | { kind: 'project'; id: number } {
    const parsed = this.parseLink(input)
    if (parsed) {
      const { link, relative } = parsed
      const q = link.searchParams
      if (relative === 'my-work-bug.html' ||
        (relative === 'index.php' && q.get('m') === 'my' && q.get('f') === 'work' && q.get('mode') === 'bug')) {
        return { kind: 'my' }
      }
      const id = numericId(/^project-bug-(\d+)(?:-[\w-]+)?\.html$/i.exec(relative)?.[1]) ??
        (relative === 'index.php' && q.get('m') === 'project' && q.get('f') === 'bug'
          ? numericId(q.get('projectID') ?? q.get('projectId')) : undefined)
      if (id) return { kind: 'project', id }
    }
    throw new UserError('需要本站的我的 Bug 或项目 Bug 列表链接。')
  }

  parseBug(input: number | string): number {
    const id = numericId(input)
    if (id) return id
    const parsed = this.parseLink(String(input))
    if (parsed) {
      const { link, relative } = parsed
      const pathId = numericId(/^bug-view-(\d+)(?:-[\w-]+)?\.html$/.exec(relative)?.[1])
      if (pathId) return pathId
      if (relative === 'index.php' && link.searchParams.get('m') === 'bug' && link.searchParams.get('f') === 'view') {
        const queryId = numericId(link.searchParams.get('bugID') ?? link.searchParams.get('bugId'))
        if (queryId) return queryId
      }
    }
    throw new UserError('需要正整数 Bug ID 或已配置站点的禅道 Bug 链接。')
  }

  private endpoint(path: string): URL {
    return new URL(this.base + '/api.php/v1' + path)
  }

  async doctor(id: number) {
    const home = await send(new URL(this.base + '/'), maxJson)
    const api = await send(this.endpoint('/bugs/' + id), maxJson)
    const authChallenge = api.status === 401 && api.type === 'application/json'
    const reachable = home.status >= 200 && home.status < 400 &&
      (authChallenge || (api.status === 200 && api.type === 'application/json' && numericId(json(api).id) === id))
    return { home: home.status, api: api.status, authChallenge, reachable, authenticated: false }
  }

  private async signIn(): Promise<string> {
    if (!this.account || !this.password) throw new UserError('尚未配置凭据。请在本机配置账号及密码或 Token，勿发到对话中。')
    const data = JSON.stringify({ account: this.account, password: this.password })
    const value = json(await send(this.endpoint('/tokens'), maxJson, undefined, data))
    const token = text(value.token)
    if (!token) throw new UserError('登录未获取 Token，请检查本机凭据或禅道认证方式。')
    this.token = token
    return token
  }
  private authenticate() {
    if (!this.httpAllowed) throw new UserError('拒绝通过 HTTP 发送凭据。请使用 HTTPS，或在确认受保护的网络后显式允许 HTTP。')
    if (this.token) return Promise.resolve(this.token)
    this.pendingLogin ??= this.signIn().finally(() => { this.pendingLogin = undefined })
    return this.pendingLogin
  }
  private get(path: string, limit: number) {
    return this.read(this.endpoint(path), limit)
  }
  private async read(url: URL, limit: number): Promise<Reply> {
    const used = await this.authenticate()
    let reply = await send(url, limit, used)
    if (reply.status === 401 && this.password) {
      if (this.token === used) this.token = undefined
      reply = await send(url, limit, await this.authenticate())
    }
    success(reply)
    return reply
  }
  async detail(id: number) {
    const row = json(await this.get('/bugs/' + id, maxJson))
    if (numericId(row.id) !== id) throw new UserError('工单编号与响应不一致。')
    return row
  }
  async file(id: number) {
    const reply = await this.get('/files/' + id, maxFile)
    if (reply.type === 'text/html' || reply.type === 'application/json' || !reply.bytes.length) {
      throw new UserError('附件接口未返回文件，请检查权限或版本。')
    }
    return reply.bytes
  }
  async myBugs(page: number, limit: number) {
    // Enterprise 8.1 exposes this cross-project list through the JSON view.
    const path = '/my-work-bug-assignedTo-0-id_desc-0-' + limit + '-' + page + '.json'
    const body = json(await this.read(new URL(this.base + path), maxJson), true)
    let view = body.data
    if (typeof view === 'string') {
      try { view = JSON.parse(view) } catch { throw new UserError('无法解析我的 Bug 列表。') }
    }
    if (!isRow(view) || (!Array.isArray(view.bugs) && !isRow(view.bugs)) || !isRow(view.pager) ||
        (view.type && view.type !== 'assignedTo') || (view.mode && view.mode !== 'bug')) {
      throw new UserError('未获取我的 Bug 列表，请检查登录状态或指定项目、产品编号查询。')
    }
    const pages = view.pager
    const size = numericId(pages.recPerPage)
    const total = text(pages.recTotal) === '0' ? 0 : numericId(pages.recTotal)
    if (numericId(pages.pageID) !== page || !size || total === undefined) {
      throw new UserError('我的 Bug 分页信息与请求不符，已停止翻页。')
    }
    const rows = records(view.bugs)
    if (rows.length === 0 && (page - 1) * size < total) throw new UserError('我的 Bug 分页返回了意外的空页。')
    return { rows, more: page * size < total }
  }
  async page(scope: 'products' | 'projects', scopeId: number | undefined, page: number, limit: number) {
    const path = '/' + scope + (scopeId ? '/' + scopeId + '/bugs' : '')
    const query = new URLSearchParams({ page: String(page), limit: String(limit) })
    if (scopeId) query.set('status', 'all')
    const body = json(await this.get(path + '?' + query, maxJson))
    const raw = scopeId ? body.bugs : body[scope]
    if (!Array.isArray(raw) && !isRow(raw)) throw new UserError('禅道列表格式不兼容。')
    const rows = records(raw)
    const actualPage = numericId(body.page) ?? page
    const pageSize = numericId(body.limit) ?? limit
    if (actualPage !== page) throw new UserError('禅道返回的页码与请求不符，已停止翻页。')
    const more = rows.length > 0 && (body.total != null && Number.isFinite(Number(body.total))
      ? pageSize * page < Number(body.total) : rows.length >= pageSize)
    return { rows, more }
  }
}

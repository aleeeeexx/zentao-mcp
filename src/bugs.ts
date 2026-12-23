import { Parser } from 'htmlparser2'
import { isRow, numericId, records, text, UserError, ZenTao, type Row } from './client.js'

function label(value: unknown) {
  if (!isRow(value)) return text(value)
  return text(value.name) || text(value.realname) || text(value.account) || text(value.id)
}
function account(value: unknown) {
  return text(isRow(value) ? value.account : value)
}
function statusOf(value: unknown) {
  const v = isRow(value) ? text(value.key) || text(value.code) || text(value.value) || label(value) : text(value)
  return ({ 激活: 'active', 未解决: 'active', 已确认: 'confirmed', 已延期: 'postponed', 已解决: 'resolved', 已关闭: 'closed' } as Record<string, string>)[v] ?? v
}
function summary(row: Row) {
  const rawStatus = statusOf(row.status)
  // The personal view separates the confirmed flag from the active status.
  const confirmed = row.confirmed === true || text(row.confirmed) === '1'
  return {
    id: numericId(row.id), title: text(row.title), product: label(row.product),
    productId: numericId(row.product), projectId: text(row.project) === '0' ? 0 : numericId(row.project),
    projectName: text(row.projectName) || undefined, productName: text(row.productName) || undefined,
    status: rawStatus === 'active' && confirmed ? 'confirmed' : rawStatus,
    statusName: text(row.statusName) || undefined, priority: label(row.pri), severity: label(row.severity),
    assignedTo: account(row.assignedTo), openedBy: label(row.openedBy),
    openedDate: text(row.openedDate), updated: text(row.lastEditedDate)
  }
}

export async function products(client: ZenTao, page: number) {
  const data = await client.page('products', undefined, page, 50)
  return {
    products: data.rows.map(p => ({ id: numericId(p.id), name: text(p.name), status: label(p.status) })),
    nextPage: data.more ? page + 1 : null
  }
}

export async function projects(client: ZenTao, page: number) {
  const data = await client.page('projects', undefined, page, 50)
  return {
    projects: data.rows.map(p => ({ id: numericId(p.id), name: text(p.name), status: label(p.status) })),
    nextPage: data.more ? page + 1 : null
  }
}

interface Filters {
  projectId?: number
  listUrl?: string
  productId?: number
  mine?: boolean
  status?: string
  keyword?: string
  cursor?: string
  limit: number
}

// Cursor = product page, product offset, Bug page, Bug offset. Scan a bounded
// number of pages even if no matches were found. Don't drop rows after a match.
export async function listBugs(client: ZenTao, filter: Filters) {
  const source = filter.listUrl ? client.parseList(filter.listUrl) : undefined
  if (source?.kind === 'project' && filter.projectId && filter.projectId !== source.id) {
    throw new UserError('列表链接中的项目编号与 projectId 不一致。')
  }
  if (source?.kind === 'my' && filter.mine === false) throw new UserError('我的 Bug 链接只支持当前账号。')
  const projectId = source?.kind === 'project' ? source.id : filter.projectId
  const mine = filter.mine ?? (source?.kind !== 'project')
  const personal = source?.kind === 'my' || (mine && !projectId && !filter.productId)
  const status = filter.status ?? (source || personal ? 'all' : 'open')
  const scanProducts = !personal && !projectId && !filter.productId
  if (mine && !client.account) throw new UserError('按指派人查询需要配置 ZENTAO_ACCOUNT。')
  const cursor = (filter.cursor || '1:0:1:0').split(':').map(Number)
  let productPage = cursor[0]!, productIndex = cursor[1]!, page = cursor[2]!, offset = cursor[3]!
  const bugs: ReturnType<typeof summary>[] = []
  const keyword = filter.keyword?.trim().toLowerCase()
  let data: Awaited<ReturnType<typeof products>> | undefined
  let done = false
  let budget = 12
  while (budget > 0 && bugs.length < filter.limit) {
    let product = filter.productId
    if (scanProducts) {
      if (!data) {
        data = await products(client, productPage)
        budget--
      }
      if (productIndex >= data.products.length) {
        if (!data.nextPage) { done = true; break }
        productPage = data.nextPage
        productIndex = 0
        data = undefined
        continue
      }
      product = data.products[productIndex]?.id
      if (!product) throw new UserError('产品 ID 缺失，请检查列表格式。')
      if (budget < 1) break
    }
    const batch = personal ? await client.myBugs(page, 100)
      : projectId ? await client.page('projects', projectId, page, 100)
      : await client.page('products', product, page, 50)
    budget--
    for (; offset < batch.rows.length && bugs.length < filter.limit; offset++) {
      const bug = summary(batch.rows[offset]!)
      if (mine && bug.assignedTo !== client.account) continue
      if (projectId && bug.projectId !== projectId) continue
      if (filter.productId && (projectId || personal) && bug.productId !== filter.productId) continue
      if (status === 'open' ? !['active', 'confirmed'].includes(bug.status)
        : status !== 'all' && bug.status !== status) continue
      if (keyword && !bug.title.toLowerCase().includes(keyword)) continue
      bugs.push(bug)
    }
    if (offset < batch.rows.length) break
    offset = 0
    if (batch.more) { page++; continue }
    if (!scanProducts) { done = true; break }
    if (data && productIndex + 1 >= data.products.length && !data.nextPage) { done = true; break }
    productIndex++
    page = 1
  }
  return { bugs, nextCursor: done ? null : [productPage, productIndex, page, offset].join(':') }
}

type FileInfo = { id: number; name: string; image: boolean }
function imageId(src: string, base: string) {
  const url = URL.parse(src, base + '/')
  if (!url || url.origin !== new URL(base).origin || url.username || url.password) return
  const path = url.pathname
  const match = /\/(?:file-(?:read|download)-|api\.php\/v1\/files\/)(\d+)(?:[.-][\w.-]+)?$/i.exec(path)
  if (match) return numericId(match[1])
  const q = url.searchParams
  if (q.get('m') === 'file' && ['read', 'download'].includes(q.get('f') ?? '')) {
    return numericId(q.get('fileID') ?? q.get('fileId') ?? q.get('id'))
  }
}

export function describe(row: Row, base: string) {
  const files = new Map<number, FileInfo>()
  function render(raw: unknown) {
    let output = ''
    let skip = 0
    const parser = new Parser({
      onopentag(name, attrs) {
        if (['script', 'style', 'noscript'].includes(name)) skip++
        if (skip) return
        if (['br', 'p', 'div', 'li', 'tr', 'h1', 'h2', 'h3'].includes(name)) output += '\n'
        if (name !== 'img') return
        const id = imageId(attrs.src ?? '', base)
        if (id) {
          files.set(id, { id, name: files.get(id)?.name || '截图 ' + id, image: true })
          output += ' [截图 ' + id + '] '
        } else output += ' [未加载外部或未知格式图片] '
      },
      ontext(part) { if (!skip) output += part },
      onclosetag(name) {
        if (['script', 'style', 'noscript'].includes(name)) skip--
        if (['p', 'div', 'li', 'tr'].includes(name)) output += '\n'
      }
    })
    parser.end(text(raw))
    return output.replace(/\n[ \t]*\n+/g, '\n').trim()
  }
  function attachments(value: unknown) {
    for (const f of records(value)) {
      const id = numericId(f.id)
      if (!id) continue
      const name = text(f.title) || text(f.name) || '附件 ' + id
      const image = !!files.get(id)?.image || /\.(png|jpe?g|gif|webp)$/i.test(name + '.' + text(f.extension)) ||
        /\.(png|jpe?g|gif|webp)$/i.test(name)
      files.set(id, { id, name, image })
    }
  }

  const steps = render(row.steps)
  attachments(row.files)
  const actions = records(row.actions ?? row.comments).map(action => {
    const comment = render(action.comment ?? action.content)
    attachments(action.files)
    return { date: text(action.date), actor: label(action.actor), action: label(action.action), comment }
  })
  return {
    ...summary(row), module: label(row.module), build: label(row.openedBuild),
    steps, actions, files: [...files.values()]
  }
}

export function mime(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (/^GIF8[79]a/.test(bytes.subarray(0, 6).toString())) return 'image/gif'
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
}

export async function getBug(client: ZenTao, bug: number | string) {
  return describe(await client.detail(client.parseBug(bug)), client.base)
}

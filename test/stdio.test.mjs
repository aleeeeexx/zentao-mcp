import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const api = '/zentao/api.php/v1'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAL+kBrQAAAABJRU5ErkJggg==', 'base64')
const rows = [
  { id: 1, status: 'active', assignedTo: 'other', title: '其他人' },
  { id: 2, status: 'resolved', assignedTo: 'me', title: '已解决' },
  { id: 3, status: { key: 'active', name: '激活' }, assignedTo: { account: 'me' }, title: '搜索 A' },
  { id: 4, status: { name: '激活' }, assignedTo: 'me', title: '搜索 B' }
]
async function fixture(t, env = {}) {
  const requests = []
  let logins = 0
  let base
  const http = createServer(async (req, res) => {
    const url = new URL(req.url, base)
    const path = url.pathname.slice(api.length)
    requests.push({ path: url.pathname, token: req.headers.token, method: req.method })
    function json(value, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    const personal = /^\/zentao\/my-work-bug-assignedTo-0-id_desc-0-100-(\d+)\.json$/.exec(url.pathname)
    if (personal) {
      if (req.headers.token !== 'manual') return json({}, 401)
      const page = Number(personal[1])
      const bugs = [
        { ...rows[2], project: '117', product: '42', confirmed: '1', title: '带有 "}" 的标题' },
        { ...rows[1], project: 0, product: 5 },
        { ...rows[0], project: 117, product: 42 },
        { ...rows[3], project: 17, product: 8 }
      ]
      const data = {
        mode: 'bug', type: 'assignedTo', bugs: bugs.slice((page - 1) * 2, page * 2),
        pager: { pageID: page === 3 ? 1 : page, recTotal: '4', recPerPage: '2' }, users: ['mock-secret']
      }
      const body = JSON.stringify({ status: 'success', data: JSON.stringify(data) })
      return res.end(body + '\n<div>mock-secret</div>')
    }
    if (!url.pathname.startsWith(api + '/')) return json({}, 404)
    if (path === '/tokens' && req.method === 'POST') {
      let body = ''
      for await (const part of req) body += part
      if (JSON.parse(body).password !== 'mock-secret') return json({ error: 'mock-secret' }, 401)
      logins++
      return json({ token: 'auth' + logins })
    }
    if (!['auth2', 'manual'].includes(req.headers.token)) return json({ error: 'token' }, 401)
    const page = Number(url.searchParams.get('page'))
    if (path === '/projects') return json({ projects: { 117: { name: '示例项目' } }, page, total: 1 })
    if (path === '/projects/117/bugs') return json({ page, limit: 2, total: 4, bugs: [
      { ...rows[0], project: '117', product: '42' },
      { ...rows[1], project: 117, product: 42 },
      { ...rows[2], project: { id: '117' }, product: { id: '42' }, status: 'confirmed' },
      { ...rows[3], project: 118, product: 42 }
    ].slice(page * 2 - 2, page * 2) })
    if (path === '/products') return json({ products: [{ id: page, name: '产品' + page }], page, limit: 1, total: 2 })
    if (path === '/products/1/bugs') return json({ page, limit: 2, total: 4, bugs: rows.slice(page * 2 - 2, page * 2) })
    if (path === '/products/2/bugs') return json({ page, total: 1, bugs: [{ ...rows[3], id: 5, title: '查看 C' }] })
    if (path === '/bugs/5540') return json({
      ...rows[2], id: 5540,
      steps: '<p>打开 &amp; 输入</p><script>notShown()</script><img src="/zentao/file-read-11.png"><img src="https://example.invalid/file-read-123.png">',
      actions: { 10: { actor: { realname: '甲' }, comment: '<p>补充截图</p><img src="index.php?m=file&amp;f=read&amp;fileID=12">' } },
      files: { 13: { title: '日志.txt' }, 14: { title: '过大.png' } }
    })
    if (path === '/bugs/5555') { res.writeHead(302, { location: base + '/redirected' }); return res.end() }
    if (path === '/bugs/5556') return json({ error: 'mock-secret' }, 403)
    if (path === '/bugs/5557') return json({ error: 'mock-secret' })
    if (path === '/bugs/5558') return res.end('<html>mock-secret</html>')
    if (path === '/files/11') return res.end(png)
    if (path === '/files/12') return json({ error: '没有权限' }, 403)
    if (path === '/files/13') return res.end('test file')
    if (path === '/files/14') return res.end(Buffer.alloc(5 * 1024 * 1024 + 1))
    return json({}, 404)
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  base = 'http://127.0.0.1:' + http.address().port + '/zentao'
  const client = new Client({ name: 'mock-stdio', version: '1.0.0' })
  t.after(async () => {
    await client.close()
    http.closeAllConnections()
    await new Promise(r => http.close(r))
  })
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [resolve('dist/zentao.cjs')],
    env: { ZENTAO_BASE_URL: base + '/', ZENTAO_ALLOW_HTTP: '1', ZENTAO_ACCOUNT: 'me', ZENTAO_PASSWORD: 'mock-secret', ...env }
  }))
  async function call(name, args) {
    const result = await client.callTool({ name: 'zentao_' + name, arguments: args })
    assert.doesNotMatch(JSON.stringify(result), /mock-secret|auth[12]/)
    return result
  }
  return { client, requests, call, base }
}
const body = r => JSON.parse(r.content[0].text)
test('stdio 仅注册 5 个只读工具；Token 过期仅重新登录一次；筛选后跨页无重复', async t => {
  const { client, requests, call } = await fixture(t)
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['zentao_get_attachment','zentao_get_bug','zentao_list_bugs','zentao_list_products','zentao_list_projects'])
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint))
  const first = body(await call('list_products', {}))
  assert.equal(first.nextPage, 2)
  const items = []
  let cursor
  do {
    const response = body(await call('list_bugs', { mine: false, limit: 1, cursor }))
    items.push(...response.bugs.map(b => b.id))
    cursor = response.nextCursor
    assert.ok(items.length < 5)
  } while (cursor)
  assert.deepEqual(items, [1, 3, 4, 5])
  assert.deepEqual(body(await call('list_bugs', { productId: 1, keyword: '搜索 b' })).bugs.map(b => b.id), [4])
  assert.deepEqual(body(await call('list_bugs', { productId: 1, mine: false, status: 'all' })).bugs.map(b => b.id), [1,2,3,4])
  const posts = requests.filter(r => r.method !== 'GET')
  assert.equal(posts.length, 2)
  assert.ok(posts.every(p => p.path === api + '/tokens' && !p.token))
})
test('链接、内嵌图片、评论、部分失败和按工单校验附件', async t => {
  const { call, base, requests } = await fixture(t, { ZENTAO_TOKEN: 'manual' })
  const res = await call('get_bug', { bug: base + '/bug-view-5540.html#app=execution', maxImages: 3 })
  const detail = body(res)
  assert.equal(detail.id, 5540)
  assert.match(detail.steps, /打开 & 输入/)
  assert.doesNotMatch(detail.steps, /notShown|example.invalid/)
  assert.match(detail.actions[0].comment, /补充截图/)
  assert.equal(res.content[1].data, png.toString('base64'))
  assert.deepEqual(detail.imageIdsInOrder, [11])
  assert.deepEqual(detail.failures.map(f => f.id), [14, 12])
  assert.match(detail.failures[0].error, /大小限制/)
  const file = await call('get_attachment', { bug: '5540', fileId: 13 })
  assert.equal(Buffer.from(file.content[0].resource.blob, 'base64').toString(), 'test file')
  assert.ok((await call('get_attachment', { bug: 5540, fileId: 99 })).isError)
  assert.ok(!requests.some(r => /files\/(99|123)$|tokens/.test(r.path)))
})
test('不跟随重定向，不访问外链，不回显原始错误、HTML 或凭据', async t => {
  const { call, requests } = await fixture(t, { ZENTAO_TOKEN: 'manual' })
  for (const bug of ['https://example.invalid/bug-view-5540.html', 5555, 5556, 5557, 5558]) {
    assert.ok((await call('get_bug', { bug })).isError)
  }
  assert.equal(requests.length, 4)
})
test('HTTP 未获许可时不会发送凭据', async t => {
  const { call, requests } = await fixture(t, { ZENTAO_ALLOW_HTTP: '0' })
  assert.ok((await call('get_bug', { bug: 5540 })).isError)
  assert.equal(requests.length, 0)
})
test('固定 Token 失效会停止，不尝试用密码登录', async t => {
  const { call, requests } = await fixture(t, { ZENTAO_TOKEN: 'expired' })
  assert.ok((await call('get_bug', { bug: 5540 })).isError)
  assert.equal(requests.length, 1)
})
const alias = 'http://internal.test:8585/zentao'
const local = { ZENTAO_LINK_ALIASES: alias + '/', ZENTAO_TOKEN: 'manual' }
test('我的 Bug 默认跨项目，支持站点别名、尾部 ###、二层 JSON、分页与未关联项目', async t => {
  const { call, requests } = await fixture(t, local)
  const all = body(await call('list_bugs', {}))
  assert.deepEqual(all.bugs.map(b => [b.id, b.projectId, b.productId, b.status]), [
    [3, 117, 42, 'confirmed'], [2, 0, 5, 'resolved'], [4, 17, 8, 'active']
  ])
  assert.equal(all.nextCursor, null)
  const listUrl = alias + '/my-work-bug.html###'
  const ids = []
  let cursor
  do {
    const data = body(await call('list_bugs', { listUrl, limit: 1, cursor }))
    ids.push(...data.bugs.map(b => b.id))
    cursor = data.nextCursor
    assert.ok(ids.length <= 3)
  } while (cursor)
  assert.deepEqual(ids, [3, 2, 4])
  assert.deepEqual(body(await call('list_bugs', { listUrl, status: 'open' })).bugs.map(b => b.id), [3,4])
  assert.deepEqual(body(await call('list_bugs', { listUrl, projectId: 117 })).bugs.map(b => b.id), [3])
  assert.ok((await call('list_bugs', { listUrl, cursor: '1:0:3:0' })).isError)
  assert.ok(requests.every(r => r.path.startsWith('/zentao/my-work-bug-') && r.token === 'manual'))
})
test('项目和产品编号独立，项目链接查所有人，项目编号默认查本人未解决工单', async t => {
  const { call, requests } = await fixture(t, local)
  const listUrl = alias + '/project-bug-117.html'
  const projects = body(await call('list_projects', {}))
  assert.equal(projects.projects[0].id, 117)
  assert.equal(projects.nextPage, null)
  assert.deepEqual(body(await call('list_bugs', { listUrl })).bugs.map(b => b.id), [1,2,3])
  const mine = body(await call('list_bugs', { projectId: 117 }))
  assert.deepEqual(mine.bugs.map(b => [b.id, b.projectId, b.productId]), [[3,117,42]])
  assert.deepEqual(body(await call('list_bugs', { listUrl, mine: true, status: 'confirmed' })).bugs.map(b => b.id), [3])
  assert.deepEqual(body(await call('list_bugs', { listUrl, productId: 117 })).bugs, [])
  assert.ok(requests.every(r => r.path.startsWith(api + '/projects')))
  assert.equal(body(await call('get_bug', { bug: alias + '/bug-view-5540.html', maxImages: 0 })).id, 5540)
})
test('拒绝其他站点、含凭据的 URL 和矛盾的查询条件', async t => {
  const { call, requests } = await fixture(t, local)
  for (const args of [
    { listUrl: alias + '/project-bug-117.html', projectId: 11 },
    { listUrl: alias + '/my-work-bug.html', mine: false },
    { listUrl: alias + '-other/my-work-bug.html' },
    { listUrl: 'http://name@internal.test:8585/zentao/my-work-bug.html' },
    { listUrl: 'https://outside.test/zentao/project-bug-117.html' }
  ]) assert.ok((await call('list_bugs', args)).isError)
  assert.equal(requests.length, 0)
})

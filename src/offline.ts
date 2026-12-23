// Offline import is a local CLI, deliberately separate from MCP. Only the
// selected archive is read. URLs are keys into the embedded parts, never fetched.
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { execFileSync } from 'node:child_process'
import { Splitter, type SplitterChunk } from '@zone-eu/mailsplit'
import { Parser } from 'htmlparser2'
import { mime } from './bugs.js'
import { maxFile, UserError } from './client.js'

interface Page { location: string; html: string }
const bugId = (url: string) => /(?:\/bug-view-|[?&]bugID=)(\d{1,14})\b/i.exec(url)?.[1]

async function unpack(bytes: Buffer) {
  const splitter = new Splitter({ ignoreEmbedded: true, maxHeadSize: 64 * 1024 })
  const pages: Page[] = []
  const images = new Map<string, Buffer>()
  let root = ''
  let count = 0
  let current: Extract<SplitterChunk, { type: 'node' }> | undefined
  let chunks: Buffer[] = []
  async function finish() {
    if (!current) return
    const part = current
    current = undefined
    const decoder = part.getDecoder()
    const decoded = buffer(decoder)
    decoder.end(Buffer.concat(chunks))
    chunks = []
    const data = await decoded
    if (!part.headers) return
    const location = part.headers.getFirst('content-location') || ''
    if (part.contentType === 'text/html') {
      const html = new TextDecoder(part.charset || 'utf-8').decode(data)
      pages.push({ location: location || root, html })
    } else if (data.length <= maxFile && mime(data)) {
      const cid = part.headers.getFirst('content-id')
      if (location) images.set(location, data)
      if (cid) images.set('cid:' + cid.replace(/^<|>$/g, ''), data)
    }
  }
  splitter.end(bytes)
  for await (const value of splitter) {
    const part = value as SplitterChunk
    if (part.type === 'node') {
      if (++count > 2048) throw new UserError('网页资源过多，请仅保存一个 Bug 详情页。')
      await finish()
      if (part.root && part.headers) root = part.headers.getFirst('snapshot-content-location') || ''
      if (part.contentType === 'text/html' || /^image\//.test(part.contentType || '')) current = part
    } else if (part.type === 'body' && current) chunks.push(part.value)
  }
  await finish()
  const id = bugId(root) ?? pages.map(p => bugId(p.location)).find(Boolean)
  const page = pages.find(p => id && bugId(p.location) === id && /重现步骤|复现步骤|detail-content|id=["']steps/i.test(p.html))
    ?? pages.find(p => id && bugId(p.location) === id)
    ?? pages.find(p => /重现步骤|复现步骤|detail-content/i.test(p.html))
  if (!page || /<input\b[^>]*type=["']?password\b/i.test(page.html)) {
    throw new UserError('没有识别到 Bug 详情。请打开单条工单，等内容加载完成后再保存为单个文件。')
  }
  return { id, page, images }
}

async function extract(source: string) {
  const info = await stat(source)
  if (!info.isFile() || info.size > 32 * 1024 * 1024 || !/\.mht(ml)?$/i.test(source)) {
    throw new UserError('请选择不超过 32 MiB 的 .mhtml 或 .mht 文件。')
  }
  const { id, page, images } = await unpack(await readFile(source))
  const picked = new Map<Buffer, string>()
  let content = ''
  let hidden = 0
  let missing = 0
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (hidden || ['script','style','noscript','nav','textarea','template','svg','iframe','input','button'].includes(tag)
        || 'hidden' in attrs || attrs['aria-hidden'] === 'true' || /display\s*:\s*none/i.test(attrs.style ?? '')) {
        hidden++
        return
      }
      if (['br','p','div','li','tr','h1','h2','h3','title'].includes(tag)) content += '\n'
      if (tag !== 'img' || !attrs.src || /avatar|emoji|icon|logo/i.test(attrs.class ?? '')) return
      const key = URL.parse(attrs.src, page.location || undefined)?.href
      const data = images.get(key ?? attrs.src)
      if (!data || (picked.size >= 30 && !picked.has(data))) {
        missing++
        content += ' [图片未收录] '
        return
      }
      if (!picked.has(data)) picked.set(data, 'image-' + (picked.size + 1) + '.' + mime(data)!.slice(6))
      content += ' [' + picked.get(data) + '] '
    },
    ontext(value) { if (!hidden) content += value },
    onclosetag(tag) {
      if (hidden) hidden--
      else if (['p','div','li','tr','title'].includes(tag)) content += '\n'
    }
  })
  parser.end(page.html)
  const body = content.replace(/[ \t\r]+/g, ' ').replace(/ *\n[ \n]*/g, '\n').trim()
  if (!body) throw new UserError('未提取到正文，请确认保存的是加载完成的工单。')
  const root = resolve(__dirname, '..', 'offline')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(root, 'bug-' + (id ?? 'snapshot') + '-'))
  for (const [data, name] of picked) await writeFile(join(dir, name), data, { mode: 0o600 })
  await writeFile(join(dir, 'bug.txt'), body + '\n', { mode: 0o600 })
  console.log('已在本机提取 ' + picked.size + ' 张图片，未收录 ' + missing + ' 张。')
  console.log('请先检查正文和图片，删除不需要的敏感信息。目录：' + dir)
}

function pickArchive() {
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = [System.Windows.Forms.OpenFileDialog]::new()',
    '$dialog.Filter = "Web archive (*.mhtml;*.mht)|*.mhtml;*.mht"',
    'if ($dialog.ShowDialog() -eq "OK") { [Console]::Write($dialog.FileName) }',
    '$dialog.Dispose()'
  ].join('\n')
  return execFileSync('pwsh.exe', ['-NoProfile','-STA','-Command', script], { encoding: 'utf8' }).trim()
}

async function main() {
  const source = process.argv[2] ?? (process.platform === 'win32' ? pickArchive() : '')
  if (source) await extract(source)
  else if (process.platform !== 'win32') throw new UserError('请在命令后指定 .mhtml 文件。')
}
main().catch(error => {
  console.error(error instanceof UserError ? error.message : '导入失败，请检查文件是否完整、可读，并使用 Chrome 或 Edge 保存的单个网页文件。')
  process.exitCode = 1
})

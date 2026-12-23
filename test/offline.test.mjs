import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAL+kBrQAAAABJRU5ErkJggg=='
function archive(html, id = 5540) {
  const uri = 'https://example.invalid/zentao/bug-view-' + id + '.html'
  return [
    'From: <Saved by Blink>',
    'Snapshot-Content-Location: ' + uri,
    'MIME-Version: 1.0',
    'Content-Type: multipart/related;',
    ' type="text/html"; boundary="ExampleBoundary"', '',
    '--ExampleBoundary', 'Content-Type: text/html; charset="utf-8"',
    'Content-Location: ' + uri, 'Content-Transfer-Encoding: quoted-printable', '',
    html.replaceAll('=', '=3D'),
    '--ExampleBoundary', 'Content-Type: image/png', 'Content-Transfer-Encoding: base64',
    'Content-Location: https://example.invalid/zentao/file-read-2.png', 'Content-ID: <screen>', '', png,
    '--ExampleBoundary--', ''
  ].join('\r\n')
}

async function setup(t) {
  const folder = await mkdtemp(join(tmpdir(), 'zentao-archive-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await mkdir(join(folder, 'dist'))
  const exe = join(folder, 'dist', 'import.cjs')
  await copyFile('dist/import.cjs', exe)
  const source = join(folder, '模拟工单.mhtml')
  const run = () => spawnSync(process.execPath, [exe, source], { encoding: 'utf8', timeout: 8000 })
  return { source, run, output: join(folder, 'offline') }
}

test('从单文件网页导入正文和截图，不跟随文件或外部引用，不执行脚本', async t => {
  const { source, run, output } = await setup(t)
  await writeFile(source, archive('<html><head><title>Bug 5540</title></head><body><script>notAllowed</script>' +
    '<input value="sensitive"><nav>other navigation</nav><p>重现步骤 &amp; 期望</p>' +
    '<div hidden><span>secret</span></div><img src="file-read-2.png"><img src="cid:screen">' +
    '<img src="file:///never-read.png"><img src="https://example.invalid/external.png"></body></html>'))
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  const [dir] = await readdir(output)
  assert.match(dir, /^bug-5540-/)
  const text = await readFile(join(output,dir,'bug.txt'), 'utf8')
  assert.match(text, /重现步骤 & 期望/)
  assert.doesNotMatch(text, /notAllowed|sensitive|navigation|secret|example.invalid|never-read/)
  assert.equal(text.match(/image-1.png/g)?.length, 2)
  assert.equal(text.match(/图片未收录/g)?.length, 2)
  assert.equal((await readFile(join(output, dir, 'image-1.png'))).toString('base64'), png)
  assert.equal(run().status, 0)
  assert.equal((await readdir(output)).length, 2)
})

test('拒绝登录页与损坏的归档，不写出原始数据', async t => {
  const { source, run, output } = await setup(t)
  for (const content of [archive('<input type="password" value="private">login'), 'not an archive']) {
    await writeFile(source, content)
    const result = run()
    assert.equal(result.status, 1)
    assert.doesNotMatch(result.stderr, /private/)
    await assert.rejects(readdir(output), {code:'ENOENT'})
  }
})

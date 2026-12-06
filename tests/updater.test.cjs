'use strict'
const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const { createHash } = require('node:crypto')
const { newer, discover, stage, swap } = require('../app/updater.cjs')
const offer = require('../tnet.json'),
  local = { ...offer, version: '0.0.1' }
const enc = (x) => Buffer.from(JSON.stringify(x))
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tnet-check-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('only higher stable versions apply', () => {
  assert(newer('1.10.0', '1.9.9'))
  assert(!newer('1.0.0', '1.0.0'))
  assert(!newer('1.9.9', '2.0.0'))
  assert.throws(() => newer('2.0.0-beta', '1.0.0'))
})
test('check handles current, available, wrong repo and offline', async () => {
  assert.equal(await discover(offer, async () => enc(offer)), null)
  assert.deepEqual(await discover(local, async () => enc(offer)), offer)
  await assert.rejects(
    discover(local, async () => enc({ ...offer, repo: 'wrong' })),
  )
  await assert.rejects(
    discover(local, async () => {
      throw Error('offline')
    }),
  )
})
function fixture() {
  const sha = 'a'.repeat(40),
    revision = 'b'.repeat(40)
  const root = path.resolve(__dirname, '..')
  const files = [
    'tnet.json',
    process.platform === 'win32' ? 'install.ps1' : 'install.sh',
    ...fs
      .readdirSync(path.join(root, 'app'), { recursive: true })
      .map((f) => 'app/' + f.split(path.sep).join('/'))
      .filter((f) => fs.statSync(path.join(root, f)).isFile()),
  ]
  const blobs = {},
    tree = files.map((file) => {
      const data = fs.readFileSync(path.join(root, file))
      blobs[file] = data
      return {
        type: 'blob',
        mode: '100644',
        path: file,
        size: data.length,
        sha: createHash('sha1')
          .update('blob ' + data.length + '\0')
          .update(data)
          .digest('hex'),
      }
    })
  const get = async (url) => {
    if (url.endsWith('/commits/main'))
      return enc({ sha: revision, commit: { tree: { sha } } })
    if (url.endsWith('/trees/' + sha + '?recursive=1'))
      return enc({ sha, tree })
    assert(
      url.startsWith(
        'https://raw.githubusercontent.com/' +
          offer.repo +
          '/' +
          revision +
          '/',
      ),
    )
    return blobs[url.split('/' + revision + '/')[1]]
  }
  return { get, tree, blobs }
}
test('stage every app file at one pinned revision, without local data', async (t) => {
  const folder = temp(t)
  await stage(local, offer, folder, fixture().get)
  assert.equal(
    require(path.join(folder, 'package.json')).version,
    offer.version,
  )
  assert(fs.existsSync(path.join(folder, require('../app/package.json').main)))
  assert(!fs.existsSync(path.join(folder, 'README.md')))
})
test('reject corrupt content, traversal, changed version and runtime', async (t) => {
  const f = fixture()
  f.blobs['app/package.json'] = Buffer.from('bad')
  await assert.rejects(stage(local, offer, temp(t), f.get), /Integrity/)
  f.tree[1].path = 'app/../file'
  await assert.rejects(stage(local, offer, temp(t), f.get), /Unsafe/)
  await assert.rejects(
    stage(local, { ...offer, version: '7.0.0' }, temp(t), fixture().get),
    /changed/,
  )
  await assert.rejects(
    stage({ ...local, electron: 'older' }, offer, temp(t), fixture().get),
    /runtime/,
  )
})
for (const fail of [false, true])
  test(
    'restart ' + (fail ? 'rolls back on failure' : 'keeps a backup'),
    async (t) => {
      const root = temp(t),
        [live, staged, backup] = ['live', 'new', 'backup'].map((f) =>
          path.join(root, f),
        )
      for (const d of [live, staged]) {
        fs.mkdirSync(d)
        fs.writeFileSync(path.join(d, 'id'), d)
      }
      const read = (d) => fs.readFileSync(path.join(d, 'id'), 'utf8')
      const run = swap(live, staged, backup, async (dir) => {
        if (fail && read(dir) === staged) throw Error('launch')
      })
      if (fail) await assert.rejects(run, /launch/)
      else await run
      assert.equal(read(live), fail ? live : staged)
      if (!fail) assert.equal(read(backup), live)
    },
  )

'use strict'
// Shared by installed TNet desktop apps. No URLs or file paths come from the UI.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const validSHA = (s) => /^[0-9a-f]{40}$/.test(s)
function version(v) {
  if (typeof v !== 'string' || !/^([0-9]{1,8}\.){2}[0-9]{1,8}$/.test(v))
    throw Error('Invalid stable version')
  return v.split('.').map(Number)
}
function newer(next, current) {
  const a = version(next),
    b = version(current)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}
async function download(url, limit = 2_000_000) {
  const res = await fetch(url, {
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(30000),
    headers: { 'User-Agent': 'TNet-desktop-updater' },
  })
  if (!res.ok) throw Error('GitHub returned HTTP ' + res.status)
  const parts = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > limit) throw Error('Download exceeded its size limit')
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}
const json = async (get, url) => JSON.parse((await get(url)).toString())
const raw = (repo) => 'https://raw.githubusercontent.com/' + repo + '/'
function verify(manifest, local) {
  if (
    manifest.id !== local.id ||
    manifest.repo !== 'transformaiton-ai/' + local.id ||
    manifest.app !== 'app'
  )
    throw Error('Wrong update identity')
  return newer(manifest.version, local.version)
}
async function discover(local, get = download) {
  const m = await json(
    get,
    raw('transformaiton-ai/' + local.id) + 'main/tnet.json',
  )
  return verify(m, local) ? m : null
}
function safeName(name) {
  if (
    name
      .split('/')
      .some(
        (part) =>
          !/^[-A-Za-z0-9_.]+$/.test(part) ||
          part.endsWith('.') ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part),
      )
  )
    throw Error('Unsafe update path')
  return name
}
async function stage(local, offer, folder, get = download) {
  const repo = 'transformaiton-ai/' + local.id,
    api = 'https://api.github.com/repos/' + repo
  const commit = await json(get, api + '/commits/main')
  if (!validSHA(commit.sha) || !validSHA(commit.commit.tree.sha))
    throw Error('Invalid GitHub revision')
  const tree = await json(
    get,
    api + '/git/trees/' + commit.commit.tree.sha + '?recursive=1',
  )
  if (tree.truncated || tree.sha !== commit.commit.tree.sha)
    throw Error('Incomplete Git tree')
  const installer = process.platform === 'win32' ? 'install.ps1' : 'install.sh'
  const files = tree.tree.filter(
    (f) =>
      f.type !== 'tree' &&
      (f.path.startsWith('app/') ||
        f.path === 'tnet.json' ||
        f.path === installer),
  )
  const names = new Set()
  let size = 0
  for (const f of files) {
    f.name = safeName(f.path.replace(/^app\//, ''))
    const key = f.name.toLowerCase()
    if (
      names.has(key) ||
      f.type !== 'blob' ||
      !['100644', '100755'].includes(f.mode) ||
      !validSHA(f.sha) ||
      !Number.isSafeInteger(f.size) ||
      f.size < 0
    )
      throw Error('Invalid update file')
    names.add(key)
    size += f.size
  }
  if (
    files.length > 500 ||
    size > 100 * 1024 * 1024 ||
    !names.has(installer) ||
    !names.has('tnet.json')
  )
    throw Error('Incomplete or oversized release')
  const pending = [...files]
  async function worker() {
    while (pending.length) {
      const f = pending.pop()
      const data = await get(raw(repo) + commit.sha + '/' + f.path, f.size)
      const digest = createHash('sha1')
        .update('blob ' + data.length + '\0')
        .update(data)
        .digest('hex')
      if (data.length !== f.size || digest !== f.sha)
        throw Error('Integrity check failed for ' + f.name)
      const target = path.join(folder, f.name)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, data, {
        flag: 'wx',
        mode: f.mode === '100755' ? 0o755 : 0o644,
      })
    }
  }
  const results = await Promise.allSettled(Array.from({ length: 5 }, worker))
  const failed = results.find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
  const read = (file) =>
    JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'))
  const m = read('tnet.json'),
    pkg = read('package.json')
  if (
    !verify(m, local) ||
    m.version !== offer.version ||
    m.version !== pkg.version ||
    pkg.name !== local.id ||
    !names.has(safeName(pkg.main)) ||
    !names.has('updater.cjs')
  )
    throw Error('Release changed or incomplete. Check again.')
  if (m.electron !== local.electron)
    throw Error(
      'This release needs a new Electron runtime. Run the original setup command again.',
    )
}
async function rename(from, to) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to)
    } catch (e) {
      if (i >= 30 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e
      await pause(250)
    }
  }
}
async function swap(live, staged, backup, launch) {
  await rename(live, backup)
  let moved = false
  try {
    await rename(staged, live)
    moved = true
    await launch(live)
  } catch (e) {
    if (moved) await rename(live, staged)
    await rename(backup, live)
    await launch(live)
    throw e
  }
}
function detached(exe, args, options, watch = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      ...options,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    })
    child.once('error', reject)
    child.once('spawn', () => {
      if (!watch) {
        child.unref()
        resolve()
        return
      }
      const onExit = (code) => {
        clearTimeout(timer)
        reject(Error('Startup failed (' + code + ')'))
      }
      const timer = setTimeout(() => {
        child.off('exit', onExit)
        child.unref()
        resolve()
      }, 3000)
      child.once('exit', onExit)
    })
  })
}
async function replace(id, pid) {
  if (!/^tnet-[a-z0-9-]+$/.test(id) || !Number.isSafeInteger(pid) || pid <= 0)
    throw Error('Invalid target')
  const base = path.join(os.homedir(), '.transformaiton')
  const live = path.join(base, 'apps', id),
    staged = path.join(__dirname, 'new'),
    backup = path.join(__dirname, 'previous')
  if (
    path.dirname(__dirname) !== path.join(base, 'updates') ||
    !path.basename(__dirname).startsWith(id + '-')
  )
    throw Error('Invalid staging folder')
  for (let i = 0; i < 120; i++) {
    try {
      process.kill(pid, 0)
    } catch (e) {
      if (e.code === 'ESRCH') break
      throw e
    }
    if (i === 119) throw Error('App did not exit')
    await pause(250)
  }
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  await swap(live, staged, backup, (dir) =>
    detached(process.execPath, [dir], { cwd: base, env }, true),
  )
}
if (require.main === module && process.argv[2] === '--replace') {
  replace(process.argv[3], Number(process.argv[4])).catch((e) => {
    fs.writeFileSync(path.join(__dirname, 'failure.log'), String(e))
    process.exitCode = 1
  })
}
function install(win, busy = () => false) {
  const { app, dialog, ipcMain } = require('electron')
  const pkg = require('./package.json'),
    base = path.join(os.homedir(), '.transformaiton')
  const id = pkg.name
  if (!/^tnet-[a-z0-9-]+$/.test(id)) throw Error('Invalid tool ID')
  const installed = path.resolve(__dirname) === path.join(base, 'apps', id)
  const local = installed
    ? require('./tnet.json')
    : { id, version: pkg.version }
  let working = false
  ipcMain.handle('tnet:update', async (event, manual) => {
    const w = win()
    if (
      !w ||
      event.sender !== w.webContents ||
      event.senderFrame !== w.webContents.mainFrame ||
      working
    )
      return
    if (manual !== true && !installed) return
    working = true
    let temp,
      locked = false
    const tell = (message, detail) =>
      dialog.showMessageBox(w, {
        type: 'info',
        buttons: ['OK'],
        message,
        detail,
      })
    try {
      const offer = await discover(local)
      if (manual !== true) return offer?.version || null
      if (!offer) {
        await tell('You’re up to date', pkg.productName + ' ' + local.version)
        return null
      }
      if (!installed) {
        await tell(
          'Update available · ' + offer.version,
          'This is a source checkout. Use the TNet desktop installer to enable self-updates.',
        )
        return offer.version
      }
      if (busy()) {
        await tell(
          'Finish the current operation first',
          'Click Update when the tool is idle.',
        )
        return offer.version
      }
      const { response } = await dialog.showMessageBox(w, {
        type: 'question',
        message: 'Update ' + pkg.productName + '?',
        detail:
          local.version +
          ' → ' +
          offer.version +
          '\nSave your work first. The app will download the update from GitHub and restart. Your local data stays in place.',
        buttons: ['Update and restart', 'Later'],
        defaultId: 1,
        cancelId: 1,
      })
      if (response !== 0) return offer.version
      if (busy()) throw Error('The app is busy. Retry when idle.')
      w.setEnabled(false)
      locked = true
      const root = path.join(base, 'updates')
      fs.mkdirSync(root, { recursive: true, mode: 0o700 })
      temp = fs.mkdtempSync(path.join(root, id + '-'))
      const folder = path.join(temp, 'new')
      fs.mkdirSync(folder)
      await stage(local, offer, folder)
      if (busy() || w.isDestroyed())
        throw Error('The app is busy. Retry when idle.')
      const helper = path.join(temp, 'replace.cjs')
      fs.copyFileSync(__filename, helper)
      await detached(
        process.execPath,
        [helper, '--replace', id, String(process.pid)],
        { cwd: temp, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
      )
      temp = null
      app.quit()
    } catch (e) {
      if (locked && !w.isDestroyed()) w.setEnabled(true)
      if (temp) fs.rmSync(temp, { recursive: true, force: true })
      if (manual === true && !w.isDestroyed())
        await tell(
          'Update unavailable',
          e.message + '\nYour installed version has not changed.',
        )
    } finally {
      working = false
    }
  })
}
module.exports = { newer, discover, stage, swap, install }

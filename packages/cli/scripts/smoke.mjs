// Installs the packed tarball the way a user would, then takes a host and a teammate through setup.
// Usage: node packages/cli/scripts/smoke.mjs   (after pnpm -r build)
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import spawn from 'cross-spawn'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const win = process.platform === 'win32'
const root = mkdtempSync(join(tmpdir(), 'mesh smoke ')) // the space is deliberate
const children = []

function start(cmd, args, options = {}) {
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], ...options })
  children.push(child)
  child.text = ''
  child.stdout.on('data', d => { child.text += d })
  child.stderr.on('data', d => { child.text += d })
  child.done = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
  return child
}
async function run(cmd, args, options) {
  const child = start(cmd, args, options)
  child.stdin.end()
  const code = await child.done
  assert.equal(code, 0, `${cmd} ${args.join(' ')} exited ${code}:\n${child.text}`)
  return child.text
}
async function waitFor(what, test, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const found = await test()
    if (found) return found
  }
  throw new Error(`timed out waiting for ${what}`)
}

function stubClaude() {
  const bin = join(root, 'stub')
  mkdirSync(bin)
  writeFileSync(join(bin, 'stub.mjs'), `
    import { writeFileSync } from 'node:fs'
    import { homedir } from 'node:os'
    import { join } from 'node:path'
    const a = process.argv.slice(2)
    if (a[0] === '--version') console.log('2.1.358 (Claude Code)')
    if (a[0] === 'mcp' && a[1] === 'add') {
      const [command, ...args] = a.slice(a.indexOf('--') + 1)
      writeFileSync(join(homedir(), '.claude.json'), JSON.stringify({ mcpServers: { [a[4]]: { command, args } } }))
    }`)
  if (win) writeFileSync(join(bin, 'claude.cmd'), '@node "%~dp0stub.mjs" %*\r\n')
  else {
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec node "$(dirname "$0")/stub.mjs" "$@"\n')
    chmodSync(join(bin, 'claude'), 0o755)
  }
  return bin
}

async function freePort() {
  const s = createServer()
  await new Promise(r => s.listen(0, '127.0.0.1', r))
  const { port } = s.address()
  await new Promise(r => s.close(r))
  return String(port)
}

try {
  const packed = JSON.parse(await run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', root], { cwd: pkg }))
  const { filename } = Array.isArray(packed) ? packed[0] : Object.values(packed)[0]
  const prefix = join(root, 'prefix')
  await run('npm', ['install', '-g', '--prefix', prefix, '--no-audit', '--no-fund', join(root, filename)])
  const { name, version } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  const installed = join(prefix, ...(win ? [] : ['lib']), 'node_modules', name)
  const mesh = win ? join(prefix, 'mesh.cmd') : join(prefix, 'bin', 'mesh')

  const stub = stubClaude()
  const as = who => {
    const home = join(root, who)
    mkdirSync(home, { recursive: true })
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|mesh_.*|claude_config_dir)$/i.test(k)))
    return { cwd: home, env: { ...env, PATH: stub + delimiter + process.env.PATH, HOME: home, USERPROFILE: home } }
  }

  assert.equal((await run(mesh, ['--version'], as('alice'))).trim(), version)
  console.log('ok  mesh --version')

  // Started through node, not the shim, so that kill() reaches it on Windows.
  const up = start(process.execPath, [join(installed, 'dist', 'cli.js'), 'up', '--team', 't', '--handle', 'alice',
    '--host', '127.0.0.1', '--port', await freePort()], as('alice'))
  await waitFor(`the relay\n${up.text}`, () => up.text.includes('Ctrl-C stops the relay'))
  console.log('ok  mesh up')

  const invited = await run(mesh, ['invite', 'bob'], as('alice'))
  assert.ok(invited.includes(`npm install -g ${name}\n`) || invited.includes(`npm install -g ${name}\r\n`), `invite names another package:\n${invited.replace(/#\S+/, '#…')}`)
  const invite = /mesh join '([^']+)'/.exec(invited)[1]
  console.log('ok  mesh invite')

  const joined = await run(mesh, ['join', invite], as('bob'))
  assert.match(joined, /Joined as "bob"/)
  assert.match(joined, /✓ Registered/)
  assert.ok(!joined.includes(readFileSync(join(root, 'bob', '.claude-mesh', 'token'), 'utf8')), 'join printed the token')
  console.log('ok  mesh join')

  const reg = JSON.parse(readFileSync(join(root, 'bob', '.claude.json'), 'utf8')).mcpServers['claude-mesh-peers']
  assert.ok(existsSync(reg.args[0]), `registered agent does not exist: ${reg.args[0]}`)
  const agent = start(reg.command, reg.args, as('bob'))
  agent.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } }) + '\n')
  await waitFor('bob to be online', async () => /✓ Session/.test(await run(mesh, ['doctor'], as('bob'))))
  console.log('ok  bob is online without set_summary')

  await run(mesh, ['send', 'bob', 'hi from the smoke test'], as('alice'))
  await waitFor('the message', () => /notifications\/claude\/channel".*hi from the smoke test/.test(agent.text))
  console.log('ok  message delivered to the agent')

  const link = /http\S+#login=[\w-]+/.exec(await run(mesh, ['dashboard', '--print'], as('bob')))[0]
  const { origin, hash } = new URL(link)
  const page = await (await fetch(origin)).text()
  for (const [, path] of page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) assert.equal((await fetch(origin + path)).status, 200, path)
  const { token } = await (await fetch(`${origin}/v1/web/session`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: hash.slice('#login='.length) }),
  })).json()
  const state = await (await fetch(`${origin}/v1/web/state`, { headers: { authorization: `Bearer ${token}` } })).json()
  assert.deepEqual(state.messages.map(m => m.content), ['hi from the smoke test'])
  console.log('ok  mesh dashboard')
  console.log('smoke ok')
} finally {
  for (const c of children) if (c.exitCode === null) c.kill()
  await Promise.allSettled(children.map(c => c.done))
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

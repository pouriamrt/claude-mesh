import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runChecks, runDoctor, type DoctorOpts } from './doctor.ts'
import { addCommandText, removeCommandText, SERVER_NAME } from './register.ts'

const RELAY = 'http://100.64.0.1:8443'
const TOKEN = 'S'.repeat(43)
const AGENT = '/opt/mesh/dist/agent.js'

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mesh-doc-'))
  writePairing()
  writeRegistration({ command: process.execPath, args: [AGENT] })
})
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

function writePairing() {
  const dir = join(home, '.claude-mesh')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'token'), TOKEN)
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    relay_url: RELAY, token_path: join(dir, 'token'), self_handle: 'bob',
  }))
}
function writeRegistration(entry: object | string) {
  writeFileSync(join(home, '.claude.json'),
    typeof entry === 'string' ? entry : JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }))
}

function relay(o: { peers?: number; online?: boolean; down?: boolean } = {}) {
  return vi.fn(async (url: URL | string) => {
    if (o.down) throw new TypeError('fetch failed')
    if (String(url).endsWith('/health')) return new Response('{"ok":true}')
    return new Response(JSON.stringify([{ handle: 'bob', online: o.online ?? true }]), { status: o.peers ?? 200 })
  }) as unknown as typeof fetch
}

function opts(over: Partial<DoctorOpts> = {}): DoctorOpts {
  return {
    home, env: {}, nodeVersion: '22.13.0', agent: AGENT, fetch: relay(),
    run: vi.fn(async () => ({ code: 0, output: '2.1.358 (Claude Code)' })), ...over,
  }
}
const check = async (name: string, over: Partial<DoctorOpts> = {}) =>
  (await runChecks(opts(over))).find(c => c.name === name)

describe('doctor', () => {
  it('passes a healthy setup without ever running claude mcp', async () => {
    const o = opts()
    const results = await runChecks(o)
    expect(results.map(r => [r.name, r.status])).toEqual([
      ['Node', 'ok'], ['Claude Code', 'ok'], ['Pairing', 'ok'], ['Relay', 'ok'],
      ['Token', 'ok'], ['Registered', 'ok'], ['Session', 'ok'],
    ])
    expect(vi.mocked(o.run).mock.calls).toEqual([['claude', ['--version']]])
  })

  it('Node below 22', async () => {
    expect(await check('Node', { nodeVersion: '20.11.0' }))
      .toMatchObject({ status: 'fail', fix: expect.stringContaining('Node 22') })
  })
  it('Claude Code missing', async () => {
    expect(await check('Claude Code', { run: async () => ({ code: null, output: '' }) }))
      .toMatchObject({ status: 'fail', fix: expect.stringContaining('https://') })
  })
  it('Claude Code too old', async () => {
    expect(await check('Claude Code', { run: async () => ({ code: 0, output: '2.1.80 (Claude Code)' }) }))
      .toMatchObject({ status: 'fail', fix: 'claude update' })
  })

  it('not paired: relay checks are left out', async () => {
    rmSync(join(home, '.claude-mesh'), { recursive: true })
    const o = opts()
    const results = await runChecks(o)
    expect(results.find(r => r.name === 'Pairing')).toMatchObject({ status: 'fail', fix: "mesh join '<invite>'" })
    expect(results.map(r => r.name)).toEqual(['Node', 'Claude Code', 'Pairing', 'Registered'])
    expect(o.fetch).not.toHaveBeenCalled()
  })
  it('home folder is a git repo with a remote', async () => {
    mkdirSync(join(home, '.git'))
    writeFileSync(join(home, '.git', 'config'), '[remote "origin"]\n\turl = git@example.com:me/dotfiles.git\n')
    expect(await check('Pairing')).toMatchObject({ status: 'fail', detail: expect.stringContaining('git worktree'), fix: expect.stringContaining('remote') })
  })

  it('relay unreachable', async () => {
    const results = await runChecks(opts({ fetch: relay({ down: true }) }))
    expect(results.find(r => r.name === 'Relay')).toMatchObject({
      status: 'fail', detail: expect.stringContaining(RELAY), fix: expect.stringContaining('mesh up'),
    })
    expect(results.some(r => r.name === 'Token' || r.name === 'Session')).toBe(false)
  })
  it('token rejected', async () => {
    expect(await check('Token', { fetch: relay({ peers: 401 }) }))
      .toMatchObject({ status: 'fail', fix: expect.stringMatching(/mesh invite bob --reset.*mesh join '<invite>' --force/s) })
  })

  it('not registered', async () => {
    writeRegistration('{}')
    expect(await check('Registered')).toMatchObject({ status: 'fail', fix: addCommandText(AGENT) })
  })
  it('registered path is stale', async () => {
    writeRegistration({ command: process.execPath, args: ['/old/agent.js'] })
    expect(await check('Registered')).toMatchObject({ status: 'fail', fix: `${removeCommandText}\n${addCommandText(AGENT)}` })
  })
  it('registered node binary is gone', async () => {
    writeRegistration({ command: '/nvm/v22.0.0/bin/node', args: [AGENT] })
    expect(await check('Registered')).toMatchObject({ status: 'fail', detail: expect.stringContaining('/nvm/v22.0.0/bin/node') })
  })
  it('config is not valid JSON', async () => {
    writeRegistration('{"a":1,}')
    expect(await check('Registered')).toMatchObject({ status: 'fail', detail: expect.stringContaining('.claude.json') })
  })

  it('no session is only a note, and the run still passes', async () => {
    const lines: string[] = []
    const ok = await runDoctor({ ...opts({ fetch: relay({ online: false }) }), out: s => lines.push(s) })
    expect(ok).toBe(true)
    expect(lines.join('\n')).toContain('mesh claude')
    expect(lines.at(-1)).toBe(
      'Doctor can\'t tell whether a running session was started with the channels flag. Use "mesh claude" to be sure.')
  })
  it('returns false on a failure and never prints the token', async () => {
    const lines: string[] = []
    expect(await runDoctor({ ...opts({ fetch: relay({ peers: 401 }) }), out: s => lines.push(s) })).toBe(false)
    expect(lines.join('\n')).not.toContain(TOKEN)
  })
})

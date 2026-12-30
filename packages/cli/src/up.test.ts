import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setLogLevel } from '../../relay/src/logger.ts'
import { currentPairing } from './pairing.ts'
import type { Run } from './register.ts'
import { runUp, type UpOpts } from './up.ts'

let home = ''
let lines: string[]
let running: Array<{ close: () => Promise<void> }>
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'mesh-up-')); lines = []; running = [] })
afterEach(async () => {
  for (const r of running) await r.close()
  rmSync(home, { recursive: true, force: true })
  setLogLevel('info')
})

const dataDir = () => join(home, '.claude-mesh', 'relay')
const adminToken = () => readFileSync(join(home, '.claude-mesh', 'admin-token'), 'utf8')
const run: Run = vi.fn(async () => ({ code: 0, output: '' }))

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r))
  const { port } = s.address() as AddressInfo
  await new Promise(r => s.close(r))
  return port
}
async function up(over: Partial<UpOpts> = {}, port?: number) {
  const p = port ?? await freePort()
  const r = await runUp({
    home, dataDir: dataDir(), agent: '/opt/mesh/dist/agent.js', run, force: false, team: 'acme', handle: 'alice',
    listen: async () => ({ host: '127.0.0.1', port: p, url: `http://127.0.0.1:${p}` }),
    prompt: async () => { throw new Error('should not prompt') }, out: s => lines.push(s), ...over,
  })
  running.push(r)
  return r
}
const adminWorks = async (url: string) =>
  (await fetch(`${url}/v1/admin/tokens`, { headers: { authorization: `Bearer ${adminToken()}` } })).status

describe('runUp', () => {
  it('first run creates the team, pairs this machine and serves', async () => {
    const { url } = await up()
    expect((await fetch(`${url}/health`)).status).toBe(200)
    expect(currentPairing(home)).toEqual({ handle: 'alice', relayUrl: url })
    expect(await adminWorks(url)).toBe(200)
    if (process.platform !== 'win32') {
      expect(statSync(join(home, '.claude-mesh', 'admin-token')).mode & 0o777).toBe(0o600)
      expect(statSync(dataDir()).mode & 0o777).toBe(0o700)
    }
    expect(existsSync(join(dataDir(), 'setup-unfinished'))).toBe(false)
    expect(run).toHaveBeenCalledWith('claude', expect.arrayContaining(['mcp', 'add']))
    const text = lines.join('\n')
    expect(text).toContain(`Relay running at ${url} (team "acme")`)
    expect(text).toContain('You are "alice" on this machine.')
    expect(text).toContain('mesh invite <handle>')
  })

  it('later runs ask nothing and keep the data', async () => {
    const first = await up()
    const token = adminToken()
    await first.close()
    const { url } = await up({ team: undefined, handle: undefined })
    expect(adminToken()).toBe(token)
    expect(await adminWorks(url)).toBe(200)
  })

  it('finishes setup when the first run could not start the server', async () => {
    const busy = createServer()
    await new Promise<void>(r => busy.listen(0, '127.0.0.1', r))
    const { port } = busy.address() as AddressInfo
    await expect(up({}, port)).rejects.toThrow(new RegExp(`Port ${port} is already in use.*--port`, 's'))
    await new Promise(r => busy.close(r))
    const { url } = await up({ team: undefined, handle: undefined })
    expect(currentPairing(home)?.handle).toBe('alice')
    expect(await adminWorks(url)).toBe(200)
  })

  it.each(['registering', 'saving the token'])('finishes setup when the first run stopped while %s', async when => {
    const port = await freePort()
    const stop: Run = async () => { throw new Error('stopped') }
    await expect(up({ run: stop }, port)).rejects.toThrow('stopped')
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow() // not left running
    if (when === 'saving the token') rmSync(join(home, '.claude-mesh', 'config.json'))
    vi.mocked(run).mockClear()
    const { url } = await up({ team: undefined, handle: undefined }, port)
    expect(currentPairing(home)).toEqual({ handle: 'alice', relayUrl: url })
    expect(run).toHaveBeenCalledWith('claude', expect.arrayContaining(['mcp', 'add']))
    expect(await adminWorks(url)).toBe(200)
    expect(existsSync(join(dataDir(), 'setup-unfinished'))).toBe(false)
  })

  it('survives being stopped again and again', async () => {
    const port = await freePort()
    const stop: Run = async () => { throw new Error('stopped') }
    for (let i = 0; i < 3; i++) {
      await expect(up({ run: stop }, port)).rejects.toThrow('stopped')
      rmSync(join(home, '.claude-mesh', 'token'))
    }
    const { url } = await up({}, port)
    expect(await adminWorks(url)).toBe(200)
    const devices = await (await fetch(`${url}/v1/admin/tokens`, { headers: { authorization: `Bearer ${adminToken()}` } })).json() as Array<{ tier: string; revoked_at: string | null }>
    expect(devices.filter(d => d.tier === 'human' && d.revoked_at === null)).toHaveLength(1)
  })

  it('issues a new admin token when the first run stopped before saving it', async () => {
    const port = await freePort()
    await expect(up({ run: async () => { throw new Error('stopped') } }, port)).rejects.toThrow('stopped')
    rmSync(join(home, '.claude-mesh', 'admin-token'))
    const { url } = await up({}, port)
    expect(await adminWorks(url)).toBe(200)
  })

  it.each([
    ["another relay's admin token", 'admin-token', 'T'.repeat(43), /manages another relay.*--force/s],
    ['a pairing with another team', 'config.json', '', /is paired as "al" with https:\/\/b\.example.*--force/s],
  ])('an unfinished setup does not take over %s', async (_name, file, content, message) => {
    const port = await freePort()
    await expect(up({ run: async () => { throw new Error('stopped') } }, port)).rejects.toThrow('stopped')
    const path = join(home, '.claude-mesh', file)
    const theirs = content || JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), self_handle: 'al', relay_url: 'https://b.example' })
    writeFileSync(path, theirs)
    writeFileSync(join(home, '.claude-mesh', 'admin-relay'), 'https://b.example')
    await expect(up({}, port)).rejects.toThrow(message)
    expect(readFileSync(path, 'utf8')).toBe(theirs)
    expect(readFileSync(join(home, '.claude-mesh', 'admin-relay'), 'utf8')).toBe('https://b.example')
    const { url } = await up({ force: true }, port)
    expect(await adminWorks(url)).toBe(200)
    expect(currentPairing(home)).toEqual({ handle: 'alice', relayUrl: url })
  })

  it('works on an IPv6 address', async () => {
    const port = await freePort()
    const { url } = await up({ listen: async () => ({ host: '::1', port, url: `http://[::1]:${port}` }) })
    expect(currentPairing(home)).toEqual({ handle: 'alice', relayUrl: url })
  })

  it('remembers which relay the admin token is for, also after a move', async () => {
    const relayOf = () => readFileSync(join(home, '.claude-mesh', 'admin-relay'), 'utf8')
    const first = await up()
    expect(relayOf()).toBe(first.url)
    await first.close()
    const second = await up()
    expect(relayOf()).toBe(second.url)
    await second.close()
    writeFileSync(join(home, '.claude-mesh', 'admin-relay'), 'https://another.example')
    await up()
    expect(relayOf()).toBe('https://another.example')
  })

  it('creates nothing when the agent would refuse to start', async () => {
    mkdirSync(join(home, '.git'))
    writeFileSync(join(home, '.git', 'config'), '[remote "origin"]\n\turl = git@example.com:me/dotfiles.git\n')
    await expect(up()).rejects.toThrow('git worktree')
    expect(existsSync(dataDir())).toBe(false)
  })

  it('asks again for an invalid handle and states the rule', async () => {
    const answers = ['Alice Smith', 'alice']
    const prompt = vi.fn(async () => answers.shift()!)
    await up({ handle: undefined, prompt })
    expect(prompt).toHaveBeenCalledTimes(2)
    expect(lines.join('\n')).toContain('lowercase letters, digits, _ or -')
    expect(currentPairing(home)?.handle).toBe('alice')
  })

  it('refuses to replace another pairing or admin token unless forced', async () => {
    const dir = join(home, '.claude-mesh')
    mkdirSync(dir)
    writeFileSync(join(dir, 'admin-token'), 'other')
    await expect(up()).rejects.toThrow(/manages another relay.*--force/s)
    expect(adminToken()).toBe('other')
    expect(existsSync(join(dataDir(), 'mesh.sqlite'))).toBe(false)
    const { url } = await up({ force: true })
    expect(readFileSync(join(dir, 'admin-token.old'), 'utf8')).toBe('other')
    expect(lines.join('\n')).toContain('admin-token.old')
    expect(await adminWorks(url)).toBe(200)
  })

  it('explains an address this machine no longer has', async () => {
    const listen = async () => ({ host: '203.0.113.7', port: 8443, url: 'http://203.0.113.7:8443' })
    await expect(up({ listen })).rejects.toThrow(/203\.0\.113\.7.*--host/s)
  })

  it('moving to a new address updates this machine\'s own config', async () => {
    const first = await up()
    await first.close()
    const { url } = await up()
    expect(url).not.toBe(first.url)
    expect(currentPairing(home)?.relayUrl).toBe(url)
  })

  it('never prints a secret', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    await up()
    const bearer = readFileSync(join(home, '.claude-mesh', 'token'), 'utf8')
    const text = lines.join('\n') + write.mock.calls.map(c => String(c[0])).join('')
    write.mockRestore()
    expect(text).not.toContain(adminToken())
    expect(text).not.toContain(bearer)
    expect(text).not.toMatch(/MESH-[0-9A-Z]{4}/)
  })
})

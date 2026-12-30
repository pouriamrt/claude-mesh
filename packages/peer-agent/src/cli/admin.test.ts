import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUser, runAdmin, runAdminAddUser, saveAdminToken } from './admin.ts'

const OLD = 'A'.repeat(43)
const NEW = 'B'.repeat(43)
const user = { handle: 'bob', display_name: 'Bob', tier: 'human', pair_code: 'MESH-XXXX-XXXX-XXXX', expires_at: '2026-04-20T00:00:00Z' }
const answering = (body: unknown, status = 201) =>
  vi.fn(async (_url: URL | string, _init?: RequestInit) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mesh-admin-'))
  for (const k of ['HOME', 'USERPROFILE']) vi.stubEnv(k, home)
  vi.stubEnv('MESH_RELAY', undefined)
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
const file = (name: string) => join(home, '.claude-mesh', name)

describe('runAdminAddUser', () => {
  it('POSTs to /v1/admin/users with admin bearer and prints pair code', async () => {
    const fetch = answering(user)
    const logs: string[] = []
    await runAdminAddUser({
      relayUrl: 'https://mesh.example', adminToken: 'admin-tok',
      handle: 'bob', displayName: 'Bob', tier: 'human',
      fetch: fetch as any, out: s => logs.push(s)
    })
    const [url, init] = fetch.mock.calls[0]!
    expect(String(url)).toContain('/v1/admin/users')
    expect((init!.headers as Record<string, string>).authorization).toBe('Bearer admin-tok')
    expect(logs.join('\n')).toContain('MESH-XXXX-XXXX-XXXX')
  })
})

describe('createUser', () => {
  const create = (body: unknown, status?: number) => createUser({
    relayUrl: 'https://mesh.example', adminToken: OLD, handle: 'bob', displayName: 'Bob', tier: 'human', fetch: answering(body, status) as any,
  })
  it('refuses a pair code that would break out of the command we print', async () => {
    await expect(create({ ...user, pair_code: "MESH-1'; echo pwned; '" })).rejects.toThrow('unexpected answer')
  })
  it('strips terminal control characters from errors', async () => {
    await expect(create('\x1b]52;c;cHduZWQ=\x07nope\x9b2J', 500)).rejects.toThrow('add-user failed: 500 ]52;c;cHduZWQ=nope2J')
  })
})

describe('admin token', () => {
  it('is only ever sent to its own relay', async () => {
    saveAdminToken({ home, token: OLD, relayUrl: 'https://mine.example' })
    writeFileSync(file('config.json'), JSON.stringify({ relay_url: 'https://other.example' }))
    vi.stubEnv('MESH_RELAY', 'https://env.example')
    const fetch = answering(user)
    vi.stubGlobal('fetch', fetch)
    await runAdmin(['add-user', '--handle', 'bob'])
    expect(String(fetch.mock.calls[0]![0])).toBe('https://mine.example/v1/admin/users')
    await runAdmin(['add-user', '--handle', 'bob', '--relay', 'https://flag.example'])
    expect(String(fetch.mock.calls[1]![0])).toBe('https://flag.example/v1/admin/users')
  })
  it('is not sent anywhere when its relay is unknown', async () => {
    saveAdminToken({ home, token: OLD, relayUrl: 'https://mine.example' })
    rmSync(file('admin-relay')) // as left by v0.1.7
    writeFileSync(file('config.json'), JSON.stringify({ relay_url: 'https://other.example' }))
    const fetch = answering(user)
    vi.stubGlobal('fetch', fetch)
    await expect(runAdmin(['add-user', '--handle', 'bob'])).rejects.toThrow(/mesh admin bootstrap --token-file .*admin-token.* --relay <url>/)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('bootstrap needs the relay, and remembers it', async () => {
    const src = join(home, 'admin.token')
    writeFileSync(src, OLD)
    vi.stubEnv('MESH_RELAY', 'https://other.example') // may be a team this machine only joined
    await expect(runAdmin(['bootstrap', '--token-file', src])).rejects.toThrow('--relay')
    expect(existsSync(file('admin-token'))).toBe(false)
    await runAdmin(['bootstrap', '--token-file', src, '--relay', 'https://mine.example/'])
    expect(readFileSync(file('admin-token'), 'utf8')).toBe(OLD)
    expect(readFileSync(file('admin-relay'), 'utf8')).toBe('https://mine.example')
  })
  it.each([
    [['purge-inactive', '--day', '90'], '--day'],
    [['purge-inactive', '--days', 'abc'], '--days'],
    [['add-user', '--handle', 'x', '--display-name', '--relay=http://evil.example'], 'usage'],
    [['add-user', '--handle', 'x', '--tier', 'boss'], '--tier'],
    [['disable-user', '--handle', 'bob'], '--handle'],
  ])('refuses %j', async (args, message) => {
    saveAdminToken({ home, token: OLD, relayUrl: 'https://mine.example' })
    const fetch = answering(user)
    vi.stubGlobal('fetch', fetch)
    await expect(runAdmin(args)).rejects.toThrow(message)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('add-user --force stops on a relay that would revoke the token in use', async () => {
    saveAdminToken({ home, token: OLD, relayUrl: 'https://mine.example' })
    const fetch = answering([{ handle: 'alice', tier: 'admin', revoked_at: null }], 200) // before 0.2.0: no `current`
    vi.stubGlobal('fetch', fetch)
    await expect(runAdmin(['add-user', '--handle', 'alice', '--force'])).rejects.toThrow(/Update the relay/)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('keeps every token it replaces, byte for byte, with its relay', () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(OLD, 'utf16le')])
    saveAdminToken({ home, token: OLD, relayUrl: 'https://a.example' })
    writeFileSync(file('admin-token'), utf16) // as PowerShell writes it
    expect(saveAdminToken({ home, token: OLD, relayUrl: 'https://a.example' })).toBeUndefined()
    writeFileSync(file('admin-token'), utf16)
    saveAdminToken({ home, token: NEW, relayUrl: 'https://b.example' })
    const second = saveAdminToken({ home, token: 'C'.repeat(43), relayUrl: 'https://c.example' })!
    expect(readFileSync(file('admin-token.old'))).toEqual(utf16)
    expect(readFileSync(file('admin-token.old.relay'), 'utf8')).toBe('https://a.example')
    expect(readFileSync(second, 'utf8')).toBe(NEW)
    expect(readFileSync(`${second}.relay`, 'utf8')).toBe('https://b.example')
  })
  it('keeps the token it replaces, and tightens permissions', () => {
    saveAdminToken({ home, token: OLD, relayUrl: 'https://mine.example' })
    rmSync(file('admin-token'))
    writeFileSync(file('admin-token'), OLD, { mode: 0o644 })
    expect(saveAdminToken({ home, token: NEW, relayUrl: 'https://new.example' })).toBe(file('admin-token.old'))
    expect(readFileSync(file('admin-token.old'), 'utf8')).toBe(OLD)
    expect(readFileSync(file('admin-token'), 'utf8')).toBe(NEW)
    if (process.platform !== 'win32') for (const f of ['admin-token', 'admin-token.old']) expect(statSync(file(f)).mode & 0o777).toBe(0o600)
    expect(saveAdminToken({ home, token: NEW, relayUrl: 'https://new.example' })).toBeUndefined()
    expect(readFileSync(file('admin-token.old'), 'utf8')).toBe(OLD)
  })
})

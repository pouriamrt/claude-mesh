import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatInvite, parseInvite, runInvite } from './invite.ts'
import { currentPairing } from './pairing.ts'

const CODE = 'MESH-AAAA-BBBB-CCCC'
const RELAY = 'http://100.64.0.1:8443'
const INVITE = `${RELAY}/join#${CODE}`

let home = ''
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'mesh-inv-')) })
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

function pairAs(handle: string) {
  const dir = join(home, '.claude-mesh')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'token'), 'A'.repeat(43))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    relay_url: RELAY, token_path: join(dir, 'token'), self_handle: handle,
  }))
}

describe('invite format', () => {
  it('round-trips', () => {
    expect(formatInvite(RELAY, CODE)).toBe(INVITE)
    expect(parseInvite(INVITE)).toEqual({ relayUrl: RELAY, code: CODE })
  })
  it('accepts whitespace and quotes picked up by copy and paste', () => {
    expect(parseInvite(` '${INVITE}'\n`)).toEqual({ relayUrl: RELAY, code: CODE })
    expect(parseInvite(`"${INVITE}"`)).toEqual({ relayUrl: RELAY, code: CODE })
  })
  it.each([
    ['no code', `${RELAY}/join`],
    ['not http', `ftp://x/join#${CODE}`],
    ['bad code', `${RELAY}/join#MESH-12`],
    ['bare code', CODE],
    ['empty', ''],
  ])('rejects %s', (_name, s) => {
    expect(() => parseInvite(s)).toThrow(/^That doesn't look like an invite/)
  })
})

describe('currentPairing', () => {
  it('needs both config and token', () => {
    expect(currentPairing(home)).toBeNull()
    pairAs('alice')
    expect(currentPairing(home)).toEqual({ handle: 'alice', relayUrl: RELAY })
    rmSync(join(home, '.claude-mesh', 'token'))
    expect(currentPairing(home)).toBeNull()
  })
})

describe('runInvite', () => {
  let printed: string[]
  beforeEach(() => { printed = [] })
  const created = (status = 201) => new Response(JSON.stringify({
    handle: 'bob', display_name: 'bob', tier: 'human', pair_code: CODE, expires_at: '2027-01-01T00:00:00Z',
  }), { status })
  function invite(over: Partial<Parameters<typeof runInvite>[0]> = {}) {
    return runInvite({
      handle: 'bob', reset: false, yes: false, home, relayUrl: RELAY, adminToken: 'T'.repeat(43),
      fetch: vi.fn(async () => created()) as any, confirm: async () => true, out: s => printed.push(s), ...over,
    })
  }

  it('prints the invite once with the command to run', async () => {
    await invite()
    const text = printed.join('\n')
    expect(text.split(INVITE)).toHaveLength(2)
    expect(text).toContain(`mesh join '${INVITE}'`)
    expect(text).toContain('Valid once, for 24 hours.')
    expect(text).not.toContain('T'.repeat(43))
  })
  it('explains how to re-invite an existing handle', async () => {
    const fetch = (async () => new Response('{"error":"handle_taken"}', { status: 409 })) as any
    await expect(invite({ fetch })).rejects.toThrow(
      '"bob" already exists. For a new invite: mesh invite bob --reset (disconnects their devices)')
  })
  it('--reset asks first and stops on no', async () => {
    const fetch = vi.fn(async () => created(200)) as any
    await expect(invite({ reset: true, confirm: async () => false, fetch })).rejects.toThrow('Cancelled')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('--reset --yes skips the question and sends force', async () => {
    const fetch = vi.fn(async () => created(200)) as any
    const confirm = vi.fn(async () => false)
    await invite({ reset: true, yes: true, fetch, confirm })
    expect(confirm).not.toHaveBeenCalled()
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ handle: 'bob', force: true })
  })
  it('refuses to reset the handle that holds the admin token', async () => {
    pairAs('alice')
    const fetch = vi.fn() as any
    await expect(invite({ handle: 'alice', reset: true, yes: true, fetch })).rejects.toThrow(/admin token/)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('rejects an invalid handle before any request', async () => {
    const fetch = vi.fn() as any
    await expect(invite({ handle: 'Bob Smith', fetch })).rejects.toThrow(/lowercase/)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('warns when only this machine can use the invite', async () => {
    await invite({ relayUrl: 'http://127.0.0.1:8443' })
    expect(printed.join('\n')).toContain('This invite only works on this machine.')
  })
})

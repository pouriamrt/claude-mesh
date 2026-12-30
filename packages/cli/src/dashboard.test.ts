import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runPair } from '../../peer-agent/src/cli/pair.ts'
import { createUser, saveAdminToken } from '../../peer-agent/src/cli/admin.ts'
import { openBrowser, runDashboard } from './dashboard.ts'
import { startTestRelay, type TestRelay } from '../test/relay.ts'

describe('runDashboard', () => {
  let home = ''
  let relay: TestRelay
  let printed = ''
  const out = (s: string): void => { printed += s + '\n' }
  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'mesh-dash-'))
    printed = ''
    relay = await startTestRelay()
    await runPair({ relayUrl: relay.url, pairCode: relay.pairCode, deviceLabel: 'd', home, out: () => {} })
  })
  afterEach(async () => { await relay.close(); rmSync(home, { recursive: true, force: true }) })

  async function whoOpens(link: string): Promise<{ handle: string; admin: boolean }> {
    const code = /#login=([\w-]+)$/.exec(link)![1]
    const { token } = await (await fetch(`${relay.url}/v1/web/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }),
    })).json() as { token: string }
    return (await (await fetch(`${relay.url}/v1/web/state`, { headers: { authorization: `Bearer ${token}` } })).json() as { me: { handle: string; admin: boolean } }).me
  }

  it('opens the browser signed in, without printing the link', async () => {
    let link = ''
    await runDashboard({ home, print: false, open: async url => { link = url; return true }, out })
    expect(link.startsWith(`${relay.url}/#login=`)).toBe(true)
    expect(await whoOpens(link)).toMatchObject({ handle: 'alice', admin: false })
    expect(printed).not.toContain('#login=')
    expect(printed).toContain('--print')
  })
  it('signs the host in as admin', async () => {
    saveAdminToken({ home, token: relay.adminToken, relayUrl: relay.url })
    let link = ''
    await runDashboard({ home, print: false, open: async url => { link = url; return true }, out })
    expect(await whoOpens(link)).toMatchObject({ admin: true })
  })
  it('stays yourself on a machine that holds someone else\'s admin token', async () => {
    const { pair_code } = await createUser({ relayUrl: relay.url, adminToken: relay.adminToken, handle: 'bob', displayName: 'bob', tier: 'human' })
    await runPair({ relayUrl: relay.url, pairCode: pair_code, deviceLabel: 'd', home, out: () => {} })
    saveAdminToken({ home, token: relay.adminToken, relayUrl: relay.url })
    let link = ''
    await runDashboard({ home, print: false, open: async url => { link = url; return true }, out })
    expect(await whoOpens(link)).toMatchObject({ handle: 'bob', admin: false })
  })
  it('never sends an admin token to a relay it is not for', async () => {
    saveAdminToken({ home, token: 'B'.repeat(43), relayUrl: 'http://other.test:8443' })
    let link = ''
    await runDashboard({ home, print: false, open: async url => { link = url; return true }, out })
    expect(await whoOpens(link)).toMatchObject({ admin: false })
  })
  it('falls back to the device when the admin token is no longer valid', async () => {
    saveAdminToken({ home, token: 'B'.repeat(43), relayUrl: relay.url })
    let link = ''
    await runDashboard({ home, print: false, open: async url => { link = url; return true }, out })
    expect(await whoOpens(link)).toMatchObject({ admin: false })
  })
  it('prints the link when no browser opens', async () => {
    await runDashboard({ home, print: false, open: async () => false, out })
    expect(printed).toMatch(/#login=[\w-]+\n/)
    expect(printed).toContain('2 minutes')
  })
  it('--print does not touch the browser', async () => {
    const open = vi.fn()
    await runDashboard({ home, print: true, open, out })
    expect(open).not.toHaveBeenCalled()
    expect(printed).toContain('#login=')
  })
  it('explains an unpaired machine, a revoked one and an old relay', async () => {
    const o = { print: true, open: async () => true, out }
    const empty = mkdtempSync(join(tmpdir(), 'mesh-dash-'))
    await expect(runDashboard({ ...o, home: empty })).rejects.toThrow('mesh join')
    rmSync(empty, { recursive: true })
    const answer = (status: number) => async () => new Response('{"error":"x"}', { status })
    await expect(runDashboard({ ...o, home, fetch: answer(404) })).rejects.toThrow('older version')
    await expect(runDashboard({ ...o, home, fetch: answer(401) })).rejects.toThrow('mesh doctor')
  })
  it('refuses a code that could change the link', async () => {
    const fetch = async () => new Response(JSON.stringify({ handle: 'alice', code: 'x" & calc' }), { status: 200 })
    await expect(runDashboard({ home, print: true, open: async () => true, out, fetch })).rejects.toThrow('unexpected answer')
    expect(printed).toBe('')
  })
})

describe('openBrowser', () => {
  it('needs a screen on Linux', async () => {
    expect(await openBrowser('http://x', { env: {}, platform: 'linux' })).toBe(false)
  })
  it.runIf(process.platform !== 'win32')('reports whether the opener worked', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'mesh-bin-'))
    mkdirSync(bin, { recursive: true })
    const env = { DISPLAY: ':0', PATH: bin }
    expect(await openBrowser('http://x', { env, platform: 'linux' })).toBe(false)
    writeFileSync(join(bin, 'xdg-open'), '#!/bin/sh\nexit 3\n', { mode: 0o755 })
    expect(await openBrowser('http://x', { env, platform: 'linux' })).toBe(false)
    writeFileSync(join(bin, 'xdg-open'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    expect(await openBrowser('http://x', { env, platform: 'linux' })).toBe(true)
    // Some browsers stay in the foreground until they are closed.
    writeFileSync(join(bin, 'xdg-open'), '#!/bin/sh\nexec /bin/sleep 5\n', { mode: 0o755 })
    expect(await openBrowser('http://x', { env, platform: 'linux', waitMs: 200 })).toBe(true)
    rmSync(bin, { recursive: true })
  })
})

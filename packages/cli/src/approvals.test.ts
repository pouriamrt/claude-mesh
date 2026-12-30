import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUser } from '../../peer-agent/src/cli/admin.ts'
import { runPair } from '../../peer-agent/src/cli/pair.ts'
import { loadConfig } from '../../peer-agent/src/config.ts'
import { runApprovals } from './approvals.ts'
import { startTestRelay, type TestRelay } from '../test/relay.ts'

describe('runApprovals', () => {
  let home = ''
  let relay: TestRelay
  let printed = ''
  const config = () => join(home, '.claude-mesh', 'config.json')
  const run = (to?: string, off = false) => { printed = ''; return runApprovals({ home, to, off, out: s => { printed += s + '\n' } }) }
  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'mesh-appr-'))
    relay = await startTestRelay()
    await runPair({ relayUrl: relay.url, pairCode: relay.pairCode, deviceLabel: 'd', home, out: () => {} })
    await createUser({ relayUrl: relay.url, adminToken: relay.adminToken, handle: 'bob', displayName: 'bob', tier: 'human' })
  })
  afterEach(async () => { await relay.close(); rmSync(home, { recursive: true, force: true }) })

  it('is off until turned on, and can be turned off again', async () => {
    await run()
    expect(printed).toContain('off')
    await run('bob')
    expect(loadConfig(config()).permission_relay).toEqual({ enabled: true, routing: 'ask_specific_peer:bob' })
    expect(printed).toMatch(/bob.*allow or deny/s)
    expect(printed).toContain('Restart Claude Code')
    await run()
    expect(printed).toContain('bob')
    await run('@team')
    expect(loadConfig(config()).permission_relay).toEqual({ enabled: true, routing: 'ask_team' })
    await run(undefined, true)
    expect(loadConfig(config()).permission_relay).toEqual({ enabled: false, routing: 'never_relay' })
  })
  it('keeps the rest of the config', async () => {
    const before = JSON.parse(readFileSync(config(), 'utf8')) as object
    await run('bob')
    expect(JSON.parse(readFileSync(config(), 'utf8'))).toEqual({ ...before, permission_relay: { enabled: true, routing: 'ask_specific_peer:bob' } })
  })
  it('does not print what a hostile relay puts in a handle', async () => {
    relay.db.prepare("UPDATE human SET handle=? WHERE handle='bob'").run('\u001b]0;owned\u0007')
    await expect(run('nobody')).rejects.toThrow('unexpected answer')
  })
  it.each([['alice', 'yourself'], ['bbo', 'no "bbo"'], ['Bob!', 'no "Bob!"']])('refuses %s', async (to, message) => {
    await expect(run(to)).rejects.toThrow(message)
    expect(loadConfig(config()).permission_relay.enabled).toBe(false)
  })
})

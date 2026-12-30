import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from './main.ts'
import { startTestRelay } from '../test/relay.ts'

describe('main', () => {
  let printed = ''
  beforeEach(() => {
    printed = ''
    vi.spyOn(console, 'log').mockImplementation((s: string) => { printed += s + '\n' })
    vi.spyOn(console, 'error').mockImplementation((s: string) => { printed += s + '\n' })
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

  function useHome(): string {
    const home = mkdtempSync(join(tmpdir(), 'mesh-main-'))
    for (const k of ['HOME', 'USERPROFILE']) vi.stubEnv(k, home)
    vi.stubEnv('MESH_DATA', undefined)
    return home
  }

  it('--help lists every command', async () => {
    expect(await main(['--help'])).toBe(0)
    for (const c of ['up', 'invite', 'join', 'claude', 'dashboard', 'approvals', 'add-device', 'doctor', 'pair', 'send', 'respond', 'admin']) expect(printed).toMatch(new RegExp(`^  ${c}\\b`, 'm'))
  })
  it('<command> --help prints that command\'s usage', async () => {
    expect(await main(['send', '--help'])).toBe(0)
    expect(printed).toContain('mesh send <to> <content>')
  })
  it.each(['--version', '-v'])('%s prints the version of the package', async flag => {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(await main([flag])).toBe(0)
    expect(printed).toBe(`${version}\n`)
  })
  it('rejects an unknown command', async () => {
    expect(await main(['nope'])).toBe(2)
    expect(printed).toContain('mesh --help')
  })
  it.each(['invite', 'join', 'pair'])('%s without its argument prints usage', async name => {
    expect(await main([name])).toBe(1)
    expect(printed).toContain(`usage: mesh ${name}`)
  })
  it.each([
    [['up', '--hots', '127.0.0.1'], '--hots'],
    [['up', '--team', '--handle', 'al'], '--team'],
    [['up', '127.0.0.1'], 'usage: mesh up'],
    [['invite', 'bob', 'carol'], 'usage: mesh invite'],
    [['join', 'x', '--froce'], '--froce'],
    [['approvals', 'bob', '--off'], 'usage: mesh approvals'],
    [['approvals', '--team', '--off'], 'usage: mesh approvals'],
    [['add-device', 'bob'], 'usage: mesh add-device'],
    [['dashboard', 'x'], 'usage: mesh dashboard'],
  ])('refuses %j instead of guessing', async (args, message) => {
    const home = useHome()
    expect(await main(args)).toBe(1)
    expect(printed).toContain(message)
    expect(existsSync(join(home, '.claude-mesh'))).toBe(false)
    rmSync(home, { recursive: true })
  })
  it('reads --option=value', async () => {
    const home = useHome()
    expect(await main(['up', '--team=t', '--handle=a', '--host=127.0.0.1', '--port=abc'])).toBe(1)
    expect(printed).toContain('--port must be')
    rmSync(home, { recursive: true })
  })
  it.each([['invite', 'carl', '--help'], ['send', 'carl', '-h'], ['admin', 'disable-user', 'carl', '--help']])('%s %s %s only shows help', async (...args) => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect(await main(args)).toBe(0)
    expect(printed).toContain(`usage: mesh ${args[0]}`)
    expect(fetch).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
  it('rejects a bad port before creating anything', async () => {
    const home = useHome()
    expect(await main(['up', '--team', 't', '--handle', 'a', '--port', 'abc'])).toBe(1)
    expect(printed).toContain('--port must be')
    rmSync(home, { recursive: true })
  })
  it('invite works on the host and explains itself elsewhere', async () => {
    const home = useHome()
    vi.spyOn(process.stdout, 'write').mockReturnValue(true) // relay access log
    const relay = await startTestRelay()
    try {
      expect(await main(['invite', 'bob', '--relay', relay.url])).toBe(1)
      expect(printed).toContain('Only the machine that hosts the relay can create invites')
      mkdirSync(join(home, '.claude-mesh'))
      writeFileSync(join(home, '.claude-mesh', 'admin-token'), relay.adminToken)
      expect(await main(['invite', 'bob', '--relay', relay.url])).toBe(0)
      expect(printed).toContain(`mesh join '${relay.url}/join#MESH-`)
    } finally {
      await relay.close()
      rmSync(home, { recursive: true })
    }
  })
  it('prints a failure as one line and returns 1', async () => {
    expect(await main(['send'])).toBe(1)
    expect(printed.trim().split('\n')).toHaveLength(1)
  })
})

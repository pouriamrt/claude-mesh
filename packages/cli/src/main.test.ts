import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
    for (const c of ['up', 'invite', 'join', 'claude', 'doctor', 'pair', 'send', 'respond', 'admin']) expect(printed).toMatch(new RegExp(`^  ${c}\\b`, 'm'))
  })
  it('<command> --help prints that command\'s usage', async () => {
    expect(await main(['send', '--help'])).toBe(0)
    expect(printed).toContain('mesh send <to> <content>')
  })
  it('rejects an unknown command', async () => {
    expect(await main(['nope'])).toBe(2)
    expect(printed).toContain('mesh --help')
  })
  it.each(['invite', 'join', 'pair'])('%s without its argument prints usage', async name => {
    expect(await main([name])).toBe(1)
    expect(printed).toContain(`usage: mesh ${name}`)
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

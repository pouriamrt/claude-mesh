import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { main } from './main.ts'

describe('main', () => {
  let printed = ''
  beforeEach(() => {
    printed = ''
    vi.spyOn(console, 'log').mockImplementation((s: string) => { printed += s + '\n' })
    vi.spyOn(console, 'error').mockImplementation((s: string) => { printed += s + '\n' })
  })
  afterEach(() => { vi.restoreAllMocks() })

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
  it('prints a failure as one line and returns 1', async () => {
    expect(await main(['send'])).toBe(1)
    expect(printed.trim().split('\n')).toHaveLength(1)
  })
})

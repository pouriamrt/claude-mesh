import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveRelayUrl } from './relay-url.ts'

let CFG_DIR = ''
let CFG_PATH = ''

describe('resolveRelayUrl', () => {
  let home = ''
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'mesh-url-'))
    for (const k of ['HOME', 'USERPROFILE']) vi.stubEnv(k, home)
    vi.stubEnv('MESH_RELAY', undefined)
    CFG_DIR = join(home, '.claude-mesh')
    CFG_PATH = join(CFG_DIR, 'config.json')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('prefers --relay flag over everything else', () => {
    vi.stubEnv('MESH_RELAY', 'http://env:8443')
    writeConfig('http://cfg:8443')
    expect(resolveRelayUrl(['--relay', 'http://flag:8443'])).toBe('http://flag:8443')
  })

  it('falls back to MESH_RELAY env when no flag', () => {
    vi.stubEnv('MESH_RELAY', 'http://env:8443')
    writeConfig('http://cfg:8443')
    expect(resolveRelayUrl([])).toBe('http://env:8443')
  })

  it('falls back to ~/.claude-mesh/config.json relay_url when neither flag nor env', () => {
    writeConfig('http://cfg:8443')
    expect(resolveRelayUrl([])).toBe('http://cfg:8443')
  })

  it('throws a helpful error when nothing is configured', () => {
    expect(() => resolveRelayUrl([])).toThrow(/missing relay URL/)
  })

  it('ignores an unparseable config.json and treats as missing', () => {
    mkdirSync(CFG_DIR, { recursive: true })
    writeFileSync(CFG_PATH, '{not valid json')
    expect(() => resolveRelayUrl([])).toThrow(/missing relay URL/)
  })

  it('ignores a config.json without relay_url and treats as missing', () => {
    mkdirSync(CFG_DIR, { recursive: true })
    writeFileSync(CFG_PATH, JSON.stringify({ self_handle: 'alice' }))
    expect(() => resolveRelayUrl([])).toThrow(/missing relay URL/)
  })
})

function writeConfig(relayUrl: string): void {
  mkdirSync(CFG_DIR, { recursive: true })
  writeFileSync(CFG_PATH, JSON.stringify({ relay_url: relayUrl, token_path: '/tmp/x' }))
}

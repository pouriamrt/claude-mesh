import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, readFileSync, existsSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runPair } from './pair.ts'

let workdir = ''
beforeEach(() => { workdir = mkdtempSync(join(tmpdir(), 'mesh-pair-')) })
afterEach(() => { rmSync(workdir, { recursive: true, force: true }) })

describe('runPair', () => {
  it('POSTs the pair code to the relay and writes token + config', async () => {
    const fakeFetch = vi.fn(async () => new Response(JSON.stringify({
      token: 'A'.repeat(43),
      human: { handle: 'bob', display_name: 'Bob' },
      team: { id: 't1', name: 'acme' }
    }), { status: 200 }))
    await runPair({
      relayUrl: 'https://mesh.example',
      pairCode: 'MESH-XXXX-XXXX-XXXX',
      deviceLabel: 'laptop',
      home: workdir,
      fetch: fakeFetch as any
    })
    expect(existsSync(join(workdir, '.claude-mesh/token'))).toBe(true)
    expect(readFileSync(join(workdir, '.claude-mesh/token'), 'utf8')).toBe('A'.repeat(43))
    const cfg = JSON.parse(readFileSync(join(workdir, '.claude-mesh/config.json'), 'utf8'))
    expect(cfg.relay_url).toBe('https://mesh.example')
    expect(cfg.token_path).toContain('.claude-mesh')
    expect(cfg.permission_relay.enabled).toBe(false)
  })

  it('throws on non-200 from relay', async () => {
    const fakeFetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'code_expired' }), { status: 400 }))
    await expect(runPair({
      relayUrl: 'https://mesh.example', pairCode: 'MESH-X', deviceLabel: 'l',
      home: workdir, fetch: fakeFetch as any
    })).rejects.toThrow(/code_expired/)
  })

  it.each([
    ['no human', { token: 'B'.repeat(43), team: { id: 't1', name: 'x' } }],
    ['escape codes in the handle', { token: 'B'.repeat(43), human: { handle: '\x1b[2Jbob', display_name: 'x' }, team: { id: 't1', name: 'x' } }],
    ['a token that is not one', { token: 'x\ny', human: { handle: 'bob', display_name: 'x' }, team: { id: 't1', name: 'x' } }],
    ['no JSON', '<html>'],
  ])('keeps the old pairing when the answer has %s', async (_name, body) => {
    mkdirSync(join(workdir, '.claude-mesh'))
    writeFileSync(join(workdir, '.claude-mesh/token'), 'old')
    await expect(runPair({
      relayUrl: 'https://mesh.example', pairCode: 'MESH-X', deviceLabel: 'l', home: workdir, out: () => {},
      fetch: (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body))) as any,
    })).rejects.toThrow('unexpected answer')
    expect(readFileSync(join(workdir, '.claude-mesh/token'), 'utf8')).toBe('old')
  })

  it('replaces a loosely protected token file with a private one', async () => {
    mkdirSync(join(workdir, '.claude-mesh'))
    writeFileSync(join(workdir, '.claude-mesh/token'), 'old', { mode: 0o644 })
    await runPair({
      relayUrl: 'https://mesh.example', pairCode: 'MESH-X', deviceLabel: 'l', home: workdir, out: () => {},
      fetch: (async () => new Response(JSON.stringify({
        token: 'A'.repeat(43), human: { handle: 'bob', display_name: 'Bob' }, team: { id: 't1', name: 'acme' } }))) as any,
    })
    if (process.platform !== 'win32') expect(statSync(join(workdir, '.claude-mesh/token')).mode & 0o777).toBe(0o600)
  })

  describe('re-pairing', () => {
    const cfgPath = () => join(workdir, '.claude-mesh/config.json')
    const readCfg = () => JSON.parse(readFileSync(cfgPath(), 'utf8'))
    const pairWith = (relayUrl: string, teamId = 't1') => runPair({
      relayUrl, pairCode: 'MESH-XXXX-XXXX-XXXX', deviceLabel: 'laptop', home: workdir, out: () => {},
      fetch: (async () => new Response(JSON.stringify({
        token: 'A'.repeat(43), human: { handle: 'bob', display_name: 'Bob' }, team: { id: teamId, name: 'acme' }
      }), { status: 200 })) as any
    })
    const seed = (cfg: unknown) => {
      mkdirSync(join(workdir, '.claude-mesh'), { recursive: true })
      writeFileSync(cfgPath(), typeof cfg === 'string' ? cfg : JSON.stringify(cfg))
    }
    const old = {
      relay_url: 'https://mesh.example', team_id: 't1', token_path: '/old/token', self_handle: 'old',
      permission_relay: { enabled: true, routing: 'ask_team' },
      presence: { auto_publish_cwd: false, auto_publish_branch: true, auto_publish_repo: true },
    }

    it('keeps settings when the relay is the same', async () => {
      seed(old)
      await pairWith('https://mesh.example')
      expect(readCfg()).toMatchObject({
        self_handle: 'bob', token_path: join(workdir, '.claude-mesh', 'token'),
        permission_relay: { enabled: true, routing: 'ask_team' }, presence: { auto_publish_cwd: false },
      })
    })
    it('turns permission relay off for a different relay but keeps presence', async () => {
      seed(old)
      await pairWith('https://other.example')
      expect(readCfg()).toMatchObject({
        relay_url: 'https://other.example',
        permission_relay: { enabled: false, routing: 'never_relay' }, presence: { auto_publish_cwd: false },
      })
    })
    it.each([['another team', 't2', old], ['a config that never recorded its team', 't1', { ...old, team_id: undefined }]])(
      'turns permission relay off for %s at the same address', async (_name, teamId, before) => {
        seed(before)
        await pairWith('https://mesh.example', teamId)
        expect(readCfg()).toMatchObject({ team_id: teamId, permission_relay: { enabled: false, routing: 'never_relay' } })
      })
    it('falls back to defaults when the old config is unreadable', async () => {
      seed('{not json')
      await pairWith('https://mesh.example')
      expect(readCfg()).toMatchObject({ permission_relay: { enabled: false }, presence: { auto_publish_cwd: true } })
    })
  })
})

import { afterEach, describe, it, expect, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { callRespond, runRespond } from './respond.ts'

describe('callRespond', () => {
  it('POSTs /v1/permission/respond with request_id and verdict', async () => {
    const fakeFetch = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, verdict_id: 'msg_y' }), { status: 200 }))
    const r = await callRespond({
      relayUrl: 'https://x', token: 'tok',
      requestId: 'abcde', verdict: 'allow', reason: 'ok',
      fetch: fakeFetch as any
    })
    expect(r.ok).toBe(true)
  })
  it('throws on 404', async () => {
    const fakeFetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'request_not_found' }), { status: 404 }))
    await expect(callRespond({
      relayUrl: 'https://x', token: 'tok', requestId: 'abcde', verdict: 'deny',
      fetch: fakeFetch as any
    })).rejects.toThrow(/request_not_found/)
  })
})

describe('runRespond', () => {
  const home = mkdtempSync(join(tmpdir(), 'mesh-respond-'))
  afterEach(() => { rmSync(home, { recursive: true, force: true }); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it("never reads an option out of another option's value, and prints no control characters", async () => {
    for (const k of ['HOME', 'USERPROFILE']) vi.stubEnv(k, home)
    vi.stubEnv('MESH_RELAY', 'http://mine.example')
    mkdirSync(join(home, '.claude-mesh'), { recursive: true })
    writeFileSync(join(home, '.claude-mesh', 'token'), 'A'.repeat(43))
    const fetch = vi.fn(async (_url: URL, _init: RequestInit) => new Response('{"ok":true,"verdict_id":"\\u001b[2Jx"}'))
    vi.stubGlobal('fetch', fetch)
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    await runRespond(['abcde', 'deny', '--reason=--relay=http://evil.example'])
    expect(String(fetch.mock.calls[0]![0])).toBe('http://mine.example/v1/permission/respond')
    expect(String(write.mock.calls[0]![0])).not.toContain('\u001b')
    await expect(runRespond(['abcde', 'deny', '--reason', '--relay=http://evil.example'])).rejects.toThrow('usage')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

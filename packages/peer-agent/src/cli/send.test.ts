import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSend } from './send.ts'

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mesh-send-'))
  for (const k of ['HOME', 'USERPROFILE']) vi.stubEnv(k, home)
  mkdirSync(join(home, '.claude-mesh'))
  writeFileSync(join(home, '.claude-mesh', 'token'), 'A'.repeat(43))
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function relay() {
  const fetch = vi.fn(async (_url: URL, _init: RequestInit) => new Response('{}', { status: 201 }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

it('sends unquoted words as one message', async () => {
  const fetch = relay()
  await runSend(['bob', 'hello', 'there', '--relay', 'http://r.example'])
  expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toMatchObject({ to: 'bob', content: 'hello there' })
})

it('refuses a mistyped option instead of using the default relay', async () => {
  const fetch = relay()
  await expect(runSend(['bob', 'hi', '--rely', 'http://r.example'])).rejects.toThrow('--rely')
  expect(fetch).not.toHaveBeenCalled()
})

it('sends what follows -- as it is', async () => {
  const fetch = relay()
  await runSend(['bob', '--relay=http://r.example', '--', '--help'])
  expect(String(fetch.mock.calls[0]![0])).toBe('http://r.example/v1/messages')
  expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toMatchObject({ to: 'bob', content: '--help' })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startTestRelay, type TestRelay } from '../test/relay.ts'
import { createUser } from '../../peer-agent/src/cli/admin.ts'
import { formatInvite } from './invite.ts'
import { runJoin } from './join.ts'
import { currentPairing } from './pairing.ts'
import { addCommandText, SERVER_NAME, type Run } from './register.ts'

const AGENT = '/opt/mesh/dist/agent.js'

let home = ''
let relay: TestRelay
let lines: string[]
beforeEach(async () => {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true) // relay access log
  home = mkdtempSync(join(tmpdir(), 'mesh-join-'))
  relay = await startTestRelay()
  lines = []
})
afterEach(async () => {
  await relay.close()
  rmSync(home, { recursive: true, force: true })
  vi.restoreAllMocks()
})

/** Behaves like `claude`: answers --version, and writes `mcp add` to the config file. */
const fakeClaude: Run = async (_cmd, args) => {
  if (args[0] === '--version') return { code: 0, output: '2.1.358 (Claude Code)' }
  const path = join(home, '.claude.json')
  if (existsSync(path)) return { code: 1, output: `Claude configuration file at ${path} is corrupted` }
  const [command, ...rest] = args.slice(args.indexOf('--') + 1)
  writeFileSync(path, JSON.stringify({ mcpServers: { [SERVER_NAME]: { command, args: rest } } }))
  return { code: 0, output: 'Added' }
}
const invited = async (handle: string) => {
  const u = await createUser({ relayUrl: relay.url, adminToken: relay.adminToken, handle, displayName: handle, tier: 'human' })
  return formatInvite(relay.url, u.pair_code)
}
const doJoin = (invite: string, over: Partial<Parameters<typeof runJoin>[0]> = {}) => runJoin({
  invite, force: false, label: 'laptop', home, env: {}, nodeVersion: '22.13.0', agent: AGENT,
  run: fakeClaude, out: s => lines.push(s), ...over,
})
const files = () => ['token', 'config.json'].map(f => readFileSync(join(home, '.claude-mesh', f), 'utf8'))

describe('runJoin', () => {
  it('pairs, registers and passes the checks', async () => {
    expect(await doJoin(await invited('bob'))).toBe(true)
    expect(currentPairing(home)).toEqual({ handle: 'bob', relayUrl: relay.url })
    const text = lines.join('\n')
    expect(text).toContain('✓ Token')
    expect(text).toContain('✓ Registered')
    expect(text).not.toContain(files()[0])
  })

  it('refuses to replace a pairing without --force', async () => {
    await doJoin(await invited('bob'))
    const before = files()
    const invite = await invited('carol')
    await expect(doJoin(invite)).rejects.toThrow(`Already paired as "bob" with ${relay.url}. Use --force to replace it.`)
    expect(files()).toEqual(before)
    rmSync(join(home, '.claude.json'))
    expect(await doJoin(invite, { force: true })).toBe(true)
    expect(currentPairing(home)?.handle).toBe('carol')
  })

  it.each(['/home/a/.npm/_npx/123/node_modules/claude-mesh/dist/agent.js', 'C:\\npm\\_npx\\1\\dist\\agent.js'])(
    'stops before pairing when run through npx (%s)', async agent => {
      const invite = await invited('bob')
      await expect(doJoin(invite, { agent })).rejects.toThrow('npm install -g @pouria1206/claude-mesh')
      expect(await doJoin(invite)).toBe(true)
    })

  it('keeps the invite usable when the agent would refuse to start', async () => {
    const invite = await invited('bob')
    mkdirSync(join(home, '.git'))
    writeFileSync(join(home, '.git', 'config'), '[remote "origin"]\n\turl = git@example.com:me/dotfiles.git\n')
    await expect(doJoin(invite)).rejects.toThrow('git worktree')
    rmSync(join(home, '.git'), { recursive: true })
    expect(await doJoin(invite)).toBe(true)
  })

  it('names the relay it cannot reach', async () => {
    await expect(doJoin('http://127.0.0.1:1/join#MESH-AAAA-BBBB-CCCC')).rejects.toThrow("Can't reach the relay at http://127.0.0.1:1")
  })

  it('explains a used, expired or unknown invite', async () => {
    const used = await invited('bob')
    await doJoin(used)
    await expect(doJoin(used, { force: true })).rejects.toThrow(/already used.*new invite/s)
    const expired = await invited('carol')
    relay.db.prepare("UPDATE pair_code SET expires_at='2020-01-01T00:00:00Z' WHERE consumed_at IS NULL").run()
    await expect(doJoin(expired, { force: true })).rejects.toThrow(/expired.*new invite/s)
    await expect(doJoin(`${relay.url}/join#MESH-AAAA-BBBB-CCCC`, { force: true })).rejects.toThrow(/not valid.*new invite/s)
  })

  it('explains the limit on attempts', async () => {
    const limited = (async () => new Response('{"error":"rate_limited"}', { status: 429 })) as any
    await expect(doJoin(`${relay.url}/join#MESH-AAAA-BBBB-CCCC`, { fetch: limited })).rejects.toThrow(/Wait a minute/)
  })

  it('leaves a malformed ~/.claude.json untouched and prints the manual command', async () => {
    const path = join(home, '.claude.json')
    const bytes = '{"projects":{"keep":"me"},}'
    writeFileSync(path, bytes)
    expect(await doJoin(await invited('bob'))).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe(bytes)
    expect(lines.join('\n')).toContain(addCommandText(AGENT))
  })
})

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addArgs, addCommandText, findCommand, readRegistration, registerMcp, runCommand, SERVER_NAME, type Run } from './register.ts'

const AGENT = '/opt/mesh/dist/agent.js'

function fakeRun(...results: Array<{ code: number | null; output: string }>) {
  const calls: Array<[string, string[]]> = []
  const run: Run = async (cmd, args) => { calls.push([cmd, args]); return results.shift()! }
  return { run, calls }
}

describe('registerMcp', () => {
  it('adds the server through claude', async () => {
    const { run, calls } = fakeRun({ code: 0, output: 'Added' })
    expect(await registerMcp({ agent: AGENT, run })).toEqual({ ok: true })
    expect(calls).toEqual([['claude', addArgs(AGENT)]])
    expect(addArgs(AGENT)).toEqual(['mcp', 'add', '--scope', 'user', SERVER_NAME, '--', process.execPath, AGENT])
  })

  it('replaces an existing entry', async () => {
    const { run, calls } = fakeRun(
      { code: 1, output: 'MCP server claude-mesh-peers already exists in user config' },
      { code: 0, output: 'Removed' },
      { code: 0, output: 'Added' },
    )
    expect(await registerMcp({ agent: AGENT, run })).toEqual({ ok: true })
    expect(calls.map(c => c[1])).toEqual([
      addArgs(AGENT), ['mcp', 'remove', '--scope', 'user', SERVER_NAME], addArgs(AGENT),
    ])
  })

  it('returns the manual command when claude is not installed', async () => {
    const { run } = fakeRun({ code: null, output: '' })
    expect(await registerMcp({ agent: AGENT, run })).toMatchObject({ ok: false, command: addCommandText(AGENT) })
  })

  it('never removes anything when the config is corrupted', async () => {
    const { run, calls } = fakeRun({ code: 1, output: 'Claude configuration file at /h/.claude.json is corrupted' })
    const r = await registerMcp({ agent: AGENT, run })
    expect(r).toMatchObject({ ok: false })
    expect((r as { reason: string }).reason).toContain('is corrupted')
    expect(calls).toHaveLength(1)
  })

  it('quotes paths with spaces in the manual command', () => {
    expect(addCommandText('/Users/A B/agent.js')).toMatch(/['"]\/Users\/A B\/agent\.js['"]$/)
  })
})

describe('findCommand', () => {
  const files = ['C:\\repo\\claude.cmd', 'C:\\npm\\claude.cmd', 'D:\\bin\\claude.exe']
  const find = (Path: string) => findCommand('claude', { Path }, 'win32', p => files.includes(p))
  it('never looks in the current folder on Windows', () => {
    expect(find('.;;repo;"C:\\npm";D:\\bin')).toBe('C:\\npm\\claude.cmd')
    expect(find('D:\\bin;C:\\npm')).toBe('D:\\bin\\claude.exe')
    expect(find('.;C:\\other')).toBeNull()
  })
  it('leaves full paths, and other systems, alone', () => {
    expect(findCommand('C:\\node\\node.exe', {}, 'win32', () => false)).toBe('C:\\node\\node.exe')
    expect(findCommand('claude', {}, 'linux', () => false)).toBe('claude')
  })
})

describe('runCommand', () => {
  it('captures output and the exit code', async () => {
    const r = await runCommand(process.execPath, ['-e', 'console.log("out"); console.error("err"); process.exit(3)'])
    expect(r.code).toBe(3)
    expect(r.output).toContain('out')
    expect(r.output).toContain('err')
  })
  it('reports a missing command as code null', async () => {
    expect((await runCommand('no-such-command-claude-mesh', [])).code).toBeNull()
  })
})

describe('readRegistration', () => {
  let home = ''
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'mesh-reg-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  const entry = JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: 'stdio', command: '/n/node', args: [AGENT] } } })

  it('finds the entry', () => {
    writeFileSync(join(home, '.claude.json'), entry)
    expect(readRegistration({ home, env: {} })).toEqual({ state: 'found', command: '/n/node', args: [AGENT] })
  })
  it('reports missing with no file or no entry', () => {
    expect(readRegistration({ home, env: {} })).toEqual({ state: 'missing' })
    writeFileSync(join(home, '.claude.json'), '{}')
    expect(readRegistration({ home, env: {} })).toEqual({ state: 'missing' })
  })
  it('reports malformed JSON and leaves the file alone', () => {
    const path = join(home, '.claude.json')
    const bytes = '{"projects":{"keep":"me"},}'
    writeFileSync(path, bytes)
    expect(readRegistration({ home, env: {} })).toEqual({ state: 'unreadable', path })
    expect(readFileSync(path, 'utf8')).toBe(bytes)
  })
  it('honours CLAUDE_CONFIG_DIR', () => {
    const dir = join(home, 'cfg')
    mkdirSync(dir)
    writeFileSync(join(dir, '.claude.json'), entry)
    expect(readRegistration({ home, env: { CLAUDE_CONFIG_DIR: dir } })).toMatchObject({ state: 'found' })
  })
})

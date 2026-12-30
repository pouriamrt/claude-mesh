import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { launchClaude } from './launch.ts'

function fakeSpawn(finish: (child: EventEmitter) => void) {
  return vi.fn(() => {
    const child = new EventEmitter()
    setImmediate(() => finish(child))
    return child
  })
}
// One argument: written as two, the flag takes a prompt after it as another channel.
const FLAG = '--dangerously-load-development-channels=server:claude-mesh-peers'

describe('launchClaude', () => {
  it('adds the channels flag, passes arguments through and says so', async () => {
    const spawn = fakeSpawn(c => c.emit('close', 0))
    const lines: string[] = []
    expect(await launchClaude({ args: ['fix the  bug', '--resume'], spawn: spawn as any, out: s => lines.push(s) })).toBe(0)
    expect(spawn).toHaveBeenCalledWith('claude', [FLAG, 'fix the  bug', '--resume'], { stdio: 'inherit' })
    expect(lines).toEqual(["Starting Claude Code with --dangerously-load-development-channels so teammates' messages can arrive."])
  })
  it('returns the exit code', async () => {
    expect(await launchClaude({ args: [], spawn: fakeSpawn(c => c.emit('close', 7)) as any, out: () => {} })).toBe(7)
  })
  it('explains a missing claude', async () => {
    const lines: string[] = []
    const spawn = fakeSpawn(c => c.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' })))
    expect(await launchClaude({ args: [], spawn: spawn as any, out: s => lines.push(s) })).toBe(127)
    expect(lines.join('\n')).toContain('Install Claude Code: https://')
  })
  it.each(['-p', '--print'])('warns that %s gets no messages', async flag => {
    const lines: string[] = []
    await launchClaude({ args: [flag, 'hi'], spawn: fakeSpawn(c => c.emit('close', 0)) as any, out: s => lines.push(s) })
    expect(lines).toContain("Messages from teammates don't arrive in -p mode.")
  })
  it('leaves Ctrl-C to claude, and restores it afterwards', async () => {
    const before = process.listenerCount('SIGINT')
    let during = 0
    const spawn = fakeSpawn(c => { during = process.listenerCount('SIGINT'); c.emit('close', 0) })
    await launchClaude({ args: [], spawn: spawn as any, out: () => {} })
    expect(during).toBe(before + 1)
    expect(process.listenerCount('SIGINT')).toBe(before)
  })
})

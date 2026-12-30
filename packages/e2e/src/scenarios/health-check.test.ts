import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { startHarness, type Harness } from '../harness.ts'

// The built agent, spawned the way Claude Code does. Needs `pnpm -r build` first, as CI does.
const AGENT = fileURLToPath(new URL('../../../peer-agent/dist/index.js', import.meta.url))

describe('agent process lifetime', () => {
  let h: Harness
  let agents: ChildProcess[]
  beforeEach(async () => { h = await startHarness(['alice', 'bob']); agents = [] })
  afterEach(async () => {
    for (const a of agents) a.kill('SIGKILL')
    await h.cleanup()
  })

  function startAgent(): { proc: ChildProcess; stdout: () => string } {
    const home = h.humans.bob!.configDir
    const proc = spawn(process.execPath, [AGENT], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    agents.push(proc)
    let out = ''
    proc.stdout!.on('data', d => { out += String(d) })
    const send = (m: object) => proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
    send({ id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.358' },
    } })
    send({ method: 'notifications/initialized' })
    send({ id: 2, method: 'tools/list' })
    return { proc, stdout: () => out }
  }

  const as = (who: string) => ({ authorization: `Bearer ${h.humans[who]!.token}`, 'content-type': 'application/json' })
  const sendToBob = async (content: string) => await (await fetch(`${h.relayUrl}/v1/messages`, {
    method: 'POST', headers: as('alice'), body: JSON.stringify({ to: 'bob', kind: 'chat', content }),
  })).json() as { delivered_at: string | null }
  const bobOnline = async () => {
    const list = await (await fetch(`${h.relayUrl}/v1/peers`, { headers: as('alice') })).json() as Array<{ handle: string; online: boolean }>
    return list.find(p => p.handle === 'bob')!.online
  }

  it('a health check does not take queued messages from the next session', async () => {
    expect((await sendToBob('queued while away')).delivered_at).toBeNull()

    const check = startAgent()
    await sleep(500)
    expect(check.stdout()).toContain('send_to_peer')
    check.proc.kill('SIGINT')
    await once(check.proc, 'exit')

    const session = startAgent()
    await expect.poll(session.stdout, { timeout: 6_000 }).toContain('queued while away')
    expect(session.stdout()).toContain('notifications/claude/channel')
  })

  it('the agent exits when its session closes stdin', async () => {
    const session = startAgent()
    await expect.poll(bobOnline, { timeout: 8_000, interval: 300 }).toBe(true)
    session.proc.stdin!.end()
    const exited = await Promise.race([once(session.proc, 'exit').then(() => true), sleep(2_000).then(() => false)])
    expect(exited).toBe(true)
  })
})

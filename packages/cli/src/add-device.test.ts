import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runPair } from '../../peer-agent/src/cli/pair.ts'
import { runAddDevice } from './add-device.ts'
import { parseInvite } from './invite.ts'
import { currentPairing } from './pairing.ts'
import { startTestRelay, type TestRelay } from '../test/relay.ts'

describe('runAddDevice', () => {
  const homes: string[] = []
  const newHome = () => { homes.push(mkdtempSync(join(tmpdir(), 'mesh-dev-'))); return homes.at(-1)! }
  let relay: TestRelay
  let printed = ''
  const out = (s: string): void => { printed += s + '\n' }
  beforeEach(async () => { printed = ''; relay = await startTestRelay() })
  afterEach(async () => { await relay.close(); for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }) })

  it('prints a command that connects a second machine as the same person', async () => {
    const [first, second] = [newHome(), newHome()]
    await runPair({ relayUrl: relay.url, pairCode: relay.pairCode, deviceLabel: 'laptop', home: first, out: () => {} })
    await runAddDevice({ home: first, out })
    const { relayUrl, code } = parseInvite(/mesh join '([^']+)'/.exec(printed)![1]!)
    await runPair({ relayUrl, pairCode: code, deviceLabel: 'desktop', home: second, out: () => {} })
    expect(currentPairing(second)).toEqual({ handle: 'alice', relayUrl: relay.url })
    expect(relay.db.prepare("SELECT COUNT(*) AS n FROM token WHERE tier='human' AND revoked_at IS NULL").get()).toEqual({ n: 2 })
  })
  it('explains an unpaired machine and an old relay', async () => {
    await expect(runAddDevice({ home: newHome(), out })).rejects.toThrow('mesh join')
    const home = newHome()
    await runPair({ relayUrl: relay.url, pairCode: relay.pairCode, deviceLabel: 'laptop', home, out: () => {} })
    const answer = (status: number) => async () => new Response('404 Not Found', { status })
    await expect(runAddDevice({ home, out, fetch: answer(404) })).rejects.toThrow('older version')
    await expect(runAddDevice({ home, out, fetch: answer(401) })).rejects.toThrow('mesh doctor')
  })
})

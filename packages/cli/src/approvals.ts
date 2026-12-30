import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { parseAnswer, relayText } from '../../peer-agent/src/cli/relay-answer.ts'
import { readTokenFile, writePrivate } from '../../peer-agent/src/cli/token-file.ts'
import { loadConfig } from '../../peer-agent/src/config.ts'
import { currentPairing, meshDir } from './pairing.ts'

const EVERYONE = '@team'
const ONE = 'ask_specific_peer:'
const Peers = z.array(z.object({ handle: z.string() }))

function describe(relay: { enabled: boolean; routing: string }): string {
  if (!relay.enabled || relay.routing === 'never_relay') return 'Approvals are off: only you can allow what your Claude wants to do.'
  const who = relay.routing.startsWith(ONE) ? relay.routing.slice(ONE.length) : relay.routing === 'ask_team' ? 'Everyone on the team' : 'Everyone in the conversation'
  return `When your Claude needs permission, ${who} can allow or deny it too. You still see the question yourself, and the first answer counts.`
}

/** Shows, or with `to` or `off` changes, who else may answer this machine's permission prompts. */
export async function runApprovals(o: { home: string; to?: string | undefined; off: boolean; out: (s: string) => void }): Promise<void> {
  const me = currentPairing(o.home)
  if (!me) throw new Error("This machine hasn't joined a team. Use the invite its host sent you: mesh join '<invite>'")
  const path = join(meshDir(o.home), 'config.json')
  const cfg = loadConfig(path)
  if (o.to === undefined && !o.off) {
    o.out(describe(cfg.permission_relay))
    o.out('\nChange it with:  mesh approvals <teammate>  |  mesh approvals @team  |  mesh approvals --off')
    return
  }

  if (o.to === me.handle) throw new Error('You already answer for yourself. Name a teammate.')
  // A misspelled name would be asked forever without an answer.
  if (o.to !== undefined && o.to !== EVERYONE) {
    const res = await fetch(new URL('/v1/peers', me.relayUrl), { headers: { authorization: `Bearer ${readTokenFile(cfg.token_path)}` } })
    if (res.status !== 200) throw new Error('The relay no longer accepts this machine. Run "mesh doctor" to see how to fix that.')
    const handles = parseAnswer(Peers, await relayText(res)).map(p => p.handle)
    if (!handles.includes(o.to)) throw new Error(`There is no "${o.to}" on your team. Teammates: ${handles.filter(h => h !== me.handle).join(', ') || 'none yet'}`)
  }

  const permission_relay = o.to === undefined
    ? { enabled: false, routing: 'never_relay' }
    : { enabled: true, routing: o.to === EVERYONE ? 'ask_team' : `${ONE}${o.to}` }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  writePrivate(path, JSON.stringify({ ...raw, permission_relay }, null, 2))
  o.out(describe(permission_relay))
  o.out('Restart Claude Code for this to take effect.')
}

import { join } from 'node:path'
import { runPair } from '../../peer-agent/src/cli/pair.ts'
import { assertTokenNotInRepo } from '../../peer-agent/src/config.ts'
import { runDoctor, type DoctorOpts } from './doctor.ts'
import { parseInvite } from './invite.ts'
import { currentPairing, meshDir } from './pairing.ts'
import { registerMcp } from './register.ts'

const ASK = 'Ask the host for a new invite.'
const PAIR_ERRORS: Record<string, string> = {
  code_consumed: `This invite was already used. ${ASK}`,
  code_expired: `This invite has expired. ${ASK}`,
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  invalid_code: `This invite is not valid on that relay. ${ASK}`,
}

export interface JoinOpts extends DoctorOpts {
  invite: string
  force: boolean
  label: string
  out: (s: string) => void
}

/** npx runs from a cache that gets cleaned, and Claude Code needs a path that lasts. */
export function assertInstalled(agent: string): void {
  if (/[\\/]_npx[\\/]/.test(agent)) {
    throw new Error('claude-mesh has to be installed first:\n  npm install -g claude-mesh\nThen run this again with "mesh" instead of "npx claude-mesh".')
  }
}

/** Resolves to whether every check passed. */
export async function runJoin(o: JoinOpts): Promise<boolean> {
  assertInstalled(o.agent)
  const { relayUrl, code } = parseInvite(o.invite)
  const current = currentPairing(o.home)
  if (current && !o.force) {
    throw new Error(`Already paired as "${current.handle}" with ${current.relayUrl}. Use --force to replace it.`)
  }

  // The agent refuses to run from there, so find out before the invite is used up.
  assertTokenNotInRepo(join(meshDir(o.home), 'token'))

  try {
    await runPair({
      relayUrl, pairCode: code, deviceLabel: o.label, home: o.home, out: () => {},
      ...(o.fetch ? { fetch: o.fetch } : {}),
    })
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(`Can't reach the relay at ${relayUrl}. Check that you are on the same network as the host.`)
    }
    const message = err instanceof Error ? err.message : String(err)
    const known = Object.keys(PAIR_ERRORS).find(k => message.includes(k))
    throw known ? new Error(PAIR_ERRORS[known]) : err
  }
  o.out(`Joined as "${currentPairing(o.home)?.handle}".\n`)

  const r = await registerMcp({ agent: o.agent, run: o.run })
  if (!r.ok) o.out(`Couldn't register with Claude Code: ${r.reason}\nOnce that is fixed, run:\n  ${r.command}\n`)
  return runDoctor(o)
}

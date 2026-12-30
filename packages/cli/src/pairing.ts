import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConfigSchema } from '../../peer-agent/src/config.ts'

export const meshDir = (home: string): string => join(home, '.claude-mesh')

/** Who this machine is paired as, or null when it isn't (or the files are damaged). */
export function currentPairing(home: string): { handle: string; relayUrl: string } | null {
  try {
    const cfg = ConfigSchema.parse(JSON.parse(readFileSync(join(meshDir(home), 'config.json'), 'utf8')))
    if (!cfg.self_handle || !existsSync(cfg.token_path)) return null
    return { handle: cfg.self_handle, relayUrl: cfg.relay_url }
  } catch {
    return null
  }
}

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readTokenFile } from '../../peer-agent/src/cli/token-file.ts'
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

export interface Paired { handle: string; relayUrl: string; token: string }

export function requirePairing(home: string): Paired {
  const paired = currentPairing(home)
  if (!paired) throw new Error("This machine hasn't joined a team. Use the invite its host sent you: mesh join '<invite>'")
  const cfg = ConfigSchema.parse(JSON.parse(readFileSync(join(meshDir(home), 'config.json'), 'utf8')))
  return { ...paired, token: readTokenFile(cfg.token_path) }
}

export const REVOKED = 'The relay no longer accepts this machine. Run "mesh doctor" to see how to fix that.'

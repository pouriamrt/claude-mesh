import { Hono } from 'hono'
import { bearerAuth, type AuthContext } from '../auth/middleware.ts'
import type { Deps } from '../deps.ts'

const TTL_MS = 2_000

interface HumanRow {
  id: string
  handle: string
  display_name: string
}

export function listPeers(deps: Deps, team: string) {
  const humans = deps.db.prepare(
    "SELECT id, handle, display_name FROM human WHERE team_id=? AND disabled_at IS NULL"
  ).all(team) as HumanRow[]
  return humans.map(h => {
    const snap = deps.presence.get(team, h.handle)
    return {
      handle: h.handle,
      display_name: h.display_name,
      online: deps.fanout.isOnline(team, h.handle),
      summary: snap?.summary ?? '',
      last_seen: snap?.last_seen ?? null,
      sessions: snap?.sessions ?? [],
    }
  })
}

export function peersRoute(deps: Deps) {
  const app = new Hono<{ Variables: AuthContext }>()
  app.use('*', bearerAuth(deps.db, { requireTier: 'human' }))

  let cached: { at: number; team_id: string; body: string } | null = null

  app.get('/', c => {
    const team = c.get('team_id')
    if (cached && cached.team_id === team && Date.now() - cached.at < TTL_MS) {
      return c.body(cached.body, 200, { 'content-type': 'application/json' })
    }
    const body = JSON.stringify(listPeers(deps, team))
    cached = { at: Date.now(), team_id: team, body }
    return c.body(body, 200, { 'content-type': 'application/json' })
  })
  return app
}

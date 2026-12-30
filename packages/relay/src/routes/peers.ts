import { Hono } from 'hono'
import { bearerAuth, type AuthContext } from '../auth/middleware.ts'
import type { Deps } from '../deps.ts'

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

  app.get('/', c => {
    return c.json(listPeers(deps, c.get('team_id')))
  })
  return app
}

import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { isValidMessageId, type Envelope } from '@claude-mesh/shared'
import { bearerAuth, isTokenActive, type AuthContext } from '../auth/middleware.ts'
import type { Deps } from '../deps.ts'
import type { Subscriber } from '../fanout.ts'

const PING_INTERVAL_MS = 25_000

export function streamRoute(deps: Deps) {
  const app = new Hono<{ Variables: AuthContext }>()
  app.use('*', bearerAuth(deps.db, { requireTier: 'human' }))

  app.get('/', c => {
    // Streaming takes messages off the queue, and they are meant for Claude.
    if (c.get('token').session) return c.json({ error: 'device_token_required' }, 403)
    const since = c.req.query('since')
    if (since !== undefined && !isValidMessageId(since)) {
      return c.json({ error: 'invalid_since' }, 400)
    }

    return streamSSE(c, async stream => {
      const team_id = c.get('team_id')
      const handle = c.get('human').handle
      const token_id = c.get('token').id

      const canReceive = () => !stream.aborted && isTokenActive(deps.db, token_id)

      const backlog = since
        ? deps.store.fetchSince(team_id, handle, since)
        : deps.store.fetchPendingFor(team_id, handle)
      for (const e of backlog) {
        if (!canReceive()) return
        await stream.writeSSE({ event: 'message', data: JSON.stringify(e) })
        if (!canReceive()) return // the write may have waited, and it doesn't report a lost client
        deps.store.markDelivered(e.id)
      }

      const queue: string[] = []
      let notify: (() => void) | null = null
      let closed = false
      const sub: Subscriber = {
        handle,
        team_id,
        token_id,
        close: () => { cleanup(); stream.abort() },
        deliver: (e: Envelope) => {
          queue.push(JSON.stringify(e))
          notify?.()
        }
      }
      deps.fanout.subscribe(sub)

      const pingTimer = setInterval(() => {
        // The inactivity sweep deletes users without going through a route.
        if (!isTokenActive(deps.db, token_id)) return cleanup()
        stream.writeSSE({ event: 'ping', data: String(Date.now()) }).catch(() => { /* client gone */ })
      }, PING_INTERVAL_MS)

      const cleanup = () => {
        closed = true
        deps.fanout.unsubscribe(sub)
        clearInterval(pingTimer)
        notify?.()
      }
      c.req.raw.signal?.addEventListener('abort', cleanup)
      if (c.req.raw.signal?.aborted || !canReceive()) cleanup()

      try {
        while (!closed) {
          if (queue.length === 0) {
            await new Promise<void>(resolve => {
              notify = () => { notify = null; resolve() }
            })
            continue
          }
          const payload = queue.shift()!
          await stream.writeSSE({ event: 'message', data: payload })
          if (closed || stream.aborted) return
          const parsed = JSON.parse(payload) as Envelope
          deps.store.markDelivered(parsed.id)
        }
      } finally {
        cleanup()
      }
    })
  })
  return app
}

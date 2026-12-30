import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Deps } from './deps.ts'
import { messagesRoute } from './routes/messages.ts'
import { streamRoute } from './routes/stream.ts'
import { presenceRoute } from './routes/presence.ts'
import { peersRoute } from './routes/peers.ts'
import { authRoute } from './routes/auth.ts'
import { adminRoute } from './routes/admin.ts'
import { metricsRoute } from './routes/metrics.ts'
import { permissionRoute } from './routes/permission.ts'
import { webRoute } from './routes/web.ts'
import { pageRoute } from './web/page.ts'
import { accessLog } from './middleware/access-log.ts'

// Well above the largest valid message: 64 KB of content plus metadata.
const MAX_BODY_BYTES = 1024 * 1024

export function buildApp(deps: Deps) {
  const app = new Hono()
  app.use('*', accessLog)
  app.use('*', bodyLimit({ maxSize: MAX_BODY_BYTES, onError: c => c.json({ error: 'body_too_large' }, 413) }))
  app.get('/health', c => c.json({ ok: true }))
  app.route('/', pageRoute())
  app.route('/metrics', metricsRoute(deps))
  app.route('/v1/messages', messagesRoute(deps))
  app.route('/v1/stream', streamRoute(deps))
  app.route('/v1/presence', presenceRoute(deps))
  app.route('/v1/peers', peersRoute(deps))
  app.route('/v1/auth', authRoute(deps))
  app.route('/v1/admin', adminRoute(deps))
  app.route('/v1/permission', permissionRoute(deps))
  app.route('/v1/web', webRoute(deps))
  return app
}

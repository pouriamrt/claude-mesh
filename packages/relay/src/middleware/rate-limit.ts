import type { MiddlewareHandler, Context } from 'hono'

export interface RateLimitOpts {
  windowMs: number
  max: number
  key: (c: Context) => string
  buckets?: Map<string, Bucket>
}

interface Bucket { count: number; resetAt: number }

const PRUNE_AT = 1000

/** Absent under app.request(). Behind a proxy everyone shares its address, so allow for a whole team. */
export const clientIp = (c: Context): string =>
  (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? 'unknown'

export function rateLimit(opts: RateLimitOpts): MiddlewareHandler {
  const buckets = opts.buckets ?? new Map<string, Bucket>()
  return async (c, next) => {
    const k = opts.key(c)
    const now = Date.now()
    let b = buckets.get(k)
    if (!b || b.resetAt <= now) {
      if (buckets.size >= PRUNE_AT) for (const [key, old] of buckets) if (old.resetAt <= now) buckets.delete(key)
      b = { count: 0, resetAt: now + opts.windowMs }
      buckets.set(k, b)
    }
    b.count++
    if (b.count > opts.max) {
      const retry = Math.ceil((b.resetAt - now) / 1000)
      return c.json({ error: 'rate_limited' }, 429, { 'retry-after': String(retry) })
    }
    return next()
  }
}

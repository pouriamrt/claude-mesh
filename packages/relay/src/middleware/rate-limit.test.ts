import { describe, it, expect, vi } from 'vitest'
import { Hono } from 'hono'
import { rateLimit } from './rate-limit.ts'

describe('rateLimit middleware', () => {
  it('allows under the limit then 429s', async () => {
    const app = new Hono()
    app.use('*', rateLimit({ windowMs: 1000, max: 2, key: () => 'k1' }))
    app.get('/x', c => c.text('ok'))
    expect((await app.request('/x')).status).toBe(200)
    expect((await app.request('/x')).status).toBe(200)
    expect((await app.request('/x')).status).toBe(429)
  })

  it('429 includes Retry-After header', async () => {
    const app = new Hono()
    app.use('*', rateLimit({ windowMs: 1000, max: 1, key: () => 'k1' }))
    app.get('/x', c => c.text('ok'))
    await app.request('/x')
    const res = await app.request('/x')
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toMatch(/^\d+$/)
  })

  it('forgets keys whose window has passed', async () => {
    vi.useFakeTimers()
    try {
      const buckets = new Map()
      const app = new Hono()
      let n = 0
      app.use('*', rateLimit({ windowMs: 1000, max: 1, key: () => `k${n++}`, buckets }))
      app.get('/x', c => c.text('ok'))
      for (let i = 0; i < 1000; i++) await app.request('/x')
      expect(buckets.size).toBe(1000)
      vi.advanceTimersByTime(1001)
      await app.request('/x')
      expect(buckets.size).toBe(1)
    } finally { vi.useRealTimers() }
  })
})

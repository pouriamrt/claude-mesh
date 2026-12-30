import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { team } from '../../tests/integration/team.ts'

const assets = new URL('./assets/', import.meta.url)

describe('dashboard page', () => {
  const { app } = team()

  it.each(['/', '/join'])('serves the page at %s, locked down', async path => {
    const res = await app.request(path)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const csp = res.headers.get('content-security-policy')!
    for (const rule of ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "require-trusted-types-for 'script'"]) expect(csp).toContain(rule)
    expect(csp).not.toMatch(/unsafe|\*|https?:/)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('serves every file the page and its scripts ask for', async () => {
    const files = readdirSync(assets)
    const wanted = files.flatMap(f => [...readFileSync(new URL(f, assets), 'utf8').matchAll(/(?:src|href)="(\/assets\/[^"]+)"|from '\.\/([^']+)'/g)])
      .map(m => m[1] ?? `/assets/${m[2]}`)
    expect(wanted.length).toBeGreaterThan(3)
    for (const path of new Set(wanted)) expect((await app.request(path)).status, path).toBe(200)
    expect((await app.request('/assets/style.css')).headers.get('content-type')).toBe('text/css; charset=utf-8')
    expect((await app.request('/assets/main.js')).headers.get('content-type')).toBe('text/javascript; charset=utf-8')
  })

  it.each(['/assets/nope.js', '/assets/..%2f..%2fapp.ts', '/assets/index.html', '/assets/constructor'])('has nothing at %s', async path => {
    expect((await app.request(path)).status).toBe(404)
  })

  it('has no inline script or style, which the policy would block', () => {
    const html = readFileSync(new URL('index.html', assets), 'utf8')
    expect(html).not.toMatch(/<style|style=|\son\w+=|<script(?![^>]*src=)/)
  })
})

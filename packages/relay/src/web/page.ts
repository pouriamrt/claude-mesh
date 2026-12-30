import { readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Hono } from 'hono'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
}

const HEADERS = {
  'content-security-policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "connect-src 'self'",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    // The page only ever sets text, so any HTML sink is a bug.
    "require-trusted-types-for 'script'", "trusted-types 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-cache',
}

/** The dashboard. Its files sit next to this one, in the source tree and in both builds. */
export function pageRoute() {
  const dir = join(dirname(fileURLToPath(import.meta.url)), 'assets')
  const files = new Map(readdirSync(dir).map(name => [name, readFileSync(join(dir, name), 'utf8')]))
  const app = new Hono()

  const serve = (name: string): Response =>
    new Response(files.get(name)!, { headers: { ...HEADERS, 'content-type': TYPES[extname(name)]! } })

  // An invite link opened in a browser lands on /join. The page reads the code after "#" itself.
  for (const path of ['/', '/join']) app.get(path, () => serve('index.html'))
  app.get('/assets/:name', c => {
    const name = c.req.param('name')
    return files.has(name) && name !== 'index.html' ? serve(name) : c.notFound()
  })
  return app
}

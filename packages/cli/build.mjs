import { build } from 'esbuild'
import { copyFileSync, cpSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = path => fileURLToPath(new URL(path, import.meta.url))

rmSync(at('dist'), { recursive: true, force: true })
await build({
  entryPoints: { cli: at('src/cli.ts'), agent: at('../peer-agent/src/index.ts') },
  outdir: at('dist'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // npm dependencies stay external; only our own unpublished packages are bundled.
  packages: 'external',
  alias: { '@claude-mesh/shared': at('../shared/src/index.ts') },
  logLevel: 'warning',
})
// db.ts reads schema.sql from its own directory, which is dist/ once bundled.
copyFileSync(at('../relay/src/db/schema.sql'), at('dist/schema.sql'))
// Likewise page.ts and the dashboard's files.
cpSync(at('../relay/src/web/assets'), at('dist/assets'), { recursive: true })
copyFileSync(at('../../LICENSE'), at('LICENSE'))

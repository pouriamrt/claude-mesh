import { existsSync } from 'node:fs'
import { join, win32 } from 'node:path'
import spawn from 'cross-spawn'
import { z } from 'zod'
import { readAdminRelay } from '../../peer-agent/src/cli/admin.ts'
import { parseAnswer, relayText } from '../../peer-agent/src/cli/relay-answer.ts'
import { readTokenFile } from '../../peer-agent/src/cli/token-file.ts'
import { meshDir, requirePairing, REVOKED } from './pairing.ts'

// Checked strictly: the code goes into an address handed to the operating system.
const LoginAnswer = z.object({ code: z.string().regex(/^[\w-]{20,64}$/), handle: z.string() })

export interface DashboardOpts {
  home: string
  print: boolean
  /** Resolves to whether a browser opened. */
  open: (url: string) => Promise<boolean>
  out: (s: string) => void
  fetch?: typeof globalThis.fetch
}

export async function runDashboard(o: DashboardOpts): Promise<void> {
  const me = requirePairing(o.home)
  const login = async (token: string): Promise<{ status: number; text: string }> => {
    const res = await (o.fetch ?? globalThis.fetch)(new URL('/v1/web/login', me.relayUrl), {
      method: 'POST', headers: { authorization: `Bearer ${token}` },
    })
    return { status: res.status, text: await relayText(res) }
  }

  const adminToken = join(meshDir(o.home), 'admin-token')
  let res = readAdminRelay(o.home) === me.relayUrl && existsSync(adminToken) ? await login(readTokenFile(adminToken)) : undefined
  // The admin token may be revoked, or belong to someone else who manages the relay from here.
  if (!res || res.status === 401 || (res.status === 200 && parseAnswer(LoginAnswer, res.text).handle !== me.handle)) res = await login(me.token)

  if (res.status === 404) throw new Error('This relay runs an older version, without a dashboard. Its host can update it: npm install -g @pouria1206/claude-mesh, then mesh up')
  if (res.status === 401) throw new Error(REVOKED)
  if (res.status !== 200) throw new Error(`The relay refused: ${res.status} ${res.text}`)

  const url = `${new URL(me.relayUrl).origin}/#login=${parseAnswer(LoginAnswer, res.text).code}`
  if (!o.print && await o.open(url)) return o.out('Opened the dashboard in your browser. Nothing there? Run: mesh dashboard --print')
  o.out(`Open this link within 2 minutes. It works once and signs you in, so don't share it:\n\n  ${url}\n`)
}

interface OpenOpts { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; waitMs?: number }

export function openBrowser(url: string, { env = process.env, platform = process.platform, waitMs = 1500 }: OpenOpts = {}): Promise<boolean> {
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return Promise.resolve(false)
  const [cmd, args] = platform === 'win32'
    ? [win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]] as const
    : [platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url]] as const
  return new Promise(resolve => {
    const child = spawn(cmd, [...args], { stdio: 'ignore', detached: true, env })
    // The opener may itself become the browser and run until that is closed.
    const timer = setTimeout(() => { child.unref(); resolve(true) }, waitMs)
    const done = (ok: boolean): void => { clearTimeout(timer); resolve(ok) }
    child.once('error', () => done(false))
    child.once('exit', code => done(code === 0))
  })
}

import { networkInterfaces } from 'node:os'
import type { Run } from './register.ts'

/** `url` is what goes into invites; it differs from host:port behind an HTTPS proxy. */
export interface Listen { host: string; port: number; url: string }

const DEFAULT_PORT = 8443
const LOOPBACK = '127.0.0.1'
const EVERY_INTERFACE = ['0.0.0.0', '::', '::ffff:0:0']

export interface ChooseOpts {
  host?: string | undefined
  port?: number | undefined
  url?: string | undefined
  saved?: Listen | undefined
  tailscaleIp: () => Promise<string | null>
  lanIps: () => string[]
  ask: (question: string, choices: string[]) => Promise<number>
}

export async function chooseListen(o: ChooseOpts): Promise<Listen> {
  const port = o.port ?? o.saved?.port ?? DEFAULT_PORT
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be a number from 1 to 65535.')
  const givenUrl = o.url === undefined ? undefined : checkUrl(o.url)
  const host = checkHost(o.host ?? o.saved?.host ?? await o.tailscaleIp() ?? await askHost(o))

  const savedCustomUrl = o.saved && o.saved.url !== plainUrl(o.saved.host, o.saved.port) ? o.saved.url : undefined
  const url = givenUrl ?? savedCustomUrl
  if (url === undefined && EVERY_INTERFACE.includes(host)) {
    throw new Error(`Listening on ${host} also needs --url <address teammates use>, so invites point somewhere real.`)
  }
  return { host, port, url: url ?? plainUrl(host, port) }
}

export const plainUrl = (host: string, port: number): string => `http://${host.includes(':') ? `[${host}]` : host}:${port}`

/** Returns the canonical form, since "0" and "::0" also mean every interface, and Node takes "" to mean that too. */
function checkHost(s: string): string {
  const url = `http://${s.includes(':') ? `[${s}]` : s}`
  if (!/^[\w.:-]+$/.test(s) || !URL.canParse(url)) {
    throw new Error(`--host must be one of this machine's addresses, such as 192.168.1.20. Got "${s}".`)
  }
  return new URL(url).hostname.replace(/^\[(.*)\]$/, '$1')
}

function checkUrl(s: string): string {
  const url = URL.canParse(s) ? new URL(s) : null
  if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('--url must look like https://mesh.example.com, with nothing after the host.')
  }
  return url.origin
}

async function askHost(o: ChooseOpts): Promise<string> {
  // The tailscale command is often missing from PATH on macOS, so go by its address range too.
  const isTailscale = (ip: string): boolean => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
  const lan = o.lanIps().sort((a, b) => Number(isTailscale(b)) - Number(isTailscale(a)))
  const choices = [
    `${LOOPBACK}  this machine only, to try it out`,
    ...lan.map(ip => isTailscale(ip)
      ? `${ip}  your tailnet (this looks like Tailscale)`
      : `${ip}  anyone on this network (not encrypted, access tokens included; Tailscale is safer)`),
  ]
  return [LOOPBACK, ...lan][await o.ask('Who should be able to reach the relay?', choices)] ?? LOOPBACK
}

export async function tailscaleIp(run: Run): Promise<string | null> {
  const r = await run('tailscale', ['ip', '-4']).catch(() => null)
  return r?.code === 0 ? /^\d+(\.\d+){3}$/m.exec(r.output)?.[0] ?? null : null
}

export function lanIps(): string[] {
  return Object.values(networkInterfaces()).flat()
    .filter(i => i !== undefined && i.family === 'IPv4' && !i.internal)
    .map(i => i!.address)
}

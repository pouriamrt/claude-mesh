import { describe, expect, it, vi } from 'vitest'
import { chooseListen, lanIps, tailscaleIp } from './listen.ts'

type Opts = Parameters<typeof chooseListen>[0]
const opts = (over: Partial<Opts> = {}): Opts => ({
  tailscaleIp: async () => null, lanIps: () => ['192.168.1.20'], ask: vi.fn(async () => 0), ...over,
})

describe('chooseListen', () => {
  it('uses Tailscale without asking', async () => {
    const o = opts({ tailscaleIp: async () => '100.64.0.1' })
    expect(await chooseListen(o)).toEqual({ host: '100.64.0.1', port: 8443, url: 'http://100.64.0.1:8443' })
    expect(o.ask).not.toHaveBeenCalled()
  })
  it('otherwise asks, with this machine first and a warning on LAN addresses', async () => {
    const o = opts()
    expect((await chooseListen(o)).host).toBe('127.0.0.1')
    const choices = vi.mocked(o.ask).mock.calls[0]![1]
    expect(choices[0]).toContain('127.0.0.1')
    expect(choices[1]).toContain('192.168.1.20')
    expect(choices[1]).toContain('not encrypted')
    expect((await chooseListen(opts({ ask: async () => 1 }))).url).toBe('http://192.168.1.20:8443')
  })
  it('recognises a Tailscale address when the tailscale command is missing', async () => {
    const o = opts({ lanIps: () => ['192.168.1.20', '100.86.250.117'] })
    await chooseListen(o)
    const choices = vi.mocked(o.ask).mock.calls[0]![1]
    expect(choices[1]).toMatch(/^100\.86\.250\.117 .*looks like Tailscale/)
    expect(choices[2]).toContain('192.168.1.20')
    expect((await chooseListen({ ...o, ask: async () => 1 })).host).toBe('100.86.250.117')
  })
  it('reuses the saved address without detecting anything', async () => {
    const saved = { host: '10.0.0.5', port: 9000, url: 'https://mesh.example' }
    const tailscaleIp = vi.fn(async () => '100.64.0.1')
    expect(await chooseListen(opts({ saved, tailscaleIp }))).toEqual(saved)
    expect(tailscaleIp).not.toHaveBeenCalled()
  })
  it('flags beat the saved address', async () => {
    const saved = { host: '10.0.0.5', port: 9000, url: 'http://10.0.0.5:9000' }
    expect(await chooseListen(opts({ saved, host: '127.0.0.1' }))).toEqual({ host: '127.0.0.1', port: 9000, url: 'http://127.0.0.1:9000' })
    expect(await chooseListen(opts({ saved, port: 9001 }))).toEqual({ host: '10.0.0.5', port: 9001, url: 'http://10.0.0.5:9001' })
  })
  it('a saved --url survives a changed host or port', async () => {
    const saved = { host: '127.0.0.1', port: 8443, url: 'https://mesh.example' }
    expect((await chooseListen(opts({ saved, port: 9001 }))).url).toBe('https://mesh.example')
  })
  it('needs --url when listening on every interface', async () => {
    await expect(chooseListen(opts({ host: '0.0.0.0' }))).rejects.toThrow('--url')
    expect(await chooseListen(opts({ host: '0.0.0.0', url: 'https://mesh.example/' })))
      .toEqual({ host: '0.0.0.0', port: 8443, url: 'https://mesh.example' })
  })
  it.each(['0', '::0', '0:0:0:0:0:0:0:0', '0x0', '::ffff:0.0.0.0'])('sees %s as every interface', async host => {
    await expect(chooseListen(opts({ host }))).rejects.toThrow('--url')
  })
  it.each(['', ' ', 'a/b', 'me@host', 'host:80'])('rejects --host "%s"', async host => {
    await expect(chooseListen(opts({ host }))).rejects.toThrow('--host')
  })
  it('accepts host names and IPv6', async () => {
    expect((await chooseListen(opts({ host: 'localhost' }))).url).toBe('http://localhost:8443')
    expect(await chooseListen(opts({ host: '::1' }))).toEqual({ host: '::1', port: 8443, url: 'http://[::1]:8443' })
  })
  it.each(['mesh.example', 'ftp://mesh.example', 'https://mesh.example/relay', 'https://mesh.example/?a=1'])('rejects --url %s', async url => {
    await expect(chooseListen(opts({ url, host: '127.0.0.1' }))).rejects.toThrow('--url')
  })
  it.each([0, 70000, NaN])('rejects port %s', async port => {
    await expect(chooseListen(opts({ port, host: '127.0.0.1' }))).rejects.toThrow('--port')
  })
})

describe('detection', () => {
  it('reads the address from tailscale ip -4', async () => {
    const run = vi.fn(async () => ({ code: 0, output: '100.64.0.1' }))
    expect(await tailscaleIp(run)).toBe('100.64.0.1')
    expect(run).toHaveBeenCalledWith('tailscale', ['ip', '-4'])
  })
  it.each([
    ['not installed', { code: null, output: '' }],
    ['not connected', { code: 1, output: 'Tailscale is stopped.' }],
  ])('returns null when Tailscale is %s', async (_name, result) => {
    expect(await tailscaleIp(async () => result)).toBeNull()
  })
  it('lists only external IPv4 addresses', () => {
    for (const ip of lanIps()) expect(ip).toMatch(/^(?!127\.)\d+(\.\d+){3}$/)
  })
})

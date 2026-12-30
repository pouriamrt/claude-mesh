import { describe, expect, it } from 'vitest'
import { conversations, countdown, isTooLong, joinCommands, revealHidden, route, when } from './assets/lib.js'

const peer = (handle: string, online = false) => ({ handle, display_name: handle, online, summary: '', sessions: [] })
const msg = (id: string, from: string, to: string) => ({ id, from, to, content: id, sent_at: '' })

describe('route', () => {
  it.each([
    ['', 'chat', '@team', true], ['#/', 'chat', '@team', true], ['#/chat/@team', 'chat', '@team', false],
    ['#/chat/bob', 'chat', 'bob', false], ['#/approvals', 'approvals', '', false], ['#/team', 'team', '', false],
    ['#/chat/<b>', 'chat', '@team', true], ['#main', 'chat', '@team', true],
  ])('%s', (hash, view, p, home) => { expect(route(hash)).toEqual({ view, peer: p, home }) })
})

describe('conversations', () => {
  it('puts everyone first, then the latest, then names, and counts what is unread', () => {
    const list = conversations({
      me: 'me', peers: [peer('me'), peer('zed'), peer('bob', true), peer('amy')],
      messages: [msg('1', 'bob', 'me'), msg('2', 'me', 'bob'), msg('3', 'bob', 'me'), msg('4', 'gone', 'me'), msg('5', 'amy', '@team')],
      seen: { bob: '1' },
    })
    expect(list.map(c => [c.peer, c.unread, c.online])).toEqual([
      ['@team', 1, false], ['gone', 1, false], ['bob', 1, true], ['amy', 0, false], ['zed', 0, false],
    ])
  })
})

describe('text', () => {
  it('reveals characters that hide or reorder a command', () => {
    expect(revealHidden('rm \u202egnp.x\u200b\u001b[2K\u{e0041}')).toBe('rm \\u{202e}gnp.x\\u{200b}\\u{1b}[2K\\u{e0041}')
    expect(revealHidden('line one\n\tline two, é 日本')).toBe('line one\n\tline two, é 日本')
  })
  it('reveals every kind of blank and invisible character', () => {
    for (const c of ['\u034f', '\u17b4', '\u180b', '\u2800', '\u00a0', '\u2003', '\u3000', '\ufffb', '\u{1d173}', '\r']) expect(revealHidden(`a${c}b`), c).toMatch(/^a\\u\{[0-9a-f]+\}b$/)
  })
  it('counts down', () => { expect([countdown(299.5), countdown(9), countdown(0)]).toEqual(['4:59', '0:09', '0:00']) })
  it('measures length in bytes', () => {
    expect(isTooLong('a'.repeat(65_536))).toBe(false)
    expect(isTooLong('é'.repeat(32_769))).toBe(true)
  })
  it('gives the date only for other days', () => {
    const now = new Date(2026, 5, 15, 12)
    expect(when(new Date(2026, 5, 15, 9, 5).toISOString(), now)).not.toContain('15')
    expect(when(new Date(2026, 5, 14, 9, 5).toISOString(), now)).toContain('14')
    expect(when(new Date(2025, 5, 14, 9, 5).toISOString(), now)).toContain('2025')
  })
  it('writes the commands to join', () => {
    expect(joinCommands('http://r:1', 'MESH-A', true)).toBe("npm install -g @pouria1206/claude-mesh\nmesh join 'http://r:1/join#MESH-A' --force")
  })
})

/**
 * @typedef {{ id: string, from: string, to: string, content: string, sent_at: string }} Message
 * @typedef {{ handle: string, display_name: string, online: boolean, summary: string, sessions: Array<{ label: string, cwd?: string, branch?: string, repo?: string }> }} Peer
 * @typedef {{ id: string, request_id: string, from: string, to: string, tool: string, input: string, description: string, sent_at: string, seconds_left: number | null, answer: { by: string, behavior: string, at: string } | null }} Request
 */

export const EVERYONE = '@team'
export const HANDLE = /^[a-z][a-z0-9_-]{0,31}$/
export const INVITE_CODE = /^MESH(-[0-9A-Z]{4}){3}$/
const MAX_BYTES = 65_536

/** @param {Message} m @param {string} me Whose conversation a message belongs to. */
export const peerOf = (m, me) => m.to === EVERYONE ? EVERYONE : m.from === me ? m.to : m.from

/** @param {string} hash */
export function route(hash) {
  const [, view = '', arg = ''] = /^#\/([a-z]*)(?:\/(.*))?$/.exec(hash) ?? []
  if (view === 'approvals' || view === 'team') return { view, peer: '', home: false }
  const known = view === 'chat' && (arg === EVERYONE || HANDLE.test(arg))
  return { view: 'chat', peer: known ? arg : EVERYONE, home: !known }
}

/**
 * Everyone first, then teammates by latest message, then by name. People who left stay while they have messages.
 * @param {{ me: string, peers: Peer[], messages: Message[], seen: Record<string, string> }} s
 */
export function conversations({ me, peers, messages, seen }) {
  /** @type {Map<string, { last: string, unread: number }>} */
  const byPeer = new Map([[EVERYONE, { last: '', unread: 0 }]])
  for (const p of peers) if (p.handle !== me) byPeer.set(p.handle, { last: '', unread: 0 })
  for (const m of messages) {
    const peer = peerOf(m, me)
    const c = byPeer.get(peer) ?? { last: '', unread: 0 }
    if (m.id > c.last) c.last = m.id
    if (m.from !== me && m.id > (seen[peer] ?? '')) c.unread++
    byPeer.set(peer, c)
  }
  const online = new Map(peers.map(p => [p.handle, p.online]))
  return [...byPeer].map(([peer, c]) => ({ peer, ...c, online: online.get(peer) ?? false }))
    .sort((a, b) => Number(b.peer === EVERYONE) - Number(a.peer === EVERYONE)
      || (a.last < b.last ? 1 : a.last > b.last ? -1 : a.peer < b.peer ? -1 : 1))
}

/**
 * Makes characters visible that could make a command look like a different one: control codes,
 * zero-width characters and right-to-left overrides.
 * @param {string} s
 */
export const revealHidden = s => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]|[\u{e0000}-\u{e0fff}]/gu,
  c => `\\u{${c.codePointAt(0)?.toString(16)}}`)

/** @param {number} seconds */
export const countdown = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

/** @param {string} content */
export const isTooLong = content => new TextEncoder().encode(content).length > MAX_BYTES

/** @param {string} iso @param {Date} [now] The time today, or the date and time before that. */
export function when(iso, now = new Date()) {
  const d = new Date(iso)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return time
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })}, ${time}`
}

/** @param {string} origin @param {string} code @param {boolean} [replace] The person has an older pairing to replace. */
export const joinCommands = (origin, code, replace = false) =>
  `npm install -g claude-mesh\nmesh join '${origin}/join#${code}'${replace ? ' --force' : ''}`

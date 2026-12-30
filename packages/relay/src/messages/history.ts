import { TEAM_BROADCAST_HANDLE } from '@claude-mesh/shared'
import type { Db } from '../db/db.ts'

export const PAGE_SIZE = 50
const MAX_NEW = 100 // the page asks again for the rest
const MAX_WAITING = 500
const REQUEST_WINDOW_MS = 24 * 60 * 60_000

export interface ChatMessage { id: string; from: string; to: string; content: string; sent_at: string }

export interface PermissionRequest {
  id: string
  request_id: string
  from: string
  to: string
  tool: string
  input: string
  description: string
  sent_at: string
  /** null when the request has no expiry. */
  seconds_left: number | null
  answer: Answer | null
}

interface Reader { team_id: string; human_id: string; handle: string }

interface RequestRow { id: string; from_handle: string; to_handle: string; content: string; meta_json: string; sent_at: string }

export interface Answer { by: string; behavior: 'allow' | 'deny'; at: string }
type Meta = Record<string, string>

/** The same for every copy of a request that was sent to several people. */
const requestKey = (from: string, meta: Meta): string =>
  JSON.stringify([from, (meta.request_id ?? '').toLowerCase(), meta.expires_at])

/** The first answer to each request, by requestKey, among those given since `from`. */
function answersSince(db: Db, team_id: string, from: string): Map<string, Answer> {
  const rows = db.prepare(`
    SELECT r.from_handle, r.meta_json AS request, v.from_handle AS "by", v.meta_json AS verdict, v.sent_at AS "at"
    FROM message v JOIN message r ON r.id=v.in_reply_to
    WHERE v.team_id=? AND v.kind='permission_verdict' AND v.sent_at >= ? ORDER BY v.id DESC
  `).all(team_id, from) as Array<{ from_handle: string; request: string; by: string; verdict: string; at: string }>
  // Newest first, so that the earliest one is what stays.
  return new Map(rows.map(r => [requestKey(r.from_handle, JSON.parse(r.request) as Meta),
    { by: r.by, behavior: (JSON.parse(r.verdict) as Meta).behavior === 'allow' ? 'allow' : 'deny', at: r.at }]))
}

// Copies of one request are sent one after another, so an answer can be older than a later copy.
const COPIES_MS = 5 * 60_000

/** The answer that settled a request, whichever copy of it was answered. */
export function answerTo(db: Db, team_id: string, request: { from_handle: string; sent_at: string; meta: Meta }): Answer | undefined {
  const from = new Date(Date.parse(request.sent_at) - COPIES_MS).toISOString()
  return answersSince(db, team_id, from).get(requestKey(request.from_handle, request.meta))
}

const CUT = ' … [cut off here]'
const clip = (s: string, max: number): string => s.length > max ? s.slice(0, max) + CUT : s

// A deleted person's handle can be given to someone new, who must not see the old mail. Hence created_at.
const MINE = `
  SELECT id, from_handle AS "from", to_handle AS "to", content, sent_at,
         CASE WHEN to_handle='${TEAM_BROADCAST_HANDLE}' THEN to_handle WHEN from_handle=@handle THEN to_handle ELSE from_handle END AS peer
  FROM message
  WHERE team_id=@team_id AND kind='chat'
    AND (to_handle IN (@handle, '${TEAM_BROADCAST_HANDLE}') OR from_handle=@handle)
    AND sent_at >= (SELECT created_at FROM human WHERE id=@human_id)`
const COLUMNS = 'id, "from", "to", content, sent_at'

/** What one person may see in the dashboard. Reading never changes what their Claude receives. */
export class History {
  constructor(private readonly db: Db) {}

  /** The latest page of every conversation, oldest first. */
  latest(me: Reader): ChatMessage[] {
    return this.db.prepare(`
      SELECT ${COLUMNS} FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY peer ORDER BY id DESC) AS n FROM (${MINE}))
      WHERE n <= ${PAGE_SIZE} ORDER BY id
    `).all(me) as ChatMessage[]
  }

  since(me: Reader, id: string): ChatMessage[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM (${MINE} AND id > @id) ORDER BY id LIMIT ${MAX_NEW}`).all({ ...me, id }) as ChatMessage[]
  }

  before(me: Reader, peer: string, id: string): ChatMessage[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS} FROM (${MINE} AND id < @id) WHERE peer=@peer ORDER BY id DESC LIMIT ${PAGE_SIZE}`)
      .all({ ...me, peer, id }) as ChatMessage[]
    return rows.reverse()
  }

  /** Direct messages I sent that no device of the recipient has received yet. */
  waiting(me: Reader): string[] {
    return this.db.prepare(`
      SELECT id FROM message
      WHERE team_id=@team_id AND from_handle=@handle AND kind='chat' AND to_handle<>'${TEAM_BROADCAST_HANDLE}' AND delivered_at IS NULL
        AND sent_at >= (SELECT created_at FROM human WHERE id=@human_id)
      ORDER BY id DESC LIMIT ${MAX_WAITING}
    `).pluck().all(me) as string[]
  }

  requests(me: Reader, now: Date): PermissionRequest[] {
    const from = new Date(now.getTime() - REQUEST_WINDOW_MS).toISOString()
    const rows = this.db.prepare(`
      SELECT id, from_handle, to_handle, content, meta_json, sent_at FROM message
      WHERE team_id=@team_id AND kind='permission_request'
        AND to_handle IN (@handle, '${TEAM_BROADCAST_HANDLE}') AND from_handle<>@handle
        AND sent_at >= MAX(@from, (SELECT created_at FROM human WHERE id=@human_id))
      ORDER BY id DESC LIMIT ${PAGE_SIZE}
    `).all({ ...me, from }) as RequestRow[]
    if (rows.length === 0) return []
    const answers = answersSince(this.db, me.team_id, from)
    return rows.map(r => {
      const meta = JSON.parse(r.meta_json) as Meta
      const expires = Date.parse(meta.expires_at ?? '')
      return {
        id: r.id,
        request_id: meta.request_id ?? '',
        from: r.from_handle,
        to: r.to_handle,
        tool: clip(meta.tool_name ?? '', 200),
        input: clip(meta.input_preview ?? '', 4000),
        description: clip(r.content, 1000),
        sent_at: r.sent_at,
        seconds_left: Number.isNaN(expires) ? null : Math.max(0, Math.ceil((expires - now.getTime()) / 1000)),
        answer: answers.get(requestKey(r.from_handle, meta)) ?? null,
      }
    })
  }
}

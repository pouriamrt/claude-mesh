import { TEAM_BROADCAST_HANDLE } from '@claude-mesh/shared'
import type { Db } from '../db/db.ts'

export const PAGE_SIZE = 50
const MAX_NEW = 500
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
  answer: { by: string; behavior: string; at: string } | null
}

interface Reader { team_id: string; human_id: string; handle: string }

interface RequestRow {
  id: string; from_handle: string; to_handle: string; content: string; meta_json: string; sent_at: string
  answered_by: string | null; answer_meta: string | null; answered_at: string | null
}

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
      WHERE team_id=? AND from_handle=? AND kind='chat' AND to_handle<>? AND delivered_at IS NULL
      ORDER BY id DESC LIMIT ${MAX_NEW}
    `).pluck().all(me.team_id, me.handle, TEAM_BROADCAST_HANDLE) as string[]
  }

  requests(me: Reader, now: Date): PermissionRequest[] {
    const rows = this.db.prepare(`
      SELECT r.id, r.from_handle, r.to_handle, r.content, r.meta_json, r.sent_at,
             v.from_handle AS answered_by, v.meta_json AS answer_meta, v.sent_at AS answered_at
      FROM message r LEFT JOIN message v ON v.id = (
        SELECT MIN(id) FROM message
        WHERE thread_root=COALESCE(r.thread_root, r.id) AND in_reply_to=r.id AND kind='permission_verdict')
      WHERE r.team_id=@team_id AND r.kind='permission_request'
        AND r.to_handle IN (@handle, '${TEAM_BROADCAST_HANDLE}') AND r.from_handle<>@handle
        AND r.sent_at >= MAX(@from, (SELECT created_at FROM human WHERE id=@human_id))
      ORDER BY r.id DESC LIMIT ${PAGE_SIZE}
    `).all({ ...me, from: new Date(now.getTime() - REQUEST_WINDOW_MS).toISOString() }) as RequestRow[]
    return rows.map(r => {
      const meta = JSON.parse(r.meta_json) as Record<string, string>
      const expires = Date.parse(meta.expires_at ?? '')
      return {
        id: r.id,
        request_id: meta.request_id ?? '',
        from: r.from_handle,
        to: r.to_handle,
        tool: meta.tool_name ?? '',
        input: meta.input_preview ?? '',
        description: r.content,
        sent_at: r.sent_at,
        seconds_left: Number.isNaN(expires) ? null : Math.max(0, Math.ceil((expires - now.getTime()) / 1000)),
        answer: r.answered_by === null ? null : {
          by: r.answered_by,
          behavior: (JSON.parse(r.answer_meta!) as Record<string, string>).behavior === 'allow' ? 'allow' : 'deny',
          at: r.answered_at!,
        },
      }
    })
  }
}

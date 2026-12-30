import { describe, it, expect, beforeEach } from 'vitest'
import { InboundDispatcher } from './inbound.ts'
import { SenderGate } from './gate.ts'
import { PermissionTracker } from './permission.ts'
import type { Envelope } from '@claude-mesh/shared'

const envelope = (overrides: Partial<Envelope> = {}): Envelope => ({
  id: 'msg_01HRK7Y0000000000000000000', v: 1, team: 't1',
  from: 'alice', to: 'bob', in_reply_to: null, thread_root: null,
  kind: 'chat', content: 'hi', meta: {},
  sent_at: '2026-04-17T00:00:00.000Z', delivered_at: null,
  ...overrides
})

describe('InboundDispatcher', () => {
  let sent: { method: string; params: Record<string, unknown> }[]
  let d: InboundDispatcher
  beforeEach(() => {
    sent = []
    d = new InboundDispatcher({
      gate: new SenderGate(['alice','bob']),
      emit: n => { sent.push(n) },
      setCursor: () => { /* no-op */ },
    })
  })

  it('emits a claude/channel notification for a chat from known peer', () => {
    d.handle(envelope())
    expect(sent).toHaveLength(1)
    expect(sent[0]!.method).toBe('notifications/claude/channel')
  })

  it('drops messages from unknown peers', () => {
    d.handle(envelope({ from: 'mallory' }))
    expect(sent).toHaveLength(0)
  })

  describe('receive', () => {
    const receiver = (roster: Array<string[] | 'fails'>) => {
      const gate = new SenderGate(['alice'])
      let refreshes = 0
      const dispatcher = new InboundDispatcher({
        gate, emit: n => { sent.push(n) }, setCursor: () => { /* no-op */ },
        retryMs: 1,
        refreshRoster: async () => {
          await Promise.resolve()
          refreshes++
          const next = roster.shift()
          if (next === 'fails') return false
          if (next) gate.setRoster(next)
          return true
        },
      })
      return { dispatcher, refreshes: () => refreshes }
    }
    const contents = () => sent.map(n => n.params.content)

    it('delivers the first message of someone who joined after the roster was read, in order', async () => {
      const { dispatcher } = receiver([['alice', 'carol']])
      await Promise.all([
        dispatcher.receive(envelope({ from: 'carol', content: 'I just joined' })),
        dispatcher.receive(envelope({ id: 'msg_01HRK7Y0000000000000000001', from: 'alice', content: 'welcome' })),
      ])
      expect(contents()).toEqual(['I just joined', 'welcome'])
    })
    it('still drops a sender who is not on the team', async () => {
      const { dispatcher } = receiver([['alice']])
      await dispatcher.receive(envelope({ from: 'mallory' }))
      expect(sent).toHaveLength(0)
    })
    it('does not ask the relay about people it knows', async () => {
      const { dispatcher, refreshes } = receiver([])
      await dispatcher.receive(envelope())
      expect(contents()).toEqual(['hi'])
      expect(refreshes()).toBe(0)
    })
    it('tries again when the relay cannot say who is on the team', async () => {
      const { dispatcher } = receiver(['fails', 'fails', ['alice', 'carol']])
      await dispatcher.receive(envelope({ from: 'carol', content: 'I just joined' }))
      expect(contents()).toEqual(['I just joined'])
    })
    it('gives up after three tries, so others are not held up for long', async () => {
      const { dispatcher, refreshes } = receiver(['fails', 'fails', 'fails', ['carol']])
      await dispatcher.receive(envelope({ from: 'carol' }))
      expect(sent).toHaveLength(0)
      expect(refreshes()).toBe(3)
      await dispatcher.receive(envelope({ from: 'carol' })) // the relay repeats it after a reconnect
      expect(sent).toHaveLength(1)
    })
    it('shows a message once when a reconnect fetches it again', async () => {
      const { dispatcher } = receiver([['alice', 'carol']])
      const [first, second] = [envelope({ from: 'carol', content: 'one' }), envelope({ id: 'msg_01HRK7Y0000000000000000001', content: 'two' })]
      await Promise.all([first, second, first, second].map(e => dispatcher.receive(e)))
      await dispatcher.receive(second)
      expect(contents()).toEqual(['one', 'two'])
    })
    it('keeps going after a message that fails', async () => {
      const { dispatcher } = receiver([])
      await dispatcher.receive({ ...envelope(), meta: null } as never)
      await dispatcher.receive(envelope({ id: 'msg_01HRK7Y0000000000000000001', content: 'next' }))
      expect(contents()).toContain('next')
    })
  })

  it('records gated inbound chats as DM partners for approval routing', () => {
    const recorded: string[] = []
    d = new InboundDispatcher({
      gate: new SenderGate(['alice']),
      emit: () => { /* no-op */ },
      setCursor: () => { /* no-op */ },
      recordDm: h => { recorded.push(h) },
    })
    d.handle(envelope({ from: 'alice', kind: 'chat' }))
    d.handle(envelope({ from: 'mallory', kind: 'chat' }))      // gated: not recorded
    d.handle(envelope({ from: 'alice', kind: 'presence_update' })) // not a chat: not recorded
    expect(recorded).toEqual(['alice'])
  })

  it('with permission relay on, records a permission_request and shows it as a channel event', () => {
    const tracker = new PermissionTracker({ ttlMs: 60_000 })
    const d2 = new InboundDispatcher({
      gate: new SenderGate(['alice']),
      emit: n => { sent.push(n) },
      setCursor: () => { /* no-op */ },
      permissionTracker: tracker,
    })
    d2.handle(envelope({
      kind: 'permission_request',
      meta: { request_id: 'abcde', tool_name: 'Bash', input_preview: 'ls' }
    }))
    expect(sent[0]!.method).toBe('notifications/claude/channel')
    expect(sent[0]!.params.meta).toMatchObject({ kind: 'permission_request', request_id: 'abcde' })
    expect(tracker.senderFor('abcde')).toBe('alice')
  })

  it('drops a permission_request with no request_id (unanswerable) but still advances the cursor', () => {
    const cursors: string[] = []
    const d2 = new InboundDispatcher({
      gate: new SenderGate(['alice']),
      emit: n => { sent.push(n) },
      setCursor: id => cursors.push(id),
      permissionTracker: new PermissionTracker({ ttlMs: 60_000 }),
    })
    d2.handle(envelope({ kind: 'permission_request', meta: { tool_name: 'Bash' } }))
    expect(sent).toHaveLength(0)
    expect(cursors).toEqual(['msg_01HRK7Y0000000000000000000'])
  })

  it('with permission relay off, drops a permission_request but still advances the cursor', () => {
    const cursors: string[] = []
    const d2 = new InboundDispatcher({
      gate: new SenderGate(['alice']),
      emit: n => { sent.push(n) },
      setCursor: id => cursors.push(id),
    })
    d2.handle(envelope({ kind: 'permission_request', meta: { request_id: 'abcde' } }))
    expect(sent).toHaveLength(0)
    expect(cursors).toEqual(['msg_01HRK7Y0000000000000000000'])
  })

  it('maps kind=permission_verdict to correct method', () => {
    d.handle(envelope({
      kind: 'permission_verdict',
      in_reply_to: 'msg_01HRK7Y0000000000000000001',
      meta: { request_id: 'abcde', behavior: 'allow' }
    }))
    expect(sent[0]!.method).toBe('notifications/claude/channel/permission')
  })

  it('updates cursor on each accepted message', () => {
    const cursors: string[] = []
    const d2 = new InboundDispatcher({
      gate: new SenderGate(['alice']),
      emit: () => { /* no-op */ },
      setCursor: id => cursors.push(id),
    })
    d2.handle(envelope({ id: 'msg_01HRK7Y0000000000000000001' }))
    d2.handle(envelope({ id: 'msg_01HRK7Y0000000000000000002', from: 'alice' }))
    expect(cursors[cursors.length - 1]).toBe('msg_01HRK7Y0000000000000000002')
  })

  it('still advances cursor when emit throws (error is logged, not propagated)', () => {
    const cursors: string[] = []
    const d3 = new InboundDispatcher({
      gate: new SenderGate(['alice']),
      emit: () => { throw new Error('mcp server detached') },
      setCursor: id => cursors.push(id),
    })
    // Should not throw — handle swallows the emit error after logging it.
    expect(() => d3.handle(envelope({ id: 'msg_01HRK7Y0000000000000000099' }))).not.toThrow()
    expect(cursors).toEqual(['msg_01HRK7Y0000000000000000099'])
  })

  it('tolerates non-Error thrown from emit (String coercion branch)', () => {
    const d4 = new InboundDispatcher({
      gate: new SenderGate(['alice']),
      // eslint-disable-next-line @typescript-eslint/no-throw-literal
      emit: () => { throw 'string reason' },
      setCursor: () => { /* no-op */ },
    })
    expect(() => d4.handle(envelope())).not.toThrow()
  })
})

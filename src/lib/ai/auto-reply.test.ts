import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { StoredAiConfig } from './config'

// Shared, hoisted mock state so the module mocks can close over it.
const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  isAutoReplyConnectionCurrent: vi.fn(),
  runAgentTools: vi.fn(),
  buildConversationContext: vi.fn(),
  replyContextCalls: [] as unknown[][],
  replyIds: vi.fn<(args: unknown[]) => string[]>(() => []),
  retrieveKnowledge: vi.fn(),
  generateReply: vi.fn(),
  engineSendText: vi.fn(),
  loadAccountMetaCredentials: vi.fn(),
  sendTypingIndicator: vi.fn(),
  loadAttendant: vi.fn(),
  isAttendantActive: vi.fn(),
  attendantSystemPrompt: vi.fn(),
  finishAttendantHandoff: vi.fn(),
  state: {
    conv: null as Record<string, unknown> | null,
    autoResponders: [] as { id: string }[],
    claim: true as boolean,
    updatePayload: null as Record<string, unknown> | null,
    updates: [] as { payload: Record<string, unknown>; isNull: string[] }[],
    rpcCalls: [] as { name: string; args: unknown }[],
    latestInbound: [] as { message_id: string }[],
    recent: [] as Record<string, unknown>[],
    notices: [] as Record<string, unknown>[],
  },
}))

vi.mock('./config', () => ({
  loadAiConfig: h.loadAiConfig,
  isAutoReplyConnectionCurrent: h.isAutoReplyConnectionCurrent,
}))
vi.mock('@/aglabs/agent/run-tools', () => ({ runAgentTools: h.runAgentTools }))
vi.mock('@/aglabs/attendant/config', () => ({
  loadAttendant: h.loadAttendant,
  isAttendantActive: h.isAttendantActive,
}))
vi.mock('@/aglabs/attendant/turn', () => ({
  attendantSystemPrompt: h.attendantSystemPrompt,
  finishAttendantHandoff: h.finishAttendantHandoff,
}))
vi.mock('@/aglabs/attendant/handoff', () => ({ handoffRecipients: async () => ['user-1'] }))
// AG LABS: auto-reply reads buildReplyContext; tests keep driving the
// messages through h.buildConversationContext and the ids through h.replyIds.
vi.mock('./context', () => ({
  buildReplyContext: async (...callArgs: unknown[]) => {
    h.replyContextCalls.push(callArgs)
    return {
      messages: await h.buildConversationContext(...callArgs),
      customerIds: h.replyIds(callArgs),
    }
  },
}))
vi.mock('./knowledge', () => ({ retrieveKnowledge: h.retrieveKnowledge }))
vi.mock('./generate', () => ({ generateReply: h.generateReply }))
vi.mock('@/lib/flows/meta-send', () => ({
  engineSendText: h.engineSendText,
  loadAccountMetaCredentials: h.loadAccountMetaCredentials,
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTypingIndicator: h.sendTypingIndicator,
}))
vi.mock('./admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'automations') {
        // .select().eq().eq().in().limit() → active auto-responders
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.autoResponders, error: null }),
        }
        return chain
      }
      if (table === 'messages') {
        let recent = false
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          // AG LABS: only the robot check and the reply limit read by date.
          gte: () => {
            recent = true
            return chain
          },
          limit: () =>
            Promise.resolve({
              data: recent ? [...h.state.recent].reverse() : h.state.latestInbound,
              error: null,
            }),
        }
        return chain
      }
      if (table === 'contacts') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: () => Promise.resolve({ data: { name: 'Contato' }, error: null }),
        }
        return chain
      }
      if (table === 'notifications') {
        return {
          insert: (rows: Record<string, unknown>[]) => {
            h.state.notices.push(...rows)
            return Promise.resolve({ error: null })
          },
        }
      }
      // conversations
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({ data: h.state.conv, error: null }),
          }),
        }),
        update: (payload: Record<string, unknown>) => {
          h.state.updatePayload = { ...h.state.updatePayload, ...payload }
          const record = { payload, isNull: [] as string[] }
          h.state.updates.push(record)
          const result = Promise.resolve({ error: null })
          const filter: unknown = Object.assign(result, {
            is: (column: string) => {
              record.isNull.push(column)
              return result
            },
            eq: () => filter,
          })
          return { eq: () => filter }
        },
      }
    },
    rpc: (name: string, args: unknown) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: h.state.claim, error: null })
    },
  }),
}))

import { dispatchInboundToAiReply } from './auto-reply'

const ARGS = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  configOwnerUserId: 'user-1',
  inboundMessageId: 'wamid.inbound-1',
}

function aiConfig(overrides: Partial<StoredAiConfig> = {}): StoredAiConfig {
  return {
    id: 'cfg-1',
    provider: 'openai',
    model: 'gpt-test',
    baseUrl: null,
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 3,
    handoffAgentId: null,
    embeddingsApiKey: null,
    ...overrides,
  }
}

beforeEach(() => {
  h.state.conv = {
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
    ai_reply_count: 0,
  }
  h.state.autoResponders = []
  h.state.claim = true
  h.state.updatePayload = null
  h.state.updates = []
  h.state.rpcCalls = []
  h.state.latestInbound = [{ message_id: 'wamid.inbound-1' }]
  h.state.recent = []
  h.state.notices = []
  h.replyContextCalls.length = 0
  h.replyIds.mockReset().mockReturnValue([])
  h.loadAiConfig.mockResolvedValue(aiConfig())
  h.loadAttendant.mockResolvedValue(null)
  h.isAttendantActive.mockReset().mockResolvedValue(true)
  h.attendantSystemPrompt.mockResolvedValue('contexto do CRM')
  h.finishAttendantHandoff.mockResolvedValue(undefined)
  h.isAutoReplyConnectionCurrent.mockReset().mockResolvedValue(true)
  h.buildConversationContext.mockResolvedValue([{ role: 'user', content: 'hi' }])
  h.retrieveKnowledge.mockResolvedValue([])
  h.generateReply.mockResolvedValue({ text: 'Hello!', handoff: false })
  h.engineSendText.mockResolvedValue({ whatsapp_message_id: 'm1' })
  h.loadAccountMetaCredentials.mockResolvedValue({
    phoneNumberId: 'pn-1',
    accessToken: 'tok',
  })
  h.sendTypingIndicator.mockResolvedValue(undefined)
})

describe('dispatchInboundToAiReply — eligibility gates', () => {
  it('claims a slot and sends on the happy path', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toEqual([
      {
        name: 'claim_ai_reply_slot',
        args: { conversation_id: 'conv-1', max_replies: 3 },
      },
    ])
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
  })

  it('grounds the reply in retrieved knowledge', async () => {
    h.retrieveKnowledge.mockResolvedValue(['Returns accepted within 30 days.'])
    await dispatchInboundToAiReply(ARGS)
    expect(h.retrieveKnowledge).toHaveBeenCalled()
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain('Returns accepted within 30 days.')
  })

  it('stands down when an active message-level automation exists', async () => {
    h.state.autoResponders = [{ id: 'auto-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })

  it('does not send when the atomic slot claim loses the race', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    // It still attempts the claim, but the send is skipped.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when the slot claim is refused after a human takeover', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('leaves the reply to the newer run when another inbound arrived', async () => {
    h.state.latestInbound = [{ message_id: 'wamid.inbound-2' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('replies when the triggering inbound is still the latest', async () => {
    h.state.latestInbound = [{ message_id: 'wamid.inbound-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('skips when AI is off / not configured', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.runAgentTools).not.toHaveBeenCalled()
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('drops a pending turn before typing if its connection was deleted', async () => {
    h.isAutoReplyConnectionCurrent.mockResolvedValue(false)
    await dispatchInboundToAiReply(ARGS)
    expect(h.isAutoReplyConnectionCurrent).toHaveBeenCalledWith(expect.anything(), 'acct-1', 'cfg-1')
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('discards a reply and skips handoff/tools if disconnected during generation', async () => {
    h.generateReply.mockImplementationOnce(async () => {
      h.isAutoReplyConnectionCurrent.mockResolvedValue(false)
      return { text: '', handoff: true }
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.runAgentTools).not.toHaveBeenCalled()
    expect(h.state.updates).toEqual([])
    expect(h.state.rpcCalls).toEqual([])
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('does not send if disconnected while claiming the slot', async () => {
    h.isAutoReplyConnectionCurrent
      .mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply is disabled for the account', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when a human agent is assigned', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })

  it('skips when auto-reply was disabled on this conversation', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when the per-conversation cap is reached', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 3,
    }
    h.state.recent = [{ sender_type: 'bot', content_text: 'Oi', created_at: new Date().toISOString() }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when there is nothing to reply to', async () => {
    h.buildConversationContext.mockResolvedValue([])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — typing indicator (#527)', () => {
  it('shows "typing…" on the inbound wamid before calling the LLM', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.loadAccountMetaCredentials).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
    )
    expect(h.sendTypingIndicator).toHaveBeenCalledTimes(1)
    expect(h.sendTypingIndicator).toHaveBeenCalledWith({
      phoneNumberId: 'pn-1',
      accessToken: 'tok',
      messageId: 'wamid.inbound-1',
    })
    // Ordering: the indicator goes out while the customer waits on the
    // model, not after the reply is already generated.
    const typingOrder = h.sendTypingIndicator.mock.invocationCallOrder[0]
    const llmOrder = h.generateReply.mock.invocationCallOrder[0]
    expect(typingOrder).toBeLessThan(llmOrder)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('still sends the reply when the indicator request fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.sendTypingIndicator.mockRejectedValue(new Error('Meta API error: 400'))
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('typing indicator failed'),
      expect.any(Error),
    )
    warn.mockRestore()
  })

  it('still sends the reply when the WhatsApp credentials cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.loadAccountMetaCredentials.mockRejectedValue(
      new Error('WhatsApp not configured for this account'),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('skips the indicator when no inbound wamid is supplied', async () => {
    const { inboundMessageId: _omit, ...legacyArgs } = ARGS
    void _omit
    await dispatchInboundToAiReply(legacyArgs)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('does not fire when a gate short-circuits before the LLM', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — handoff', () => {
  it('disables auto-reply, writes a summary, and does not send on handoff', async () => {
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload?.ai_handoff_summary).toContain(
      'AI agent handed off',
    )
    // No handoff target configured → conversation left unassigned.
    expect(h.state.updatePayload).not.toHaveProperty('assigned_agent_id')
  })

  it('routes to the configured handoff agent on handoff', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({
      ai_autoreply_disabled: true,
      assigned_agent_id: 'agent-7',
    })
  })

  it('assigns the handoff agent only while the thread is still unassigned', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    const pause = h.state.updates.find((u) => 'ai_autoreply_disabled' in u.payload)
    const assign = h.state.updates.find((u) => 'assigned_agent_id' in u.payload)
    expect(pause?.payload).not.toHaveProperty('assigned_agent_id')
    expect(pause?.isNull).toEqual([])
    expect(assign?.payload).toEqual({ assigned_agent_id: 'agent-7' })
    expect(assign?.isNull).toEqual(['assigned_agent_id'])
  })
})

// AG LABS: companies whose agent is managed by AG LABS (aglabs_attendants).
describe('dispatchInboundToAiReply — managed agent', () => {
  function attendant(overrides: Record<string, unknown> = {}) {
    const ai = aiConfig({ provider: 'openai_compatible', baseUrl: 'https://agent.example/v1', model: 'bia' })
    return { accountId: 'acct-1', name: 'Bia', active: true, enabled: true, paused: false, maxRepliesPerConversation: 30, handoffUserId: null, modules: ['agenda'], agendaNoticeHours: 24, agendaHorizonDays: 30, ai, ...overrides }
  }

  it('answers through the managed agent with the CRM context, not the knowledge base', async () => {
    h.loadAttendant.mockResolvedValue(attendant())
    await dispatchInboundToAiReply(ARGS)
    expect(h.retrieveKnowledge).not.toHaveBeenCalled()
    const call = h.generateReply.mock.calls[0][0]
    expect(call.config.baseUrl).toBe('https://agent.example/v1')
    expect(call.systemPrompt).toBe('contexto do CRM')
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('stays silent while paused, without falling back to the native agent', async () => {
    h.loadAttendant.mockResolvedValue(attendant({ active: false, paused: true }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.loadAiConfig).not.toHaveBeenCalled()
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('sends the goodbye, then hands off and notifies without assigning', async () => {
    h.loadAttendant.mockResolvedValue(attendant())
    h.generateReply.mockResolvedValue({ text: 'Vou passar para a equipe.', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Vou passar para a equipe.' }))
    expect(h.finishAttendantHandoff).toHaveBeenCalledTimes(1)
    expect(h.state.updates.some((u) => 'assigned_agent_id' in u.payload)).toBe(false)
  })

  it('stays quiet on [[SILENCIO]]: no message, no handoff, no pause', async () => {
    h.loadAttendant.mockResolvedValue(attendant())
    h.generateReply.mockResolvedValue({ text: '[[SILENCIO]]', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.finishAttendantHandoff).not.toHaveBeenCalled()
    expect(h.state.updates.some((u) => 'ai_autoreply_disabled' in u.payload)).toBe(false)
  })

  it('counts the goodbye in the handoff note, and not a reply it never sent', async () => {
    h.loadAttendant.mockResolvedValue(attendant())
    h.generateReply.mockResolvedValue({ text: 'Vou passar para a equipe.', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    const withGoodbye = h.finishAttendantHandoff.mock.calls[0][2].replyCount
    h.finishAttendantHandoff.mockClear()
    h.generateReply.mockResolvedValue({ text: '⚠️ Error: tool call failed', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(withGoodbye).toBe(h.finishAttendantHandoff.mock.calls[0][2].replyCount + 1)
  })

  it('is gated by its own switch, not by the native AI connection', async () => {
    h.loadAttendant.mockResolvedValue(attendant())
    h.isAutoReplyConnectionCurrent.mockResolvedValue(false)
    await dispatchInboundToAiReply(ARGS)
    expect(h.isAutoReplyConnectionCurrent).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('drops the reply when the company pauses the agent mid-turn', async () => {
    h.loadAttendant.mockResolvedValue(attendant())
    h.isAttendantActive.mockResolvedValueOnce(true).mockResolvedValue(false)
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('never sends a leaked error; hands off instead', async () => {
    h.loadAttendant.mockResolvedValue(attendant())
    h.generateReply.mockResolvedValue({ text: '⚠️ Error: tool call failed', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.finishAttendantHandoff).toHaveBeenCalledTimes(1)
  })
})

// AG LABS: one turn per conversation (Bia answered twice, 16/12/2026).
describe('dispatchInboundToAiReply — one turn per conversation', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void
    const promise = new Promise<T>((r) => (resolve = r))
    return { promise, resolve }
  }
  const flush = () => new Promise((r) => setTimeout(r, 0))
  // A fresh account per test: the per-account AI rate limit is real here.
  let n = 0
  let A = ARGS
  let SECOND = ARGS
  beforeEach(() => {
    n += 1
    A = { ...ARGS, accountId: `acct-turn-${n}` }
    SECOND = { ...A, inboundMessageId: 'wamid.inbound-2' }
  })

  it('folds a message that lands during generation into one reply', async () => {
    const first = deferred<{ text: string; handoff: boolean }>()
    h.generateReply
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ text: 'Bom dia! O endereço é…', handoff: false })
    h.state.latestInbound = [{ message_id: 'wamid.inbound-2' }]
    h.replyIds.mockImplementation((args: unknown[]) => args[2] as string[])

    const running = dispatchInboundToAiReply(A)
    await flush()
    await dispatchInboundToAiReply(SECOND) // queued on the running turn
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    first.resolve({ text: 'Bom dia! Seja bem-vinda…', handoff: false })
    await running

    expect(h.generateReply).toHaveBeenCalledTimes(2)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Bom dia! O endereço é…' }))
    expect(h.replyContextCalls.at(-1)?.[2]).toEqual(['wamid.inbound-1', 'wamid.inbound-2'])
  })

  it('answers only the new message when it lands while the reply is being sent', async () => {
    const sending = deferred<{ whatsapp_message_id: string }>()
    h.engineSendText.mockReturnValueOnce(sending.promise).mockResolvedValue({ whatsapp_message_id: 'm2' })
    h.generateReply
      .mockResolvedValueOnce({ text: 'Olá!', handoff: false })
      .mockResolvedValueOnce({ text: 'Fica na Rua São Sebastião.', handoff: false })
    h.replyIds.mockImplementation((args: unknown[]) => args[2] as string[])

    const running = dispatchInboundToAiReply(A)
    await vi.waitFor(() => expect(h.engineSendText).toHaveBeenCalledTimes(1))
    await dispatchInboundToAiReply(SECOND)
    h.state.latestInbound = [{ message_id: 'wamid.inbound-2' }]
    sending.resolve({ whatsapp_message_id: 'm1' })
    await running

    expect(h.engineSendText).toHaveBeenCalledTimes(2)
    expect(h.replyContextCalls.at(-1)?.[2]).toEqual(['wamid.inbound-2'])
  })

  it('does not answer again a message the running reply already covered', async () => {
    const first = deferred<{ text: string; handoff: boolean }>()
    h.generateReply.mockReturnValueOnce(first.promise)
    // Both messages were already in the history the agent is answering.
    h.replyIds.mockReturnValue(['wamid.inbound-1', 'wamid.inbound-2'])
    h.state.latestInbound = [{ message_id: 'wamid.inbound-2' }]

    const running = dispatchInboundToAiReply(A)
    await flush()
    await dispatchInboundToAiReply(SECOND)
    first.resolve({ text: 'Olá!', handoff: false })
    await running

    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('still answers a customer who keeps typing', async () => {
    let calls = 0
    h.replyIds.mockImplementation((args: unknown[]) => args[2] as string[])
    h.generateReply.mockImplementation(async () => {
      calls += 1
      if (calls <= 3) await dispatchInboundToAiReply({ ...A, inboundMessageId: `wamid.more-${calls}` })
      return { text: `resposta ${calls}`, handoff: false }
    })
    h.state.latestInbound = [{ message_id: 'wamid.more-3' }]
    await dispatchInboundToAiReply(A)
    // two replies discarded to fold new messages in, then one sent; the
    // message that arrived during that send gets its own answer.
    expect(h.engineSendText.mock.calls.map((c) => c[0].text)).toEqual(['resposta 3', 'resposta 4'])
  })

  it('keeps conversations independent', async () => {
    h.replyIds.mockReturnValue(['wamid.inbound-1', 'wamid.inbound-2'])
    const first = deferred<{ text: string; handoff: boolean }>()
    h.generateReply.mockReturnValueOnce(first.promise)
    const running = dispatchInboundToAiReply(A)
    await flush()
    await dispatchInboundToAiReply({ ...SECOND, conversationId: 'conv-2' })
    expect(h.generateReply).toHaveBeenCalledTimes(2)
    first.resolve({ text: 'Olá!', handoff: false })
    await running
    expect(h.engineSendText).toHaveBeenCalledTimes(2)
  })

  it('frees the conversation after a failed turn', async () => {
    h.generateReply.mockRejectedValueOnce(new Error('agent down'))
    await dispatchInboundToAiReply(A)
    await dispatchInboundToAiReply(A)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })
})

// AG LABS: Bia × a phone company's virtual assistant, 17/12/2026.
describe('dispatchInboundToAiReply — another robot', () => {
  const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString()
  const bot = (s: number) => ({ sender_type: 'bot', content_text: 'Como posso ajudar?', created_at: ago(s) })
  const customer = (s: number, text: string, id = `old-${s}`) => ({
    sender_type: 'customer', content_text: text, created_at: ago(s), message_id: id,
  })
  const managed = () => {
    h.loadAttendant.mockResolvedValue({
      accountId: 'acct-1', name: 'Bia', active: true, handoffUserId: null, modules: [],
      ai: aiConfig({ provider: 'openai_compatible', autoReplyMaxPerConversation: 30 }),
    })
  }

  it('says nothing, pauses and tells the team once', async () => {
    managed()
    h.state.conv!.ai_reply_count = 2
    h.state.recent = [
      bot(60),
      customer(50, 'Desculpe, mas não entendi. Tente digitar só o assunto.'),
      bot(40),
      customer(1, 'Escolha uma das opções abaixo:', 'wamid.inbound-1'),
    ]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload?.ai_handoff_summary).toContain('Parece um robô')
    // Robots get no "cliente aguardando" reminder.
    expect(h.state.updates.at(-1)?.payload).toHaveProperty('aglabs_handoff_reminded_at')
    expect(h.state.notices).toHaveLength(1)
  })

  it('leaves an away message unanswered without pausing', async () => {
    managed()
    h.state.recent = [
      customer(1, 'Agradecemos sua mensagem. Não estamos disponíveis no momento, mas responderemos assim que possível.', 'wamid.inbound-1'),
    ]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.state.updates).toEqual([])
    expect(h.state.notices).toEqual([])
  })

  it('pauses when the agent itself recognises a robot, and never sends the marker', async () => {
    managed()
    h.generateReply.mockResolvedValue({ text: '[[ROBO]]', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.finishAttendantHandoff).not.toHaveBeenCalled()
  })

  it('tells the team when the reply limit is reached', async () => {
    managed()
    h.state.conv!.ai_reply_count = 30
    h.state.recent = [bot(3000)]
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.notices).toHaveLength(1)
    expect(h.state.updatePayload?.ai_handoff_summary).not.toContain('robô')
  })

  it('starts the limit again after a long time without replies', async () => {
    managed()
    h.state.conv!.ai_reply_count = 30
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updates[0].payload).toEqual({ ai_reply_count: 0 })
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })
})

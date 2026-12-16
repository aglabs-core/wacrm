import { describe, it, expect } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildConversationContext, buildReplyContext, orderForReply } from './context'

/** Minimal fake matching the query chain in buildConversationContext:
 *  from().select().eq().eq().order().limit() → { data, error }. */
function fakeDb(rows: unknown[]): SupabaseClient {
  const chain = {
    from: () => chain,
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    order: () => chain,
    limit: () => Promise.resolve({ data: rows, error: null }),
  }
  return chain as unknown as SupabaseClient
}

describe('buildConversationContext', () => {
  it('maps sender_type to role and returns chronological order', async () => {
    // DB returns newest-first (created_at DESC); the fn reverses it.
    const rows = [
      { sender_type: 'customer', content_text: 'third' },
      { sender_type: 'agent', content_text: 'second' },
      { sender_type: 'customer', content_text: 'first' },
    ]
    const out = await buildConversationContext(fakeDb(rows), 'conv-1')
    expect(out).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'second' },
      { role: 'user', content: 'third' },
    ])
  })

  it('treats bot messages as assistant', async () => {
    const out = await buildConversationContext(
      fakeDb([{ sender_type: 'bot', content_text: 'auto reply' }]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'assistant', content: 'auto reply' }])
  })

  it('drops empty / whitespace-only messages', async () => {
    const out = await buildConversationContext(
      fakeDb([
        { sender_type: 'customer', content_text: '   ' },
        { sender_type: 'customer', content_text: null },
        { sender_type: 'customer', content_text: 'real' },
      ]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'user', content: 'real' }])
  })

  it('reads a transcribed voice message as the customer text', async () => {
    const out = await buildConversationContext(
      fakeDb([
        { sender_type: 'customer', content_type: 'audio', content_text: null, transcript: ' quero marcar ' },
        { sender_type: 'customer', content_type: 'audio', content_text: null, transcript: null },
        { sender_type: 'customer', content_type: 'text', content_text: 'oi' },
      ]),
      'conv-1',
    )
    expect(out).toEqual([
      { role: 'user', content: 'oi' },
      { role: 'user', content: '[Áudio transcrito] quero marcar' },
    ])
  })
})

describe('mídia do cliente no histórico', () => {
  it('notes what the customer sent, never what we sent', async () => {
    const out = await buildConversationContext(
      fakeDb([
        { sender_type: 'agent', content_type: 'document', content_text: 'plano.pdf' },
        { sender_type: 'customer', content_type: 'image', content_text: null },
        { sender_type: 'customer', content_type: 'document', content_text: 'comprovante.pdf' },
      ]),
      'conv-1',
    )
    expect(out).toEqual([
      { role: 'user', content: '[documento enviado] comprovante.pdf' },
      { role: 'user', content: '[imagem enviada]' },
    ])
  })
})

// AG LABS: the messages a turn answers go last (16/12/2026).
describe('buildReplyContext', () => {
  it('puts the triggering customer message after a reply stored later', async () => {
    // newest-first, as the DB returns it: the customer typed "qual o
    // endereço?" while the agent's greeting was on its way, so its WhatsApp
    // timestamp sorts before the stored greeting.
    const rows = [
      { sender_type: 'agent', content_text: 'Lembrete: acesse o WebDiet', message_id: 'w4' },
      { sender_type: 'bot', content_text: 'Olá! Sou a Bia', message_id: 'w3' },
      { sender_type: 'customer', content_text: 'qual o endereço?', message_id: 'w2' },
      { sender_type: 'customer', content_text: 'Bom dia', message_id: 'w1' },
    ]
    const out = await buildReplyContext(fakeDb(rows), 'conv-1', ['w2'])
    expect(out.messages).toEqual([
      { role: 'user', content: 'Bom dia' },
      { role: 'assistant', content: 'Olá! Sou a Bia' },
      { role: 'assistant', content: 'Lembrete: acesse o WebDiet' },
      { role: 'user', content: 'qual o endereço?' },
    ])
    expect(out.customerIds).toEqual(['w1', 'w2'])
  })

  it('keeps the stored order without triggering ids', async () => {
    const rows = [
      { sender_type: 'bot', content_text: 'Olá!', message_id: 'w2' },
      { sender_type: 'customer', content_text: 'Oi', message_id: 'w1' },
    ]
    const out = await buildReplyContext(fakeDb(rows), 'conv-1')
    expect(out.messages.map((m) => m.content)).toEqual(['Oi', 'Olá!'])
  })

  it('never moves the team or the agent, only customer messages', () => {
    const rows = [
      { sender_type: 'bot' as const, content_text: 'a', message_id: 'x' },
      { sender_type: 'customer' as const, content_text: 'b', message_id: 'y' },
    ]
    expect(orderForReply(rows, ['x']).map((m) => m.message_id)).toEqual(['x', 'y'])
  })
})

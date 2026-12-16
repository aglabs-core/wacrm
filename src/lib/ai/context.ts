import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { aiContextMessageLimit } from './defaults'
import { voiceMessageText } from '@/aglabs/transcribe/stt'

interface DbMessage {
  sender_type: 'customer' | 'agent' | 'bot'
  content_type?: string
  content_text: string | null
  transcript?: string | null
}

/**
 * AG LABS: what the customer sent besides text. Without this the agent read
 * "Obrigada por avisar que chegou" into a receipt it never knew about. Only
 * the customer's: the history shows ours as the agent's own words, and it
 * would start writing "[documento enviado]" instead of sending one.
 */
const MEDIA: Record<string, string> = { image: 'imagem enviada', video: 'vídeo enviado', document: 'documento enviado' }
const HISTORY_TYPES = ['text', 'audio', ...Object.keys(MEDIA)]

/** AG LABS: a transcribed voice message reads as text (issue #106). */
function messageText(m: DbMessage): string {
  const media = MEDIA[m.content_type ?? '']
  if (media) return m.sender_type === 'customer' ? `[${media}] ${m.content_text?.trim() ?? ''}`.trim() : ''
  if (m.content_type === 'audio') return m.transcript?.trim() ? voiceMessageText(m.transcript.trim()) : ''
  return m.content_text?.trim() ?? ''
}

/**
 * Fetch the last N text messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`. Templates and interactive messages
 * are excluded — they carry no text to model. AG LABS: transcribed voice
 * messages and a note of the customer's media are included.
 *
 * Ordered oldest-first (chronological) so the transcript reads
 * naturally and the most recent customer message lands last.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit(),
): Promise<ChatMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_type, content_text, transcript')
    .eq('conversation_id', conversationId)
    .in('content_type', HISTORY_TYPES)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const rows = ((data ?? []) as DbMessage[]).reverse()
  return rows
    .map((m) => ({ m, text: messageText(m) }))
    .filter(({ text }) => text)
    .map(({ m, text }) => ({
      role: m.sender_type === 'customer' ? 'user' : 'assistant',
      content: text,
    }))
}

// AG LABS: context for an auto-reply turn (Bia answered twice / answered
// her own messages, 16/12/2026).
//
// A customer row's created_at is the WhatsApp send time, while our own
// replies are stamped when they are stored. A customer message typed while
// the agent was answering therefore sorts BEFORE that answer, the history
// ends on an assistant message, and an OpenAI-compatible agent (Hermes)
// takes that last message as the customer's turn: it answered its own text.
// The messages that triggered this turn are by definition unanswered, so
// they go last, in their own order.
interface ReplyRow extends DbMessage {
  message_id?: string | null
}

export interface ReplyContext {
  messages: ChatMessage[]
  /** WhatsApp ids of the customer messages included in `messages`. */
  customerIds: string[]
}

export function orderForReply(rows: ReplyRow[], newestIds: readonly string[]): ReplyRow[] {
  const newest = new Set(newestIds.filter(Boolean))
  if (!newest.size) return rows
  const isNew = (m: ReplyRow) => m.sender_type === 'customer' && !!m.message_id && newest.has(m.message_id)
  return [...rows.filter((m) => !isNew(m)), ...rows.filter(isNew)]
}

export async function buildReplyContext(
  db: SupabaseClient,
  conversationId: string,
  newestIds: readonly string[] = [],
  limit: number = aiContextMessageLimit(),
): Promise<ReplyContext> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_type, content_text, transcript, message_id')
    .eq('conversation_id', conversationId)
    .in('content_type', HISTORY_TYPES)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const rows = orderForReply(((data ?? []) as ReplyRow[]).reverse(), newestIds)
    .map((m) => ({ m, text: messageText(m) }))
    .filter(({ text }) => text)
  return {
    messages: rows.map(({ m, text }) => ({
      role: m.sender_type === 'customer' ? 'user' : 'assistant',
      content: text,
    })),
    customerIds: rows
      .filter(({ m }) => m.sender_type === 'customer' && m.message_id)
      .map(({ m }) => m.message_id as string),
  }
}

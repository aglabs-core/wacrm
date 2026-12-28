// AG LABS: the WhatsApp conversation an Agenda message goes to. Shared by the
// booking's "Enviar lembrete" button and the automatic messages.
import type { SupabaseClient } from '@supabase/supabase-js';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { brazilMobileVariant } from '@/lib/whatsapp/br-mobile';
import { whatsappProviderOf } from '@/lib/whatsapp/evolution/provider';
import { isValidE164, normalizePhone } from '@/lib/whatsapp/phone-utils';

export type AgendaConversation = {
  id: string;
  /** Owner of the conversation: may be the same number saved without the 9. */
  contact_id: string;
  ai_handoff_summary: string | null;
};

const COLUMNS = 'id,contact_id,ai_handoff_summary';

async function latest(
  db: SupabaseClient,
  accountId: string,
  contactIds: string[]
) {
  const { data, error } = await db
    .from('conversations')
    .select(COLUMNS)
    .eq('account_id', accountId)
    .in('contact_id', contactIds)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as AgendaConversation | null;
}

async function phoneOf(
  db: SupabaseClient,
  accountId: string,
  contactId: string
) {
  const { data, error } = await db
    .from('contacts')
    .select('phone')
    .eq('account_id', accountId)
    .eq('id', contactId)
    .maybeSingle();
  if (error) throw error;
  return normalizePhone((data?.phone as string | null) ?? '');
}

/**
 * The contact's conversation. When it has none, the one of the same Brazilian
 * mobile saved in the other spelling (with/without the 9): an imported contact
 * and the one WhatsApp created are the same person.
 */
export async function conversationFor(
  db: SupabaseClient,
  accountId: string,
  contactId: string
): Promise<AgendaConversation | null> {
  const own = await latest(db, accountId, [contactId]);
  if (own) return own;
  const variant = brazilMobileVariant(await phoneOf(db, accountId, contactId));
  if (!variant) return null;
  const { data, error } = await db
    .from('contacts')
    .select('id')
    .eq('account_id', accountId)
    .eq('phone_normalized', variant);
  if (error) throw error;
  const ids = (data ?? []).map((c) => c.id as string);
  return ids.length ? latest(db, accountId, ids) : null;
}

/** Why a first message cannot be written to this contact, or null when it can. */
export async function firstMessageBlock(
  db: SupabaseClient,
  accountId: string,
  contactId: string
): Promise<string | null> {
  const [{ data: config, error }, phone] = await Promise.all([
    db
      .from('whatsapp_config')
      .select('provider,phone_number_id')
      .eq('account_id', accountId)
      .maybeSingle(),
    phoneOf(db, accountId, contactId),
  ]);
  if (error) throw error;
  if (!config) return 'Conecte o WhatsApp da empresa para enviar o lembrete.';
  if (!isValidE164(phone))
    return 'Este contato não tem um telefone válido para o WhatsApp.';
  // The official API only starts a conversation with an approved template.
  if (whatsappProviderOf(config) !== 'evolution')
    return 'Este contato ainda não escreveu para a empresa. Na API oficial, a primeira mensagem precisa ser um modelo aprovado.';
  return null;
}

/** Finds or opens the contact's conversation (one per contact, unique index). */
export async function openConversation(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  userId: string
): Promise<AgendaConversation> {
  const existing = await conversationFor(db, accountId, contactId);
  if (existing) return existing;
  const { data, error } = await db
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: userId,
      contact_id: contactId,
      // Dated, so an unsent one does not stay pinned on top of the Inbox.
      last_message_at: new Date().toISOString(),
    })
    .select(COLUMNS)
    .single();
  if (!error) return data as AgendaConversation;
  if (isUniqueViolation(error)) {
    const raced = await latest(db, accountId, [contactId]);
    if (raced) return raced;
  }
  throw error;
}

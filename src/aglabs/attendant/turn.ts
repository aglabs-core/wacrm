// Pieces of an auto-reply turn when the company uses a managed agent
// (called from src/lib/ai/auto-reply.ts).
import type { SupabaseClient } from '@supabase/supabase-js';
import { parsePolicy } from '@/aglabs/agenda/policy';
import { buildHandoffSummary } from '@/lib/ai/handoff';
import type { ChatMessage } from '@/lib/ai/types';
import type { Attendant } from './config';
import { contactRef, conversationRef } from './ref';
import { DEFAULT_TIME_ZONE, buildAttendantContext } from './prompt';
import { customerBookings, linkFromTeamMessages } from './bookings';
import { handoffRecipients, notifyHandoff } from './handoff';

/** Company time zone: the first active professional's, else Brazil. */
export async function companyTimeZone(db: SupabaseClient, accountId: string) {
  const { data } = await db
    .from('aglabs_agenda_professionals')
    .select('scheduling_policy')
    .eq('account_id', accountId)
    .eq('active', true)
    .order('display_name')
    .limit(1)
    .maybeSingle();
  return parsePolicy(data?.scheduling_policy)?.timeZone ?? DEFAULT_TIME_ZONE;
}

async function contactOf(
  db: SupabaseClient,
  accountId: string,
  contactId: string
) {
  const { data } = await db
    .from('contacts')
    .select('name,phone')
    .eq('account_id', accountId)
    .eq('id', contactId)
    .maybeSingle();
  return {
    name: (data?.name as string | null) ?? null,
    phone: (data?.phone as string | null) ?? null,
  };
}

async function companyName(db: SupabaseClient, accountId: string) {
  const { data } = await db
    .from('accounts')
    .select('name')
    .eq('id', accountId)
    .maybeSingle();
  return (data?.name as string | null) ?? null;
}

const TEAM_MESSAGES_MAX = 6;

/** Text a person from the team sent (caption for media, rendered text otherwise). */
type TeamMessage = {
  content_type: string | null;
  content_text: string | null;
  transcript?: string | null;
};

function teamText(m: TeamMessage) {
  const text = (m.content_text ?? '').trim() || (m.transcript ?? '').trim();
  if (
    m.content_type === 'text' ||
    m.content_type === 'template' ||
    m.content_type === 'interactive'
  )
    return text;
  const kind: Record<string, string> = {
    image: 'imagem',
    video: 'vídeo',
    document: 'documento',
    audio: 'áudio',
  };
  const label = kind[m.content_type ?? ''];
  if (!label) return text;
  return text ? `[${label}] ${text}` : `[${label} enviado]`;
}

/**
 * Messages people from the team (not the agent, not automations) sent since
 * the agent last spoke: after a handoff the agent comes back knowing what was
 * already said or agreed (Antonio: Jasmim asked everything again).
 */
export async function teamMessagesSinceAgent(
  db: SupabaseClient,
  conversationId: string
): Promise<{ text: string; at: string | null }[]> {
  const { data: lastBot } = await db
    .from('messages')
    .select('created_at')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'bot')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  let q = db
    .from('messages')
    .select('content_type,content_text,transcript,created_at')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'agent')
    .order('created_at', { ascending: false })
    .limit(TEAM_MESSAGES_MAX);
  if (lastBot?.created_at) q = q.gt('created_at', lastBot.created_at as string);
  const { data, error } = await q;
  if (error) return [];
  return ((data ?? []) as (TeamMessage & { created_at?: string | null })[])
    .reverse()
    .map((m) => ({ text: teamText(m), at: m.created_at ?? null }))
    .filter((m) => m.text);
}

/**
 * The customer's appointments for this turn. First links the ones the team's
 * reminders in this conversation identify, so "confirmado" already finds its
 * appointment. Null when it fails: the turn goes on without the list.
 */
async function bookingsFor(
  db: SupabaseClient,
  attendant: Attendant,
  contactId: string,
  conversationId: string | null,
  now: number
): Promise<string[] | null> {
  if (!attendant.modules.includes('agenda')) return null;
  const { accountId } = attendant;
  try {
    if (conversationId)
      await linkFromTeamMessages(db, {
        accountId,
        conversationId,
        contactId,
        now,
      });
    return await customerBookings(db, { accountId, contactId, now });
  } catch (err) {
    console.error('[aglabs attendant] bookings failed:', err);
    return null;
  }
}

async function promptFor(
  db: SupabaseClient,
  attendant: Attendant,
  contactId: string,
  ref: string,
  now: Date,
  conversationId: string | null
) {
  const [timeZone, contact, company, teamMessages, bookings] =
    await Promise.all([
      companyTimeZone(db, attendant.accountId),
      contactOf(db, attendant.accountId, contactId),
      companyName(db, attendant.accountId),
      conversationId
        ? teamMessagesSinceAgent(db, conversationId)
        : Promise.resolve([]),
      bookingsFor(db, attendant, contactId, conversationId, now.getTime()),
    ]);
  return buildAttendantContext({
    now,
    timeZone,
    contactName: contact.name,
    contactPhone: contact.phone,
    ref,
    modules: attendant.modules,
    companyName: company,
    teamMessages,
    bookings,
  });
}

export function attendantSystemPrompt(
  db: SupabaseClient,
  attendant: Attendant,
  conversationId: string,
  contactId: string,
  now = new Date()
) {
  return promptFor(
    db,
    attendant,
    contactId,
    conversationRef(attendant.accountId, conversationId),
    now,
    conversationId
  );
}

/** Placeholder phone of the dashboard's test customer: never a real WhatsApp number. */
export const TEST_CONTACT_PHONE = '+000000000000';
export const TEST_CONTACT_NAME = 'Cliente de teste';

/** Context for the dashboard's "test as a customer" chat. Bookings made there
 *  are real (so the Agenda can be checked) and belong to a test contact. */
export async function attendantTestPrompt(
  db: SupabaseClient,
  attendant: Attendant,
  userId: string,
  now = new Date()
) {
  const { data: found, error } = await db
    .from('contacts')
    .select('id')
    .eq('account_id', attendant.accountId)
    .eq('phone', TEST_CONTACT_PHONE)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  let contactId = found?.id as string | undefined;
  if (!contactId) {
    const created = await db
      .from('contacts')
      .insert({
        account_id: attendant.accountId,
        user_id: userId,
        phone: TEST_CONTACT_PHONE,
        name: TEST_CONTACT_NAME,
      })
      .select('id')
      .single();
    if (created.error) throw created.error;
    contactId = created.data.id as string;
  }
  return promptFor(
    db,
    attendant,
    contactId,
    contactRef(attendant.accountId, contactId),
    now,
    null
  );
}

/** Stop the agent on this conversation and tell the team. Never throws. */
export async function finishAttendantHandoff(
  db: SupabaseClient,
  attendant: Attendant,
  args: {
    conversationId: string;
    contactId: string;
    messages: ChatMessage[];
    replyCount: number;
  }
) {
  try {
    const summary = buildHandoffSummary({
      messages: args.messages,
      replyCount: args.replyCount,
    });
    const { error } = await db
      .from('conversations')
      .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
      .eq('id', args.conversationId)
      .eq('account_id', attendant.accountId);
    if (error) throw error;
    const contact = await contactOf(db, attendant.accountId, args.contactId);
    const lastCustomer =
      [...args.messages].reverse().find((m) => m.role === 'user')?.content ??
      '';
    await notifyHandoff(db, {
      accountId: attendant.accountId,
      conversationId: args.conversationId,
      contactId: args.contactId,
      agentName: attendant.name,
      contactLabel: contact.name || contact.phone || 'um cliente',
      lastMessage: lastCustomer,
      recipients: await handoffRecipients(
        db,
        attendant.accountId,
        attendant.handoffUserId
      ),
    });
  } catch (err) {
    console.error('[aglabs attendant] handoff failed:', err);
  }
}

// AG LABS: a conversation handed to the team does not stay without the AI
// forever, whoever answers the company (native agent or managed one). Server
// only. Migration 9035 records when the AI was paused on a conversation
// (aglabs_ai_paused_at); the timing is the company's (9036,
// handoff-settings.ts).
//   - Auto-resume: when the customer writes and nobody from the team sent a
//     message there for `autoResumeMinutes` since the pause, the AI takes the
//     conversation back (same as "Retomar IA": pause, assignee, reply count
//     and handoff note cleared).
//     A pause because the other side is a robot lasts at least 24 h.
//   - Reminder: a handoff the team has not answered after `reminderMinutes`
//     notifies the same people again, once.
import type { SupabaseClient } from '@supabase/supabase-js';
import { handoffRecipients } from './handoff';
import { minutesLabel } from './labels';
import { loadHandoffSettingsFor } from './handoff-settings';
import { ROBOT_NOTE, ROBOT_PAUSE_MINUTES } from './robot-pause';

/** Did a person from the team write on this conversation since `sinceIso`? */
async function teamWroteSince(db: SupabaseClient, conversationId: string, sinceIso: string) {
  const { data, error } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'agent')
    .gte('created_at', sinceIso)
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/**
 * Called by the auto-reply when the conversation is paused for the AI.
 * Returns true when it handed the conversation back to the agent.
 */
export async function autoResumeIfIdle(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; autoResumeMinutes: number },
  now = Date.now()
): Promise<boolean> {
  if (!args.autoResumeMinutes) return false;
  const { data: conv, error } = await db
    .from('conversations')
    .select('ai_autoreply_disabled, aglabs_ai_paused_at, ai_handoff_summary')
    .eq('id', args.conversationId)
    .eq('account_id', args.accountId)
    .maybeSingle();
  if (error || !conv?.ai_autoreply_disabled || !conv.aglabs_ai_paused_at) return false;
  const robot = ((conv.ai_handoff_summary as string | null) ?? '').startsWith(ROBOT_NOTE);
  const minutes = robot ? Math.max(args.autoResumeMinutes, ROBOT_PAUSE_MINUTES) : args.autoResumeMinutes;
  const cutoff = now - minutes * 60_000;
  if (Date.parse(conv.aglabs_ai_paused_at as string) > cutoff) return false;
  if (await teamWroteSince(db, args.conversationId, new Date(cutoff).toISOString())) return false;
  // Conditional on the same pause, so a "Retomar"/"Assumir" click in between wins.
  const { data: updated, error: upErr } = await db
    .from('conversations')
    .update({ ai_autoreply_disabled: false, assigned_agent_id: null, ai_reply_count: 0, ai_handoff_summary: null })
    .eq('id', args.conversationId)
    .eq('account_id', args.accountId)
    .eq('ai_autoreply_disabled', true)
    .eq('aglabs_ai_paused_at', conv.aglabs_ai_paused_at as string)
    .select('id')
    .maybeSingle();
  if (upErr) throw upErr;
  return !!updated;
}

type PausedRow = {
  id: string;
  account_id: string;
  contact_id: string;
  assigned_agent_id: string | null;
  aglabs_ai_paused_at: string;
  contact: { name: string | null; phone: string | null } | null;
};

const REMINDER_BATCH = 200;
/** Shortest reminder the database accepts (9036). */
const REMINDER_MIN_MINUTES = 5;
/** Older pauses are not news any more: no reminder. */
const REMINDER_MAX_AGE_MS = 24 * 60 * 60_000;

/** Who answers each company on its own and whom it hands off to. */
async function answeringAi(
  db: SupabaseClient,
  accountIds: string[]
): Promise<Map<string, { handoffTo: string | null }>> {
  const [managed, native] = await Promise.all([
    db.from('aglabs_attendants').select('account_id,enabled,handoff_user_id').in('account_id', accountIds),
    db
      .from('ai_configs')
      .select('account_id,is_active,auto_reply_enabled,handoff_agent_id')
      .in('account_id', accountIds),
  ]);
  if (managed.error) throw managed.error;
  if (native.error) throw native.error;
  const out = new Map<string, { handoffTo: string | null }>();
  const withManaged = new Set<string>();
  for (const a of managed.data ?? []) {
    withManaged.add(a.account_id as string);
    if (a.enabled) out.set(a.account_id as string, { handoffTo: (a.handoff_user_id as string | null) ?? null });
  }
  // A managed agent replaces the native one (auto-reply.ts).
  for (const c of native.data ?? []) {
    if (withManaged.has(c.account_id as string)) continue;
    if (c.is_active && c.auto_reply_enabled) {
      out.set(c.account_id as string, { handoffTo: (c.handoff_agent_id as string | null) ?? null });
    }
  }
  return out;
}

/**
 * Cron: remind the team of handoffs nobody answered. One reminder per pause;
 * a pause that needs none (reminders off, or no AI answering the company) is
 * marked handled so it is not read again. Returns how many were reminded.
 */
export async function remindUnansweredHandoffs(db: SupabaseClient, now = Date.now()): Promise<number> {
  const { data, error } = await db
    .from('conversations')
    .select('id,account_id,contact_id,assigned_agent_id,aglabs_ai_paused_at,contact:contacts(name,phone)')
    .eq('ai_autoreply_disabled', true)
    .is('aglabs_handoff_reminded_at', null)
    .neq('status', 'closed')
    .lte('aglabs_ai_paused_at', new Date(now - REMINDER_MIN_MINUTES * 60_000).toISOString())
    .gte('aglabs_ai_paused_at', new Date(now - REMINDER_MAX_AGE_MS).toISOString())
    .order('aglabs_ai_paused_at', { ascending: true })
    .limit(REMINDER_BATCH);
  if (error) throw error;
  const rows = (data ?? []) as unknown as PausedRow[];
  if (rows.length === 0) return 0;
  const accountIds = [...new Set(rows.map((r) => r.account_id))];
  const [settings, answering] = await Promise.all([loadHandoffSettingsFor(db, accountIds), answeringAi(db, accountIds)]);

  // Claim first: two cron ticks never remind twice.
  const claim = async (conv: PausedRow) => {
    const { data: claimed, error: claimErr } = await db
      .from('conversations')
      .update({ aglabs_handoff_reminded_at: new Date(now).toISOString() })
      .eq('id', conv.id)
      .is('aglabs_handoff_reminded_at', null)
      .eq('aglabs_ai_paused_at', conv.aglabs_ai_paused_at)
      .select('id')
      .maybeSingle();
    if (claimErr) throw claimErr;
    return !!claimed;
  };

  let reminded = 0;
  for (const conv of rows) {
    const minutes = settings.get(conv.account_id)?.reminderMinutes ?? 0;
    const ai = answering.get(conv.account_id);
    if (!ai || minutes === 0) {
      await claim(conv);
      continue;
    }
    if (Date.parse(conv.aglabs_ai_paused_at) > now - minutes * 60_000) continue;
    if (!(await claim(conv))) continue;
    if (await teamWroteSince(db, conv.id, conv.aglabs_ai_paused_at)) continue;
    const recipients = conv.assigned_agent_id
      ? [conv.assigned_agent_id]
      : await handoffRecipients(db, conv.account_id, ai.handoffTo);
    if (!recipients.length) continue;
    const who = conv.contact?.name || conv.contact?.phone || 'Um cliente';
    const { error: nErr } = await db.from('notifications').insert(
      recipients.map((userId) => ({
        account_id: conv.account_id,
        user_id: userId,
        type: 'ai_handoff',
        conversation_id: conv.id,
        contact_id: conv.contact_id,
        actor_user_id: null,
        title: 'Cliente aguardando resposta',
        body: `${who} está sem resposta da equipe há ${minutesLabel(minutes)}.`,
      }))
    );
    if (nErr) throw nErr;
    reminded += 1;
  }
  return reminded;
}

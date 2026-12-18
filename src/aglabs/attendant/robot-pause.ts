// AG LABS: what the CRM does when the other side looks like a robot
// (robot.ts): send nothing, pause the AI on that conversation and tell the
// team once. Also keeps the reply limit from muting a real customer.
import type { SupabaseClient } from '@supabase/supabase-js';
import { handoffRecipients } from './handoff';
import { ROBOT_WINDOW_MS, detectRobot, type RobotReason, type RobotRow, type RobotVerdict } from './robot';

/** Opens the note of a robot pause; autoResumeIfIdle reads it to wait longer. */
export const ROBOT_NOTE = 'Parece um robô';
/** A robot pause lasts at least this long: robots keep writing for hours. */
export const ROBOT_PAUSE_MINUTES = 24 * 60;
/** The reply limit is per stretch of conversation, not for life. */
const LIMIT_IDLE_MS = 12 * 60 * 60_000;
const ROWS_MAX = 120;

const WHY: Record<RobotReason, string> = {
  menu: 'as mensagens são de atendimento automático',
  repeat: 'a mesma mensagem chegou várias vezes',
  pace: 'as respostas chegam rápido demais para uma pessoa',
  model: 'as mensagens são de um sistema automático',
  volume: 'foram respostas demais em poucos minutos',
  limit: 'o limite de respostas da IA nesta conversa foi atingido',
};

/** Never throws: without the check the conversation goes on as before. */
export async function checkRobot(
  db: SupabaseClient,
  args: { conversationId: string; newestIds: readonly string[]; replyCount: number },
  now = Date.now()
): Promise<RobotVerdict> {
  try {
    const { data, error } = await db
      .from('messages')
      .select('sender_type, content_type, content_text, created_at, message_id')
      .eq('conversation_id', args.conversationId)
      .gte('created_at', new Date(now - ROBOT_WINDOW_MS).toISOString())
      .order('created_at', { ascending: false })
      .limit(ROWS_MAX);
    if (error) throw error;
    return detectRobot(((data ?? []) as RobotRow[]).reverse(), { ...args, now });
  } catch (err) {
    console.error('[aglabs robot] check failed (continuing):', err);
    return null;
  }
}

/**
 * Pause the AI on this conversation and notify the team. Throws when the
 * pause itself fails, so the caller never goes on to reply.
 */
export async function pauseForRobot(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string;
    contactId: string;
    agentName: string;
    handoffUserId: string | null;
    reason: RobotReason;
  }
) {
  // Too many replies may be a customer in a hurry: a common pause, with the
  // usual reminder and resume time.
  const robot = args.reason !== 'volume' && args.reason !== 'limit';
  const note = robot
    ? `${ROBOT_NOTE}: ${WHY[args.reason]}. A IA parou de responder aqui. Se for uma pessoa, clique em Retomar IA.`
    : `Conversa pausada: ${WHY[args.reason]}. Confira e, se estiver tudo certo, clique em Retomar IA.`;
  const { error } = await db
    .from('conversations')
    .update({ ai_autoreply_disabled: true, ai_handoff_summary: note })
    .eq('id', args.conversationId)
    .eq('account_id', args.accountId);
  if (error) throw error;
  console.warn('[aglabs robot] paused', { conversationId: args.conversationId, reason: args.reason });

  try {
    // After the pause: the 9035 trigger clears the reminder when it starts.
    if (robot) {
      const { error: rErr } = await db
        .from('conversations')
        .update({ aglabs_handoff_reminded_at: new Date().toISOString() })
        .eq('id', args.conversationId)
        .eq('account_id', args.accountId);
      if (rErr) throw rErr;
    }
    const { data: contact } = await db
      .from('contacts')
      .select('name,phone')
      .eq('account_id', args.accountId)
      .eq('id', args.contactId)
      .maybeSingle();
    await notifyPause(db, {
      ...args,
      title: robot ? 'Conversa com um robô pausada' : 'Conversa pausada por segurança',
      body: `${args.agentName} parou de responder ${(contact?.name || contact?.phone || 'um contato') as string}: ${WHY[args.reason]}. Se for um cliente, clique em Retomar IA.`,
    });
  } catch (err) {
    console.error('[aglabs robot] notice failed:', err);
  }
}

async function notifyPause(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; contactId: string; handoffUserId: string | null; title: string; body: string }
) {
  const recipients = await handoffRecipients(db, args.accountId, args.handoffUserId);
  if (!recipients.length) return;
  const { error } = await db.from('notifications').insert(
    recipients.map((userId) => ({
      account_id: args.accountId,
      user_id: userId,
      type: 'ai_handoff',
      conversation_id: args.conversationId,
      contact_id: args.contactId,
      actor_user_id: null,
      title: args.title,
      body: args.body,
    }))
  );
  if (error) throw error;
}

/**
 * The reply limit was counted for the life of the conversation: a patient
 * coming back weeks later would one day get silence. After 12 h without a
 * reply of ours the count starts again. Returns the count to use.
 */
export async function freshReplyCount(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; replyCount: number },
  now = Date.now()
): Promise<number> {
  if (args.replyCount <= 0) return 0;
  const { data, error } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', args.conversationId)
    .eq('sender_type', 'bot')
    .gte('created_at', new Date(now - LIMIT_IDLE_MS).toISOString())
    .limit(1);
  if (error) {
    console.error('[aglabs robot] limit check failed (continuing):', error);
    return args.replyCount;
  }
  if ((data ?? []).length) return args.replyCount;
  // Only if no reply was counted meanwhile.
  const { error: upErr } = await db
    .from('conversations')
    .update({ ai_reply_count: 0 })
    .eq('id', args.conversationId)
    .eq('account_id', args.accountId)
    .eq('ai_reply_count', args.replyCount);
  if (upErr) {
    console.error('[aglabs robot] limit reset failed (continuing):', upErr);
    return args.replyCount;
  }
  return 0;
}

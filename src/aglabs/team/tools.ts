// AG LABS: the team assistant's tools (see mcp-tools.ts). Server only.
// Reads answer across the company; the one write sends a single message to a
// single customer, as the attendant, so the attendant sees it in its own
// history and carries on when the customer answers.
import { ATTENDANCE_LABEL, isAttendance } from '@/aglabs/agenda/attendance';
import {
  addDays,
  civilDate,
  civilKey,
  dateInZone,
} from '@/aglabs/agenda/policy';
import { localInstant } from '@/aglabs/agenda/time';
import {
  ToolError,
  freeSlotsListing,
  type Ctx,
} from '@/aglabs/attendant/agenda-tools';
import {
  customerBookings,
  describeInstant,
  zoneOf,
} from '@/aglabs/attendant/bookings';
import { conversationRef, verifyConversationRef } from '@/aglabs/attendant/ref';
import { ROBOT_NOTE } from '@/aglabs/attendant/robot-pause';
import { engineSendText } from '@/lib/flows/meta-send';
import { checkRateLimit } from '@/lib/rate-limit';

const MAX_AGENDA_DAYS = 14;
const MAX_AGENDA_ROWS = 120;
const MAX_TEXT = 1000;
const MAX_FOUND = 5;
/** Sends per company per hour: one by one, never a broadcast. */
const SEND_LIMIT = { limit: 20, windowMs: 60 * 60_000 };
/** The same text to the same conversation this recently counts as already sent. */
const DUPLICATE_WINDOW_MS = 10 * 60_000;

function str(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v && v.length <= max ? v : null;
}

function oneLine(text: string | null | undefined, max: number) {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

async function professionals(ctx: Ctx) {
  const { data, error } = await ctx.db
    .from('aglabs_agenda_professionals')
    .select('id,display_name,scheduling_policy')
    .eq('account_id', ctx.attendant.accountId)
    .eq('active', true)
    .order('display_name')
    .limit(20);
  if (error) throw error;
  return data ?? [];
}

export async function teamAgenda(ctx: Ctx, args: Record<string, unknown>) {
  const pros = await professionals(ctx);
  if (!pros.length)
    throw new ToolError('A Agenda ainda não tem profissional ativo.');
  const zone = zoneOf(pros[0]);
  const today = civilDate(dateInZone(ctx.now, zone)) as number;
  const asked =
    typeof args.data === 'string' && args.data.trim()
      ? civilDate(args.data.trim())
      : today;
  if (asked === null) throw new ToolError('Data inválida. Use AAAA-MM-DD.');
  const days = Math.min(
    MAX_AGENDA_DAYS,
    Math.max(1, Number.isInteger(args.dias) ? (args.dias as number) : 1)
  );
  const from = localInstant(civilKey(asked), '00:00', zone);
  const to = localInstant(civilKey(addDays(asked, days)), '00:00', zone);
  let query = ctx.db
    .from('aglabs_agenda_reservations')
    .select(
      'professional_id,starts_at,ends_at,title,attendance_status,cancelled_at'
    )
    .eq('account_id', ctx.attendant.accountId)
    .eq('kind', 'booking')
    .gte('starts_at', new Date(from).toISOString())
    .lt('starts_at', new Date(to).toISOString())
    .order('starts_at')
    .limit(MAX_AGENDA_ROWS + 1);
  if (args.incluir_cancelados !== true) query = query.is('cancelled_at', null);
  const { data, error } = await query;
  if (error) throw error;
  const rows = data ?? [];
  const range =
    days === 1
      ? civilKey(asked)
      : `${civilKey(asked)} a ${civilKey(addDays(asked, days - 1))}`;
  if (!rows.length) return `Nenhum agendamento em ${range}.`;
  const name = new Map(
    pros.map((p) => [p.id as string, p.display_name as string])
  );
  const many = pros.length > 1;
  const lines = rows.slice(0, MAX_AGENDA_ROWS).map((r) => {
    const status = r.cancelled_at
      ? 'Cancelou'
      : isAttendance(r.attendance_status)
        ? ATTENDANCE_LABEL[r.attendance_status]
        : 'Marcado';
    const who = oneLine(r.title as string | null, 80) || 'sem nome';
    const pro = many
      ? ` · ${name.get(r.professional_id as string) ?? 'profissional'}`
      : '';
    return `- ${describeInstant(Date.parse(r.starts_at as string), zone)} · ${who} · ${status}${pro}`;
  });
  const more =
    rows.length > MAX_AGENDA_ROWS
      ? `\n(Há mais agendamentos; peça um período menor.)`
      : '';
  return (
    [
      `Agendamentos em ${range} (${rows.length > MAX_AGENDA_ROWS ? `${MAX_AGENDA_ROWS}+` : rows.length}):`,
      ...lines,
    ].join('\n') + more
  );
}

export async function teamFreeSlots(ctx: Ctx, args: Record<string, unknown>) {
  return freeSlotsListing(
    ctx,
    { ...args, dias: Number.isInteger(args.dias) ? args.dias : 7 },
    MAX_AGENDA_DAYS
  );
}

type ConversationRow = {
  id: string;
  contact_id: string;
  status: string | null;
  ai_autoreply_disabled: boolean | null;
  aglabs_ai_paused_at: string | null;
  ai_handoff_summary: string | null;
  last_message_at: string | null;
};

function whoAnswers(c: ConversationRow, attendantName: string) {
  if (!c.ai_autoreply_disabled) return `${attendantName} (IA) está atendendo`;
  if ((c.ai_handoff_summary ?? '').startsWith(ROBOT_NOTE))
    return 'pausada: parece um robô';
  return 'com a equipe (a IA está pausada nesta conversa)';
}

function escapeLike(text: string) {
  return text.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export async function teamFindCustomers(
  ctx: Ctx,
  args: Record<string, unknown>
) {
  const term = str(args.busca, 80);
  if (!term || term.length < 3)
    throw new ToolError(
      'Informe pelo menos 3 letras do nome ou números do telefone.'
    );
  const { accountId } = ctx.attendant;
  const digits = term.replace(/\D/g, '');
  const byPhone =
    digits.length >= 4 && digits.length >= term.replace(/[\s()+-]/g, '').length;
  let query = ctx.db
    .from('contacts')
    .select('id,name,phone')
    .eq('account_id', accountId)
    .limit(MAX_FOUND + 1);
  query = byPhone
    ? query.like('phone', `%${escapeLike(digits)}%`)
    : query.ilike('name', `%${escapeLike(term)}%`);
  const { data: contacts, error } = await query;
  if (error) throw error;
  if (!contacts?.length)
    return `Nenhum contato com "${term}". Tente outra parte do nome ou o telefone.`;
  const ids = contacts.slice(0, MAX_FOUND).map((c) => c.id as string);
  const { data: convs, error: convError } = await ctx.db
    .from('conversations')
    .select(
      'id,contact_id,status,ai_autoreply_disabled,aglabs_ai_paused_at,ai_handoff_summary,last_message_at'
    )
    .eq('account_id', accountId)
    .in('contact_id', ids)
    .order('last_message_at', { ascending: false, nullsFirst: false });
  if (convError) throw convError;
  const latest = new Map<string, ConversationRow>();
  for (const c of (convs ?? []) as ConversationRow[])
    if (!latest.has(c.contact_id)) latest.set(c.contact_id, c);
  const blocks = await Promise.all(
    contacts.slice(0, MAX_FOUND).map(async (contact) => {
      const conv = latest.get(contact.id as string);
      const head = `• ${oneLine(contact.name as string | null, 80) || 'Sem nome'} — ${contact.phone ?? 'sem telefone'}`;
      if (!conv) return `${head}\n  Sem conversa no WhatsApp.`;
      const [last, bookings] = await Promise.all([
        ctx.db
          .from('messages')
          .select('sender_type,content_type,content_text,transcript,created_at')
          .eq('conversation_id', conv.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        customerBookings(ctx.db, {
          accountId,
          contactId: contact.id as string,
          now: ctx.now,
        }),
      ]);
      if (last.error) throw last.error;
      const m = last.data;
      const lastLine = m
        ? `${senderLabel(m.sender_type as string, ctx.attendant.name)}, ${when(m.created_at as string)}: "${oneLine(messageText(m), 140)}"`
        : 'nenhuma';
      return [
        head,
        `  Conversa: ${conversationRef(accountId, conv.id)}`,
        `  Atendimento: ${whoAnswers(conv, ctx.attendant.name)}${conv.status === 'closed' ? ' · conversa encerrada' : ''}`,
        `  Última mensagem: ${lastLine}`,
        `  Próximos agendamentos: ${bookings.length ? bookings.join('; ') : 'nenhum ligado a este contato'}`,
      ].join('\n');
    })
  );
  const more =
    contacts.length > MAX_FOUND
      ? '\n(Há mais contatos com essa busca; use o nome completo ou o telefone.)'
      : '';
  return blocks.join('\n') + more;
}

function senderLabel(type: string, attendantName: string) {
  if (type === 'customer') return 'Paciente';
  if (type === 'bot') return `${attendantName} (IA)`;
  return 'Equipe';
}

function messageText(m: {
  content_type?: unknown;
  content_text?: unknown;
  transcript?: unknown;
}) {
  const text =
    (m.content_text as string | null) || (m.transcript as string | null);
  if (text) return text;
  return `[${(m.content_type as string | null) ?? 'mensagem'}]`;
}

function when(iso: string) {
  return new Date(iso).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function conversationOf(ctx: Ctx, ref: unknown) {
  const id = verifyConversationRef(ctx.attendant.accountId, ref);
  if (!id)
    throw new ToolError(
      'Referência de conversa inválida. Use a que equipe_pacientes devolveu.'
    );
  const { data, error } = await ctx.db
    .from('conversations')
    .select(
      'id,contact_id,status,ai_autoreply_disabled,aglabs_ai_paused_at,ai_handoff_summary,last_message_at'
    )
    .eq('account_id', ctx.attendant.accountId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ToolError('Conversa não encontrada.');
  return data as ConversationRow;
}

export async function teamConversation(
  ctx: Ctx,
  args: Record<string, unknown>
) {
  const conv = await conversationOf(ctx, args.conversa);
  const limit = Math.min(
    30,
    Math.max(1, Number.isInteger(args.limite) ? (args.limite as number) : 15)
  );
  const { data, error } = await ctx.db
    .from('messages')
    .select('sender_type,content_type,content_text,transcript,created_at')
    .eq('conversation_id', conv.id)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  const rows = (data ?? []).reverse();
  if (!rows.length) return 'A conversa ainda não tem mensagens.';
  return [
    `Atendimento: ${whoAnswers(conv, ctx.attendant.name)}.`,
    ...rows.map(
      (m) =>
        `[${when(m.created_at as string)}] ${senderLabel(m.sender_type as string, ctx.attendant.name)}: ${oneLine(messageText(m), 500)}`
    ),
  ].join('\n');
}

export async function teamSendThroughAttendant(
  ctx: Ctx,
  args: Record<string, unknown>
) {
  const conv = await conversationOf(ctx, args.conversa);
  const text = typeof args.texto === 'string' ? args.texto.trim() : '';
  if (!text) throw new ToolError('Informe o texto da mensagem.');
  if (text.length > MAX_TEXT)
    throw new ToolError(
      `Mensagem longa demais (máximo ${MAX_TEXT} caracteres).`
    );
  if ((conv.ai_handoff_summary ?? '').startsWith(ROBOT_NOTE))
    throw new ToolError(
      'Esta conversa foi pausada porque o outro lado parece um robô. Não envio por aqui; a equipe confere no Tom CRM.'
    );
  const { accountId } = ctx.attendant;
  const { data: recent, error: recentError } = await ctx.db
    .from('messages')
    .select('id')
    .eq('conversation_id', conv.id)
    .eq('sender_type', 'bot')
    .eq('content_text', text)
    .gte('created_at', new Date(ctx.now - DUPLICATE_WINDOW_MS).toISOString())
    .limit(1);
  if (recentError) throw recentError;
  if (recent?.length)
    return 'Essa mesma mensagem já foi enviada a este paciente há poucos minutos. Não reenviei.';
  const limit = checkRateLimit(`aglabs-team-send:${accountId}`, SEND_LIMIT);
  if (!limit.success)
    throw new ToolError(
      'Limite de envios por hora atingido. Tente mais tarde ou envie pelo Tom CRM.'
    );
  const { data: config, error: configError } = await ctx.db
    .from('whatsapp_config')
    .select('user_id')
    .eq('account_id', accountId)
    .maybeSingle();
  if (configError) throw configError;
  if (!config) throw new ToolError('O WhatsApp da empresa não está conectado.');

  try {
    await engineSendText({
      accountId,
      userId: (config.user_id as string | null) ?? '',
      conversationId: conv.id,
      contactId: conv.contact_id,
      text,
      aiGenerated: true,
    });
  } catch (err) {
    console.error(
      '[aglabs team] send failed',
      err instanceof Error ? err.message : err
    );
    throw new ToolError(
      'Não consegui confirmar o envio. Confira a conversa no Tom CRM antes de tentar de novo, para o paciente não receber duas vezes.'
    );
  }

  const resume = args.retomar_ia !== false;
  let resumed = false;
  if (resume && conv.ai_autoreply_disabled) {
    // Same as "Retomar IA": pause, assignee, reply count and handoff note cleared.
    const { data, error } = await ctx.db
      .from('conversations')
      .update({
        ai_autoreply_disabled: false,
        assigned_agent_id: null,
        ai_reply_count: 0,
        ai_handoff_summary: null,
      })
      .eq('id', conv.id)
      .eq('account_id', accountId)
      .eq('ai_autoreply_disabled', true)
      .select('id')
      .maybeSingle();
    if (error) console.error('[aglabs team] resume failed', error.message);
    resumed = !!data;
  }
  const after = conv.ai_autoreply_disabled
    ? resumed
      ? `A conversa voltou para ${ctx.attendant.name}, que continua quando o paciente responder.`
      : resume
        ? 'A mensagem foi enviada, mas não consegui devolver a conversa para a IA; ela segue com a equipe.'
        : 'A conversa continua com a equipe.'
    : `${ctx.attendant.name} já estava atendendo e continua quando o paciente responder.`;
  return `Mensagem enviada pelo WhatsApp. ${after}`;
}

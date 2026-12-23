// Agenda tools for the managed agent (served over MCP by
// /api/aglabs/mcp). Each call is bound to one conversation through its
// signed reference, so the agent acts only for the customer it is talking
// to, and only inside the professional's working hours.
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { availableSlots, type Interval } from '@/aglabs/agenda/availability';
import {
  addDays,
  civilDate,
  civilKey,
  dateInZone,
  isoDay,
  parsePolicy,
  type SchedulingPolicy,
} from '@/aglabs/agenda/policy';
import { localInstant, localParts } from '@/aglabs/agenda/time';
import { birthDate } from '@/aglabs/agenda/attendance';
import type { Attendant } from './config';
import {
  customerBookings,
  describeInstant as describe,
  linkBookings,
  nameWords,
  openBookings,
  sameName,
  zoneOf,
} from './bookings';
import { verifyRef } from './ref';

const MINUTE = 60_000;
const DAY = 86_400_000;
const MAX_DAYS = 7;
const MAX_SLOTS_PER_DAY = 16;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const weekdays = [
  'segunda',
  'terça',
  'quarta',
  'quinta',
  'sexta',
  'sábado',
  'domingo',
];

export class ToolError extends Error {}

export type Ctx = { db: SupabaseClient; attendant: Attendant; now: number };
type Professional = { id: string; name: string; policy: SchedulingPolicy };
type Booking = {
  id: string;
  professional_id: string;
  starts_at: string;
  ends_at: string;
  title: string | null;
  note: string | null;
  source: string | null;
  attendance_status: string | null;
};

function str(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v && v.length <= max ? v : null;
}

export async function conversation(ctx: Ctx, ref: unknown) {
  const found = verifyRef(ctx.attendant.accountId, ref);
  if (!found)
    throw new ToolError(
      'Referência da conversa inválida. Use a referência enviada no contexto desta conversa.'
    );
  let contactId: string;
  let id: string;
  if ('conversationId' in found) {
    const { data, error } = await ctx.db
      .from('conversations')
      .select('id,contact_id')
      .eq('account_id', ctx.attendant.accountId)
      .eq('id', found.conversationId)
      .maybeSingle();
    if (error) throw error;
    if (!data?.contact_id) throw new ToolError('Conversa não encontrada.');
    id = data.id as string;
    contactId = data.contact_id as string;
  } else {
    // Dashboard test chat: no conversation, the test contact itself.
    id = found.contactId;
    contactId = found.contactId;
  }
  const { data: contact, error } = await ctx.db
    .from('contacts')
    .select('name,phone')
    .eq('account_id', ctx.attendant.accountId)
    .eq('id', contactId)
    .maybeSingle();
  if (error) throw error;
  if (!contact) throw new ToolError('Cliente não encontrado.');
  return {
    id,
    contactId,
    label:
      (contact.name as string | null) ||
      (contact.phone as string | null) ||
      'Cliente',
  };
}

async function professional(ctx: Ctx, wanted: unknown): Promise<Professional> {
  const { data, error } = await ctx.db
    .from('aglabs_agenda_professionals')
    .select('id,display_name,scheduling_policy')
    .eq('account_id', ctx.attendant.accountId)
    .eq('active', true)
    .order('display_name')
    .limit(20);
  if (error) throw error;
  const rows = data ?? [];
  const id = str(wanted, 40);
  const row = id
    ? rows.find((r) => r.id === id)
    : rows.length === 1
      ? rows[0]
      : null;
  if (!row) {
    if (!rows.length)
      throw new ToolError(
        'A Agenda ainda não tem profissional ativo. Passe para a equipe.'
      );
    throw new ToolError(
      `Informe o profissional: ${rows.map((r) => `${r.display_name} (id ${r.id})`).join('; ')}.`
    );
  }
  const policy = parsePolicy(row.scheduling_policy);
  if (!policy || !policy.shifts.length)
    throw new ToolError(
      'O expediente ainda não foi configurado na Agenda. Passe para a equipe.'
    );
  return { id: row.id as string, name: row.display_name as string, policy };
}

/** Opening hours of the professional between two civil days (inclusive). */
export function openingWindows(
  policy: SchedulingPolicy,
  firstDay: number,
  days: number
): Interval[] {
  const windows: Interval[] = [];
  for (let i = 0; i < days; i += 1) {
    const day = addDays(firstDay, i);
    const date = civilKey(day);
    for (const s of policy.shifts) {
      if (s.day !== isoDay(day)) continue;
      const start = localInstant(date, s.opens, policy.timeZone);
      const end =
        s.closes === '24:00'
          ? localInstant(civilKey(addDays(day, 1)), '00:00', policy.timeZone)
          : localInstant(date, s.closes, policy.timeZone);
      if (Number.isFinite(start) && Number.isFinite(end) && start < end)
        windows.push({ start, end });
    }
  }
  return windows;
}

async function busy(
  ctx: Ctx,
  professionalId: string,
  horizon: Interval,
  ignore?: string
) {
  const { data, error } = await ctx.db
    .from('aglabs_agenda_reservations')
    .select('id,starts_at,ends_at')
    .eq('account_id', ctx.attendant.accountId)
    .eq('professional_id', professionalId)
    .is('cancelled_at', null)
    .gt('ends_at', new Date(horizon.start).toISOString())
    .lt('starts_at', new Date(horizon.end).toISOString())
    .limit(1000);
  if (error) throw error;
  return (data ?? [])
    .filter((r) => r.id !== ignore)
    .map((r) => ({
      start: Date.parse(r.starts_at as string),
      end: Date.parse(r.ends_at as string),
    }));
}

function today(ctx: Ctx, timeZone: string) {
  const day = civilDate(dateInZone(ctx.now, timeZone));
  if (day === null) throw new Error('Unsupported current date');
  return day;
}

/** Free start times from firstDay for `days` days, honouring notice and horizon. */
async function freeSlots(
  ctx: Ctx,
  prof: Professional,
  firstDay: number,
  days: number,
  ignore?: string
) {
  const tz = prof.policy.timeZone;
  const lastAllowed = addDays(today(ctx, tz), ctx.attendant.agendaHorizonDays);
  const span = Math.max(0, Math.min(days, (lastAllowed - firstDay) / DAY + 1));
  if (span <= 0) return [];
  const earliest = ctx.now + ctx.attendant.agendaNoticeHours * 60 * MINUTE;
  const horizon = {
    start: localInstant(civilKey(firstDay), '00:00', tz),
    end: localInstant(civilKey(addDays(firstDay, span)), '00:00', tz),
  };
  // Keep the original window as the grid anchor. Trimming its start to the
  // notice deadline would offer e.g. 09:37:42 rather than the 10:00 slot,
  // which cannot be booked back through the minute-precision tool.
  const opening = openingWindows(prof.policy, firstDay, span);
  if (!opening.length) return [];
  return availableSlots({
    horizon,
    opening,
    busy: await busy(ctx, prof.id, horizon, ignore),
    durationMinutes: prof.policy.durationMinutes,
    stepMinutes: prof.policy.stepMinutes,
  }).filter((s) => s.start >= earliest);
}

function parseDay(value: unknown, fallback: number) {
  if (value === undefined || value === null || value === '') return fallback;
  const day = typeof value === 'string' ? civilDate(value.trim()) : null;
  if (day === null)
    throw new ToolError('Data inválida. Use o formato AAAA-MM-DD.');
  return day;
}

function parseStart(prof: Professional, date: unknown, time: unknown) {
  const d = str(date, 10);
  const t = str(time, 5);
  if (
    !d ||
    !t ||
    civilDate(d) === null ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t)
  )
    throw new ToolError('Informe a data (AAAA-MM-DD) e a hora (HH:MM).');
  const start = localInstant(d, t, prof.policy.timeZone);
  if (!Number.isFinite(start)) throw new ToolError('Data ou hora inválida.');
  return { start, day: civilDate(d) as number };
}

/** Deterministic request id: retrying the same booking never duplicates it. */
function requestId(conversationId: string, start: number) {
  const h = createHash('sha256')
    .update(`aglabs-attendant:${conversationId}:${start}`)
    .digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function noticeText(ctx: Ctx) {
  const h = ctx.attendant.agendaNoticeHours;
  return h > 0
    ? ` A antecedência mínima é de ${h} hora${h === 1 ? '' : 's'}.`
    : '';
}

export async function listFreeSlots(ctx: Ctx, args: Record<string, unknown>) {
  await conversation(ctx, args.conversa);
  return freeSlotsListing(ctx, args, MAX_DAYS);
}

/** Free times as text, without a customer: also used by the team's assistant. */
export async function freeSlotsListing(
  ctx: Ctx,
  args: Record<string, unknown>,
  maxDays: number
) {
  const prof = await professional(ctx, args.profissional);
  const tz = prof.policy.timeZone;
  const first = Math.max(parseDay(args.data, today(ctx, tz)), today(ctx, tz));
  const days = Math.min(
    maxDays,
    Math.max(1, Number.isInteger(args.dias) ? (args.dias as number) : 3)
  );
  const slots = await freeSlots(ctx, prof, first, days);
  const byDay = new Map<string, string[]>();
  for (const s of slots) {
    const { date, time } = localParts(s.start, tz);
    const list = byDay.get(date) ?? [];
    if (list.length < MAX_SLOTS_PER_DAY) list.push(time);
    byDay.set(date, list);
  }
  const lastOpen = addDays(today(ctx, tz), ctx.attendant.agendaHorizonDays);
  const [ly, lm, ld] = civilKey(lastOpen).split('-');
  if (first > lastOpen)
    return `A Agenda só está aberta até ${ld}/${lm}/${ly}: datas depois disso ainda não podem ser oferecidas nem marcadas. Anote a preferência e passe para a equipe.`;
  const horizonNote =
    addDays(first, days - 1) > lastOpen
      ? ` A Agenda só está aberta até ${ld}/${lm}/${ly}.`
      : '';
  if (!byDay.size)
    return `Sem horários livres com ${prof.name} entre ${civilKey(first)} e ${civilKey(addDays(first, days - 1))}.${noticeText(ctx)}${horizonNote}${horizonNote ? '' : ' Consulte outros dias.'}`;
  const lines = [...byDay].map(([date, times]) => {
    const day = civilDate(date) as number;
    return `- ${weekdays[isoDay(day) - 1]} ${date}: ${times.join(', ')}`;
  });
  return [
    `Horários livres com ${prof.name} (duração ${prof.policy.durationMinutes} min, fuso ${tz}):`,
    ...lines,
    ...(horizonNote ? [horizonNote.trim()] : []),
  ].join('\n');
}

export async function book(ctx: Ctx, args: Record<string, unknown>) {
  const conv = await conversation(ctx, args.conversa);
  const prof = await professional(ctx, args.profissional);
  const { start, day } = parseStart(prof, args.data, args.hora);
  // A repeated call for a booking that already went through answers the same.
  const { data: already, error: alreadyError } = await ctx.db
    .from('aglabs_agenda_reservations')
    .select('id')
    .eq('account_id', ctx.attendant.accountId)
    .eq('professional_id', prof.id)
    .eq('contact_id', conv.contactId)
    .eq('starts_at', new Date(start).toISOString())
    .is('cancelled_at', null)
    .limit(1)
    .maybeSingle();
  if (alreadyError) throw alreadyError;
  if (already)
    return {
      professionalId: prof.id,
      text: `Já está agendado: ${describe(start, prof.policy.timeZone)} com ${prof.name}. Código do agendamento: ${already.id}`,
    };
  const free = await freeSlots(ctx, prof, day, 1);
  if (!free.some((s) => s.start === start))
    throw new ToolError(
      `Esse horário não está livre.${noticeText(ctx)} Consulte os horários livres e ofereça outro.`
    );
  const note = str(args.observacao, 500);
  const birth = birthDate(args.nascimento, new Date(ctx.now));
  if (birth === undefined)
    throw new ToolError(
      'Data de nascimento inválida. Use AAAA-MM-DD ou deixe em branco.'
    );
  const end = start + prof.policy.durationMinutes * MINUTE;
  const reserve = async (id: string) => {
    const { data, error } = await ctx.db.rpc('aglabs_agenda_book_internal', {
      p_account_id: ctx.attendant.accountId,
      p_professional_id: prof.id,
      p_request_id: id,
      p_starts_at: new Date(start).toISOString(),
      p_ends_at: new Date(end).toISOString(),
      p_contact_id: conv.contactId,
      p_title: (str(args.nome, 120) ?? conv.label).slice(0, 200),
      p_note: [note, `Marcado por ${ctx.attendant.name} pelo WhatsApp.`]
        .filter(Boolean)
        .join('\n'),
    });
    if (error) throw error;
    return data as { status: string; id?: string };
  };
  // Same conversation + time = the same request, so a retried call never
  // books twice. If that earlier booking was later cancelled or moved, the
  // slot was just checked free: book it as a new request.
  let result = await reserve(requestId(conv.id, start));
  if (result.status === 'cancelled' || result.status === 'request_mismatch')
    result = await reserve(randomUUID());
  if (result.status === 'slot_unavailable')
    throw new ToolError(
      'Esse horário acabou de ser ocupado. Consulte os horários livres de novo.'
    );
  if (result.status !== 'reserved' || !result.id)
    throw new ToolError('Não consegui marcar. Passe para a equipe.');
  if (birth) {
    const { error } = await ctx.db
      .from('aglabs_agenda_reservations')
      .update({ birth_date: birth })
      .eq('account_id', ctx.attendant.accountId)
      .eq('id', result.id);
    if (error) throw error;
  }
  return {
    professionalId: prof.id,
    text: `Agendado: ${describe(start, prof.policy.timeZone)} com ${prof.name} (${prof.policy.durationMinutes} min). Código do agendamento: ${result.id}`,
  };
}

async function ownBooking(ctx: Ctx, contactId: string, id: unknown) {
  const bookingId = str(id, 40);
  if (!bookingId || !UUID.test(bookingId))
    throw new ToolError('Informe o código do agendamento.');
  const { data, error } = await ctx.db
    .from('aglabs_agenda_reservations')
    .select(
      'id,professional_id,starts_at,ends_at,title,note,kind,source,attendance_status,cancelled_at'
    )
    .eq('account_id', ctx.attendant.accountId)
    .eq('id', bookingId)
    .eq('contact_id', contactId)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.kind !== 'booking' || data.cancelled_at)
    throw new ToolError('Agendamento não encontrado para este cliente.');
  return data as Booking;
}

function withinNotice(ctx: Ctx, startsAt: string) {
  return (
    Date.parse(startsAt) <
    ctx.now + ctx.attendant.agendaNoticeHours * 60 * MINUTE
  );
}

/**
 * An appointment that came from Google was made in another system, which does
 * not hear about changes made here: moving or cancelling it only on our side
 * would leave the two Agendas disagreeing. The team changes it there.
 */
function refuseExternal(current: Booking) {
  if (current.source === 'google')
    throw new ToolError(
      'Esse agendamento foi feito em outro sistema da empresa e só a equipe pode mudar ou cancelar. Anote o que o cliente prefere e passe para a equipe.'
    );
}

export async function myBookings(ctx: Ctx, args: Record<string, unknown>) {
  const conv = await conversation(ctx, args.conversa);
  const lines = await customerBookings(ctx.db, {
    accountId: ctx.attendant.accountId,
    contactId: conv.contactId,
    now: ctx.now,
  });
  if (!lines.length)
    return 'Nenhum agendamento de hoje em diante está ligado a este cliente. Se ele disser que tem um, use agenda_localizar com o nome completo e o dia.';
  return [
    'Agendamentos deste cliente, de hoje em diante:',
    ...lines.map((l) => `- ${l}`),
  ].join('\n');
}

/**
 * Find the customer's appointment by full name and day when no reminder in
 * the conversation identified it. One exact match or nothing: the answer
 * never says who else is on the Agenda.
 */
export async function findBooking(ctx: Ctx, args: Record<string, unknown>) {
  const conv = await conversation(ctx, args.conversa);
  const name = str(args.nome, 120);
  if (!name || nameWords(name).length < 2)
    throw new ToolError(
      'Informe nome e sobrenome da pessoa atendida. Se ainda não sabe, pergunte uma única vez.'
    );
  const day =
    typeof args.data === 'string' ? civilDate(args.data.trim()) : null;
  if (day === null)
    throw new ToolError('Informe o dia do agendamento (AAAA-MM-DD).');
  const { accountId } = ctx.attendant;
  const mine = () =>
    customerBookings(ctx.db, {
      accountId,
      contactId: conv.contactId,
      now: ctx.now,
    });
  const { open } = await openBookings(ctx.db, accountId, ctx.now);
  const found = open.filter(
    (b) => b.date === civilKey(day) && sameName(name, b.title)
  );
  if (found.length === 1)
    await linkBookings(ctx.db, accountId, conv.contactId, [found[0].id]);
  const lines = await mine();
  const [y, m, d] = civilKey(day).split('-');
  const onDay = lines.filter((l) => l.includes(`${d}/${m}/${y}`));
  if (!onDay.length)
    throw new ToolError(
      'Não localizei um agendamento com esse nome e dia. Não pergunte de novo nem diga que ele não tem horário: agradeça e passe para a equipe conferir.'
    );
  return [
    'Agendamento localizado e ligado a este cliente:',
    ...onDay.map((l) => `- ${l}`),
  ].join('\n');
}

export async function reschedule(ctx: Ctx, args: Record<string, unknown>) {
  const conv = await conversation(ctx, args.conversa);
  const current = await ownBooking(ctx, conv.contactId, args.agendamento);
  refuseExternal(current);
  if (withinNotice(ctx, current.starts_at))
    throw new ToolError(
      `Fora do prazo para remarcar por aqui.${noticeText(ctx)} Passe para a equipe.`
    );
  const prof = await professional(ctx, current.professional_id);
  const { start, day } = parseStart(prof, args.data, args.hora);
  const free = await freeSlots(ctx, prof, day, 1, current.id);
  if (!free.some((s) => s.start === start))
    throw new ToolError(
      `Esse horário não está livre.${noticeText(ctx)} Consulte os horários livres e ofereça outro.`
    );
  const end = start + prof.policy.durationMinutes * MINUTE;
  const { data, error } = await ctx.db.rpc('aglabs_agenda_update_internal', {
    p_account_id: ctx.attendant.accountId,
    p_reservation: current.id,
    p_starts_at: new Date(start).toISOString(),
    p_ends_at: new Date(end).toISOString(),
    p_contact_id: conv.contactId,
    p_title: current.title,
    p_note: [current.note, `Remarcado por ${ctx.attendant.name} pelo WhatsApp.`]
      .filter(Boolean)
      .join('\n')
      .slice(0, 2000),
    p_cancel: false,
  });
  if (error) throw error;
  const status = (data as { status: string }).status;
  if (status === 'slot_unavailable')
    throw new ToolError(
      'Esse horário acabou de ser ocupado. Consulte de novo.'
    );
  if (status !== 'updated')
    throw new ToolError('Não consegui remarcar. Passe para a equipe.');
  return {
    professionalId: prof.id,
    text: `Remarcado para ${describe(start, prof.policy.timeZone)} com ${prof.name}. Código: ${current.id}`,
  };
}

async function setStatus(
  ctx: Ctx,
  id: string,
  status: 'confirmed' | 'present' | 'cancelled'
) {
  const { data, error } = await ctx.db.rpc(
    'aglabs_agenda_set_status_internal',
    {
      p_account_id: ctx.attendant.accountId,
      p_reservation: id,
      p_status: status,
    }
  );
  if (error) throw error;
  return (data as { status: string }).status === 'updated';
}

const ABSENT =
  'A equipe já marcou Ausente nesse agendamento. Passe para a equipe.';

/** The customer confirmed they will attend: status Confirmou. */
export async function confirm(ctx: Ctx, args: Record<string, unknown>) {
  const conv = await conversation(ctx, args.conversa);
  const current = await ownBooking(ctx, conv.contactId, args.agendamento);
  if (Date.parse(current.ends_at) <= ctx.now)
    throw new ToolError('Esse agendamento já passou. Passe para a equipe.');
  // The team already recorded what happened: a late "confirmado" never undoes it.
  if (current.attendance_status === 'absent') throw new ToolError(ABSENT);
  if (current.attendance_status === 'present')
    return {
      professionalId: current.professional_id,
      text: `A chegada já está registrada (status Presente). Código: ${current.id}`,
    };
  if (!(await setStatus(ctx, current.id, 'confirmed')))
    throw new ToolError('Não consegui confirmar. Passe para a equipe.');
  return {
    professionalId: current.professional_id,
    text: `Presença confirmada (status Confirmou). Código: ${current.id}`,
  };
}

/** The customer says they arrived: status Presente, only on the day itself. */
export async function arrive(ctx: Ctx, args: Record<string, unknown>) {
  const conv = await conversation(ctx, args.conversa);
  const current = await ownBooking(ctx, conv.contactId, args.agendamento);
  const { data: prof, error } = await ctx.db
    .from('aglabs_agenda_professionals')
    .select('scheduling_policy')
    .eq('account_id', ctx.attendant.accountId)
    .eq('id', current.professional_id)
    .maybeSingle();
  if (error) throw error;
  const zone = zoneOf(prof);
  if (
    dateInZone(Date.parse(current.starts_at), zone) !==
    dateInZone(ctx.now, zone)
  )
    throw new ToolError(
      `Esse agendamento não é de hoje (${describe(Date.parse(current.starts_at), zone)}). Confira o dia com o cliente ou passe para a equipe.`
    );
  if (current.attendance_status === 'absent') throw new ToolError(ABSENT);
  if (
    current.attendance_status !== 'present' &&
    !(await setStatus(ctx, current.id, 'present'))
  )
    throw new ToolError(
      'Não consegui registrar a chegada. Passe para a equipe.'
    );
  return {
    professionalId: current.professional_id,
    text: `Chegada registrada (status Presente). Código: ${current.id}`,
  };
}

/** Cancel: stays on the Agenda as Cancelou and frees the slot. */
export async function cancel(ctx: Ctx, args: Record<string, unknown>) {
  const conv = await conversation(ctx, args.conversa);
  const current = await ownBooking(ctx, conv.contactId, args.agendamento);
  refuseExternal(current);
  if (withinNotice(ctx, current.starts_at))
    throw new ToolError(
      `Fora do prazo para desmarcar por aqui.${noticeText(ctx)} Passe para a equipe.`
    );
  if (!(await setStatus(ctx, current.id, 'cancelled')))
    throw new ToolError('Não consegui desmarcar. Passe para a equipe.');
  return {
    professionalId: current.professional_id,
    text: 'Agendamento desmarcado (status Cancelou na Agenda).',
  };
}

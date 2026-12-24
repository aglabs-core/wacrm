// Create, reschedule, edit and cancel appointments from the CRM. Changes are
// written atomically in Postgres and then sent to Google when linked.
import { randomUUID } from 'node:crypto';
import { after } from 'next/server';
import { toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  activeProfessional,
  boundedJson,
  hidden,
  json,
  requireAgenda,
  uuid,
} from '@/aglabs/agenda/http';
import { runGoogleSync } from '@/aglabs/agenda/google/sync';
import { birthDate, isAttendance } from '@/aglabs/agenda/attendance';

export const dynamic = 'force-dynamic';

const MAX_SPAN_MS = 24 * 3_600_000;

type Input = {
  professional?: unknown;
  id?: unknown;
  requestId?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  title?: unknown;
  note?: unknown;
  contactId?: unknown;
  birthDate?: unknown;
  status?: unknown;
};

function text(value: unknown, max: number) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length > max) return undefined;
  return trimmed || null;
}

function interval(input: Input) {
  if (typeof input.startsAt !== 'string' || typeof input.endsAt !== 'string')
    return null;
  const start = Date.parse(input.startsAt);
  const end = Date.parse(input.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end)
    return null;
  if (end - start > MAX_SPAN_MS) return null;
  return {
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(end).toISOString(),
  };
}

async function contactOf(accountId: string, value: unknown) {
  if (value === undefined || value === null || value === '')
    return { id: null };
  if (typeof value !== 'string' || !uuid.test(value)) return null;
  const { data, error } = await supabaseAdmin()
    .from('contacts')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', value)
    .maybeSingle();
  if (error) throw error;
  return data ? { id: data.id as string } : null;
}

const statusMessage: Record<string, [number, string]> = {
  slot_unavailable: [409, 'Já existe um agendamento nesse horário.'],
  professional_unavailable: [404, 'Profissional indisponível.'],
  request_mismatch: [
    409,
    'Pedido repetido com dados diferentes. Recarregue a Agenda.',
  ],
  invalid_interval_or_identity: [400, 'Horário inválido.'],
  not_found: [404, 'Agendamento não encontrado.'],
  cancelled: [409, 'Este agendamento já foi cancelado.'],
  invalid_status: [400, 'Status inválido.'],
};

function sync(accountId: string, professionalId: string) {
  after(() =>
    runGoogleSync(supabaseAdmin(), { accountId, professionalId }).catch(
      () => undefined
    )
  );
}

async function saveBirth(accountId: string, id: string, birth: string | null) {
  const { error } = await supabaseAdmin()
    .from('aglabs_agenda_reservations')
    .update({ birth_date: birth })
    .eq('account_id', accountId)
    .eq('id', id);
  if (error) throw error;
}

type PastBooking = {
  title: string | null;
  starts_at: string;
  ends_at: string;
  birth_date: string | null;
  contact: { id: string; name: string | null; phone: string | null } | null;
};

/** What was already booked with a similar title: one per title, most used first. */
async function pastTitles(accountId: string, q: string) {
  const safe = q.replace(/[\\%_,().*"]/g, ' ').trim();
  if (safe.length < 2) return [];
  const { data, error } = await supabaseAdmin()
    .from('aglabs_agenda_reservations')
    .select(
      'title,starts_at,ends_at,birth_date,contact:contacts(id,name,phone)'
    )
    .eq('account_id', accountId)
    .eq('kind', 'booking')
    .ilike('title', `%${safe}%`)
    .order('starts_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  const byTitle = new Map<
    string,
    {
      title: string;
      count: number;
      durationMinutes: number;
      birthDate: string | null;
      contact: PastBooking['contact'];
    }
  >();
  for (const row of (data ?? []) as unknown as PastBooking[]) {
    const title = (row.title ?? '').trim();
    if (!title) continue;
    const key = title.toLocaleLowerCase('pt-BR');
    const found = byTitle.get(key);
    if (found) {
      found.count++;
      found.contact ??= row.contact;
      found.birthDate ??= row.birth_date;
      continue;
    }
    byTitle.set(key, {
      title,
      count: 1,
      durationMinutes: Math.round(
        (Date.parse(row.ends_at) - Date.parse(row.starts_at)) / 60_000
      ),
      birthDate: row.birth_date,
      contact: row.contact,
    });
  }
  const starts = safe.toLocaleLowerCase('pt-BR');
  return [...byTitle.values()]
    .sort(
      (a, b) =>
        Number(b.title.toLocaleLowerCase('pt-BR').startsWith(starts)) -
          Number(a.title.toLocaleLowerCase('pt-BR').startsWith(starts)) ||
        b.count - a.count
    )
    .slice(0, 6);
}

/** Contact search (?contacts=) and past titles (?titles=) for the booking form. */
export async function GET(req: Request) {
  try {
    const ctx = await requireAgenda('agent');
    if (!ctx) return hidden();
    const { accountId } = ctx;
    const params = new URL(req.url).searchParams;
    const titles = params.get('titles');
    if (titles !== null)
      return json({
        titles: await pastTitles(accountId, titles.trim().slice(0, 60)),
      });
    const q = (params.get('contacts') ?? '').trim().slice(0, 60);
    if (q.length < 2) return json({ contacts: [] });
    const safe = q.replace(/[\\%_,().*"]/g, ' ').trim();
    if (safe.length < 2) return json({ contacts: [] });
    const pattern = `%${safe}%`;
    const { data, error } = await supabaseAdmin()
      .from('contacts')
      .select('id,name,phone')
      .eq('account_id', accountId)
      .or(`name.ilike.${pattern},phone.ilike.${pattern}`)
      .order('name')
      .limit(8);
    if (error) throw error;
    return json({ contacts: data ?? [] });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(req: Request) {
  try {
    const ctx = await requireAgenda('agent');
    if (!ctx) return hidden();
    const { accountId } = ctx;
    let input: Input;
    try {
      input = (await boundedJson(req)) as Input;
    } catch {
      return json({ error: 'Pedido inválido.' }, 400);
    }
    const professional = await activeProfessional(
      accountId,
      typeof input.professional === 'string' ? input.professional : null
    );
    if (!professional) return hidden();
    const span = interval(input);
    const title = text(input.title, 200);
    const note = text(input.note, 2000);
    const contact = await contactOf(accountId, input.contactId);
    const requestId =
      typeof input.requestId === 'string' && uuid.test(input.requestId)
        ? input.requestId
        : randomUUID();
    const birth = birthDate(input.birthDate);
    if (
      !span ||
      title === undefined ||
      note === undefined ||
      !contact ||
      birth === undefined
    )
      return json(
        { error: 'Confira o horário e os dados do agendamento.' },
        400
      );
    const { data, error } = await supabaseAdmin().rpc(
      'aglabs_agenda_book_internal',
      {
        p_account_id: accountId,
        p_professional_id: professional.id,
        p_request_id: requestId,
        p_starts_at: span.startsAt,
        p_ends_at: span.endsAt,
        p_contact_id: contact.id,
        p_title: title,
        p_note: note,
      }
    );
    if (error) throw error;
    const result = data as { status: string; id?: string };
    if (result.status !== 'reserved') {
      const [status, message] = statusMessage[result.status] ?? [
        400,
        'Não foi possível agendar.',
      ];
      return json({ error: message, status: result.status }, status);
    }
    if (birth && result.id) await saveBirth(accountId, result.id, birth);
    sync(accountId, professional.id);
    return json({ id: result.id }, 201);
  } catch (error) {
    return toErrorResponse(error);
  }
}

async function change(req: Request, cancel: boolean) {
  try {
    const ctx = await requireAgenda('agent');
    if (!ctx) return hidden();
    const { accountId } = ctx;
    let input: Input;
    try {
      input = (await boundedJson(req)) as Input;
    } catch {
      return json({ error: 'Pedido inválido.' }, 400);
    }
    if (typeof input.id !== 'string' || !uuid.test(input.id))
      return json({ error: 'Pedido inválido.' }, 400);
    const { data: row, error: readError } = await supabaseAdmin()
      .from('aglabs_agenda_reservations')
      .select('professional_id')
      .eq('account_id', accountId)
      .eq('id', input.id)
      .maybeSingle();
    if (readError) throw readError;
    if (!row || !(await activeProfessional(accountId, row.professional_id)))
      return json({ error: 'Agendamento não encontrado.' }, 404);
    const span = cancel ? null : interval(input);
    const title = cancel ? null : text(input.title, 200);
    const note = cancel ? null : text(input.note, 2000);
    const contact = cancel
      ? { id: null }
      : await contactOf(accountId, input.contactId);
    const birth = cancel ? null : birthDate(input.birthDate);
    if (
      !cancel &&
      (!span ||
        title === undefined ||
        note === undefined ||
        !contact ||
        birth === undefined)
    )
      return json(
        { error: 'Confira o horário e os dados do agendamento.' },
        400
      );
    const { data, error } = await supabaseAdmin().rpc(
      'aglabs_agenda_update_internal',
      {
        p_account_id: accountId,
        p_reservation: input.id,
        p_starts_at: span?.startsAt ?? null,
        p_ends_at: span?.endsAt ?? null,
        p_contact_id: contact?.id ?? null,
        p_title: title,
        p_note: note,
        p_cancel: cancel,
      }
    );
    if (error) throw error;
    const result = data as { status: string };
    const ok = cancel
      ? result.status === 'cancelled'
      : result.status === 'updated';
    if (!ok) {
      const [status, message] = statusMessage[result.status] ?? [
        400,
        'Não foi possível salvar.',
      ];
      return json({ error: message, status: result.status }, status);
    }
    if (!cancel) await saveBirth(accountId, input.id, birth ?? null);
    sync(accountId, row.professional_id);
    return json({ status: result.status });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export function PATCH(req: Request) {
  return change(req, false);
}

export function DELETE(req: Request) {
  return change(req, true);
}

/** Change only the status (Marcado, Confirmou, Presente, Ausente, Cancelou). */
export async function PUT(req: Request) {
  try {
    const ctx = await requireAgenda('agent');
    if (!ctx) return hidden();
    const { accountId } = ctx;
    let input: Input;
    try {
      input = (await boundedJson(req)) as Input;
    } catch {
      return json({ error: 'Pedido inválido.' }, 400);
    }
    if (
      typeof input.id !== 'string' ||
      !uuid.test(input.id) ||
      !isAttendance(input.status)
    )
      return json({ error: 'Pedido inválido.' }, 400);
    const { data: row, error: readError } = await supabaseAdmin()
      .from('aglabs_agenda_reservations')
      .select('professional_id')
      .eq('account_id', accountId)
      .eq('id', input.id)
      .maybeSingle();
    if (readError) throw readError;
    if (!row || !(await activeProfessional(accountId, row.professional_id)))
      return json({ error: 'Agendamento não encontrado.' }, 404);
    const { data, error } = await supabaseAdmin().rpc(
      'aglabs_agenda_set_status_internal',
      {
        p_account_id: accountId,
        p_reservation: input.id,
        p_status: input.status,
      }
    );
    if (error) throw error;
    const result = data as { status: string };
    if (result.status !== 'updated') {
      const [status, message] =
        result.status === 'slot_unavailable'
          ? [409, 'O horário já foi ocupado por outro agendamento.']
          : (statusMessage[result.status] ?? [
              400,
              'Não foi possível mudar o status.',
            ]);
      return json({ error: message, status: result.status }, status);
    }
    sync(accountId, row.professional_id);
    return json({ status: input.status });
  } catch (error) {
    return toErrorResponse(error);
  }
}

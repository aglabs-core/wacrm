import { toErrorResponse } from '@/lib/auth/account';
import {
  boundedJson,
  hidden,
  json,
  requireAgenda,
  uuid,
} from '@/aglabs/agenda/http';
import { canEditSettings } from '@/lib/auth/roles';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  addDays,
  civilDate,
  civilKey,
  dateInZone,
  dayBoundary,
  monday,
  parsePolicy,
} from '@/aglabs/agenda/policy';

const DEFAULT_ZONE = 'America/Sao_Paulo'; // unconfigured pilot display only; not booking policy

function activeProfessionals(accountId: string) {
  return supabaseAdmin()
    .from('aglabs_agenda_professionals')
    .select('id,display_name,scheduling_policy')
    .eq('account_id', accountId)
    .eq('active', true)
    .order('display_name')
    .order('id');
}

export async function GET(req: Request) {
  try {
    const ctx = await requireAgenda('agent');
    if (!ctx) return hidden();
    const { accountId, role } = ctx;
    const { searchParams } = new URL(req.url);
    const professional = searchParams.get('professional');
    const day = searchParams.get('week');
    const parsedDay = day === null ? null : civilDate(day);
    if (
      (professional !== null && !uuid.test(professional)) ||
      (day !== null && parsedDay === null)
    ) {
      return json({ error: 'Profissional ou semana inválida.' }, 400);
    }
    const { data, error } = await activeProfessionals(accountId).limit(101);
    if (error) throw error;
    if (data.length > 100)
      return json({ error: 'Limite de profissionais excedido.' }, 422);
    const selected =
      professional === null ? data[0] : data.find((p) => p.id === professional);
    if (!selected) return hidden();
    const policy = parsePolicy(selected.scheduling_policy);
    const timeZone = policy?.timeZone ?? DEFAULT_ZONE;
    const today = civilDate(dateInZone(Date.now(), timeZone));
    if (today === null) throw new Error('Unsupported current date');
    const week = monday(parsedDay ?? today);
    if (
      civilDate(civilKey(week)) === null ||
      civilDate(civilKey(addDays(week, 7))) === null
    ) {
      return json({ error: 'Semana fora do intervalo suportado.' }, 400);
    }
    const start = new Date(dayBoundary(week, timeZone)).toISOString();
    const end = new Date(dayBoundary(addDays(week, 7), timeZone)).toISOString();
    // The week's bookings and the Google status are read together.
    const [result, google] = await Promise.all([
      supabaseAdmin()
        .from('aglabs_agenda_reservations')
        .select(
          'id,starts_at,ends_at,title,note,source,kind,conflict,sync_state,sync_error,attendance_status,birth_date,contact:contacts(id,name,phone)'
        )
        .eq('account_id', accountId)
        .eq('professional_id', selected.id)
        // Cancelled bookings stay on the grid (struck through); removed ones go.
        .or('cancelled_at.is.null,attendance_status.eq.cancelled')
        .gt('ends_at', start)
        .lt('starts_at', end)
        .order('starts_at')
        .limit(501),
      supabaseAdmin()
        .from('aglabs_agenda_google_connections')
        .select('status,calendar_summary')
        .eq('account_id', accountId)
        .eq('professional_id', selected.id)
        .maybeSingle(),
    ]);
    if (result.error) throw result.error;
    if (result.data.length > 500)
      return json({ error: 'Limite de reservas nesta semana excedido.' }, 422);
    if (google.error) throw google.error;
    return json({
      google: google.data
        ? {
            status: google.data.status,
            calendarName: google.data.calendar_summary,
          }
        : { status: 'disconnected' },
      professionals: data.map(({ id, display_name }) => ({
        id,
        name: display_name,
      })),
      selected: selected.id,
      policy,
      timeZone,
      week: civilKey(week),
      today: civilKey(today),
      reservations: result.data,
      canEdit: canEditSettings(role),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PUT(req: Request) {
  try {
    const ctx = await requireAgenda('admin');
    if (!ctx) return hidden();
    const { accountId } = ctx;
    const id = new URL(req.url).searchParams.get('professional');
    if (
      !id ||
      !uuid.test(id) ||
      !/^application\/json(?:\s*;|$)/i.test(
        req.headers.get('content-type') ?? ''
      )
    ) {
      return json({ error: 'Pedido inválido.' }, 400);
    }
    let body: unknown;
    try {
      body = await boundedJson(req);
    } catch {
      return json({ error: 'Configuração inválida.' }, 400);
    }
    const policy = parsePolicy(body);
    if (!policy)
      return json(
        {
          error: 'Revise o fuso, a duração, a grade e os horários sobrepostos.',
        },
        400
      );
    const { data, error } = await supabaseAdmin()
      .from('aglabs_agenda_professionals')
      .update({ scheduling_policy: policy })
      .eq('account_id', accountId)
      .eq('id', id)
      .eq('active', true)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    return data ? json({ policy }) : hidden();
  } catch (error) {
    return toErrorResponse(error);
  }
}

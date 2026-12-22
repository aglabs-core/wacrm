// Google Agenda connection of one professional: status, calendar choice,
// manual sync and disconnect. Tokens never leave the server.
import { after } from 'next/server';
import { toErrorResponse } from '@/lib/auth/account';
import { canEditSettings } from '@/lib/auth/roles';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  activeProfessional,
  firstActiveProfessional,
  boundedJson,
  hidden,
  json,
  requireAgenda,
} from '@/aglabs/agenda/http';
import {
  calendarApi,
  revokeToken,
  GoogleApiError,
} from '@/aglabs/agenda/google/api';
import { googleConfigured } from '@/aglabs/agenda/google/config';
import {
  accessToken,
  detachProfessional,
  queueExistingBookings,
  runGoogleSync,
  type Connection,
} from '@/aglabs/agenda/google/sync';

export const dynamic = 'force-dynamic';

const COLUMNS =
  'account_id,professional_id,status,google_account,calendar_id,calendar_summary,refresh_token,access_token,access_token_expires_at,sync_token,last_synced_at,last_error';

async function load(accountId: string, professionalId: string) {
  const { data, error } = await supabaseAdmin()
    .from('aglabs_agenda_google_connections')
    .select(COLUMNS)
    .eq('account_id', accountId)
    .eq('professional_id', professionalId)
    .maybeSingle();
  if (error) throw error;
  return data as (Connection & Record<string, string | null>) | null;
}

function view(c: Awaited<ReturnType<typeof load>>) {
  if (!c) return { status: 'disconnected' as const };
  return {
    status: c.status,
    googleAccount: c.google_account,
    calendarId: c.calendar_id,
    calendarName: c.calendar_summary,
    lastSyncedAt: c.last_synced_at,
    lastError: c.last_error,
  };
}

async function pending(accountId: string, professionalId: string) {
  const db = supabaseAdmin();
  const count = (state: string) =>
    db
      .from('aglabs_agenda_reservations')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('professional_id', professionalId)
      .eq('sync_state', state);
  const [p, e] = await Promise.all([count('pending'), count('error')]);
  if (p.error) throw p.error;
  if (e.error) throw e.error;
  return { pending: p.count ?? 0, failed: e.count ?? 0 };
}

export async function GET(req: Request) {
  try {
    const ctx = await requireAgenda('agent');
    if (!ctx) return hidden();
    const { accountId, role } = ctx;
    const url = new URL(req.url);
    const asked = url.searchParams.get('professional');
    // Without ?professional=, the one the Agenda opens with (Início's tip).
    const professional =
      asked === null
        ? await firstActiveProfessional(accountId)
        : await activeProfessional(accountId, asked);
    if (!professional) return hidden();
    const c = await load(accountId, professional.id);
    const body: Record<string, unknown> = {
      configured: googleConfigured(),
      canManage: canEditSettings(role),
      connection: view(c),
      queue: c
        ? await pending(accountId, professional.id)
        : { pending: 0, failed: 0 },
    };
    // Calendar list for the admin choosing where to write.
    if (
      url.searchParams.get('calendars') === '1' &&
      canEditSettings(role) &&
      c
    ) {
      try {
        const api = calendarApi(await accessToken(supabaseAdmin(), c));
        body.calendars = (await api.calendars()).map((cal) => ({
          id: cal.id,
          name: cal.summary,
          primary: Boolean(cal.primary),
        }));
      } catch (error) {
        body.calendarsError =
          error instanceof GoogleApiError && error.needsReconnect
            ? 'Acesso ao Google expirou. Reconecte a conta.'
            : 'Não foi possível listar as agendas do Google.';
        body.connection = view(await load(accountId, professional.id));
      }
    }
    return json(body);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(req: Request) {
  try {
    const ctx = await requireAgenda('admin');
    if (!ctx) return hidden();
    const { accountId } = ctx;
    let body: {
      action?: unknown;
      professional?: unknown;
      calendarId?: unknown;
    };
    try {
      body = (await boundedJson(req)) as typeof body;
    } catch {
      return json({ error: 'Pedido inválido.' }, 400);
    }
    const professional = await activeProfessional(
      accountId,
      typeof body.professional === 'string' ? body.professional : null
    );
    if (!professional) return hidden();
    const db = supabaseAdmin();
    const c = await load(accountId, professional.id);
    const only = { accountId, professionalId: professional.id };

    if (body.action === 'select') {
      if (!c || c.status === 'reconnect_required')
        return json({ error: 'Conecte a conta Google novamente.' }, 409);
      if (typeof body.calendarId !== 'string' || body.calendarId.length > 1024)
        return json({ error: 'Agenda inválida.' }, 400);
      // Only calendars the account can write to are accepted.
      const api = calendarApi(await accessToken(db, c));
      const chosen = (await api.calendars()).find(
        (cal) => cal.id === body.calendarId
      );
      if (!chosen)
        return json(
          { error: 'Agenda não encontrada nesta conta Google.' },
          400
        );
      const changed = c.calendar_id !== chosen.id;
      if (changed && c.calendar_id)
        await detachProfessional(db, accountId, professional.id);
      const { error } = await db
        .from('aglabs_agenda_google_connections')
        .update({
          status: 'active',
          calendar_id: chosen.id,
          calendar_summary: chosen.summary.slice(0, 200),
          ...(changed ? { sync_token: null, last_synced_at: null } : {}),
          last_error: null,
          updated_at: new Date().toISOString(),
        })
        .eq('account_id', accountId)
        .eq('professional_id', professional.id);
      if (error) throw error;
      if (changed) await queueExistingBookings(db, accountId, professional.id);
      await runGoogleSync(db, only);
      return json({ connection: view(await load(accountId, professional.id)) });
    }

    if (body.action === 'sync') {
      if (!c || c.status !== 'active')
        return json({ error: 'Agenda Google não ativa.' }, 409);
      // Failed items get a fresh set of attempts when asked explicitly.
      await db
        .from('aglabs_agenda_reservations')
        .update({
          sync_state: 'pending',
          next_sync_at: new Date().toISOString(),
          sync_attempts: 0,
        })
        .eq('account_id', accountId)
        .eq('professional_id', professional.id)
        .eq('sync_state', 'error');
      await runGoogleSync(db, only);
      return json({
        connection: view(await load(accountId, professional.id)),
        queue: await pending(accountId, professional.id),
      });
    }

    if (body.action === 'disconnect') {
      if (!c) return json({ connection: view(null) });
      const token = c.refresh_token;
      await detachProfessional(db, accountId, professional.id);
      const { error } = await db
        .from('aglabs_agenda_google_connections')
        .delete()
        .eq('account_id', accountId)
        .eq('professional_id', professional.id);
      if (error) throw error;
      after(() => revokeToken(decrypt(token)));
      return json({ connection: view(null) });
    }

    return json({ error: 'Ação inválida.' }, 400);
  } catch (error) {
    return toErrorResponse(error);
  }
}

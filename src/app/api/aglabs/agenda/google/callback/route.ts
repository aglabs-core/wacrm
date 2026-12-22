// Google redirects here after consent. The signed state binds the request to
// the same company, user, professional and browser that started it.
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getCurrentAccount } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { encrypt } from '@/lib/whatsapp/encryption';
import {
  activeProfessional,
  agendaEnabled,
  hidden,
} from '@/aglabs/agenda/http';
import { hasAccountModule } from '@/aglabs/modules/account-modules';
import { calendarApi, exchangeCode } from '@/aglabs/agenda/google/api';
import { GOOGLE_SCOPES, siteUrl } from '@/aglabs/agenda/google/config';
import { NONCE_COOKIE, verifyState } from '@/aglabs/agenda/google/state';
import { detachProfessional } from '@/aglabs/agenda/google/sync';

export const dynamic = 'force-dynamic';

function back(req: Request, result: string, professional?: string) {
  const base = siteUrl() ?? new URL(req.url).origin;
  const url = new URL('/agenda', base);
  url.searchParams.set('google', result);
  if (professional) url.searchParams.set('professional', professional);
  const response = NextResponse.redirect(url, 303);
  response.headers.set('Cache-Control', 'private, no-store');
  response.cookies.set(NONCE_COOKIE, '', {
    path: '/api/aglabs/agenda/google',
    maxAge: 0,
  });
  return response;
}

export async function GET(req: Request) {
  if (!agendaEnabled()) return hidden();
  const params = new URL(req.url).searchParams;
  const nonce = (await cookies()).get(NONCE_COOKIE)?.value;
  const state = verifyState(params.get('state'), nonce);
  if (!state) return back(req, 'expired');
  if (params.get('error')) return back(req, 'cancelled', state.professionalId);
  const code = params.get('code');
  if (!code || code.length > 2048)
    return back(req, 'failed', state.professionalId);
  try {
    const ctx = await getCurrentAccount();
    if (
      ctx.userId !== state.userId ||
      ctx.accountId !== state.accountId ||
      !hasMinRole(ctx.role, 'admin') ||
      !(await hasAccountModule(ctx, 'agenda'))
    )
      return back(req, 'expired');
    const professional = await activeProfessional(
      ctx.accountId,
      state.professionalId
    );
    if (!professional) return back(req, 'failed');
    const tokens = await exchangeCode(code);
    // The user can untick permissions on Google's consent screen.
    if (!GOOGLE_SCOPES.every((scope) => tokens.scope.includes(scope)))
      return back(req, 'scopes', professional.id);
    if (!tokens.refreshToken) return back(req, 'failed', professional.id);
    let account: string | null = null;
    try {
      const calendars = await calendarApi(tokens.accessToken).calendars();
      account = calendars.find((c) => c.primary)?.id ?? null;
    } catch {
      // Shown as unknown; the calendar list is loaded again in the panel.
    }
    const db = supabaseAdmin();
    const { data: previous } = await db
      .from('aglabs_agenda_google_connections')
      .select('google_account,calendar_id')
      .eq('account_id', ctx.accountId)
      .eq('professional_id', professional.id)
      .maybeSingle();
    // Reconnecting the same Google account keeps the chosen calendar.
    const keep = Boolean(
      previous?.calendar_id && previous.google_account === account
    );
    if (previous?.calendar_id && !keep)
      await detachProfessional(db, ctx.accountId, professional.id);
    const { error } = await db.from('aglabs_agenda_google_connections').upsert(
      {
        account_id: ctx.accountId,
        professional_id: professional.id,
        status: keep ? 'active' : 'calendar_required',
        google_account: account,
        calendar_id: keep ? previous!.calendar_id : null,
        calendar_summary: keep ? undefined : null,
        refresh_token: encrypt(tokens.refreshToken),
        access_token: encrypt(tokens.accessToken),
        access_token_expires_at: new Date(tokens.expiresAt).toISOString(),
        sync_token: keep ? undefined : null,
        last_error: null,
        connected_by: ctx.userId,
        connected_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'account_id,professional_id' }
    );
    if (error) throw error;
    return back(req, keep ? 'reconnected' : 'connected', professional.id);
  } catch {
    return back(req, 'failed', state.professionalId);
  }
}

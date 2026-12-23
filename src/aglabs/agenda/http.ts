// Shared helpers for the Agenda API routes (server only).
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { type AccountContext, requireRole } from '@/lib/auth/account';
import type { AccountRole } from '@/lib/auth/roles';
import {
  hasAccountModule,
  moduleSwitchedOn,
} from '@/aglabs/modules/account-modules';

export const uuid =
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export function json(body: object, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

/** The server switch (TOMCRM_AGENDA_ENABLED). Routes use requireAgenda. */
export function agendaEnabled() {
  return moduleSwitchedOn('agenda');
}

/**
 * Gate of every Agenda route with a session: switch on, caller's role and
 * the company's grant (aglabs_account_modules). Null means "no Agenda here":
 * answer hidden(), the same 404 a company without the module gets.
 */
export async function requireAgenda(
  min: AccountRole
): Promise<AccountContext | null> {
  if (!agendaEnabled()) return null;
  const ctx = await requireRole(min);
  return (await hasAccountModule(ctx, 'agenda')) ? ctx : null;
}

export function hidden() {
  return json({ error: 'Agenda não habilitada.' }, 404);
}

/** The professional must be active in the caller's company. */
/**
 * The first active professional in the Agenda's own order (name, then id):
 * the one the Agenda opens with. For reads that only need "the"
 * professional, like the Google Agenda tip on Início.
 */
export async function firstActiveProfessional(accountId: string) {
  const { data, error } = await supabaseAdmin()
    .from('aglabs_agenda_professionals')
    .select('id,display_name,scheduling_policy')
    .eq('account_id', accountId)
    .eq('active', true)
    .order('display_name')
    .order('id')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function activeProfessional(accountId: string, id: string | null) {
  if (!id || !uuid.test(id)) return null;
  const { data, error } = await supabaseAdmin()
    .from('aglabs_agenda_professionals')
    .select('id,display_name,scheduling_policy')
    .eq('account_id', accountId)
    .eq('id', id)
    .eq('active', true)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function boundedJson(req: Request, max = 8192) {
  if (
    !/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type') ?? '')
  )
    throw new Error('Unsupported content type');
  if (!req.body) throw new Error('Missing body');
  const reader = req.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let raw = '';
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new Error('Body too large');
      }
      raw += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(raw + decoder.decode()) as unknown;
  } finally {
    reader.releaseLock();
  }
}

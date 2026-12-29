// Two-way sync between Tom CRM reservations and one Google calendar per
// professional. CRM → Google: rows with sync_state = 'pending' (outbox).
// Google → CRM: incremental changes via syncToken. Runs from the cron route
// every minute and right after each CRM change.
import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import { parsePolicy } from '../policy';
import { moduleSwitchedOn } from '@/aglabs/modules/account-modules';
import {
  GoogleApiError,
  calendarApi,
  refreshAccessToken,
  type CalendarApi,
  type GoogleEvent,
} from './api';
import { eventBody, eventIdFor, inbound } from './mapping';

type Fetch = typeof fetch;
export const DEFAULT_ZONE = 'America/Sao_Paulo';
const MAX_ATTEMPTS = 8;

export type Connection = {
  account_id: string;
  professional_id: string;
  status: 'calendar_required' | 'active' | 'reconnect_required';
  calendar_id: string | null;
  refresh_token: string;
  access_token: string | null;
  access_token_expires_at: string | null;
  sync_token: string | null;
};

const CONNECTION_COLUMNS =
  'account_id,professional_id,status,calendar_id,refresh_token,access_token,access_token_expires_at,sync_token';

class ConnectionChangedError extends Error {
  constructor() {
    super('Google connection changed during synchronization');
  }
}

/** The encrypted refresh token identifies this connection, including a new
 * consent for the same Google account. Late work must not overwrite its
 * replacement or mark it disconnected. Calendar choice is part of the scope. */
async function updateConnection(
  db: SupabaseClient,
  c: Connection,
  values: Record<string, unknown>
) {
  let query = db
    .from('aglabs_agenda_google_connections')
    .update(values)
    .eq('account_id', c.account_id)
    .eq('professional_id', c.professional_id)
    .eq('refresh_token', c.refresh_token)
    .eq('status', c.status);
  query =
    c.calendar_id === null
      ? query.is('calendar_id', null)
      : query.eq('calendar_id', c.calendar_id);
  const { data, error } = await query.select('professional_id').maybeSingle();
  if (error) throw error;
  if (!data) throw new ConnectionChangedError();
}

/** Local sync writes share a transaction with the connection check (9037),
 * so a delayed response cannot touch the replacement calendar's rows. */
async function syncWrite(
  db: SupabaseClient,
  c: Connection,
  operation: 'apply' | 'ack' | 'retry' | 'finish',
  payload: Record<string, unknown>
) {
  const { data, error } = await db.rpc('aglabs_agenda_google_sync_current', {
    p_account_id: c.account_id,
    p_professional_id: c.professional_id,
    p_calendar_id: c.calendar_id,
    p_refresh_token: c.refresh_token,
    p_operation: operation,
    p_payload: payload,
  });
  if (error) throw error;
  if (data !== true) throw new ConnectionChangedError();
}

function message(error: unknown) {
  if (error instanceof GoogleApiError) {
    if (error.needsReconnect)
      return 'Acesso ao Google expirou ou foi removido. Reconecte.';
    if (error.status === 403)
      return 'Sem permissão para alterar esta agenda no Google.';
    if (error.status === 429)
      return 'Google limitou as requisições; nova tentativa em breve.';
    return `Google respondeu ${error.status} (${error.reason}).`;
  }
  return 'Falha temporária ao falar com o Google.';
}

async function markReconnect(db: SupabaseClient, c: Connection) {
  await updateConnection(db, c, {
    status: 'reconnect_required',
    access_token: null,
    access_token_expires_at: null,
    last_error: 'Acesso ao Google expirou ou foi removido. Reconecte.',
    updated_at: new Date().toISOString(),
  });
}

/** Valid access token, refreshed and stored encrypted when needed. */
export async function accessToken(
  db: SupabaseClient,
  c: Connection,
  f: Fetch = fetch
) {
  const expires = c.access_token_expires_at
    ? Date.parse(c.access_token_expires_at)
    : 0;
  if (c.access_token && expires > Date.now() + 60_000)
    return decrypt(c.access_token);
  let tokens;
  try {
    tokens = await refreshAccessToken(decrypt(c.refresh_token), f);
  } catch (error) {
    if (error instanceof GoogleApiError && error.needsReconnect)
      await markReconnect(db, c);
    throw error;
  }
  const update: Record<string, string> = {
    access_token: encrypt(tokens.accessToken),
    access_token_expires_at: new Date(tokens.expiresAt).toISOString(),
  };
  if (tokens.refreshToken) update.refresh_token = encrypt(tokens.refreshToken);
  await updateConnection(db, c, update);
  if (update.refresh_token) c.refresh_token = update.refresh_token;
  c.access_token = update.access_token;
  c.access_token_expires_at = update.access_token_expires_at;
  return tokens.accessToken;
}

type PendingRow = {
  id: string;
  starts_at: string;
  ends_at: string;
  cancelled_at: string | null;
  title: string | null;
  note: string | null;
  source: 'crm' | 'google';
  contact_id: string | null;
  google_event_id: string | null;
  sync_attempts: number;
  updated_at: string;
};

async function writeEvent(
  api: CalendarApi,
  calendar: string,
  r: PendingRow,
  db: SupabaseClient
) {
  if (r.cancelled_at) {
    if (r.google_event_id) await api.deleteEvent(calendar, r.google_event_id);
    return null;
  }
  let contact: { name: string | null; phone: string | null } | null = null;
  if (r.contact_id) {
    const { data } = await db
      .from('contacts')
      .select('name,phone')
      .eq('id', r.contact_id)
      .maybeSingle();
    contact = data;
  }
  const body = {
    ...eventBody({ ...r, contact }),
    status: 'confirmed' as const,
  };
  if (r.google_event_id) {
    const patched = await api.patchEvent(calendar, r.google_event_id, body);
    if (patched) return patched;
    if (r.source === 'google') return null; // Deleted on Google meanwhile.
  }
  const id = eventIdFor(r.id);
  try {
    return await api.insertEvent(calendar, { ...body, id });
  } catch (error) {
    // Already created by a previous attempt whose response was lost (or
    // deleted on Google): update it and make it visible again.
    if (error instanceof GoogleApiError && error.status === 409) {
      const patched = await api.patchEvent(calendar, id, body);
      if (patched) return patched;
    }
    throw error;
  }
}

/** Send pending CRM changes. Returns how many were confirmed by Google. */
export async function pushPending(
  db: SupabaseClient,
  c: Connection,
  api: CalendarApi,
  limit = 25
) {
  const { data, error } = await db
    .from('aglabs_agenda_reservations')
    .select(
      'id,starts_at,ends_at,cancelled_at,title,note,source,contact_id,google_event_id,sync_attempts,updated_at'
    )
    .eq('account_id', c.account_id)
    .eq('professional_id', c.professional_id)
    .eq('sync_state', 'pending')
    .lte('next_sync_at', new Date().toISOString())
    .order('next_sync_at')
    .limit(limit);
  if (error) throw error;
  let sent = 0;
  for (const r of (data ?? []) as PendingRow[]) {
    try {
      const event = await writeEvent(api, c.calendar_id!, r, db);
      await syncWrite(db, c, 'ack', {
        id: r.id,
        updated_at: r.updated_at,
        has_event: Boolean(event),
        event_id: event?.id ?? null,
        etag: event?.etag ?? null,
        was_cancelled: Boolean(r.cancelled_at),
      });
      sent += 1;
    } catch (failure) {
      if (failure instanceof ConnectionChangedError) throw failure;
      if (failure instanceof GoogleApiError && failure.needsReconnect) {
        await markReconnect(db, c);
        throw failure;
      }
      const attempts = r.sync_attempts + 1;
      const delayMin = Math.min(60, 2 ** attempts);
      await syncWrite(db, c, 'retry', {
        id: r.id,
        updated_at: r.updated_at,
        attempts,
        state: attempts >= MAX_ATTEMPTS ? 'error' : 'pending',
        next_sync_at: new Date(Date.now() + delayMin * 60_000).toISOString(),
        error: message(failure),
      });
    }
  }
  return sent;
}

async function timeZoneOf(db: SupabaseClient, c: Connection) {
  const { data } = await db
    .from('aglabs_agenda_professionals')
    .select('scheduling_policy')
    .eq('account_id', c.account_id)
    .eq('id', c.professional_id)
    .maybeSingle();
  return parsePolicy(data?.scheduling_policy)?.timeZone ?? DEFAULT_ZONE;
}

async function apply(
  db: SupabaseClient,
  c: Connection,
  event: GoogleEvent,
  tz: string
) {
  const change = inbound(event, tz);
  if (change.action === 'skip') return;
  await syncWrite(db, c, 'apply', {
    event_id: change.eventId,
    etag: change.etag,
    crm_id: change.crmId,
    kind: change.action === 'upsert' ? change.kind : null,
    starts_at: change.action === 'upsert' ? change.startsAt : null,
    ends_at: change.action === 'upsert' ? change.endsAt : null,
    title: change.action === 'upsert' ? change.title : null,
    cancelled: change.action === 'cancel',
  });
}

/** Read Google changes since the last run (or a full window the first time). */
export async function pullChanges(
  db: SupabaseClient,
  c: Connection,
  api: CalendarApi
) {
  const tz = await timeZoneOf(db, c);
  const syncToken = c.sync_token ?? undefined;
  const full = !syncToken;
  const timeMin = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const seen = new Set<string>();
  let pageToken: string | undefined;
  let nextSyncToken: string | undefined;
  for (let page = 0; page < 40; page += 1) {
    let result;
    try {
      result = await api.listEvents(c.calendar_id!, {
        syncToken,
        timeMin,
        pageToken,
      });
    } catch (error) {
      // Expired sync token: start over with a full read.
      if (
        error instanceof GoogleApiError &&
        error.status === 410 &&
        syncToken
      ) {
        await updateConnection(db, c, { sync_token: null });
        return pullChanges(db, { ...c, sync_token: null }, api);
      }
      throw error;
    }
    for (const event of result.items ?? []) {
      if (event.id) seen.add(event.id);
      await apply(db, c, event, tz);
    }
    pageToken = result.nextPageToken;
    nextSyncToken = result.nextSyncToken ?? nextSyncToken;
    if (!pageToken) break;
  }
  if (pageToken) return { complete: false }; // Too many changes: resume next run.
  await syncWrite(db, c, 'finish', {
    sync_token: nextSyncToken ?? null,
    full_time_min: full ? timeMin : null,
    seen: [...seen],
  });
  return { complete: true };
}

export async function syncConnection(
  db: SupabaseClient,
  c: Connection,
  f: Fetch = fetch
) {
  if (c.status !== 'active' || !c.calendar_id) return { skipped: true };
  try {
    const api = calendarApi(await accessToken(db, c, f), f);
    const sent = await pushPending(db, c, api);
    await pullChanges(db, c, api);
    // Appointments typed on Google get the contact with that same full name.
    const { error: linkError } = await db.rpc('aglabs_agenda_link_contacts', { p_account_id: c.account_id });
    if (linkError) console.error('[agenda/google] contact link failed:', linkError.message);
    return { sent };
  } catch (error) {
    if (error instanceof ConnectionChangedError) return { skipped: true };
    if (!(error instanceof GoogleApiError && error.needsReconnect)) {
      try {
        await updateConnection(db, c, { last_error: message(error) });
      } catch (writeError) {
        if (writeError instanceof ConnectionChangedError)
          return { skipped: true };
        throw writeError;
      }
    }
    return { error: message(error) };
  }
}

/** Sync every active connection, or a single professional. */
export async function runGoogleSync(
  db: SupabaseClient,
  only?: { accountId: string; professionalId: string },
  f: Fetch = fetch
) {
  if (!moduleSwitchedOn('agenda')) return { synced: 0, failed: 0 };
  let query = db
    .from('aglabs_agenda_google_connections')
    .select(CONNECTION_COLUMNS)
    .eq('status', 'active')
    .limit(200);
  if (only)
    query = query
      .eq('account_id', only.accountId)
      .eq('professional_id', only.professionalId);
  const { data, error } = await query;
  if (error) throw error;
  const connections = (data ?? []) as Connection[];
  if (!connections.length) return { synced: 0, failed: 0 };
  // A revoked company must stop synchronizing too, even when its Google
  // connection remains stored for a later reactivation. The cron has no
  // session, so it must enforce the grant explicitly like the UI and MCP.
  const grants = await db
    .from('aglabs_account_modules')
    .select('account_id')
    .eq('module_key', 'agenda')
    .in('account_id', [...new Set(connections.map((c) => c.account_id))]);
  if (grants.error) throw grants.error;
  const allowed = new Set(
    (grants.data ?? []).map((g) => g.account_id as string)
  );
  let synced = 0;
  let failed = 0;
  for (const c of connections) {
    if (!allowed.has(c.account_id)) continue;
    const result = await syncConnection(db, c, f);
    if ('error' in result) failed += 1;
    else synced += 1;
  }
  return { synced, failed };
}

/** When a calendar is linked, existing future CRM bookings are sent to it. */
export async function queueExistingBookings(
  db: SupabaseClient,
  accountId: string,
  professionalId: string
) {
  await db
    .from('aglabs_agenda_reservations')
    .update({
      sync_state: 'pending',
      next_sync_at: new Date().toISOString(),
      sync_attempts: 0,
      sync_error: null,
    })
    .eq('account_id', accountId)
    .eq('professional_id', professionalId)
    .eq('source', 'crm')
    .eq('kind', 'booking')
    .is('cancelled_at', null)
    .gt('ends_at', new Date().toISOString());
}

/** Unlink: Google-only rows leave the CRM; CRM bookings stay, unlinked. */
export async function detachProfessional(
  db: SupabaseClient,
  accountId: string,
  professionalId: string
) {
  const rows = () =>
    db
      .from('aglabs_agenda_reservations')
      .update({
        cancelled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('account_id', accountId)
      .eq('professional_id', professionalId);
  await rows().eq('source', 'google').is('cancelled_at', null);
  await db
    .from('aglabs_agenda_reservations')
    .update({
      google_event_id: null,
      google_etag: null,
      sync_state: 'local',
      next_sync_at: null,
      sync_attempts: 0,
      sync_error: null,
    })
    .eq('account_id', accountId)
    .eq('professional_id', professionalId)
    .eq('source', 'crm');
}

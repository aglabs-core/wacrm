// Pure conversions between Tom CRM reservations and Google Calendar events.
import { createHash } from 'node:crypto';
import { addDays, civilDate, dayBoundary } from '../policy';
import type { GoogleEvent, GoogleTime } from './api';

export const CRM_PROPERTY = 'tomcrmReservationId';

/** Deterministic event ID (hex is valid base32hex): a retry after a lost
 * response finds the same event instead of creating a duplicate. */
export function eventIdFor(reservationId: string) {
  return createHash('sha256')
    .update(`tomcrm:v1:${reservationId}`)
    .digest('hex')
    .slice(0, 40);
}

export type OutboundReservation = {
  id: string;
  starts_at: string;
  ends_at: string;
  title: string | null;
  note: string | null;
  source: 'crm' | 'google';
  contact?: { name: string | null; phone: string | null } | null;
};

export function eventBody(r: OutboundReservation): Partial<GoogleEvent> {
  const start = { dateTime: new Date(r.starts_at).toISOString() };
  const end = { dateTime: new Date(r.ends_at).toISOString() };
  // Events created on Google keep their own title/description: only the time
  // is pushed back, so a reschedule in the CRM never rewrites someone's notes.
  if (r.source === 'google') return { start, end };
  const who = r.contact?.name || r.contact?.phone || null;
  const summary = [r.title, who && who !== r.title ? who : null]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 200);
  const description = [
    r.contact?.phone ? `Telefone: ${r.contact.phone}` : null,
    r.note || null,
    'Agendado pelo Tom CRM.',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 4000);
  return {
    summary: summary || 'Agendamento',
    description,
    start,
    end,
    extendedProperties: { private: { [CRM_PROPERTY]: r.id } },
  };
}

export type Inbound =
  | {
      action: 'cancel';
      eventId: string;
      etag: string | null;
      crmId: string | null;
    }
  | {
      action: 'upsert';
      eventId: string;
      etag: string | null;
      crmId: string | null;
      kind: 'booking' | 'block';
      startsAt: string;
      endsAt: string;
      title: string;
    }
  | { action: 'skip' };

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function instant(time: GoogleTime | undefined, timeZone: string) {
  if (time?.dateTime) return Date.parse(time.dateTime);
  const day = time?.date ? civilDate(time.date) : null;
  if (day === null) return NaN;
  // Google's all-day end date is already exclusive.
  return dayBoundary(day, timeZone);
}

/** Window kept in the CRM; anything else is ignored to bound storage. */
export function inWindow(startMs: number, endMs: number, now = Date.now()) {
  return endMs > addDays(now, -31) && startMs < addDays(now, 366);
}

export function inbound(
  event: GoogleEvent,
  timeZone: string,
  now = Date.now()
): Inbound {
  if (!event.id) return { action: 'skip' };
  const raw = event.extendedProperties?.private?.[CRM_PROPERTY];
  const crmId = raw && uuid.test(raw) ? raw.toLowerCase() : null;
  const etag = event.etag ?? null;
  const declined = event.attendees?.some(
    (a) => a.self && a.responseStatus === 'declined'
  );
  // Free time ("Disponível") or a declined invitation does not occupy the agenda.
  if (
    event.status === 'cancelled' ||
    declined ||
    (event.transparency === 'transparent' && !crmId)
  )
    return { action: 'cancel', eventId: event.id, etag, crmId };
  const start = instant(event.start, timeZone);
  const end = instant(event.end, timeZone);
  if (!(start < end)) return { action: 'skip' };
  if (!crmId && !inWindow(start, end, now)) return { action: 'skip' };
  return {
    action: 'upsert',
    eventId: event.id,
    etag,
    crmId,
    kind: event.start?.dateTime ? 'booking' : 'block',
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(end).toISOString(),
    title: (event.summary ?? '').trim().slice(0, 200) || 'Ocupado',
  };
}

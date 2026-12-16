// AG LABS: small client helpers shared by the Agenda grid and page (move by
// drag, Ctrl+Z after a delete or a move).
import { statusOf } from './status-style';
import type { Booking } from './types';

type Result = { ok: true; id?: string } | { ok: false; error: string };

export async function sendReservation(
  method: 'POST' | 'PATCH' | 'PUT',
  body: object
): Promise<Result> {
  try {
    const response = await fetch('/api/aglabs/agenda/reservations', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as {
      error?: string;
      id?: string;
    };
    if (!response.ok)
      return { ok: false, error: data.error ?? 'Não foi possível salvar.' };
    return { ok: true, id: data.id };
  } catch {
    return { ok: false, error: 'Sem conexão. Tente novamente.' };
  }
}

/** Every field the PATCH route needs, keeping what the booking already has. */
export function bookingFields(b: Booking, startsAt: string, endsAt: string) {
  return {
    title: b.title ?? '',
    note: b.note ?? '',
    contactId: b.contact?.id ?? null,
    birthDate: b.birth_date ?? null,
    startsAt,
    endsAt,
  };
}

export function moveBooking(b: Booking, startsAt: string, endsAt: string) {
  return sendReservation('PATCH', {
    id: b.id,
    ...bookingFields(b, startsAt, endsAt),
  });
}

/** Re-create a deleted booking with the same data and status. */
export async function restoreBooking(
  b: Booking,
  professional: string
): Promise<Result> {
  const created = await sendReservation('POST', {
    professional,
    requestId: crypto.randomUUID(),
    ...bookingFields(b, b.starts_at, b.ends_at),
  });
  if (!created.ok || !created.id) return created;
  const status = statusOf(b);
  if (status !== 'scheduled' && status !== 'cancelled')
    await sendReservation('PUT', { id: created.id, status });
  return created;
}

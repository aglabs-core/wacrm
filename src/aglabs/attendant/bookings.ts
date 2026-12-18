// Which appointments belong to the customer the agent is talking to.
//
// Appointments that arrive from Google (made in another system) carry only
// the person's name: no contact, no phone. The agent could not see them, so
// "confirmado" in reply to a reminder changed nothing on the Agenda. The
// link is made from what the TEAM already wrote in this conversation (the
// reminder names the person, the day and the time), never from a guess, so
// the customer is not asked anything. Nothing here is specific to a company
// or to the system that sends the reminder.
import type { SupabaseClient } from '@supabase/supabase-js';
import { ATTENDANCE_LABEL, isAttendance } from '@/aglabs/agenda/attendance';
import { civilDate, dateInZone, isoDay, parsePolicy } from '@/aglabs/agenda/policy';
import { localParts } from '@/aglabs/agenda/time';

const DAY = 86_400_000;
const FALLBACK_ZONE = 'America/Sao_Paulo';
const TEAM_MESSAGES = 40;
const OPEN_BOOKINGS = 1000;
const weekdays = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];
/** Joining words of a name: they identify nobody. */
const PARTICLES = new Set(['da', 'de', 'di', 'do', 'das', 'dos', 'del', 'e']);

/**
 * Words of a name or message, ready to compare: no accents, case, emoji or
 * doubled letters ("JHENNIFER" and "Jheniffer" are the same person typed by
 * two systems).
 */
export function words(text: string | null | undefined): string[] {
  return (text ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/([a-z])\1+/g, '$1')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The words of a person's name that identify them. */
export function nameWords(text: string | null | undefined): string[] {
  return words(text).filter((w) => /^[a-z]{2,}$/.test(w) && !PARTICLES.has(w));
}

export type OpenBooking = { id: string; title: string | null; date: string; time: string };
type Mention = { days: Set<string>; times: Set<string>; words: string[] };

/** Days ("17/12", "17/12/2026") and times ("15:00", "15h", "15h30") in a message. */
export function appointmentMention(text: string): Mention | null {
  const days = new Set<string>();
  const times = new Set<string>();
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g)) {
    const monthDay = `${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    days.add(m[3] ? `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${monthDay}` : monthDay);
  }
  for (const m of text.matchAll(/(?<!\d)([01]?\d|2[0-3])(?::([0-5]\d)|\s?h(?:([0-5]\d))?(?![a-z]))/gi))
    times.add(`${m[1].padStart(2, '0')}:${m[2] ?? m[3] ?? '00'}`);
  return days.size && times.size ? { days, times, words: words(text) } : null;
}

function includesPhrase(text: string[], phrase: string[]) {
  return text.some((_, i) => phrase.every((w, j) => text[i + j] === w));
}

/**
 * Appointments named by the team's messages about a day and time:
 * - the full name of the appointment is written in the message (also finds
 *   one that moved after the reminder, or the next ones); or
 * - it starts exactly on that day and time and the name agrees (first name,
 *   or two parts of it) with the message or with the contact: "seu horário é
 *   22/12 às 17:30" names nobody. The professional's own name does not count.
 */
export function bookingsNamedIn(
  texts: readonly string[],
  open: readonly OpenBooking[],
  professionalNames: readonly string[],
  contactName: string | null = null
): string[] {
  const staff = new Set(professionalNames.flatMap(nameWords));
  const found = new Set<string>();
  for (const text of texts) {
    const mention = appointmentMention(text);
    if (!mention) continue;
    const said = new Set([...mention.words, ...nameWords(contactName)].filter((w) => !staff.has(w)));
    const sameTime: { id: string; name: string }[] = [];
    for (const b of open) {
      const name = nameWords(b.title);
      // Nor does an entry named after the professional: it is in every reminder.
      if (!name.some((w) => !staff.has(w))) continue;
      if (name.length >= 2 && includesPhrase(mention.words.filter((w) => !PARTICLES.has(w)), name)) {
        found.add(b.id);
        continue;
      }
      const day = mention.days.has(b.date) || mention.days.has(b.date.slice(5));
      if (!day || !mention.times.has(b.time)) continue;
      if ((name[0].length >= 3 && said.has(name[0])) || name.filter((w) => w.length >= 3 && said.has(w)).length >= 2)
        sameTime.push({ id: b.id, name: name.join(' ') });
    }
    // Two people with the same first name: not ours to pick.
    if (new Set(sameTime.map((b) => b.name)).size === 1) sameTime.forEach((b) => found.add(b.id));
  }
  return [...found];
}

/** "Maria Souza" and "Maria Aparecida de Souza" agree; a first name alone never does. */
export function sameName(a: string, b: string | null) {
  const [x, y] = [nameWords(a), nameWords(b)];
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 2 && short[0] === long[0] && short.every((w) => long.includes(w));
}

type ProfessionalRow = { id: string; display_name: string; scheduling_policy: unknown };
export const zoneOf = (p: { scheduling_policy?: unknown } | null | undefined) =>
  parsePolicy(p?.scheduling_policy)?.timeZone ?? FALLBACK_ZONE;

async function professionals(db: SupabaseClient, accountId: string) {
  const { data, error } = await db
    .from('aglabs_agenda_professionals')
    .select('id,display_name,scheduling_policy')
    .eq('account_id', accountId);
  if (error) throw error;
  return new Map(((data ?? []) as ProfessionalRow[]).map((p) => [p.id, p]));
}

/** Appointments from today on that nobody linked to a contact yet. */
export async function openBookings(db: SupabaseClient, accountId: string, now: number) {
  const pros = await professionals(db, accountId);
  const { data, error } = await db
    .from('aglabs_agenda_reservations')
    .select('id,title,starts_at,professional_id')
    .eq('account_id', accountId)
    .eq('kind', 'booking')
    .is('contact_id', null)
    .is('cancelled_at', null)
    .gt('starts_at', new Date(now - DAY).toISOString())
    .order('starts_at')
    .limit(OPEN_BOOKINGS);
  if (error) throw error;
  const open = (data ?? []).flatMap((r) => {
    const zone = zoneOf(pros.get(r.professional_id as string));
    const { date, time } = localParts(Date.parse(r.starts_at as string), zone);
    return date >= dateInZone(now, zone) ? [{ id: r.id as string, title: r.title as string | null, date, time }] : [];
  });
  return { open, names: [...pros.values()].map((p) => p.display_name) };
}

/** Link appointments to the contact; one already linked is never taken over. */
export async function linkBookings(db: SupabaseClient, accountId: string, contactId: string, ids: readonly string[]) {
  if (!ids.length) return 0;
  const { data, error } = await db
    .from('aglabs_agenda_reservations')
    .update({ contact_id: contactId })
    .eq('account_id', accountId)
    .in('id', [...ids])
    .is('contact_id', null)
    .select('id');
  if (error) throw error;
  return data?.length ?? 0;
}

/** Link what the team's reminders in this conversation already identify. */
export async function linkFromTeamMessages(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; contactId: string; now: number }
) {
  // Only people from the team and their system ('agent'): what the customer
  // claims, or what the agent itself wrote, proves nothing.
  const { data, error } = await db
    .from('messages')
    .select('content_text')
    .eq('conversation_id', args.conversationId)
    .eq('sender_type', 'agent')
    .order('created_at', { ascending: false })
    .limit(TEAM_MESSAGES);
  if (error) throw error;
  const texts = (data ?? []).map((m) => (m.content_text as string | null) ?? '').filter(appointmentMention);
  if (!texts.length) return 0;
  const [{ open, names }, contact] = await Promise.all([
    openBookings(db, args.accountId, args.now),
    db.from('contacts').select('name').eq('account_id', args.accountId).eq('id', args.contactId).maybeSingle(),
  ]);
  if (contact.error) throw contact.error;
  if (!contact.data) return 0; // Not a contact of this company.
  const ids = bookingsNamedIn(texts, open, names, contact.data.name as string | null);
  return linkBookings(db, args.accountId, args.contactId, ids);
}

export function describeInstant(ms: number, timeZone: string) {
  const { date, time } = localParts(ms, timeZone);
  const day = civilDate(date);
  const weekday = day === null ? '' : `${weekdays[isoDay(day) - 1]}, `;
  return `${weekday}${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)} às ${time}`;
}

/** The customer's appointments from today on (today's too, even if they already started). */
export async function customerBookings(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; now: number }
): Promise<string[]> {
  const { data, error } = await db
    .from('aglabs_agenda_reservations')
    .select('id,professional_id,starts_at,title,attendance_status')
    .eq('account_id', args.accountId)
    .eq('contact_id', args.contactId)
    .eq('kind', 'booking')
    .is('cancelled_at', null)
    .gt('starts_at', new Date(args.now - DAY).toISOString())
    .order('starts_at')
    .limit(20);
  if (error) throw error;
  if (!data?.length) return [];
  const pros = await professionals(db, args.accountId);
  return data
    .flatMap((r) => {
      const p = pros.get(r.professional_id as string);
      const zone = zoneOf(p);
      const start = Date.parse(r.starts_at as string);
      if (dateInZone(start, zone) < dateInZone(args.now, zone)) return [];
      const status = isAttendance(r.attendance_status) ? ATTENDANCE_LABEL[r.attendance_status] : 'Marcado';
      // One line, whatever the other system wrote in the title.
      const title = ((r.title as string | null) ?? '').replace(/[\s`"<>[\]{}]+/g, ' ').trim().slice(0, 80);
      return [
        `${describeInstant(start, zone)} com ${p?.display_name ?? 'profissional'}${title ? ` · em nome de ${title}` : ''} · ${status} (código ${r.id})`,
      ];
    })
    .slice(0, 10);
}

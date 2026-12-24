// Wall-clock ↔ instant conversion in a professional's IANA time zone.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Local date (YYYY-MM-DD) and time (HH:MM) of an instant. */
export function localParts(ms: number, timeZone: string) {
  const parts = formatter(timeZone).formatToParts(ms);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

function offset(ms: number, timeZone: string) {
  const { date, time } = localParts(ms, timeZone);
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  return asUtc - Math.floor(ms / 60_000) * 60_000;
}

/** Instant for a local date and HH:MM. In a DST gap the later offset is used. */
export function localInstant(date: string, time: string, timeZone: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
  )
    return NaN;
  const wall = Date.parse(`${date}T${time}:00Z`);
  if (!Number.isFinite(wall)) return NaN;
  let guess = wall - offset(wall, timeZone);
  const second = wall - offset(guess, timeZone);
  if (second !== guess) guess = second;
  return guess;
}

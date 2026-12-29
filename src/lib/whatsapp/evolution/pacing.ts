// AG LABS: pacing rules for the Evolution broadcast queue (issue #10).
// Pure functions, safe to import from client components.

export interface BroadcastPacing {
  minDelayS: number;
  maxDelayS: number;
  dailyLimit: number;
  /** Brasília hours: sends from startHour (inclusive) to endHour (exclusive). */
  startHour: number;
  endHour: number;
}

export const DEFAULT_PACING: BroadcastPacing = {
  minDelayS: 45,
  maxDelayS: 150,
  dailyLimit: 40,
  startHour: 8,
  endHour: 20,
};

export const PACING_COLUMNS =
  'aglabs_broadcast_min_delay_s, aglabs_broadcast_max_delay_s, aglabs_broadcast_daily_limit, aglabs_broadcast_start_hour, aglabs_broadcast_end_hour';

/** Limits of the settings screen; same as the CHECK in migration 9051. */
export const PACING_LIMITS = { minDelayS: 30, minSpreadS: 30, maxDelayS: 600, dailyLimit: 100 };
/** People who never wrote to the company: the main reason numbers get restricted. */
export const FIRST_CONTACT_DAILY_LIMIT = 10;
/** After this many messages in the day, a longer break. */
export const BREAK_EVERY = 10;
const BREAK_MIN_MS = 10 * 60 * 1000;
const BREAK_MAX_MS = 20 * 60 * 1000;

/** How long to wait before checking again once the daily cap is hit. */
export const DAILY_LIMIT_RETRY_MS = 30 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Brasília is UTC-3 all year (no daylight saving since 2019). */
const BRASILIA_MS = 3 * HOUR_MS;

export function pacingFromConfig(config: Record<string, unknown> | null): BroadcastPacing {
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
  const minDelayS = num(config?.aglabs_broadcast_min_delay_s, DEFAULT_PACING.minDelayS);
  const start = config?.aglabs_broadcast_start_hour;
  const end = config?.aglabs_broadcast_end_hour;
  const hours = typeof start === 'number' && typeof end === 'number' && start >= 0 && start < end && end <= 24;
  return {
    minDelayS,
    maxDelayS: Math.max(minDelayS, num(config?.aglabs_broadcast_max_delay_s, DEFAULT_PACING.maxDelayS)),
    dailyLimit: num(config?.aglabs_broadcast_daily_limit, DEFAULT_PACING.dailyLimit),
    startHour: hours ? start : DEFAULT_PACING.startHour,
    endHour: hours ? end : DEFAULT_PACING.endHour,
  };
}

/** Random pause before the next message, in ms; a long one every BREAK_EVERY. */
export function nextDelayMs(pacing: BroadcastPacing, random: () => number = Math.random, sentToday = 0): number {
  if (sentToday > 0 && sentToday % BREAK_EVERY === 0) {
    return Math.round(BREAK_MIN_MS + random() * (BREAK_MAX_MS - BREAK_MIN_MS));
  }
  const span = pacing.maxDelayS - pacing.minDelayS;
  return Math.round((pacing.minDelayS + random() * span) * 1000);
}

/** The same moment when it is inside the sending hours, or the next opening. */
export function nextAllowedAt(at: number, pacing: BroadcastPacing): number {
  const midnight = Math.floor((at - BRASILIA_MS) / DAY_MS) * DAY_MS + BRASILIA_MS;
  if (at < midnight + pacing.startHour * HOUR_MS) return midnight + pacing.startHour * HOUR_MS;
  if (at < midnight + pacing.endHour * HOUR_MS) return at;
  return midnight + DAY_MS + pacing.startHour * HOUR_MS;
}

/** Average seconds per message, breaks included. */
function averageS(pacing: BroadcastPacing): number {
  return (pacing.minDelayS + pacing.maxDelayS) / 2 + (BREAK_MIN_MS + BREAK_MAX_MS) / 2000 / BREAK_EVERY;
}

/** Rough time a queue of `count` messages takes, ignoring cap and hours. */
export function estimateQueueMinutes(count: number, pacing: BroadcastPacing = DEFAULT_PACING): number {
  const avgS = averageS(pacing);
  return Math.ceil((Math.max(0, count - 1) * avgS) / 60);
}

/** Days needed under the daily cap and the sending hours. */
export function estimateQueueDays(count: number, pacing: BroadcastPacing = DEFAULT_PACING): number {
  const avgS = averageS(pacing);
  const fitsInHours = Math.floor(((pacing.endHour - pacing.startHour) * 3600) / avgS);
  return Math.ceil(count / Math.max(1, Math.min(pacing.dailyLimit, fitsInHours)));
}

/** How long the campaign takes, in words for the person. */
export function etaText(count: number, pacing: BroadcastPacing): string {
  const days = estimateQueueDays(count, pacing);
  if (days > 1) return `até ${pacing.dailyLimit} por dia: cerca de ${days} dias`;
  const minutes = estimateQueueMinutes(count, pacing);
  return minutes < 2 ? 'cerca de 1 minuto' : minutes < 90 ? `cerca de ${minutes} minutos` : `cerca de ${Math.round(minutes / 60)} horas`;
}

/** "31/12 às 09:00", in Brasília time. */
export function whenText(at: number): string {
  const d = new Date(at - BRASILIA_MS);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)} às ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** "2026-12-31T09:00" typed in Brasília time, as an instant. */
export function brasiliaInstant(local: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const at = Date.parse(`${local}:00-03:00`);
  return Number.isFinite(at) ? at : null;
}

const MAX_AHEAD_MS = 180 * DAY_MS;

/** Why a time can't be used to schedule, or null when it can. */
export function scheduleProblem(at: number | null, now: number, pacing: BroadcastPacing): string | null {
  if (at === null) return 'Escolha a data e a hora.';
  if (at < now + 60_000) return 'Escolha um horário no futuro.';
  if (at > now + MAX_AHEAD_MS) return 'Escolha uma data nos próximos 6 meses.';
  if (nextAllowedAt(at, pacing) !== at)
    return `As campanhas saem das ${pacing.startHour}h às ${pacing.endHour}h. Escolha um horário nesse intervalo.`;
  return null;
}

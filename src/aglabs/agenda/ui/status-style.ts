// AG LABS: card colours by appointment status, shared by the desktop week
// grid, the phone day view and the booking sheet. Soft fills with a strong
// left border work in both themes.
import type { Attendance } from '@/aglabs/agenda/attendance';
import type { Booking } from './types';

/** Border and text colour of each status. */
export const STATUS_EDGE: Record<Attendance, string> = {
  scheduled: 'border-slate-400 text-foreground dark:border-slate-500',
  confirmed: 'border-blue-500 text-blue-950 dark:text-blue-50',
  present: 'border-emerald-500 text-emerald-950 dark:text-emerald-50',
  absent: 'border-amber-400 text-amber-950 dark:text-amber-50',
  cancelled: 'border-red-500 text-red-900 dark:text-red-200',
};

/** Soft fill of each status (translucent: lay it over an opaque surface). */
export const STATUS_FILL: Record<Attendance, string> = {
  scheduled: 'bg-slate-500/12',
  confirmed: 'bg-blue-500/15',
  present: 'bg-emerald-500/15',
  absent: 'bg-amber-400/20',
  cancelled: 'bg-red-500/12',
};

export const STATUS_TONE = Object.fromEntries(
  Object.keys(STATUS_EDGE).map((k) => [
    k,
    `${STATUS_EDGE[k as Attendance]} ${STATUS_FILL[k as Attendance]}`,
  ])
) as Record<Attendance, string>;

/** Solid dot of each status, for the menu and the legend. */
export const STATUS_DOT: Record<Attendance, string> = {
  scheduled: 'bg-slate-400',
  confirmed: 'bg-blue-500',
  present: 'bg-emerald-500',
  absent: 'bg-amber-400',
  cancelled: 'bg-red-500',
};

export function statusOf(booking: Booking): Attendance {
  return booking.attendance_status ?? 'scheduled';
}

export function bookingTone(booking: Booking) {
  return STATUS_TONE[statusOf(booking)];
}

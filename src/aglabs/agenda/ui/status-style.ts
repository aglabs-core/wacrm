// AG LABS: card colours by appointment status, shared by the desktop week
// grid, the phone day view and the booking sheet. Soft fills with a strong
// left border work in both themes.
import type { Attendance } from '@/aglabs/agenda/attendance';
import type { Booking } from './types';

export const STATUS_TONE: Record<Attendance, string> = {
  scheduled: 'border-slate-400 bg-slate-500/12 text-foreground dark:border-slate-500',
  confirmed: 'border-blue-500 bg-blue-500/15 text-blue-950 dark:text-blue-50',
  present: 'border-emerald-500 bg-emerald-500/15 text-emerald-950 dark:text-emerald-50',
  absent: 'border-amber-400 bg-amber-400/20 text-amber-950 dark:text-amber-50',
  cancelled: 'border-red-500 bg-red-500/12 text-red-900 dark:text-red-200',
};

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

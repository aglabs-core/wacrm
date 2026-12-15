'use client';

// AG LABS: desktop week of the Agenda as one time grid (hours down the
// side, days across), like a calendar app. Cards are compact so the full
// name fits, and their colour follows the appointment status.
import { useEffect, useMemo, useState } from 'react';
import { ATTENDANCE, ATTENDANCE_LABEL } from '@/aglabs/agenda/attendance';
import {
  addDays,
  civilKey,
  dayBoundary,
  isoDay,
  type SchedulingPolicy,
} from '@/aglabs/agenda/policy';
import { label, minutesOf, place, StatusIcon } from '@/aglabs/agenda/ui/mobile-day';
import { bookingTone, STATUS_DOT, statusOf } from '@/aglabs/agenda/ui/status-style';
import type { Booking } from '@/aglabs/agenda/ui/types';

const HALF = 30; // px per 30 minutes: two lines of 11px text
const HOUR = HALF * 2;
const TIME_COL = 'w-14';
const shortDays = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
const dayMonth = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });

type Timed = { booking: Booking; from: number; to: number };

export function WeekGrid({
  start,
  today,
  timeZone,
  policy,
  reservations,
  onOpen,
  onNew,
}: {
  start: number;
  today: string;
  timeZone: string;
  policy: SchedulingPolicy | null;
  reservations: Booking[];
  onOpen: (booking: Booking) => void;
  onNew: (date: string, time?: string) => void;
}) {
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(start, i)), [start]);
  const { columns, from, to } = useMemo(() => {
    const columns = days.map((day) => {
      const lo = dayBoundary(day, timeZone);
      const hi = dayBoundary(addDays(day, 1), timeZone);
      const allDay: Booking[] = [];
      const timed: Timed[] = [];
      for (const b of reservations) {
        const s = Date.parse(b.starts_at);
        const e = Date.parse(b.ends_at);
        if (!(s < hi && e > lo)) continue;
        if (b.kind === 'block' || (s <= lo && e >= hi)) allDay.push(b);
        else
          timed.push({
            booking: b,
            from: Math.max(0, Math.round((s - lo) / 60_000)),
            to: Math.min(Math.round((hi - lo) / 60_000), Math.round((e - lo) / 60_000)),
          });
      }
      const shifts = (policy?.shifts ?? [])
        .filter((s) => s.day === isoDay(day))
        .map((s) => [minutesOf(s.opens), minutesOf(s.closes)] as const);
      return { day, allDay, placed: place(timed), shifts };
    });
    const bounds = [
      ...(policy?.shifts ?? []).flatMap((s) => [minutesOf(s.opens), minutesOf(s.closes)]),
      ...columns.flatMap((c) => c.placed.flatMap((p) => [p.from, p.to])),
    ];
    let from = bounds.length ? Math.min(...bounds) : 8 * 60;
    let to = bounds.length ? Math.max(...bounds) : 18 * 60;
    from = Math.floor(from / 60) * 60;
    to = Math.min(24 * 60, Math.ceil(to / 60) * 60);
    if (to - from < 6 * 60) to = Math.min(24 * 60, from + 6 * 60);
    return { columns, from, to };
  }, [days, policy, reservations, timeZone]);

  const todayIndex = days.findIndex((d) => civilKey(d) === today);
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (todayIndex < 0) return;
    const day = days[todayIndex];
    const tick = () => setNow(Math.round((Date.now() - dayBoundary(day, timeZone)) / 60_000));
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [days, todayIndex, timeZone]);

  const step = policy?.stepMinutes ?? 30;
  const halves = Array.from({ length: (to - from) / 30 }, (_, i) => from + i * 30);
  const y = (m: number) => ((m - from) / 60) * HOUR;
  const hasAllDay = columns.some((c) => c.allDay.length > 0);

  return (
    <section aria-label="Semana" className="hidden overflow-hidden rounded-xl border border-border bg-card md:block">
      {/* Day header */}
      <div className="flex border-b border-border">
        <div className={`${TIME_COL} shrink-0`} />
        {columns.map(({ day }, i) => {
          const isToday = i === todayIndex;
          return (
            <div
              key={day}
              aria-current={isToday ? 'date' : undefined}
              className="flex min-w-0 flex-1 items-center justify-center gap-1.5 border-l border-border py-1.5 text-xs"
            >
              <span className={isToday ? 'font-semibold text-primary' : 'text-muted-foreground'}>{shortDays[i]}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 tabular-nums ${
                  isToday ? 'bg-primary font-semibold text-primary-foreground' : 'font-medium text-foreground'
                }`}
              >
                {dayMonth.format(day)}
              </span>
            </div>
          );
        })}
      </div>
      {hasAllDay && (
        <div className="flex border-b border-border">
          <span className={`${TIME_COL} shrink-0 px-1 py-1 text-center text-[10px] leading-tight text-muted-foreground uppercase`}>
            Dia todo
          </span>
          {columns.map(({ day, allDay }) => (
            <div key={day} className="flex min-w-0 flex-1 flex-col gap-0.5 border-l border-border p-0.5">
              {allDay.map((b) => (
                <p key={b.id} className="truncate rounded border-l-2 border-muted-foreground/40 bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                  {b.title ?? 'Ocupado'}
                </p>
              ))}
            </div>
          ))}
        </div>
      )}
      {/* Time grid */}
      <div className="relative flex" style={{ height: halves.length * HALF }}>
        <div className={`${TIME_COL} relative shrink-0`}>
          {halves.map((m) =>
            m % 60 === 0 ? (
              <span
                key={m}
                className="absolute inset-x-0 pt-1 text-center text-xs font-semibold text-foreground/80 tabular-nums"
                style={{ top: y(m) }}
              >
                {label(m)}
              </span>
            ) : null
          )}
        </div>
        {columns.map(({ day, placed, shifts }, i) => {
          const date = civilKey(day);
          return (
            <div key={day} className={`relative min-w-0 flex-1 border-l border-border ${policy ? 'bg-muted/40' : ''}`}>
              {shifts.map(([o, c]) => (
                <div
                  key={o}
                  aria-hidden="true"
                  className="absolute inset-x-0 bg-card"
                  style={{ top: y(Math.max(o, from)), height: y(Math.min(c, to)) - y(Math.max(o, from)) }}
                />
              ))}
              {halves.map((m) => (
                <button
                  key={m}
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  title={`Agendar ${label(m)}`}
                  className={`absolute inset-x-0 hover:bg-primary/5 ${
                    m % 60 === 0 ? 'border-t border-border' : 'border-t border-dashed border-border/60'
                  }`}
                  style={{ top: y(m), height: HALF }}
                  onClick={() => onNew(date, label(Math.floor(m / step) * step))}
                />
              ))}
              {placed.map(({ booking, from: s, to: e, column, columns: lanes }) => {
                const name = booking.contact?.name || booking.title || 'Agendamento';
                const status = statusOf(booking);
                const height = Math.max(HALF - 2, y(e) - y(s) - 2);
                const struck = status === 'cancelled' ? 'line-through decoration-1' : '';
                return (
                  <button
                    key={booking.id}
                    type="button"
                    onClick={() => onOpen(booking)}
                    title={`${name} · ${label(s)}–${label(e)} · ${ATTENDANCE_LABEL[status]}`}
                    className={`absolute z-[1] overflow-hidden rounded-md border-l-[3px] px-1.5 py-0.5 text-left leading-[13px] transition-[filter] hover:brightness-95 dark:hover:brightness-125 ${bookingTone(booking)}`}
                    style={{
                      top: y(s) + 1,
                      height,
                      left: `calc(${(column / lanes) * 100}% + 2px)`,
                      width: `calc(${100 / lanes}% - 4px)`,
                    }}
                  >
                    <span className="flex items-center justify-between gap-1">
                      <span className={`truncate text-[11px] font-semibold ${struck}`}>{name}</span>
                      <StatusIcon booking={booking} />
                    </span>
                    <span className={`block truncate text-[10px] opacity-75 tabular-nums ${struck}`}>
                      {label(s)} – {label(e)}
                      {booking.title && booking.contact?.name ? ` · ${booking.title}` : ''}
                    </span>
                  </button>
                );
              })}
              {i === todayIndex && now !== null && now >= from && now <= to && (
                <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 z-[2]" style={{ top: y(now) }}>
                  <span className="absolute -top-[4px] -left-[4px] size-2 rounded-full bg-red-500" />
                  <div className="border-t-2 border-red-500" />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
        {ATTENDANCE.map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={`size-2 rounded-full ${STATUS_DOT[s]}`} />
            {ATTENDANCE_LABEL[s]}
          </span>
        ))}
      </div>
    </section>
  );
}

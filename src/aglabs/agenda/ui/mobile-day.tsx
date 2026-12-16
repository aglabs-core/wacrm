'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Plus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  addDays,
  civilDate,
  civilKey,
  dayBoundary,
  isoDay,
  type SchedulingPolicy,
} from '@/aglabs/agenda/policy';
import type { Booking } from '@/aglabs/agenda/ui/types';
import { bookingTone, statusOf } from '@/aglabs/agenda/ui/status-style';

// Phone layout of the Agenda: week strip, one day as a time grid and a
// floating button to book. The desktop uses the week grid (week-grid.tsx).

const HOUR = 96; // px per hour: a 30 min booking shows name and time
const shortDays = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB', 'DOM'];
const longDays = [
  'segunda',
  'terça',
  'quarta',
  'quinta',
  'sexta',
  'sábado',
  'domingo',
];
const monthName = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  timeZone: 'UTC',
});
const dayNumber = new Intl.DateTimeFormat('pt-BR', {
  day: 'numeric',
  timeZone: 'UTC',
});

export function minutesOf(value: string) {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}
export function label(minutes: number) {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export type Placed = {
  booking: Booking;
  from: number;
  to: number;
  column: number;
  columns: number;
};

/** Side-by-side columns for overlapping bookings, like a calendar app. */
export function place(
  items: { booking: Booking; from: number; to: number }[]
): Placed[] {
  const sorted = [...items].sort((a, b) => a.from - b.from || b.to - a.to);
  const placed: Placed[] = [];
  let group: Placed[] = [];
  let groupEnd = -1;
  const close = () => {
    const columns = Math.max(1, ...group.map((p) => p.column + 1));
    for (const p of group) p.columns = columns;
    placed.push(...group);
    group = [];
  };
  for (const item of sorted) {
    if (group.length && item.from >= groupEnd) close();
    const busy = new Set(
      group.filter((p) => p.to > item.from).map((p) => p.column)
    );
    let column = 0;
    while (busy.has(column)) column += 1;
    group.push({ ...item, column, columns: 1 });
    groupEnd = Math.max(groupEnd, item.to);
  }
  if (group.length) close();
  return placed;
}

function tone(booking: Booking) {
  return bookingTone(booking);
}

export function StatusIcon({ booking }: { booking: Booking }) {
  if (booking.conflict)
    return (
      <AlertTriangle
        className="size-3.5 shrink-0 text-amber-500"
        aria-label="Horário em conflito"
      />
    );
  if (booking.sync_state === 'error')
    return (
      <AlertTriangle
        className="text-destructive size-3.5 shrink-0"
        aria-label="Erro ao enviar ao Google"
      />
    );
  if (booking.sync_state === 'pending')
    return (
      <Clock3
        className="size-3.5 shrink-0 text-amber-500"
        aria-label="Enviando ao Google"
      />
    );
  if (booking.sync_state === 'synced' || booking.source === 'google')
    return (
      <CheckCircle2
        className="size-3.5 shrink-0 text-emerald-500"
        aria-label="Sincronizado com o Google"
      />
    );
  return null;
}

export function MobileDay({
  start,
  today,
  timeZone,
  policy,
  reservations,
  selected,
  onSelect,
  onWeek,
  onJump,
  onOpen,
  onNew,
}: {
  start: number;
  today: string;
  timeZone: string;
  policy: SchedulingPolicy | null;
  reservations: Booking[];
  selected: number;
  onSelect: (day: number) => void;
  onWeek: (ms: number | '') => void;
  onJump: (date: string) => void;
  onOpen: (booking: Booking) => void;
  onNew: (date: string, time?: string) => void;
}) {
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(start, i)),
    [start]
  );
  const index = Math.max(0, days.indexOf(selected));
  const selectedKey = civilKey(selected);
  const { allDay, timed, from, to, shifts } = useMemo(() => {
    const lo = dayBoundary(selected, timeZone);
    const hi = dayBoundary(addDays(selected, 1), timeZone);
    const allDay: Booking[] = [];
    const timed: { booking: Booking; from: number; to: number }[] = [];
    for (const b of reservations) {
      const s = Date.parse(b.starts_at);
      const e = Date.parse(b.ends_at);
      if (!(s < hi && e > lo)) continue;
      if (b.kind === 'block' || (s <= lo && e >= hi)) allDay.push(b);
      else
        timed.push({
          booking: b,
          from: Math.max(0, Math.round((s - lo) / 60_000)),
          to: Math.min(
            Math.round((hi - lo) / 60_000),
            Math.round((e - lo) / 60_000)
          ),
        });
    }
    // One hour range for the whole week, so switching days does not jump.
    const weekShifts = policy?.shifts ?? [];
    const bounds = [
      ...weekShifts.flatMap((s) => [minutesOf(s.opens), minutesOf(s.closes)]),
      ...timed.flatMap((t) => [t.from, t.to]),
    ];
    let from = bounds.length ? Math.min(...bounds) : 8 * 60;
    let to = bounds.length ? Math.max(...bounds) : 18 * 60;
    from = Math.floor(from / 60) * 60;
    to = Math.min(24 * 60, Math.ceil(to / 60) * 60);
    if (to - from < 6 * 60) to = Math.min(24 * 60, from + 6 * 60);
    const shifts = weekShifts
      .filter((s) => s.day === isoDay(selected))
      .map((s) => [minutesOf(s.opens), minutesOf(s.closes)] as const);
    return { allDay, timed, from, to, shifts };
  }, [policy, reservations, selected, timeZone]);
  const placed = useMemo(() => place(timed), [timed]);

  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (selectedKey !== today) return;
    const tick = () =>
      setNow(
        Math.round((Date.now() - dayBoundary(selected, timeZone)) / 60_000)
      );
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [selected, selectedKey, timeZone, today]);
  const step = policy?.stepMinutes ?? 30;
  const hours = Array.from(
    { length: (to - from) / 60 },
    (_, i) => from + i * 60
  );
  const y = (m: number) => ((m - from) / 60) * HOUR;
  const month = monthName.format(selected);

  return (
    <div className="space-y-3 md:hidden">
      <div className="flex items-center justify-between gap-2">
        <label className="border-border bg-card text-foreground relative inline-flex h-9 items-center gap-2 rounded-full border px-3 text-sm font-semibold">
          <CalendarDays className="text-primary size-4" aria-hidden="true" />
          <span className="first-letter:uppercase">{`${month} ${civilKey(selected).slice(0, 4)}`}</span>
          <input
            type="date"
            aria-label="Ir para a data"
            value={selectedKey}
            onChange={(e) => e.target.value && onJump(e.target.value)}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="rounded-full"
            onClick={() => onWeek('')}
          >
            Hoje
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Semana anterior"
            onClick={() => onWeek(addDays(selected, -7))}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Próxima semana"
            onClick={() => onWeek(addDays(selected, 7))}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>

      <div
        className="grid grid-cols-7 gap-1"
        role="tablist"
        aria-label="Dias da semana"
      >
        {days.map((day, i) => {
          const active = day === selected;
          const isToday = civilKey(day) === today;
          return (
            <button
              key={day}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={`${longDays[i]}, ${dayNumber.format(day)}`}
              aria-current={isToday ? 'date' : undefined}
              onClick={() => onSelect(day)}
              className={`flex flex-col items-center gap-0.5 rounded-xl py-1.5 transition-colors ${
                active
                  ? 'bg-primary text-primary-foreground'
                  : isToday
                    ? 'text-primary'
                    : 'text-foreground hover:bg-muted'
              }`}
            >
              <span
                className={`text-[11px] font-medium ${active ? '' : 'text-muted-foreground'} ${isToday && !active ? 'text-primary' : ''}`}
              >
                {shortDays[i]}
              </span>
              <span className="text-lg leading-6 font-semibold tabular-nums">
                {dayNumber.format(day)}
              </span>
            </button>
          );
        })}
      </div>

      <section
        aria-label={`Agendamentos de ${longDays[index]}`}
        className="border-border bg-card rounded-xl border"
      >
        <div className="border-border flex min-h-11 border-b">
          <span className="text-muted-foreground w-12 shrink-0 px-1 py-2 text-center text-[10px] leading-tight font-medium uppercase">
            Dia inteiro
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1 py-1.5 pr-1.5">
            {allDay.map((b) => (
              <p
                key={b.id}
                className="border-muted-foreground/40 bg-muted text-muted-foreground truncate rounded-md border-l-2 px-2 py-1 text-xs"
              >
                {b.title ?? 'Ocupado'} · Google
              </p>
            ))}
            {!allDay.length && !shifts.length && (
              <p className="text-muted-foreground py-1 text-xs">
                {policy ? 'Fechado' : 'Sem expediente definido'}
              </p>
            )}
          </div>
        </div>
        <div className="relative" style={{ height: hours.length * HOUR }}>
          {shifts.length > 0 && (
            <div
              aria-hidden="true"
              className="bg-muted/40 absolute inset-y-0 right-0 left-12"
            />
          )}
          {shifts.map(([o, c]) => (
            <div
              key={o}
              aria-hidden="true"
              className="bg-card absolute right-0 left-12"
              style={{
                top: y(Math.max(o, from)),
                height: y(Math.min(c, to)) - y(Math.max(o, from)),
              }}
            />
          ))}
          {hours.map((h) => (
            <div key={h} className="absolute inset-x-0" style={{ top: y(h) }}>
              <span
                className={`text-muted-foreground absolute left-0 w-12 text-center text-[11px] tabular-nums ${h === from ? 'translate-y-0.5' : '-translate-y-1/2'}`}
              >
                {label(h)}
              </span>
              <div className="border-border/70 ml-12 border-t" />
            </div>
          ))}
          <div className="absolute inset-y-0 right-0 left-12">
            {hours.flatMap((h) =>
              [0, 30].map((m) => (
                <button
                  key={h + m}
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  className="active:bg-primary/10 absolute inset-x-0"
                  style={{ top: y(h + m), height: HOUR / 2 }}
                  onClick={() =>
                    onNew(selectedKey, label(Math.floor((h + m) / step) * step))
                  }
                />
              ))
            )}
            {placed.map(({ booking, from: s, to: e, column, columns }) => {
              const name =
                booking.title || booking.contact?.name || 'Agendamento';
              const height = Math.max(26, y(e) - y(s) - 2);
              return (
                <button
                  key={booking.id}
                  type="button"
                  onClick={() => onOpen(booking)}
                  className={`absolute overflow-hidden rounded-md border-l-[3px] px-2 py-1 text-left shadow-sm ${tone(booking)}`}
                  style={{
                    top: y(s) + 1,
                    height,
                    left: `calc(${(column / columns) * 100}% + 2px)`,
                    width: `calc(${100 / columns}% - 4px)`,
                  }}
                >
                  <span className="flex items-start justify-between gap-1">
                    <span
                      className={`truncate text-[13px] leading-4 font-semibold ${statusOf(booking) === 'cancelled' ? 'line-through' : ''}`}
                    >
                      {name}
                    </span>
                    <StatusIcon booking={booking} />
                  </span>
                  {height >= 40 && (
                    <span className="block truncate text-[11px] leading-4 tabular-nums opacity-75">
                      {label(s)} – {label(e)}
                      {booking.title && booking.contact?.name
                        ? ` · ${booking.contact.name}`
                        : ''}
                    </span>
                  )}
                </button>
              );
            })}
            {now !== null && now >= from && now <= to && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 z-10"
                style={{ top: y(now) }}
              >
                <span className="absolute -top-[5px] -left-[5px] size-2.5 rounded-full bg-red-500" />
                <div className="border-t-2 border-red-500" />
              </div>
            )}
          </div>
        </div>
      </section>
      {!timed.length && !allDay.length && (
        <p className="text-muted-foreground text-center text-xs">
          Toque em um horário para agendar.
        </p>
      )}
      <div className="h-16" aria-hidden="true" />
      <Button
        type="button"
        size="icon"
        aria-label="Novo agendamento"
        onClick={() => onNew(selectedKey)}
        className="fixed right-5 bottom-[calc(env(safe-area-inset-bottom)+1.25rem)] z-30 size-14 rounded-full shadow-lg [&_svg]:size-6"
      >
        <Plus />
      </Button>
    </div>
  );
}

export function weekDayFor(
  start: number,
  today: string,
  picked: number | null
) {
  if (picked !== null && picked >= start && picked < addDays(start, 7))
    return picked;
  const t = civilDate(today);
  return t !== null && t >= start && t < addDays(start, 7) ? t : start;
}

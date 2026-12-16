'use client';

// AG LABS: desktop week of the Agenda as one time grid (hours down the
// side, days across), like a calendar app. Cards are compact so the full
// name fits, and their colour follows the appointment status.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ATTENDANCE, ATTENDANCE_LABEL } from '@/aglabs/agenda/attendance';
import {
  addDays,
  civilKey,
  dayBoundary,
  isoDay,
  type SchedulingPolicy,
} from '@/aglabs/agenda/policy';
import {
  label,
  minutesOf,
  place,
  StatusIcon,
} from '@/aglabs/agenda/ui/mobile-day';
import { BookingPeek, type Peek } from '@/aglabs/agenda/ui/booking-peek';
import {
  STATUS_DOT,
  STATUS_EDGE,
  STATUS_FILL,
  statusOf,
} from '@/aglabs/agenda/ui/status-style';
import { bookingNames } from '@/aglabs/agenda/ui/names';
import type { Booking } from '@/aglabs/agenda/ui/types';

// px per 30 minutes. A short day stretches to fill the screen; a long one
// keeps the compact minimum (two lines of 11px text) and scrolls inside.
const MIN_HALF = 30;
const MAX_HALF = 80;
const TIME_COL = 'w-14';
const shortDays = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
const dayMonth = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'UTC',
});

type Timed = { booking: Booking; from: number; to: number };

// Drag a card to another day or time. Starts after a few pixels so a plain
// click still opens the booking.
type Drag = {
  booking: Booking;
  pointer: number;
  x: number;
  y: number;
  scroll: number;
  day: number;
  from: number;
  to: number;
  moved: boolean;
  /** Where it would land: day column and start minute. */
  at: { day: number; from: number };
};
const DRAG_START_PX = 4;

export function WeekGrid({
  start,
  today,
  timeZone,
  policy,
  reservations,
  onOpen,
  onNew,
  onMove,
}: {
  start: number;
  today: string;
  timeZone: string;
  policy: SchedulingPolicy | null;
  reservations: Booking[];
  onOpen: (booking: Booking) => void;
  onNew: (date: string, time?: string) => void;
  /** Moved by drag; absent when the person cannot edit the Agenda. */
  onMove?: (booking: Booking, startsAt: string, endsAt: string) => void;
}) {
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(start, i)),
    [start]
  );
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
            to: Math.min(
              Math.round((hi - lo) / 60_000),
              Math.round((e - lo) / 60_000)
            ),
          });
      }
      const shifts = (policy?.shifts ?? [])
        .filter((s) => s.day === isoDay(day))
        .map((s) => [minutesOf(s.opens), minutesOf(s.closes)] as const);
      return { day, allDay, placed: place(timed), shifts };
    });
    const bounds = [
      ...(policy?.shifts ?? []).flatMap((s) => [
        minutesOf(s.opens),
        minutesOf(s.closes),
      ]),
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
    const tick = () =>
      setNow(Math.round((Date.now() - dayBoundary(day, timeZone)) / 60_000));
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [days, todayIndex, timeZone]);

  // Hover preview: shown after a short rest on a card, hidden on leave,
  // on scroll and when the week changes.
  const [peeked, setPeeked] = useState<{
    peek: Peek | null;
    of: Booking[];
  }>({ peek: null, of: reservations });
  const peek = peeked.of === reservations ? peeked.peek : null;
  const setPeek = (value: Peek | null) =>
    setPeeked({ peek: value, of: reservations });
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const hidePeek = () => {
    clearTimeout(peekTimer.current);
    setPeek(null);
  };
  useEffect(() => () => clearTimeout(peekTimer.current), []);

  const step = policy?.stepMinutes ?? 30;
  const hasAllDay = columns.some((c) => c.allDay.length > 0);
  const halves = Array.from(
    { length: (to - from) / 30 },
    (_, i) => from + i * 30
  );
  const bodyRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // Height left for the time grid between its top edge and the bottom of the
  // window (minus the legend). null until measured on the client.
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const body = bodyRef.current;
      if (!body) return;
      // The dashboard scrolls inside its own container, not the window.
      let scroller: HTMLElement | null = body.parentElement;
      while (
        scroller &&
        !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
      ) {
        scroller = scroller.parentElement;
      }
      const box = scroller ?? (document.scrollingElement as HTMLElement);
      const boxTop = scroller ? box.getBoundingClientRect().top : 0;
      const bodyTop = body.getBoundingClientRect().top - boxTop + box.scrollTop;
      // Keep the legend, the card border and the page padding in view. Measure
      // them directly: the empty space under a short grid is not content.
      const section = sectionRef.current;
      const legend = section
        ? section.getBoundingClientRect().bottom -
          body.getBoundingClientRect().bottom
        : 0;
      const padding = scroller
        ? parseFloat(getComputedStyle(scroller).paddingBottom) || 0
        : 0;
      const below = Math.max(0, legend) + Math.max(padding, 16);
      setRoom(Math.max(MIN_HALF * 8, box.clientHeight - bodyTop - below));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [hasAllDay, halves.length]);
  const half =
    room === null
      ? MIN_HALF
      : Math.min(
          MAX_HALF,
          Math.max(MIN_HALF, Math.floor(room / Math.max(1, halves.length)))
        );
  const gridHeight = halves.length * half;
  const scrolls = room !== null && gridHeight > room;
  const y = (m: number) => ((m - from) / 30) * half;

  const gridRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  // A drag ends with a click on the card; that click must not open it.
  const dropped = useRef(false);
  const dragTo = (d: Drag, clientX: number, clientY: number): Drag => {
    const grid = gridRef.current;
    const body = bodyRef.current;
    if (!grid) return d;
    const moved =
      d.moved ||
      Math.abs(clientX - d.x) > DRAG_START_PX ||
      Math.abs(clientY - d.y) > DRAG_START_PX;
    if (!moved) return d;
    const rect = grid.getBoundingClientRect();
    const timeCol = grid.firstElementChild?.getBoundingClientRect().width ?? 0;
    const colW = (rect.width - timeCol) / 7;
    const day = Math.min(
      6,
      Math.max(0, Math.floor((clientX - rect.left - timeCol) / colW))
    );
    const dy = clientY - d.y + (body?.scrollTop ?? 0) - d.scroll;
    const length = d.to - d.from;
    const delta = Math.round(((dy / half) * 30) / step) * step;
    const start = Math.min(Math.max(d.from + delta, from), to - length);
    return { ...d, moved: true, at: { day, from: start } };
  };
  // Near the top or bottom edge of a scrolling day, scroll along.
  const edgeScroll = (clientY: number) => {
    const body = bodyRef.current;
    if (!body || !scrolls) return;
    const r = body.getBoundingClientRect();
    if (clientY < r.top + 24) body.scrollTop -= 12;
    else if (clientY > r.bottom - 24) body.scrollTop += 12;
  };
  useEffect(() => {
    if (!drag) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrag(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drag]);
  // When the day scrolls, start near the current time (or the first booking).
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !scrolls) return;
    const key = `${start}:${from}:${to}`;
    if (scrolledFor.current === key) return;
    scrolledFor.current = key;
    const first = Math.min(
      ...columns.flatMap((c) => c.placed.map((p) => p.from)),
      to
    );
    const target =
      now !== null && now > from && now < to ? now - 60 : first - 30;
    body.scrollTop = Math.max(0, y(target));
  });

  return (
    <section
      ref={sectionRef}
      aria-label="Semana"
      className="border-border bg-card hidden overflow-hidden rounded-xl border md:block"
    >
      {/* Day header */}
      <div
        className={`border-border flex border-b ${scrolls ? '[scrollbar-gutter:stable] overflow-hidden' : ''}`}
      >
        <div className={`${TIME_COL} shrink-0`} />
        {columns.map(({ day }, i) => {
          const isToday = i === todayIndex;
          return (
            <div
              key={day}
              aria-current={isToday ? 'date' : undefined}
              className="border-border flex min-w-0 flex-1 items-center justify-center gap-1.5 border-l py-1.5 text-xs"
            >
              <span
                className={
                  isToday
                    ? 'text-primary font-semibold'
                    : 'text-muted-foreground'
                }
              >
                {shortDays[i]}
              </span>
              <span
                className={`rounded-full px-1.5 py-0.5 tabular-nums ${
                  isToday
                    ? 'bg-primary text-primary-foreground font-semibold'
                    : 'text-foreground font-medium'
                }`}
              >
                {dayMonth.format(day)}
              </span>
            </div>
          );
        })}
      </div>
      {hasAllDay && (
        <div
          className={`border-border flex border-b ${scrolls ? '[scrollbar-gutter:stable] overflow-hidden' : ''}`}
        >
          <span
            className={`${TIME_COL} text-muted-foreground shrink-0 px-1 py-1 text-center text-[10px] leading-tight uppercase`}
          >
            Dia todo
          </span>
          {columns.map(({ day, allDay }) => (
            <div
              key={day}
              className="border-border flex min-w-0 flex-1 flex-col gap-0.5 border-l p-0.5"
            >
              {allDay.map((b) => (
                <p
                  key={b.id}
                  className="border-muted-foreground/40 bg-muted text-muted-foreground truncate rounded border-l-2 px-1.5 py-0.5 text-[11px]"
                >
                  {b.title ?? 'Ocupado'}
                </p>
              ))}
            </div>
          ))}
        </div>
      )}
      {/* Time grid */}
      <div
        ref={bodyRef}
        className={
          scrolls
            ? '[scrollbar-gutter:stable] overflow-y-auto overscroll-contain'
            : ''
        }
        style={scrolls && room !== null ? { maxHeight: room } : undefined}
        onScroll={peek ? hidePeek : undefined}
      >
        <div
          ref={gridRef}
          className={`relative flex ${drag?.moved ? 'cursor-grabbing select-none' : ''}`}
          style={{ height: gridHeight }}
        >
          <div className={`${TIME_COL} relative shrink-0`}>
            {halves.map((m) =>
              m % 60 === 0 ? (
                <span
                  key={m}
                  className="text-foreground/80 absolute inset-x-0 pt-1 text-center text-xs font-semibold tabular-nums"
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
              <div
                key={day}
                className={`border-border relative min-w-0 flex-1 border-l ${policy ? 'bg-muted/40' : ''}`}
              >
                {shifts.map(([o, c]) => (
                  <div
                    key={o}
                    aria-hidden="true"
                    className="bg-card absolute inset-x-0"
                    style={{
                      top: y(Math.max(o, from)),
                      height: y(Math.min(c, to)) - y(Math.max(o, from)),
                    }}
                  />
                ))}
                {halves.map((m) => (
                  <button
                    key={m}
                    type="button"
                    tabIndex={-1}
                    aria-hidden="true"
                    className={`group hover:bg-primary/5 absolute inset-x-0 cursor-pointer ${
                      m % 60 === 0
                        ? 'border-border border-t'
                        : 'border-border/60 border-t border-dashed'
                    }`}
                    style={{ top: y(m), height: half }}
                    onClick={() =>
                      onNew(date, label(Math.floor(m / step) * step))
                    }
                  >
                    <span className="text-primary pointer-events-none absolute top-0.5 left-1.5 hidden text-[10px] font-medium tabular-nums group-hover:inline">
                      + {label(Math.floor(m / step) * step)}
                    </span>
                  </button>
                ))}
                {placed.map(
                  ({ booking, from: s, to: e, column, columns: lanes }) => {
                    const { name, detail } = bookingNames(booking);
                    const status = statusOf(booking);
                    const height = Math.max(MIN_HALF - 2, y(e) - y(s) - 2);
                    const struck =
                      status === 'cancelled' ? 'line-through decoration-1' : '';
                    return (
                      <button
                        key={booking.id}
                        type="button"
                        onClick={() => {
                          if (dropped.current) {
                            dropped.current = false;
                            return;
                          }
                          hidePeek();
                          onOpen(booking);
                        }}
                        onPointerDown={(event) => {
                          if (
                            !onMove ||
                            event.button !== 0 ||
                            status === 'cancelled'
                          )
                            return;
                          event.currentTarget.setPointerCapture(
                            event.pointerId
                          );
                          setDrag({
                            booking,
                            pointer: event.pointerId,
                            x: event.clientX,
                            y: event.clientY,
                            scroll: bodyRef.current?.scrollTop ?? 0,
                            day: i,
                            from: s,
                            to: e,
                            moved: false,
                            at: { day: i, from: s },
                          });
                        }}
                        onPointerMove={(event) => {
                          if (drag?.pointer !== event.pointerId) return;
                          const next = dragTo(
                            drag,
                            event.clientX,
                            event.clientY
                          );
                          if (next.moved) {
                            hidePeek();
                            edgeScroll(event.clientY);
                          }
                          if (next !== drag) setDrag(next);
                        }}
                        onPointerUp={(event) => {
                          if (drag?.pointer !== event.pointerId) return;
                          const d = dragTo(drag, event.clientX, event.clientY);
                          setDrag(null);
                          if (!d.moved) return;
                          dropped.current = true;
                          setTimeout(() => (dropped.current = false), 0);
                          if (d.at.day === d.day && d.at.from === d.from)
                            return;
                          const lo = dayBoundary(days[d.at.day], timeZone);
                          const startsAt = lo + d.at.from * 60_000;
                          const endsAt = startsAt + (d.to - d.from) * 60_000;
                          onMove?.(
                            booking,
                            new Date(startsAt).toISOString(),
                            new Date(endsAt).toISOString()
                          );
                        }}
                        onPointerCancel={() => setDrag(null)}
                        onMouseEnter={(event) => {
                          if (drag?.moved) return;
                          const r = event.currentTarget.getBoundingClientRect();
                          clearTimeout(peekTimer.current);
                          peekTimer.current = setTimeout(
                            () =>
                              setPeek({
                                booking,
                                from: s,
                                to: e,
                                day,
                                rect: {
                                  top: r.top,
                                  left: r.left,
                                  right: r.right,
                                  bottom: r.bottom,
                                },
                              }),
                            peek ? 0 : 350
                          );
                        }}
                        onMouseLeave={hidePeek}
                        aria-label={`${name}, ${label(s)} a ${label(e)}, ${ATTENDANCE_LABEL[status]}`}
                        className={`${drag?.moved && drag.booking.id === booking.id ? 'opacity-40' : ''} ${onMove && status !== 'cancelled' ? 'touch-none' : ''} bg-card hover:ring-foreground/15 focus-visible:ring-ring absolute isolate z-[1] cursor-pointer overflow-hidden rounded-md border-l-[3px] px-1.5 py-0.5 text-left leading-[13px] transition-shadow hover:z-[3] hover:shadow-md hover:ring-1 focus-visible:ring-2 focus-visible:outline-none ${STATUS_EDGE[status]}`}
                        style={{
                          top: y(s) + 1,
                          height,
                          left: `calc(${(column / lanes) * 100}% + 2px)`,
                          width: `calc(${100 / lanes}% - 4px)`,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          className={`absolute inset-0 -z-10 ${STATUS_FILL[status]}`}
                        />
                        <span className="flex items-center justify-between gap-1">
                          <span
                            className={`truncate text-[11px] font-semibold ${struck}`}
                          >
                            {name}
                          </span>
                          <StatusIcon booking={booking} />
                        </span>
                        <span
                          className={`block truncate text-[10px] tabular-nums opacity-75 ${struck}`}
                        >
                          {label(s)} – {label(e)}
                          {detail ? ` · ${detail}` : ''}
                        </span>
                      </button>
                    );
                  }
                )}
                {drag?.moved && drag.at.day === i && (
                  <div
                    aria-hidden="true"
                    className="border-primary bg-primary/10 text-primary pointer-events-none absolute inset-x-0.5 z-[4] rounded-md border-2 border-dashed px-1.5 py-0.5 text-[11px] leading-[13px] font-semibold shadow-md"
                    style={{
                      top: y(drag.at.from) + 1,
                      height: Math.max(
                        MIN_HALF - 2,
                        y(drag.at.from + drag.to - drag.from) -
                          y(drag.at.from) -
                          2
                      ),
                    }}
                  >
                    <span className="block truncate">
                      {bookingNames(drag.booking).name}
                    </span>
                    <span className="block text-[10px] tabular-nums">
                      {label(drag.at.from)} –{' '}
                      {label(drag.at.from + drag.to - drag.from)}
                    </span>
                  </div>
                )}
                {i === todayIndex &&
                  now !== null &&
                  now >= from &&
                  now <= to && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 z-[2]"
                      style={{ top: y(now) }}
                    >
                      <span className="absolute -top-[4px] -left-[4px] size-2 rounded-full bg-red-500" />
                      <div className="border-t-2 border-red-500" />
                    </div>
                  )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="border-border text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-3 py-2 text-[11px]">
        {ATTENDANCE.map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`size-2 rounded-full ${STATUS_DOT[s]}`}
            />
            {ATTENDANCE_LABEL[s]}
          </span>
        ))}
      </div>
      {peek && <BookingPeek peek={peek} today={today} />}
    </section>
  );
}

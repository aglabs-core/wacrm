'use client';

// AG LABS: small card with an appointment's details shown when the pointer
// rests on it in the week grid (like a calendar app's hover preview). It
// never takes the pointer, so the appointment underneath stays clickable.
import { ageOn, ATTENDANCE_LABEL } from '@/aglabs/agenda/attendance';
import { label } from '@/aglabs/agenda/ui/mobile-day';
import { STATUS_DOT, statusOf } from '@/aglabs/agenda/ui/status-style';
import type { Booking } from '@/aglabs/agenda/ui/types';

export type Peek = {
  booking: Booking;
  from: number;
  to: number;
  day: number;
  rect: { top: number; left: number; right: number; bottom: number };
};

const WIDTH = 264;
const dayLabel = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
  timeZone: 'UTC',
});

function syncNote(b: Booking) {
  if (b.conflict) return 'Marcado no Google por cima de outro horário.';
  if (b.sync_state === 'error') return 'Não foi possível enviar ao Google.';
  if (b.sync_state === 'pending') return 'Enviando ao Google…';
  if (b.source === 'google') return 'Criado no Google Agenda.';
  if (b.sync_state === 'synced') return 'Sincronizado com o Google.';
  return null;
}

export function BookingPeek({ peek, today }: { peek: Peek; today: string }) {
  const { booking: b, from, to, day, rect } = peek;
  const status = statusOf(b);
  const name = b.contact?.name || b.title || 'Agendamento';
  const subject = b.contact?.name && b.title ? b.title : null;
  const sync = syncNote(b);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // Beside the card, on the side with room; never off screen.
  const left =
    rect.right + 8 + WIDTH <= vw - 8
      ? rect.right + 8
      : Math.max(8, rect.left - 8 - WIDTH);
  const top = Math.min(Math.max(8, rect.top), vh - 8 - 180);
  return (
    <div
      role="tooltip"
      className="bg-popover text-popover-foreground border-border animate-in fade-in-0 zoom-in-95 pointer-events-none fixed z-50 rounded-lg border p-3 text-xs shadow-lg duration-100"
      style={{ top, left, width: WIDTH }}
    >
      <p
        className={`text-sm leading-snug font-semibold break-words ${status === 'cancelled' ? 'line-through' : ''}`}
      >
        {name}
      </p>
      <p className="text-muted-foreground mt-0.5 capitalize tabular-nums">
        {dayLabel.format(day).replace('.', '')} · {label(from)} – {label(to)}
      </p>
      <p className="mt-2 inline-flex items-center gap-1.5 font-medium">
        <span
          aria-hidden="true"
          className={`size-2 rounded-full ${STATUS_DOT[status]}`}
        />
        {ATTENDANCE_LABEL[status]}
      </p>
      {(subject || b.contact?.phone || b.birth_date) && (
        <dl className="text-muted-foreground mt-2 space-y-0.5">
          {subject && (
            <div className="flex gap-1.5">
              <dt className="sr-only">Assunto</dt>
              <dd className="text-foreground break-words">{subject}</dd>
            </div>
          )}
          {b.contact?.phone && (
            <div className="flex gap-1.5">
              <dt>Telefone</dt>
              <dd className="text-foreground tabular-nums">
                {b.contact.phone}
              </dd>
            </div>
          )}
          {b.birth_date && (
            <div className="flex gap-1.5">
              <dt>Idade</dt>
              <dd className="text-foreground">
                {ageOn(b.birth_date, today)} anos
              </dd>
            </div>
          )}
        </dl>
      )}
      {b.note && (
        <p className="border-border text-muted-foreground mt-2 line-clamp-3 border-t pt-2 break-words whitespace-pre-line">
          {b.note}
        </p>
      )}
      {sync && <p className="text-muted-foreground mt-2 text-[11px]">{sync}</p>}
      <p className="text-muted-foreground/80 mt-2 text-[11px]">
        Clique para abrir
      </p>
    </div>
  );
}

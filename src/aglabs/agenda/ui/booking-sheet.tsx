'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CalendarClock, Search, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { WhatsAppIcon } from './whatsapp-icon';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const durationLabel = (m: number) =>
  m < 60
    ? `${m} min`
    : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet';
import { localInstant, localParts } from '@/aglabs/agenda/time';
import {
  ageOn,
  ATTENDANCE,
  ATTENDANCE_LABEL,
  type Attendance,
} from '@/aglabs/agenda/attendance';
import { STATUS_DOT, STATUS_TONE, statusOf } from './status-style';
import type { Booking } from './types';

type Contact = { id: string; name: string | null; phone: string | null };

type PastTitle = {
  title: string;
  count: number;
  durationMinutes: number;
  birthDate: string | null;
  contact: Contact | null;
};

/** Composer draft handed to the Inbox (read once by MessageComposer). */
export const composerDraftKey = (conversationId: string) =>
  `aglabs:composer-draft:${conversationId}`;

/** Title field that suggests what was already booked and fills the rest. */
function TitleField({
  value,
  readOnly,
  onChange,
  onPick,
}: {
  value: string;
  readOnly: boolean;
  onChange: (title: string) => void;
  onPick: (past: PastTitle) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [results, setResults] = useState<PastTitle[]>([]);
  const [active, setActive] = useState(-1);
  const q = value.trim();
  useEffect(() => {
    if (readOnly || !focused || q.length < 2) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/aglabs/agenda/reservations?titles=${encodeURIComponent(q)}`, {
        cache: 'no-store',
        signal: abort.signal,
      })
        .then((r) => (r.ok ? r.json() : { titles: [] }))
        .then((data: { titles: PastTitle[] }) => {
          setResults(data.titles);
          setActive(-1);
        })
        .catch(() => undefined);
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [q, focused, readOnly]);
  const shown =
    focused && q.length >= 2
      ? results.filter(
          (r) =>
            r.title.toLocaleLowerCase('pt-BR') !==
              q.toLocaleLowerCase('pt-BR') || r.contact
        )
      : [];
  const pick = (past: PastTitle) => {
    onPick(past);
    setResults([]);
    setFocused(false);
  };
  return (
    <div className="relative">
      <Input
        maxLength={200}
        placeholder="Ex.: Avaliação"
        value={value}
        readOnly={readOnly}
        autoComplete="off"
        role="combobox"
        aria-expanded={shown.length > 0}
        aria-autocomplete="list"
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 120)}
        onKeyDown={(e) => {
          if (!shown.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive((i) => (i + step + shown.length) % shown.length);
          } else if (e.key === 'Enter' && active >= 0) {
            e.preventDefault();
            pick(shown[active]);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setFocused(false);
          }
        }}
        onChange={(e) => onChange(e.target.value)}
      />
      {shown.length > 0 && (
        <ul
          role="listbox"
          aria-label="Já marcados"
          className="bg-popover absolute z-10 mt-1 max-h-60 w-full overflow-y-auto rounded-md border py-1 shadow-md"
        >
          {shown.map((past, i) => (
            <li key={past.title}>
              <button
                type="button"
                role="option"
                aria-selected={i === active}
                className="hover:bg-muted aria-selected:bg-muted flex w-full flex-col px-3 py-1.5 text-left"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(past)}
              >
                <span className="truncate text-sm">{past.title}</span>
                <span className="text-muted-foreground truncate text-xs font-normal">
                  {[
                    past.contact ? contactLabel(past.contact) : null,
                    `${past.durationMinutes} min`,
                    past.count > 1 ? `${past.count} vezes` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type ReminderResult =
  | { ok: true; conversationId: string | null; text: string }
  | { ok: false; error: string };

const REMINDER_FAILED = 'Não foi possível preparar o lembrete.';

/** `open` also starts the conversation of a contact that has none yet. */
async function loadReminder(id: string, open = false): Promise<ReminderResult> {
  try {
    const r = await fetch(
      `/api/aglabs/agenda/messages/reminder?id=${encodeURIComponent(id)}`,
      { method: open ? 'POST' : 'GET', cache: 'no-store' }
    );
    const data = (await r.json().catch(() => ({}))) as {
      conversationId?: string | null;
      text?: string;
      error?: string;
    };
    if (!r.ok || !data.text || (open && !data.conversationId))
      return { ok: false, error: data.error ?? REMINDER_FAILED };
    return {
      ok: true,
      conversationId: data.conversationId ?? null,
      text: data.text,
    };
  } catch {
    return { ok: false, error: REMINDER_FAILED };
  }
}

/**
 * Opens the patient's conversation with the reminder ready in the composer.
 * The text and the conversation are prepared as soon as the panel opens and
 * the Inbox is prefetched, so the click only navigates.
 */
function ReminderButton({
  booking,
  disabled,
}: {
  booking: Booking;
  disabled: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const prepared = useRef<Promise<ReminderResult> | null>(null);
  const contactId = booking.contact?.id ?? null;

  useEffect(() => {
    prepared.current = null;
    if (!contactId) return;
    const pending = loadReminder(booking.id);
    prepared.current = pending;
    void pending.then((result) => {
      if (result.ok && result.conversationId && prepared.current === pending)
        router.prefetch(
          `/inbox?c=${encodeURIComponent(result.conversationId)}`
        );
    });
  }, [booking.id, booking.starts_at, contactId, router]);

  const open = async () => {
    setError('');
    setBusy(true);
    try {
      let result = await (prepared.current ?? loadReminder(booking.id));
      // A failed early read (e.g. the connection blinked) gets one more try.
      if (!result.ok && result.error === REMINDER_FAILED)
        result = await loadReminder(booking.id);
      if (result.ok && !result.conversationId)
        result = await loadReminder(booking.id, true);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (!result.conversationId) return;
      try {
        sessionStorage.setItem(
          composerDraftKey(result.conversationId),
          result.text
        );
      } catch {
        // Private mode: the conversation still opens.
      }
      router.push(`/inbox?c=${encodeURIComponent(result.conversationId)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Enviar lembrete"
              disabled={disabled || busy}
              className="text-[#25D366] hover:text-[#1da851]"
              onClick={() => void open()}
            />
          }
        >
          <WhatsAppIcon className="size-4" />
        </TooltipTrigger>
        <TooltipContent>Enviar lembrete</TooltipContent>
      </Tooltip>
      {error && (
        <span role="alert" className="text-destructive text-xs">
          {error}
        </span>
      )}
    </div>
  );
}

export type BookingTarget =
  | { mode: 'new'; date: string; time?: string }
  | { mode: 'edit'; booking: Booking };

const durations = [15, 20, 30, 40, 45, 60, 90, 120, 180, 240];

function contactLabel(c: Contact) {
  return c.name
    ? c.phone
      ? `${c.name} · ${c.phone}`
      : c.name
    : (c.phone ?? 'Contato');
}

function ContactPicker({
  value,
  onChange,
  disabled,
}: {
  value: Contact | null;
  onChange: (c: Contact | null) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Contact[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      fetch(
        `/api/aglabs/agenda/reservations?contacts=${encodeURIComponent(q)}`,
        {
          cache: 'no-store',
          signal: abort.signal,
        }
      )
        .then((r) => (r.ok ? r.json() : { contacts: [] }))
        .then((data: { contacts: Contact[] }) => setResults(data.contacts))
        .catch(() => undefined);
    }, 250);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query]);
  if (value)
    return (
      <div className="bg-muted/50 flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-sm">
        <span className="min-w-0 truncate">{contactLabel(value)}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Remover contato"
          disabled={disabled}
          onClick={() => onChange(null)}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    );
  const shown = query.trim().length >= 2 ? results : [];
  return (
    <div className="relative">
      <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
      <Input
        aria-label="Buscar contato"
        placeholder="Buscar por nome ou telefone (opcional)"
        className="pl-8"
        value={query}
        disabled={disabled}
        onChange={(e) => setQuery(e.target.value)}
      />
      {shown.length > 0 && (
        <ul
          role="listbox"
          className="bg-popover absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-md border shadow-md"
        >
          {shown.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                className="hover:bg-muted w-full px-3 py-2 text-left text-sm"
                onClick={() => {
                  onChange(c);
                  setQuery('');
                  setResults([]);
                }}
              >
                {contactLabel(c)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function BookingSheet({
  target,
  professionalId,
  professionalName,
  timeZone,
  defaultDuration,
  googleCalendar,
  onClose,
  onSaved,
  onRefresh,
  onDeleted,
}: {
  target: BookingTarget | null;
  professionalId: string;
  professionalName: string;
  timeZone: string;
  defaultDuration: number;
  googleCalendar: string | null;
  onClose: () => void;
  onSaved: (message: string) => void;
  /** Status changed: reload the week but keep the sheet open. */
  onRefresh?: () => void;
  /** Deleted: the page keeps it so Ctrl+Z can bring it back. */
  onDeleted?: (booking: Booking) => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const [form, setForm] = useState({
    title: '',
    note: '',
    date: '',
    time: '',
    duration: defaultDuration,
    contact: null as Contact | null,
    birth: '',
  });
  const [attendance, setAttendance] = useState<Attendance>('scheduled');
  const [requestId, setRequestId] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [openedFor, setOpenedFor] = useState<BookingTarget | null>(null);

  // Reset the form whenever a different booking/day is opened.
  if (target !== openedFor) {
    setOpenedFor(target);
    setStatus('');
    setConfirmCancel(false);
    setRequestId(typeof crypto !== 'undefined' ? crypto.randomUUID() : '');
    if (target?.mode === 'edit') {
      const b = target.booking;
      const start = Date.parse(b.starts_at);
      const minutes = Math.round((Date.parse(b.ends_at) - start) / 60_000);
      const parts = localParts(start, timeZone);
      setForm({
        title: b.title ?? '',
        note: b.note ?? '',
        date: parts.date,
        time: parts.time,
        duration: minutes,
        contact: b.contact,
        birth: b.birth_date ?? '',
      });
      setAttendance(statusOf(b));
    } else if (target) {
      setForm({
        title: '',
        note: '',
        date: target.date,
        time: target.time ?? '',
        duration: defaultDuration,
        contact: null,
        birth: '',
      });
      setAttendance('scheduled');
    }
  }

  const editing = target?.mode === 'edit' ? target.booking : null;
  const fromGoogle = editing?.source === 'google';
  const durationOptions = Array.from(
    new Set([...durations, form.duration])
  ).sort((a, b) => a - b);

  async function send(
    method: 'POST' | 'PATCH' | 'DELETE' | 'PUT',
    body: object
  ) {
    setSaving(true);
    setStatus('');
    try {
      const response = await fetch('/api/aglabs/agenda/reservations', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setStatus(data.error ?? 'Não foi possível salvar. Tente novamente.');
        return false;
      }
      return true;
    } catch {
      setStatus('Sem conexão. Seus dados continuam aqui; tente novamente.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(next: Attendance) {
    if (!editing || next === attendance || saving) return;
    if (await send('PUT', { id: editing.id, status: next })) {
      setAttendance(next);
      onRefresh?.();
    }
  }
  const cancelled = attendance === 'cancelled';
  const todayKey = localParts(Date.now(), timeZone).date;

  const sync = googleCalendar
    ? ` Enviando ao Google Agenda (${googleCalendar}).`
    : '';

  return (
    <Sheet
      open={target !== null}
      onOpenChange={(next, event) => {
        if (saving) {
          event.cancel();
          return;
        }
        if (!next) onClose();
      }}
    >
      <SheetContent
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[30rem]"
        showCloseButton={false}
        initialFocus={title}
      >
        <div className="border-b px-4 py-4 pr-14 sm:px-5">
          <SheetTitle
            ref={title}
            tabIndex={-1}
            className="text-lg font-semibold outline-none"
          >
            {editing ? 'Agendamento' : 'Novo agendamento'}
          </SheetTitle>
          <SheetDescription>
            {professionalName}
            {fromGoogle && ' · criado no Google Agenda'}
          </SheetDescription>
          <SheetClose
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-4 right-4"
                aria-label="Fechar agendamento"
                disabled={saving}
              />
            }
          >
            <X className="size-4" />
          </SheetClose>
        </div>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving) return;
            const start = localInstant(form.date, form.time, timeZone);
            if (!Number.isFinite(start) || !(form.duration >= 5)) {
              setStatus('Informe data, horário e duração.');
              return;
            }
            const body = {
              professional: professionalId,
              title: form.title,
              note: form.note,
              contactId: form.contact?.id ?? null,
              birthDate: form.birth || null,
              startsAt: new Date(start).toISOString(),
              endsAt: new Date(start + form.duration * 60_000).toISOString(),
            };
            const ok = editing
              ? await send('PATCH', { ...body, id: editing.id })
              : await send('POST', { ...body, requestId });
            if (ok)
              onSaved(
                (editing ? 'Agendamento atualizado.' : 'Agendamento criado.') +
                  sync
              );
          }}
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
            {editing && (
              <div className="space-y-1.5">
                <span id="booking-status" className="text-sm font-medium">
                  Status
                </span>
                <div
                  role="radiogroup"
                  aria-labelledby="booking-status"
                  className="flex flex-wrap gap-1.5"
                >
                  {ATTENDANCE.map((s) => (
                    <button
                      key={s}
                      type="button"
                      role="radio"
                      aria-checked={attendance === s}
                      disabled={saving}
                      onClick={() => changeStatus(s)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-60 ${
                        attendance === s
                          ? `border-l-[3px] ${STATUS_TONE[s]}`
                          : 'border-border text-muted-foreground hover:bg-muted'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`size-2 rounded-full ${STATUS_DOT[s]}`}
                      />
                      {ATTENDANCE_LABEL[s]}
                    </button>
                  ))}
                </div>
                {cancelled && (
                  <p className="text-muted-foreground text-xs">
                    Cancelado: o horário ficou livre
                    {googleCalendar ? ' e saiu do Google Agenda' : ''}. Para
                    editar, volte o status para Marcado.
                  </p>
                )}
              </div>
            )}
            {editing?.conflict && (
              <p className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                Este horário foi marcado no Google por cima de outro
                agendamento. Remarque um dos dois para resolver.
              </p>
            )}
            {editing?.sync_state === 'error' && (
              <p role="alert" className="text-destructive text-xs">
                Não foi possível enviar ao Google:{' '}
                {editing.sync_error ?? 'erro desconhecido'}
              </p>
            )}
            <fieldset disabled={saving || cancelled} className="space-y-4">
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                {fromGoogle ? 'Título (no Google)' : 'Serviço ou título'}
                <TitleField
                  value={form.title}
                  readOnly={fromGoogle}
                  onChange={(value) => setForm({ ...form, title: value })}
                  onPick={(past) =>
                    setForm((state) => ({
                      ...state,
                      title: past.title,
                      contact: state.contact ?? past.contact,
                      birth: state.birth || past.birthDate || '',
                      duration:
                        !editing &&
                        past.durationMinutes >= 5 &&
                        past.durationMinutes <= 480
                          ? past.durationMinutes
                          : state.duration,
                    }))
                  }
                />
              </label>
              <div className="flex flex-col gap-1.5 text-sm font-medium">
                Contato
                <ContactPicker
                  value={form.contact}
                  disabled={saving}
                  onChange={(contact) => setForm({ ...form, contact })}
                />
              </div>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                <span>
                  Data de nascimento{' '}
                  <span className="text-muted-foreground font-normal">
                    (opcional)
                  </span>
                  {form.birth && form.birth <= todayKey && (
                    <span className="text-muted-foreground ml-1.5 font-normal">
                      · {ageOn(form.birth, todayKey)} anos
                    </span>
                  )}
                </span>
                <Input
                  type="date"
                  min="1900-01-01"
                  max={todayKey}
                  value={form.birth}
                  onChange={(e) => setForm({ ...form, birth: e.target.value })}
                />
              </label>
              <div className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] gap-3">
                <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
                  Data
                  <Input
                    type="date"
                    required
                    value={form.date}
                    onChange={(e) => setForm({ ...form, date: e.target.value })}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
                  Início
                  <Input
                    type="time"
                    required
                    step={300}
                    value={form.time}
                    onChange={(e) => setForm({ ...form, time: e.target.value })}
                  />
                </label>
              </div>
              <div className="flex flex-col gap-1.5 text-sm font-medium">
                <span id="booking-duration">Duração</span>
                <Select
                  value={String(form.duration)}
                  onValueChange={(v) =>
                    v && setForm({ ...form, duration: Number(v) })
                  }
                >
                  <SelectTrigger
                    aria-labelledby="booking-duration"
                    className="w-full"
                  >
                    <SelectValue>{durationLabel(form.duration)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {durationOptions.map((m) => (
                      <SelectItem key={m} value={String(m)}>
                        {durationLabel(m)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Observações
                <Textarea
                  maxLength={2000}
                  rows={3}
                  placeholder="Visível só para a equipe e no Google Agenda"
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                />
              </label>
              {editing && editing.kind === 'booking' && !cancelled && (
                <ReminderButton booking={editing} disabled={saving} />
              )}
              <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                <CalendarClock className="size-3.5" /> Horários em {timeZone}.
                {googleCalendar ? ` Sincroniza com ${googleCalendar}.` : ''}
              </p>
            </fieldset>
          </div>
          <div className="bg-popover border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
            {status && (
              <p role="alert" className="text-destructive mb-2 text-xs">
                {status}
              </p>
            )}
            {confirmCancel ? (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <span className="mr-auto text-sm">
                  Excluir da Agenda? Para manter o registro, use o status
                  Cancelou.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setConfirmCancel(false)}
                >
                  Voltar
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={saving}
                  onClick={async () => {
                    if (editing && (await send('DELETE', { id: editing.id }))) {
                      onDeleted?.({
                        ...editing,
                        attendance_status: attendance,
                      });
                      onSaved(
                        'Agendamento excluído.' +
                          (googleCalendar ? ' Removendo do Google Agenda.' : '')
                      );
                    }
                  }}
                >
                  {saving ? 'Excluindo…' : 'Excluir'}
                </Button>
              </div>
            ) : (
              <div className="flex items-center justify-end gap-2">
                {editing && !cancelled && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-destructive mr-auto"
                    disabled={saving}
                    onClick={() => setConfirmCancel(true)}
                  >
                    <Trash2 className="size-4" /> Excluir
                  </Button>
                )}
                <SheetClose
                  render={
                    <Button type="button" variant="outline" disabled={saving} />
                  }
                >
                  Fechar
                </SheetClose>
                <Button type="submit" disabled={saving || cancelled}>
                  {saving ? 'Salvando…' : editing ? 'Salvar' : 'Agendar'}
                </Button>
              </div>
            )}
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

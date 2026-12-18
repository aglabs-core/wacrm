'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Plus,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet';
import { useAuth } from '@/hooks/use-auth';
import {
  addDays,
  civilDate,
  civilKey,
  parsePolicy,
  type SchedulingPolicy,
  type Shift,
} from '@/aglabs/agenda/policy';
import {
  BookingSheet,
  type BookingTarget,
} from '@/aglabs/agenda/ui/booking-sheet';
import { GooglePanel } from '@/aglabs/agenda/ui/google-panel';
import { MobileDay, weekDayFor } from '@/aglabs/agenda/ui/mobile-day';
import { WeekGrid } from '@/aglabs/agenda/ui/week-grid';
import { moveBooking, restoreBooking } from '@/aglabs/agenda/ui/actions';
import type { Booking } from '@/aglabs/agenda/ui/types';
import type { Week } from '@/aglabs/agenda/ui/types';
import {
  claimWeeks,
  forgetWeeks,
  loadWeek,
  peekWeek,
  weekUrl,
} from '@/aglabs/agenda/ui/week-store';
import { useDesktop } from '@/aglabs/agenda/ui/use-desktop';

const googleResults: Record<string, [boolean, string]> = {
  connected: [
    true,
    'Conta Google conectada. Escolha a agenda para sincronizar.',
  ],
  reconnected: [true, 'Google Agenda reconectado.'],
  cancelled: [false, 'Conexão com o Google cancelada.'],
  scopes: [false, 'Autorize o acesso à agenda e aos eventos para conectar.'],
  expired: [false, 'A conexão expirou. Tente conectar novamente.'],
  failed: [false, 'Não foi possível conectar ao Google. Tente novamente.'],
};
const dayNames = [
  'Segunda',
  'Terça',
  'Quarta',
  'Quinta',
  'Sexta',
  'Sábado',
  'Domingo',
];
const shortDate = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'UTC',
});

function normalizeTime(value: string) {
  return value.trim().replace(/^(\d{2})(\d{2})$/, '$1:$2');
}

function PolicyEditor({
  week,
  refreshing,
  onSaved,
}: {
  week: Week;
  refreshing: boolean;
  onSaved: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const initialPolicy = week.policy ?? {
    timeZone: week.timeZone,
    durationMinutes: 30,
    stepMinutes: 15,
    shifts: [],
  };
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<SchedulingPolicy>(initialPolicy);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const change = (index: number, value: Partial<Shift>) =>
    setDraft((state) => ({
      ...state,
      shifts: state.shifts.map((shift, i) =>
        i === index ? { ...shift, ...value } : shift
      ),
    }));

  return (
    <Sheet
      open={open}
      disablePointerDismissal
      onOpenChange={(next, event) => {
        if (saving || (next && refreshing)) {
          event.cancel();
          return;
        }
        if (next) {
          setDraft(initialPolicy);
          setStatus('');
        }
        setOpen(next);
      }}
    >
      <SheetTrigger
        render={
          <Button
            type="button"
            variant="outline"
            aria-disabled={refreshing}
            aria-label="Expediente"
          />
        }
      >
        <Settings2 className="size-4" />
        <span className="hidden sm:inline">Expediente</span>
      </SheetTrigger>
      <SheetContent
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[30rem]"
        showCloseButton={false}
        initialFocus={title}
      >
        <div className="border-b px-4 py-4 pr-14 sm:px-5 sm:pr-14">
          <SheetTitle
            ref={title}
            tabIndex={-1}
            className="text-lg font-semibold outline-none"
          >
            Configurar expediente
          </SheetTitle>
          <SheetDescription>
            {week.professionals.find((p) => p.id === week.selected)?.name}
          </SheetDescription>
          <SheetClose
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-4 right-4"
                aria-label="Fechar expediente"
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
            const policy = parsePolicy({
              ...draft,
              timeZone: draft.timeZone.trim(),
              shifts: draft.shifts.map((shift) => ({
                ...shift,
                opens: normalizeTime(shift.opens),
                closes: normalizeTime(shift.closes),
              })),
            });
            if (!policy) {
              setStatus(
                'Confira o fuso e os horários: o início deve vir antes do fim e os turnos não podem se sobrepor.'
              );
              return;
            }
            setStatus('');
            setSaving(true);
            try {
              const result = await fetch(
                `/api/aglabs/agenda?professional=${encodeURIComponent(week.selected)}`,
                {
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(policy),
                }
              );
              if (!result.ok) throw new Error();
              setOpen(false);
              onSaved();
            } catch {
              setStatus(
                'Não foi possível salvar o expediente. Seus ajustes continuam aqui; tente novamente.'
              );
            } finally {
              setSaving(false);
            }
          }}
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
            <fieldset disabled={saving} className="grid grid-cols-2 gap-3">
              <legend className="mb-2 text-sm font-semibold">
                Regras de agendamento
              </legend>
              <label className="flex min-w-0 flex-col gap-1.5 font-medium">
                Duração (min)
                <Input
                  type="number"
                  min={5}
                  max={480}
                  required
                  value={draft.durationMinutes || ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      durationMinutes: e.target.valueAsNumber || 0,
                    })
                  }
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1.5 font-medium">
                Oferecer a cada (min)
                <Input
                  type="number"
                  min={5}
                  max={120}
                  required
                  value={draft.stepMinutes || ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      stepMinutes: e.target.valueAsNumber || 0,
                    })
                  }
                />
              </label>
              <label className="col-span-2 flex min-w-0 flex-col gap-1.5 font-medium">
                Fuso horário
                <Input
                  maxLength={80}
                  required
                  value={draft.timeZone}
                  placeholder="America/Sao_Paulo"
                  onChange={(e) =>
                    setDraft({ ...draft, timeZone: e.target.value })
                  }
                />
              </label>
            </fieldset>
            <fieldset disabled={saving} className="mt-5">
              <legend className="text-sm font-semibold">
                Horários da semana
              </legend>
              <p className="text-muted-foreground mt-1 mb-2 text-xs">
                Adicione dois turnos para ter uma pausa. Dias sem turno ficam
                fechados.
              </p>
              <div className="divide-border divide-y rounded-lg border">
                {dayNames.map((day, index) => {
                  const shifts = draft.shifts.flatMap((shift, i) =>
                    shift.day === index + 1 ? [{ shift, i }] : []
                  );
                  return (
                    <div
                      key={day}
                      className="px-2.5 py-1.5 sm:px-3"
                      role="group"
                      aria-label={day}
                    >
                      <div className="flex min-h-7 items-center justify-between gap-2">
                        <span className="font-medium">{day}</span>
                        <div className="flex items-center gap-2">
                          {!shifts.length && (
                            <span className="text-muted-foreground text-xs">
                              Fechado
                            </span>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Adicionar turno: ${day}`}
                            title={`Adicionar turno: ${day}`}
                            disabled={draft.shifts.length >= 28}
                            onClick={() =>
                              setDraft((state) => ({
                                ...state,
                                shifts: [
                                  ...state.shifts,
                                  {
                                    day: index + 1,
                                    opens: shifts.length ? '' : '08:00',
                                    closes: shifts.length ? '' : '12:00',
                                  },
                                ],
                              }))
                            }
                          >
                            <Plus className="size-4" />
                          </Button>
                        </div>
                      </div>
                      {shifts.map(({ shift, i }, order) => (
                        <div
                          key={i}
                          className="mt-1.5 mb-1 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-1.5 sm:gap-2"
                        >
                          <Input
                            aria-label={`Início: ${day}, turno ${order + 1}`}
                            required
                            inputMode="numeric"
                            maxLength={5}
                            placeholder="HH:MM"
                            value={shift.opens}
                            onChange={(e) =>
                              change(i, { opens: e.target.value })
                            }
                          />
                          <span
                            aria-hidden="true"
                            className="text-muted-foreground"
                          >
                            até
                          </span>
                          <Input
                            aria-label={`Fim: ${day}, turno ${order + 1} (HH:MM)`}
                            required
                            inputMode="numeric"
                            maxLength={5}
                            placeholder="HH:MM"
                            value={shift.closes}
                            onChange={(e) =>
                              change(i, { closes: e.target.value })
                            }
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Remover: ${day}, turno ${order + 1}`}
                            onClick={() =>
                              setDraft((state) => ({
                                ...state,
                                shifts: state.shifts.filter((_, j) => i !== j),
                              }))
                            }
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </fieldset>
          </div>
          <div className="bg-popover border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
            {status && (
              <p role="alert" className="text-destructive mb-2 text-xs">
                {status}
              </p>
            )}
            <p className="text-muted-foreground mb-2 text-xs">
              Reservas existentes não serão alteradas.
            </p>
            <div className="flex justify-end gap-2">
              <SheetClose
                render={
                  <Button type="button" variant="outline" disabled={saving} />
                }
              >
                Cancelar
              </SheetClose>
              <Button type="submit" disabled={saving}>
                {saving ? 'Salvando…' : 'Salvar expediente'}
              </Button>
            </div>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function Calendar({
  account,
  initialProfessional,
  googleResult,
}: {
  account: string;
  initialProfessional: string;
  googleResult: string | null;
}) {
  const [date, setDate] = useState('');
  const [professional, setProfessional] = useState(initialProfessional);
  const [target, setTarget] = useState<BookingTarget | null>(null);
  const [pickedDay, setPickedDay] = useState<number | null>(null);
  const [version, refresh] = useState(0);
  // Moves shown at once while they are saved (booking id → new times).
  const [moved, setMoved] = useState<
    Record<string, { starts_at: string; ends_at: string }>
  >({});
  // Last deletes and moves, newest last, for Ctrl+Z (no button on purpose).
  const undo = useRef<
    (
      | { kind: 'deleted'; booking: Booking; professional: string }
      | { kind: 'moved'; booking: Booking; startsAt: string; endsAt: string }
    )[]
  >([]);
  const [result, setResult] = useState<{
    key: string;
    scope?: string;
    data?: Week;
    error?: string;
  }>();
  // The week on screen while another one loads: stays visible (dimmed)
  // instead of a spinner, so the grid does not jump.
  const [shown, setShown] = useState<Week>();
  // Weeks cached for one account never show under another.
  claimWeeks(account);
  const scope = `${professional}/${date}`;
  const key = `${scope}/${version}`;
  const lastVersion = useRef(version);
  useEffect(() => {
    let live = true;
    const url = weekUrl(professional, date);
    // A change (booking, expediente, Google) makes every cached week stale.
    const changed = lastVersion.current !== version;
    lastVersion.current = version;
    if (changed) forgetWeeks();
    const cached = peekWeek(url);
    loadWeek(url, cached ? 0 : 30_000).then((value) => {
      if (!live) return;
      if ('data' in value) {
        setResult({ key, scope, data: value.data });
        return;
      }
      if (cached) return; // keep the week we already have on screen
      setResult({
        key,
        error: [403, 404].includes(value.status)
          ? 'Agenda indisponível para esta empresa ou perfil.'
          : 'Não foi possível carregar a Agenda.',
      });
    });
    return () => {
      live = false;
    };
  }, [account, date, professional, version, key, scope]);
  // A week already cached shows at once while it is refreshed.
  const current =
    (result?.scope === scope && result.data) ||
    peekWeek(weekUrl(professional, date));
  if (current && current !== shown) setShown(current);
  // Fetch the weeks on either side ahead of time.
  useEffect(() => {
    if (!current) return;
    const at = civilDate(current.week);
    if (at === null) return;
    const id = setTimeout(() => {
      for (const d of [addDays(at, 7), addDays(at, -7)])
        void loadWeek(weekUrl(professional, civilKey(d)), 60_000);
    }, 300);
    return () => clearTimeout(id);
  }, [current, professional]);
  const error = result?.key === key ? result.error : undefined;
  const loading = !current;
  const loaded = error ? undefined : (current ?? shown);
  // Apply moves still being saved; drop them once the week shows them.
  const week = useMemo(() => {
    if (!loaded || Object.keys(moved).length === 0) return loaded;
    return {
      ...loaded,
      reservations: loaded.reservations.map((b) =>
        moved[b.id] ? { ...b, ...moved[b.id] } : b
      ),
    };
  }, [loaded, moved]);
  const professionalId = week?.selected ?? '';
  const move = async (b: Booking, startsAt: string, endsAt: string) => {
    setMoved((m) => ({
      ...m,
      [b.id]: { starts_at: startsAt, ends_at: endsAt },
    }));
    const result = await moveBooking(b, startsAt, endsAt);
    if (result.ok) {
      undo.current = [
        ...undo.current.slice(-19),
        { kind: 'moved', booking: b, startsAt: b.starts_at, endsAt: b.ends_at },
      ];
      refresh((value) => value + 1);
    } else {
      toast.error(result.error);
      setMoved((m) => {
        const rest = { ...m };
        delete rest[b.id];
        return rest;
      });
    }
  };
  // Clear a move once the loaded week already has the new times.
  useEffect(() => {
    if (!loaded) return;
    setMoved((m) => {
      const keep = Object.fromEntries(
        Object.entries(m).filter(([id, t]) => {
          const b = loaded.reservations.find((r) => r.id === id);
          return b && Date.parse(b.starts_at) !== Date.parse(t.starts_at);
        })
      );
      return Object.keys(keep).length === Object.keys(m).length ? m : keep;
    });
  }, [loaded]);
  // Ctrl+Z / ⌘Z brings back the last deleted booking or undoes the last move.
  const undoing = useRef(false);
  useEffect(() => {
    const onKey = async (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'z') return;
      const el = event.target as HTMLElement | null;
      if (
        el?.closest('input, textarea, select, [contenteditable="true"]') ||
        document.querySelector('[data-slot="sheet-content"]')
      )
        return;
      const last = undo.current.at(-1);
      if (!last || undoing.current) return;
      event.preventDefault();
      undoing.current = true;
      try {
        const result =
          last.kind === 'deleted'
            ? await restoreBooking(last.booking, last.professional)
            : await moveBooking(last.booking, last.startsAt, last.endsAt);
        if (result.ok) {
          undo.current = undo.current.slice(0, -1);
          toast.success(
            last.kind === 'deleted'
              ? 'Agendamento restaurado.'
              : 'Agendamento voltou ao horário anterior.'
          );
          refresh((value) => value + 1);
        } else toast.error(result.error);
      } finally {
        undoing.current = false;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const desktop = useDesktop();
  const start = week ? civilDate(week.week) : null;
  // ‹ › step from the week asked for, not the one still on screen, so quick
  // clicks while a week loads are not lost.
  const anchor = (date ? civilDate(date) : null) ?? start;
  function navigate(ms: number | '') {
    setDate(ms === '' ? '' : civilKey(ms));
  }
  const selectedName =
    week?.professionals.find((p) => p.id === week.selected)?.name ?? '';
  const newBooking = () => {
    if (!week || start === null) return;
    const today = civilDate(week.today);
    const inWeek =
      today !== null && today >= start && today < addDays(start, 7);
    setTarget({ mode: 'new', date: civilKey(inWeek ? today : start) });
  };
  return (
    <div className="space-y-4 md:space-y-6" aria-labelledby="agenda-title">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 id="agenda-title" className="text-foreground text-2xl font-bold">
            Agenda
          </h1>
          <p className="text-muted-foreground mt-1 hidden text-sm sm:block">
            Agendamentos, expediente e horários ocupados.
          </p>
        </div>
        {week && start !== null && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <GooglePanel
              key={`google/${week.selected}`}
              professionalId={week.selected}
              professionalName={selectedName}
              autoOpen={
                googleResult === 'connected' || googleResult === 'scopes'
              }
              onChanged={() => refresh((value) => value + 1)}
            />
            {week.canEdit && (
              <PolicyEditor
                key={week.selected}
                week={week}
                refreshing={result?.key !== key}
                onSaved={() => {
                  toast.success('Expediente salvo.');
                  refresh((value) => value + 1);
                }}
              />
            )}
            <Button
              type="button"
              className="hidden md:inline-flex"
              onClick={newBooking}
            >
              <Plus className="size-4" /> Novo agendamento
            </Button>
          </div>
        )}
      </div>
      {error && (
        <div className="flex h-64 flex-col items-center justify-center gap-2">
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
          <Button
            variant="outline"
            onClick={() => {
              setProfessional('');
              navigate('');
              refresh(version + 1);
            }}
          >
            Tentar novamente
          </Button>
        </div>
      )}
      {!week && !error && (
        <div
          role="status"
          aria-label="Carregando semana"
          className="flex h-64 items-center justify-center"
        >
          <Loader2 className="text-primary size-6 animate-spin" />
        </div>
      )}
      {week && start !== null && (
        <>
          <div className="hidden gap-3 md:flex md:flex-col lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div className="border-border bg-card flex items-center rounded-lg border">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="rounded-r-none"
                  aria-label="Semana anterior"
                  onClick={() =>
                    anchor !== null && navigate(addDays(anchor, -7))
                  }
                >
                  <ChevronLeft className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="border-border rounded-none border-x"
                  onClick={() => navigate('')}
                >
                  Hoje
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="rounded-l-none"
                  aria-label="Próxima semana"
                  onClick={() =>
                    anchor !== null && navigate(addDays(anchor, 7))
                  }
                >
                  <ChevronRight className="size-4" />
                </Button>
              </div>
              <h2 className="text-foreground text-base font-semibold">
                {shortDate.format(start)} –{' '}
                {shortDate.format(addDays(start, 6))}
                <span className="text-muted-foreground ml-1.5 font-normal">
                  {week.week.slice(0, 4)}
                </span>
              </h2>
              {loading && (
                <Loader2
                  aria-label="Carregando semana"
                  className="text-muted-foreground size-4 animate-spin"
                />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="border-border bg-card text-muted-foreground inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs">
                <span
                  aria-hidden="true"
                  className={`size-1.5 rounded-full ${week.google.status === 'active' ? 'bg-emerald-500' : 'bg-muted-foreground/50'}`}
                />
                {week.google.status === 'active'
                  ? `Google: ${week.google.calendarName ?? 'agenda'}`
                  : 'Agenda interna'}
              </span>
              <span className="border-border bg-card text-muted-foreground inline-flex items-center rounded-full border px-2.5 py-1 text-xs">
                {week.policy
                  ? `${week.policy.durationMinutes} min por atendimento`
                  : 'Expediente não configurado'}
              </span>
              {week.professionals.length > 1 ? (
                <Select
                  value={week.selected}
                  onValueChange={(v) => v && setProfessional(v as string)}
                >
                  <SelectTrigger
                    aria-label="Profissional"
                    className="bg-card min-w-44"
                  >
                    <SelectValue>{selectedName}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {week.professionals.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <span className="border-border bg-card text-foreground inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium">
                  {selectedName}
                </span>
              )}
            </div>
          </div>
          {week.professionals.length > 1 && (
            <Select
              value={week.selected}
              onValueChange={(v) => v && setProfessional(v as string)}
            >
              <SelectTrigger
                aria-label="Profissional"
                className="bg-card w-full md:hidden"
              >
                <SelectValue>{selectedName}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {week.professionals.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <div
            aria-busy={loading}
            className={`transition-opacity ${loading ? 'opacity-60' : ''}`}
          >
            {desktop !== true && (
              <MobileDay
                start={start}
                today={week.today}
                timeZone={week.timeZone}
                policy={week.policy}
                reservations={week.reservations}
                selected={weekDayFor(start, week.today, pickedDay)}
                onSelect={setPickedDay}
                onWeek={(ms) => {
                  setPickedDay(ms === '' ? null : ms);
                  navigate(ms);
                }}
                onJump={(value) => {
                  setPickedDay(civilDate(value));
                  setDate(value);
                }}
                onOpen={(booking) => setTarget({ mode: 'edit', booking })}
                onNew={(date, time) => setTarget({ mode: 'new', date, time })}
              />
            )}
            {desktop !== false && (
              <WeekGrid
                start={start}
                today={week.today}
                timeZone={week.timeZone}
                policy={week.policy}
                reservations={week.reservations}
                onOpen={(booking) => setTarget({ mode: 'edit', booking })}
                onNew={(date, time) => setTarget({ mode: 'new', date, time })}
                onMove={week.canEdit ? move : undefined}
              />
            )}
          </div>
          <BookingSheet
            target={target}
            professionalId={week.selected}
            professionalName={
              week.professionals.find((p) => p.id === week.selected)?.name ?? ''
            }
            timeZone={week.timeZone}
            defaultDuration={week.policy?.durationMinutes ?? 30}
            googleCalendar={
              week.google.status === 'active'
                ? (week.google.calendarName ?? 'Google')
                : null
            }
            onClose={() => setTarget(null)}
            onDeleted={(booking) => {
              undo.current = [
                ...undo.current.slice(-19),
                { kind: 'deleted', booking, professional: professionalId },
              ];
            }}
            onRefresh={() => refresh((value) => value + 1)}
            onSaved={(message) => {
              setTarget(null);
              toast.success(message);
              refresh((value) => value + 1);
            }}
          />
        </>
      )}
    </div>
  );
}
function AgendaContent() {
  const { accountId, user, accountRole, accountStatus } = useAuth();
  const params = useSearchParams();
  const router = useRouter();
  const googleResult = params.get('google');
  const rawProfessional = params.get('professional') ?? '';
  const initialProfessional = /^[\da-f-]{36}$/i.test(rawProfessional)
    ? rawProfessional
    : '';
  // Start loading the week while the session is still being read; the
  // Calendar picks up the same request instead of waiting for it.
  useState(() => {
    if (typeof window !== 'undefined')
      void loadWeek(weekUrl(initialProfessional, ''), 30_000);
  });
  const accountKey = `${user?.id}/${accountId}/${accountRole}`;
  // Result of the Google sign-in redirect: show once, then clean the URL.
  useEffect(() => {
    if (!googleResult) return;
    const [ok, message] = googleResults[googleResult] ?? googleResults.failed;
    if (ok) toast.success(message);
    else toast.error(message);
    router.replace('/agenda', { scroll: false });
  }, [googleResult, router]);
  if (accountStatus === 'loading') {
    return (
      <div
        role="status"
        aria-label="Carregando Agenda"
        className="flex h-64 items-center justify-center"
      >
        <Loader2 className="text-primary size-6 animate-spin" />
      </div>
    );
  }
  return (
    <Calendar
      key={accountKey}
      account={accountKey}
      initialProfessional={initialProfessional}
      googleResult={googleResult}
    />
  );
}

export default function AgendaPage() {
  return (
    <Suspense
      fallback={
        <div
          role="status"
          aria-label="Carregando Agenda"
          className="flex h-64 items-center justify-center"
        >
          <Loader2 className="text-primary size-6 animate-spin" />
        </div>
      }
    >
      <AgendaContent />
    </Suspense>
  );
}

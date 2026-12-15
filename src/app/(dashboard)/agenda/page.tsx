'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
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
import { BookingSheet, type BookingTarget } from '@/aglabs/agenda/ui/booking-sheet';
import { GooglePanel } from '@/aglabs/agenda/ui/google-panel';
import { MobileDay, weekDayFor } from '@/aglabs/agenda/ui/mobile-day';
import { WeekGrid } from '@/aglabs/agenda/ui/week-grid';
import type { Booking, GoogleSummary } from '@/aglabs/agenda/ui/types';

type Week = {
  professionals: { id: string; name: string }[];
  selected: string;
  policy: SchedulingPolicy | null;
  timeZone: string;
  week: string;
  today: string;
  canEdit: boolean;
  reservations: Booking[];
  google: GoogleSummary;
};

const googleResults: Record<string, [boolean, string]> = {
  connected: [true, 'Conta Google conectada. Escolha a agenda para sincronizar.'],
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
          <Button type="button" variant="outline" aria-disabled={refreshing} aria-label="Expediente" />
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
  initialProfessional,
  googleResult,
}: {
  initialProfessional: string;
  googleResult: string | null;
}) {
  const [date, setDate] = useState('');
  const [professional, setProfessional] = useState(initialProfessional);
  const [target, setTarget] = useState<BookingTarget | null>(null);
  const [pickedDay, setPickedDay] = useState<number | null>(null);
  const [version, refresh] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    scope?: string;
    data?: Week;
    error?: string;
  }>();
  const scope = `${professional}/${date}`;
  const key = `${scope}/${version}`;
  useEffect(() => {
    const abort = new AbortController();
    const q = new URLSearchParams();
    if (professional) q.set('professional', professional);
    if (date) q.set('week', date);
    fetch(`/api/aglabs/agenda?${q}`, {
      cache: 'no-store',
      signal: abort.signal,
    })
      .then(async (response) => {
        if (!response.ok)
          return {
            key,
            error: [403, 404].includes(response.status)
              ? 'Agenda indisponível para esta empresa ou perfil.'
              : 'Não foi possível carregar a Agenda.',
          };
        return { key, scope, data: (await response.json()) as Week };
      })
      .then((value) => {
        if (!abort.signal.aborted) setResult(value);
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setResult({ key, error: 'Não foi possível carregar a Agenda.' });
      });
    return () => abort.abort();
  }, [date, professional, key, scope]);
  const week = result?.scope === scope && result.data ? result.data : undefined;
  const error = result?.key === key ? result.error : undefined;
  const start = week ? civilDate(week.week) : null;
  function navigate(ms: number | '') {
    setDate(ms === '' ? '' : civilKey(ms));
  }
  const selectedName =
    week?.professionals.find((p) => p.id === week.selected)?.name ?? '';
  const newBooking = () => {
    if (!week || start === null) return;
    const today = civilDate(week.today);
    const inWeek = today !== null && today >= start && today < addDays(start, 7);
    setTarget({ mode: 'new', date: civilKey(inWeek ? today : start) });
  };
  return (
    <div className="space-y-4 md:space-y-6" aria-labelledby="agenda-title">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 id="agenda-title" className="text-2xl font-bold text-foreground">
            Agenda
          </h1>
          <p className="mt-1 hidden text-sm text-muted-foreground sm:block">
            Agendamentos, expediente e horários ocupados.
          </p>
        </div>
        {week && start !== null && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <GooglePanel
              key={`google/${week.selected}`}
              professionalId={week.selected}
              professionalName={selectedName}
              autoOpen={googleResult === 'connected' || googleResult === 'scopes'}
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
            <Button type="button" className="hidden md:inline-flex" onClick={newBooking}>
              <Plus className="size-4" /> Novo agendamento
            </Button>
          </div>
        )}
      </div>
      {error && (
        <div className="flex h-64 flex-col items-center justify-center gap-2">
          <p role="alert" className="text-sm text-destructive">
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
        <div role="status" aria-label="Carregando semana" className="flex h-64 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      )}
      {week && start !== null && (
        <>
          <div className="hidden gap-3 md:flex md:flex-col lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center rounded-lg border border-border bg-card">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="rounded-r-none"
                  aria-label="Semana anterior"
                  onClick={() => navigate(addDays(start, -7))}
                >
                  <ChevronLeft className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="rounded-none border-x border-border"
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
                  onClick={() => navigate(addDays(start, 7))}
                >
                  <ChevronRight className="size-4" />
                </Button>
              </div>
              <h2 className="text-base font-semibold text-foreground">
                {shortDate.format(start)} – {shortDate.format(addDays(start, 6))}
                <span className="ml-1.5 font-normal text-muted-foreground">
                  {week.week.slice(0, 4)}
                </span>
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground">
                <span
                  aria-hidden="true"
                  className={`size-1.5 rounded-full ${week.google.status === 'active' ? 'bg-emerald-500' : 'bg-muted-foreground/50'}`}
                />
                {week.google.status === 'active'
                  ? `Google: ${week.google.calendarName ?? 'agenda'}`
                  : 'Agenda interna'}
              </span>
              <span className="inline-flex items-center rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground">
                {week.policy
                  ? `${week.policy.durationMinutes} min por atendimento`
                  : 'Expediente não configurado'}
              </span>
              {week.professionals.length > 1 ? (
                <Select
                  value={week.selected}
                  onValueChange={(v) => v && setProfessional(v as string)}
                >
                  <SelectTrigger aria-label="Profissional" className="min-w-44 bg-card">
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
                <span className="inline-flex items-center rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground">
                  {selectedName}
                </span>
              )}
            </div>
          </div>
          {week.professionals.length > 1 && (
            <Select value={week.selected} onValueChange={(v) => v && setProfessional(v as string)}>
              <SelectTrigger aria-label="Profissional" className="w-full bg-card md:hidden">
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
          <WeekGrid
            start={start}
            today={week.today}
            timeZone={week.timeZone}
            policy={week.policy}
            reservations={week.reservations}
            onOpen={(booking) => setTarget({ mode: 'edit', booking })}
            onNew={(date, time) => setTarget({ mode: 'new', date, time })}
          />
          <BookingSheet
            target={target}
            professionalId={week.selected}
            professionalName={
              week.professionals.find((p) => p.id === week.selected)?.name ?? ''
            }
            timeZone={week.timeZone}
            defaultDuration={week.policy?.durationMinutes ?? 30}
            googleCalendar={
              week.google.status === 'active' ? (week.google.calendarName ?? 'Google') : null
            }
            onClose={() => setTarget(null)}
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
  const initialProfessional = params.get('professional') ?? '';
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
      <div role="status" aria-label="Carregando Agenda" className="flex h-64 items-center justify-center">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
    );
  }
  return (
    <Calendar
      key={`${user?.id}/${accountId}/${accountRole}`}
      initialProfessional={/^[\da-f-]{36}$/i.test(initialProfessional) ? initialProfessional : ''}
      googleResult={googleResult}
    />
  );
}

export default function AgendaPage() {
  return (
    <Suspense
      fallback={
        <div role="status" aria-label="Carregando Agenda" className="flex h-64 items-center justify-center">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
      }
    >
      <AgendaContent />
    </Suspense>
  );
}

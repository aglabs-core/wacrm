'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Unplug,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';

type Connection = {
  status:
    'disconnected' | 'calendar_required' | 'active' | 'reconnect_required';
  googleAccount?: string | null;
  calendarId?: string | null;
  calendarName?: string | null;
  lastSyncedAt?: string | null;
  lastError?: string | null;
};
type State = {
  configured: boolean;
  canManage: boolean;
  connection: Connection;
  queue: { pending: number; failed: number };
  calendars?: { id: string; name: string; primary: boolean }[];
  calendarsError?: string;
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4">
      <rect
        x="3"
        y="4"
        width="18"
        height="17"
        rx="3"
        fill="#fff"
        stroke="#4285F4"
        strokeWidth="1.6"
      />
      <rect x="3" y="4" width="18" height="5" rx="2" fill="#4285F4" />
      <text
        x="12"
        y="18.3"
        textAnchor="middle"
        fontSize="8.5"
        fontWeight="700"
        fill="#34A853"
      >
        31
      </text>
    </svg>
  );
}

const dateTime = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export function GooglePanel({
  professionalId,
  professionalName,
  autoOpen,
  onChanged,
}: {
  professionalId: string;
  professionalName: string;
  autoOpen: boolean;
  onChanged: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(autoOpen);
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [chosen, setChosen] = useState('');
  const [changing, setChanging] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const load = useCallback(
    async (calendars: boolean) => {
      setError('');
      try {
        const q = new URLSearchParams({ professional: professionalId });
        if (calendars) q.set('calendars', '1');
        const response = await fetch(`/api/aglabs/agenda/google?${q}`, {
          cache: 'no-store',
        });
        if (!response.ok) throw new Error();
        const data = (await response.json()) as State;
        setState(data);
        if (data.calendars?.length)
          setChosen(
            (current) =>
              current ||
              data.connection.calendarId ||
              data.calendars?.find((c) => c.primary)?.id ||
              data.calendars![0].id
          );
        return data;
      } catch {
        setError('Não foi possível carregar a conexão com o Google.');
        return null;
      }
    },
    [professionalId]
  );

  // Summary for the trigger badge; the calendar list only when the panel opens.
  useEffect(() => {
    let active = true;
    const q = new URLSearchParams({ professional: professionalId });
    fetch(`/api/aglabs/agenda/google?${q}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: State | null) => {
        if (active && data) setState(data);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [professionalId]);

  const status = state?.connection.status ?? 'disconnected';
  const needsList = open && (status === 'calendar_required' || changing);
  useEffect(() => {
    if (!needsList) return;
    // Loading the list is a side effect of opening the panel.
    void load(true);
  }, [needsList, load]);

  async function act(action: string, extra: object = {}) {
    setBusy(action);
    setError('');
    try {
      const response = await fetch('/api/aglabs/agenda/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          professional: professionalId,
          ...extra,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível concluir. Tente novamente.');
        return false;
      }
      await load(false);
      onChanged();
      return true;
    } catch {
      setError('Sem conexão. Tente novamente.');
      return false;
    } finally {
      setBusy('');
    }
  }

  // Full navigation: the API route redirects to Google's consent screen.
  const connectHref = `/api/aglabs/agenda/google/connect?professional=${encodeURIComponent(professionalId)}`;
  const connection = state?.connection;
  const dot =
    status === 'active'
      ? connection?.lastError || state?.queue.failed
        ? 'bg-amber-500'
        : 'bg-emerald-500'
      : status === 'disconnected'
        ? ''
        : 'bg-amber-500';

  const calendarChooser = state?.calendars ? (
    <div className="space-y-2">
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Agenda do Google usada para {professionalName}
        <select
          className="bg-background h-9 rounded-md border px-2"
          value={chosen}
          onChange={(e) => setChosen(e.target.value)}
        >
          {state.calendars.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.primary ? ' (principal)' : ''}
            </option>
          ))}
        </select>
      </label>
      <p className="text-muted-foreground text-xs">
        Os agendamentos futuros do CRM serão enviados para ela, e os eventos
        dela passam a ocupar horários na Agenda.
      </p>
      <div className="flex justify-end gap-2">
        {changing && (
          <Button
            type="button"
            variant="outline"
            onClick={() => setChanging(false)}
          >
            Voltar
          </Button>
        )}
        <Button
          type="button"
          disabled={!chosen || !!busy}
          onClick={async () => {
            if (await act('select', { calendarId: chosen })) {
              setChanging(false);
              toast.success('Google Agenda conectado e sincronizado.');
            }
          }}
        >
          {busy === 'select' && <Loader2 className="size-4 animate-spin" />}
          Usar esta agenda
        </Button>
      </div>
    </div>
  ) : state?.calendarsError ? (
    <p role="alert" className="text-destructive text-sm">
      {state.calendarsError}
    </p>
  ) : (
    <p role="status" className="text-muted-foreground text-sm">
      Carregando agendas do Google…
    </p>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={(next, event) => {
        if (busy) {
          event.cancel();
          return;
        }
        setOpen(next);
        if (next) {
          setChanging(false);
          setConfirmDisconnect(false);
          void load(false);
        }
      }}
    >
      <SheetTrigger
        render={
          <Button type="button" variant="outline" aria-label="Google Agenda" />
        }
      >
        <GoogleMark /> <span className="hidden sm:inline">Google Agenda</span>
        {dot && (
          <span className={`size-2 rounded-full ${dot}`} aria-hidden="true" />
        )}
      </SheetTrigger>
      <SheetContent
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[30rem]"
        showCloseButton={false}
        initialFocus={title}
      >
        <div className="border-b px-4 py-4 pr-14 sm:px-5">
          <SheetTitle
            ref={title}
            tabIndex={-1}
            className="flex items-center gap-2 text-lg font-semibold outline-none"
          >
            <GoogleMark /> Google Agenda
          </SheetTitle>
          <SheetDescription>{professionalName}</SheetDescription>
          <SheetClose
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-4 right-4"
                aria-label="Fechar Google Agenda"
                disabled={!!busy}
              />
            }
          >
            <X className="size-4" />
          </SheetClose>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 text-sm sm:px-5">
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {!state && !error && (
            <div
              role="status"
              aria-label="Carregando"
              className="flex h-32 items-center justify-center"
            >
              <Loader2 className="text-primary size-5 animate-spin" />
            </div>
          )}
          {state && !state.configured && (
            <p className="text-muted-foreground">
              A integração com o Google Agenda ainda não foi configurada neste
              servidor.
            </p>
          )}
          {state?.configured && status === 'disconnected' && (
            <>
              <p className="text-muted-foreground">
                Conecte uma conta Google para manter esta agenda igual nos dois
                lados.
              </p>
              <ul className="border-border bg-muted/40 space-y-2.5 rounded-lg border p-3">
                {[
                  'Agendamentos criados, remarcados ou desmarcados no CRM vão para o Google.',
                  'Compromissos marcados ou alterados pelo celular aparecem aqui em até 1 minuto.',
                  'Horários ocupados no Google não ficam livres no CRM.',
                ].map((item) => (
                  <li key={item} className="flex gap-2">
                    <CheckCircle2 className="text-primary mt-0.5 size-4 shrink-0" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              {!state.canManage && (
                <p className="text-muted-foreground">
                  Peça a um administrador para conectar.
                </p>
              )}
            </>
          )}
          {state?.configured && status === 'reconnect_required' && (
            <>
              <p className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />O acesso ao
                Google expirou ou foi removido. As alterações do CRM ficam
                guardadas e serão enviadas quando você reconectar.
              </p>
            </>
          )}
          {state?.configured && status === 'calendar_required' && (
            <>
              <p className="flex items-center gap-2">
                <CheckCircle2 className="size-4 text-emerald-600" />
                Conta conectada
                {connection?.googleAccount
                  ? `: ${connection.googleAccount}`
                  : ''}
                .
              </p>
              {state.canManage ? (
                calendarChooser
              ) : (
                <p className="text-muted-foreground">
                  Um administrador precisa escolher a agenda.
                </p>
              )}
            </>
          )}
          {state?.configured && status === 'active' && (
            <>
              <dl className="border-border bg-muted/40 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg border p-3">
                <dt className="text-muted-foreground">Conta</dt>
                <dd className="truncate">{connection?.googleAccount ?? '—'}</dd>
                <dt className="text-muted-foreground">Agenda</dt>
                <dd className="truncate">{connection?.calendarName ?? '—'}</dd>
                <dt className="text-muted-foreground">Sincronizado</dt>
                <dd>
                  {connection?.lastSyncedAt
                    ? dateTime.format(new Date(connection.lastSyncedAt))
                    : 'aguardando'}
                </dd>
              </dl>
              {(state.queue.pending > 0 ||
                state.queue.failed > 0 ||
                connection?.lastError) && (
                <div className="space-y-1 rounded-md border p-2.5 text-xs">
                  {state.queue.pending > 0 && (
                    <p>
                      {state.queue.pending} alteração(ões) aguardando envio ao
                      Google.
                    </p>
                  )}
                  {state.queue.failed > 0 && (
                    <p className="text-destructive">
                      {state.queue.failed} alteração(ões) não foram aceitas pelo
                      Google. Use Sincronizar agora para tentar de novo.
                    </p>
                  )}
                  {connection?.lastError && (
                    <p className="text-destructive">{connection.lastError}</p>
                  )}
                </div>
              )}
              {changing && calendarChooser}
            </>
          )}
        </div>
        {state?.configured && state.canManage && !changing && (
          <div className="bg-popover border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
            {confirmDisconnect ? (
              <div className="space-y-2">
                <p className="text-muted-foreground text-xs">
                  Os agendamentos do CRM continuam aqui e os eventos já criados
                  continuam no Google. Compromissos que vieram só do Google
                  deixam de aparecer no CRM.
                </p>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => setConfirmDisconnect(false)}
                  >
                    Voltar
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={!!busy}
                    onClick={async () => {
                      if (await act('disconnect')) {
                        setConfirmDisconnect(false);
                        toast.success('Google Agenda desconectado.');
                      }
                    }}
                  >
                    {busy === 'disconnect' && (
                      <Loader2 className="size-4 animate-spin" />
                    )}
                    Desconectar
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {status !== 'disconnected' && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-destructive mr-auto"
                    disabled={!!busy}
                    onClick={() => setConfirmDisconnect(true)}
                  >
                    <Unplug className="size-4" /> Desconectar
                  </Button>
                )}
                {status === 'disconnected' && (
                  <>
                    <SheetClose
                      render={<Button type="button" variant="outline" />}
                    >
                      Fechar
                    </SheetClose>
                    <Button
                      nativeButton={false}
                      render={<a href={connectHref} />}
                    >
                      <GoogleMark /> Conectar Google Agenda
                    </Button>
                  </>
                )}
                {status === 'reconnect_required' && (
                  <Button
                    nativeButton={false}
                    render={<a href={connectHref} />}
                  >
                    <GoogleMark /> Reconectar
                  </Button>
                )}
                {status === 'active' && (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!!busy}
                      onClick={() => setChanging(true)}
                    >
                      Trocar agenda
                    </Button>
                    <Button
                      type="button"
                      disabled={!!busy}
                      onClick={async () => {
                        if (await act('sync'))
                          toast.success('Agenda sincronizada.');
                      }}
                    >
                      {busy === 'sync' ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <RefreshCw className="size-4" />
                      )}
                      Sincronizar agora
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

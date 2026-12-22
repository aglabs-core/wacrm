'use client';

// AG LABS: Agenda → Configurações (same style as Tom's settings): Expediente,
// Regras de agendamento and Mensagens automáticas, each in its own view.
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  Bell,
  Cake,
  CalendarClock,
  HeartHandshake,
  MessageSquareHeart,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import {
  COMPACT_TEXTAREA,
  Group,
  PanelHeader,
  Row,
} from '@/aglabs/components/settings-rows';
import {
  parsePolicy,
  type SchedulingPolicy,
  type Shift,
} from '@/aglabs/agenda/policy';
import {
  MESSAGE_INFO,
  MESSAGE_KINDS,
  type MessageKind,
} from '@/aglabs/agenda/message-info';
import type { Week } from './types';

const DAY_NAMES = [
  'Segunda',
  'Terça',
  'Quarta',
  'Quinta',
  'Sexta',
  'Sábado',
  'Domingo',
];
const DAY_SHORT = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

const TIME_ZONES: [string, string][] = [
  ['America/Sao_Paulo', 'Brasília (São Paulo, Goiás, Sul e Sudeste)'],
  ['America/Bahia', 'Salvador'],
  ['America/Fortaleza', 'Fortaleza'],
  ['America/Recife', 'Recife'],
  ['America/Belem', 'Belém'],
  ['America/Cuiaba', 'Cuiabá'],
  ['America/Campo_Grande', 'Campo Grande'],
  ['America/Manaus', 'Manaus'],
  ['America/Porto_Velho', 'Porto Velho'],
  ['America/Boa_Vista', 'Boa Vista'],
  ['America/Rio_Branco', 'Rio Branco'],
  ['America/Noronha', 'Fernando de Noronha'],
];

const MESSAGE_ICONS: Record<MessageKind, typeof Bell> = {
  reminder: Bell,
  birthday: Cake,
  miss_you: HeartHandshake,
  feedback: MessageSquareHeart,
};

type Message = {
  kind: MessageKind;
  label: string;
  description: string;
  defaultBody: string;
  body: string;
  enabled: boolean;
};

// Messages are read once per page and kept here, so opening Configurações
// shows them at once; each opening still refreshes them quietly.
let cachedMessages: Message[] | null = null;
let pendingMessages: Promise<Message[]> | null = null;

function fetchMessages(): Promise<Message[]> {
  if (pendingMessages) return pendingMessages;
  pendingMessages = fetch('/api/aglabs/agenda/messages', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
    .then((data: { messages: Message[] }) => {
      cachedMessages = data.messages;
      return data.messages;
    })
    .finally(() => {
      pendingMessages = null;
    });
  return pendingMessages;
}

type View = 'main' | 'hours' | 'rules' | MessageKind;

const SAMPLE = {
  nome: 'Ana Paula Ferreira',
  primeiro_nome: 'Ana',
  data: '23/12/2026',
  dia_semana: 'Quarta-feira',
  hora: '14:30',
};

function normalizeTime(value: string) {
  return value.trim().replace(/^(\d{2})(\d{2})$/, '$1:$2');
}

/** "Seg a Sex", "Seg, Qua e Sex" or "Não configurado". */
function hoursSummary(policy: SchedulingPolicy | null) {
  const days = [...new Set((policy?.shifts ?? []).map((s) => s.day))].sort();
  if (!days.length) return 'Não configurado';
  const consecutive = days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  if (consecutive && days.length > 2)
    return `${DAY_SHORT[days[0] - 1]} a ${DAY_SHORT[days[days.length - 1] - 1]}`;
  const names = days.map((d) => DAY_SHORT[d - 1]);
  return names.length === 1
    ? names[0]
    : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
}

export function AgendaSettings({
  week,
  refreshing,
  onSaved,
}: {
  week: Week;
  refreshing: boolean;
  onSaved: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const initialPolicy: SchedulingPolicy = week.policy ?? {
    timeZone: week.timeZone,
    durationMinutes: 30,
    stepMinutes: 15,
    shifts: [],
  };
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>('main');
  const [draft, setDraft] = useState<SchedulingPolicy>(initialPolicy);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [messages, setMessagesState] = useState<Message[] | null>(
    () => cachedMessages
  );
  const setMessages = (
    next: Message[] | null | ((list: Message[] | null) => Message[] | null)
  ) =>
    setMessagesState((list) => {
      const value = typeof next === 'function' ? next(list) : next;
      if (value) cachedMessages = value;
      return value;
    });
  const [messageError, setMessageError] = useState(false);
  const [body, setBody] = useState('');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const professional =
    week.professionals.find((p) => p.id === week.selected)?.name ?? '';

  const loadMessages = () => {
    setMessageError(false);
    fetchMessages()
      .then((list) => setMessagesState(list))
      // Keep showing what was already loaded; flag only when there is none.
      .catch(() => setMessageError(cachedMessages === null));
  };

  // Read them in the background as soon as the Agenda opens.
  useEffect(() => {
    if (cachedMessages) return;
    const timer = window.setTimeout(() => {
      fetchMessages()
        .then((list) => setMessagesState(list))
        .catch(() => undefined);
    }, 300);
    return () => window.clearTimeout(timer);
  }, []);

  const go = (next: View) => {
    setStatus('');
    setDraft(initialPolicy);
    if (next !== 'main' && next !== 'hours' && next !== 'rules')
      setBody(messages?.find((m) => m.kind === next)?.body ?? '');
    setView(next);
  };

  const close = () => {
    if (!saving) setOpen(false);
  };

  const change = (index: number, value: Partial<Shift>) =>
    setDraft((state) => ({
      ...state,
      shifts: state.shifts.map((shift, i) =>
        i === index ? { ...shift, ...value } : shift
      ),
    }));

  const savePolicy = async () => {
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
        'Confira os horários: o início deve vir antes do fim e os turnos não podem se sobrepor.'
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
      setView('main');
      onSaved();
    } catch {
      setStatus(
        'Não foi possível salvar. Seus ajustes continuam aqui; tente novamente.'
      );
    } finally {
      setSaving(false);
    }
  };

  const putMessage = async (
    kind: MessageKind,
    patch: { enabled?: boolean; body?: string | null }
  ) => {
    const result = await fetch('/api/aglabs/agenda/messages', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, ...patch }),
    });
    const data = (await result.json().catch(() => ({}))) as {
      messages?: Message[];
      error?: string;
    };
    if (!result.ok || !data.messages)
      throw new Error(data.error ?? 'Não foi possível salvar.');
    setMessages(data.messages);
  };

  const toggle = async (kind: MessageKind, enabled: boolean) => {
    setMessages(
      (list) =>
        list?.map((m) => (m.kind === kind ? { ...m, enabled } : m)) ?? list
    );
    try {
      await putMessage(kind, { enabled });
      toast.success(enabled ? 'Mensagem ligada.' : 'Mensagem desligada.');
    } catch (err) {
      setMessages(
        (list) =>
          list?.map((m) =>
            m.kind === kind ? { ...m, enabled: !enabled } : m
          ) ?? list
      );
      toast.error(
        err instanceof Error ? err.message : 'Não foi possível salvar.'
      );
    }
  };

  const insertVariable = (variable: string) => {
    const el = bodyRef.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    const next = body.slice(0, start) + variable + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + variable.length, start + variable.length);
    });
  };

  const message =
    view !== 'main' && view !== 'hours' && view !== 'rules'
      ? messages?.find((m) => m.kind === view)
      : null;
  const titles: Record<'main' | 'hours' | 'rules', string> = {
    main: 'Configurações da Agenda',
    hours: 'Expediente',
    rules: 'Regras de agendamento',
  };
  const title = message
    ? message.label
    : titles[view as 'main' | 'hours' | 'rules'];
  const zoneOptions = TIME_ZONES.some(([z]) => z === draft.timeZone)
    ? TIME_ZONES
    : [[draft.timeZone, draft.timeZone] as [string, string], ...TIME_ZONES];
  const preview = body.replace(
    /\{(nome|primeiro_nome|profissional|data|dia_semana|hora)\}/g,
    (_, key: string) =>
      key === 'profissional' ? professional : SAMPLE[key as keyof typeof SAMPLE]
  );

  return (
    <Sheet
      open={open}
      onOpenChange={(next, event) => {
        if (saving || (next && refreshing)) {
          event.cancel();
          return;
        }
        if (next) {
          setDraft(initialPolicy);
          setStatus('');
          setView('main');
          loadMessages();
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
            aria-label="Configurações"
          />
        }
      >
        <Settings2 className="size-4" />
        <span className="hidden sm:inline">Configurações</span>
      </SheetTrigger>
      <SheetContent
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[26rem]"
        showCloseButton={false}
        initialFocus={heading}
      >
        <SheetTitle ref={heading} tabIndex={-1} className="sr-only">
          {title}
        </SheetTitle>
        <SheetDescription className="sr-only">{professional}</SheetDescription>
        <PanelHeader
          title={title}
          onBack={view === 'main' ? undefined : () => go('main')}
          onClose={close}
        />

        {view === 'main' && (
          <div className="aglabs-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4">
            <p className="text-muted-foreground px-1 pt-3 text-xs">
              {professional}
            </p>
            <Group title="Agenda">
              <Row
                icon={CalendarClock}
                label="Expediente"
                value={hoursSummary(week.policy)}
                onClick={() => go('hours')}
              />
              <Row
                icon={SlidersHorizontal}
                label="Regras de agendamento"
                value={
                  week.policy
                    ? `${week.policy.durationMinutes} min · a cada ${week.policy.stepMinutes}`
                    : 'Não configurado'
                }
                onClick={() => go('rules')}
              />
            </Group>
            <Group
              title="Mensagens automáticas"
              caption="Saem pelo WhatsApp da empresa, das 10h às 20h, uma vez por paciente, só para agendamentos com contato ligado."
            >
              {messageError && (
                <p className="text-destructive px-1 text-xs">
                  Não foi possível carregar.{' '}
                  <button
                    type="button"
                    className="underline"
                    onClick={loadMessages}
                  >
                    Tentar de novo
                  </button>
                </p>
              )}
              {!messages &&
                !messageError &&
                MESSAGE_KINDS.map((kind) => (
                  <Row
                    key={kind}
                    icon={MESSAGE_ICONS[kind]}
                    label={MESSAGE_INFO[kind].label}
                    hint={MESSAGE_INFO[kind].description}
                  >
                    <span
                      aria-hidden
                      className="bg-muted h-5 w-[5.5rem] animate-pulse rounded-full"
                    />
                  </Row>
                ))}
              {messages?.map((m) => (
                <Row
                  key={m.kind}
                  icon={MESSAGE_ICONS[m.kind]}
                  label={m.label}
                  hint={m.description}
                >
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground hover:bg-muted rounded-md px-1.5 py-1 text-xs font-medium"
                    onClick={() => go(m.kind)}
                  >
                    Editar
                  </button>
                  <Switch
                    checked={m.enabled}
                    onCheckedChange={(on) => void toggle(m.kind, on)}
                    aria-label={m.label}
                  />
                </Row>
              ))}
            </Group>
          </div>
        )}

        {view === 'rules' && (
          <PolicyForm
            status={status}
            saving={saving}
            onSave={savePolicy}
            onCancel={() => go('main')}
          >
            <fieldset
              disabled={saving}
              className="grid grid-cols-2 gap-3 text-sm"
            >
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
              <div className="col-span-2 flex min-w-0 flex-col gap-1.5 font-medium">
                <span id="agenda-zone">Fuso horário</span>
                <Select
                  value={draft.timeZone}
                  onValueChange={(v) =>
                    v && setDraft({ ...draft, timeZone: String(v) })
                  }
                >
                  <SelectTrigger
                    aria-labelledby="agenda-zone"
                    className="w-full"
                  >
                    <SelectValue>
                      {zoneOptions.find(([z]) => z === draft.timeZone)?.[1] ??
                        draft.timeZone}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {zoneOptions.map(([zone, label]) => (
                      <SelectItem key={zone} value={zone}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <p className="text-muted-foreground col-span-2 text-xs font-normal">
                A duração vale para novos agendamentos. &quot;Oferecer a
                cada&quot; é o intervalo entre os horários livres oferecidos.
              </p>
            </fieldset>
          </PolicyForm>
        )}

        {view === 'hours' && (
          <PolicyForm
            status={status}
            saving={saving}
            onSave={savePolicy}
            onCancel={() => go('main')}
          >
            <fieldset disabled={saving} className="text-sm">
              <p className="text-muted-foreground mb-2 text-xs">
                Adicione dois turnos para ter uma pausa. Dias sem turno ficam
                fechados.
              </p>
              <div className="divide-border divide-y rounded-lg border">
                {DAY_NAMES.map((day, index) => {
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
              <p className="text-muted-foreground mt-2 text-xs">
                Agendamentos já feitos não mudam.
              </p>
            </fieldset>
          </PolicyForm>
        )}

        {message && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="aglabs-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 text-sm">
              <p className="text-muted-foreground text-xs">
                {message.description}
              </p>
              <Textarea
                ref={bodyRef}
                aria-label="Texto da mensagem"
                rows={4}
                maxLength={1000}
                value={body}
                disabled={saving}
                onChange={(e) => setBody(e.target.value)}
                className={COMPACT_TEXTAREA}
              />
              <div
                className="flex flex-wrap gap-1.5"
                aria-label="Inserir no texto"
              >
                {[
                  '{nome}',
                  '{primeiro_nome}',
                  '{profissional}',
                  '{data}',
                  '{dia_semana}',
                  '{hora}',
                ].map((v) => (
                  <button
                    key={v}
                    type="button"
                    disabled={saving}
                    className="bg-muted hover:bg-muted/70 rounded-md px-2 py-0.5 font-mono text-[11px]"
                    onClick={() => insertVariable(v)}
                  >
                    {v}
                  </button>
                ))}
              </div>
              <div>
                <p className="text-muted-foreground mb-1 text-[11px] font-semibold tracking-wider uppercase">
                  Prévia
                </p>
                <p className="rounded-lg rounded-tr-none bg-[#d9fdd3] px-3 py-2 text-[13px] whitespace-pre-wrap text-neutral-900 dark:bg-[#005c4b] dark:text-neutral-50">
                  {preview || ' '}
                </p>
              </div>
            </div>
            <div className="border-border flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3">
              {body !== message.defaultBody && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={saving}
                  className="mr-auto"
                  onClick={() => setBody(message.defaultBody)}
                >
                  Restaurar padrão
                </Button>
              )}
              <Button
                size="sm"
                disabled={saving || !body.trim() || body === message.body}
                onClick={async () => {
                  setSaving(true);
                  try {
                    await putMessage(message.kind, { body });
                    toast.success('Mensagem salva.');
                    setView('main');
                  } catch (err) {
                    toast.error(
                      err instanceof Error
                        ? err.message
                        : 'Não foi possível salvar.'
                    );
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {saving ? 'Salvando…' : 'Salvar'}
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function PolicyForm({
  status,
  saving,
  onSave,
  onCancel,
  children,
}: {
  status: string;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
  children: React.ReactNode;
}) {
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <div className="aglabs-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        {children}
      </div>
      <div className="border-border border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {status && (
          <p role="alert" className="text-destructive mb-2 text-xs">
            {status}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={onCancel}
          >
            Cancelar
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? 'Salvando…' : 'Salvar'}
          </Button>
        </div>
      </div>
    </form>
  );
}

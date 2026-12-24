// AG LABS: Tom answers Agenda questions ("agenda de hoje", "quantos
// atendimentos tenho amanhã à tarde?", "quem tenho sexta?") from the CRM
// itself, like the Pedidos queries: appointments never go to the company's AI
// provider. It also prepares a reschedule ("amanhã à tarde não vou poder,
// remarque os clientes"): one message card per client; the managed agent
// (Bia) then reschedules when they answer, seeing what was sent. Recognises
// only explicit reads and that one request. Server only.
import { ATTENDANCE_LABEL, isAttendance } from './attendance';
import type { AccountContext } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { canUseModule } from '@/aglabs/modules/account-modules';
import type { AssistantAction } from '@/aglabs/assistant/protocol';
import {
  addDays,
  civilDate,
  civilKey,
  dateInZone,
  dayBoundary,
  monday,
  parsePolicy,
} from './policy';
import { localParts } from './time';

export type Period = 'manha' | 'tarde' | 'noite';
export type AgendaWhen =
  | { kind: 'day'; offset: number }
  | { kind: 'date'; day: string }
  | { kind: 'weekday'; weekday: number }
  | { kind: 'week'; offset: 0 | 1 };
export type AgendaQuestion =
  (AgendaWhen & { period?: Period; count?: true }) | { kind: 'next' };
export type RescheduleRequest = {
  when: Exclude<AgendaWhen, { kind: 'week' }>;
  period?: Period;
};

const DEFAULT_ZONE = 'America/Sao_Paulo';
const MAX_ROWS = 30;
const MAX_DRAFTS = 12;
const NEXT_DAYS = 30;
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const WEEKDAY_WORDS: Record<string, number> = {
  domingo: 0,
  segunda: 1,
  terca: 2,
  quarta: 3,
  quinta: 4,
  sexta: 5,
  sabado: 6,
};
const PERIOD_HOURS: Record<Period, [number, number]> = {
  manha: [0, 12],
  tarde: [12, 18],
  noite: [18, 24],
};
const PERIOD_LABEL: Record<Period, string> = {
  manha: 'de manhã',
  tarde: 'à tarde',
  noite: 'à noite',
};

function normalize(text: string) {
  return text
    .trim()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
}

const NOUN =
  '(?:atendimentos?|agendamentos?|consultas?|horarios?(?: marcados?)?|marcacoes|clientes?(?: marcad[oa]s?)?|pacientes?|compromissos?|reservas?|sessoes|sessao)';
const VERB =
  '(?:(?:eu |a gente )?(?:tenho|temos|tem|ha|teremos|terei|vou ter|vamos ter)(?: marcad[oa]s?)?)';
const PREP =
  '(?:de |para |pra |do dia |dia |da |do |na |no |nessa |nesta |esta |essa |neste |nesse |este |esse )';
const WHEN =
  '(?:hoje|depois de amanha|amanha|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{4})?|semana que vem|proxima semana|semana|(?:segunda|terca|quarta|quinta|sexta)(?:[- ]feira)?|sabado|domingo)';
const PERIOD_RE = '(?:de |a |pela |na |no |da |durante a )?(manha|tarde|noite)';

const CORE = new RegExp(
  `^(?:(?<agenda>\\/agenda|(?:a |minha |nossa )?agenda)|(?:(?:os |as |meus |minhas |nossos |nossas )?(?<noun>${NOUN})))?` +
    `(?:(?:^| )(?<verb>${VERB})(?<alg> alg(?:o|um|uma))?(?: (?<noun2>${NOUN}))?)?(?: na agenda)?` +
    `(?:(?:^| )${PREP}?(?<when>${WHEN}))?(?:(?:^| )${PERIOD_RE})?$`
);

function whenOf(word: string, today: string): AgendaWhen | null {
  if (word === 'hoje') return { kind: 'day', offset: 0 };
  if (word === 'amanha') return { kind: 'day', offset: 1 };
  if (word === 'depois de amanha') return { kind: 'day', offset: 2 };
  if (word === 'semana') return { kind: 'week', offset: 0 };
  if (word === 'semana que vem' || word === 'proxima semana')
    return { kind: 'week', offset: 1 };
  const weekday = WEEKDAY_WORDS[word.replace(/[- ]feira$/, '')];
  if (weekday !== undefined) return { kind: 'weekday', weekday };
  const date = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(word);
  if (!date) return null;
  const year =
    date[3] ?? (today.slice(0, 4) || String(new Date().getUTCFullYear()));
  const day = `${year}-${date[2].padStart(2, '0')}-${date[1].padStart(2, '0')}`;
  return civilDate(day) === null ? null : { kind: 'date', day };
}

export function parseAgendaQuestion(
  text: string,
  today = ''
): AgendaQuestion | null {
  let q = normalize(text);
  if (q.length > 80) return null;
  if (
    /^(?:\/proximos|(?:quais (?:sao )?)?(?:os )?proximos (?:agendamentos|atendimentos|horarios(?: marcados)?|consultas|clientes)|qual (?:e )?o proximo (?:agendamento|atendimento|horario|cliente|paciente))$/.test(
      q
    )
  )
    return { kind: 'next' };
  q = q
    .replace(
      /^(?:tom,? )?(?:(?:me )?(?:diz|fala|mostra|passa)(?: ai)? |ver |veja |consulta |confere |por favor,? )*/,
      ''
    )
    .replace(/,? por favor$/, '');
  let count = false;
  let asked = false;
  if (/^quant[oa]s? /.test(q)) {
    count = true;
    q = q.replace(/^quant[oa]s? /, '');
  } else if (
    /^(?:quais|qual|quem|o que)(?: (?:sao|e))?(?: (?:os|as|o|a))? /.test(q)
  ) {
    asked = true;
    q = q.replace(
      /^(?:quais|qual|quem|o que)(?: (?:sao|e))?(?: (?:os|as|o|a))? /,
      ''
    );
  } else if (/^como (?:esta|ta) /.test(q)) {
    q = q.replace(/^como (?:esta|ta) /, '');
  }
  const m = CORE.exec(q);
  if (!m?.groups) return null;
  const { agenda, verb, alg, when: whenWord } = m.groups;
  const noun = m.groups.noun ?? m.groups.noun2;
  const period = (m[m.length - 1] as Period | undefined) || undefined;
  if (!agenda && !noun && !(verb && (asked || alg || count))) return null;
  if (count && !noun) return null;
  if (!whenWord && !agenda && !noun) return null;
  const when = whenWord
    ? whenOf(whenWord, today)
    : ({ kind: 'day', offset: 0 } as const);
  if (!when) return null;
  if (period && when.kind === 'week') return null;
  return {
    ...when,
    ...(period ? { period } : {}),
    ...(count ? { count: true as const } : {}),
  };
}

const RESCHEDULE_INTENT =
  /\b(?:nao (?:vou|vamos|irei|iremos) (?:poder|conseguir|atender|estar)|nao (?:posso|podemos|consigo|conseguimos|estarei)|imprevisto|(?:preciso|precisamos|vou ter que|vamos ter que|tenho que|temos que) (?:remarcar|reagendar|desmarcar|cancelar)|remar(?:c|qu)\w*|reagend\w*|desmar(?:c|qu)\w*)/;
const DAY_WORD =
  '(hoje|depois de amanha|amanha|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{4})?|(?:segunda|terca|quarta|quinta|sexta)(?:[- ]feira)?|sabado|domingo)';

/** "amanhã à tarde não vou poder, remarque os clientes" → day and period. */
export function parseRescheduleRequest(
  text: string,
  today = ''
): RescheduleRequest | null {
  const q = normalize(text);
  if (q.length > 400 || !RESCHEDULE_INTENT.test(q)) return null;
  // Day then period ("amanha a tarde") or period then day ("a tarde de amanha").
  const dayFirst = new RegExp(
    `(?:^|[\\s,])(?:na |no |dia |de |para |pra )?${DAY_WORD}(?:[\\s,]+${PERIOD_RE})?(?=$|[\\s,.;!])`
  ).exec(q);
  const periodFirst = new RegExp(
    `(?:^|[\\s,])(?:a |pela |na |no )?(manha|tarde|noite) (?:de |do |da )?${DAY_WORD}(?=$|[\\s,.;!])`
  ).exec(q);
  let word: string | undefined;
  let period: Period | undefined;
  if (periodFirst && (!dayFirst || periodFirst.index <= dayFirst.index)) {
    period = periodFirst[1] as Period;
    word = periodFirst[2];
  } else if (dayFirst) {
    word = dayFirst[1];
    period = dayFirst[2] as Period | undefined;
  }
  if (!word) return null;
  const when = whenOf(word, today);
  if (!when || when.kind === 'week') return null;
  return { when, ...(period ? { period } : {}) };
}

type Row = {
  starts_at: string;
  ends_at: string;
  kind: string;
  source?: string | null;
  title: string | null;
  professional_id: string;
  contact_id: string | null;
  contact: { name: string | null; phone: string | null } | null;
  attendance_status?: string | null;
};

type Pro = { id: string; display_name: string; scheduling_policy: unknown };

function label(day: string) {
  const ms = civilDate(day)!;
  const [, m, d] = day.split('-');
  return `${WEEKDAYS[new Date(ms).getUTCDay()]}, ${d}/${m}`;
}

function line(row: Row, zone: string, names: Map<string, string> | null) {
  const start = localParts(Date.parse(row.starts_at), zone);
  const end = localParts(Date.parse(row.ends_at), zone);
  const who =
    row.kind === 'block'
      ? `Ocupado${row.title ? ` (${row.title})` : ''}`
      : (row.source === 'google' && row.title) ||
        row.contact?.name ||
        row.contact?.phone ||
        row.title ||
        'Cliente';
  const pro = names ? ` · ${names.get(row.professional_id) ?? ''}` : '';
  // Only the statuses that say something new; Marcado is the default.
  const status =
    row.kind !== 'block' &&
    isAttendance(row.attendance_status) &&
    row.attendance_status !== 'scheduled'
      ? ` (${ATTENDANCE_LABEL[row.attendance_status]})`
      : '';
  return {
    day: start.date,
    time: start.time,
    text: `- ${start.time}–${end.time} ${who}${status}${pro}`,
  };
}

function inPeriod(row: Row, zone: string, period: Period | undefined) {
  if (!period) return true;
  const hour = Number(
    localParts(Date.parse(row.starts_at), zone).time.slice(0, 2)
  );
  const [from, to] = PERIOD_HOURS[period];
  return hour >= from && hour < to;
}

/** The civil day of a relative "when" in the company's zone. */
function dayOf(
  when: Exclude<AgendaWhen, { kind: 'week' }>,
  today: string
): string {
  if (when.kind === 'date') return when.day;
  if (when.kind === 'day')
    return civilKey(addDays(civilDate(today)!, when.offset));
  const todayMs = civilDate(today)!;
  const ahead = (when.weekday - new Date(todayMs).getUTCDay() + 7) % 7;
  return civilKey(addDays(todayMs, ahead));
}

function dayTitle(day: string, today: string) {
  const tomorrow = civilKey(addDays(civilDate(today)!, 1));
  const relative = day === today ? 'hoje' : day === tomorrow ? 'amanhã' : null;
  return relative ? `${relative} (${label(day)})` : label(day);
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

type AgendaContext = {
  db: ReturnType<typeof supabaseAdmin>;
  pros: Pro[];
  zone: string;
  names: Map<string, string> | null;
};

async function agendaContext(
  account: AccountContext
): Promise<AgendaContext | string> {
  if (!(await canUseModule(account, 'agenda')))
    return 'A Agenda não está disponível para sua conta.';
  const db = supabaseAdmin();
  const pros = await db
    .from('aglabs_agenda_professionals')
    .select('id,display_name,scheduling_policy')
    .eq('account_id', account.accountId)
    .eq('active', true)
    .order('display_name')
    .limit(50);
  if (pros.error)
    return 'Não consegui consultar a Agenda agora. Tente novamente.';
  if (!pros.data.length) return 'A Agenda ainda não tem profissionais ativas.';
  const list = pros.data as Pro[];
  const zone = parsePolicy(list[0].scheduling_policy)?.timeZone ?? DEFAULT_ZONE;
  const names =
    list.length > 1 ? new Map(list.map((p) => [p.id, p.display_name])) : null;
  return { db, pros: list, zone, names };
}

async function reservations(
  ctx: AgendaContext,
  account: AccountContext,
  from: number,
  to: number
) {
  const result = await ctx.db
    .from('aglabs_agenda_reservations')
    .select(
      'starts_at,ends_at,kind,source,title,professional_id,contact_id,attendance_status,contact:contacts(name,phone)'
    )
    .eq('account_id', account.accountId)
    .in(
      'professional_id',
      ctx.pros.map((p) => p.id)
    )
    .is('cancelled_at', null)
    .gt('ends_at', new Date(from).toISOString())
    .lt('starts_at', new Date(to).toISOString())
    .order('starts_at')
    .limit(MAX_ROWS + 1);
  return result.error ? null : (result.data as unknown as Row[]);
}

/**
 * How many appointments are left today (from now to midnight, in the
 * Agenda's time zone), for Tom's line on Início. Null when the company has
 * no Agenda or it cannot be read: the line then just leaves it out.
 */
export async function agendaLeftToday(
  account: AccountContext,
  now = Date.now()
): Promise<number | null> {
  const ctx = await agendaContext(account);
  if (typeof ctx === 'string') return null;
  const today = dateInZone(now, ctx.zone);
  const { count, error } = await ctx.db
    .from('aglabs_agenda_reservations')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', account.accountId)
    .in(
      'professional_id',
      ctx.pros.map((p) => p.id)
    )
    .eq('kind', 'booking')
    .is('cancelled_at', null)
    .gt('starts_at', new Date(now).toISOString())
    .lt(
      'starts_at',
      new Date(
        dayBoundary(addDays(civilDate(today)!, 1), ctx.zone)
      ).toISOString()
    );
  return error ? null : (count ?? 0);
}

/** Text answer for Tom. Agent role and the module grant are required. */
export async function answerAgendaQuestion(
  account: AccountContext,
  question: AgendaQuestion,
  now = Date.now()
): Promise<string> {
  const ctx = await agendaContext(account);
  if (typeof ctx === 'string') return ctx;
  const { zone, names } = ctx;
  const today = dateInZone(now, zone);
  let from: number;
  let to: number;
  let title: string;
  let grouped = false;
  if (question.kind === 'next') {
    from = now;
    to = dayBoundary(addDays(civilDate(today)!, NEXT_DAYS), zone);
    title = 'Próximos agendamentos';
    grouped = true;
  } else if (question.kind === 'week') {
    const start =
      question.offset === 0
        ? civilDate(today)!
        : addDays(monday(civilDate(today)!), 7);
    const end = addDays(monday(start), 7);
    from = question.offset === 0 ? now : dayBoundary(start, zone);
    to = dayBoundary(end, zone);
    const last = civilKey(addDays(end, -1));
    title = `${question.offset === 0 ? 'Agenda desta semana' : 'Agenda da próxima semana'} (${label(civilKey(start)).slice(5)} a ${label(last).slice(5)})`;
    grouped = true;
  } else {
    const day = dayOf(question, today);
    from = dayBoundary(civilDate(day)!, zone);
    to = dayBoundary(addDays(civilDate(day)!, 1), zone);
    title = `Agenda de ${dayTitle(day, today)}${question.period ? ` ${PERIOD_LABEL[question.period]}` : ''}`;
  }

  const found = await reservations(ctx, account, from, to);
  if (!found) return 'Não consegui consultar a Agenda agora. Tente novamente.';
  const period = question.kind === 'next' ? undefined : question.period;
  const count = question.kind !== 'next' && question.count === true;
  const rows = found.filter(
    (r) =>
      inPeriod(r, zone, period) && (!(grouped || count) || r.kind === 'booking')
  );
  const bookings = rows.filter((r) => r.kind === 'booking').length;
  if (!rows.length)
    return `${title}: ${count ? 'nenhum atendimento marcado' : 'nenhum horário marcado'}.`;

  const lines: string[] = [];
  let lastDay = '';
  for (const row of rows.slice(0, MAX_ROWS)) {
    const { day, text } = line(row, zone, names);
    if (grouped && day !== lastDay) lines.push(`${label(day)}:`);
    lastDay = day;
    lines.push(text);
  }
  const more =
    rows.length > MAX_ROWS || found.length > MAX_ROWS
      ? '\nHá mais horários na aba Agenda.'
      : '';
  const head = count
    ? `${title}: ${plural(bookings, 'atendimento', 'atendimentos')}.`
    : `${title}:`;
  return `${head}\n${lines.join('\n')}${more}`;
}

export type ModuleAnswer = { reply: string; actions: AssistantAction[] };

function firstName(name: string | null | undefined) {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  return /^\+?\d/.test(first) ? '' : first;
}

/**
 * Tom's answer to "amanhã à tarde não vou poder, remarque": the affected
 * appointments and one message card per client (copied and opened in the
 * conversation; nothing is sent from here). The appointments stay until the
 * client picks a new time, so the managed agent reschedules them with its
 * Agenda tools, seeing the message the team sent.
 */
export async function answerRescheduleRequest(
  account: AccountContext,
  request: RescheduleRequest,
  now = Date.now()
): Promise<ModuleAnswer> {
  const ctx = await agendaContext(account);
  if (typeof ctx === 'string') return { reply: ctx, actions: [] };
  if (account.role === 'viewer')
    return {
      reply:
        'Seu acesso é só de leitura: peça a alguém da equipe para remarcar.',
      actions: [],
    };
  const today = dateInZone(now, ctx.zone);
  const day = dayOf(request.when, today);
  const from = Math.max(now, dayBoundary(civilDate(day)!, ctx.zone));
  const to = dayBoundary(addDays(civilDate(day)!, 1), ctx.zone);
  const when = `${dayTitle(day, today)}${request.period ? ` ${PERIOD_LABEL[request.period]}` : ''}`;
  const tomorrow = civilKey(addDays(civilDate(today)!, 1));
  const [, mm, dd] = day.split('-');
  const spoken = `${day === today ? 'hoje' : day === tomorrow ? 'amanhã' : `no dia ${dd}/${mm}`}${
    request.period ? ` ${PERIOD_LABEL[request.period]}` : ''
  }`;
  const found = await reservations(ctx, account, from, to);
  if (!found)
    return {
      reply: 'Não consegui consultar a Agenda agora. Tente novamente.',
      actions: [],
    };
  const rows = found.filter(
    (r) => r.kind === 'booking' && inPeriod(r, ctx.zone, request.period)
  );
  const openAgenda: AssistantAction = {
    kind: 'open',
    href: '/agenda',
    label: 'Bloquear na Agenda',
  };
  if (!rows.length) {
    return {
      reply: `Não há atendimentos marcados ${when}. Se quiser, bloqueie esse período na Agenda para ninguém marcar nele.`,
      actions: [openAgenda],
    };
  }

  const contactIds = [
    ...new Set(
      rows.map((r) => r.contact_id).filter((id): id is string => !!id)
    ),
  ];
  const [convs, company, attendant] = await Promise.all([
    contactIds.length
      ? ctx.db
          .from('conversations')
          .select('id,contact_id,last_message_at')
          .eq('account_id', account.accountId)
          .in('contact_id', contactIds)
          .order('last_message_at', { ascending: false, nullsFirst: false })
          .limit(200)
      : Promise.resolve({ data: [], error: null }),
    ctx.db
      .from('accounts')
      .select('name')
      .eq('id', account.accountId)
      .maybeSingle(),
    ctx.db
      .from('aglabs_attendants')
      .select('name,enabled,paused')
      .eq('account_id', account.accountId)
      .maybeSingle(),
  ]);
  const convOf = new Map<string, string>();
  for (const c of (convs.data ?? []) as { id: string; contact_id: string }[]) {
    if (!convOf.has(c.contact_id)) convOf.set(c.contact_id, c.id);
  }
  const pro = (id: string) => ctx.pros.find((p) => p.id === id)?.display_name;
  const who = (row: Row) =>
    ctx.pros.length === 1
      ? (pro(row.professional_id) ?? '')
      : pro(row.professional_id) ||
        (company.data?.name as string | undefined) ||
        '';

  const actions: AssistantAction[] = [];
  const lines: string[] = [];
  const missing: string[] = [];
  for (const row of rows.slice(0, MAX_DRAFTS)) {
    const { time, text } = line(row, ctx.zone, ctx.names);
    lines.push(text);
    const conversationId = row.contact_id
      ? convOf.get(row.contact_id)
      : undefined;
    const name = row.contact?.name || row.contact?.phone || 'Cliente';
    if (!conversationId) {
      missing.push(name);
      continue;
    }
    const hello = firstName(row.contact?.name)
      ? `Oi, ${firstName(row.contact?.name)}!`
      : 'Oi!';
    const person = who(row);
    const subject = person
      ? `${person} teve um imprevisto e não vai conseguir atender`
      : 'Tivemos um imprevisto e não vamos conseguir atender';
    actions.push({
      kind: 'message_draft',
      conversationId,
      contactName: name,
      text: `${hello} ${subject} ${spoken}, no seu horário das ${time.replace(':00', 'h').replace(':', 'h')}. Podemos remarcar? Me diga o melhor dia e horário para você.`,
    });
  }
  actions.push(openAgenda);

  const agentOn =
    attendant.data && attendant.data.enabled && !attendant.data.paused;
  const parts = [
    `${when[0].toUpperCase()}${when.slice(1)}: ${plural(rows.length, 'atendimento', 'atendimentos')}.`,
    lines.join('\n'),
    rows.length > MAX_DRAFTS
      ? `Mostrei os ${MAX_DRAFTS} primeiros; veja os demais na Agenda.`
      : '',
    actions.length > 1
      ? 'Preparei uma mensagem para cada cliente: toque no cartão para copiar o texto e abrir a conversa, revise e envie.'
      : '',
    missing.length
      ? `Sem conversa no WhatsApp para: ${missing.join(', ')}. Fale com eles por outro canal.`
      : '',
    agentOn
      ? `Os horários continuam na Agenda até cada cliente escolher outro: quando responderem, ${attendant.data!.name as string} remarca pela Agenda, sabendo da mensagem que vocês enviaram.`
      : 'Os horários continuam na Agenda até cada cliente escolher outro; remarque-os pela Agenda quando responderem.',
    'Bloqueie esse período na Agenda para ninguém marcar nele.',
  ].filter(Boolean);
  return { reply: parts.join('\n\n'), actions };
}

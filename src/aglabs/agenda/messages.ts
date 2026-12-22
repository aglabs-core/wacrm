// AG LABS: Agenda automatic messages (aniversário, lembrete, saudades,
// feedback). Part of the Agenda module, off by default, sent once per target
// through the company's WhatsApp from 10:00 to 20:00 local time.
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  addDays,
  civilDate,
  civilKey,
  dayBoundary,
  isoDay,
  parsePolicy,
} from './policy';
import { localParts } from './time';
import { ROBOT_NOTE } from '@/aglabs/attendant/robot-pause';

export const MESSAGE_KINDS = [
  'reminder',
  'birthday',
  'miss_you',
  'feedback',
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export function isMessageKind(value: unknown): value is MessageKind {
  return (
    typeof value === 'string' &&
    (MESSAGE_KINDS as readonly string[]).includes(value)
  );
}

export const MESSAGE_INFO: Record<
  MessageKind,
  { label: string; description: string; body: string }
> = {
  reminder: {
    label: 'Lembrete da consulta',
    description: 'No dia útil anterior à consulta, a partir das 10h.',
    body: 'Olá {nome}. Você tem uma consulta com {profissional} no dia {data} ({dia_semana}) às {hora}.',
  },
  birthday: {
    label: 'Feliz aniversário',
    description:
      'No dia do aniversário, a partir das 10h. Usa a data de nascimento do agendamento.',
    body: 'Olá, {primeiro_nome}! Hoje é o seu dia e não podíamos deixar passar: feliz aniversário! 🎉 Desejamos muita saúde e alegria. Um abraço de {profissional}.',
  },
  miss_you: {
    label: 'Saudades',
    description:
      '60 dias depois da última consulta, se não houver outra marcada.',
    body: 'Oi, {primeiro_nome}! Faz um tempinho desde a sua última consulta com {profissional} e sentimos sua falta. Que tal marcar um retorno? É só responder por aqui. 😊',
  },
  feedback: {
    label: 'Como foi a consulta',
    description: '5 dias depois de uma consulta com status Presente.',
    body: 'Oi, {primeiro_nome}! Como você está desde a consulta com {profissional}? Conta pra gente como foi a sua experiência, sua opinião nos ajuda muito. 😊',
  },
};

export const MESSAGE_VARIABLES = [
  '{nome}',
  '{primeiro_nome}',
  '{profissional}',
  '{data}',
  '{dia_semana}',
  '{hora}',
];

const WEEKDAYS = [
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado',
  'Domingo',
];

export const SEND_FROM = '10:00';
export const SEND_UNTIL = '20:00';
export const MISS_YOU_DAYS = 60;
export const FEEDBACK_DAYS = 5;
/** Per company and cron tick: a burst never leaves the WhatsApp at once. */
const SENDS_PER_TICK = 8;
const TICK_MINUTES = 5;

function titleCase(name: string) {
  if (name !== name.toUpperCase()) return name;
  return name
    .toLowerCase()
    .replace(
      /(^|[\s'-])(\p{L})/gu,
      (_, sep: string, c: string) => sep + c.toUpperCase()
    );
}

const PERSON = /^\p{L}[\p{L} .'-]*\p{L}$/u;

/** The patient's name for the message: the one that reads like a person. */
export function patientName(
  contactName: string | null | undefined,
  title: string | null | undefined
) {
  const options = [contactName, title]
    .map((v) => (v ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const name = options.find((v) => PERSON.test(v)) ?? options[0] ?? '';
  return titleCase(name);
}

export type MessageVars = {
  name: string;
  professional: string;
  startsAt?: string | null;
  timeZone: string;
};

/** Fill {nome}, {primeiro_nome}, {profissional}, {data}, {dia_semana}, {hora}. */
export function renderMessage(template: string, vars: MessageVars) {
  const first = vars.name.split(' ')[0] ?? '';
  let date = '';
  let weekday = '';
  let time = '';
  if (vars.startsAt) {
    const ms = Date.parse(vars.startsAt);
    if (Number.isFinite(ms)) {
      const local = localParts(ms, vars.timeZone);
      const [y, m, d] = local.date.split('-');
      date = `${d}/${m}/${y}`;
      time = local.time;
      const day = civilDate(local.date);
      weekday = day === null ? '' : WEEKDAYS[isoDay(day) - 1];
    }
  }
  const values: Record<string, string> = {
    nome: vars.name,
    primeiro_nome: first,
    profissional: vars.professional,
    data: date,
    dia_semana: weekday,
    hora: time,
  };
  return template
    .replace(
      /\{(nome|primeiro_nome|profissional|data|dia_semana|hora)\}/g,
      (_, key: string) => values[key] ?? ''
    )
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/,(\s*[!.?])/g, '$1')
    .trim();
}

/** Days whose appointments get today's reminder: the next business day and the weekend before it. */
export function reminderDays(today: string): string[] {
  const day = civilDate(today);
  if (day === null) return [];
  const weekday = isoDay(day);
  if (weekday > 5) return [];
  const count = weekday === 5 ? 3 : 1;
  return Array.from({ length: count }, (_, i) => civilKey(addDays(day, i + 1)));
}

/** Month-day birthdays celebrated today (29/02 on 28/02 when the year has no 29th). */
export function birthdayToday(birth: string, today: string) {
  const md = birth.slice(5, 10);
  const todayMd = today.slice(5, 10);
  if (md === todayMd) return true;
  const year = Number(today.slice(0, 4));
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return md === '02-29' && !leap && todayMd === '02-28';
}

type Row = {
  id: string;
  professional_id: string;
  contact_id: string | null;
  title: string | null;
  starts_at: string;
  attendance_status: string | null;
  birth_date?: string | null;
};

type Target = { key: string; contactId: string; reservation: Row | null };

type Company = {
  accountId: string;
  timeZone: string;
  professionals: Map<string, string>;
  rules: { kind: MessageKind; body: string; enabledAt: number }[];
};

const BOOKING_COLUMNS =
  'id,professional_id,contact_id,title,starts_at,attendance_status';

async function bookingsBetween(
  db: SupabaseClient,
  accountId: string,
  from: number,
  to: number
) {
  const { data, error } = await db
    .from('aglabs_agenda_reservations')
    .select(BOOKING_COLUMNS)
    .eq('account_id', accountId)
    .eq('kind', 'booking')
    .is('cancelled_at', null)
    .not('contact_id', 'is', null)
    .gte('starts_at', new Date(from).toISOString())
    .lt('starts_at', new Date(to).toISOString())
    .limit(500);
  if (error) throw error;
  return (data ?? []) as Row[];
}

function dayRange(day: string, timeZone: string) {
  const ms = civilDate(day);
  if (ms === null) return null;
  return [
    dayBoundary(ms, timeZone),
    dayBoundary(addDays(ms, 1), timeZone),
  ] as const;
}

async function targetsFor(
  db: SupabaseClient,
  company: Company,
  kind: MessageKind,
  today: string
): Promise<Target[]> {
  const { accountId, timeZone } = company;
  const todayMs = civilDate(today);
  if (todayMs === null) return [];
  if (kind === 'reminder') {
    const days = reminderDays(today);
    if (!days.length) return [];
    const first = dayRange(days[0], timeZone);
    const last = dayRange(days[days.length - 1], timeZone);
    if (!first || !last) return [];
    const rows = await bookingsBetween(db, accountId, first[0], last[1]);
    return rows
      .filter(
        (r) =>
          r.attendance_status === 'scheduled' ||
          r.attendance_status === 'confirmed'
      )
      .map((r) => ({
        key: `${r.id}:${r.starts_at}`,
        contactId: r.contact_id!,
        reservation: r,
      }));
  }
  if (kind === 'feedback') {
    const range = dayRange(
      civilKey(addDays(todayMs, -FEEDBACK_DAYS)),
      timeZone
    );
    if (!range) return [];
    const rows = await bookingsBetween(db, accountId, range[0], range[1]);
    return rows
      .filter((r) => r.attendance_status === 'present')
      .map((r) => ({ key: r.id, contactId: r.contact_id!, reservation: r }));
  }
  if (kind === 'miss_you') {
    const range = dayRange(
      civilKey(addDays(todayMs, -MISS_YOU_DAYS)),
      timeZone
    );
    if (!range) return [];
    const rows = (
      await bookingsBetween(db, accountId, range[0], range[1])
    ).filter(
      (r) =>
        r.attendance_status !== 'absent' && r.attendance_status !== 'cancelled'
    );
    if (!rows.length) return [];
    const { data, error } = await db
      .from('aglabs_agenda_reservations')
      .select('contact_id')
      .eq('account_id', accountId)
      .eq('kind', 'booking')
      .is('cancelled_at', null)
      .neq('attendance_status', 'cancelled')
      .in('contact_id', [...new Set(rows.map((r) => r.contact_id!))])
      .gte('starts_at', new Date(range[1]).toISOString())
      .limit(1000);
    if (error) throw error;
    const later = new Set((data ?? []).map((r) => r.contact_id as string));
    const seen = new Set<string>();
    return rows
      .filter(
        (r) =>
          !later.has(r.contact_id!) &&
          !seen.has(r.contact_id!) &&
          seen.add(r.contact_id!)
      )
      .map((r) => ({ key: r.id, contactId: r.contact_id!, reservation: r }));
  }
  // birthday: the latest birth date typed in an appointment of each contact.
  const { data, error } = await db
    .from('aglabs_agenda_reservations')
    .select(`${BOOKING_COLUMNS},birth_date`)
    .eq('account_id', accountId)
    .not('birth_date', 'is', null)
    .not('contact_id', 'is', null)
    .order('starts_at', { ascending: false })
    .limit(5000);
  if (error) throw error;
  const seen = new Set<string>();
  const out: Target[] = [];
  for (const r of (data ?? []) as Row[]) {
    if (!r.contact_id || seen.has(r.contact_id)) continue;
    seen.add(r.contact_id);
    if (r.birth_date && birthdayToday(r.birth_date, today))
      out.push({
        key: `${r.contact_id}:${today.slice(0, 4)}`,
        contactId: r.contact_id,
        reservation: r,
      });
  }
  return out;
}

/** Latest conversation with this contact, unless paused as another company's robot. */
export async function conversationFor(
  db: SupabaseClient,
  accountId: string,
  contactId: string
) {
  const { data, error } = await db
    .from('conversations')
    .select('id,ai_handoff_summary')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as { id: string; ai_handoff_summary: string | null } | null;
}

async function loadCompanies(db: SupabaseClient): Promise<Company[]> {
  const { data, error } = await db
    .from('aglabs_agenda_messages')
    .select('account_id,kind,body,enabled_at')
    .eq('enabled', true)
    .limit(1000);
  if (error) throw error;
  const byAccount = new Map<string, Company>();
  for (const row of data ?? []) {
    if (!isMessageKind(row.kind)) continue;
    const accountId = row.account_id as string;
    let company = byAccount.get(accountId);
    if (!company) {
      company = {
        accountId,
        timeZone: 'America/Sao_Paulo',
        professionals: new Map(),
        rules: [],
      };
      byAccount.set(accountId, company);
    }
    company.rules.push({
      kind: row.kind,
      body: (row.body as string | null) || MESSAGE_INFO[row.kind].body,
      enabledAt: Date.parse((row.enabled_at as string | null) ?? '') || 0,
    });
  }
  if (!byAccount.size) return [];
  const ids = [...byAccount.keys()];
  const [
    { data: modules, error: modulesError },
    { data: pros, error: prosError },
  ] = await Promise.all([
    db
      .from('aglabs_account_modules')
      .select('account_id')
      .eq('module_key', 'agenda')
      .in('account_id', ids),
    db
      .from('aglabs_agenda_professionals')
      .select('account_id,id,display_name,scheduling_policy,active')
      .in('account_id', ids)
      .order('display_name'),
  ]);
  if (modulesError) throw modulesError;
  if (prosError) throw prosError;
  const granted = new Set((modules ?? []).map((m) => m.account_id as string));
  for (const p of pros ?? []) {
    const company = byAccount.get(p.account_id as string);
    if (!company) continue;
    company.professionals.set(p.id as string, p.display_name as string);
    const tz = parsePolicy(p.scheduling_policy)?.timeZone;
    if (tz && p.active && company.professionals.size === 1)
      company.timeZone = tz;
  }
  return [...byAccount.values()].filter((c) => granted.has(c.accountId));
}

export type SendText = (args: {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  text: string;
}) => Promise<unknown>;

/** Cron tick: send what is due now. Never throws for one company's failure. */
export async function runAgendaMessages(
  db: SupabaseClient,
  sendText: SendText,
  now = Date.now()
) {
  const result = { sent: 0, failed: 0, skipped: 0 };
  // Every 5 minutes is enough (up to 8 per company each time) and keeps the
  // per-minute cron light.
  if (Math.floor(now / 60_000) % TICK_MINUTES !== 0) return result;
  const companies = await loadCompanies(db);
  for (const company of companies) {
    try {
      const local = localParts(now, company.timeZone);
      if (local.time < SEND_FROM || local.time >= SEND_UNTIL) continue;
      const { data: wa } = await db
        .from('whatsapp_config')
        .select('user_id')
        .eq('account_id', company.accountId)
        .maybeSingle();
      if (!wa) continue;
      let budget = SENDS_PER_TICK;
      for (const rule of company.rules) {
        if (budget <= 0) break;
        // Turned on today or earlier: today's sends go out, nothing older.
        if (rule.enabledAt > now) continue;
        const targets = await targetsFor(db, company, rule.kind, local.date);
        if (!targets.length) continue;
        const { data: done, error: doneError } = await db
          .from('aglabs_agenda_message_sends')
          .select('target_key')
          .eq('account_id', company.accountId)
          .eq('kind', rule.kind)
          .in(
            'target_key',
            targets.map((t) => t.key)
          );
        if (doneError) throw doneError;
        const already = new Set(
          (done ?? []).map((d) => d.target_key as string)
        );
        for (const target of targets) {
          if (budget <= 0) break;
          if (already.has(target.key)) continue;
          budget--;
          const outcome = await sendOne(
            db,
            sendText,
            company,
            rule,
            target,
            (wa.user_id as string | null) ?? ''
          );
          result[outcome]++;
        }
      }
    } catch (err) {
      console.error(
        '[aglabs agenda messages] company failed',
        company.accountId,
        err instanceof Error ? err.message : err
      );
    }
  }
  return result;
}

async function sendOne(
  db: SupabaseClient,
  sendText: SendText,
  company: Company,
  rule: Company['rules'][number],
  target: Target,
  userId: string
): Promise<'sent' | 'failed' | 'skipped'> {
  const { accountId } = company;
  // Claim first: at most one message per target, even with two ticks at once.
  const { error: claimError } = await db
    .from('aglabs_agenda_message_sends')
    .insert({
      account_id: accountId,
      kind: rule.kind,
      target_key: target.key,
      contact_id: target.contactId,
      reservation_id: target.reservation?.id ?? null,
    });
  if (claimError) {
    if (claimError.code === '23505') return 'skipped';
    throw claimError;
  }
  const finish = async (
    status: 'sent' | 'failed' | 'skipped',
    detail: string | null = null
  ) => {
    await db
      .from('aglabs_agenda_message_sends')
      .update({ status, detail })
      .eq('account_id', accountId)
      .eq('kind', rule.kind)
      .eq('target_key', target.key);
    return status;
  };
  try {
    const [{ data: contact }, conversation] = await Promise.all([
      db
        .from('contacts')
        .select('name')
        .eq('account_id', accountId)
        .eq('id', target.contactId)
        .maybeSingle(),
      conversationFor(db, accountId, target.contactId),
    ]);
    if (!conversation) return await finish('skipped', 'sem conversa');
    if ((conversation.ai_handoff_summary ?? '').startsWith(ROBOT_NOTE))
      return await finish('skipped', 'conversa pausada (robô)');
    const r = target.reservation;
    const text = renderMessage(rule.body, {
      name: patientName(contact?.name as string | null, r?.title),
      professional:
        (r && company.professionals.get(r.professional_id)) ||
        [...company.professionals.values()][0] ||
        '',
      startsAt: r?.starts_at,
      timeZone: company.timeZone,
    });
    if (!text) return await finish('skipped', 'texto vazio');
    await sendText({
      accountId,
      userId,
      conversationId: conversation.id,
      contactId: target.contactId,
      text,
    });
    return await finish('sent');
  } catch (err) {
    console.error(
      '[aglabs agenda messages] send failed',
      rule.kind,
      err instanceof Error ? err.message : err
    );
    return await finish(
      'failed',
      (err instanceof Error ? err.message : 'erro').slice(0, 200)
    );
  }
}

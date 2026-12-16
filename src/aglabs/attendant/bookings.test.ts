import { createClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it } from 'vitest';
import { arrive, cancel, confirm, findBooking, myBookings, reschedule } from './agenda-tools';
import { appointmentMention, bookingsNamedIn, linkFromTeamMessages, nameWords, sameName } from './bookings';
import type { Attendant } from './config';
import { contactRef, conversationRef } from './ref';

// All names are fictitious.
const PRO = ['Beatriz Moura'];
const reminder = (name: string, day = '17/12/2026', time = '15:00') =>
  `Olá ${name}. Você tem uma consulta com BEATRIZ MOURA no dia ${day} (Quinta-feira) às ${time}.\nPodemos confirmar?`;

describe('appointmentMention', () => {
  it('reads days and times the way people write them', () => {
    expect(appointmentMention('dia 17/12/2026 às 15:00')).toMatchObject({ days: new Set(['2026-12-17']), times: new Set(['15:00']) });
    expect(appointmentMention('marquei 7/1 às 9h30, ok?')).toMatchObject({ days: new Set(['01-07']), times: new Set(['09:30']) });
    expect(appointmentMention('17/12 às 15h')?.times).toEqual(new Set(['15:00']));
  });
  it('ignores messages that are not about an appointment', () => {
    expect(appointmentMention('Bom dia, Carla!')).toBeNull();
    expect(appointmentMention('Retirar em 24 horas')).toBeNull();
    expect(appointmentMention('Volto 17/12')).toBeNull();
  });
});

describe('bookingsNamedIn', () => {
  const at = (id: string, title: string | null, date = '2026-12-17', time = '15:00') => ({ id, title, date, time });

  it('finds the appointment of the reminder, whatever the case, accents or doubled letters', () => {
    expect(bookingsNamedIn([reminder('JHENNIFER  CRISTÓVÃO')], [at('a', 'Jheniffer Cristovao')], PRO)).toEqual(['a']);
    expect(bookingsNamedIn(['Oi Carla! Sua próxima consulta é 17/12/2026 às 15:00.'], [at('a', 'Carla Dias Prado')], PRO)).toEqual(['a']);
  });
  it('finds by full name one that moved after the reminder, and the next ones', () => {
    const open = [at('moved', 'Carla de Dias', '2026-12-17', '13:00'), at('next', 'CARLA DIAS', '2027-02-09'), at('other', 'Carla Nunes', '2027-02-09')];
    expect(bookingsNamedIn([reminder('Carla Dias')], open, PRO)).toEqual(['moved', 'next']);
  });
  it('never links somebody else at that time, nor counts the name of the professional', () => {
    expect(bookingsNamedIn([reminder('Carla Dias')], [at('a', 'Rita Lopes')], PRO)).toEqual([]);
    expect(bookingsNamedIn([reminder('Carla Dias')], [at('a', 'Beatriz Moura Lopes')], PRO)).toEqual([]);
    expect(bookingsNamedIn([reminder('Carla Dias')], [at('a', 'Beatriz Moura')], PRO)).toEqual([]);
    expect(bookingsNamedIn([reminder('Carla Dias')], [at('a', null), at('b', '💚')], PRO)).toEqual([]);
  });
  it('needs the same day and time for a first name, and one candidate', () => {
    const text = 'Oi Carla! Sua consulta é 17/12/2026 às 15:00.';
    expect(bookingsNamedIn([text], [at('a', 'Carla Prado', '2026-12-17', '16:00')], PRO)).toEqual([]);
    expect(bookingsNamedIn([text], [at('a', 'Carla Prado', '2027-12-17')], PRO)).toEqual([]);
    expect(bookingsNamedIn([text], [at('a', 'Carla Prado'), at('b', 'Carla Nunes')], PRO)).toEqual([]);
  });
});

describe('mensagem da equipe sem o nome', () => {
  const open = [
    { id: 'a', title: 'Carla Prado', date: '2026-12-22', time: '17:30' },
    { id: 'b', title: 'Carla Prado', date: '2027-01-26', time: '18:00' },
    { id: 'c', title: 'Rita Lopes', date: '2027-01-26', time: '18:00' },
  ];
  const text = 'Seu horário é 22/12 às 17:30, podemos passar para 26/01 às 18:00?';
  it('uses the name of the contact, only for the exact times', () => {
    expect(bookingsNamedIn([text], open, PRO, 'Carla 🌸')).toEqual(['a', 'b']);
    expect(bookingsNamedIn([text], open, PRO, 'Joana')).toEqual([]);
    expect(bookingsNamedIn([text], open, PRO, null)).toEqual([]);
  });
});

describe('sameName', () => {
  it('asks for first name plus surname', () => {
    expect(sameName('carla prado', 'Carla Dias Prado')).toBe(true);
    expect(sameName('Carla Dias do Prado', 'CARLA PRADO')).toBe(true);
    expect(sameName('Carla', 'Carla Prado')).toBe(false);
    expect(sameName('Carla Nunes', 'Carla Prado')).toBe(false);
    expect(sameName('Dias Prado', 'Carla Dias Prado')).toBe(false);
    expect(sameName('Carla Prado', null)).toBe(false);
  });
  it('drops joining words', () => {
    expect(nameWords('Ana de  Souza e Silva')).toEqual(['ana', 'souza', 'silva']);
  });
});

// A small PostgREST that really applies the filters, so a missing account or
// contact filter fails the test.
type Row = Record<string, unknown>;
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const OTHER = '99999999-9999-4999-8999-999999999999';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const STRANGER = '23232323-2323-4232-8232-232323232323';
const CONV = '55555555-5555-4555-8555-555555555555';
const PROF = '33333333-3333-4333-8333-333333333333';
const OTHER_PROF = '34343434-3434-4343-8343-343434343434';
const id = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, '0')}`;
const policy = { timeZone: 'America/Sao_Paulo', durationMinutes: 30, stepMinutes: 30, shifts: [{ day: 4, opens: '13:00', closes: '18:00' }] };
// Wednesday, 16/12/2026 16:10 in São Paulo.
const WEDNESDAY = Date.parse('2026-12-16T19:10:00Z');
const THURSDAY = Date.parse('2026-12-17T17:50:00Z');

let tables: Record<string, Row[]>;
let statuses: Row[];

function booking(n: number, title: string, starts: string, extra: Row = {}): Row {
  return {
    id: id(n), account_id: ACCOUNT, professional_id: PROF, kind: 'booking', source: 'google', title, note: null, contact_id: null,
    starts_at: starts, ends_at: new Date(Date.parse(starts) + 30 * 60_000).toISOString(), cancelled_at: null,
    attendance_status: 'scheduled', ...extra,
  };
}

function passes(row: Row, key: string, expr: string) {
  const [, op, raw] = /^(\w+)\.(.*)$/.exec(expr) ?? [];
  const value = row[key] ?? null;
  if (op === 'is') return raw === 'null' ? value === null : String(value) === raw;
  if (op === 'in') return raw.slice(1, -1).split(',').includes(String(value));
  if (op === 'eq') return String(value) === raw;
  if (op === 'gt') return Date.parse(String(value)) > Date.parse(raw);
  if (op === 'lt') return Date.parse(String(value)) < Date.parse(raw);
  throw new Error(`unsupported filter ${expr}`);
}

const db = createClient('http://fixture.invalid', 'fixture-key', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const name = url.pathname.split('/').pop() as string;
      const answer = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
      if (name === 'aglabs_agenda_set_status_internal') {
        const body = JSON.parse(String(init?.body)) as Row;
        statuses.push(body);
        const row = tables.aglabs_agenda_reservations.find((r) => r.id === body.p_reservation && r.account_id === body.p_account_id);
        if (row) row.attendance_status = body.p_status;
        return answer({ status: row ? 'updated' : 'not_found' });
      }
      const filters = [...url.searchParams].filter(([k]) => !['select', 'order', 'limit', 'offset', 'columns'].includes(k));
      const rows = (tables[name] ?? []).filter((r) => filters.every(([k, v]) => passes(r, k, v)));
      if (init?.method === 'PATCH') rows.forEach((r) => Object.assign(r, JSON.parse(String(init.body))));
      return answer(rows);
    },
  },
});
const attendant: Attendant = {
  accountId: ACCOUNT, name: 'Atendente fictícia', active: true, enabled: true, paused: false,
  maxRepliesPerConversation: 20, handoffUserId: null, modules: ['agenda'], agendaNoticeHours: 24, agendaHorizonDays: 30,
  ai: {
    id: 'fixture', provider: 'openai_compatible', model: 'fixture', apiKey: 'fixture', baseUrl: null, systemPrompt: null,
    isActive: true, autoReplyEnabled: true, autoReplyMaxPerConversation: 20, handoffAgentId: null, embeddingsApiKey: null,
  },
};
const ctx = (now = WEDNESDAY) => ({ db, attendant, now });
const conversa = conversationRef(ACCOUNT, CONV);
const linked = (n: number) => tables.aglabs_agenda_reservations.find((r) => r.id === id(n))?.contact_id;
const says = (sender_type: string, content_text: string) =>
  tables.messages.push({ conversation_id: CONV, sender_type, content_type: 'text', content_text });
const link = () => linkFromTeamMessages(db, { accountId: ACCOUNT, conversationId: CONV, contactId: CONTACT, now: WEDNESDAY });

beforeEach(() => {
  statuses = [];
  tables = {
    messages: [],
    contacts: [
      { id: CONTACT, account_id: ACCOUNT, name: 'Cá 🌸', phone: '+550000' },
      { id: STRANGER, account_id: ACCOUNT, name: 'Rita', phone: '+550001' },
    ],
    conversations: [{ id: CONV, account_id: ACCOUNT, contact_id: CONTACT }],
    aglabs_agenda_professionals: [
      { id: PROF, account_id: ACCOUNT, active: true, display_name: 'Beatriz Moura', scheduling_policy: policy },
      { id: OTHER_PROF, account_id: OTHER, active: true, display_name: 'Outra Empresa', scheduling_policy: policy },
    ],
    aglabs_agenda_reservations: [
      booking(1, 'Carla Dias Prado', '2026-12-17T18:00:00Z'),
      booking(2, 'Rita Lopes', '2026-12-17T18:30:00Z'),
      booking(3, 'Carla Dias Prado', '2026-12-17T18:00:00Z', { account_id: OTHER, professional_id: OTHER_PROF }),
      booking(4, 'Rita Lopes', '2026-12-17T19:00:00Z', { contact_id: STRANGER }),
    ],
  };
});

describe('lembrete → confirmado → cheguei', () => {
  it('links by the reminder, confirms and then records the arrival, without asking anything', async () => {
    says('agent', reminder('CARLA DIAS PRADO'));
    says('customer', 'Confirmado');
    expect(await link()).toBe(1);
    expect([linked(1), linked(2), linked(3)]).toEqual([CONTACT, null, null]);
    expect(await myBookings(ctx(), { conversa })).toContain(
      `quinta, 17/12/2026 às 15:00 com Beatriz Moura · em nome de Carla Dias Prado · Marcado (código ${id(1)})`
    );
    await expect(confirm(ctx(), { conversa, agendamento: id(1) })).resolves.toMatchObject({ professionalId: PROF });
    expect(await myBookings(ctx(), { conversa })).toContain('· Confirmou');
    await arrive(ctx(THURSDAY), { conversa, agendamento: id(1) });
    expect(await myBookings(ctx(THURSDAY), { conversa })).toContain('· Presente');
    expect(statuses.map((s) => s.p_status)).toEqual(['confirmed', 'present']);
    expect(statuses.every((s) => s.p_account_id === ACCOUNT)).toBe(true);
  });

  it('does not link from what the customer or the agent wrote', async () => {
    says('customer', reminder('CARLA DIAS PRADO'));
    says('bot', reminder('CARLA DIAS PRADO'));
    expect(await link()).toBe(0);
    expect(linked(1)).toBeNull();
  });

  it('never takes over an appointment linked to somebody else', async () => {
    says('agent', reminder('RITA LOPES', '17/12/2026', '16:00'));
    await link();
    expect(linked(4)).toBe(STRANGER);
  });
});

describe('status', () => {
  beforeEach(() => {
    tables.aglabs_agenda_reservations[0].contact_id = CONTACT;
  });

  it('records the arrival only on the day, even a little late', async () => {
    await expect(arrive(ctx(), { conversa, agendamento: id(1) })).rejects.toThrow(/não é de hoje/);
    await arrive(ctx(Date.parse('2026-12-17T18:40:00Z')), { conversa, agendamento: id(1) });
    expect(statuses).toHaveLength(1);
  });
  it('a late "confirmado" never undoes Presente or Ausente', async () => {
    tables.aglabs_agenda_reservations[0].attendance_status = 'present';
    await expect(confirm(ctx(), { conversa, agendamento: id(1) })).resolves.toMatchObject({ text: expect.stringContaining('Presente') });
    tables.aglabs_agenda_reservations[0].attendance_status = 'absent';
    await expect(confirm(ctx(), { conversa, agendamento: id(1) })).rejects.toThrow(/equipe/);
    await expect(arrive(ctx(THURSDAY), { conversa, agendamento: id(1) })).rejects.toThrow(/equipe/);
    expect(statuses).toEqual([]);
  });
  it('leaves moving and cancelling an appointment made elsewhere to the team', async () => {
    const early = ctx(Date.parse('2026-12-10T12:00:00Z'));
    await expect(cancel(early, { conversa, agendamento: id(1) })).rejects.toThrow(/outro sistema/);
    await expect(reschedule(early, { conversa, agendamento: id(1), data: '2026-12-17', hora: '17:00' })).rejects.toThrow(/outro sistema/);
    tables.aglabs_agenda_reservations[0].source = 'crm';
    await expect(cancel(early, { conversa, agendamento: id(1) })).resolves.toMatchObject({ professionalId: PROF });
  });
  it('refuses the appointment of another customer, another company or a forged reference', async () => {
    await expect(confirm(ctx(), { conversa, agendamento: id(4) })).rejects.toThrow(/não encontrado/);
    tables.aglabs_agenda_reservations[2].contact_id = CONTACT;
    await expect(confirm(ctx(), { conversa, agendamento: id(3) })).rejects.toThrow(/não encontrado/);
    await expect(confirm(ctx(), { conversa: conversationRef(OTHER, CONV), agendamento: id(1) })).rejects.toThrow(/inválida/);
    await expect(confirm(ctx(), { conversa: contactRef(OTHER, CONTACT), agendamento: id(1) })).rejects.toThrow(/inválida/);
    expect(statuses).toEqual([]);
  });
});

describe('agenda_localizar', () => {
  it('links one exact match by name and day', async () => {
    await expect(findBooking(ctx(), { conversa, nome: 'carla prado', data: '2026-12-17' })).resolves.toContain(id(1));
    expect([linked(1), linked(3)]).toEqual([CONTACT, null]);
  });
  it('answers an already linked one without asking again', async () => {
    tables.aglabs_agenda_reservations[0].contact_id = CONTACT;
    await expect(findBooking(ctx(), { conversa, nome: 'Carla Prado', data: '2026-12-17' })).resolves.toContain(id(1));
  });
  it('tells nothing about other people and sends to the team', async () => {
    for (const args of [
      { nome: 'Carla Prado', data: '2026-12-18' },
      { nome: 'Rita Nunes', data: '2026-12-17' },
      { nome: 'Outra Pessoa', data: '2026-12-17' },
    ])
      await expect(findBooking(ctx(), { conversa, ...args })).rejects.toThrow(/Não localizei.*equipe/);
    await expect(findBooking(ctx(), { conversa, nome: 'Carla', data: '2026-12-17' })).rejects.toThrow(/nome e sobrenome/);
    expect(linked(1)).toBeNull();
  });
  it('does not choose between two people with the same name', async () => {
    tables.aglabs_agenda_reservations.push(booking(5, 'Carla Nunes Prado', '2026-12-17T20:00:00Z'));
    await expect(findBooking(ctx(), { conversa, nome: 'Carla Prado', data: '2026-12-17' })).rejects.toThrow(/Não localizei/);
  });
});

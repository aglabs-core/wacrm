import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountContext } from '@/lib/auth/account';

const mocks = vi.hoisted(() => ({
  canUse: vi.fn(),
  pros: vi.fn(),
  rows: vi.fn(),
  calls: [] as unknown[][],
}));
vi.mock('@/aglabs/modules/account-modules', () => ({
  canUseModule: mocks.canUse,
}));
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const step of ['select', 'eq', 'in', 'is', 'gt', 'lt', 'order'])
        chain[step] = (...args: unknown[]) => {
          mocks.calls.push([table, step, ...args]);
          return chain;
        };
      chain.limit = () =>
        table === 'aglabs_agenda_professionals' ? mocks.pros() : mocks.rows();
      return chain;
    },
  }),
}));

import {
  answerAgendaQuestion,
  parseAgendaQuestion,
  parseRescheduleRequest,
} from './tom';

const account = { accountId: 'acc-1', role: 'agent' } as AccountContext;
const policy = {
  timeZone: 'America/Sao_Paulo',
  durationMinutes: 50,
  stepMinutes: 10,
  shifts: [],
};
// Thursday 2026-12-10 10:00 in São Paulo
const NOW = Date.parse('2026-12-10T13:00:00Z');

describe('parseAgendaQuestion', () => {
  it.each([
    ['/agenda', { kind: 'day', offset: 0 }],
    ['Agenda de hoje?', { kind: 'day', offset: 0 }],
    ['agendamentos de amanhã', { kind: 'day', offset: 1 }],
    ['Próximos agendamentos', { kind: 'next' }],
    ['agenda 15/12', { kind: 'date', day: '2026-12-15' }],
    ['agenda do dia 2/1/2027', { kind: 'date', day: '2027-01-02' }],
  ])('%s', (text, expected) => {
    expect(parseAgendaQuestion(text, '2026-12-10')).toEqual(expected);
  });

  it.each([
    'marque um horário amanhã',
    'agenda 31/02',
    'qual a agenda da Maria para semana que vem e o resumo',
  ])('ignora %s', (text) =>
    expect(parseAgendaQuestion(text, '2026-12-10')).toBeNull()
  );
});

describe('answerAgendaQuestion', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.calls.length = 0;
    mocks.canUse.mockResolvedValue(true);
    mocks.pros.mockResolvedValue({
      data: [
        { id: 'p1', display_name: 'Dra. Teste', scheduling_policy: policy },
      ],
      error: null,
    });
  });

  it('nega sem o módulo, sem consultar o banco', async () => {
    mocks.canUse.mockResolvedValue(false);
    expect(
      await answerAgendaQuestion(account, { kind: 'day', offset: 0 }, NOW)
    ).toMatch(/não está disponível/);
    expect(mocks.calls).toEqual([]);
  });

  it('lista o dia no fuso da profissional, só da empresa da sessão', async () => {
    mocks.rows.mockResolvedValue({
      data: [
        {
          starts_at: '2026-12-10T12:00:00Z',
          ends_at: '2026-12-10T12:50:00Z',
          kind: 'booking',
          title: null,
          professional_id: 'p1',
          contact: { name: 'Cliente Fictícia', phone: '5500' },
        },
        {
          starts_at: '2026-12-10T17:00:00Z',
          ends_at: '2026-12-10T18:00:00Z',
          kind: 'block',
          title: 'Almoço',
          professional_id: 'p1',
          contact: null,
        },
      ],
      error: null,
    });
    const text = await answerAgendaQuestion(
      account,
      { kind: 'day', offset: 0 },
      NOW
    );
    expect(text).toBe(
      'Agenda de hoje (qui, 10/12):\n- 09:00–09:50 Cliente Fictícia\n- 14:00–15:00 Ocupado (Almoço)'
    );
    expect(mocks.calls).toContainEqual([
      'aglabs_agenda_reservations',
      'eq',
      'account_id',
      'acc-1',
    ]);
    expect(mocks.calls).toContainEqual([
      'aglabs_agenda_reservations',
      'gt',
      'ends_at',
      '2026-12-10T03:00:00.000Z',
    ]);
    expect(mocks.calls).toContainEqual([
      'aglabs_agenda_reservations',
      'lt',
      'starts_at',
      '2026-12-11T03:00:00.000Z',
    ]);
  });

  it('avisa quando não há horários', async () => {
    mocks.rows.mockResolvedValue({ data: [], error: null });
    expect(
      await answerAgendaQuestion(account, { kind: 'day', offset: 1 }, NOW)
    ).toBe('Agenda de amanhã (sex, 11/12): nenhum horário marcado.');
  });

  it('agrupa os próximos por dia e ignora bloqueios', async () => {
    mocks.rows.mockResolvedValue({
      data: [
        {
          starts_at: '2026-12-11T12:00:00Z',
          ends_at: '2026-12-11T12:50:00Z',
          kind: 'booking',
          title: null,
          professional_id: 'p1',
          contact: { name: 'A', phone: null },
        },
        {
          starts_at: '2026-12-11T15:00:00Z',
          ends_at: '2026-12-11T16:00:00Z',
          kind: 'block',
          title: null,
          professional_id: 'p1',
          contact: null,
        },
        {
          starts_at: '2026-12-14T12:00:00Z',
          ends_at: '2026-12-14T12:50:00Z',
          kind: 'booking',
          title: null,
          professional_id: 'p1',
          contact: { name: 'B', phone: null },
        },
      ],
      error: null,
    });
    expect(await answerAgendaQuestion(account, { kind: 'next' }, NOW)).toBe(
      'Próximos agendamentos:\nsex, 11/12:\n- 09:00–09:50 A\nseg, 14/12:\n- 09:00–09:50 B'
    );
  });
});

describe('parseAgendaQuestion (perguntas abertas)', () => {
  it.each([
    [
      'quantos atendimentos tenho amanhã?',
      { kind: 'day', offset: 1, count: true },
    ],
    [
      'Quantos clientes temos amanhã à tarde?',
      { kind: 'day', offset: 1, period: 'tarde', count: true },
    ],
    ['quem tenho sexta?', { kind: 'weekday', weekday: 5 }],
    [
      'tenho algum atendimento hoje de manhã?',
      { kind: 'day', offset: 0, period: 'manha' },
    ],
    ['agenda da semana', { kind: 'week', offset: 0 }],
    ['agenda da semana que vem', { kind: 'week', offset: 1 }],
    [
      'quantas consultas tenho na quinta-feira',
      { kind: 'weekday', weekday: 4, count: true },
    ],
    ['qual o próximo atendimento?', { kind: 'next' }],
  ])('%s', (text, expected) => {
    expect(parseAgendaQuestion(text, '2026-12-10')).toEqual(expected);
  });

  it.each([
    'quantos pedidos tivemos hoje',
    'tenho que ligar amanhã',
    'quem é a Aline?',
  ])('ignora %s', (text) =>
    expect(parseAgendaQuestion(text, '2026-12-10')).toBeNull()
  );
});

describe('parseRescheduleRequest', () => {
  it.each([
    [
      'amanhã à tarde não vou poder, vamos tentar remarcar com os clientes',
      { when: { kind: 'day', offset: 1 }, period: 'tarde' },
    ],
    ['Tive um imprevisto hoje', { when: { kind: 'day', offset: 0 } }],
    [
      'preciso remarcar os atendimentos de sexta de manhã',
      { when: { kind: 'weekday', weekday: 5 }, period: 'manha' },
    ],
    [
      'a tarde de amanhã não vou conseguir atender',
      { when: { kind: 'day', offset: 1 }, period: 'tarde' },
    ],
    [
      'remarque os clientes do dia 15/12',
      { when: { kind: 'date', day: '2026-12-15' } },
    ],
  ])('%s', (text, expected) => {
    expect(parseRescheduleRequest(text, '2026-12-10')).toEqual(expected);
  });

  it.each(['agenda de amanhã', 'remarque', 'não vou poder ir à reunião'])(
    'ignora %s',
    (text) => expect(parseRescheduleRequest(text, '2026-12-10')).toBeNull()
  );
});

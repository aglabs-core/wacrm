import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountContext } from '@/lib/auth/account';

const mocks = vi.hoisted(() => ({
  canUse: vi.fn(),
  results: {} as Record<string, unknown>,
}));
vi.mock('@/aglabs/modules/account-modules', () => ({
  canUseModule: mocks.canUse,
}));
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const step of ['select', 'eq', 'in', 'is', 'gt', 'lt', 'order'])
        chain[step] = () => chain;
      chain.limit = async () => mocks.results[table];
      chain.maybeSingle = async () => mocks.results[table];
      return chain;
    },
  }),
}));

import { answerAgendaQuestion, answerRescheduleRequest } from './tom';

const account = { accountId: 'acc-1', role: 'agent' } as AccountContext;
const policy = {
  timeZone: 'America/Sao_Paulo',
  durationMinutes: 50,
  stepMinutes: 10,
  shifts: [],
};
// Thursday 2026-12-10 10:00 in São Paulo
const NOW = Date.parse('2026-12-10T13:00:00Z');
const C1 = '11111111-1111-4111-8111-111111111111';
const C2 = '22222222-2222-4222-8222-222222222222';
const CONV1 = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.canUse.mockResolvedValue(true);
  mocks.results = {
    aglabs_agenda_professionals: {
      data: [
        { id: 'p1', display_name: 'Dra. Teste', scheduling_policy: policy },
      ],
      error: null,
    },
    aglabs_agenda_reservations: {
      data: [
        // amanhã 09:00 (manhã), 14:00 e 16:00 (tarde) em São Paulo
        {
          starts_at: '2026-12-11T12:00:00Z',
          ends_at: '2026-12-11T12:50:00Z',
          kind: 'booking',
          title: null,
          professional_id: 'p1',
          contact_id: C2,
          contact: { name: 'Bruna Fictícia', phone: '5500' },
        },
        {
          starts_at: '2026-12-11T17:00:00Z',
          ends_at: '2026-12-11T17:50:00Z',
          kind: 'booking',
          title: null,
          professional_id: 'p1',
          contact_id: C1,
          contact: { name: 'Ana Fictícia', phone: '5501' },
        },
        {
          starts_at: '2026-12-11T18:00:00Z',
          ends_at: '2026-12-11T19:00:00Z',
          kind: 'block',
          title: 'Almoço',
          professional_id: 'p1',
          contact_id: null,
          contact: null,
        },
        {
          starts_at: '2026-12-11T19:00:00Z',
          ends_at: '2026-12-11T19:50:00Z',
          kind: 'booking',
          title: null,
          professional_id: 'p1',
          contact_id: C2,
          contact: { name: 'Bruna Fictícia', phone: '5500' },
        },
      ],
      error: null,
    },
    conversations: {
      data: [
        { id: CONV1, contact_id: C1, last_message_at: '2026-12-09T10:00:00Z' },
      ],
      error: null,
    },
    accounts: { data: { name: 'Clínica Fictícia' }, error: null },
    aglabs_attendants: {
      data: { name: 'Bia', enabled: true, paused: false },
      error: null,
    },
  };
});

describe('answerAgendaQuestion com contagem e período', () => {
  it('conta só os atendimentos da tarde', async () => {
    const text = await answerAgendaQuestion(
      account,
      { kind: 'day', offset: 1, period: 'tarde', count: true },
      NOW
    );
    expect(text).toBe(
      'Agenda de amanhã (sex, 11/12) à tarde: 2 atendimentos.\n- 14:00–14:50 Ana Fictícia\n- 16:00–16:50 Bruna Fictícia'
    );
  });
});

describe('answerRescheduleRequest', () => {
  it('lista os afetados e prepara uma mensagem por cliente com conversa', async () => {
    const { reply, actions } = await answerRescheduleRequest(
      account,
      { when: { kind: 'day', offset: 1 }, period: 'tarde' },
      NOW
    );
    expect(reply).toContain('Amanhã (sex, 11/12) à tarde: 2 atendimentos.');
    expect(reply).toContain('Sem conversa no WhatsApp para: Bruna Fictícia');
    expect(reply).toContain('Bia remarca pela Agenda');
    expect(actions).toEqual([
      {
        kind: 'message_draft',
        conversationId: CONV1,
        contactName: 'Ana Fictícia',
        text: 'Oi, Ana! Dra. Teste teve um imprevisto e não vai conseguir atender amanhã à tarde, no seu horário das 14h. Podemos remarcar? Me diga o melhor dia e horário para você.',
      },
      { kind: 'open', href: '/agenda', label: 'Bloquear na Agenda' },
    ]);
  });

  it('não prepara nada para quem só lê', async () => {
    const res = await answerRescheduleRequest(
      { ...account, role: 'viewer' } as AccountContext,
      { when: { kind: 'day', offset: 1 } },
      NOW
    );
    expect(res.actions).toEqual([]);
  });

  it('nega sem o módulo', async () => {
    mocks.canUse.mockResolvedValue(false);
    const res = await answerRescheduleRequest(
      account,
      { when: { kind: 'day', offset: 1 } },
      NOW
    );
    expect(res).toEqual({
      reply: 'A Agenda não está disponível para sua conta.',
      actions: [],
    });
  });
});

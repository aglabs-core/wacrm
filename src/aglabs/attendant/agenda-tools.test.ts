import { describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { civilDate } from '@/aglabs/agenda/policy';
import { book, listFreeSlots, openingWindows } from './agenda-tools';
import { contactRef } from './ref';
import type { Attendant } from './config';

const policy = {
  timeZone: 'America/Sao_Paulo',
  durationMinutes: 50,
  stepMinutes: 60,
  shifts: [
    { day: 1, opens: '09:00', closes: '12:00' },
    { day: 1, opens: '14:00', closes: '18:00' },
    { day: 6, opens: '08:00', closes: '24:00' },
  ],
};

describe('openingWindows', () => {
  it('turns the weekly shifts into instants in the company time zone', () => {
    const monday = civilDate('2027-01-18') as number;
    const w = openingWindows(policy, monday, 1);
    expect(w.map((i) => [new Date(i.start).toISOString(), new Date(i.end).toISOString()])).toEqual([
      ['2027-01-18T12:00:00.000Z', '2027-01-18T15:00:00.000Z'],
      ['2027-01-18T17:00:00.000Z', '2027-01-18T21:00:00.000Z'],
    ]);
  });
  it('closes a 24:00 shift at the next midnight and skips days without shifts', () => {
    const friday = civilDate('2027-01-22') as number;
    const w = openingWindows(policy, friday, 2);
    expect(w).toHaveLength(1);
    expect(new Date(w[0].end).toISOString()).toBe('2027-01-24T03:00:00.000Z');
  });
});

describe('antecedência e grade de horários do atendente', () => {
  const account = '11111111-1111-4111-8111-111111111111';
  const contact = '22222222-2222-4222-8222-222222222222';
  const professional = '33333333-3333-4333-8333-333333333333';

  function fixture() {
    const writes: unknown[] = [];
    const db = createClient('http://fixture.invalid', 'fixture-key', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input, init) => {
          const url = new URL(String(input));
          let data: unknown = [];
          if (url.pathname.endsWith('/contacts')) data = [{ name: 'Cliente fictício', phone: null }];
          if (url.pathname.endsWith('/aglabs_agenda_professionals'))
            data = [{ id: professional, display_name: 'Profissional fictícia', scheduling_policy: policy }];
          if (url.pathname.endsWith('/rpc/aglabs_agenda_book_internal')) {
            writes.push(JSON.parse(String(init?.body)));
            data = { status: 'reserved', id: '44444444-4444-4444-8444-444444444444' };
          }
          return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
        },
      },
    });
    const attendant: Attendant = {
      accountId: account, name: 'Atendente fictícia', active: true, enabled: true, paused: false,
      maxRepliesPerConversation: 20, handoffUserId: null, modules: ['agenda'],
      agendaNoticeHours: 1, agendaHorizonDays: 30,
      ai: {
        id: 'fixture', provider: 'openai_compatible', model: 'fixture', apiKey: 'fixture', baseUrl: null,
        systemPrompt: null, isActive: true, autoReplyEnabled: true, autoReplyMaxPerConversation: 20,
        handoffAgentId: null, embeddingsApiKey: null,
      },
    };
    // Monday, 08:37:42 in São Paulo: notice ends between two grid slots.
    return { ctx: { db, attendant, now: Date.parse('2026-12-14T11:37:42.123Z') }, writes };
  }

  it('preserva a grade do expediente quando a antecedência termina entre horários', async () => {
    const { ctx } = fixture();
    const text = await listFreeSlots(ctx, { conversa: contactRef(account, contact), data: '2026-12-14', dias: 1 });
    expect(text).toContain('10:00, 11:00');
    expect(text).not.toContain('09:37');
  });

  it('diz até quando a Agenda está aberta em vez de "sem horários" depois do limite', async () => {
    const { ctx } = fixture();
    const text = await listFreeSlots(ctx, { conversa: contactRef(account, contact), data: '2027-02-16', dias: 7 });
    expect(text).toContain('A Agenda só está aberta até 13/01/2027');
    expect(text).not.toContain('Sem horários livres');
  });

  it('permite marcar o primeiro horário válido oferecido depois da antecedência', async () => {
    const { ctx, writes } = fixture();
    await expect(book(ctx, {
      conversa: contactRef(account, contact), data: '2026-12-14', hora: '10:00',
    })).resolves.toMatchObject({ professionalId: professional });
    expect(writes).toEqual([expect.objectContaining({
      p_starts_at: '2026-12-14T13:00:00.000Z', p_ends_at: '2026-12-14T13:50:00.000Z',
    })]);
  });
});

import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { autoResumeIfIdle, remindUnansweredHandoffs } from './auto-resume';
import { minutesLabel } from './labels';

const NOW = Date.parse('2026-12-10T20:00:00Z');

function fakeDb(conv: object | null, teamRows: object[], updated: object | null = { id: 'c1' }) {
  const updates: unknown[] = [];
  const filters: unknown[][] = [];
  const db = {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      let isUpdate = false;
      chain.select = () => chain;
      chain.update = (v: unknown) => {
        isUpdate = true;
        updates.push(v);
        return chain;
      };
      for (const step of ['eq', 'gte'])
        chain[step] = (...args: unknown[]) => {
          if (isUpdate) filters.push(args);
          return chain;
        };
      chain.limit = async () => ({ data: table === 'messages' ? teamRows : [], error: null });
      chain.maybeSingle = async () => ({ data: isUpdate ? updated : conv, error: null });
      return chain;
    },
  } as unknown as SupabaseClient;
  return { db, updates, filters };
}

const paused = (minutesAgo: number) => ({
  ai_autoreply_disabled: true,
  aglabs_ai_paused_at: new Date(NOW - minutesAgo * 60_000).toISOString(),
});
const args = { accountId: 'a1', conversationId: 'c1', autoResumeMinutes: 60 };

describe('autoResumeIfIdle', () => {
  it('devolve ao agente depois do prazo sem mensagem da equipe', async () => {
    const { db, updates, filters } = fakeDb(paused(61), []);
    expect(await autoResumeIfIdle(db, args, NOW)).toBe(true);
    expect(updates).toEqual([{ ai_autoreply_disabled: false, assigned_agent_id: null, ai_reply_count: 0, ai_handoff_summary: null }]);
    // Só a mesma pausa: um clique em Retomar/Assumir no meio vence.
    expect(filters).toContainEqual(['aglabs_ai_paused_at', paused(61).aglabs_ai_paused_at]);
  });

  it('uma pausa por robô dura pelo menos 24 horas', async () => {
    const note = { ai_handoff_summary: 'Parece um robô: as mensagens são de atendimento automático.' };
    const early = fakeDb({ ...paused(23 * 60), ...note }, []);
    expect(await autoResumeIfIdle(early.db, args, NOW)).toBe(false);
    const late = fakeDb({ ...paused(24 * 60 + 1), ...note }, []);
    expect(await autoResumeIfIdle(late.db, args, NOW)).toBe(true);
  });

  it('espera o prazo', async () => {
    const { db, updates } = fakeDb(paused(30), []);
    expect(await autoResumeIfIdle(db, args, NOW)).toBe(false);
    expect(updates).toEqual([]);
  });

  it('não retoma se a equipe escreveu no prazo', async () => {
    const { db, updates } = fakeDb(paused(120), [{ id: 'm1' }]);
    expect(await autoResumeIfIdle(db, args, NOW)).toBe(false);
    expect(updates).toEqual([]);
  });

  it('desligado (0) ou conversa não pausada', async () => {
    expect(await autoResumeIfIdle(fakeDb(paused(500), []).db, { ...args, autoResumeMinutes: 0 }, NOW)).toBe(false);
    expect(await autoResumeIfIdle(fakeDb({ ai_autoreply_disabled: false, aglabs_ai_paused_at: null }, []).db, args, NOW)).toBe(false);
  });
});

// A thenable query builder: every call is recorded, and the handler answers
// by table, operation and filters.
type Call = { table: string; op: 'select' | 'update' | 'insert'; filters: unknown[][]; payload?: unknown };
function scriptedDb(handler: (call: Call) => unknown) {
  const calls: Call[] = [];
  const db = {
    from: (table: string) => {
      const call: Call = { table, op: 'select', filters: [] };
      const run = () => {
        calls.push(call);
        return Promise.resolve({ data: handler(call), error: null });
      };
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.update = (v: unknown) => ((call.op = 'update'), (call.payload = v), chain);
      chain.insert = (v: unknown) => ((call.op = 'insert'), (call.payload = v), run());
      for (const f of ['eq', 'is', 'neq', 'lte', 'gte', 'in', 'order'])
        chain[f] = (...args: unknown[]) => (call.filters.push([f, ...args]), chain);
      chain.limit = () => run();
      chain.maybeSingle = () => run();
      chain.then = (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => run().then(ok, fail);
      return chain;
    },
  } as unknown as SupabaseClient;
  return { db, calls };
}

const pausedConv = (id: string, account: string, minutesAgo: number, assigned: string | null = null) => ({
  id,
  account_id: account,
  contact_id: `ct-${id}`,
  assigned_agent_id: assigned,
  aglabs_ai_paused_at: new Date(NOW - minutesAgo * 60_000).toISOString(),
  contact: { name: `Cliente ${id}`, phone: null },
});

describe('remindUnansweredHandoffs', () => {
  function world(opts: {
    convs: ReturnType<typeof pausedConv>[];
    settings?: object[];
    attendants?: object[];
    native?: object[];
    teamWrote?: string[];
  }) {
    return scriptedDb((call) => {
      if (call.table === 'conversations' && call.op === 'select') return opts.convs;
      if (call.table === 'conversations' && call.op === 'update') return { id: 'claimed' };
      if (call.table === 'aglabs_assistant') return opts.settings ?? [];
      if (call.table === 'aglabs_attendants') return opts.attendants ?? [];
      if (call.table === 'ai_configs') return opts.native ?? [];
      if (call.table === 'messages') {
        const conv = call.filters.find((x) => x[0] === 'eq' && x[1] === 'conversation_id')?.[2] as string;
        return (opts.teamWrote ?? []).includes(conv) ? [{ id: 'm1' }] : [];
      }
      if (call.table === 'profiles') {
        if (call.filters.some((x) => x[0] === 'in' && x[1] === 'account_role')) return [{ user_id: 'admin-1' }];
        const wanted = call.filters.find((x) => x[0] === 'eq' && x[1] === 'user_id')?.[2];
        return wanted ? { user_id: wanted } : null;
      }
      return null;
    });
  }
  const notes = (calls: Call[]) =>
    calls.filter((c) => c.table === 'notifications').flatMap((c) => c.payload as { user_id: string; body: string }[]);
  const claims = (calls: Call[]) => calls.filter((c) => c.table === 'conversations' && c.op === 'update');

  it('lembra a equipe no atendimento nativo, pelo destino da transferência', async () => {
    const { db, calls } = world({
      convs: [pausedConv('c1', 'acc', 20)],
      native: [{ account_id: 'acc', is_active: true, auto_reply_enabled: true, handoff_agent_id: 'user-9' }],
    });
    expect(await remindUnansweredHandoffs(db, NOW)).toBe(1);
    expect(notes(calls)).toEqual([
      expect.objectContaining({ user_id: 'user-9', body: 'Cliente c1 está sem resposta da equipe há 15 min.' }),
    ]);
  });

  it('com agente gerenciado, usa o destino dele e respeita o tempo da empresa', async () => {
    const { db, calls } = world({
      convs: [pausedConv('c1', 'acc', 20), pausedConv('c2', 'acc', 40, 'user-3')],
      settings: [{ account_id: 'acc', handoff_auto_resume_minutes: 60, handoff_reminder_minutes: 30 }],
      attendants: [{ account_id: 'acc', enabled: true, handoff_user_id: null }],
      native: [{ account_id: 'acc', is_active: true, auto_reply_enabled: true, handoff_agent_id: 'user-9' }],
    });
    expect(await remindUnansweredHandoffs(db, NOW)).toBe(1);
    // c1 ainda não deu 30 min; c2 vai para quem está como responsável.
    expect(notes(calls).map((n) => n.user_id)).toEqual(['user-3']);
    expect(claims(calls)).toHaveLength(1);
  });

  it('lembrete desligado ou empresa sem IA atendendo: marca como tratado, sem aviso', async () => {
    const { db, calls } = world({
      convs: [pausedConv('c1', 'off', 20), pausedConv('c2', 'semia', 20)],
      settings: [{ account_id: 'off', handoff_auto_resume_minutes: 60, handoff_reminder_minutes: 0 }],
      native: [
        { account_id: 'off', is_active: true, auto_reply_enabled: true, handoff_agent_id: null },
        { account_id: 'semia', is_active: true, auto_reply_enabled: false, handoff_agent_id: null },
      ],
    });
    expect(await remindUnansweredHandoffs(db, NOW)).toBe(0);
    expect(notes(calls)).toEqual([]);
    expect(claims(calls)).toHaveLength(2);
  });

  it('não lembra se a equipe já escreveu', async () => {
    const { db, calls } = world({
      convs: [pausedConv('c1', 'acc', 20)],
      native: [{ account_id: 'acc', is_active: true, auto_reply_enabled: true, handoff_agent_id: null }],
      teamWrote: ['c1'],
    });
    expect(await remindUnansweredHandoffs(db, NOW)).toBe(0);
    expect(notes(calls)).toEqual([]);
  });
});

describe('minutesLabel', () => {
  it.each([
    [15, '15 min'],
    [60, '1 h'],
    [90, '90 min'],
    [240, '4 h'],
  ])('%i', (m, label) => expect(minutesLabel(m)).toBe(label));
});

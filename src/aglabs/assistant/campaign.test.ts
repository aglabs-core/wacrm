import { beforeEach, describe, expect, it, vi } from 'vitest';
import { firstName } from '@/aglabs/broadcasts/first-name';
import { templateAsText } from '@/lib/whatsapp/evolution/template-text';
import { campaignPreview } from '@/aglabs/components/assistant-chat';
import { parseOperation } from './operator-intent';
import { parseAction, templateRequest, type CampaignAction } from './protocol';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, rpc: [] as Record<string, unknown>[] }));

function db() {
  return {
    rpc: async (_name: string, args: Row) => {
      state.rpc.push(args);
      return { data: [{ broadcast_id: 'b1', recipient_id: 'r1', contact_id: 'c1' }], error: null };
    },
    from(table: string) {
      const rows = () => (state.tables[table] ??= []);
      let list: Row[] | null = null;
      let mode: 'read' | 'update' | 'delete' = 'read';
      let patch: Row = {};
      let error: { code: string } | null = null;
      const current = () => list ?? rows();
      const settle = () => {
        if (mode === 'update') current().forEach((r) => Object.assign(r, patch));
        if (mode === 'delete') state.tables[table] = rows().filter((r) => !current().includes(r));
        return { data: current(), error };
      };
      const q: Record<string, unknown> = {
        select: () => q,
        order: () => q,
        range: (a: number, b: number) => ((list = current().slice(a, b + 1)), q),
        limit: () => q,
        like: (c: string, p: string) => ((list = current().filter((r) => String(r[c]).startsWith(p.replace('%', '')))), q),
        eq: (c: string, v: unknown) => ((list = current().filter((r) => r[c] === v)), q),
        in: (c: string, v: unknown[]) => ((list = current().filter((r) => v.includes(r[c]))), q),
        insert: (r: Row) => {
          if (r.id && rows().some((x) => x.id === r.id)) error = { code: '23505' };
          else rows().push({ ...r });
          return q;
        },
        update: (p: Row) => ((mode = 'update'), (patch = p), q),
        delete: () => ((mode = 'delete'), q),
        maybeSingle: async () => ({ data: current()[0] ?? null, error }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(settle()).then(ok),
      };
      return q;
    },
  };
}

vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => db() }));
import { applyCampaign, CampaignProblem, prepareCampaign, type Actor } from './campaign-server';

const ACC = '11111111-1111-4111-8111-111111111111';
const CARD = '22222222-2222-4222-8222-222222222222';
const IMG = `/api/media/chat-media/account-${ACC}/1-arte.png`;
const actor = (role: Actor['role'] = 'owner') => ({ accountId: ACC, userId: 'u1', role, supabase: db() }) as unknown as Actor;
const campaign = (over: Row = {}) =>
  parseAction({
    kind: 'campaign',
    name: 'Ano Novo 2027',
    body: 'Feliz Ano Novo, {{1}}!',
    variables: ['first_name'],
    image: true,
    audience: { type: 'tags', tags: ['vip'] },
    ...over,
  }) as CampaignAction;

beforeEach(() => {
  state.rpc = [];
  state.tables = {
    whatsapp_config: [{ account_id: ACC, provider: 'evolution', phone_number_id: 'evo-x', status: 'connected' }],
    tags: [{ id: 't1', account_id: ACC, name: 'VIP' }],
    contact_tags: [
      { contact_id: 'c1', tag_id: 't1' },
      { contact_id: 'c2', tag_id: 't1' },
      { contact_id: 'c3', tag_id: 't1' },
    ],
    contacts: [
      { id: 'c1', account_id: ACC, name: 'MARIA Exemplo', phone: '+5511999990001' },
      { id: 'c2', account_id: ACC, name: '🎼', phone: '551199990002' },
      { id: 'c3', account_id: ACC, name: 'Sem número', phone: '' },
      { id: 'c4', account_id: ACC, name: 'Fora da tag', phone: '+5511999990004' },
    ],
    message_templates: [],
    broadcasts: [{ id: 'b1' }],
    aglabs_assistant_actions: [],
  };
});

describe("Tom's campaigns", () => {
  it('never guesses the audience', () => {
    expect(campaign({ audience: undefined })).toBeNull();
    expect(campaign({ audience: { type: 'tags', tags: [] } })).toBeNull();
    expect(campaign({ audience: { type: 'contacts', contactIds: ['x'] } })).toBeNull();
    expect(campaign({ audience: { type: 'all' } })?.audience.type).toBe('all');
  });

  it('accepts only images of the CRM', () => {
    expect(campaign({ imageUrl: 'https://outro.example/x.png' })?.imageUrl).toBeUndefined();
    expect(campaign({ imageUrl: IMG })?.imageUrl).toBe(IMG);
    expect(parseAction({ kind: 'template', name: 'a', body: 'Oi', imageUrl: 'https://outro.example/x.png' })).not.toHaveProperty('imageUrl');
  });

  it('counts the reachable people before asking to confirm', async () => {
    const { action } = await prepareCampaign(actor(), campaign(), IMG);
    expect(action).toMatchObject({ count: 2, imageUrl: IMG, audienceLabel: 'Tag vip', variables: ['first_name'] });
  });

  it('says what is missing', async () => {
    await expect(prepareCampaign(actor(), campaign(), null)).rejects.toThrow('Anexe de novo');
    await expect(prepareCampaign(actor(), campaign({ audience: { type: 'tags', tags: ['Ouro'] } }), IMG)).rejects.toThrow('"Ouro"');
    await expect(prepareCampaign(actor('agent'), campaign(), IMG)).rejects.toBeInstanceOf(CampaignProblem);
    state.tables.whatsapp_config[0].status = 'disconnected';
    await expect(prepareCampaign(actor(), campaign(), IMG)).rejects.toThrow('não está conectado');
  });

  it('on the official API a new text waits for approval', async () => {
    Object.assign(state.tables.whatsapp_config[0], { provider: 'meta', phone_number_id: '123' });
    await expect(prepareCampaign(actor(), campaign(), IMG)).rejects.toThrow('Meta');
  });

  it('creates template and queued campaign once, with each first name', async () => {
    const { action } = await prepareCampaign(actor(), campaign(), IMG);
    expect(await applyCampaign(actor(), CARD, action)).toEqual({ href: '/broadcasts/b1' });
    expect(state.tables.message_templates[0]).toMatchObject({ name: 'ano_novo_2027', status: 'APPROVED', header_media_url: IMG, language: 'pt_BR' });
    expect(state.rpc[0]).toMatchObject({ p_contact_ids: ['c1', 'c2'], p_template_params: [['Maria'], ['']] });
    expect(state.tables.broadcasts[0]).toMatchObject({ aglabs_queued: true, aglabs_header_media_url: IMG });
    expect(await applyCampaign(actor(), CARD, action)).toEqual({ href: '/broadcasts/b1' });
    expect(state.rpc).toHaveLength(1);
  });

  it('refuses when the audience changed after the card, and lets the person ask again', async () => {
    const { action } = await prepareCampaign(actor(), campaign(), IMG);
    state.tables.contact_tags.push({ contact_id: 'c4', tag_id: 't1' });
    expect((await applyCampaign(actor(), CARD, action)).error).toContain('agora são 3');
    expect(state.rpc).toHaveLength(0);
    expect(state.tables.aglabs_assistant_actions).toHaveLength(0);
  });

  it('schedules only for a time that can be kept', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-29T10:00:00-03:00'), toFake: ['Date'] });
    try {
      const { action } = await prepareCampaign(actor(), campaign({ sendAt: '2026-12-31T09:00' }), IMG);
      expect(action.when).toBe('31/12 às 09:00');
      await applyCampaign(actor(), CARD, action);
      expect(state.tables.broadcasts[0]).toMatchObject({
        status: 'scheduled',
        scheduled_at: '2026-12-31T12:00:00.000Z',
        aglabs_queued: true,
        aglabs_next_send_at: '2026-12-31T12:00:00.000Z',
      });
      await expect(prepareCampaign(actor(), campaign({ sendAt: '2026-12-31T23:00' }), IMG)).rejects.toThrow('das 8h às 20h');
      expect(campaign({ sendAt: 'quinta de manhã' })).toBeNull();
      expect((await prepareCampaign(actor(), campaign(), IMG)).action.when).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

});

describe('requests to Tom', () => {
  it('leaves groups and combined requests to the model', () => {
    for (const text of ['Envie para todos os contatos: Feliz Ano Novo', 'mande para a tag VIP: oi', 'envie para os pacientes: oi', 'crie a tag VIP e dispare uma campanha', 'crie a tag VIP, Retorno'])
      expect(parseOperation(text), text).toBeNull();
    expect(parseOperation('crie a tag Vendas e Pós')).toEqual({ kind: 'tag', name: 'Vendas e Pós' });
    expect(parseOperation('manda essa foto pra Ana Souza com a legenda: Oi')).toMatchObject({ who: 'Ana Souza', text: 'Oi' });
    expect(parseOperation('envie essa imagem para Ana Souza: Feliz Ano Novo')).toEqual({ kind: 'send', who: 'Ana Souza', text: 'Feliz Ano Novo' });
  });

  it('saves a template with its image', () => {
    const t = parseAction({ kind: 'template', name: 'ano_novo', category: 'Marketing', body: 'Oi, {{1}}!', samples: ['Maria'], imageUrl: IMG });
    expect(templateRequest(t as never)).toMatchObject({ header_type: 'image', header_media_url: IMG });
  });
});

describe('names in messages', () => {
  it('greets by first name', () => {
    expect(firstName('Antonio Garcia De Souza')).toBe('Antonio');
    expect(firstName('  JOÃO silva')).toBe('João');
    expect(firstName('Dra. Gabrielle Garcia')).toBe('Dra. Gabrielle');
    expect(firstName('🎼🎶')).toBeUndefined();
    expect(firstName('+55 64 99999-0000')).toBeUndefined();
  });

  it('does not leave a gap for a contact without a name', () => {
    const t = { body_text: 'Feliz Ano Novo, {{1}}! Até logo, {{2}}.' } as never;
    expect(templateAsText(t, { body: ['', 'Ana'] })).toBe('Feliz Ano Novo! Até logo, Ana.');
    expect(campaignPreview('Oi, {{1}}!', ['first_name'])).toBe('Oi, [primeiro nome]!');
  });
});

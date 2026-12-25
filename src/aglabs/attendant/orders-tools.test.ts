import { describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { customerOrders, registerOrder, requestChange } from './orders-tools';
import { ToolError } from './agenda-tools';
import { contactRef } from './ref';
import type { Attendant } from './config';

const account = '11111111-1111-4111-8111-111111111111';
const contact = '22222222-2222-4222-8222-222222222222';

function fixture(opts: { orders?: unknown[]; noticeFails?: boolean; changes?: unknown[]; changeResult?: string } = {}) {
  const calls: { path: string; body: unknown }[] = [];
  const db = createClient('http://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        calls.push({ path: url.pathname + url.search, body });
        let data: unknown = [];
        let status = 200;
        if (url.pathname.endsWith('/contacts')) data = [{ name: 'Aline Fictícia', phone: null }];
        if (url.pathname.endsWith('/rpc/aglabs_order_create'))
          data = [{ id: '44444444-4444-4444-8444-444444444444', reference: 'P-0007' }];
        if (url.pathname.endsWith('/profiles')) data = [{ user_id: '55555555-5555-4555-8555-555555555555' }];
        if (url.pathname.endsWith('/notifications') && opts.noticeFails) status = 500;
        if (url.pathname.endsWith('/conversations')) data = [{ id: '66666666-6666-4666-8666-666666666666' }];
        if (url.pathname.endsWith('/aglabs_order_snapshots')) data = opts.orders ?? [];
        if (url.pathname.endsWith('/aglabs_order_changes')) data = opts.changes ?? [];
        if (url.pathname.endsWith('/rpc/aglabs_order_request_change')) data = opts.changeResult ?? 'requested';
        return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
      },
    },
  });
  const attendant = {
    accountId: account, name: 'Atendente fictícia', modules: ['orders'],
  } as unknown as Attendant;
  return { calls, ctx: { db, attendant, now: Date.now() } };
}

describe('pedidos_registrar', () => {
  it('registra como Novo, com itens, data e pagamento, e avisa a equipe', async () => {
    const { calls, ctx } = fixture();
    const text = await registerOrder(ctx, {
      conversa: contactRef(account, contact),
      itens: [{ quantidade: 2, descricao: 'Bolo de cenoura', valor_unitario: 40 }, { descricao: 'Vela', valor_unitario: 5.9 }],
      entrega_ou_retirada: 'entrega', data: '2026-12-14', horario: '14:00', endereco: 'Rua Fictícia, 10',
      taxa_entrega: 10, pagamento: 'pix',
    });
    expect(text).toContain('P-0007');
    expect(text).toMatch(/R\$\s?95,90/);
    const rpc = calls.find((c) => c.path.includes('aglabs_order_create'))!.body as Record<string, unknown>;
    expect(rpc).toMatchObject({ p_account_id: account, p_contact_id: contact, p_conversation_id: null, p_agent_closed: true, p_actor: null });
    expect(rpc.p_fields).toMatchObject({
      status: 'recebido', fulfillment: 'delivery', amount_cents: 9590, customer_name: 'Aline Fictícia',
      summary: '2× Bolo de cenoura, 1× Vela', scheduled_date: '2026-12-14', scheduled_slot: '14:00',
      delivery_address: 'Rua Fictícia, 10', delivery_fee_cents: 1000, payment_method: 'pix', payment_status: 'pending',
      items: [{ quantity: 2, name: 'Bolo de cenoura', unit_cents: 4000, note: null }, { quantity: 1, name: 'Vela', unit_cents: 590, note: null }],
    });
    const notice = calls.find((c) => c.path.startsWith('/rest/v1/notifications'))!.body as Record<string, unknown>[];
    expect(notice[0]).toMatchObject({ type: 'order_created', title: 'Novo pedido' });
    expect(String(notice[0].body)).toContain('Atendente fictícia registrou o pedido P-0007 de Aline Fictícia');
  });

  it('usa o valor informado quando os itens não têm preço', async () => {
    const { calls, ctx } = fixture();
    await registerOrder(ctx, { conversa: contactRef(account, contact), itens: [{ descricao: 'Arranjo' }], valor: 120 });
    const rpc = calls.find((c) => c.path.includes('aglabs_order_create'))!.body as { p_fields: Record<string, unknown> };
    expect(rpc.p_fields).toMatchObject({ amount_cents: 12000, summary: '1× Arranjo' });
  });

  it('um aviso que falha não faz o agente registrar de novo', async () => {
    const { ctx } = fixture({ noticeFails: true });
    await expect(registerOrder(ctx, { conversa: contactRef(account, contact), itens: [{ descricao: '1 vaso' }] })).resolves.toContain('P-0007');
  });

  it('recusa referência de outra empresa, pedido vazio e data inválida', async () => {
    const { ctx } = fixture();
    await expect(registerOrder(ctx, { conversa: contactRef('99999999-9999-4999-8999-999999999999', contact), itens: [{ descricao: 'x' }] }))
      .rejects.toBeInstanceOf(ToolError);
    await expect(registerOrder(ctx, { conversa: contactRef(account, contact), itens: [{ descricao: '  ' }] }))
      .rejects.toThrow('Informe ao menos um item do pedido.');
    await expect(registerOrder(ctx, { conversa: contactRef(account, contact), itens: 'texto solto' }))
      .rejects.toBeInstanceOf(ToolError);
    await expect(registerOrder(ctx, { conversa: contactRef(account, contact), itens: [{ descricao: 'x' }], data: '2026-02-30' }))
      .rejects.toBeInstanceOf(ToolError);
  });
});

describe('pedidos_solicitar_alteracao', () => {
  const own = [{ id: '77777777-7777-4777-8777-777777777777', reference: 'P-0012', customer_name: 'Aline Fictícia', origin: 'crm' }];

  it('envia a alteração do pedido do próprio cliente e avisa a equipe', async () => {
    const { calls, ctx } = fixture({ orders: own });
    const text = await requestChange(ctx, {
      conversa: contactRef(account, contact), pedido: 'p12', descricao: 'Trocar para sábado de manhã',
      mudancas: { data: '2026-12-19', horario: 'manhã' },
    });
    expect(text).toContain('enviada para a equipe conferir');
    const rpc = calls.find((c) => c.path.includes('aglabs_order_request_change'))!.body as Record<string, unknown>;
    expect(rpc).toMatchObject({
      p_order_id: own[0].id, p_requested_by: 'agent', p_description: 'Trocar para sábado de manhã',
      p_proposed: { scheduled_date: '2026-12-19', scheduled_slot: 'manhã' },
    });
    const notice = calls.find((c) => c.path.startsWith('/rest/v1/notifications'))!.body as Record<string, unknown>[];
    expect(notice[0]).toMatchObject({ type: 'order_change_requested' });
  });

  it('não mexe em pedido de outro cliente', async () => {
    const { calls, ctx } = fixture({ orders: own });
    await expect(requestChange(ctx, { conversa: contactRef(account, contact), pedido: 'P-0099', descricao: 'x' }))
      .rejects.toThrow('não é deste cliente');
    expect(calls.some((c) => c.path.includes('aglabs_order_request_change'))).toBe(false);
  });

  it('pedido encerrado vai para a equipe', async () => {
    const { ctx } = fixture({ orders: own, changeResult: 'closed' });
    expect(await requestChange(ctx, { conversa: contactRef(account, contact), pedido: 'P-0012', descricao: 'x' }))
      .toContain('já foi encerrado');
  });
});

describe('pedidos_do_cliente', () => {
  it('lista etapa, entrega e valor dos pedidos do cliente', async () => {
    const { ctx } = fixture({
      orders: [{ reference: 'P-0007', status: 'em_producao', summary: '2 buquês', fulfillment: 'delivery',
        amount_cents: 4590, currency: 'BRL', placed_at: '2026-12-11T15:00:00Z' }],
    });
    const text = await customerOrders(ctx, { conversa: contactRef(account, contact) });
    expect(text).toContain('P-0007');
    expect(text).toContain('Em produção');
    expect(text).toContain('entrega');
    expect(text).toMatch(/R\$\s?45,90/);
  });

  it('mostra a alteração esperando a equipe', async () => {
    const { ctx } = fixture({
      orders: [{ id: '77777777-7777-4777-8777-777777777777', reference: 'P-0012', status: 'confirmado', summary: '1× Bolo',
        fulfillment: 'pickup', amount_cents: null, currency: null, placed_at: '2026-12-11T15:00:00Z',
        scheduled_date: '2026-12-19', scheduled_slot: 'manhã' }],
      changes: [{ order_id: '77777777-7777-4777-8777-777777777777', status: 'pending', created_at: '2026-12-11T16:00:00Z' }],
    });
    const text = await customerOrders(ctx, { conversa: contactRef(account, contact) });
    expect(text).toContain('para 19/12 manhã');
    expect(text).toContain('alteração esperando a equipe conferir');
  });

  it('diz quando não há pedidos', async () => {
    const { ctx } = fixture();
    expect(await customerOrders(ctx, { conversa: contactRef(account, contact) })).toBe('Este cliente ainda não tem pedidos.');
  });
});

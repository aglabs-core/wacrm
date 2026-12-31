// Pedidos tools for the managed agent (served over MCP by /api/aglabs/mcp).
// Like the Agenda tools, each call is bound to one conversation through its
// signed reference: the agent records, reads and asks to change orders only
// for the customer it is talking to. New orders start as "Novo" and changes
// wait for the team; the team is notified of both.
import { ORDER_STATUSES, orderAmount, orderDate, type OrderStatus } from '@/aglabs/orders/domain';
import { orderReferenceQuery } from '@/aglabs/orders/store';
import {
  createOrder, notifyNewOrder, notifyOrderChange, OrderInputError, parseFields, parseProposedChange,
  requestOrderChange,
} from '@/aglabs/orders/write';
import { conversation, type Ctx, ToolError } from './agenda-tools';

function inputError(err: unknown): never {
  if (err instanceof OrderInputError) throw new ToolError(err.message);
  throw err;
}

/** The agent's item list (pt keys) in the shape the panel and the server use. */
function agentItems(value: unknown) {
  if (!Array.isArray(value)) throw new ToolError('Informe os itens do pedido (uma lista, um item por produto).');
  return value.map((raw) => {
    const i = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return { quantity: i.quantidade, name: i.descricao, unitPrice: i.valor_unitario, note: i.observacao };
  });
}

export async function registerOrder(ctx: Ctx, args: Record<string, unknown>): Promise<string> {
  const conv = await conversation(ctx, args.conversa);
  const isConversation = conv.id !== conv.contactId;
  let fields;
  try {
    fields = parseFields({
      items: agentItems(args.itens),
      customerName: args.nome ?? conv.label,
      fulfillment: args.entrega_ou_retirada,
      scheduledDate: args.data,
      scheduledSlot: args.horario,
      deliveryAddress: args.endereco,
      deliveryFee: args.taxa_entrega,
      paymentMethod: args.pagamento,
      paymentStatus: args.pagamento ? 'pending' : null,
      amount: args.valor,
      notes: args.observacoes,
    });
  } catch (err) {
    inputError(err);
  }
  const order = await createOrder(ctx.db, {
    accountId: ctx.attendant.accountId,
    conversationId: isConversation ? conv.id : null,
    contactId: conv.contactId,
    fields,
    byAgent: true,
  });
  try {
    await notifyNewOrder(ctx.db, {
      accountId: ctx.attendant.accountId,
      conversationId: isConversation ? conv.id : null,
      contactId: conv.contactId,
      agentName: ctx.attendant.name,
      reference: order.reference,
      customer: fields.customerName ?? conv.label,
      summary: fields.summary,
    });
  } catch (err) {
    // The order exists; a failed notice must not make the agent register it again.
    console.error('[aglabs orders] new order notice failed:', err);
  }
  const total = fields.amountCents !== null ? ` Total: ${orderAmount(fields.amountCents, 'BRL')}.` : '';
  return `Pedido ${order.reference} registrado como Novo.${total} A equipe confirma e acompanha pelo painel de Pedidos.`;
}

/** Orders of this conversation's customer (native carry the contact; imported only the conversation). */
async function customerOrderRows(ctx: Ctx, contactId: string, columns: string, limit: number) {
  const { data: convs, error: convError } = await ctx.db
    .from('conversations')
    .select('id')
    .eq('account_id', ctx.attendant.accountId)
    .eq('contact_id', contactId)
    .limit(20);
  if (convError) throw convError;
  const ids = (convs ?? []).map((c) => c.id as string);
  const match = [`contact_id.eq.${contactId}`, ...(ids.length ? [`conversation_id.in.(${ids.join(',')})`] : [])];
  const { data, error } = await ctx.db
    .from('aglabs_order_snapshots')
    .select(columns)
    .eq('account_id', ctx.attendant.accountId)
    .or(match.join(','))
    .order('placed_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as unknown as Record<string, unknown>[];
}

const CHANGE_STATE: Record<string, string> = {
  pending: 'alteração esperando a equipe conferir',
  approved: 'última alteração aprovada pela equipe',
  declined: 'última alteração não aprovada: a equipe vai falar com o cliente',
};

export async function customerOrders(ctx: Ctx, args: Record<string, unknown>): Promise<string> {
  const conv = await conversation(ctx, args.conversa);
  const rows = await customerOrderRows(ctx, conv.contactId,
    'id,reference,status,summary,fulfillment,amount_cents,currency,placed_at,scheduled_date,scheduled_slot', 5);
  if (!rows.length) return 'Este cliente ainda não tem pedidos.';
  const { data: changes, error } = await ctx.db
    .from('aglabs_order_changes')
    .select('order_id,status,created_at')
    .eq('account_id', ctx.attendant.accountId)
    .in('order_id', rows.map((o) => o.id as string))
    .neq('status', 'superseded')
    .order('created_at', { ascending: false });
  if (error) throw error;
  const lastChange = new Map<string, string>();
  for (const c of changes ?? []) if (!lastChange.has(c.order_id as string)) lastChange.set(c.order_id as string, c.status as string);
  return [
    'Pedidos mais recentes deste cliente:',
    ...rows.map((o) => {
      const due = o.scheduled_date
        ? `para ${(o.scheduled_date as string).slice(8, 10)}/${(o.scheduled_date as string).slice(5, 7)}${o.scheduled_slot ? ` ${o.scheduled_slot as string}` : ''}`
        : null;
      const parts = [
        `${o.reference as string} (${orderDate(o.placed_at as string)})`,
        ORDER_STATUSES[o.status as OrderStatus] ?? (o.status as string),
        o.fulfillment === 'delivery' ? 'entrega' : o.fulfillment === 'pickup' ? 'retirada' : null,
        due,
        o.amount_cents !== null && o.currency ? orderAmount(o.amount_cents as number, o.currency as string) : null,
        lastChange.has(o.id as string) ? CHANGE_STATE[lastChange.get(o.id as string)!] : null,
      ].filter(Boolean);
      const summary = ((o.summary as string | null) ?? '').replace(/\s+/g, ' ').slice(0, 160);
      return `- ${parts.join(' · ')}${summary ? `: ${summary}` : ''}`;
    }),
  ].join('\n');
}

export async function requestChange(ctx: Ctx, args: Record<string, unknown>): Promise<string> {
  const conv = await conversation(ctx, args.conversa);
  const reference = typeof args.pedido === 'string' ? orderReferenceQuery(args.pedido) : null;
  if (!reference) throw new ToolError('Informe o número do pedido (ex.: P-0012). Consulte com pedidos_do_cliente.');
  // Only an order of this customer: never another person's order by number.
  const own = (await customerOrderRows(ctx, conv.contactId, 'id,reference,customer_name,origin', 20))
    .find((o) => o.reference === reference);
  if (!own) throw new ToolError(`O pedido ${reference} não é deste cliente. Consulte com pedidos_do_cliente.`);
  let proposed;
  try {
    proposed = parseProposedChange(
      args.mudancas && typeof args.mudancas === 'object' ? (args.mudancas as Record<string, unknown>) : null,
    );
  } catch (err) {
    inputError(err);
  }
  let result;
  try {
    result = await requestOrderChange(ctx.db, {
      accountId: ctx.attendant.accountId,
      orderId: own.id as string,
      description: typeof args.descricao === 'string' ? args.descricao : '',
      proposed,
      requestedBy: 'agent',
    });
  } catch (err) {
    inputError(err);
  }
  if (result === 'closed') {
    return `O pedido ${reference} já foi encerrado e não pode mais ser alterado por aqui. Passe a conversa para a equipe.`;
  }
  if (result !== 'requested') {
    return `O pedido ${reference} não pode ser alterado por aqui. Passe a conversa para a equipe.`;
  }
  const isConversation = conv.id !== conv.contactId;
  try {
    await notifyOrderChange(ctx.db, {
      accountId: ctx.attendant.accountId,
      conversationId: isConversation ? conv.id : null,
      contactId: conv.contactId,
      agentName: ctx.attendant.name,
      reference,
      customer: (own.customer_name as string | null) ?? conv.label,
      description: typeof args.descricao === 'string' ? args.descricao : '',
    });
  } catch (err) {
    console.error('[aglabs orders] change notice failed:', err);
  }
  return `Alteração do pedido ${reference} enviada para a equipe conferir. Diga ao cliente que a equipe confirma em seguida; não confirme a alteração antes disso.`;
}

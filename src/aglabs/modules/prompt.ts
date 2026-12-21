// AG LABS: what Tom knows about the company's modules (Agenda, Pedidos) when
// a question is not one of the direct ones (modules/tom.ts). Tom always
// learns which modules are on, so he never says he has no access to one the
// company uses; when the conversation is about a module, he also gets its
// current data (Agenda: the next days and free times; Pedidos: the open
// queue). Reads use the person's client for orders (RLS) and the service
// client for the Agenda, already scoped by account. Server only.
import type { AccountContext } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { grantedModules, type AccountModule } from './account-modules';
import { ToolError, type Ctx } from '@/aglabs/attendant/agenda-tools';
import type { Attendant } from '@/aglabs/attendant/config';
import { teamAgenda, teamFreeSlots } from '@/aglabs/team/tools';
import { listOrders } from '@/aglabs/orders/store';
import { ORDER_STATUSES } from '@/aglabs/orders/domain';

const AGENDA_WORDS =
  /agend|agenda|hor[aá]rio|vaga|consulta|atendimento|paciente|marca|remarc|desmarc|semana|amanh|hoje|ontem|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo|\b\d{1,2}\/\d{1,2}\b|livre|ocupad|expediente/i;
const ORDER_WORDS =
  /pedido|entrega|retirada|encomenda|produ[cç][aã]o|pronto|delivery/i;
const AGENDA_DAYS = 7;

/** Recent text the person wrote: decides which module data goes in. */
function recentAsk(turns: { role: string; content: string }[]) {
  return turns
    .filter((t) => t.role === 'user')
    .slice(-3)
    .map((t) => t.content)
    .join('\n');
}

async function agendaContext(accountId: string): Promise<string> {
  const db = supabaseAdmin();
  const { data: row } = await db
    .from('aglabs_attendants')
    .select('name,agenda_notice_hours,agenda_horizon_days')
    .eq('account_id', accountId)
    .maybeSingle();
  // The same limits the company's agent uses to offer times (defaults of 9030).
  const ctx: Ctx = {
    db,
    now: Date.now(),
    attendant: {
      accountId,
      name: (row?.name as string | undefined) ?? 'Atendimento',
      agendaNoticeHours: (row?.agenda_notice_hours as number | undefined) ?? 0,
      agendaHorizonDays: (row?.agenda_horizon_days as number | undefined) ?? 30,
    } as Attendant,
  };
  const { data: pros } = await db
    .from('aglabs_agenda_professionals')
    .select('id')
    .eq('account_id', accountId)
    .eq('active', true)
    .limit(3);
  const slotParts = await Promise.all(
    (pros ?? []).map((p) =>
      teamFreeSlots(ctx, { profissional: p.id, dias: AGENDA_DAYS }).catch(
        (err) =>
          err instanceof ToolError
            ? err.message
            : 'Não consegui ler os horários livres agora.'
      )
    )
  );
  const bookings = await teamAgenda(ctx, { dias: AGENDA_DAYS }).catch((err) =>
    err instanceof ToolError
      ? err.message
      : 'Não consegui ler os agendamentos agora.'
  );
  return [
    `### Agenda (próximos ${AGENDA_DAYS} dias, lida agora do CRM)`,
    bookings,
    '',
    ...slotParts,
  ].join('\n');
}

async function ordersContext(account: AccountContext): Promise<string> {
  const open = await listOrders(account, { kind: 'queue' }, undefined, 24);
  if (!open.ok)
    return '### Pedidos em aberto\nNão consegui ler os pedidos agora.';
  if (!open.rows.length)
    return '### Pedidos em aberto\nNenhum pedido em aberto.';
  const lines = open.rows.map((o) => {
    const mode =
      o.fulfillment === 'delivery'
        ? 'entrega'
        : o.fulfillment === 'pickup'
          ? 'retirada'
          : '';
    const amount =
      o.amount_cents !== null
        ? ` · R$ ${(o.amount_cents / 100).toFixed(2).replace('.', ',')}`
        : '';
    return `- ${o.reference} · ${o.customer_name ?? 'sem nome'} · ${ORDER_STATUSES[o.status]}${mode ? ` · ${mode}` : ''}${amount}`;
  });
  return [
    '### Pedidos em aberto (lidos agora do CRM)',
    ...lines,
    open.next ? '(há mais pedidos em /pedidos)' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

const MODULE_NOTES: Record<AccountModule, string> = {
  agenda:
    'Agenda (/agenda) está ligada: você vê os agendamentos, o status (Marcado, Confirmou, Presente, Ausente, Cancelou) e os horários livres. Responda com os dados abaixo quando vierem; se não vierem ou não bastarem, peça o dia ou período ("agenda de amanhã", "próximo horário livre") em vez de dizer que não tem acesso. Você não marca nem remarca sozinho: para avisar clientes, use o pedido "remarque os clientes de amanhã à tarde" ou um rascunho de mensagem; quem responde e marca com o cliente é o agente de atendimento.',
  orders:
    'Pedidos (/pedidos) está ligado: você vê os pedidos em aberto e as contagens ("quantos pedidos hoje"). Responda com os dados abaixo quando vierem; nunca diga que não tem acesso aos pedidos.',
};

/** Prompt section for the company's modules, or '' when it has none. */
export async function modulesForPrompt(
  account: AccountContext,
  turns: { role: string; content: string }[]
): Promise<string> {
  const modules = await grantedModules(account);
  if (!modules.length) return '';
  const ask = recentAsk(turns);
  const data = await Promise.all([
    modules.includes('agenda') && AGENDA_WORDS.test(ask)
      ? agendaContext(account.accountId).catch((err) => {
          console.error('[aglabs/assistant] agenda context failed', err);
          return '';
        })
      : '',
    modules.includes('orders') && ORDER_WORDS.test(ask)
      ? ordersContext(account).catch((err) => {
          console.error('[aglabs/assistant] orders context failed', err);
          return '';
        })
      : '',
  ]);
  return [
    '## Módulos da empresa',
    ...modules.map((m) => `- ${MODULE_NOTES[m]}`),
    ...data.filter(Boolean),
  ].join('\n');
}

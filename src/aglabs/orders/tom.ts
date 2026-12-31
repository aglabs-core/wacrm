import type { AccountContext } from "@/lib/auth/account";
import { canReadOrders } from "./access";
import { findOrder, listOrders, ordersOfCustomer, ordersPlacedBetween } from "./store";
import { ORDER_REFERENCE, ORDER_STATUSES, ORDER_TZ, ORDER_UUID, orderBusinessDay, type OrderStatus, type QueueStage } from "./domain";

export type CountPeriod = "today" | "yesterday" | "week" | "month";
type Mode = "delivery" | "pickup";
type OrderQuestion = { kind: "list"; stage?: QueueStage; status?: OrderStatus }
  | { kind: "history" }
  | { kind: "conversation" }
  | { kind: "reference"; reference: string }
  | { kind: "count"; period: CountPeriod }
  | { kind: "customer"; name: string; mode?: Mode };

const PERIOD_WORDS: Record<string, CountPeriod> = {
  hoje: "today", ontem: "yesterday", semana: "week", "essa semana": "week", "esta semana": "week",
  "nessa semana": "week", "nesta semana": "week", "na semana": "week", "da semana": "week",
  mes: "month", "esse mes": "month", "este mes": "month", "nesse mes": "month", "neste mes": "month",
  "no mes": "month", "do mes": "month",
};
const NOT_A_NAME = /^(?:hoje|ontem|semana|mes|esta|essa|nesta|nessa|este|esse|neste|nesse|desta|dessa|deste|desse|conversa|cliente|clientes|entrega|retirada)\b/;

/** Recognise only explicit reads. Do not pass IDs through generic contact
 * lookup, infer from past turns, or send order content to an AI provider. */
export function parseOrderQuestion(text: string): OrderQuestion | null {
  const query = text.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[?.!]+$/, "").replace(/\s+/g, " ");
  const byId = /^(?:\/pedido|pedido|status (?:do|de) pedido|(?:qual (?:e )?o )?status do pedido) #?([a-z0-9][a-z0-9_-]{2,63})$/.exec(query);
  const reference = byId?.[1].toUpperCase();
  if (reference && ORDER_REFERENCE.test(reference) && (query.startsWith("/pedido ") || /[0-9_-]/.test(reference))) return { kind: "reference", reference };
  if (/^(?:\/pedidos|pedidos|listar pedidos|quais (?:sao )?os pedidos(?: abertos)?|pedidos abertos)$/.test(query)) return { kind: "list" };
  if (/^(?:pedidos desta conversa|quais (?:sao )?os pedidos desta conversa)$/.test(query)) return { kind: "conversation" };
  if (/^(?:historico de pedidos de hoje|pedidos finalizados hoje)$/.test(query)) return { kind: "history" };
  const stageQuery = /^(?:(?:quais (?:sao )?(?:os )?)?pedidos(?: estao)?) (novos|aceitos|confirmados|em preparacao|em producao|prontos|em entrega|sairam para entrega)$/.exec(query)?.[1];
  const stages: Record<string, QueueStage> = {
    novos: "novos", aceitos: "producao", confirmados: "producao", "em preparacao": "producao",
    "em producao": "producao", prontos: "prontos", "em entrega": "entrega", "sairam para entrega": "entrega",
  };
  if (stageQuery && stages[stageQuery]) return { kind: "list", stage: stages[stageQuery] };
  const count = /^quantos pedidos(?: (?:tivemos|temos|recebemos|entraram|chegaram|tem|teve|foram feitos|fizemos|vendemos))?(?: (?:de |do |no |na )?(hoje|ontem|(?:essa|esta|nessa|nesta|na|da) semana|semana|(?:esse|este|nesse|neste|no|do) mes|mes))?(?: ate agora)?$/.exec(query);
  if (count) return { kind: "count", period: PERIOD_WORDS[count[1] ?? "hoje"] };
  const customer = /^(?:(?:qual (?:e |eh )?|como (?:esta|ta) )?(?:o |os |a )?(?:ultimo |status do )?pedidos? (?:da|do|de) (?:cliente )?([a-z][a-z' -]{1,39}?))(?: (?:e|eh|vai ser|sera|foi|esta) (?:pra|para|de) (entrega|entregar|retirada|retirar))?$/.exec(query);
  if (customer && !NOT_A_NAME.test(customer[1])) {
    const mode = customer[2] ? (customer[2].startsWith("entreg") ? "delivery" : "pickup") : undefined;
    return { kind: "customer", name: customer[1].trim(), ...(mode ? { mode } : {}) };
  }
  return null;
}

const MODE_LABEL: Record<Mode, string> = { delivery: "entrega", pickup: "retirada" };
const DAY_MS = 86_400_000;

/** Start (inclusive) and end (exclusive) of the period in São Paulo time. */
export function periodRange(period: CountPeriod, now = new Date()) {
  const today = orderBusinessDay(now);
  if (period === "today") return { ...today, label: "hoje" };
  if (period === "yesterday") return { ...orderBusinessDay(new Date(now.getTime() - DAY_MS)), label: "ontem" };
  const isoDay = now.toLocaleDateString("sv-SE", { timeZone: ORDER_TZ });
  const noon = new Date(`${isoDay}T15:00:00Z`);
  const back = period === "week" ? (noon.getUTCDay() + 6) % 7 : noon.getUTCDate() - 1;
  const first = orderBusinessDay(new Date(noon.getTime() - back * DAY_MS));
  return { start: first.start, end: today.end, label: period === "week" ? "nesta semana" : "neste mês" };
}

function money(cents: number, currency: string) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(cents / 100);
}

/** "2026-12-14" → "14/12" (a calendar day, no time zone). */
function isoDayMonth(day: string) {
  return `${day.slice(8, 10)}/${day.slice(5, 7)}`;
}

function dayMonth(iso: string) {
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: ORDER_TZ, day: "2-digit", month: "2-digit" });
}

async function answerCount(account: AccountContext, period: CountPeriod) {
  const range = periodRange(period);
  const result = await ordersPlacedBetween(account, range.start, range.end);
  if (!result.ok) return "Não consegui consultar os pedidos agora. Tente novamente.";
  if (result.more) {
    // The bounded sample includes cancelled orders. Neither its subtotal nor
    // its count of valid orders is a total (not even a strict lower bound).
    return `Há mais de ${result.rows.length.toLocaleString("pt-BR")} pedidos ${range.label}, incluindo cancelados. Não consegui calcular o total completo. Consulte a lista em Pedidos.`;
  }
  const valid = result.rows.filter((r) => r.status !== "cancelado");
  const cancelled = result.rows.length - valid.length;
  if (!result.rows.length) return `Nenhum pedido ${range.label}.`;
  const delivery = valid.filter((r) => r.fulfillment === "delivery").length;
  const pickup = valid.filter((r) => r.fulfillment === "pickup").length;
  const modes = [delivery && `${delivery} para entrega`, pickup && `${pickup} para retirada`].filter(Boolean);
  const currencies = new Set(valid.filter((r) => r.amount_cents != null).map((r) => r.currency ?? "BRL"));
  const total = currencies.size === 1
    ? money(valid.reduce((sum, r) => sum + (r.amount_cents ?? 0), 0), [...currencies][0])
    : null;
  const unpriced = valid.filter((r) => r.amount_cents === null).length;
  const parts = [
    `${valid.length} ${valid.length === 1 ? "pedido" : "pedidos"} ${range.label}${modes.length ? ` (${modes.join(", ")})` : ""}.`,
    total ? `${unpriced ? "Total com valor informado" : "Total"}: ${total}.` : "",
    unpriced ? `${unpriced} ${unpriced === 1 ? "pedido sem valor informado" : "pedidos sem valor informado"}.` : "",
    cancelled ? `${cancelled} ${cancelled === 1 ? "cancelado" : "cancelados"} fora da conta.` : "",
  ];
  return parts.filter(Boolean).join(" ");
}

async function answerCustomer(account: AccountContext, name: string, mode: Mode | undefined) {
  const result = await ordersOfCustomer(account, name);
  if (!result.ok) return "Não consegui consultar os pedidos agora. Tente novamente.";
  if (!result.rows.length) return `Não encontrei pedidos de "${name}" nesta empresa.`;
  const lines = result.rows.map((row) => {
    const how = row.fulfillment ? ` · ${MODE_LABEL[row.fulfillment]}` : "";
    return `- ${row.reference} (${dayMonth(row.placed_at)}) ${row.customer_name ?? ""}: ${ORDER_STATUSES[row.status]}${how}`;
  });
  const latest = result.rows[0];
  let lead = "";
  if (mode) {
    if (!latest.fulfillment) lead = "O pedido mais recente não informa se é entrega ou retirada.\n";
    else lead = latest.fulfillment === mode
      ? `Sim, o pedido mais recente é para ${MODE_LABEL[mode]}.\n`
      : `Não, o pedido mais recente é para ${MODE_LABEL[latest.fulfillment]}.\n`;
  }
  const more = result.more ? "\nHá pedidos mais antigos na aba Pedidos." : "";
  return `${lead}${result.rows.length === 1 ? "Pedido" : "Pedidos"} de "${name}":\n${lines.join("\n")}${more}`;
}

export async function answerOrderQuestion(account: AccountContext, question: OrderQuestion, focus: string | null) {
  if (!await canReadOrders(account)) return "A consulta ao módulo Pedidos não está disponível para sua conta.";
  if (question.kind === "count") return answerCount(account, question.period);
  if (question.kind === "customer") return answerCustomer(account, question.name, question.mode);
  if (question.kind === "reference") {
    const result = await findOrder(account, "reference", question.reference);
    if (!result.ok) return "Não consegui consultar os pedidos agora. Tente novamente.";
    if (!result.row) return `Não encontrei o pedido ${question.reference} nesta empresa.`;
    const row = result.row;
    const extra = [
      row.fulfillment ? MODE_LABEL[row.fulfillment] : null,
      row.scheduled_date ? `para ${isoDayMonth(row.scheduled_date)}${row.scheduled_slot ? ` ${row.scheduled_slot}` : ""}` : null,
    ].filter(Boolean).join(" · ");
    // Stage and logistics only: item details stay in the panel (see parseOrderQuestion).
    return `Pedido ${row.reference}: ${ORDER_STATUSES[row.status]}${extra ? ` · ${extra}` : ""}.`;
  }
  if (question.kind === "conversation" && (!focus || !ORDER_UUID.test(focus))) {
    return "Abra a conversa no CRM para consultar os pedidos vinculados a ela.";
  }
  const selection = question.kind === "conversation" && focus ? { kind: "conversation" as const, conversationId: focus }
    : question.kind === "history" ? { kind: "history" as const }
      : { kind: "queue" as const, ...(question.kind === "list" ? { stage: question.stage, status: question.status } : {}) };
  const result = await listOrders(account, selection, undefined, 10);
  if (!result.ok) return "Não consegui consultar os pedidos agora. Tente novamente.";
  if (result.rows.length === 0) return "Não encontrei pedidos para essa consulta nesta empresa.";
  const rows = result.rows.map((row) => `- ${row.reference}: ${ORDER_STATUSES[row.status]}${
    row.scheduled_date ? ` · para ${isoDayMonth(row.scheduled_date)}` : ""}${
    row.pending_change ? " · alteração para conferir" : ""}`).join("\n");
  return `Pedidos encontrados:\n${rows}${result.next ? "\nHá mais resultados na aba Pedidos." : ""}`;
}

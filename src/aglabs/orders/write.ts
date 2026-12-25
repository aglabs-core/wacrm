// AG LABS: Pedidos nativo (migrações 9038 e 9040). The CRM itself is the
// order source: the team creates and moves orders in the panel, the AG LABS
// agent registers them and asks for changes over MCP. Everything goes
// through the same validation and the same RPCs, executed with the service
// client after the caller was checked (session + role + module, or the
// agent's key). Server only.
//
// Generic on purpose: a bakery, a restaurant, a flower shop or a store all
// fit in items + delivery or pickup + date and time + payment + notes.
import type { SupabaseClient } from "@supabase/supabase-js";
import { ORDER_STATUSES, type OrderStatus } from "./domain";

export const MAX_CUSTOMER = 120;
export const MAX_SUMMARY = 500;
export const MAX_ITEMS = 50;
export const MAX_ITEM_NAME = 300;
export const MAX_ITEM_NOTE = 200;
export const MAX_QUANTITY = 9999;
export const MAX_SLOT = 40;
export const MAX_ADDRESS = 500;
export const MAX_NOTES = 1000;
export const MAX_CANCEL_REASON = 300;
export const MAX_CHANGE = 1000;
/** R$ 1.000.000,00: a typo guard, not a business rule. */
export const MAX_AMOUNT_CENTS = 100_000_000;

export type Fulfillment = "delivery" | "pickup";
export const PAYMENT_METHODS = ["pix", "card", "cash", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type PaymentStatus = "pending" | "paid";

export interface OrderItem {
  quantity: number;
  name: string;
  /** Unit price, when the business informs it. */
  unitCents: number | null;
  note: string | null;
}

export interface OrderFields {
  customerName: string | null;
  summary: string;
  fulfillment: Fulfillment | null;
  amountCents: number | null;
  items: OrderItem[] | null;
  /** YYYY-MM-DD: the day agreed for delivery or pickup. */
  scheduledDate: string | null;
  /** Free time or window: "14:00", "manhã", "14h às 16h". */
  scheduledSlot: string | null;
  deliveryAddress: string | null;
  deliveryFeeCents: number | null;
  paymentMethod: PaymentMethod | null;
  paymentStatus: PaymentStatus | null;
  notes: string | null;
}

/** What a change request may apply on approval. The rest stays in its text. */
export interface ProposedChange {
  fulfillment?: Fulfillment;
  scheduledDate?: string;
  scheduledSlot?: string;
  deliveryAddress?: string;
  notes?: string;
}

export class OrderInputError extends Error {}

function text(value: unknown, max: number, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new OrderInputError(`${field} inválido.`);
  const v = value.replace(/\s+\n/g, "\n").trim();
  if (v.length > max) throw new OrderInputError(`${field}: no máximo ${max} caracteres.`);
  return v || null;
}

/** "45", "45,9", "1.234,50", "R$ 12,00", 45.9 (reais). */
export function parseAmount(value: unknown, field = "Valor"): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new OrderInputError(`${field} inválido.`);
    const cents = Math.round(value * 100);
    if (cents > MAX_AMOUNT_CENTS) throw new OrderInputError(`${field} muito alto.`);
    return cents;
  }
  if (typeof value !== "string") throw new OrderInputError(`${field} inválido.`);
  const raw = value.replace(/r\$|\s/gi, "");
  if (!raw) return null;
  const normalized = /,\d{1,2}$/.test(raw)
    ? raw.replace(/\./g, "").replace(",", ".")
    : /^\d{1,3}(\.\d{3})+$/.test(raw)
      ? raw.replace(/\./g, "")
      : raw.replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) throw new OrderInputError(`${field} inválido. Use, por exemplo, 45,90.`);
  const cents = Math.round(Number(normalized) * 100);
  if (cents > MAX_AMOUNT_CENTS) throw new OrderInputError(`${field} muito alto.`);
  return cents;
}

export function parseFulfillment(value: unknown): Fulfillment | null {
  if (value === undefined || value === null || value === "") return null;
  if (value === "delivery" || value === "entrega") return "delivery";
  if (value === "pickup" || value === "retirada") return "pickup";
  throw new OrderInputError("Use entrega ou retirada.");
}

export function parseStatus(value: unknown): OrderStatus {
  if (typeof value === "string" && Object.hasOwn(ORDER_STATUSES, value)) return value as OrderStatus;
  throw new OrderInputError("Etapa inválida.");
}

export function parseDate(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new OrderInputError("Data inválida. Use AAAA-MM-DD.");
  const d = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new OrderInputError("Data inválida.");
  const year = d.getUTCFullYear();
  if (year < 2000 || year > 2100) throw new OrderInputError("Data inválida.");
  return value;
}

const PAYMENT_ALIASES: Record<string, PaymentMethod> = {
  pix: "pix", card: "card", cartao: "card", "cartão": "card", cash: "cash", dinheiro: "cash", other: "other", outro: "other",
};

export function parsePaymentMethod(value: unknown): PaymentMethod | null {
  if (value === undefined || value === null || value === "") return null;
  const method = typeof value === "string" ? PAYMENT_ALIASES[value.trim().toLowerCase()] : undefined;
  if (!method) throw new OrderInputError("Forma de pagamento inválida.");
  return method;
}

export function parsePaymentStatus(value: unknown): PaymentStatus | null {
  if (value === undefined || value === null || value === "") return null;
  if (value === "paid" || value === "pago" || value === true) return "paid";
  if (value === "pending" || value === "a_receber" || value === false) return "pending";
  throw new OrderInputError("Situação do pagamento inválida.");
}

export function parseItems(value: unknown): OrderItem[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new OrderInputError("Itens inválidos.");
  const items = value.flatMap((raw, i): OrderItem[] => {
    if (!raw || typeof raw !== "object") throw new OrderInputError(`Item ${i + 1} inválido.`);
    const r = raw as Record<string, unknown>;
    const name = text(r.name, MAX_ITEM_NAME, `Item ${i + 1}`);
    const note = text(r.note, MAX_ITEM_NOTE, `Observação do item ${i + 1}`);
    const unitCents = parseAmount(r.unitPrice, `Valor do item ${i + 1}`);
    // An empty row of the editor (no name, no price) is simply dropped.
    if (!name) {
      if (note || unitCents !== null) throw new OrderInputError(`Descreva o item ${i + 1}.`);
      return [];
    }
    const quantity = r.quantity === undefined || r.quantity === null || r.quantity === "" ? 1 : Number(r.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY)
      throw new OrderInputError(`Quantidade do item ${i + 1} inválida.`);
    return [{ quantity, name, unitCents, note }];
  });
  if (items.length > MAX_ITEMS) throw new OrderInputError(`No máximo ${MAX_ITEMS} itens por pedido.`);
  return items.length ? items : null;
}

/** "2× Bolo de chocolate, 1× Refrigerante 2 L": the short form for cards, Tom and notices. */
export function itemsSummary(items: readonly OrderItem[]): string {
  const full = items.map((i) => `${i.quantity}× ${i.name}`).join(", ");
  return full.length > MAX_SUMMARY ? `${full.slice(0, MAX_SUMMARY - 1)}…` : full;
}

export function itemsSubtotal(items: readonly OrderItem[]): number | null {
  if (!items.length || items.some((i) => i.unitCents === null)) return null;
  return items.reduce((sum, i) => sum + i.quantity * (i.unitCents as number), 0);
}

export function parseFields(input: Record<string, unknown>): OrderFields {
  const items = parseItems(input.items);
  const typed = text(input.summary, MAX_SUMMARY, "Resumo");
  const summary = items ? itemsSummary(items) : typed;
  if (!summary) throw new OrderInputError("Informe ao menos um item do pedido.");
  const fulfillment = parseFulfillment(input.fulfillment);
  const delivery = fulfillment === "delivery";
  const deliveryFeeCents = delivery ? parseAmount(input.deliveryFee, "Taxa de entrega") : null;
  const subtotal = items ? itemsSubtotal(items) : null;
  // With every item priced the total is the sum (plus the delivery fee);
  // otherwise it is the amount the team or the agent informed.
  const amountCents = subtotal !== null ? subtotal + (deliveryFeeCents ?? 0) : parseAmount(input.amount);
  if (amountCents !== null && amountCents > MAX_AMOUNT_CENTS) throw new OrderInputError("Valor muito alto.");
  return {
    customerName: text(input.customerName, MAX_CUSTOMER, "Cliente"),
    summary,
    fulfillment,
    amountCents,
    items,
    scheduledDate: parseDate(input.scheduledDate),
    scheduledSlot: text(input.scheduledSlot, MAX_SLOT, "Horário"),
    deliveryAddress: delivery ? text(input.deliveryAddress, MAX_ADDRESS, "Endereço") : null,
    deliveryFeeCents,
    paymentMethod: parsePaymentMethod(input.paymentMethod),
    paymentStatus: parsePaymentStatus(input.paymentStatus),
    notes: text(input.notes, MAX_NOTES, "Observações"),
  };
}

export function parseCancelReason(value: unknown): string | null {
  return text(value, MAX_CANCEL_REASON, "Motivo");
}

/** The data a change request may carry (pt keys from the agent, en from code). */
export function parseProposedChange(input: Record<string, unknown> | null | undefined): ProposedChange {
  if (!input || typeof input !== "object") return {};
  const out: ProposedChange = {};
  const fulfillment = parseFulfillment(input.fulfillment ?? input.entrega_ou_retirada);
  if (fulfillment) out.fulfillment = fulfillment;
  const date = parseDate(input.scheduledDate ?? input.data);
  if (date) out.scheduledDate = date;
  const slot = text(input.scheduledSlot ?? input.horario, MAX_SLOT, "Horário");
  if (slot) out.scheduledSlot = slot;
  const address = text(input.deliveryAddress ?? input.endereco, MAX_ADDRESS, "Endereço");
  if (address) out.deliveryAddress = address;
  const notes = text(input.notes ?? input.observacoes, MAX_NOTES, "Observações");
  if (notes) out.notes = notes;
  return out;
}

function rpcFields(status: OrderStatus, f: OrderFields, cancelReason: string | null = null) {
  return {
    status,
    customer_name: f.customerName,
    summary: f.summary,
    fulfillment: f.fulfillment,
    amount_cents: f.amountCents,
    items: f.items?.map((i) => ({ quantity: i.quantity, name: i.name, unit_cents: i.unitCents, note: i.note })) ?? null,
    scheduled_date: f.scheduledDate,
    scheduled_slot: f.scheduledSlot,
    delivery_address: f.deliveryAddress,
    delivery_fee_cents: f.deliveryFeeCents,
    payment_method: f.paymentMethod,
    payment_status: f.paymentStatus,
    notes: f.notes,
    cancel_reason: status === "cancelado" ? cancelReason : null,
  };
}

function rpcProposed(p: ProposedChange) {
  const out: Record<string, string> = {};
  if (p.fulfillment) out.fulfillment = p.fulfillment;
  if (p.scheduledDate) out.scheduled_date = p.scheduledDate;
  if (p.scheduledSlot) out.scheduled_slot = p.scheduledSlot;
  if (p.deliveryAddress) out.delivery_address = p.deliveryAddress;
  if (p.notes) out.notes = p.notes;
  return out;
}

export async function createOrder(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string | null;
    /** The customer, when known without a conversation (the agent's test chat). */
    contactId?: string | null;
    fields: OrderFields;
    status?: OrderStatus;
    /** Registered by the AG LABS agent (shown as such on the card). */
    byAgent: boolean;
    /** The team member who registered it (null for the agent). */
    actorUserId?: string | null;
  },
): Promise<{ id: string; reference: string }> {
  const status = args.status ?? "recebido";
  if (status === "concluido" || status === "cancelado") throw new OrderInputError("Um pedido novo começa numa etapa aberta.");
  const { data, error } = await db.rpc("aglabs_order_create", {
    p_account_id: args.accountId,
    p_conversation_id: args.conversationId,
    p_contact_id: args.contactId ?? null,
    p_fields: rpcFields(status, args.fields),
    p_agent_closed: args.byAgent,
    p_actor: args.actorUserId ?? null,
  });
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as { id: string; reference: string } | undefined;
  if (!row?.id) throw new Error("aglabs_order_create returned no row");
  return row;
}

export type UpdateResult = "updated" | "not_found" | "stale" | "external";

export async function updateOrder(
  db: SupabaseClient,
  args: {
    accountId: string;
    orderId: string;
    expectedRevision: number;
    status: OrderStatus;
    fields: OrderFields;
    cancelReason?: string | null;
    actorUserId: string | null;
  },
): Promise<UpdateResult> {
  const { data, error } = await db.rpc("aglabs_order_update", {
    p_account_id: args.accountId,
    p_order_id: args.orderId,
    p_expected_revision: args.expectedRevision,
    p_fields: rpcFields(args.status, args.fields, args.cancelReason ?? null),
    p_actor: args.actorUserId,
  });
  if (error) throw error;
  return data as UpdateResult;
}

export type ChangeRequestResult = "requested" | "not_found" | "external" | "closed";

export async function requestOrderChange(
  db: SupabaseClient,
  args: { accountId: string; orderId: string; description: string; proposed: ProposedChange; requestedBy: "agent" | "team" },
): Promise<ChangeRequestResult> {
  const description = text(args.description, MAX_CHANGE, "Alteração");
  if (!description) throw new OrderInputError("Descreva a alteração pedida.");
  const { data, error } = await db.rpc("aglabs_order_request_change", {
    p_account_id: args.accountId,
    p_order_id: args.orderId,
    p_description: description,
    p_proposed: rpcProposed(args.proposed),
    p_requested_by: args.requestedBy,
  });
  if (error) throw error;
  return data as ChangeRequestResult;
}

export type ChangeDecision = "approved" | "declined" | "not_found" | "decided" | "closed";

export async function decideOrderChange(
  db: SupabaseClient,
  args: { accountId: string; changeId: string; approve: boolean; actorUserId: string },
): Promise<ChangeDecision> {
  const { data, error } = await db.rpc("aglabs_order_decide_change", {
    p_account_id: args.accountId,
    p_change_id: args.changeId,
    p_approve: args.approve,
    p_actor: args.actorUserId,
  });
  if (error) throw error;
  return data as ChangeDecision;
}

/** Team members who see new orders (agent and up), at most 20. */
export async function orderRecipients(db: SupabaseClient, accountId: string): Promise<string[]> {
  const { data, error } = await db
    .from("profiles")
    .select("user_id")
    .eq("account_id", accountId)
    .in("account_role", ["owner", "admin", "agent"])
    .limit(20);
  if (error) throw error;
  return (data ?? []).map((r) => r.user_id as string);
}

function short(value: string, max = 140) {
  const v = value.replace(/\s+/g, " ").trim();
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
}

async function notifyTeam(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string | null; contactId: string | null; type: string; title: string; body: string },
) {
  const recipients = await orderRecipients(db, args.accountId);
  if (!recipients.length) return;
  const { error } = await db.from("notifications").insert(
    recipients.map((userId) => ({
      account_id: args.accountId,
      user_id: userId,
      type: args.type,
      conversation_id: args.conversationId,
      contact_id: args.contactId,
      actor_user_id: null,
      title: args.title,
      body: args.body,
    })),
  );
  if (error) throw error;
}

export async function notifyNewOrder(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string | null;
    contactId: string | null;
    agentName: string;
    reference: string;
    customer: string;
    summary: string;
  },
) {
  await notifyTeam(db, {
    ...args,
    type: "order_created",
    title: "Novo pedido",
    body: `${args.agentName} registrou o pedido ${args.reference} de ${args.customer}: ${short(args.summary)}`,
  });
}

export async function notifyOrderChange(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string | null;
    contactId: string | null;
    agentName: string;
    reference: string;
    customer: string;
    description: string;
  },
) {
  await notifyTeam(db, {
    ...args,
    type: "order_change_requested",
    title: "Alteração para conferir",
    body: `${args.customer} pediu uma alteração no pedido ${args.reference} (via ${args.agentName}): ${short(args.description)}`,
  });
}

/** A stored native order as the RPCs expect it back (for stage-only moves). */
export interface StoredOrderFields {
  customer_name: string | null;
  summary: string | null;
  fulfillment: Fulfillment | null;
  amount_cents: number | null;
  items: { quantity: number; name: string; unit_cents: number | null; note: string | null }[] | null;
  scheduled_date: string | null;
  scheduled_slot: string | null;
  delivery_address: string | null;
  delivery_fee_cents: number | null;
  payment_method: PaymentMethod | null;
  payment_status: PaymentStatus | null;
  notes: string | null;
  cancel_reason: string | null;
}

export const STORED_FIELD_COLUMNS =
  "customer_name,summary,fulfillment,amount_cents,items,scheduled_date,scheduled_slot,delivery_address,delivery_fee_cents,payment_method,payment_status,notes,cancel_reason";

/** Keeps every field as it is: moving the stage must never rewrite the order. */
export function fieldsFromStored(row: StoredOrderFields): OrderFields {
  return {
    customerName: row.customer_name,
    summary: row.summary ?? (row.items?.length
      ? itemsSummary(row.items.map((i) => ({ quantity: i.quantity, name: i.name, unitCents: i.unit_cents, note: i.note })))
      : "—"),
    fulfillment: row.fulfillment,
    amountCents: row.amount_cents,
    items: row.items?.map((i) => ({ quantity: i.quantity, name: i.name, unitCents: i.unit_cents, note: i.note })) ?? null,
    scheduledDate: row.scheduled_date,
    scheduledSlot: row.scheduled_slot,
    deliveryAddress: row.delivery_address,
    deliveryFeeCents: row.delivery_fee_cents,
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    notes: row.notes,
  };
}

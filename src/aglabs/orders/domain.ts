export const ORDER_TZ = "America/Sao_Paulo";
export const ORDER_PAGE_SIZE = 24;
export const HANDOFF_LIMIT = 30;
export const ORDER_REFERENCE = /^[A-Z0-9][A-Z0-9_-]{2,63}$/;
export const ORDER_UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export const ORDER_STATUSES = {
  recebido: "Novo",
  // Legacy values remain readable for existing orders and external connectors.
  pagamento_pendente: "Novo",
  confirmado: "Em produção",
  em_producao: "Em produção",
  pronto: "Pronto",
  saiu_para_entrega: "Saiu para entrega",
  concluido: "Concluído",
  cancelado: "Cancelado",
} as const;
export type OrderStatus = keyof typeof ORDER_STATUSES;
export const TERMINAL_STATUSES = ["concluido", "cancelado"] as const;
export const QUEUE_STAGES = {
  novos: ["recebido", "pagamento_pendente"],
  producao: ["em_producao", "confirmado"],
  prontos: ["pronto"],
  entrega: ["saiu_para_entrega"],
} as const satisfies Record<string, readonly OrderStatus[]>;
export type QueueStage = keyof typeof QUEUE_STAGES;
export const ACTIVE_STATUSES = Object.values(QUEUE_STAGES).flat();

export function asQueueStage(value: string | undefined): QueueStage | undefined {
  if (value === "aceitos") return "producao"; // Existing links.
  return value && Object.hasOwn(QUEUE_STAGES, value) ? value as QueueStage : undefined;
}

export type OrderCursor = { at: string; id: string };
const CURSOR_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/;

export function readOrderCursor(value: string | undefined): OrderCursor | undefined {
  if (!value || value.length > 175 || !/^[\w-]+$/.test(value)) return;
  try {
    const cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<OrderCursor> | null;
    if (!cursor || typeof cursor.at !== "string" || !CURSOR_TIME.test(cursor.at)
      || !Number.isFinite(Date.parse(cursor.at)) || typeof cursor.id !== "string" || !ORDER_UUID.test(cursor.id)) return;
    return { at: cursor.at, id: cursor.id };
  } catch {
    return;
  }
}

export function writeOrderCursor(cursor: OrderCursor): string {
  // Keep Postgres microseconds; converting to JS Date would skip tied rows.
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export function orderBusinessDay(now = new Date()) {
  // The operational day is São Paulo time, not the UTC day of the server.
  const isoDay = now.toLocaleDateString("sv-SE", { timeZone: ORDER_TZ });
  const tomorrow = new Date(`${isoDay}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  function midnight(day: string) {
    const approx = new Date(`${day}T03:00:00Z`);
    const offset = new Intl.DateTimeFormat("en", { timeZone: ORDER_TZ, timeZoneName: "longOffset" })
      .formatToParts(approx).find((part) => part.type === "timeZoneName")?.value.slice(3) || "+00:00";
    return `${day}T00:00:00${offset}`;
  }
  return { start: midnight(isoDay), end: midnight(tomorrow.toISOString().slice(0, 10)) };
}

export function orderDate(value: string, locale = "pt-BR"): string {
  return new Intl.DateTimeFormat(locale, { timeZone: ORDER_TZ, dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export function orderAmount(cents: number, currency: string, locale = "pt-BR"): string {
  return new Intl.NumberFormat(locale === "pt" ? "pt-BR" : locale, { style: "currency", currency,
    minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
}

/** The usual next stage of an open order (the panel's "Avançar"), or null. */
export function nextOrderStatus(status: OrderStatus, fulfillment: "delivery" | "pickup" | null): OrderStatus | null {
  switch (status) {
    case "recebido":
    case "pagamento_pendente":
      return "em_producao";
    case "confirmado":
    case "em_producao":
      return "pronto";
    case "pronto":
      return fulfillment === "delivery" ? "saiu_para_entrega" : "concluido";
    case "saiu_para_entrega":
      return "concluido";
    default:
      return null;
  }
}

/** Message keys (Orders.*) of each stage's name. */
export const STATUS_LABEL_KEY = {
  recebido: "received", pagamento_pendente: "received", confirmado: "production", em_producao: "production",
  pronto: "ready", saiu_para_entrega: "inDelivery", concluido: "completed", cancelado: "cancelled",
} as const satisfies Record<OrderStatus, string>;

/** Message key (Orders.*) of the button that moves an order to its next stage. */
export function nextActionKey(status: OrderStatus, fulfillment: "delivery" | "pickup" | null) {
  switch (status) {
    case "recebido":
    case "pagamento_pendente":
      return "actionAccept";
    case "confirmado":
    case "em_producao":
      return "actionReady";
    case "pronto":
      return fulfillment === "delivery" ? "actionOut" : fulfillment === "pickup" ? "actionPickedUp" : "actionComplete";
    case "saiu_para_entrega":
      return "actionDelivered";
    default:
      return null;
  }
}

/** "Hoje", "Amanhã" or "14/12", for the day an order is due (São Paulo). */
export function dueDayLabel(isoDay: string, now = new Date()): "today" | "tomorrow" | string {
  const today = now.toLocaleDateString("sv-SE", { timeZone: ORDER_TZ });
  const next = new Date(`${today}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  if (isoDay === today) return "today";
  if (isoDay === next.toISOString().slice(0, 10)) return "tomorrow";
  return `${isoDay.slice(8, 10)}/${isoDay.slice(5, 7)}`;
}

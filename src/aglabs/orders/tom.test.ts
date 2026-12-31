import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountContext } from "@/lib/auth/account";
import { canReadOrders } from "./access";
import { answerOrderQuestion, parseOrderQuestion, periodRange } from "./tom";
import { findOrder, listOrders, ordersOfCustomer, ordersPlacedBetween, type OrderCardRow } from "./store";

vi.mock("./access", () => ({ canReadOrders: vi.fn() }));
vi.mock("./store", () => ({ findOrder: vi.fn(), listOrders: vi.fn(), ordersOfCustomer: vi.fn(), ordersPlacedBetween: vi.fn() }));
const ctx = { accountId: "company-a", role: "agent" } as AccountContext;
const order = { reference: "SYN-123", status: "em_producao", customer_name: "not needed", summary: "not needed either", pending_change: false } as OrderCardRow;
const conv = "01000000-0000-4000-8000-000000000001";
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(canReadOrders).mockResolvedValue(true);
  vi.mocked(listOrders).mockResolvedValue({ ok: true, rows: [order], next: undefined });
  vi.mocked(findOrder).mockResolvedValue({ ok: true, row: order });
});

describe("Tom reads Pedidos", () => {
  it.each([
    ["Quais pedidos estão em preparação?", { kind: "list", stage: "producao" }],
    ["Pedidos em entrega", { kind: "list", stage: "entrega" }],
    ["Pedidos aceitos", { kind: "list", stage: "producao" }],
    ["Pedidos saíram para entrega", { kind: "list", stage: "entrega" }],
    ["pedidos prontos", { kind: "list", stage: "prontos" }],
    ["Qual é o status do pedido #syn-123?", { kind: "reference", reference: "SYN-123" }],
    ["/pedido ABC", { kind: "reference", reference: "ABC" }],
    ["pedidos desta conversa", { kind: "conversation" }],
    ["histórico de pedidos de hoje", { kind: "history" }],
    ["pedidos abertos", { kind: "list" }],
  ])("understands %s without a generative call", (query, question) => expect(parseOrderQuestion(query)).toEqual(question));

  it.each(["cancele o pedido SYN-123", "envie os pedidos para o cliente", "pedido recebido", "fulano pedido 123", "qual foi o último pedido do cliente?"])(
    "does not route %s to the reader", (query) => expect(parseOrderQuestion(query)).toBeNull(),
  );

  it("never queries for a caller without read access", async () => {
    vi.mocked(canReadOrders).mockResolvedValue(false);
    expect(await answerOrderQuestion(ctx, { kind: "reference", reference: "SYN-123" }, null)).toContain("não está disponível");
    expect(findOrder).not.toHaveBeenCalled();
    expect(listOrders).not.toHaveBeenCalled();
  });
  it("uses the explicit reference and the current caller; does not reveal the source summary or client name", async () => {
    expect(await answerOrderQuestion(ctx, { kind: "reference", reference: "SYN-123" }, conv)).toBe("Pedido SYN-123: Em produção.");
    expect(findOrder).toHaveBeenCalledWith(ctx, "reference", "SYN-123");
  });
  it("requires a focused conversation for a contextual question", async () => {
    expect(await answerOrderQuestion(ctx, { kind: "conversation" }, null)).toContain("Abra a conversa");
    expect(listOrders).not.toHaveBeenCalled();
    await answerOrderQuestion(ctx, { kind: "conversation" }, conv);
    expect(listOrders).toHaveBeenCalledWith(ctx, { kind: "conversation", conversationId: conv }, undefined, 10);
  });
  it("shows partial lists without pretending they are complete", async () => {
    vi.mocked(listOrders).mockResolvedValue({ ok: true, rows: [order], next: "next-page" });
    const text = await answerOrderQuestion(ctx, { kind: "list" }, null);
    expect(text).toContain("SYN-123: Em produção");
    expect(text).toContain("mais resultados");
    expect(text).not.toContain("not needed");
  });
});

describe("Tom counts and finds Pedidos", () => {
  it("não apresenta o subtotal de uma consulta limitada como total do período", async () => {
    vi.mocked(ordersPlacedBetween).mockResolvedValue({
      ok: true, more: true,
      rows: Array.from({ length: 1000 }, () => ({
        status: "cancelado", fulfillment: "delivery", amount_cents: 9900, currency: "BRL",
      })),
    } as Awaited<ReturnType<typeof ordersPlacedBetween>>);
    const text = await answerOrderQuestion(ctx, { kind: "count", period: "today" }, null);
    expect(text).toContain("mais de 1.000 pedidos hoje, incluindo cancelados");
    expect(text).toContain("Não consegui calcular o total completo");
    expect(text).not.toContain("Mais de 0");
    expect(text).not.toContain("Total:");
  });
  it.each([
    ["Quantos pedidos tivemos hoje?", { kind: "count", period: "today" }],
    ["quantos pedidos", { kind: "count", period: "today" }],
    ["quantos pedidos tivemos essa semana", { kind: "count", period: "week" }],
    ["quantos pedidos entraram ontem", { kind: "count", period: "yesterday" }],
    ["quantos pedidos este mês", { kind: "count", period: "month" }],
    ["O pedido da cliente Aline é pra entrega?", { kind: "customer", name: "aline", mode: "delivery" }],
    ["pedido do João Pedro", { kind: "customer", name: "joao pedro" }],
    ["qual o status do pedido da Maria", { kind: "customer", name: "maria" }],
  ])("understands %s", (query, question) => expect(parseOrderQuestion(query)).toEqual(question));

  it.each(["pedidos de hoje", "pedido desta conversa", "pedido da semana"])("does not take %s as a customer", (query) => {
    expect(parseOrderQuestion(query)?.kind).not.toBe("customer");
  });

  it("counts the period without cancelled orders, by delivery mode and total", async () => {
    vi.mocked(ordersPlacedBetween).mockResolvedValue({
      ok: true,
      more: false,
      rows: [
        { status: "concluido", fulfillment: "delivery", amount_cents: 5000, currency: "BRL" },
        { status: "em_producao", fulfillment: "pickup", amount_cents: 2550, currency: "BRL" },
        { status: "cancelado", fulfillment: "delivery", amount_cents: 9900, currency: "BRL" },
      ],
    } as Awaited<ReturnType<typeof ordersPlacedBetween>>);
    const text = await answerOrderQuestion(ctx, { kind: "count", period: "today" }, null);
    expect(text.replace(/\u00a0/g, " ")).toBe("2 pedidos hoje (1 para entrega, 1 para retirada). Total: R$ 75,50. 1 cancelado fora da conta.");
  });

  it("answers whether the customer's latest order is for delivery", async () => {
    vi.mocked(ordersOfCustomer).mockResolvedValue({
      ok: true,
      more: false,
      rows: [{ reference: "SYN-9", status: "pronto", customer_name: "Aline Fictícia", fulfillment: "pickup", placed_at: "2026-12-10T15:00:00Z" }],
    } as Awaited<ReturnType<typeof ordersOfCustomer>>);
    const text = await answerOrderQuestion(ctx, { kind: "customer", name: "aline", mode: "delivery" }, null);
    expect(text).toBe('Não, o pedido mais recente é para retirada.\nPedido de "aline":\n- SYN-9 (10/12) Aline Fictícia: Pronto · retirada');
    expect(ordersOfCustomer).toHaveBeenCalledWith(ctx, "aline");
  });

  it("week starts on Monday in São Paulo", () => {
    // Thursday 2026-12-10 22:00 in São Paulo (01:00 UTC on the 11th)
    const range = periodRange("week", new Date("2026-12-11T01:00:00Z"));
    expect(range.start).toBe("2026-12-07T00:00:00-03:00");
    expect(range.end).toBe("2026-12-11T00:00:00-03:00");
  });
});



describe("Tom order totals with optional prices", () => {
  it("labels the known subtotal instead of treating an unpriced order as zero", async () => {
    vi.mocked(ordersPlacedBetween).mockResolvedValue({ ok: true, more: false, rows: [
      { status: "recebido", fulfillment: "pickup", amount_cents: 10000, currency: "BRL" },
      { status: "recebido", fulfillment: "pickup", amount_cents: null, currency: null },
    ] });
    const text = await answerOrderQuestion(ctx, { kind: "count", period: "today" }, null);
    expect(text).toContain("2 pedidos hoje");
    expect(text).toMatch(/Total com valor informado: R\$\s?100,00/);
    expect(text).toContain("1 pedido sem valor informado");
    expect(text).not.toContain("Total: R$");
  });
});

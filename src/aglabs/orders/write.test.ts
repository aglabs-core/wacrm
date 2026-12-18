import { describe, expect, it } from "vitest";
import { nextActionKey, nextOrderStatus } from "./domain";
import { fieldsFromStored, OrderInputError, parseAmount, parseFields, parseFulfillment, parseProposedChange } from "./write";

describe("parseAmount", () => {
  it.each([
    ["45", 4500], ["45,9", 4590], ["45,90", 4590], ["1.234,50", 123450], ["R$ 12,00", 1200],
    ["45.90", 4590], ["1.234", 123400], [45.9, 4590], [0, 0], ["", null], [null, null], [undefined, null],
  ])("%s → %s centavos", (input, cents) => {
    expect(parseAmount(input)).toBe(cents);
  });

  it.each([["abc"], ["-5"], [-1], ["12,345"], [Number.NaN], ["9999999999"]])("rejeita %s", (input) => {
    expect(() => parseAmount(input)).toThrow(OrderInputError);
  });
});

describe("parseFields", () => {
  it("exige um item ou o resumo e limpa espaços", () => {
    expect(() => parseFields({ summary: "   " })).toThrow("Informe ao menos um item do pedido.");
    expect(parseFields({ summary: "  2 buquês ", customerName: " Aline ", fulfillment: "entrega", amount: "45,9" }))
      .toMatchObject({ summary: "2 buquês", customerName: "Aline", fulfillment: "delivery", amountCents: 4590, items: null });
  });

  it("soma os itens com preço e a taxa de entrega", () => {
    const f = parseFields({
      items: [{ quantity: "2", name: " Bolo ", unitPrice: "40" }, { name: "Vela", unitPrice: "5,90", note: "azul" }, { name: "", unitPrice: "" }],
      fulfillment: "delivery", deliveryFee: "10", deliveryAddress: " Rua A, 1 ", amount: "999",
    });
    expect(f.items).toEqual([{ quantity: 2, name: "Bolo", unitCents: 4000, note: null }, { quantity: 1, name: "Vela", unitCents: 590, note: "azul" }]);
    expect(f).toMatchObject({ summary: "2× Bolo, 1× Vela", amountCents: 9590, deliveryFeeCents: 1000, deliveryAddress: "Rua A, 1" });
  });

  it("usa o valor informado quando falta preço em algum item", () => {
    expect(parseFields({ items: [{ name: "Arranjo" }, { name: "Cartão", unitPrice: "5" }], amount: "120" }).amountCents).toBe(12000);
  });

  it("na retirada não guarda endereço nem taxa", () => {
    expect(parseFields({ items: [{ name: "x" }], fulfillment: "pickup", deliveryAddress: "Rua", deliveryFee: "5" }))
      .toMatchObject({ deliveryAddress: null, deliveryFeeCents: null });
  });

  it("valida data, pagamento e quantidade", () => {
    expect(parseFields({ items: [{ name: "x" }], scheduledDate: "2026-12-14", paymentMethod: "cartão", paymentStatus: "pago" }))
      .toMatchObject({ scheduledDate: "2026-12-14", paymentMethod: "card", paymentStatus: "paid" });
    expect(() => parseFields({ items: [{ name: "x" }], scheduledDate: "2026-02-30" })).toThrow(OrderInputError);
    expect(() => parseFields({ items: [{ name: "x" }], paymentMethod: "cheque" })).toThrow(OrderInputError);
    expect(() => parseFields({ items: [{ name: "x", quantity: 0 }] })).toThrow(OrderInputError);
    expect(() => parseFields({ items: [{ note: "sem nome" }] })).toThrow(OrderInputError);
  });

  it("respeita os limites do banco", () => {
    expect(() => parseFields({ summary: "x".repeat(501) })).toThrow(OrderInputError);
    expect(() => parseFields({ summary: "ok", customerName: "x".repeat(121) })).toThrow(OrderInputError);
    expect(() => parseFields({ items: Array.from({ length: 51 }, () => ({ name: "x" })) })).toThrow(OrderInputError);
  });

  it("aceita entrega/retirada em português e em código", () => {
    expect(parseFulfillment("retirada")).toBe("pickup");
    expect(parseFulfillment("delivery")).toBe("delivery");
    expect(parseFulfillment("")).toBeNull();
    expect(() => parseFulfillment("correio")).toThrow(OrderInputError);
  });
});

describe("parseProposedChange", () => {
  it("aceita só os dados que a aprovação aplica", () => {
    expect(parseProposedChange({ data: "2026-12-19", horario: "manhã", endereco: "Rua B", itens: "trocar tudo" }))
      .toEqual({ scheduledDate: "2026-12-19", scheduledSlot: "manhã", deliveryAddress: "Rua B" });
    expect(parseProposedChange(null)).toEqual({});
  });
});

describe("fieldsFromStored", () => {
  it("mudar a etapa mantém todos os dados", () => {
    const stored = {
      customer_name: "Aline", summary: "2× Bolo", fulfillment: "delivery" as const, amount_cents: 9000,
      items: [{ quantity: 2, name: "Bolo", unit_cents: 4000, note: null }], scheduled_date: "2026-12-14", scheduled_slot: "14:00",
      delivery_address: "Rua A", delivery_fee_cents: 1000, payment_method: "pix" as const, payment_status: "paid" as const,
      notes: "Portão azul", cancel_reason: null,
    };
    expect(fieldsFromStored(stored)).toEqual({
      customerName: "Aline", summary: "2× Bolo", fulfillment: "delivery", amountCents: 9000,
      items: [{ quantity: 2, name: "Bolo", unitCents: 4000, note: null }], scheduledDate: "2026-12-14", scheduledSlot: "14:00",
      deliveryAddress: "Rua A", deliveryFeeCents: 1000, paymentMethod: "pix", paymentStatus: "paid", notes: "Portão azul",
    });
  });
});

describe("nextActionKey", () => {
  it("diz o que fazer em cada etapa", () => {
    expect(nextActionKey("recebido", null)).toBe("actionAccept");
    expect(nextActionKey("confirmado", null)).toBe("actionReady");
    expect(nextActionKey("pronto", "pickup")).toBe("actionPickedUp");
    expect(nextActionKey("pronto", "delivery")).toBe("actionOut");
    expect(nextActionKey("saiu_para_entrega", "delivery")).toBe("actionDelivered");
    expect(nextActionKey("concluido", null)).toBeNull();
  });
});

describe("nextOrderStatus", () => {
  it("segue o fluxo da cozinha/ateliê até a entrega", () => {
    expect(nextOrderStatus("recebido", null)).toBe("em_producao");
    expect(nextOrderStatus("pagamento_pendente", null)).toBe("em_producao");
    expect(nextOrderStatus("confirmado", null)).toBe("pronto");
    expect(nextOrderStatus("em_producao", null)).toBe("pronto");
    expect(nextOrderStatus("pronto", "delivery")).toBe("saiu_para_entrega");
    expect(nextOrderStatus("pronto", "pickup")).toBe("concluido");
    expect(nextOrderStatus("saiu_para_entrega", "delivery")).toBe("concluido");
    expect(nextOrderStatus("concluido", null)).toBeNull();
    expect(nextOrderStatus("cancelado", null)).toBeNull();
  });
});

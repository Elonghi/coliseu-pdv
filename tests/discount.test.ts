import { describe, expect, it } from "vitest";
import { discountIsForced, discountPayload, discountToBasisPoints, itemDiscountCents } from "@/lib/discount";

describe("desconto do item do PDV", () => {
  it("em porcentagem, arredonda como o servidor", () => {
    expect(itemDiscountCents(1000, { discountBasisPoints: 0 })).toBe(0);
    expect(itemDiscountCents(1000, { discountBasisPoints: 500 })).toBe(50);
    expect(itemDiscountCents(999, { discountBasisPoints: 500 })).toBe(50); // 49,95 → 50
  });

  it("em dinheiro, vale no lugar da porcentagem e nunca passa do valor do item", () => {
    expect(itemDiscountCents(2000, { discountBasisPoints: 500, discountCents: 300 })).toBe(300);
    expect(itemDiscountCents(2000, { discountBasisPoints: 0, discountCents: 9999 })).toBe(2000);
    expect(itemDiscountCents(2000, { discountBasisPoints: 0, discountCents: -5 })).toBe(0);
  });

  it("detecta o desconto que passa do máximo cadastrado (forçado)", () => {
    expect(discountIsForced(2000, 0, { discountBasisPoints: 0 })).toBe(false);
    expect(discountIsForced(2000, 0, { discountBasisPoints: 100 })).toBe(true);
    expect(discountIsForced(2000, 1000, { discountBasisPoints: 1000 })).toBe(false);
    expect(discountIsForced(2000, 1000, { discountBasisPoints: 1001 })).toBe(true);
    // em dinheiro: o limite de 10% de R$ 20,00 é R$ 2,00
    expect(discountIsForced(2000, 1000, { discountBasisPoints: 0, discountCents: 200 })).toBe(false);
    expect(discountIsForced(2000, 1000, { discountBasisPoints: 0, discountCents: 201 })).toBe(true);
    expect(discountIsForced(2000, 0, { discountBasisPoints: 0, discountCents: 1 })).toBe(true);
  });

  it("monta o que o PDV manda ao servidor, avisando que o desconto é forçado só quando for", () => {
    expect(discountPayload(2000, 1000, { discountBasisPoints: 500 })).toEqual({ discountBasisPoints: 500, forceDiscount: undefined });
    expect(discountPayload(2000, 0, { discountBasisPoints: 0, discountCents: 300 })).toEqual({ discountCents: 300, forceDiscount: true });
    expect(discountPayload(2000, 1000, { discountBasisPoints: 0, discountCents: 150 })).toEqual({ discountCents: 150, forceDiscount: undefined });
  });

  it("converte dinheiro em porcentagem ao trocar o tipo do desconto", () => {
    expect(discountToBasisPoints(2000, 150)).toBe(750);
    expect(discountToBasisPoints(0, 150)).toBe(0);
    expect(discountToBasisPoints(1000, 5000)).toBe(10_000);
  });
});

describe("valor recebido em dinheiro no PDV", () => {
  it("vazio vale o valor cobrado; digitado vale o digitado", async () => {
    const { cashReceivedCents } = await import("@/lib/payment");
    expect(cashReceivedCents(1500, null)).toBe(1500);
    expect(cashReceivedCents(1500, 0)).toBe(1500);
    expect(cashReceivedCents(1500, 2000)).toBe(2000);
  });
});

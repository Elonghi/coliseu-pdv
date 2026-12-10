import { calculateDiscount } from "@/lib/money";

/* Desconto de um item da venda. Pode ser em porcentagem (centésimos de ponto: 500 = 5%) ou em dinheiro (centavos no total do item).
 * Quando há valor em dinheiro, ele vale no lugar da porcentagem. As mesmas regras valem no PDV e no servidor (modules/sales/service.ts). */

export type ItemDiscount = { discountBasisPoints: number; discountCents?: number };

/** Desconto do item em centavos; nunca passa do valor do item. */
export function itemDiscountCents(grossCents: number, discount: ItemDiscount) {
  if (discount.discountCents !== undefined) return Math.max(0, Math.min(grossCents, Math.round(discount.discountCents)));
  return calculateDiscount(grossCents, Math.max(0, Math.min(10_000, discount.discountBasisPoints)));
}

/** O desconto passou do máximo cadastrado no produto: o operador precisa "forçar" e isso vai para a auditoria. */
export function discountIsForced(grossCents: number, maxDiscountBps: number, discount: ItemDiscount) {
  if (discount.discountCents !== undefined) return itemDiscountCents(grossCents, discount) > calculateDiscount(grossCents, maxDiscountBps);
  return discount.discountBasisPoints > maxDiscountBps;
}

/** O que o PDV manda ao servidor para este item. */
export function discountPayload(grossCents: number, maxDiscountBps: number, discount: ItemDiscount) {
  const forceDiscount = discountIsForced(grossCents, maxDiscountBps, discount) || undefined;
  if (discount.discountCents !== undefined) return { discountCents: itemDiscountCents(grossCents, discount), forceDiscount };
  return { discountBasisPoints: discount.discountBasisPoints, forceDiscount };
}

/** Porcentagem equivalente a um desconto em dinheiro, em centésimos de ponto (para trocar de "R$" para "%" sem perder o valor). */
export function discountToBasisPoints(grossCents: number, discountCents: number) {
  return grossCents > 0 ? Math.max(0, Math.min(10_000, Math.round((discountCents * 10_000) / grossCents))) : 0;
}

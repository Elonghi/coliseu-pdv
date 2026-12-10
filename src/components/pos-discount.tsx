"use client";
import { useState } from "react";
import { discountIsForced, discountToBasisPoints, itemDiscountCents, type ItemDiscount } from "@/lib/discount";
import { formatMoney } from "@/lib/money";

const percentText = (bps: number) => bps ? String(bps / 100).replace(".", ",") : "";
const moneyText = (cents: number) => cents ? (cents / 100).toFixed(2).replace(".", ",") : "";

/** Desconto de um item do carrinho, em % ou em R$. Passar do máximo cadastrado no produto é permitido ("forçar"): o aviso aparece
 * na hora e a venda registra o desconto forçado na auditoria. */
export function DiscountField({ name, grossCents, maxDiscountBps, value, onChange }: {
  name: string;
  grossCents: number;
  maxDiscountBps: number;
  value: ItemDiscount;
  onChange: (next: ItemDiscount) => void;
}) {
  const money = value.discountCents !== undefined;
  const [text, setText] = useState(() => money ? moneyText(itemDiscountCents(grossCents, value)) : percentText(value.discountBasisPoints));
  const forced = discountIsForced(grossCents, maxDiscountBps, value);

  const switchTo = (toMoney: boolean) => {
    if (toMoney === money) return;
    const cents = itemDiscountCents(grossCents, value);
    if (toMoney) { onChange({ discountBasisPoints: value.discountBasisPoints, discountCents: cents }); setText(moneyText(cents)); }
    else { const bps = discountToBasisPoints(grossCents, cents); onChange({ discountBasisPoints: bps }); setText(percentText(bps)); }
  };

  const type = (raw: string) => {
    setText(raw);
    const number = Number(raw.trim().replace(",", "."));
    if (raw.trim() === "") return onChange(money ? { discountBasisPoints: 0, discountCents: 0 } : { discountBasisPoints: 0 });
    if (!Number.isFinite(number) || number < 0) return;
    if (money) {
      const cents = Math.min(grossCents, Math.round(number * 100));
      if (cents !== Math.round(number * 100)) setText(moneyText(cents));
      onChange({ discountBasisPoints: value.discountBasisPoints, discountCents: cents });
    } else {
      const bps = Math.min(10_000, Math.round(number * 100));
      if (bps !== Math.round(number * 100)) setText(percentText(bps));
      onChange({ discountBasisPoints: bps });
    }
  };

  return <div className="discount-field">
    <div className="discount-row">
      <div className="discount-mode" role="group" aria-label={`Tipo de desconto de ${name}`}>
        <button type="button" className={!money ? "is-active" : ""} aria-pressed={!money} onClick={() => switchTo(false)}>%</button>
        <button type="button" className={money ? "is-active" : ""} aria-pressed={money} onClick={() => switchTo(true)}>R$</button>
      </div>
      <input className="field w-24" inputMode="decimal" placeholder={money ? "0,00" : "0"} aria-label={money ? `Desconto R$ de ${name}` : `Desconto % de ${name}`} value={text} onChange={(event) => type(event.target.value)}/>
    </div>
    {forced && <p className="discount-forced" role="status">Acima do limite deste produto ({(maxDiscountBps / 100).toLocaleString("pt-BR")}%): desconto forçado, de {formatMoney(itemDiscountCents(grossCents, value))}. Fica registrado na auditoria.</p>}
  </div>;
}

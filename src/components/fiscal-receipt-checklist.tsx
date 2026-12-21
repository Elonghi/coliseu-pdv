"use client";
import { Fragment, useState } from "react";
import { CircleCheck, CircleHelp, CircleX } from "lucide-react";

type Choice = "RECEIVED" | "MISSING" | "SKIPPED";
type Existing = { name: string; active: boolean; salePriceCents: number; costCents: number; canSplit?: boolean };
type ChecklistItem = {
  id: string; name: string; detail: string; quantity: number; unit: string; initial: Choice;
  /** Custo unitário da nota, em centavos, para mostrar a margem do preço de venda. */
  costCents: number | null;
  /** Produto do catálogo que este item vai atualizar; vazio quando a entrada vai criar um produto novo (começa inativo). */
  existing: Existing | null;
  /** O produto é caixa/display fechado e pode ser aberto em boosters avulsos. */
  canSplit: boolean;
};

const moneyText = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");
const centsOf = (text: string) => { const number = Number(text.trim().replace(/\./g, "").replace(",", ".")); return text.trim() !== "" && Number.isFinite(number) && number >= 0 ? Math.round(number * 100) : null; };

const choices: { value: Choice; label: string }[] = [
  { value: "RECEIVED", label: "Chegou" },
  { value: "MISSING", label: "Faltou" },
  { value: "SKIPPED", label: "Não entra no estoque" },
];

/** Conferência do recebimento: cada item da nota chegou, faltou ou não deve entrar no estoque. */
export function FiscalReceiptChecklist({ items }: { items: ChecklistItem[] }) {
  const [state, setState] = useState(() => Object.fromEntries(items.map((item) => [item.id, {
    choice: item.initial, quantity: String(item.quantity),
    // Produto que já existe: mantém o preço e a situação de hoje. Produto novo: começa inativo e sem preço (o custo da nota é só a referência).
    active: item.existing?.active ?? false,
    price: item.existing ? moneyText(item.existing.salePriceCents) : "",
    split: false, perBox: "", boosterName: `Booster ${item.name}`.slice(0, 180), boosterPrice: "",
  }])));
  const [review, setReview] = useState(() => items.some((item) => item.initial !== "RECEIVED"));

  const setAll = () => { setState((current) => Object.fromEntries(items.map((item) => [item.id, { ...current[item.id], choice: "RECEIVED" as Choice, quantity: String(item.quantity) }]))); setReview(false); };
  const update = (id: string, patch: Partial<{ choice: Choice; quantity: string; active: boolean; price: string; split: boolean; perBox: string; boosterName: string; boosterPrice: string }>) => setState((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  const everyActive = items.every((item) => state[item.id].active);
  const setEveryActive = (active: boolean) => setState((current) => Object.fromEntries(items.map((item) => [item.id, { ...current[item.id], active }])));

  const received = items.filter((item) => state[item.id].choice === "RECEIVED");
  const units = received.reduce((total, item) => total + (Number(state[item.id].quantity) || 0), 0);
  const missing = items.filter((item) => state[item.id].choice === "MISSING").length;
  const skipped = items.filter((item) => state[item.id].choice === "SKIPPED").length;
  const short = received.filter((item) => (Number(state[item.id].quantity) || 0) < item.quantity).length;

  return <div className="grid gap-4">
    <div className="receipt-question" role="group" aria-label="Todos os itens da nota chegaram?">
      <p>Todos os itens da nota chegaram?</p>
      <div className="chip-group">
        <button type="button" className={`chip ${!review ? "is-active" : ""}`} onClick={setAll}>Sim, tudo chegou</button>
        <button type="button" className={`chip ${review ? "is-active" : ""}`} onClick={() => setReview(true)}>Não, conferir item a item</button>
      </div>
    </div>

    {items.map((item) => <Fragment key={item.id}>
      <input type="hidden" name={`action_${item.id}`} value={state[item.id].choice}/>
      <input type="hidden" name={`quantity_${item.id}`} value={state[item.id].choice === "RECEIVED" ? state[item.id].quantity : ""}/>
      <input type="hidden" name={`active_${item.id}`} value={state[item.id].choice === "RECEIVED" ? (state[item.id].active ? "1" : "0") : ""}/>
      <input type="hidden" name={`price_${item.id}`} value={state[item.id].choice === "RECEIVED" ? state[item.id].price : ""}/>
      <input type="hidden" name={`split_${item.id}`} value={state[item.id].choice === "RECEIVED" && state[item.id].split ? "1" : ""}/>
      <input type="hidden" name={`perbox_${item.id}`} value={state[item.id].perBox}/>
      <input type="hidden" name={`boosterName_${item.id}`} value={state[item.id].boosterName}/>
      <input type="hidden" name={`boosterPrice_${item.id}`} value={state[item.id].boosterPrice}/>
    </Fragment>)}

    <div className="receipt-question" role="group" aria-label="Ativar os produtos na entrada">
      <p>Os produtos já entram ativos para venda?</p>
      <div className="chip-group">
        <button type="button" className={`chip ${everyActive ? "is-active" : ""}`} onClick={() => setEveryActive(true)}>Ativar todos</button>
        <button type="button" className={`chip ${!items.some((item) => state[item.id].active) ? "is-active" : ""}`} onClick={() => setEveryActive(false)}>Deixar todos inativos</button>
      </div>
    </div>

    <ul className={`receipt-list ${review ? "is-review" : ""}`}>
      {items.map((item) => {
        const current = state[item.id];
        const quantity = Number(current.quantity) || 0;
        return <li key={item.id} className={`receipt-item is-${current.choice.toLowerCase()}`}>
          <span className="receipt-icon" aria-hidden="true">{current.choice === "RECEIVED" ? <CircleCheck size={18}/> : current.choice === "MISSING" ? <CircleHelp size={18}/> : <CircleX size={18}/>}</span>
          <span className="cell-main"><b>{item.name}</b><small>{item.detail}</small></span>
          {review && <span className="receipt-controls">
            <select className="field" aria-label={`Situação de ${item.name}`} value={current.choice} onChange={(event) => update(item.id, { choice: event.target.value as Choice, quantity: String(item.quantity) })}>
              {choices.map((choice) => <option value={choice.value} key={choice.value}>{choice.label}</option>)}
            </select>
            {current.choice === "RECEIVED" && <label className="receipt-quantity">
              <input className="field" type="number" min="1" max={item.quantity} step="1" inputMode="numeric" aria-label={`Quantidade recebida de ${item.name}`} value={current.quantity} onChange={(event) => update(item.id, { quantity: event.target.value })}/>
              <span>de {item.quantity} {item.unit}</span>
            </label>}
          </span>}
          {!review && <span className="receipt-static">{item.quantity} {item.unit}</span>}
          {current.choice === "RECEIVED" && (() => {
            const price = centsOf(current.price);
            const cost = item.costCents;
            const margin = price !== null && price > 0 && cost !== null ? Math.round(((price - cost) / price) * 1000) / 10 : null;
            return <span className="receipt-product">
              <label className="receipt-price">Preço de venda (R$)
                <input className="field" inputMode="decimal" placeholder={cost === null ? "0,00" : moneyText(cost)} aria-label={`Preço de venda de ${item.name}`} value={current.price} onChange={(event) => update(item.id, { price: event.target.value })}/>
              </label>
              <label className="receipt-active"><input type="checkbox" aria-label={`Ativar ${item.name}`} checked={current.active} onChange={(event) => update(item.id, { active: event.target.checked })}/>Entra ativo</label>
              <small className="muted">{item.existing ? <>Produto do catálogo: {item.existing.name} ({item.existing.active ? "ativo" : "inativo"}).</> : "Produto novo."}{cost !== null && <> Custo {moneyText(cost)}{margin !== null && <> · margem {margin.toLocaleString("pt-BR")}%</>}.</>}</small>
              {current.active && (price === null || price <= 0) && <small className="receipt-warning">Informe o preço de venda para ativar.</small>}
              {item.canSplit && <label className="receipt-active"><input type="checkbox" aria-label={`Abrir ${item.name} em boosters`} checked={current.split} onChange={(event) => update(item.id, { split: event.target.checked })}/>Abrir em boosters ao dar entrada</label>}
              {item.canSplit && current.split && <span className="receipt-split">
                <label className="receipt-price">Boosters por unidade<input className="field" type="number" min="2" step="1" inputMode="numeric" aria-label={`Boosters por unidade de ${item.name}`} value={current.perBox} onChange={(event) => update(item.id, { perBox: event.target.value })}/></label>
                <label className="receipt-price">Nome do booster<input className="field" style={{ width: "16rem" }} aria-label={`Nome do booster de ${item.name}`} value={current.boosterName} onChange={(event) => update(item.id, { boosterName: event.target.value })}/></label>
                <label className="receipt-price">Preço do booster (R$)<input className="field" inputMode="decimal" aria-label={`Preço do booster de ${item.name}`} value={current.boosterPrice} onChange={(event) => update(item.id, { boosterPrice: event.target.value })}/></label>
                <small className="muted">As {current.quantity || item.quantity} unidade(s) que chegarem saem do estoque e viram boosters avulsos.</small>
              </span>}
            </span>;
          })()}
          {review && current.choice === "RECEIVED" && quantity > 0 && quantity < item.quantity && <small className="receipt-warning">Faltam {item.quantity - quantity} {item.unit} — a nota traz {item.quantity}.</small>}
          {review && current.choice === "MISSING" && <small className="receipt-warning">Não entra agora. Fica como “falta” e pode ser lançado quando chegar.</small>}
          {review && current.choice === "SKIPPED" && <small className="receipt-note">Não será lançado no estoque (ex.: frete, embalagem, material de uso).</small>}
        </li>;
      })}
    </ul>

    <p className="receipt-summary" aria-live="polite">
      <b>{received.length}</b> de {items.length} item(ns) entram no estoque ({units} unidade(s))
      {short > 0 && <> · <b>{short}</b> com quantidade menor que a nota</>}
      {missing > 0 && <> · <b>{missing}</b> com falta</>}
      {skipped > 0 && <> · <b>{skipped}</b> fora do estoque</>}
    </p>
  </div>;
}

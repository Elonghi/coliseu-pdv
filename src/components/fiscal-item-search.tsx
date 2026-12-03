"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ScanBarcode, Search } from "lucide-react";
import { Modal } from "@/components/modal";
import { Badge, type Tone } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { MIN_NAME_LENGTH, typedLength, type FoundInvoices, type InvoiceStatus, type MatchReason, type SearchMode } from "@/lib/fiscal-item-search";
import { formatMoney } from "@/lib/money";

/* Duas buscas sobre os itens das notas fiscais, em modais:
 * - por código de barras: a pistola digita o código e aperta Enter (ou digite à mão);
 * - por nome do produto: lista as notas enquanto a pessoa digita.
 * As duas mostram as notas encontradas e, em cada uma, os itens que casaram. */

type State = { status: "idle" } | { status: "loading" } | { status: "error"; message: string } | { status: "done"; data: FoundInvoices };

const statusView: Record<InvoiceStatus, { label: string; tone: Tone }> = {
  AUTHORIZED: { label: "Autorizada", tone: "ok" }, CANCELED: { label: "Cancelada", tone: "danger" },
  DENIED: { label: "Denegada", tone: "danger" }, UNKNOWN: { label: "Pendente", tone: "warn" },
};
const reasonLabel: Record<MatchReason, string> = { EAN: "código de barras da nota", PRODUCT: "pelo produto cadastrado", CODE: "código do item" };
const quantityText = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 4 });

function useItemSearch(mode: SearchMode) {
  const [state, setState] = useState<State>({ status: "idle" });
  const controller = useRef<AbortController | null>(null);
  const last = useRef<string | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  /** `force`: a pessoa mandou buscar (Enter ou botão), mesmo que o texto seja o da última busca. */
  const run = useCallback(async (raw: string, force = false) => {
    const text = raw.trim();
    if (!force && text === last.current) return;
    last.current = text;
    controller.current?.abort();
    if (!text) { setState({ status: "idle" }); return; }
    const request = new AbortController();
    controller.current = request;
    setState({ status: "loading" });
    try {
      const response = await fetch(`/api/fiscal/items?${new URLSearchParams({ mode, q: text })}`, { signal: request.signal, cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Não foi possível buscar. Tente de novo.");
      setState({ status: "done", data: body as FoundInvoices });
    } catch (error) {
      if (request.signal.aborted) return;
      last.current = null; // permite tentar de novo a mesma busca
      setState({ status: "error", message: error instanceof Error ? error.message : "Não foi possível buscar. Tente de novo." });
    }
  }, [mode]);

  return [state, run] as const;
}

function Results({ state }: { state: State }) {
  if (state.status === "idle") return null;
  if (state.status === "loading") return <p className="field-hint" role="status">Buscando nas notas…</p>;
  if (state.status === "error") return <p className="notice-error" role="alert">{state.message}</p>;
  const { data } = state;
  const stores = new Set(data.invoices.map((invoice) => invoice.storeName));
  const what = data.mode === "barcode" ? <>o código <b className="mono">{data.query}</b></> : <>“<b>{data.query}</b>”</>;

  return <div className="grid gap-3" aria-live="polite">
    {data.total === 0
      ? <p className="fis-summary">Nenhuma nota traz {what}.</p>
      : <p className="fis-summary"><b>{data.total}</b> {data.total === 1 ? "nota traz" : "notas trazem"} {what}.{data.total > data.invoices.length && <> Mostrando as {data.invoices.length} mais recentes: refine a busca para ver as outras.</>}</p>}
    {data.invoices.length > 0 && <div className="fis-list">
      {data.invoices.map((invoice) => {
        const view = statusView[invoice.status];
        return <article key={invoice.id} className="fis-hit">
          <header className="fis-hit-head">
            <div className="fis-hit-title"><b>Nota {invoice.number ?? "sem número"}{invoice.series ? ` · série ${invoice.series}` : ""}</b><Badge tone={view.tone} dot>{view.label}</Badge></div>
            <span className="fis-hit-meta">{formatDate(invoice.issueAt)}</span>
          </header>
          <p className="fis-hit-meta">{invoice.issuerName ?? "Emitente não informado"}{invoice.totalCents !== null && <> · total {formatMoney(invoice.totalCents)}</>}{stores.size > 1 && <> · {invoice.storeName}</>}</p>
          <ul className="fis-items">{invoice.items.map((item) => <li key={item.itemNumber}>
            <div className="fis-item-line"><span><b>{item.description}</b></span>{item.reason && <Badge tone={item.reason === "EAN" ? "ok" : "info"}>{reasonLabel[item.reason]}</Badge>}</div>
            <span className="fis-item-meta">
              Item {item.itemNumber}
              {item.quantity !== null && <> · {quantityText(item.quantity)}{item.unit ? ` ${item.unit}` : ""}</>}
              {item.unitValueCents !== null && <> × {formatMoney(item.unitValueCents)}</>}
              {item.totalCents !== null && <> = {formatMoney(item.totalCents)}</>}
              {item.ean && <> · EAN <span className="mono">{item.ean}</span></>}
            </span>
            {item.productName && item.productName !== item.description && <span className="fis-item-meta">Produto cadastrado: {item.productName}</span>}
          </li>)}</ul>
          <a className="link-row fis-hit-link" href={`/admin/fiscal/${invoice.id}`} target="_blank" rel="noopener noreferrer">Abrir nota em outra aba</a>
        </article>;
      })}
    </div>}
    {data.withoutItems > 0 && <p className="field-hint">{data.withoutItems} nota(s) ainda só têm o resumo da SEFAZ, sem o XML completo. Elas não trazem a lista de itens e por isso não entram nesta busca.</p>}
  </div>;
}

function BarcodeSearch() {
  const [state, run] = useItemSearch("barcode");
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);

  // Depois de cada busca o texto fica selecionado: a próxima leitura da pistola substitui, em vez de emendar no código anterior.
  function search(text: string) { void run(text, true); input.current?.focus(); input.current?.select(); }

  return <div className="grid gap-4">
    <label className="label">Código de barras
      <input ref={input} className="field text-lg mono" value={value} autoComplete="off" maxLength={80} placeholder="Leia com a pistola ou digite"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => { if (event.key !== "Enter") return; event.preventDefault(); search(event.currentTarget.value); }}/>
      <span className="field-hint">Aponte a pistola para a embalagem com o cursor neste campo: a busca começa sozinha. Também dá para digitar o código e apertar Enter.</span>
    </label>
    <div><button type="button" className="btn btn-primary" disabled={!value.trim() || state.status === "loading"} onClick={() => search(value)}>Buscar notas</button></div>
    <Results state={state}/>
  </div>;
}

function NameSearch() {
  const [state, run] = useItemSearch("name");
  const [value, setValue] = useState("");

  // A busca sai um instante depois de parar de digitar.
  useEffect(() => {
    const timer = setTimeout(() => { void run(typedLength(value) >= MIN_NAME_LENGTH ? value : ""); }, 350);
    return () => clearTimeout(timer);
  }, [value, run]);

  return <div className="grid gap-4">
    <label className="label">Nome do produto
      <input className="field text-lg" value={value} autoComplete="off" maxLength={80} placeholder="Ex.: booster pokémon, coca-cola 2l"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => { if (event.key !== "Enter") return; event.preventDefault(); if (typedLength(event.currentTarget.value) >= MIN_NAME_LENGTH) void run(event.currentTarget.value, true); }}/>
      <span className="field-hint">Não diferencia maiúsculas nem acentos. Com várias palavras, a nota precisa ter todas (em qualquer ordem). Vale o nome da nota e o do produto cadastrado.</span>
    </label>
    <Results state={state}/>
  </div>;
}

/** Os dois botões da busca. Aparecem só nas telas que listam notas, não no detalhe de uma nota nem na integração com a SEFAZ. */
export function FiscalItemSearch() {
  const pathname = usePathname();
  if (pathname !== "/admin/fiscal" && !pathname.startsWith("/admin/fiscal/movements")) return null;
  return <div className="fis-tools" role="toolbar" aria-label="Buscar produtos nas notas">
    <Modal trigger={<><ScanBarcode size={16}/>Buscar por código de barras</>} triggerClassName="btn btn-ghost" size="lg" title="Buscar por código de barras" description="Ache todas as notas que trazem um produto, lendo o código de barras da embalagem.">
      <BarcodeSearch/>
    </Modal>
    <Modal trigger={<><Search size={16}/>Buscar por produto</>} triggerClassName="btn btn-ghost" size="lg" title="Buscar por produto" description="Ache todas as notas que trazem um produto, pelo nome.">
      <NameSearch/>
    </Modal>
  </div>;
}

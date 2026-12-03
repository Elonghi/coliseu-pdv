"use client";
import { useEffect, useRef } from "react";
import Link from "next/link";
import { CircleAlert, CircleCheck, ShoppingCart, TriangleAlert, X } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { comandaItemKey, type ScanComanda, type ScanComandaItem } from "@/lib/scan";

export type ReadNotice = { tone: "ok" | "warn" | "error"; text: string };

const tones = { ok: ["notice-ok", CircleCheck], warn: ["notice-warn", TriangleAlert], error: ["notice-error", CircleAlert] } as const;

/** O que aconteceu com a última leitura, em destaque logo abaixo da busca. */
export function ScanNotice({ notice, onDismiss }: { notice: ReadNotice | null; onDismiss: () => void }) {
  if (!notice) return <div aria-live="polite"/>;
  const [className, Icon] = tones[notice.tone];
  return <div aria-live="polite"><div className={`${className} flex items-center gap-2 font-semibold`} role={notice.tone === "error" ? "alert" : "status"} data-testid="scan-notice">
    <Icon size={18} className="shrink-0"/><span className="flex-1">{notice.text}</span>
    <button type="button" onClick={onDismiss} aria-label="Dispensar aviso"><X size={16}/></button>
  </div></div>;
}

/** A conta da comanda ativa no caixa, no mesmo desenho dos itens da venda: aparece ao ler o cartão e cresce a cada produto lido. O último lançado fica em destaque. */
export function ComandaItemsCard({ number, playerName, items, last }: { number: number; playerName: string; items: ScanComandaItem[]; last: string | null }) {
  const count = items.reduce((sum, item) => sum + item.quantity, 0);
  return <div className="card" data-testid="comanda-items">
    <div className="p-4 flex items-center gap-2"><ShoppingCart size={19}/><h2 className="font-black">Itens da comanda {number}</h2><span className="text-sm text-gray-500">{playerName}</span><span className="badge badge-ok ml-auto">{count} itens</span></div>
    {items.length === 0
      ? <div className="text-center p-14 text-gray-400"><ShoppingCart className="mx-auto mb-3" size={42}/><p>Esta comanda ainda não tem itens. Leia um produto para lançar.</p></div>
      : <div className="grid">{items.map((item) => <article key={comandaItemKey(item)} className={`p-4 border-t grid sm:grid-cols-[1fr_auto_auto] gap-3 items-center ${comandaItemKey(item) === last ? "bg-emerald-50" : ""}`}>
        <div><b>{item.name}</b><p className="text-sm text-gray-500">{formatMoney(item.unitPriceCents)} cada</p></div>
        <b className="w-10 text-center" aria-label={`Quantidade de ${item.name}`}>{item.quantity}</b>
        <b className="min-w-24 text-right">{formatMoney(item.unitPriceCents * item.quantity)}</b>
      </article>)}</div>}
  </div>;
}

/** A conta de uma comanda lida no caixa: ver os itens sem perder a venda em andamento. */
export function ComandaViewDialog({ comanda, chargingSessionId, onClose }: { comanda: ScanComanda & { session: NonNullable<ScanComanda["session"]> }; chargingSessionId?: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const { session } = comanda;
  // O foco fica no conteúdo, não num botão: um Enter perdido da pistola não fecha nem cobra nada.
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); body.current?.focus(); }, [session.id]);
  const charging = chargingSessionId === session.id;
  // Carga completa de propósito: o PDV guarda a comanda do momento em que a tela abriu.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  const charge = () => window.location.assign(`/pdv?comanda=${session.id}`);

  return <dialog ref={dialog} className="dialog" aria-labelledby="comanda-view-title" onClose={onClose}>
    <header className="dialog-head">
      <div><h2 className="dialog-title" id="comanda-view-title">Comanda {comanda.number}</h2>
        <p className="dialog-desc">{session.playerName}{session.provisional ? " (cadastro provisório)" : ""} · aberta {formatDateTime(session.openedAt)}</p></div>
      <button type="button" className="btn btn-ghost p-2" onClick={onClose} aria-label="Fechar"><X size={17}/></button>
    </header>
    <div ref={body} tabIndex={-1} className="dialog-body grid gap-4" style={{ outline: "none" }}>
      {session.pendingOrders > 0 && <p className="notice-warn">{session.pendingOrders} pedido(s) do cliente ainda não marcado(s) como entregue(s).</p>}
      {session.items.length === 0 ? <p className="text-gray-500 text-center py-6">Nenhum item lançado nesta comanda.</p> : <ul className="grid border border-slate-200 rounded-xl overflow-hidden">
        {session.items.map((item) => <li key={`${item.name}:${item.unitPriceCents}`} className="flex gap-3 p-3 border-b border-slate-200 last:border-b-0">
          <b className="w-10">{item.quantity}×</b>
          <span className="flex-1">{item.name}<small className="block text-gray-500">{formatMoney(item.unitPriceCents)} cada</small></span>
          <b>{formatMoney(item.unitPriceCents * item.quantity)}</b>
        </li>)}
      </ul>}
      <div className="flex justify-between items-end"><span className="font-bold">TOTAL DA COMANDA</span><strong className="text-3xl">{formatMoney(session.totalCents)}</strong></div>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-ghost mr-auto" onClick={onClose}>Fechar <small>Esc</small></button>
        <Link className="btn btn-ghost" href={`/admin/comandas/${comanda.comandaId}`}>Abrir comanda</Link>
        {session.items.length > 0 && <button type="button" className="btn btn-success" onClick={charge}>{charging ? "Recarregar conta" : "Cobrar no caixa"}</button>}
      </div>
    </div>
  </dialog>;
}

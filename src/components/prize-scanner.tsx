"use client";
/* Product images are authenticated route assets; bypassing next/image avoids unauthenticated optimizer fetches. */
/* eslint-disable @next/next/no-img-element */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Minus, Plus, Search, Trash2, Trophy } from "lucide-react";
import { ScanNotice, type ReadNotice } from "@/components/pos-scan";
import { useBarcodeScanner, type ReadSource } from "@/components/use-barcode-scanner";
import { looksLikeBarcode, type ScanProduct } from "@/lib/scan";
import { formatMoney } from "@/lib/money";

/* Tela de premiação: a pessoa lê com a pistola (ou busca pelo nome) os produtos que vão como prêmio, diz para quê é e confirma.
 * Nada é gravado antes da confirmação. A baixa de estoque e o histórico são feitos pelo servidor numa transação só. */

type Line = { id: string; sku: string; name: string; stockQuantity: number; imageKey: string | null; quantity: number };
type Done = { id: string; totalQuantity: number; totalCostCents: number; lines: { name: string; quantity: number }[]; reason: string };
type Reply = { ok: boolean; status: number; body: Record<string, unknown> & { error?: string } | null };

async function call(url: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(url, { cache: "no-store", ...init }).catch(() => null);
  if (!response) return { ok: false, status: 0, body: { error: "Sem conexão com o servidor. Tente de novo." } };
  return { ok: response.ok, status: response.status, body: await response.json().catch(() => null) };
}

export function PrizeScanner() {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ScanProduct[]>([]);
  const [resultsFor, setResultsFor] = useState("");
  const [notice, setNotice] = useState<ReadNotice | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  // O campo de leitura só vale depois de a tela carregar: antes disso o React ainda não controla o campo e apagaria os primeiros dígitos lidos.
  const [ready, setReady] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const linesRef = useRef<Line[]>([]);
  const reads = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => { queueMicrotask(() => setReady(true)); }, []);
  useEffect(() => { if (ready) inputRef.current?.focus(); }, [ready]);

  const say = (tone: ReadNotice["tone"], text: string) => setNotice({ tone, text });
  const change = (next: Line[]) => { linesRef.current = next; setLines(next); };

  // Busca pelo nome enquanto digita (para quem não tem o código à mão).
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      const term = query.trim();
      if (!term) { setResults([]); return; }
      const reply = await call(`/api/pos/products?q=${encodeURIComponent(term)}`);
      if (active && reply.ok && Array.isArray(reply.body)) { setResults(reply.body as unknown as ScanProduct[]); setResultsFor(term); }
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [query]);
  useEffect(() => { if (notice?.tone !== "ok") return; const timer = setTimeout(() => setNotice(null), 5000); return () => clearTimeout(timer); }, [notice]);

  function add(product: ScanProduct, inactive = false) {
    const inList = linesRef.current.find((line) => line.id === product.id)?.quantity ?? 0;
    if (inList >= product.stockQuantity) { say("error", `${product.name}: só há ${product.stockQuantity} em estoque e a lista já tem ${inList}.`); return; }
    const next = inList
      ? linesRef.current.map((line) => line.id === product.id ? { ...line, quantity: inList + 1, stockQuantity: product.stockQuantity } : line)
      : [...linesRef.current, { id: product.id, sku: product.sku, name: product.name, stockQuantity: product.stockQuantity, imageKey: product.imageKey, quantity: 1 }];
    change(next);
    say(inactive ? "warn" : "ok", `${product.name} na lista (${inList + 1})${inactive ? ". Atenção: o produto está inativo no cadastro." : "."}`);
  }

  async function handleRead(code: string, shown: ScanProduct[], source: ReadSource) {
    const reply = await call(`/api/premiacoes/produto?code=${encodeURIComponent(code)}`);
    if (reply.ok && reply.body?.product) { add(reply.body.product as ScanProduct, reply.body.inactive === true); return; }
    // Não é um código exato: Enter numa busca por nome escolhe o primeiro da lista.
    if (reply.status === 404 && shown[0]) { add(shown[0]); return; }
    if (reply.status === 404 && source === "search" && !looksLikeBarcode(code)) {
      const found = await call(`/api/pos/products?q=${encodeURIComponent(code)}`);
      if (found.ok && Array.isArray(found.body) && found.body.length) {
        const list = found.body as unknown as ScanProduct[];
        const input = inputRef.current;
        if (input && !input.value) { setQuery(code); setResults(list); setResultsFor(code); }
        return;
      }
      say("error", `Nenhum produto encontrado para “${code}”.`); return;
    }
    say("error", reply.body?.error ?? "Não foi possível consultar o código. Leia de novo.");
  }

  function readCode(raw: string, source: ReadSource) {
    const code = raw.trim();
    const shown = source === "search" && resultsFor === code ? results : [];
    if (source === "search") { setQuery(""); setResults([]); }
    if (!code || busy || !ready) return;
    setNotice(null); setError(""); setDone(null);
    reads.current = reads.current.then(() => handleRead(code, shown, source));
  }
  useBarcodeScanner(inputRef, readCode);

  const total = lines.reduce((sum, line) => sum + line.quantity, 0);
  const move = (id: string, delta: number) => change(linesRef.current.map((line) => line.id === id ? { ...line, quantity: Math.max(1, Math.min(line.stockQuantity, line.quantity + delta)) } : line));

  async function submit() {
    setError("");
    if (reason.trim().length < 5) { setError("Informe para quê é a premiação (pelo menos 5 letras), por exemplo o nome do torneio."); return; }
    if (!lines.length) { setError("Leia ao menos um produto."); return; }
    if (!window.confirm(`Dar baixa de ${total} unidade(s) em ${lines.length} produto(s) como premiação “${reason.trim()}”?\n\nO estoque diminui agora e não é gerada venda nem lançamento financeiro.`)) return;
    setBusy(true);
    const reply = await call("/api/premiacoes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: reason.trim(), items: lines.map((line) => ({ productId: line.id, quantity: line.quantity })) }) });
    setBusy(false);
    if (!reply.ok || !reply.body) { setError(reply.body?.error ?? "Não foi possível registrar a premiação."); return; }
    const body = reply.body as unknown as { id: string; totalQuantity: number; totalCostCents: number; lines: { name: string; quantity: number }[] };
    setDone({ id: body.id, totalQuantity: body.totalQuantity, totalCostCents: body.totalCostCents, lines: body.lines, reason: reason.trim() });
    change([]); setReason(""); setNotice(null);
    router.refresh();
    inputRef.current?.focus();
  }

  return <div className="grid lg:grid-cols-[1.45fr_.75fr] gap-4 items-start">
    <section className="grid gap-4 content-start">
      <div className="card p-4 relative grid gap-4">
        <label className="label">Para quê é a premiação?
          <input className="field" value={reason} maxLength={160} onChange={(event) => setReason(event.target.value)} placeholder="Ex.: Torneio Pokémon de sábado — 1º lugar" disabled={busy}/>
        </label>
        <label className="label"><span className="flex gap-2 items-center"><Search size={17}/> Ler produto</span>
          <input ref={inputRef} className="field text-lg" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Leia o código de barras ou digite o nome" autoComplete="off" disabled={busy || !ready}/>
          <span className="field-hint">Cada leitura soma 1 unidade na lista. O estoque só baixa quando você confirmar.</span>
        </label>
        {results.length > 0 && <div className="absolute z-10 bg-white border rounded-xl shadow-xl left-4 right-4 top-full -mt-2 max-h-96 overflow-auto">{results.map((product) =>
          <button type="button" key={product.id} onClick={() => { add(product); setQuery(""); setResults([]); inputRef.current?.focus(); }} className="w-full p-3 flex text-left items-center gap-3 border-b hover:bg-slate-50">
            <div className="w-12 h-12 rounded-lg bg-slate-100 overflow-hidden">{product.imageKey && <img src={`/api/uploads/${product.imageKey}`} alt="" className="w-full h-full object-cover"/>}</div>
            <span className="flex-1"><b className="block">{product.name}</b><small className="text-gray-500">{product.sku} · Estoque {product.stockQuantity}</small></span>
          </button>)}</div>}
      </div>

      <ScanNotice notice={notice} onDismiss={() => setNotice(null)}/>
      {done && <div className="notice-ok" role="status" data-testid="prize-done">
        <b>Premiação registrada: {done.reason}</b>
        <p>{done.totalQuantity} unidade(s) baixada(s) do estoque, custo de {formatMoney(done.totalCostCents)}. {done.lines.map((line) => `${line.quantity}× ${line.name}`).join(", ")}.</p>
      </div>}

      <div className="card">
        <div className="p-4 flex items-center gap-2"><Trophy size={19}/><h2 className="font-black">Produtos da premiação</h2><span className="badge badge-ok ml-auto">{total} unidade(s)</span></div>
        {lines.length === 0
          ? <div className="text-center p-12 text-gray-400"><Trophy className="mx-auto mb-3" size={40}/><p>Leia o código de um produto para começar a lista.</p></div>
          : <div className="grid">{lines.map((line) => <article key={line.id} className="p-4 border-t grid sm:grid-cols-[1fr_auto_auto] gap-3 items-center">
            <div><b>{line.name}</b><p className="text-sm text-gray-500">{line.sku} · Estoque {line.stockQuantity}</p></div>
            <div className="flex items-center">
              <button type="button" className="btn btn-ghost p-2" onClick={() => move(line.id, -1)} disabled={busy || line.quantity <= 1} aria-label={`Tirar uma unidade de ${line.name}`}><Minus size={15}/></button>
              <b className="w-10 text-center" aria-label={`Quantidade de ${line.name}`}>{line.quantity}</b>
              <button type="button" className="btn btn-ghost p-2" onClick={() => move(line.id, 1)} disabled={busy || line.quantity >= line.stockQuantity} aria-label={`Somar uma unidade de ${line.name}`}><Plus size={15}/></button>
            </div>
            <button type="button" className="text-red-600" onClick={() => change(linesRef.current.filter((value) => value.id !== line.id))} disabled={busy} aria-label={`Tirar ${line.name} da lista`}><Trash2 size={18}/></button>
          </article>)}</div>}
      </div>
    </section>

    <aside className="card p-5 h-fit lg:sticky lg:top-4 grid gap-4">
      <p className="text-sm text-gray-500 font-bold">RESUMO</p>
      <div className="flex justify-between"><span>Produtos</span><b>{lines.length}</b></div>
      <div className="flex justify-between"><span>Unidades</span><b>{total}</b></div>
      <p className="field-hint">Não é venda: não gera pagamento, conta a receber nem lançamento financeiro. O custo fica no histórico.</p>
      {error && <p className="notice-error" role="alert">{error}</p>}
      <button type="button" className="btn btn-success w-full text-lg py-4" disabled={busy || !lines.length} aria-busy={busy} onClick={submit}>{busy ? "Registrando…" : "Dar baixa no estoque"}</button>
      <button type="button" className="btn btn-ghost w-full" disabled={busy || !lines.length} onClick={() => { if (window.confirm("Limpar a lista de produtos?")) change([]); }}>Limpar lista</button>
    </aside>
  </div>;
}
